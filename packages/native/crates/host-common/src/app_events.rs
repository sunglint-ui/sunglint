use std::ffi::{CStr, c_void};
use std::marker::PhantomData;
use std::ptr::null_mut;
use std::sync::{Mutex, MutexGuard, PoisonError};

use napi_sys::*;

use crate::js::{Object, number, wide_string};
use crate::node_api::{Result, check, guarded, value};
use crate::window_metrics::Metrics;

pub type WindowId = u32;

pub fn window_id(env: napi_env, input: napi_value) -> Result<WindowId> {
    let id = number(env, input)?;
    if id.fract() != 0.0 || !(1.0..=f64::from(WindowId::MAX)).contains(&id) {
        return Err("Invalid native window ID.".into());
    }
    Ok(id as WindowId)
}

pub struct WindowSpec {
    pub id: WindowId,
    pub title: Vec<u16>,
    pub width: f64,
    pub height: f64,
    pub frameless: bool,
    pub tray_tooltip: Option<Vec<u16>>,
}

impl WindowSpec {
    pub fn from_js(
        env: napi_env,
        [id, title, width, height]: [napi_value; 4],
        frameless: bool,
    ) -> Result<Self> {
        let id = window_id(env, id)?;
        let title = wide_string(env, title)?;
        let width = number(env, width)?;
        let height = number(env, height)?;
        if width < 1.0 || height < 1.0 || title.contains(&0) {
            return Err("Expected a window title and positive dimensions.".into());
        }
        Ok(Self {
            id,
            title,
            width,
            height,
            frameless,
            tray_tooltip: None,
        })
    }

    pub fn tray_from_js(
        env: napi_env,
        [id, title, width, height, tooltip]: [napi_value; 5],
    ) -> Result<Self> {
        let mut spec = Self::from_js(env, [id, title, width, height], false)?;
        let tooltip = wide_string(env, tooltip)?;
        if tooltip.contains(&0) {
            return Err("Expected a tray tooltip without a null character.".into());
        }
        spec.tray_tooltip = Some(tooltip);
        Ok(spec)
    }
}

pub enum Visibility {
    Show,
    Hide,
    Focus,
}

impl Visibility {
    pub fn from_js(env: napi_env, value: napi_value) -> Result<Self> {
        match String::from_utf16_lossy(&wide_string(env, value)?).as_str() {
            "show" => Ok(Self::Show),
            "hide" => Ok(Self::Hide),
            "focus" => Ok(Self::Focus),
            _ => Err("Unknown native window visibility command.".into()),
        }
    }
}

pub enum WindowState {
    Minimize,
    Unminimize,
    Maximize,
    Unmaximize,
    EnterFullscreen,
    ExitFullscreen,
}

impl WindowState {
    pub fn from_js(env: napi_env, value: napi_value) -> Result<Self> {
        match String::from_utf16_lossy(&wide_string(env, value)?).as_str() {
            "minimize" => Ok(Self::Minimize),
            "unminimize" => Ok(Self::Unminimize),
            "maximize" => Ok(Self::Maximize),
            "unmaximize" => Ok(Self::Unmaximize),
            "fullscreen" => Ok(Self::EnterFullscreen),
            "exitfullscreen" => Ok(Self::ExitFullscreen),
            _ => Err("Unknown native window state command.".into()),
        }
    }
}

pub trait WindowEvent {
    fn write(&self, env: napi_env, object: Object) -> Result<&'static CStr>;
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct PointerState {
    pub buttons: u32,
    pub shift: bool,
    pub ctrl: bool,
    pub alt: bool,
    pub meta: bool,
}

impl PointerState {
    pub fn write(&self, object: Object) -> Result<()> {
        object.number(c"buttons", f64::from(self.buttons))?;
        object.boolean(c"shiftKey", self.shift)?;
        object.boolean(c"ctrlKey", self.ctrl)?;
        object.boolean(c"altKey", self.alt)?;
        object.boolean(c"metaKey", self.meta)
    }
}

pub enum AppEvent<E> {
    Window(WindowId, E),
    Opened { id: WindowId, metrics: Metrics, sidebar_material: bool },
    OpenFailed(WindowId, String),
    CloseRequested(WindowId),
    Closing(WindowId),
    Closed(WindowId),
    NotificationResult(u32, std::result::Result<bool, String>),
    #[cfg(target_os = "macos")]
    AppMenuSelect {
        window: Option<WindowId>,
        revision: u32,
        command: u16,
    },
    #[cfg(target_os = "macos")]
    Reopen {
        has_visible_windows: bool,
    },
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    OpenFiles(Vec<String>),
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    OpenUrls(Vec<String>),
    AppActive(bool),
    QuitRequested {
        system: bool,
    },
    Stopped,
}

impl<E: WindowEvent> AppEvent<E> {
    fn to_js(&self, env: napi_env) -> Result<napi_value> {
        let object = Object::new(env)?;
        let (kind, id) = match self {
            Self::Window(id, event) => (event.write(env, object)?, Some(*id)),
            Self::Opened { id, metrics, sidebar_material } => {
                metrics.write(object)?;
                if *sidebar_material {
                    object.boolean(c"sidebarMaterial", true)?;
                }
                (c"opened", Some(*id))
            }
            Self::OpenFailed(id, message) => {
                object.string(c"message", message)?;
                (c"openfailed", Some(*id))
            }
            Self::CloseRequested(id) => (c"closerequested", Some(*id)),
            Self::Closing(id) => (c"closing", Some(*id)),
            Self::Closed(id) => (c"closed", Some(*id)),
            Self::NotificationResult(id, result) => {
                object.number(c"requestId", f64::from(*id))?;
                match result {
                    Ok(accepted) => object.boolean(c"accepted", *accepted)?,
                    Err(message) => object.string(c"message", message)?,
                }
                (c"notificationresult", None)
            }
            #[cfg(target_os = "macos")]
            Self::AppMenuSelect {
                window,
                revision,
                command,
            } => {
                object.number(c"revision", f64::from(*revision))?;
                object.number(c"command", f64::from(*command))?;
                (c"appmenuselect", *window)
            }
            #[cfg(target_os = "macos")]
            Self::Reopen { has_visible_windows } => {
                object.boolean(c"hasVisibleWindows", *has_visible_windows)?;
                (c"reopen", None)
            }
            Self::OpenFiles(paths) => {
                object.strings(c"paths", paths)?;
                (c"openfiles", None)
            }
            Self::OpenUrls(urls) => {
                object.strings(c"urls", urls)?;
                (c"openurls", None)
            }
            Self::AppActive(active) => {
                object.boolean(c"active", *active)?;
                (c"appactive", None)
            }
            Self::QuitRequested { system } => {
                object.label(c"reason", if *system { c"system" } else { c"user" })?;
                (c"quitrequested", None)
            }
            Self::Stopped => (c"stopped", None),
        };
        object.label(c"type", kind)?;
        if let Some(id) = id {
            object.number(c"windowId", f64::from(id))?;
        }
        Ok(object.handle)
    }
}

struct Subscription {
    env: napi_env,
    callback: napi_threadsafe_function,
    token: usize,
    closing: bool,
}

// The environment is compared by identity. The mutex serializes use of the TSFN.
unsafe impl Send for Subscription {}

pub struct AppEvents<E> {
    subscriber: Mutex<Option<Subscription>>,
    disconnected: fn(),
    event: PhantomData<fn(E)>,
}

impl<E: WindowEvent + Send + 'static> AppEvents<E> {
    pub const fn new(disconnected: fn()) -> Self {
        Self {
            subscriber: Mutex::new(None),
            disconnected,
            event: PhantomData,
        }
    }

