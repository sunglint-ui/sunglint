use std::cell::{Cell, OnceCell, RefCell};
use std::ptr::{self, NonNull};
use std::rc::Rc;
use std::sync::atomic::{AtomicU64, Ordering};

use objc2_core_foundation::{
    CFArray, CFAttributedString, CFBoolean, CFDictionary, CFMutableDictionary, CFNumber, CFRange,
    CFRetained, CFSet, CFString, CFType, CGPoint, CGRect, kCFTypeSetCallBacks,
};
use objc2_core_graphics::{CGAffineTransformIdentity, CGAffineTransformMake, CGContext};
use objc2_core_text::{
    CTFont, CTFontDescriptor, CTFontOrientation, CTFontSymbolicTraits, CTFontUIFontType, CTLine,
    CTParagraphStyle, CTParagraphStyleSetting, CTParagraphStyleSpecifier, CTRun, CTRunStatus,
    CTWritingDirection, kCTFontAttributeName, kCTFontCascadeListAttribute,
    kCTFontFamilyNameAttribute, kCTFontFeatureSettingsAttribute, kCTFontNameAttribute,
    kCTFontSymbolicTrait, kCTFontTraitsAttribute, kCTFontWeightTrait, kCTFontWidthTrait,
    kCTForegroundColorFromContextAttributeName, kCTKernAttributeName, kCTLanguageAttributeName,
    kCTParagraphStyleAttributeName,
};

use crate::bitmap::{draw_rgba, rect};
use crate::js::NativeSlot;
use crate::node_api::Result;
use crate::shaped_lines::{FontLines, LineBudget};
use crate::text_api::{Extent, FontSpec, FontStyle, GlyphFont, GlyphPlan, GlyphRaster, LineGlyphs};
use crate::text_measurement::Metrics;
use sunglint_text_core::{GlyphRun, PlatformShaper, PositionedGlyph, RunMetrics, ShapedRun};

unsafe extern "C" {
    static NSFontWeightUltraLight: f64;
    static NSFontWeightThin: f64;
    static NSFontWeightLight: f64;
    static NSFontWeightRegular: f64;
    static NSFontWeightMedium: f64;
    static NSFontWeightSemibold: f64;
    static NSFontWeightBold: f64;
    static NSFontWeightHeavy: f64;
    static NSFontWeightBlack: f64;
}

type Attributes = CFDictionary<CFString, CFType>;

// Metrics, carets and both command encoders consume the same immutable
// Core Text line. Only a glyph consumer materializes its resolved runs.
struct ShapedLine {
    line: CFRetained<CTLine>,
    /// Where the line begins in Core Text's coordinates. Everything handed out counts from here.
    left: f64,
    advance: OnceCell<f64>,
    ink: OnceCell<Metrics>,
    runs: OnceCell<Option<Rc<LineGlyphs>>>,
}

impl std::ops::Deref for ShapedLine {
    type Target = CTLine;
    fn deref(&self) -> &CTLine {
        &self.line
    }
}

thread_local! {
    static LINES: RefCell<LineBudget<Rc<ShapedLine>>> = const { RefCell::new(LineBudget::new()) };
}

pub(crate) fn clear_line_cache() -> usize {
    LINES.with_borrow_mut(LineBudget::clear)
}

pub(crate) fn shrink_line_cache(level: u32) -> usize {
    LINES.with_borrow_mut(|budget| budget.shrink(level))
}

static NEXT_FONT_ID: AtomicU64 = AtomicU64::new(1);

pub(crate) struct Font {
    id: u64,
    font: CFRetained<CTFont>,
    empty_size: bool,
    attributes: [[CFRetained<Attributes>; 2]; 2],
    glyph_faces: RefCell<Vec<CFRetained<CTFont>>>,
    lines: FontLines<Rc<ShapedLine>>,
    base_metrics: Cell<Option<(f64, f64)>>,
    ascii_fits_vertical: Cell<Option<bool>>,
}

