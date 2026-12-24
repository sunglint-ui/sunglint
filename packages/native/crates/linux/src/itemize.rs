//! Splits one line into pieces that a shaper can handle: one direction, one script and one font each.
//!
//! ```text
//! text -> levels (UAX #9) -> graphemes -> a font and a script for each -> merge neighbours -> visual order
//! ```
//!
//! Fonts and scripts are looked up through callbacks, so this module needs no system library.

use std::ops::Range;

use sunglint_text_core::segment::grapheme_boundaries_utf16;
use unicode_bidi::Level;
use unicode_bidi::utf16::BidiInfo;
use unicode_properties::{EmojiStatus, UnicodeEmoji};

pub(crate) type Script = u32;
pub(crate) const COMMON: Script = u32::from_be_bytes(*b"Zyyy");
const INHERITED: Script = u32::from_be_bytes(*b"Zinh");
const UNKNOWN: Script = u32::from_be_bytes(*b"Zzzz");

const VARIATION_SELECTOR_TEXT: char = '\u{fe0e}';
const VARIATION_SELECTOR_EMOJI: char = '\u{fe0f}';

/// A piece of the line. Its range counts UTF-16 units.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Item {
    pub(crate) range: Range<usize>,
    pub(crate) rtl: bool,
    pub(crate) script: Script,
    pub(crate) font: usize,
}

/// What a font must be able to draw.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub(crate) struct Cluster {
    /// The visible characters. An empty cluster can use any font.
    pub(crate) chars: Vec<char>,
    pub(crate) emoji: bool,
}

/// Replaces characters that end a paragraph or control a terminal, keeping every offset.
pub(crate) fn sanitize(text: &[u16]) -> Vec<u16> {
    text.iter()
        .map(|&unit| match unit {
            0x09..=0x0d | 0x85 | 0x2028 | 0x2029 => u16::from(b' '),
            // Invisible and without width in every font.
            0..=0x1f | 0x7f..=0x9f => 0x200b,
            _ => unit,
        })
        .collect()
}

/// Items in visual order, from left to right. `text` must be sanitized.
pub(crate) fn itemize(
    text: &[u16],
    rtl: bool,
    mut font_for: impl FnMut(&Cluster) -> usize,
    script_of: impl Fn(char) -> Script,
) -> Vec<Item> {
    if text.is_empty() {
        return Vec::new();
    }
    let runs = visual_runs(text, rtl);
    let boundaries = grapheme_boundaries_utf16(text);
    let mut fonts: Vec<(Range<usize>, Option<usize>, Script)> = Vec::with_capacity(boundaries.len());
    for range in boundaries.windows(2).map(|pair| pair[0] as usize..pair[1] as usize) {
        let chars = char::decode_utf16(text[range.clone()].iter().copied())
            .map(|unit| unit.unwrap_or(char::REPLACEMENT_CHARACTER));
        let cluster = cluster(chars.clone());
        let font = (!cluster.chars.is_empty()).then(|| font_for(&cluster));
        let script = chars.map(&script_of).find(|&script| is_specific(script)).unwrap_or(COMMON);
        fonts.push((range, font, script));
    }
    inherit(&mut fonts);

    let mut items = Vec::new();
    for (run, rtl) in runs {
        let mut pieces: Vec<Item> = Vec::new();
        let first = fonts.partition_point(|(range, ..)| range.end <= run.start);
        for (range, font, script) in fonts[first..].iter().take_while(|(range, ..)| range.start < run.end) {
            // A direction can only change between graphemes, except after a lone control character.
            let range = range.start.max(run.start)..range.end.min(run.end);
            let font = font.unwrap_or(0);
            match pieces.last_mut() {
                Some(last) if last.font == font && last.script == *script => last.range.end = range.end,
                _ => pieces.push(Item { range, rtl, script: *script, font }),
            }
        }
        if rtl {
            pieces.reverse();
        }
        items.append(&mut pieces);
    }
    items
}

fn is_specific(script: Script) -> bool {
    !matches!(script, COMMON | INHERITED | UNKNOWN)
}

