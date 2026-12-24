use std::cell::{Cell, RefCell};
use std::ffi::CStr;

use objc2::rc::Retained;
use objc2::runtime::NSObjectProtocol;
use objc2::{
    AnyThread, DefinedClass, MainThreadMarker, MainThreadOnly, Message, define_class, msg_send,
};
use objc2_app_kit::{
    NSBackingStoreType, NSColor, NSEvent, NSEventModifierFlags, NSEventPhase, NSEventSubtype,
    NSEventType, NSTrackingArea, NSTrackingAreaOptions, NSView, NSViewLayerContentsPlacement,
    NSViewLayerContentsRedrawPolicy, NSWindow, NSWindowOrderingMode, NSWindowStyleMask,
};
use objc2_foundation::{NSPoint, NSRect, NSSize};
use objc2_quartz_core::{CALayer, CAMetalLayer};

use crate::app;
use crate::app_events::{PointerState, WindowId};
use crate::bridge;
use crate::events::{Event, Pointer, Wheel, WheelStream};
use crate::view::WindowView;
use crate::window::WindowHost;

const MAX_DRAWABLE_DIMENSION: f64 = 16384.0;

pub(crate) struct OverlaySurfaceUpdate {
    pub active: bool,
    pub bounds: [f64; 4],
    pub hit_regions: Vec<[f64; 4]>,
}

struct OverlayViewIvars {
    id: WindowId,
    layer: Retained<CAMetalLayer>,
    origin: Cell<[f64; 2]>,
    hit_regions: RefCell<Vec<[f64; 4]>>,
    /// The current press began outside every panel, so its drag and release belong to the main view.
    press_outside: Cell<bool>,
    tracking: RefCell<Option<Retained<NSTrackingArea>>>,
}

define_class!(
    #[unsafe(super(NSWindow))]
    #[thread_kind = MainThreadOnly]
    #[name = "SunglintOverlayWindow"]
    struct OverlayWindow;

    unsafe impl NSObjectProtocol for OverlayWindow {}

    impl OverlayWindow {
        #[unsafe(method(canBecomeKeyWindow))]
        fn can_become_key_window(&self) -> bool { false }

        #[unsafe(method(canBecomeMainWindow))]
        fn can_become_main_window(&self) -> bool { false }
    }
);

impl OverlayWindow {
    fn new(mtm: MainThreadMarker, frame: NSRect) -> Retained<Self> {
        let this = Self::alloc(mtm).set_ivars(());
        let window: Retained<Self> = unsafe {
            msg_send![
                super(this),
                initWithContentRect: frame,
                styleMask: NSWindowStyleMask::Borderless,
                backing: NSBackingStoreType::Buffered,
                defer: false
            ]
        };
        unsafe { window.setReleasedWhenClosed(false) };
        window.setOpaque(false);
        window.setBackgroundColor(Some(&NSColor::clearColor()));
        window.setHasShadow(false);
        window.setAcceptsMouseMovedEvents(true);
        window.setIgnoresMouseEvents(true);
        window
    }
}

