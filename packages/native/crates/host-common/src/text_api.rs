//! The Node-API surface for text, shared by every host. A host supplies a [`PlatformFont`], and a
//! [`GlyphFont`] if its shaper can hand out single glyphs.

use std::ffi::c_void;
use std::ops::Range;
use std::ptr::{NonNull, null_mut};
use std::rc::Rc;

use sunglint_text_core::{GlyphRun, PlatformShaper};
use napi_sys::*;

use crate::js::{NativeSlot, Object, boolean, count, element, named, number, single_line, wide_string};
use crate::node_api::{Call, Result, byte_array, check, method, typed_array, value};
use crate::text_core_napi as core;
use crate::text_measurement::{self as measurement, PlatformFont};

const MAX_BITMAP_DIMENSION: u32 = 16384;
const MAX_LAYER_DIMENSION: u32 = 2048;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum FontStyle {
    Normal,
    Italic,
    Oblique,
}

pub struct FontSpec {
    pub families: Vec<Vec<u16>>,
    pub locale: Vec<u16>,
    pub size: f64,
    /// 1 to 1000.
    pub weight: u32,
    /// 1 to 9, where 5 is normal.
    pub stretch: u32,
    pub style: FontStyle,
    pub small_caps: bool,
}

/// The glyphs of one line, and which of them share a run.
#[derive(Default)]
pub struct LineGlyphs {
    pub glyphs: GlyphRun,
    pub ranges: Vec<Range<usize>>,
}

#[derive(Clone, Copy)]
pub struct Extent {
    pub width: u32,
    pub height: u32,
}

impl Extent {
    pub fn bytes(self) -> usize {
        self.width as usize * self.height as usize * 4
    }
}

pub enum GlyphRaster<P> {
    Empty,
    Oversize,
    Bitmap(P),
}

/// A glyph whose size is known and whose pixels are drawn on demand.
pub trait GlyphPlan: Sized + 'static {
    const SLOT: NativeSlot<Self>;
    fn extent(&self) -> Extent;
    /// The top left corner in device pixels, relative to the baseline.
    fn origin(&self) -> (f64, f64);
    fn colored(&self) -> bool;
    /// Draw premultiplied RGBA into zeroed or stale pixels.
    fn draw(&self, pixels: &mut [u8]) -> Result<()>;
    /// Draw glyphs next to each other. Each comes with the left edge of its ink, and all start at row 1.
    fn draw_row(row: &mut [u8], extent: Extent, glyphs: &[(u32, &Self)]) -> Result<()>;
}

pub trait GlyphFont: PlatformFont {
    type Plan: GlyphPlan;
    /// `None` if the line cannot be drawn glyph by glyph.
    fn glyph_runs(&self, text: &[u16], rtl: bool) -> Result<Option<Rc<LineGlyphs>>>;
    /// Each key is a glyph ID times [`sunglint_text_core::SUBPIXEL_PHASES`], plus the phase.
    fn glyph_plans(&self, face: usize, keys: &[u32], scale: f64, limit: f64) -> Result<Vec<GlyphRaster<Self::Plan>>>;
    fn glyph_bitmap(&self, face: usize, id: u16, scale: f64, phase: f64, limit: f64) -> Result<GlyphRaster<Self::Plan>>;
}

macro_rules! methods {
    ($bound:ident; $($name:literal $count:literal $callback:expr;)*) => {
        vec![$({
            unsafe extern "C" fn entry<F: $bound>(env: napi_env, info: napi_callback_info) -> napi_value
            where
                for<'a> &'a F: PlatformShaper<FontKey = ()>,
            {
                F::scoped(|| Call::<$count>::dispatch(env, info, $callback))
            }
            method($name, entry::<F>)
        }),*]
    };
}

