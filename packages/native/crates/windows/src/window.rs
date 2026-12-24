use std::cell::{Cell, RefCell};
use std::ffi::CStr;
use std::mem::size_of;
use std::ptr::{with_exposed_provenance, with_exposed_provenance_mut};
use std::rc::Rc;
use std::sync::OnceLock;
use std::time::Instant;

use windows::Win32::Foundation::{
    ERROR_CLASS_ALREADY_EXISTS, ERROR_SUCCESS, GetLastError, HINSTANCE, HWND, LPARAM, LRESULT,
    POINT, RECT, SetLastError, WPARAM,
};
use windows::Win32::Graphics::Gdi::{
    BLACK_BRUSH, BeginPaint, EndPaint, FillRect, GetMonitorInfoW, GetStockObject, HBRUSH,
    MONITOR_DEFAULTTONEAREST, MONITORINFO, MonitorFromWindow, PAINTSTRUCT, PtInRect, RDW_FRAME,
    RDW_INVALIDATE, RedrawWindow, ScreenToClient,
};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Registry::{HKEY_CURRENT_USER, RRF_RT_REG_DWORD, RegGetValueW};
use windows::Win32::System::SystemServices::{
    MK_CONTROL, MK_LBUTTON, MK_MBUTTON, MK_RBUTTON, MK_SHIFT, MK_XBUTTON1, MK_XBUTTON2,
};
use windows::Win32::UI::Controls::WM_MOUSELEAVE;
use windows::Win32::UI::HiDpi::*;
use windows::Win32::UI::Input::Ime::{IMN_OPENCANDIDATE, ISC_SHOWUICOMPOSITIONWINDOW};
use windows::Win32::UI::Input::KeyboardAndMouse::*;
use windows::Win32::UI::Input::Pointer::{
    GetPointerInfo, GetPointerInfoHistory, GetPointerPenInfo, GetPointerTouchInfo, GetPointerType,
    POINTER_FLAG_FIRSTBUTTON, POINTER_FLAG_SECONDBUTTON, POINTER_FLAG_THIRDBUTTON,
    POINTER_INFO, POINTER_PEN_INFO, POINTER_TOUCH_INFO,
};
use windows::Win32::UI::Input::Touch::{
    CloseGestureInfoHandle, GESTUREINFO, GID_ROTATE, GID_ZOOM, GetGestureInfo, HGESTUREINFO,
};
use windows::Win32::UI::Shell::{
    DragAcceptFiles, DragFinish, DragQueryFileW, DragQueryPoint, HDROP, ShellExecuteW,
};
use windows::Win32::UI::WindowsAndMessaging::*;
use windows::Win32::UI::WindowsAndMessaging::{
    PT_MOUSE, PT_PEN, PT_TOUCH, PT_TOUCHPAD,
};
use windows::core::{Error, PCWSTR, Result as WinResult, w};

use crate::accessibility::Accessibility;
use crate::accessibility_model::Node;
use crate::app;
use crate::app_events::{PointerState, Visibility, WindowId, WindowSpec, WindowState};
use crate::bridge;
use crate::caption_press::CaptionPress;
use crate::chrome::{self, CaptionButton, CaptionState};
use crate::desktop::{DesktopEvent, FileDialog, MenuSnapshot};
use crate::dialogs::FileDialogs;
use crate::drag_regions::DragRegions;
use crate::events::{Event, Metrics};
use crate::input::{Bounds, TextInput, held};
use crate::menu::MenuCommands;
use crate::node_api::Result;
use crate::overlay::{self, OverlayHost, OverlaySurfaceUpdate};
use crate::tray::{self, Tray};
use crate::window_metrics::TitleBar;

const WINDOW_CLASS: PCWSTR = w!("Sunglint.Win32");
const FRAME_TIMER: usize = 1;

pub(crate) fn load_app_icon(instance: HINSTANCE) -> WinResult<HICON> {
    // Bun's `--windows-icon` embeds the application icon as RT_GROUP_ICON resource ID 1.
    if let Ok(icon) = unsafe { LoadIconW(Some(instance), PCWSTR(1 as *const u16)) } {
        return Ok(icon);
    }
    unsafe { LoadIconW(None, IDI_APPLICATION) }
}

#[derive(Clone, Copy, PartialEq)]
struct ClientArea {
    width: i32,
    height: i32,
    scale: f64,
    visible: bool,
}

impl ClientArea {
    const EMPTY: Self = Self { width: 0, height: 0, scale: 1.0, visible: false };

    fn read(hwnd: HWND) -> Self {
        let mut rect = RECT::default();
        let _ = unsafe { GetClientRect(hwnd, &mut rect) };
        let width = (rect.right - rect.left).max(0);
        let height = (rect.bottom - rect.top).max(0);
        let scale = f64::from(unsafe { GetDpiForWindow(hwnd) }.max(96)) / 96.0;
        Self { width, height, scale, visible: width > 0 && height > 0 && visible(hwnd) }
    }

    fn logical_size(self) -> [f64; 2] {
        [f64::from(self.width) / self.scale, f64::from(self.height) / self.scale]
    }
}

pub(crate) enum Cursor {
    Default,
    Text,
    Pointer,
    Grab,
    Grabbing,
    EwResize,
    NsResize,
    NeswResize,
    NwseResize,
    Move,
    NotAllowed,
}

pub(crate) fn monotonic_ms() -> f64 {
    static ORIGIN: OnceLock<Instant> = OnceLock::new();
    ORIGIN.get_or_init(Instant::now).elapsed().as_secs_f64() * 1000.0
}

pub(crate) enum Action {
    Close,
    FinishClose,
    Visibility(Visibility),
    State(WindowState),
    Cursor(Cursor),
    OpenUrl(Vec<u16>),
    TextInput { editor: f64, caret: Option<Bounds>, stream: bool },
    Accessibility(Vec<Node>),
    AccessibilityAnnounce { message: Vec<u16>, assertive: bool },
    DragRegions(DragRegions),
    AccessibilityFocus(i32),
    DarkMode(bool),
    TitleBarHeight(f64),
    DisableSidebarMaterial,
    Menu(MenuSnapshot),
    FileDialog(FileDialog),
    OverlaySurface(OverlaySurfaceUpdate),
}

pub(crate) struct Window {
    id: WindowId,
    frameless: bool,
    sidebar_material: Cell<bool>,
    hwnd: Cell<HWND>,
    client: Cell<ClientArea>,
    frame_timer_armed: Cell<bool>,
    closing: Cell<bool>,
    tracking: Cell<bool>,
    capturing: Cell<bool>,
    system_dark: Cell<bool>,
    dark_override: Cell<Option<bool>>,
    appearance: Cell<Option<(bool, bool)>>,
    focused: Cell<bool>,
    fullscreen: Cell<bool>,
    fullscreen_restore: Cell<Option<(i32, i32, WINDOWPLACEMENT)>>,
    cursor: Cell<HCURSOR>,
    input: TextInput,
    accessibility: Accessibility,
    accessibility_requested: Cell<bool>,
    drag_regions: RefCell<DragRegions>,
    title_bar: Cell<TitleBar>,
    /// What the application asked for, or zero.
    title_bar_height: Cell<f64>,
    caption: Cell<CaptionState>,
    caption_press: Cell<CaptionPress<CaptionButton>>,
    menu: RefCell<Option<MenuCommands>>,
    dialogs: FileDialogs,
    tray: RefCell<Option<Tray>>,
    overlay: RefCell<Option<Rc<OverlayHost>>>,
    gesture_zoom: Cell<Option<u64>>,
    gesture_angle: Cell<Option<f64>>,
}

