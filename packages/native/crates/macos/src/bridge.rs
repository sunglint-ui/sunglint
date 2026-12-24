use std::collections::HashMap;
use std::sync::{Arc, LazyLock, Mutex, MutexGuard, PoisonError, Weak};
use std::time::Instant;

use objc2::rc::Retained;
use objc2_quartz_core::{CACurrentMediaTime, CAMetalLayer};

use crate::app_events::{AppEvent, AppEvents, WindowId};
use crate::events::{Event, Pointer, Wheel, WheelStream};
use crate::frame_pacing::{DisplayTick, FramePacing, SuspendTick, WorkerFrameRequest};
use crate::input_coalesce::{push_bounded_pointer_sample, push_bounded_wheel_sample};
use crate::node_api::Result;
use crate::surface_handle::DrawableExtent;
use crate::window_metrics::Metrics;

struct Surface {
    layer: Retained<CAMetalLayer>,
    overlay_layer: Retained<CAMetalLayer>,
    overlay_drawable_extent: [u32; 2],
    overlay_visible: bool,
    overlay_screen_bounds: Option<[f64; 4]>,
    metrics: Metrics,
    layout_extent: [u32; 2],
    drawable_extent: [u32; 2],
    geometry_generation: u64,
    resize_queued: bool,
    zooming: bool,
    opened: bool,
    closing: bool,
    frames: FramePacing,
    startup_ready: bool,
    startup: StartupFrame,
}

enum StartupFrame {
    Pending,
    // The native event owns the permit until its Worker callback returns.
    Queued(Weak<()>),
    Finished,
}

// The bridge retains the layer and compares its address across threads.
// AppKit owns its geometry, and Metal acquires drawables on the worker.
unsafe impl Send for Surface {}

struct PendingWheel {
    window: WindowId,
    stream: WheelStream,
    first: Wheel,
    samples: Vec<[f64; 5]>,
}

impl PendingWheel {
    fn push(&mut self, window: WindowId, stream: WheelStream, wheel: &Wheel) -> bool {
        if self.window != window
            || self.stream != stream
            || self.first.state != wheel.state
            || self.first.precise != wheel.precise
            || self.first.inverted != wheel.inverted
            || self.first.phase != wheel.phase
            || self.first.momentum_phase != wheel.momentum_phase
        {
            return false;
        }
        if self.samples.is_empty() {
            push_bounded_wheel_sample(&mut self.samples, self.first.sample());
        }
        push_bounded_wheel_sample(&mut self.samples, wheel.sample());
        true
    }

    fn into_event(self) -> AppEvent<Event> {
        let event = if self.samples.is_empty() {
            Event::Wheel(self.first)
        } else {
            Event::WheelBatch {
                samples: self.samples,
                precise: self.first.precise,
                inverted: self.first.inverted,
                phase: self.first.phase,
                momentum_phase: self.first.momentum_phase,
                state: self.first.state,
            }
        };
        AppEvent::Window(self.window, event)
    }
}

struct PendingPointerMove {
    window: WindowId,
    pointer: Pointer,
    earlier: Vec<[f64; 3]>,
}

impl PendingPointerMove {
    fn replace(&mut self, window: WindowId, pointer: &Pointer) -> bool {
        if self.window != window
            || self.pointer.button != pointer.button
            || self.pointer.pointer_type != pointer.pointer_type
            || self.pointer.state != pointer.state
            || self.pointer.tag != pointer.tag
        {
            return false;
        }
        // Keep intermediate pressed positions & timestamps within a bounded ring for gesture velocity tracking.
        if pointer.state.buttons & 0b11101 != 0 {
            push_bounded_pointer_sample(
                &mut self.earlier,
                [self.pointer.position[0], self.pointer.position[1], self.pointer.timestamp],
            );
        }
        self.pointer.position = pointer.position;
        self.pointer.timestamp = pointer.timestamp;
        self.pointer.pressure = pointer.pressure;
        self.pointer.tilt = pointer.tilt;
        true
    }

