//! Shapes lines of text and implements the text interface that every host shares.
//!
//! ```text
//! line -> itemize (direction, script, font) -> HarfBuzz for each item -> ShapedLine -> metrics, carets, glyphs
//! ```
//!
//! All results for a line come from one cached [`ShapedLine`], so measuring and drawing always agree.

use std::cell::{Cell, OnceCell, RefCell};
use std::collections::HashMap;
use std::ffi::{CString, c_int, c_uint};
use std::ptr::null;
use std::rc::Rc;
use std::sync::atomic::{AtomicU64, Ordering};

use harfbuzz_sys::*;
use sunglint_host_common::shaped_lines::{FontLines, LineBudget};
use sunglint_host_common::text_api::{FontSpec, GlyphFont, GlyphRaster, LineGlyphs};
use sunglint_host_common::text_measurement::{Metrics, PlatformFont};
use sunglint_napi_common::node_api::Result;
use sunglint_text_core::segment::grapheme_boundaries_utf16;
use sunglint_text_core::{GlyphRun, PlatformShaper, PositionedGlyph, RunMetrics, SUBPIXEL_PHASES, ShapedRun};
use napi_sys::napi_type_tag;

use crate::face::{Face, GlyphBitmap, SizedFace};
use crate::fonts::FontList;
use crate::itemize::{COMMON, Cluster, Item, itemize, sanitize};

const MAX_CHOICES: usize = 4096;
const FEATURE_END: c_uint = c_uint::MAX;

thread_local! {
    static LINES: RefCell<LineBudget<Rc<ShapedLine>>> = const { RefCell::new(LineBudget::new()) };
    static BUFFER: Buffer = Buffer(unsafe { hb_buffer_create() });
}

struct Buffer(*mut hb_buffer_t);

impl Drop for Buffer {
    fn drop(&mut self) {
        unsafe { hb_buffer_destroy(self.0) };
    }
}

/// One item and the glyphs it became, with its place on the line.
struct ShapedItem {
    item: Item,
    glyphs: std::ops::Range<usize>,
    /// The first unit and the width of each cluster, in reading order.
    clusters: Vec<(usize, f64)>,
    left: f64,
    right: f64,
}

struct ShapedLine {
    width: f64,
    glyphs: Rc<LineGlyphs>,
    items: Vec<ShapedItem>,
    metrics: OnceCell<Metrics>,
}

pub(crate) struct Font {
    id: u64,
    size: f64,
    fonts: Rc<FontList>,
    language: hb_language_t,
    small_caps: bool,
    /// The opened fonts. Glyphs refer to them by position, and the main font is first.
    faces: RefCell<Vec<Rc<SizedFace>>>,
    /// The position in `faces` of a font in `fonts`.
    opened: RefCell<HashMap<usize, u32>>,
    choices: RefCell<HashMap<Cluster, usize>>,
    ascii_only_needs_main_font: bool,
    lines: FontLines<Rc<ShapedLine>>,
    base_metrics: Cell<Option<(f64, f64)>>,
    ascii_fits_vertical: Cell<Option<bool>>,
}

impl Font {
    fn create(spec: FontSpec) -> Result<Self> {
        static NEXT_ID: AtomicU64 = AtomicU64::new(1);
        let fonts = FontList::find(&spec)?;
        let size = if spec.size > 0.0 { spec.size } else { 1.0 };
        let source = fonts.source(0).ok_or("Fontconfig returned a font without a file.")?;
        let main = Rc::new(SizedFace::new(Face::open(source)?, size));
        let language = CString::new(String::from_utf16_lossy(&spec.locale)).unwrap_or_default();
        let printable = Cluster { chars: (' '..='~').collect(), emoji: false };
        Ok(Self {
            id: NEXT_ID.fetch_add(1, Ordering::Relaxed),
            size: spec.size,
            ascii_only_needs_main_font: fonts.choose(&printable) == 0,
            language: match language.as_bytes() {
                [] => unsafe { hb_language_get_default() },
                name => unsafe { hb_language_from_string(language.as_ptr(), name.len() as c_int) },
            },
            small_caps: spec.small_caps,
            fonts,
            faces: RefCell::new(vec![main]),
            opened: RefCell::new(HashMap::from([(0, 0)])),
            choices: RefCell::default(),
            lines: FontLines::new(&LINES),
            base_metrics: Cell::new(None),
            ascii_fits_vertical: Cell::new(None),
        })
    }

    fn is_empty(&self) -> bool {
        self.size == 0.0
    }

    fn face(&self, index: u32) -> Rc<SizedFace> {
        self.faces.borrow()[index as usize].clone()
    }