impl Font {
    pub(crate) fn new(spec: FontSpec) -> Result<Self> {
        let locale = if spec.locale.is_empty() {
            None
        } else {
            Some(utf16(&spec.locale)?)
        };
        let font = make_font(&spec, locale.as_deref())?;
        let attributes = [
            line_attributes(&font, locale.as_deref(), CTWritingDirection::LeftToRight),
            line_attributes(&font, locale.as_deref(), CTWritingDirection::RightToLeft),
        ];
        Ok(Self {
            id: NEXT_FONT_ID.fetch_add(1, Ordering::Relaxed),
            font,
            empty_size: spec.size == 0.0,
            attributes,
            glyph_faces: RefCell::new(Vec::new()),
            lines: FontLines::new(&LINES),
            base_metrics: Cell::new(None),
            ascii_fits_vertical: Cell::new(None),
        })
    }

    pub(crate) fn id(&self) -> u64 {
        self.id
    }

    pub(crate) fn base_extents(&self) -> (f64, f64) {
        if let Some(extents) = self.base_metrics.get() {
            return extents;
        }
        let extents = if self.empty_size {
            (0.0, 0.0)
        } else if let Ok(m) = self.measure(&[u16::from(b'H'), u16::from(b'g')], false, true, true) {
            (m.font_ascent.max(m.ascent), m.font_descent.max(m.descent))
        } else {
            unsafe { (self.font.ascent(), self.font.descent()) }
        };
        self.base_metrics.set(Some(extents));
        extents
    }

    /// Lazily proves once per font whether every printable ASCII character (`0x20..=0x7E`,
    /// including common ASCII ligatures) renders in the primary font with vertical metrics
    /// strictly within `base_extents()`. When `true`, callers can skip per-word `CTLineGetImageBounds`.
    pub(crate) fn ascii_fits_base_vertical(&self) -> bool {
        if let Some(fits) = self.ascii_fits_vertical.get() {
            return fits;
        }
        let fits = if self.empty_size {
            true
        } else {
            let (base_ascent, base_descent) = self.base_extents();
            let (font_ascent, font_descent) = unsafe { (self.font.ascent(), self.font.descent()) };
            if font_ascent > base_ascent || font_descent > base_descent {
                false
            } else {
                const LIG_SUFFIX: &[u8] = b" fi fl ff ffi ffl ft st";
                let mut probe = [0u16; 95 + LIG_SUFFIX.len()];
                for i in 0..95 {
                    probe[i] = (0x20 + i) as u16;
                }
                for (i, &b) in LIG_SUFFIX.iter().enumerate() {
                    probe[95 + i] = u16::from(b);
                }
                if let Ok(line) = shape_line(&probe, &self.attributes[0][1]) {
                    let mut ascent: f64 = 0.0;
                    let mut descent: f64 = 0.0;
                    let _ = unsafe {
                        line.typographic_bounds(&mut ascent, &mut descent, ptr::null_mut())
                    };
                    let ink = unsafe { line.image_bounds(None) };
                    let metrics_ok = ascent <= base_ascent
                        && descent <= base_descent
                        && !ink.is_empty()
                        && ink.max().y <= base_ascent
                        && -ink.min().y <= base_descent;
                    if metrics_ok {
                        let runs = unsafe {
                            CFRetained::cast_unchecked::<CFArray<CTRun>>(line.glyph_runs())
                        };
                        let mut primary_only = !runs.is_empty();
                        for run in runs.iter() {
                            if unsafe { run.status() }.contains(CTRunStatus::HasNonIdentityMatrix) {
                                primary_only = false;
                                break;
                            }
                            let attributes = unsafe {
                                CFRetained::cast_unchecked::<Attributes>(run.attributes())
                            };
                            let same_face = attributes
                                .get(unsafe { kCTFontAttributeName })
                                .and_then(|value| value.downcast::<CTFont>().ok())
                                .is_some_and(|face| face == self.font);
                            if !same_face {
                                primary_only = false;
                                break;
                            }
                        }
                        primary_only
                    } else {
                        false
                    }
                } else {
                    false
                }
            }
        };
        self.ascii_fits_vertical.set(Some(fits));
        fits
    }

    fn shape(&self, text: &[u16], rtl: bool, kerning: bool) -> Result<Rc<ShapedLine>> {
        let attributes = &self.attributes[usize::from(rtl)][usize::from(kerning)];
        self.lines.get_or_shape(text, rtl, kerning, || {
            let line = shape_line(text, attributes)?;
            Ok(Rc::new(ShapedLine {
                left: if rtl { left_edge(&line) } else { 0.0 },
                line,
                advance: OnceCell::new(),
                ink: OnceCell::new(),
                runs: OnceCell::new(),
            }))
        })
    }

