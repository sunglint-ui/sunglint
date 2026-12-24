//! Finds fonts with fontconfig, so the user's own font settings apply.
//!
//! A [`FontList`] starts with the families the UI asked for and continues with every other font in
//! fontconfig's order. Coverage comes from fontconfig's cache, so a file is opened only to use it.

use std::cell::{OnceCell, RefCell};
use std::collections::HashMap;
use std::ffi::{CStr, CString, c_char, c_int};
use std::ptr::null_mut;
use std::rc::Rc;

use fontconfig_sys::constants::*;
use fontconfig_sys::*;
use sunglint_host_common::text_api::{FontSpec, FontStyle};
use sunglint_napi_common::node_api::Result;

use crate::itemize::Cluster;

// Missing from fontconfig-sys.
unsafe extern "C" {
    fn FcPatternGetWithBinding(
        pattern: *const FcPattern,
        object: *const c_char,
        id: c_int,
        value: *mut FcValue,
        binding: *mut c_int,
    ) -> FcResult;
    fn FcWeightFromOpenTypeDouble(weight: f64) -> f64;
}
const BINDING_WEAK: c_int = 0;
const FC_FONT_WRAPPER: &CStr = c"fontwrapper";

/// Owns one reference.
struct Pattern(*mut FcPattern);

impl Drop for Pattern {
    fn drop(&mut self) {
        unsafe { FcPatternDestroy(self.0) };
    }
}

impl Pattern {
    fn new() -> Result<Self> {
        let pattern = unsafe { FcPatternCreate() };
        if pattern.is_null() {
            return Err("Fontconfig is out of memory.".into());
        }
        Ok(Self(pattern))
    }

    fn add_string(&self, object: &CStr, value: &CStr) {
        unsafe { FcPatternAddString(self.0, object.as_ptr(), value.as_ptr().cast()) };
    }

    fn add_double(&self, object: &CStr, value: f64) {
        unsafe { FcPatternAddDouble(self.0, object.as_ptr(), value) };
    }

    fn string(&self, object: &CStr, index: c_int) -> Option<&CStr> {
        let mut value = null_mut();
        let found = unsafe { FcPatternGetString(self.0, object.as_ptr(), index, &mut value) };
        (found == FcResultMatch).then(|| unsafe { CStr::from_ptr(value.cast()) })
    }

    fn integer(&self, object: &CStr) -> Option<i32> {
        let mut value = 0;
        let found = unsafe { FcPatternGetInteger(self.0, object.as_ptr(), 0, &mut value) };
        (found == FcResultMatch).then_some(value)
    }

    fn boolean(&self, object: &CStr) -> bool {
        let mut value = 0;
        let found = unsafe { FcPatternGetBool(self.0, object.as_ptr(), 0, &mut value) };
        found == FcResultMatch && value != 0
    }

    fn matrix(&self) -> Option<[f64; 4]> {
        let mut value = null_mut();
        let found = unsafe { FcPatternGetMatrix(self.0, FC_MATRIX.as_ptr(), 0, &mut value) };
        let matrix = (found == FcResultMatch).then(|| unsafe { *value })?;
        Some([matrix.xx, matrix.xy, matrix.yx, matrix.yy]).filter(|matrix| *matrix != [1.0, 0.0, 0.0, 1.0])
    }

    fn covers(&self, c: char) -> bool {
        let mut set = null_mut();
        let found = unsafe { FcPatternGetCharSet(self.0, FC_CHARSET.as_ptr(), 0, &mut set) };
        found == FcResultMatch && unsafe { FcCharSetHasChar(set, u32::from(c)) } != 0
    }

    /// Fontconfig also lists Type 1, bitmap and compressed web fonts, which HarfBuzz cannot read.
    fn is_readable(&self) -> bool {
        let format = self.string(FC_FONTFORMAT, 0).map(CStr::to_bytes);
        // Older versions of fontconfig do not tell the wrapper.
        let wrapper = self.string(FC_FONT_WRAPPER, 0).map_or(&b"SFNT"[..], CStr::to_bytes);
        matches!(format, Some(b"TrueType" | b"CFF")) && wrapper == b"SFNT"
    }

