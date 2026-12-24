use std::cell::{Cell, RefCell};
use std::ptr;

use dispatch2::DispatchQueue;
use objc2::rc::Retained;
use objc2::runtime::{AnyObject, NSObject, NSObjectProtocol, ProtocolObject};
use objc2::{DefinedClass, MainThreadMarker, MainThreadOnly, Message, define_class, msg_send, sel};
use objc2_app_kit::{
    NSAppearance, NSAppearanceCustomization, NSAppearanceNameAqua, NSAppearanceNameDarkAqua, NSApplication,
    NSAutoresizingMaskOptions, NSColor, NSEventModifierFlags, NSMenu, NSMenuItem, NSTitlebarSeparatorStyle,
    NSView, NSViewLayerContentsPlacement, NSViewLayerContentsRedrawPolicy, NSVisualEffectBlendingMode,
    NSVisualEffectMaterial, NSVisualEffectView, NSWindow, NSWindowButton,
    NSWindowDelegate, NSWindowOcclusionState, NSWindowStyleMask, NSWindowTitleVisibility,
};
use objc2_core_graphics::{CGColorSpace, kCGColorSpaceSRGB};
use objc2_foundation::{
    NSArray, NSNotification, NSPoint, NSRect, NSRunLoop, NSRunLoopCommonModes, NSSize, NSString,
    NSUserDefaults, ns_string,
};
use objc2_metal::{MTLCreateSystemDefaultDevice, MTLPixelFormat};
use objc2_quartz_core::{CACurrentMediaTime, CADisplayLink, CAFrameRateRange, CAMetalLayer};

use crate::app;
use crate::app_events::{Visibility, WindowId, WindowSpec, WindowState};
use crate::bridge;
use crate::controls::{ControlsPosition, WindowControls};
use crate::desktop::{DesktopEvent, MenuSnapshot};
use crate::dialogs::FileDialogs;
use crate::events::Event;
use crate::menu;
use crate::node_api::Result;
use crate::overlay::{OverlayHost, OverlaySurfaceUpdate, screen_overlay_bounds};
use crate::tray::{self, Tray};
use crate::view::WindowView;
use crate::window_metrics::{Metrics, TitleBar};
use crate::zoom::{ZoomAnimation, ZoomWindow};

const MAX_DRAWABLE_DIMENSION: f64 = 16384.0;

pub(crate) struct HostIvars {
    window: Retained<NSWindow>,
    view: Retained<WindowView>,
    overlay_layer: Retained<CAMetalLayer>,
    overlay: RefCell<Option<OverlayHost>>,
    sidebar_material: Option<Retained<NSVisualEffectView>>,
    display_link: RefCell<Option<Retained<CADisplayLink>>>,
    display_rate: Cell<f32>,
    zoom: Cell<Option<ZoomAnimation>>,
    closing: Cell<bool>,
    closed: Cell<bool>,
    menu: RefCell<Option<Retained<NSMenu>>>,
    geometry: Cell<[f64; 3]>,
    geometry_checks: Cell<u8>,
    dialogs: FileDialogs,
    tray: RefCell<Option<Tray>>,
    controls: WindowControls,
    entering_full_screen: Cell<bool>,
}

