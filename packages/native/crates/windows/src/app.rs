use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::ptr;
use std::rc::Rc;

use windows::Win32::Foundation::{
    ERROR_CLASS_ALREADY_EXISTS, GetLastError, HINSTANCE, HWND, LPARAM, LRESULT, WPARAM,
};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::HiDpi::{
    DPI_AWARENESS_CONTEXT, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2, SetThreadDpiAwarenessContext,
};
use windows::Win32::UI::WindowsAndMessaging::*;
use windows::core::{Error, PCWSTR, Result as WinResult, w};

use crate::app_events::{AppEvent, Visibility, WindowId, WindowSpec};
use crate::bridge::{self, EVENTS, RUN_TASKS};
use crate::events::Event;
use crate::node_api::Result;
use crate::notification::Notification;
use crate::notifications::{NotificationCenter, Sender};
use crate::window::{Action, Window};

const APP_CLASS: PCWSTR = w!("Sunglint.Application");

pub(crate) enum AppAction {
    Create { spec: WindowSpec, sidebar_material: bool },
    Window(WindowId, Action),
    Notify(Notification, Sender),
    Stop,
}

thread_local! {
    static APPLICATION: RefCell<Option<Rc<AppHost>>> = const { RefCell::new(None) };
}

struct AppHost {
    hwnd: Cell<HWND>,
    windows: RefCell<HashMap<WindowId, Rc<Window>>>,
    notifications: NotificationCenter,
    previous_dpi: DPI_AWARENESS_CONTEXT,
    running: Cell<bool>,
    stopping: Cell<bool>,
    quit_posted: Cell<bool>,
}

impl AppHost {
    fn create() -> WinResult<Rc<Self>> {
        let previous_dpi =
            unsafe { SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) };
        if previous_dpi.0.is_null() {
            return Err(Error::new(
                Error::from_thread().code(),
                "Could not enable per-monitor DPI awareness.",
            ));
        }
        let host = Rc::new(Self {
            hwnd: Cell::default(),
            windows: RefCell::default(),
            notifications: NotificationCenter::default(),
            previous_dpi,
            running: Cell::new(false),
            stopping: Cell::new(false),
            quit_posted: Cell::new(false),
        });
        let instance = HINSTANCE(unsafe { GetModuleHandleW(PCWSTR::null())? }.0);
        let class = WNDCLASSW {
            lpfnWndProc: Some(app_proc),
            hInstance: instance,
            lpszClassName: APP_CLASS,
            ..Default::default()
        };
        if unsafe { RegisterClassW(&class) } == 0
            && unsafe { GetLastError() } != ERROR_CLASS_ALREADY_EXISTS
        {
            return Err(Error::from_thread());
        }
        // A hidden top-level window can receive shell broadcasts when there are
        // no visible windows and wake the UI thread for application commands.
        let hwnd = unsafe {
            CreateWindowExW(
                WS_EX_TOOLWINDOW,
                APP_CLASS,
                w!("sunglint"),
                WS_POPUP,
                0,
                0,
                0,
                0,
                None,
                None,
                Some(instance),
                None,
            )?
        };
        host.hwnd.set(hwnd);
        Ok(host)
    }

    fn window(&self, id: WindowId) -> Option<Rc<Window>> {
        self.windows.borrow().get(&id).cloned()
    }

    fn create_window(&self, spec: WindowSpec, sidebar_material: bool) {
        let id = spec.id;
        let result = if self.stopping.get() || self.window(id).is_some() {
            Err("The Win32 application is stopping or the window ID is already in use.".into())
        } else {
            Window::create(spec, sidebar_material)
        };
        match result {
            Ok(window) => {
                self.windows.borrow_mut().insert(id, window.clone());
                if !window.is_tray() {
                    window.set_visibility(Visibility::Focus);
                }
                if !window.notify_opened() {
                    window.finish_close();
                }
            }
            Err(error) => {
                EVENTS.send(AppEvent::OpenFailed(id, error.to_string()));
            }
        }
    }

    fn action(&self, action: AppAction) {
        match action {
            AppAction::Create { spec, sidebar_material } => self.create_window(spec, sidebar_material),
            AppAction::Window(id, action) => {
                if let Some(window) = self.window(id)
                    && let Err(error) = window.action(action)
                {
                    bridge::send(id, Event::Error(error.to_string()));
                    window.request_close();
                }
            }
            AppAction::Notify(notification, sender) => {
                let result = if self.stopping.get() {
                    Err("The Win32 application is stopping.".to_owned())
                } else {
                    self.notifications
                        .show(&notification, sender)
                        .map_err(|error| error.to_string())
                };
                EVENTS.send(AppEvent::NotificationResult(notification.id, result));
            }
            AppAction::Stop => self.stop(),
        }
    }

    fn run(&self) -> WinResult<()> {
        if self.stopping.get() && self.windows.borrow().is_empty() {
            return Ok(());
        }
        self.running.set(true);
        self.stop_if_empty();
        let mut message = MSG::default();
        let result = loop {
            let status = unsafe { GetMessageW(&mut message, None, 0, 0) }.0;
            if status <= 0 {
                break if status == 0 {
                    Ok(())
                } else {
                    Err(Error::from_thread())
                };
            }
            let window = if matches!(message.message, WM_KEYDOWN | WM_SYSKEYDOWN) {
                self.windows
                    .borrow()
                    .values()
                    .find(|window| window.hwnd() == message.hwnd)
                    .cloned()
            } else {
                None
            };
            unsafe {
                if let Some(window) = window
                    && let Some(accelerator) = window.accelerator()
                    && TranslateAcceleratorW(window.hwnd(), accelerator, &message) != 0
                {
                    continue;
                }
                let _ = TranslateMessage(&message);
                DispatchMessageW(&message);
            }
        };
        self.running.set(false);
        result
    }

    fn stop(&self) {
        if self.stopping.replace(true) {
            return;
        }
        let windows: Vec<_> = self.windows.borrow().values().cloned().collect();
        for window in windows {
            window.force_close();
        }
        self.stop_if_empty();
    }

    fn stop_if_empty(&self) {
        if self.stopping.get()
            && self.running.get()
            && self.windows.borrow().is_empty()
            && !self.quit_posted.replace(true)
        {
            unsafe { PostQuitMessage(0) };
        }
    }
}

