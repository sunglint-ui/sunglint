use std::cell::{Cell, RefCell};
use std::ffi::CStr;

use objc2::rc::Retained;
use objc2::runtime::{AnyObject, NSObjectProtocol, ProtocolObject, Sel};
use objc2::{
    AnyThread, DefinedClass, MainThreadMarker, MainThreadOnly, Message, define_class, msg_send, sel,
};
use objc2_app_kit::{
    NSAccessibilityGroupRole, NSCursor, NSDeleteFunctionKey as DELETE_FUNCTION_KEY,
    NSDownArrowFunctionKey as DOWN_ARROW_FUNCTION_KEY, NSDragOperation, NSDraggingDestination,
    NSDraggingInfo, NSEndFunctionKey as END_FUNCTION_KEY,
    NSEvent, NSEventModifierFlags, NSEventPhase, NSEventSubtype, NSEventType, NSF1FunctionKey as FIRST_FUNCTION_KEY,
    NSF35FunctionKey as LAST_FUNCTION_KEY, NSHomeFunctionKey as HOME_FUNCTION_KEY,
    NSInsertFunctionKey as INSERT_FUNCTION_KEY,
    NSLeftArrowFunctionKey as LEFT_ARROW_FUNCTION_KEY, NSMenuItem,
    NSPageDownFunctionKey as PAGE_DOWN_FUNCTION_KEY, NSPageUpFunctionKey as PAGE_UP_FUNCTION_KEY,
    NSPasteboardTypeFileURL, NSRightArrowFunctionKey as RIGHT_ARROW_FUNCTION_KEY, NSTextInputClient,
    NSTextInputContext, NSTrackingArea, NSTrackingAreaOptions,
    NSUpArrowFunctionKey as UP_ARROW_FUNCTION_KEY, NSView, NSWindowStyleMask,
};
use objc2_foundation::{
    NSArray, NSAttributedString, NSAttributedStringKey, NSPoint, NSRange, NSRangePointer, NSRect,
    NSSize, NSString, NSURL,
};
use objc2_quartz_core::{CALayer, CAMetalLayer};

use crate::accessibility::{Accessibility, Element};
use crate::accessibility_model::Node;
use crate::app_events::{PointerState, WindowId};
use crate::bridge;
use crate::drag_regions::DragRegions;
use crate::events::{Event, Key, Pointer, Wheel, WheelStream};
use crate::input::{Action, Input, MISSING_RANGE};

fn pointer_state(event: &NSEvent) -> PointerState {
    let flags = event.modifierFlags();
    PointerState {
        buttons: NSEvent::pressedMouseButtons() as u32,
        shift: flags.contains(NSEventModifierFlags::Shift),
        ctrl: flags.contains(NSEventModifierFlags::Control),
        alt: flags.contains(NSEventModifierFlags::Option),
        meta: flags.contains(NSEventModifierFlags::Command),
    }
}

pub(crate) struct ViewIvars {
    id: WindowId,
    layer: Retained<CAMetalLayer>,
    tracking: RefCell<Option<Retained<NSTrackingArea>>>,
    cursor: RefCell<Option<Retained<NSCursor>>>,
    pub(crate) input: RefCell<Input>,
    accessibility: RefCell<Accessibility>,
    accessibility_requested: Cell<bool>,
    drag_regions: RefCell<DragRegions>,
}