    pub(crate) fn measure(
        &self,
        text: &[u16],
        rtl: bool,
        kerning: bool,
        bounds: bool,
    ) -> Result<Metrics> {
        if self.empty_size {
            return Ok(Metrics::default());
        }
        let line = self.shape(text, rtl, kerning)?;
        Ok(line_metrics(&line, self.bounds(bounds)))
    }

    fn bounds(&self, needed: bool) -> Option<(f64, f64)> {
        needed.then(|| unsafe { (self.font.ascent(), self.font.descent()) })
    }

    // Distances from the logical leading edge of the same shaped line used by drawing.
    pub(crate) fn caret_advances(&self, text: &[u16], rtl: bool) -> Result<Vec<f64>> {
        let mut stops = vec![0.0; text.len() + 1];
        if self.empty_size || text.is_empty() {
            return Ok(stops);
        }
        let line = self.shape(text, rtl, true)?;
        let width = advance(&line);
        // Fast path: single monotonic 1:1 LTR run reads all kerned glyph x-positions in one
        // stack-allocated CTRunGetPositions call instead of N CTLineGetOffsetForStringIndex FFI calls.
        if !rtl && text.len() <= 64 {
            let runs = unsafe { CFRetained::cast_unchecked::<CFArray<CTRun>>(line.glyph_runs()) };
            if runs.len() == 1 {
                if let Some(run) = runs.iter().next() {
                    let count = unsafe { run.glyph_count() };
                    if count == text.len() as isize
                        && !unsafe { run.status() }.intersects(
                            CTRunStatus::RightToLeft
                                | CTRunStatus::NonMonotonic
                                | CTRunStatus::HasNonIdentityMatrix,
                        )
                    {
                        let n = count as usize;
                        let range = CFRange { location: 0, length: count };
                        let mut indices = [0isize; 64];
                        unsafe {
                            run.string_indices(range, NonNull::new(indices.as_mut_ptr()).unwrap());
                        }
                        if indices[..n].iter().enumerate().all(|(i, &idx)| idx == i as isize) {
                            let mut positions = [CGPoint::new(0.0, 0.0); 64];
                            unsafe {
                                run.positions(range, NonNull::new(positions.as_mut_ptr()).unwrap());
                            }
                            for i in 1..n {
                                stops[i] = positions[i].x;
                            }
                            stops[n] = width;
                            return Ok(stops);
                        }
                    }
                }
            }
        }
        for (i, stop) in stops.iter_mut().enumerate().take(text.len()).skip(1) {
            let x = unsafe { line.offset_for_string_index(i as isize, ptr::null_mut()) } - line.left;
            *stop = if rtl { width - x } else { x };
        }
        stops[text.len()] = width;
        Ok(stops)
    }

    pub(crate) fn measurements(
        &self,
        texts: Vec<Vec<u16>>,
        rtl: bool,
        kerning: bool,
        bounds: bool,
    ) -> Result<Vec<Metrics>> {
        if self.empty_size || texts.is_empty() {
            return Ok(vec![Metrics::default(); texts.len()]);
        }
        // Execute sequentially on the UI worker thread so every measurement warms
        // the lock-free `FontLines` cache without GCD CoreText lock contention.
        texts
            .iter()
            .map(|text| self.measure(text, rtl, kerning, bounds))
            .collect()
    }