impl Drop for AppHost {
    fn drop(&mut self) {
        let hwnd = self.hwnd.get();
        if !hwnd.0.is_null() {
            let _ = unsafe { DestroyWindow(hwnd) };
        }
        unsafe { SetThreadDpiAwarenessContext(self.previous_dpi) };
    }
}

fn current() -> Option<Rc<AppHost>> {
    APPLICATION.with(|slot| slot.borrow().clone())
}

pub(crate) fn init() -> Result<()> {
    if current().is_some() {
        return Err("A Win32 application is already running.".into());
    }
    let host = AppHost::create()?;
    bridge::attach_app(host.hwnd.get())?;
    APPLICATION.with(|slot| slot.replace(Some(host)));
    Ok(())
}

pub(crate) fn run() -> Result<()> {
    let host = current().ok_or("Initialize and run Win32 on the same thread.")?;
    let result = host.run();
    host.stop();
    finish(&host);
    result?;
    Ok(())
}

pub(crate) fn stop() {
    if let Some(host) = current() {
        host.stop();
        if !host.running.get() {
            finish(&host);
        }
    } else {
        let _ = bridge::post(AppAction::Stop);
    }
}

fn finish(host: &AppHost) {
    bridge::detach_app(host.hwnd.get());
    APPLICATION.with(|slot| slot.take());
    EVENTS.finish();
}

pub(crate) fn stopping() -> bool {
    current().is_some_and(|app| app.stopping.get())
}

pub(crate) fn retire(window: &Window) {
    if let Some(host) = current() {
        {
            let mut windows = host.windows.borrow_mut();
            if windows
                .get(&window.id())
                .is_some_and(|owned| ptr::eq(&**owned, window))
            {
                windows.remove(&window.id());
            }
        }
        host.stop_if_empty();
    }
}

unsafe extern "system" fn app_proc(
    hwnd: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    if message == RUN_TASKS
        && let Some(host) = current().filter(|host| host.hwnd.get() == hwnd)
    {
        if let Some(action) = bridge::take_action() {
            let result =
                std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| host.action(action)));
            if result.is_err() {
                host.stop();
            }
        }
        LRESULT(0)
    } else if message == WM_QUERYENDSESSION
        && let Some(host) = current().filter(|host| host.hwnd.get() == hwnd)
    {
        if !host.stopping.get() && !EVENTS.send(AppEvent::QuitRequested { system: true }) {
            host.stop();
        }
        LRESULT(1)
    } else if message == WM_ENDSESSION
        && let Some(host) = current().filter(|host| host.hwnd.get() == hwnd)
    {
        if wparam.0 != 0 {
            host.stop();
        }
        LRESULT(0)
    } else {
        unsafe { DefWindowProcW(hwnd, message, wparam, lparam) }
    }
}
