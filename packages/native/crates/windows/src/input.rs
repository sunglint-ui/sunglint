use std::cell::{Cell, RefCell};

use windows::Win32::Foundation::{HWND, LPARAM, POINT, RECT, WPARAM};
use windows::Win32::UI::Input::Ime::*;
use windows::Win32::UI::Input::KeyboardAndMouse::*;

use crate::app_events::WindowId;
use crate::bridge;
use crate::clipboard;
use crate::events::Event;

#[derive(Clone, Copy)]
pub(crate) struct Bounds {
    pub(crate) x: f64,
    pub(crate) y: f64,
    pub(crate) width: f64,
    pub(crate) height: f64,
}

#[derive(Default)]
pub(crate) struct TextInput {
    window: WindowId,
    context: Cell<HIMC>,
    owns_context: Cell<bool>,
    editor: Cell<f64>,
    stream: Cell<bool>,
    caret: Cell<Option<Bounds>>,
    composition: Cell<u32>,
    next_composition: Cell<u32>,
    high_surrogate: Cell<u16>,
    marked: RefCell<Vec<u16>>,
}

impl TextInput {
    pub(crate) fn new(window: WindowId) -> Self {
        let mut input = Self::default();
        input.window = window;
        input
    }

    fn text_event(
        &self,
        phase: &'static std::ffi::CStr,
        composition: u32,
        text: Vec<u16>,
        cursor: f64,
    ) {
        bridge::send(
            self.window,
            Event::Text {
                phase,
                composition,
                text,
                cursor,
            },
        );
    }

    pub(crate) fn initialize(&self, hwnd: HWND) {
        let original = unsafe { ImmAssociateContext(hwnd, HIMC::default()) };
        if original.0.is_null() {
            let handle = unsafe { ImmCreateContext() };
            self.owns_context.set(!handle.0.is_null());
            self.context.set(handle);
        } else {
            self.context.set(original);
        }
    }

    pub(crate) fn set_editor(
        &self, hwnd: HWND, scale: f64, editor: f64, caret: Option<Bounds>, stream: bool,
    ) {
        let previous = self.editor.get();
        if previous != editor {
            self.reset(hwnd);
            if (previous == 0.0) != (editor == 0.0) {
                let handle = if editor == 0.0 {
                    HIMC::default()
                } else {
                    self.context.get()
                };
                unsafe { ImmAssociateContext(hwnd, handle) };
            }
            self.editor.set(editor);
        }
        self.caret.set(caret);
        self.stream.set(stream);
        self.position_candidate(hwnd, scale);
    }

    pub(crate) fn reset(&self, hwnd: HWND) {
        self.end(hwnd, true);
        self.high_surrogate.set(0);
    }

    pub(crate) fn start(&self, hwnd: HWND, scale: f64) {
        if self.editor.get() == 0.0 || self.composition.get() != 0 {
            return;
        }
        let id = self.next_composition.get().wrapping_add(1).max(1);
        self.next_composition.set(id);
        self.composition.set(id);
        self.text_event(c"start", id, Vec::new(), 0.0);
        self.position_candidate(hwnd, scale);
    }

    pub(crate) fn end(&self, hwnd: HWND, cancel_native: bool) {
        let id = self.composition.replace(0);
        self.marked.borrow_mut().clear();
        if id == 0 {
            return;
        }
        self.text_event(c"cancel", id, Vec::new(), 0.0);
        if cancel_native && let Some(context) = InputContext::get(hwnd) {
            let _ = unsafe { ImmNotifyIME(context.handle, NI_COMPOSITIONSTR, CPS_CANCEL, 0) };
        }
    }

