//! One font file: HarfBuzz reads its layout tables, and FreeType draws its glyphs.

use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::ffi::{CStr, c_int, c_long, c_uint};
use std::ptr::null_mut;
use std::rc::{Rc, Weak};

use freetype_sys::*;
use harfbuzz_sys::*;
use sunglint_host_common::text_api::{Extent, GlyphPlan, GlyphRaster};
use sunglint_napi_common::js::NativeSlot;
use sunglint_napi_common::node_api::Result;

use crate::bitmap::{Placement, place, spill};
use crate::fonts::FaceSource;

/// FreeType's limit for the height of a font, in pixels.
const MAX_PIXELS_PER_EM: f64 = 32767.0;
/// Missing from freetype-sys.
const FT_LOAD_BITMAP_METRICS_ONLY: FT_Int32 = 1 << 22;

struct Library(FT_Library);

impl Drop for Library {
    fn drop(&mut self) {
        unsafe { FT_Done_FreeType(self.0) };
    }
}

thread_local! {
    static LIBRARY: RefCell<Weak<Library>> = const { RefCell::new(Weak::new()) };
    static FACES: RefCell<HashMap<FaceSource, Weak<Face>>> = RefCell::new(HashMap::new());
}

fn library() -> Result<Rc<Library>> {
    LIBRARY.with_borrow_mut(|slot| {
        if let Some(library) = slot.upgrade() {
            return Ok(library);
        }
        let mut library = null_mut();
        if unsafe { FT_Init_FreeType(&mut library) } != 0 {
            return Err("Could not start FreeType.".into());
        }
        let library = Rc::new(Library(library));
        *slot = Rc::downgrade(&library);
        Ok(library)
    })
}

/// A font file without a size. Every size of a font shares it.
pub(crate) struct Face {
    source: FaceSource,
    freetype: FT_Face,
    harfbuzz: *mut hb_face_t,
    /// The position on each axis of a variable font.
    axes: Vec<f32>,
    /// What FreeType is set to: a size in 1/64 pixel, or a bitmap strike as `-1 - index`.
    size: Cell<c_long>,
    library: Rc<Library>,
}

impl Drop for Face {
    fn drop(&mut self) {
        unsafe {
            hb_face_destroy(self.harfbuzz);
            FT_Done_Face(self.freetype);
        }
    }
}

impl Face {
    pub(crate) fn open(source: &FaceSource) -> Result<Rc<Self>> {
        if let Some(face) = FACES.with_borrow(|faces| faces.get(source).and_then(Weak::upgrade)) {
            return Ok(face);
        }
        let face = Rc::new(Self::load(source)?);
        FACES.with_borrow_mut(|faces| {
            faces.retain(|_, face| face.strong_count() > 0);
            faces.insert(source.clone(), Rc::downgrade(&face));
        });
        Ok(face)
    }

    fn load(source: &FaceSource) -> Result<Self> {
        let library = library()?;
        let collection_index = source.index & 0xffff;
        let mut freetype = null_mut();
        if unsafe { FT_New_Face(library.0, source.file.as_ptr(), c_long::from(source.index), &mut freetype) } != 0 {
            return Err(format!("FreeType could not open {}.", source.file.to_string_lossy()).into());
        }
        let axes = unsafe { set_axes(library.0, freetype, source.variations.as_deref()) };
        let harfbuzz = unsafe {
            let blob = hb_blob_create_from_file(source.file.as_ptr());
            let face = hb_face_create(blob, collection_index as c_uint);
            hb_blob_destroy(blob);
            face
        };
        Ok(Self { source: source.clone(), freetype, harfbuzz, axes, size: Cell::new(0), library })
    }

    fn has(&self, flag: FT_Long) -> bool {
        unsafe { (*self.freetype).face_flags & flag != 0 }
    }