define_class!(
    #[unsafe(super(NSView))]
    #[thread_kind = MainThreadOnly]
    #[name = "SunglintOverlayView"]
    #[ivars = OverlayViewIvars]
    struct OverlayView;

    unsafe impl NSObjectProtocol for OverlayView {}

    impl OverlayView {
        #[unsafe(method(isFlipped))]
        fn is_flipped(&self) -> bool { true }

        #[unsafe(method(acceptsFirstMouse:))]
        fn accepts_first_mouse(&self, _: Option<&NSEvent>) -> bool { true }

        #[unsafe(method_id(makeBackingLayer))]
        fn make_backing_layer(&self) -> Retained<CALayer> {
            self.ivars().layer.clone().into_super()
        }

        #[unsafe(method(updateTrackingAreas))]
        fn update_tracking_areas(&self) {
            let _: () = unsafe { msg_send![super(self), updateTrackingAreas] };
            self.refresh_tracking_area();
        }

        #[unsafe(method_id(hitTest:))]
        fn hit_test(&self, point: NSPoint) -> Option<Retained<NSView>> {
            let superview = unsafe { self.superview() };
            let local = self.convertPoint_fromView(point, superview.as_deref());
            // AppKit gives this window every event over its frame, shadows and gaps between panels
            // included, so what misses the panels has to be handed on from here.
            (self.over_panel(local) || self.main_view_takes(local)).then(|| self.retain().into_super())
        }

        #[unsafe(method(mouseDown:))]
        fn mouse_down(&self, event: &NSEvent) {
            if !self.forward_outside(event, |view| view.mouseDown(event)) {
                self.send_pointer(event, c"pointerdown");
            }
        }

        #[unsafe(method(mouseUp:))]
        fn mouse_up(&self, event: &NSEvent) {
            if !self.forward_outside(event, |view| view.mouseUp(event)) {
                self.send_pointer(event, c"pointerup");
            }
        }

        #[unsafe(method(mouseMoved:))]
        fn mouse_moved(&self, event: &NSEvent) { self.send_pointer(event, c"pointermove"); }

        #[unsafe(method(mouseDragged:))]
        fn mouse_dragged(&self, event: &NSEvent) {
            if !self.forward_outside(event, |view| view.mouseDragged(event)) {
                self.send_pointer(event, c"pointermove");
            }
        }

        #[unsafe(method(mouseEntered:))]
        fn mouse_entered(&self, event: &NSEvent) { self.send_pointer(event, c"pointermove"); }

        #[unsafe(method(mouseExited:))]
        fn mouse_exited(&self, event: &NSEvent) { self.send_pointer(event, c"pointerleave"); }

        #[unsafe(method(rightMouseDown:))]
        fn right_mouse_down(&self, event: &NSEvent) {
            if !self.forward_outside(event, |view| view.rightMouseDown(event)) {
                self.send_pointer(event, c"pointerdown");
            }
        }

        #[unsafe(method(rightMouseUp:))]
        fn right_mouse_up(&self, event: &NSEvent) {
            if !self.forward_outside(event, |view| view.rightMouseUp(event)) {
                self.send_pointer(event, c"pointerup");
            }
        }

        #[unsafe(method(rightMouseDragged:))]
        fn right_mouse_dragged(&self, event: &NSEvent) {
            if !self.forward_outside(event, |view| view.rightMouseDragged(event)) {
                self.send_pointer(event, c"pointermove");
            }
        }

        #[unsafe(method(otherMouseDown:))]
        fn other_mouse_down(&self, event: &NSEvent) {
            if !self.forward_outside(event, |view| view.otherMouseDown(event)) {
                self.send_pointer(event, c"pointerdown");
            }
        }

        #[unsafe(method(otherMouseUp:))]
        fn other_mouse_up(&self, event: &NSEvent) {
            if !self.forward_outside(event, |view| view.otherMouseUp(event)) {
                self.send_pointer(event, c"pointerup");
            }
        }

        #[unsafe(method(otherMouseDragged:))]
        fn other_mouse_dragged(&self, event: &NSEvent) {
            if !self.forward_outside(event, |view| view.otherMouseDragged(event)) {
                self.send_pointer(event, c"pointermove");
            }
        }

        #[unsafe(method(scrollWheel:))]
        fn scroll_wheel(&self, event: &NSEvent) {
            if !self.over_panel(self.convertPoint_fromView(event.locationInWindow(), None)) {
                if let Some(host) = self.host() {
                    host.view().scrollWheel(event);
                }
                return;
            }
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
            if delta != [0.0, 0.0] || (precise && (stream.is_none() || phase.is_some() || momentum_phase.is_some())) {
                let point = self.convertPoint_fromView(event.locationInWindow(), None);
                let [ox, oy] = self.ivars().origin.get();
                let wake = bridge::send_wheel(
                    self.ivars().id,
                    Wheel {
                        position: [point.x + ox, point.y + oy],
                        delta,
                        timestamp: event.timestamp() * 1000.0,
                        precise,
                        inverted: event.isDirectionInvertedFromDevice(),
                        phase,
                        momentum_phase,
                        state: pointer_state(event),
                    },
                    stream,
                );
                if wake {
                    self.wake_parent();
                }
            }
        }
    }
);

impl OverlayView {
    fn new(
        id: WindowId,
        layer: Retained<CAMetalLayer>,
        frame: NSRect,
        mtm: MainThreadMarker,
    ) -> Retained<Self> {
        let this = Self::alloc(mtm).set_ivars(OverlayViewIvars {
            id,
            layer,
            origin: Cell::new([0.0, 0.0]),
            hit_regions: RefCell::new(Vec::new()),
            press_outside: Cell::new(false),
            tracking: RefCell::new(None),
        });
        let view: Retained<Self> = unsafe { msg_send![super(this), initWithFrame: frame] };
        view.setWantsLayer(true);
        view.setLayerContentsRedrawPolicy(NSViewLayerContentsRedrawPolicy::Never);
        view.setLayerContentsPlacement(NSViewLayerContentsPlacement::TopLeft);
        view
    }

