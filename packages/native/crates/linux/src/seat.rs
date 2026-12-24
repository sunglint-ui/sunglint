//! Connects each `wl_seat` to the input state machines and sends what they say to the UI.

use std::collections::HashMap;
use std::time::Instant;

use sunglint_host_common::app_events::{PointerState, WindowId};
use wayland_client::protocol::{
    wl_keyboard::{self, WlKeyboard},
    wl_pointer::{self, WlPointer},
    wl_seat::{self, WlSeat},
};
use wayland_client::{Connection, Dispatch, Proxy, QueueHandle, WEnum};

use crate::app::{AppHost, Globals, HostWindow, Target};
use crate::bridge;
use crate::clipboard;
use crate::cursor::{Cursor, CursorDevice};
use crate::events::Event as UiEvent;
use crate::frame::{Area, Edge, FramedPointer, Heard};
use crate::ime::{Edit, Field};
use crate::keyboard::Keyboard;
use crate::keymap::{Keymap, Modifiers, Stroke};
use crate::pointer::{Action, PointerInput, Source};
use crate::stream::{Merger, Stream};
use crate::text_input::TextInput;

/// Tags a seat's devices with its registry name.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) struct SeatId(pub u32);

struct PointerDevice {
    proxy: WlPointer,
    state: FramedPointer,
    cursor: Option<CursorDevice>,
    /// What it last entered.
    target: Option<Target>,
    /// Of that enter, which cursor requests must quote.
    serial: u32,
}

impl PointerDevice {
    fn release(self) {
        if let Some(cursor) = &self.cursor {
            cursor.destroy();
        }
        if self.proxy.version() >= 3 {
            self.proxy.release();
        }
    }
}

struct KeyboardDevice {
    proxy: WlKeyboard,
    state: Keyboard,
    keymap: Option<Keymap>,
}

impl KeyboardDevice {
    fn release(self) {
        if self.proxy.version() >= 3 {
            self.proxy.release();
        }
    }
}

struct Seat {
    id: SeatId,
    proxy: WlSeat,
    pointer: Option<PointerDevice>,
    keyboard: Option<KeyboardDevice>,
    text_input: Option<TextInput>,
    clipboard: bool,
}

#[derive(Default)]
pub(crate) struct Seats {
    seats: Vec<Seat>,
    merger: Merger,
}

impl Seats {
    pub fn add(&mut self, id: SeatId, proxy: WlSeat) {
        self.seats.push(Seat { id, proxy, pointer: None, keyboard: None, text_input: None, clipboard: false });
    }

    /// Gives each seat the devices that belong to other globals, which may be announced after it.
    pub fn equip(&mut self, globals: &Globals, queue: &QueueHandle<AppHost>) {
        for seat in &mut self.seats {
            if let Some(manager) = &globals.text_inputs {
                seat.text_input.get_or_insert_with(|| TextInput::new(manager.get_text_input(&seat.proxy, queue, seat.id)));
            }
            if let Some(manager) = globals.data_devices.as_ref().filter(|_| clipboard::attached())
                && !std::mem::replace(&mut seat.clipboard, true)
            {
                clipboard::add_device(seat.id, manager.get_data_device(&seat.proxy, queue, seat.id));
            }
        }
    }

    pub fn remove(&mut self, id: SeatId) {
        let Some(index) = self.seats.iter().position(|seat| seat.id == id) else { return };
        clipboard::remove_device(id);
        let mut seat = self.seats.remove(index);
        self.drop_pointer(&mut seat);
        if let Some(keyboard) = seat.keyboard {
            keyboard.release();
        }
        if seat.proxy.version() >= 5 {
            seat.proxy.release();
        }
    }

    fn get(&mut self, id: SeatId) -> Option<(&mut Seat, &mut Merger)> {
        let seat = self.seats.iter_mut().find(|seat| seat.id == id)?;
        Some((seat, &mut self.merger))
    }

    fn keyboard_focus(&self, id: SeatId) -> Option<WindowId> {
        self.seats.iter().find(|seat| seat.id == id)?.keyboard.as_ref()?.state.focus()
    }