    /// Draws a glyph `pixels` tall, `phase` pixels right of a pixel edge.
    pub(crate) fn raster(&self, id: u32, pixels: f64, phase: f64, limit: f64) -> GlyphRaster<GlyphBitmap> {
        if pixels > MAX_PIXELS_PER_EM {
            return GlyphRaster::Oversize;
        }
        if self.has(FT_FACE_FLAG_COLOR)
            && let Some(raster) = self.color_raster(id, pixels, phase, limit)
        {
            return raster;
        }
        if !self.has(FT_FACE_FLAG_SCALABLE) || !self.set_size(pixels) {
            return GlyphRaster::Empty;
        }
        unsafe {
            if FT_Load_Glyph(self.freetype, id, FT_LOAD_NO_HINTING | FT_LOAD_NO_BITMAP) != 0 {
                return GlyphRaster::Empty;
            }
            let slot = &mut *(*self.freetype).glyph;
            if slot.format != FT_GLYPH_FORMAT_OUTLINE || slot.outline.n_points <= 0 {
                return GlyphRaster::Empty;
            }
            self.outline_raster(&mut slot.outline, pixels, phase, limit)
        }
    }

    unsafe fn outline_raster(
        &self,
        outline: &mut FT_Outline,
        pixels: f64,
        phase: f64,
        limit: f64,
    ) -> GlyphRaster<GlyphBitmap> {
        unsafe {
            if self.source.embolden {
                FT_Outline_Embolden(outline, (self.boldness() * pixels * 64.0) as FT_Pos);
            }
            if let Some(matrix) = self.source.matrix() {
                let [xx, xy, yx, yy] = matrix.map(|value| (value * 65536.0) as FT_Fixed);
                FT_Outline_Transform(outline, &FT_Matrix { xx, xy, yx, yy });
            }
            let mut ink = FT_BBox { xMin: 0, yMin: 0, xMax: 0, yMax: 0 };
            FT_Outline_Get_CBox(outline, &mut ink);
            let edges = Placement {
                left: ink.xMin as f64 / 64.0 + phase,
                right: ink.xMax as f64 / 64.0 + phase,
                top: -ink.yMax as f64 / 64.0,
                bottom: -ink.yMin as f64 / 64.0,
            };
            let (left, top, extent) = match edges.padded(limit) {
                Ok(Some(cell)) => cell,
                Ok(None) => return GlyphRaster::Empty,
                Err(()) => return GlyphRaster::Oversize,
            };
            // FreeType's origin is the bottom left corner of the bitmap.
            let bottom = top + f64::from(extent.height);
            FT_Outline_Translate(outline, ((phase - left) * 64.0).round() as FT_Pos, (bottom * 64.0) as FT_Pos);
            let mut coverage = vec![0u8; extent.width as usize * extent.height as usize];
            let bitmap = FT_Bitmap {
                rows: extent.height as _,
                width: extent.width as _,
                pitch: extent.width as _,
                buffer: coverage.as_mut_ptr(),
                num_grays: 256,
                pixel_mode: FT_PIXEL_MODE_GRAY as _,
                palette_mode: 0,
                palette: null_mut(),
            };
            if FT_Outline_Get_Bitmap(self.library.0, outline, &bitmap) != 0 {
                return GlyphRaster::Empty;
            }
            GlyphRaster::Bitmap(GlyphBitmap { extent, left, top, pixels: Pixels::Coverage(coverage) })
        }
    }