    fn runs_for<'a>(&self, line: &'a ShapedLine) -> Option<&'a Rc<LineGlyphs>> {
        line.runs.get_or_init(|| self.extract_runs(line)).as_ref()
    }

    fn extract_runs(&self, line: &ShapedLine) -> Option<Rc<LineGlyphs>> {
        // CTLine returns CTRun objects and the run attributes include the resolved font.
        let runs = unsafe { CFRetained::cast_unchecked::<CFArray<CTRun>>(line.glyph_runs()) };
        let mut glyph_data = Vec::new();
        let mut runs_by_face = Vec::new();
        for run in runs.iter() {
            if unsafe { run.status() }.contains(CTRunStatus::HasNonIdentityMatrix) {
                return None;
            }
            let count = unsafe { run.glyph_count() };
            if count <= 0 {
                continue;
            }
            let attributes = unsafe { CFRetained::cast_unchecked::<Attributes>(run.attributes()) };
            let Some(face) = attributes
                .get(unsafe { kCTFontAttributeName })
                .and_then(|value| value.downcast::<CTFont>().ok())
            else {
                return None;
            };
            let mut faces = self.glyph_faces.borrow_mut();
            let face_index = faces
                .iter()
                .position(|font| *font == face)
                .unwrap_or_else(|| {
                    faces.push(face);
                    faces.len() - 1
                });
            let range = CFRange {
                location: 0,
                length: count,
            };
            let mut glyphs = vec![0; count as usize];
            let mut positions = vec![CGPoint::new(0.0, 0.0); count as usize];
            let mut indices = vec![0; count as usize];
            // The three buffers each have one entry per glyph in the run.
            unsafe {
                run.glyphs(range, NonNull::new(glyphs.as_mut_ptr()).unwrap());
                run.positions(range, NonNull::new(positions.as_mut_ptr()).unwrap());
                run.string_indices(range, NonNull::new(indices.as_mut_ptr()).unwrap());
            }
            let start = glyph_data.len();
            glyph_data.extend(glyphs.into_iter().zip(positions).zip(indices).map(
                |((id, position), index)| PositionedGlyph {
                    face: face_index as u32,
                    glyph_id: u32::from(id),
                    x: position.x - line.left,
                    y: position.y,
                    utf16_index: index.max(0) as u32,
                },
            ));
            runs_by_face.push(start..glyph_data.len());
        }
        Some(Rc::new(LineGlyphs {
            glyphs: glyph_data.into(),
            ranges: runs_by_face,
        }))
    }
}

impl GlyphFont for Font {
    type Plan = GlyphBitmap;

    fn glyph_runs(&self, text: &[u16], rtl: bool) -> Result<Option<Rc<LineGlyphs>>> {
        if self.empty_size || text.is_empty() {
            return Ok(Some(Rc::default()));
        }
        let line = self.shape(text, rtl, true)?;
        Ok(self.runs_for(&line).cloned())
    }

    fn glyph_bitmap(
        &self,
        face: usize,
        mut id: u16,
        scale: f64,
        phase: f64,
        limit: f64,
    ) -> Result<GlyphRaster<GlyphBitmap>> {
        let faces = self.glyph_faces.borrow();
        let face = faces.get(face).ok_or("Unknown Core Text glyph face.")?;
        let glyph = NonNull::from(&mut id);
        let ink = unsafe {
            face.bounding_rects_for_glyphs(CTFontOrientation::Horizontal, glyph, ptr::null_mut(), 1)
        };
        Ok(GlyphBitmap::plan(face, id, scale, phase, limit, ink))
    }

    /// Core Text returns one rectangle per
    /// glyph in input order, including empty outlines and repeated glyph IDs.
    fn glyph_plans(
        &self,
        face: usize,
        keys: &[u32],
        scale: f64,
        limit: f64,
    ) -> Result<Vec<GlyphRaster<GlyphBitmap>>> {
        use sunglint_text_core::SUBPIXEL_PHASES as PHASES;
        let faces = self.glyph_faces.borrow();
        let face = faces.get(face).ok_or("Unknown Core Text glyph face.")?;
        let mut ids: Vec<u16> = keys
            .iter()
            .map(|key| u16::try_from(key / PHASES))
            .collect::<std::result::Result<_, _>>()?;
        let Some(first) = ids.first_mut() else {
            return Ok(Vec::new());
        };
        let mut bounds = vec![CGRect::default(); keys.len()];
        // Both arrays have exactly keys.len() elements and remain live for the call.
        unsafe {
            face.bounding_rects_for_glyphs(
                CTFontOrientation::Horizontal,
                NonNull::from(first),
                bounds.as_mut_ptr(),
                keys.len().try_into()?,
            );
        }
        Ok(ids
            .into_iter()
            .zip(keys)
            .zip(bounds)
            .map(|((id, key), ink)| {
                let phase = f64::from(key % PHASES) / f64::from(PHASES);
                GlyphBitmap::plan(face, id, scale, phase, limit, ink)
            })
            .collect())
    }
}