/// Punctuation, digits and invisible characters join what comes before them, or else what follows.
fn inherit(graphemes: &mut [(Range<usize>, Option<usize>, Script)]) {
    let first_script = graphemes.iter().map(|grapheme| grapheme.2).find(|&script| is_specific(script));
    let first_font = graphemes.iter().find_map(|grapheme| grapheme.1);
    let (mut script, mut font) = (first_script.unwrap_or(COMMON), first_font);
    for grapheme in graphemes {
        if is_specific(grapheme.2) {
            script = grapheme.2;
        }
        font = grapheme.1.or(font);
        (grapheme.1, grapheme.2) = (font, script);
    }
}

fn cluster(chars: impl Iterator<Item = char> + Clone) -> Cluster {
    let first = chars.clone().next().unwrap_or(' ');
    let selected = chars.clone().find(|c| matches!(*c, VARIATION_SELECTOR_TEXT | VARIATION_SELECTOR_EMOJI));
    Cluster {
        emoji: match selected {
            Some(selector) => selector == VARIATION_SELECTOR_EMOJI,
            None => matches!(
                first.emoji_status(),
                EmojiStatus::EmojiPresentation
                    | EmojiStatus::EmojiPresentationAndModifierBase
                    | EmojiStatus::EmojiPresentationAndEmojiComponent
                    | EmojiStatus::EmojiPresentationAndModifierAndEmojiComponent
            ),
        },
        chars: chars.filter(|c| !is_invisible(*c)).collect(),
    }
}

/// Characters that shapers hide, so no font needs a glyph for them.
fn is_invisible(c: char) -> bool {
    matches!(
        c,
        '\u{ad}' | '\u{34f}' | '\u{61c}' | '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2060}'..='\u{206f}'
            | '\u{fe00}'..='\u{fe0f}' | '\u{feff}' | '\u{e0000}'..='\u{e0fff}'
    )
}