    fn into_event(self) -> AppEvent<Event> {
        let event = if self.earlier.is_empty() {
            Event::Pointer(self.pointer)
        } else {
            Event::PointerMove { pointer: self.pointer, earlier: self.earlier }
        };
        AppEvent::Window(self.window, event)
    }
}

#[derive(Default)]
struct Bridge {
    windows: HashMap<WindowId, Surface>,
    // Keep only a consecutive run so another window or discrete event can be an ordering boundary.
    wheel: Option<PendingWheel>,
    pointer_move: Option<PendingPointerMove>,
}

impl Bridge {
    fn has_pending_input(&self, id: WindowId) -> bool {
        self.wheel.as_ref().is_some_and(|pending| pending.window == id)
            || self.pointer_move.as_ref().is_some_and(|pending| pending.window == id)
    }

    fn take_pending(&mut self, id: WindowId) -> (Option<AppEvent<Event>>, Option<AppEvent<Event>>) {
        let wheel = self
            .wheel
            .take_if(|pending| pending.window == id)
            .map(PendingWheel::into_event);
        let pointer_move = self
            .pointer_move
            .take_if(|pending| pending.window == id)
            .map(PendingPointerMove::into_event);
        (wheel, pointer_move)
    }

    fn flush_window_input(&mut self, id: WindowId) {
        let (wheel, pointer_move) = self.take_pending(id);
        if let Some(event) = wheel {
            EVENTS.send(event);
        }
        if let Some(event) = pointer_move {
            EVENTS.send(event);
        }
    }

    fn flush_wheel(&mut self) {
        if let Some(wheel) = self.wheel.take() {
            EVENTS.send(wheel.into_event());
        }
    }

    fn flush_pointer_move(&mut self) {
        if let Some(pointer_move) = self.pointer_move.take() {
            EVENTS.send(pointer_move.into_event());
        }
    }

    fn send(&mut self, event: AppEvent<Event>) -> bool {
        self.flush_wheel();
        self.flush_pointer_move();
        EVENTS.send(event)
    }
}

static BRIDGE: LazyLock<Mutex<Bridge>> = LazyLock::new(|| Mutex::new(Bridge::default()));
pub(crate) static EVENTS: AppEvents<Event> = AppEvents::new(crate::app::stop);

fn bridge() -> MutexGuard<'static, Bridge> {
    BRIDGE.lock().unwrap_or_else(PoisonError::into_inner)
}

pub(crate) fn attach(
    id: WindowId,
    layer: Retained<CAMetalLayer>,
    overlay_layer: Retained<CAMetalLayer>,
) -> Result<()> {
    let mut bridge = bridge();
    let windows = &mut bridge.windows;
    if windows.contains_key(&id) {
        return Err("An AppKit window already uses this ID.".into());
    }
    windows.insert(
        id,
        Surface {
            layer,
            overlay_layer,
            overlay_drawable_extent: [0, 0],
            overlay_visible: false,
            overlay_screen_bounds: None,
            metrics: Metrics::EMPTY,
            layout_extent: [0, 0],
            drawable_extent: [0, 0],
            geometry_generation: 0,
            resize_queued: false,
            zooming: false,
            opened: false,
            closing: false,
            frames: FramePacing::default(),
            startup_ready: false,
            startup: StartupFrame::Pending,
        },
    );
    Ok(())
}

pub(crate) fn opened(id: WindowId, sidebar_material: bool) -> bool {
    let mut bridge = bridge();
    let Some(window) = bridge.windows.get_mut(&id) else {
        return false;
    };
    window.opened = true;
    let metrics = window.metrics;
    bridge.send(AppEvent::Opened { id, metrics, sidebar_material })
}

pub(crate) fn layer(id: Option<WindowId>) -> Option<(WindowId, Retained<CAMetalLayer>)> {
    let bridge = bridge();
    let windows = &bridge.windows;
    if let Some(id) = id {
        let window = windows
            .get(&id)
            .filter(|window| window.opened && !window.closing)?;
        return Some((id, window.layer.clone()));
    }
    let mut active = windows
        .iter()
        .filter(|(_, window)| window.opened && !window.closing);
    let (&id, window) = active.next()?;
    active.next().is_none().then(|| (id, window.layer.clone()))
}