define_class!(
    // AppKit owns the view on the main thread. All delegate methods use the
    // NSView or NSTextInputClient selector signatures.
    #[unsafe(super(NSView))]
    #[thread_kind = MainThreadOnly]
    #[name = "SunglintWindowView"]
    #[ivars = ViewIvars]
    pub(crate) struct WindowView;

    unsafe impl NSObjectProtocol for WindowView {}

    impl WindowView {
        #[unsafe(method(isFlipped))]
        fn is_flipped(&self) -> bool { true }

        #[unsafe(method(isAccessibilityElement))]
        fn is_accessibility_element(&self) -> bool { true }

        #[unsafe(method_id(accessibilityRole))]
        fn accessibility_role(&self) -> Retained<NSString> { unsafe { NSAccessibilityGroupRole }.into() }

        #[unsafe(method_id(accessibilityChildren))]
        fn accessibility_children(&self) -> Retained<NSArray<Element>> {
            self.request_accessibility();
            self.ivars().accessibility.borrow().children()
        }

        #[unsafe(method_id(accessibilityFocusedUIElement))]
        fn accessibility_focused(&self) -> Option<Retained<Element>> {
            self.request_accessibility();
            self.ivars().accessibility.borrow().focused()
        }

        #[unsafe(method_id(accessibilityHitTest:))]
        fn accessibility_hit_test(&self, point: NSPoint) -> Retained<AnyObject> {
            self.request_accessibility();
            self.ivars().accessibility.borrow().hit_test(point)
                .map(Into::into).unwrap_or_else(|| self.retain().into())
        }

        #[unsafe(method(acceptsFirstResponder))]
        fn accepts_first_responder(&self) -> bool { true }

        #[unsafe(method(acceptsFirstMouse:))]
        fn accepts_first_mouse(&self, _: Option<&NSEvent>) -> bool { true }

        #[unsafe(method_id(makeBackingLayer))]
        fn make_backing_layer(&self) -> Retained<CALayer> {
            self.ivars().layer.clone().into_super()
        }

        #[unsafe(method(setFrameSize:))]
        fn set_frame_size(&self, size: NSSize) {
            let previous = self.bounds().size;
            let _: () = unsafe { msg_send![super(self), setFrameSize: size] };
            if self.bounds().size != previous {
                crate::window::view_metrics_changed(self);
            }
        }

        #[unsafe(method(viewDidChangeEffectiveAppearance))]
        fn appearance_changed(&self) {
            let _: () = unsafe { msg_send![super(self), viewDidChangeEffectiveAppearance] };
            crate::window::view_metrics_changed(self);
        }

        #[unsafe(method(viewDidMoveToWindow))]
        fn did_move_to_window(&self) {
            let _: () = unsafe { msg_send![super(self), viewDidMoveToWindow] };
            // The only source of `mouseMoved:`. Unlike this view's key-window tracking area, it
            // also reports hover while another window is key or the app is inactive.
            if let Some(window) = self.window() {
                window.setAcceptsMouseMovedEvents(true);
            }
        }

        #[unsafe(method(updateTrackingAreas))]
        fn update_tracking_areas(&self) {
            let _: () = unsafe { msg_send![super(self), updateTrackingAreas] };
            self.refresh_tracking_area();
        }

        #[unsafe(method(mouseDown:))]
        fn mouse_down(&self, event: &NSEvent) {
            if let Some(window) = self.window() {
                let style = window.styleMask();
                // A press handed on by the overlay window cannot start a window drag.
                let own = event.windowNumber() == window.windowNumber();
                if own && style.contains(NSWindowStyleMask::FullSizeContentView) && !style.contains(NSWindowStyleMask::FullScreen) {
                    let point = self.event_point(event);
                    let size = self.bounds().size;
                    let drag = self.ivars().drag_regions.borrow().contains(
                        [point.x, point.y], [size.width, size.height], window.backingScaleFactor(),
                    );
                    if drag {
                        if event.clickCount() == 2 {
                            crate::window::perform_title_bar_double_click(&window);
                        } else {
                            window.performWindowDragWithEvent(event);
                        }
                        return;
                    }
                }
                window.makeFirstResponder(Some(self));
            }
            self.send_pointer(event, c"pointerdown");
        }

        #[unsafe(method(mouseUp:))]
        fn mouse_up(&self, event: &NSEvent) { self.send_pointer(event, c"pointerup"); }

        #[unsafe(method(mouseMoved:))]
        fn mouse_moved(&self, event: &NSEvent) { self.send_pointer(event, c"pointermove"); }

        #[unsafe(method(mouseDragged:))]
        fn mouse_dragged(&self, event: &NSEvent) { self.send_pointer(event, c"pointermove"); }

        #[unsafe(method(mouseEntered:))]
        fn mouse_entered(&self, event: &NSEvent) { self.send_pointer(event, c"pointermove"); }

        #[unsafe(method(mouseExited:))]
        fn mouse_exited(&self, event: &NSEvent) { self.send_pointer(event, c"pointerleave"); }

        #[unsafe(method(rightMouseDown:))]
        fn right_mouse_down(&self, event: &NSEvent) { self.send_pointer(event, c"pointerdown"); }

        #[unsafe(method(rightMouseUp:))]
        fn right_mouse_up(&self, event: &NSEvent) { self.send_pointer(event, c"pointerup"); }

        #[unsafe(method(rightMouseDragged:))]
        fn right_mouse_dragged(&self, event: &NSEvent) { self.send_pointer(event, c"pointermove"); }

        #[unsafe(method(otherMouseDown:))]
        fn other_mouse_down(&self, event: &NSEvent) { self.send_pointer(event, c"pointerdown"); }

        #[unsafe(method(otherMouseUp:))]
        fn other_mouse_up(&self, event: &NSEvent) { self.send_pointer(event, c"pointerup"); }

        #[unsafe(method(otherMouseDragged:))]
        fn other_mouse_dragged(&self, event: &NSEvent) { self.send_pointer(event, c"pointermove"); }

        #[unsafe(method(cursorUpdate:))]
        fn cursor_update(&self, _: &NSEvent) { self.apply_cursor(); }

        #[unsafe(method(scrollWheel:))]
        fn scroll_wheel(&self, event: &NSEvent) {
            let precise = event.hasPreciseScrollingDeltas();
            let step = if precise { 1.0 } else { 16.0 };
            let delta = [-event.scrollingDeltaX() * step, -event.scrollingDeltaY() * step];
            let raw_phase = event.phase();
            let raw_momentum = event.momentumPhase();
            let phase = event_phase_label(raw_phase);
            let momentum_phase = event_phase_label(raw_momentum);
            let stream = if precise {
                match (raw_phase, raw_momentum) {
                    (NSEventPhase::Changed, NSEventPhase::None) => Some(WheelStream::Direct),
                    (NSEventPhase::None, NSEventPhase::Changed) => Some(WheelStream::Momentum),
                    _ => None,
                }
            } else {
                None
            };
            // Zero-delta start/end events still mark the boundary of a precise scroll.
            if delta != [0.0, 0.0] || (precise && (stream.is_none() || phase.is_some() || momentum_phase.is_some())) {
                let point = self.event_point(event);
                self.ordered_action(Action::Wheel(Wheel {
                    position: [point.x, point.y],
                    delta,
                    timestamp: event.timestamp() * 1000.0,
                    precise,
                    inverted: event.isDirectionInvertedFromDevice(),
                    phase,
                    momentum_phase,
                    state: pointer_state(event),
                }, stream));
            }
        }

        #[unsafe(method(magnifyWithEvent:))]
        fn magnify_with_event(&self, event: &NSEvent) {
            let point = self.event_point(event);
            let phase = event_phase_label(event.phase()).unwrap_or(c"changed");
            self.emit(Event::TrackpadGesture {
                kind: c"pinch",
                position: [point.x, point.y],
                delta: event.magnification(),
                phase,
                timestamp: event.timestamp() * 1000.0,
                state: pointer_state(event),
            });
        }

        #[unsafe(method(rotateWithEvent:))]
        fn rotate_with_event(&self, event: &NSEvent) {
            let point = self.event_point(event);
            let phase = event_phase_label(event.phase()).unwrap_or(c"changed");
            // AppKit reports counter-clockwise degrees; convert to clockwise radians.
            let delta_rad = -f64::from(event.rotation()).to_radians();
            self.emit(Event::TrackpadGesture {
                kind: c"rotate",
                position: [point.x, point.y],
                delta: delta_rad,
                phase,
                timestamp: event.timestamp() * 1000.0,
                state: pointer_state(event),
            });
        }

        #[unsafe(method(smartMagnifyWithEvent:))]
        fn smart_magnify_with_event(&self, event: &NSEvent) {
            let point = self.event_point(event);
            self.emit(Event::TrackpadGesture {
                kind: c"smartMagnify",
                position: [point.x, point.y],
                delta: 0.0,
                phase: c"ended",
                timestamp: event.timestamp() * 1000.0,
                state: pointer_state(event),
            });
        }

        #[unsafe(method(keyDown:))]
        fn key_down(&self, event: &NSEvent) { self.ordered_action(Action::Key(event.retain())); }

        #[unsafe(method_id(inputContext))]
        fn input_context(&self) -> Option<Retained<NSTextInputContext>> { self.text_context() }

        #[unsafe(method(copy:))]
        fn copy(&self, _: Option<&AnyObject>) { self.menu_command(c"copy"); }

        #[unsafe(method(cut:))]
        fn cut(&self, _: Option<&AnyObject>) { self.menu_command(c"cut"); }

        #[unsafe(method(paste:))]
        fn paste(&self, _: Option<&AnyObject>) { self.menu_command(c"paste"); }

        #[unsafe(method(undo:))]
        fn undo(&self, _: Option<&AnyObject>) { self.menu_command(c"undo"); }

        #[unsafe(method(redo:))]
        fn redo(&self, _: Option<&AnyObject>) { self.menu_command(c"redo"); }

        #[unsafe(method(selectAll:))]
        fn select_all(&self, _: Option<&AnyObject>) { self.menu_command(c"selectAll"); }

        #[unsafe(method(validateMenuItem:))]
        fn validate_menu_item(&self, item: &NSMenuItem) -> bool {
            item.action() == Some(sel!(copy:)) || self.has_text_session()
        }

        #[unsafe(method(insertText:))]
        fn insert_text_legacy(&self, value: &AnyObject) { self.insert_text(value, MISSING_RANGE); }
    }

    unsafe impl NSTextInputClient for WindowView {
        #[unsafe(method(insertText:replacementRange:))]
        unsafe fn insert_text_replacing(&self, string: &AnyObject, replacement: NSRange) {
            self.insert_text(string, replacement);
        }

        #[unsafe(method(setMarkedText:selectedRange:replacementRange:))]
        unsafe fn set_marked_text(&self, string: &AnyObject, selection: NSRange, replacement: NSRange) {
            self.mark_text(string, selection, replacement);
        }

        #[unsafe(method(doCommandBySelector:))]
        unsafe fn do_command(&self, selector: Sel) { self.text_command_selector(selector); }

        #[unsafe(method(unmarkText))]
        fn unmark(&self) { self.unmark_text(); }

        #[unsafe(method(hasMarkedText))]
        fn has_marked(&self) -> bool { self.has_marked_text() }

        #[unsafe(method(markedRange))]
        fn marked(&self) -> NSRange { self.marked_range() }

        #[unsafe(method(selectedRange))]
        fn selection(&self) -> NSRange { self.selected_range() }

        #[unsafe(method_id(validAttributesForMarkedText))]
        fn valid_attributes(&self) -> Retained<NSArray<NSAttributedStringKey>> { NSArray::new() }

        #[unsafe(method_id(attributedSubstringForProposedRange:actualRange:))]
        unsafe fn proposed_substring(&self, range: NSRange, actual_range: NSRangePointer)
            -> Option<Retained<NSAttributedString>> {
            let (string, actual) = self.attributed_substring(range);
            if let Some(actual_range) = unsafe { actual_range.as_mut() } {
                *actual_range = actual;
            }
            string
        }

        #[unsafe(method(firstRectForCharacterRange:actualRange:))]
        unsafe fn first_rect(&self, range: NSRange, actual_range: NSRangePointer) -> NSRect {
            let (rect, actual) = self.first_text_rect(range);
            if let Some(actual_range) = unsafe { actual_range.as_mut() } {
                *actual_range = actual;
            }
            rect
        }

        #[unsafe(method(characterIndexForPoint:))]
        fn character_index(&self, point: NSPoint) -> usize { self.character_index_at(point) }
    }

    unsafe impl NSDraggingDestination for WindowView {
        #[unsafe(method(draggingEntered:))]
        fn dragging_entered(&self, sender: &ProtocolObject<dyn NSDraggingInfo>) -> NSDragOperation {
            let paths = dragged_file_paths(sender);
            if paths.is_empty() {
                return NSDragOperation::None;
            }
            let point = self.convertPoint_fromView(sender.draggingLocation(), None);
            self.emit(Event::FileDrag { position: [point.x, point.y], paths });
            NSDragOperation::Copy
        }

        #[unsafe(method(draggingUpdated:))]
        fn dragging_updated(&self, sender: &ProtocolObject<dyn NSDraggingInfo>) -> NSDragOperation {
            let paths = dragged_file_paths(sender);
            if paths.is_empty() {
                return NSDragOperation::None;
            }
            let point = self.convertPoint_fromView(sender.draggingLocation(), None);
            self.emit(Event::FileDrag { position: [point.x, point.y], paths });
            NSDragOperation::Copy
        }

        #[unsafe(method(draggingExited:))]
        fn dragging_exited(&self, _: Option<&ProtocolObject<dyn NSDraggingInfo>>) {
            self.emit(Event::FileDragLeave);
        }

        #[unsafe(method(performDragOperation:))]
        fn perform_drag_operation(&self, sender: &ProtocolObject<dyn NSDraggingInfo>) -> bool {
            let paths = dragged_file_paths(sender);
            if paths.is_empty() {
                self.emit(Event::FileDragLeave);
                false
            } else {
                let point = self.convertPoint_fromView(sender.draggingLocation(), None);
                self.emit(Event::FileDrop { position: [point.x, point.y], paths });
                true
            }
        }
    }
);

