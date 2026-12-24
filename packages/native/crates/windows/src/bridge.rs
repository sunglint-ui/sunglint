use std::collections::{HashMap, VecDeque};
use std::ptr::without_provenance_mut;
use std::sync::{LazyLock, Mutex, MutexGuard, PoisonError};
use std::time::Instant;

use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};
use windows::Win32::UI::WindowsAndMessaging::{PostMessageW, WM_APP};

use crate::app::{self, AppAction};
use crate::app_events::{AppEvent, AppEvents, WindowId};
use crate::events::{Event, Metrics};
use crate::frame_pacing::{DisplayTick, FramePacing, QueuedFrame, SuspendTick, WorkerFrameRequest};
use crate::node_api::Result;
use crate::window::Action;

pub(crate) const RUN_TASKS: u32 = WM_APP + 1;
pub(crate) const REQUEST_FRAME: u32 = WM_APP + 3;
pub(crate) static EVENTS: AppEvents<Event> = AppEvents::new(app::stop);

struct WindowState {
    hwnd: usize,
    overlay_hwnd: usize,
    overlay_screen_bounds: Option<[f64; 4]>,
    metrics: Metrics,
    geometry_generation: u64,
    resize_queued: bool,
    repaint: bool,
    opened: bool,
    closing: bool,
    frames: FramePacing,
}

#[derive(Default)]
struct Bridge {
    application: usize,
    windows: HashMap<WindowId, WindowState>,
    actions: VecDeque<AppAction>,
}

static BRIDGE: LazyLock<Mutex<Bridge>> = LazyLock::new(|| Mutex::new(Bridge::default()));
static FRAME_CLOCK: LazyLock<Instant> = LazyLock::new(Instant::now);

fn state() -> MutexGuard<'static, Bridge> {
    BRIDGE.lock().unwrap_or_else(PoisonError::into_inner)
}

pub(crate) fn attach_app(hwnd: HWND) -> Result<()> {
    let mut bridge = state();
    if bridge.application != 0 {
        return Err("A Win32 application is already running.".into());
    }
    bridge.application = hwnd.0.addr();
    Ok(())
}

pub(crate) fn detach_app(hwnd: HWND) {
    let mut bridge = state();
    if bridge.application == hwnd.0.addr() {
        *bridge = Bridge::default();
    }
}

pub(crate) fn attach(id: WindowId, hwnd: HWND, overlay_hwnd: HWND) -> Result<()> {
    let mut bridge = state();
    if bridge.windows.contains_key(&id) {
        return Err("A Win32 window already uses this ID.".into());
    }
    bridge.windows.insert(
        id,
        WindowState {
            hwnd: hwnd.0.addr(),
            overlay_hwnd: overlay_hwnd.0.addr(),
            overlay_screen_bounds: None,
            metrics: Metrics::EMPTY,
            geometry_generation: 0,
            resize_queued: false,
            repaint: false,
            opened: false,
            closing: false,
            frames: FramePacing::default(),
        },
    );
    Ok(())
}

pub(crate) fn opened(id: WindowId, sidebar_material: bool) -> bool {
    let mut bridge = state();
    let Some(window) = bridge.windows.get_mut(&id) else {
        return false;
    };
    window.opened = true;
    EVENTS.send(AppEvent::Opened { id, metrics: window.metrics, sidebar_material })
}

pub(crate) fn hwnd(id: Option<WindowId>) -> Option<HWND> {
    let bridge = state();
    let active = |window: &&WindowState| window.opened && !window.closing;
    let window = if let Some(id) = id {
        bridge.windows.get(&id).filter(active)?
    } else {
        let mut windows = bridge.windows.values().filter(active);
        let window = windows.next()?;
        if windows.next().is_some() {
            return None;
        }
        window
    };
    Some(HWND(without_provenance_mut(window.hwnd)))
}

pub(crate) fn overlay_hwnd(id: Option<WindowId>) -> Option<HWND> {
    let bridge = state();
    let active = |window: &&WindowState| window.opened && !window.closing && window.overlay_hwnd != 0;
    let window = if let Some(id) = id {
        bridge.windows.get(&id).filter(active)?
    } else {
        let mut windows = bridge.windows.values().filter(active);
        let window = windows.next()?;
        if windows.next().is_some() {
            return None;
        }
        window
    };
    Some(HWND(without_provenance_mut(window.overlay_hwnd)))
}

