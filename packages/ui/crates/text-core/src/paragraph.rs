use std::collections::HashMap;
use std::sync::{Arc, OnceLock};

use unicode_bidi::{BidiInfo, Level};

use crate::cache::UnifiedTextCache;
use crate::layout::{LINE_FLAG_HYPHEN, WhiteSpaceMode};
use crate::segment::{
    RawSegment, SegmentKind, grapheme_boundaries_utf16, is_ascii_printable_or_ws,
    is_ascii_whitespace, segment_utf16,
};
use crate::{PlatformShaper, RunMetrics};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TextDirection {
    Auto = 0,
    Ltr = 1,
    Rtl = 2,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OverflowMode {
    Clip = 0,
    Ellipsis = 1,
}

/// Bitflags packed into `PackedFragment::flags`.
pub const FRAG_FLAG_RTL: u32 = 1 << 0;
pub const FRAG_FLAG_ELLIPSIS: u32 = 1 << 1;
pub const FRAG_FLAG_HYPHEN: u32 = 1 << 2;
pub const FRAG_FLAG_NORMALIZED_SLICE: u32 = 1 << 3;

/// Input run passed into [`PreparedParagraph::prepare`].
#[derive(Clone, Debug)]
pub struct ParagraphRunInput {
    pub font_slot: u16,
    pub font_id: u64,
    pub utf16: Vec<u16>,
    pub letter_spacing: f64,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PackedLine {
    pub y: f64,
    pub height: f64,
    pub baseline: f64,
    pub width: f64,
    pub left: f64,
    pub right: f64,
    pub rtl: bool,
    pub fragment_start: u32,
    pub fragment_count: u32,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PackedFragment {
    pub font_slot: u16,
    pub run_index: u32,
    pub source_start: u32,
    pub source_end: u32,
    pub slice_start: u32,
    pub slice_end: u32,
    pub flags: u32,
    pub x: f64,
    pub advance: f64,
    pub paint_offset: f64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct ParagraphWrapOutput {
    pub height: f64,
    pub lines: Vec<PackedLine>,
    pub fragments: Vec<PackedFragment>,
    /// Minimum content width at or above which line breaks, boxes, and source spans are proven invariant.
    pub fit_width: Option<f64>,
}

/// Fast O(n) check for any RTL / bidi-control UTF-16 code unit.
pub fn needs_bidi_utf16(utf16: &[u16]) -> bool {
    for &u in utf16 {
        if u < 0x0590 {
            continue;
        }
        if (0x0590..=0x08FF).contains(&u)
            || u == 0x200F
            || (0x202A..=0x202E).contains(&u)
            || (0x2066..=0x2069).contains(&u)
            || (0xFB1D..=0xFDFF).contains(&u)
            || (0xFE70..=0xFEFF).contains(&u)
            || (0xD802..=0xD803).contains(&u)
            || u == 0xD83A
            || u == 0xD83B
        {
            return true;
        }
    }
    false
}

fn is_cursive_utf16(utf16: &[u16]) -> bool {
    utf16.iter().any(|&u| {
        (0x0600..=0x077F).contains(&u)
            || (0x07C0..=0x07FF).contains(&u)
            || (0x0840..=0x08FF).contains(&u)
            || (0x1800..=0x18AF).contains(&u)
            || (0xFB50..=0xFDFF).contains(&u)
            || (0xFE70..=0xFEFF).contains(&u)
    })
}

fn is_bidi_control_u16(u: u16) -> bool {
    u == 0x200E
        || u == 0x200F
        || u == 0x061C
        || (0x202A..=0x202E).contains(&u)
        || (0x2066..=0x2069).contains(&u)
}

fn resolve_bidi_levels(utf16: &[u16], direction: TextDirection) -> Option<(u8, Vec<u8>)> {
    if direction != TextDirection::Rtl && !needs_bidi_utf16(utf16) {
        return None;
    }
    let mut utf8 = String::with_capacity(utf16.len());
    let mut u16_lens: Vec<usize> = Vec::with_capacity(utf16.len());
    for ch in std::char::decode_utf16(utf16.iter().copied()) {
        let ch = ch.unwrap_or('\u{FFFD}');
        utf8.push(ch);
        u16_lens.push(ch.len_utf16());
    }
    let default_level = match direction {
        TextDirection::Auto => None,
        TextDirection::Ltr => Some(Level::ltr()),
        TextDirection::Rtl => Some(Level::rtl()),
    };
    let info = BidiInfo::new(&utf8, default_level);
    let base_level = info
        .paragraphs
        .first()
        .map_or(if direction == TextDirection::Rtl { 1 } else { 0 }, |p| {
            p.level.number()
        });
    let mut levels = Vec::with_capacity(utf16.len());
    let mut byte_idx = 0usize;
    for (ch, u16_len) in utf8.chars().zip(u16_lens) {
        let lvl = info.levels.get(byte_idx).map_or(base_level, |l| l.number());
        for _ in 0..u16_len {
            levels.push(lvl);
        }
        byte_idx += ch.len_utf8();
    }
    Some((base_level, levels))
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct ParagraphEditReuse {
    pub reused_prefix_blocks: u32,
    pub middle_blocks: u32,
    pub reused_suffix_blocks: u32,
    pub prev_total_blocks: u32,
    pub next_total_blocks: u32,
}

/// Flat document run span (UTF-16 byte offsets into `doc_utf16`).
#[derive(Clone, Copy, Debug)]
pub struct DocRunSpan {
    pub run_index: u32,
    pub font_slot: u16,
    pub letter_spacing: f64,
    pub doc_start: u32,
    pub doc_end: u32,
}

#[derive(Clone, Copy, Debug)]
struct BlockSpan {
    doc_start: u32,
    doc_end: u32,
    first_run_pos: u32,
    run_count: u32,
    terminating_break_len: u8,
}

#[derive(Clone, Copy, Debug)]
struct MeasuredPiece {
    /// Run index relative to `PreparedBlock::first_run_index`.
    run_index: u32,
    font_slot: u16,
    font_id: u64,
    /// Offsets into `PreparedBlockCore::text_utf16` (normalized in Normal mode, raw in PreWrap).
    text_start: u32,
    text_end: u32,
    /// Offsets relative to `PreparedBlock::doc_utf16_start`.
    doc_start: u32,
    doc_end: u32,
    advance: f64,
    paint_offset: f64,
    letter_spacing: f64,
}

#[derive(Clone, Debug)]
struct MeasuredChunk {
    kind: SegmentKind,
    total_advance: f64,
    piece_start: u32,
    piece_count: u32,
}

#[derive(Clone, Copy, Debug)]
struct RelSingleFragment {
    font_slot: u16,
    rel_run_index: u32,
    rel_source_start: u32,
    rel_source_end: u32,
    rel_slice_start: u32,
    rel_slice_end: u32,
    flags: u32,
    x: f64,
    advance: f64,
    paint_offset: f64,
}

#[derive(Clone, Debug)]
struct SingleLineSnapshot {
    ascent: f64,
    descent: f64,
    width: f64,
    ink_left: f64,
    ink_right: f64,
    rtl: bool,
    fragments: Vec<RelSingleFragment>,
}

#[derive(Debug)]
struct PreparedBlockCore {
    raw_len: u32,
    terminating_break_len: u8,
    uses_normalized_slice: bool,
    text_utf16: Vec<u16>,
    chunks: Vec<MeasuredChunk>,
    pieces: Vec<MeasuredPiece>,
    natural_width: f64,
    uniform_vertical: bool,
    bidi: Option<(u8, Vec<u8>)>,
    has_soft_hyphens: bool,
    single_line_fit: bool,
    single_run_meta: Option<(u16, u64)>,
    single_line: OnceLock<SingleLineSnapshot>,
}

#[derive(Clone, Debug)]
struct PreparedBlock {
    doc_utf16_start: u32,
    doc_utf16_end: u32,
    first_run_index: u32,
    /// Offset of this block's text in `PreparedParagraph::normalized_text` (or doc text when verbatim).
    norm_base: u32,
    core: Arc<PreparedBlockCore>,
}

#[derive(Clone, Debug)]
enum BlockSlot {
    Pending(BlockSpan),
    Prepared(PreparedBlock),
}

impl BlockSlot {
    fn doc_start(&self) -> u32 {
        match self {
            BlockSlot::Pending(s) => s.doc_start,
            BlockSlot::Prepared(p) => p.doc_utf16_start,
        }
    }

    fn doc_end(&self) -> u32 {
        match self {
            BlockSlot::Pending(s) => s.doc_end,
            BlockSlot::Prepared(p) => p.doc_utf16_end,
        }
    }

    fn terminating_break_len(&self) -> u8 {
        match self {
            BlockSlot::Pending(s) => s.terminating_break_len,
            BlockSlot::Prepared(p) => p.core.terminating_break_len,
        }
    }
}

const MAX_BLOCK_DEDUP_BUCKETS: usize = 512;

fn hash_single_run_block(body: &[u16], break_len: u8, font_slot: u16, spacing_bits: u64) -> u64 {
    let mut h: u64 = 0xcbf29ce484222325;
    h ^= u64::from(break_len) | (u64::from(font_slot) << 8);
    h = h.wrapping_mul(0x100000001b3);
    h ^= spacing_bits;
    h = h.wrapping_mul(0x100000001b3);
    for &u in body {
        h ^= u64::from(u);
        h = h.wrapping_mul(0x100000001b3);
    }
    h
}

/// Multi-run, Bidi-aware, lazily block-prepared native paragraph.
pub struct PreparedParagraph {
    generation: u64,
    mode: WhiteSpaceMode,
    direction: TextDirection,
    tabular_nums: bool,
    total_utf16_len: u32,
    font_ids: Vec<u64>,
    base_ascent: f64,
    base_descent: f64,
    doc_utf16: Arc<[u16]>,
    doc_runs: Arc<[DocRunSpan]>,
    scanned_utf16: u32,
    scanned_run_pos: usize,
    all_blocks_discovered: bool,
    /// Concatenated normalized UTF-16 when `mode == Normal` collapses whitespace; empty when verbatim.
    normalized_text: Vec<u16>,
    blocks: Vec<BlockSlot>,
    block_dedup: HashMap<u64, Vec<Arc<PreparedBlockCore>>>,
    has_bidi: bool,
    ideal_width: Option<f64>,
    width_prefix_parts: usize,
    width_prefix_max: f64,
    digit_cells: Vec<Option<f64>>,
    ellipsis_advance: Option<f64>,
}

impl PreparedParagraph {
    pub fn prepare<S: PlatformShaper>(
        shaper_fonts: &[(&S, S::FontKey)],
        font_ids: Vec<u64>,
        runs: &[ParagraphRunInput],
        mode: WhiteSpaceMode,
        direction: TextDirection,
        tabular_nums: bool,
        cache: &mut UnifiedTextCache,
    ) -> Result<Self, String> {
        let mut total_len = 0usize;
        for run in runs {
            total_len += run.utf16.len();
        }
        let mut doc_utf16 = Vec::with_capacity(total_len);
        let mut doc_runs = Vec::with_capacity(runs.len());
        for (i, run) in runs.iter().enumerate() {
            let start = doc_utf16.len() as u32;
            doc_utf16.extend_from_slice(&run.utf16);
            let end = doc_utf16.len() as u32;
            if end > start {
                doc_runs.push(DocRunSpan {
                    run_index: i as u32,
                    font_slot: run.font_slot,
                    letter_spacing: run.letter_spacing,
                    doc_start: start,
                    doc_end: end,
                });
            }
        }
        Self::prepare_from_flat(
            shaper_fonts,
            font_ids,
            Arc::from(doc_utf16),
            Arc::from(doc_runs),
            mode,
            direction,
            tabular_nums,
            cache,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn prepare_from_flat<S: PlatformShaper>(
        shaper_fonts: &[(&S, S::FontKey)],
        font_ids: Vec<u64>,
        doc_utf16: Arc<[u16]>,
        doc_runs: Arc<[DocRunSpan]>,
        mode: WhiteSpaceMode,
        direction: TextDirection,
        tabular_nums: bool,
        cache: &mut UnifiedTextCache,
    ) -> Result<Self, String> {
        let (base_ascent, base_descent) = shaper_fonts
            .first()
            .map_or((0.0, 0.0), |(s, k)| s.font_metrics(*k));

        let total_len = doc_utf16.len() as u32;
        let any_bidi = direction == TextDirection::Rtl || needs_bidi_utf16(&doc_utf16);
        let digit_cells = if tabular_nums {
            vec![None; font_ids.len().max(1)]
        } else {
            Vec::new()
        };

        let (blocks, scanned_utf16, scanned_run_pos, all_blocks_discovered) =
            if total_len == 0 {
                (Vec::new(), 0, 0, true)
            } else if mode == WhiteSpaceMode::Normal {
                (
                    vec![BlockSlot::Pending(BlockSpan {
                        doc_start: 0,
                        doc_end: total_len,
                        first_run_pos: 0,
                        run_count: doc_runs.len() as u32,
                        terminating_break_len: 0,
                    })],
                    total_len,
                    doc_runs.len(),
                    true,
                )
            } else {
                // PreWrap: discover blocks lazily on demand!
                (Vec::new(), 0, 0, false)
            };

        let mut para = Self {
            generation: cache.generation(),
            mode,
            direction,
            tabular_nums,
            total_utf16_len: total_len,
            font_ids,
            base_ascent,
            base_descent,
            doc_utf16,
            doc_runs,
            scanned_utf16,
            scanned_run_pos,
            all_blocks_discovered,
            normalized_text: Vec::new(),
            blocks,
            block_dedup: HashMap::new(),
            has_bidi: any_bidi,
            ideal_width: if total_len == 0 { Some(0.0) } else { None },
            width_prefix_parts: 0,
            width_prefix_max: 0.0,
            digit_cells,
            ellipsis_advance: None,
        };

        // For Normal mode (always 1 block), prepare eagerly so `normalized_text` and `ideal_width`
        // are immediately ready in a single call.
        if mode == WhiteSpaceMode::Normal && !para.blocks.is_empty() {
            para.ensure_block(0, shaper_fonts, cache)?;
            if let BlockSlot::Prepared(block) = &para.blocks[0] {
                para.ideal_width = Some(block.core.natural_width);
                if block.core.uses_normalized_slice {
                    para.normalized_text = block.core.text_utf16.clone();
                }
            }
        }

        Ok(para)
    }

    /// Incrementally prepare a PreWrap paragraph by reusing unchanged prefix and suffix
    /// `PreparedBlockCore` arcs from `prev`. `middle_utf16` holds only the edited slice
    /// replacing `prev.doc_utf16[prefix_cut..prev_suffix_cut]`.
    #[allow(clippy::too_many_arguments)]
    pub fn prepare_from_edit<S: PlatformShaper>(
        prev: &PreparedParagraph,
        prefix_cut: u32,
        prev_suffix_cut: u32,
        middle_utf16: &[u16],
        next_runs_meta: &[(u32, u16, f64, u32, u32)],
        shaper_fonts: &[(&S, S::FontKey)],
        font_ids: Vec<u64>,
        mode: WhiteSpaceMode,
        direction: TextDirection,
        tabular_nums: bool,
        cache: &mut UnifiedTextCache,
    ) -> Result<(Self, ParagraphEditReuse), String> {
        let prev_len = prev.total_utf16_len;
        let p_cut = prefix_cut.min(prev_len);
        let s_cut = prev_suffix_cut.clamp(p_cut, prev_len);
        let next_total_len = (p_cut as usize) + middle_utf16.len() + ((prev_len - s_cut) as usize);

        let mut next_doc_utf16 = Vec::with_capacity(next_total_len);
        next_doc_utf16.extend_from_slice(&prev.doc_utf16[..p_cut as usize]);
        next_doc_utf16.extend_from_slice(middle_utf16);
        next_doc_utf16.extend_from_slice(&prev.doc_utf16[s_cut as usize..]);

        let mut next_doc_runs = Vec::with_capacity(next_runs_meta.len());
        for &(run_index, font_slot, letter_spacing, doc_start, doc_end) in next_runs_meta {
            if doc_end > doc_start {
                next_doc_runs.push(DocRunSpan {
                    run_index,
                    font_slot,
                    letter_spacing,
                    doc_start,
                    doc_end,
                });
            }
        }

        let next_doc_arc: Arc<[u16]> = Arc::from(next_doc_utf16);
        let next_runs_arc: Arc<[DocRunSpan]> = Arc::from(next_doc_runs);

        let compatible = prev.generation == cache.generation()
            && prev.mode == WhiteSpaceMode::PreWrap
            && mode == WhiteSpaceMode::PreWrap
            && prev.direction == direction
            && prev.tabular_nums == tabular_nums
            && prev.font_ids == font_ids
            && !next_doc_arc.is_empty();

        if !compatible {
            let para = Self::prepare_from_flat(
                shaper_fonts,
                font_ids,
                next_doc_arc,
                next_runs_arc,
                mode,
                direction,
                tabular_nums,
                cache,
            )?;
            return Ok((para, ParagraphEditReuse::default()));
        }

        let doc_delta = (middle_utf16.len() as i64) - ((s_cut - p_cut) as i64);
        let single_uniform_run = prev.doc_runs.len() == 1
            && next_runs_arc.len() == 1
            && prev.doc_runs[0].font_slot == next_runs_arc[0].font_slot
            && prev.doc_runs[0].letter_spacing.to_bits() == next_runs_arc[0].letter_spacing.to_bits();

        // 1. Reuse congruent prefix blocks from `prev.blocks`.
        let mut blocks: Vec<BlockSlot> = Vec::with_capacity(prev.blocks.len().saturating_add(4));
        let mut next_run_cursor = 0usize;
        let mut prev_run_cursor = 0usize;
        let mut prefix_end_u16 = 0u32;
        let mut reused_prefix = 0usize;

        for prev_slot in &prev.blocks {
            let b_start = prev_slot.doc_start();
            let b_end = prev_slot.doc_end();
            if b_end > p_cut {
                break;
            }
            let break_len = prev_slot.terminating_break_len();
            if break_len == 0 && !(middle_utf16.is_empty() && s_cut == prev_len && b_end == prev_len) {
                break;
            }
            // Guard CRLF seam: '\r' at b_end == p_cut followed by '\n' in next_doc merges into '\r\n'.
            if b_end == p_cut
                && break_len == 1
                && b_end > 0
                && prev.doc_utf16[b_end as usize - 1] == 0x000D
                && next_doc_arc.get(b_end as usize) == Some(&0x000A)
            {
                break;
            }
            let (next_first_run_pos, next_run_count, next_first_run_index) = if single_uniform_run {
                (0u32, 1u32, next_runs_arc[0].run_index)
            } else {
                let Some(matched) = match_block_runs(
                    &prev.doc_runs,
                    &mut prev_run_cursor,
                    b_start,
                    b_end,
                    &next_runs_arc,
                    &mut next_run_cursor,
                    b_start,
                    b_end,
                ) else {
                    break;
                };
                matched
            };

            match prev_slot {
                BlockSlot::Prepared(pb) => {
                    blocks.push(BlockSlot::Prepared(PreparedBlock {
                        doc_utf16_start: b_start,
                        doc_utf16_end: b_end,
                        first_run_index: next_first_run_index,
                        norm_base: pb.norm_base,
                        core: Arc::clone(&pb.core),
                    }));
                }
                BlockSlot::Pending(sp) => {
                    blocks.push(BlockSlot::Pending(BlockSpan {
                        doc_start: b_start,
                        doc_end: b_end,
                        first_run_pos: next_first_run_pos,
                        run_count: next_run_count,
                        terminating_break_len: sp.terminating_break_len,
                    }));
                }
            }
            prefix_end_u16 = b_end;
            reused_prefix += 1;
        }

        // 2. If `prev` discovered all its blocks, find & reuse congruent suffix blocks too!
        let mut reused_suffix = 0usize;
        let mut middle_blocks = 0usize;
        let mut scanned_utf16 = prefix_end_u16;
        let mut scanned_run_pos = find_run_pos(&next_runs_arc, prefix_end_u16);
        let mut all_blocks_discovered = prefix_end_u16 == next_doc_arc.len() as u32;
        let prev_total_blocks = if prev.all_blocks_discovered {
            prev.blocks.len() as u32
        } else {
            0
        };

        if prev.all_blocks_discovered && !all_blocks_discovered {
            // Binary search for the first block in prev.blocks[reused_prefix..] with doc_start >= s_cut.
            let tail = &prev.blocks[reused_prefix..];
            let mut s_idx = reused_prefix + tail.partition_point(|b| b.doc_start() < s_cut);

            // Advance past any block whose start seam in next_doc is not a valid hard-break boundary.
            while s_idx < prev.blocks.len() {
                let next_s_start = (prev.blocks[s_idx].doc_start() as i64 + doc_delta) as usize;
                let seam_ok = if next_s_start == 0 {
                    true
                } else {
                    let prev_u = next_doc_arc[next_s_start - 1];
                    matches!(prev_u, 0x000A | 0x000D | 0x000C)
                        && !(prev_u == 0x000D && next_doc_arc.get(next_s_start) == Some(&0x000A))
                };
                if seam_ok {
                    break;
                }
                s_idx += 1;
            }

            // Collect congruent suffix blocks (in multi-run mode, ensure all suffix blocks match runs).
            let mut suffix_slots: Vec<BlockSlot> = Vec::new();
            if s_idx < prev.blocks.len() {
                let mut valid_start = s_idx;
                if !single_uniform_run {
                    // Find the earliest suffix index from which ALL remaining blocks are run-congruent.
                    let mut p_rc = find_run_pos(&prev.doc_runs, prev.blocks[s_idx].doc_start());
                    let mut n_rc = find_run_pos(
                        &next_runs_arc,
                        (prev.blocks[s_idx].doc_start() as i64 + doc_delta) as u32,
                    );
                    for idx in s_idx..prev.blocks.len() {
                        let b = &prev.blocks[idx];
                        let nb_start = (b.doc_start() as i64 + doc_delta) as u32;
                        let nb_end = (b.doc_end() as i64 + doc_delta) as u32;
                        if match_block_runs(
                            &prev.doc_runs,
                            &mut p_rc,
                            b.doc_start(),
                            b.doc_end(),
                            &next_runs_arc,
                            &mut n_rc,
                            nb_start,
                            nb_end,
                        )
                        .is_none()
                        {
                            valid_start = idx + 1;
                        }
                    }
                }
                if valid_start < prev.blocks.len() {
                    let mut p_rc = find_run_pos(&prev.doc_runs, prev.blocks[valid_start].doc_start());
                    let mut n_rc = find_run_pos(
                        &next_runs_arc,
                        (prev.blocks[valid_start].doc_start() as i64 + doc_delta) as u32,
                    );
                    suffix_slots.reserve(prev.blocks.len() - valid_start);
                    for prev_slot in &prev.blocks[valid_start..] {
                        let nb_start = (prev_slot.doc_start() as i64 + doc_delta) as u32;
                        let nb_end = (prev_slot.doc_end() as i64 + doc_delta) as u32;
                        let (n_rpos, n_rcnt, n_fidx) = if single_uniform_run {
                            (0u32, 1u32, next_runs_arc[0].run_index)
                        } else {
                            match_block_runs(
                                &prev.doc_runs,
                                &mut p_rc,
                                prev_slot.doc_start(),
                                prev_slot.doc_end(),
                                &next_runs_arc,
                                &mut n_rc,
                                nb_start,
                                nb_end,
                            )
                            .unwrap()
                        };
                        match prev_slot {
                            BlockSlot::Prepared(pb) => {
                                suffix_slots.push(BlockSlot::Prepared(PreparedBlock {
                                    doc_utf16_start: nb_start,
                                    doc_utf16_end: nb_end,
                                    first_run_index: n_fidx,
                                    norm_base: pb.norm_base,
                                    core: Arc::clone(&pb.core),
                                }));
                            }
                            BlockSlot::Pending(sp) => {
                                suffix_slots.push(BlockSlot::Pending(BlockSpan {
                                    doc_start: nb_start,
                                    doc_end: nb_end,
                                    first_run_pos: n_rpos,
                                    run_count: n_rcnt,
                                    terminating_break_len: sp.terminating_break_len,
                                }));
                            }
                        }
                    }
                }
            }

            // Discover ONLY the middle blocks between `prefix_end_u16` and `suffix_start_u16`.
            let middle_end_u16 = suffix_slots
                .first()
                .map_or(next_doc_arc.len() as u32, |b| b.doc_start());
            let mut pos = prefix_end_u16 as usize;
            let mut rpos = find_run_pos(&next_runs_arc, prefix_end_u16);
            while pos < middle_end_u16 as usize {
                let (span, next_pos, next_rpos) =
                    scan_one_prewrap_block(&next_doc_arc, &next_runs_arc, pos, middle_end_u16 as usize, rpos);
                blocks.push(BlockSlot::Pending(span));
                middle_blocks += 1;
                pos = next_pos;
                rpos = next_rpos;
            }
            reused_suffix = suffix_slots.len();
            blocks.extend(suffix_slots);
            scanned_utf16 = next_doc_arc.len() as u32;
            scanned_run_pos = next_runs_arc.len();
            all_blocks_discovered = true;
        }

        let any_bidi = if direction == TextDirection::Rtl {
            true
        } else if !prev.has_bidi {
            needs_bidi_utf16(middle_utf16)
        } else {
            needs_bidi_utf16(&next_doc_arc)
        };

        let next_total_blocks = if all_blocks_discovered {
            blocks.len() as u32
        } else {
            0
        };

        let para = Self {
            generation: prev.generation,
            mode,
            direction,
            tabular_nums,
            total_utf16_len: next_doc_arc.len() as u32,
            font_ids,
            base_ascent: prev.base_ascent,
            base_descent: prev.base_descent,
            doc_utf16: next_doc_arc,
            doc_runs: next_runs_arc,
            scanned_utf16,
            scanned_run_pos,
            all_blocks_discovered,
            normalized_text: Vec::new(),
            blocks,
            block_dedup: HashMap::new(),
            has_bidi: any_bidi,
            ideal_width: None,
            width_prefix_parts: 0,
            width_prefix_max: 0.0,
            digit_cells: prev.digit_cells.clone(),
            ellipsis_advance: prev.ellipsis_advance,
        };

        let reuse = ParagraphEditReuse {
            reused_prefix_blocks: reused_prefix as u32,
            middle_blocks: middle_blocks as u32,
            reused_suffix_blocks: reused_suffix as u32,
            prev_total_blocks,
            next_total_blocks,
        };

        Ok((para, reuse))
    }

    fn discover_next_block(&mut self) -> bool {
        if self.all_blocks_discovered {
            return false;
        }
        let end_limit = self.doc_utf16.len();
        let pos = self.scanned_utf16 as usize;
        if pos >= end_limit {
            self.all_blocks_discovered = true;
            return false;
        }
        let (span, next_pos, next_rpos) =
            scan_one_prewrap_block(&self.doc_utf16, &self.doc_runs, pos, end_limit, self.scanned_run_pos);
        self.blocks.push(BlockSlot::Pending(span));
        self.scanned_utf16 = next_pos as u32;
        self.scanned_run_pos = next_rpos;
        if next_pos >= end_limit {
            self.all_blocks_discovered = true;
        }
        true
    }

    fn ensure_block_discovered(&mut self, index: usize) -> bool {
        while self.blocks.len() <= index {
            if !self.discover_next_block() {
                return false;
            }
        }
        true
    }

    pub fn generation(&self) -> u64 {
        self.generation
    }

    pub fn has_bidi(&self) -> bool {
        self.has_bidi
    }

    pub fn normalized_text(&self) -> Option<&[u16]> {
        if self.normalized_text.is_empty() {
            None
        } else {
            Some(&self.normalized_text)
        }
    }

    pub fn total_utf16_len(&self) -> u32 {
        self.total_utf16_len
    }

    pub fn total_discovered_blocks(&self) -> u32 {
        if self.all_blocks_discovered {
            self.blocks.len() as u32
        } else {
            0
        }
    }

    pub fn known_ideal_width(&self) -> Option<f64> {
        self.ideal_width
    }

    /// Exact `min(ideal_width, limit)` stopping at the first block witness `>= limit`.
    pub fn width_at_most<S: PlatformShaper>(
        &mut self,
        shaper_fonts: &[(&S, S::FontKey)],
        cache: &mut UnifiedTextCache,
        limit: f64,
    ) -> Result<f64, String> {
        if limit <= 0.0 {
            return Ok(0.0);
        }
        if let Some(ideal) = self.ideal_width {
            return Ok(ideal.min(limit));
        }
        let mut width = self.width_prefix_max;
        if width >= limit {
            return Ok(limit);
        }
        let mut i = self.width_prefix_parts;
        while self.ensure_block_discovered(i) {
            self.ensure_block(i, shaper_fonts, cache)?;
            let block_w = match &self.blocks[i] {
                BlockSlot::Prepared(b) => b.core.natural_width,
                BlockSlot::Pending(_) => unreachable!(),
            };
            width = width.max(block_w);
            self.width_prefix_parts = i + 1;
            self.width_prefix_max = width;
            if width >= limit && limit.is_finite() {
                if self.all_blocks_discovered && i + 1 == self.blocks.len() {
                    self.ideal_width = Some(width);
                }
                return Ok(limit);
            }
            i += 1;
        }
        self.ideal_width = Some(width);
        Ok(width.min(limit))
    }

    pub fn ideal_width<S: PlatformShaper>(
        &mut self,
        shaper_fonts: &[(&S, S::FontKey)],
        cache: &mut UnifiedTextCache,
    ) -> Result<f64, String> {
        self.width_at_most(shaper_fonts, cache, f64::INFINITY)
    }

    fn digit_cell<S: PlatformShaper>(
        &mut self,
        font_slot: u16,
        shaper_fonts: &[(&S, S::FontKey)],
        cache: &mut UnifiedTextCache,
    ) -> Result<f64, String> {
        let idx = usize::from(font_slot);
        if let Some(cell) = self.digit_cells.get(idx).copied().flatten() {
            return Ok(cell);
        }
        let (shaper, font_key) = shaper_fonts[idx];
        let font_id = self.font_ids[idx];
        let mut max_w = 0.0f64;
        for d in b'0'..=b'9' {
            let w = cache
                .shape_segment(shaper, font_key, font_id, &[u16::from(d)], false, true, false, false)?
                .metrics
                .width;
            max_w = max_w.max(w);
        }
        if idx < self.digit_cells.len() {
            self.digit_cells[idx] = Some(max_w);
        }
        Ok(max_w)
    }

    fn ellipsis_width<S: PlatformShaper>(
        &mut self,
        shaper_fonts: &[(&S, S::FontKey)],
        cache: &mut UnifiedTextCache,
    ) -> Result<f64, String> {
        if let Some(w) = self.ellipsis_advance {
            return Ok(w);
        }
        let (shaper, font_key) = shaper_fonts[0];
        let font_id = self.font_ids[0];
        let w = cache
            .shape_segment(shaper, font_key, font_id, &[0x2026], false, true, false, false)?
            .metrics
            .width;
        self.ellipsis_advance = Some(w);
        Ok(w)
    }

    fn ensure_block<S: PlatformShaper>(
        &mut self,
        index: usize,
        shaper_fonts: &[(&S, S::FontKey)],
        cache: &mut UnifiedTextCache,
    ) -> Result<(), String> {
        if matches!(self.blocks[index], BlockSlot::Prepared(_)) {
            return Ok(());
        }
        let span = match self.blocks[index] {
            BlockSlot::Pending(s) => s,
            BlockSlot::Prepared(_) => return Ok(()),
        };
        let r0 = span.first_run_pos as usize;
        let r1 = (r0 + span.run_count as usize).min(self.doc_runs.len());
        let first_run_index = self.doc_runs.get(r0).map_or(0, |r| r.run_index);

        // Intra-document dedup fast path for single-run PreWrap blocks (e.g. repeated log/table rows).
        if self.mode == WhiteSpaceMode::PreWrap && r1 == r0 + 1 {
            let run = self.doc_runs[r0];
            let body_end = span.doc_end.saturating_sub(u32::from(span.terminating_break_len));
            let body_raw = &self.doc_utf16[span.doc_start as usize..body_end as usize];
            let spacing_bits = run.letter_spacing.to_bits();
            let hash = hash_single_run_block(body_raw, span.terminating_break_len, run.font_slot, spacing_bits);
            if let Some(bucket) = self.block_dedup.get(&hash)
                && let Some(core) = bucket.iter().find(|c| {
                    c.terminating_break_len == span.terminating_break_len
                        && c.single_run_meta == Some((run.font_slot, spacing_bits))
                        && c.text_utf16.as_slice() == body_raw
                })
            {
                let norm_base = span.doc_start;
                self.blocks[index] = BlockSlot::Prepared(PreparedBlock {
                    doc_utf16_start: span.doc_start,
                    doc_utf16_end: span.doc_end,
                    first_run_index,
                    norm_base,
                    core: Arc::clone(core),
                });
                return Ok(());
            }
        }

        let core = self.prepare_block_core(span, shaper_fonts, cache)?;
        let core_arc = Arc::new(core);
        if self.mode == WhiteSpaceMode::PreWrap
            && let Some((font_slot, spacing_bits)) = core_arc.single_run_meta
            && self.block_dedup.len() < MAX_BLOCK_DEDUP_BUCKETS
        {
            let hash = hash_single_run_block(
                &core_arc.text_utf16,
                core_arc.terminating_break_len,
                font_slot,
                spacing_bits,
            );
            let bucket = self.block_dedup.entry(hash).or_default();
            if bucket.len() < 4 {
                bucket.push(Arc::clone(&core_arc));
            }
        }
        let norm_base = if core_arc.uses_normalized_slice {
            0
        } else {
            span.doc_start
        };
        self.blocks[index] = BlockSlot::Prepared(PreparedBlock {
            doc_utf16_start: span.doc_start,
            doc_utf16_end: span.doc_end,
            first_run_index,
            norm_base,
            core: core_arc,
        });
        Ok(())
    }

    fn prepare_block_core<S: PlatformShaper>(
        &mut self,
        span: BlockSpan,
        shaper_fonts: &[(&S, S::FontKey)],
        cache: &mut UnifiedTextCache,
    ) -> Result<PreparedBlockCore, String> {
        let raw_len = span.doc_end - span.doc_start;
        let body_len = raw_len.saturating_sub(u32::from(span.terminating_break_len)) as usize;
        let body_raw = &self.doc_utf16[span.doc_start as usize..span.doc_start as usize + body_len];
        let r0 = span.first_run_pos as usize;
        let r1 = (r0 + span.run_count as usize).min(self.doc_runs.len());
        let doc_runs_arc = Arc::clone(&self.doc_runs);
        let block_runs = &doc_runs_arc[r0..r1];
        let first_run_index = block_runs.first().map_or(0, |r| r.run_index);

        let single_font_slot = if block_runs
            .iter()
            .all(|r| r.font_slot == block_runs.first().map_or(0, |f| f.font_slot))
        {
            Some(block_runs.first().map_or(0, |f| f.font_slot))
        } else {
            None
        };
        let has_letter_spacing = block_runs.iter().any(|r| r.letter_spacing != 0.0);
        let single_run_meta = if self.mode == WhiteSpaceMode::PreWrap && block_runs.len() == 1 {
            Some((block_runs[0].font_slot, block_runs[0].letter_spacing.to_bits()))
        } else {
            None
        };

        // Fast path: non-empty single-font, unspaced, non-tabular, non-RTL pure printable ASCII
        // with no whitespace (1 Word chunk, 1 piece per run; avoids 5 intermediate Vecs + bidi + segmentation).
        if !body_raw.is_empty()
            && single_font_slot == Some(0)
            && !has_letter_spacing
            && !self.tabular_nums
            && self.direction != TextDirection::Rtl
            && body_raw.iter().all(|&u| (0x0021..=0x007E).contains(&u))
        {
            let (shaper, font_key) = shaper_fonts[0];
            let font_id = self.font_ids[0];
            let ascii_vertical_proven = shaper.ascii_fits_base_vertical(font_key);
            let mut uniform_vertical = true;
            let mut pieces = Vec::with_capacity(block_runs.len());
            let mut natural_width = 0.0f64;

            for run in block_runs {
                let abs_start = run.doc_start.max(span.doc_start);
                let abs_end = run.doc_end.min(span.doc_start + body_len as u32);
                if abs_end <= abs_start {
                    continue;
                }
                let rel_start = (abs_start - span.doc_start) as usize;
                let rel_end = (abs_end - span.doc_start) as usize;
                let slice = &body_raw[rel_start..rel_end];
                let need_ink = uniform_vertical && !ascii_vertical_proven;
                let run_out = cache.shape_segment(
                    shaper,
                    font_key,
                    font_id,
                    slice,
                    false,
                    true,
                    need_ink,
                    false,
                )?;
                if need_ink {
                    let m = run_out.metrics;
                    if m.font_ascent > self.base_ascent
                        || m.ascent > self.base_ascent
                        || m.font_descent > self.base_descent
                        || m.descent > self.base_descent
                    {
                        uniform_vertical = false;
                    }
                }
                let advance = run_out.metrics.width;
                pieces.push(MeasuredPiece {
                    run_index: run.run_index - first_run_index,
                    font_slot: 0,
                    font_id,
                    text_start: rel_start as u32,
                    text_end: rel_end as u32,
                    doc_start: rel_start as u32,
                    doc_end: rel_end as u32,
                    advance,
                    paint_offset: 0.0,
                    letter_spacing: 0.0,
                });
                natural_width += advance;
            }
            let piece_count = pieces.len() as u32;
            let chunks = vec![MeasuredChunk {
                kind: SegmentKind::Word,
                total_advance: natural_width,
                piece_start: 0,
                piece_count,
            }];
            return Ok(PreparedBlockCore {
                raw_len,
                terminating_break_len: span.terminating_break_len,
                uses_normalized_slice: false,
                text_utf16: body_raw.to_vec(),
                chunks,
                pieces,
                natural_width,
                uniform_vertical,
                bidi: None,
                has_soft_hyphens: false,
                single_line_fit: true,
                single_run_meta,
                single_line: OnceLock::new(),
            });
        }

        // Build effective UTF-16 text + block-relative ownership tables (rel_run, font slot, rel_doc offset).
        let mut text_utf16: Vec<u16>;
        let mut unit_run: Vec<u32>;
        let mut unit_font: Vec<u16>;
        let mut unit_spacing: Vec<f64>;
        let mut unit_doc: Vec<u32>;
        let uses_normalized_slice: bool;

        if self.mode == WhiteSpaceMode::Normal {
            text_utf16 = Vec::with_capacity(body_len);
            unit_run = Vec::with_capacity(body_len);
            unit_font = Vec::with_capacity(body_len);
            unit_spacing = Vec::with_capacity(body_len);
            unit_doc = Vec::with_capacity(body_len + 1);
            let mut pending_ws: Option<(u32, u16, f64, u32)> = None;
            let mut last_rel_end = 0u32;

            for run in block_runs {
                let abs_start = run.doc_start.max(span.doc_start);
                let abs_end = run.doc_end.min(span.doc_start + body_len as u32);
                if abs_end <= abs_start {
                    continue;
                }
                let rel_run = run.run_index - first_run_index;
                let rel_start = (abs_start - span.doc_start) as usize;
                let rel_end = (abs_end - span.doc_start) as usize;
                for (local_i, &u) in body_raw[rel_start..rel_end].iter().enumerate() {
                    let rel_doc = (rel_start + local_i) as u32;
                    if is_ascii_whitespace(u) {
                        if !text_utf16.is_empty() && pending_ws.is_none() {
                            pending_ws = Some((rel_run, run.font_slot, run.letter_spacing, rel_doc));
                        }
                    } else {
                        if let Some((ws_run, ws_font, ws_sp, ws_doc)) = pending_ws.take() {
                            text_utf16.push(0x0020);
                            unit_run.push(ws_run);
                            unit_font.push(ws_font);
                            unit_spacing.push(ws_sp);
                            unit_doc.push(ws_doc);
                        }
                        text_utf16.push(u);
                        unit_run.push(rel_run);
                        unit_font.push(run.font_slot);
                        unit_spacing.push(run.letter_spacing);
                        unit_doc.push(rel_doc);
                        last_rel_end = rel_doc + 1;
                    }
                }
            }
            unit_doc.push(last_rel_end);
            uses_normalized_slice = text_utf16.as_slice() != body_raw;
        } else {
            text_utf16 = body_raw.to_vec();
            unit_run = Vec::with_capacity(body_len);
            unit_font = Vec::with_capacity(body_len);
            unit_spacing = Vec::with_capacity(body_len);
            unit_doc = Vec::with_capacity(body_len + 1);
            for run in block_runs {
                let abs_start = run.doc_start.max(span.doc_start);
                let abs_end = run.doc_end.min(span.doc_start + body_len as u32);
                if abs_end <= abs_start {
                    continue;
                }
                let rel_run = run.run_index - first_run_index;
                let rel_start = abs_start - span.doc_start;
                let rel_end = abs_end - span.doc_start;
                for pos in rel_start..rel_end {
                    unit_run.push(rel_run);
                    unit_font.push(run.font_slot);
                    unit_spacing.push(run.letter_spacing);
                    unit_doc.push(pos);
                }
            }
            unit_doc.push(body_len as u32);
            uses_normalized_slice = false;
        }

        let bidi = resolve_bidi_levels(&text_utf16, self.direction);

        let mut uniform_vertical = single_font_slot == Some(0)
            && !has_letter_spacing
            && !self.tabular_nums
            && bidi.is_none()
            && is_ascii_printable_or_ws(&text_utf16);
        let ascii_vertical_proven = uniform_vertical
            && shaper_fonts
                .first()
                .is_some_and(|&(s, k)| s.ascii_fits_base_vertical(k));

        let raw_segments = segment_utf16(&text_utf16, self.mode);
        let mut chunks = Vec::with_capacity(raw_segments.len());
        let mut pieces = Vec::with_capacity(raw_segments.len());
        let mut natural_width = 0.0f64;
        let mut has_soft_hyphens = false;

        for RawSegment {
            utf16_start,
            utf16_end,
            kind,
        } in raw_segments
        {
            if kind == SegmentKind::HardBreak {
                continue;
            }
            if kind == SegmentKind::SoftHyphen {
                has_soft_hyphens = true;
                chunks.push(MeasuredChunk {
                    kind,
                    total_advance: 0.0,
                    piece_start: pieces.len() as u32,
                    piece_count: 0,
                });
                continue;
            }

            let piece_start = pieces.len() as u32;
            let mut chunk_advance = 0.0f64;
            let mut cur = utf16_start as usize;
            let end = utf16_end as usize;

            while cur < end {
                let run_idx = unit_run[cur];
                let font_slot = unit_font[cur];
                let spacing = unit_spacing[cur];
                let cur_lvl = bidi.as_ref().map_or(0, |(_, levels)| levels.get(cur).copied().unwrap_or(0));
                let is_tab_digit = self.tabular_nums
                    && kind == SegmentKind::Word
                    && (0x0030..=0x0039).contains(&text_utf16[cur]);
                let split_grapheme = spacing != 0.0 && !is_cursive_utf16(&text_utf16[cur..end]);

                let mut next = cur + 1;
                if split_grapheme {
                    let g_ends = grapheme_boundaries_utf16(&text_utf16[cur..end]);
                    let g_len = g_ends.get(1).copied().unwrap_or(1) as usize;
                    next = (cur + g_len).min(end);
                } else if !is_tab_digit {
                    while next < end
                        && unit_run[next] == run_idx
                        && unit_font[next] == font_slot
                        && unit_spacing[next] == spacing
                        && bidi.as_ref().map_or(true, |(_, levels)| levels.get(next).copied().unwrap_or(0) == cur_lvl)
                        && !(self.tabular_nums
                            && kind == SegmentKind::Word
                            && (0x0030..=0x0039).contains(&text_utf16[next]))
                    {
                        next += 1;
                    }
                }

                let slice = &text_utf16[cur..next];
                let (shaper, font_key) = shaper_fonts[usize::from(font_slot)];
                let font_id = self.font_ids[usize::from(font_slot)];
                let need_ink = uniform_vertical && !ascii_vertical_proven && kind == SegmentKind::Word;
                let run_out = cache.shape_segment(
                    shaper,
                    font_key,
                    font_id,
                    slice,
                    false,
                    true,
                    need_ink,
                    false,
                )?;
                if uniform_vertical && need_ink {
                    let m = run_out.metrics;
                    if m.font_ascent > self.base_ascent
                        || m.ascent > self.base_ascent
                        || m.font_descent > self.base_descent
                        || m.descent > self.base_descent
                    {
                        uniform_vertical = false;
                    }
                }

                let mut advance = run_out.metrics.width;
                let mut paint_offset = 0.0;
                if is_tab_digit {
                    let cell = self.digit_cell(font_slot, shaper_fonts, cache)?;
                    let extra = (cell - advance).max(0.0);
                    advance += extra;
                    paint_offset = extra / 2.0;
                }
                if spacing != 0.0 && !is_cursive_utf16(slice) {
                    if !slice.iter().all(|&u| is_bidi_control_u16(u)) {
                        let clusters = grapheme_boundaries_utf16(slice).len().saturating_sub(1);
                        advance = (advance + spacing * clusters as f64).max(0.0);
                    }
                }

                let doc_start = unit_doc[cur];
                let doc_end = if next < unit_doc.len() {
                    unit_doc[next]
                } else {
                    raw_len
                };

                pieces.push(MeasuredPiece {
                    run_index: run_idx,
                    font_slot,
                    font_id,
                    text_start: cur as u32,
                    text_end: next as u32,
                    doc_start,
                    doc_end,
                    advance,
                    paint_offset,
                    letter_spacing: spacing,
                });
                chunk_advance += advance;
                cur = next;
            }

            let piece_count = pieces.len() as u32 - piece_start;
            natural_width += chunk_advance;
            chunks.push(MeasuredChunk {
                kind,
                total_advance: chunk_advance,
                piece_start,
                piece_count,
            });
        }

        Ok(PreparedBlockCore {
            raw_len,
            terminating_break_len: span.terminating_break_len,
            uses_normalized_slice,
            text_utf16,
            chunks,
            pieces,
            natural_width,
            uniform_vertical,
            bidi,
            has_soft_hyphens,
            single_line_fit: true,
            single_run_meta,
            single_line: OnceLock::new(),
        })
    }

    /// Wrap only blocks `[start_block..end_block)` starting at `start_y` (unbounded lines, clip).
    /// Used for incremental middle-only wrap splicing across PreWrap edits.
    #[allow(clippy::too_many_arguments)]
    pub fn wrap_block_range<S: PlatformShaper>(
        &mut self,
        start_block: usize,
        end_block: usize,
        start_y: f64,
        shaper_fonts: &[(&S, S::FontKey)],
        cache: &mut UnifiedTextCache,
        max_width: f64,
        min_line_height: f64,
    ) -> Result<ParagraphWrapOutput, String> {
        if start_block >= end_block {
            return Ok(ParagraphWrapOutput {
                height: 0.0,
                lines: Vec::new(),
                fragments: Vec::new(),
                fit_width: Some(0.0),
            });
        }
        let mut lines = Vec::new();
        let mut fragments = Vec::new();
        let mut y = start_y;
        let mut all_fit = true;
        let mut fit_min = 0.0f64;

        for block_idx in start_block..end_block {
            if !self.ensure_block_discovered(block_idx) {
                break;
            }
            self.ensure_block(block_idx, shaper_fonts, cache)?;
            let block = match &self.blocks[block_idx] {
                BlockSlot::Prepared(b) => b.clone(),
                BlockSlot::Pending(_) => unreachable!(),
            };
            let has_following_block = block.doc_utf16_end < self.total_utf16_len;
            let block_fit = self.wrap_block(
                &block,
                shaper_fonts,
                cache,
                max_width,
                min_line_height,
                usize::MAX,
                None,
                has_following_block,
                &mut y,
                &mut lines,
                &mut fragments,
            )?;
            if let Some(min_w) = block_fit {
                fit_min = fit_min.max(min_w);
            } else {
                all_fit = false;
            }
        }

        let fit_width = if all_fit && max_width >= fit_min {
            Some(fit_min)
        } else {
            None
        };

        Ok(ParagraphWrapOutput {
            height: y - start_y,
            lines,
            fragments,
            fit_width,
        })
    }

    pub fn wrap<S: PlatformShaper>(
        &mut self,
        shaper_fonts: &[(&S, S::FontKey)],
        cache: &mut UnifiedTextCache,
        max_width: f64,
        min_line_height: f64,
        max_lines: usize,
        overflow: OverflowMode,
    ) -> Result<ParagraphWrapOutput, String> {
        if self.total_utf16_len == 0 || max_lines == 0 {
            return Ok(ParagraphWrapOutput {
                height: 0.0,
                lines: Vec::new(),
                fragments: Vec::new(),
                fit_width: Some(0.0),
            });
        }
        if max_width <= 0.0 && self.ideal_width(shaper_fonts, cache)? > 0.0 {
            return Ok(ParagraphWrapOutput {
                height: 0.0,
                lines: Vec::new(),
                fragments: Vec::new(),
                fit_width: None,
            });
        }

        let ellipsis_w = if overflow == OverflowMode::Ellipsis {
            Some(self.ellipsis_width(shaper_fonts, cache)?)
        } else {
            None
        };

        let mut lines = Vec::new();
        let mut fragments = Vec::new();
        let mut y = 0.0f64;
        let mut all_fit = true;
        let mut fit_min = 0.0f64;
        let mut truncated = false;

        let mut block_idx = 0usize;
        while self.ensure_block_discovered(block_idx) {
            if lines.len() >= max_lines {
                truncated = true;
                break;
            }
            self.ensure_block(block_idx, shaper_fonts, cache)?;
            let block = match &self.blocks[block_idx] {
                BlockSlot::Prepared(b) => b.clone(),
                BlockSlot::Pending(_) => unreachable!(),
            };
            let has_following_block = block.doc_utf16_end < self.total_utf16_len;

            let remaining_budget = max_lines - lines.len();
            let block_fit = self.wrap_block(
                &block,
                shaper_fonts,
                cache,
                max_width,
                min_line_height,
                remaining_budget,
                ellipsis_w,
                has_following_block,
                &mut y,
                &mut lines,
                &mut fragments,
            )?;
            if let Some(min_w) = block_fit {
                fit_min = fit_min.max(min_w);
            } else {
                all_fit = false;
            }
            block_idx += 1;
        }

        let fit_width = if all_fit && !truncated && max_width >= fit_min {
            Some(fit_min)
        } else {
            None
        };

        Ok(ParagraphWrapOutput {
            height: y,
            lines,
            fragments,
            fit_width,
        })
    }

    #[allow(clippy::too_many_arguments)]
    fn wrap_block<S: PlatformShaper>(
        &self,
        block: &PreparedBlock,
        shaper_fonts: &[(&S, S::FontKey)],
        cache: &mut UnifiedTextCache,
        max_width: f64,
        min_line_height: f64,
        max_lines: usize,
        ellipsis_w: Option<f64>,
        has_following_block: bool,
        y: &mut f64,
        out_lines: &mut Vec<PackedLine>,
        out_fragments: &mut Vec<PackedFragment>,
    ) -> Result<Option<f64>, String> {
        let eps = 1e-6f64;
        let core = block.core.as_ref();
        let base_level = core.bidi.as_ref().map_or(
            if self.direction == TextDirection::Rtl { 1 } else { 0 },
            |(lvl, _)| *lvl,
        );

        // Empty block (e.g., blank line terminated by '\n' in PreWrap).
        if core.chunks.is_empty() {
            let mut fit = Some(0.0);
            if core.terminating_break_len > 0 && max_lines > 0 {
                let rtl = (base_level & 1) != 0;
                let rtl_flag = if rtl { FRAG_FLAG_RTL } else { 0 };
                let natural = self.base_ascent + self.base_descent;
                let height = min_line_height.max(natural);
                let baseline = self.base_ascent + (height - natural) / 2.0;
                let frag_start = out_fragments.len() as u32;
                let line_w = if max_lines == 1 && has_following_block
                    && let Some(ew) = ellipsis_w
                {
                    fit = None;
                    if !rtl && ew <= max_width + eps {
                        out_fragments.push(PackedFragment {
                            font_slot: 0,
                            run_index: block.first_run_index,
                            source_start: block.doc_utf16_start,
                            source_end: block.doc_utf16_start,
                            slice_start: 0,
                            slice_end: 0,
                            flags: rtl_flag,
                            x: 0.0,
                            advance: 0.0,
                            paint_offset: 0.0,
                        });
                    }
                    out_fragments.push(PackedFragment {
                        font_slot: 0,
                        run_index: 0,
                        source_start: 0,
                        source_end: 0,
                        slice_start: 0,
                        slice_end: 0,
                        flags: FRAG_FLAG_ELLIPSIS | rtl_flag,
                        x: 0.0,
                        advance: ew,
                        paint_offset: 0.0,
                    });
                    if rtl && ew <= max_width + eps {
                        out_fragments.push(PackedFragment {
                            font_slot: 0,
                            run_index: block.first_run_index,
                            source_start: block.doc_utf16_start,
                            source_end: block.doc_utf16_start,
                            slice_start: 0,
                            slice_end: 0,
                            flags: rtl_flag,
                            x: ew,
                            advance: 0.0,
                            paint_offset: 0.0,
                        });
                    }
                    ew
                } else {
                    out_fragments.push(PackedFragment {
                        font_slot: 0,
                        run_index: block.first_run_index,
                        source_start: block.doc_utf16_start,
                        source_end: block.doc_utf16_end,
                        slice_start: 0,
                        slice_end: 0,
                        flags: rtl_flag,
                        x: 0.0,
                        advance: 0.0,
                        paint_offset: 0.0,
                    });
                    0.0
                };
                out_lines.push(PackedLine {
                    y: *y,
                    height,
                    baseline,
                    width: line_w,
                    left: 0.0,
                    right: line_w,
                    rtl,
                    fragment_start: frag_start,
                    fragment_count: out_fragments.len() as u32 - frag_start,
                });
                *y += height;
            }
            return Ok(fit);
        }

        // Fast path: entire block fits on 1 line!
        if core.single_line_fit && core.natural_width <= max_width + eps && !core.has_soft_hyphens {
            let need_ellipsis = ellipsis_w.is_some() && max_lines == 1 && has_following_block;
            if !need_ellipsis
                && let Some(snap) = core.single_line.get()
            {
                let frag_start = out_fragments.len() as u32;
                let slice_base = if core.uses_normalized_slice {
                    block.norm_base
                } else {
                    block.doc_utf16_start
                };
                for f in &snap.fragments {
                    out_fragments.push(PackedFragment {
                        font_slot: f.font_slot,
                        run_index: block.first_run_index + f.rel_run_index,
                        source_start: block.doc_utf16_start + f.rel_source_start,
                        source_end: block.doc_utf16_start + f.rel_source_end,
                        slice_start: slice_base + f.rel_slice_start,
                        slice_end: slice_base + f.rel_slice_end,
                        flags: f.flags,
                        x: f.x,
                        advance: f.advance,
                        paint_offset: f.paint_offset,
                    });
                }
                let natural = snap.ascent + snap.descent;
                let height = min_line_height.max(natural);
                let baseline = snap.ascent + (height - natural) / 2.0;
                out_lines.push(PackedLine {
                    y: *y,
                    height,
                    baseline,
                    width: snap.width,
                    left: snap.ink_left,
                    right: snap.ink_right,
                    rtl: snap.rtl,
                    fragment_start: frag_start,
                    fragment_count: snap.fragments.len() as u32,
                });
                *y += height;
                return Ok(if core.natural_width <= max_width {
                    Some(core.natural_width)
                } else {
                    None
                });
            }

            let mut line_pieces: Vec<MeasuredPiece> = core.pieces.clone();
            let mut line_w = core.natural_width;
            let mut marker_w: Option<f64> = None;
            if let Some(ew) = ellipsis_w
                && need_ellipsis
            {
                trim_pieces_to_width(
                    block,
                    shaper_fonts,
                    &mut line_pieces,
                    &mut line_w,
                    (max_width - ew).max(0.0),
                )?;
                marker_w = Some(ew);
            }
            self.emit_line(
                block,
                shaper_fonts,
                cache,
                &line_pieces,
                line_w,
                base_level,
                min_line_height,
                0,
                marker_w,
                true,
                !need_ellipsis,
                y,
                out_lines,
                out_fragments,
            )?;
            let fit = if !need_ellipsis && core.natural_width <= max_width {
                Some(core.natural_width)
            } else {
                None
            };
            return Ok(fit);
        }

        let hyphen_w = if core.has_soft_hyphens {
            let (shaper, font_key) = shaper_fonts[0];
            cache
                .shape_segment(shaper, font_key, self.font_ids[0], &[u16::from(b'-')], false, true, false, false)?
                .metrics
                .width
        } else {
            0.0
        };

        let mut i = 0usize;
        let len = core.chunks.len();
        let mut emitted = 0usize;

        while i < len && emitted < max_lines {
            if self.mode == WhiteSpaceMode::Normal && core.chunks[i].kind == SegmentKind::Space {
                i += 1;
                continue;
            }

            let mut line_pieces: Vec<MeasuredPiece> = Vec::new();
            let mut visible_piece_count = 0usize;
            let mut line_width = 0.0f64;
            let mut visible_width = 0.0f64;
            let mut line_flags = 0u32;

            while i < len {
                let chunk = &core.chunks[i];
                match chunk.kind {
                    SegmentKind::HardBreak => {
                        i += 1;
                        break;
                    }
                    SegmentKind::SoftHyphen => {
                        let next_w = core.chunks.get(i + 1).map_or(0.0, |c| c.total_advance);
                        if visible_piece_count > 0
                            && line_width + next_w > max_width + eps
                            && line_width + hyphen_w <= max_width + eps
                        {
                            line_width += hyphen_w;
                            visible_width = line_width;
                            line_flags |= LINE_FLAG_HYPHEN;
                            i += 1;
                            break;
                        }
                        i += 1;
                    }
                    SegmentKind::Space => {
                        if self.mode == WhiteSpaceMode::Normal && visible_piece_count == 0 {
                            i += 1;
                            continue;
                        }
                        let p_start = chunk.piece_start as usize;
                        let p_end = p_start + chunk.piece_count as usize;
                        line_pieces.extend_from_slice(&core.pieces[p_start..p_end]);
                        line_width += chunk.total_advance;
                        if self.mode == WhiteSpaceMode::PreWrap {
                            visible_piece_count = line_pieces.len();
                            visible_width = line_width;
                        }
                        i += 1;
                    }
                    SegmentKind::Word => {
                        let p_start = chunk.piece_start as usize;
                        let p_end = p_start + chunk.piece_count as usize;
                        if visible_piece_count == 0 {
                            if chunk.total_advance <= max_width + eps {
                                line_pieces.extend_from_slice(&core.pieces[p_start..p_end]);
                                visible_piece_count = line_pieces.len();
                                line_width += chunk.total_advance;
                                visible_width = line_width;
                                i += 1;
                            } else {
                                // Emergency break inside an overlong chunk (possibly spanning multiple runs).
                                for p_idx in p_start..p_end {
                                    if emitted >= max_lines {
                                        visible_piece_count = 0;
                                        break;
                                    }
                                    let piece = core.pieces[p_idx];
                                    if visible_piece_count > 0 && line_width + piece.advance <= max_width + eps {
                                        line_pieces.push(piece);
                                        visible_piece_count = line_pieces.len();
                                        line_width += piece.advance;
                                        visible_width = line_width;
                                        continue;
                                    }
                                    let mut split_state: Option<(Vec<u32>, Vec<f64>, usize, usize)> = None;
                                    if visible_piece_count > 0 {
                                        let slice = &core.text_utf16
                                            [piece.text_start as usize..piece.text_end as usize];
                                        let is_last_row = emitted + 1 == max_lines;
                                        let is_plain_ascii = slice.iter().all(|&u| (0x20..=0x7E).contains(&u));
                                        if is_plain_ascii && is_last_row {
                                            if slice.len() > 1 {
                                                let rem = (max_width - line_width).max(0.0);
                                                let (shaper, font_key) = shaper_fonts[usize::from(piece.font_slot)];
                                                let carets = shaper.caret_advances(font_key, slice, false)?;
                                                let mut take_g = 0usize;
                                                while take_g + 1 < slice.len() {
                                                    let w = carets.get(take_g + 1).copied().unwrap_or(piece.advance);
                                                    if w <= rem + eps {
                                                        take_g += 1;
                                                    } else {
                                                        break;
                                                    }
                                                }
                                                if take_g > 0 {
                                                    let seg_w = carets.get(take_g).copied().unwrap_or(0.0).max(0.0);
                                                    line_pieces.push(MeasuredPiece {
                                                        text_start: piece.text_start,
                                                        text_end: piece.text_start + take_g as u32,
                                                        doc_start: piece.doc_start,
                                                        doc_end: piece.doc_start + take_g as u32,
                                                        advance: seg_w,
                                                        ..piece
                                                    });
                                                    line_width += seg_w;
                                                    visible_width = line_width;
                                                }
                                            }
                                        } else {
                                            let g_ends = if is_plain_ascii {
                                                (0..=slice.len() as u32).collect()
                                            } else {
                                                grapheme_boundaries_utf16(slice)
                                            };
                                            let total_g = g_ends.len().saturating_sub(1);
                                            if total_g > 1 {
                                                let rem = (max_width - line_width).max(0.0);
                                                let (shaper, font_key) = shaper_fonts[usize::from(piece.font_slot)];
                                                let carets = shaper.caret_advances(font_key, slice, false)?;
                                                let mut take_g = 0usize;
                                                while take_g + 1 < total_g {
                                                    let cand = g_ends[take_g + 1] as usize;
                                                    let w = carets.get(cand).copied().unwrap_or(piece.advance);
                                                    if w <= rem + eps {
                                                        take_g += 1;
                                                    } else {
                                                        break;
                                                    }
                                                }
                                                if take_g > 0 {
                                                    let g1 = g_ends[take_g] as usize;
                                                    let seg_w = carets.get(g1).copied().unwrap_or(0.0).max(0.0);
                                                    line_pieces.push(MeasuredPiece {
                                                        text_start: piece.text_start,
                                                        text_end: piece.text_start + g1 as u32,
                                                        doc_start: piece.doc_start,
                                                        doc_end: piece.doc_start + g1 as u32,
                                                        advance: seg_w,
                                                        ..piece
                                                    });
                                                    line_width += seg_w;
                                                    visible_width = line_width;
                                                    split_state = Some((g_ends, carets, total_g, take_g));
                                                }
                                            }
                                        }
                                        let mut mw = None;
                                        if (is_last_row || visible_width > max_width + eps)
                                            && let Some(ew) = ellipsis_w
                                        {
                                            trim_pieces_to_width(
                                                block,
                                                shaper_fonts,
                                                &mut line_pieces,
                                                &mut visible_width,
                                                (max_width - ew).max(0.0),
                                            )?;
                                            mw = Some(ew);
                                        }
                                        self.emit_line(
                                            block,
                                            shaper_fonts,
                                            cache,
                                            &line_pieces,
                                            visible_width,
                                            base_level,
                                            min_line_height,
                                            0,
                                            mw,
                                            false,
                                            false,
                                            y,
                                            out_lines,
                                            out_fragments,
                                        )?;
                                        emitted += 1;
                                        line_pieces.clear();
                                        visible_piece_count = 0;
                                        line_width = 0.0;
                                        visible_width = 0.0;
                                        if emitted >= max_lines {
                                            break;
                                        }
                                    }
                                    if split_state.is_none() && piece.advance <= max_width + eps {
                                        line_pieces.push(piece);
                                        visible_piece_count = 1;
                                        line_width = piece.advance;
                                        visible_width = piece.advance;
                                        continue;
                                    }
                                    let (g_ends, carets, total_g, mut cur_g) = if let Some(s) = split_state {
                                        s
                                    } else {
                                        let slice = &core.text_utf16
                                            [piece.text_start as usize..piece.text_end as usize];
                                        let g_ends = grapheme_boundaries_utf16(slice);
                                        let total_g = g_ends.len().saturating_sub(1);
                                        if total_g <= 1 {
                                            // Atomic single-grapheme piece (including letter-spaced or
                                            // tabular-digit pieces): cannot split further; preserve its
                                            // shaped advance and paint_offset intact.
                                            line_pieces.push(piece);
                                            visible_piece_count = 1;
                                            line_width = piece.advance;
                                            visible_width = piece.advance;
                                            continue;
                                        }
                                        let (shaper, font_key) = shaper_fonts[usize::from(piece.font_slot)];
                                        let carets = shaper.caret_advances(font_key, slice, false)?;
                                        (g_ends, carets, total_g, 0usize)
                                    };
                                    while cur_g < total_g && emitted < max_lines {
                                        let g0 = g_ends[cur_g] as usize;
                                        let x0 = carets.get(g0).copied().unwrap_or(0.0);
                                        let mut next_g = cur_g + 1;
                                        while next_g < total_g {
                                            let cand = g_ends[next_g + 1] as usize;
                                            let w = carets.get(cand).copied().unwrap_or(piece.advance) - x0;
                                            if w <= max_width + eps {
                                                next_g += 1;
                                            } else {
                                                break;
                                            }
                                        }
                                        let g1 = g_ends[next_g] as usize;
                                        let seg_w = (carets.get(g1).copied().unwrap_or(piece.advance) - x0).max(0.0);
                                        let sub = MeasuredPiece {
                                            text_start: piece.text_start + g0 as u32,
                                            text_end: piece.text_start + g1 as u32,
                                            doc_start: piece.doc_start + g0 as u32,
                                            doc_end: piece.doc_start + g1 as u32,
                                            advance: seg_w,
                                            ..piece
                                        };
                                        if next_g < total_g {
                                            let is_last_row = emitted + 1 == max_lines;
                                            let mut single = vec![sub];
                                            let mut sw = seg_w;
                                            let mut mw = None;
                                            if (is_last_row || sw > max_width + eps)
                                                && let Some(ew) = ellipsis_w
                                            {
                                                trim_pieces_to_width(
                                                    block,
                                                    shaper_fonts,
                                                    &mut single,
                                                    &mut sw,
                                                    (max_width - ew).max(0.0),
                                                )?;
                                                mw = Some(ew);
                                            }
                                            self.emit_line(
                                                block,
                                                shaper_fonts,
                                                cache,
                                                &single,
                                                sw,
                                                base_level,
                                                min_line_height,
                                                0,
                                                mw,
                                                false,
                                                false,
                                                y,
                                                out_lines,
                                                out_fragments,
                                            )?;
                                            emitted += 1;
                                            cur_g = next_g;
                                        } else {
                                            line_pieces.push(sub);
                                            visible_piece_count = 1;
                                            line_width = seg_w;
                                            visible_width = seg_w;
                                            cur_g = next_g;
                                        }
                                    }
                                }
                                i += 1;
                                if emitted >= max_lines {
                                    visible_piece_count = 0;
                                    break;
                                }
                            }
                        } else if line_width + chunk.total_advance <= max_width + eps {
                            line_pieces.extend_from_slice(&core.pieces[p_start..p_end]);
                            visible_piece_count = line_pieces.len();
                            line_width += chunk.total_advance;
                            visible_width = line_width;
                            i += 1;
                        } else {
                            break;
                        }
                    }
                }
            }

            if emitted < max_lines && visible_piece_count > 0 {
                line_pieces.truncate(visible_piece_count);
                let has_more_in_block = core.chunks[i..]
                    .iter()
                    .any(|c| c.kind == SegmentKind::Word || (self.mode == WhiteSpaceMode::PreWrap && c.kind == SegmentKind::Space));
                let is_final_line = emitted + 1 == max_lines;
                let mut marker_w: Option<f64> = None;
                if ((is_final_line && (has_more_in_block || has_following_block))
                    || visible_width > max_width + eps)
                    && let Some(ew) = ellipsis_w
                {
                    trim_pieces_to_width(
                        block,
                        shaper_fonts,
                        &mut line_pieces,
                        &mut visible_width,
                        (max_width - ew).max(0.0),
                    )?;
                    line_flags = 0;
                    marker_w = Some(ew);
                }
                let is_block_end = i >= len;
                self.emit_line(
                    block,
                    shaper_fonts,
                    cache,
                    &line_pieces,
                    visible_width,
                    base_level,
                    min_line_height,
                    line_flags,
                    marker_w,
                    is_block_end,
                    false,
                    y,
                    out_lines,
                    out_fragments,
                )?;
                emitted += 1;
            }
        }
        Ok(None)
    }

    #[allow(clippy::too_many_arguments)]
    fn emit_line<S: PlatformShaper>(
        &self,
        block: &PreparedBlock,
        shaper_fonts: &[(&S, S::FontKey)],
        cache: &mut UnifiedTextCache,
        pieces: &[MeasuredPiece],
        content_width: f64,
        base_level: u8,
        min_line_height: f64,
        line_flags: u32,
        marker_w: Option<f64>,
        is_block_end: bool,
        capture_single_line: bool,
        y: &mut f64,
        out_lines: &mut Vec<PackedLine>,
        out_fragments: &mut Vec<PackedFragment>,
    ) -> Result<(), String> {
        let core = block.core.as_ref();
        let rtl_line = (base_level & 1) != 0;
        let frag_start = out_fragments.len() as u32;

        // Merge contiguous pieces belonging to the same run/font/spacing/bidi-level (with no paintOffset)
        // so one line produces the minimal number of shaped fragments (matching CoreText kerning!).
        let mut merged: Vec<(MeasuredPiece, u8)> = Vec::with_capacity(pieces.len());
        for &p in pieces {
            let piece_level = core.bidi.as_ref().map_or(base_level, |(_, levels)| {
                levels.get(p.text_start as usize).copied().unwrap_or(base_level)
            });
            if let Some((last, last_lvl)) = merged.last_mut()
                && *last_lvl == piece_level
                && last.run_index == p.run_index
                && last.font_slot == p.font_slot
                && last.letter_spacing == 0.0
                && p.letter_spacing == 0.0
                && last.paint_offset == 0.0
                && p.paint_offset == 0.0
                && last.text_end == p.text_start
            {
                last.text_end = p.text_end;
                last.doc_end = p.doc_end;
                last.advance += p.advance;
            } else {
                merged.push((p, piece_level));
            }
        }

        // If this is the end of a PreWrap block with a terminating break and the last fragment
        // actually reached the end of the block's body (was not trimmed short by ellipsis),
        // include the break in the last fragment's relative doc_end.
        let body_rel_end = core.raw_len.saturating_sub(u32::from(core.terminating_break_len));
        if is_block_end
            && core.terminating_break_len > 0
            && let Some((last, _)) = merged.last_mut()
            && last.doc_end == body_rel_end
        {
            last.doc_end = core.raw_len;
        }

        // Apply UAX #9 L2 visual reordering when bidi levels vary.
        if core.bidi.is_some() && merged.len() > 1 {
            // Reset trailing spaces to paragraph base level (UAX #9 L1).
            for (p, lvl) in merged.iter_mut().rev() {
                let slice = &core.text_utf16[p.text_start as usize..p.text_end as usize];
                if slice.iter().all(|&u| is_ascii_whitespace(u)) {
                    *lvl = base_level;
                } else {
                    break;
                }
            }
            let max_lvl = merged.iter().map(|(_, l)| *l).max().unwrap_or(0);
            let min_odd = merged
                .iter()
                .filter_map(|(_, l)| if (*l & 1) != 0 { Some(*l) } else { None })
                .min()
                .unwrap_or(max_lvl + 1);
            for level in (min_odd..=max_lvl).rev() {
                let mut start = 0;
                while start < merged.len() {
                    if merged[start].1 >= level {
                        let mut end = start + 1;
                        while end < merged.len() && merged[end].1 >= level {
                            end += 1;
                        }
                        merged[start..end].reverse();
                        start = end;
                    } else {
                        start += 1;
                    }
                }
            }
        }

        // Position fragments left-to-right visually.
        let mut pen = if rtl_line { marker_w.unwrap_or(0.0) } else { 0.0 };
        let mut ascent = self.base_ascent;
        let mut descent = self.base_descent;
        let mut ink_left = 0.0f64;
        let total_width = content_width + marker_w.unwrap_or(0.0);
        let mut ink_right = total_width;

        if rtl_line && let Some(ew) = marker_w {
            out_fragments.push(PackedFragment {
                font_slot: 0,
                run_index: 0,
                source_start: 0,
                source_end: 0,
                slice_start: 0,
                slice_end: 0,
                flags: FRAG_FLAG_ELLIPSIS | FRAG_FLAG_RTL,
                x: 0.0,
                advance: ew,
                paint_offset: 0.0,
            });
        }

        let merged_len = merged.len();
        let sum_merged: f64 = merged.iter().map(|(p, _)| p.advance).sum();
        let hyphen_extra = if (line_flags & LINE_FLAG_HYPHEN) != 0 {
            (content_width - sum_merged).max(0.0)
        } else {
            0.0
        };
        let mut snap_frags = if capture_single_line && marker_w.is_none() && line_flags == 0 {
            Some(Vec::with_capacity(merged_len))
        } else {
            None
        };
        let slice_base = if core.uses_normalized_slice {
            block.norm_base
        } else {
            block.doc_utf16_start
        };
        for (idx, (p, lvl)) in merged.into_iter().enumerate() {
            let is_rtl = (lvl & 1) != 0;
            let has_hyphen = idx + 1 == merged_len && (line_flags & LINE_FLAG_HYPHEN) != 0;
            let frag_advance = if has_hyphen {
                p.advance + hyphen_extra
            } else {
                p.advance
            };
            let mut flags = if is_rtl { FRAG_FLAG_RTL } else { 0 };
            if has_hyphen {
                flags |= FRAG_FLAG_HYPHEN;
            }
            if core.uses_normalized_slice {
                flags |= FRAG_FLAG_NORMALIZED_SLICE;
            }

            let slice = &core.text_utf16[p.text_start as usize..p.text_end as usize];
            if !core.uniform_vertical && !slice.is_empty() {
                let (shaper, font_key) = shaper_fonts[usize::from(p.font_slot)];
                let metrics: RunMetrics = if has_hyphen {
                    let mut buf = Vec::with_capacity(slice.len() + 1);
                    buf.extend_from_slice(slice);
                    buf.push(u16::from(b'-'));
                    cache
                        .shape_line(shaper, font_key, p.font_id, &buf, is_rtl, true, true, false)?
                        .metrics
                } else {
                    cache
                        .shape_line(shaper, font_key, p.font_id, slice, is_rtl, true, true, false)?
                        .metrics
                };
                ascent = ascent.max(metrics.font_ascent).max(metrics.ascent);
                descent = descent.max(metrics.font_descent).max(metrics.descent);
                if slice.iter().any(|&u| !is_ascii_whitespace(u)) {
                    let ink_origin = pen + p.paint_offset;
                    ink_left = ink_left.min(ink_origin - metrics.left);
                    ink_right = ink_right.max(ink_origin + metrics.right);
                }
            }

            if let Some(ref mut sf) = snap_frags {
                sf.push(RelSingleFragment {
                    font_slot: p.font_slot,
                    rel_run_index: p.run_index,
                    rel_source_start: p.doc_start,
                    rel_source_end: p.doc_end,
                    rel_slice_start: p.text_start,
                    rel_slice_end: p.text_end,
                    flags,
                    x: pen,
                    advance: frag_advance,
                    paint_offset: p.paint_offset,
                });
            }
            out_fragments.push(PackedFragment {
                font_slot: p.font_slot,
                run_index: block.first_run_index + p.run_index,
                source_start: block.doc_utf16_start + p.doc_start,
                source_end: block.doc_utf16_start + p.doc_end,
                slice_start: slice_base + p.text_start,
                slice_end: slice_base + p.text_end,
                flags,
                x: pen,
                advance: frag_advance,
                paint_offset: p.paint_offset,
            });
            pen += frag_advance;
        }

        let actual_content_width = pen - if rtl_line { marker_w.unwrap_or(0.0) } else { 0.0 };
        let total_width = actual_content_width + marker_w.unwrap_or(0.0);
        ink_right = ink_right.max(total_width);

        if let Some(sf) = snap_frags {
            let _ = core.single_line.set(SingleLineSnapshot {
                ascent,
                descent,
                width: total_width,
                ink_left,
                ink_right,
                rtl: rtl_line,
                fragments: sf,
            });
        }

        if !rtl_line && let Some(ew) = marker_w {
            out_fragments.push(PackedFragment {
                font_slot: 0,
                run_index: 0,
                source_start: 0,
                source_end: 0,
                slice_start: 0,
                slice_end: 0,
                flags: FRAG_FLAG_ELLIPSIS,
                x: actual_content_width,
                advance: ew,
                paint_offset: 0.0,
            });
        }

        let natural = ascent + descent;
        let height = min_line_height.max(natural);
        let baseline = ascent + (height - natural) / 2.0;
        let frag_count = out_fragments.len() as u32 - frag_start;

        out_lines.push(PackedLine {
            y: *y,
            height,
            baseline,
            width: total_width,
            left: ink_left,
            right: ink_right,
            rtl: rtl_line,
            fragment_start: frag_start,
            fragment_count: frag_count,
        });
        *y += height;
        Ok(())
    }
}

fn trim_pieces_to_width<S: PlatformShaper>(
    block: &PreparedBlock,
    shaper_fonts: &[(&S, S::FontKey)],
    pieces: &mut Vec<MeasuredPiece>,
    width: &mut f64,
    available: f64,
) -> Result<(), String> {
    let eps = 1e-6f64;
    while let Some(last) = pieces.last_mut() {
        if *width <= available + eps {
            break;
        }
        let before_last = *width - last.advance;
        if before_last >= available + eps {
            *width = before_last;
            pieces.pop();
            continue;
        }
        // Partially clip this piece on UAX #29 grapheme boundaries.
        let budget = (available - before_last).max(0.0);
        let slice = &block.core.text_utf16[last.text_start as usize..last.text_end as usize];
        let g_ends = grapheme_boundaries_utf16(slice);
        if g_ends.len() <= 2 {
            // Single-grapheme piece already exceeds available width; pop intact.
            *width = before_last;
            pieces.pop();
            continue;
        }
        let (shaper, font_key) = shaper_fonts[usize::from(last.font_slot)];
        let carets = shaper.caret_advances(font_key, slice, false)?;
        let mut keep_g = 0usize;
        while keep_g + 1 < g_ends.len() {
            let next_pos = g_ends[keep_g + 1] as usize;
            let w = carets.get(next_pos).copied().unwrap_or(last.advance);
            if w <= budget + eps {
                keep_g += 1;
            } else {
                break;
            }
        }
        if keep_g == 0 {
            *width = before_last;
            pieces.pop();
        } else {
            let keep_len = g_ends[keep_g] as u32;
            let new_w = carets.get(keep_len as usize).copied().unwrap_or(0.0);
            last.text_end = last.text_start + keep_len;
            last.doc_end = last.doc_start + keep_len;
            last.advance = new_w;
            *width = before_last + new_w;
            break;
        }
    }
    Ok(())
}

/// Scan one PreWrap block starting at `start` up to `end_limit`, returning
/// `(BlockSpan, next_pos, next_run_pos)`. Handles `\r\n`, `\n`, `\r`, `\f` atomically across runs.
fn scan_one_prewrap_block(
    doc_utf16: &[u16],
    doc_runs: &[DocRunSpan],
    start: usize,
    end_limit: usize,
    mut run_pos: usize,
) -> (BlockSpan, usize, usize) {
    let mut pos = start;
    let mut break_len = 0u8;
    while pos < end_limit {
        let u = doc_utf16[pos];
        if matches!(u, 0x000A | 0x000D | 0x000C) {
            pos += 1;
            break_len = 1;
            if u == 0x000D && pos < end_limit && doc_utf16[pos] == 0x000A {
                pos += 1;
                break_len = 2;
            }
            break;
        }
        pos += 1;
    }

    let b_start = start as u32;
    let b_end = pos as u32;
    while run_pos < doc_runs.len() && doc_runs[run_pos].doc_end <= b_start {
        run_pos += 1;
    }
    let first_run_pos = run_pos;
    let mut r_end = first_run_pos;
    while r_end < doc_runs.len() && doc_runs[r_end].doc_start < b_end {
        r_end += 1;
    }
    // Keep next_run_pos on the last run if it continues past b_end.
    let next_run_pos = if r_end > first_run_pos && doc_runs[r_end - 1].doc_end > b_end {
        r_end - 1
    } else {
        r_end
    };

    (
        BlockSpan {
            doc_start: b_start,
            doc_end: b_end,
            first_run_pos: first_run_pos as u32,
            run_count: (r_end - first_run_pos) as u32,
            terminating_break_len: break_len,
        },
        pos,
        next_run_pos,
    )
}

fn find_run_pos(doc_runs: &[DocRunSpan], doc_offset: u32) -> usize {
    doc_runs.partition_point(|r| r.doc_end <= doc_offset)
}

#[allow(clippy::too_many_arguments)]
fn match_block_runs(
    prev_runs: &[DocRunSpan],
    prev_cursor: &mut usize,
    p_start: u32,
    p_end: u32,
    next_runs: &[DocRunSpan],
    next_cursor: &mut usize,
    n_start: u32,
    n_end: u32,
) -> Option<(u32, u32, u32)> {
    while *prev_cursor < prev_runs.len() && prev_runs[*prev_cursor].doc_end <= p_start {
        *prev_cursor += 1;
    }
    while *next_cursor < next_runs.len() && next_runs[*next_cursor].doc_end <= n_start {
        *next_cursor += 1;
    }
    let pr0 = *prev_cursor;
    let mut pr1 = pr0;
    while pr1 < prev_runs.len() && prev_runs[pr1].doc_start < p_end {
        pr1 += 1;
    }
    let nr0 = *next_cursor;
    let mut nr1 = nr0;
    while nr1 < next_runs.len() && next_runs[nr1].doc_start < n_end {
        nr1 += 1;
    }
    if pr1 - pr0 != nr1 - nr0 || pr1 == pr0 {
        return None;
    }
    let prev_first_idx = prev_runs[pr0].run_index;
    let next_first_idx = next_runs[nr0].run_index;
    for k in 0..(pr1 - pr0) {
        let pr = prev_runs[pr0 + k];
        let nr = next_runs[nr0 + k];
        if (pr.run_index - prev_first_idx) != (nr.run_index - next_first_idx)
            || pr.font_slot != nr.font_slot
            || pr.letter_spacing.to_bits() != nr.letter_spacing.to_bits()
            || (pr.doc_start.max(p_start) - p_start) != (nr.doc_start.max(n_start) - n_start)
            || (pr.doc_end.min(p_end) - p_start) != (nr.doc_end.min(n_end) - n_start)
        {
            return None;
        }
    }
    Some((nr0 as u32, (nr1 - nr0) as u32, next_first_idx))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cache::ShapedRun;
    use std::cell::Cell;

    struct FixedShaper {
        char_width: f64,
        shapes: Cell<u64>,
    }

    impl PlatformShaper for FixedShaper {
        type FontKey = u64;

        fn font_metrics(&self, _font: u64) -> (f64, f64) {
            (12.0, 4.0)
        }

        fn shape_run(
            &self,
            _font: u64,
            utf16: &[u16],
            _rtl: bool,
            _kerning: bool,
            need_ink: bool,
            _need_glyphs: bool,
        ) -> Result<ShapedRun, String> {
            self.shapes.set(self.shapes.get() + 1);
            let width = utf16.len() as f64 * self.char_width;
            Ok(ShapedRun {
                metrics: RunMetrics {
                    width,
                    left: 0.0,
                    right: width,
                    ascent: if need_ink { 10.0 } else { 0.0 },
                    descent: if need_ink { 3.0 } else { 0.0 },
                    font_ascent: 12.0,
                    font_descent: 4.0,
                },
                has_ink: need_ink,
                glyphs: None,
            })
        }

        fn caret_advances(&self, _font: u64, utf16: &[u16], _rtl: bool) -> Result<Vec<f64>, String> {
            Ok((0..=utf16.len())
                .map(|i| i as f64 * self.char_width)
                .collect())
        }
    }

    #[test]
    fn pre_wrap_width_at_most_stops_lazily_at_first_witness() {
        let shaper = FixedShaper {
            char_width: 10.0,
            shapes: Cell::new(0),
        };
        let mut cache = UnifiedTextCache::default();
        let text = (0..100).map(|i| format!("line{i}\n")).collect::<String>();
        let runs = vec![ParagraphRunInput {
            font_slot: 0,
            font_id: 1,
            utf16: text.encode_utf16().collect(),
            letter_spacing: 0.0,
        }];
        let mut para = PreparedParagraph::prepare(
            &[(&shaper, 1)],
            vec![1],
            &runs,
            WhiteSpaceMode::PreWrap,
            TextDirection::Auto,
            false,
            &mut cache,
        )
        .unwrap();
        // First line "line0" has width 50. Asking width_at_most(40) stops after block 0!
        assert_eq!(para.width_at_most(&[(&shaper, 1)], &mut cache, 40.0).unwrap(), 40.0);
        assert_eq!(shaper.shapes.get(), 1);
    }

    #[test]
    fn ellipsis_truncates_multi_run_paragraph_and_sets_ellipsis_flag() {
        let shaper = FixedShaper {
            char_width: 10.0,
            shapes: Cell::new(0),
        };
        let mut cache = UnifiedTextCache::default();
        let runs = vec![
            ParagraphRunInput {
                font_slot: 0,
                font_id: 1,
                utf16: "hello ".encode_utf16().collect(),
                letter_spacing: 0.0,
            },
            ParagraphRunInput {
                font_slot: 0,
                font_id: 1,
                utf16: "world".encode_utf16().collect(),
                letter_spacing: 0.0,
            },
        ];
        let mut para = PreparedParagraph::prepare(
            &[(&shaper, 1)],
            vec![1],
            &runs,
            WhiteSpaceMode::Normal,
            TextDirection::Auto,
            false,
            &mut cache,
        )
        .unwrap();
        let out = para
            .wrap(&[(&shaper, 1)], &mut cache, 70.0, 20.0, 1, OverflowMode::Ellipsis)
            .unwrap();
        assert_eq!(out.lines.len(), 1);
        assert!(out.lines[0].width <= 70.0 + 1e-6);
        let last_frag = out.fragments.last().unwrap();
        assert_ne!(last_frag.flags & FRAG_FLAG_ELLIPSIS, 0);
    }

    #[test]
    fn bidi_paragraphs_isolate_base_direction_across_hard_breaks() {
        let shaper = FixedShaper {
            char_width: 10.0,
            shapes: Cell::new(0),
        };
        let mut cache = UnifiedTextCache::default();
        let runs = vec![ParagraphRunInput {
            font_slot: 0,
            font_id: 1,
            utf16: "אבגד\nhello".encode_utf16().collect(),
            letter_spacing: 0.0,
        }];
        let mut para = PreparedParagraph::prepare(
            &[(&shaper, 1)],
            vec![1],
            &runs,
            WhiteSpaceMode::PreWrap,
            TextDirection::Auto,
            false,
            &mut cache,
        )
        .unwrap();
        let out = para
            .wrap(&[(&shaper, 1)], &mut cache, 200.0, 20.0, usize::MAX, OverflowMode::Clip)
            .unwrap();
        assert_eq!(out.lines.len(), 2);
        assert!(out.lines[0].rtl);
        assert!(!out.lines[1].rtl);
    }

    #[test]
    fn fit_width_certifies_exact_width_invariance_and_disarms_on_wrap_or_truncation() {
        let shaper = FixedShaper {
            char_width: 10.0,
            shapes: Cell::new(0),
        };
        let mut cache = UnifiedTextCache::default();

        // 1. Empty paragraph -> fit_width = Some(0.0)
        let empty_runs = vec![ParagraphRunInput {
            font_slot: 0,
            font_id: 1,
            utf16: Vec::new(),
            letter_spacing: 0.0,
        }];
        let mut empty = PreparedParagraph::prepare(
            &[(&shaper, 1)],
            vec![1],
            &empty_runs,
            WhiteSpaceMode::Normal,
            TextDirection::Auto,
            false,
            &mut cache,
        )
        .unwrap();
        let empty_out = empty
            .wrap(&[(&shaper, 1)], &mut cache, 0.0, 20.0, usize::MAX, OverflowMode::Clip)
            .unwrap();
        assert_eq!(empty_out.fit_width, Some(0.0));
        assert_eq!(empty_out.height, 0.0);

        // 2. Single-line paragraph ("hello world" = 110.0 px):
        //    - width >= 110 -> Some(110.0)
        //    - width < 110 (wraps) -> None
        //    - width < 110 with max_lines = 1 + Ellipsis -> None
        //    - max_lines = 0 -> Some(0.0)
        let single_runs = vec![ParagraphRunInput {
            font_slot: 0,
            font_id: 1,
            utf16: "hello world".encode_utf16().collect(),
            letter_spacing: 0.0,
        }];
        let mut single = PreparedParagraph::prepare(
            &[(&shaper, 1)],
            vec![1],
            &single_runs,
            WhiteSpaceMode::Normal,
            TextDirection::Auto,
            false,
            &mut cache,
        )
        .unwrap();
        let fit_out = single
            .wrap(&[(&shaper, 1)], &mut cache, 150.0, 20.0, usize::MAX, OverflowMode::Clip)
            .unwrap();
        assert_eq!(fit_out.lines.len(), 1);
        assert_eq!(fit_out.fit_width, Some(110.0));

        let wrapped_out = single
            .wrap(&[(&shaper, 1)], &mut cache, 80.0, 20.0, usize::MAX, OverflowMode::Clip)
            .unwrap();
        assert_eq!(wrapped_out.lines.len(), 2);
        assert_eq!(wrapped_out.fit_width, None);

        let ell_out = single
            .wrap(&[(&shaper, 1)], &mut cache, 80.0, 20.0, 1, OverflowMode::Ellipsis)
            .unwrap();
        assert_eq!(ell_out.lines.len(), 1);
        assert_eq!(ell_out.fit_width, None);

        let zero_budget = single
            .wrap(&[(&shaper, 1)], &mut cache, 80.0, 20.0, 0, OverflowMode::Clip)
            .unwrap();
        assert_eq!(zero_budget.lines.len(), 0);
        assert_eq!(zero_budget.fit_width, Some(0.0));

        // 3. Multi-block pre-wrap ("abc\ndefgh" -> blocks 30.0 and 50.0):
        //    - width = 60, max_lines = usize::MAX -> both fit single-line -> Some(50.0)
        //    - width = 60, max_lines = 1 -> truncated -> None
        //    - width = 40, max_lines = usize::MAX -> block 2 wraps -> None
        let multi_runs = vec![ParagraphRunInput {
            font_slot: 0,
            font_id: 1,
            utf16: "abc\ndefgh".encode_utf16().collect(),
            letter_spacing: 0.0,
        }];
        let mut multi = PreparedParagraph::prepare(
            &[(&shaper, 1)],
            vec![1],
            &multi_runs,
            WhiteSpaceMode::PreWrap,
            TextDirection::Auto,
            false,
            &mut cache,
        )
        .unwrap();
        let multi_fit = multi
            .wrap(&[(&shaper, 1)], &mut cache, 60.0, 20.0, usize::MAX, OverflowMode::Clip)
            .unwrap();
        assert_eq!(multi_fit.lines.len(), 2);
        assert_eq!(multi_fit.fit_width, Some(50.0));

        let multi_trunc = multi
            .wrap(&[(&shaper, 1)], &mut cache, 60.0, 20.0, 1, OverflowMode::Clip)
            .unwrap();
        assert_eq!(multi_trunc.lines.len(), 1);
        assert_eq!(multi_trunc.fit_width, None);

        let multi_wrap = multi
            .wrap(&[(&shaper, 1)], &mut cache, 40.0, 20.0, usize::MAX, OverflowMode::Clip)
            .unwrap();
        assert!(multi_wrap.lines.len() >= 3);
        assert_eq!(multi_wrap.fit_width, None);

        // 4. Soft hyphen ("hy\u{00AD}phen") conservatively withholds fit_width proof on both wide & narrow wraps.
        let shy_runs = vec![ParagraphRunInput {
            font_slot: 0,
            font_id: 1,
            utf16: "hy\u{00AD}phen".encode_utf16().collect(),
            letter_spacing: 0.0,
        }];
        let mut shy = PreparedParagraph::prepare(
            &[(&shaper, 1)],
            vec![1],
            &shy_runs,
            WhiteSpaceMode::Normal,
            TextDirection::Auto,
            false,
            &mut cache,
        )
        .unwrap();
        let shy_wide = shy
            .wrap(&[(&shaper, 1)], &mut cache, 100.0, 20.0, usize::MAX, OverflowMode::Clip)
            .unwrap();
        assert_eq!(shy_wide.lines.len(), 1);
        assert_eq!(shy_wide.fit_width, None);
        let shy_narrow = shy
            .wrap(&[(&shaper, 1)], &mut cache, 40.0, 20.0, usize::MAX, OverflowMode::Clip)
            .unwrap();
        assert_eq!(shy_narrow.lines.len(), 2);
        assert_eq!(shy_narrow.fit_width, None);
    }

    #[test]
    fn edit_reuse_matches_cold_across_append_middle_head_delete_and_crlf_seams() {
        let shaper = FixedShaper {
            char_width: 10.0,
            shapes: Cell::new(0),
        };
        let mut cache = UnifiedTextCache::default();
        let initial = "row0\nאבגד1\r\nrow2\rrow3\n";
        let initial_u16: Vec<u16> = initial.encode_utf16().collect();
        let mut prev = PreparedParagraph::prepare(
            &[(&shaper, 1)],
            vec![1],
            &[ParagraphRunInput {
                font_slot: 0,
                font_id: 1,
                utf16: initial_u16.clone(),
                letter_spacing: 0.0,
            }],
            WhiteSpaceMode::PreWrap,
            TextDirection::Auto,
            false,
            &mut cache,
        )
        .unwrap();
        let _ = prev.ideal_width(&[(&shaper, 1)], &mut cache).unwrap();
        let _ = prev
            .wrap(&[(&shaper, 1)], &mut cache, 200.0, 16.0, usize::MAX, OverflowMode::Clip)
            .unwrap();

        let cases: &[(&str, &str)] = &[
            ("append", "row0\nאבגד1\r\nrow2\rrow3\nTAIL"),
            ("middle", "row0\nאבגד1\r\nEDIT2\rrow3\n"),
            ("head", "HEAD\nrow0\nאבגד1\r\nrow2\rrow3\n"),
            ("delete_middle", "row0\nrow3\n"),
            ("crlf_merge", "row0\nאבגד1\r\nrow2\r\nrow3\n"),
            ("crlf_split", "row0\nאבגד1\rrow2\rrow3\n"),
            ("remove_bidi", "row0\nlatin\r\nrow2\rrow3\n"),
        ];

        for &(label, next_str) in cases {
            let next_u16: Vec<u16> = next_str.encode_utf16().collect();
            let mut prefix = 0usize;
            let min_len = initial_u16.len().min(next_u16.len());
            while prefix < min_len && initial_u16[prefix] == next_u16[prefix] {
                prefix += 1;
            }
            let mut suffix = 0usize;
            while suffix < (min_len - prefix)
                && initial_u16[initial_u16.len() - 1 - suffix]
                    == next_u16[next_u16.len() - 1 - suffix]
            {
                suffix += 1;
            }
            let prev_suffix_cut = (initial_u16.len() - suffix) as u32;
            let next_suffix_cut = next_u16.len() - suffix;
            let middle = &next_u16[prefix..next_suffix_cut];
            let next_runs_meta = [(0u32, 0u16, 0.0f64, 0u32, next_u16.len() as u32)];

            let shapes_before = shaper.shapes.get();
            let (mut edited, reuse) = PreparedParagraph::prepare_from_edit(
                &prev,
                prefix as u32,
                prev_suffix_cut,
                middle,
                &next_runs_meta,
                &[(&shaper, 1)],
                vec![1],
                WhiteSpaceMode::PreWrap,
                TextDirection::Auto,
                false,
                &mut cache,
            )
            .unwrap();
            let edited_ideal = edited.ideal_width(&[(&shaper, 1)], &mut cache).unwrap();
            let edited_wrap = edited
                .wrap(&[(&shaper, 1)], &mut cache, 200.0, 16.0, usize::MAX, OverflowMode::Clip)
                .unwrap();
            let shapes_used = shaper.shapes.get() - shapes_before;

            let mut cold = PreparedParagraph::prepare(
                &[(&shaper, 1)],
                vec![1],
                &[ParagraphRunInput {
                    font_slot: 0,
                    font_id: 1,
                    utf16: next_u16,
                    letter_spacing: 0.0,
                }],
                WhiteSpaceMode::PreWrap,
                TextDirection::Auto,
                false,
                &mut cache,
            )
            .unwrap();
            let cold_ideal = cold.ideal_width(&[(&shaper, 1)], &mut cache).unwrap();
            let cold_wrap = cold
                .wrap(&[(&shaper, 1)], &mut cache, 200.0, 16.0, usize::MAX, OverflowMode::Clip)
                .unwrap();

            assert_eq!(edited.has_bidi(), cold.has_bidi(), "{label}: has_bidi mismatch");
            assert_eq!(edited_ideal, cold_ideal, "{label}: ideal_width mismatch");
            assert_eq!(edited_wrap, cold_wrap, "{label}: wrap output mismatch");
            assert!(
                reuse.reused_prefix_blocks + reuse.reused_suffix_blocks > 0,
                "{label}: expected block reuse"
            );
            if label == "delete_middle" {
                assert_eq!(shapes_used, 0, "pure block deletion should run zero shaping");
            }
        }
    }
}