define_class!(
    // The host and its delegate callbacks run on the AppKit main thread.
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "SunglintWindowHost"]
    #[ivars = HostIvars]
    pub(crate) struct WindowHost;

    unsafe impl NSObjectProtocol for WindowHost {}

    impl WindowHost {
        #[unsafe(method(displayTick:))]
        fn display_tick(&self, _: &CADisplayLink) { self.send_display_tick(); }

        #[unsafe(method(sunglintOpenTray:))]
        fn open_tray(&self, _: &AnyObject) {
            if !self.is_closing() {
                self.set_visibility(Visibility::Focus);
            }
        }

        #[unsafe(method(sunglintSelectMenuItem:))]
        fn select_menu_item(&self, item: &NSMenuItem) {
            if !self.is_closing() && item.isEnabled() {
                let (revision, command) = menu::selected(item);
                bridge::send(self.id(), Event::Desktop(DesktopEvent::MenuSelect { revision, command }));
            }
        }
    }

    unsafe impl NSWindowDelegate for WindowHost {
        #[unsafe(method(windowDidResize:))]
        fn resized(&self, _: &NSNotification) { self.refresh_metrics(); }

        #[unsafe(method(windowWillStartLiveResize:))]
        fn will_start_live_resize(&self, _: &NSNotification) {
            if self.stop_zoom().is_some() {
                self.refresh_metrics();
            }
        }

        #[unsafe(method(windowWillEnterFullScreen:))]
        fn will_enter_full_screen(&self, _: &NSNotification) {
            self.stop_zoom();
            self.ivars().entering_full_screen.set(true);
            self.refresh_metrics();
        }

        #[unsafe(method(windowDidEnterFullScreen:))]
        fn entered_full_screen(&self, _: &NSNotification) {
            self.ivars().entering_full_screen.set(false);
            self.refresh_metrics();
        }

        #[unsafe(method(windowDidFailToEnterFullScreen:))]
        fn failed_to_enter_full_screen(&self, _: &NSWindow) {
            self.ivars().entering_full_screen.set(false);
            self.refresh_metrics();
        }

        #[unsafe(method(windowDidExitFullScreen:))]
        fn exited_full_screen(&self, _: &NSNotification) {
            self.ivars().entering_full_screen.set(false);
            self.refresh_metrics();
            // AppKit may re-lay out the title bar on the next cycle after exiting full screen.
            let id = self.id();
            DispatchQueue::main().exec_async(move || app::on_window(id, WindowHost::refresh_metrics));
        }

        #[unsafe(method(windowDidMove:))]
        fn moved(&self, _: &NSNotification) {
            self.view().invalidate_text_coordinates();
            bridge::update_overlay_screen_bounds(self.id(), screen_overlay_bounds(self.window()));
            if let Some(overlay) = self.ivars().overlay.borrow().as_ref() {
                overlay.reposition(self.window(), self.window().backingScaleFactor());
            }
        }

        #[unsafe(method(windowDidChangeScreen:))]
        fn screen_changed(&self, _: &NSNotification) { self.refresh_metrics(); }

        #[unsafe(method(windowDidChangeBackingProperties:))]
        fn backing_changed(&self, _: &NSNotification) { self.refresh_metrics(); }

        #[unsafe(method(windowDidChangeOcclusionState:))]
        fn occlusion_changed(&self, _: &NSNotification) { self.refresh_metrics(); }

        #[unsafe(method(windowDidMiniaturize:))]
        fn minimized(&self, _: &NSNotification) { self.refresh_metrics(); }

        #[unsafe(method(windowDidDeminiaturize:))]
        fn restored(&self, _: &NSNotification) { self.refresh_metrics(); }

        #[unsafe(method(windowDidBecomeKey:))]
        fn became_key(&self, _: &NSNotification) {
            self.refresh_metrics();
            app::on_app(app::AppHost::refresh_menu);
        }

        #[unsafe(method(windowDidResignKey:))]
        fn resigned_key(&self, _: &NSNotification) {
            self.view().reset_text_input();
            if self.is_tray() && self.window().isVisible() && self.window().attachedSheet().is_none() {
                self.window().orderOut(None);
            }
            self.refresh_metrics();
            DispatchQueue::main().exec_async(|| app::on_app(app::AppHost::refresh_menu));
        }

        #[unsafe(method(windowShouldClose:))]
        fn should_close(&self, _: &NSWindow) -> bool {
            if self.is_tray() {
                self.set_visibility(Visibility::Hide);
            } else if !self.is_closing()
                && !bridge::send_app_event(crate::app_events::AppEvent::CloseRequested(self.id()))
            {
                self.request_close();
            }
            false
        }

        #[unsafe(method(windowWillClose:))]
        fn will_close(&self, _: &NSNotification) { self.did_close(); }
    }
);

