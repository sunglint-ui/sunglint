use std::cell::Cell;
use std::ptr;

use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use objc2::{DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send};
use objc2_app_kit::{NSBackingStoreType, NSWindow, NSWindowStyleMask, NSWorkspace};
use objc2_foundation::{NSPoint, NSRect, NSSize};

use crate::app;
use crate::app_events::WindowId;
use crate::window::WindowHost;

pub(crate) struct ZoomIvars {
    id: WindowId,
    zooming: Cell<bool>,
}

struct ZoomGuard<'a>(&'a Cell<bool>);

impl Drop for ZoomGuard<'_> {
    fn drop(&mut self) {
        self.0.set(false);
    }
}

define_class!(
    #[unsafe(super(NSWindow))]
    #[thread_kind = MainThreadOnly]
    #[name = "SunglintZoomWindow"]
    #[ivars = ZoomIvars]
    pub(crate) struct ZoomWindow;

    impl ZoomWindow {
        #[unsafe(method(zoom:))]
        fn zoom(&self, sender: Option<&AnyObject>) {
            if let Some(host) = self.host() {
                // AppKit uses the current frame to choose between zoom and restore.
                host.finish_zoom();
            }
            self.ivars().zooming.set(true);
            let _guard = ZoomGuard(&self.ivars().zooming);
            let _: () = unsafe { msg_send![super(self), zoom: sender] };
        }

        #[unsafe(method(setFrame:display:animate:))]
        fn set_animated_frame(&self, target: NSRect, display: bool, animate: bool) {
            if animate && self.ivars().zooming.get() {
                // AppKit supplies the target and duration. Its synchronous animation runs
                // outside the run loop modes used by the window's display link.
                let duration = self.animationResizeTime(target);
                if duration.is_finite() && duration > 0.0
                    && !NSWorkspace::sharedWorkspace().accessibilityDisplayShouldReduceMotion()
                    && let Some(host) = self.host()
                    && host.start_zoom(target, display, duration)
                {
                    return;
                }
                self.setFrame_display(target, display);
                return;
            }
            let _: () = unsafe { msg_send![super(self), setFrame: target, display: display, animate: animate] };
        }
    }
);

impl ZoomWindow {
    pub(crate) fn new(
        mtm: MainThreadMarker,
        id: WindowId,
        content: NSRect,
        style: NSWindowStyleMask,
    ) -> Retained<Self> {
        let window = Self::alloc(mtm).set_ivars(ZoomIvars {
            id,
            zooming: Cell::new(false),
        });
        unsafe {
            msg_send![super(window), initWithContentRect: content, styleMask: style,
                backing: NSBackingStoreType::Buffered, defer: false]
        }
    }

    fn host(&self) -> Option<Retained<WindowHost>> {
        app::current(self.mtm())?
            .window(self.ivars().id)
            .filter(|host| ptr::eq(host.window(), &**self) && !host.is_closing())
    }
}

#[derive(Clone, Copy)]
pub(crate) struct ZoomAnimation {
    pub(crate) from: NSRect,
    pub(crate) target: NSRect,
    pub(crate) last_frame: NSRect,
    pub(crate) start: f64,
    pub(crate) duration: f64,
    pub(crate) display: bool,
    pub(crate) drawable_extent: [u32; 2],
}

impl ZoomAnimation {
    pub(crate) fn frame_at(&self, now: f64) -> Option<NSRect> {
        let progress = (now - self.start).max(0.0) / self.duration;
        if progress >= 1.0 {
            return None;
        }
        let eased = progress * progress * (3.0 - 2.0 * progress);
        let lerp = |from, to| from + (to - from) * eased;
        Some(NSRect::new(
            NSPoint::new(
                lerp(self.from.origin.x, self.target.origin.x),
                lerp(self.from.origin.y, self.target.origin.y),
            ),
            NSSize::new(
                lerp(self.from.size.width, self.target.size.width),
                lerp(self.from.size.height, self.target.size.height),
            ),
        ))
    }
}