pub(crate) fn update_overlay_screen_bounds(id: WindowId, bounds: Option<[f64; 4]>) {
    let mut bridge = state();
    if let Some(window) = bridge.windows.get_mut(&id).filter(|window| !window.closing) {
        window.overlay_screen_bounds = bounds;
    }
}

pub(crate) fn overlay_screen_bounds(id: WindowId) -> Option<[f64; 4]> {
    state()
        .windows
        .get(&id)
        .filter(|window| window.opened && !window.closing)
        .and_then(|window| window.overlay_screen_bounds)
}

pub(crate) fn begin_close(id: WindowId) -> bool {
    let mut bridge = state();
    let Some(window) = bridge.windows.get_mut(&id) else {
        return false;
    };
    window.closing = true;
    window.opened && EVENTS.send(AppEvent::Closing(id))
}

pub(crate) fn detach(id: WindowId, hwnd: HWND) {
    let mut bridge = state();
    if bridge
        .windows
        .get(&id)
        .is_some_and(|window| window.hwnd == hwnd.0.addr())
        && bridge
            .windows
            .remove(&id)
            .is_some_and(|window| window.opened)
    {
        EVENTS.send(AppEvent::Closed(id));
    }
}

pub(crate) fn update_metrics(id: WindowId, mut next: Metrics, repaint: bool) {
    let mut bridge = state();
    let Some(window) = bridge.windows.get_mut(&id).filter(|window| !window.closing) else {
        return;
    };
    let geometry_changed = repaint || window.metrics.changed(next);
    if geometry_changed {
        window.geometry_generation = window.geometry_generation.saturating_add(1);
    }
    next.geometry_generation = window.geometry_generation;
    let previous = std::mem::replace(&mut window.metrics, next);
    if window.opened {
        window.repaint |= repaint;
        if geometry_changed && !window.resize_queued {
            window.resize_queued = EVENTS.send(AppEvent::Window(id, Event::Resize { id, metrics: next }));
        }
        if previous.focused != next.focused {
            EVENTS.send(AppEvent::Window(id, Event::Focus(next.focused)));
        }
    }
}

// Resolve the snapshot on the worker so continuous resizing cannot queue a stream of stale sizes.
pub(crate) fn take_resize(id: WindowId, fallback: Metrics) -> (Metrics, bool) {
    let mut bridge = state();
    let Some(window) = bridge.windows.get_mut(&id) else {
        return (fallback, false);
    };
    window.resize_queued = false;
    (window.metrics, std::mem::take(&mut window.repaint))
}

pub(crate) fn pending_resize(id: WindowId) -> Option<Metrics> {
    state().windows.get(&id).filter(|window| window.resize_queued).map(|window| window.metrics)
}

pub(crate) fn send(id: WindowId, event: Event) {
    if state()
        .windows
        .get(&id)
        .is_some_and(|window| window.opened && !window.closing)
    {
        EVENTS.send(AppEvent::Window(id, event));
    }
}

pub(crate) fn request_frame(id: WindowId) -> Result<()> {
    let mut bridge = state();
    if bridge.application == 0 {
        return Err("The Win32 application is closed.".into());
    }
    let Some(window) = bridge.windows.get_mut(&id).filter(|window| window.opened && !window.closing) else {
        return Ok(());
    };
    if !window.frames.request(Instant::now()) {
        return Ok(());
    }
    let hwnd = HWND(without_provenance_mut(window.hwnd));
    // Wake the window thread once. While the timer runs, requests only extend its activity.
    if let Err(error) = unsafe { PostMessageW(Some(hwnd), REQUEST_FRAME, WPARAM(id as usize), LPARAM(0)) } {
        window.frames.suspend();
        return Err(error.into());
    }
    Ok(())
}