impl WindowHost {
    fn new(
        mtm: MainThreadMarker,
        window: Retained<NSWindow>,
        view: Retained<WindowView>,
        overlay_layer: Retained<CAMetalLayer>,
        sidebar_material: Option<Retained<NSVisualEffectView>>,
    ) -> Retained<Self> {
        let this = Self::alloc(mtm).set_ivars(HostIvars {
            window,
            view,
            overlay_layer,
            overlay: RefCell::new(None),
            sidebar_material,
            display_link: RefCell::new(None),
            display_rate: Cell::new(0.0),
            zoom: Cell::new(None),
            closing: Cell::new(false),
            closed: Cell::new(false),
            menu: RefCell::default(),
            geometry: Cell::new([0.0; 3]),
            geometry_checks: Cell::new(2),
            dialogs: FileDialogs::default(),
            tray: RefCell::default(),
            controls: WindowControls::new(),
            entering_full_screen: Cell::new(false),
        });
        unsafe { msg_send![super(this), init] }
    }

    pub(crate) fn window(&self) -> &NSWindow {
        &self.ivars().window
    }

    pub(crate) fn view(&self) -> &WindowView {
        &self.ivars().view
    }

    pub(crate) fn set_dark_mode(&self, dark: bool) {
        let Some(material) = &self.ivars().sidebar_material else {
            return;
        };
        let name = unsafe { if dark { NSAppearanceNameDarkAqua } else { NSAppearanceNameAqua } };
        let appearance = NSAppearance::appearanceNamed(name);
        material.setAppearance(appearance.as_deref());
    }

    pub(crate) fn file_dialogs(&self) -> &FileDialogs {
        &self.ivars().dialogs
    }

    pub(crate) fn id(&self) -> WindowId {
        self.view().id()
    }

    pub(crate) fn is_closing(&self) -> bool {
        self.ivars().closing.get() || self.ivars().closed.get()
    }

    pub(crate) fn is_tray(&self) -> bool {
        self.ivars().tray.borrow().is_some()
    }

    pub(crate) fn menu(&self) -> Option<Retained<NSMenu>> {
        self.ivars().menu.borrow().clone()
    }

    pub(crate) fn set_menu_bar(&self, snapshot: Option<&MenuSnapshot>) {
        if let Some(app) = app::current(self.mtm()) {
            let menu = snapshot.map(|snapshot| make_menu(self.mtm(), app.title(), Some((self, snapshot))));
            self.ivars().menu.replace(menu);
            app.refresh_menu();
        }
    }

    pub(crate) fn set_overlay_surface(&self, update: OverlaySurfaceUpdate) {
        if self.is_closing() {
            return;
        }
        if !update.active || update.bounds[2] <= 0.0 || update.bounds[3] <= 0.0 {
            if let Some(overlay) = self.ivars().overlay.borrow().as_ref() {
                overlay.hide(self.window());
            } else {
                bridge::update_overlay(self.id(), false, [0, 0]);
            }
            return;
        }
        let mut slot = self.ivars().overlay.borrow_mut();
        let overlay = slot.get_or_insert_with(|| {
            OverlayHost::new(self.mtm(), self.id(), self.ivars().overlay_layer.clone())
        });
        let changed = overlay.apply(self.window(), self.window().backingScaleFactor(), update);
        drop(slot);
        if changed {
            app::request_frame(self.id());
            self.resume_frames();
        }
    }