    fn state(&self) -> MutexGuard<'_, Option<Subscription>> {
        self.subscriber
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    pub fn subscribe(&'static self, env: napi_env, callback: napi_value) -> Result<()> {
        let mut state = self.state();
        if state.is_some() {
            return Err("The native application already has a subscriber.".into());
        }
        let name = value("create application event name", |out| unsafe {
            napi_create_string_utf8(env, c"sunglint application events".as_ptr(), -1, out)
        })?;
        let token = Box::into_raw(Box::new(self));
        let mut subscription = Subscription {
            env,
            callback: null_mut(),
            token: token.addr(),
            closing: false,
        };
        let status = unsafe {
            napi_create_threadsafe_function(
                env,
                callback,
                null_mut(),
                name,
                0,
                1,
                token.cast(),
                Some(Self::finalize),
                null_mut(),
                Some(Self::deliver),
                &mut subscription.callback,
            )
        };
        if let Err(error) = check(status, "subscribe to native application events") {
            unsafe { drop(Box::from_raw(token)) };
            return Err(error);
        }
        *state = Some(subscription);
        Ok(())
    }

    pub fn unsubscribe(&self, env: napi_env) {
        let subscription = self.state().take_if(|subscriber| subscriber.env == env);
        Self::release(subscription, ThreadsafeFunctionReleaseMode::abort);
    }

    pub fn send(&self, event: AppEvent<E>) -> bool {
        Self::enqueue(self.state().as_mut(), event)
    }

    pub fn finish(&self) {
        let subscription = {
            let mut state = self.state();
            Self::enqueue(state.as_mut(), AppEvent::Stopped);
            state.take()
        };
        Self::release(subscription, ThreadsafeFunctionReleaseMode::release);
    }

    fn enqueue(subscriber: Option<&mut Subscription>, event: AppEvent<E>) -> bool {
        let Some(subscriber) = subscriber.filter(|subscriber| !subscriber.closing) else {
            return false;
        };
        let data = Box::into_raw(Box::new(event));
        let status = unsafe {
            napi_call_threadsafe_function(
                subscriber.callback,
                data.cast(),
                ThreadsafeFunctionCallMode::nonblocking,
            )
        };
        if status == Status::napi_ok {
            return true;
        }
        unsafe { drop(Box::from_raw(data)) };
        subscriber.closing = status == Status::napi_closing;
        false
    }

    fn release(subscription: Option<Subscription>, mode: napi_threadsafe_function_release_mode) {
        if let Some(subscription) = subscription.filter(|subscriber| !subscriber.closing) {
            unsafe { napi_release_threadsafe_function(subscription.callback, mode) };
        }
    }

    unsafe extern "C" fn finalize(_: napi_env, data: *mut c_void, _: *mut c_void) {
        let events = *unsafe { Box::from_raw(data.cast::<&'static Self>()) };
        // Lock hierarchy DAG: MainThread(AppHost) -> BRIDGE -> EVENTS.
        // Always release the EVENTS subscriber lock before invoking `disconnected` (which dispatches to AppHost).
        let lost = {
            let mut state = events.state();
            state
                .take_if(|subscriber| subscriber.token == data.addr())
                .is_some()
        };
        if lost {
            (events.disconnected)();
        }
    }

    unsafe extern "C" fn deliver(
        env: napi_env,
        callback: napi_value,
        _: *mut c_void,
        data: *mut c_void,
    ) {
        let event = unsafe { Box::from_raw(data.cast::<AppEvent<E>>()) };
        if env.is_null() || callback.is_null() {
            return;
        }
        guarded(env, || {
            let event = event.to_js(env)?;
            let receiver = value("get native event receiver", |out| unsafe {
                napi_get_undefined(env, out)
            })?;
            unsafe { napi_call_function(env, receiver, callback, 1, &event, null_mut()) };
            Ok(null_mut())
        });
    }
}
