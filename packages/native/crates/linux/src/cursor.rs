//! Shows a cursor over our windows: by name where the compositor can, else from the cursor theme.

use sunglint_napi_common::node_api::Result;
use wayland_client::protocol::{wl_compositor::WlCompositor, wl_pointer::WlPointer, wl_shm::WlShm, wl_surface::WlSurface};
use wayland_client::{Connection, QueueHandle};
use wayland_cursor::CursorTheme;
use wayland_protocols::wp::cursor_shape::v1::client::wp_cursor_shape_device_v1::{Shape, WpCursorShapeDeviceV1};

use crate::app::AppHost;

#[derive(Clone, Copy, Default, PartialEq, Eq)]
pub(crate) enum Cursor {
    #[default]
    Default,
    Pointer,
    Text,
    Grab,
    Grabbing,
    EwResize,
    NsResize,
    NeswResize,
    NwseResize,
    Move,
    NotAllowed,
}

impl Cursor {
    pub fn from_css(name: &str) -> Self {
        match name {
            "pointer" => Self::Pointer,
            "text" => Self::Text,
            "grab" => Self::Grab,
            "grabbing" => Self::Grabbing,
            "ew-resize" => Self::EwResize,
            "ns-resize" => Self::NsResize,
            "nesw-resize" => Self::NeswResize,
            "nwse-resize" => Self::NwseResize,
            "move" => Self::Move,
            "not-allowed" => Self::NotAllowed,
            _ => Self::Default,
        }
    }

    fn shape(self) -> Shape {
        match self {
            Self::Default => Shape::Default,
            Self::Pointer => Shape::Pointer,
            Self::Text => Shape::Text,
            Self::Grab => Shape::Grab,
            Self::Grabbing => Shape::Grabbing,
            Self::EwResize => Shape::EwResize,
            Self::NsResize => Shape::NsResize,
            Self::NeswResize => Shape::NeswResize,
            Self::NwseResize => Shape::NwseResize,
            Self::Move => Shape::Move,
            Self::NotAllowed => Shape::NotAllowed,
        }
    }

    /// The CSS name, then the one older themes use.
    fn theme_names(self) -> [&'static str; 2] {
        match self {
            Self::Default => ["default", "left_ptr"],
            Self::Pointer => ["pointer", "hand2"],
            Self::Text => ["text", "xterm"],
            Self::Grab => ["grab", "openhand"],
            Self::Grabbing => ["grabbing", "closedhand"],
            Self::EwResize => ["ew-resize", "sb_h_double_arrow"],
            Self::NsResize => ["ns-resize", "sb_v_double_arrow"],
            Self::NeswResize => ["nesw-resize", "size_bdiag"],
            Self::NwseResize => ["nwse-resize", "size_fdiag"],
            Self::Move => ["move", "fleur"],
            Self::NotAllowed => ["not-allowed", "crossed_circle"],
        }
    }
}

/// Draws one pointer's cursor.
pub(crate) enum CursorDevice {
    Shape(WpCursorShapeDeviceV1),
    Theme { surface: WlSurface, shm: WlShm, loaded: Option<(u32, CursorTheme)> },
}

impl CursorDevice {
    pub fn from_theme(compositor: &WlCompositor, shm: WlShm, queue: &QueueHandle<AppHost>) -> Self {
        Self::Theme { surface: compositor.create_surface(queue, ()), shm, loaded: None }
    }

    /// `serial` is that of the pointer's last enter.
    pub fn show(&mut self, connection: &Connection, pointer: &WlPointer, serial: u32, cursor: Cursor, scale: f64) -> Result<()> {
        let (surface, shm, loaded) = match self {
            Self::Shape(device) => {
                device.set_shape(serial, cursor.shape());
                return Ok(());
            }
            Self::Theme { surface, shm, loaded } => (surface, shm, loaded),
        };
        let scale = scale.ceil().max(1.0) as u32;
        if loaded.as_ref().is_none_or(|(size, _)| *size != scale) {
            let theme = std::env::var("XCURSOR_THEME").unwrap_or_else(|_| "default".to_owned());
            let size = std::env::var("XCURSOR_SIZE").ok().and_then(|size| size.parse().ok()).unwrap_or(24u32);
            *loaded = Some((scale, CursorTheme::load_from_name(connection, shm.clone(), &theme, size * scale)?));
        }
        let Some((_, theme)) = loaded else { return Ok(()) };
        for name in cursor.theme_names() {
            let Some(cursor) = theme.get_cursor(name) else { continue };
            let image = &cursor[0];
            let (width, height) = image.dimensions();
            // The protocol rejects a buffer that is not a multiple of its scale.
            let scale = if width % scale == 0 && height % scale == 0 { scale } else { 1 };
            let (x, y) = image.hotspot();
            surface.set_buffer_scale(scale as i32);
            surface.attach(Some(image), 0, 0);
            surface.damage(0, 0, i32::MAX, i32::MAX);
            surface.commit();
            pointer.set_cursor(serial, Some(surface), (x / scale) as i32, (y / scale) as i32);
            break;
        }
        Ok(())
    }

    pub fn destroy(&self) {
        match self {
            Self::Shape(device) => device.destroy(),
            Self::Theme { surface, .. } => surface.destroy(),
        }
    }
}