    /// `None` if this glyph has no colours.
    fn color_raster(&self, id: u32, pixels: f64, phase: f64, limit: f64) -> Option<GlyphRaster<GlyphBitmap>> {
        let strike = self.strike(pixels);
        let scale = match strike {
            Some(strike) if self.set_strike(strike) => pixels / strike.height,
            None if self.set_size(pixels) => 1.0,
            _ => return None,
        };
        let bitmap = unsafe {
            if FT_Load_Glyph(self.freetype, id, FT_LOAD_COLOR | FT_LOAD_NO_HINTING | FT_LOAD_RENDER) != 0 {
                return None;
            }
            &*(*self.freetype).glyph
        };
        let source = &bitmap.bitmap;
        if source.pixel_mode as u32 != FT_PIXEL_MODE_BGRA as u32 || source.pitch <= 0 {
            return None;
        }
        let (width, rows, stride) = (source.width as usize, source.rows as usize, source.pitch as usize);
        if width == 0 || rows == 0 {
            return Some(GlyphRaster::Empty);
        }
        // Moving a bitmap that needs no resizing by part of a pixel would only blur it.
        let phase = if strike.is_some() { phase } else { 0.0 };
        let (x, y) = (f64::from(bitmap.bitmap_left), f64::from(-bitmap.bitmap_top));
        let spill = spill(1.0 / scale);
        let ink = Placement {
            left: (x - spill) * scale + phase,
            right: (x + width as f64 + spill) * scale + phase,
            top: (y - spill) * scale,
            bottom: (y + rows as f64 + spill) * scale,
        };
        let (left, top, extent) = match ink.padded(limit) {
            Ok(Some(cell)) => cell,
            Ok(None) => return Some(GlyphRaster::Empty),
            Err(()) => return Some(GlyphRaster::Oversize),
        };
        let data = unsafe { std::slice::from_raw_parts(source.buffer, stride * rows) };
        let rgba = |x: usize, y: usize| {
            let at = y * stride + x * 4;
            [data[at + 2], data[at + 1], data[at], data[at + 3]]
        };
        let origin = [(left - phase) / scale - x, top / scale - y];
        let pixels = place([width, rows], rgba, extent, origin, 1.0 / scale);
        Some(GlyphRaster::Bitmap(GlyphBitmap { extent, left, top, pixels: Pixels::Color(pixels) }))
    }

    /// Bitmap fonts come in fixed sizes. Prefers one to shrink.
    fn strike(&self, pixels: f64) -> Option<Strike> {
        if !self.has(FT_FACE_FLAG_COLOR) || !self.has(FT_FACE_FLAG_FIXED_SIZES) {
            return None;
        }
        let strikes = unsafe {
            let face = &*self.freetype;
            std::slice::from_raw_parts(face.available_sizes, face.num_fixed_sizes as usize)
        };
        let strikes = || {
            strikes.iter().enumerate().map(|(index, size)| Strike { index, height: size.y_ppem as f64 / 64.0 })
        };
        let by_height = |a: &Strike, b: &Strike| a.height.total_cmp(&b.height);
        strikes().filter(|strike| strike.height >= pixels).min_by(by_height).or_else(|| strikes().max_by(by_height))
    }

    fn set_strike(&self, strike: Strike) -> bool {
        let size = -1 - strike.index as c_long;
        if self.size.get() == size {
            return true;
        }
        let set = unsafe { FT_Select_Size(self.freetype, strike.index as FT_Int) } == 0;
        self.size.set(if set { size } else { 0 });
        set
    }

    /// The ink of a glyph drawn from a bitmap, in ems. HarfBuzz gives sizes that differ from what is drawn.
    fn bitmap_ink(&self, id: u32) -> Option<Ink> {
        let strike = self.strike(0.0).filter(|&strike| self.set_strike(strike))?;
        let slot = unsafe {
            if FT_Load_Glyph(self.freetype, id, FT_LOAD_COLOR | FT_LOAD_NO_HINTING | FT_LOAD_BITMAP_METRICS_ONLY) != 0 {
                return None;
            }
            &*(*self.freetype).glyph
        };
        if slot.format != FT_GLYPH_FORMAT_BITMAP {
            return None;
        }
        let ems = |pixels: c_int| f64::from(pixels) / strike.height;
        Some(Ink {
            left: ems(slot.bitmap_left),
            right: ems(slot.bitmap_left + slot.bitmap.width as c_int),
            top: ems(slot.bitmap_top),
            bottom: ems(slot.bitmap_top - slot.bitmap.rows as c_int),
        })
    }

    fn set_size(&self, pixels: f64) -> bool {
        let size = ((pixels * 64.0).round() as c_long).max(1);
        if self.size.get() == size {
            return true;
        }
        let set = unsafe { FT_Set_Char_Size(self.freetype, size, size, 72, 72) } == 0;
        self.size.set(if set { size } else { 0 });
        set
    }

