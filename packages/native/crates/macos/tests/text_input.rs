#![allow(dead_code)]

#[cfg(target_os = "macos")]
#[path = "../src/accessibility.rs"]
mod accessibility;
#[cfg(target_os = "macos")]
#[path = "../src/controls.rs"]
mod controls;
#[cfg(target_os = "macos")]
#[path = "../src/events.rs"]
mod events;
#[cfg(target_os = "macos")]
#[path = "../src/input.rs"]
mod input;
#[cfg(target_os = "macos")]
#[path = "../src/view.rs"]
mod view;

#[cfg(target_os = "macos")]
use sunglint_host_common::{
    accessibility as accessibility_model, app_events, desktop, drag_regions, frame_pacing,
    window_metrics,
};
#[cfg(target_os = "macos")]
use sunglint_napi_common::{js, node_api};

#[cfg(target_os = "macos")]
mod bridge {
    use crate::events::{Event, Pointer, Wheel, WheelStream};
    use std::cell::{Cell, RefCell};

    thread_local! { static EVENTS: RefCell<Vec<(u32, Event)>> = const { RefCell::new(Vec::new()) }; }
    thread_local! { static ACCEPTING: Cell<bool> = const { Cell::new(true) }; }
    thread_local! { static WHEEL_STREAMS: RefCell<Vec<Option<WheelStream>>> = const { RefCell::new(Vec::new()) }; }

    pub(crate) fn set_accepting(value: bool) {
        ACCEPTING.set(value);
    }

    pub(crate) fn send(id: u32, event: Event) -> bool {
        if !ACCEPTING.get() {
            return false;
        }
        EVENTS.with(|events| events.borrow_mut().push((id, event)));
        true
    }

    pub(crate) fn send_pointer_move(id: u32, pointer: Pointer) -> bool {
        send(id, Event::Pointer(pointer));
        false
    }

    pub(crate) fn send_wheel(id: u32, wheel: Wheel, stream: Option<WheelStream>) -> bool {
        WHEEL_STREAMS.with(|streams| streams.borrow_mut().push(stream));
        if wheel.delta != [0.0, 0.0] {
            send(id, Event::Wheel(wheel));
        }
        false
    }

    pub(crate) fn take_wheel_streams() -> Vec<Option<WheelStream>> {
        WHEEL_STREAMS.with(RefCell::take)
    }

    pub(crate) fn take() -> Vec<Event> {
        take_routed()
            .into_iter()
            .map(|(id, event)| {
                assert_eq!(id, 1);
                event
            })
            .collect()
    }

    pub(crate) fn take_routed() -> Vec<(u32, Event)> {
        EVENTS.with(|events| events.take())
    }

    pub(crate) fn take_resize(_id: u32, metrics: crate::window_metrics::Metrics) -> crate::window_metrics::Metrics {
        metrics
    }

    pub(crate) fn pending_resize(_id: u32) -> Option<crate::window_metrics::Metrics> {
        None
    }
}

#[cfg(target_os = "macos")]
mod window {
    use std::cell::Cell;
    use objc2_foundation::NSSize;

    thread_local! {
        static VIEW_SIZE: Cell<Option<NSSize>> = const { Cell::new(None) };
        static TITLE_BAR_DOUBLE_CLICKS: Cell<u32> = const { Cell::new(0) };
    }

    pub(crate) fn perform_title_bar_double_click(_: &objc2_app_kit::NSWindow) {
        TITLE_BAR_DOUBLE_CLICKS.set(TITLE_BAR_DOUBLE_CLICKS.get() + 1);
    }

    pub(crate) fn take_title_bar_double_clicks() -> u32 {
        TITLE_BAR_DOUBLE_CLICKS.take()
    }

    pub(crate) fn view_metrics_changed(view: &crate::view::WindowView) {
        VIEW_SIZE.set(Some(view.bounds().size));
    }

    pub(crate) fn wake_display_link(_: &crate::view::WindowView) {}

    pub(crate) fn take_view_size() -> Option<NSSize> {
        VIEW_SIZE.take()
    }
}

#[cfg(target_os = "macos")]
fn main() {
    objc2::rc::autoreleasepool(|_| run());
    println!("AppKit text input callback regression passed.");
}