pub(crate) fn overlay_layer(id: Option<WindowId>) -> Option<(WindowId, Retained<CAMetalLayer>)> {
    let bridge = bridge();
    let windows = &bridge.windows;
    if let Some(id) = id {
        let window = windows
            .get(&id)
            .filter(|window| window.opened && !window.closing)?;
        return Some((id, window.overlay_layer.clone()));
    }
    let mut active = windows
        .iter()
        .filter(|(_, window)| window.opened && !window.closing);
    let (&id, window) = active.next()?;
    active.next().is_none().then(|| (id, window.overlay_layer.clone()))
}

pub(crate) fn update_overlay(id: WindowId, visible: bool, drawable_extent: [u32; 2]) {
    let mut bridge = bridge();
    if let Some(window) = bridge.windows.get_mut(&id).filter(|window| !window.closing) {
        window.overlay_visible = visible;
        window.overlay_drawable_extent = drawable_extent;
    }
}

pub(crate) fn update_overlay_screen_bounds(id: WindowId, bounds: Option<[f64; 4]>) {
    let mut bridge = bridge();
    if let Some(window) = bridge.windows.get_mut(&id).filter(|window| !window.closing) {
        window.overlay_screen_bounds = bounds;
    }
}

pub(crate) fn overlay_screen_bounds(id: WindowId) -> Option<[f64; 4]> {
    let bridge = bridge();
    bridge
        .windows
        .get(&id)
        .filter(|window| window.opened && !window.closing)
        .and_then(|window| window.overlay_screen_bounds)
}

pub(crate) fn update_metrics(
    id: WindowId,
    mut next: Metrics,
    layout_extent: [u32; 2],
    drawable_extent: [u32; 2],
    zooming: bool,
    startup_ready: bool,
) {
    let mut bridge = bridge();
    let Some(window) = bridge.windows.get_mut(&id).filter(|window| !window.closing) else {
        return;
    };
    let drawable_changed = window.drawable_extent != drawable_extent;
    let zoom_ended = window.zooming && !zooming;
    let geometry_changed = drawable_changed || zoom_ended || window.metrics.changed(next);
    if geometry_changed {
        window.geometry_generation = window.geometry_generation.saturating_add(1);
    }
    next.geometry_generation = window.geometry_generation;
    let previous = std::mem::replace(&mut window.metrics, next);
    window.layout_extent = layout_extent;
    window.drawable_extent = drawable_extent;
    window.zooming = zooming;
    window.startup_ready = startup_ready;
    if next.visible {
        window.startup = StartupFrame::Finished;
    }
    if window.opened {
        if geometry_changed && !window.resize_queued {
            let queued = bridge.send(AppEvent::Window(id, Event::Resize { id, metrics: next }));
            if let Some(window) = bridge.windows.get_mut(&id) {
                window.resize_queued = queued;
            }
        }
        if previous.focused != next.focused {
            bridge.send(AppEvent::Window(id, Event::Focus(next.focused)));
        }
    }
}

// Resolve the latest snapshot on the worker so continuous live-resizing cannot flood TSFN with stale sizes.
pub(crate) fn take_resize(id: WindowId, fallback: Metrics) -> Metrics {
    let mut bridge = bridge();
    let Some(window) = bridge.windows.get_mut(&id) else {
        return fallback;
    };
    window.resize_queued = false;
    window.metrics
}

pub(crate) fn pending_resize(id: WindowId) -> Option<Metrics> {
    bridge()
        .windows
        .get(&id)
        .filter(|window| window.resize_queued)
        .map(|window| window.metrics)
}

pub(crate) fn send(id: WindowId, event: Event) -> bool {
    let mut bridge = bridge();
    let opened = bridge.windows
        .get(&id)
        .is_some_and(|window| window.opened && !window.closing);
    opened && bridge.send(AppEvent::Window(id, event))
}

