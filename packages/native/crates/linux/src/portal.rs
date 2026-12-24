//! Services of the desktop, through xdg-desktop-portal on the session bus: the color scheme, file
//! dialogs and links. Works the same on every desktop, and inside a sandbox.
//!
//! A dialog is a request object on the bus, and its answer is a signal. One thread hears every
//! signal. Calls run on threads of their own, because the first one may have to start the portal.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::mpsc::{Receiver, Sender, channel};
use std::sync::{LazyLock, Mutex, MutexGuard, PoisonError};

use sunglint_host_common::app_events::WindowId;
use sunglint_host_common::desktop::{DesktopEvent, FileDialog, FileDialogKind, FileDialogResult};
use zbus::blocking::{Connection, MessageIterator};
use zbus::message::Type;
use zbus::zvariant::{OwnedObjectPath, OwnedValue, Value};
use zbus::{MatchRule, Message};

use crate::bridge;
use crate::bus::SESSION;
use crate::dialog::{self, Dialogs};
use crate::events::Event;
use crate::uri;

const PORTAL: &str = "org.freedesktop.portal.Desktop";
const DESKTOP: &str = "/org/freedesktop/portal/desktop";
const SETTINGS: &str = "org.freedesktop.portal.Settings";
const REQUEST: &str = "org.freedesktop.portal.Request";
const APPEARANCE: &str = "org.freedesktop.appearance";
const COLOR_SCHEME: &str = "color-scheme";
const PREFER_DARK: u32 = 1;

pub(crate) enum Request {
    Dialog(FileDialog),
    Url(String),
}

static DIALOGS: Mutex<Dialogs> = Mutex::new(Dialogs::NONE);

/// The session bus, once we hear the portal's signals.
static BUS: LazyLock<Result<Connection, String>> = LazyLock::new(|| {
    let bus = SESSION.clone()?;
    listen(&bus).map_err(|error| error.to_string())?;
    Ok(bus)
});

fn dialogs() -> MutexGuard<'static, Dialogs> {
    DIALOGS.lock().unwrap_or_else(PoisonError::into_inner)
}

fn listen(bus: &Connection) -> zbus::Result<()> {
    let rule = MatchRule::builder()
        .msg_type(Type::Signal)
        .sender(PORTAL)?
        .path_namespace(DESKTOP)?
        .build();
    // Subscribe before anyone can call, so that no answer is missed.
    let signals = MessageIterator::for_match_rule(rule, bus, None)?;
    std::thread::Builder::new().name("sunglint-portal".into()).spawn(move || {
        for signal in signals.flatten() {
            hear(&signal);
        }
    })?;
    Ok(())
}

fn hear(signal: &Message) {
    let header = signal.header();
    let (Some(interface), Some(member), Some(path)) = (header.interface(), header.member(), header.path()) else { return };
    match (interface.as_str(), member.as_str()) {
        (SETTINGS, "SettingChanged") => {
            if let Ok((namespace, key, value)) = signal.body().deserialize::<(String, String, OwnedValue)>()
                && (namespace.as_str(), key.as_str()) == (APPEARANCE, COLOR_SCHEME)
            {
                bridge::set_dark(prefers_dark(&value));
            }
        }
        (REQUEST, "Response") => {
            if let Ok((response, results)) = signal.body().deserialize::<(u32, HashMap<String, OwnedValue>)>() {
                if let Some((window, id)) = dialogs().answer(path.as_str()) {
                    answer(window, id, chosen(response, &results));
                }
            }
        }
        _ => {}
    }
}

fn prefers_dark(value: &Value) -> bool {
    match value {
        Value::U32(scheme) => *scheme == PREFER_DARK,
        // The first version of `Read` wraps its answer twice.
        Value::Value(inner) => prefers_dark(inner),
        _ => false,
    }
}

fn chosen(response: u32, results: &HashMap<String, OwnedValue>) -> FileDialogResult {
    match response {
        0 => {
            let uris = results.get("uris").and_then(|value| Vec::<String>::try_from(value.clone()).ok()).unwrap_or_default();
            if uris.is_empty() {
                return Err("The file dialog returned no file.".into());
            }
            let paths = uris.iter().map(|uri| uri::path(uri).map(|path| path.encode_utf16().collect()));
            paths.collect::<Result<_, _>>().map(Some)
        }
        1 => Ok(None),
        _ => Err("The file dialog ended without an answer.".into()),
    }
}