    pub(crate) fn set_visibility(&self, visibility: Visibility) {
        let window = self.window();
        match visibility {
            Visibility::Hide => {
                if let Some(overlay) = self.ivars().overlay.borrow().as_ref() {
                    overlay.hide(window);
                }
                window.orderOut(None);
            }
            Visibility::Show | Visibility::Focus => {
                let origin = self.ivars().tray.borrow().as_ref()
                    .and_then(|tray| tray.origin(window, self.mtm()));
                if let Some(origin) = origin {
                    window.setFrameOrigin(origin);
                }
                if window.isMiniaturized() {
                    window.deminiaturize(None);
                }
                if matches!(visibility, Visibility::Focus) {
                    if !self.is_tray() {
                        NSApplication::sharedApplication(self.mtm()).activate();
                    }
                    window.makeKeyAndOrderFront(None);
                } else {
                    window.orderFront(None);
                }
            }
        }
        self.refresh_metrics();
    }

    pub(crate) fn set_state(&self, state: WindowState) {
        let window = self.window();
        let fullscreen = window.styleMask().contains(NSWindowStyleMask::FullScreen);
        match state {
            WindowState::Minimize => {
                if !window.isMiniaturized() {
                    window.miniaturize(None);
                }
            }
            WindowState::Unminimize => {
                if window.isMiniaturized() {
                    window.deminiaturize(None);
                }
            }
            WindowState::Maximize => {
                if !fullscreen && !window.isZoomed() {
                    window.zoom(None);
                }
            }
            WindowState::Unmaximize => {
                if !fullscreen && window.isZoomed() {
                    window.zoom(None);
                }
            }
            WindowState::EnterFullscreen => {
                if !fullscreen && !self.ivars().entering_full_screen.get() {
                    window.toggleFullScreen(None);
                }
            }
            WindowState::ExitFullscreen => {
                if fullscreen {
                    window.toggleFullScreen(None);
                }
            }
        }
        self.refresh_metrics();
    }

    pub(crate) fn request_close(&self) {
        if self.is_closing() {
            return;
        }
        self.ivars().closing.set(true);
        self.set_display_paused(true);
        if let Some(overlay) = self.ivars().overlay.borrow().as_ref() {
            overlay.hide(self.window());
        }
        self.file_dialogs().cancel();
        self.view().reset_text_input();
        self.window().orderOut(None);
        if !bridge::begin_close(self.id()) {
            self.finish_close();
        }
    }

    pub(crate) fn finish_close(&self) {
        if !self.ivars().closed.get() {
            self.window().close();
        }
    }

    fn drawable_ordered(&self) -> bool {
        let window = self.window();
        window.isVisible() && !window.isMiniaturized() && window.screen().is_some()
    }

    fn unoccluded(&self) -> bool {
        self.window().occlusionState().contains(NSWindowOcclusionState::Visible)
    }

    fn set_display_paused(&self, paused: bool) {
        let link = self.ivars().display_link.borrow().clone();
        if let Some(link) = link {
            link.setPaused(paused);
        }
    }

    fn update_display_rate(&self) {
        let Some(link) = self.ivars().display_link.borrow().clone() else {
            return;
        };
        let max = self
            .window()
            .screen()
            .map(|screen| screen.maximumFramesPerSecond())
            .filter(|&fps| fps > 0)
            .unwrap_or(60) as f32;
        if self.ivars().display_rate.replace(max) == max {
            return;
        }
        bridge::set_display_rate(self.id(), max);
        link.setPreferredFrameRateRange(CAFrameRateRange {
            minimum: max.min(60.0),
            maximum: max,
            preferred: max,
        });
    }

    fn send_display_tick(&self) {
        if self.is_closing() {
            return;
        }
        let now = CACurrentMediaTime();
        self.advance_zoom(now);
        // AppKit can deliver a resize notification before updating the content view.
        // Only poll bounds for a couple ticks after a metrics event instead of every steady-state VSync.
        let checks = self.ivars().geometry_checks.get();
        if checks > 0 {
            self.ivars().geometry_checks.set(checks - 1);
            if self.content_geometry() != self.ivars().geometry.get() {
                self.refresh_metrics();
            }
        }
        if !bridge::display_tick(self.id(), now * 1000.0) && self.ivars().zoom.get().is_none() {
            self.set_display_paused(true);
        }
    }