    fn set_origin(&self, origin: [f64; 2]) {
        self.ivars().origin.set(origin);
    }

    fn set_hit_regions(&self, regions: Vec<[f64; 4]>) {
        self.ivars().hit_regions.replace(regions);
    }

    fn host(&self) -> Option<Retained<WindowHost>> {
        app::current(self.mtm()).and_then(|app| app.window(self.ivars().id))
    }

    fn over_panel(&self, local: NSPoint) -> bool {
        let [ox, oy] = self.ivars().origin.get();
        let [cx, cy] = [local.x + ox, local.y + oy];
        self.ivars().hit_regions.borrow().iter().any(|&[x, y, w, h]| {
            w > 0.0 && h > 0.0 && cx >= x && cy >= y && cx < x + w && cy < y + h
        })
    }

    /// Whether the main view handles a point that misses the panels. Title bar controls keep theirs.
    fn main_view_takes(&self, local: NSPoint) -> bool {
        let (Some(window), Some(host)) = (self.window(), self.host()) else { return false };
        let screen = window.convertPointToScreen(self.convertPoint_toView(local, None));
        let view = host.view();
        let target = unsafe { view.superview() }
            .and_then(|frame| frame.hitTest(host.window().convertPointFromScreen(screen)));
        target.is_none_or(|target| target.isDescendantOf(view))
    }

    /// Pass a press that began outside the panels, and the rest of its gesture, to the main view.
    fn forward_outside(&self, event: &NSEvent, handler: impl FnOnce(&WindowView)) -> bool {
        if matches!(
            event.r#type(),
            NSEventType::LeftMouseDown | NSEventType::RightMouseDown | NSEventType::OtherMouseDown
        ) {
            let local = self.convertPoint_fromView(event.locationInWindow(), None);
            self.ivars().press_outside.set(!self.over_panel(local));
        }
        let outside = self.ivars().press_outside.get();
        if outside && let Some(host) = self.host() {
            handler(host.view());
        }
        outside
    }

    fn refresh_tracking_area(&self) {
        if let Some(previous) = self.ivars().tracking.borrow_mut().take() {
            self.removeTrackingArea(&previous);
        }
        // ActiveAlways lets hover/move work inside the non-activating child window
        // while its parent remains the key window.
        let options = NSTrackingAreaOptions::InVisibleRect
            | NSTrackingAreaOptions::ActiveAlways
            | NSTrackingAreaOptions::MouseEnteredAndExited
            | NSTrackingAreaOptions::MouseMoved;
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

    fn wake_parent(&self) {
        if let Some(host) = self.host() {
            host.resume_frames();
        }
    }

    fn send_pointer(&self, event: &NSEvent, kind: &'static CStr) {
        let point = self.convertPoint_fromView(event.locationInWindow(), None);
        let [ox, oy] = self.ivars().origin.get();
        let mut state = pointer_state(event);
        let event_type = event.r#type();
        let button_edge = kind == c"pointerdown" || kind == c"pointerup";
        let dragging = matches!(
            event_type,
            NSEventType::LeftMouseDragged
                | NSEventType::RightMouseDragged
                | NSEventType::OtherMouseDragged
        );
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
            position: [point.x + ox, point.y + oy],
            timestamp: event.timestamp() * 1000.0,
            button,
            pointer_type,
            pressure,
            tilt,
            state,
            tag: None,
        };
        let id = self.ivars().id;
        if kind == c"pointermove" {
            if bridge::send_pointer_move(id, pointer) {
                self.wake_parent();
            }
        } else {
            bridge::send(id, Event::Pointer(pointer));
        }
    }
}

pub(crate) struct OverlayHost {
    id: WindowId,
    window: Retained<OverlayWindow>,
    view: Retained<OverlayView>,
    layer: Retained<CAMetalLayer>,
    attached: Cell<bool>,
    visible: Cell<bool>,
    bounds: Cell<[f64; 4]>,
    extent: Cell<[u32; 2]>,
}

impl OverlayHost {
    pub(crate) fn new(
        mtm: MainThreadMarker,
        id: WindowId,
        layer: Retained<CAMetalLayer>,
    ) -> Self {
        let initial = NSRect::new(NSPoint::ZERO, NSSize::new(1.0, 1.0));
        let window = OverlayWindow::new(mtm, initial);
        let view = OverlayView::new(id, layer.clone(), initial, mtm);
        window.setContentView(Some(&view));
        Self {
            id,
            window,
            view,
            layer,
            attached: Cell::new(false),
            visible: Cell::new(false),
            bounds: Cell::new([0.0; 4]),
            extent: Cell::new([0, 0]),
        }
    }