impl Window {
    pub(crate) fn create(spec: WindowSpec, sidebar_material: bool) -> Result<Rc<Self>> {
        let WindowSpec {
            id,
            mut title,
            width,
            height,
            frameless,
            tray_tooltip,
        } = spec;
        title.push(0);
        let cursor = unsafe { LoadCursorW(None, IDC_ARROW)? };
        let window = Rc::new(Self {
            id,
            frameless,
            sidebar_material: Cell::default(),
            hwnd: Cell::default(),
            client: Cell::new(ClientArea::EMPTY),
            frame_timer_armed: Cell::new(false),
            closing: Cell::default(),
            tracking: Cell::default(),
            capturing: Cell::default(),
            system_dark: Cell::default(),
            dark_override: Cell::default(),
            appearance: Cell::default(),
            focused: Cell::default(),
            fullscreen: Cell::default(),
            fullscreen_restore: Cell::default(),
            cursor: Cell::new(cursor),
            input: TextInput::new(id),
            accessibility: Accessibility::new(id),
            accessibility_requested: Cell::default(),
            drag_regions: RefCell::default(),
            title_bar: Cell::new(TitleBar::EMPTY),
            title_bar_height: Cell::default(),
            caption: Cell::default(),
            caption_press: Cell::default(),
            menu: RefCell::default(),
            dialogs: FileDialogs::default(),
            tray: RefCell::default(),
            overlay: RefCell::default(),
            gesture_zoom: Cell::default(),
            gesture_angle: Cell::default(),
        });
        let instance = HINSTANCE(unsafe { GetModuleHandleW(PCWSTR::null())? }.0);
        let icon = load_app_icon(instance)?;
        let class = WNDCLASSW {
            lpfnWndProc: Some(window_proc),
            hInstance: instance,
            hIcon: icon,
            hCursor: cursor,
            lpszClassName: WINDOW_CLASS,
            ..Default::default()
        };
        if unsafe { RegisterClassW(&class) } == 0
            && unsafe { GetLastError() } != ERROR_CLASS_ALREADY_EXISTS
        {
            return Err(Error::from_thread().into());
        }
        let dpi = unsafe { GetDpiForSystem() };
        let (style, ex_style, position) = if tray_tooltip.is_some() {
            (WS_POPUP, WS_EX_TOOLWINDOW | WS_EX_TOPMOST, 0)
        } else {
            (WS_OVERLAPPEDWINDOW, WINDOW_EX_STYLE(0), CW_USEDEFAULT)
        };
        let to_pixels = |points: f64| (points * f64::from(dpi) / 96.0).round() as i32;
        let mut rect = RECT {
            right: to_pixels(width),
            bottom: to_pixels(height),
            ..Default::default()
        };
        let hwnd = unsafe {
            if !frameless {
                AdjustWindowRectExForDpi(&mut rect, style, false, ex_style, dpi)?;
            }
            let host = Rc::into_raw(window.clone());
            let result = CreateWindowExW(
                ex_style,
                WINDOW_CLASS,
                PCWSTR(title.as_ptr()),
                style,
                position,
                position,
                rect.right - rect.left,
                rect.bottom - rect.top,
                None,
                None,
                Some(instance),
                Some(host.cast()),
            );
            drop(Rc::from_raw(host));
            result?
        };
        window.input.initialize(hwnd);
        unsafe { DragAcceptFiles(hwnd, true) };
        if frameless && let Err(error) = chrome::configure(hwnd) {
            window.finish_close();
            return Err(error.into());
        }
        if sidebar_material && chrome::set_sidebar_material(hwnd, true).is_ok() {
            if chrome::extend(hwnd, frameless, true).is_ok() {
                window.sidebar_material.set(true);
            } else {
                let _ = chrome::set_sidebar_material(hwnd, false);
            }
        }
        if let Some(tooltip) = tray_tooltip {
            match Tray::new(hwnd, &tooltip) {
                Ok(tray) => { window.tray.replace(Some(tray)); }
                Err(error) => {
                    window.finish_close();
                    return Err(error.into());
                }
            }
        }
        let overlay = match OverlayHost::create(id, hwnd, cursor, window.is_tray()) {
            Ok(overlay) => overlay,
            Err(error) => {
                window.finish_close();
                return Err(error);
            }
        };
        let overlay_hwnd = overlay.hwnd();
        window.overlay.replace(Some(overlay));
        if let Err(error) = bridge::attach(id, hwnd, overlay_hwnd) {
            window.finish_close();
            return Err(error);
        }
        window.appearance(hwnd);
        Ok(window)
    }

    pub(crate) fn id(&self) -> WindowId {
        self.id
    }

    pub(crate) fn hwnd(&self) -> HWND {
        self.hwnd.get()
    }

    pub(crate) fn notify_opened(&self) -> bool {
        let opened = bridge::opened(self.id, self.sidebar_material.get());
        if opened && self.accessibility_requested.get() {
            // UI Automation can query the window while ShowWindow is still opening it.
            bridge::send(self.id, Event::AccessibilityRequest);
        }
        opened
    }

    pub(crate) fn is_tray(&self) -> bool {
        self.tray.borrow().is_some()
    }

    pub(crate) fn accelerator(&self) -> Option<HACCEL> {
        self.menu
            .borrow()
            .as_ref()
            .and_then(MenuCommands::accelerator)
    }

    pub(crate) fn set_visibility(&self, visibility: Visibility) {
        let hwnd = self.hwnd();
        if !matches!(visibility, Visibility::Hide) && self.is_tray() {
            let mut rect = RECT::default();
            if unsafe { GetWindowRect(hwnd, &mut rect) }.is_ok() {
                self.place(hwnd, rect);
            }
        }
        if matches!(visibility, Visibility::Hide)
            && let Some(overlay) = self.overlay.borrow().as_ref()
        {
            overlay.hide();
        }
        unsafe {
            let command = match visibility {
                Visibility::Hide => SW_HIDE,
                Visibility::Focus if IsIconic(hwnd).as_bool() => SW_RESTORE,
                Visibility::Focus => SW_SHOW,
                Visibility::Show if IsIconic(hwnd).as_bool() => SW_SHOWNOACTIVATE,
                Visibility::Show => SW_SHOWNA,
            };
            let _ = ShowWindow(hwnd, command);
            if matches!(visibility, Visibility::Focus) {
                let _ = SetForegroundWindow(hwnd);
            }
        }
        self.refresh(hwnd, false);
    }