pub(crate) fn request_frame_from_worker(id: WindowId) -> Result<()> {
    let mut bridge = state();
    if bridge.application == 0 {
        return Err("The Win32 application is closed.".into());
    }
    let Some(window) = bridge.windows.get_mut(&id).filter(|window| window.opened && !window.closing) else {
        return Ok(());
    };
    let visible = window.metrics.visible;
    match window
        .frames
        .request_from_worker(id, Instant::now(), visible, drain_paused_frame)
    {
        WorkerFrameRequest::CoveredByQueued => Ok(()),
        WorkerFrameRequest::Immediate(queued) => {
            if !send_frame(id, Some(queued)) {
                window.frames.suspend();
            }
            Ok(())
        }
        WorkerFrameRequest::Deferred { wake_clock: false } => Ok(()),
        WorkerFrameRequest::Deferred { wake_clock: true } => {
            let hwnd = HWND(without_provenance_mut(window.hwnd));
            if let Err(error) = unsafe { PostMessageW(Some(hwnd), REQUEST_FRAME, WPARAM(id as usize), LPARAM(0)) } {
                window.frames.suspend();
                return Err(error.into());
            }
            Ok(())
        }
    }
}

pub(crate) fn request_resize_frame(id: WindowId) -> bool {
    let mut bridge = state();
    let Some(window) = bridge.windows.get_mut(&id).filter(|window| window.opened && !window.closing) else {
        return false;
    };
    window.frames.request(Instant::now());
    true
}

fn send_frame(id: WindowId, queued: Option<QueuedFrame>) -> bool {
    EVENTS.send(AppEvent::Window(id, Event::Frame {
        id,
        now: FRAME_CLOCK.elapsed().as_secs_f64() * 1000.0,
        _queued: queued,
    }))
}

fn drain_paused_frame(id: WindowId) {
    let _ = request_frame(id);
}

/// Returns false when the window timer can be stopped.
pub(crate) fn display_tick(id: WindowId) -> bool {
    let mut bridge = state();
    let Some(window) = bridge.windows.get_mut(&id).filter(|window| window.opened && !window.closing) else {
        return false;
    };
    match window.frames.tick(id, Instant::now(), drain_paused_frame) {
        DisplayTick::Pause => false,
        DisplayTick::Skip => true,
        DisplayTick::Send(queued) => {
            let sent = send_frame(id, Some(queued));
            if !sent {
                window.frames.suspend();
            }
            sent
        }
    }
}

pub(crate) fn suspend_frames(id: WindowId) {
    let mut bridge = state();
    let Some(window) = bridge.windows.get_mut(&id).filter(|window| window.opened && !window.closing) else {
        return;
    };
    if let SuspendTick::Send(queued) = window.frames.suspend_for_frame(id, drain_paused_frame) {
        if !send_frame(id, Some(queued)) {
            window.frames.suspend();
        }
    }
}

fn idempotent_action_tag(action: &AppAction) -> Option<(WindowId, u8)> {
    let AppAction::Window(id, inner) = action else {
        return None;
    };
    let tag = match inner {
        Action::Cursor(_) => 1,
        Action::TextInput { .. } => 2,
        Action::Accessibility(_) => 3,
        Action::DragRegions(_) => 4,
        Action::AccessibilityFocus(_) => 5,
        Action::DarkMode(_) => 6,
        Action::Menu(_) => 7,
        Action::OverlaySurface(_) => 8,
        Action::TitleBarHeight(_) => 9,
        _ => return None,
    };
    Some((*id, tag))
}

pub(crate) fn post(action: AppAction) -> Result<()> {
    let mut bridge = state();
    if bridge.application == 0 {
        return Err("The Win32 application is closed.".into());
    }
    // Coalesce idempotent per-window state snapshots in place so worker bursts cannot bloat `actions`.
    if let Some(key) = idempotent_action_tag(&action)
        && let Some(existing) = bridge
            .actions
            .iter_mut()
            .rev()
            .find(|queued| idempotent_action_tag(queued) == Some(key))
    {
        *existing = action;
        return Ok(());
    }
    let hwnd = HWND(without_provenance_mut(bridge.application));
    bridge.actions.push_back(action);
    if let Err(error) = unsafe { PostMessageW(Some(hwnd), RUN_TASKS, WPARAM(0), LPARAM(0)) } {
        bridge.actions.pop_back();
        return Err(error.into());
    }
    Ok(())
}

pub(crate) fn take_action() -> Option<AppAction> {
    // Leave later commands queued so a modal file dialog can dispatch them.
    state().actions.pop_front()
}
