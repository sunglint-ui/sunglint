//! What a key means under the compositor's keymap, through libxkbcommon.

use std::ffi::OsString;
use std::os::fd::OwnedFd;

use xkbcommon::xkb::{self, Keysym, compose};

/// xkb key codes are Linux input event codes plus this.
const EVDEV_OFFSET: u32 = 8;

/// The letters of a US keyboard, by rows of consecutive Linux input event codes.
const US_LETTERS: [(u32, &str); 3] = [(16, "qwertyuiop"), (30, "asdfghjkl"), (44, "zxcvbnm")];

#[derive(Clone, Copy, Default, PartialEq, Eq, Debug)]
pub(crate) struct Modifiers {
    pub shift: bool,
    pub ctrl: bool,
    pub alt: bool,
    pub meta: bool,
}

#[derive(Default, PartialEq, Eq, Debug)]
pub(crate) struct Stroke {
    /// The DOM key name, if the key has one here.
    pub name: Option<String>,
    /// What the key types.
    pub text: Option<String>,
}

pub(crate) struct Keymap {
    keymap: xkb::Keymap,
    state: xkb::State,
    /// Has no modifiers but Shift, to name keys as shortcuts expect.
    shift: xkb::State,
    /// Dead keys and the Compose key, if the locale defines any sequences.
    compose: Option<compose::State>,
}

impl Keymap {
    pub fn from_fd(fd: OwnedFd, size: u32) -> Option<Self> {
        let context = xkb::Context::new(xkb::CONTEXT_NO_FLAGS);
        // The compositor keeps the file unchanged and at least this long.
        let keymap = unsafe {
            xkb::Keymap::new_from_fd(
                &context, fd, size as usize, xkb::KEYMAP_FORMAT_TEXT_V1, xkb::KEYMAP_COMPILE_NO_FLAGS,
            )
        };
        let locale = ["LC_ALL", "LC_CTYPE", "LANG"].iter()
            .filter_map(std::env::var_os)
            .find(|value| !value.is_empty())
            .unwrap_or_else(|| OsString::from("C"));
        let table = compose::Table::new_from_locale(&context, &locale, compose::COMPILE_NO_FLAGS).ok();
        Some(Self::new(keymap.ok()??, table.as_ref()))
    }

    fn new(keymap: xkb::Keymap, table: Option<&compose::Table>) -> Self {
        Self {
            state: xkb::State::new(&keymap),
            shift: xkb::State::new(&keymap),
            compose: table.map(|table| compose::State::new(table, compose::STATE_NO_FLAGS)),
            keymap,
        }
    }

    pub fn update(&mut self, depressed: u32, latched: u32, locked: u32, layout: u32) {
        self.state.update_mask(depressed, latched, locked, 0, 0, layout);
        let index = self.keymap.mod_get_index(xkb::MOD_NAME_SHIFT);
        let shift = if self.modifiers().shift && index < u32::BITS { 1 << index } else { 0 };
        self.shift.update_mask(shift, 0, 0, 0, 0, layout);
    }

    /// Forgets what is held. The layout arrives again with the next focus.
    pub fn reset(&mut self) {
        self.update(0, 0, 0, 0);
        if let Some(compose) = &mut self.compose {
            compose.reset();
        }
    }

    pub fn modifiers(&self) -> Modifiers {
        let active = |name: &str| self.state.mod_name_is_active(name, xkb::STATE_MODS_EFFECTIVE);
        Modifiers {
            shift: active(xkb::MOD_NAME_SHIFT),
            ctrl: active(xkb::MOD_NAME_CTRL),
            alt: active(xkb::MOD_NAME_ALT),
            meta: active(xkb::MOD_NAME_LOGO),
        }
    }

    pub fn repeats(&self, key: u32) -> bool {
        self.keymap.key_repeats((key + EVDEV_OFFSET).into())
    }

    pub fn press(&mut self, key: u32, repeat: bool) -> Stroke {
        let code = (key + EVDEV_OFFSET).into();
        let symbol = self.state.key_get_one_sym(code);
        let mut text = self.state.key_get_utf8(code);
        // A held key repeats what it types, not the sequence it finished.
        if !repeat && let Some(compose) = &mut self.compose
            && compose.feed(symbol) == compose::FeedResult::Accepted
        {
            match compose.status() {
                compose::Status::Nothing => {}
                compose::Status::Composing => return Stroke::default(),
                compose::Status::Composed => {
                    let text = compose.utf8();
                    compose.reset();
                    return Stroke { name: None, text };
                }
                compose::Status::Cancelled => {
                    compose.reset();
                    return Stroke::default();
                }
            }
        }
        let Modifiers { ctrl, alt, meta, .. } = self.modifiers();
        if ctrl || alt || meta || text.chars().any(char::is_control) {
            text.clear();
        }
        Stroke { name: self.name(key), text: Some(text).filter(|text| !text.is_empty()) }
    }

