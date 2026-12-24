//! The Wayland connection and its event loop, on the application's main thread.

use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::os::fd::{AsFd, OwnedFd};
use std::rc::Rc;
use std::time::{Duration, Instant};

use sunglint_host_common::app_events::{AppEvent, Visibility, WindowId, WindowSpec, WindowState};
use sunglint_host_common::drag_regions::DragRegions;
use sunglint_host_common::notification::Notification;
use sunglint_napi_common::node_api::Result;
use rustix::event::{EventfdFlags, PollFd, PollFlags, Timespec, eventfd, poll};
use wayland_client::backend::{ObjectId, WaylandError};
use wayland_client::protocol::{
    wl_callback::{self, WlCallback},
    wl_compositor::WlCompositor,
    wl_data_device_manager::WlDataDeviceManager,
    wl_output::{self, WlOutput},
    wl_registry::{self, WlRegistry},
    wl_seat::WlSeat,
    wl_shm::WlShm,
    wl_surface::{self, WlSurface},
};
use wayland_client::{Connection, Dispatch, EventQueue, Proxy, QueueHandle, WEnum, delegate_noop};
use wayland_protocols::wp::cursor_shape::v1::client::{
    wp_cursor_shape_device_v1::WpCursorShapeDeviceV1, wp_cursor_shape_manager_v1::WpCursorShapeManagerV1,
};
use wayland_protocols::wp::fractional_scale::v1::client::{
    wp_fractional_scale_manager_v1::WpFractionalScaleManagerV1,
    wp_fractional_scale_v1::{self, WpFractionalScaleV1},
};
use wayland_protocols::wp::text_input::zv3::client::zwp_text_input_manager_v3::ZwpTextInputManagerV3;
use wayland_protocols::wp::viewporter::client::{wp_viewport::WpViewport, wp_viewporter::WpViewporter};
use wayland_protocols::xdg::decoration::zv1::client::{
    zxdg_decoration_manager_v1::ZxdgDecorationManagerV1,
    zxdg_toplevel_decoration_v1::{self, ZxdgToplevelDecorationV1},
};
use wayland_protocols::xdg::foreign::zv2::client::{
    zxdg_exported_v2::{self, ZxdgExportedV2},
    zxdg_exporter_v2::ZxdgExporterV2,
};
use wayland_protocols::xdg::shell::client::{
    xdg_surface::{self, XdgSurface},
    xdg_toplevel::{self, XdgToplevel},
    xdg_wm_base::{self, XdgWmBase},
};
use wayland_protocols::xdg::xdg_output::zv1::client::{
    zxdg_output_manager_v1::ZxdgOutputManagerV1,
    zxdg_output_v1::{self, ZxdgOutputV1},
};
use wayland_protocols_wlr::layer_shell::v1::client::{
    zwlr_layer_shell_v1::ZwlrLayerShellV1,
    zwlr_layer_surface_v1::{self, ZwlrLayerSurfaceV1},
};

use crate::atspi;
use crate::bridge::{self, Application, Capabilities, EVENTS, Identity, Kind, Mapping, Proxies, ToplevelStates, TrayPlace};
use crate::clipboard;
use crate::cursor::Cursor;
use crate::drag::Drags;
use crate::frame::{CaptionButton, Command, Edge, Layout};
use crate::ime::Field;
use crate::menu::Shortcuts;
use crate::notifications;
use crate::overlay::OverlayOf;
use crate::placement::{Placement, Screen};
use crate::portal;
use crate::seat::{SeatId, Seats};
use crate::surface_state::SCALE_ONE;
use crate::tray::Tray;

/// The part of a screen that a maximized window covers at least, beside panels and gaps.
const MAXIMIZED_COVERS: f64 = 0.6;

/// The longest time between the two effects of one click on a tray icon.
const ONE_CLICK: Duration = Duration::from_millis(300);

pub(crate) enum AppAction {
    Create(WindowSpec),
    Close(WindowId),
    FinishClose(WindowId),
    Visibility(WindowId, Visibility),
    State(WindowId, WindowState),
    Cursor(WindowId, Cursor),
    Editor(WindowId, Option<Field>),
    Menu(WindowId, Shortcuts),
    DragRegions(WindowId, DragRegions),
    ControlsVisible(WindowId, bool),
    TitleBarHeight(WindowId, f64),
    Portal(WindowId, portal::Request),
    Notify(Notification),
    /// The user clicked the icon, at this place on the screen.
    Tray(WindowId, [i32; 2]),
    /// The names of dragged files have arrived.
    FilesNamed(u32, Vec<String>),
    Stop,
}