impl WindowView {
    pub(crate) fn new(id: WindowId, frame: NSRect, mtm: MainThreadMarker) -> Retained<Self> {
        let this = Self::alloc(mtm).set_ivars(ViewIvars {
            id,
            layer: CAMetalLayer::layer(),
            tracking: RefCell::new(None),
            cursor: RefCell::new(None),
            input: RefCell::new(Input::default()),
            accessibility: RefCell::new(Accessibility::default()),
            accessibility_requested: Cell::new(false),
            drag_regions: RefCell::default(),
        });
        // NSView's designated initializer initializes the allocated subclass.
        let view: Retained<Self> = unsafe { msg_send![super(this), initWithFrame: frame] };
        let types = NSArray::from_slice(&[unsafe { NSPasteboardTypeFileURL }]);
        view.registerForDraggedTypes(&types);
        view
    }

    pub(crate) fn id(&self) -> WindowId {
        self.ivars().id
    }

    pub(crate) fn set_accessibility(&self, nodes: Vec<Node>) {
        Accessibility::update(&self.ivars().accessibility, self, nodes);
    }

    fn request_accessibility(&self) {
        let requested = &self.ivars().accessibility_requested;
        if !requested.get() && bridge::send(self.id(), Event::AccessibilityRequest) {
            requested.set(true);
        }
    }

