//! Shared Rust glyph positioning, cross-width word shaping reuse, atlas slot registry,
//! and direct 12-word GPU quad emitter for `sunglint-text-core`.
//!
//! Strictly zero-callback: if any glyph is not yet registered in [`AtlasGlyphRegistry`],
//! [`emit_prepared_lines`] collects all unique missing `(face, glyph_id, phase)` triples
//! and returns [`EmitOutcome::MissingRasters`] so the host can reserve and register them
//! in one batch and retry without reentrant Rust -> JS callbacks.

use std::collections::{HashMap, HashSet, VecDeque};
use std::hash::{DefaultHasher, Hash, Hasher};
use std::sync::Arc;

use crate::cache::UnifiedTextCache;
use crate::layout::{LINE_FLAG_HYPHEN, PreparedText};
use crate::{GlyphRun, PlatformShaper, PositionedGlyph};

pub const SUBPIXEL_PHASES: u32 = 4;
pub const WORDS_PER_GLYPH: usize = 12;
pub const META_FLOATS_PER_LINE: usize = 6;
const FAST_SLOT_LIMIT: usize = 1024;
const MAX_UNDRAWN: usize = 1024;
const MAX_WORD_LEN: usize = 64;
const MAX_WORDS_PER_FONT: usize = 1024;
const FONT_PROBE_ASCII: &[u8] = b"A V T W Y f i a ";

#[inline]
fn js_round(v: f64) -> i64 {
    // Adding 0.5 first incorrectly rounds the predecessor of +0.5 up.
    let lower = v.floor();
    (if v - lower < 0.5 { lower } else { lower + 1.0 }) as i64
}

#[inline]
pub fn scale_key(scale: f64) -> u64 {
    // Metrics and pixel phases depend on the exact same scale used by the host.
    scale.to_bits()
}

#[inline]
fn near_f64(a: f64, b: f64) -> bool {
    (a - b).abs() <= 1e-7
}

/// True for LTR printable ASCII space-delimited lines separated by single U+0020 spaces,
/// with no leading space, at most one hanging trailing space, and bounded word length.
pub fn is_word_composable_utf16(utf16: &[u16]) -> bool {
    let len = utf16.len();
    if len < 3 || utf16[0] == 0x20 {
        return false;
    }
    let has_trailing_space = utf16[len - 1] == 0x20;
    let effective_len = if has_trailing_space { len - 1 } else { len };
    if effective_len == 0 || utf16[effective_len - 1] == 0x20 {
        return false;
    }
    let mut spaces = 0usize;
    let mut word_len = 0usize;
    for &code in &utf16[..effective_len] {
        if !(0x20..=0x7e).contains(&code) {
            return false;
        }
        if code == 0x20 {
            if word_len == 0 {
                return false;
            }
            spaces += 1;
            word_len = 0;
        } else {
            word_len += 1;
            if word_len > MAX_WORD_LEN {
                return false;
            }
        }
    }
    spaces > 0 || has_trailing_space
}

#[inline]
fn has_non_whitespace_utf16(utf16: &[u16]) -> bool {
    utf16.iter().any(|&c| {
        !matches!(
            c,
            0x0009..=0x000d
                | 0x0020
                | 0x00a0
                | 0x1680
                | 0x2000..=0x200a
                | 0x2028
                | 0x2029
                | 0x202f
                | 0x205f
                | 0x3000
                | 0xfeff
        )
    })
}

// ─────────────────────────────────────────────────────────────────────────────
// Rust Cross-Width Word Shaping Cache (mirrors Formal Model #20 WordShapingReuse)
// ─────────────────────────────────────────────────────────────────────────────

#[derive(Clone, Debug)]
pub struct WordGlyphEntry {
    pub space_face: u32,
    pub space_id: u32,
    pub after_space: f64,
    pub advance: f64,
    pub delta_r: f64,
    pub glyphs: GlyphRun,
}

struct WordFontCache {
    admitted: bool,
    space_face: u32,
    space_glyph_id: u32,
    space_advance: f64,
    words: HashMap<Box<[u16]>, Option<Arc<WordGlyphEntry>>>,
    fifo: VecDeque<Box<[u16]>>,
}

impl WordFontCache {
    fn new<S: PlatformShaper>(shaper: &S, font: S::FontKey) -> Self {
        let space = [0x0020u16];
        let space_run = match shaper.shape_run(font, &space, false, true, false, true) {
            Ok(r) => r,
            Err(_) => return Self::rejected(),
        };
        let space_advance = space_run.metrics.width;
        let Some(ref space_glyphs) = space_run.glyphs else {
            return Self::rejected();
        };
        if !space_advance.is_finite()
            || space_advance <= 0.0
            || space_glyphs.len() != 1
            || space_glyphs[0].utf16_index != 0
            || space_glyphs[0].x != 0.0
            || space_glyphs[0].y != 0.0
        {
            return Self::rejected();
        }
        let mut cache = Self {
            admitted: true,
            space_face: space_glyphs[0].face,
            space_glyph_id: space_glyphs[0].glyph_id,
            space_advance,
            words: HashMap::new(),
            fifo: VecDeque::new(),
        };
        if !cache.verify_cross_space_probe(shaper, font) {
            return Self::rejected();
        }
        cache
    }

    fn rejected() -> Self {
        Self {
            admitted: false,
            space_face: 0,
            space_glyph_id: 0,
            space_advance: 0.0,
            words: HashMap::new(),
            fifo: VecDeque::new(),
        }
    }