#[derive(Default)]
pub(crate) struct Globals {
    pub compositor: Option<WlCompositor>,
    pub shm: Option<WlShm>,
    pub cursor_shapes: Option<WpCursorShapeManagerV1>,
    pub data_devices: Option<WlDataDeviceManager>,
    pub text_inputs: Option<ZwpTextInputManagerV3>,
    exporter: Option<ZxdgExporterV2>,
    wm_base: Option<XdgWmBase>,
    decorations: Option<ZxdgDecorationManagerV1>,
    layer_shell: Option<ZwlrLayerShellV1>,
    logical_outputs: Option<ZxdgOutputManagerV1>,
    viewporter: Option<WpViewporter>,
    fractional_scale: Option<WpFractionalScaleManagerV1>,
}

struct Output {
    proxy: WlOutput,
    /// The registry's name for this output.
    name: u32,
    scale: i32,
    refresh: i32,
    /// In pixels. A rotated screen reports its sides the other way around.
    size: [i32; 2],
    logical: Option<ZxdgOutputV1>,
    screen: Screen,
}

impl Output {
    fn describe(&mut self, manager: &ZxdgOutputManagerV1, queue: &QueueHandle<AppHost>) {
        self.logical.get_or_insert_with(|| manager.get_xdg_output(&self.proxy, queue, self.proxy.clone()));
    }

    fn release(&self) {
        if let Some(logical) = &self.logical {
            logical.destroy();
        }
        if self.proxy.version() >= 3 {
            self.proxy.release();
        }
    }
}

/// What a window hears from the compositor before `xdg_surface.configure` applies it.
pub(crate) struct HostWindow {
    size: [Option<u32>; 2],
    states: ToplevelStates,
    outputs: Vec<ObjectId>,
    fractional: bool,
    /// The application hid it.
    pub hidden: bool,
    pub cursor: Cursor,
    pub editor: Option<Field>,
    pub shortcuts: Shortcuts,
    drag_regions: DragRegions,
    parent: Parent,
    /// The size the application asked for.
    requested: [u32; 2],
    tray: Option<TrayIcon>,
}

struct TrayIcon {
    _icon: Tray,
    /// The window had the focus when we last looked.
    focused: bool,
    /// When it closed because the focus went elsewhere.
    dismissed: Option<Instant>,
}

/// A name for the window that other programs understand, so that their dialogs stay on top of it.
#[derive(Default)]
enum Parent {
    #[default]
    None,
    /// The compositor has not answered. Holds what waits for the name.
    Asked(Exported, Vec<portal::Request>),
    Named { _surface: Exported, name: String },
}

struct Exported(ZxdgExportedV2);

impl Drop for Exported {
    fn drop(&mut self) {
        self.0.destroy();
    }
}

impl HostWindow {
    /// The parts of the frame that we handle.
    pub fn with_layout<T>(&self, target: Target, read: impl FnOnce(&Layout) -> T) -> T {
        let Some(chrome) = bridge::chrome(target.window).filter(|_| !target.overlay) else {
            return read(&Layout { size: [0.0; 2], resizable: false, buttons: &[], button_height: 0.0, moves: &|_| false });
        };
        let moves = |position: [f64; 2]| {
            (chrome.own_bar && position[1] < crate::frame::BAR_HEIGHT)
                || self.drag_regions.contains(position, chrome.size, chrome.scale)
        };
        read(&Layout {
            size: chrome.size,
            resizable: chrome.resizable,
            buttons: &chrome.buttons,
            button_height: chrome.button_height,
            moves: &moves,
        })
    }
}

/// The surface of a window that input is on.
#[derive(Clone, Copy)]
pub(crate) struct Target {
    pub window: WindowId,
    /// It is the one for overlays, which may be anywhere in the window or around it.
    overlay: bool,
}

impl Target {
    /// Where a point on the surface is in the window.
    pub fn in_window(self, [x, y]: [f64; 2]) -> [f64; 2] {
        let [left, top] = if self.overlay { bridge::overlay_origin(self.window) } else { [0.0; 2] };
        [x + left, y + top]
    }
}

/// State the event queue dispatches into.
pub(crate) struct AppHost {
    connection: Connection,
    pub globals: Globals,
    pub seats: Seats,
    pub drags: Drags,
    outputs: Vec<Output>,
    pub windows: HashMap<WindowId, HostWindow>,
    foreground: bool,
    stopping: bool,
}

struct EventLoop {
    connection: Connection,
    queue: RefCell<EventQueue<AppHost>>,
    wake: OwnedFd,
    host: RefCell<AppHost>,
    running: Cell<bool>,
}

thread_local! {
    static EVENT_LOOP: RefCell<Option<Rc<EventLoop>>> = const { RefCell::new(None) };
}

fn current() -> Option<Rc<EventLoop>> {
    EVENT_LOOP.with(|slot| slot.borrow().clone())
}