#[cfg(not(target_os = "macos"))]
fn main() {}

#[cfg(target_os = "macos")]
fn run() {
    use objc2::rc::Retained;
    use objc2::runtime::{AnyObject, ProtocolObject};
    use objc2::{AnyThread, MainThreadMarker, MainThreadOnly, msg_send, sel};
    use objc2_app_kit::{
        NSApplication, NSBackingStoreType, NSEvent, NSEventModifierFlags, NSEventType,
        NSTextInputClient, NSWindow, NSWindowStyleMask,
    };
    use objc2_core_foundation::CGPoint;
    use objc2_core_graphics::{
        CGEvent, CGEventField, CGEventFlags, CGEventType, CGMomentumScrollPhase, CGMouseButton,
        CGScrollEventUnit, CGScrollPhase,
    };
    use objc2_foundation::{NSArray, NSAttributedString, NSPoint, NSRange, NSRect, NSSize, ns_string};

    use events::{Event, TextTag, Wheel, WheelStream};
    use input::{MISSING_RANGE, NOT_FOUND, Snapshot};
    use view::WindowView;

    let mtm = MainThreadMarker::new().expect("AppKit regression runs on the main thread");
    let _app = NSApplication::sharedApplication(mtm);
    let frame = NSRect::new(NSPoint::new(100.0, 100.0), NSSize::new(320.0, 180.0));
    let window = unsafe {
        let window = NSWindow::initWithContentRect_styleMask_backing_defer(
            NSWindow::alloc(mtm),
            frame,
            NSWindowStyleMask::Titled,
            NSBackingStoreType::Buffered,
            false,
        );
        window.setReleasedWhenClosed(false);
        window
    };
    // Keep the window hidden while testing AppKit's real screen conversion and protocol dispatch.
    let view = WindowView::new(1, frame, mtm);
    assert!(bridge::take().is_empty());
    bridge::set_accepting(false);
    let children: Retained<NSArray<AnyObject>> = unsafe { msg_send![&*view, accessibilityChildren] };
    assert_eq!(children.len(), 0);
    assert!(bridge::take().is_empty());
    bridge::set_accepting(true);
    let _: Retained<AnyObject> = unsafe { msg_send![&*view, accessibilityHitTest: NSPoint::ZERO] };
    let _: Retained<NSArray<AnyObject>> = unsafe { msg_send![&*view, accessibilityChildren] };
    let _: Option<Retained<AnyObject>> = unsafe { msg_send![&*view, accessibilityFocusedUIElement] };
    assert!(matches!(bridge::take().as_slice(), [Event::AccessibilityRequest]));

    window.setContentView(Some(&view));
    window::take_view_size();
    let resized = NSSize::new(384.0, 216.0);
    window.setContentSize(resized);
    assert_eq!(window::take_view_size(), Some(resized));
    window.setContentSize(frame.size);
    assert_eq!(window::take_view_size(), Some(frame.size));
    assert!(window.makeFirstResponder(Some(&view)));
    assert_single_mouse_move_source(&window, &view);
    let client: &ProtocolObject<dyn NSTextInputClient> = ProtocolObject::from_ref(&*view);

    let selection_bounds = NSRect::new(NSPoint::new(10.0, 12.0), NSSize::new(8.0, 20.0));
    let mut snapshot = Snapshot {
        tag: TextTag { id: 1, revision: 0 },
        stream: false,
        text: "A😀B".encode_utf16().collect::<Vec<_>>().into(),
        selection: NSRange::new(1, 2),
        control_bounds: None,
        selection_bounds: Some(selection_bounds),
        character_bounds_start: 0,
        character_bounds: Vec::new(),
    };
    view.apply_text_snapshot(Some(snapshot.clone()));

    let mut actual = MISSING_RANGE;
    let emoji = unsafe {
        client.attributedSubstringForProposedRange_actualRange(NSRange::new(2, 1), &mut actual)
    }
    .unwrap();
    assert_eq!(emoji.string().to_string(), "😀");
    assert_eq!(actual, NSRange::new(1, 2));
    unsafe { client.firstRectForCharacterRange_actualRange(snapshot.selection, &mut actual) };
    unsafe { client.firstRectForCharacterRange_actualRange(snapshot.selection, &mut actual) };
    let requests = bridge::take();
    assert!(
        matches!(requests.as_slice(), [Event::TextBounds { id: 1, range }] if *range == snapshot.selection)
    );

    snapshot.character_bounds_start = 1;
    snapshot.character_bounds = vec![
        selection_bounds,
        selection_bounds,
        NSRect::new(NSPoint::new(4.0, 34.0), NSSize::new(8.0, 20.0)),
    ];
    view.apply_text_snapshot(Some(snapshot.clone()));
    let rect =
        unsafe { client.firstRectForCharacterRange_actualRange(NSRange::new(1, 3), &mut actual) };
    assert_eq!(
        rect,
        window.convertRectToScreen(view.convertRect_toView(selection_bounds, None))
    );
    assert_eq!(actual, NSRange::new(1, 2));
    let glyph_center =
        window.convertPointToScreen(view.convertPoint_toView(NSPoint::new(14.0, 22.0), None));
    assert_eq!(client.characterIndexForPoint(glyph_center), 1);

    unsafe {
        client.setMarkedText_selectedRange_replacementRange(
            ns_string!("拼"),
            NSRange::new(1, 0),
            MISSING_RANGE,
        )
    };
    assert_edit(1, c"marked", "A拼B");
    view.apply_text_snapshot(Some(snapshot.clone()));
    assert_eq!(client.markedRange(), NSRange::new(1, 1));
    let marked =
        NSAttributedString::initWithString(NSAttributedString::alloc(), ns_string!("拼音"));
    unsafe {
        client.setMarkedText_selectedRange_replacementRange(
            &marked,
            NSRange::new(2, 0),
            MISSING_RANGE,
        )
    };
    unsafe { client.insertText_replacementRange(ns_string!("拼音🙂"), MISSING_RANGE) };
    assert_edit(3, c"commit", "A拼音🙂B");
    assert_eq!(client.selectedRange(), NSRange::new(5, 0));
    assert!(!client.hasMarkedText());

    snapshot.tag.revision = 3;
    snapshot.text = "A拼音🙂B".encode_utf16().collect::<Vec<_>>().into();
    snapshot.selection = client.selectedRange();
    snapshot.character_bounds.clear();
    view.apply_text_snapshot(Some(snapshot.clone()));
    unsafe {
        client.setMarkedText_selectedRange_replacementRange(
            ns_string!("待"),
            NSRange::new(1, 0),
            MISSING_RANGE,
        )
    };
    unsafe {
        client.setMarkedText_selectedRange_replacementRange(
            ns_string!(""),
            NSRange::new(0, 0),
            MISSING_RANGE,
        )
    };
    assert_edit(5, c"cancel", "A拼音🙂B");
    assert_eq!(client.selectedRange(), snapshot.selection);

    snapshot.tag.revision = 5;
    view.apply_text_snapshot(Some(snapshot.clone()));
    unsafe { client.doCommandBySelector(sel!(deleteBackward:)) };
    unsafe { client.doCommandBySelector(sel!(insertNewline:)) };
    assert_command(6, c"deleteBackward");
    view.apply_text_snapshot(Some(snapshot.clone()));
    assert!(bridge::take().is_empty());
    snapshot.tag.revision = 6;
    snapshot.text = "A拼音B".encode_utf16().collect::<Vec<_>>().into();
    snapshot.selection = NSRange::new(3, 0);
    view.apply_text_snapshot(Some(snapshot.clone()));
    assert_command(7, c"insertLineBreak");

    snapshot.tag.revision = 7;
    view.apply_text_snapshot(Some(snapshot.clone()));
    unsafe {
        client.setMarkedText_selectedRange_replacementRange(
            ns_string!("前"),
            NSRange::new(1, 0),
            MISSING_RANGE,
        )
    };
    client.unmarkText();
    assert_edit(9, c"unmark", "A拼音前B");

    // Return reaches the editor as a key with its modifiers, not as a text command.
    snapshot.tag.revision = 9;
    snapshot.text = "A拼音前B".encode_utf16().collect::<Vec<_>>().into();
    snapshot.selection = NSRange::new(4, 0);
    view.apply_text_snapshot(Some(snapshot.clone()));
    let carriage_return = ns_string!("\r");
    let shift_return = NSEvent::keyEventWithType_location_modifierFlags_timestamp_windowNumber_context_characters_charactersIgnoringModifiers_isARepeat_keyCode(
        NSEventType::KeyDown, NSPoint::ZERO, NSEventModifierFlags::Shift, 0.0,
        window.windowNumber(), None, carriage_return, carriage_return, false, 36,
    ).unwrap();
    view.keyDown(&shift_return);
    assert!(matches!(bridge::take().as_slice(), [Event::Key(key)] if
        key.key == "Enter" && key.shift && !key.repeat &&
        key.tag.is_some_and(|tag| tag.revision == 10)));

    snapshot.tag.revision = 10;
    view.apply_text_snapshot(Some(snapshot.clone()));
    let letter = ns_string!("k");
    let shortcut = NSEvent::keyEventWithType_location_modifierFlags_timestamp_windowNumber_context_characters_charactersIgnoringModifiers_isARepeat_keyCode(
        NSEventType::KeyDown, NSPoint::ZERO, NSEventModifierFlags::Command, 0.0,
        window.windowNumber(), None, letter, letter, false, 40,
    ).unwrap();
    view.keyDown(&shortcut);
    assert!(matches!(bridge::take().as_slice(), [Event::Key(key)] if
        key.key == "k" && key.meta && key.tag.is_some_and(|tag| tag.revision == 11)));

    view.reset_text_input();
    snapshot.tag.revision = 9;
    view.apply_text_snapshot(Some(snapshot));
    assert_eq!(client.selectedRange().location, NOT_FOUND);

    let left_arrow = ns_string!("\u{f702}");
    let key = NSEvent::keyEventWithType_location_modifierFlags_timestamp_windowNumber_context_characters_charactersIgnoringModifiers_isARepeat_keyCode(
        NSEventType::KeyDown, NSPoint::ZERO, NSEventModifierFlags::Shift, 0.0,
        window.windowNumber(), None, left_arrow, left_arrow, true, 123,
    ).unwrap();
    view.keyDown(&key);
    assert!(matches!(bridge::take().as_slice(), [Event::Key(key)] if
        key.key == "ArrowLeft" && key.shift && key.repeat && key.tag.is_none()));

    // A double click in a frameless window's drag region zooms the window instead of reaching the scene.
    window.setStyleMask(NSWindowStyleMask::Titled | NSWindowStyleMask::FullSizeContentView);
    let size = view.bounds().size;
    view.set_drag_regions(drag_regions::DragRegions::new(
        [size.width, size.height], window.backingScaleFactor(), vec![[80.0, 0.0, 240.0, 28.0]],
    ));
    let title_bar = view.convertPoint_toView(NSPoint::new(120.0, 10.0), None);
    let double_click = NSEvent::mouseEventWithType_location_modifierFlags_timestamp_windowNumber_context_eventNumber_clickCount_pressure(
        NSEventType::LeftMouseDown, title_bar, NSEventModifierFlags::empty(), 0.0,
        window.windowNumber(), None, 0, 2, 1.0,
    ).unwrap();
    view.mouseDown(&double_click);
    assert_eq!(window::take_title_bar_double_clicks(), 1);
    assert!(bridge::take().is_empty());
    // Outside the drag region the same double click is an ordinary scene press.
    let content = view.convertPoint_toView(NSPoint::new(20.0, 10.0), None);
    let double_click = NSEvent::mouseEventWithType_location_modifierFlags_timestamp_windowNumber_context_eventNumber_clickCount_pressure(
        NSEventType::LeftMouseDown, content, NSEventModifierFlags::empty(), 0.0,
        window.windowNumber(), None, 0, 2, 1.0,
    ).unwrap();
    view.mouseDown(&double_click);
    assert_eq!(window::take_title_bar_double_clicks(), 0);
    assert!(matches!(bridge::take().as_slice(), [Event::Pointer(pointer)] if pointer.kind == c"pointerdown"));
    view.set_drag_regions(drag_regions::DragRegions::default());
    window.setStyleMask(NSWindowStyleMask::Titled);

    let point = view.convertPoint_toView(NSPoint::new(14.0, 22.0), None);
    let modifiers = NSEventModifierFlags::Shift | NSEventModifierFlags::Control
        | NSEventModifierFlags::Option | NSEventModifierFlags::Command;
    let mouse = NSEvent::mouseEventWithType_location_modifierFlags_timestamp_windowNumber_context_eventNumber_clickCount_pressure(
        NSEventType::LeftMouseDown, point, modifiers, 0.0,
        window.windowNumber(), None, 0, 1, 1.0,
    ).unwrap();
    view.mouseDown(&mouse);
    assert!(
        matches!(bridge::take().as_slice(), [Event::Pointer(pointer)] if
        pointer.kind == c"pointerdown" && pointer.position == [14.0, 22.0] &&
        pointer.button == 0 && pointer.state.buttons & 1 == 1 &&
        pointer.state.shift && pointer.state.ctrl && pointer.state.alt && pointer.state.meta && pointer.tag.is_none())
    );
    for (kind, phase, button, held) in [
        (CGEventType::OtherMouseDown, c"pointerdown", 1, true),
        (CGEventType::OtherMouseDragged, c"pointermove", -1, true),
        (CGEventType::OtherMouseUp, c"pointerup", 1, false),
    ] {
        let event = CGEvent::new_mouse_event(
            None, kind, CGPoint::new(12.0, 20.0), CGMouseButton::Center,
        ).unwrap();
        let mouse = NSEvent::eventWithCGEvent(&event).unwrap();
        match kind {
            CGEventType::OtherMouseDown => view.otherMouseDown(&mouse),
            CGEventType::OtherMouseDragged => view.otherMouseDragged(&mouse),
            _ => view.otherMouseUp(&mouse),
        }
        assert!(matches!(bridge::take().as_slice(), [Event::Pointer(pointer)] if
            pointer.kind == phase && pointer.button == button && (pointer.state.buttons & 4 != 0) == held &&
            pointer.tag.is_none()));
    }

    let event = CGEvent::new_scroll_wheel_event2(None, CGScrollEventUnit::Pixel, 1, 15, 0, 0).unwrap();
    CGEvent::set_flags(Some(&event), CGEventFlags::MaskControl);
    view.scrollWheel(&NSEvent::eventWithCGEvent(&event).unwrap());
    assert!(matches!(bridge::take().as_slice(), [Event::Wheel(Wheel { delta: [0.0, y], state, .. })]
        if *y < 0.0 && state.ctrl && !state.shift));
    assert!(matches!(bridge::take_wheel_streams().as_slice(), [None]));

    for (scroll_phase, momentum_phase, delta) in [
        (CGScrollPhase::Changed.0, CGMomentumScrollPhase::None.0, 10),
        (CGScrollPhase::Ended.0, CGMomentumScrollPhase::None.0, 0),
        (0, CGMomentumScrollPhase::Continue.0, 5),
    ] {
        let event = CGEvent::new_scroll_wheel_event2(
            None, CGScrollEventUnit::Pixel, 1, delta, 0, 0,
        ).unwrap();
        CGEvent::set_integer_value_field(Some(&event), CGEventField::ScrollWheelEventScrollPhase, i64::from(scroll_phase));
        CGEvent::set_integer_value_field(Some(&event), CGEventField::ScrollWheelEventMomentumPhase, i64::from(momentum_phase));
        view.scrollWheel(&NSEvent::eventWithCGEvent(&event).unwrap());
    }
    assert!(matches!(bridge::take_wheel_streams().as_slice(), [
        Some(WheelStream::Direct), None, Some(WheelStream::Momentum),
    ]));
    assert_eq!(bridge::take().len(), 2);

    let second = WindowView::new(2, frame, mtm);
    second.keyDown(&key);
    view.keyDown(&key);
    assert!(matches!(
        bridge::take_routed().as_slice(),
        [(2, Event::Key(_)), (1, Event::Key(_))]
    ));

    let mut stream = Snapshot {
        tag: TextTag { id: 2, revision: 0 },
        stream: true,
        text: Vec::new().into(),
        selection: NSRange::new(0, 0),
        control_bounds: None,
        selection_bounds: Some(selection_bounds),
        character_bounds_start: 0,
        character_bounds: Vec::new(),
    };
    view.apply_text_snapshot(Some(stream.clone()));
    for (code, chars, unmodified, flags, expected) in [
        (8, ns_string!("\u{3}"), ns_string!("c"), NSEventModifierFlags::Control, "c"),
        (51, ns_string!("\u{7f}"), ns_string!("\u{7f}"), NSEventModifierFlags::Option, "Backspace"),
        (122, ns_string!("\u{f704}"), ns_string!("\u{f704}"), NSEventModifierFlags::empty(), "F1"),
    ] {
        let event = NSEvent::keyEventWithType_location_modifierFlags_timestamp_windowNumber_context_characters_charactersIgnoringModifiers_isARepeat_keyCode(
            NSEventType::KeyDown, NSPoint::ZERO, flags, 0.0,
            window.windowNumber(), None, chars, unmodified, false, code,
        ).unwrap();
        view.keyDown(&event);
        stream.tag.revision += 1;
        assert!(matches!(bridge::take().as_slice(), [Event::Key(key)] if
            key.key == expected && key.ctrl == flags.contains(NSEventModifierFlags::Control) &&
            key.alt == flags.contains(NSEventModifierFlags::Option) &&
            key.tag.is_some_and(|tag| tag.id == stream.tag.id && tag.revision == stream.tag.revision)));
        view.apply_text_snapshot(Some(stream.clone()));
    }
    let letter = ns_string!("a");
    let event = NSEvent::keyEventWithType_location_modifierFlags_timestamp_windowNumber_context_characters_charactersIgnoringModifiers_isARepeat_keyCode(
        NSEventType::KeyDown, NSPoint::ZERO, NSEventModifierFlags::empty(), 0.0,
        window.windowNumber(), None, letter, letter, false, 0,
    ).unwrap();
    view.keyDown(&event);
    assert_edit(4, c"commit", "a");
    window.close();

    // Regression: placing custom traffic lights resizes both container and titlebar, and restoring
    // after a window resize keeps the window's new width instead of the stale pre-resize width.
    let frameless_frame = NSRect::new(NSPoint::new(100.0, 100.0), NSSize::new(320.0, 200.0));
    let frameless = unsafe {
        let win = NSWindow::initWithContentRect_styleMask_backing_defer(
            NSWindow::alloc(mtm),
            frameless_frame,
            NSWindowStyleMask::Titled
                | NSWindowStyleMask::Closable
                | NSWindowStyleMask::Miniaturizable
                | NSWindowStyleMask::Resizable
                | NSWindowStyleMask::FullSizeContentView,
            NSBackingStoreType::Buffered,
            false,
        );
        win.setReleasedWhenClosed(false);
        win
    };
    let close = frameless.standardWindowButton(objc2_app_kit::NSWindowButton::CloseButton).unwrap();
    let minimize = frameless.standardWindowButton(objc2_app_kit::NSWindowButton::MiniaturizeButton).unwrap();
    let titlebar = unsafe { close.superview().unwrap() };
    let container = unsafe { titlebar.superview().unwrap() };
    let default_height = container.frame().size.height;
    let default_close_origin = close.frame().origin;
    let default_spacing = (minimize.frame().origin.x - default_close_origin.x).abs();
    let controls = controls::WindowControls::new();
    // Auto vertical centering keeps AppKit's native X and centers buttons within 2 * centerY.
    assert!(controls.set_position(&frameless, Some(controls::ControlsPosition::CenterY(22.0))));
    controls.place(&frameless);
    assert!((controls.band() - 44.0).abs() < 0.5);
    assert!((container.frame().size.height - 44.0).abs() < 0.5);
    assert!((titlebar.frame().size.height - 44.0).abs() < 0.5);
    assert!((close.frame().origin.x - default_close_origin.x).abs() < 0.5);
    assert!(((minimize.frame().origin.x - close.frame().origin.x).abs() - default_spacing).abs() < 0.5);

    // Explicit origin override moves both X and Y.
    assert!(controls.set_position(&frameless, Some(controls::ControlsPosition::Origin([14.0, 16.0]))));
    controls.place(&frameless);
    let expected_band = close.frame().size.height + 32.0;
    assert!((controls.band() - expected_band).abs() < 0.5);
    assert!((container.frame().size.height - expected_band).abs() < 0.5);
    assert!((titlebar.frame().size.height - expected_band).abs() < 0.5);
    assert!(((minimize.frame().origin.x - close.frame().origin.x).abs() - default_spacing).abs() < 0.5);

    // Resize the window while custom controls are active, then restore to system defaults.
    frameless.setFrame_display(
        NSRect::new(NSPoint::new(100.0, 100.0), NSSize::new(520.0, 240.0)),
        false,
    );
    controls.place(&frameless);
    let resized_width = container.frame().size.width;
    assert!((resized_width - 520.0).abs() < 1.0);
    assert!(controls.set_position(&frameless, None));
    assert_eq!(controls.band(), 0.0);
    assert!((container.frame().size.width - resized_width).abs() < 0.5);
    assert!((titlebar.frame().size.width - resized_width).abs() < 0.5);
    assert!((container.frame().size.height - default_height).abs() < 0.5);
    assert!((close.frame().origin.x - default_close_origin.x).abs() < 0.5);
    frameless.close();
}

