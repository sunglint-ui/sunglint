use std::cell::{Cell, OnceCell, RefCell};
use std::collections::HashMap;
use std::ptr;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};

use block2::RcBlock;
use dispatch2::DispatchQueue;
use objc2::rc::{Retained, autoreleasepool};
use objc2::runtime::{NSObject, NSObjectProtocol, ProtocolObject};
use objc2::{DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send};
use objc2_app_kit::{
    NSApplication, NSApplicationActivationPolicy, NSApplicationDelegate, NSApplicationDelegateReply,
    NSApplicationTerminateReply, NSEvent, NSEventModifierFlags, NSEventType, NSMenu, NSMenuItem,
};
use objc2_core_foundation::{CFRunLoop, kCFRunLoopCommonModes};
use objc2_foundation::{
    NSArray, NSNotification, NSOperatingSystemVersion, NSPoint, NSProcessInfo, NSString, NSURL,
};

use crate::app_events::{AppEvent, Visibility, WindowId, WindowSpec};
use crate::bridge::{self, EVENTS};
use crate::desktop::MenuSnapshot;
use crate::menu;
use crate::node_api::Result;
use crate::notifications::NotificationCenter;
use crate::window::{WindowHost, make_menu};

thread_local! {
    static APPLICATION: RefCell<Option<Retained<AppHost>>> = const { RefCell::new(None) };
}
static APP_GENERATION: AtomicU64 = AtomicU64::new(0);
static APP_ACTIVE: AtomicBool = AtomicBool::new(false);

pub(crate) struct AppIvars {
    title: Retained<NSString>,
    default_menu: RefCell<Retained<NSMenu>>,
    windows: RefCell<HashMap<WindowId, Retained<WindowHost>>>,
    notifications: OnceCell<NotificationCenter>,
    stopping: Cell<bool>,
}

define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "SunglintAppHost"]
    #[ivars = AppIvars]
    pub(crate) struct AppHost;

    unsafe impl NSObjectProtocol for AppHost {}

    impl AppHost {
        #[unsafe(method(sunglintSelectMenuItem:))]
        fn select_menu_item(&self, item: &NSMenuItem) {
            if !self.ivars().stopping.get() && item.isEnabled() {
                let (revision, command) = menu::selected(item);
                let app = NSApplication::sharedApplication(self.mtm());
                let window = self.active_window(&app).map(|host| host.id());
                bridge::send_app_event(AppEvent::AppMenuSelect { window, revision, command });
            }
        }
    }

    unsafe impl NSApplicationDelegate for AppHost {
        #[unsafe(method(applicationShouldTerminate:))]
        fn should_terminate(&self, _: &NSApplication) -> NSApplicationTerminateReply {
            if !bridge::send_app_event(AppEvent::QuitRequested { system: false }) {
                stop();
            }
            NSApplicationTerminateReply::TerminateCancel
        }

        #[unsafe(method(applicationShouldTerminateAfterLastWindowClosed:))]
        fn should_terminate_after_last_window(&self, _: &NSApplication) -> bool {
            false
        }

        #[unsafe(method(applicationShouldHandleReopen:hasVisibleWindows:))]
        fn should_handle_reopen(&self, _: &NSApplication, has_visible_windows: bool) -> bool {
            if !self.ivars().stopping.get() {
                bridge::send_app_event(AppEvent::Reopen { has_visible_windows });
            }
            false
        }

        #[unsafe(method(applicationDidBecomeActive:))]
        fn did_become_active(&self, _: &NSNotification) {
            if !self.ivars().stopping.get() {
                bridge::send_app_event(AppEvent::AppActive(true));
            }
        }

        #[unsafe(method(applicationDidResignActive:))]
        fn did_resign_active(&self, _: &NSNotification) {
            if !self.ivars().stopping.get() {
                bridge::send_app_event(AppEvent::AppActive(false));
            }
        }

        #[unsafe(method(application:openURLs:))]
        fn open_urls(&self, _: &NSApplication, urls: &NSArray<NSURL>) {
            if self.ivars().stopping.get() {
                return;
            }
            let mut files = Vec::new();
            let mut external = Vec::new();
            for url in urls.to_vec() {
                if url.isFileURL() {
                    if let Some(path) = url.path() {
                        files.push(path.to_string());
                    }
                } else if let Some(href) = url.absoluteString() {
                    external.push(href.to_string());
                }
            }
            if !files.is_empty() {
                bridge::send_app_event(AppEvent::OpenFiles(files));
            }
            if !external.is_empty() {
                bridge::send_app_event(AppEvent::OpenUrls(external));
            }
        }

        #[unsafe(method(application:openFiles:))]
        fn open_files(&self, app: &NSApplication, filenames: &NSArray<NSString>) {
            if self.ivars().stopping.get() {
                app.replyToOpenOrPrint(NSApplicationDelegateReply::Cancel);
                return;
            }
            let paths: Vec<String> = filenames.to_vec().into_iter().map(|name| name.to_string()).collect();
            if !paths.is_empty() {
                bridge::send_app_event(AppEvent::OpenFiles(paths));
            }
            app.replyToOpenOrPrint(NSApplicationDelegateReply::Success);
        }
    }
);

