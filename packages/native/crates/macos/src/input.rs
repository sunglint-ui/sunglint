use std::collections::VecDeque;
use std::ffi::CStr;
use std::ptr::{self, NonNull};
use std::sync::Arc;

use objc2::rc::Retained;
use objc2::runtime::{AnyObject, ProtocolObject, Sel};
use objc2::{AnyThread, ClassType, DefinedClass, MainThreadOnly};
use objc2_app_kit::{
    NSEvent, NSEventModifierFlags, NSPasteboard, NSPasteboardTypeString, NSTextInputContext,
};
use objc2_foundation::{
    NSAttributedString, NSNotFound, NSPoint, NSRange, NSRect, NSSize, NSString, NSUnionRect,
};

use crate::events::{Event, Pointer, TextTag, Wheel, WheelStream};
use crate::view::WindowView;

pub(crate) const NOT_FOUND: usize = NSNotFound as usize;
pub(crate) const MISSING_RANGE: NSRange = NSRange::new(NOT_FOUND, 0);
const MAX_REQUESTED_CHARACTERS: usize = 256;

#[derive(Clone)]
pub(crate) struct Snapshot {
    pub(crate) tag: TextTag,
    pub(crate) stream: bool,
    pub(crate) text: Arc<[u16]>,
    pub(crate) selection: NSRange,
    pub(crate) control_bounds: Option<NSRect>,
    pub(crate) selection_bounds: Option<NSRect>,
    pub(crate) character_bounds_start: usize,
    pub(crate) character_bounds: Vec<NSRect>,
}

impl Snapshot {
    fn bounds_at(&self, index: usize) -> Option<NSRect> {
        let offset = index.checked_sub(self.character_bounds_start)?;
        self.character_bounds.get(offset).copied()
    }
}

struct Mark {
    range: NSRange,
    original_text: Arc<[u16]>,
    original_selection: NSRange,
}