    fn choose(&self, cluster: &Cluster) -> usize {
        if let Some(&font) = self.choices.borrow().get(cluster) {
            return font;
        }
        let font = self.fonts.choose(cluster);
        let mut choices = self.choices.borrow_mut();
        if choices.len() >= MAX_CHOICES {
            choices.clear();
        }
        choices.insert(cluster.clone(), font);
        font
    }

    /// Opens a font on first use. A file that disappeared leaves the main font.
    fn open(&self, font: usize) -> u32 {
        if let Some(&face) = self.opened.borrow().get(&font) {
            return face;
        }
        let face = self.fonts.source(font).and_then(|source| Face::open(source).ok()).map_or(0, |face| {
            let mut faces = self.faces.borrow_mut();
            faces.push(Rc::new(SizedFace::new(face, self.size)));
            faces.len() as u32 - 1
        });
        self.opened.borrow_mut().insert(font, face);
        face
    }

    fn shape(&self, text: &[u16], rtl: bool, kerning: bool) -> Result<Rc<ShapedLine>> {
        self.lines.get_or_shape(text, rtl, kerning, || Ok(Rc::new(self.shape_line(text, rtl, kerning))))
    }

    fn shape_line(&self, text: &[u16], rtl: bool, kerning: bool) -> ShapedLine {
        let text = sanitize(text);
        let simple = !rtl && self.ascii_only_needs_main_font && text.iter().all(|unit| (0x20..0x7f).contains(unit));
        let items = if simple && !text.is_empty() {
            vec![Item { range: 0..text.len(), rtl: false, script: COMMON, font: 0 }]
        } else {
            let scripts = unsafe { hb_unicode_funcs_get_default() };
            itemize(&text, rtl, |cluster| self.choose(cluster), |c| unsafe { hb_unicode_script(scripts, u32::from(c)) })
        };
        let mut pen = 0.0;
        let mut glyphs = Vec::with_capacity(text.len());
        let items: Vec<ShapedItem> = items
            .into_iter()
            .map(|item| {
                let (start, left) = (glyphs.len(), pen);
                let mut clusters = self.shape_item(&text, &item, kerning, &mut pen, &mut glyphs);
                if item.rtl {
                    clusters.reverse();
                }
                ShapedItem { item, glyphs: start..glyphs.len(), clusters, left, right: pen }
            })
            .collect();
        ShapedLine {
            width: pen,
            glyphs: Rc::new(LineGlyphs {
                glyphs: glyphs.into(),
                ranges: items.iter().map(|item| item.glyphs.clone()).filter(|range| !range.is_empty()).collect(),
            }),
            items,
            metrics: OnceCell::new(),
        }
    }

    /// Appends the glyphs of one item, moves the pen past them, and returns their clusters from left to right.
    fn shape_item(
        &self,
        text: &[u16],
        item: &Item,
        kerning: bool,
        pen: &mut f64,
        glyphs: &mut Vec<PositionedGlyph>,
    ) -> Vec<(usize, f64)> {
        let mut clusters: Vec<(usize, f64)> = Vec::new();
        let index = self.open(item.font);
        let face = self.face(index);
        let feature = |tag: &[u8; 4], value| hb_feature_t {
            tag: u32::from_be_bytes(*tag),
            value,
            start: 0,
            end: FEATURE_END,
        };
        let mut features = Vec::new();
        if !kerning {
            features.push(feature(b"kern", 0));
        }
        if self.small_caps {
            features.push(feature(b"smcp", 1));
        }
        // Digits alone must look like digits next to letters.
        let script = if item.script == COMMON { HB_SCRIPT_LATIN } else { item.script };
        BUFFER.with(|Buffer(buffer)| unsafe {
            let buffer = *buffer;
            hb_buffer_clear_contents(buffer);
            // The whole line is context, so letters join across items.
            hb_buffer_add_utf16(
                buffer, text.as_ptr(), text.len() as c_int, item.range.start as c_uint, item.range.len() as c_int,
            );
            hb_buffer_set_direction(buffer, if item.rtl { HB_DIRECTION_RTL } else { HB_DIRECTION_LTR });
            hb_buffer_set_script(buffer, script);
            hb_buffer_set_language(buffer, self.language);
            let list = if features.is_empty() { null() } else { features.as_ptr() };
            hb_shape(face.harfbuzz, buffer, list, features.len() as c_uint);
            let mut count = 0;
            let infos = hb_buffer_get_glyph_infos(buffer, &mut count);
            let positions = hb_buffer_get_glyph_positions(buffer, &mut count);
            for at in 0..count as usize {
                let (info, position) = (&*infos.add(at), &*positions.add(at));
                glyphs.push(PositionedGlyph {
                    face: index,
                    glyph_id: info.codepoint,
                    x: *pen + face.logical(position.x_offset),
                    y: face.logical(position.y_offset),
                    utf16_index: info.cluster,
                });
                let advance = face.logical(position.x_advance);
                *pen += advance;
                match clusters.last_mut() {
                    Some((start, width)) if *start == info.cluster as usize => *width += advance,
                    _ => clusters.push((info.cluster as usize, advance)),
                }
            }
        });
        clusters
    }

