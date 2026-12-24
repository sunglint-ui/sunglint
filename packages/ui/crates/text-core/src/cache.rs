use std::borrow::Cow;
use std::collections::{HashMap, VecDeque};
use std::hash::{DefaultHasher, Hash, Hasher};

use crate::{GlyphRun, PlatformShaper, PositionedGlyph, RunMetrics};

/// Cached single-pass shaping output for one `(font_id, rtl, kerning, utf16)` run.
#[derive(Clone, Debug)]
pub struct ShapedRun {
    pub metrics: RunMetrics,
    pub has_ink: bool,
    pub glyphs: Option<GlyphRun>,
}

impl ShapedRun {
    pub fn approx_bytes(&self, utf16_len: usize) -> usize {
        let key_bytes = utf16_len * 2 + 64;
        let glyph_bytes = self
            .glyphs
            .as_ref()
            .map_or(0, |g| g.len() * std::mem::size_of::<PositionedGlyph>());
        key_bytes + std::mem::size_of::<Self>() + glyph_bytes
    }

    pub fn satisfies(&self, need_ink: bool, need_glyphs: bool) -> bool {
        (!need_ink || self.has_ink) && (!need_glyphs || self.glyphs.is_some())
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
struct ShapedKey<'a> {
    font_id: u64,
    rtl: bool,
    kerning: bool,
    text: Cow<'a, [u16]>,
}

impl<'a> ShapedKey<'a> {
    fn new(font_id: u64, rtl: bool, kerning: bool, utf16: &'a [u16]) -> Self {
        Self {
            font_id,
            rtl,
            kerning,
            text: Cow::Borrowed(utf16),
        }
    }

    fn retain(self) -> ShapedKey<'static> {
        ShapedKey {
            text: Cow::Owned(self.text.into_owned()),
            ..self
        }
    }