    pub(crate) fn start_zoom(&self, target: NSRect, display: bool, duration: f64) -> bool {
        if !self.drawable_ordered() || !self.unoccluded() {
            return false;
        }
        let from = self.window().frame();
        let [width, height, scale] = self.content_geometry();
        // Hold the drawable extent through the transition so a new window size doesn't discard
        // pending drawables. Layout still tracks the current view bounds on each frame.
        let drawable_extent = pixel_extent(
            [
                width + (target.size.width - from.size.width).max(0.0),
                height + (target.size.height - from.size.height).max(0.0),
            ],
            scale,
        );
        self.ivars().zoom.set(Some(ZoomAnimation {
            from,
            target,
            last_frame: from,
            start: CACurrentMediaTime(),
            duration,
            display,
            drawable_extent,
        }));
        self.view().setLayerContentsPlacement(NSViewLayerContentsPlacement::ScaleAxesIndependently);
        self.set_display_paused(false);
        true
    }

    fn advance_zoom(&self, now: f64) {
        let Some(mut zoom) = self.ivars().zoom.get() else { return };
        if self.window().frame() != zoom.last_frame {
            // A native move or resize takes ownership of the new frame.
            self.stop_zoom();
            self.refresh_metrics();
        } else if let Some(frame) = zoom.frame_at(now) {
            self.window().setFrame_display(frame, zoom.display);
            zoom.last_frame = self.window().frame();
            if self.ivars().zoom.get().is_some_and(|active| active.start == zoom.start) {
                self.ivars().zoom.set(Some(zoom));
            }
        } else {
            self.finish_zoom();
        }
    }

    fn stop_zoom(&self) -> Option<ZoomAnimation> {
        let zoom = self.ivars().zoom.take()?;
        self.view().setLayerContentsPlacement(NSViewLayerContentsPlacement::TopLeft);
        Some(zoom)
    }

    pub(crate) fn finish_zoom(&self) {
        if let Some(zoom) = self.stop_zoom() {
            self.window().setFrame_display(zoom.target, zoom.display);
            self.refresh_metrics();
        }
    }

    pub(crate) fn resume_frames(&self) {
        if self.drawable_ordered() && self.unoccluded() {
            self.set_display_paused(false);
        } else {
            self.refresh_metrics();
        }
    }

    fn content_geometry(&self) -> [f64; 3] {
        let bounds = self.view().bounds().size;
        [bounds.width, bounds.height, self.window().backingScaleFactor()]
    }

    fn refresh_metrics(&self) {
        if self.is_closing() {
            return;
        }
        let ordered = self.drawable_ordered();
        let visible = ordered && self.unoccluded();
        let zoom = self.ivars().zoom.get();
        if !visible && zoom.is_some() {
            self.finish_zoom();
            return;
        }
        self.place_window_controls();
        let geometry = self.content_geometry();
        let [points_wide, points_high, scale] = geometry;
        let layout_extent = pixel_extent([points_wide, points_high], scale);
        let drawable_extent = zoom.map_or(layout_extent, |zoom| zoom.drawable_extent);
        let layer = self.view().metal_layer();
        if layer.contentsScale() != scale {
            layer.setContentsScale(scale);
        }
        let [width, height] = drawable_extent.map(f64::from);
        let extent = NSSize::new(width, height);
        if layer.drawableSize() != extent {
            layer.setDrawableSize(extent);
        }
        let names =
            NSArray::from_slice(&unsafe { [NSAppearanceNameAqua, NSAppearanceNameDarkAqua] });
        let dark = self
            .view()
            .effectiveAppearance()
            .bestMatchFromAppearancesWithNames(&names)
            .is_some_and(|appearance| {
                appearance.isEqualToString(unsafe { NSAppearanceNameDarkAqua })
            });
        let startup_ready = !visible && ordered
            && geometry.iter().all(|value| value.is_finite() && *value > 0.0);
        self.ivars().geometry.set(geometry);
        self.ivars().geometry_checks.set(2);
        self.update_display_rate();
        bridge::update_overlay_screen_bounds(self.id(), screen_overlay_bounds(self.window()));
        if let Some(overlay) = self.ivars().overlay.borrow().as_ref() {
            if visible {
                if overlay.reposition(self.window(), scale) {
                    app::request_frame(self.id());
                }
            } else {
                overlay.hide(self.window());
            }
        }
        let window = self.window();
        let fullscreen = window.styleMask().contains(NSWindowStyleMask::FullScreen);
        let minimized = window.isMiniaturized();
        let maximized = !fullscreen && window.isZoomed();
        bridge::update_metrics(
            self.id(),
            Metrics {
                width: points_wide,
                height: points_high,
                scale,
                visible,
                dark,
                focused: window.isKeyWindow(),
                minimized,
                maximized,
                fullscreen,
                title_bar: self.title_bar(),
                geometry_generation: 0,
            },
            layout_extent,
            drawable_extent,
            zoom.is_some(),
            startup_ready,
        );
        if !visible {
            self.set_display_paused(true);
            bridge::flush_paused_frame(self.id(), CACurrentMediaTime() * 1000.0);
        }
    }