    pub(crate) fn update(&self, hwnd: HWND, scale: f64, flags: LPARAM) {
        if self.editor.get() == 0.0 {
            return;
        }
        let Some(context) = InputContext::get(hwnd) else {
            return;
        };
        let flags = flags.0 as u32;
        if flags & GCS_RESULTSTR.0 != 0
            && let Some(text) = composition_text(context.handle, GCS_RESULTSTR)
        {
            let id = self.composition.replace(0);
            self.marked.borrow_mut().clear();
            self.text_event(c"commit", id, text, 0.0);
        }
        if flags & (GCS_COMPSTR.0 | GCS_CURSORPOS.0) != 0 {
            self.start(hwnd, scale);
            if flags & GCS_COMPSTR.0 != 0
                && let Some(text) = composition_text(context.handle, GCS_COMPSTR)
            {
                self.marked.replace(text);
            }
            let offset =
                unsafe { ImmGetCompositionStringW(context.handle, GCS_CURSORPOS, None, 0) };
            let text = self.marked.borrow().clone();
            let cursor = if offset < 0 {
                text.len() as f64
            } else {
                f64::from(offset)
            };
            self.text_event(c"marked", self.composition.get(), text, cursor);
        } else if flags == 0 {
            self.end(hwnd, false);
        }
    }

    pub(crate) fn position_candidate(&self, hwnd: HWND, scale: f64) {
        let Some(bounds) = self.caret.get() else {
            return;
        };
        if self.editor.get() == 0.0 || self.composition.get() == 0 {
            return;
        }
        let Some(context) = InputContext::get(hwnd) else {
            return;
        };
        let pixels = |value: f64| (value * scale).round() as i32;
        let x = pixels(bounds.x);
        let y = pixels(bounds.y);
        let right = x.saturating_add(1).max(pixels(bounds.x + bounds.width));
        let bottom = y.saturating_add(1).max(pixels(bounds.y + bounds.height));
        let position = COMPOSITIONFORM {
            dwStyle: CFS_POINT,
            ptCurrentPos: POINT { x, y },
            ..Default::default()
        };
        let candidate = CANDIDATEFORM {
            dwIndex: 0,
            dwStyle: CFS_EXCLUDE,
            ptCurrentPos: POINT { x, y: bottom },
            rcArea: RECT {
                left: x,
                top: y,
                right,
                bottom,
            },
        };
        unsafe {
            let _ = ImmSetCompositionWindow(context.handle, &position);
            let _ = ImmSetCandidateWindow(context.handle, &candidate);
        }
    }

    pub(crate) fn character(&self, unit: u16) {
        if self.composition.get() != 0 || unit < 32 || unit == 127 {
            return;
        }
        if (0xd800..=0xdbff).contains(&unit) {
            self.high_surrogate.set(unit);
            return;
        }
        let high = self.high_surrogate.replace(0);
        if (0xdc00..=0xdfff).contains(&unit) {
            if high != 0 {
                self.text_event(c"commit", 0, vec![high, unit], 0.0);
            }
        } else {
            self.text_event(c"commit", 0, vec![unit], 0.0);
        }
    }

    pub(crate) fn key(&self, hwnd: HWND, code: WPARAM, flags: LPARAM) -> bool {
        let code = VIRTUAL_KEY(code.0 as u16);
        if code == VK_PROCESSKEY || code == VK_PACKET {
            return false;
        }
        if self.composition.get() != 0 {
            if code == VK_ESCAPE {
                self.end(hwnd, true);
            }
            return true;
        }
        let ctrl = held(VK_CONTROL);
        let alt = held(VK_MENU);
        let shift = held(VK_SHIFT);
        let editing = self.editor.get() != 0.0;
        let stream = self.stream.get();
        if editing && !stream && !alt && (code == VK_BACK || code == VK_DELETE) {
            let command = match (code == VK_BACK, ctrl) {
                (true, true) => c"deleteWordBackward",
                (true, false) => c"deleteBackward",
                (false, true) => c"deleteWordForward",
                (false, false) => c"deleteForward",
            };
            bridge::send(
                self.window,
                Event::EditCommand {
                    command,
                    text: Vec::new(),
                },
            );
            return true;
        }
        // Terminal Ctrl+C and Ctrl+V are key events. Use Ctrl+Shift+C/V for their clipboard actions.
        let clipboard_key = match code {
            VK_C | VK_V => !stream || shift,
            VK_X => !stream,
            _ => false,
        };
        if editing && ctrl && !alt && clipboard_key {
            if code == VK_V {
                if let Some(text) = clipboard::read(hwnd) {
                    bridge::send(
                        self.window,
                        Event::EditCommand {
                            command: c"paste",
                            text,
                        },
                    );
                }
            } else {
                let command = if code == VK_C { c"copy" } else { c"cut" };
                bridge::send(
                    self.window,
                    Event::EditCommand {
                        command,
                        text: Vec::new(),
                    },
                );
            }
            return true;
        }
        let scan = ((flags.0 >> 16) & 0xff) as u32;
        let Some(key) = key_name(code, scan, shift) else {
            return false;
        };
        bridge::send(
            self.window,
            Event::Key {
                key,
                shift,
                ctrl,
                alt,
                meta: held(VK_LWIN) || held(VK_RWIN),
                repeat: flags.0 & (1 << 30) != 0,
            },
        );
        true
    }
}