    fn metrics(&self, line: &ShapedLine) -> Metrics {
        *line.metrics.get_or_init(|| {
            let (ascent, descent) = self.face(0).line_extents();
            let mut metrics =
                Metrics { width: line.width, font_ascent: ascent, font_descent: descent, ..Metrics::default() };
            let mut ink: Option<[f64; 4]> = None;
            for run in line.items.iter().map(|item| &line.glyphs.glyphs[item.glyphs.clone()]) {
                let Some(first) = run.first() else { continue };
                let face = self.face(first.face);
                let (ascent, descent) = face.line_extents();
                metrics.font_ascent = metrics.font_ascent.max(ascent);
                metrics.font_descent = metrics.font_descent.max(descent);
                for glyph in run {
                    let Some(shape) = face.ink(glyph.glyph_id) else { continue };
                    let edges =
                        [glyph.x + shape.left, glyph.x + shape.right, glyph.y + shape.top, glyph.y + shape.bottom];
                    ink = Some(ink.map_or(edges, |[left, right, top, bottom]| {
                        [left.min(edges[0]), right.max(edges[1]), top.max(edges[2]), bottom.min(edges[3])]
                    }));
                }
            }
            if let Some([left, right, top, bottom]) = ink {
                (metrics.left, metrics.right, metrics.ascent, metrics.descent) = (-left, right, top, -bottom);
            }
            metrics
        })
    }

    /// Whether printable ASCII, with its common ligatures, stays inside the main font's line.
    fn check_ascii_fits(&self) -> bool {
        if self.is_empty() {
            return true;
        }
        if !self.ascii_only_needs_main_font {
            return false;
        }
        let probe: Vec<u16> = (0x20..=0x7e).chain(" fi fl ff ffi ffl ft st".encode_utf16()).collect();
        let Ok(line) = self.shape(&probe, false, true) else { return false };
        let metrics = self.metrics(&line);
        let (ascent, descent) = PlatformShaper::font_metrics(&self, ());
        metrics.font_ascent.max(metrics.ascent) <= ascent && metrics.font_descent.max(metrics.descent) <= descent
    }

    fn carets(&self, text: &[u16], rtl: bool) -> Result<Vec<f64>> {
        let mut stops = vec![0.0; text.len() + 1];
        if self.is_empty() || text.is_empty() {
            return Ok(stops);
        }
        let line = self.shape(text, rtl, true)?;
        let graphemes: Vec<usize> = grapheme_boundaries_utf16(text).into_iter().map(|at| at as usize).collect();
        for shaped in &line.items {
            let mut edge = if shaped.item.rtl { shaped.right } else { shaped.left };
            let mut clusters: Vec<(usize, f64)> = Vec::with_capacity(shaped.clusters.len() + 1);
            for &(start, width) in &shaped.clusters {
                clusters.push((start, edge));
                edge += if shaped.item.rtl { -width } else { width };
            }
            clusters.push((shaped.item.range.end, edge));
            for pair in clusters.windows(2) {
                let ((start, near), (end, far)) = (pair[0], pair[1]);
                // Letters in a ligature share its width.
                let inner: Vec<usize> = std::iter::once(start)
                    .chain(graphemes.iter().copied().filter(|&at| at > start && at < end))
                    .collect();
                for (order, &from) in inner.iter().enumerate() {
                    let to = inner.get(order + 1).copied().unwrap_or(end);
                    let x = near + (far - near) * order as f64 / inner.len() as f64;
                    stops[from..to].fill(if rtl { line.width - x } else { x });
                }
            }
        }
        stops[0] = 0.0;
        stops[text.len()] = line.width;
        Ok(stops)
    }
}

impl PlatformFont for Font {
    const TAG: napi_type_tag = napi_type_tag { lower: 0x91b4_06ec_d85f_4a27, upper: 0xa3f0_7d12_4c96_eb58 };

    fn new(spec: FontSpec) -> Result<Self> {
        Self::create(spec)
    }

