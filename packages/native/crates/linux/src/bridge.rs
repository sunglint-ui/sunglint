//! State shared by the main thread, which owns the Wayland event loop, and the UI worker, which
//! renders. Every request on a window's surface is sent under this lock, so both threads agree on
//! the order. Lock order: bridge, then the event subscriber.

use std::collections::{HashMap, VecDeque};
use std::ffi::c_void;
use std::os::fd::OwnedFd;
use std::sync::{Condvar, LazyLock, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use sunglint_host_common::app_events::{AppEvent, AppEvents, WindowId};
use sunglint_host_common::frame_pacing::{DisplayTick, FramePacing, QueuedFrame, SuspendTick, WorkerFrameRequest};
use sunglint_host_common::window_metrics::{Metrics, TitleBar};
use sunglint_napi_common::node_api::Result;
use sunglint_napi_common::wayland_surface::WaylandSurface;
use wayland_client::protocol::{wl_compositor::WlCompositor, wl_output::WlOutput, wl_surface::WlSurface};
use wayland_client::{Connection, Proxy, QueueHandle};
use wayland_protocols::wp::fractional_scale::v1::client::wp_fractional_scale_v1::WpFractionalScaleV1;
use wayland_protocols::wp::viewporter::client::{wp_viewport::WpViewport, wp_viewporter::WpViewporter};
use wayland_protocols::xdg::decoration::zv1::client::{
    zxdg_decoration_manager_v1::ZxdgDecorationManagerV1,
    zxdg_toplevel_decoration_v1::{Mode, ZxdgToplevelDecorationV1},
};
use wayland_protocols::xdg::shell::client::{xdg_surface::XdgSurface, xdg_toplevel::XdgToplevel, xdg_wm_base::XdgWmBase};
use wayland_protocols_wlr::layer_shell::v1::client::{
    zwlr_layer_shell_v1::{Layer, ZwlrLayerShellV1},
    zwlr_layer_surface_v1::{Anchor, KeyboardInteractivity, ZwlrLayerSurfaceV1},
};

use crate::accessibility::WindowInfo;
use crate::app::{self, AppAction, AppHost};
use crate::atspi;
use crate::events::{Caption, Event};
use crate::frame::{BAR_HEIGHT, BUTTON_WIDTH, CaptionButton};
use crate::overlay::{Overlay, Popup};
use crate::overlay_state::{OverlayState, Place, Request};
use crate::placement::Placement;
use crate::surface_state::SurfaceState;

pub(crate) static EVENTS: AppEvents<Event> = AppEvents::new(app::stop);

/// Compositors answer a visible window within a refresh. One that stays silent this long shows
/// the window nowhere, so the application carries on without drawing.
const HIDDEN_AFTER: Duration = Duration::from_millis(250);

/// The compositor says where a popup goes within a fraction of a millisecond. The worker waits this long for it, so
/// that a menu opens without a frame of delay, and one that moves in every frame does not lose every second one.
const ANSWERS_WITHIN: Duration = Duration::from_millis(4);
static ANSWERED: Condvar = Condvar::new();

/// Who draws the window's frame, and what kind of surface it is.
#[derive(Clone)]
pub(crate) enum Kind {
    /// The compositor, or else we.
    Framed,
    /// The application, except for the caption buttons.
    Frameless,
    /// Nobody. It opens beside its tray icon.
    Tray(TrayPlace),
}

#[derive(Clone)]
pub(crate) struct TrayPlace {
    pub output: Option<WlOutput>,
    pub placement: Placement,
}

/// What makes a surface a window. Every mapping gets its own.
pub(crate) enum Role {
    Toplevel { xdg_surface: XdgSurface, toplevel: XdgToplevel, decoration: Option<ZxdgToplevelDecorationV1> },
    /// Part of the desktop, at a place we choose.
    Layer(ZwlrLayerSurfaceV1),
}

impl Role {
    fn destroy(&self) {
        match self {
            Self::Toplevel { xdg_surface, toplevel, decoration } => {
                if let Some(decoration) = decoration {
                    decoration.destroy();
                }
                toplevel.destroy();
                xdg_surface.destroy();
            }
            Self::Layer(layer) => layer.destroy(),
        }
    }

    fn ack(&self, serial: u32) {
        match self {
            Self::Toplevel { xdg_surface, .. } => xdg_surface.ack_configure(serial),
            Self::Layer(layer) => layer.ack_configure(serial),
        }
    }

    fn toplevel(&self) -> Option<&XdgToplevel> {
        match self {
            Self::Toplevel { toplevel, .. } => Some(toplevel),
            Self::Layer(_) => None,
        }
    }
}

/// The parts of a window that outlive its mappings.
pub(crate) struct Proxies {
    pub surface: WlSurface,
    pub viewport: Option<WpViewport>,
    pub fractional_scale: Option<WpFractionalScaleV1>,
}

impl Proxies {
    fn destroy(&self) {
        if let Some(scale) = &self.fractional_scale {
            scale.destroy();
        }
        if let Some(viewport) = &self.viewport {
            viewport.destroy();
        }
        self.surface.destroy();
    }
}

/// What `xdg_toplevel.configure` reports besides the size.
#[derive(Clone, Copy, Default)]
pub(crate) struct ToplevelStates {
    pub focused: bool,
    pub maximized: bool,
    pub fullscreen: bool,
    pub tiled: bool,
    pub suspended: bool,
}

/// Which caption buttons the compositor can act on.
#[derive(Clone, Copy)]
pub(crate) struct Capabilities {
    pub minimize: bool,
    pub maximize: bool,
}

/// The parts of a window's frame that we draw and handle ourselves.
pub(crate) struct Chrome {
    pub size: [f64; 2],
    pub scale: f64,
    pub resizable: bool,
    pub buttons: Vec<CaptionButton>,
    pub button_height: f64,
    /// The whole bar moves the window, because no content is in it.
    pub own_bar: bool,
}

/// Tags the role objects, whose events may still be queued when a mapping ends.
#[derive(Clone, Copy)]
pub(crate) struct Mapping {
    pub id: WindowId,
    pub number: u32,
}

struct Window {
    title: String,
    kind: Kind,
    /// The compositor draws a title bar. GNOME, for one, never does.
    decorated: bool,
    capabilities: Capabilities,
    controls_visible: bool,
    /// What the application asked for, or zero. Only for a window without a title bar.
    title_bar_height: f64,
    hovered: Option<CaptionButton>,
    /// What the UI last heard.
    caption: Caption,
    dark: bool,
    proxies: Proxies,
    role: Option<Role>,
    surface: SurfaceState,
    /// Set once the application draws overlays beyond this window.
    overlay: Option<Overlay>,
    states: ToplevelStates,
    metrics: Metrics,
    geometry_generation: u64,
    resize_queued: bool,
    opened: bool,
    closing: bool,
    /// The application let go of the window. Only the renderer still needs its surface.
    finished: bool,
    renderer: bool,
    frames: FramePacing,
    refresh: Duration,
    /// When to offer the next frame, while frames are wanted.
    clock: Option<Instant>,
    last_tick: Instant,
    presented_at: Instant,
}

impl Window {
    fn active(&self) -> bool {
        self.opened && !self.closing
    }

    fn overlay_waiting(&self) -> bool {
        self.overlay.as_ref().is_some_and(|overlay| overlay.state.waiting())
    }

    fn needs_repaint(&self) -> bool {
        self.surface.needs_repaint() || self.overlay.as_ref().is_some_and(|overlay| overlay.state.needs_repaint())
    }

    fn rendered(&self) -> bool {
        self.renderer || self.overlay.as_ref().is_some_and(|overlay| overlay.renderer)
    }

    fn step_overlay(&mut self, application: &Application, step: impl FnOnce(&mut OverlayState) -> Option<Request>) {
        if let Some(overlay) = &mut self.overlay {
            let request = step(&mut overlay.state);
            overlay.apply(application, self.role.as_ref(), request);
        }
    }

    /// Whether the bar above the content is ours to draw.
    fn own_bar(&self) -> bool {
        matches!(self.kind, Kind::Framed) && !self.decorated
    }

    fn frameless(&self) -> bool {
        matches!(self.kind, Kind::Frameless)
    }

    /// The caption buttons we draw, from left to right.
    fn buttons(&self) -> Vec<CaptionButton> {
        let ours = (self.frameless() && self.controls_visible) || self.own_bar();
        if !ours || self.states.fullscreen {
            return Vec::new();
        }
        let Capabilities { minimize, maximize } = self.capabilities;
        [(minimize, CaptionButton::Minimize), (maximize, CaptionButton::Maximize), (true, CaptionButton::Close)]
            .into_iter().filter_map(|(offered, button)| offered.then_some(button)).collect()
    }

    fn title_bar(&self, width: f64) -> TitleBar {
        if self.states.fullscreen || !(self.frameless() || self.own_bar()) {
            return TitleBar::EMPTY;
        }
        let controls = self.buttons().len() as f64 * BUTTON_WIDTH;
        let title_bar = TitleBar::from_controls(width, BAR_HEIGHT, &[[width - controls, 0.0, controls, BAR_HEIGHT]]);
        if self.frameless() { title_bar.fill_height(self.title_bar_height) } else { title_bar }
    }

    fn send_caption(&mut self, id: WindowId) {
        let caption = Caption { buttons: self.buttons(), hovered: self.hovered, maximized: self.states.maximized };
        if self.active() && (self.frameless() || self.own_bar()) && self.caption != caption {
            self.caption = caption.clone();
            EVENTS.send(AppEvent::Window(id, Event::Caption(caption)));
        }
    }

    fn read_metrics(&self) -> Metrics {
        let view = self.surface.view();
        let width = f64::from(view.size[0]);
        Metrics {
            width,
            height: f64::from(view.size[1]),
            scale: view.factor(),
            visible: self.surface.visible(),
            dark: self.dark,
            title_bar: self.title_bar(width),
            focused: self.states.focused,
            maximized: self.states.maximized,
            fullscreen: self.states.fullscreen,
            geometry_generation: self.geometry_generation,
            ..Metrics::EMPTY
        }
    }

    /// Tells the worker about any change it has not been told about.
    fn publish(&mut self, id: WindowId) {
        if self.closing {
            return;
        }
        let changed = self.metrics.changed(self.read_metrics());
        if changed {
            self.geometry_generation += 1;
        }
        let next = self.read_metrics();
        let previous = std::mem::replace(&mut self.metrics, next);
        if !self.opened {
            return;
        }
        self.describe(id);
        if (changed || self.needs_repaint()) && !self.resize_queued {
            self.resize_queued = EVENTS.send(AppEvent::Window(id, Event::Resize(id)));
        }
        if previous.focused != self.metrics.focused {
            EVENTS.send(AppEvent::Window(id, Event::Focus(self.metrics.focused)));
        }
        self.send_caption(id);
    }

    /// Tells assistive technologies what the window is like.
    fn describe(&self, id: WindowId) {
        let Metrics { width, height, focused, visible, .. } = self.metrics;
        atspi::window(id, WindowInfo { title: self.title.clone(), size: [width, height], active: focused, visible });
    }

    fn send_frame(&mut self, id: WindowId, queued: QueuedFrame) -> bool {
        let now = now_ms();
        let sent = EVENTS.send(AppEvent::Window(id, Event::Frame { id, now, queued }));
        if !sent {
            self.frames.suspend();
            self.clock = None;
        }
        sent
    }

    /// Offers a frame if one is due. Returns when to look again.
    fn run_clock(&mut self, id: WindowId, now: Instant) -> Option<Instant> {
        let mut due = self.clock?;
        if (self.surface.waiting() || self.overlay_waiting()) && self.surface.visible() {
            let hidden = self.presented_at + HIDDEN_AFTER;
            if now < hidden {
                return Some(hidden);
            }
            self.surface.throttle();
            if let Some(overlay) = &mut self.overlay {
                overlay.state.give_up();
            }
            self.publish(id);
        }
        if now < due {
            return Some(due);
        }
        if self.surface.visible() {
            due = match self.frames.tick(id, now, drain_paused_frame) {
                DisplayTick::Pause => {
                    self.clock = None;
                    return None;
                }
                // The worker is still busy with the last frame. Catch it soon after it finishes.
                DisplayTick::Skip => now + self.refresh / 8,
                DisplayTick::Send(queued) => {
                    if !self.send_frame(id, queued) {
                        return None;
                    }
                    self.last_tick = now;
                    now + self.refresh
                }
            };
            self.clock = Some(due);
        } else {
            self.clock = None;
            self.last_tick = now;
            if let SuspendTick::Send(queued) = self.frames.suspend_for_frame(id, drain_paused_frame) {
                self.send_frame(id, queued);
            }
        }
        self.clock
    }

    fn start_clock(&mut self, now: Instant) {
        self.clock = Some(now.max(self.last_tick + self.refresh));
    }
}

/// Who the application is to the desktop.
#[derive(Clone, Default)]
pub(crate) struct Identity {
    /// What people read.
    pub name: String,
    /// The name of its desktop entry, by which the desktop finds everything else about it.
    pub id: String,
    pub icon: Option<String>,
}

pub(crate) struct Application {
    pub identity: Identity,
    pub connection: Connection,
    pub queue: QueueHandle<AppHost>,
    pub wake: OwnedFd,
    pub compositor: WlCompositor,
    pub viewporter: Option<WpViewporter>,
    pub wm_base: XdgWmBase,
    pub decorations: Option<ZxdgDecorationManagerV1>,
    pub layer_shell: Option<ZwlrLayerShellV1>,
}

impl Application {
    fn map(&self, id: WindowId, window: &mut Window) {
        let mapping = Mapping { id, number: window.surface.mapping() };
        window.role = Some(match (&window.kind, &self.layer_shell) {
            (Kind::Tray(place), Some(shell)) => self.map_layer(shell, place, mapping, window),
            _ => self.map_toplevel(mapping, window),
        });
        window.proxies.surface.commit();
    }

    fn map_toplevel(&self, mapping: Mapping, window: &Window) -> Role {
        let xdg_surface = self.wm_base.get_xdg_surface(&window.proxies.surface, &self.queue, mapping);
        let toplevel = xdg_surface.get_toplevel(&self.queue, mapping);
        toplevel.set_title(window.title.clone());
        toplevel.set_app_id(self.identity.id.clone());
        let decoration = self.decorations.as_ref().map(|manager| {
            let decoration = manager.get_toplevel_decoration(&toplevel, &self.queue, mapping);
            decoration.set_mode(if matches!(window.kind, Kind::Framed) { Mode::ServerSide } else { Mode::ClientSide });
            decoration
        });
        // The new role starts without the state the window was hidden in.
        if window.states.maximized {
            toplevel.set_maximized();
        }
        if window.states.fullscreen {
            toplevel.set_fullscreen(None);
        }
        Role::Toplevel { xdg_surface, toplevel, decoration }
    }

    fn map_layer(&self, shell: &ZwlrLayerShellV1, place: &TrayPlace, mapping: Mapping, window: &Window) -> Role {
        let layer = shell.get_layer_surface(
            &window.proxies.surface, place.output.as_ref(), Layer::Top, self.identity.id.clone(), &self.queue, mapping,
        );
        let Placement { right, bottom, margin: [x, y], .. } = place.placement;
        let [width, height] = window.surface.view().size;
        layer.set_size(width, height);
        layer.set_anchor(if right { Anchor::Right } else { Anchor::Left } | if bottom { Anchor::Bottom } else { Anchor::Top });
        layer.set_margin(y, x, y, x);
        // Before version 4, a surface takes the keyboard always or never.
        layer.set_keyboard_interactivity(if layer.version() >= 4 {
            KeyboardInteractivity::OnDemand
        } else {
            KeyboardInteractivity::Exclusive
        });
        Role::Layer(layer)
    }

    fn unmap(&self, window: &mut Window) {
        window.step_overlay(self, OverlayState::parent_gone);
        // A surface must have no content when it gets its next role.
        window.proxies.surface.attach(None, 0, 0);
        window.proxies.surface.commit();
        if let Some(role) = window.role.take() {
            role.destroy();
        }
        // The worker can get here, and nothing else flushes for it.
        let _ = self.connection.flush();
    }

    fn wake(&self) {
        let _ = rustix::io::write(&self.wake, &1u64.to_ne_bytes());
    }
}

#[derive(Default)]
struct Bridge {
    application: Option<Application>,
    windows: HashMap<WindowId, Window>,
    actions: VecDeque<AppAction>,
    /// The desktop prefers dark colors.
    dark: bool,
}

static BRIDGE: LazyLock<Mutex<Bridge>> = LazyLock::new(|| Mutex::new(Bridge::default()));
static FRAME_CLOCK: LazyLock<Instant> = LazyLock::new(Instant::now);

/// The clock of frames and input, in milliseconds.
pub(crate) fn now_ms() -> f64 {
    FRAME_CLOCK.elapsed().as_secs_f64() * 1000.0
}

const CLOSED: &str = "The native application is closed.";

fn state() -> MutexGuard<'static, Bridge> {
    BRIDGE.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Bridge {
    fn active(&mut self, id: WindowId) -> Option<&mut Window> {
        self.windows.get_mut(&id).filter(|window| window.active())
    }

    /// Destroys the window once neither the application nor the renderer needs it.
    fn collect(&mut self, id: WindowId) {
        if self.windows.get(&id).is_some_and(|window| window.finished && !window.rendered())
            && let Some(mut window) = self.windows.remove(&id)
        {
            if let Some(overlay) = window.overlay.take() {
                overlay.destroy();
            }
            if let Some(role) = &window.role {
                role.destroy();
            }
            window.proxies.destroy();
            if let Some(application) = &self.application {
                let _ = application.connection.flush();
            }
        }
    }
}

// Application lifecycle, on the main thread.

pub(crate) fn attach_app(application: Application) -> Result<()> {
    let mut bridge = state();
    if bridge.application.is_some() {
        return Err("A native application is already running.".into());
    }
    bridge.application = Some(application);
    Ok(())
}

pub(crate) fn detach_app() {
    let mut bridge = state();
    bridge.application = None;
    bridge.actions.clear();
    // A renderer that is still alive keeps its window's surface.
    bridge.windows.retain(|_, window| window.rendered());
}

pub(crate) fn post(action: AppAction) -> Result<()> {
    let mut bridge = state();
    if bridge.application.is_none() {
        return Err(CLOSED.into());
    }
    bridge.actions.push_back(action);
    bridge.application.as_ref().unwrap().wake();
    Ok(())
}

pub(crate) fn take_action() -> Option<AppAction> {
    state().actions.pop_front()
}

// Window lifecycle, on the main thread.

pub(crate) fn attach(id: WindowId, title: String, kind: Kind, proxies: Proxies, size: [u32; 2]) {
    let now = Instant::now();
    let mut bridge = state();
    let dark = bridge.dark;
    bridge.windows.insert(id, Window {
        title,
        kind,
        decorated: false,
        capabilities: Capabilities { minimize: true, maximize: true },
        controls_visible: true,
        title_bar_height: 0.0,
        hovered: None,
        caption: Caption::default(),
        dark,
        proxies,
        role: None,
        surface: SurfaceState::new(size),
        overlay: None,
        states: ToplevelStates::default(),
        metrics: Metrics::EMPTY,
        geometry_generation: 0,
        resize_queued: false,
        opened: false,
        closing: false,
        finished: false,
        renderer: false,
        frames: FramePacing::default(),
        refresh: Duration::from_nanos(16_666_667),
        clock: None,
        last_tick: now,
        presented_at: now,
    });
}

pub(crate) fn identity() -> Identity {
    state().application.as_ref().map(|application| application.identity.clone()).unwrap_or_default()
}

/// Whether the window still has the role that an event is about.
pub(crate) fn mapped(Mapping { id, number }: Mapping) -> bool {
    state().windows.get(&id).is_some_and(|window| window.surface.mapping() == number)
}

pub(crate) fn exists(id: WindowId) -> bool {
    state().windows.contains_key(&id)
}

/// Windows the application has not let go of.
pub(crate) fn open_windows() -> Vec<WindowId> {
    state().windows.iter().filter(|(_, window)| !window.finished).map(|(&id, _)| id).collect()
}

pub(crate) fn toplevel(id: WindowId) -> Option<XdgToplevel> {
    let bridge = state();
    let window = bridge.windows.get(&id).filter(|window| !window.closing)?;
    window.role.as_ref()?.toplevel().cloned()
}

/// The surface, while it is a window that other programs may refer to.
pub(crate) fn exportable(id: WindowId) -> Option<WlSurface> {
    let bridge = state();
    let window = bridge.windows.get(&id).filter(|window| !window.closing)?;
    window.role.as_ref()?.toplevel()?;
    Some(window.proxies.surface.clone())
}

/// None when the compositor draws the whole frame.
pub(crate) fn chrome(id: WindowId) -> Option<Chrome> {
    let bridge = state();
    let window = bridge.windows.get(&id).filter(|window| window.frameless() || window.own_bar())?;
    let ToplevelStates { maximized, fullscreen, .. } = window.states;
    let view = window.surface.view();
    Some(Chrome {
        size: view.size.map(f64::from),
        scale: view.factor(),
        // Hyprland calls every window tiled, so let the compositor refuse.
        resizable: !(maximized || fullscreen),
        buttons: window.buttons(),
        button_height: window.title_bar(f64::from(view.size[0])).controls[3],
        own_bar: window.own_bar() && !fullscreen,
    })
}

fn update(id: WindowId, change: impl FnOnce(&mut Window)) {
    if let Some(window) = state().windows.get_mut(&id) {
        change(window);
        window.publish(id);
    }
}

pub(crate) fn set_hovered(id: WindowId, hovered: Option<CaptionButton>) {
    if let Some(window) = state().windows.get_mut(&id) {
        window.hovered = hovered;
        window.send_caption(id);
    }
}

pub(crate) fn set_controls_visible(id: WindowId, visible: bool) {
    update(id, |window| window.controls_visible = visible);
}

pub(crate) fn set_title_bar_height(id: WindowId, height: f64) {
    update(id, |window| window.title_bar_height = height);
}

/// Arrives before the configure it belongs to, which publishes it.
pub(crate) fn set_capabilities(Mapping { id, .. }: Mapping, capabilities: Capabilities) {
    if let Some(window) = state().windows.get_mut(&id) {
        window.capabilities = capabilities;
    }
}

/// Arrives before the configure it belongs to, which publishes it.
pub(crate) fn set_decorated(Mapping { id, number }: Mapping, decorated: bool) {
    if let Some(window) = state().windows.get_mut(&id).filter(|window| window.surface.mapping() == number) {
        window.decorated = decorated;
    }
}

pub(crate) fn set_dark(dark: bool) {
    let mut bridge = state();
    bridge.dark = dark;
    for (&id, window) in &mut bridge.windows {
        window.dark = dark;
        window.publish(id);
    }
}

pub(crate) fn show(id: WindowId) {
    let mut bridge = state();
    let Bridge { application: Some(application), windows, .. } = &mut *bridge else { return };
    if let Some(window) = windows.get_mut(&id) {
        if window.surface.show() {
            application.map(id, window);
        }
        window.publish(id);
    }
}

pub(crate) fn hide(id: WindowId) {
    let mut bridge = state();
    let Bridge { application: Some(application), windows, .. } = &mut *bridge else { return };
    if let Some(window) = windows.get_mut(&id) {
        if window.surface.hide() {
            application.unmap(window);
        }
        window.publish(id);
    }
}

/// Applies the next time the window appears.
pub(crate) fn place(id: WindowId, place: TrayPlace) {
    if let Some(window) = state().windows.get_mut(&id) {
        window.kind = Kind::Tray(place);
    }
}

/// A tray window exists from the start, and appears when the user asks for it. Returns false when there was
/// nobody to tell.
pub(crate) fn open_hidden(id: WindowId) -> bool {
    let mut bridge = state();
    let Some(window) = bridge.windows.get_mut(&id) else { return false };
    window.metrics = window.read_metrics();
    window.opened = true;
    let heard = EVENTS.send(AppEvent::Opened { id, metrics: window.metrics, sidebar_material: false });
    window.describe(id);
    heard
}

/// Only `xdg_toplevel` says itself whether it has the focus.
pub(crate) fn set_focused(id: WindowId, focused: bool) {
    update(id, |window| window.states.focused = focused);
}

/// Returns false when the first configure found nobody to tell.
pub(crate) fn configure(Mapping { id, number }: Mapping, serial: u32, size: [Option<u32>; 2], states: ToplevelStates) -> bool {
    let mut bridge = state();
    let Bridge { application, windows, .. } = &mut *bridge;
    let Some(window) = windows.get_mut(&id).filter(|window| window.surface.mapping() == number) else {
        return true;
    };
    let managed = states.maximized || states.fullscreen || states.tiled;
    window.surface.set_title_bar(if window.own_bar() { BAR_HEIGHT as u32 } else { 0 });
    window.surface.configure(number, serial, size, managed, states.suspended);
    window.states = states;
    if let Some(application) = application {
        window.step_overlay(application, OverlayState::revive);
    }
    window.publish(id);
    if window.opened || window.closing {
        return true;
    }
    window.surface.deliver();
    window.opened = true;
    let heard = EVENTS.send(AppEvent::Opened { id, metrics: window.metrics, sidebar_material: false });
    window.describe(id);
    window.send_caption(id);
    heard
}

pub(crate) fn set_scale(id: WindowId, scale: u32) {
    update(id, |window| window.surface.set_scale(scale));
}

pub(crate) fn set_refresh(id: WindowId, millihertz: i32) {
    if millihertz > 0
        && let Some(window) = state().windows.get_mut(&id)
    {
        let hertz = f64::from(millihertz) / 1000.0;
        window.refresh = Duration::from_secs_f64(1.0 / hertz);
        window.frames.set_frame_rate(hertz as f32);
    }
}

pub(crate) fn frame_done(Mapping { id, number }: Mapping) {
    if let Some(window) = state().windows.get_mut(&id) {
        window.surface.frame_done(number);
        window.publish(id);
        if window.clock.is_some() {
            window.clock = Some(Instant::now());
        }
    }
}

/// Lets a step of the overlays' state run on the main thread, if it is about the popup that is open.
fn popup_event(Popup { id, .. }: Popup, step: impl FnOnce(&mut OverlayState) -> Option<Request>) {
    let mut bridge = state();
    let Bridge { application: Some(application), windows, .. } = &mut *bridge else { return };
    if let Some(window) = windows.get_mut(&id) {
        window.step_overlay(application, step);
        window.publish(id);
    }
}

pub(crate) fn popup_placed(Popup { id, .. }: Popup, place: Place) {
    if let Some(overlay) = state().windows.get_mut(&id).and_then(|window| window.overlay.as_mut()) {
        overlay.heard = place;
    }
}

pub(crate) fn popup_answered(popup: Popup, number: u32) {
    popup_event(popup, |overlay| {
        overlay.answer(number);
        None
    });
}

pub(crate) fn popup_configured(popup: Popup, serial: u32) {
    let heard = state().windows.get(&popup.id).and_then(|window| Some(window.overlay.as_ref()?.heard));
    let Some(place) = heard else { return };
    popup_event(popup, |overlay| overlay.configure(popup.number, serial, place));
    ANSWERED.notify_all();
}

pub(crate) fn popup_dismissed(popup: Popup) {
    popup_event(popup, |overlay| overlay.dismiss(popup.number));
}

pub(crate) fn popup_shown(popup: Popup) {
    popup_event(popup, |overlay| {
        overlay.frame_done(popup.number);
        None
    });
    if let Some(window) = state().windows.get_mut(&popup.id).filter(|window| window.clock.is_some()) {
        window.clock = Some(Instant::now());
    }
}

/// Where the overlays' surface is, in the window's coordinates.
pub(crate) fn overlay_origin(id: WindowId) -> [f64; 2] {
    let origin = state().windows.get(&id).and_then(|window| Some(window.overlay.as_ref()?.state.origin()));
    origin.unwrap_or_default().map(f64::from)
}

/// Returns false when nobody will read the event.
pub(crate) fn input(id: WindowId, event: Event) -> bool {
    state().active(id).is_some() && EVENTS.send(AppEvent::Window(id, event))
}

pub(crate) fn scale(id: WindowId) -> f64 {
    state().windows.get(&id).map_or(1.0, |window| window.surface.view().factor())
}

/// Offers every due frame. Returns when to look again.
pub(crate) fn run_clocks() -> Option<Instant> {
    let now = Instant::now();
    state().windows.iter_mut()
        .filter(|(_, window)| window.active())
        .filter_map(|(&id, window)| window.run_clock(id, now))
        .min()
}

/// Returns false when the window can be finished right away, because nobody is using it.
pub(crate) fn begin_close(id: WindowId) -> bool {
    let mut bridge = state();
    let Some(window) = bridge.windows.get_mut(&id) else { return true };
    if window.closing {
        return true;
    }
    window.closing = true;
    window.surface.close();
    window.opened && EVENTS.send(AppEvent::Closing(id))
}

pub(crate) fn finish(id: WindowId) {
    let mut bridge = state();
    let Some(window) = bridge.windows.get_mut(&id).filter(|window| !window.finished) else { return };
    window.closing = true;
    window.finished = true;
    window.surface.close();
    if window.opened {
        atspi::close(id);
        EVENTS.send(AppEvent::Closed(id));
    }
    bridge.collect(id);
}

// UI worker.

pub(crate) fn take_resize(id: WindowId) -> (Metrics, bool) {
    let mut bridge = state();
    let Some(window) = bridge.windows.get_mut(&id) else { return (Metrics::EMPTY, false) };
    window.resize_queued = false;
    let overlay = window.overlay.as_mut().is_some_and(|overlay| overlay.state.deliver());
    (window.metrics, window.surface.deliver() || overlay)
}

pub(crate) fn pending_resize(id: WindowId) -> Option<Metrics> {
    let mut bridge = state();
    let window = bridge.windows.get_mut(&id).filter(|window| window.resize_queued)?;
    window.surface.deliver_changed();
    Some(window.metrics)
}

pub(crate) fn request_frame(id: WindowId) -> Result<()> {
    let mut bridge = state();
    if bridge.application.is_none() {
        return Err(CLOSED.into());
    }
    let now = Instant::now();
    let Some(window) = bridge.active(id) else { return Ok(()) };
    let ready = window.surface.ready() && !window.overlay_waiting();
    match window.frames.request_from_worker(id, now, ready, drain_paused_frame) {
        WorkerFrameRequest::CoveredByQueued | WorkerFrameRequest::Deferred { wake_clock: false } => {}
        WorkerFrameRequest::Immediate(queued) => {
            window.last_tick = now;
            window.send_frame(id, queued);
        }
        WorkerFrameRequest::Deferred { wake_clock: true } => {
            window.start_clock(now);
            bridge.application.as_ref().unwrap().wake();
        }
    }
    Ok(())
}

/// The worker finished a frame while a hidden window still owed one.
fn drain_paused_frame(id: WindowId) {
    let mut bridge = state();
    if let Some(window) = bridge.active(id) {
        window.frames.request(Instant::now());
        window.start_clock(Instant::now());
        if let Some(application) = &bridge.application {
            application.wake();
        }
    }
}

/// The room for overlays around the window, once known.
pub(crate) fn overlay_screen(id: WindowId) -> Option<Place> {
    state().windows.get_mut(&id)?.overlay.as_mut()?.state.screen()
}

/// Where the UI is about to draw its overlays, and which parts of that take the pointer.
pub(crate) fn place_overlay(id: WindowId, place: Option<Place>, input: &[Place]) {
    let mut bridge = state();
    let Bridge { application: Some(application), windows, .. } = &mut *bridge else { return };
    if let Some(window) = windows.get_mut(&id) {
        window.step_overlay(application, |overlay| overlay.place(place, input));
    }
}

/// The surface for overlays beyond the window, for one renderer at a time.
pub(crate) fn lend_overlay(id: WindowId) -> Result<WaylandSurface> {
    let mut bridge = state();
    let Bridge { application: Some(application), windows, .. } = &mut *bridge else { return Err(CLOSED.into()) };
    let window = windows.get_mut(&id).filter(|window| window.active()).ok_or("The window is not open.")?;
    if window.overlay.is_none() {
        let mut overlay = Overlay::new(id, application)?;
        if window.surface.mapped() {
            overlay.state.parent_shown();
        }
        window.overlay = Some(overlay);
    }
    Ok(WaylandSurface {
        id,
        display: application.connection.backend().display_ptr().cast::<c_void>(),
        surface: window.overlay.as_ref().unwrap().surface.id().as_ptr().cast::<c_void>(),
        retain: retain_overlay,
        begin: begin_overlay,
        end: end_overlay,
        release: release_overlay,
    })
}

unsafe extern "C" fn retain_overlay(id: WindowId) -> bool {
    state().active(id).and_then(|window| window.overlay.as_mut())
        .is_some_and(|overlay| !std::mem::replace(&mut overlay.renderer, true))
}

unsafe extern "C" fn begin_overlay(id: WindowId, _: u32, _: u32) -> bool {
    let pending = |bridge: &mut Bridge| {
        bridge.active(id).and_then(|window| window.overlay.as_ref()).is_some_and(|overlay| overlay.state.pending())
    };
    let (mut bridge, _) = ANSWERED.wait_timeout_while(state(), ANSWERS_WITHIN, pending).unwrap_or_else(PoisonError::into_inner);
    let Bridge { application: Some(application), windows, .. } = &mut *bridge else { return false };
    let Some(window) = windows.get_mut(&id).filter(|window| window.active()) else { return false };
    let Some(overlay) = &mut window.overlay else { return false };
    let Some(commit) = overlay.state.begin() else {
        window.publish(id);
        return false;
    };
    overlay.send(application, commit);
    window.surface.hold(true);
    true
}

unsafe extern "C" fn end_overlay(id: WindowId, presented: bool) {
    let mut bridge = state();
    let Bridge { application: Some(application), windows, .. } = &mut *bridge else { return };
    let Some(window) = windows.get_mut(&id) else { return };
    if presented {
        window.presented_at = Instant::now();
    }
    window.step_overlay(application, |overlay| overlay.end(presented));
    if window.surface.hold(false) {
        application.unmap(window);
    }
    window.publish(id);
}

unsafe extern "C" fn release_overlay(id: WindowId) {
    let mut bridge = state();
    if let Some(overlay) = bridge.windows.get_mut(&id).and_then(|window| window.overlay.as_mut()) {
        overlay.renderer = false;
        bridge.collect(id);
    }
}

/// The window's surface, for one renderer at a time.
pub(crate) fn lend_surface(id: Option<WindowId>) -> Result<WaylandSurface> {
    let mut bridge = state();
    let Bridge { application: Some(application), windows, .. } = &mut *bridge else { return Err(CLOSED.into()) };
    let mut candidates = windows.iter().filter(|(key, window)| window.active() && id.is_none_or(|id| id == **key));
    let (Some((&id, window)), None) = (candidates.next(), candidates.next()) else {
        return Err("Pass an open window to the onscreen renderer.".into());
    };
    Ok(WaylandSurface {
        id,
        display: application.connection.backend().display_ptr().cast::<c_void>(),
        surface: window.proxies.surface.id().as_ptr().cast::<c_void>(),
        retain: retain_surface,
        begin: begin_commit,
        end: end_commit,
        release: release_surface,
    })
}

unsafe extern "C" fn retain_surface(id: WindowId) -> bool {
    state().active(id).is_some_and(|window| !std::mem::replace(&mut window.renderer, true))
}

unsafe extern "C" fn begin_commit(id: WindowId, width: u32, height: u32) -> bool {
    let mut bridge = state();
    let Bridge { application: Some(application), windows, .. } = &mut *bridge else { return false };
    let Some(window) = windows.get_mut(&id).filter(|window| window.active()) else { return false };
    let Some(commit) = window.surface.begin([width, height]) else { return false };
    let (proxies, Some(role)) = (&window.proxies, &window.role) else { return false };
    if let Some(serial) = commit.ack {
        role.ack(serial);
    }
    if let Some([width, height]) = commit.size.map(|size| size.map(|length| length as i32)) {
        if let Role::Toplevel { xdg_surface, .. } = role {
            xdg_surface.set_window_geometry(0, 0, width, height);
        }
        if let Some(viewport) = &proxies.viewport {
            viewport.set_destination(width, height);
        }
    }
    if let Some(number) = commit.frame {
        proxies.surface.frame(&application.queue, Mapping { id, number });
    }
    true
}

unsafe extern "C" fn end_commit(id: WindowId, presented: bool) {
    let mut bridge = state();
    let Bridge { application, windows, .. } = &mut *bridge;
    let Some(window) = windows.get_mut(&id) else { return };
    if presented {
        window.presented_at = Instant::now();
    }
    let unmap = window.surface.end(presented);
    if let Some(application) = application {
        if unmap {
            application.unmap(window);
        } else if window.surface.mapped() {
            window.step_overlay(application, OverlayState::parent_shown);
        }
    }
    window.publish(id);
}

unsafe extern "C" fn release_surface(id: WindowId) {
    let mut bridge = state();
    if let Some(window) = bridge.windows.get_mut(&id) {
        window.renderer = false;
        bridge.collect(id);
    }
}