impl Drop for TextInput {
    fn drop(&mut self) {
        if self.owns_context.get() {
            let _ = unsafe { ImmDestroyContext(self.context.get()) };
        }
    }
}

struct InputContext {
    hwnd: HWND,
    handle: HIMC,
}

impl InputContext {
    fn get(hwnd: HWND) -> Option<Self> {
        let handle = unsafe { ImmGetContext(hwnd) };
        if handle.0.is_null() {
            None
        } else {
            Some(Self { hwnd, handle })
        }
    }
}

impl Drop for InputContext {
    fn drop(&mut self) {
        let _ = unsafe { ImmReleaseContext(self.hwnd, self.handle) };
    }
}

fn composition_text(handle: HIMC, kind: IME_COMPOSITION_STRING) -> Option<Vec<u16>> {
    let bytes = unsafe { ImmGetCompositionStringW(handle, kind, None, 0) };
    if bytes < 0 || bytes % 2 != 0 {
        return None;
    }
    let mut text = vec![0u16; bytes as usize / 2];
    if bytes > 0
        && unsafe {
            ImmGetCompositionStringW(handle, kind, Some(text.as_mut_ptr().cast()), bytes as u32)
        } != bytes
    {
        return None;
    }
    Some(text)
}

pub(crate) fn held(code: VIRTUAL_KEY) -> bool {
    (unsafe { GetKeyState(i32::from(code.0)) }) < 0
}

fn key_name(code: VIRTUAL_KEY, scan: u32, shift: bool) -> Option<String> {
    let name = match code {
        VK_RETURN => "Enter",
        VK_TAB => "Tab",
        VK_BACK => "Backspace",
        VK_DELETE => "Delete",
        VK_INSERT => "Insert",
        VK_ESCAPE => "Escape",
        VK_HOME => "Home",
        VK_END => "End",
        VK_PRIOR => "PageUp",
        VK_NEXT => "PageDown",
        VK_UP => "ArrowUp",
        VK_DOWN => "ArrowDown",
        VK_LEFT => "ArrowLeft",
        VK_RIGHT => "ArrowRight",
        VK_APPS => "ContextMenu",
        _ => {
            if (VK_F1.0..=VK_F24.0).contains(&code.0) {
                return Some(format!("F{}", code.0 - VK_F1.0 + 1));
            }
            // Letters keep their Latin name on every layout, so shortcuts such as Ctrl+Z still match.
            if let Ok(unit) = u8::try_from(code.0)
                && unit.is_ascii_uppercase()
            {
                let unit = if shift {
                    unit
                } else {
                    unit.to_ascii_lowercase()
                };
                return Some(char::from(unit).to_string());
            }
            return printable_key(code, scan, shift);
        }
    };
    Some(name.to_owned())
}

/// The character this key types with only Shift applied, such as "/" or "!".
fn printable_key(code: VIRTUAL_KEY, scan: u32, shift: bool) -> Option<String> {
    let mut state = [0u8; 256];
    if shift {
        state[usize::from(VK_SHIFT.0)] = 0x80;
    }
    let mut buffer = [0u16; 8];
    // Bit 2 keeps the keyboard's pending dead key, so the following WM_CHAR is unaffected.
    let length = unsafe { ToUnicode(u32::from(code.0), scan, Some(&state), &mut buffer, 1 << 2) };
    let length = usize::try_from(length).ok().filter(|length| *length > 0)?;
    let text = String::from_utf16(buffer.get(..length)?).ok()?;
    (!text.chars().any(char::is_control)).then_some(text)
}