    /// How much a synthetic bold thickens strokes, as a part of the font size. The same as FreeType's own.
    fn boldness(&self) -> f64 {
        if self.source.embolden { 1.0 / 24.0 } else { 0.0 }
    }
}

/// One of the sizes in a bitmap font.
#[derive(Clone, Copy)]
struct Strike {
    index: usize,
    height: f64,
}

/// Moves a variable font to the position fontconfig asks for, and reads back where every axis is.
unsafe fn set_axes(library: FT_Library, face: FT_Face, variations: Option<&CStr>) -> Vec<f32> {
    unsafe {
        let mut info = null_mut();
        if FT_Get_MM_Var(face, &mut info) != 0 {
            return Vec::new();
        }
        let axes = std::slice::from_raw_parts((*info).axis, (*info).num_axis as usize);
        let count = axes.len() as FT_UInt;
        let mut position: Vec<FT_Fixed> = axes.iter().map(|axis| axis.def).collect();
        FT_Get_Var_Design_Coordinates(face, count, position.as_mut_ptr());
        for setting in variations.map(CStr::to_string_lossy).iter().flat_map(|text| text.split(',')) {
            let Some((name, value)) = setting.split_once('=') else { continue };
            let Ok(value) = value.trim().parse::<f64>() else { continue };
            for (axis, position) in axes.iter().zip(&mut position) {
                if name.trim().as_bytes() == (axis.tag as u32).to_be_bytes() {
                    *position = ((value * 65536.0) as FT_Fixed).clamp(axis.minimum, axis.maximum);
                }
            }
        }
        FT_Set_Var_Design_Coordinates(face, count, position.as_ptr());
        FT_Done_MM_Var(library, info);
        position.into_iter().map(|value| (value as f64 / 65536.0) as f32).collect()
    }
}

/// A font at one size. HarfBuzz counts in `1 / unit` of a logical pixel.
pub(crate) struct SizedFace {
    pub(crate) face: Rc<Face>,
    pub(crate) harfbuzz: *mut hb_font_t,
    size: f64,
    unit: f64,
}

