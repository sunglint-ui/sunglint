//! Notifications, through the desktop's notification service on the session bus.

use std::collections::HashMap;
use std::sync::LazyLock;
use std::sync::mpsc::{Sender, channel};

use sunglint_host_common::app_events::AppEvent;
use sunglint_host_common::notification::Notification;
use zbus::zvariant::Value;

use crate::bridge::{EVENTS, Identity};
use crate::bus::SESSION;
use crate::uri;

const SERVICE: &str = "org.freedesktop.Notifications";
const PATH: &str = "/org/freedesktop/Notifications";
/// Lets the service decide how long to show it.
const DEFAULT_TIMEOUT: i32 = -1;

/// One thread sends them all, because their order matters and the first may have to start the service.
static QUEUE: LazyLock<Sender<(Notification, Identity)>> = LazyLock::new(|| {
    let (sender, receiver) = channel::<(Notification, Identity)>();
    std::thread::spawn(move || {
        for (notification, application) in receiver {
            let result = send(&notification, &application).map(|()| true)
                .map_err(|error| format!("The desktop did not show the notification: {error}"));
            EVENTS.send(AppEvent::NotificationResult(notification.id, result));
        }
    });
    sender
});

pub(crate) fn show(notification: Notification, application: Identity) {
    let _ = QUEUE.send((notification, application));
}

fn send(notification: &Notification, application: &Identity) -> Result<(), String> {
    let bus = SESSION.as_ref().map_err(Clone::clone)?;
    let explain = |error: zbus::Error| error.to_string();
    let reply = bus.call_method(Some(SERVICE), PATH, Some(SERVICE), "GetCapabilities", &()).map_err(explain)?;
    let capabilities: Vec<String> = reply.body().deserialize().map_err(explain)?;
    let mut body = String::from_utf16_lossy(&notification.body);
    if capabilities.iter().any(|capability| capability == "body-markup") {
        body = escape(&body);
    }
    let mut hints = HashMap::<&str, Value>::from([("desktop-entry", application.id.as_str().into())]);
    if notification.silent {
        hints.insert("suppress-sound", true.into());
    }
    let title = String::from_utf16_lossy(&notification.title);
    let actions: &[&str] = &[];
    let icon = application.icon.as_deref().map(uri::file).unwrap_or_default();
    let content = (application.name.as_str(), 0u32, icon, title, body, actions, hints, DEFAULT_TIMEOUT);
    bus.call_method(Some(SERVICE), PATH, Some(SERVICE), "Notify", &content).map(|_| ()).map_err(explain)
}

/// The service reads the body as markup, and the application wrote plain text.
fn escape(text: &str) -> String {
    text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}