    fn substitute(&self) {
        unsafe {
            FcConfigSubstitute(null_mut(), self.0, FcMatchPattern);
            FcDefaultSubstitute(self.0);
        }
    }

    /// How often the user's settings name `family` as a close match for the requested one.
    fn strong_matches(&self, family: &CStr) -> usize {
        (0..)
            .map_while(|index| {
                let mut value = std::mem::MaybeUninit::<FcValue>::uninit();
                let mut binding = 0;
                let found = unsafe {
                    FcPatternGetWithBinding(self.0, FC_FAMILY.as_ptr(), index, value.as_mut_ptr(), &mut binding)
                };
                (found == FcResultMatch).then_some((index, binding))
            })
            .filter(|&(index, binding)| {
                binding != BINDING_WEAK && self.string(FC_FAMILY, index).is_some_and(|name| same_family(name, family))
            })
            .count()
    }
}

fn same_family(a: &CStr, b: &CStr) -> bool {
    a.to_bytes().eq_ignore_ascii_case(b.to_bytes())
}

/// Everything needed to open a font. Two equal sources give the same glyphs.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub(crate) struct FaceSource {
    pub(crate) file: CString,
    /// The font in a collection, with FreeType's named instance in the high half.
    pub(crate) index: i32,
    /// Such as `wght=500,wdth=100`.
    pub(crate) variations: Option<CString>,
    /// Slants a family without an italic font. The bits of xx, xy, yx and yy.
    pub(crate) matrix: Option<[u64; 4]>,
    /// Thickens a family without a bold font.
    pub(crate) embolden: bool,
}

impl FaceSource {
    pub(crate) fn matrix(&self) -> Option<[f64; 4]> {
        self.matrix.map(|matrix| matrix.map(f64::from_bits))
    }
}

struct Candidate {
    pattern: Pattern,
    color: bool,
    source: OnceCell<Option<FaceSource>>,
}

impl Candidate {
    fn new(pattern: Pattern) -> Self {
        Self { color: pattern.boolean(FC_COLOR), pattern, source: OnceCell::new() }
    }

    fn covers(&self, chars: &[char]) -> bool {
        chars.iter().all(|&c| self.pattern.covers(c))
    }
}

pub(crate) struct FontList {
    request: Pattern,
    /// The families that were asked for and exist.
    named: Vec<Candidate>,
    rest: OnceCell<Vec<Candidate>>,
}

type Key = (Vec<Vec<u16>>, Vec<u16>, u32, u32, FontStyle, u64);

thread_local! {
    static LISTS: RefCell<HashMap<Key, Rc<FontList>>> = RefCell::new(HashMap::new());
}
const MAX_LISTS: usize = 64;

impl FontList {
    pub(crate) fn find(spec: &FontSpec) -> Result<Rc<Self>> {
        let key = (
            spec.families.clone(), spec.locale.clone(), spec.weight, spec.stretch, spec.style, spec.size.to_bits(),
        );
        if let Some(list) = LISTS.with_borrow(|lists| lists.get(&key).cloned()) {
            return Ok(list);
        }
        let list = Rc::new(Self::new(spec)?);
        LISTS.with_borrow_mut(|lists| {
            if lists.len() >= MAX_LISTS {
                lists.clear();
            }
            lists.insert(key, list.clone());
        });
        Ok(list)
    }