    pub(crate) fn set_controls_position(&self, position: Option<ControlsPosition>) {
        if self.ivars().controls.set_position(self.window(), position) {
            self.refresh_metrics();
        }
    }

    pub(crate) fn set_controls_visible(&self, visible: bool) {
        if self.window().styleMask().contains(NSWindowStyleMask::FullSizeContentView) {
            self.ivars().controls.set_visible(self.window(), visible);
        }
    }

    fn place_window_controls(&self) {
        if !self.ivars().entering_full_screen.get() {
            self.ivars().controls.place(self.window());
        }
    }

    fn title_bar(&self) -> TitleBar {
        let window = self.window();
        let style = window.styleMask();
        // A full-screen window hides its controls until the pointer reveals the menu bar above the content.
        if !style.contains(NSWindowStyleMask::FullSizeContentView)
            || style.contains(NSWindowStyleMask::FullScreen)
            || self.ivars().entering_full_screen.get()
        {
            return TitleBar::EMPTY;
        }
        let view = self.view();
        let layout = view.convertRect_fromView(window.contentLayoutRect(), None);
        let frames = [NSWindowButton::CloseButton, NSWindowButton::MiniaturizeButton, NSWindowButton::ZoomButton]
            .into_iter()
            .filter_map(|kind| window.standardWindowButton(kind))
            .filter(|button| !button.isHiddenOrHasHiddenAncestor())
            .map(|button| {
                let bounds = view.convertRect_fromView(button.bounds(), Some(&button));
                [bounds.origin.x, bounds.origin.y, bounds.size.width, bounds.size.height]
            })
            .collect::<Vec<_>>();
        let band = layout.origin.y.max(self.ivars().controls.band());
        TitleBar::from_controls(view.bounds().size.width, band, &frames)
    }

    fn did_close(&self) {
        if self.ivars().closed.replace(true) {
            return;
        }
        let _host = self.retain();
        self.file_dialogs().cancel();
        self.view().reset_text_input();
        let link = self.ivars().display_link.borrow_mut().take();
        if let Some(link) = link {
            link.invalidate();
        }
        if let Some(overlay) = self.ivars().overlay.borrow_mut().take() {
            overlay.close(self.window());
        }
        drop(self.ivars().tray.take());
        bridge::detach(self.id());
        if let Some(app) = app::current(self.mtm()) {
            app.retire(self.id());
        }
    }