impl GlyphBitmap {
    fn plan(
        face: &CFRetained<CTFont>,
        id: u16,
        scale: f64,
        phase: f64,
        limit: f64,
        ink: CGRect,
    ) -> GlyphRaster<Self> {
        if ink.is_empty() {
            return GlyphRaster::Empty;
        }
        // Include transparent pixels at every edge for linear sampling in the atlas.
        let left = (ink.min().x * scale + phase).floor() - 1.0;
        let right = (ink.max().x * scale + phase).ceil() + 1.0;
        let top = (-ink.max().y * scale).floor() - 1.0;
        let bottom = (-ink.min().y * scale).ceil() + 1.0;
        let (width, height) = (right - left, bottom - top);
        if !(1.0..=limit).contains(&width) || !(1.0..=limit).contains(&height) {
            return GlyphRaster::Oversize;
        }
        GlyphRaster::Bitmap(Self {
            face: face.clone(),
            id,
            scale,
            extent: Extent {
                width: width as u32,
                height: height as u32,
            },
            left,
            top,
            position: CGPoint::new((phase - left) / scale, bottom / scale),
        })
    }
}

impl PlatformShaper for &Font {
    type FontKey = ();

    fn font_metrics(&self, (): ()) -> (f64, f64) {
        self.base_extents()
    }

    fn shape_run(
        &self,
        (): (),
        utf16: &[u16],
        rtl: bool,
        kerning: bool,
        need_ink: bool,
        need_glyphs: bool,
    ) -> std::result::Result<ShapedRun, String> {
        if self.empty_size {
            return Ok(ShapedRun {
                metrics: RunMetrics::default(),
                has_ink: need_ink,
                glyphs: need_glyphs.then(GlyphRun::default),
            });
        }
        let line = self
            .shape(utf16, rtl, kerning)
            .map_err(|err| err.to_string())?;
        let m = line_metrics(&line, self.bounds(need_ink));
        let glyphs = if need_glyphs {
            if utf16.is_empty() {
                Some(GlyphRun::default())
            } else {
                self.runs_for(&line).map(|runs| runs.glyphs.clone())
            }
        } else {
            None
        };
        Ok(ShapedRun {
            metrics: RunMetrics {
                width: m.width,
                left: m.left,
                right: m.right,
                ascent: m.ascent,
                descent: m.descent,
                font_ascent: m.font_ascent,
                font_descent: m.font_descent,
            },
            has_ink: need_ink,
            glyphs,
        })
    }

    fn caret_advances(
        &self,
        (): (),
        utf16: &[u16],
        rtl: bool,
    ) -> std::result::Result<Vec<f64>, String> {
        Font::caret_advances(self, utf16, rtl).map_err(|err| err.to_string())
    }

    fn ascii_fits_base_vertical(&self, (): ()) -> bool {
        Font::ascii_fits_base_vertical(self)
    }
}

pub(crate) struct GlyphBitmap {
    face: CFRetained<CTFont>,
    id: u16,
    scale: f64,
    position: CGPoint,
    extent: Extent,
    left: f64,
    top: f64,
}

impl GlyphPlan for GlyphBitmap {
    const SLOT: NativeSlot<Self> = unsafe { NativeSlot::new(0xd75f_cef9_048b_4b3e, 0xb57c_9412_b22d_68ce) };

    fn extent(&self) -> Extent {
        self.extent
    }

    fn origin(&self) -> (f64, f64) {
        (self.left, self.top)
    }

    fn colored(&self) -> bool {
        unsafe { self.face.symbolic_traits() }.contains(CTFontSymbolicTraits::TraitColorGlyphs)
    }

    fn draw(&self, pixels: &mut [u8]) -> Result<()> {
        draw_rgba(pixels, self.extent, |context| {
            Self::begin(context, self.extent);
            self.paint(context, 0.0, 0.0);
            Ok(())
        })
    }

    fn draw_row(row: &mut [u8], extent: Extent, glyphs: &[(u32, &Self)]) -> Result<()> {
        draw_rgba(row, extent, |context| {
            Self::begin(context, extent);
            for (x, glyph) in glyphs {
                glyph.paint(context, f64::from(*x), 1.0);
            }
            Ok(())
        })
    }
}

impl GlyphBitmap {
    fn begin(context: &CGContext, extent: Extent) {
        let cg = Some(context);
        CGContext::clear_rect(cg, rect(extent));
        CGContext::set_should_smooth_fonts(cg, false);
        CGContext::set_should_subpixel_position_fonts(cg, true);
        CGContext::set_should_subpixel_quantize_fonts(cg, false);
        CGContext::set_text_matrix(cg, unsafe { CGAffineTransformIdentity });
        CGContext::set_rgb_fill_color(cg, 1.0, 1.0, 1.0, 1.0);
    }