    fn new(spec: &FontSpec) -> Result<Self> {
        let request = describe(spec)?;
        let mut named: Vec<Candidate> = Vec::new();
        for family in spec.families.iter().filter_map(|name| family_name(name)) {
            request.add_string(FC_FAMILY, &family);
            let pattern = ask_for(spec, &family)?;
            if let Some(font) = best_match(&pattern)
                && let Some(found) = font.string(FC_FAMILY, 0)
                && (GENERIC.contains(&&*family) || has_family(&font, &family) || replaces(spec, &pattern, found)?)
            {
                named.push(Candidate::new(font));
            }
        }
        if named.is_empty() {
            let pattern = ask_for(spec, c"system-ui")?;
            named.push(Candidate::new(best_match(&pattern).ok_or("Fontconfig found no TrueType or OpenType fonts on this system.")?));
        }
        request.substitute();
        Ok(Self { request, named, rest: OnceCell::new() })
    }

    fn rest(&self) -> &[Candidate] {
        self.rest.get_or_init(|| {
            let mut result = 0;
            let set = unsafe { FcFontSort(null_mut(), self.request.0, 1, null_mut(), &mut result) };
            if set.is_null() {
                return Vec::new();
            }
            let fonts = unsafe {
                let set = &*set;
                std::slice::from_raw_parts(set.fonts, if set.fonts.is_null() { 0 } else { set.nfont as usize })
            };
            let candidates = fonts
                .iter()
                .map(|&font| {
                    unsafe { FcPatternReference(font) };
                    Pattern(font)
                })
                .filter(Pattern::is_readable)
                .map(Candidate::new)
                .collect();
            unsafe { FcFontSetDestroy(set) };
            candidates
        })
    }

    fn get(&self, index: usize) -> Option<&Candidate> {
        self.named.get(index).or_else(|| self.rest().get(index - self.named.len()))
    }

    /// The font for a cluster. Font 0 is the main one, and shows a box for what no font has.
    pub(crate) fn choose(&self, cluster: &Cluster) -> usize {
        let chars = &cluster.chars[..];
        // The usual case, without a look at the other fonts.
        if !cluster.emoji && !self.named[0].color && self.named[0].covers(chars) {
            return 0;
        }
        let all = || self.named.iter().chain(self.rest());
        let find = |color: Option<bool>, chars: &[char]| {
            all().position(|font| color.is_none_or(|color| font.color == color) && font.covers(chars))
        };
        // A mark that no font has must not take its letter away.
        [chars, &chars[..1]]
            .into_iter()
            .find_map(|chars| find(Some(cluster.emoji), chars).or_else(|| find(None, chars)))
            .unwrap_or(0)
    }

    pub(crate) fn source(&self, index: usize) -> Option<&FaceSource> {
        let font = self.get(index)?;
        font.source.get_or_init(|| self.prepare(font)).as_ref()
    }

    /// Applies the user's rules for this font, such as a slant for a missing italic.
    fn prepare(&self, font: &Candidate) -> Option<FaceSource> {
        let font = Pattern(unsafe { FcFontRenderPrepare(null_mut(), self.request.0, font.pattern.0) });
        if font.0.is_null() {
            return None;
        }
        Some(FaceSource {
            file: font.string(FC_FILE, 0)?.to_owned(),
            index: font.integer(FC_INDEX).unwrap_or(0),
            variations: font.string(FC_FONT_VARIATIONS, 0).map(CStr::to_owned),
            matrix: font.matrix().map(|matrix| matrix.map(f64::to_bits)),
            embolden: font.boolean(FC_EMBOLDEN),
        })
    }
}

fn best_match(pattern: &Pattern) -> Option<Pattern> {
    let mut result = 0;
    let font = unsafe { FcFontMatch(null_mut(), pattern.0, &mut result) };
    (!font.is_null()).then_some(Pattern(font)).filter(Pattern::is_readable)
}

fn has_family(font: &Pattern, family: &CStr) -> bool {
    (0..).map_while(|index| font.string(FC_FAMILY, index)).any(|name| same_family(name, family))
}