pub(crate) fn init(identity: Identity) -> Result<()> {
    if current().is_some() {
        return Err("A native application is already running.".into());
    }
    let connection = Connection::connect_to_env()
        .map_err(|error| format!("Could not connect to a Wayland compositor: {error}. Sunglint needs a Wayland session."))?;
    let mut queue = connection.new_event_queue();
    connection.display().get_registry(&queue.handle(), ());
    let mut host = AppHost {
        connection: connection.clone(),
        globals: Globals::default(),
        seats: Seats::default(),
        drags: Drags::default(),
        outputs: Vec::new(),
        windows: HashMap::new(),
        foreground: false,
        stopping: false,
    };
    let appearance = portal::follow_color_scheme();
    // The first answer lists the globals. The second describes the outputs and seats bound from that list.
    for _ in 0..2 {
        queue.roundtrip(&mut host)?;
    }
    let (Some(compositor), Some(wm_base)) = (&host.globals.compositor, &host.globals.wm_base) else {
        return Err("The Wayland compositor does not support application windows (xdg_wm_base).".into());
    };
    if let Some(manager) = &host.globals.data_devices {
        clipboard::attach(&connection, &queue.handle(), manager);
    }
    host.seats.equip(&host.globals, &queue.handle());
    let wake = eventfd(0, EventfdFlags::CLOEXEC | EventfdFlags::NONBLOCK)?;
    atspi::start(identity.name.clone());
    bridge::attach_app(Application {
        identity,
        connection: connection.clone(),
        queue: queue.handle(),
        wake: wake.try_clone()?,
        compositor: compositor.clone(),
        viewporter: host.globals.viewporter.clone(),
        wm_base: wm_base.clone(),
        decorations: host.globals.decorations.clone(),
        layer_shell: host.globals.layer_shell.clone(),
    })?;
    // Keeps the first window from flashing in the wrong colors. A portal that is slower than this
    // was not running yet, and its answer still arrives.
    let _ = appearance.recv_timeout(Duration::from_millis(100));
    // Vulkan may still use the display after the last window closed, so never disconnect.
    std::mem::forget(connection.clone());
    EVENT_LOOP.with(|slot| slot.replace(Some(Rc::new(EventLoop {
        connection,
        queue: RefCell::new(queue),
        wake,
        host: RefCell::new(host),
        running: Cell::new(false),
    }))));
    Ok(())
}

pub(crate) fn run() -> Result<()> {
    let event_loop = current().ok_or("Initialize and run the application on the same thread.")?;
    event_loop.running.set(true);
    let result = event_loop.run();
    event_loop.running.set(false);
    finish();
    result
}

/// Safe on any thread. Elsewhere than on the main thread it only asks.
pub(crate) fn stop() {
    match current() {
        Some(event_loop) if !event_loop.running.get() => finish(),
        _ => {
            let _ = bridge::post(AppAction::Stop);
        }
    }
}

fn finish() {
    bridge::detach_app();
    clipboard::detach();
    EVENT_LOOP.with(|slot| slot.take());
    EVENTS.finish();
}

impl EventLoop {
    fn run(&self) -> Result<()> {
        let mut queue = self.queue.borrow_mut();
        let mut host = self.host.borrow_mut();
        loop {
            queue.dispatch_pending(&mut host).map_err(|error| self.explain(error.to_string()))?;
            while let Some(action) = bridge::take_action() {
                host.action(action, &queue.handle());
            }
            host.update_foreground();
            host.dismiss_trays();
            if host.stopping && bridge::open_windows().is_empty() {
                let _ = self.connection.flush();
                return Ok(());
            }
            let deadline = [bridge::run_clocks(), host.repeat_keys()].into_iter().flatten().min();
            let blocked = match self.connection.flush() {
                Ok(()) => false,
                Err(WaylandError::Io(error)) if error.kind() == std::io::ErrorKind::WouldBlock => true,
                Err(error) => return Err(self.explain(error.to_string())),
            };
            // None means events arrived in the meantime.
            let Some(events) = queue.prepare_read() else { continue };
            let backend = self.connection.backend();
            let interest = if blocked { PollFlags::IN | PollFlags::OUT } else { PollFlags::IN };
            let mut fds = [PollFd::from_borrowed_fd(backend.poll_fd(), interest), PollFd::new(&self.wake, PollFlags::IN)];
            let timeout = deadline.map(|deadline| {
                let wait = deadline.saturating_duration_since(Instant::now());
                Timespec { tv_sec: wait.as_secs() as _, tv_nsec: wait.subsec_nanos() as _ }
            });
            match poll(&mut fds, timeout.as_ref()) {
                Ok(_) | Err(rustix::io::Errno::INTR) => {}
                Err(error) => return Err(error.into()),
            }
            let [wayland, wake] = fds.map(|fd| fd.revents());
            if !wake.is_empty() {
                let _ = rustix::io::read(self.wake.as_fd(), &mut [0u8; 8]);
            }
            // Vulkan reads the same socket on the worker, so there may be nothing left for us.
            if wayland.intersects(PollFlags::IN | PollFlags::HUP | PollFlags::ERR) {
                match events.read() {
                    Ok(_) => {}
                    Err(WaylandError::Io(error)) if error.kind() == std::io::ErrorKind::WouldBlock => {}
                    Err(error) => return Err(self.explain(error.to_string())),
                }
            }
        }
    }