    fn drop_pointer(&mut self, seat: &mut Seat) {
        if let Some(mut pointer) = seat.pointer.take() {
            let modifiers = seat.modifiers();
            for input in pointer.state.leave().inputs.into_iter().flatten() {
                send_pointer(&mut self.merger, input, modifiers);
            }
            pointer.release();
        }
    }

    pub fn forget(&mut self, window: WindowId) {
        for seat in &mut self.seats {
            if let Some(pointer) = &mut seat.pointer {
                pointer.state.forget(window);
            }
            if let Some(keyboard) = &mut seat.keyboard {
                keyboard.state.forget(window);
            }
            if let Some(input) = seat.text_input.as_mut().filter(|input| input.composer.window() == Some(window)) {
                input.composer.leave();
            }
        }
    }

    /// The compositor may leave the focus on a window that is no longer there.
    pub fn hide(&mut self, window: WindowId) {
        for seat in &mut self.seats {
            if let Some(keyboard) = &mut seat.keyboard {
                keyboard.state.hide(window);
            }
            if let Some(input) = seat.text_input.as_mut().filter(|input| input.composer.window() == Some(window)) {
                if let Some(edit) = input.composer.cancel() {
                    send_edit(&mut self.merger, window, edit);
                }
                input.focus(None);
            }
        }
    }

    pub fn text_input(&mut self, id: SeatId) -> Option<(&mut TextInput, &mut Merger)> {
        let (seat, merger) = self.get(id)?;
        Some((seat.text_input.as_mut()?, merger))
    }

    pub fn focus_field(&mut self, window: WindowId, field: Option<Field>) {
        for input in self.seats.iter_mut().filter_map(|seat| seat.text_input.as_mut()) {
            if input.composer.window() == Some(window) {
                input.focus(field);
            }
        }
    }

    /// `cursor` is the one the content wants.
    pub fn show_cursor(&mut self, connection: &Connection, window: WindowId, cursor: Cursor) {
        for pointer in self.seats.iter_mut().filter_map(|seat| seat.pointer.as_mut()) {
            if pointer.state.window() == Some(window)
                && let Some(device) = &mut pointer.cursor
            {
                let cursor = match pointer.state.area() {
                    Area::Content => cursor,
                    Area::Edge(edge) => resize_cursor(edge),
                    Area::Move | Area::Button(_) => Cursor::Default,
                };
                // Without a theme the last cursor stays, which is no reason to fail.
                let _ = device.show(connection, &pointer.proxy, pointer.serial, cursor, bridge::scale(window));
            }
        }
    }

    /// Sends every key repeat that is due. Returns when to look again.
    pub fn repeat_keys(&mut self, windows: &HashMap<WindowId, HostWindow>) -> Option<Instant> {
        let now = Instant::now();
        let mut next = None;
        for keyboard in self.seats.iter_mut().filter_map(|seat| seat.keyboard.as_mut()) {
            if let Some((window, key)) = keyboard.state.take_repeat(now)
                && let Some(keymap) = &mut keyboard.keymap
            {
                send_key(&mut self.merger, window, windows.get(&window), keymap, key, true);
            }
            next = [next, keyboard.state.deadline()].into_iter().flatten().min();
        }
        next
    }
}

impl Seat {
    fn modifiers(&self) -> Modifiers {
        self.keyboard.as_ref().and_then(|keyboard| keyboard.keymap.as_ref()).map(Keymap::modifiers).unwrap_or_default()
    }
}

fn resize_cursor(edge: Edge) -> Cursor {
    match edge {
        Edge(_, 0) => Cursor::EwResize,
        Edge(0, _) => Cursor::NsResize,
        Edge(x, y) if x == y => Cursor::NwseResize,
        Edge(..) => Cursor::NeswResize,
    }
}

fn send(merger: &mut Merger, window: WindowId, event: UiEvent) {
    merger.seal();
    bridge::input(window, event);
}

pub(crate) fn send_edit(merger: &mut Merger, window: WindowId, edit: Edit) {
    send(merger, window, UiEvent::Text(edit));
}