impl AppHost {
    fn new(mtm: MainThreadMarker, title: Retained<NSString>) -> Retained<Self> {
        let default_menu = make_menu(mtm, &title, None);
        let this = Self::alloc(mtm).set_ivars(AppIvars {
            title,
            default_menu: RefCell::new(default_menu),
            windows: RefCell::default(),
            notifications: OnceCell::new(),
            stopping: Cell::new(false),
        });
        unsafe { msg_send![super(this), init] }
    }

    pub(crate) fn title(&self) -> &NSString {
        &self.ivars().title
    }

    pub(crate) fn window(&self, id: WindowId) -> Option<Retained<WindowHost>> {
        self.ivars().windows.borrow().get(&id).cloned()
    }

    pub(crate) fn notifications(&self) -> Result<&NotificationCenter> {
        if self.ivars().stopping.get() {
            return Err("The AppKit application is stopping.".into());
        }
        let center = &self.ivars().notifications;
        if let Some(center) = center.get() {
            return Ok(center);
        }
        let notifications = NotificationCenter::new()?;
        Ok(center.get_or_init(|| notifications))
    }

    pub(crate) fn create(&self, spec: WindowSpec, sidebar_material: bool) {
        let id = spec.id;
        let result = if self.ivars().stopping.get() || self.window(id).is_some() {
            Err("The AppKit application is stopping or the window ID is already in use.".into())
        } else {
            WindowHost::create(self.mtm(), spec, sidebar_material)
        };
        match result {
            Ok(window) => {
                self.ivars().windows.borrow_mut().insert(id, window.clone());
                if !window.is_tray() {
                    window.set_visibility(Visibility::Focus);
                }
                if !bridge::opened(id, sidebar_material) {
                    window.window().close();
                }
            }
            Err(error) => {
                bridge::send_app_event(AppEvent::OpenFailed(id, error.to_string()));
            }
        }
    }

    pub(crate) fn retire(&self, id: WindowId) {
        let retired = self.ivars().windows.borrow_mut().remove(&id);
        drop(retired);
        self.refresh_menu();
    }

    fn active_window(&self, app: &NSApplication) -> Option<Retained<WindowHost>> {
        let key = app.keyWindow().map(|key| key.sheetParent().unwrap_or(key));
        let mut candidates = key
            .into_iter()
            .chain(app.mainWindow())
            .chain(app.orderedWindows().to_vec());
        let windows = self.ivars().windows.borrow();
        candidates.find_map(|candidate| {
            windows
                .values()
                .find(|host| {
                    !host.is_closing()
                        && !host.is_tray()
                        && host.window().isVisible()
                        && ptr::eq(host.window(), &*candidate)
                })
                .cloned()
        })
    }

    pub(crate) fn set_menu_bar(&self, snapshot: &MenuSnapshot) {
        let menu = make_menu(self.mtm(), self.title(), Some((self, snapshot)));
        self.ivars().default_menu.replace(menu);
        self.refresh_menu();
    }

    pub(crate) fn refresh_menu(&self) {
        if self.ivars().stopping.get() {
            return;
        }
        let app = NSApplication::sharedApplication(self.mtm());
        let menu = self
            .active_window(&app)
            .and_then(|host| host.menu())
            .unwrap_or_else(|| self.ivars().default_menu.borrow().clone());
        if !app
            .mainMenu()
            .is_some_and(|current| ptr::eq(&*current, &*menu))
        {
            app.setMainMenu(Some(&menu));
        }
    }

    fn stop(&self) {
        if self.ivars().stopping.replace(true) {
            return;
        }
        let windows: Vec<_> = self.ivars().windows.borrow().values().cloned().collect();
        for window in windows {
            window.finish_close();
        }
        let app = NSApplication::sharedApplication(self.mtm());
        if app.isRunning() {
            app.stop(None);
            // Wake AppKit even when there is no visible window.
            let event = NSEvent::otherEventWithType_location_modifierFlags_timestamp_windowNumber_context_subtype_data1_data2(
                NSEventType::ApplicationDefined, NSPoint::ZERO, NSEventModifierFlags::empty(), 0.0, 0, None, 0, 0, 0,
            );
            if let Some(event) = event {
                app.postEvent_atStart(&event, true);
            }
        }
    }
}

pub(crate) fn current(_: MainThreadMarker) -> Option<Retained<AppHost>> {
    APPLICATION.with(|slot| slot.borrow().clone())
}