    pub(crate) fn set_state(&self, hwnd: HWND, state: WindowState) {
        match state {
            WindowState::Minimize => {
                let _ = unsafe { ShowWindow(hwnd, SW_MINIMIZE) };
            }
            WindowState::Unminimize => {
                if unsafe { IsIconic(hwnd).as_bool() } {
                    let _ = unsafe { ShowWindow(hwnd, SW_RESTORE) };
                }
            }
            WindowState::Maximize => {
                if self.fullscreen.get() {
                    self.exit_fullscreen(hwnd);
                }
                let _ = unsafe { ShowWindow(hwnd, SW_MAXIMIZE) };
            }
            WindowState::Unmaximize => {
                if unsafe { IsZoomed(hwnd).as_bool() } {
                    let _ = unsafe { ShowWindow(hwnd, SW_RESTORE) };
                }
            }
            WindowState::EnterFullscreen => {
                self.enter_fullscreen(hwnd);
            }
            WindowState::ExitFullscreen => {
                self.exit_fullscreen(hwnd);
            }
        }
        self.refresh(hwnd, false);
    }

    fn enter_fullscreen(&self, hwnd: HWND) {
        if self.fullscreen.get() || self.is_tray() {
            return;
        }
        let style = unsafe { GetWindowLongW(hwnd, GWL_STYLE) };
        let ex_style = unsafe { GetWindowLongW(hwnd, GWL_EXSTYLE) };
        let mut placement = WINDOWPLACEMENT {
            length: size_of::<WINDOWPLACEMENT>() as u32,
            ..Default::default()
        };
        let mut monitor_info = MONITORINFO {
            cbSize: size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };
        let monitor = unsafe { MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST) };
        if unsafe { GetWindowPlacement(hwnd, &mut placement).is_err() }
            || !unsafe { GetMonitorInfoW(monitor, &mut monitor_info).as_bool() }
        {
            return;
        }
        self.fullscreen_restore.set(Some((style, ex_style, placement)));
        self.fullscreen.set(true);
        let rc = monitor_info.rcMonitor;
        let stripped_style = style & !(WS_OVERLAPPEDWINDOW.0 as i32);
        let stripped_ex = ex_style
            & !((WS_EX_DLGMODALFRAME | WS_EX_WINDOWEDGE | WS_EX_CLIENTEDGE | WS_EX_STATICEDGE).0
                as i32);
        unsafe {
            SetWindowLongW(hwnd, GWL_STYLE, stripped_style);
            SetWindowLongW(hwnd, GWL_EXSTYLE, stripped_ex);
            let _ = SetWindowPos(
                hwnd,
                Some(HWND_TOP),
                rc.left,
                rc.top,
                rc.right - rc.left,
                rc.bottom - rc.top,
                SWP_NOOWNERZORDER | SWP_FRAMECHANGED,
            );
        }
    }

    fn exit_fullscreen(&self, hwnd: HWND) {
        if !self.fullscreen.replace(false) {
            return;
        }
        if let Some((style, ex_style, placement)) = self.fullscreen_restore.take() {
            unsafe {
                SetWindowLongW(hwnd, GWL_STYLE, style);
                SetWindowLongW(hwnd, GWL_EXSTYLE, ex_style);
                let _ = SetWindowPlacement(hwnd, &placement);
                let _ = SetWindowPos(
                    hwnd,
                    None,
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOOWNERZORDER | SWP_FRAMECHANGED,
                );
            }
        }
    }

    fn place(&self, hwnd: HWND, rect: RECT) {
        let width = rect.right - rect.left;
        let height = rect.bottom - rect.top;
        let origin = self.tray.borrow().as_ref().and_then(|tray| tray.position(width, height));
        let (x, y) = origin.map_or((rect.left, rect.top), |point| (point.x, point.y));
        unsafe {
            let _ = SetWindowPos(hwnd, None, x, y, width, height, SWP_NOZORDER | SWP_NOACTIVATE);
        }
    }

    pub(crate) fn request_close(&self) {
        let hwnd = self.hwnd();
        if hwnd.0.is_null() || self.closing.get() || self.dialogs.request_close() {
            return;
        }
        self.closing.set(true);
        if let Some(overlay) = self.overlay.borrow().as_ref() {
            overlay.hide();
        }
        self.input.reset(hwnd);
        self.cancel_frame_timer(hwnd);
        let _ = unsafe { ShowWindow(hwnd, SW_HIDE) };
        if !bridge::begin_close(self.id) {
            self.finish_close();
        }
    }

    pub(crate) fn force_close(&self) {
        if !self.dialogs.request_close() {
            self.finish_close();
        }
    }

    pub(crate) fn finish_close(&self) {
        if let Some(overlay) = self.overlay.borrow_mut().take() {
            overlay.destroy();
        }
        let hwnd = self.hwnd();
        if !hwnd.0.is_null() && unsafe { DestroyWindow(hwnd) }.is_err() {
            // The window procedure must not keep a pointer to a retired host.
            unsafe { SetWindowLongPtrW(hwnd, GWLP_USERDATA, 0) };
            drop(self.tray.take());
            self.hwnd.set(HWND::default());
            self.accessibility.detach(hwnd);
            bridge::detach(self.id, hwnd);
            app::retire(self);
        }
    }

    fn refresh(&self, hwnd: HWND, repaint: bool) {
        self.update_metrics(hwnd, ClientArea::read(hwnd), repaint);
    }

    fn update_metrics(&self, hwnd: HWND, area: ClientArea, repaint: bool) {
        self.client.set(area);
        let [width, height] = area.logical_size();
        let title_bar = if self.frameless {
            chrome::title_bar(hwnd, area.width, area.scale).fill_height(self.title_bar_height.get())
        } else {
            TitleBar::EMPTY
        };
        self.title_bar.set(title_bar);
        bridge::update_overlay_screen_bounds(
            self.id,
            overlay::screen_overlay_bounds(hwnd, area.scale),
        );
        if let Some(overlay) = self.overlay.borrow().as_ref() {
            if area.visible {
                if overlay.reposition(hwnd, area.scale) {
                    let _ = bridge::request_frame(self.id);
                }
            } else {
                overlay.hide();
            }
        }
        let minimized = unsafe { IsIconic(hwnd).as_bool() };
        let fullscreen = self.fullscreen.get();
        let maximized = !fullscreen && unsafe { IsZoomed(hwnd).as_bool() };
        bridge::update_metrics(
            self.id,
            Metrics {
                width,
                height,
                scale: area.scale,
                visible: area.visible,
                dark: self.system_dark.get(),
                focused: self.focused.get(),
                minimized,
                maximized,
                fullscreen,
                title_bar,
                geometry_generation: 0,
            },
            repaint,
        );
        if !area.visible {
            self.suspend_frames(hwnd);
        }
    }

    fn appearance(&self, hwnd: HWND) {
        let mut light_theme = 1u32;
        let mut size = size_of::<u32>() as u32;
        let status = unsafe {
            RegGetValueW(
                HKEY_CURRENT_USER,
                w!(r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize"),
                w!("AppsUseLightTheme"),
                RRF_RT_REG_DWORD,
                None,
                Some((&mut light_theme as *mut u32).cast()),
                Some(&mut size),
            )
        };
        self.system_dark.set(status == ERROR_SUCCESS && light_theme == 0);
        self.update_appearance(hwnd);
        self.refresh(hwnd, false);
    }

    fn update_appearance(&self, hwnd: HWND) {
        let dark = self.dark_override.get().unwrap_or(self.system_dark.get()) && !chrome::high_contrast();
        let caption_override = dark && !self.system_dark.get();
        if self.appearance.replace(Some((dark, caption_override))) == Some((dark, caption_override)) {
            return;
        }
        if let Some(menu) = self.menu.borrow().as_ref() {
            menu.set_dark(dark);
            let _ = unsafe { DrawMenuBar(hwnd) };
        }
        chrome::set_appearance(hwnd, dark, caption_override);
        let _ = unsafe { RedrawWindow(Some(hwnd), None, None, RDW_INVALIDATE | RDW_FRAME) };
    }

    pub(crate) fn action(&self, action: Action) -> WinResult<()> {
        let hwnd = self.hwnd();
        if hwnd.0.is_null() || (self.closing.get() && !matches!(action, Action::FinishClose)) {
            return Ok(());
        }
        match action {
            Action::Close => self.request_close(),
            Action::FinishClose => {
                if self.closing.get() {
                    self.finish_close();
                }
            }
            Action::Visibility(visibility) => self.set_visibility(visibility),
            Action::State(state) => self.set_state(hwnd, state),
            Action::Cursor(cursor) => {
                let resource = match cursor {
                    Cursor::Default => IDC_ARROW,
                    Cursor::Text => IDC_IBEAM,
                    Cursor::Pointer | Cursor::Grab | Cursor::Grabbing => IDC_HAND,
                    Cursor::EwResize => IDC_SIZEWE,
                    Cursor::NsResize => IDC_SIZENS,
                    Cursor::NeswResize => IDC_SIZENESW,
                    Cursor::NwseResize => IDC_SIZENWSE,
                    Cursor::Move => IDC_SIZEALL,
                    Cursor::NotAllowed => IDC_NO,
                };
                let cursor = unsafe { LoadCursorW(None, resource)? };
                self.cursor.set(cursor);
                if let Some(overlay) = self.overlay.borrow().as_ref() {
                    overlay.set_cursor(cursor);
                }
                let mut point = POINT::default();
                let mut rect = RECT::default();
                unsafe {
                    if GetCursorPos(&mut point).is_ok()
                        && WindowFromPoint(point) == hwnd
                        && ScreenToClient(hwnd, &mut point).as_bool()
                        && GetClientRect(hwnd, &mut rect).is_ok()
                        && PtInRect(&rect, point).as_bool()
                    {
                        SetCursor(Some(cursor));
                    }
                }
            }
            Action::OpenUrl(url) => {
                unsafe {
                    ShellExecuteW(
                        Some(hwnd),
                        w!("open"),
                        PCWSTR(url.as_ptr()),
                        PCWSTR::null(),
                        PCWSTR::null(),
                        SW_SHOWNORMAL,
                    )
                };
            }
            Action::TextInput { editor, caret, stream } => {
                self.input.set_editor(hwnd, self.client.get().scale, editor, caret, stream)
            }
            Action::Accessibility(nodes) => self.accessibility.update(nodes),
            Action::AccessibilityAnnounce { message, assertive } => {
                self.accessibility.announce(&message, assertive);
            }
            Action::DragRegions(regions) => { self.drag_regions.replace(regions); }
            Action::AccessibilityFocus(id) => {
                if visible(hwnd) && self.accessibility.focusable(id) {
                    let _ = unsafe { SetForegroundWindow(hwnd) };
                    if unsafe { GetFocus() } != hwnd {
                        let _ = unsafe { SetFocus(Some(hwnd)) };
                    }
                    self.accessibility.focus(id);
                }
            }
            Action::DarkMode(dark) => {
                self.dark_override.set(Some(dark));
                self.update_appearance(hwnd);
            }
            Action::TitleBarHeight(height) => {
                self.title_bar_height.set(height);
                self.refresh(hwnd, false);
            }
            Action::DisableSidebarMaterial => {
                if self.sidebar_material.replace(false) {
                    let _ = chrome::set_sidebar_material(hwnd, false);
                    let _ = chrome::extend(hwnd, self.frameless, false);
                    self.refresh(hwnd, true);
                }
            }
            Action::Menu(snapshot) => {
                let commands = MenuCommands::install(hwnd, snapshot)?;
                self.menu.replace(commands);
                if let Some(menu) = self.menu.borrow().as_ref() {
                    menu.set_dark(self.appearance.get().is_some_and(|(dark, _)| dark));
                }
                unsafe { DrawMenuBar(hwnd)? };
                self.refresh(hwnd, false);
            }
            Action::FileDialog(request) => {
                let id = request.id;
                let result = self.dialogs.show(hwnd, request);
                bridge::send(
                    self.id,
                    Event::Desktop(DesktopEvent::FileDialog { id, result }),
                );
                if self.dialogs.take_close_request() {
                    if app::stopping() {
                        self.finish_close();
                    } else {
                        self.request_close();
                    }
                }
            }
            Action::OverlaySurface(update) => {
                let changed = self
                    .overlay
                    .borrow()
                    .as_ref()
                    .is_some_and(|overlay| overlay.apply(hwnd, self.client.get().scale, update));
                if changed {
                    let _ = bridge::request_frame(self.id);
                    self.request_frame(hwnd)?;
                }
            }
        }
        Ok(())
    }

    fn request_frame(&self, hwnd: HWND) -> WinResult<()> {
        if self.closing.get() {
            return Ok(());
        }
        if visible(hwnd) && !self.frame_timer_armed.get() {
            // Keep sending opportunities during activity. DXGI paces the actual presents.
            if unsafe { SetTimer(Some(hwnd), FRAME_TIMER, USER_TIMER_MINIMUM, None) } == 0 {
                return Err(Error::new(
                    Error::from_thread().code(),
                    "Could not schedule a Win32 frame.",
                ));
            }
            self.frame_timer_armed.set(true);
        }
        self.frame(hwnd);
        Ok(())
    }

    fn cancel_frame_timer(&self, hwnd: HWND) {
        if self.frame_timer_armed.replace(false) {
            let _ = unsafe { KillTimer(Some(hwnd), FRAME_TIMER) };
        }
    }

    fn suspend_frames(&self, hwnd: HWND) {
        self.cancel_frame_timer(hwnd);
        if !self.closing.get() {
            bridge::suspend_frames(self.id);
        }
    }

    fn send_frame(&self, hwnd: HWND) {
        if self.closing.get() || !self.client.get().visible {
            self.suspend_frames(hwnd);
        } else if !bridge::display_tick(self.id) {
            self.cancel_frame_timer(hwnd);
        }
    }

    fn frame(&self, hwnd: HWND) {
        let area = ClientArea::read(hwnd);
        if area != self.client.get() {
            self.update_metrics(hwnd, area, false);
        }
        self.send_frame(hwnd);
    }

    fn pointer(&self, kind: &'static CStr, position: LPARAM, button: i8, keys: WPARAM) {
        let POINT { x, y } = point(position);
        let scale = self.client.get().scale;
        let state = pointer_state(keys);
        bridge::send(
            self.id,
            Event::Pointer {
                kind,
                position: [f64::from(x) / scale, f64::from(y) / scale],
                timestamp: monotonic_ms(),
                pointer_id: 1,
                pointer_type: c"mouse",
                pressure: if state.buttons != 0 { 0.5 } else { 0.0 },
                tilt: [0.0, 0.0],
                button,
                coalesced: Vec::new(),
                state,
            },
        );
    }

    /// Handle WM_POINTER* for multi-touch screens, styluses, and touchpads.
    /// Returns true if handled; PT_MOUSE returns false so classic mouse messages & frameless chrome stay intact.
    fn wm_pointer(&self, hwnd: HWND, message: u32, wparam: WPARAM) -> bool {
        let raw_id = (wparam.0 & 0xFFFF) as u32;
        let mut ptype = PT_MOUSE;
        if unsafe { GetPointerType(raw_id, &mut ptype) }.is_err() || ptype == PT_MOUSE {
            return false;
        }
        let pointer_type = match ptype {
            PT_PEN => c"pen",
            PT_TOUCH | PT_TOUCHPAD => c"touch",
            _ => return false,
        };
        let mut info = POINTER_INFO::default();
        if unsafe { GetPointerInfo(raw_id, &mut info) }.is_err() {
            return false;
        }
        let scale = self.client.get().scale;
        let mut pt = info.ptPixelLocation;
        let _ = unsafe { ScreenToClient(hwnd, &mut pt) };
        let position = [f64::from(pt.x) / scale, f64::from(pt.y) / scale];
        let now = monotonic_ms();

        let (kind, button) = match message {
            WM_POINTERDOWN => (c"pointerdown", 0i8),
            WM_POINTERUPDATE => (c"pointermove", -1i8),
            WM_POINTERUP => (c"pointerup", 0i8),
            WM_POINTERCAPTURECHANGED => (c"pointercancel", -1i8),
            WM_POINTERLEAVE => (c"pointerleave", -1i8),
            _ => return false,
        };

        let flags = info.pointerFlags;
        let mut buttons = 0u32;
        if (flags & POINTER_FLAG_FIRSTBUTTON).0 != 0 {
            buttons |= 1;
        }
        if (flags & POINTER_FLAG_SECONDBUTTON).0 != 0 {
            buttons |= 2;
        }
        if (flags & POINTER_FLAG_THIRDBUTTON).0 != 0 {
            buttons |= 4;
        }
        if message == WM_POINTERUP || message == WM_POINTERCAPTURECHANGED {
            buttons = 0;
        }
        let state = PointerState {
            buttons,
            shift: held(VK_SHIFT),
            ctrl: held(VK_CONTROL),
            alt: held(VK_MENU),
            meta: held(VK_LWIN) || held(VK_RWIN),
        };

        let mut pressure = if buttons != 0 { 0.5 } else { 0.0 };
        let mut tilt = [0.0f32, 0.0f32];
        if ptype == PT_PEN {
            let mut pen = POINTER_PEN_INFO::default();
            if unsafe { GetPointerPenInfo(raw_id, &mut pen) }.is_ok() {
                if pen.pressure > 0 {
                    pressure = (pen.pressure as f32 / 1024.0).clamp(0.0, 1.0);
                }
                tilt = [pen.tiltX as f32, pen.tiltY as f32];
            }
        } else if ptype == PT_TOUCH {
            let mut touch = POINTER_TOUCH_INFO::default();
            if unsafe { GetPointerTouchInfo(raw_id, &mut touch) }.is_ok() && touch.pressure > 0 {
                pressure = (touch.pressure as f32 / 1024.0).clamp(0.0, 1.0);
            }
        }

        let mut coalesced = Vec::new();
        if message == WM_POINTERUPDATE && info.historyCount > 1 {
            let mut count = info.historyCount.min(32);
            let mut history = vec![POINTER_INFO::default(); count as usize];
            if unsafe { GetPointerInfoHistory(raw_id, &mut count, Some(history.as_mut_ptr())) }.is_ok()
                && count > 1
            {
                let latest_dw_time = info.dwTime;
                // GetPointerInfoHistory returns newest-first; iterate oldest-first excluding index 0 (current).
                for entry in history[1..count as usize].iter().rev() {
                    let mut hpt = entry.ptPixelLocation;
                    let _ = unsafe { ScreenToClient(hwnd, &mut hpt) };
                    let age_ms = f64::from(latest_dw_time.wrapping_sub(entry.dwTime));
                    let ts = (now - age_ms).max(0.0);
                    crate::input_coalesce::push_bounded_pointer_sample(
                        &mut coalesced,
                        [f64::from(hpt.x) / scale, f64::from(hpt.y) / scale, ts],
                    );
                }
            }
        }

        bridge::send(
            self.id,
            Event::Pointer {
                kind,
                position,
                timestamp: now,
                // Offset touch/pen pointer IDs away from mouse pointerId = 1.
                pointer_id: raw_id.saturating_add(100),
                pointer_type,
                pressure,
                tilt,
                button,
                coalesced,
                state,
            },
        );
        true
    }

    fn wm_gesture(&self, hwnd: HWND, lparam: LPARAM) -> bool {
        let handle = HGESTUREINFO(lparam.0 as *mut _);
        let mut info = GESTUREINFO {
            cbSize: size_of::<GESTUREINFO>() as u32,
            ..Default::default()
        };
        if unsafe { GetGestureInfo(handle, &mut info) }.is_err() {
            return false;
        }
        let mut pt = POINT {
            x: i32::from(info.ptsLocation.x),
            y: i32::from(info.ptsLocation.y),
        };
        let _ = unsafe { ScreenToClient(hwnd, &mut pt) };
        let scale = self.client.get().scale;
        let position = [f64::from(pt.x) / scale, f64::from(pt.y) / scale];
        let state = PointerState {
            buttons: 0,
            shift: held(VK_SHIFT),
            ctrl: held(VK_CONTROL),
            alt: held(VK_MENU),
            meta: held(VK_LWIN) || held(VK_RWIN),
        };
        const GF_BEGIN: u32 = 0x0000_0001;
        const GF_END: u32 = 0x0000_0004;
        let phase = if (info.dwFlags & GF_BEGIN) != 0 {
            c"began"
        } else if (info.dwFlags & GF_END) != 0 {
            c"ended"
        } else {
            c"changed"
        };
        let mut handled = false;
        match info.dwID {
            id if id == GID_ZOOM.0 => {
                let dist = info.ullArguments;
                let delta = if (info.dwFlags & GF_BEGIN) != 0 {
                    self.gesture_zoom.set(Some(dist.max(1)));
                    0.0
                } else {
                    let prev = self.gesture_zoom.get().unwrap_or(dist.max(1)).max(1);
                    if (info.dwFlags & GF_END) != 0 {
                        self.gesture_zoom.set(None);
                    } else {
                        self.gesture_zoom.set(Some(dist.max(1)));
                    }
                    (dist as f64 / prev as f64) - 1.0
                };
                bridge::send(
                    self.id,
                    Event::TrackpadGesture {
                        kind: c"pinch",
                        position,
                        delta,
                        phase,
                        timestamp: monotonic_ms(),
                        state,
                    },
                );
                handled = true;
            }
            id if id == GID_ROTATE.0 => {
                // Win32 GID_ROTATE encodes angle in [0, 65535] -> [-2pi, +2pi] counter-clockwise.
                let raw = (info.ullArguments & 0xFFFF) as f64;
                let ccw_rad = (raw / 65535.0) * std::f64::consts::TAU * 2.0 - std::f64::consts::TAU;
                let cw_rad = -ccw_rad;
                let delta = if (info.dwFlags & GF_BEGIN) != 0 {
                    self.gesture_angle.set(Some(cw_rad));
                    0.0
                } else {
                    let prev = self.gesture_angle.get().unwrap_or(cw_rad);
                    if (info.dwFlags & GF_END) != 0 {
                        self.gesture_angle.set(None);
                    } else {
                        self.gesture_angle.set(Some(cw_rad));
                    }
                    cw_rad - prev
                };
                bridge::send(
                    self.id,
                    Event::TrackpadGesture {
                        kind: c"rotate",
                        position,
                        delta,
                        phase,
                        timestamp: monotonic_ms(),
                        state,
                    },
                );
                handled = true;
            }
            _ => {}
        }
        if handled {
            let _ = unsafe { CloseGestureInfoHandle(handle) };
        }
        handled
    }

    fn wheel(&self, hwnd: HWND, keys: WPARAM, position: LPARAM, horizontal: bool) {
        let mut point = point(position);
        let mut steps = 3u32;
        let setting = if horizontal { SPI_GETWHEELSCROLLCHARS } else { SPI_GETWHEELSCROLLLINES };
        unsafe {
            let _ = ScreenToClient(hwnd, &mut point);
            let _ = SystemParametersInfoW(
                setting,
                0,
                Some((&mut steps as *mut u32).cast()),
                SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0),
            );
        }
        let axis = usize::from(!horizontal);
        let client = self.client.get();
        let distance = if steps == u32::MAX {
            client.logical_size()[axis]
        } else {
            f64::from(steps) * 16.0
        };
        let raw_ticks = (keys.0 >> 16) as i16;
        let precise = raw_ticks % (WHEEL_DELTA as i16) != 0;
        let ticks = f64::from(raw_ticks);
        let mut delta = [0.0, 0.0];
        let direction = if horizontal { 1.0 } else { -1.0 };
        delta[axis] = direction * ticks * distance / f64::from(WHEEL_DELTA);
        let scale = client.scale;
        bridge::send(
            self.id,
            Event::Wheel {
                position: [f64::from(point.x) / scale, f64::from(point.y) / scale],
                delta,
                timestamp: monotonic_ms(),
                precise,
                state: pointer_state(keys),
            },
        );
    }

    fn update_caption(&self, hwnd: HWND, message: u32, wparam: WPARAM) {
        let previous = self.caption.get();
        let mut next = previous;
        match message {
            WM_NCMOUSEMOVE => next.hovered = CaptionButton::from_hit_test(wparam.0 as u32),
            WM_NCMOUSELEAVE | WM_MOUSEMOVE | WM_KILLFOCUS => next.hovered = None,
            WM_SIZE => {
                next.maximized = unsafe { IsZoomed(hwnd) }.as_bool();
                if unsafe { IsIconic(hwnd) }.as_bool() {
                    next.hovered = None;
                }
            }
            _ => return,
        }
        if next == previous {
            return;
        }
        if previous.hovered.is_none() && next.hovered.is_some() {
            let mut track = TRACKMOUSEEVENT {
                cbSize: size_of::<TRACKMOUSEEVENT>() as u32,
                dwFlags: TME_LEAVE | TME_NONCLIENT,
                hwndTrack: hwnd,
                dwHoverTime: 0,
            };
            let _ = unsafe { TrackMouseEvent(&mut track) };
        }
        self.caption.set(next);
        bridge::send(self.id, Event::Caption(next));
    }

    /// Win32 only runs a button within the height it would draw, so taller ones need our own clicks.
    fn press_caption(&self, hwnd: HWND, message: u32, wparam: WPARAM, lparam: LPARAM) -> WinResult<bool> {
        let button = CaptionButton::from_hit_test(wparam.0 as u32);
        let mut press = self.caption_press.get();
        let handled = match message {
            WM_NCLBUTTONDOWN | WM_NCLBUTTONDBLCLK => {
                press.press(button);
                button.is_some()
            }
            WM_NCLBUTTONUP => {
                if let Some(button) = press.release(button) {
                    let command = button.command(unsafe { IsZoomed(hwnd) }.as_bool());
                    unsafe { PostMessageW(Some(hwnd), WM_SYSCOMMAND, WPARAM(command as usize), lparam)? };
                }
                button.is_some()
            }
            WM_NCMOUSELEAVE => {
                press.cancel();
                false
            }
            _ => return Ok(false),
        };
        self.caption_press.set(press);
        Ok(handled)
    }

    fn message(
        &self,
        hwnd: HWND,
        message: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> WinResult<LRESULT> {
        if self.frameless {
            self.update_caption(hwnd, message, wparam);
            if self.press_caption(hwnd, message, wparam, lparam)? {
                return Ok(LRESULT(0));
            }
            let result = chrome::nonclient_message(hwnd, message, wparam, lparam);
            if message == WM_NCHITTEST && result.is_none_or(|hit| hit.0 == HTCLIENT as isize) {
                // DWM can leave the reserved caption region to the client after maximizing.
                return Ok(chrome::hit_test(hwnd, point(lparam), self.title_bar.get(), &self.drag_regions.borrow()));
            }
            if let Some(result) = result {
                return Ok(result);
            }
        }
        if (self.frameless || self.sidebar_material.get())
            && matches!(message, WM_ACTIVATE | WM_DPICHANGED | WM_DWMCOMPOSITIONCHANGED)
        {
            let _ = chrome::extend(hwnd, self.frameless, self.sidebar_material.get());
        }
        if message >= 0xc000 && !self.closing.get()
            && let Some(tray) = self.tray.borrow().as_ref()
            && message == tray.taskbar_created
        {
            let _ = tray.register();
            return Ok(LRESULT(0));
        }
        match message {
            WM_DESTROY => {
                if let Some(overlay) = self.overlay.borrow_mut().take() {
                    overlay.destroy();
                }
                self.accessibility.detach(hwnd);
                self.menu.take();
                drop(self.tray.take());
            }
            WM_NCPAINT | WM_NCACTIVATE => {
                let result = default_message(hwnd, message, wparam, lparam)?;
                if let Some(menu) = self.menu.borrow().as_ref() {
                    menu.paint_separator(hwnd);
                }
                return Ok(result);
            }
            WM_DRAWITEM | WM_MEASUREITEM if wparam.0 == 0 => {
                if self.menu.borrow().as_ref().is_some_and(|menu| menu.owner_message(hwnd, message, lparam)) {
                    return Ok(LRESULT(1));
                }
            }
            WM_GETOBJECT if lparam.0 as i32 == windows::Win32::UI::Accessibility::UiaRootObjectId
                && !self.closing.get() =>
            {
                if !self.accessibility_requested.replace(true) {
                    bridge::send(self.id, Event::AccessibilityRequest);
                }
                return Ok(self.accessibility.provider(hwnd, wparam, lparam));
            }
            tray::ICON_MESSAGE => {
                if !self.closing.get() && self.is_tray() && tray::activated(lparam) {
                    self.set_visibility(Visibility::Focus);
                }
            }
            WM_CLOSE if self.is_tray() => self.set_visibility(Visibility::Hide),
            WM_CLOSE => {
                if !self.closing.get()
                    && !self.dialogs.request_close()
                    && !bridge::EVENTS.send(crate::app_events::AppEvent::CloseRequested(self.id))
                {
                    self.request_close();
                }
            }
            WM_COMMAND if lparam.0 == 0 && wparam.0 >> 16 <= 1 => {
                let command = wparam.0 as u16;
                if let Some(menu) = self.menu.borrow().as_ref() {
                    bridge::send(
                        self.id,
                        Event::Desktop(DesktopEvent::MenuSelect {
                            revision: menu.revision,
                            command,
                        }),
                    );
                }
            }
            WM_PAINT => {
                let mut paint = PAINTSTRUCT::default();
                unsafe {
                    let dc = BeginPaint(hwnd, &mut paint);
                    if self.sidebar_material.get() {
                        // Leave zero-alpha pixels in the Win32 backing surface under the visual.
                        FillRect(dc, &paint.rcPaint, HBRUSH(GetStockObject(BLACK_BRUSH).0));
                    }
                    let _ = EndPaint(hwnd, &paint);
                }
                self.refresh(hwnd, true);
            }
            WM_ERASEBKGND => return Ok(LRESULT(1)),
            WM_MOVE => {
                let scale = self.client.get().scale;
                bridge::update_overlay_screen_bounds(
                    self.id,
                    overlay::screen_overlay_bounds(hwnd, scale),
                );
                if let Some(overlay) = self.overlay.borrow().as_ref() {
                    overlay.reposition(hwnd, scale);
                }
                return default_message(hwnd, message, wparam, lparam);
            }
            WM_SIZE | WM_EXITSIZEMOVE => {
                self.refresh(hwnd, false);
                // Queue the new metrics before drawing, without a round trip through the worker.
                if self.client.get().visible && bridge::request_resize_frame(self.id) {
                    self.request_frame(hwnd)?;
                }
                return default_message(hwnd, message, wparam, lparam);
            }
            WM_SHOWWINDOW => {
                self.refresh(hwnd, false);
                return default_message(hwnd, message, wparam, lparam);
            }
            WM_SETFOCUS | WM_KILLFOCUS => {
                self.focused.set(message == WM_SETFOCUS);
                if message == WM_KILLFOCUS {
                    self.input.reset(hwnd);
                }
                self.refresh(hwnd, false);
                return default_message(hwnd, message, wparam, lparam);
            }
            WM_ACTIVATEAPP => {
                let _ = bridge::EVENTS.send(crate::app_events::AppEvent::AppActive(wparam.0 != 0));
                return default_message(hwnd, message, wparam, lparam);
            }
            WM_ACTIVATE if wparam.0 as u16 == WA_INACTIVE as u16 && self.is_tray() => {
                if visible(hwnd) && !self.dialogs.is_active() {
                    self.set_visibility(Visibility::Hide);
                }
                return default_message(hwnd, message, wparam, lparam);
            }
            WM_THEMECHANGED | WM_SETTINGCHANGE => {
                self.appearance(hwnd);
                return default_message(hwnd, message, wparam, lparam);
            }
            WM_DPICHANGED => {
                if let Some(rect) = unsafe { (lparam.0 as *const RECT).as_ref() }.copied() {
                    self.place(hwnd, rect);
                }
                self.refresh(hwnd, false);
                self.input.position_candidate(hwnd, self.client.get().scale);
                if self.client.get().visible && bridge::request_resize_frame(self.id) {
                    self.request_frame(hwnd)?;
                }
            }
            bridge::REQUEST_FRAME if wparam.0 == self.id as usize => self.request_frame(hwnd)?,
            WM_TIMER if wparam.0 == FRAME_TIMER => self.frame(hwnd),
            WM_SETCURSOR if lparam.0 as u16 == HTCLIENT as u16 => {
                unsafe { SetCursor(Some(self.cursor.get())) };
                return Ok(LRESULT(1));
            }
            WM_POINTERDOWN | WM_POINTERUPDATE | WM_POINTERUP | WM_POINTERCAPTURECHANGED | WM_POINTERLEAVE => {
                if !self.wm_pointer(hwnd, message, wparam) {
                    return default_message(hwnd, message, wparam, lparam);
                }
            }
            WM_GESTURE => {
                if !self.wm_gesture(hwnd, lparam) {
                    return default_message(hwnd, message, wparam, lparam);
                }
            }
            WM_MOUSEMOVE => {
                if is_touch_or_pen_synthesized() {
                    return Ok(LRESULT(0));
                }
                if !self.tracking.get() {
                    let mut track = TRACKMOUSEEVENT {
                        cbSize: size_of::<TRACKMOUSEEVENT>() as u32,
                        dwFlags: TME_LEAVE,
                        hwndTrack: hwnd,
                        dwHoverTime: 0,
                    };
                    self.tracking
                        .set(unsafe { TrackMouseEvent(&mut track) }.is_ok());
                }
                self.pointer(c"pointermove", lparam, -1, wparam);
            }
            WM_MOUSELEAVE => {
                self.tracking.set(false);
                self.pointer(c"pointerleave", LPARAM(0), -1, WPARAM(0));
            }
            WM_LBUTTONDOWN | WM_MBUTTONDOWN | WM_XBUTTONDOWN => {
                if is_touch_or_pen_synthesized() {
                    return Ok(LRESULT(0));
                }
                let button = match message {
                    WM_MBUTTONDOWN => 1,
                    WM_XBUTTONDOWN => if ((wparam.0 >> 16) as u16) == XBUTTON2 { 4 } else { 3 },
                    _ => 0,
                };
                if button == 0 {
                    self.input.end(hwnd, true);
                    let _ = unsafe { SetFocus(Some(hwnd)) };
                }
                if !self.capturing.get() {
                    unsafe { SetCapture(hwnd) };
                    self.capturing.set(unsafe { GetCapture() } == hwnd);
                }
                self.pointer(c"pointerdown", lparam, button, wparam);
                if message == WM_XBUTTONDOWN {
                    return Ok(LRESULT(1));
                }
            }
            WM_LBUTTONUP | WM_MBUTTONUP | WM_XBUTTONUP => {
                if is_touch_or_pen_synthesized() {
                    return Ok(LRESULT(0));
                }
                let button = match message {
                    WM_MBUTTONUP => 1,
                    WM_XBUTTONUP => if ((wparam.0 >> 16) as u16) == XBUTTON2 { 4 } else { 3 },
                    _ => 0,
                };
                self.pointer(c"pointerup", lparam, button, wparam);
                let held_mask = (MK_LBUTTON.0 | MK_MBUTTON.0 | MK_XBUTTON1.0 | MK_XBUTTON2.0) as usize;
                if wparam.0 & held_mask == 0 && self.capturing.replace(false) {
                    let _ = unsafe { ReleaseCapture() };
                }
                if message == WM_XBUTTONUP {
                    return Ok(LRESULT(1));
                }
            }
            WM_CAPTURECHANGED => {
                if self.capturing.replace(false) {
                    self.pointer(c"pointercancel", LPARAM(0), -1, WPARAM(0));
                }
                return default_message(hwnd, message, wparam, lparam);
            }
            WM_RBUTTONDOWN => self.pointer(c"pointerdown", lparam, 2, wparam),
            WM_RBUTTONUP => self.pointer(c"pointerup", lparam, 2, wparam),
            WM_MOUSEWHEEL => self.wheel(hwnd, wparam, lparam, false),
            WM_MOUSEHWHEEL => self.wheel(hwnd, wparam, lparam, true),
            WM_KEYDOWN if self.input.key(hwnd, wparam, lparam) => {}
            WM_SYSKEYDOWN => {
                // Alt combinations and F10 arrive here. The system still needs them for the
                // menu bar, Alt+F4 and Alt+Space.
                self.input.key(hwnd, wparam, lparam);
                return default_message(hwnd, message, wparam, lparam);
            }
            WM_CHAR => self.input.character(wparam.0 as u16),
            WM_IME_SETCONTEXT => {
                let flags = LPARAM(lparam.0 & !(ISC_SHOWUICOMPOSITIONWINDOW as isize));
                return default_message(hwnd, message, wparam, flags);
            }
            WM_IME_STARTCOMPOSITION => self.input.start(hwnd, self.client.get().scale),
            WM_IME_COMPOSITION => self.input.update(hwnd, self.client.get().scale, lparam),
            WM_IME_ENDCOMPOSITION => self.input.end(hwnd, false),
            WM_IME_NOTIFY => {
                if wparam.0 == IMN_OPENCANDIDATE as usize {
                    self.input.position_candidate(hwnd, self.client.get().scale);
                }
                return default_message(hwnd, message, wparam, lparam);
            }
            WM_IME_CHAR => {} // GCS_RESULTSTR already delivered the UTF-16 commit.
            WM_DROPFILES => {
                let hdrop = HDROP(with_exposed_provenance_mut(wparam.0));
                let mut pt = POINT::default();
                let _ = unsafe { DragQueryPoint(hdrop, &mut pt) };
                let scale = self.client.get().scale.max(1.0);
                let position = [f64::from(pt.x) / scale, f64::from(pt.y) / scale];
                let count = unsafe { DragQueryFileW(hdrop, 0xFFFF_FFFF, None) };
                let mut paths = Vec::with_capacity(count as usize);
                for index in 0..count {
                    let len = unsafe { DragQueryFileW(hdrop, index, None) } as usize;
                    if len == 0 {
                        continue;
                    }
                    let mut buf = vec![0u16; len + 1];
                    let written = unsafe { DragQueryFileW(hdrop, index, Some(&mut buf)) } as usize;
                    if written > 0 {
                        paths.push(String::from_utf16_lossy(&buf[..written]));
                    }
                }
                unsafe { DragFinish(hdrop) };
                if !paths.is_empty() {
                    bridge::send(self.id, Event::FileDrop { position, paths });
                }
            }
            _ => return default_message(hwnd, message, wparam, lparam),
        }
        Ok(LRESULT(0))
    }
}

