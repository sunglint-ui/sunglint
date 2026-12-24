//! Shared platform-native text preparation, UAX #14/#29 line breaking,
//! single-pass shaping cache, and 2-hit probationary cache governance for Sunglint.
//!
//! `sunglint-macos` (CoreText), `sunglint-windows` (DirectWrite) and `sunglint-linux` (HarfBuzz)
//! implement [`PlatformShaper`] and share this exact layout and caching kernel.

pub mod atlas;
pub mod cache;
pub mod layout;
pub mod paragraph;
pub mod segment;

pub use atlas::{
    AtlasGlyphRegistry, AtlasGlyphSlot, EmitOutcome, EmitPreparedParams, META_FLOATS_PER_LINE,
    SUBPIXEL_PHASES, WORDS_PER_GLYPH, WordGlyphCache, emit_prepared_lines,
};
pub use cache::{CacheStats, ShapedRun, UnifiedTextCache};
pub use layout::{
    EditorBreak, LINE_FLAG_HYPHEN, LineBoxMetrics, PreparedText, WhiteSpaceMode, WrapOutput,
    WrappedLineRange, wrap_editor_text,
};
pub use paragraph::{
    DocRunSpan, FRAG_FLAG_ELLIPSIS, FRAG_FLAG_HYPHEN, FRAG_FLAG_NORMALIZED_SLICE, FRAG_FLAG_RTL,
    OverflowMode, PackedFragment, PackedLine, ParagraphEditReuse, ParagraphRunInput,
    ParagraphWrapOutput, PreparedParagraph, TextDirection, needs_bidi_utf16,
};

/// Single positioned glyph extracted from the platform shaper in the same pass as metrics.
#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PositionedGlyph {
    pub face: u32,
    pub glyph_id: u32,
    // Round only when choosing the device pixel and subpixel phase.
    pub x: f64,
    pub y: f64,
    pub utf16_index: u32,
}

/// Immutable shaping output, shared by measurement, line caches and draw encoders.
/// Device scale, paint and atlas coordinates belong to later stages.
pub type GlyphRun = std::sync::Arc<[PositionedGlyph]>;

/// Core typographic and optional ink metrics from a single shaped line/run.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct RunMetrics {
    pub width: f64,
    pub left: f64,
    pub right: f64,
    pub ascent: f64,
    pub descent: f64,
    pub font_ascent: f64,
    pub font_descent: f64,
}

/// Platform-specific shaper contract implemented by CoreText (`sunglint-macos`), DirectWrite
/// (`sunglint-windows`) and HarfBuzz (`sunglint-linux`).
pub trait PlatformShaper {
    type FontKey: Copy + Eq + std::hash::Hash;

    /// Base font ascent and descent (positive magnitudes from baseline).
    fn font_metrics(&self, font: Self::FontKey) -> (f64, f64);

    /// Single-pass shaping: creates at most one native line (`CTLine` / `IDWriteTextLayout`)
    /// and extracts advance, font extents, optional ink bounds, and optional positioned glyphs.
    fn shape_run(
        &self,
        font: Self::FontKey,
        utf16: &[u16],
        rtl: bool,
        kerning: bool,
        need_ink: bool,
        need_glyphs: bool,
    ) -> Result<ShapedRun, String>;

    /// Logical caret advances indexed by UTF-16 offset `0..=utf16.len()` from a single shaped line.
    fn caret_advances(&self, font: Self::FontKey, utf16: &[u16], rtl: bool) -> Result<Vec<f64>, String>;

    /// Returns `true` only when the platform font proves that every printable ASCII string
    /// (`0x20..=0x7E`, including common ASCII ligatures) renders in the primary font with
    /// vertical extents strictly within `font_metrics(font)` (`base_ascent`, `base_descent`).
    #[inline]
    fn ascii_fits_base_vertical(&self, _font: Self::FontKey) -> bool {
        false
    }
}