fn visual_runs(text: &[u16], rtl: bool) -> Vec<(Range<usize>, bool)> {
    if !rtl && !sunglint_text_core::needs_bidi_utf16(text) {
        return vec![(0..text.len(), false)];
    }
    let base = if rtl { Level::rtl() } else { Level::ltr() };
    let info = BidiInfo::new(text, Some(base));
    // `sanitize` removed every character that could start another paragraph.
    let paragraph = &info.paragraphs[0];
    let (levels, runs) = info.visual_runs(paragraph, paragraph.range.clone());
    runs.into_iter().map(|run| (run.clone(), levels[run.start].is_rtl())).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const LATIN: Script = u32::from_be_bytes(*b"Latn");
    const HEBREW: Script = u32::from_be_bytes(*b"Hebr");
    const ARABIC: Script = u32::from_be_bytes(*b"Arab");
    const HAN: Script = u32::from_be_bytes(*b"Hani");
    const ALPHABET: [&str; 9] = ["a", "1", " ", "א", "中", "😀", "e\u{301}", "❤\u{fe0f}", "\u{200f}"];

    fn script(c: char) -> Script {
        match c {
            'a'..='z' => LATIN,
            'א'..='ת' => HEBREW,
            'س' => ARABIC,
            '中' => HAN,
            '\u{301}' => INHERITED,
            _ => COMMON,
        }
    }

    /// Font 0 is Latin and Hebrew, 1 is Chinese, 2 is emoji and 3 is Arabic.
    fn font(cluster: &Cluster) -> usize {
        assert!(!cluster.chars.is_empty(), "no font is asked for something invisible");
        match cluster.chars[0] {
            _ if cluster.emoji => 2,
            '中' => 1,
            'س' => 3,
            _ => 0,
        }
    }

    fn utf16(text: &str) -> Vec<u16> {
        text.encode_utf16().collect()
    }

    fn split(text: &str, rtl: bool) -> Vec<(String, bool, Script, usize)> {
        let text = utf16(text);
        itemize(&text, rtl, font, script)
            .into_iter()
            .map(|item| (String::from_utf16_lossy(&text[item.range]), item.rtl, item.script, item.font))
            .collect()
    }

    #[test]
    fn every_line_is_covered_once_with_whole_graphemes_and_no_needless_cut() {
        // Every line of up to five parts. The lone surrogate is written as a unit below.
        let parts: Vec<Vec<u16>> = ALPHABET.iter().map(|part| utf16(part)).chain([vec![0xd800]]).collect();
        let mut line = vec![0usize];
        let mut visited = 0;
        while line.len() <= 5 {
            let text: Vec<u16> = line.iter().flat_map(|&part| parts[part].iter().copied()).collect();
            for rtl in [false, true] {
                visited += 1;
                let items = itemize(&text, rtl, font, script);
                let mut covered: Vec<_> = items.iter().map(|item| item.range.clone()).collect();
                covered.sort_by_key(|range| range.start);
                assert_eq!(covered[0].start, 0);
                assert_eq!(covered.last().unwrap().end, text.len());
                assert!(covered.windows(2).all(|pair| pair[0].end == pair[1].start), "a gap or an overlap");
                assert!(covered.iter().all(|range| !range.is_empty()));
                for pair in items.windows(2) {
                    let (left, right) = (&pair[0], &pair[1]);
                    let joined = if left.rtl { right.range.end == left.range.start } else { left.range.end == right.range.start };
                    let same = left.rtl == right.rtl && left.font == right.font && left.script == right.script;
                    assert!(!(joined && same), "{items:?} could be one item");
                }
            }
            // The next line, counting in base `parts.len()`.
            let mut at = 0;
            loop {
                if at == line.len() {
                    line.push(0);
                    break;
                }
                line[at] += 1;
                if line[at] < parts.len() {
                    break;
                }
                line[at] = 0;
                at += 1;
            }
        }
        assert_eq!(visited, 2 * 111_110);
    }

    #[test]
    fn emoji_choose_their_font_and_neutral_characters_follow_their_neighbours() {
        assert_eq!(split("a1 中", false), [("a1 ".into(), false, LATIN, 0), ("中".into(), false, HAN, 1)]);
        assert_eq!(split("1a", false), [("1a".into(), false, LATIN, 0)]);
        assert_eq!(split("❤❤\u{fe0f}", false), [("❤".into(), false, COMMON, 0), ("❤\u{fe0f}".into(), false, COMMON, 2)]);
        assert_eq!(split("😀\u{fe0e}", false), [("😀\u{fe0e}".into(), false, COMMON, 0)]);
        assert_eq!(split("中\u{200b}a", false), [("中\u{200b}".into(), false, HAN, 1), ("a".into(), false, LATIN, 0)]);
    }

    #[test]
    fn items_are_in_visual_order() {
        assert_eq!(split("a אב", false), [("a ".into(), false, LATIN, 0), ("אב".into(), true, HEBREW, 0)]);
        // The digit counts as Hebrew text here, and still runs from left to right.
        assert_eq!(
            split("א1a", true),
            [("1".into(), false, HEBREW, 0), ("a".into(), false, LATIN, 0), ("א".into(), true, HEBREW, 0)]
        );
        // One run from right to left, in two fonts.
        assert_eq!(split("אא\u{5d0}س", false), [("س".into(), true, ARABIC, 3), ("אאא".into(), true, HEBREW, 0)]);
        assert_eq!(split("א中", true), [("中".into(), false, HAN, 1), ("א".into(), true, HEBREW, 0)]);
    }

    #[test]
    fn controls_lose_their_effect_but_keep_their_place() {
        // Otherwise the bidirectional algorithm would start a second paragraph and lose the rest.
        for unit in 0..=0xffffu16 {
            let text = sanitize(&[0x5d0, unit, 0x5d0]);
            let covered: usize = itemize(&text, true, |_| 0, script).iter().map(|item| item.range.len()).sum();
            assert_eq!(covered, 3, "U+{unit:04X}");
        }
        assert_eq!(sanitize(&[0, 9, 0x1c, 0x41, 0x85, 0x2029, 0xd800]), [0x200b, 0x20, 0x200b, 0x41, 0x20, 0x20, 0xd800]);
    }
}