unsafe extern "system" fn window_proc(
    hwnd: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    let host_ptr = if message == WM_NCCREATE {
        let Some(params) = (unsafe { (lparam.0 as *const CREATESTRUCTW).as_ref() }) else {
            return LRESULT(0);
        };
        let host = params.lpCreateParams.cast::<Window>();
        let Some(window) = (unsafe { host.as_ref() }) else {
            return LRESULT(0);
        };
        unsafe {
            SetLastError(ERROR_SUCCESS);
            let previous =
                SetWindowLongPtrW(hwnd, GWLP_USERDATA, host.expose_provenance() as isize);
            if previous == 0 && GetLastError() != ERROR_SUCCESS {
                return LRESULT(0);
            }
        }
        window.hwnd.set(hwnd);
        window.accessibility.attach(hwnd);
        host.cast_const()
    } else {
        let address = unsafe { GetWindowLongPtrW(hwnd, GWLP_USERDATA) } as usize;
        with_exposed_provenance::<Window>(address)
    };
    if host_ptr.is_null() {
        return unsafe { DefWindowProcW(hwnd, message, wparam, lparam) };
    }
    // Creation and the application registry pin the host. Retain it here
    // because a nested WM_NCDESTROY can remove the registry's reference.
    let host = unsafe {
        Rc::increment_strong_count(host_ptr);
        Rc::from_raw(host_ptr)
    };
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        host.message(hwnd, message, wparam, lparam)
    }));
    if message == WM_NCDESTROY {
        unsafe { SetWindowLongPtrW(hwnd, GWLP_USERDATA, 0) };
        host.hwnd.set(HWND::default());
        bridge::detach(host.id, hwnd);
        app::retire(&host);
    }
    let error = match result {
        Ok(Ok(result)) => return result,
        Ok(Err(error)) => error.to_string(),
        Err(_) => "Unexpected panic in the Win32 window procedure.".to_owned(),
    };
    bridge::send(host.id, Event::Error(error));
    let _ = unsafe { PostMessageW(Some(hwnd), WM_CLOSE, WPARAM(0), LPARAM(0)) };
    LRESULT(0)
}