pub fn text_methods<F: PlatformFont>() -> Vec<napi_property_descriptor>
where
    for<'a> &'a F: PlatformShaper<FontKey = ()>,
{
    methods![PlatformFont;
        c"createTextFont" 1 create_font::<F>;
        c"measureText" 4 measurement::measure::<F, true>;
        c"measureTextWidth" 4 measurement::measure::<F, false>;
        c"measureTextWidths" 4 measurement::measure_many::<F, false>;
        c"measureTextMetrics" 4 measurement::measure_many::<F, true>;
        c"measureTextCarets" 3 measurement::carets::<F>;
        c"clearTextCaches" 0 measurement::clear_caches::<F>;
        c"shrinkTextCaches" 1 measurement::shrink_caches::<F>;
        c"prepareNativeText" 3 core::prepare_text::<F>;
        c"prepareNativeTextInto" 4 core::prepare_text_into::<F>;
        c"countNativeTextLines" 3 core::count_lines::<F>;
        c"wrapNativeText" 4 core::wrap_text::<F>;
        c"wrapNativeTextInto" 5 core::wrap_text_into::<F>;
        c"wrapNativeEditorText" 3 core::wrap_editor::<F>;
        c"prepareNativeParagraph" 7 core::prepare_paragraph::<F>;
        c"prepareNativeParagraphFromEdit" 12 core::prepare_paragraph_from_edit::<F>;
        c"paragraphWidthAtMost" 2 core::paragraph_width_at_most::<F>;
        c"wrapNativeParagraph" 5 core::wrap_paragraph::<F>;
        c"wrapNativeParagraphInto" 10 core::wrap_paragraph_into::<F>;
        c"wrapNativeParagraphRange" 6 core::wrap_paragraph_range::<F>;
        c"registerAtlasGlyphs" 7 core::register_atlas_glyphs::<F>;
        c"unregisterAtlasPage" 2 core::unregister_atlas_page;
        c"clearAtlasGlyphs" 1 core::clear_atlas_glyphs;
        c"emitPreparedTextLines" 9 core::emit_prepared_text_lines::<F>;
    ]
}

/// The presence of these tells the UI to draw text from an atlas of single glyphs.
pub fn glyph_methods<F: GlyphFont>() -> Vec<napi_property_descriptor>
where
    for<'a> &'a F: PlatformShaper<FontKey = ()>,
{
    methods![GlyphFont;
        c"shapeTextGlyphs" 3 shape_glyphs::<F>;
        c"prepareGlyphWords" 2 core::prepare_glyph_words::<F>;
        c"rasterizeGlyph" 6 glyph::<F, false>;
        c"prepareGlyph" 6 glyph::<F, true>;
        c"prepareGlyphs" 5 prepare_glyphs::<F>;
        c"rasterizeGlyphBatch" 2 rasterize_glyph_batch::<F::Plan>;
    ]
}

fn create_font<F: PlatformFont>(call: Call<1>) -> Result<napi_value> {
    let env = call.env;
    let object = call.args[0];
    let names = named(env, object, c"families")?;
    let families = (0..count(env, names)?)
        .map(|index| wide_string(env, element(env, names, index)?))
        .collect::<Result<_>>()?;
    let size = number(env, named(env, object, c"size")?)?;
    if size < 0.0 {
        return Err("Font size must be nonnegative.".into());
    }
    let style = wide_string(env, named(env, object, c"style")?)?;
    let font = F::new(FontSpec {
        families,
        locale: wide_string(env, named(env, object, c"locale")?)?,
        size,
        weight: number(env, named(env, object, c"weight")?)?.clamp(1.0, 1000.0).round() as u32,
        stretch: number(env, named(env, object, c"stretch")?)?.clamp(1.0, 9.0) as u32,
        style: match String::from_utf16_lossy(&style).as_str() {
            "italic" => FontStyle::Italic,
            "oblique" => FontStyle::Oblique,
            _ => FontStyle::Normal,
        },
        small_caps: boolean(env, named(env, object, c"smallCaps")?)?,
    })?;
    let handle = Object::new(env)?.handle;
    check(unsafe { napi_type_tag_object(env, handle, &F::TAG) }, "tag native font")?;
    let data = Box::into_raw(Box::new(font));
    let status = unsafe { napi_wrap(env, handle, data.cast(), Some(finalize_font::<F>), null_mut(), null_mut()) };
    if let Err(error) = check(status, "wrap native font") {
        unsafe { drop(Box::from_raw(data)) };
        return Err(error);
    }
    Ok(handle)
}

unsafe extern "C" fn finalize_font<F: PlatformFont>(_: napi_env, data: *mut c_void, _: *mut c_void) {
    F::scoped(|| unsafe { drop(Box::from_raw(data.cast::<F>())) });
}