    fn explain(&self, error: String) -> Box<dyn std::error::Error> {
        match self.connection.protocol_error() {
            Some(error) => format!(
                "The Wayland compositor rejected a request: {} (error {} on {}).",
                error.message, error.code, error.object_interface,
            ),
            None => format!("Lost the connection to the Wayland compositor: {error}."),
        }
        .into()
    }
}

impl AppHost {
    fn action(&mut self, action: AppAction, queue: &QueueHandle<Self>) {
        match action {
            AppAction::Create(spec) => {
                let id = spec.id;
                if let Err(error) = self.create_window(spec, queue) {
                    EVENTS.send(AppEvent::OpenFailed(id, error.to_string()));
                }
            }
            AppAction::Close(id) => self.close(id),
            AppAction::FinishClose(id) => self.finish_window(id),
            AppAction::Visibility(id, Visibility::Hide) => self.hide(id),
            // Only the compositor moves the focus. It focuses a window it has just mapped.
            AppAction::Visibility(id, Visibility::Show | Visibility::Focus) => self.show(id),
            AppAction::State(id, state) => {
                if let Some(toplevel) = bridge::toplevel(id) {
                    match state {
                        WindowState::Minimize => toplevel.set_minimized(),
                        // Wayland has no request for this. Only the user can bring the window back.
                        WindowState::Unminimize => {}
                        WindowState::Maximize => toplevel.set_maximized(),
                        WindowState::Unmaximize => toplevel.unset_maximized(),
                        WindowState::EnterFullscreen => toplevel.set_fullscreen(None),
                        WindowState::ExitFullscreen => toplevel.unset_fullscreen(),
                    }
                }
            }
            AppAction::Cursor(id, cursor) => {
                if let Some(window) = self.windows.get_mut(&id).filter(|window| window.cursor != cursor) {
                    window.cursor = cursor;
                    self.seats.show_cursor(&self.connection, id, cursor);
                }
            }
            AppAction::Editor(id, editor) => {
                if let Some(window) = self.windows.get_mut(&id) {
                    window.editor = editor;
                    self.seats.focus_field(id, self.field(id));
                }
            }
            AppAction::Menu(id, shortcuts) => {
                if let Some(window) = self.windows.get_mut(&id) {
                    window.shortcuts = shortcuts;
                }
            }
            AppAction::DragRegions(id, regions) => {
                if let Some(window) = self.windows.get_mut(&id) {
                    window.drag_regions = regions;
                }
            }
            AppAction::ControlsVisible(id, visible) => bridge::set_controls_visible(id, visible),
            AppAction::TitleBarHeight(id, height) => bridge::set_title_bar_height(id, height),
            AppAction::Portal(id, request) => self.ask_portal(id, request, queue),
            AppAction::Notify(notification) => notifications::show(notification, bridge::identity()),
            AppAction::Tray(id, click) => self.toggle_tray(id, click),
            AppAction::FilesNamed(drag, paths) => self.drags.named(drag, paths),
            AppAction::Stop => {
                self.stopping = true;
                for id in bridge::open_windows() {
                    self.finish_window(id);
                }
            }
        }
    }

    fn show(&mut self, id: WindowId) {
        if let Some(window) = self.windows.get_mut(&id) {
            window.hidden = false;
        }
        bridge::show(id);
        self.seats.focus_field(id, self.field(id));
    }

    fn hide(&mut self, id: WindowId) {
        if let Some(window) = self.windows.get_mut(&id) {
            window.hidden = true;
        }
        self.disown(id);
        self.seats.hide(id);
        bridge::hide(id);
        self.set_tray_focused(id, false);
    }

    fn toggle_tray(&mut self, id: WindowId, click: [i32; 2]) {
        let Some(window) = self.windows.get_mut(&id) else { return };
        let Some(tray) = &mut window.tray else { return };
        // A panel that takes the focus closes the window before it reports the click that was meant to do so.
        if tray.dismissed.take().is_some_and(|dismissed| dismissed.elapsed() < ONE_CLICK) {
            return;
        }
        if !window.hidden {
            return self.hide(id);
        }
        let screens: Vec<Screen> = self.outputs.iter().map(|output| output.screen).collect();
        let placement = Placement::beside(click, &screens, window.requested);
        let output = placement.screen.map(|index| self.outputs[index].proxy.clone());
        bridge::place(id, TrayPlace { output, placement });
        self.show(id);
    }

    pub fn target(&self, surface: &WlSurface) -> Option<Target> {
        let target = match (surface.data::<WindowId>(), surface.data::<OverlayOf>()) {
            (Some(&window), _) => Target { window, overlay: false },
            (_, Some(&OverlayOf(window))) => Target { window, overlay: true },
            _ => return None,
        };
        self.windows.contains_key(&target.window).then_some(target)
    }

    /// Tray windows are not toplevels where that can be avoided, and only those know their focus.
    pub fn set_tray_focused(&mut self, id: WindowId, focused: bool) {
        if let Some(window) = self.windows.get_mut(&id).filter(|window| window.tray.is_some()) {
            window.states.focused = focused;
            bridge::set_focused(id, focused);
        }
    }