fn send_stream(merger: &mut Merger, window: WindowId, stream: Stream) {
    if let Some(queued) = merger.push(window, stream)
        && !bridge::input(window, UiEvent::Stream(queued))
    {
        // Nobody will read it, so nothing may join it.
        merger.seal();
    }
}

fn send_pointer(merger: &mut Merger, input: PointerInput, modifiers: Modifiers) {
    let PointerInput { window, position, buttons, action } = input;
    let Modifiers { shift, ctrl, alt, meta } = modifiers;
    let state = PointerState { buttons, shift, ctrl, alt, meta };
    let timestamp = bridge::now_ms();
    let (kind, button) = match action {
        Action::Move => return send_stream(merger, window, Stream::motion(position, timestamp, state)),
        Action::Scroll(scroll) => return send_stream(merger, window, Stream::scroll(position, timestamp, state, scroll)),
        Action::Button { button, pressed: true } => (c"pointerdown", button),
        Action::Button { button, pressed: false } => (c"pointerup", button),
        Action::Leave => (c"pointerleave", -1),
        Action::Cancel => (c"pointercancel", -1),
    };
    send(merger, window, UiEvent::Pointer { kind, position, button, timestamp, state });
}

fn send_key(merger: &mut Merger, window: WindowId, target: Option<&HostWindow>, keymap: &mut Keymap, key: u32, repeat: bool) {
    let Stroke { name, text } = keymap.press(key, repeat);
    let modifiers = keymap.modifiers();
    // Before the content and the editing commands below, as Windows and macOS do.
    if modifiers.ctrl && !modifiers.alt && !modifiers.meta
        && let Some(target) = target
        && let Some(selected) = keymap.shortcut(key).and_then(|key| target.shortcuts.select(key, modifiers.shift))
    {
        return send(merger, window, UiEvent::Desktop(selected));
    }
    let field = target.and_then(|target| target.editor);
    // Terminals need the plain combinations themselves, for example to interrupt a program.
    if let Some(field) = field
        && modifiers.ctrl && !modifiers.alt && modifiers.shift >= field.stream
    {
        let command = match name.as_deref() {
            Some("c" | "C") => Some(UiEvent::EditCommand(c"copy")),
            Some("x" | "X") if !field.stream => Some(UiEvent::EditCommand(c"cut")),
            Some("v" | "V") => {
                let Some(selection) = clipboard::selection() else { return };
                Some(UiEvent::Paste(selection))
            }
            _ => None,
        };
        if let Some(command) = command {
            return send(merger, window, command);
        }
    }
    if field.is_some_and(|field| !field.stream) && !modifiers.alt {
        let command = match (name.as_deref(), modifiers.ctrl) {
            (Some("Backspace"), true) => Some(c"deleteWordBackward"),
            (Some("Backspace"), false) => Some(c"deleteBackward"),
            (Some("Delete"), true) => Some(c"deleteWordForward"),
            (Some("Delete"), false) => Some(c"deleteForward"),
            _ => None,
        };
        if let Some(command) = command {
            return send(merger, window, UiEvent::EditCommand(command));
        }
    }
    if let Some(key) = name {
        send(merger, window, UiEvent::Key { key, pressed: true, modifiers, repeat });
    }
    if let Some(text) = text {
        send_edit(merger, window, Edit::Commit { composition: None, text });
    }
}

impl Globals {
    fn cursor_device(&self, pointer: &WlPointer, queue: &QueueHandle<AppHost>) -> Option<CursorDevice> {
        if let Some(manager) = &self.cursor_shapes {
            return Some(CursorDevice::Shape(manager.get_pointer(pointer, queue, ())));
        }
        Some(CursorDevice::from_theme(self.compositor.as_ref()?, self.shm.clone()?, queue))
    }
}

