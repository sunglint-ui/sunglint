use std::cell::Cell;

use objc2::rc::Retained;
use objc2_app_kit::{NSButton, NSView, NSWindow, NSWindowButton, NSWindowStyleMask};
use objc2_foundation::{NSPoint, NSRect};

#[derive(Clone, Copy, PartialEq, Debug)]
pub(crate) enum ControlsPosition {
    /// Explicit top-left `(x, y)` in window points (manual override via `trafficLightPosition`).
    Origin([f64; 2]),
    /// Keep AppKit's native horizontal position and center the controls vertically at `center_y` points from the top.
    CenterY(f64),
}

#[derive(Clone, Copy)]
struct DefaultLayout {
    container_width: f64,
    container_height: f64,
    origins: [NSPoint; 3],
}

pub(crate) struct WindowControls {
    position: Cell<Option<ControlsPosition>>,
    default: Cell<Option<DefaultLayout>>,
    band: Cell<f64>,
    visible: Cell<bool>,
}

impl WindowControls {
    pub(crate) fn new() -> Self {
        Self {
            position: Cell::new(None),
            default: Cell::new(None),
            band: Cell::new(0.0),
            visible: Cell::new(true),
        }
    }

    pub(crate) fn set_visible(&self, window: &NSWindow, visible: bool) {
        if self.visible.replace(visible) == visible {
            return;
        }
        self.apply_visibility(window);
    }

    fn apply_visibility(&self, window: &NSWindow) {
        let hidden = !self.visible.get();
        for kind in [
            NSWindowButton::CloseButton,
            NSWindowButton::MiniaturizeButton,
            NSWindowButton::ZoomButton,
        ] {
            if let Some(button) = window.standardWindowButton(kind) {
                button.setHidden(hidden);
            }
        }
    }

    pub(crate) fn band(&self) -> f64 {
        self.band.get()
    }

    pub(crate) fn set_position(&self, window: &NSWindow, position: Option<ControlsPosition>) -> bool {
        let position = position.map(|pos| match pos {
            ControlsPosition::Origin([x, y]) => ControlsPosition::Origin([x.max(0.0), y.max(0.0)]),
            ControlsPosition::CenterY(center_y) => ControlsPosition::CenterY(center_y.max(0.0)),
        });
        if self.position.replace(position) == position {
            return false;
        }
        if position.is_none() {
            self.restore(window);
        }
        true
    }

    /// Move the traffic lights to the requested position and preserve hidden state across AppKit relayouts.
    pub(crate) fn place(&self, window: &NSWindow) {
        self.apply_visibility(window);
        let Some(position) = self.position.get() else { return };
        if window.styleMask().contains(NSWindowStyleMask::FullScreen) {
            return;
        }
        let Some((buttons, titlebar, container)) = views(window) else { return };
        let default = match self.default.get() {
            Some(saved) => saved,
            None => {
                let container_frame = container.frame();
                let saved = DefaultLayout {
                    container_width: container_frame.size.width,
                    container_height: container_frame.size.height,
                    origins: [0, 1, 2].map(|index| buttons[index].frame().origin),
                };
                self.default.set(Some(saved));
                saved
            }
        };
        let delta = default.origins[1].x - default.origins[0].x;
        let spacing = delta.abs();
        let rtl = delta < 0.0;
        let button_height = buttons[0].frame().size.height;
        let height = match position {
            ControlsPosition::Origin([x, y]) => {
                if !x.is_finite() || !y.is_finite() {
                    return;
                }
                button_height + 2.0 * y.max(0.0)
            }
            ControlsPosition::CenterY(center_y) => {
                if !center_y.is_finite() {
                    return;
                }
                (2.0 * center_y).max(button_height)
            }
        };
        let mut frame = container.frame();
        let width_delta = frame.size.width - default.container_width;
        frame.size.height = height;
        frame.origin.y = window.frame().size.height - height;
        container.setFrame(frame);
        titlebar.setFrame(NSRect::new(NSPoint::ZERO, frame.size));
        let container_width = frame.size.width;
        let origin_y = (height - button_height) / 2.0;
        for (index, button) in buttons.iter().enumerate() {
            let origin_x = match position {
                ControlsPosition::Origin([x, _]) => {
                    let button_width = button.frame().size.width;
                    if rtl {
                        (container_width - x - button_width - index as f64 * spacing).max(0.0)
                    } else {
                        x + index as f64 * spacing
                    }
                }
                ControlsPosition::CenterY(_) => {
                    default.origins[index].x + if rtl { width_delta } else { 0.0 }
                }
            };
            button.setFrameOrigin(NSPoint::new(origin_x, origin_y));
        }
        self.band.set(height);
    }

    pub(crate) fn restore(&self, window: &NSWindow) {
        self.band.set(0.0);
        let Some(default) = self.default.take() else { return };
        let Some((buttons, titlebar, container)) = views(window) else { return };
        let mut frame = container.frame();
        let width_delta = frame.size.width - default.container_width;
        frame.size.height = default.container_height;
        frame.origin.y = window.frame().size.height - frame.size.height;
        container.setFrame(frame);
        titlebar.setFrame(NSRect::new(NSPoint::ZERO, frame.size));
        let rtl = default.origins[1].x < default.origins[0].x;
        for (button, mut origin) in buttons.iter().zip(default.origins) {
            if rtl {
                origin.x += width_delta;
            }
            button.setFrameOrigin(origin);
        }
    }
}

fn views(window: &NSWindow) -> Option<([Retained<NSButton>; 3], Retained<NSView>, Retained<NSView>)> {
    let [Some(close), Some(minimize), Some(zoom)] = [
        NSWindowButton::CloseButton,
        NSWindowButton::MiniaturizeButton,
        NSWindowButton::ZoomButton,
    ]
    .map(|kind| window.standardWindowButton(kind))
    else {
        return None;
    };
    // The buttons live in the title bar view inside the title bar container.
    // SAFETY: the window owns these views and this runs on the main thread.
    let titlebar = unsafe { close.superview() }?;
    let container = unsafe { titlebar.superview() }?;
    Some(([close, minimize, zoom], titlebar, container))
}