    pub(crate) fn set_drag_regions(&self, regions: DragRegions) {
        self.ivars().drag_regions.replace(regions);
    }

    pub(crate) fn emit(&self, event: Event) {
        bridge::send(self.id(), event);
    }

    pub(crate) fn metal_layer(&self) -> &Retained<CAMetalLayer> {
        &self.ivars().layer
    }

    pub(crate) fn set_cursor(&self, cursor: Retained<NSCursor>) {
        self.ivars().cursor.replace(Some(cursor));
    }

    pub(crate) fn apply_cursor(&self) {
        let cursor = self.ivars().cursor.borrow().clone();
        cursor.unwrap_or_else(NSCursor::arrowCursor).set();
    }

    fn refresh_tracking_area(&self) {
        let previous = self.ivars().tracking.borrow_mut().take();
        if let Some(previous) = previous {
            self.removeTrackingArea(&previous);
        }
        // No `MouseMoved`: the window already sends moves to its first responder. A second copy
        // looks like continuous motion, starts the display link and delays the next click.
        let options = NSTrackingAreaOptions::InVisibleRect
            | NSTrackingAreaOptions::ActiveInKeyWindow
            | NSTrackingAreaOptions::MouseEnteredAndExited
            | NSTrackingAreaOptions::CursorUpdate;
        let tracking = unsafe {
            NSTrackingArea::initWithRect_options_owner_userInfo(
                NSTrackingArea::alloc(),
                NSRect::ZERO,
                options,
                Some(self),
                None,
            )
        };
        self.addTrackingArea(&tracking);
        self.ivars().tracking.replace(Some(tracking));
    }