    fn verify_cross_space_probe<S: PlatformShaper>(&mut self, shaper: &S, font: S::FontKey) -> bool {
        let probe_utf16: Vec<u16> = FONT_PROBE_ASCII.iter().map(|&b| u16::from(b)).collect();
        let Ok(expected_run) = shaper.shape_run(font, &probe_utf16, false, true, false, true) else {
            return false;
        };
        let Some(ref expected) = expected_run.glyphs else {
            return false;
        };
        let mut composed = Vec::with_capacity(expected.len());
        if !self.compose_unchecked(shaper, font, &probe_utf16, &mut composed) {
            return false;
        }
        if composed.len() != expected.len() {
            return false;
        }
        for (a, b) in composed.iter().zip(expected.iter()) {
            if a.face != b.face
                || a.glyph_id != b.glyph_id
                || a.utf16_index != b.utf16_index
                || !near_f64(a.x, b.x)
                || !near_f64(a.y, b.y)
            {
                return false;
            }
        }
        true
    }

    fn cache_word(
        &mut self,
        word: &[u16],
        entry: Option<Arc<WordGlyphEntry>>,
    ) -> Option<Arc<WordGlyphEntry>> {
        if self.words.len() >= MAX_WORDS_PER_FONT {
            if let Some(oldest) = self.fifo.pop_front() {
                self.words.remove(&oldest);
            }
        }
        let key: Box<[u16]> = word.into();
        self.fifo.push_back(key.clone());
        self.words.insert(key, entry.clone());
        entry
    }

    fn word<S: PlatformShaper>(
        &mut self,
        shaper: &S,
        font: S::FontKey,
        word: &[u16],
    ) -> Option<Arc<WordGlyphEntry>> {
        if let Some(cached) = self.words.get(word) {
            return cached.clone();
        }
        let Ok(iso_run) = shaper.shape_run(font, word, false, true, false, true) else {
            return self.cache_word(word, None);
        };
        let advance = iso_run.metrics.width;
        if !advance.is_finite() || advance < 0.0 {
            return self.cache_word(word, None);
        }
        let Some(iso_glyphs) = iso_run.glyphs else {
            return self.cache_word(word, None);
        };
        if iso_glyphs.is_empty() || iso_glyphs.iter().any(|g| g.utf16_index as usize >= word.len()) {
            return self.cache_word(word, None);
        }

        let mut wrapped_utf16 = Vec::with_capacity(word.len() + 2);
        wrapped_utf16.push(0x0020);
        wrapped_utf16.extend_from_slice(word);
        wrapped_utf16.push(0x0020);
        let Ok(wrap_run) = shaper.shape_run(font, &wrapped_utf16, false, true, false, true) else {
            return self.cache_word(word, None);
        };
        let wrapped_advance = wrap_run.metrics.width;
        if !wrapped_advance.is_finite() {
            return self.cache_word(word, None);
        }
        let Some(wrap_glyphs) = wrap_run.glyphs else {
            return self.cache_word(word, None);
        };
        if wrap_glyphs.len() != iso_glyphs.len() + 2 {
            return self.cache_word(word, None);
        }

        // Verify leading space.
        let first = wrap_glyphs[0];
        if first.face != self.space_face
            || first.glyph_id != self.space_glyph_id
            || first.utf16_index != 0
            || first.x != 0.0
            || first.y != 0.0
        {
            return self.cache_word(word, None);
        }
        // Verify trailing space.
        let last = wrap_glyphs[iso_glyphs.len() + 1];
        if last.face != self.space_face
            || last.glyph_id != self.space_glyph_id
            || last.utf16_index as usize != word.len() + 1
            || last.y != 0.0
        {
            return self.cache_word(word, None);
        }

        let word_origin = wrap_glyphs[1].x - iso_glyphs[0].x;
        for i in 0..iso_glyphs.len() {
            let w = wrap_glyphs[i + 1];
            let iso = iso_glyphs[i];
            if w.face != iso.face
                || w.glyph_id != iso.glyph_id
                || w.utf16_index != iso.utf16_index + 1
                || !near_f64(w.y, iso.y)
                || !near_f64(w.x - word_origin, iso.x)
            {
                return self.cache_word(word, None);
            }
        }
        let trailing_space_x = last.x;
        if !near_f64(wrapped_advance, trailing_space_x + self.space_advance) {
            return self.cache_word(word, None);
        }
        let delta_r = trailing_space_x - (word_origin + advance);
        if !word_origin.is_finite() || !delta_r.is_finite() {
            return self.cache_word(word, None);
        }
        let entry = Arc::new(WordGlyphEntry {
            space_face: self.space_face,
            space_id: self.space_glyph_id,
            after_space: word_origin,
            advance,
            delta_r,
            glyphs: iso_glyphs,
        });
        self.cache_word(word, Some(entry))
    }

    fn compose_unchecked<S: PlatformShaper>(
        &mut self,
        shaper: &S,
        font: S::FontKey,
        utf16: &[u16],
        out: &mut Vec<PositionedGlyph>,
    ) -> bool {
        let has_trailing_space = utf16.last() == Some(&0x0020);
        let len = if has_trailing_space {
            utf16.len() - 1
        } else {
            utf16.len()
        };
        let start_out = out.len();
        let mut x = 0.0f64;
        let mut start = 0usize;
        let mut word_index = 0usize;
        let space_face = self.space_face;
        let space_id = self.space_glyph_id;

        while start < len {
            let mut end = start;
            while end < len && utf16[end] != 0x0020 {
                end += 1;
            }
            let Some(entry) = self.word(shaper, font, &utf16[start..end]) else {
                out.truncate(start_out);
                return false;
            };
            if word_index > 0 {
                out.push(PositionedGlyph {
                    face: space_face,
                    glyph_id: space_id,
                    x,
                    y: 0.0,
                    utf16_index: (start - 1) as u32,
                });
                x += entry.after_space;
            }
            out.reserve(entry.glyphs.len());
            for g in entry.glyphs.iter() {
                out.push(PositionedGlyph {
                    face: g.face,
                    glyph_id: g.glyph_id,
                    x: x + g.x,
                    y: g.y,
                    utf16_index: start as u32 + g.utf16_index,
                });
            }
            x += entry.advance;
            if end < len || has_trailing_space {
                x += entry.delta_r;
            }
            start = end + 1;
            word_index += 1;
        }
        if has_trailing_space {
            out.push(PositionedGlyph {
                face: space_face,
                glyph_id: space_id,
                x,
                y: 0.0,
                utf16_index: len as u32,
            });
        }
        true
    }
}