pub(crate) fn send_app_event(event: AppEvent<Event>) -> bool {
    bridge().send(event)
}

pub(crate) fn set_display_rate(id: WindowId, fps: f32) {
    if let Some(window) = bridge().windows.get_mut(&id) {
        window.frames.set_frame_rate(fps);
    }
}

pub(crate) fn send_pointer_move(id: WindowId, pointer: Pointer) -> bool {
    let mut bridge = bridge();
    let has_pending_pointer = bridge.pointer_move.is_some();
    let Some(window) = bridge.windows.get_mut(&id).filter(|window| window.opened && !window.closing) else {
        return false;
    };
    if !window.metrics.visible {
        bridge.send(AppEvent::Window(id, Event::Pointer(pointer)));
        return false;
    }
    let now = Instant::now();
    // Deliver the first idle move immediately instead of holding it until the next CADisplayLink
    // tick; subsequent high-frequency moves within the same refresh interval still coalesce.
    if !has_pending_pointer && window.frames.try_immediate_input(now) {
        bridge.send(AppEvent::Window(id, Event::Pointer(pointer)));
        return false;
    }
    let wake = window.frames.wake_input(now);
    if bridge.pointer_move.as_mut().is_some_and(|pending| pending.replace(id, &pointer)) {
        return wake;
    }
    bridge.flush_pointer_move();
    bridge.pointer_move = Some(PendingPointerMove { window: id, pointer, earlier: Vec::new() });
    wake
}

pub(crate) fn send_wheel(id: WindowId, wheel: Wheel, stream: Option<WheelStream>) -> bool {
    let mut bridge = bridge();
    let has_pending_wheel = bridge.wheel.is_some();
    let Some(window) = bridge.windows.get_mut(&id).filter(|window| window.opened && !window.closing) else {
        return false;
    };
    let Some(stream) = stream.filter(|_| window.metrics.visible) else {
        if wheel.delta == [0.0, 0.0] && wheel.phase.is_none() && wheel.momentum_phase.is_none() {
            bridge.flush_wheel();
        } else {
            bridge.send(AppEvent::Window(id, Event::Wheel(wheel)));
        }
        return false;
    };
    let now = Instant::now();
    if !has_pending_wheel && window.frames.try_immediate_input(now) {
        bridge.send(AppEvent::Window(id, Event::Wheel(wheel)));
        return false;
    }
    let wake = window.frames.wake_input(now);
    if bridge.wheel.as_mut().is_some_and(|pending| pending.push(id, stream, &wheel)) {
        return wake;
    }
    bridge.flush_wheel();
    bridge.wheel = Some(PendingWheel { window: id, stream, first: wheel, samples: Vec::new() });
    wake
}

pub(crate) fn request_frame(id: WindowId) -> bool {
    bridge().windows
        .get_mut(&id)
        .filter(|window| window.opened && !window.closing)
        .is_some_and(|window| window.frames.request(Instant::now()))
}

pub(crate) fn request_frame_from_worker(id: WindowId) -> bool {
    let mut bridge = bridge();
    let Some(window) = bridge
        .windows
        .get_mut(&id)
        .filter(|window| window.opened && !window.closing)
    else {
        return false;
    };
    let visible = window.metrics.visible;
    match window
        .frames
        .request_from_worker(id, Instant::now(), visible, crate::app::request_frame)
    {
        WorkerFrameRequest::CoveredByQueued => false,
        WorkerFrameRequest::Immediate(queued) => {
            let sent = EVENTS.send(AppEvent::Window(
                id,
                Event::Frame {
                    id,
                    now: CACurrentMediaTime() * 1000.0,
                    _queued: Some(queued),
                    startup: None,
                },
            ));
            if !sent && let Some(window) = bridge.windows.get_mut(&id) {
                window.frames.suspend();
            }
            false
        }
        WorkerFrameRequest::Deferred { wake_clock } => wake_clock,
    }
}