    /// Event position in this view. The overlay window hands on events that miss its panels, and
    /// those carry the overlay window's coordinates.
    fn event_point(&self, event: &NSEvent) -> NSPoint {
        let mut point = event.locationInWindow();
        if let (Some(own), Some(source)) = (self.window(), event.window(self.mtm())) {
            if own.windowNumber() != source.windowNumber() {
                point = own.convertPointFromScreen(source.convertPointToScreen(point));
            }
        }
        self.convertPoint_fromView(point, None)
    }

    fn send_pointer(&self, event: &NSEvent, kind: &'static CStr) {
        let point = self.event_point(event);
        let mut state = pointer_state(event);
        let event_type = event.r#type();
        let button_edge = kind == c"pointerdown" || kind == c"pointerup";
        let dragging = matches!(event_type,
            NSEventType::LeftMouseDragged | NSEventType::RightMouseDragged | NSEventType::OtherMouseDragged);
        let mut button = -1;
        if button_edge || dragging {
            let native_button = event.buttonNumber() as i32;
            if let Some(bit) = 1u32.checked_shl(native_button as u32) {
                if kind == c"pointerup" {
                    state.buttons &= !bit;
                } else {
                    state.buttons |= bit;
                }
            }
            if button_edge {
                // AppKit numbers the secondary button before the middle one.
                button = match native_button {
                    1 => 2,
                    2 => 1,
                    other => other,
                };
            }
        }
        let is_tablet = event.subtype() == NSEventSubtype::TabletPoint;
        let (pointer_type, pressure, tilt) = if is_tablet {
            let t = event.tilt();
            (c"pen", event.pressure(), [(t.x * 90.0) as f32, (t.y * 90.0) as f32])
        } else {
            (c"mouse", if state.buttons != 0 { 0.5 } else { 0.0 }, [0.0, 0.0])
        };
        let pointer = Pointer {
            kind,
            position: [point.x, point.y],
            timestamp: event.timestamp() * 1000.0,
            button,
            pointer_type,
            pressure,
            tilt,
            state,
            tag: None,
        };
        let moves_caret = (kind == c"pointerdown" && button != 1) || event_type == NSEventType::LeftMouseDragged;
        self.ordered_action(Action::Pointer {
            input: event.retain(),
            pointer,
            moves_caret,
        });
    }