    pub fn name(&self, key: u32) -> Option<String> {
        let code = (key + EVDEV_OFFSET).into();
        let symbol = self.state.key_get_one_sym(code);
        if let Some(name) = special_name(symbol) {
            return Some(name);
        }
        // Num Lock decides what the keypad means. Elsewhere, only Shift counts.
        let keypad = (Keysym::KP_Space.raw()..=Keysym::KP_Equal.raw()).contains(&symbol.raw());
        let symbol = if keypad { symbol } else { self.shift.key_get_one_sym(code) };
        let character = symbol.key_char().filter(|character| !character.is_control())?;
        if character.is_alphabetic() && !character.is_ascii()
            && let Some(letter) = self.latin_letter(key)
        {
            let letter = if self.modifiers().shift { letter.to_ascii_uppercase() } else { letter };
            return Some(letter.to_string());
        }
        Some(character.to_string())
    }

    /// The letter or digit by which menus know this key, whatever Shift does to it.
    pub fn shortcut(&self, key: u32) -> Option<u8> {
        let code = (key + EVDEV_OFFSET).into();
        let symbols = |level| self.keymap.key_get_syms_by_level(code, self.state.key_get_layout(code), level);
        // French keyboards have the digits on Shift. The keypad has no shortcuts, as on Windows.
        let digit = [0, 1].into_iter().flat_map(symbols)
            .filter_map(|symbol| u8::try_from(symbol.raw()).ok())
            .find(u8::is_ascii_digit);
        digit.or_else(|| match self.name(key)?.as_bytes() {
            [letter] if letter.is_ascii_alphabetic() => Some(letter.to_ascii_lowercase()),
            _ => None,
        })
    }

    /// Shortcuts such as Ctrl+Z must also work on a Cyrillic layout. Looks for the letter in the
    /// user's other layouts, then on a US keyboard.
    fn latin_letter(&self, key: u32) -> Option<char> {
        let code = (key + EVDEV_OFFSET).into();
        let layouts = 0..self.keymap.num_layouts_for_key(code);
        layouts.flat_map(|layout| self.keymap.key_get_syms_by_level(code, layout, 0))
            .filter_map(|symbol| symbol.key_char())
            .find(char::is_ascii_alphabetic)
            .or_else(|| US_LETTERS.iter().find_map(|(first, row)| {
                row.chars().nth(key.checked_sub(*first)? as usize)
            }))
    }
}