fn answer(window: WindowId, id: u32, result: FileDialogResult) {
    bridge::input(window, Event::Desktop(DesktopEvent::FileDialog { id, result }));
}

/// Whether the window waits for a dialog.
pub(crate) fn waiting(window: WindowId) -> bool {
    dialogs().waiting(window)
}

/// Starts to follow the color scheme. The receiver hears when the first answer is in, or that there
/// will be none. Desktops without a portal stay light.
pub(crate) fn follow_color_scheme() -> Receiver<()> {
    let (done, answered) = channel();
    std::thread::spawn(move || {
        // Dropping it is what wakes the receiver.
        let _done: Sender<()> = done;
        let Ok(bus) = &*BUS else { return };
        let body = (APPEARANCE, COLOR_SCHEME);
        let read = |method| bus.call_method(Some(PORTAL), DESKTOP, Some(SETTINGS), method, &body);
        if let Ok(reply) = read("ReadOne").or_else(|_| read("Read"))
            && let Ok(value) = reply.body().deserialize::<OwnedValue>()
        {
            bridge::set_dark(prefers_dark(&value));
        }
    });
    answered
}

/// `parent` is the window's exported handle, or empty.
pub(crate) fn send(window: WindowId, parent: String, request: Request) {
    // Before the thread starts, so that a window that closes meanwhile takes the dialog with it.
    if let Request::Dialog(request) = &request {
        dialogs().ask(window, request.id);
    }
    std::thread::spawn(move || match request {
        // The UI has nowhere to report this.
        Request::Url(url) => {
            if let Ok(bus) = &*BUS {
                let options = HashMap::<&str, Value>::new();
                let _ = bus.call_method(
                    Some(PORTAL), DESKTOP, Some("org.freedesktop.portal.OpenURI"), "OpenURI", &(parent, url, options),
                );
            }
        }
        Request::Dialog(request) => {
            if let Err(error) = show(window, &parent, &request)
                && dialogs().give_up(window, request.id)
            {
                answer(window, request.id, Err(format!("File dialogs need xdg-desktop-portal: {error}")));
            }
        }
    });
}

fn show(window: WindowId, parent: &str, request: &FileDialog) -> Result<(), String> {
    static NEXT: AtomicU32 = AtomicU32::new(1);
    let bus = BUS.as_ref().map_err(Clone::clone)?;
    let token = format!("sunglint{}", NEXT.fetch_add(1, Ordering::Relaxed));
    // The portal names the request after the caller and the token, so we know it before we ask.
    let sender = bus.unique_name().map(|name| name.as_str().trim_start_matches(':').replace('.', "_")).unwrap_or_default();
    if !dialogs().name(window, request.id, format!("{DESKTOP}/request/{sender}/{token}")) {
        return Ok(());
    }

    let mut options: HashMap<&str, Value> = HashMap::from([("handle_token", token.into())]);
    let title = request.title.clone().unwrap_or_default();
    let filters = dialog::filters(request);
    if !filters.is_empty() {
        options.insert("filters", filters.into());
    }
    let method = match &request.kind {
        FileDialogKind::Open { multiple, directories } => {
            options.insert("multiple", (*multiple).into());
            options.insert("directory", (*directories).into());
            "OpenFile"
        }
        FileDialogKind::Save { default_name } => {
            if let Some(name) = default_name {
                options.insert("current_name", name.clone().into());
            }
            "SaveFile"
        }
    };
    let reply = bus.call_method(
        Some(PORTAL), DESKTOP, Some("org.freedesktop.portal.FileChooser"), method, &(parent, title, options),
    );
    let path = reply.and_then(|reply| reply.body().deserialize::<OwnedObjectPath>()).map_err(|error| error.to_string())?;
    let wanted = dialogs().name(window, request.id, path.to_string());
    if !wanted {
        close(bus, path.as_str());
    }
    Ok(())
}

fn close(bus: &Connection, path: &str) {
    // An error means that it was answered already.
    let _ = bus.call_method(Some(PORTAL), path, Some(REQUEST), "Close", &());
}

/// The window is gone, and its dialogs with it.
pub(crate) fn cancel(window: WindowId) {
    let paths = dialogs().cancel(window);
    if !paths.is_empty() {
        std::thread::spawn(move || {
            if let Ok(bus) = &*BUS {
                paths.iter().for_each(|path| close(bus, path));
            }
        });
    }
}