    fn paint(&self, context: &CGContext, x: f64, y: f64) {
        let cg = Some(context);
        CGContext::save_g_state(cg);
        CGContext::translate_ctm(cg, x, y);
        CGContext::clip_to_rect(cg, rect(self.extent));
        CGContext::scale_ctm(cg, self.scale, self.scale);
        // The face and the two pointed-to values stay alive through the draw.
        unsafe {
            self.face.draw_glyphs(
                NonNull::from(&self.id),
                NonNull::from(&self.position),
                1,
                context,
            )
        };
        CGContext::restore_g_state(cg);
    }
}

fn shape_line(text: &[u16], attributes: &Attributes) -> Result<CFRetained<CTLine>> {
    let text = utf16(text)?;
    let attributed =
        unsafe { CFAttributedString::new(None, Some(&text), Some(attributes.as_opaque())) }
            .ok_or("Could not create the Core Text attributed string.")?;
    Ok(unsafe { CTLine::with_attributed_string(&attributed) })
}

/// Core Text puts the spaces that end a right-to-left line left of the origin, although the width
/// includes them. The first glyph shows where the line begins, once its own offset is removed.
fn left_edge(line: &CTLine) -> f64 {
    let runs = unsafe { CFRetained::cast_unchecked::<CFArray<CTRun>>(line.glyph_runs()) };
    let Some(run) = runs.iter().find(|run| unsafe { run.glyph_count() } > 0) else {
        return 0.0;
    };
    let first = CFRange { location: 0, length: 1 };
    let (mut position, mut origin) = (CGPoint::default(), CGPoint::default());
    // Both buffers have room for the one glyph asked for.
    unsafe {
        run.positions(first, NonNull::from(&mut position));
        run.base_advances_and_origins(first, ptr::null_mut(), &mut origin);
    }
    position.x - origin.x
}

fn line_metrics(line: &ShapedLine, bounds: Option<(f64, f64)>) -> Metrics {
    let Some((font_ascent, font_descent)) = bounds else {
        return Metrics {
            width: advance(line),
            ..Metrics::default()
        };
    };
    if let Some(metrics) = line.ink.get() {
        return *metrics;
    }
    let mut metrics = Metrics::default();
    let mut ascent: f64 = 0.0;
    let mut descent: f64 = 0.0;
    metrics.width = unsafe { line.typographic_bounds(&mut ascent, &mut descent, ptr::null_mut()) };
    metrics.font_ascent = ascent.max(font_ascent);
    metrics.font_descent = descent.max(font_descent);
    let ink = unsafe { line.image_bounds(None) };
    if !ink.is_empty() {
        let min = ink.min();
        let max = ink.max();
        metrics.left = line.left - min.x;
        metrics.right = max.x - line.left;
        metrics.ascent = max.y;
        metrics.descent = -min.y;
    }
    let _ = line.advance.set(metrics.width);
    let _ = line.ink.set(metrics);
    metrics
}

fn advance(line: &ShapedLine) -> f64 {
    *line.advance.get_or_init(|| unsafe {
        line.typographic_bounds(ptr::null_mut(), ptr::null_mut(), ptr::null_mut())
    })
}

fn utf16(text: &[u16]) -> Result<CFRetained<CFString>> {
    // Core Foundation copies the UTF-16 code units, including unmatched surrogates.
    unsafe { CFString::with_characters(None, text.as_ptr(), text.len() as isize) }
        .ok_or_else(|| "Could not create the Core Text string.".into())
}

fn font_weight(weight: u32) -> f64 {
    let weights = unsafe {
        [
            NSFontWeightUltraLight,
            NSFontWeightThin,
            NSFontWeightLight,
            NSFontWeightRegular,
            NSFontWeightMedium,
            NSFontWeightSemibold,
            NSFontWeightBold,
            NSFontWeightHeavy,
            NSFontWeightBlack,
        ]
    };
    let index = ((f64::from(weight) - 100.0) / 100.0).clamp(0.0, 8.0);
    let first = index as usize;
    weights[first] + (weights[(first + 1).min(8)] - weights[first]) * (index - first as f64)
}

