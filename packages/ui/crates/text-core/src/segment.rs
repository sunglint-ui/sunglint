use unicode_linebreak::{BreakOpportunity, linebreaks};
use unicode_segmentation::UnicodeSegmentation;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WhiteSpaceMode {
    Normal = 0,
    PreWrap = 1,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SegmentKind {
    Word,
    Space,
    HardBreak,
    SoftHyphen,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RawSegment {
    pub utf16_start: u32,
    pub utf16_end: u32,
    pub kind: SegmentKind,
}

pub fn is_ascii_whitespace(unit: u16) -> bool {
    matches!(unit, 0x0020 | 0x0009 | 0x000A | 0x000D | 0x000C)
}

pub fn is_ascii_printable_or_ws(utf16: &[u16]) -> bool {
    utf16
        .iter()
        .all(|&u| (0x0020..=0x007E).contains(&u) || matches!(u, 0x0009 | 0x000A | 0x000D | 0x000C))
}

fn is_simple_ascii_alnum_space(utf16: &[u16]) -> bool {
    utf16
        .iter()
        .all(|&u| u == 0x0020 || (0x0030..=0x0039).contains(&u) || (0x0041..=0x005A).contains(&u) || (0x0061..=0x007A).contains(&u))
}

/// Normalize CSS `white-space: normal` (collapse ASCII whitespace runs to single U+0020,
/// strip leading/trailing ASCII whitespace). In `PreWrap`, preserves original UTF-16 verbatim.
pub fn normalize_utf16(utf16: &[u16], mode: WhiteSpaceMode) -> Vec<u16> {
    if mode == WhiteSpaceMode::PreWrap {
        return utf16.to_vec();
    }
    let mut out = Vec::with_capacity(utf16.len());
    let mut pending_space = false;
    for &u in utf16 {
        if is_ascii_whitespace(u) {
            if !out.is_empty() {
                pending_space = true;
            }
        } else {
            if pending_space {
                out.push(0x0020);
                pending_space = false;
            }
            out.push(u);
        }
    }
    out
}

/// Segment normalized UTF-16 text into UAX #14 breakable segments.
///
/// Pure ASCII alphanumeric+space strings take a zero-UTF8 fast path that is
/// mathematically identical to UAX #14 (`SP` breaks after space; `AL`/`NU` never break internally).
/// All other text (punctuation, CJK, emoji, soft hyphens, hard breaks, combining marks)
/// uses `unicode-linebreak` (UAX #14) directly.
pub fn segment_utf16(utf16: &[u16], mode: WhiteSpaceMode) -> Vec<RawSegment> {
    if utf16.is_empty() {
        return Vec::new();
    }

    if mode == WhiteSpaceMode::Normal && is_simple_ascii_alnum_space(utf16) {
        return segment_simple_ascii(utf16);
    }

    // Build UTF-8 mirror with exact byte-offset -> UTF-16 offset mapping.
    // Lone surrogates become U+FFFD (3 UTF-8 bytes <-> 1 UTF-16 unit) so break indices remain exact.
    let mut utf8 = String::with_capacity(utf16.len());
    let mut byte_to_u16: Vec<(usize, u32)> = Vec::with_capacity(utf16.len() + 1);
    let mut u16_pos: u32 = 0;
    for ch in std::char::decode_utf16(utf16.iter().copied()) {
        let ch = ch.unwrap_or('\u{FFFD}');
        byte_to_u16.push((utf8.len(), u16_pos));
        utf8.push(ch);
        u16_pos += ch.len_utf16() as u32;
    }
    byte_to_u16.push((utf8.len(), u16_pos));

    let map_byte = |byte_idx: usize| -> u32 {
        match byte_to_u16.binary_search_by_key(&byte_idx, |&(b, _)| b) {
            Ok(i) => byte_to_u16[i].1,
            Err(i) => byte_to_u16[i.saturating_sub(1)].1,
        }
    };

    let mut raw = Vec::new();
    let mut prev_u16: u32 = 0;
    for (byte_end, opportunity) in linebreaks(&utf8) {
        let next_u16 = map_byte(byte_end);
        if next_u16 <= prev_u16 {
            continue;
        }
        emit_uax14_chunk(
            utf16,
            prev_u16,
            next_u16,
            opportunity == BreakOpportunity::Mandatory,
            mode,
            &mut raw,
        );
        prev_u16 = next_u16;
    }
    if (prev_u16 as usize) < utf16.len() {
        emit_uax14_chunk(utf16, prev_u16, utf16.len() as u32, false, mode, &mut raw);
    }
    raw
}

fn segment_simple_ascii(utf16: &[u16]) -> Vec<RawSegment> {
    let mut segments = Vec::with_capacity(utf16.len() / 5 + 1);
    let mut i = 0usize;
    let len = utf16.len();
    while i < len {
        if utf16[i] == 0x0020 {
            let start = i as u32;
            while i < len && utf16[i] == 0x0020 {
                i += 1;
            }
            segments.push(RawSegment {
                utf16_start: start,
                utf16_end: i as u32,
                kind: SegmentKind::Space,
            });
        } else {
            let start = i as u32;
            while i < len && utf16[i] != 0x0020 {
                i += 1;
            }
            segments.push(RawSegment {
                utf16_start: start,
                utf16_end: i as u32,
                kind: SegmentKind::Word,
            });
        }
    }
    segments
}

fn emit_uax14_chunk(
    utf16: &[u16],
    start: u32,
    end: u32,
    mandatory: bool,
    mode: WhiteSpaceMode,
    out: &mut Vec<RawSegment>,
) {
    let slice = &utf16[start as usize..end as usize];
    if slice.is_empty() {
        return;
    }

    // Separate a trailing mandatory line break (\r\n, \n, \r, \f, \u2028, \u2029) in PreWrap.
    let mut body_end = end;
    let mut hard_break: Option<(u32, u32)> = None;
    if mode == WhiteSpaceMode::PreWrap && mandatory {
        let last = utf16[end as usize - 1];
        if last == 0x000A && end - start >= 2 && utf16[end as usize - 2] == 0x000D {
            body_end = end - 2;
            hard_break = Some((body_end, end));
        } else if matches!(last, 0x000A | 0x000D | 0x000C | 0x2028 | 0x2029) {
            body_end = end - 1;
            hard_break = Some((body_end, end));
        }
    }

    // Split trailing U+0020 spaces and U+00AD soft hyphen from the word body so line wrapping
    // can hang/trim trailing spaces and conditionally paint hyphens cleanly.
    let mut cur = start;
    while cur < body_end {
        let unit = utf16[cur as usize];
        if unit == 0x0020 || (mode == WhiteSpaceMode::PreWrap && unit == 0x0009) {
            let ws_start = cur;
            while cur < body_end
                && (utf16[cur as usize] == 0x0020
                    || (mode == WhiteSpaceMode::PreWrap && utf16[cur as usize] == 0x0009))
            {
                cur += 1;
            }
            out.push(RawSegment {
                utf16_start: ws_start,
                utf16_end: cur,
                kind: SegmentKind::Space,
            });
        } else if unit == 0x00AD {
            out.push(RawSegment {
                utf16_start: cur,
                utf16_end: cur + 1,
                kind: SegmentKind::SoftHyphen,
            });
            cur += 1;
        } else {
            let word_start = cur;
            while cur < body_end
                && utf16[cur as usize] != 0x0020
                && utf16[cur as usize] != 0x00AD
                && !(mode == WhiteSpaceMode::PreWrap && utf16[cur as usize] == 0x0009)
            {
                cur += 1;
            }
            out.push(RawSegment {
                utf16_start: word_start,
                utf16_end: cur,
                kind: SegmentKind::Word,
            });
        }
    }

    if let Some((hb_start, hb_end)) = hard_break {
        out.push(RawSegment {
            utf16_start: hb_start,
            utf16_end: hb_end,
            kind: SegmentKind::HardBreak,
        });
    }
}

/// Return UAX #29 extended grapheme cluster boundary offsets (in UTF-16 code units),
/// always starting with `0` and ending with `utf16.len()`.
pub fn grapheme_boundaries_utf16(utf16: &[u16]) -> Vec<u32> {
    if utf16.is_empty() {
        return vec![0];
    }
    // Fast path for printable ASCII: every code unit is its own grapheme cluster.
    if utf16.iter().all(|&u| (0x0020..=0x007E).contains(&u)) {
        return (0..=utf16.len() as u32).collect();
    }

    let mut utf8 = String::with_capacity(utf16.len());
    let mut byte_to_u16: Vec<(usize, u32)> = Vec::with_capacity(utf16.len() + 1);
    let mut u16_pos: u32 = 0;
    for ch in std::char::decode_utf16(utf16.iter().copied()) {
        let ch = ch.unwrap_or('\u{FFFD}');
        byte_to_u16.push((utf8.len(), u16_pos));
        utf8.push(ch);
        u16_pos += ch.len_utf16() as u32;
    }
    byte_to_u16.push((utf8.len(), u16_pos));

    let map_byte = |byte_idx: usize| -> u32 {
        match byte_to_u16.binary_search_by_key(&byte_idx, |&(b, _)| b) {
            Ok(i) => byte_to_u16[i].1,
            Err(i) => byte_to_u16[i.saturating_sub(1)].1,
        }
    };

    let mut ends = Vec::with_capacity(utf16.len() + 1);
    for (byte_idx, _) in utf8.grapheme_indices(true) {
        ends.push(map_byte(byte_idx));
    }
    ends.push(utf16.len() as u32);
    ends
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ascii_fast_path_matches_uax14_segmentation() {
        let text: Vec<u16> = "window button layout render".encode_utf16().collect();
        let segs = segment_utf16(&text, WhiteSpaceMode::Normal);
        assert_eq!(segs.len(), 7);
        assert_eq!(segs[0].kind, SegmentKind::Word);
        assert_eq!(segs[1].kind, SegmentKind::Space);
        assert_eq!(segs[6].kind, SegmentKind::Word);
    }

    #[test]
    fn normal_mode_collapses_and_trims_ascii_whitespace() {
        let text: Vec<u16> = "  hello \n\t  world  ".encode_utf16().collect();
        let norm = normalize_utf16(&text, WhiteSpaceMode::Normal);
        assert_eq!(String::from_utf16(&norm).unwrap(), "hello world");
    }

    #[test]
    fn pre_wrap_preserves_crlf_and_soft_hyphens() {
        let text: Vec<u16> = "foo\u{00AD}bar\r\nbaz".encode_utf16().collect();
        let segs = segment_utf16(&text, WhiteSpaceMode::PreWrap);
        assert!(segs.iter().any(|s| s.kind == SegmentKind::SoftHyphen));
        assert!(segs.iter().any(|s| s.kind == SegmentKind::HardBreak));
        let hb = segs.iter().find(|s| s.kind == SegmentKind::HardBreak).unwrap();
        assert_eq!(hb.utf16_end - hb.utf16_start, 2); // CRLF kept intact
    }

    #[test]
    fn grapheme_boundaries_keep_combining_and_surrogates_intact() {
        // "e\u{0301}🚀a" -> UTF-16 lengths: [2, 2, 1] -> boundaries [0, 2, 4, 5]
        let text: Vec<u16> = "e\u{0301}🚀a".encode_utf16().collect();
        assert_eq!(grapheme_boundaries_utf16(&text), vec![0, 2, 4, 5]);
    }
}