/// One OS mouse move must reach the bridge once. AppKit delivers `mouseMoved:` both through
/// `acceptsMouseMovedEvents` and through every `MouseMoved` tracking area, and a hidden window
/// only exercises the first path, so the sources are counted as well.
#[cfg(target_os = "macos")]
fn assert_single_mouse_move_source(window: &objc2_app_kit::NSWindow, view: &view::WindowView) {
    use events::Event;
    use objc2_app_kit::{NSEvent, NSEventModifierFlags, NSEventType, NSTrackingAreaOptions};
    use objc2_foundation::NSPoint;

    for _ in 0..2 {
        // AppKit calls this again on every geometry change; areas must not accumulate.
        view.updateTrackingAreas();
        let areas = view.trackingAreas();
        let options: Vec<_> = (0..areas.len()).map(|index| areas.objectAtIndex(index).options()).collect();
        let tracked = options.iter().filter(|options| options.contains(NSTrackingAreaOptions::MouseMoved)).count();
        assert_eq!(usize::from(window.acceptsMouseMovedEvents()) + tracked, 1);
        // The window path is the one that also covers windows that are not key.
        assert!(window.acceptsMouseMovedEvents());
        // Enter, leave and cursor updates still come from the tracking area.
        assert!(options.iter().any(|options| options.contains(
            NSTrackingAreaOptions::MouseEnteredAndExited | NSTrackingAreaOptions::CursorUpdate
        )));
    }

    bridge::take();
    let moved = NSEvent::mouseEventWithType_location_modifierFlags_timestamp_windowNumber_context_eventNumber_clickCount_pressure(
        NSEventType::MouseMoved, NSPoint::new(20.0, 30.0), NSEventModifierFlags::empty(), 1.0,
        window.windowNumber(), None, 1, 0, 0.0,
    ).unwrap();
    window.sendEvent(&moved);
    assert!(matches!(bridge::take().as_slice(), [Event::Pointer(pointer)] if pointer.kind == c"pointermove"));
}

#[cfg(target_os = "macos")]
fn assert_edit(revision: u64, phase: &std::ffi::CStr, text: &str) {
    let events = bridge::take();
    let Some(events::Event::TextEdit {
        tag,
        phase: actual_phase,
        text: actual_text,
        ..
    }) = events.last()
    else {
        panic!("Expected a text edit");
    };
    assert_eq!(tag.revision, revision);
    assert_eq!(*actual_phase, phase);
    assert_eq!(&**actual_text, text.encode_utf16().collect::<Vec<_>>());
}

#[cfg(target_os = "macos")]
fn assert_command(revision: u64, command: &std::ffi::CStr) {
    let events = bridge::take();
    let [
        events::Event::TextCommand {
            tag,
            command: actual,
            ..
        },
    ] = events.as_slice()
    else {
        panic!("Expected one text command");
    };
    assert_eq!(tag.revision, revision);
    assert_eq!(*actual, command);
}