fn default_message(hwnd: HWND, message: u32, wparam: WPARAM, lparam: LPARAM) -> WinResult<LRESULT> {
    Ok(unsafe { DefWindowProcW(hwnd, message, wparam, lparam) })
}

fn pointer_state(keys: WPARAM) -> PointerState {
    let keys = keys.0 as u32;
    PointerState {
        // Win32's middle and extra buttons are two bits above the DOM positions.
        buttons: (keys & (MK_LBUTTON.0 | MK_RBUTTON.0))
            | ((keys & (MK_MBUTTON.0 | MK_XBUTTON1.0 | MK_XBUTTON2.0)) >> 2),
        shift: keys & MK_SHIFT.0 != 0,
        ctrl: keys & MK_CONTROL.0 != 0,
        alt: held(VK_MENU),
        meta: held(VK_LWIN) || held(VK_RWIN),
    }
}

fn point(position: LPARAM) -> POINT {
    POINT {
        x: i32::from(position.0 as i16),
        y: i32::from((position.0 >> 16) as i16),
    }
}

fn visible(hwnd: HWND) -> bool {
    unsafe { IsWindowVisible(hwnd).as_bool() && !IsIconic(hwnd).as_bool() }
}

/// Detect legacy WM_MOUSE* events synthesized by Windows from touch/pen input (MI_WP_SIGNATURE).
fn is_touch_or_pen_synthesized() -> bool {
    let extra = unsafe { GetMessageExtraInfo().0 as usize };
    (extra & 0xFF51_5700) == 0xFF51_5700
}