    pub(crate) fn create(mtm: MainThreadMarker, spec: WindowSpec, sidebar_material: bool) -> Result<Retained<Self>> {
        let WindowSpec {
            id,
            title,
            width,
            height,
            frameless,
            tray_tooltip,
        } = spec;
        let title = NSString::from_str(&String::from_utf16_lossy(&title));
        let device = MTLCreateSystemDefaultDevice().ok_or("Metal device unavailable.")?;
        let color_space = CGColorSpace::with_name(Some(unsafe { kCGColorSpaceSRGB }))
            .ok_or("Could not create the window color space.")?;
        let frame = NSRect::new(NSPoint::ZERO, NSSize::new(width, height));
        let mut style = NSWindowStyleMask::Titled
            | NSWindowStyleMask::Closable
            | NSWindowStyleMask::Miniaturizable
            | NSWindowStyleMask::Resizable;
        if frameless {
            style |= NSWindowStyleMask::FullSizeContentView;
        }
        let window = if tray_tooltip.is_some() {
            tray::panel(mtm, frame)
        } else {
            ZoomWindow::new(mtm, id, frame, style).into_super()
        };
        // Rust owns the window's retained reference, including after -close.
        unsafe { window.setReleasedWhenClosed(false) };
        window.setTitle(&title);
        if frameless {
            window.setTitleVisibility(NSWindowTitleVisibility::Hidden);
            window.setTitlebarAppearsTransparent(true);
            window.setTitlebarSeparatorStyle(NSTitlebarSeparatorStyle::None);
            window.setMovableByWindowBackground(false);
        }
        let view = WindowView::new(id, frame, mtm);
        view.setWantsLayer(true);
        view.setLayerContentsRedrawPolicy(NSViewLayerContentsRedrawPolicy::Never);
        // Keep the last frame at its original size while the worker renders the new extent.
        view.setLayerContentsPlacement(NSViewLayerContentsPlacement::TopLeft);
        let material = if sidebar_material {
            let material = NSVisualEffectView::initWithFrame(NSVisualEffectView::alloc(mtm), frame);
            material.setMaterial(NSVisualEffectMaterial::Sidebar);
            material.setBlendingMode(NSVisualEffectBlendingMode::BehindWindow);
            let autoresize = NSAutoresizingMaskOptions::ViewWidthSizable | NSAutoresizingMaskOptions::ViewHeightSizable;
            material.setAutoresizingMask(autoresize);
            view.setAutoresizingMask(autoresize);
            // Keep the material below the Metal view and apply its appearance independently.
            let root = NSView::initWithFrame(NSView::alloc(mtm), frame);
            root.addSubview(&material);
            root.addSubview(&view);
            window.setOpaque(false);
            window.setBackgroundColor(Some(&NSColor::clearColor()));
            window.setContentView(Some(&root));
            Some(material)
        } else {
            window.setContentView(Some(&view));
            None
        };
        window.makeFirstResponder(Some(&view));
        window.center();
        let layer = view.metal_layer();
        layer.setDevice(Some(&device));
        layer.setPixelFormat(MTLPixelFormat::BGRA8Unorm);
        // Keep drawables framebuffer-only for lossless framebuffer compression and scanout;
        // partial redraw and backdrop filters render into a retained private texture first.
        layer.setFramebufferOnly(true);
        layer.setOpaque(material.is_none());
        layer.setColorspace(Some(&color_space));
        let overlay_layer = CAMetalLayer::layer();
        overlay_layer.setDevice(Some(&device));
        overlay_layer.setPixelFormat(MTLPixelFormat::BGRA8Unorm);
        overlay_layer.setFramebufferOnly(true);
        overlay_layer.setOpaque(false);
        overlay_layer.setColorspace(Some(&color_space));
        let host = WindowHost::new(mtm, window, view, overlay_layer.clone(), material);
        if let Some(tooltip) = tray_tooltip {
            host.ivars().tray.replace(Some(Tray::new(&host, &tooltip, mtm)?));
        }
        bridge::attach(id, host.view().metal_layer().clone(), overlay_layer)?;
        // The display link retains its target until invalidated by did_close.
        let link = unsafe {
            host.view()
                .displayLinkWithTarget_selector(&host, sel!(displayTick:))
        };
        link.setPaused(true);
        unsafe { link.addToRunLoop_forMode(&NSRunLoop::mainRunLoop(), NSRunLoopCommonModes) };
        host.ivars().display_link.replace(Some(link));
        host.window()
            .setDelegate(Some(ProtocolObject::from_ref(&*host)));
        host.refresh_metrics();
        Ok(host)
    }
}

