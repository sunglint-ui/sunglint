//! Stands in for the desktop's services on a private session bus, for tests: the portal, the
//! notification service and the panel that shows tray icons. `fake_desktop SOCKET` tells whoever
//! connects to that socket what it is asked, and answers as told, one command per line:
//!
//! ```text
//! scheme NUMBER               changes the color scheme
//! answer CODE [URI...]        answers the oldest open file dialog
//! markup on|off               whether notifications may contain markup
//! panel on|off                starts or ends the panel
//! click X Y                   clicks the last tray icon
//! ```

#[cfg(target_os = "linux")]
fn main() {
    linux::main();
}

#[cfg(not(target_os = "linux"))]
fn main() {}

#[cfg(target_os = "linux")]
mod linux {
    use std::collections::{HashMap, VecDeque};
    use std::io::{BufRead, BufReader, Write};
    use std::os::unix::net::{UnixListener, UnixStream};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Mutex};

    use zbus::blocking::{Connection, connection, object_server::InterfaceRef};
    use zbus::zvariant::{ObjectPath, OwnedObjectPath, OwnedValue, Value};
    use zbus::{fdo, interface, message::Header, object_server::SignalEmitter};

    const DESKTOP: &str = "/org/freedesktop/portal/desktop";
    type Dialogs = Arc<Mutex<VecDeque<OwnedObjectPath>>>;

    static CONTROL: Mutex<Option<UnixStream>> = Mutex::new(None);

    fn say(line: &str) {
        if let Some(control) = &mut *CONTROL.lock().unwrap() {
            let _ = writeln!(control, "{line}");
        }
    }

    struct Settings(u32);

    #[interface(name = "org.freedesktop.portal.Settings")]
    impl Settings {
        fn read_one(&self, namespace: &str, key: &str) -> fdo::Result<OwnedValue> {
            assert_eq!((namespace, key), ("org.freedesktop.appearance", "color-scheme"));
            Ok(self.0.into())
        }

        #[zbus(signal)]
        async fn setting_changed(emitter: &SignalEmitter<'_>, namespace: &str, key: &str, value: Value<'_>) -> zbus::Result<()>;
    }

    struct FileChooser {
        dialogs: Dialogs,
        parents: Mutex<Vec<String>>,
    }

    impl FileChooser {
        fn open(
            &self, method: &str, header: &Header, parent: &str, title: &str, mut options: HashMap<String, OwnedValue>,
        ) -> OwnedObjectPath {
            let token = String::try_from(options.remove("handle_token").expect("a token")).unwrap();
            let sender = header.sender().unwrap().trim_start_matches(':').replace('.', "_");
            let path = ObjectPath::try_from(format!("{DESKTOP}/request/{sender}/{token}")).unwrap();
            self.dialogs.lock().unwrap().push_back(path.clone().into());
            let mut options: Vec<_> = options.iter().map(|(name, value)| format!("{name}={}", **value)).collect();
            options.sort();
            // A compositor's handle differs between runs, so count them.
            let parent = parent.split_once(':').map_or("none".to_owned(), |(kind, handle)| {
                let mut parents = self.parents.lock().unwrap();
                let number = parents.iter().position(|known| known == handle).unwrap_or_else(|| {
                    parents.push(handle.to_owned());
                    parents.len() - 1
                });
                format!("{kind}:{}", number + 1)
            });
            say(&format!("{method} parent={parent} title={title} {}", options.join(" ")));
            path.into()
        }
    }

    #[interface(name = "org.freedesktop.portal.FileChooser")]
    impl FileChooser {
        fn open_file(
            &self, #[zbus(header)] header: Header<'_>, parent: &str, title: &str, options: HashMap<String, OwnedValue>,
        ) -> OwnedObjectPath {
            self.open("OpenFile", &header, parent, title, options)
        }

        fn save_file(
            &self, #[zbus(header)] header: Header<'_>, parent: &str, title: &str, options: HashMap<String, OwnedValue>,
        ) -> OwnedObjectPath {
            self.open("SaveFile", &header, parent, title, options)
        }
    }

    struct OpenUri;

    #[interface(name = "org.freedesktop.portal.OpenURI")]
    impl OpenUri {
        #[zbus(name = "OpenURI")]
        fn open_uri(&self, _parent: &str, uri: &str, _options: HashMap<String, OwnedValue>) -> OwnedObjectPath {
            say(&format!("OpenURI {uri}"));
            ObjectPath::try_from(format!("{DESKTOP}/request/uri")).unwrap().into()
        }
    }

    struct Notifications {
        markup: Arc<AtomicBool>,
        last: u32,
    }

    #[interface(name = "org.freedesktop.Notifications")]
    impl Notifications {
        fn get_capabilities(&self) -> Vec<&str> {
            if self.markup.load(Ordering::Relaxed) { vec!["body", "body-markup"] } else { vec!["body"] }
        }

        #[allow(clippy::too_many_arguments)]
        fn notify(
            &mut self, application: &str, replaces: u32, icon: &str, title: &str, body: &str, actions: Vec<String>,
            hints: HashMap<String, OwnedValue>, _timeout: i32,
        ) -> fdo::Result<u32> {
            assert!(replaces == 0 && actions.is_empty());
            if title == "refuse" {
                return Err(fdo::Error::Failed("no".into()));
            }
            let mut hints: Vec<_> = hints.iter().map(|(name, value)| format!("{name}={}", **value)).collect();
            hints.sort();
            if !icon.is_empty() {
                hints.push(format!("icon={icon}"));
            }
            say(&format!("Notify {application} | {title} | {body} | {}", hints.join(" ")));
            self.last += 1;
            Ok(self.last)
        }
    }

    /// The bus names of the tray icons.
    type Icons = Arc<Mutex<Vec<String>>>;
    const PANEL: &str = "org.kde.StatusNotifierWatcher";
    const ICON: &str = "org.kde.StatusNotifierItem";
    const ICON_PATH: &str = "/StatusNotifierItem";

    struct Panel(Icons);

    #[interface(name = "org.kde.StatusNotifierWatcher")]
    impl Panel {
        async fn register_status_notifier_item(&self, item: String, #[zbus(connection)] connection: &zbus::Connection) {
            let icon = zbus::Proxy::new(connection, item.clone(), ICON_PATH, ICON).await.unwrap();
            let (_, _, tooltip, _): (String, Vec<(i32, i32, Vec<u8>)>, String, String) = icon.get_property("ToolTip").await.unwrap();
            let images: Vec<(i32, i32, Vec<u8>)> = icon.get_property("IconPixmap").await.unwrap();
            assert!(!images.is_empty() && images.iter().all(|(width, height, pixels)| pixels.len() == (width * height * 4) as usize));
            let id: String = icon.get_property("Id").await.unwrap();
            self.0.lock().unwrap().push(item);
            let (width, height, pixels) = &images[0];
            let middle = &pixels[((height / 2 * width + width / 2) * 4) as usize..][..4];
            say(&format!("Icon {id} | {tooltip} | {width}x{height} {middle:02x?}"));
        }
    }

    fn click(connection: &Connection, icon: &str, position: (i32, i32)) -> zbus::Result<()> {
        connection.call_method(Some(icon), ICON_PATH, Some(ICON), "Activate", &position).map(|_| ())
    }

    pub fn main() {
        let markup = Arc::new(AtomicBool::new(true));
        let icons = Icons::default();
        let dialogs = Dialogs::default();
        let connection: Connection = connection::Builder::session().unwrap()
            .serve_at(DESKTOP, Settings(1)).unwrap()
            .serve_at(DESKTOP, FileChooser { dialogs: dialogs.clone(), parents: Mutex::default() }).unwrap()
            .serve_at(DESKTOP, OpenUri).unwrap()
            .serve_at("/org/freedesktop/Notifications", Notifications { markup: markup.clone(), last: 0 }).unwrap()
            .serve_at("/StatusNotifierWatcher", Panel(icons.clone())).unwrap()
            .name("org.freedesktop.Notifications").unwrap()
            .name("org.freedesktop.portal.Desktop").unwrap()
            .build().expect("a session bus of our own");
        let closes = zbus::blocking::MessageIterator::from(&connection);
        let closed = dialogs.clone();
        std::thread::spawn(move || {
            for message in closes.flatten() {
                let header = message.header();
                if header.member().is_some_and(|member| member.as_str() == "Close") {
                    closed.lock().unwrap().retain(|dialog| Some(&**dialog) != header.path());
                    say("Close");
                }
            }
        });
        // Only now, so that the socket means that the portal is there.
        let path = std::env::args().nth(1).expect("a socket path");
        let (control, _) = UnixListener::bind(&path).unwrap().accept().unwrap();
        std::fs::remove_file(path).unwrap();
        *CONTROL.lock().unwrap() = Some(control.try_clone().unwrap());
        for line in BufReader::new(control).lines() {
            let line = line.unwrap();
            let words: Vec<&str> = line.split(' ').collect();
            match words[..] {
                ["scheme", scheme] => {
                    let settings: InterfaceRef<Settings> = connection.object_server().interface(DESKTOP).unwrap();
                    let scheme: u32 = scheme.parse().unwrap();
                    zbus::block_on(Settings::setting_changed(
                        settings.signal_emitter(), "org.freedesktop.appearance", "color-scheme", scheme.into(),
                    )).unwrap();
                }
                ["answer", code, ref uris @ ..] => {
                    let path = dialogs.lock().unwrap().pop_front().expect("an open dialog");
                    let results = HashMap::from([("uris", Value::from(uris.to_vec()))]);
                    let code: u32 = code.parse().unwrap();
                    connection.emit_signal(
                        None::<&str>, path, "org.freedesktop.portal.Request", "Response", &(code, results),
                    ).unwrap();
                }
                ["markup", state] => markup.store(state == "on", Ordering::Relaxed),
                ["panel", "on"] => connection.request_name(PANEL).unwrap(),
                ["panel", "off"] => assert!(connection.release_name(PANEL).unwrap()),
                ["click", x, y] => {
                    let icon = icons.lock().unwrap().last().expect("an icon").clone();
                    if click(&connection, &icon, (x.parse().unwrap(), y.parse().unwrap())).is_err() {
                        say("No icon");
                    }
                }
                _ => panic!("unknown command {line}"),
            }
        }
        // The application is gone, and its bus may stay.
    }
}