    /// A tray window goes away when the user turns to something else, but not to its own dialog.
    fn dismiss_trays(&mut self) {
        let left = self.windows.iter_mut().filter_map(|(&id, window)| {
            let focused = window.states.focused;
            let tray = window.tray.as_mut()?;
            let left = std::mem::replace(&mut tray.focused, focused) && !focused && !window.hidden && !portal::waiting(id);
            tray.dismissed = left.then(Instant::now).or(tray.dismissed);
            left.then_some(id)
        });
        for id in left.collect::<Vec<_>>() {
            self.hide(id);
        }
    }

    /// The focused control, as long as someone can see it.
    pub fn field(&self, id: WindowId) -> Option<Field> {
        self.windows.get(&id).filter(|window| !window.hidden).and_then(|window| window.editor)
    }

    pub fn command(&mut self, id: WindowId, seat: &WlSeat, command: Command) {
        let Some(toplevel) = bridge::toplevel(id) else { return };
        let maximized = self.windows.get(&id).is_some_and(|window| window.states.maximized);
        match command {
            Command::Move { serial } => toplevel._move(seat, serial),
            Command::Resize { serial, edge } => toplevel.resize(seat, serial, resize_edge(edge)),
            Command::Menu { serial, position: [x, y] } => toplevel.show_window_menu(seat, serial, x as i32, y as i32),
            Command::Press(CaptionButton::Minimize) => toplevel.set_minimized(),
            Command::Press(CaptionButton::Close) => self.request_close(id),
            Command::Press(CaptionButton::Maximize) | Command::ToggleMaximized if maximized => toplevel.unset_maximized(),
            Command::Press(CaptionButton::Maximize) | Command::ToggleMaximized => toplevel.set_maximized(),
        }
    }

    fn request_close(&mut self, id: WindowId) {
        if self.windows.get(&id).is_some_and(|window| window.tray.is_some()) {
            return self.hide(id);
        }
        if !EVENTS.send(AppEvent::CloseRequested(id)) {
            self.close(id);
        }
    }

    fn ask_portal(&mut self, id: WindowId, request: portal::Request, queue: &QueueHandle<Self>) {
        let Some(window) = self.windows.get_mut(&id) else { return };
        match &mut window.parent {
            Parent::Named { name, .. } => portal::send(id, name.clone(), request),
            Parent::Asked(_, waiting) => waiting.push(request),
            Parent::None => match (&self.globals.exporter, bridge::exportable(id)) {
                (Some(exporter), Some(surface)) => {
                    window.parent = Parent::Asked(Exported(exporter.export_toplevel(&surface, queue, id)), vec![request]);
                }
                _ => portal::send(id, String::new(), request),
            },
        }
    }

    /// The window is about to lose the role its name belongs to.
    fn disown(&mut self, id: WindowId) {
        let Some(window) = self.windows.get_mut(&id) else { return };
        if let Parent::Asked(_, waiting) = std::mem::take(&mut window.parent) {
            for request in waiting {
                portal::send(id, String::new(), request);
            }
        }
    }

    fn create_window(&mut self, spec: WindowSpec, queue: &QueueHandle<Self>) -> Result<()> {
        if self.stopping || bridge::exists(spec.id) {
            return Err("The application is stopping or the window ID is already in use.".into());
        }
        let compositor = self.globals.compositor.as_ref().ok_or("The Wayland compositor is missing.")?;
        let id = spec.id;
        let surface = compositor.create_surface(queue, id);
        let viewport = self.globals.viewporter.as_ref().map(|viewporter| viewporter.get_viewport(&surface, queue, ()));
        // Without a viewport the surface size follows the pixel size, so only scale 1 is correct.
        let fractional_scale = self.globals.fractional_scale.as_ref().filter(|_| viewport.is_some())
            .map(|manager| manager.get_fractional_scale(&surface, queue, id));
        let size = [spec.width, spec.height].map(|length| length.round() as u32);
        let tray_tooltip = spec.tray_tooltip.map(|tooltip| String::from_utf16_lossy(&tooltip));
        let tray = tray_tooltip.is_some();
        let kind = match (tray, spec.frameless) {
            (true, _) => Kind::Tray(TrayPlace { output: None, placement: Placement::UNKNOWN }),
            (false, true) => Kind::Frameless,
            (false, false) => Kind::Framed,
        };
        self.windows.insert(id, HostWindow {
            size: [None; 2],
            states: ToplevelStates::default(),
            outputs: Vec::new(),
            fractional: fractional_scale.is_some() || viewport.is_none(),
            hidden: tray,
            cursor: Cursor::default(),
            editor: None,
            shortcuts: Shortcuts::default(),
            drag_regions: DragRegions::default(),
            parent: Parent::None,
            requested: size,
            tray: tray_tooltip.map(|tooltip| {
                TrayIcon { _icon: Tray::new(id, bridge::identity(), tooltip), focused: false, dismissed: None }
            }),
        });
        let title = String::from_utf16_lossy(&spec.title);
        bridge::attach(id, title, kind, Proxies { surface, viewport, fractional_scale }, size);
        if !tray {
            bridge::show(id);
        } else if !bridge::open_hidden(id) {
            self.finish_window(id);
        }
        Ok(())
    }