    pub(crate) fn forward_key(&self, event: &NSEvent) {
        let Some(chars) = event.charactersIgnoringModifiers() else {
            return;
        };
        let key = if chars.length() == 1 {
            // The string has one UTF-16 code unit.
            match u32::from(chars.characterAtIndex(0)) {
                UP_ARROW_FUNCTION_KEY => "ArrowUp".into(),
                DOWN_ARROW_FUNCTION_KEY => "ArrowDown".into(),
                LEFT_ARROW_FUNCTION_KEY => "ArrowLeft".into(),
                RIGHT_ARROW_FUNCTION_KEY => "ArrowRight".into(),
                HOME_FUNCTION_KEY => "Home".into(),
                END_FUNCTION_KEY => "End".into(),
                PAGE_UP_FUNCTION_KEY => "PageUp".into(),
                PAGE_DOWN_FUNCTION_KEY => "PageDown".into(),
                DELETE_FUNCTION_KEY => "Delete".into(),
                INSERT_FUNCTION_KEY => "Insert".into(),
                key @ FIRST_FUNCTION_KEY..=LAST_FUNCTION_KEY => format!("F{}", key - FIRST_FUNCTION_KEY + 1),
                0x08 | 0x7f => "Backspace".into(),
                0x09 | 0x19 => "Tab".into(),
                0x03 | 0x0a | 0x0d => "Enter".into(),
                0x1b => "Escape".into(),
                _ => chars.to_string(),
            }
        } else {
            chars.to_string()
        };
        if key.is_empty() {
            return;
        }
        let flags = event.modifierFlags();
        self.emit(Event::Key(Key {
            key,
            shift: flags.contains(NSEventModifierFlags::Shift),
            ctrl: flags.contains(NSEventModifierFlags::Control),
            alt: flags.contains(NSEventModifierFlags::Option),
            meta: flags.contains(NSEventModifierFlags::Command),
            repeat: event.isARepeat(),
            tag: self.tag_forwarded_input(),
        }));
    }

    pub(crate) fn forward_editing_shortcut(&self, key: &str) {
        self.emit(Event::Key(Key {
            key: key.into(),
            meta: true,
            tag: self.tag_forwarded_input(),
            ..Key::default()
        }));
    }
}

fn event_phase_label(phase: NSEventPhase) -> Option<&'static CStr> {
    if phase.contains(NSEventPhase::MayBegin) {
        Some(c"mayBegin")
    } else if phase.contains(NSEventPhase::Began) {
        Some(c"began")
    } else if phase.contains(NSEventPhase::Changed) {
        Some(c"changed")
    } else if phase.contains(NSEventPhase::Ended) {
        Some(c"ended")
    } else if phase.contains(NSEventPhase::Cancelled) {
        Some(c"cancelled")
    } else {
        None
    }
}

fn dragged_file_paths(sender: &ProtocolObject<dyn NSDraggingInfo>) -> Vec<String> {
    let pasteboard = sender.draggingPasteboard();
    let Some(items) = pasteboard.pasteboardItems() else {
        return Vec::new();
    };
    let file_url_type = unsafe { NSPasteboardTypeFileURL };
    let count = items.count();
    let mut paths = Vec::with_capacity(count);
    for index in 0..count {
        let item = items.objectAtIndex(index);
        let Some(raw) = item.stringForType(file_url_type) else {
            continue;
        };
        let Some(url) = NSURL::URLWithString(&raw) else {
            continue;
        };
        if !url.isFileURL() {
            continue;
        }
        if let Some(path) = url.path() {
            paths.push(path.to_string());
        }
    }
    paths
}