fn matching_font(
    name: &CFString,
    key: &CFString,
    traits: &Attributes,
    size: f64,
) -> Option<CFRetained<CTFont>> {
    let attributes = Attributes::from_slices(
        &[key, unsafe { kCTFontTraitsAttribute }],
        &[name.as_ref(), traits.as_ref()],
    );
    let descriptor = unsafe { CTFontDescriptor::with_attributes(attributes.as_opaque()) };
    let mut values = [ptr::from_ref(key).cast()];
    let required = unsafe { CFSet::new(None, values.as_mut_ptr(), 1, &kCFTypeSetCallBacks) }?;
    let matched = unsafe { descriptor.matching_font_descriptor(Some(&required)) }?;
    Some(unsafe { CTFont::with_font_descriptor(&matched, size, ptr::null()) })
}

fn family_font(
    name: &CFString,
    spec: &FontSpec,
    locale: Option<&CFString>,
    traits: &Attributes,
) -> Option<CFRetained<CTFont>> {
    let size = if spec.size > 0.0 { spec.size } else { 1.0 };
    let lower = name.to_string().to_ascii_lowercase();
    let system_type = match lower.as_str() {
        "system-ui" | "ui-sans-serif" | "-apple-system" | "blinkmacsystemfont" => {
            Some(CTFontUIFontType::System)
        }
        "ui-monospace" => Some(CTFontUIFontType::UserFixedPitch),
        _ => None,
    };
    let font = if let Some(kind) = system_type {
        let base = unsafe { CTFont::new_ui_font_for_language(kind, size, locale) }?;
        let attributes =
            Attributes::from_slices(&[unsafe { kCTFontTraitsAttribute }], &[traits.as_ref()]);
        let descriptor = unsafe { CTFontDescriptor::with_attributes(attributes.as_opaque()) };
        unsafe { base.copy_with_attributes(0.0, ptr::null(), Some(&descriptor)) }
    } else {
        let generic = match lower.as_str() {
            "sans-serif" => Some("Helvetica"),
            "serif" => Some("Times"),
            "ui-serif" => Some("New York"),
            "monospace" => Some("Menlo"),
            "cursive" => Some("Apple Chancery"),
            "fantasy" => Some("Papyrus"),
            _ => None,
        }
        .map(CFString::from_static_str);
        let name = generic.as_deref().unwrap_or(name);
        matching_font(name, unsafe { kCTFontFamilyNameAttribute }, traits, size)
            .or_else(|| matching_font(name, unsafe { kCTFontNameAttribute }, traits, size))?
    };
    let italic = CTFontSymbolicTraits::TraitItalic;
    if spec.style != FontStyle::Normal && !unsafe { font.symbolic_traits() }.contains(italic) {
        if let Some(slanted) =
            unsafe { font.copy_with_symbolic_traits(0.0, ptr::null(), italic, italic) }
        {
            return Some(slanted);
        }
        let shear = CGAffineTransformMake(1.0, 0.0, 0.2, 1.0, 0.0, 0.0);
        return Some(unsafe { font.copy_with_attributes(0.0, &shear, None) });
    }
    Some(font)
}

fn make_font(spec: &FontSpec, locale: Option<&CFString>) -> Result<CFRetained<CTFont>> {
    let weight = CFNumber::new_f64(font_weight(spec.weight));
    let width = CFNumber::new_f64((f64::from(spec.stretch) - 5.0) / 4.0);
    let symbolic = CFNumber::new_i32(if spec.style != FontStyle::Normal {
        CTFontSymbolicTraits::TraitItalic.bits() as i32
    } else {
        0
    });
    let traits = Attributes::from_slices(
        &unsafe { [kCTFontWeightTrait, kCTFontWidthTrait, kCTFontSymbolicTrait] },
        &[weight.as_ref(), width.as_ref(), symbolic.as_ref()],
    );
    let mut primary = None;
    let mut cascade = Vec::new();
    for name in &spec.families {
        let name = utf16(name)?;
        if let Some(font) = family_font(&name, spec, locale, &traits) {
            if primary.is_none() {
                primary = Some(font);
            } else {
                cascade.push(unsafe { font.font_descriptor() });
            }
        }
    }
    let primary = primary
        .or_else(|| {
            family_font(
                &CFString::from_static_str("system-ui"),
                spec,
                locale,
                &traits,
            )
        })
        .ok_or("Could not resolve the Core Text font family.")?;
    let languages = locale.map(|locale| CFArray::from_objects(&[locale]));
    if let Some(system) = unsafe {
        primary
            .default_cascade_list_for_languages(languages.as_ref().map(|array| array.as_opaque()))
    } {
        // Core Text returns an array of font descriptors in cascade order.
        let system = unsafe { CFRetained::cast_unchecked::<CFArray<CTFontDescriptor>>(system) };
        cascade.extend(system.to_vec());
    }
    let cascade = CFArray::from_retained_objects(&cascade);
    let attributes = CFMutableDictionary::<CFString, CFType>::empty();
    attributes.set(unsafe { kCTFontCascadeListAttribute }, cascade.as_ref());
    if spec.small_caps {
        let tag = CFString::from_static_str("smcp");
        let enabled = CFNumber::new_i32(1);
        let setting = CFArray::<CFType>::from_objects(&[tag.as_ref(), enabled.as_ref()]);
        let features = CFArray::from_objects(&[&*setting]);
        attributes.set(
            unsafe { kCTFontFeatureSettingsAttribute },
            features.as_ref(),
        );
    }
    let descriptor = unsafe { CTFontDescriptor::with_attributes(attributes.as_opaque()) };
    Ok(unsafe { primary.copy_with_attributes(0.0, ptr::null(), Some(&descriptor)) })
}