    /// Apply a new overlay surface state. Returns true when visibility or pixel extent changed
    /// so the parent host should request a frame to paint into the updated drawable.
    pub(crate) fn apply(
        &self,
        parent: &NSWindow,
        scale: f64,
        update: OverlaySurfaceUpdate,
    ) -> bool {
        let [x, y, width, height] = update.bounds;
        if !update.active || width <= 0.0 || height <= 0.0 || !parent.isVisible() {
            return self.hide(parent);
        }
        let has_hits = !update.hit_regions.is_empty();
        self.view.set_origin([x, y]);
        self.view.set_hit_regions(update.hit_regions);
        self.window.setIgnoresMouseEvents(!has_hits);

        let frame = screen_frame_for_bounds(parent, update.bounds);
        let extent = pixel_extent([width, height], scale);
        let was_visible = self.visible.get();
        let prev_extent = self.extent.get();
        let prev_bounds = self.bounds.get();

        if self.layer.contentsScale() != scale {
            self.layer.setContentsScale(scale);
        }
        let drawable_size = NSSize::new(f64::from(extent[0]), f64::from(extent[1]));
        if self.layer.drawableSize() != drawable_size {
            self.layer.setDrawableSize(drawable_size);
        }
        if !was_visible || prev_bounds != update.bounds || self.window.frame() != frame {
            self.window.setFrame_display(frame, false);
        }
        if !self.attached.get() {
            unsafe { parent.addChildWindow_ordered(&self.window, NSWindowOrderingMode::Above) };
            self.attached.set(true);
        }
        if !was_visible {
            self.window.orderFront(None);
        }
        self.visible.set(true);
        self.bounds.set(update.bounds);
        self.extent.set(extent);
        bridge::update_overlay(self.id, true, extent);
        !was_visible || prev_extent != extent
    }

    pub(crate) fn reposition(&self, parent: &NSWindow, scale: f64) -> bool {
        if !self.visible.get() {
            return false;
        }
        if !parent.isVisible() {
            return self.hide(parent);
        }
        let bounds = self.bounds.get();
        let frame = screen_frame_for_bounds(parent, bounds);
        let extent = pixel_extent([bounds[2], bounds[3]], scale);
        let prev_extent = self.extent.get();
        if self.layer.contentsScale() != scale {
            self.layer.setContentsScale(scale);
        }
        let drawable_size = NSSize::new(f64::from(extent[0]), f64::from(extent[1]));
        if self.layer.drawableSize() != drawable_size {
            self.layer.setDrawableSize(drawable_size);
        }
        if self.window.frame() != frame {
            self.window.setFrame_display(frame, false);
        }
        self.extent.set(extent);
        bridge::update_overlay(self.id, true, extent);
        prev_extent != extent
    }

    pub(crate) fn hide(&self, parent: &NSWindow) -> bool {
        let was_visible = self.visible.replace(false);
        self.extent.set([0, 0]);
        if self.attached.replace(false) {
            parent.removeChildWindow(&self.window);
        }
        if was_visible {
            self.window.orderOut(None);
        }
        bridge::update_overlay(self.id, false, [0, 0]);
        was_visible
    }

    pub(crate) fn close(&self, parent: &NSWindow) {
        self.hide(parent);
        self.window.close();
    }
}

pub(crate) fn screen_overlay_bounds(parent: &NSWindow) -> Option<[f64; 4]> {
    let screen = parent.screen()?;
    let visible = screen.visibleFrame();
    let content = parent.contentRectForFrameRect(parent.frame());
    let x = visible.origin.x - content.origin.x;
    let y = (content.origin.y + content.size.height) - (visible.origin.y + visible.size.height);
    Some([x, y, visible.size.width, visible.size.height])
}

fn screen_frame_for_bounds(parent: &NSWindow, [x, y, width, height]: [f64; 4]) -> NSRect {
    let content = parent.contentRectForFrameRect(parent.frame());
    let screen_x = content.origin.x + x;
    let screen_top = content.origin.y + content.size.height - y;
    let screen_y = screen_top - height;
    NSRect::new(NSPoint::new(screen_x, screen_y), NSSize::new(width, height))
}

fn pixel_extent(points: [f64; 2], scale: f64) -> [u32; 2] {
    points.map(|pts| (pts * scale).round().clamp(1.0, MAX_DRAWABLE_DIMENSION) as u32)
}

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