/// The handle keeps the font alive, so use the pointer only while the handle is in scope.
pub fn unwrap_font<F: PlatformFont>(env: napi_env, handle: napi_value) -> Result<NonNull<F>> {
    let mut tagged = false;
    check(
        unsafe { napi_check_object_type_tag(env, handle, &F::TAG, &mut tagged) },
        "check native font type",
    )?;
    if !tagged {
        return Err("Expected a native text font.".into());
    }
    let mut data = null_mut();
    check(unsafe { napi_unwrap(env, handle, &mut data) }, "unwrap native font")?;
    NonNull::new(data.cast::<F>()).ok_or_else(|| "The native font data is missing.".into())
}

pub fn dimension(env: napi_env, input: napi_value) -> Result<u32> {
    let size = number(env, input)?;
    if !(1.0..=f64::from(MAX_BITMAP_DIMENSION)).contains(&size) || size.fract() != 0.0 {
        return Err("Invalid bitmap dimension.".into());
    }
    Ok(size as u32)
}

fn shape_glyphs<F: GlyphFont>(call: Call<3>) -> Result<napi_value> {
    let env = call.env;
    let [handle, text, rtl] = call.args;
    let text = single_line(env, text)?;
    let rtl = boolean(env, rtl)?;
    let Some(runs) = unsafe { unwrap_font::<F>(env, handle)?.as_ref() }.glyph_runs(&text, rtl)? else {
        return value("create unsupported glyph runs result", |out| unsafe { napi_get_undefined(env, out) });
    };
    let array = value("create glyph runs array", |out| unsafe {
        napi_create_array_with_length(env, runs.ranges.len(), out)
    })?;
    for (index, range) in runs.ranges.iter().enumerate() {
        let run = &runs.glyphs[range.clone()];
        let object = Object::new(env)?;
        object.number(c"face", f64::from(run[0].face))?;
        let length = run.len() * 4;
        let glyphs = typed_array(env, TypedarrayType::float64_array, length, length * size_of::<f64>(), |output| {
            let words = run.iter().flat_map(|g| [f64::from(g.glyph_id), g.x, g.y, f64::from(g.utf16_index)]);
            for (slot, word) in output.chunks_exact_mut(size_of::<f64>()).zip(words) {
                slot.copy_from_slice(&word.to_ne_bytes());
            }
            Ok(())
        })?;
        object.set(c"glyphs", glyphs)?;
        check(unsafe { napi_set_element(env, array, index as u32, object.handle) }, "set glyph run")?;
    }
    Ok(array)
}

fn glyph<F: GlyphFont, const DEFER: bool>(call: Call<6>) -> Result<napi_value> {
    let env = call.env;
    let [handle, face, glyph, scale, phase, limit] = call.args;
    let face = number(env, face)?;
    let glyph = number(env, glyph)?;
    let scale = number(env, scale)?;
    let phase = number(env, phase)?;
    let limit = dimension(env, limit)?;
    if !(0.0..=f64::from(u32::MAX)).contains(&face)
        || face.fract() != 0.0
        || !(0.0..=f64::from(u16::MAX)).contains(&glyph)
        || glyph.fract() != 0.0
        || scale <= 0.0
        || !(0.0..1.0).contains(&phase)
    {
        return Err("Invalid glyph rasterization parameters.".into());
    }
    let font = unsafe { unwrap_font::<F>(env, handle)?.as_ref() };
    glyph_value::<_, DEFER>(env, font.glyph_bitmap(face as usize, glyph as u16, scale, phase, f64::from(limit))?)
}

fn prepare_glyphs<F: GlyphFont>(call: Call<5>) -> Result<napi_value> {
    let env = call.env;
    let [handle, face, _, scale, limit] = call.args;
    let face = number(env, face)?;
    let scale = number(env, scale)?;
    let limit = dimension(env, limit)?;
    if !(0.0..=f64::from(u32::MAX)).contains(&face) || face.fract() != 0.0 || scale <= 0.0 {
        return Err("Invalid glyph batch parameters.".into());
    }
    let font = unsafe { unwrap_font::<F>(env, handle)?.as_ref() };
    let keys = unsafe { call.array::<u32>(2, TypedarrayType::uint32_array)? };
    if keys.iter().any(|key| key / sunglint_text_core::SUBPIXEL_PHASES > u32::from(u16::MAX)) {
        return Err("Invalid glyph ID.".into());
    }
    let plans = font.glyph_plans(face as usize, keys, scale, f64::from(limit))?;
    let array = value("create glyph plans", |out| unsafe {
        napi_create_array_with_length(env, plans.len(), out)
    })?;
    for (index, glyph) in plans.into_iter().enumerate() {
        let plan = glyph_value::<_, true>(env, glyph)?;
        check(unsafe { napi_set_element(env, array, index.try_into()?, plan) }, "set glyph plan")?;
    }
    Ok(array)
}