    fn close(&mut self, id: WindowId) {
        if !bridge::begin_close(id) {
            self.finish_window(id);
        }
    }

    fn finish_window(&mut self, id: WindowId) {
        // Nobody waits any more for what still waits for the window's name.
        self.windows.remove(&id);
        self.seats.forget(id);
        self.drags.forget(id);
        portal::cancel(id);
        bridge::finish(id);
    }

    fn repeat_keys(&mut self) -> Option<Instant> {
        self.seats.repeat_keys(&self.windows)
    }

    /// Wayland reports focus per window only.
    fn update_foreground(&mut self) {
        let foreground = self.windows.values().any(|window| window.states.focused);
        if std::mem::replace(&mut self.foreground, foreground) != foreground {
            EVENTS.send(AppEvent::AppActive(foreground));
        }
    }

    /// Hyprland calls every window maximized, which stops applications from drawing shadows. Believe
    /// it only of a window that covers most of a screen.
    fn looks_maximized(&self, id: WindowId) -> bool {
        let Some(window) = self.windows.get(&id) else { return false };
        let [Some(width), Some(height)] = window.size else { return false };
        let area = |[width, height]: [f64; 2]| width * height;
        let screens = self.outputs.iter().filter(|output| window.outputs.contains(&output.proxy.id()));
        let smallest = screens.map(|output| area(output.size.map(f64::from))).min_by(f64::total_cmp);
        area([width, height].map(f64::from)) * bridge::scale(id).powi(2) >= MAXIMIZED_COVERS * smallest.unwrap_or(0.0)
    }

    fn update_outputs(&self, id: WindowId) {
        let Some(window) = self.windows.get(&id) else { return };
        let shown = || self.outputs.iter().filter(|output| window.outputs.contains(&output.proxy.id()));
        if !window.fractional
            && let Some(scale) = shown().map(|output| output.scale).max()
        {
            bridge::set_scale(id, scale.max(1) as u32 * SCALE_ONE);
        }
        if let Some(refresh) = shown().map(|output| output.refresh).max() {
            bridge::set_refresh(id, refresh);
        }
    }

    fn update_all_outputs(&self) {
        for &id in self.windows.keys() {
            self.update_outputs(id);
        }
    }
}

impl Dispatch<WlRegistry, ()> for AppHost {
    fn event(host: &mut Self, registry: &WlRegistry, event: wl_registry::Event, _: &(), _: &Connection, queue: &QueueHandle<Self>) {
        match event {
            wl_registry::Event::Global { name, interface, version } => match interface.as_str() {
                "wl_compositor" => host.globals.compositor = Some(registry.bind(name, version.min(5), queue, ())),
                "xdg_wm_base" => host.globals.wm_base = Some(registry.bind(name, version.min(6), queue, ())),
                "zxdg_decoration_manager_v1" => host.globals.decorations = Some(registry.bind(name, 1, queue, ())),
                "wp_viewporter" => host.globals.viewporter = Some(registry.bind(name, 1, queue, ())),
                "wp_fractional_scale_manager_v1" => {
                    host.globals.fractional_scale = Some(registry.bind(name, 1, queue, ()));
                }
                "wl_shm" => host.globals.shm = Some(registry.bind(name, 1, queue, ())),
                "wp_cursor_shape_manager_v1" => {
                    host.globals.cursor_shapes = Some(registry.bind(name, 1, queue, ()));
                }
                // Version 10 leaves some key repeats to the compositor.
                "wl_seat" => {
                    host.seats.add(SeatId(name), registry.bind(name, version.min(9), queue, SeatId(name)));
                    host.seats.equip(&host.globals, queue);
                }
                "wl_data_device_manager" => {
                    host.globals.data_devices = Some(registry.bind(name, version.min(3), queue, ()));
                }
                "zwp_text_input_manager_v3" => host.globals.text_inputs = Some(registry.bind(name, 1, queue, ())),
                "zwlr_layer_shell_v1" => host.globals.layer_shell = Some(registry.bind(name, version.min(4), queue, ())),
                "zxdg_output_manager_v1" => {
                    let manager = registry.bind(name, version.min(3), queue, ());
                    host.outputs.iter_mut().for_each(|output| output.describe(&manager, queue));
                    host.globals.logical_outputs = Some(manager);
                }
                "zxdg_exporter_v2" => host.globals.exporter = Some(registry.bind(name, 1, queue, ())),
                "wl_output" => {
                    let proxy = registry.bind(name, version.min(3), queue, ());
                    let screen = Screen { origin: [0; 2], size: [0; 2] };
                    let mut output = Output { proxy, name, scale: 1, refresh: 0, size: [0; 2], logical: None, screen };
                    if let Some(manager) = &host.globals.logical_outputs {
                        output.describe(manager, queue);
                    }
                    host.outputs.push(output);
                }
                _ => {}
            },
            wl_registry::Event::GlobalRemove { name } => {
                host.seats.remove(SeatId(name));
                host.outputs.retain(|output| {
                    let keep = output.name != name;
                    if !keep {
                        output.release();
                    }
                    keep
                });
                host.update_all_outputs();
            }
            _ => {}
        }
    }
}