/// Returns false when the window's display link can be paused.
pub(crate) fn display_tick(id: WindowId, now: f64) -> bool {
    let mut bridge = bridge();
    let has_input = bridge.has_pending_input(id);
    let Some(window) = bridge.windows
        .get_mut(&id)
        .filter(|window| window.opened && !window.closing)
    else {
        return false;
    };
    let tick = window
        .frames
        .tick_with_input(id, Instant::now(), has_input, crate::app::request_frame);
    // Drain coalesced input before the tick's frame so pointer drags and wheel batches render on this VSync.
    match tick {
        DisplayTick::Pause => {
            bridge.flush_window_input(id);
            false
        }
        DisplayTick::Skip => true,
        DisplayTick::Send(queued) => {
            bridge.flush_window_input(id);
            let sent = EVENTS.send(AppEvent::Window(
                id,
                Event::Frame {
                    id,
                    now,
                    _queued: Some(queued),
                    startup: None,
                },
            ));
            if !sent && let Some(window) = bridge.windows.get_mut(&id) {
                window.frames.suspend();
            }
            sent
        }
    }
}

pub(crate) fn flush_paused_frame(id: WindowId, now: f64) {
    let mut bridge = bridge();
    let Some(window) = bridge.windows
        .get_mut(&id)
        .filter(|window| window.opened && !window.closing)
    else {
        return;
    };
    if window.startup_ready
        && matches!(window.startup, StartupFrame::Pending)
        && let Some(queued) = window.frames.startup_tick(id, Instant::now(), crate::app::request_frame)
    {
        let permit = Arc::new(());
        window.startup = StartupFrame::Queued(Arc::downgrade(&permit));
        let sent = bridge.send(AppEvent::Window(
            id,
            Event::Frame {
                id,
                now,
                _queued: Some(queued),
                startup: Some(permit),
            },
        ));
        if !sent && let Some(window) = bridge.windows.get_mut(&id) {
            window.frames.suspend();
        }
    } else if let SuspendTick::Send(queued) =
        window.frames.suspend_for_frame(id, crate::app::request_frame)
    {
        // Hidden windows still need at most one in-flight logical frame after the visibility event.
        let sent = bridge.send(AppEvent::Window(
            id,
            Event::Frame {
                id,
                now,
                _queued: Some(queued),
                startup: None,
            },
        ));
        if !sent && let Some(window) = bridge.windows.get_mut(&id) {
            window.frames.suspend();
        }
    }
}

pub(crate) fn begin_close(id: WindowId) -> bool {
    let mut bridge = bridge();
    let Some(window) = bridge.windows.get_mut(&id) else {
        return false;
    };
    window.closing = true;
    window.opened && bridge.send(AppEvent::Closing(id))
}

pub(crate) fn detach(id: WindowId) {
    let mut bridge = bridge();
    let retired = bridge.windows.remove(&id);
    if retired.is_some_and(|window| window.opened) {
        bridge.send(AppEvent::Closed(id));
    }
}

pub(crate) unsafe extern "C" fn drawable_extent(
    id: WindowId,
    layer: *mut CAMetalLayer,
    width: u32,
    height: u32,
) -> DrawableExtent {
    let bridge = bridge();
    let Some(window) = bridge.windows.get(&id).filter(|window| {
        !window.closing
            && (window.metrics.visible || (window.startup_ready
                && matches!(&window.startup, StartupFrame::Queued(permit) if permit.strong_count() != 0)))
            // While zooming, ScaleAxesIndependently stretches the fixed-size drawable to the
            // animated frame, so an in-flight frame from the previous tick can still present.
            && (window.layout_extent == [width, height]
                || (window.zooming && window.drawable_extent != [0, 0]))
            && Retained::as_ptr(&window.layer) == layer
    }) else {
        return DrawableExtent::default();
    };
    DrawableExtent(window.drawable_extent)
}