    fn id(&self) -> u64 {
        self.id
    }

    fn measure(&self, text: &[u16], rtl: bool, kerning: bool, bounds: bool) -> Result<Metrics> {
        if self.is_empty() {
            return Ok(Metrics::default());
        }
        let line = self.shape(text, rtl, kerning)?;
        Ok(if bounds { self.metrics(&line) } else { Metrics { width: line.width, ..Metrics::default() } })
    }

    fn measurements(&self, texts: Vec<Vec<u16>>, rtl: bool, kerning: bool, bounds: bool) -> Result<Vec<Metrics>> {
        texts.iter().map(|text| self.measure(text, rtl, kerning, bounds)).collect()
    }

    fn caret_advances(&self, text: &[u16], rtl: bool) -> Result<Vec<f64>> {
        self.carets(text, rtl)
    }

    fn clear_line_cache() -> usize {
        LINES.with_borrow_mut(LineBudget::clear)
    }

    fn shrink_line_cache(level: u32) -> usize {
        LINES.with_borrow_mut(|budget| budget.shrink(level))
    }
}

impl GlyphFont for Font {
    type Plan = GlyphBitmap;

    fn glyph_runs(&self, text: &[u16], rtl: bool) -> Result<Option<Rc<LineGlyphs>>> {
        if self.is_empty() || text.is_empty() {
            return Ok(Some(Rc::default()));
        }
        Ok(Some(self.shape(text, rtl, true)?.glyphs.clone()))
    }

    fn glyph_plans(&self, face: usize, keys: &[u32], scale: f64, limit: f64) -> Result<Vec<GlyphRaster<GlyphBitmap>>> {
        let faces = self.faces.borrow();
        let face = &faces.get(face).ok_or("Unknown glyph face.")?.face;
        Ok(keys
            .iter()
            .map(|key| {
                let phase = f64::from(key % SUBPIXEL_PHASES) / f64::from(SUBPIXEL_PHASES);
                face.raster(key / SUBPIXEL_PHASES, self.size * scale, phase, limit)
            })
            .collect())
    }

    fn glyph_bitmap(&self, face: usize, id: u16, scale: f64, phase: f64, limit: f64) -> Result<GlyphRaster<GlyphBitmap>> {
        let faces = self.faces.borrow();
        let face = &faces.get(face).ok_or("Unknown glyph face.")?.face;
        Ok(face.raster(u32::from(id), self.size * scale, phase, limit))
    }
}

impl PlatformShaper for &Font {
    type FontKey = ();

    fn font_metrics(&self, (): ()) -> (f64, f64) {
        if let Some(extents) = self.base_metrics.get() {
            return extents;
        }
        let extents = match self.measure(&[u16::from(b'H'), u16::from(b'g')], false, true, true) {
            Ok(line) => (line.font_ascent.max(line.ascent), line.font_descent.max(line.descent)),
            Err(_) => self.face(0).line_extents(),
        };
        self.base_metrics.set(Some(extents));
        extents
    }

    fn shape_run(
        &self,
        (): (),
        text: &[u16],
        rtl: bool,
        kerning: bool,
        need_ink: bool,
        need_glyphs: bool,
    ) -> std::result::Result<ShapedRun, String> {
        if self.is_empty() {
            return Ok(ShapedRun {
                metrics: RunMetrics::default(),
                has_ink: need_ink,
                glyphs: need_glyphs.then(GlyphRun::default),
            });
        }
        let line = self.shape(text, rtl, kerning).map_err(|error| error.to_string())?;
        let metrics = if need_ink {
            let line = self.metrics(&line);
            RunMetrics {
                width: line.width,
                left: line.left,
                right: line.right,
                ascent: line.ascent,
                descent: line.descent,
                font_ascent: line.font_ascent,
                font_descent: line.font_descent,
            }
        } else {
            RunMetrics { width: line.width, ..RunMetrics::default() }
        };
        Ok(ShapedRun { metrics, has_ink: need_ink, glyphs: need_glyphs.then(|| line.glyphs.glyphs.clone()) })
    }

    fn caret_advances(&self, (): (), text: &[u16], rtl: bool) -> std::result::Result<Vec<f64>, String> {
        self.carets(text, rtl).map_err(|error| error.to_string())
    }

    fn ascii_fits_base_vertical(&self, (): ()) -> bool {
        if let Some(fits) = self.ascii_fits_vertical.get() {
            return fits;
        }
        let fits = self.check_ascii_fits();
        self.ascii_fits_vertical.set(Some(fits));
        fits
    }
}