impl Dispatch<WlSeat, SeatId> for AppHost {
    fn event(host: &mut Self, proxy: &WlSeat, event: wl_seat::Event, &id: &SeatId, _: &Connection, queue: &QueueHandle<Self>) {
        let wl_seat::Event::Capabilities { capabilities: WEnum::Value(capabilities) } = event else { return };
        let Some(index) = host.seats.seats.iter().position(|seat| seat.id == id) else { return };
        let mut seat = host.seats.seats.remove(index);
        if !capabilities.contains(wl_seat::Capability::Pointer) {
            host.seats.drop_pointer(&mut seat);
        } else if seat.pointer.is_none() {
            let pointer = proxy.get_pointer(queue, id);
            let cursor = host.globals.cursor_device(&pointer, queue);
            seat.pointer = Some(PointerDevice { proxy: pointer, state: FramedPointer::default(), cursor, target: None, serial: 0 });
        }
        if !capabilities.contains(wl_seat::Capability::Keyboard) {
            if let Some(keyboard) = seat.keyboard.take() {
                keyboard.release();
            }
        } else if seat.keyboard.is_none() {
            let proxy = proxy.get_keyboard(queue, id);
            seat.keyboard = Some(KeyboardDevice { proxy, state: Keyboard::default(), keymap: None });
        }
        host.seats.seats.insert(index, seat);
    }
}

fn axis_index(axis: WEnum<wl_pointer::Axis>) -> Option<usize> {
    match axis {
        WEnum::Value(wl_pointer::Axis::HorizontalScroll) => Some(0),
        WEnum::Value(wl_pointer::Axis::VerticalScroll) => Some(1),
        _ => None,
    }
}

impl Dispatch<WlPointer, SeatId> for AppHost {
    fn event(host: &mut Self, proxy: &WlPointer, event: wl_pointer::Event, &id: &SeatId, connection: &Connection, _: &QueueHandle<Self>) {
        use wl_pointer::{AxisRelativeDirection, AxisSource, ButtonState, Event};
        let entered = match &event {
            Event::Enter { surface, .. } => host.target(surface),
            _ => None,
        };
        let Some((seat, merger)) = host.seats.get(id) else { return };
        let modifiers = seat.modifiers();
        let Some(pointer) = &mut seat.pointer else { return };
        let mut ends_frame = proxy.version() < 5;
        let before = (pointer.state.window(), pointer.state.area(), pointer.state.hovered());
        pointer.target = entered.or(pointer.target.filter(|target| before.0 == Some(target.window)));
        let window = pointer.target.and_then(|target| Some((target, host.windows.get(&target.window)?)));
        let mut heard = Heard::default();
        match event {
            Event::Enter { serial, surface_x, surface_y, .. } => {
                pointer.serial = serial;
                if let Some((target, window)) = window.filter(|_| entered.is_some()) {
                    let position = target.in_window([surface_x, surface_y]);
                    heard = window.with_layout(target, |layout| pointer.state.enter(target.window, position, layout));
                }
            }
            Event::Leave { .. } => heard = pointer.state.leave(),
            Event::Motion { surface_x, surface_y, .. } => {
                if let Some((target, window)) = window {
                    let position = target.in_window([surface_x, surface_y]);
                    heard = window.with_layout(target, |layout| pointer.state.motion(position, layout));
                }
            }
            Event::Button { serial, button, state: WEnum::Value(state), .. } => {
                clipboard::heard_input(id, serial);
                if let Some((target, window)) = window {
                    let pressed = state == ButtonState::Pressed;
                    heard = window.with_layout(target, |layout| {
                        pointer.state.button(button, pressed, serial, Instant::now(), layout)
                    });
                }
            }
            Event::Axis { axis, value, .. } => {
                if let Some(axis) = axis_index(axis) {
                    pointer.state.content.axis(axis, value);
                }
            }
            Event::AxisSource { axis_source: WEnum::Value(source) } => {
                pointer.state.content.axis_source(match source {
                    AxisSource::Wheel | AxisSource::WheelTilt => Source::Wheel,
                    AxisSource::Finger => Source::Finger,
                    _ => Source::Continuous,
                });
            }
            Event::AxisStop { axis, .. } => {
                if let Some(axis) = axis_index(axis) {
                    pointer.state.content.axis_stop(axis);
                }
            }
            Event::AxisDiscrete { axis, discrete } => {
                if let Some(axis) = axis_index(axis) {
                    pointer.state.content.axis_notches(axis, discrete.saturating_mul(120));
                }
            }
            Event::AxisValue120 { axis, value120 } => {
                if let Some(axis) = axis_index(axis) {
                    pointer.state.content.axis_notches(axis, value120);
                }
            }
            Event::AxisRelativeDirection { direction: WEnum::Value(AxisRelativeDirection::Inverted), .. } => {
                pointer.state.content.axis_inverted();
            }
            Event::Frame => {
                ends_frame = true;
            }
            _ => {}
        }
        for input in heard.inputs.into_iter().flatten().chain(ends_frame.then(|| pointer.state.content.frame()).flatten()) {
            send_pointer(merger, input, modifiers);
        }
        let after = (pointer.state.window(), pointer.state.area(), pointer.state.hovered());
        let seat = seat.proxy.clone();
        if (before.0, before.2) != (after.0, after.2) {
            for (window, hovered) in [(before.0, None), (after.0, after.2)] {
                if let Some(window) = window {
                    bridge::set_hovered(window, hovered);
                }
            }
        }
        // Every enter needs a cursor. Until then it shows whatever the last client left.
        if let Some(window) = after.0.filter(|_| entered.is_some() || before.1 != after.1) {
            let cursor = host.windows.get(&window).map(|window| window.cursor).unwrap_or_default();
            host.seats.show_cursor(connection, window, cursor);
        }
        if let (Some(window), Some(command)) = (after.0, heard.command) {
            host.command(window, &seat, command);
        }
    }
}

