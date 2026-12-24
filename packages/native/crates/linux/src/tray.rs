//! A tray icon: a StatusNotifierItem on the session bus, which the desktop's panel finds and shows.
//!
//! The panel may start later than we do, or restart, so an icon announces itself whenever one appears.
//! Desktops without such a panel, such as GNOME without an extension, show none.

use std::sync::{Arc, Mutex, PoisonError};

use sunglint_host_common::app_events::WindowId;
use zbus::blocking::{Connection, MessageIterator, connection};
use zbus::message::Type;
use zbus::{MatchRule, interface};

use crate::app::AppAction;
use crate::bridge::{self, Identity};
use crate::images;

const WATCHER: &str = "org.kde.StatusNotifierWatcher";
const WATCHER_PATH: &str = "/StatusNotifierWatcher";
const ITEM_PATH: &str = "/StatusNotifierItem";
const ICON_SIZES: [u32; 4] = [16, 24, 32, 48];

/// Width, height, and pixels as big-endian ARGB.
type Pixmap = (i32, i32, Vec<u8>);

struct Item {
    window: WindowId,
    id: String,
    tooltip: String,
    icon: Vec<Pixmap>,
}

impl Item {
    fn activated(&self, click: [i32; 2]) {
        // An error means that the application is about to end.
        let _ = bridge::post(AppAction::Tray(self.window, click));
    }
}

#[interface(name = "org.kde.StatusNotifierItem")]
impl Item {
    fn activate(&self, x: i32, y: i32) {
        self.activated([x, y]);
    }

    fn secondary_activate(&self, x: i32, y: i32) {
        self.activated([x, y]);
    }

    fn context_menu(&self, x: i32, y: i32) {
        self.activated([x, y]);
    }

    fn scroll(&self, _delta: i32, _orientation: &str) {}

    #[zbus(property)]
    fn category(&self) -> &str {
        "ApplicationStatus"
    }

    #[zbus(property)]
    fn id(&self) -> &str {
        &self.id
    }

    #[zbus(property)]
    fn title(&self) -> &str {
        &self.tooltip
    }

    #[zbus(property)]
    fn status(&self) -> &str {
        "Active"
    }

    #[zbus(property)]
    fn window_id(&self) -> i32 {
        0
    }

    #[zbus(property)]
    fn item_is_menu(&self) -> bool {
        false
    }

    #[zbus(property)]
    fn icon_name(&self) -> &str {
        ""
    }

    #[zbus(property)]
    fn icon_pixmap(&self) -> Vec<Pixmap> {
        self.icon.clone()
    }

    #[zbus(property)]
    fn tool_tip(&self) -> (&str, Vec<Pixmap>, &str, &str) {
        ("", Vec::new(), &self.tooltip, "")
    }
}

/// The application's icon in every size, or a drawn one if it has none that we can read.
fn icon(path: Option<&str>) -> Vec<Pixmap> {
    let file = path.and_then(|path| std::fs::read(path).ok());
    ICON_SIZES.map(|size| {
        let Some(picture) = file.as_ref().and_then(|bytes| images::decode(bytes, size).ok()) else {
            let size = size as i32;
            return (size, size, drawn(size));
        };
        let pixels = picture.pixels.iter().flat_map(|&[red, green, blue, alpha]| [alpha, red, green, blue]);
        (picture.width as i32, picture.height as i32, pixels.collect())
    }).to_vec()
}

/// Two overlapping windows. Panels are light or dark, so each window is light with a dark edge.
fn drawn(size: i32) -> Vec<u8> {
    const LIGHT: [u8; 4] = [0xff, 0xf2, 0xf2, 0xf2];
    const DARK: [u8; 4] = [0xff, 0x3a, 0x3a, 0x3a];
    let unit = size / 8;
    let line = (size / 16).max(1);
    let part = |[x, y]: [i32; 2], [left, top]: [i32; 2]| {
        let [right, bottom] = [left + 5 * unit, top + 4 * unit];
        if !((left..right).contains(&x) && (top..bottom).contains(&y)) {
            return None;
        }
        let inner = (left + line..right - line).contains(&x) && (top + line..bottom - line).contains(&y);
        Some(if inner { LIGHT } else { DARK })
    };
    let pixels = (0..size * size).map(|index| [index % size, index / size]);
    pixels.flat_map(|at| part(at, [2 * unit, 3 * unit]).or_else(|| part(at, [unit, unit])).unwrap_or([0; 4])).collect()
}

enum Slot {
    Connecting,
    Open(Connection),
    Gone,
}

/// Shows the icon until it is dropped.
pub(crate) struct Tray(Arc<Mutex<Slot>>);

impl Tray {
    pub fn new(window: WindowId, application: Identity, tooltip: String) -> Self {
        let slot = Arc::new(Mutex::new(Slot::Connecting));
        let shared = slot.clone();
        // An application goes on without its icon, as nothing it can do would help.
        std::thread::spawn(move || {
            let icon = icon(application.icon.as_deref());
            let _ = serve(&shared, Item { window, id: application.id, tooltip, icon });
        });
        Self(slot)
    }
}

impl Drop for Tray {
    fn drop(&mut self) {
        let slot = std::mem::replace(&mut *self.0.lock().unwrap_or_else(PoisonError::into_inner), Slot::Gone);
        if let Slot::Open(connection) = slot {
            // The panel removes the icon when its connection ends. That also ends the thread.
            std::thread::spawn(move || connection.close());
        }
    }
}

/// Every icon has a connection of its own, because panels expect each at the same path.
fn serve(slot: &Mutex<Slot>, item: Item) -> zbus::Result<()> {
    let name = format!("{}-{}-{}", "org.kde.StatusNotifierItem", std::process::id(), item.window);
    let connection = connection::Builder::session()?.serve_at(ITEM_PATH, item)?.name(name.as_str())?.build()?;
    let rule = MatchRule::builder()
        .msg_type(Type::Signal)
        .sender("org.freedesktop.DBus")?
        .member("NameOwnerChanged")?
        .arg(0, WATCHER)?
        .build();
    // Listen first, so that a panel that starts in between is not missed.
    let changes = MessageIterator::for_match_rule(rule, &connection, None)?;
    {
        let mut slot = slot.lock().unwrap_or_else(PoisonError::into_inner);
        if matches!(*slot, Slot::Gone) {
            return Ok(());
        }
        *slot = Slot::Open(connection.clone());
    }
    let announce = || {
        // An error means that no panel is there yet.
        let _ = connection.call_method(Some(WATCHER), WATCHER_PATH, Some(WATCHER), "RegisterStatusNotifierItem", &name.as_str());
    };
    announce();
    for change in changes {
        let (_, _, owner) = change?.body().deserialize::<(String, String, String)>()?;
        if !owner.is_empty() {
            announce();
        }
    }
    Ok(())
}