pub(crate) unsafe extern "C" fn overlay_drawable_extent(
    id: WindowId,
    layer: *mut CAMetalLayer,
    width: u32,
    height: u32,
) -> DrawableExtent {
    let bridge = bridge();
    let Some(window) = bridge.windows.get(&id).filter(|window| {
        !window.closing
            && window.overlay_visible
            && window.overlay_drawable_extent == [width, height]
            && Retained::as_ptr(&window.overlay_layer) == layer
    }) else {
        return DrawableExtent::default();
    };
    DrawableExtent(window.overlay_drawable_extent)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::app_events::PointerState;

    #[test]
    fn a_wheel_batch_respects_window_phase_and_modifiers_and_keeps_sample_order() {
        let wheel = |position, delta, timestamp, shift| Wheel {
            position,
            delta,
            timestamp,
            precise: true,
            inverted: false,
            phase: Some(c"changed"),
            momentum_phase: None,
            state: PointerState { buttons: 0, shift, ctrl: false, alt: false, meta: false },
        };
        let mut pending = PendingWheel {
            window: 1,
            stream: WheelStream::Direct,
            first: wheel([1.0, 2.0], [0.0, 8.0], 10.0, false),
            samples: Vec::new(),
        };
        let next = wheel([3.0, 4.0], [2.0, -5.0], 18.0, false);
        assert!(!pending.push(2, WheelStream::Direct, &next));
        assert!(!pending.push(1, WheelStream::Momentum, &next));
        assert!(!pending.push(1, WheelStream::Direct, &wheel(next.position, next.delta, 18.0, true)));
        assert!(pending.push(1, WheelStream::Direct, &next));
        assert!(matches!(pending.into_event(), AppEvent::Window(1, Event::WheelBatch { samples, precise: true, phase: Some(p), .. })
            if p == c"changed" && samples == [[1.0, 2.0, 0.0, 8.0, 10.0], [3.0, 4.0, 2.0, -5.0, 18.0]]));
    }

    #[test]
    fn pending_pointer_move_coalesces_latest_position_and_respects_boundaries() {
        let pointer = |position, timestamp, button, shift| Pointer {
            kind: c"pointermove",
            position,
            timestamp,
            button,
            pointer_type: c"mouse",
            pressure: 0.0,
            tilt: [0.0, 0.0],
            state: PointerState { buttons: 0, shift, ctrl: false, alt: false, meta: false },
            tag: None,
        };
        let mut pending = PendingPointerMove { window: 1, pointer: pointer([1.0, 2.0], 10.0, -1, false), earlier: Vec::new() };
        let next = pointer([10.0, 20.0], 16.0, -1, false);
        assert!(!pending.replace(2, &next));
        assert!(!pending.replace(1, &pointer([5.0, 6.0], 12.0, 0, false)));
        assert!(!pending.replace(1, &pointer([5.0, 6.0], 12.0, -1, true)));
        assert!(pending.replace(1, &next));
        assert!(matches!(
            pending.into_event(),
            AppEvent::Window(1, Event::Pointer(p)) if p.kind == c"pointermove" && p.position == [10.0, 20.0] && p.timestamp == 16.0
        ));
    }

    #[test]
    fn pending_pressed_move_keeps_the_earlier_positions() {
        let pointer = |position, timestamp| Pointer {
            kind: c"pointermove",
            position,
            timestamp,
            button: 0,
            pointer_type: c"mouse",
            pressure: 0.5,
            tilt: [0.0, 0.0],
            state: PointerState { buttons: 1, shift: false, ctrl: false, alt: false, meta: false },
            tag: None,
        };
        let mut pending = PendingPointerMove {
            window: 1,
            pointer: pointer([10.0, 20.0], 100.0),
            earlier: Vec::new(),
        };
        assert!(pending.replace(1, &pointer([25.0, 20.0], 104.0)));
        assert!(pending.replace(1, &pointer([10.0, 20.0], 108.0)));
        assert!(matches!(pending.into_event(),
            AppEvent::Window(1, Event::PointerMove { pointer, earlier })
                if pointer.position == [10.0, 20.0] && pointer.timestamp == 108.0
                    && earlier == [[10.0, 20.0, 100.0], [25.0, 20.0, 104.0]]));
    }
}