    fn hash64(&self) -> u64 {
        let mut h = DefaultHasher::new();
        self.hash(&mut h);
        h.finish()
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct CacheStats {
    pub generation: u64,
    pub segment_entries: usize,
    pub segment_bytes: usize,
    pub line_entries: usize,
    pub line_bytes: usize,
    pub probation_entries: usize,
    pub hits: u64,
    pub misses: u64,
    pub promotions: u64,
    pub shape_calls: u64,
}

struct BoundedTier {
    max_entries: usize,
    max_bytes: usize,
    bytes: usize,
    map: HashMap<ShapedKey<'static>, (ShapedRun, usize)>,
    order: VecDeque<ShapedKey<'static>>,
}

impl BoundedTier {
    fn new(max_entries: usize, max_bytes: usize) -> Self {
        Self {
            max_entries,
            max_bytes,
            bytes: 0,
            map: HashMap::new(),
            order: VecDeque::new(),
        }
    }

    fn get<'a>(&'a self, key: &ShapedKey<'a>) -> Option<&'a ShapedRun> {
        let entries: &HashMap<ShapedKey<'a>, _> = &self.map;
        entries.get(key).map(|(run, _)| run)
    }

    fn insert(&mut self, key: ShapedKey<'_>, run: ShapedRun) -> bool {
        let cost = run.approx_bytes(key.text.len());
        if cost > self.max_bytes / 4 {
            return false;
        }
        let key = key.retain();
        if let Some((_, old_cost)) = self.map.insert(key.clone(), (run, cost)) {
            self.bytes = self.bytes.saturating_sub(old_cost) + cost;
        } else {
            self.bytes += cost;
            self.order.push_back(key);
        }
        self.evict_to(self.max_entries, self.max_bytes);
        true
    }

    fn evict_to(&mut self, max_entries: usize, max_bytes: usize) -> usize {
        let mut evicted = 0;
        while self.map.len() > max_entries || self.bytes > max_bytes {
            let Some(oldest) = self.order.pop_front() else {
                break;
            };
            if let Some((_, cost)) = self.map.remove(&oldest) {
                self.bytes = self.bytes.saturating_sub(cost);
                evicted += 1;
            }
        }
        evicted
    }

    fn clear(&mut self) -> usize {
        let evicted = self.map.len();
        self.map.clear();
        self.order.clear();
        self.bytes = 0;
        evicted
    }
}

// Both live entries and retired observations are bounded. A promotion
// removes the live index, so reusing its old ring slot cannot erase a newer one.
struct ProbationFilter {
    capacity: usize,
    live: HashMap<u64, usize>,
    slots: Vec<u64>,
    cursor: usize,
}

impl ProbationFilter {
    fn new(capacity: usize) -> Self {
        Self {
            capacity,
            live: HashMap::new(),
            slots: Vec::new(),
            cursor: 0,
        }
    }

    fn observe(&mut self, hash: u64) -> bool {
        if self.live.remove(&hash).is_some() {
            return true;
        }
        if self.capacity == 0 {
            return false;
        }
        if self.slots.len() < self.capacity {
            self.slots.push(hash);
        } else {
            let old = self.slots[self.cursor];
            if self.live.get(&old) == Some(&self.cursor) {
                self.live.remove(&old);
            }
            self.slots[self.cursor] = hash;
        }
        self.live.insert(hash, self.cursor);
        self.cursor = (self.cursor + 1) % self.capacity;
        false
    }

    fn clear(&mut self) {
        self.live.clear();
        self.slots.clear();
        self.cursor = 0;
    }
}

/// Lock-free single-thread unified text shaping cache for the UI worker.
///
/// - **Segment tier**: direct-admitted bounded cache for reusable words & segments.
/// - **Line tier**: 2-hit probationary bounded cache resistant to transient reflow sweeps.
/// - **Generation**: monotonically incremented on [`clear`] to keep JS & Rust in lockstep.
pub struct UnifiedTextCache {
    generation: u64,
    segments: BoundedTier,
    lines: BoundedTier,
    probation: ProbationFilter,
    digit_cells: HashMap<u64, f64>,
    hits: u64,
    misses: u64,
    promotions: u64,
    shape_calls: u64,
}

impl Default for UnifiedTextCache {
    fn default() -> Self {
        Self::new(4096, 512 * 1024, 1024, 1024 * 1024)
    }
}

impl UnifiedTextCache {
    pub fn new(
        max_segments: usize,
        max_segment_bytes: usize,
        max_lines: usize,
        max_line_bytes: usize,
    ) -> Self {
        Self {
            generation: 0,
            segments: BoundedTier::new(max_segments, max_segment_bytes),
            lines: BoundedTier::new(max_lines, max_line_bytes),
            probation: ProbationFilter::new((max_lines * 2).max(16)),
            digit_cells: HashMap::new(),
            hits: 0,
            misses: 0,
            promotions: 0,
            shape_calls: 0,
        }
    }

    pub fn generation(&self) -> u64 {
        self.generation
    }

    pub fn stats(&self) -> CacheStats {
        CacheStats {
            generation: self.generation,
            segment_entries: self.segments.map.len(),
            segment_bytes: self.segments.bytes,
            line_entries: self.lines.map.len(),
            line_bytes: self.lines.bytes,
            probation_entries: self.probation.live.len(),
            hits: self.hits,
            misses: self.misses,
            promotions: self.promotions,
            shape_calls: self.shape_calls,
        }
    }

    /// Fetch or single-pass shape a reusable word/segment (direct admission into segment tier).
    pub fn shape_segment<S: PlatformShaper>(
        &mut self,
        shaper: &S,
        font: S::FontKey,
        font_id: u64,
        utf16: &[u16],
        rtl: bool,
        kerning: bool,
        need_ink: bool,
        need_glyphs: bool,
    ) -> Result<ShapedRun, String> {
        let key = ShapedKey::new(font_id, rtl, kerning, utf16);
        self.resolve(shaper, font, key, need_ink, need_glyphs, true)
    }

    /// Fetch or single-pass shape a whole line using 2-hit probationary admission.
    /// A one-shot transient reflow line never evicts hot cached lines.
    pub fn shape_line<S: PlatformShaper>(
        &mut self,
        shaper: &S,
        font: S::FontKey,
        font_id: u64,
        utf16: &[u16],
        rtl: bool,
        kerning: bool,
        need_ink: bool,
        need_glyphs: bool,
    ) -> Result<ShapedRun, String> {
        let key = ShapedKey::new(font_id, rtl, kerning, utf16);
        self.resolve(shaper, font, key, need_ink, need_glyphs, false)
    }

    /// A key has one owner. Admission policy decides where a *new* result
    /// lives, never which facts can be reused. Borrow UTF-16 until admission.
    fn resolve<S: PlatformShaper>(
        &mut self,
        shaper: &S,
        font: S::FontKey,
        key: ShapedKey<'_>,
        mut ink: bool,
        mut glyphs: bool,
        segment: bool,
    ) -> Result<ShapedRun, String> {
        let word = self.segments.get(&key);
        let prior = word.or_else(|| self.lines.get(&key));
        if let Some(run) = prior {
            if run.satisfies(ink, glyphs) {
                self.hits += 1;
                return Ok(run.clone());
            }
            ink |= run.has_ink;
            glyphs |= run.glyphs.is_some();
        }
        let new = prior.is_none();
        let store_segment = word.is_some() || (new && segment);
        self.misses += 1;
        self.shape_calls += 1;
        let run = shaper.shape_run(font, &key.text, key.rtl, key.kerning, ink, glyphs)?;
        if store_segment {
            self.segments.insert(key, run.clone());
        } else if !new || self.probation.observe(key.hash64()) {
            if new {
                self.promotions += 1;
            }
            self.lines.insert(key, run.clone());
        }
        Ok(run)
    }

    /// Cached tabular-nums digit cell width (`max('0'..'9')`) for a font.
    pub fn digit_cell<S: PlatformShaper>(
        &mut self,
        shaper: &S,
        font: S::FontKey,
        font_id: u64,
    ) -> Result<f64, String> {
        if let Some(&cell) = self.digit_cells.get(&font_id) {
            return Ok(cell);
        }
        let mut max_w = 0.0f64;
        for d in b'0'..=b'9' {
            let w = self
                .shape_segment(shaper, font, font_id, &[u16::from(d)], false, true, false, false)?
                .metrics
                .width;
            max_w = max_w.max(w);
        }
        if self.digit_cells.len() >= 256 {
            self.digit_cells.clear();
        }
        self.digit_cells.insert(font_id, max_w);
        Ok(max_w)
    }

    /// Atomically clear all tiers and advance `generation`.
    pub fn clear(&mut self) -> usize {
        self.generation = self.generation.wrapping_add(1);
        self.probation.clear();
        self.digit_cells.clear();
        self.segments.clear() + self.lines.clear()
    }

    /// Background residency shrink:
    /// - level 0: no-op
    /// - level 1 (soft): clear transient line tier + shrink segment tier to 50%
    /// - level >= 2 (aggressive): clear line tier + probation + shrink segment tier to 25%
    pub fn shrink(&mut self, level: u32) -> usize {
        match level {
            0 => 0,
            1 => {
                let evicted_lines = self.lines.clear();
                let evicted_segs = self
                    .segments
                    .evict_to(self.segments.max_entries / 2, self.segments.max_bytes / 2);
                evicted_lines + evicted_segs
            }
            _ => {
                let evicted_lines = self.lines.clear();
                self.probation.clear();
                self.digit_cells.clear();
                let evicted_segs = self
                    .segments
                    .evict_to(self.segments.max_entries / 4, self.segments.max_bytes / 4);
                evicted_lines + evicted_segs
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    struct MockShaper {
        calls: Cell<u64>,
    }

    impl PlatformShaper for MockShaper {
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
            self.calls.set(self.calls.get() + 1);
            let width = utf16.len() as f64 * 7.0;
            Ok(ShapedRun {
                metrics: RunMetrics {
                    width,
                    left: 0.0,
                    right: width,
                    ascent: if need_ink { 9.0 } else { 0.0 },
                    descent: if need_ink { 2.0 } else { 0.0 },
                    font_ascent: 10.0,
                    font_descent: 3.0,
                },
                has_ink: need_ink,
                glyphs: need_glyphs.then(|| {
                    utf16
                        .iter()
                        .enumerate()
                        .map(|(i, &ch)| PositionedGlyph {
                            face: 0,
                            glyph_id: u32::from(ch),
                            x: (i as f64) * 7.0,
                            y: 0.0,
                            utf16_index: i as u32,
                        })
                        .collect()
                }),
            })
        }

        fn caret_advances(&self, _font: u64, utf16: &[u16], _rtl: bool) -> Result<Vec<f64>, String> {
            Ok((0..=utf16.len()).map(|i| i as f64 * 7.0).collect())
        }
    }

    #[test]
    fn two_hit_line_cache_resists_transient_reflow_sweeps() {
        let shaper = MockShaper { calls: Cell::new(0) };
        let mut cache = UnifiedTextCache::new(64, 64 * 1024, 4, 64 * 1024);
        let hot: Vec<u16> = "hot line".encode_utf16().collect();

        // 1st sight enters probation only.
        cache.shape_line(&shaper, 1, 1, &hot, false, true, true, false).unwrap();
        assert_eq!(cache.stats().line_entries, 0);
        // 2nd sight promotes into Main.
        cache.shape_line(&shaper, 1, 1, &hot, false, true, true, false).unwrap();
        assert_eq!(cache.stats().line_entries, 1);
        assert_eq!(cache.stats().promotions, 1);

        // Sweep 64 one-shot transient lines: hot line must survive untouched!
        for i in 0..64u16 {
            let line: Vec<u16> = format!("transient-{i}").encode_utf16().collect();
            cache.shape_line(&shaper, 1, 1, &line, false, true, true, false).unwrap();
        }
        assert_eq!(cache.stats().line_entries, 1);

        let before = shaper.calls.get();
        cache.shape_line(&shaper, 1, 1, &hot, false, true, true, false).unwrap();
        assert_eq!(shaper.calls.get(), before);
    }

    #[test]
    fn single_pass_upgrade_preserves_existing_ink_and_glyphs() {
        let shaper = MockShaper { calls: Cell::new(0) };
        let mut cache = UnifiedTextCache::default();
        let word: Vec<u16> = "hello".encode_utf16().collect();

        let r1 = cache.shape_segment(&shaper, 1, 1, &word, false, true, false, false).unwrap();
        assert!(!r1.has_ink && r1.glyphs.is_none());
        let r2 = cache.shape_segment(&shaper, 1, 1, &word, false, true, true, false).unwrap();
        assert!(r2.has_ink && r2.glyphs.is_none());
        // Requesting glyphs preserves `has_ink = true` from the upgraded entry.
        let r3 = cache.shape_segment(&shaper, 1, 1, &word, false, true, false, true).unwrap();
        assert!(r3.has_ink && r3.glyphs.is_some());
        let before = shaper.calls.get();
        let r4 = cache.shape_segment(&shaper, 1, 1, &word, false, true, true, true).unwrap();
        assert_eq!(shaper.calls.get(), before);
        assert!(r4.has_ink && r4.glyphs.is_some());
        assert!(std::sync::Arc::ptr_eq(
            r3.glyphs.as_ref().unwrap(),
            r4.glyphs.as_ref().unwrap(),
        ));
    }

    #[test]
    fn clear_advances_generation_and_shrink_respects_levels() {
        let shaper = MockShaper { calls: Cell::new(0) };
        let mut cache = UnifiedTextCache::new(16, 64 * 1024, 8, 64 * 1024);
        for i in 0..16u16 {
            let w: Vec<u16> = format!("w{i}").encode_utf16().collect();
            cache.shape_segment(&shaper, 1, 1, &w, false, true, false, false).unwrap();
        }
        assert_eq!(cache.stats().segment_entries, 16);
        assert_eq!(cache.shrink(1), 8);
        assert_eq!(cache.stats().segment_entries, 8);
        assert_eq!(cache.shrink(2), 4);
        assert_eq!(cache.stats().segment_entries, 4);

        let g0 = cache.generation();
        assert_eq!(cache.clear(), 4);
        assert_eq!(cache.generation(), g0 + 1);
        assert_eq!(cache.stats().segment_entries, 0);
        assert_eq!(cache.stats().line_entries, 0);
    }

    #[test]
    fn cross_tier_consumers_preserve_the_union_of_layout_and_draw_evidence() {
        let shaper = MockShaper {
            calls: Cell::new(0),
        };
        for segment_first in [false, true] {
            for ink_first in [false, true] {
                let mut cache = UnifiedTextCache::default();
                let text = [0x61, 0x62];
                let read = |cache: &mut UnifiedTextCache, segment, ink, glyphs| {
                    if segment {
                        cache
                            .shape_segment(&shaper, 1, 1, &text, false, true, ink, glyphs)
                            .unwrap()
                    } else {
                        cache
                            .shape_line(&shaper, 1, 1, &text, false, true, ink, glyphs)
                            .unwrap()
                    }
                };
                for _ in 0..2 {
                    read(&mut cache, segment_first, ink_first, !ink_first);
                }
                let before = shaper.calls.get();
                for segment in [!segment_first, segment_first, !segment_first] {
                    let run = read(&mut cache, segment, !ink_first, ink_first);
                    assert!(run.satisfies(true, true));
                }
                assert_eq!(shaper.calls.get(), before + 1);
                assert_eq!(
                    cache.stats().line_entries + cache.stats().segment_entries,
                    1
                );
            }
        }
    }

    #[test]
    fn probation_is_bounded_even_when_every_other_observation_promotes() {
        let mut filter = ProbationFilter::new(3);
        for hash in 0..10000 {
            assert!(!filter.observe(hash));
            assert!(filter.observe(hash));
            assert!(filter.slots.len() <= 3);
        }
        filter.clear();
        for (hash, promoted) in [
            (1, false),
            (1, true),
            (1, false),
            (2, false),
            (3, false),
            (1, true),
        ] {
            assert_eq!(filter.observe(hash), promoted);
        }
    }
}