/// The parts of a request that every family shares.
fn describe(spec: &FontSpec) -> Result<Pattern> {
    let pattern = Pattern::new()?;
    // CSS widths from ultra-condensed to ultra-expanded.
    const WIDTHS: [f64; 9] = [50.0, 63.0, 75.0, 87.0, 100.0, 113.0, 125.0, 150.0, 200.0];
    pattern.add_double(FC_WIDTH, WIDTHS[(spec.stretch as usize - 1).min(8)]);
    pattern.add_double(FC_WEIGHT, unsafe { FcWeightFromOpenTypeDouble(f64::from(spec.weight)) });
    pattern.add_double(FC_SLANT, match spec.style {
        FontStyle::Normal => 0.0,
        FontStyle::Italic => 100.0,
        FontStyle::Oblique => 110.0,
    });
    // At 72 dots per inch, points and pixels agree, so optical sizes follow the CSS size.
    pattern.add_double(FC_DPI, 72.0);
    pattern.add_double(FC_PIXEL_SIZE, if spec.size > 0.0 { spec.size } else { 1.0 });
    // By default, fontconfig only offers the few weights that a variable font has names for.
    const DONT_CARE: FcBool = 2;
    unsafe { FcPatternAddBool(pattern.0, FC_VARIABLE.as_ptr(), DONT_CARE) };
    if let Ok(locale) = CString::new(String::from_utf16_lossy(&spec.locale))
        && !locale.is_empty()
    {
        pattern.add_string(FC_LANG, &locale);
    }
    Ok(pattern)
}

fn ask_for(spec: &FontSpec, family: &CStr) -> Result<Pattern> {
    let pattern = describe(spec)?;
    pattern.add_string(FC_FAMILY, family);
    pattern.substitute();
    Ok(pattern)
}

/// Whether `found` stands in for the family in `pattern`, as Liberation Sans does for Arial.
///
/// Settings can also bind the default fonts strongly, and those follow every family, even one that does
/// not exist. A real replacement is named once more than a generic family alone would name it.
fn replaces(spec: &FontSpec, pattern: &Pattern, found: &CStr) -> Result<bool> {
    let matches = pattern.strong_matches(found);
    for generic in GENERIC {
        if ask_for(spec, generic)?.strong_matches(found) >= matches {
            return Ok(false);
        }
    }
    Ok(true)
}

const GENERIC: [&CStr; 8] =
    [c"system-ui", c"sans-serif", c"serif", c"monospace", c"cursive", c"fantasy", c"emoji", c"math"];

/// The fontconfig name of a CSS family.
fn family_name(name: &[u16]) -> Option<CString> {
    let name = String::from_utf16_lossy(name);
    let lower = name.to_ascii_lowercase();
    CString::new(match lower.as_str() {
        "system-ui" | "ui-sans-serif" | "-apple-system" | "blinkmacsystemfont" => "system-ui",
        "ui-serif" => "serif",
        "ui-monospace" => "monospace",
        "sans-serif" | "serif" | "monospace" | "cursive" | "fantasy" | "emoji" | "math" => &lower,
        _ => &name,
    })
    .ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_missing_mark_or_presentation_does_not_change_the_font_of_the_letter() {
        const NOBODY_HAS: char = '\u{10fffd}';
        let families = vec!["sans-serif".encode_utf16().collect()];
        let spec = FontSpec {
            families, locale: Vec::new(), size: 16.0, weight: 400, stretch: 5, style: FontStyle::Normal, small_caps: false,
        };
        let fonts = FontList::find(&spec).unwrap();
        let choose = |chars: &[char], emoji| fonts.choose(&Cluster { chars: chars.to_vec(), emoji });
        for (c, emoji) in [('a', false), ('中', false), ('😀', true)] {
            let font = fonts.get(choose(&[c], emoji)).unwrap();
            assert!(font.covers(&[c]) && font.color == emoji, "{c}");
            assert_eq!(choose(&[c, NOBODY_HAS], emoji), choose(&[c], emoji), "{c}");
        }
        // No colour font has these, so asking for colours gives the usual one.
        assert_eq!(choose(&['中'], true), choose(&['中'], false));
    }
}