impl Dispatch<WlOutput, ()> for AppHost {
    fn event(host: &mut Self, proxy: &WlOutput, event: wl_output::Event, _: &(), _: &Connection, _: &QueueHandle<Self>) {
        let Some(output) = host.outputs.iter_mut().find(|output| output.proxy == *proxy) else { return };
        match event {
            wl_output::Event::Mode { flags: WEnum::Value(flags), width, height, refresh } if flags.contains(wl_output::Mode::Current) => {
                output.refresh = refresh;
                output.size = [width, height];
            }
            wl_output::Event::Scale { factor } => output.scale = factor,
            wl_output::Event::Done => host.update_all_outputs(),
            _ => {}
        }
    }
}

/// Tagged with the output it describes.
impl Dispatch<ZxdgOutputV1, WlOutput> for AppHost {
    fn event(host: &mut Self, _: &ZxdgOutputV1, event: zxdg_output_v1::Event, proxy: &WlOutput, _: &Connection, _: &QueueHandle<Self>) {
        let Some(output) = host.outputs.iter_mut().find(|output| output.proxy == *proxy) else { return };
        match event {
            zxdg_output_v1::Event::LogicalPosition { x, y } => output.screen.origin = [x, y],
            zxdg_output_v1::Event::LogicalSize { width, height } => output.screen.size = [width, height],
            _ => {}
        }
    }
}

impl Dispatch<ZwlrLayerSurfaceV1, Mapping> for AppHost {
    fn event(
        host: &mut Self, _: &ZwlrLayerSurfaceV1, event: zwlr_layer_surface_v1::Event, mapping: &Mapping, _: &Connection,
        _: &QueueHandle<Self>,
    ) {
        let Some(states) = host.windows.get(&mapping.id).map(|window| window.states) else { return };
        match event {
            zwlr_layer_surface_v1::Event::Configure { serial, width, height } => {
                let size = [width, height].map(|length| Some(length).filter(|&length| length > 0));
                bridge::configure(*mapping, serial, size, states);
            }
            // Its screen is gone, for example.
            zwlr_layer_surface_v1::Event::Closed if bridge::mapped(*mapping) => host.hide(mapping.id),
            _ => {}
        }
    }
}

impl Dispatch<WlSurface, WindowId> for AppHost {
    fn event(host: &mut Self, _: &WlSurface, event: wl_surface::Event, &id: &WindowId, _: &Connection, _: &QueueHandle<Self>) {
        let Some(window) = host.windows.get_mut(&id) else { return };
        match event {
            wl_surface::Event::Enter { output } => window.outputs.push(output.id()),
            wl_surface::Event::Leave { output } => window.outputs.retain(|entered| *entered != output.id()),
            _ => return,
        }
        host.update_outputs(id);
    }
}

impl Dispatch<WpFractionalScaleV1, WindowId> for AppHost {
    fn event(
        _: &mut Self, _: &WpFractionalScaleV1, event: wp_fractional_scale_v1::Event, &id: &WindowId, _: &Connection,
        _: &QueueHandle<Self>,
    ) {
        if let wp_fractional_scale_v1::Event::PreferredScale { scale } = event {
            bridge::set_scale(id, scale);
        }
    }
}

impl Dispatch<XdgWmBase, ()> for AppHost {
    fn event(_: &mut Self, wm_base: &XdgWmBase, event: xdg_wm_base::Event, _: &(), _: &Connection, _: &QueueHandle<Self>) {
        if let xdg_wm_base::Event::Ping { serial } = event {
            wm_base.pong(serial);
        }
    }
}

impl Dispatch<XdgToplevel, Mapping> for AppHost {
    fn event(host: &mut Self, _: &XdgToplevel, event: xdg_toplevel::Event, mapping: &Mapping, _: &Connection, _: &QueueHandle<Self>) {
        let id = mapping.id;
        match event {
            xdg_toplevel::Event::Configure { width, height, states } => {
                let Some(window) = host.windows.get_mut(&id) else { return };
                window.size = [width, height].map(|length| u32::try_from(length).ok().filter(|&length| length > 0));
                window.states = read_states(&states);
                if window.states.maximized && !host.looks_maximized(id)
                    && let Some(window) = host.windows.get_mut(&id)
                {
                    window.states.maximized = false;
                }
            }
            xdg_toplevel::Event::WmCapabilities { capabilities } => {
                let offered = |capability: xdg_toplevel::WmCapabilities| {
                    capabilities.chunks_exact(4).any(|bytes| bytes == u32::from(capability).to_ne_bytes())
                };
                bridge::set_capabilities(*mapping, Capabilities {
                    minimize: offered(xdg_toplevel::WmCapabilities::Minimize),
                    maximize: offered(xdg_toplevel::WmCapabilities::Maximize),
                });
            }
            xdg_toplevel::Event::Close => host.request_close(id),
            _ => {}
        }
    }
}