fn glyph_value<P: GlyphPlan, const DEFER: bool>(env: napi_env, glyph: GlyphRaster<P>) -> Result<napi_value> {
    match glyph {
        GlyphRaster::Empty => value("create empty glyph result", |out| unsafe { napi_get_null(env, out) }),
        GlyphRaster::Oversize => value("create oversized glyph result", |out| unsafe { napi_get_undefined(env, out) }),
        GlyphRaster::Bitmap(plan) => {
            let extent = plan.extent();
            let (left, top) = plan.origin();
            let result = Object::new(env)?;
            result.number(c"left", left)?;
            result.number(c"top", top)?;
            result.number(c"width", f64::from(extent.width))?;
            result.number(c"height", f64::from(extent.height))?;
            result.boolean(c"colored", plan.colored())?;
            if DEFER {
                P::SLOT.attach(env, result.handle, plan)?;
            } else {
                result.set(c"pixels", byte_array(env, extent.bytes(), |pixels| plan.draw(pixels))?)?;
            }
            Ok(result.handle)
        }
    }
}

/// A layer contains disjoint padded cells. Each output rectangle is exactly
/// one row of adjacent cells. Neither another layer nor a gap may be written.
fn rasterize_glyph_batch<P: GlyphPlan>(call: Call<2>) -> Result<napi_value> {
    let env = call.env;
    let mut glyphs = Vec::new();
    let mut bytes = 0usize;
    for index in 0..count(env, call.args[0])? {
        let handle = element(env, call.args[0], index)?;
        let plan = P::SLOT.get(env, handle)?.ok_or("Expected a native glyph plan.")?;
        // The local handle roots this immutable plan for the entire call.
        let glyph = unsafe { plan.as_ref() };
        let extent = glyph.extent();
        bytes = bytes
            .checked_add((extent.width + 2) as usize * (extent.height + 2) as usize * 4)
            .filter(|n| *n <= (MAX_LAYER_DIMENSION * MAX_LAYER_DIMENSION * 4) as usize)
            .ok_or("Glyph batch exceeds an atlas layer.")?;
        glyphs.push(glyph);
    }
    let rows = unsafe { call.array::<u32>(1, TypedarrayType::uint32_array)? };
    if rows.len() % 4 != 0 {
        return Err("Invalid glyph rectangles.".into());
    }
    byte_array(env, bytes, |out| draw_rows(&glyphs, rows, out))
}

fn draw_rows<P: GlyphPlan>(mut glyphs: &[&P], rows: &[u32], mut pixels: &mut [u8]) -> Result<()> {
    let mut cells = Vec::new();
    for rect in rows.chunks_exact(4) {
        let extent = Extent { width: rect[2], height: rect[3] };
        if !(3..=MAX_LAYER_DIMENSION).contains(&extent.width)
            || !(3..=MAX_LAYER_DIMENSION).contains(&extent.height)
            || extent.bytes() > pixels.len()
        {
            return Err("Invalid glyph row extent.".into());
        }
        let (row, rest) = pixels.split_at_mut(extent.bytes());
        pixels = rest;
        cells.clear();
        let mut x = 0;
        while x < extent.width {
            let (&glyph, tail) = glyphs.split_first().ok_or("Missing glyph plan.")?;
            let width = glyph.extent().width + 2;
            if glyph.extent().height + 2 != extent.height || width > extent.width - x {
                return Err("Glyph plans do not tile the requested row.".into());
            }
            cells.push((x + 1, glyph));
            x += width;
            glyphs = tail;
        }
        P::draw_row(row, extent, &cells)?;
        // Duplicate the four edges only after the platform has finished using the buffer.
        let stride = extent.width as usize * 4;
        let last = row.len() - stride;
        for (left, glyph) in &cells {
            let (start, end) = (*left as usize * 4, (*left + glyph.extent().width) as usize * 4);
            for line in row[stride..last].chunks_exact_mut(stride) {
                line.copy_within(start..start + 4, start - 4);
                line.copy_within(end - 4..end, end);
            }
        }
        row.copy_within(stride..stride * 2, 0);
        row.copy_within(last - stride..last, last);
    }
    if !glyphs.is_empty() || !pixels.is_empty() {
        return Err("Unconsumed glyph plans.".into());
    }
    Ok(())
}