#[derive(Default)]
pub struct WordGlyphCache {
    fonts: HashMap<u64, WordFontCache>,
}

impl WordGlyphCache {
    pub fn clear(&mut self) {
        self.fonts.clear();
    }

    fn table<S: PlatformShaper>(
        &mut self,
        shaper: &S,
        font: S::FontKey,
        font_id: u64,
    ) -> &mut WordFontCache {
        // A native font ID is never reused. Bound dead fonts as well as words.
        if self.fonts.len() >= 128 && !self.fonts.contains_key(&font_id) {
            self.fonts.clear();
        }
        self.fonts
            .entry(font_id)
            .or_insert_with(|| WordFontCache::new(shaper, font))
    }

    /// Share the direct encoder's proof with other consumers. A rejected font
    /// rejects the batch. An individual rejected word poisons only its own key.
    pub fn prepare_words<S: PlatformShaper>(
        &mut self,
        shaper: &S,
        font: S::FontKey,
        font_id: u64,
        words: &[Vec<u16>],
    ) -> Option<Vec<Option<Arc<WordGlyphEntry>>>> {
        if words.is_empty() {
            return Some(Vec::new());
        }
        let cache = self.table(shaper, font, font_id);
        if !cache.admitted {
            return None;
        }
        Some(
            words
                .iter()
                .map(|word| {
                    if word.is_empty()
                        || word.len() > MAX_WORD_LEN
                        || !word.iter().all(|c| (0x21..=0x7e).contains(c))
                    {
                        return None;
                    }
                    cache.word(shaper, font, word)
                })
                .collect(),
        )
    }