impl Dispatch<ZxdgToplevelDecorationV1, Mapping> for AppHost {
    fn event(
        _: &mut Self, _: &ZxdgToplevelDecorationV1, event: zxdg_toplevel_decoration_v1::Event, mapping: &Mapping, _: &Connection,
        _: &QueueHandle<Self>,
    ) {
        if let zxdg_toplevel_decoration_v1::Event::Configure { mode } = event {
            bridge::set_decorated(*mapping, mode == WEnum::Value(zxdg_toplevel_decoration_v1::Mode::ServerSide));
        }
    }
}

impl Dispatch<ZxdgExportedV2, WindowId> for AppHost {
    fn event(
        host: &mut Self, exported: &ZxdgExportedV2, event: zxdg_exported_v2::Event, &id: &WindowId, _: &Connection,
        _: &QueueHandle<Self>,
    ) {
        let zxdg_exported_v2::Event::Handle { handle } = event else { return };
        let Some(window) = host.windows.get_mut(&id) else { return };
        // An answer about an earlier mapping may still be queued.
        window.parent = match std::mem::take(&mut window.parent) {
            Parent::Asked(current, waiting) if current.0 == *exported => {
                let name = format!("wayland:{handle}");
                for request in waiting {
                    portal::send(id, name.clone(), request);
                }
                Parent::Named { _surface: current, name }
            }
            other => other,
        };
    }
}

fn resize_edge(edge: Edge) -> xdg_toplevel::ResizeEdge {
    use xdg_toplevel::ResizeEdge;
    match edge {
        Edge(-1, -1) => ResizeEdge::TopLeft,
        Edge(-1, 1) => ResizeEdge::BottomLeft,
        Edge(-1, _) => ResizeEdge::Left,
        Edge(1, -1) => ResizeEdge::TopRight,
        Edge(1, 1) => ResizeEdge::BottomRight,
        Edge(1, _) => ResizeEdge::Right,
        Edge(_, -1) => ResizeEdge::Top,
        Edge(_, 1) => ResizeEdge::Bottom,
        Edge(..) => ResizeEdge::None,
    }
}

fn read_states(bytes: &[u8]) -> ToplevelStates {
    use xdg_toplevel::State;
    let mut states = ToplevelStates::default();
    for state in bytes.chunks_exact(4) {
        match State::try_from(u32::from_ne_bytes([state[0], state[1], state[2], state[3]])) {
            Ok(State::Activated) => states.focused = true,
            Ok(State::Maximized) => states.maximized = true,
            Ok(State::Fullscreen) => states.fullscreen = true,
            Ok(State::Suspended) => states.suspended = true,
            Ok(State::TiledLeft | State::TiledRight | State::TiledTop | State::TiledBottom) => states.tiled = true,
            _ => {}
        }
    }
    states
}

impl Dispatch<XdgSurface, Mapping> for AppHost {
    fn event(host: &mut Self, _: &XdgSurface, event: xdg_surface::Event, mapping: &Mapping, _: &Connection, _: &QueueHandle<Self>) {
        if let xdg_surface::Event::Configure { serial } = event
            && let Some(window) = host.windows.get(&mapping.id)
            && !bridge::configure(*mapping, serial, window.size, window.states)
        {
            host.finish_window(mapping.id);
        }
    }
}

/// The `wl_callback` that follows a content commit.
impl Dispatch<WlCallback, Mapping> for AppHost {
    fn event(_: &mut Self, _: &WlCallback, _: wl_callback::Event, mapping: &Mapping, _: &Connection, _: &QueueHandle<Self>) {
        bridge::frame_done(*mapping);
    }
}

delegate_noop!(AppHost: ignore WlCompositor);
delegate_noop!(AppHost: ignore WlShm);
// A cursor. Windows tag their surface with their ID.
delegate_noop!(AppHost: ignore WlSurface);
delegate_noop!(AppHost: ignore WpCursorShapeManagerV1);
delegate_noop!(AppHost: ignore WpCursorShapeDeviceV1);
delegate_noop!(AppHost: ignore WpViewporter);
delegate_noop!(AppHost: ignore WpViewport);
delegate_noop!(AppHost: ignore WpFractionalScaleManagerV1);
delegate_noop!(AppHost: ignore ZxdgDecorationManagerV1);
delegate_noop!(AppHost: ignore ZxdgExporterV2);
delegate_noop!(AppHost: ignore ZwlrLayerShellV1);
delegate_noop!(AppHost: ignore ZxdgOutputManagerV1);