impl Drop for SizedFace {
    fn drop(&mut self) {
        unsafe { hb_font_destroy(self.harfbuzz) };
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Ink {
    pub(crate) left: f64,
    pub(crate) right: f64,
    /// Above the baseline.
    pub(crate) top: f64,
    pub(crate) bottom: f64,
}

impl SizedFace {
    pub(crate) fn new(face: Rc<Face>, size: f64) -> Self {
        // A power of two, so that sums of advances stay exact. The em must fit an `i32`.
        let mut unit = 65536.0;
        while size * unit > f64::from(1 << 30) {
            unit /= 2.0;
        }
        let harfbuzz = unsafe {
            let font = hb_font_create(face.harfbuzz);
            hb_ot_font_set_funcs(font);
            let scale = (size * unit).round() as c_int;
            hb_font_set_scale(font, scale, scale);
            if !face.axes.is_empty() {
                hb_font_set_var_coords_design(font, face.axes.as_ptr(), face.axes.len() as c_uint);
            }
            font
        };
        Self { face, harfbuzz, size, unit }
    }

    pub(crate) fn logical(&self, position: hb_position_t) -> f64 {
        f64::from(position) / self.unit
    }

    /// The ascent and descent of the font, both positive.
    pub(crate) fn line_extents(&self) -> (f64, f64) {
        let mut extents = unsafe { std::mem::zeroed::<hb_font_extents_t>() };
        unsafe { hb_font_get_h_extents(self.harfbuzz, &mut extents) };
        (self.logical(extents.ascender), -self.logical(extents.descender))
    }

    /// The ink of one glyph around its own origin.
    pub(crate) fn ink(&self, id: u32) -> Option<Ink> {
        if let Some(ink) = self.face.bitmap_ink(id) {
            let size = self.size;
            return Some(Ink {
                left: ink.left * size,
                right: ink.right * size,
                top: ink.top * size,
                bottom: ink.bottom * size,
            });
        }
        let mut extents = hb_glyph_extents_t { x_bearing: 0, y_bearing: 0, width: 0, height: 0 };
        if unsafe { hb_font_get_glyph_extents(self.harfbuzz, id, &mut extents) } == 0
            || extents.width == 0
            || extents.height == 0
        {
            return None;
        }
        let bold = self.face.boldness() * self.size;
        let left = self.logical(extents.x_bearing);
        let top = self.logical(extents.y_bearing);
        let ink = Ink {
            left,
            right: left + self.logical(extents.width) + bold,
            top: top + bold,
            bottom: top + self.logical(extents.height),
        };
        let Some([xx, xy, yx, yy]) = self.face.source.matrix() else { return Some(ink) };
        let corners = [(ink.left, ink.top), (ink.left, ink.bottom), (ink.right, ink.top), (ink.right, ink.bottom)]
            .map(|(x, y)| (xx * x + xy * y, yx * x + yy * y));
        Some(Ink {
            left: corners.iter().map(|corner| corner.0).fold(f64::INFINITY, f64::min),
            right: corners.iter().map(|corner| corner.0).fold(f64::NEG_INFINITY, f64::max),
            top: corners.iter().map(|corner| corner.1).fold(f64::NEG_INFINITY, f64::max),
            bottom: corners.iter().map(|corner| corner.1).fold(f64::INFINITY, f64::min),
        })
    }
}

enum Pixels {
    /// One byte each. The UI tints these with the text colour.
    Coverage(Vec<u8>),
    /// Premultiplied RGBA.
    Color(Vec<u8>),
}

/// A drawn glyph. FreeType must load the outline to measure it, so drawing it later would load it twice.
pub(crate) struct GlyphBitmap {
    extent: Extent,
    left: f64,
    top: f64,
    pixels: Pixels,
}

impl GlyphBitmap {
    /// Copies the glyph into a wider image, `at` bytes from its start.
    fn copy(&self, pixels: &mut [u8], stride: usize, at: usize) {
        let width = self.extent.width as usize;
        for row in 0..self.extent.height as usize {
            let out = &mut pixels[at + row * stride..][..width * 4];
            match &self.pixels {
                Pixels::Coverage(coverage) => {
                    for (out, &value) in out.chunks_exact_mut(4).zip(&coverage[row * width..]) {
                        out.fill(value);
                    }
                }
                Pixels::Color(color) => out.copy_from_slice(&color[row * width * 4..][..width * 4]),
            }
        }
    }
}

impl GlyphPlan for GlyphBitmap {
    const SLOT: NativeSlot<Self> = unsafe { NativeSlot::new(0x5c1e_90d2_7ab3_4f61, 0x8e37_c40b_19fd_a256) };

    fn extent(&self) -> Extent {
        self.extent
    }

    fn origin(&self) -> (f64, f64) {
        (self.left, self.top)
    }

    fn colored(&self) -> bool {
        matches!(self.pixels, Pixels::Color(_))
    }

    fn draw(&self, pixels: &mut [u8]) -> Result<()> {
        self.copy(pixels, self.extent.width as usize * 4, 0);
        Ok(())
    }

    fn draw_row(row: &mut [u8], extent: Extent, glyphs: &[(u32, &Self)]) -> Result<()> {
        row.fill(0);
        let stride = extent.width as usize * 4;
        for (x, glyph) in glyphs {
            glyph.copy(row, stride, stride + *x as usize * 4);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fonts::FontList;
    use sunglint_host_common::text_api::{FontSpec, FontStyle};

    const LIMIT: f64 = 4096.0;

    fn source() -> FaceSource {
        let families = vec!["sans-serif".encode_utf16().collect()];
        let spec = FontSpec {
            families, locale: Vec::new(), size: 40.0, weight: 400, stretch: 5, style: FontStyle::Normal, small_caps: false,
        };
        FontList::find(&spec).unwrap().source(0).unwrap().clone()
    }

    fn glyph(face: &Face, c: char) -> u32 {
        unsafe { FT_Get_Char_Index(face.freetype, u32::from(c) as FT_ULong) }
    }

    fn draw(face: &Face, c: char) -> (GlyphBitmap, u64) {
        let GlyphRaster::Bitmap(bitmap) = face.raster(glyph(face, c), 40.0, 0.0, LIMIT) else { panic!("{c} has ink") };
        let Pixels::Coverage(coverage) = &bitmap.pixels else { panic!("{c} has no colours") };
        let total = coverage.iter().map(|&value| u64::from(value)).sum();
        (bitmap, total)
    }

    #[test]
    fn a_synthetic_bold_or_slant_changes_the_drawing_and_its_measured_ink_alike() {
        let plain = Face::open(&source()).unwrap();
        for (embolden, slant) in [(false, 0.0), (true, 0.0), (false, 0.2), (true, 0.2)] {
            let matrix = (slant != 0.0).then(|| [1.0, slant, 0.0, 1.0].map(f64::to_bits));
            let face = Face::open(&FaceSource { embolden, matrix, ..source() }).unwrap();
            let sized = SizedFace::new(face.clone(), 40.0);
            for c in ['H', 'l', 'g', 'o'] {
                let (bitmap, total) = draw(&face, c);
                let (upright, thin) = draw(&plain, c);
                assert_eq!(total > thin * 11 / 10, embolden, "{c}");
                assert!(slant == 0.0 || bitmap.extent.width > upright.extent.width, "{c}");
                let ink = sized.ink(glyph(&face, c)).unwrap();
                // One clear pixel on each side, and at most one more from rounding.
                for (drawn, measured) in [
                    (bitmap.left, ink.left),
                    (-bitmap.left - f64::from(bitmap.extent.width), -ink.right),
                    (bitmap.top, -ink.top),
                    (-bitmap.top - f64::from(bitmap.extent.height), ink.bottom),
                ] {
                    assert!(drawn > measured - 2.6, "{c}: {drawn} is outside {measured}");
                    // A slanted box is wider than the letter in it.
                    assert!(slant != 0.0 || drawn <= measured, "{c}: {drawn} is far inside {measured}");
                }
            }
        }
    }

    #[test]
    fn shaping_and_drawing_read_the_same_font_of_a_collection() {
        // The Chinese, Japanese and Korean fonts often share a file, and draw these characters differently.
        let font = |c| {
            let families = vec!["sans-serif".encode_utf16().collect()];
            let spec = FontSpec {
                families, locale: Vec::new(), size: 16.0, weight: 400, stretch: 5, style: FontStyle::Normal, small_caps: false,
            };
            let fonts = FontList::find(&spec).unwrap();
            fonts.source(fonts.choose(&crate::itemize::Cluster { chars: vec![c], emoji: false })).unwrap().clone()
        };
        let collection = font('直');
        let faces: Vec<_> =
            (0..5).map_while(|index| Face::open(&FaceSource { index, ..collection.clone() }).ok()).collect();
        for face in &faces {
            let sized = SizedFace::new(face.clone(), 16.0);
            for c in ['直', '骨', '角', '令'] {
                let mut shaped = 0;
                unsafe { hb_font_get_nominal_glyph(sized.harfbuzz, u32::from(c), &mut shaped) };
                assert_eq!(shaped, glyph(face, c), "{c} in {:?}", face.source);
            }
        }
    }

    #[test]
    fn equal_sources_share_a_face_until_the_last_user_leaves() {
        let face = Face::open(&source()).unwrap();
        assert!(Rc::ptr_eq(&face, &Face::open(&source()).unwrap()));
        assert_eq!(Rc::strong_count(&face), 1, "the cache does not keep fonts open");
    }

    #[test]
    fn a_size_that_overflows_harfbuzz_units_is_still_measured() {
        let face = Face::open(&source()).unwrap();
        let id = glyph(&face, 'H');
        let one = SizedFace::new(face.clone(), 1.0).ink(id).unwrap();
        for size in [16.0, 20_000.0, 5_000_000.0] {
            let ink = SizedFace::new(face.clone(), size).ink(id).unwrap();
            assert!((ink.right / size / one.right - 1.0).abs() < 0.01, "{size}");
        }
    }
}