fn special_name(symbol: Keysym) -> Option<String> {
    let name = match symbol {
        Keysym::Return | Keysym::KP_Enter => "Enter",
        Keysym::Tab | Keysym::KP_Tab | Keysym::ISO_Left_Tab => "Tab",
        Keysym::BackSpace => "Backspace",
        Keysym::Delete | Keysym::KP_Delete => "Delete",
        Keysym::Insert | Keysym::KP_Insert => "Insert",
        Keysym::Escape => "Escape",
        Keysym::Home | Keysym::KP_Home => "Home",
        Keysym::End | Keysym::KP_End => "End",
        Keysym::Page_Up | Keysym::KP_Page_Up => "PageUp",
        Keysym::Page_Down | Keysym::KP_Page_Down => "PageDown",
        Keysym::Up | Keysym::KP_Up => "ArrowUp",
        Keysym::Down | Keysym::KP_Down => "ArrowDown",
        Keysym::Left | Keysym::KP_Left => "ArrowLeft",
        Keysym::Right | Keysym::KP_Right => "ArrowRight",
        Keysym::Menu => "ContextMenu",
        _ => {
            let number = symbol.raw().checked_sub(Keysym::F1.raw()).filter(|number| *number < 24)?;
            return Some(format!("F{}", number + 1));
        }
    };
    Some(name.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    const Q: u32 = 16;
    const E: u32 = 18;
    const A: u32 = 30;
    const APOSTROPHE: u32 = 40;
    const SLASH: u32 = 53;
    const KEYPAD_7: u32 = 71;
    const F5: u32 = 63;

    fn keymap(layouts: &str, variants: &str) -> Keymap {
        let context = xkb::Context::new(xkb::CONTEXT_NO_FLAGS);
        let keymap = xkb::Keymap::new_from_names(
            &context, "evdev", "pc105", layouts, variants, None, xkb::KEYMAP_COMPILE_NO_FLAGS,
        ).expect("xkeyboard-config is installed");
        let sequences = "<dead_acute> <e> : \"é\" eacute";
        let table = compose::Table::new_from_buffer(
            &context, sequences, "C", compose::FORMAT_TEXT_V1, compose::COMPILE_NO_FLAGS,
        ).unwrap();
        Keymap::new(keymap, Some(&table))
    }

    fn hold(keymap: &mut Keymap, names: &[&str], layout: u32) {
        let mask = names.iter().map(|name| 1 << keymap.keymap.mod_get_index(*name)).sum();
        keymap.update(mask, 0, 0, layout);
    }

    fn stroke(name: &str, text: &str) -> Stroke {
        let some = |value: &str| Some(value.to_owned()).filter(|value| !value.is_empty());
        Stroke { name: some(name), text: some(text) }
    }

    #[test]
    fn shift_changes_the_name_and_command_modifiers_only_silence_the_text() {
        let mut keymap = keymap("us", "");
        assert_eq!(keymap.press(A, false), stroke("a", "a"));
        assert_eq!(keymap.press(SLASH, false), stroke("/", "/"));
        hold(&mut keymap, &[xkb::MOD_NAME_SHIFT], 0);
        assert_eq!(keymap.press(A, false), stroke("A", "A"));
        assert_eq!(keymap.press(SLASH, false), stroke("?", "?"));
        for modifier in [xkb::MOD_NAME_CTRL, xkb::MOD_NAME_ALT, xkb::MOD_NAME_LOGO] {
            hold(&mut keymap, &[modifier], 0);
            assert_eq!(keymap.press(A, false), stroke("a", ""), "{modifier}");
        }
        // Caps Lock types capitals, but Ctrl+Z stays Ctrl+z.
        hold(&mut keymap, &[xkb::MOD_NAME_CAPS], 0);
        assert_eq!(keymap.press(A, false), stroke("a", "A"));
    }

    #[test]
    fn letters_keep_a_latin_name_on_every_layout() {
        let mut both = keymap("fr,ru", ",");
        assert_eq!(both.press(Q, false), stroke("a", "a"));
        hold(&mut both, &[], 1);
        // The French layout puts A here, so that is where its user expects Ctrl+A.
        assert_eq!(both.press(Q, false), stroke("a", "й"));
        let mut russian = keymap("ru", "");
        assert_eq!(russian.press(Q, false), stroke("q", "й"));
        hold(&mut russian, &[xkb::MOD_NAME_SHIFT], 0);
        assert_eq!(russian.press(Q, false), stroke("Q", "Й"));
        // Not a letter on a US keyboard.
        assert_eq!(russian.name(APOSTROPHE).as_deref(), Some("Э"));
    }

    #[test]
    fn menus_know_a_key_by_its_letter_or_digit() {
        const ONE: u32 = 2;
        for (layout, first) in [("us", b'q'), ("fr", b'a'), ("ru", b'q')] {
            let mut keymap = keymap(layout, "");
            for held in [&[xkb::MOD_NAME_CTRL][..], &[xkb::MOD_NAME_CTRL, xkb::MOD_NAME_SHIFT]] {
                hold(&mut keymap, held, 0);
                assert_eq!([Q, ONE, F5, KEYPAD_7].map(|key| keymap.shortcut(key)), [Some(first), Some(b'1'), None, None], "{layout}");
            }
        }
    }

    #[test]
    fn dead_keys_type_the_finished_character_once() {
        let mut keymap = keymap("us", "intl");
        assert_eq!(keymap.press(APOSTROPHE, false), Stroke::default());
        assert_eq!(keymap.press(E, false), stroke("", "é"));
        assert_eq!(keymap.press(E, true), stroke("e", "e"));
        // An unknown sequence types nothing, and the next key is normal again.
        assert_eq!(keymap.press(APOSTROPHE, false), Stroke::default());
        assert_eq!(keymap.press(Q, false), Stroke::default());
        assert_eq!(keymap.press(Q, false), stroke("q", "q"));
        assert_eq!(keymap.press(APOSTROPHE, false), Stroke::default());
        keymap.reset();
        assert_eq!(keymap.press(E, false), stroke("e", "e"));
    }

    #[test]
    fn alt_gr_types_characters() {
        let mut keymap = keymap("de", "");
        hold(&mut keymap, &[xkb::MOD_NAME_ISO_LEVEL3_SHIFT], 0);
        assert_eq!(keymap.press(E, false).text.as_deref(), Some("€"));
    }

    #[test]
    fn num_lock_decides_what_the_keypad_means() {
        let mut keymap = keymap("us", "");
        assert_eq!(keymap.press(KEYPAD_7, false), stroke("Home", ""));
        hold(&mut keymap, &[xkb::MOD_NAME_NUM], 0);
        assert_eq!(keymap.press(KEYPAD_7, false), stroke("7", "7"));
        assert_eq!(keymap.press(F5, false), stroke("F5", ""));
    }

    #[test]
    fn modifier_keys_have_no_name_and_do_not_repeat() {
        let mut keymap = keymap("us", "");
        let shift = 42;
        assert_eq!(keymap.press(shift, false), Stroke::default());
        assert!(!keymap.repeats(shift) && keymap.repeats(A));
    }
}