fn pixel_extent(points: [f64; 2], scale: f64) -> [u32; 2] {
    points.map(|points| (points * scale).round().clamp(1.0, MAX_DRAWABLE_DIMENSION) as u32)
}

/// Zoom or minimize the window as the user's "double-click a window's title bar" setting asks.
pub(crate) fn perform_title_bar_double_click(window: &NSWindow) {
    let defaults = NSUserDefaults::standardUserDefaults();
    let action = defaults.stringForKey(ns_string!("AppleActionOnDoubleClick"));
    match action.as_ref().map(|action| action.to_string()).as_deref() {
        Some("None") => {}
        Some("Minimize") => window.performMiniaturize(None),
        Some(_) => window.performZoom(None),
        None if defaults.boolForKey(ns_string!("AppleMiniaturizeOnDoubleClick")) => window.performMiniaturize(None),
        None => window.performZoom(None),
    }
}

pub(crate) fn view_metrics_changed(view: &WindowView) {
    if let Some(host) = app::current(view.mtm()).and_then(|app| app.window(view.id()))
        && ptr::eq(host.view(), view)
    {
        host.refresh_metrics();
    }
}

pub(crate) fn wake_display_link(view: &WindowView) {
    if let Some(host) = app::current(view.mtm()).and_then(|app| app.window(view.id()))
        && ptr::eq(host.view(), view)
    {
        host.resume_frames();
    }
}

pub(crate) fn make_menu(
    mtm: MainThreadMarker,
    title: &NSString,
    custom: Option<(&AnyObject, &MenuSnapshot)>,
) -> Retained<NSMenu> {
    let bar = NSMenu::new(mtm);
    let app = NSMenu::initWithTitle(NSMenu::alloc(mtm), title);
    let quit = NSString::from_str(&format!("Quit {title}"));
    unsafe {
        app.addItemWithTitle_action_keyEquivalent(&quit, Some(sel!(terminate:)), ns_string!("q"))
    };
    let app_item = NSMenuItem::new(mtm);
    app_item.setSubmenu(Some(&app));
    bar.addItem(&app_item);

    if let Some((target, snapshot)) = custom {
        menu::append(mtm, &bar, target, snapshot);
    }

    let edit = NSMenu::initWithTitle(NSMenu::alloc(mtm), ns_string!("Edit"));
    unsafe {
        edit.addItemWithTitle_action_keyEquivalent(
            ns_string!("Undo"),
            Some(sel!(undo:)),
            ns_string!("z"),
        )
    };
    let redo = unsafe {
        edit.addItemWithTitle_action_keyEquivalent(
            ns_string!("Redo"),
            Some(sel!(redo:)),
            ns_string!("z"),
        )
    };
    redo.setKeyEquivalentModifierMask(NSEventModifierFlags::Command | NSEventModifierFlags::Shift);
    edit.addItem(&NSMenuItem::separatorItem(mtm));
    for (label, selector, key) in [
        (ns_string!("Cut"), sel!(cut:), ns_string!("x")),
        (ns_string!("Copy"), sel!(copy:), ns_string!("c")),
        (ns_string!("Paste"), sel!(paste:), ns_string!("v")),
        (ns_string!("Select All"), sel!(selectAll:), ns_string!("a")),
    ] {
        unsafe { edit.addItemWithTitle_action_keyEquivalent(label, Some(selector), key) };
    }
    let item = NSMenuItem::new(mtm);
    item.setSubmenu(Some(&edit));
    bar.addItem(&item);
    bar
}
