use crate::cache::UnifiedTextCache;
use crate::segment::{
    RawSegment, SegmentKind, grapheme_boundaries_utf16, is_ascii_printable_or_ws, normalize_utf16,
    segment_utf16,
};
use crate::{PlatformShaper, RunMetrics};

pub use crate::segment::WhiteSpaceMode;

/// Line range flag indicating a soft hyphen (`U+00AD`) break that paints a visible `-`.
pub const LINE_FLAG_HYPHEN: u32 = 1;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct LineBoxMetrics {
    pub y: f64,
    pub height: f64,
    pub baseline: f64,
    pub ink_left: f64,
    pub ink_right: f64,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct WrappedLineRange {
    pub utf16_start: u32,
    pub utf16_end: u32,
    pub width: f64,
    pub flags: u32,
    pub box_metrics: LineBoxMetrics,
}

#[derive(Clone, Debug, PartialEq)]
pub struct WrapOutput {
    pub height: f64,
    pub line_count: usize,
    pub lines: Vec<WrappedLineRange>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct EditorBreak {
    pub end: u32,
    pub hyphen: bool,
}

#[derive(Clone, Debug)]
pub(crate) struct MeasuredSegment {
    pub(crate) raw: RawSegment,
    pub(crate) advance: f64,
}

/// Prepared, width-independent text representation cached in Rust.
///
/// `prepare` runs once per `(font, text, mode, generation)` using [`UnifiedTextCache`]
/// (single-pass native shaping). Subsequent `wrap()` / `count_lines()` calls execute
/// pure Rust arithmetic on pre-measured segment widths with zero N-API or OS shaper calls
/// on uniform-vertical prose.
#[derive(Clone, Debug)]
pub struct PreparedText {
    font_id: u64,
    generation: u64,
    mode: WhiteSpaceMode,
    normalized_utf16: Vec<u16>,
    segments: Vec<MeasuredSegment>,
    has_hard_breaks: bool,
    hyphen_advance: Option<f64>,
    font_ascent: f64,
    font_descent: f64,
    ideal_width: f64,
    uniform_vertical: bool,
}

impl PreparedText {
    /// Zero-allocation fast path for simple single-line printable ASCII strings in `Normal` mode.
    ///
    /// Returns `Ok(Some((ideal_width, font_ascent, font_descent)))` only when the result is
    /// proven bit-identical to full `PreparedText::prepare` (when `!tabular_nums`) or
    /// `PreparedParagraph::prepare_from_flat` (when `tabular_nums`), with `uniform_vertical == true`,
    /// no whitespace normalization changes, no hard breaks, and no soft hyphens.
    /// Returns `Ok(None)` when the caller must fall back to full preparation.
    pub fn measure_simple_single_line<S: PlatformShaper>(
        shaper: &S,
        cache: &mut UnifiedTextCache,
        font: S::FontKey,
        font_id: u64,
        utf16: &[u16],
        mode: WhiteSpaceMode,
        tabular_nums: bool,
    ) -> Result<Option<(f64, f64, f64)>, String> {
        if mode != WhiteSpaceMode::Normal {
            return Ok(None);
        }
        let (base_ascent, base_descent) = shaper.font_metrics(font);
        if utf16.is_empty() {
            return Ok(Some((0.0, base_ascent, base_descent)));
        }
        // Reject leading/trailing/consecutive spaces and any character outside the proven
        // single-word UAX #14 ASCII subset (no internal break opportunities).
        let len = utf16.len();
        if utf16[0] == 0x0020 || utf16[len - 1] == 0x0020 {
            return Ok(None);
        }
        let mut prev_space = false;
        for i in 0..len {
            let u = utf16[i];
            if u == 0x0020 {
                if prev_space {
                    return Ok(None);
                }
                prev_space = true;
                continue;
            }
            prev_space = false;
            let ok = (0x0030..=0x0039).contains(&u)
                || (0x0041..=0x005A).contains(&u)
                || (0x0061..=0x007A).contains(&u)
                || matches!(u, 0x005F | 0x0040 | 0x0023 | 0x0024 | 0x002E | 0x002C | 0x003A)
                || (tabular_nums && u == 0x002D && i + 1 < len && (0x0030..=0x0039).contains(&utf16[i + 1]));
            if !ok {
                return Ok(None);
            }
        }

        let ascii_vertical_proven = shaper.ascii_fits_base_vertical(font);
        let need_ink = !ascii_vertical_proven;
        let digit_cell = if tabular_nums {
            Some(cache.digit_cell(shaper, font, font_id)?)
        } else {
            None
        };
        let mut space_advance: Option<f64> = None;
        let mut ideal_width = 0.0f64;
        let mut i = 0usize;

        while i < len {
            if utf16[i] == 0x0020 {
                let w = if let Some(sw) = space_advance {
                    sw
                } else {
                    let run = cache.shape_segment(
                        shaper,
                        font,
                        font_id,
                        &[0x0020],
                        false,
                        true,
                        false,
                        false,
                    )?;
                    space_advance = Some(run.metrics.width);
                    run.metrics.width
                };
                ideal_width += w;
                i += 1;
                continue;
            }

            let word_start = i;
            while i < len && utf16[i] != 0x0020 {
                i += 1;
            }
            let word = &utf16[word_start..i];
            if let Some(cell) = digit_cell {
                let mut cur = 0usize;
                while cur < word.len() {
                    if (0x0030..=0x0039).contains(&word[cur]) {
                        let run = cache.shape_segment(
                            shaper,
                            font,
                            font_id,
                            &word[cur..cur + 1],
                            false,
                            true,
                            need_ink,
                            false,
                        )?;
                        if need_ink {
                            let m = run.metrics;
                            if m.font_ascent > base_ascent
                                || m.ascent > base_ascent
                                || m.font_descent > base_descent
                                || m.descent > base_descent
                            {
                                return Ok(None);
                            }
                        }
                        ideal_width += run.metrics.width.max(cell);
                        cur += 1;
                    } else {
                        let mut next = cur + 1;
                        while next < word.len() && !(0x0030..=0x0039).contains(&word[next]) {
                            next += 1;
                        }
                        let run = cache.shape_segment(
                            shaper,
                            font,
                            font_id,
                            &word[cur..next],
                            false,
                            true,
                            need_ink,
                            false,
                        )?;
                        if need_ink {
                            let m = run.metrics;
                            if m.font_ascent > base_ascent
                                || m.ascent > base_ascent
                                || m.font_descent > base_descent
                                || m.descent > base_descent
                            {
                                return Ok(None);
                            }
                        }
                        ideal_width += run.metrics.width;
                        cur = next;
                    }
                }
            } else {
                let run = cache.shape_segment(
                    shaper,
                    font,
                    font_id,
                    word,
                    false,
                    true,
                    need_ink,
                    false,
                )?;
                if need_ink {
                    let m = run.metrics;
                    if m.font_ascent > base_ascent
                        || m.ascent > base_ascent
                        || m.font_descent > base_descent
                        || m.descent > base_descent
                    {
                        return Ok(None);
                    }
                }
                ideal_width += run.metrics.width;
            }
        }
        Ok(Some((ideal_width, base_ascent, base_descent)))
    }

    pub fn prepare<S: PlatformShaper>(
        shaper: &S,
        cache: &mut UnifiedTextCache,
        font: S::FontKey,
        font_id: u64,
        utf16: &[u16],
        mode: WhiteSpaceMode,
    ) -> Result<Self, String> {
        let (base_ascent, base_descent) = shaper.font_metrics(font);
        let normalized_utf16 = normalize_utf16(utf16, mode);
        let raw_segments = segment_utf16(&normalized_utf16, mode);

        let ascii_printable = is_ascii_printable_or_ws(&normalized_utf16);
        let mut uniform_vertical = ascii_printable;
        let mut has_hard_breaks = false;
        let mut has_soft_hyphens = false;
        let mut space_advance: Option<f64> = None;

        let mut segments = Vec::with_capacity(raw_segments.len());
        let mut current_line_width = 0.0f64;
        let mut ideal_width = 0.0f64;

        for raw in raw_segments {
            match raw.kind {
                SegmentKind::HardBreak => {
                    has_hard_breaks = true;
                    ideal_width = ideal_width.max(current_line_width);
                    current_line_width = 0.0;
                    segments.push(MeasuredSegment { raw, advance: 0.0 });
                }
                SegmentKind::SoftHyphen => {
                    has_soft_hyphens = true;
                    segments.push(MeasuredSegment { raw, advance: 0.0 });
                }
                SegmentKind::Space => {
                    let slice = &normalized_utf16[raw.utf16_start as usize..raw.utf16_end as usize];
                    let advance = if slice.len() == 1 && slice[0] == 0x0020 {
                        if let Some(w) = space_advance {
                            w
                        } else {
                            let run = cache.shape_segment(
                                shaper,
                                font,
                                font_id,
                                &[0x0020],
                                false,
                                true,
                                false,
                                false,
                            )?;
                            space_advance = Some(run.metrics.width);
                            run.metrics.width
                        }
                    } else {
                        cache
                            .shape_segment(shaper, font, font_id, slice, false, true, false, false)?
                            .metrics
                            .width
                    };
                    current_line_width += advance;
                    segments.push(MeasuredSegment { raw, advance });
                }
                SegmentKind::Word => {
                    let slice = &normalized_utf16[raw.utf16_start as usize..raw.utf16_end as usize];
                    // When checking uniform vertical extents for ASCII, probe ink once per unique
                    // word in the segment cache so subsequent widths/paragraphs pay zero ink cost.
                    let run = cache.shape_segment(
                        shaper,
                        font,
                        font_id,
                        slice,
                        false,
                        true,
                        uniform_vertical,
                        false,
                    )?;
                    if uniform_vertical {
                        let m = run.metrics;
                        if m.font_ascent > base_ascent
                            || m.ascent > base_ascent
                            || m.font_descent > base_descent
                            || m.descent > base_descent
                        {
                            uniform_vertical = false;
                        }
                    }
                    current_line_width += run.metrics.width;
                    segments.push(MeasuredSegment { raw, advance: run.metrics.width });
                }
            }
        }
        ideal_width = ideal_width.max(current_line_width);

        let hyphen_advance = if has_soft_hyphens {
            Some(
                cache
                    .shape_segment(shaper, font, font_id, &[u16::from(b'-')], false, true, false, false)?
                    .metrics
                    .width,
            )
        } else {
            None
        };

        Ok(Self {
            font_id,
            generation: cache.generation(),
            mode,
            normalized_utf16,
            segments,
            has_hard_breaks,
            hyphen_advance,
            font_ascent: base_ascent,
            font_descent: base_descent,
            ideal_width,
            uniform_vertical,
        })
    }

    pub fn font_id(&self) -> u64 {
        self.font_id
    }

    pub fn generation(&self) -> u64 {
        self.generation
    }

    pub fn normalized_utf16(&self) -> &[u16] {
        &self.normalized_utf16
    }

    pub fn ideal_width(&self) -> f64 {
        self.ideal_width
    }

    pub fn uniform_vertical(&self) -> bool {
        self.uniform_vertical
    }

    pub fn font_ascent(&self) -> f64 {
        self.font_ascent
    }

    pub fn font_descent(&self) -> f64 {
        self.font_descent
    }

    fn uniform_box(&self, y: f64, min_line_height: f64) -> LineBoxMetrics {
        let natural = self.font_ascent + self.font_descent;
        let height = min_line_height.max(natural);
        let baseline = self.font_ascent + (height - natural) / 2.0;
        LineBoxMetrics {
            y,
            height,
            baseline,
            ink_left: 0.0,
            ink_right: 0.0,
        }
    }

    /// Zero-allocation line count for uniform-vertical offscreen paragraphs.
    pub fn count_lines<S: PlatformShaper>(
        &self,
        shaper: &S,
        font: S::FontKey,
        max_width: f64,
        max_lines: usize,
    ) -> Result<usize, String> {
        if max_lines == 0
            || self.normalized_utf16.is_empty()
            || (max_width <= 0.0 && self.ideal_width > 0.0)
        {
            return Ok(0);
        }
        if !self.has_hard_breaks && self.hyphen_advance.is_none() && max_width >= self.ideal_width {
            return Ok(1);
        }
        let mut count = 0usize;
        self.walk_ranges(shaper, font, max_width, max_lines, |_start, _end, _w, _flags| {
            count += 1;
        })?;
        Ok(count)
    }

    /// Compute wrapped line ranges and vertical box metrics.
    pub fn wrap<S: PlatformShaper>(
        &self,
        shaper: &S,
        cache: &mut UnifiedTextCache,
        font: S::FontKey,
        max_width: f64,
        min_line_height: f64,
        max_lines: usize,
    ) -> Result<WrapOutput, String> {
        if max_lines == 0
            || self.normalized_utf16.is_empty()
            || (max_width <= 0.0 && self.ideal_width > 0.0)
        {
            return Ok(WrapOutput {
                height: 0.0,
                line_count: 0,
                lines: Vec::new(),
            });
        }

        let mut lines = Vec::new();
        let mut y = 0.0f64;

        if !self.has_hard_breaks && self.hyphen_advance.is_none() && max_width >= self.ideal_width {
            let range_end = self.normalized_utf16.len() as u32;
            let metrics = self.line_metrics(
                shaper,
                cache,
                font,
                0,
                range_end,
                self.ideal_width,
                0,
                y,
                min_line_height,
            )?;
            y += metrics.height;
            lines.push(WrappedLineRange {
                utf16_start: 0,
                utf16_end: range_end,
                width: self.ideal_width,
                flags: 0,
                box_metrics: metrics,
            });
            return Ok(WrapOutput {
                height: y,
                line_count: 1,
                lines,
            });
        }

        let mut raw_ranges: Vec<(u32, u32, f64, u32)> = Vec::new();
        self.walk_ranges(shaper, font, max_width, max_lines, |start, end, width, flags| {
            raw_ranges.push((start, end, width, flags));
        })?;

        lines.reserve(raw_ranges.len());
        for (start, end, width, flags) in raw_ranges {
            let metrics = self.line_metrics(
                shaper,
                cache,
                font,
                start,
                end,
                width,
                flags,
                y,
                min_line_height,
            )?;
            y += metrics.height;
            lines.push(WrappedLineRange {
                utf16_start: start,
                utf16_end: end,
                width,
                flags,
                box_metrics: metrics,
            });
        }

        Ok(WrapOutput {
            height: y,
            line_count: lines.len(),
            lines,
        })
    }

    #[allow(clippy::too_many_arguments)]
    fn line_metrics<S: PlatformShaper>(
        &self,
        shaper: &S,
        cache: &mut UnifiedTextCache,
        font: S::FontKey,
        start: u32,
        end: u32,
        width: f64,
        flags: u32,
        y: f64,
        min_line_height: f64,
    ) -> Result<LineBoxMetrics, String> {
        if self.uniform_vertical {
            let mut m = self.uniform_box(y, min_line_height);
            m.ink_right = width;
            return Ok(m);
        }
        let slice = &self.normalized_utf16[start as usize..end as usize];
        let mut ascent = self.font_ascent;
        let mut descent = self.font_descent;
        let mut ink_left = 0.0f64;
        let mut ink_right = width;
        if self.hyphen_advance.is_some() && slice.contains(&0x00AD) {
            let mut part_start = 0usize;
            let mut pen = 0.0f64;
            let mut parts: Vec<&[u16]> = Vec::new();
            for (idx, &u) in slice.iter().enumerate() {
                if u == 0x00AD {
                    if idx > part_start {
                        parts.push(&slice[part_start..idx]);
                    }
                    part_start = idx + 1;
                }
            }
            if part_start < slice.len() {
                parts.push(&slice[part_start..]);
            }
            let total_parts = parts.len();
            for (p_idx, part) in parts.into_iter().enumerate() {
                let is_last_hyphen = p_idx + 1 == total_parts && (flags & LINE_FLAG_HYPHEN) != 0;
                let rm: RunMetrics = if is_last_hyphen {
                    let mut with_hyphen = Vec::with_capacity(part.len() + 1);
                    with_hyphen.extend_from_slice(part);
                    with_hyphen.push(u16::from(b'-'));
                    cache
                        .shape_line(shaper, font, self.font_id, &with_hyphen, false, true, true, false)?
                        .metrics
                } else {
                    cache
                        .shape_line(shaper, font, self.font_id, part, false, true, true, false)?
                        .metrics
                };
                ascent = ascent.max(rm.font_ascent).max(rm.ascent);
                descent = descent.max(rm.font_descent).max(rm.descent);
                ink_left = ink_left.min(pen - rm.left);
                ink_right = ink_right.max(pen + rm.right);
                pen += rm.width;
            }
        } else {
            let run_metrics: RunMetrics = if (flags & LINE_FLAG_HYPHEN) != 0 {
                let mut with_hyphen = Vec::with_capacity(slice.len() + 1);
                with_hyphen.extend_from_slice(slice);
                with_hyphen.push(u16::from(b'-'));
                cache
                    .shape_line(shaper, font, self.font_id, &with_hyphen, false, true, true, false)?
                    .metrics
            } else {
                cache
                    .shape_line(shaper, font, self.font_id, slice, false, true, true, false)?
                    .metrics
            };
            ascent = ascent.max(run_metrics.font_ascent).max(run_metrics.ascent);
            descent = descent.max(run_metrics.font_descent).max(run_metrics.descent);
            ink_left = 0.0f64.min(-run_metrics.left);
            ink_right = width.max(run_metrics.right);
        }
        let natural = ascent + descent;
        let height = min_line_height.max(natural);
        let baseline = ascent + (height - natural) / 2.0;
        Ok(LineBoxMetrics {
            y,
            height,
            baseline,
            ink_left,
            ink_right,
        })
    }

    fn walk_ranges<S: PlatformShaper>(
        &self,
        shaper: &S,
        font: S::FontKey,
        max_width: f64,
        max_lines: usize,
        mut emit: impl FnMut(u32, u32, f64, u32),
    ) -> Result<(), String> {
        let len = self.segments.len();
        let mut i = 0usize;
        let mut emitted = 0usize;
        let eps = 1e-6f64;

        while i < len && emitted < max_lines {
            // In Normal mode, skip leading collapsed space at the start of a wrapped line.
            if self.mode == WhiteSpaceMode::Normal
                && self.segments[i].raw.kind == SegmentKind::Space
            {
                i += 1;
                continue;
            }

            let mut line_start = self.segments[i].raw.utf16_start;
            let mut line_width = 0.0f64;
            let mut visible_end = line_start;
            let mut visible_width = 0.0f64;
            let mut has_content = false;
            let mut flags = 0u32;
            let mut broke_at_hard = false;

            while i < len {
                let seg = &self.segments[i];
                match seg.raw.kind {
                    SegmentKind::HardBreak => {
                        i += 1;
                        broke_at_hard = true;
                        break;
                    }
                    SegmentKind::SoftHyphen => {
                        // A soft hyphen only becomes visible if the next word overflows.
                        let hyphen_w = self.hyphen_advance.unwrap_or(0.0);
                        let next_w = self
                            .segments
                            .get(i + 1)
                            .map_or(0.0, |next| next.advance);
                        if has_content
                            && line_width + next_w > max_width + eps
                            && line_width + hyphen_w <= max_width + eps
                        {
                            // Keep visible_end before the U+00AD unit and mark LINE_FLAG_HYPHEN.
                            line_width += hyphen_w;
                            visible_width = line_width;
                            flags |= LINE_FLAG_HYPHEN;
                            i += 1;
                            break;
                        }
                        i += 1;
                    }
                    SegmentKind::Space => {
                        line_width += seg.advance;
                        if self.mode == WhiteSpaceMode::PreWrap {
                            visible_end = seg.raw.utf16_end;
                            visible_width = line_width;
                            has_content = true;
                        }
                        i += 1;
                    }
                    SegmentKind::Word => {
                        if !has_content {
                            if seg.advance <= max_width + eps {
                                line_width += seg.advance;
                                visible_end = seg.raw.utf16_end;
                                visible_width = line_width;
                                has_content = true;
                                i += 1;
                            } else {
                                // Emergency grapheme-cluster break inside a single overlong word
                                // using a single native caret_advances call.
                                let word_slice = &self.normalized_utf16
                                    [seg.raw.utf16_start as usize..seg.raw.utf16_end as usize];
                                let grapheme_ends = grapheme_boundaries_utf16(word_slice);
                                let carets = shaper.caret_advances(font, word_slice, false)?;
                                let mut cur_g = 0usize;
                                let total_g = grapheme_ends.len().saturating_sub(1);
                                while cur_g < total_g && emitted < max_lines {
                                    let g_start_rel = grapheme_ends[cur_g] as usize;
                                    let origin_x = carets.get(g_start_rel).copied().unwrap_or(0.0);
                                    let mut next_g = cur_g + 1;
                                    while next_g < total_g {
                                        let cand_rel = grapheme_ends[next_g + 1] as usize;
                                        let cand_w = carets.get(cand_rel).copied().unwrap_or(seg.advance)
                                            - origin_x;
                                        if cand_w <= max_width + eps {
                                            next_g += 1;
                                        } else {
                                            break;
                                        }
                                    }
                                    let g_end_rel = grapheme_ends[next_g] as usize;
                                    let chunk_w = (carets.get(g_end_rel).copied().unwrap_or(seg.advance)
                                        - origin_x)
                                        .max(0.0);
                                    let abs_start = seg.raw.utf16_start + g_start_rel as u32;
                                    let abs_end = seg.raw.utf16_start + g_end_rel as u32;
                                    if next_g < total_g {
                                        emit(abs_start, abs_end, chunk_w, 0);
                                        emitted += 1;
                                        cur_g = next_g;
                                    } else {
                                        // Tail fragment stays open so trailing words on this line can follow.
                                        line_start = abs_start;
                                        line_width = chunk_w;
                                        visible_end = abs_end;
                                        visible_width = chunk_w;
                                        has_content = true;
                                        cur_g = next_g;
                                    }
                                }
                                i += 1;
                                if emitted >= max_lines {
                                    has_content = false;
                                    break;
                                }
                            }
                        } else if line_width + seg.advance <= max_width + eps {
                            line_width += seg.advance;
                            visible_end = seg.raw.utf16_end;
                            visible_width = line_width;
                            i += 1;
                        } else {
                            break;
                        }
                    }
                }
            }

            if emitted < max_lines && (has_content || broke_at_hard) {
                let final_start = if visible_end >= line_start {
                    line_start
                } else {
                    visible_end
                };
                emit(final_start, visible_end, visible_width, flags);
                emitted += 1;
            }
        }
        Ok(())
    }
}

/// Native editor line-wrapping helper (`white-space: pre-wrap`), returning UTF-16 line ends
/// and hyphenation flags matching `EditorLineBreak`.
pub fn wrap_editor_text<S: PlatformShaper>(
    shaper: &S,
    cache: &mut UnifiedTextCache,
    font: S::FontKey,
    font_id: u64,
    utf16: &[u16],
    max_width: f64,
) -> Result<Vec<EditorBreak>, String> {
    if utf16.is_empty() {
        return Ok(Vec::new());
    }
    let prepared = PreparedText::prepare(
        shaper,
        cache,
        font,
        font_id,
        utf16,
        WhiteSpaceMode::PreWrap,
    )?;
    let width = max_width.max(1.0);
    let mut breaks = Vec::new();
    prepared.walk_ranges(shaper, font, width, usize::MAX, |_start, end, _w, flags| {
        breaks.push(EditorBreak {
            end,
            hyphen: (flags & LINE_FLAG_HYPHEN) != 0,
        });
    })?;
    if let Some(last) = breaks.last_mut() {
        last.end = utf16.len() as u32;
    }
    Ok(breaks)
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
            (11.0, 3.0)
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
                    ascent: if need_ink { 9.0 } else { 0.0 },
                    descent: if need_ink { 2.0 } else { 0.0 },
                    font_ascent: 11.0,
                    font_descent: 3.0,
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
    fn ascii_reflow_reuses_word_cache_and_runs_zero_shaping_on_wrap() {
        let shaper = FixedShaper {
            char_width: 8.0,
            shapes: Cell::new(0),
        };
        let mut cache = UnifiedTextCache::default();
        let text: Vec<u16> = "window button layout render window button".encode_utf16().collect();

        let prepared =
            PreparedText::prepare(&shaper, &mut cache, 1, 1, &text, WhiteSpaceMode::Normal)
                .unwrap();
        assert!(prepared.uniform_vertical());
        // 4 unique words + 1 space = 5 shape calls total!
        assert_eq!(shaper.shapes.get(), 5);
        assert_eq!(prepared.ideal_width(), text.len() as f64 * 8.0);

        // Wrapping across multiple widths invokes ZERO native shape calls!
        for width in [80.0, 110.0, 150.0, 200.0, 400.0] {
            let out = prepared.wrap(&shaper, &mut cache, 1, width, 16.0, usize::MAX).unwrap();
            assert_eq!(out.line_count, prepared.count_lines(&shaper, 1, width, usize::MAX).unwrap());
            assert_eq!(out.height, out.line_count as f64 * 16.0);
            for line in &out.lines {
                assert!(line.width <= width + 1e-6);
            }
        }
        assert_eq!(shaper.shapes.get(), 5);
    }

    #[test]
    fn emergency_break_word_splits_overlong_word_cleanly() {
        let shaper = FixedShaper {
            char_width: 10.0,
            shapes: Cell::new(0),
        };
        let mut cache = UnifiedTextCache::default();
        let text: Vec<u16> = "abcdefghij".encode_utf16().collect();
        let prepared =
            PreparedText::prepare(&shaper, &mut cache, 1, 1, &text, WhiteSpaceMode::Normal)
                .unwrap();
        let out = prepared.wrap(&shaper, &mut cache, 1, 35.0, 16.0, usize::MAX).unwrap();
        let pieces: Vec<String> = out
            .lines
            .iter()
            .map(|l| String::from_utf16(&prepared.normalized_utf16()[l.utf16_start as usize..l.utf16_end as usize]).unwrap())
            .collect();
        assert_eq!(pieces, vec!["abc", "def", "ghi", "j"]);
    }

    #[test]
    fn editor_wrapping_reports_utf16_ends_and_soft_hyphens() {
        let shaper = FixedShaper {
            char_width: 10.0,
            shapes: Cell::new(0),
        };
        let mut cache = UnifiedTextCache::default();
        let text: Vec<u16> = "auto\u{00AD}matic".encode_utf16().collect();
        let breaks = wrap_editor_text(&shaper, &mut cache, 1, 1, &text, 55.0).unwrap();
        assert_eq!(breaks.len(), 2);
        assert_eq!(breaks[0], EditorBreak { end: 4, hyphen: true });
        assert_eq!(breaks[1], EditorBreak { end: text.len() as u32, hyphen: false });
    }

    #[test]
    fn simple_single_line_matches_full_prepare_and_tabular_paragraph() {
        use crate::paragraph::{DocRunSpan, PreparedParagraph, TextDirection};
        use std::sync::Arc;

        struct KerningShaper;
        impl PlatformShaper for KerningShaper {
            type FontKey = u64;
            fn font_metrics(&self, _: u64) -> (f64, f64) {
                (11.0, 3.0)
            }
            fn ascii_fits_base_vertical(&self, _: u64) -> bool {
                true
            }
            fn caret_advances(&self, _: u64, utf16: &[u16], _: bool) -> Result<Vec<f64>, String> {
                Ok(vec![0.0; utf16.len() + 1])
            }
            fn shape_run(
                &self,
                _: u64,
                utf16: &[u16],
                _: bool,
                _: bool,
                _: bool,
                _: bool,
            ) -> Result<crate::ShapedRun, String> {
                // Non-uniform digit widths + subtle kerning on multi-char runs to catch segmentation drift.
                let mut w = 0.0f64;
                for (idx, &u) in utf16.iter().enumerate() {
                    w += match u as u8 {
                        b'0' => 8.0,
                        b'1' => 5.5,
                        b'8' => 9.0,
                        b' ' => 4.0,
                        b'.' | b',' | b':' => 3.5,
                        _ => 7.0,
                    };
                    if idx > 0 {
                        w -= 0.25;
                    }
                }
                Ok(crate::ShapedRun {
                    metrics: RunMetrics {
                        width: w,
                        ascent: 9.0,
                        descent: 2.0,
                        font_ascent: 11.0,
                        font_descent: 3.0,
                        left: 0.0,
                        right: w,
                    },
                    has_ink: true,
                    glyphs: None,
                })
            }
        }

        let shaper = KerningShaper;
        let mut cache = UnifiedTextCache::default();

        // Plain non-tabular cases must match PreparedText::prepare bit-for-bit.
        for sample in [
            "",
            "Paid",
            "Customer Name 42",
            "customer.user.42@example.com",
            "#10482",
            "$1,249.00",
            "12:30:45",
        ] {
            let utf16: Vec<u16> = sample.encode_utf16().collect();
            let fast = PreparedText::measure_simple_single_line(
                &shaper,
                &mut cache,
                1,
                1,
                &utf16,
                WhiteSpaceMode::Normal,
                false,
            )
            .unwrap();
            let full =
                PreparedText::prepare(&shaper, &mut cache, 1, 1, &utf16, WhiteSpaceMode::Normal)
                    .unwrap();
            let (w, a, d) = fast.unwrap_or_else(|| panic!("expected fast path for {sample:?}"));
            assert!(
                (w - full.ideal_width()).abs() < 1e-12,
                "width mismatch for {sample:?}: fast={w} full={}",
                full.ideal_width()
            );
            assert_eq!((a, d), (full.font_ascent(), full.font_descent()));
        }

        // Tabular cases must match PreparedParagraph bit-for-bit.
        for sample in ["#10482", "$1,249.00", "2026-03-15", "108.01"] {
            let utf16: Vec<u16> = sample.encode_utf16().collect();
            let fast = PreparedText::measure_simple_single_line(
                &shaper,
                &mut cache,
                1,
                1,
                &utf16,
                WhiteSpaceMode::Normal,
                true,
            )
            .unwrap();
            let shaper_fonts = [(&shaper, 1u64)];
            let mut para = PreparedParagraph::prepare_from_flat(
                &shaper_fonts,
                vec![1],
                Arc::from(utf16.clone()),
                Arc::from(vec![DocRunSpan {
                    run_index: 0,
                    font_slot: 0,
                    letter_spacing: 0.0,
                    doc_start: 0,
                    doc_end: utf16.len() as u32,
                }]),
                WhiteSpaceMode::Normal,
                TextDirection::Auto,
                true,
                &mut cache,
            )
            .unwrap();
            let full_w = para.width_at_most(&shaper_fonts, &mut cache, f64::INFINITY).unwrap();
            let (w, a, d) = fast.unwrap_or_else(|| panic!("expected tabular fast path for {sample:?}"));
            assert!(
                (w - full_w).abs() < 1e-12,
                "tabular width mismatch for {sample:?}: fast={w} full={full_w}"
            );
            assert_eq!((a, d), (11.0, 3.0));
        }

        // Edge cases that must bail out to full prepare.
        for reject in [" lead", "trail ", "two  spaces", "line\nbreak", "foo-bar", "中文", "a\u{00AD}b"] {
            let utf16: Vec<u16> = reject.encode_utf16().collect();
            assert!(
                PreparedText::measure_simple_single_line(
                    &shaper,
                    &mut cache,
                    1,
                    1,
                    &utf16,
                    WhiteSpaceMode::Normal,
                    false,
                )
                .unwrap()
                .is_none(),
                "expected bailout for {reject:?}"
            );
        }
    }
}