fn line_attributes(
    font: &CTFont,
    locale: Option<&CFString>,
    direction: CTWritingDirection,
) -> [CFRetained<Attributes>; 2] {
    let setting = CTParagraphStyleSetting {
        spec: CTParagraphStyleSpecifier::BaseWritingDirection,
        valueSize: size_of::<CTWritingDirection>(),
        value: NonNull::from(&direction).cast(),
    };
    let paragraph = unsafe { CTParagraphStyle::new(&setting, 1) };
    let zero = CFNumber::new_i32(0);
    let mut keys = unsafe {
        vec![
            kCTFontAttributeName,
            kCTParagraphStyleAttributeName,
            kCTForegroundColorFromContextAttributeName,
        ]
    };
    let mut values = vec![
        font.as_ref(),
        paragraph.as_ref(),
        CFBoolean::new(true).as_ref(),
    ];
    if let Some(locale) = locale {
        keys.push(unsafe { kCTLanguageAttributeName });
        values.push(locale.as_ref());
    }
    let kerned = Attributes::from_slices(&keys, &values);
    keys.push(unsafe { kCTKernAttributeName });
    values.push(zero.as_ref());
    [Attributes::from_slices(&keys, &values), kerned]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn measurement_carets_word_plans_and_native_draw_share_the_layout_line() {
        let font = Font::new(FontSpec {
            families: vec!["system-ui".encode_utf16().collect()],
            locale: vec![],
            size: 14.,
            weight: 400,
            stretch: 5,
            style: FontStyle::Normal,
            small_caps: false,
        })
        .unwrap();
        let word: Vec<_> = "office".encode_utf16().collect();
        let mut cache = sunglint_text_core::UnifiedTextCache::default();
        let prepared = sunglint_text_core::PreparedText::prepare(
            &&font,
            &mut cache,
            (),
            font.id(),
            &word,
            sunglint_text_core::WhiteSpaceMode::Normal,
        )
        .unwrap();
        let line = font.shape(&word, false, true).unwrap();
        assert!(line.ink.get().is_some());
        assert!(line.runs.get().is_none());
        let stops = font.caret_advances(&word, false).unwrap();
        assert!(line.runs.get().is_none());
        assert_eq!(stops.last(), line.advance.get());
        assert_eq!(stops[word.len()], prepared.ideal_width());
        let mut words = sunglint_text_core::WordGlyphCache::default();
        let batch = words
            .prepare_words(&&font, (), font.id(), std::slice::from_ref(&word))
            .unwrap();
        let runs = font.glyph_runs(&word, false).unwrap().unwrap();
        assert!(std::sync::Arc::ptr_eq(
            &runs.glyphs,
            &batch[0].as_ref().unwrap().glyphs
        ));
        assert!(Rc::ptr_eq(&line, &font.shape(&word, false, true).unwrap()));
        assert!(!Rc::ptr_eq(&line, &font.shape(&word, true, true).unwrap()));
        clear_line_cache();
        assert!(!Rc::ptr_eq(&line, &font.shape(&word, false, true).unwrap()));
    }
}