pub(crate) enum Action {
    Key(Retained<NSEvent>),
    Pointer {
        input: Retained<NSEvent>,
        pointer: Pointer,
        moves_caret: bool,
    },
    Wheel(Wheel, Option<WheelStream>),
    Command(&'static CStr),
    Shortcut(&'static str),
}

#[derive(Default)]
pub(crate) struct Input {
    snapshot: Option<Snapshot>,
    retired_id: u64,
    context: Option<Retained<NSTextInputContext>>,
    mark: Option<Mark>,
    discarding_mark: bool,
    awaiting_snapshot: bool,
    interpreting_key: bool,
    forward_interpreted_key: bool,
    draining: bool,
    actions: VecDeque<Action>,
    requested_bounds: Vec<NSRange>,
}

impl Input {
    fn tag(&self) -> TextTag {
        self.snapshot
            .as_ref()
            .map_or_else(TextTag::default, |snapshot| snapshot.tag)
    }

    fn tag_forwarded(&mut self) -> Option<TextTag> {
        let snapshot = self.snapshot.as_mut()?;
        snapshot.tag.revision += 1;
        self.awaiting_snapshot = true;
        self.requested_bounds.clear();
        Some(snapshot.tag)
    }

    fn mark_range(&self) -> Option<NSRange> {
        self.mark
            .as_ref()
            .filter(|mark| mark.range.length > 0)
            .map(|mark| mark.range)
    }

    fn waiting(&self) -> bool {
        self.awaiting_snapshot || self.interpreting_key
    }

    fn range_to_replace(&self, replacement: NSRange, snapshot: &Snapshot) -> NSRange {
        let range = if replacement.location == NOT_FOUND {
            self.mark_range().unwrap_or(snapshot.selection)
        } else {
            replacement
        };
        clamp_range(range, snapshot.text.len())
    }

    fn edit(&mut self, phase: &'static CStr, start: usize, inserted: Vec<u16>) -> Option<Event> {
        let tag = self.tag_forwarded()?;
        let snapshot = self.snapshot.as_mut()?;
        snapshot.character_bounds.clear();
        Some(Event::TextEdit {
            tag,
            phase,
            text: snapshot.text.clone(),
            selection: snapshot.selection,
            update_start: start,
            inserted,
        })
    }

    fn mark_text(
        &mut self,
        marked: Vec<u16>,
        selection: NSRange,
        replacement: NSRange,
    ) -> Option<Event> {
        if self.discarding_mark {
            return None;
        }
        let snapshot = self.snapshot.as_ref()?;
        if marked.is_empty() {
            return self.cancel_mark();
        }
        let range = self.range_to_replace(replacement, snapshot);
        let relative = clamp_range(selection, marked.len());
        let mark = self.mark.get_or_insert_with(|| Mark {
            range,
            original_text: snapshot.text.clone(),
            original_selection: snapshot.selection,
        });
        mark.range = NSRange::new(range.location, marked.len());
        let snapshot = self.snapshot.as_mut()?;
        snapshot.text = replace_text(&snapshot.text, range, &marked);
        snapshot.selection = NSRange::new(range.location + relative.location, relative.length);
        self.edit(c"marked", range.location, marked)
    }

    fn insert(&mut self, inserted: Vec<u16>, replacement: NSRange) -> Option<Event> {
        if self.discarding_mark {
            return None;
        }
        let range = self.range_to_replace(replacement, self.snapshot.as_ref()?);
        let snapshot = self.snapshot.as_mut()?;
        snapshot.text = replace_text(&snapshot.text, range, &inserted);
        snapshot.selection = NSRange::new(range.location + inserted.len(), 0);
        self.mark = None;
        self.edit(c"commit", range.location, inserted)
    }

    fn unmark(&mut self) -> Option<Event> {
        if self.discarding_mark {
            return None;
        }
        let start = self.mark_range()?.location;
        self.mark = None;
        self.edit(c"unmark", start, Vec::new())
    }

    fn cancel_mark(&mut self) -> Option<Event> {
        let mark = self.mark.take()?;
        let snapshot = self.snapshot.as_mut()?;
        snapshot.text = mark.original_text;
        snapshot.selection = mark.original_selection;
        self.edit(c"cancel", mark.range.location, Vec::new())
    }

    fn request_bounds(&mut self, mut range: NSRange) -> Option<Event> {
        let id = self.snapshot.as_ref()?.tag.id;
        if range.length == 0 {
            return None;
        }
        range.length = range.length.min(MAX_REQUESTED_CHARACTERS);
        if self.requested_bounds.iter().any(|previous| {
            previous.location <= range.location
                && previous.location + previous.length >= range.location + range.length
        }) {
            return None;
        }
        self.requested_bounds.push(range);
        Some(Event::TextBounds { id, range })
    }

    fn first_rect(&mut self, range: NSRange) -> Option<(NSRect, NSRange, Option<Event>)> {
        let snapshot = self.snapshot.as_ref()?;
        let range = if range.location == NOT_FOUND {
            snapshot.selection
        } else {
            range
        };
        let range = clamp_range(range, snapshot.text.len());
        let caret = range.length == 0;
        let at_end = range.location == snapshot.text.len();
        let index = if caret && at_end {
            range.location.saturating_sub(1)
        } else {
            range.location
        };
        if caret
            && range == snapshot.selection
            && let Some(bounds) = snapshot.selection_bounds
        {
            return Some((bounds, range, None));
        }
        if let Some(character) = snapshot.bounds_at(index) {
            let mut bounds = character;
            let mut described = NSRange::new(range.location, usize::from(!caret));
            if caret {
                if at_end {
                    bounds.origin.x = bounds.max().x;
                }
                bounds.size.width = 0.0;
            } else {
                for next in range.location + 1..range.location + range.length {
                    let Some(rect) = snapshot.bounds_at(next) else {
                        break;
                    };
                    if (rect.origin.y - character.origin.y).abs() > 0.5 {
                        break;
                    }
                    bounds = NSUnionRect(bounds, rect);
                    described.length += 1;
                }
            }
            return Some((bounds, described, None));
        }
        let missing = if caret {
            clamp_range(NSRange::new(index, 1), snapshot.text.len())
        } else {
            range
        };
        let fallback = snapshot
            .selection_bounds
            .or(snapshot.control_bounds)
            .unwrap_or_else(|| NSRect::new(NSPoint::ZERO, NSSize::new(1.0, 1.0)));
        let described = if snapshot.selection_bounds.is_some() {
            snapshot.selection
        } else {
            MISSING_RANGE
        };
        Some((fallback, described, self.request_bounds(missing)))
    }

    fn character_index(&mut self, local: NSPoint) -> (usize, Option<Event>) {
        let Some(snapshot) = self.snapshot.as_ref() else {
            return (NOT_FOUND, None);
        };
        let mut nearest = snapshot.selection.location;
        let mut distance = f64::MAX;
        for (index, rect) in snapshot.character_bounds.iter().enumerate() {
            let min = rect.min();
            let max = rect.max();
            let dx = local.x - local.x.clamp(min.x, max.x);
            let dy = local.y - local.y.clamp(min.y, max.y);
            let squared = dx * dx + dy * dy;
            if squared >= distance {
                continue;
            }
            distance = squared;
            nearest = snapshot.character_bounds_start + index;
            if squared == 0.0 {
                break;
            }
        }
        let length = snapshot.text.len();
        let missing = if snapshot.character_bounds.is_empty() {
            let location = snapshot.selection.location;
            let index = if location == length {
                location.saturating_sub(1)
            } else {
                location
            };
            self.request_bounds(clamp_range(NSRange::new(index, 1), length))
        } else {
            None
        };
        (nearest.min(length), missing)
    }
}

impl WindowView {
    fn send_edit(&self, event: Option<Event>) {
        if let Some(event) = event {
            self.emit(event);
        }
    }

    pub(crate) fn text_context(&self) -> Option<Retained<NSTextInputContext>> {
        self.ivars().input.borrow().context.clone()
    }

    pub(crate) fn invalidate_text_coordinates(&self) {
        if let Some(context) = self.text_context() {
            context.invalidateCharacterCoordinates();
        }
    }

    fn end_text_session(&self) {
        // AppKit can reenter NSTextInputClient while deactivating or discarding.
        let context = {
            let mut input = self.ivars().input.borrow_mut();
            input.retired_id = input.retired_id.max(input.tag().id);
            input.snapshot = None;
            input.mark = None;
            input.awaiting_snapshot = false;
            input.requested_bounds.clear();
            input.context.take()
        };
        if let Some(context) = context {
            context.discardMarkedText();
            context.deactivate();
        }
    }

    pub(crate) fn apply_text_snapshot(&self, snapshot: Option<Snapshot>) {
        let Some(snapshot) = snapshot else {
            self.end_text_session();
            self.drain_actions();
            return;
        };
        let new_session = {
            let input = self.ivars().input.borrow();
            let active = input.tag();
            if snapshot.tag.id <= input.retired_id
                || snapshot.tag.id < active.id
                || (snapshot.tag.id == active.id && snapshot.tag.revision < active.revision)
            {
                return;
            }
            snapshot.tag.id != active.id
        };
        if new_session {
            self.end_text_session();
        }
        let discard = {
            let mut input = self.ivars().input.borrow_mut();
            if input
                .snapshot
                .as_ref()
                .is_none_or(|previous| previous.text != snapshot.text)
            {
                input.requested_bounds.clear();
            }
            let length = snapshot.text.len();
            input.snapshot = Some(snapshot);
            input.awaiting_snapshot = false;
            if let Some(mark) = &mut input.mark {
                mark.range = clamp_range(mark.range, length);
                if mark.range.length == 0 {
                    input.mark = None;
                    true
                } else {
                    false
                }
            } else {
                false
            }
        };
        if new_session {
            let context = NSTextInputContext::initWithClient(
                NSTextInputContext::alloc(self.mtm()),
                ProtocolObject::from_ref(self),
            );
            self.ivars().input.borrow_mut().context = Some(context.clone());
            if self.window().is_some_and(|window| {
                window.isKeyWindow()
                    && window
                        .firstResponder()
                        .is_some_and(|responder| ptr::eq(&*responder, self.as_super().as_super()))
            }) {
                context.activate();
            }
        } else if discard {
            self.discard_conversion();
        }
        self.invalidate_text_coordinates();
        self.drain_actions();
    }

    pub(crate) fn reset_text_input(&self) {
        self.ivars().input.borrow_mut().actions.clear();
        self.cancel_marked_text();
        self.end_text_session();
    }

    pub(crate) fn ordered_action(&self, action: Action) {
        {
            let mut input = self.ivars().input.borrow_mut();
            if input.waiting() {
                input.actions.push_back(action);
                return;
            }
        }
        self.execute_action(action);
    }

    fn drain_actions(&self) {
        {
            let mut input = self.ivars().input.borrow_mut();
            if input.draining {
                return;
            }
            input.draining = true;
        }
        loop {
            let next = {
                let mut input = self.ivars().input.borrow_mut();
                if input.waiting() {
                    None
                } else {
                    input.actions.pop_front()
                }
            };
            let Some(next) = next else { break };
            self.execute_action(next);
        }
        self.ivars().input.borrow_mut().draining = false;
    }

    fn execute_action(&self, action: Action) {
        match action {
            Action::Key(event) => self.interpret_text_key(&event),
            Action::Pointer {
                input,
                mut pointer,
                moves_caret,
            } => {
                if moves_caret && pointer.kind == c"pointerdown"
                    && self.has_marked_text()
                    && self
                        .text_context()
                        .is_some_and(|context| context.handleEvent(&input))
                {
                    return;
                }
                if moves_caret {
                    pointer.tag = self.tag_forwarded_input();
                }
                if pointer.kind == c"pointermove" && pointer.tag.is_none() {
                    if crate::bridge::send_pointer_move(self.id(), pointer) {
                        crate::window::wake_display_link(self);
                    }
                } else {
                    self.emit(Event::Pointer(pointer));
                }
            }
            Action::Wheel(wheel, stream) => {
                if crate::bridge::send_wheel(self.id(), wheel, stream) {
                    crate::window::wake_display_link(self);
                }
            }
            Action::Command(command) => self.perform_command_now(command),
            Action::Shortcut(key) => self.forward_editing_shortcut(key),
        }
    }

    pub(crate) fn tag_forwarded_input(&self) -> Option<TextTag> {
        self.ivars().input.borrow_mut().tag_forwarded()
    }

    fn interpret_text_key(&self, event: &NSEvent) {
        let Some(context) = self.text_context() else {
            self.forward_key(event);
            return;
        };
        let flags = event.modifierFlags();
        if flags.contains(NSEventModifierFlags::Command)
            && !flags.intersects(NSEventModifierFlags::Control | NSEventModifierFlags::Option)
        {
            let key = event
                .charactersIgnoringModifiers()
                .map(|key| key.to_string().to_ascii_lowercase());
            let shifted = flags.contains(NSEventModifierFlags::Shift);
            let command = match (key.as_deref(), shifted) {
                (Some("z"), true) => Some(c"redo"),
                (Some("z"), false) => Some(c"undo"),
                (Some("c"), false) => Some(c"copy"),
                (Some("x"), false) => Some(c"cut"),
                (Some("v"), false) => Some(c"paste"),
                (Some("a"), false) => Some(c"selectAll"),
                _ => None,
            };
            if let Some(command) = command {
                self.menu_command(command);
                return;
            }
        }
        // The input context still owns keys while the IME is choosing a candidate.
        let stream_key = {
            let input = self.ivars().input.borrow();
            input.snapshot.as_ref().is_some_and(|snapshot| snapshot.stream)
                && input.mark_range().is_none()
                && ((flags.contains(NSEventModifierFlags::Control)
                    && !flags.contains(NSEventModifierFlags::Option))
                    || flags.contains(NSEventModifierFlags::Command)
                    || event.charactersIgnoringModifiers().is_some_and(|chars| {
                        chars.length() == 1
                            && matches!(chars.characterAtIndex(0), 0x00..=0x1f | 0x7f | 0xf700..=0xf747)
                    }))
        };
        if stream_key {
            self.forward_key(event);
            return;
        }
        let revision = {
            let mut input = self.ivars().input.borrow_mut();
            input.interpreting_key = true;
            input.forward_interpreted_key = false;
            input.tag().revision
        };
        let handled = context.handleEvent(event);
        let forward = {
            let mut input = self.ivars().input.borrow_mut();
            input.interpreting_key = false;
            input.tag().revision == revision && (!handled || input.forward_interpreted_key)
        };
        if forward {
            if self.has_marked_text()
                && event
                    .charactersIgnoringModifiers()
                    .is_some_and(|key| key.to_string() == "\u{1b}")
            {
                self.cancel_marked_text();
                self.discard_conversion();
            } else {
                self.forward_key(event);
            }
        }
        self.drain_actions();
    }

    pub(crate) fn has_text_session(&self) -> bool {
        self.ivars().input.borrow().snapshot.is_some()
    }

    pub(crate) fn menu_command(&self, command: &'static CStr) {
        if command == c"selectAll" {
            let interpreting = self.ivars().input.borrow().interpreting_key;
            if interpreting {
                self.ivars().input.borrow_mut().forward_interpreted_key = true;
            } else {
                self.ordered_action(Action::Shortcut("a"));
            }
        } else if command == c"copy" && !self.has_text_session() {
            self.forward_editing_shortcut("c");
        } else {
            self.perform_command(command);
        }
    }

    fn perform_command(&self, command: &'static CStr) {
        let interpreting = self.ivars().input.borrow().interpreting_key;
        if interpreting {
            self.perform_command_now(command);
        } else {
            self.ordered_action(Action::Command(command));
        }
    }

    fn perform_command_now(&self, command: &'static CStr) {
        if !self.has_text_session() {
            return;
        }
        let text = if command == c"paste" {
            let Some(text) =
                NSPasteboard::generalPasteboard().stringForType(unsafe { NSPasteboardTypeString })
            else {
                return;
            };
            Some(utf16(&text))
        } else {
            None
        };
        if let Some(tag) = self.tag_forwarded_input() {
            self.emit(Event::TextCommand { tag, command, text });
        }
    }

    pub(crate) fn text_command_selector(&self, selector: Sel) {
        let command = match selector.name().to_bytes() {
            b"deleteBackward:" | b"deleteBackwardByDecomposingPreviousCharacter:" => {
                c"deleteBackward"
            }
            b"deleteForward:" => c"deleteForward",
            b"deleteWordBackward:" => c"deleteWordBackward",
            b"deleteWordForward:" => c"deleteWordForward",
            b"insertNewline:" | b"insertLineBreak:" | b"insertNewlineIgnoringFieldEditor:" => {
                // Deliver Return as a key so the editor's onKeyDown sees its modifiers, as on
                // Windows and the web. The editor inserts the line break by default.
                let mut input = self.ivars().input.borrow_mut();
                if input.interpreting_key {
                    input.forward_interpreted_key = true;
                    return;
                }
                c"insertLineBreak"
            }
            b"copy:" => c"copy",
            b"cut:" => c"cut",
            b"paste:" => c"paste",
            b"undo:" => c"undo",
            b"redo:" => c"redo",
            b"selectAll:" => c"selectAll",
            b"cancelOperation:" if self.has_marked_text() => {
                self.cancel_marked_text();
                self.discard_conversion();
                return;
            }
            _ => {
                self.ivars().input.borrow_mut().forward_interpreted_key = true;
                return;
            }
        };
        self.menu_command(command);
    }

    pub(crate) fn selected_range(&self) -> NSRange {
        self.ivars()
            .input
            .borrow()
            .snapshot
            .as_ref()
            .map_or(MISSING_RANGE, |snapshot| snapshot.selection)
    }

    pub(crate) fn marked_range(&self) -> NSRange {
        self.ivars()
            .input
            .borrow()
            .mark_range()
            .unwrap_or(MISSING_RANGE)
    }

    pub(crate) fn has_marked_text(&self) -> bool {
        self.ivars().input.borrow().mark_range().is_some()
    }

    pub(crate) fn mark_text(&self, value: &AnyObject, selection: NSRange, replacement: NSRange) {
        if let Some(marked) = plain_text(value) {
            let event = self
                .ivars()
                .input
                .borrow_mut()
                .mark_text(marked, selection, replacement);
            self.send_edit(event);
        }
    }

    pub(crate) fn insert_text(&self, value: &AnyObject, replacement: NSRange) {
        if let Some(inserted) = plain_text(value) {
            let event = self
                .ivars()
                .input
                .borrow_mut()
                .insert(inserted, replacement);
            self.send_edit(event);
        }
    }

    pub(crate) fn unmark_text(&self) {
        let event = self.ivars().input.borrow_mut().unmark();
        self.send_edit(event);
    }

    fn cancel_marked_text(&self) {
        let event = self.ivars().input.borrow_mut().cancel_mark();
        self.send_edit(event);
    }

    fn discard_conversion(&self) {
        if let Some(context) = self.text_context() {
            self.ivars().input.borrow_mut().discarding_mark = true;
            context.discardMarkedText();
            self.ivars().input.borrow_mut().discarding_mark = false;
        }
    }

    pub(crate) fn attributed_substring(
        &self,
        range: NSRange,
    ) -> (Option<Retained<NSAttributedString>>, NSRange) {
        let text = {
            let input = self.ivars().input.borrow();
            let Some(snapshot) = input.snapshot.as_ref() else {
                return (None, MISSING_RANGE);
            };
            if range.location == NOT_FOUND || range.location > snapshot.text.len() {
                return (None, MISSING_RANGE);
            }
            snapshot.text.clone()
        };
        let range = clamp_range(range, text.len());
        let string = ns_utf16(&text);
        let range = if range.length != 0 {
            string.rangeOfComposedCharacterSequencesForRange(range)
        } else {
            range
        };
        let substring = string.substringWithRange(range);
        (
            Some(NSAttributedString::initWithString(
                NSAttributedString::alloc(),
                &substring,
            )),
            range,
        )
    }

    pub(crate) fn first_text_rect(&self, range: NSRange) -> (NSRect, NSRange) {
        let Some(window) = self.window() else {
            return (NSRect::ZERO, MISSING_RANGE);
        };
        let local = self.ivars().input.borrow_mut().first_rect(range);
        let Some((bounds, actual, event)) = local else {
            return (NSRect::ZERO, MISSING_RANGE);
        };
        self.send_edit(event);
        (
            window.convertRectToScreen(self.convertRect_toView(bounds, None)),
            actual,
        )
    }

    pub(crate) fn character_index_at(&self, point: NSPoint) -> usize {
        let Some(window) = self.window() else {
            return NOT_FOUND;
        };
        let local = self.convertPoint_fromView(window.convertPointFromScreen(point), None);
        let (index, event) = self.ivars().input.borrow_mut().character_index(local);
        self.send_edit(event);
        index
    }
}

fn clamp_range(range: NSRange, length: usize) -> NSRange {
    let start = range.location.min(length);
    NSRange::new(start, range.length.min(length - start))
}

fn replace_text(text: &[u16], range: NSRange, inserted: &[u16]) -> Arc<[u16]> {
    [
        &text[..range.location],
        inserted,
        &text[range.location + range.length..],
    ]
    .concat()
    .into()
}

fn plain_text(value: &AnyObject) -> Option<Vec<u16>> {
    if let Some(attributed) = value.downcast_ref::<NSAttributedString>() {
        Some(utf16(&attributed.string()))
    } else {
        value.downcast_ref::<NSString>().map(utf16)
    }
}

pub(crate) fn ns_utf16(text: &[u16]) -> Retained<NSString> {
    // NSString copies the code units. UTF-8 would change unmatched surrogates.
    unsafe {
        NSString::initWithCharacters_length(
            NSString::alloc(),
            NonNull::from(text).cast(),
            text.len(),
        )
    }
}

pub(crate) fn utf16(text: &NSString) -> Vec<u16> {
    let mut units = vec![0; text.length()];
    if !units.is_empty() {
        let range = NSRange::new(0, units.len());
        unsafe { text.getCharacters_range(NonNull::from(units.as_mut_slice()).cast(), range) };
    }
    units
}