impl Dispatch<WlKeyboard, SeatId> for AppHost {
    fn event(host: &mut Self, _: &WlKeyboard, event: wl_keyboard::Event, &id: &SeatId, _: &Connection, _: &QueueHandle<Self>) {
        use wl_keyboard::{Event, KeyState, KeymapFormat};
        let entered = match &event {
            Event::Enter { surface, .. } => host.target(surface).map(|target| target.window),
            _ => None,
        };
        match (&event, host.seats.keyboard_focus(id)) {
            (Event::Enter { .. }, _) => {
                if let Some(window) = entered {
                    host.set_tray_focused(window, true);
                }
            }
            (Event::Leave { .. }, Some(window)) => host.set_tray_focused(window, false),
            _ => {}
        }
        let windows = &host.windows;
        let Some((Seat { keyboard: Some(keyboard), .. }, merger)) = host.seats.get(id) else { return };
        match event {
            Event::Keymap { format, fd, size } => {
                keyboard.state.stop_repeating();
                keyboard.keymap = match format {
                    WEnum::Value(KeymapFormat::XkbV1) => Keymap::from_fd(fd, size),
                    _ => None,
                };
            }
            Event::Enter { serial, .. } => {
                if let Some(window) = entered {
                    keyboard.state.enter(window);
                    clipboard::heard_input(id, serial);
                    clipboard::set_focused(true);
                }
            }
            Event::Leave { .. } => {
                keyboard.state.leave();
                clipboard::set_focused(false);
                if let Some(keymap) = &mut keyboard.keymap {
                    keymap.reset();
                }
            }
            Event::Modifiers { mods_depressed, mods_latched, mods_locked, group, .. } => {
                if let Some(keymap) = &mut keyboard.keymap {
                    keymap.update(mods_depressed, mods_latched, mods_locked, group);
                }
            }
            Event::RepeatInfo { rate, delay } => keyboard.state.set_rate(rate, delay),
            Event::Key { serial, key, state: WEnum::Value(state), .. } => {
                clipboard::heard_input(id, serial);
                let Some(keymap) = &mut keyboard.keymap else { return };
                if state == KeyState::Pressed {
                    if keyboard.state.focus().is_some_and(|id| windows.get(&id).is_none_or(|window| window.hidden)) {
                        return;
                    }
                    if let Some(window) = keyboard.state.press(key, keymap.repeats(key), Instant::now()) {
                        send_key(merger, window, windows.get(&window), keymap, key, false);
                    }
                } else if let Some(window) = keyboard.state.release(key)
                    && let Some(key) = keymap.name(key)
                {
                    send(merger, window, UiEvent::Key { key, pressed: false, modifiers: keymap.modifiers(), repeat: false });
                }
            }
            _ => {}
        }
    }
}
