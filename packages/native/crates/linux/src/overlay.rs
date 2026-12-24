//! The popup in which a window draws overlays that reach beyond it. `overlay_state` decides, and this speaks Wayland.

use sunglint_host_common::app_events::WindowId;
use sunglint_napi_common::node_api::Result;
use wayland_client::protocol::{
    wl_callback::{self, WlCallback},
    wl_region::WlRegion,
    wl_surface::{self, WlSurface},
};
use wayland_client::{Connection, Dispatch, Proxy, QueueHandle, delegate_noop};
use wayland_protocols::wp::viewporter::client::wp_viewport::WpViewport;
use wayland_protocols::xdg::shell::client::{
    xdg_popup::{self, XdgPopup},
    xdg_positioner::{Anchor, ConstraintAdjustment, Gravity, XdgPositioner},
    xdg_surface::{self, XdgSurface},
};

use crate::app::AppHost;
use crate::bridge::{self, Application, Role};
use crate::overlay_state::{Commit, OverlayState, PROBE, Place, Request};

/// The first version of `xdg_wm_base` whose popups can move.
const MOVES: u32 = 3;

/// Tags the surface, to tell it from the window's own.
pub(crate) struct OverlayOf(pub WindowId);

/// Tags the popup's objects, whose events may still be queued when it closes.
#[derive(Clone, Copy)]
pub(crate) struct Popup {
    pub id: WindowId,
    pub number: u32,
}

pub(crate) struct Overlay {
    id: WindowId,
    pub surface: WlSurface,
    viewport: Option<WpViewport>,
    popup: Option<(XdgSurface, XdgPopup)>,
    pub state: OverlayState,
    /// What the next `xdg_surface.configure` applies.
    pub heard: Place,
    pub renderer: bool,
}

impl Overlay {
    pub fn new(id: WindowId, application: &Application) -> Result<Self> {
        if application.wm_base.version() < MOVES {
            return Err("The Wayland compositor cannot move popups.".into());
        }
        let queue = &application.queue;
        let surface = application.compositor.create_surface(queue, OverlayOf(id));
        let viewport = application.viewporter.as_ref().map(|viewporter| viewporter.get_viewport(&surface, queue, ()));
        Ok(Self { id, surface, viewport, popup: None, state: OverlayState::new(), heard: [0; 4], renderer: false })
    }

    /// `parent` is what makes the window a window.
    pub fn apply(&mut self, application: &Application, parent: Option<&Role>, request: Option<Request>) {
        let Some(request) = request else { return };
        match request {
            Request::Open => self.popup = parent.map(|parent| self.open(application, parent)),
            Request::Move { number, place } => {
                if let Some((_, popup)) = &self.popup {
                    let positioner = positioner(application, place);
                    popup.reposition(&positioner, number);
                    positioner.destroy();
                }
            }
            Request::Input(input) => {
                self.take_input(application, &input);
                self.surface.commit();
            }
            Request::Close => {
                // A surface must have no content when it gets its next role.
                self.surface.attach(None, 0, 0);
                self.surface.commit();
                self.close();
            }
        }
        // The worker can get here, and nothing else flushes for it.
        let _ = application.connection.flush();
    }

    fn open(&self, application: &Application, parent: &Role) -> (XdgSurface, XdgPopup) {
        let tag = Popup { id: self.id, number: self.state.mapping() };
        let positioner = positioner(application, [-PROBE / 2, -PROBE / 2, PROBE, PROBE]);
        positioner.set_constraint_adjustment(ConstraintAdjustment::ResizeX | ConstraintAdjustment::ResizeY);
        let xdg_surface = application.wm_base.get_xdg_surface(&self.surface, &application.queue, tag);
        let popup = match parent {
            Role::Toplevel { xdg_surface: parent, .. } => xdg_surface.get_popup(Some(parent), &positioner, &application.queue, tag),
            Role::Layer(layer) => {
                let popup = xdg_surface.get_popup(None, &positioner, &application.queue, tag);
                layer.get_popup(&popup);
                popup
            }
        };
        positioner.destroy();
        self.surface.commit();
        (xdg_surface, popup)
    }

    fn close(&mut self) {
        if let Some((xdg_surface, popup)) = self.popup.take() {
            popup.destroy();
            xdg_surface.destroy();
        }
    }

    pub fn send(&self, application: &Application, commit: Commit) {
        let Some((xdg_surface, _)) = &self.popup else { return };
        if let Some(serial) = commit.ack {
            xdg_surface.ack_configure(serial);
        }
        if let Some([width, height]) = commit.size {
            xdg_surface.set_window_geometry(0, 0, width, height);
            if let Some(viewport) = &self.viewport {
                viewport.set_destination(width, height);
            }
        }
        if let Some(input) = commit.input {
            self.take_input(application, &input);
        }
        if let Some(number) = commit.frame {
            self.surface.frame(&application.queue, Popup { id: self.id, number });
        }
    }

    fn take_input(&self, application: &Application, places: &[Place]) {
        let region = application.compositor.create_region(&application.queue, ());
        for &[x, y, width, height] in places {
            region.add(x, y, width, height);
        }
        self.surface.set_input_region(Some(&region));
        region.destroy();
    }

    pub fn destroy(mut self) {
        self.close();
        if let Some(viewport) = &self.viewport {
            viewport.destroy();
        }
        self.surface.destroy();
    }
}

/// For a popup at exactly this place in the window.
fn positioner(application: &Application, [x, y, width, height]: Place) -> XdgPositioner {
    let positioner = application.wm_base.create_positioner(&application.queue, ());
    positioner.set_size(width, height);
    positioner.set_anchor_rect(0, 0, 1, 1);
    positioner.set_anchor(Anchor::TopLeft);
    positioner.set_gravity(Gravity::BottomRight);
    positioner.set_offset(x, y);
    positioner
}

impl Dispatch<XdgPopup, Popup> for AppHost {
    fn event(_: &mut Self, _: &XdgPopup, event: xdg_popup::Event, &popup: &Popup, _: &Connection, _: &QueueHandle<Self>) {
        match event {
            xdg_popup::Event::Configure { x, y, width, height } => bridge::popup_placed(popup, [x, y, width, height]),
            xdg_popup::Event::Repositioned { token } => bridge::popup_answered(popup, token),
            xdg_popup::Event::PopupDone => bridge::popup_dismissed(popup),
            _ => {}
        }
    }
}

impl Dispatch<XdgSurface, Popup> for AppHost {
    fn event(_: &mut Self, _: &XdgSurface, event: xdg_surface::Event, &popup: &Popup, _: &Connection, _: &QueueHandle<Self>) {
        if let xdg_surface::Event::Configure { serial } = event {
            bridge::popup_configured(popup, serial);
        }
    }
}

/// The `wl_callback` that follows a content commit.
impl Dispatch<WlCallback, Popup> for AppHost {
    fn event(_: &mut Self, _: &WlCallback, _: wl_callback::Event, &popup: &Popup, _: &Connection, _: &QueueHandle<Self>) {
        bridge::popup_shown(popup);
    }
}

/// It is on the screens its window is on.
impl Dispatch<WlSurface, OverlayOf> for AppHost {
    fn event(_: &mut Self, _: &WlSurface, _: wl_surface::Event, _: &OverlayOf, _: &Connection, _: &QueueHandle<Self>) {}
}

delegate_noop!(AppHost: ignore XdgPositioner);
delegate_noop!(AppHost: ignore WlRegion);
