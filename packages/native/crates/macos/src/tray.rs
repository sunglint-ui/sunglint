use objc2::rc::Retained;
use objc2::runtime::NSObjectProtocol;
use objc2::{MainThreadMarker, MainThreadOnly, define_class, msg_send, sel};
use objc2_app_kit::{
    NSBackingStoreType, NSImage, NSPanel, NSScreen, NSSquareStatusItemLength, NSStatusBar,
    NSStatusItem, NSWindow, NSWindowStyleMask,
};
use objc2_foundation::{NSPoint, NSRect, NSString, ns_string};

use crate::node_api::Result;
use crate::window::WindowHost;

define_class!(
    #[unsafe(super(NSPanel, NSWindow, objc2::runtime::NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "SunglintTrayPanel"]
    struct TrayPanel;

    unsafe impl NSObjectProtocol for TrayPanel {}

    impl TrayPanel {
        #[unsafe(method(canBecomeKeyWindow))]
        fn can_become_key(&self) -> bool { true }

        #[unsafe(method(canBecomeMainWindow))]
        fn can_become_main(&self) -> bool { false }
    }
);

pub(crate) fn panel(mtm: MainThreadMarker, frame: NSRect) -> Retained<NSWindow> {
    let panel: Retained<TrayPanel> = unsafe {
        msg_send![
            TrayPanel::alloc(mtm),
            initWithContentRect: frame,
            styleMask: NSWindowStyleMask::NonactivatingPanel,
            backing: NSBackingStoreType::Buffered,
            defer: false,
        ]
    };
    panel.setFloatingPanel(true);
    panel.setHidesOnDeactivate(false);
    panel.setHasShadow(true);
    panel.setMovable(false);
    panel.into_super().into_super()
}

pub(crate) struct Tray {
    item: Retained<NSStatusItem>,
}

impl Tray {
    pub(crate) fn new(host: &WindowHost, tooltip: &[u16], mtm: MainThreadMarker) -> Result<Self> {
        let tray = Self {
            item: NSStatusBar::systemStatusBar().statusItemWithLength(NSSquareStatusItemLength),
        };
        let button = tray
            .item
            .button(mtm)
            .ok_or("Could not create the status bar button.")?;
        let tooltip = NSString::from_str(&String::from_utf16_lossy(tooltip));
        if let Some(image) = NSImage::imageWithSystemSymbolName_accessibilityDescription(
            ns_string!("rectangle.on.rectangle"),
            Some(&tooltip),
        ) {
            image.setTemplate(true);
            button.setImage(Some(&image));
        } else {
            button.setTitle(ns_string!("▣"));
        }
        button.setToolTip(Some(&tooltip));
        unsafe {
            button.setTarget(Some(host));
            button.setAction(Some(sel!(sunglintOpenTray:)));
        }
        Ok(tray)
    }

    pub(crate) fn origin(&self, window: &NSWindow, mtm: MainThreadMarker) -> Option<NSPoint> {
        let anchor = self.item.button(mtm).and_then(|button| {
            let status_window = button.window()?;
            let screen = status_window.screen()?;
            let bounds = button.convertRect_toView(button.bounds(), None);
            Some((status_window.convertRectToScreen(bounds), screen))
        });
        let size = window.frame().size;
        let (x, y, screen) = match anchor {
            Some((rect, screen)) => (
                rect.origin.x + (rect.size.width - size.width) / 2.0,
                rect.origin.y - size.height - 6.0,
                screen,
            ),
            None => {
                let screen = NSScreen::mainScreen(mtm)?;
                let work = screen.visibleFrame();
                (
                    work.origin.x + work.size.width - size.width - 6.0,
                    work.origin.y + work.size.height - size.height - 6.0,
                    screen,
                )
            }
        };
        let work = screen.visibleFrame();
        Some(NSPoint::new(
            x.clamp(
                work.origin.x,
                work.origin.x + (work.size.width - size.width).max(0.0),
            ),
            y.clamp(
                work.origin.y,
                work.origin.y + (work.size.height - size.height).max(0.0),
            ),
        ))
    }
}

impl Drop for Tray {
    fn drop(&mut self) {
        NSStatusBar::systemStatusBar().removeStatusItem(&self.item);
    }
}