    pub fn compose_line<S: PlatformShaper>(
        &mut self,
        shaper: &S,
        font: S::FontKey,
        font_id: u64,
        utf16: &[u16],
        out: &mut Vec<PositionedGlyph>,
    ) -> bool {
        if !is_word_composable_utf16(utf16) {
            return false;
        }
        let cache = self.table(shaper, font, font_id);
        if !cache.admitted {
            return false;
        }
        cache.compose_unchecked(shaper, font, utf16, out)
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// Rust Atlas Glyph Registry (Zero-Callback Mirror of GPU Atlas Metrics)
// ─────────────────────────────────────────────────────────────────────────────

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
struct RasterBucketKey {
    font_id: u64,
    face: u32,
    scale_key: u64,
    revision: u32,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum AtlasGlyphSlot {
    Empty,
    Oversize,
    Ready {
        page_id: u32,
        texture_id: u32,
        u0: f32,
        v0: f32,
        u1: f32,
        v1: f32,
        left: f32,
        top: f32,
        w_scaled: f64,
        h_scaled: f64,
        kind_word: u32,
    },
}

struct RasterBucket {
    fast: Vec<Option<AtlasGlyphSlot>>,
    overflow: HashMap<u32, AtlasGlyphSlot>,
    count: usize,
}

impl RasterBucket {
    fn new() -> Self {
        Self {
            fast: Vec::new(),
            overflow: HashMap::new(),
            count: 0,
        }
    }

    #[inline]
    fn get(&self, slot_key: u32) -> Option<AtlasGlyphSlot> {
        let idx = slot_key as usize;
        if idx < FAST_SLOT_LIMIT {
            self.fast.get(idx).copied().flatten()
        } else {
            self.overflow.get(&slot_key).copied()
        }
    }

    fn insert(&mut self, slot_key: u32, value: AtlasGlyphSlot) -> Option<AtlasGlyphSlot> {
        let idx = slot_key as usize;
        if idx < FAST_SLOT_LIMIT {
            if idx >= self.fast.len() {
                self.fast.resize(idx + 1, None);
            }
            let prev = self.fast[idx].replace(value);
            if prev.is_none() {
                self.count += 1;
            }
            prev
        } else {
            let prev = self.overflow.insert(slot_key, value);
            if prev.is_none() {
                self.count += 1;
            }
            prev
        }
    }

    fn remove(&mut self, slot_key: u32) -> Option<AtlasGlyphSlot> {
        let idx = slot_key as usize;
        let prev = if idx < FAST_SLOT_LIMIT {
            self.fast.get_mut(idx).and_then(Option::take)
        } else {
            self.overflow.remove(&slot_key)
        };
        if prev.is_some() {
            self.count -= 1;
        }
        prev
    }
}

// At most 64K retained quads per atlas, independent of the number of
// prepared texts. A collision replaces a candidate, never proves identity.
const COMMAND_SLOTS: usize = 512;
const MAX_COMMAND_GLYPHS: usize = 128;

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
struct Placement {
    font_id: u64,
    generation: u64,
    revision: u32,
    scale: u64,
    origin: u64,
    baseline: u64,
}

struct LineCommand {
    placement: Placement,
    text: Box<[u16]>,
    words: Box<[u32]>,
    meta: [f64; META_FLOATS_PER_LINE],
    runs: Box<[[u32; 2]]>,
}

impl LineCommand {
    fn index(placement: Placement, text: &[u16]) -> usize {
        let mut hash = DefaultHasher::new();
        (placement, text).hash(&mut hash);
        hash.finish() as usize % COMMAND_SLOTS
    }

    fn replay(&self, out: &mut [u32], tint: u32) {
        out.copy_from_slice(&self.words);
        if out.get(9).is_some_and(|&old| old != tint) {
            for record in out.chunks_exact_mut(WORDS_PER_GLYPH) {
                record[9] = tint;
            }
        }
    }
}

/// Merge only consecutive uses of the same page, including across line
/// boundaries. An undersized output is retried with one slot per glyph.
#[derive(Default)]
struct PageRuns {
    count: usize,
}

impl PageRuns {
    fn append(&mut self, out: &mut [u32], runs: &[[u32; 2]]) -> bool {
        for &[page, n] in runs {
            let end = self.count * 2;
            if end != 0 && out[end - 2] == page {
                out[end - 1] += n;
            } else if end + 2 <= out.len() {
                out[end..end + 2].copy_from_slice(&[page, n]);
                self.count += 1;
            } else {
                return false;
            }
        }
        true
    }
}

/// Mirror of GPU atlas glyph metrics & UVs, kept synchronized with JS `GlyphAtlas`
/// via `register_slot` and `unregister_page`.
#[derive(Default)]
pub struct AtlasGlyphRegistry {
    buckets: HashMap<RasterBucketKey, RasterBucket>,
    commands: Vec<Option<LineCommand>>,
    page_cells: HashMap<u32, Vec<(RasterBucketKey, u32)>>,
    // Answers without a page never see unregister_page. Bound them independently.
    undrawn: VecDeque<(RasterBucketKey, u32)>,
}

impl AtlasGlyphRegistry {
    pub fn register_slot(
        &mut self,
        font_id: u64,
        face: u32,
        glyph_id: u32,
        phase: u32,
        scale: f64,
        revision: u32,
        slot: AtlasGlyphSlot,
    ) {
        let bkey = RasterBucketKey {
            font_id,
            face,
            scale_key: scale_key(scale),
            revision,
        };
        let slot_key = glyph_id.saturating_mul(SUBPIXEL_PHASES) + (phase % SUBPIXEL_PHASES);
        let bucket = self.buckets.entry(bkey).or_insert_with(RasterBucket::new);
        let previous = bucket.insert(slot_key, slot);
        // New keys cannot occur in complete commands. Replacing or removing
        // an old answer invalidates the proof, even on the same atlas page.
        if previous.is_some_and(|old| old != slot) {
            self.commands.clear();
        }
        if let AtlasGlyphSlot::Ready { page_id, .. } = slot {
            self.page_cells.entry(page_id).or_default().push((bkey, slot_key));
        } else if previous.is_none() {
            self.undrawn.push_back((bkey, slot_key));
            if self.undrawn.len() > MAX_UNDRAWN {
                let (key, id) = self.undrawn.pop_front().unwrap();
                self.remove_if(key, id, |v| !matches!(v, AtlasGlyphSlot::Ready { .. }));
            }
        }
    }

    fn remove_if(
        &mut self,
        key: RasterBucketKey,
        id: u32,
        matches: impl FnOnce(AtlasGlyphSlot) -> bool,
    ) -> bool {
        let Some(bucket) = self.buckets.get_mut(&key) else {
            return false;
        };
        if !bucket.get(id).is_some_and(matches) {
            return false;
        }
        bucket.remove(id);
        self.commands.clear();
        if bucket.count == 0 {
            self.buckets.remove(&key);
        }
        true
    }

    pub fn unregister_page(&mut self, page_id: u32) -> usize {
        let Some(cells) = self.page_cells.remove(&page_id) else {
            return 0;
        };
        cells
            .into_iter()
            .filter(|&(key, id)| {
                self.remove_if(
                    key,
                    id,
                    |v| matches!(v, AtlasGlyphSlot::Ready { page_id: pid, .. } if pid == page_id),
                )
            })
            .count()
    }

    pub fn clear(&mut self) {
        self.commands = Vec::new();
        self.buckets.clear();
        self.page_cells.clear();
        self.undrawn.clear();
    }

    #[inline]
    fn bucket(&self, font_id: u64, face: u32, s_key: u64, revision: u32) -> Option<&RasterBucket> {
        self.buckets.get(&RasterBucketKey {
            font_id,
            face,
            scale_key: s_key,
            revision,
        })
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// Direct 12-Word GPU Quad Emitter (Zero Callbacks, Atomic Outcomes)
// ─────────────────────────────────────────────────────────────────────────────

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EmitOutcome {
    /// Emitted `glyph_count` 12-word GPU records and `page_run_count` `(pageId, count)` pairs.
    Ok {
        glyph_count: usize,
        page_run_count: usize,
    },
    /// At least one glyph was not yet in `AtlasGlyphRegistry`.
    /// Total unique triples required, even when only a prefix fits in `out_missing`.
    MissingRasters { missing_count: usize },
    /// Output buffer `out_words` or `out_page_runs` was too small; `needed_glyphs` is a safe lower bound.
    BufferTooSmall { needed_glyphs: usize },
    /// Encountered an `Oversize` glyph or unshapeable run; caller should fall back to line rasterization.
    Fallback,
}

pub struct EmitPreparedParams {
    pub start_line: usize,
    pub end_line: usize,
    pub row_height: f64,
    pub baseline_offset: f64,
    pub origin_x: f64,
    pub scale: f64,
    pub tint: u32,
    pub revision: u32,
}

/// Emit GPU-ready 12-word glyph quad records for lines `[start_line, end_line)` of a uniform-vertical
/// `PreparedText` directly into `out_words` without any JS callbacks or per-glyph JS objects.
#[allow(clippy::too_many_arguments)]
pub fn emit_prepared_lines<S: PlatformShaper>(
    shaper: &S,
    text_cache: &mut UnifiedTextCache,
    word_cache: &mut WordGlyphCache,
    registry: &mut AtlasGlyphRegistry,
    prepared: &PreparedText,
    font: S::FontKey,
    ranges: &[i32],
    params: &EmitPreparedParams,
    out_words: &mut [u32],
    out_line_meta: &mut [f64],
    out_page_runs: &mut [u32],
    out_missing: &mut [u32],
) -> Result<EmitOutcome, String> {
    if !params.scale.is_finite() || params.scale <= 0.0 {
        return Ok(EmitOutcome::Fallback);
    }
    let total_lines = ranges.first().copied().unwrap_or(0).max(0) as usize;
    let start_line = params.start_line.min(total_lines);
    let end_line = params.end_line.min(total_lines);
    if end_line <= start_line {
        return Ok(EmitOutcome::Ok {
            glyph_count: 0,
            page_run_count: 0,
        });
    }
    let line_span = end_line - start_line;
    if out_line_meta.len() < line_span * META_FLOATS_PER_LINE {
        return Err("outLineMeta buffer too small for requested line range.".into());
    }

    let font_id = prepared.font_id();
    let norm = prepared.normalized_utf16();
    let s_key = scale_key(params.scale);
    let word_cap_glyphs = out_words.len() / WORDS_PER_GLYPH;
    let missing_cap = out_missing.len() / 3;

    let mut glyph_count = 0usize;
    let mut pages = PageRuns::default();
    let mut line_runs = Vec::<[u32; 2]>::new();
    let mut pages_fit = true;

    let mut missing_set: Option<HashSet<(u32, u32, u32)>> = None;
    let mut overflow_glyphs = 0usize;
    let mut scratch_glyphs: Vec<PositionedGlyph> = Vec::new();
    let mut scratch_hyphen_utf16: Vec<u16> = Vec::new();

    for local_idx in 0..line_span {
        let line_idx = start_line + local_idx;
        let rbase = 1 + line_idx * 3;
        if rbase + 2 >= ranges.len() {
            return Err("Wrapped line ranges truncated.".into());
        }
        let u_start = ranges[rbase].max(0) as usize;
        let u_end = ranges[rbase + 1].max(0) as usize;
        let flags = ranges[rbase + 2] as u32;
        if u_start > u_end || u_end > norm.len() {
            return Err("Wrapped line UTF-16 range out of bounds.".into());
        }

        let meta_base = local_idx * META_FLOATS_PER_LINE;
        let has_hyphen = (flags & LINE_FLAG_HYPHEN) != 0;
        let raw_slice = &norm[u_start..u_end];
        if !has_hyphen && !has_non_whitespace_utf16(raw_slice) {
            out_line_meta[meta_base] = 0.0;
            out_line_meta[meta_base + 1] = f64::INFINITY;
            out_line_meta[meta_base + 2] = f64::INFINITY;
            out_line_meta[meta_base + 3] = f64::NEG_INFINITY;
            out_line_meta[meta_base + 4] = f64::NEG_INFINITY;
            out_line_meta[meta_base + 5] = -2.0;
            continue;
        }

        scratch_glyphs.clear();
        let line_slice: &[u16] = if has_hyphen {
            scratch_hyphen_utf16.clear();
            scratch_hyphen_utf16.extend_from_slice(raw_slice);
            scratch_hyphen_utf16.push(u16::from(b'-'));
            &scratch_hyphen_utf16
        } else {
            raw_slice
        };

        let baseline = line_idx as f64 * params.row_height + params.baseline_offset;
        let placement = Placement {
            font_id,
            generation: prepared.generation(),
            revision: params.revision,
            scale: s_key,
            origin: params.origin_x.to_bits(),
            baseline: baseline.to_bits(),
        };
        let index = (line_slice.len() <= MAX_COMMAND_GLYPHS * 2)
            .then(|| LineCommand::index(placement, line_slice));
        let meta = &mut out_line_meta[meta_base..meta_base + META_FLOATS_PER_LINE];
        let first_word = glyph_count * WORDS_PER_GLYPH;
        if let Some(cmd) = index
            .and_then(|i| registry.commands.get(i)?.as_ref())
            .filter(|cmd| cmd.placement == placement && cmd.text.as_ref() == line_slice)
        {
            let n = cmd.words.len() / WORDS_PER_GLYPH;
            if glyph_count + n <= word_cap_glyphs {
                cmd.replay(
                    &mut out_words[first_word..first_word + cmd.words.len()],
                    params.tint,
                );
                meta.copy_from_slice(&cmd.meta);
                pages_fit &= pages.append(out_page_runs, &cmd.runs);
                glyph_count += n;
            } else {
                overflow_glyphs += n;
            }
            continue;
        }

        // Composition streams into scratch. A cached immutable run can be read in place.
        let shaped;
        let glyphs =
            if word_cache.compose_line(shaper, font, font_id, line_slice, &mut scratch_glyphs) {
                scratch_glyphs.as_slice()
            } else {
                shaped = text_cache
                    .shape_segment(shaper, font, font_id, line_slice, false, true, false, true)?;
                let Some(gs) = shaped.glyphs.as_deref() else {
                    return Ok(EmitOutcome::Fallback);
                };
                gs
            };

        let base_pixel_y = js_round(baseline * params.scale);

        line_runs.clear();
        let mut line_glyphs = 0usize;
        let mut l_min_x = f64::INFINITY;
        let mut l_min_y = f64::INFINITY;
        let mut l_max_x = f64::NEG_INFINITY;
        let mut l_max_y = f64::NEG_INFINITY;
        let mut l_single_tex: i64 = -2;

        let mut cached_face = u32::MAX;
        let mut cached_bucket: Option<&RasterBucket> = None;

        for g in glyphs {
            if g.face != cached_face {
                cached_face = g.face;
                cached_bucket = registry.bucket(font_id, g.face, s_key, params.revision);
            }
            let abs_x = params.origin_x + g.x;
            let position = js_round(abs_x * params.scale * f64::from(SUBPIXEL_PHASES));
            let pixel_x = position.div_euclid(i64::from(SUBPIXEL_PHASES));
            let phase = position.rem_euclid(i64::from(SUBPIXEL_PHASES)) as u32;
            let slot_key = g.glyph_id.saturating_mul(SUBPIXEL_PHASES) + phase;

            let slot = cached_bucket.and_then(|b| b.get(slot_key));
            match slot {
                None => {
                    let set = missing_set.get_or_insert_with(HashSet::new);
                    let triple = (g.face, g.glyph_id, phase);
                    if set.insert(triple) && set.len() <= missing_cap {
                        let mbase = (set.len() - 1) * 3;
                        out_missing[mbase] = g.face;
                        out_missing[mbase + 1] = g.glyph_id;
                        out_missing[mbase + 2] = phase;
                    }
                }
                Some(AtlasGlyphSlot::Oversize) => {
                    return Ok(EmitOutcome::Fallback);
                }
                Some(AtlasGlyphSlot::Empty) => {}
                Some(AtlasGlyphSlot::Ready {
                    page_id,
                    texture_id,
                    u0,
                    v0,
                    u1,
                    v1,
                    left,
                    top,
                    w_scaled,
                    h_scaled,
                    kind_word,
                }) => {
                    if missing_set.is_some() {
                        // Already collecting missing rasters for batch warmup; skip quad writes.
                        continue;
                    }
                    if glyph_count >= word_cap_glyphs {
                        overflow_glyphs += 1;
                        continue;
                    }
                    let pixel_y = if g.y == 0.0 {
                        base_pixel_y
                    } else {
                        js_round((baseline - g.y) * params.scale)
                    };
                    let gx = ((pixel_x as f64) + f64::from(left)) / params.scale;
                    let gy = ((pixel_y as f64) + f64::from(top)) / params.scale;
                    let wbase = glyph_count * WORDS_PER_GLYPH;
                    out_words[wbase] = (gx as f32).to_bits();
                    out_words[wbase + 1] = (gy as f32).to_bits();
                    out_words[wbase + 2] = (w_scaled as f32).to_bits();
                    out_words[wbase + 3] = (h_scaled as f32).to_bits();
                    out_words[wbase + 4] = u0.to_bits();
                    out_words[wbase + 5] = v0.to_bits();
                    out_words[wbase + 6] = u1.to_bits();
                    out_words[wbase + 7] = v1.to_bits();
                    out_words[wbase + 8] = 0;
                    out_words[wbase + 9] = params.tint;
                    out_words[wbase + 10] = 0;
                    out_words[wbase + 11] = kind_word;
                    glyph_count += 1;
                    line_glyphs += 1;

                    let gw = w_scaled;
                    let gh = h_scaled;
                    if gw > 0.0 && gh > 0.0 {
                        if gx < l_min_x {
                            l_min_x = gx;
                        }
                        if gy < l_min_y {
                            l_min_y = gy;
                        }
                        if gx + gw > l_max_x {
                            l_max_x = gx + gw;
                        }
                        if gy + gh > l_max_y {
                            l_max_y = gy + gh;
                        }
                    }

                    let tid = i64::from(texture_id);
                    if l_single_tex == -2 {
                        l_single_tex = tid;
                    } else if l_single_tex != tid {
                        l_single_tex = -1;
                    }

                    match line_runs.last_mut() {
                        Some([page, n]) if *page == page_id => *n += 1,
                        _ => line_runs.push([page_id, 1]),
                    }
                }
            }
        }

        let bounds = [
            line_glyphs as f64,
            l_min_x,
            l_min_y,
            l_max_x,
            l_max_y,
            l_single_tex as f64,
        ];
        meta.copy_from_slice(&bounds);
        pages_fit &= pages.append(out_page_runs, &line_runs);
        if let Some(i) = index.filter(|_| {
            missing_set.is_none() && overflow_glyphs == 0 && line_glyphs <= MAX_COMMAND_GLYPHS
        }) {
            if registry.commands.is_empty() {
                registry.commands.resize_with(COMMAND_SLOTS, || None);
            }
            registry.commands[i] = Some(LineCommand {
                placement,
                text: line_slice.into(),
                words: out_words[first_word..glyph_count * WORDS_PER_GLYPH].into(),
                meta: bounds,
                runs: line_runs.as_slice().into(),
            });
        }
    }

    if let Some(missing) = missing_set {
        return Ok(EmitOutcome::MissingRasters {
            missing_count: missing.len(),
        });
    }
    if overflow_glyphs > 0 || !pages_fit {
        return Ok(EmitOutcome::BufferTooSmall {
            needed_glyphs: glyph_count + overflow_glyphs,
        });
    }
    Ok(EmitOutcome::Ok {
        glyph_count,
        page_run_count: pages.count,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::layout::WhiteSpaceMode;
    use crate::{RunMetrics, ShapedRun};
    use std::cell::Cell;

    #[test]
    fn phase_rounding_matches_js_on_both_sides_of_ties() {
        assert_ne!(scale_key(2.0), scale_key(2.0001));
        for integer in -2048..=2048 {
            let tie = integer as f64 + 0.5;
            assert_eq!(js_round(tie.next_down()), integer);
            assert_eq!(js_round(tie), integer + 1);
            assert_eq!(js_round(tie.next_up()), integer + 1);
        }
    }

    #[test]
    fn pageless_answers_do_not_accumulate_across_revisions() {
        let mut registry = AtlasGlyphRegistry::default();
        for revision in 0..2 * MAX_UNDRAWN as u32 {
            registry.register_slot(1, 0, 3, 0, 2.0, revision, AtlasGlyphSlot::Empty);
        }
        assert_eq!(registry.buckets.len(), MAX_UNDRAWN);
        assert!(registry.bucket(1, 0, scale_key(2.0), 0).is_none());
        registry.clear();
        assert!(registry.undrawn.is_empty());
    }

    struct MonospaceGlyphShaper {
        shape_calls: Cell<usize>,
    }

    impl PlatformShaper for MonospaceGlyphShaper {
        type FontKey = u64;

        fn font_metrics(&self, _font: u64) -> (f64, f64) {
            (10.0, 3.0)
        }

        fn shape_run(
            &self,
            _font: u64,
            utf16: &[u16],
            _rtl: bool,
            _kerning: bool,
            need_ink: bool,
            need_glyphs: bool,
        ) -> Result<ShapedRun, String> {
            self.shape_calls.set(self.shape_calls.get() + 1);
            let glyphs = if need_glyphs {
                let mut out = Vec::with_capacity(utf16.len());
                for (i, &ch) in utf16.iter().enumerate() {
                    out.push(PositionedGlyph {
                        face: 0,
                        glyph_id: u32::from(ch),
                        x: (i as f64) * 8.0,
                        y: 0.0,
                        utf16_index: i as u32,
                    });
                }
                Some(out.into())
            } else {
                None
            };
            Ok(ShapedRun {
                metrics: RunMetrics {
                    width: (utf16.len() as f64) * 8.0,
                    left: 0.0,
                    right: (utf16.len() as f64) * 8.0,
                    ascent: 9.0,
                    descent: 2.0,
                    font_ascent: 10.0,
                    font_descent: 3.0,
                },
                has_ink: need_ink,
                glyphs,
            })
        }

        fn caret_advances(&self, _font: u64, utf16: &[u16], _rtl: bool) -> Result<Vec<f64>, String> {
            Ok((0..=utf16.len()).map(|i| (i as f64) * 8.0).collect())
        }
    }

    #[test]
    fn missing_rasters_collect_unique_batch_then_emit_with_zero_warm_shaping() {
        let shaper = MonospaceGlyphShaper {
            shape_calls: Cell::new(0),
        };
        let mut text_cache = UnifiedTextCache::default();
        let mut word_cache = WordGlyphCache::default();
        let mut registry = AtlasGlyphRegistry::default();

        let text: Vec<u16> = "alpha beta alpha".encode_utf16().collect();
        let prepared =
            PreparedText::prepare(&shaper, &mut text_cache, 1, 1, &text, WhiteSpaceMode::Normal)
                .unwrap();
        let wrapped = prepared.wrap(&shaper, &mut text_cache, 1, 88.0, 16.0, usize::MAX).unwrap();
        let mut ranges = vec![wrapped.lines.len() as i32];
        for l in &wrapped.lines {
            ranges.push(l.utf16_start as i32);
            ranges.push(l.utf16_end as i32);
            ranges.push(l.flags as i32);
        }
        assert_eq!(wrapped.lines.len(), 2);

        let params = EmitPreparedParams {
            start_line: 0,
            end_line: 2,
            row_height: 16.0,
            baseline_offset: 11.5,
            origin_x: 0.0,
            scale: 2.0,
            tint: 0xff11_2233,
            revision: 0,
        };
        let mut out_words = vec![0u32; 64 * WORDS_PER_GLYPH];
        let mut out_meta = vec![0.0f64; 2 * META_FLOATS_PER_LINE];
        let mut out_pages = vec![0u32; 16];
        let mut out_missing = vec![0u32; 64 * 3];

        // Cold pass: collects unique missing (face, glyph_id, phase) triples without callbacks.
        let r1 = emit_prepared_lines(
            &shaper,
            &mut text_cache,
            &mut word_cache,
            &mut registry,
            &prepared,
            1,
            &ranges,
            &params,
            &mut out_words,
            &mut out_meta,
            &mut out_pages,
            &mut out_missing,
        )
        .unwrap();
        let missing_count = match r1 {
            EmitOutcome::MissingRasters { missing_count } => missing_count,
            other => panic!("expected MissingRasters, got {other:?}"),
        };
        assert!(missing_count > 1);
        for capacity in 0..missing_count {
            let mut short = vec![0; capacity * 3];
            let outcome = emit_prepared_lines(
                &shaper,
                &mut text_cache,
                &mut word_cache,
                &mut registry,
                &prepared,
                1,
                &ranges,
                &params,
                &mut out_words,
                &mut out_meta,
                &mut out_pages,
                &mut short,
            )
            .unwrap();
            assert_eq!(outcome, EmitOutcome::MissingRasters { missing_count });
            assert_eq!(&short[..], &out_missing[..short.len()]);
        }

        // Register all reported missing rasters into registry (space = Empty, letters = Ready on page 7).
        for i in 0..missing_count {
            let face = out_missing[i * 3];
            let gid = out_missing[i * 3 + 1];
            let phase = out_missing[i * 3 + 2];
            let slot = if gid == 0x20 {
                AtlasGlyphSlot::Empty
            } else {
                AtlasGlyphSlot::Ready {
                    page_id: 7,
                    texture_id: 42,
                    u0: 0.1,
                    v0: 0.2,
                    u1: 0.3,
                    v1: 0.4,
                    left: 1.0,
                    top: -8.0,
                    w_scaled: 6.0,
                    h_scaled: 10.0,
                    kind_word: 5,
                }
            };
            registry.register_slot(1, face, gid, phase, 2.0, 0, slot);
        }

        // Second pass: emits exact packed GPU records with ZERO new OS shaper calls!
        let shapes_before = shaper.shape_calls.get();
        let r2 = emit_prepared_lines(
            &shaper,
            &mut text_cache,
            &mut word_cache,
            &mut registry,
            &prepared,
            1,
            &ranges,
            &params,
            &mut out_words,
            &mut out_meta,
            &mut out_pages,
            &mut out_missing,
        )
        .unwrap();
        assert_eq!(shaper.shape_calls.get(), shapes_before);
        assert_eq!(
            r2,
            EmitOutcome::Ok {
                glyph_count: 14, // "alpha" (5) + "beta" (4) + "alpha" (5)
                page_run_count: 1,
            }
        );
        assert_eq!(out_pages[0], 7);
        assert_eq!(out_pages[1], 14);
        assert_eq!(out_meta[0], 9.0); // line 0: "alpha beta " -> 9 visible glyphs
        assert_eq!(out_meta[META_FLOATS_PER_LINE], 5.0); // line 1: "alpha" -> 5 visible glyphs

        // Evicting page 7 removes all glyphs belonging to page 7 cleanly.
        let removed = registry.unregister_page(7);
        assert!(removed > 0);
        let r3 = emit_prepared_lines(
            &shaper,
            &mut text_cache,
            &mut word_cache,
            &mut registry,
            &prepared,
            1,
            &ranges,
            &params,
            &mut out_words,
            &mut out_meta,
            &mut out_pages,
            &mut out_missing,
        )
        .unwrap();
        assert!(matches!(r3, EmitOutcome::MissingRasters { .. }));
    }

    #[test]
    fn replay_matches_reconstruction_across_page_seams_capacity_and_mutable_ranges() {
        let shaper = MonospaceGlyphShaper {
            shape_calls: Cell::new(0),
        };
        let mut text_cache = UnifiedTextCache::default();
        let mut word_cache = WordGlyphCache::default();
        let mut registry = AtlasGlyphRegistry::default();
        let text: Vec<u16> = "abbaab abbab".encode_utf16().collect();
        let prepared = PreparedText::prepare(
            &shaper,
            &mut text_cache,
            1,
            1,
            &text,
            WhiteSpaceMode::Normal,
        )
        .unwrap();
        let slot = |page| AtlasGlyphSlot::Ready {
            page_id: page,
            texture_id: page + 10,
            u0: 0.1,
            v0: 0.2,
            u1: 0.3,
            v1: 0.4,
            left: 1.,
            top: -8.,
            w_scaled: 6.,
            h_scaled: 10.,
            kind_word: 5,
        };
        for phase in 0..SUBPIXEL_PHASES {
            for (ch, page) in [(b'a', 1), (b'b', 2), (b'-', 3)] {
                registry.register_slot(1, 0, ch.into(), phase, 1., 0, slot(page));
            }
            registry.register_slot(1, 0, 32, phase, 1., 0, AtlasGlyphSlot::Empty);
        }
        let mut emit = |registry: &mut AtlasGlyphRegistry,
                        ranges: &[i32],
                        params: &EmitPreparedParams,
                        cap,
                        page_cap| {
            let mut words = vec![0; cap * WORDS_PER_GLYPH];
            let mut meta = [0.; META_FLOATS_PER_LINE * 2];
            let mut pages = vec![0; 2 * page_cap];
            let outcome = emit_prepared_lines(
                &shaper,
                &mut text_cache,
                &mut word_cache,
                registry,
                &prepared,
                1,
                ranges,
                params,
                &mut words,
                &mut meta,
                &mut pages,
                &mut [0; 64],
            )
            .unwrap();
            (outcome, words, meta, pages)
        };
        let mut params = EmitPreparedParams {
            start_line: 0,
            end_line: 2,
            row_height: 16.,
            baseline_offset: 10.,
            origin_x: 0.,
            scale: 1.,
            tint: 0,
            revision: 0,
        };
        let mut ranges = [2, 0, 2, 0, 2, text.len() as i32, 0];
        for i in 0..64 {
            ranges[2] = 1 + i % 5;
            ranges[4] = ranges[2];
            ranges[3] = if i % 2 == 0 {
                LINE_FLAG_HYPHEN as i32
            } else {
                0
            };
            params.origin_x = (i % 4) as f64 / 4. - 0.5;
            params.baseline_offset = 9.5 + (i % 3) as f64;
            params.tint = i as u32;
            let _ = emit(&mut registry, &ranges, &params, 16, 16);
            params.tint = !params.tint;
            let replay = emit(&mut registry, &ranges, &params, 16, 16);
            let EmitOutcome::Ok {
                glyph_count,
                page_run_count,
            } = replay.0
            else {
                panic!()
            };
            assert_eq!(glyph_count, 11 + usize::from(ranges[3] != 0));
            for (capacity, pages) in [(glyph_count - 1, 16), (16, page_run_count - 1)] {
                assert_eq!(
                    emit(&mut registry, &ranges, &params, capacity, pages).0,
                    EmitOutcome::BufferTooSmall {
                        needed_glyphs: glyph_count
                    }
                );
            }
            assert!(
                replay.1[..glyph_count * WORDS_PER_GLYPH]
                    .chunks_exact(WORDS_PER_GLYPH)
                    .all(|r| r[9] == params.tint)
            );
            let expanded: Vec<_> = replay.3[..page_run_count * 2]
                .chunks_exact(2)
                .flat_map(|r| std::iter::repeat_n(r[0], r[1] as usize))
                .collect();
            let mut source = text.clone();
            if ranges[3] != 0 {
                source.insert(ranges[2] as usize, b'-' as u16);
            }
            let expected: Vec<_> = source
                .iter()
                .filter_map(|&ch| match ch as u8 {
                    b'a' => Some(1),
                    b'b' => Some(2),
                    b'-' => Some(3),
                    _ => None,
                })
                .collect();
            assert_eq!(expanded, expected);
            assert_eq!(page_run_count, expected.chunk_by(|a, b| a == b).count());
            assert!(registry.commands.iter().any(Option::is_some));
            registry.commands.clear();
            assert_eq!(replay, emit(&mut registry, &ranges, &params, 16, 16));
        }
        // Replacing an existing answer on a live page must revoke cached UVs.
        registry.register_slot(1, 0, b'a'.into(), 0, 1., 0, slot(7));
        assert!(registry.commands.is_empty());
        registry.unregister_page(2);
        assert!(matches!(
            emit(&mut registry, &ranges, &params, 16, 16).0,
            EmitOutcome::MissingRasters { .. }
        ));
    }
}