pub(crate) fn has_session() -> bool {
    APP_ACTIVE.load(Ordering::Acquire)
}

pub(crate) fn on_app(action: impl FnOnce(&AppHost) + Send + 'static) {
    on_app_session(generation(), action);
}

pub(crate) fn generation() -> u64 {
    APP_GENERATION.load(Ordering::Acquire)
}

pub(crate) fn on_app_session(expected: u64, action: impl FnOnce(&AppHost) + Send + 'static) {
    let run = move || {
        let mtm = MainThreadMarker::new().expect("AppKit main thread");
        // Work queued during teardown belongs to that application session.
        if generation() == expected
            && let Some(host) = current(mtm)
        {
            autoreleasepool(|_| action(&host));
        }
    };
    if MainThreadMarker::new().is_some() {
        run();
    } else {
        DispatchQueue::main().exec_async(run);
    }
}

pub(crate) fn on_window(id: WindowId, action: impl FnOnce(&WindowHost) + Send + 'static) {
    on_app(move |app| {
        if let Some(window) = app.window(id).filter(|window| !window.is_closing()) {
            action(&window);
        }
    });
}

fn wake_display_link(id: WindowId, generation: u64) {
    if MainThreadMarker::new().is_some() {
        on_window(id, WindowHost::resume_frames);
        return;
    }
    let callback = RcBlock::new(move || {
        if APP_GENERATION.load(Ordering::Acquire) == generation {
            on_window(id, WindowHost::resume_frames);
        }
    });
    let run_loop = CFRunLoop::main().expect("AppKit main run loop");
    // The dispatch main queue can wait for the nested live-resize loop to exit.
    unsafe {
        let mode = kCFRunLoopCommonModes.expect("Core Foundation common modes");
        run_loop.perform_block(Some(mode.as_ref()), Some(&callback));
    }
    run_loop.wake_up();
}

pub(crate) fn request_frame(id: WindowId) {
    let generation = APP_GENERATION.load(Ordering::Acquire);
    // An active display link observes demand directly through the bridge.
    if !bridge::request_frame(id) {
        return;
    }
    wake_display_link(id, generation);
}

pub(crate) fn request_frame_from_worker(id: WindowId) {
    let generation = APP_GENERATION.load(Ordering::Acquire);
    if !bridge::request_frame_from_worker(id) {
        return;
    }
    wake_display_link(id, generation);
}

pub(crate) fn init(mtm: MainThreadMarker, title: Retained<NSString>) -> Result<()> {
    if !NSProcessInfo::processInfo().isOperatingSystemAtLeastVersion(NSOperatingSystemVersion {
        majorVersion: 14,
        minorVersion: 0,
        patchVersion: 0,
    }) {
        return Err("The AppKit window requires macOS 14 or later.".into());
    }
    let app = NSApplication::sharedApplication(mtm);
    if current(mtm).is_some() || app.isRunning() {
        return Err("An AppKit application is already running.".into());
    }
    if app.activationPolicy() != NSApplicationActivationPolicy::Regular
        && !app.setActivationPolicy(NSApplicationActivationPolicy::Regular)
    {
        return Err("Could not activate the AppKit application.".into());
    }
    let host = AppHost::new(mtm, title);
    app.setDelegate(Some(ProtocolObject::from_ref(&*host)));
    app.setMainMenu(Some(&host.ivars().default_menu.borrow()));
    APPLICATION.with(|slot| slot.replace(Some(host)));
    APP_GENERATION.fetch_add(1, Ordering::Release);
    APP_ACTIVE.store(true, Ordering::Release);
    Ok(())
}

pub(crate) fn run(mtm: MainThreadMarker) -> Result<()> {
    let host = current(mtm).ok_or("Initialize the AppKit application before running it.")?;
    let app = NSApplication::sharedApplication(mtm);
    if !host.ivars().stopping.get() {
        app.run();
    }
    host.stop();
    finish(&app, &host);
    Ok(())
}

pub(crate) fn stop() {
    on_app(|host| {
        let app = NSApplication::sharedApplication(host.mtm());
        host.stop();
        if !app.isRunning() {
            finish(&app, host);
        }
    });
}

fn finish(app: &NSApplication, host: &AppHost) {
    APP_ACTIVE.store(false, Ordering::Release);
    let delegate: &ProtocolObject<dyn NSApplicationDelegate> = ProtocolObject::from_ref(host);
    if app
        .delegate()
        .is_some_and(|active| ptr::eq(&*active, delegate))
    {
        app.setDelegate(None);
        app.setMainMenu(None);
    }
    APPLICATION.with(|slot| slot.take());
    APP_GENERATION.fetch_add(1, Ordering::Release);
    EVENTS.finish();
}
