//! A small window that starts a drag when pressed, for tests. Reads from stdin what the next drag holds:
//!
//! ```text
//! KIND DELAY copy|move [LINE...]    a MIME type, the milliseconds it takes to answer, the action it allows, the content
//! ```
//!
//! It prints `dropped`, `finished` and `cancelled` as the compositor reports them.

#[cfg(target_os = "linux")]
fn main() {
    linux::main();
}

#[cfg(not(target_os = "linux"))]
fn main() {}

#[cfg(target_os = "linux")]
mod linux {
    use std::io::{BufRead, Write};
    use std::os::fd::AsFd;
    use std::sync::Mutex;
    use std::time::Duration;

    use wayland_client::protocol::{
        wl_buffer::WlBuffer, wl_compositor::WlCompositor, wl_data_device::WlDataDevice,
        wl_data_device_manager::{DndAction, WlDataDeviceManager}, wl_data_offer::WlDataOffer,
        wl_data_source::{self, WlDataSource}, wl_pointer::{self, WlPointer}, wl_registry, wl_seat::WlSeat,
        wl_shm::{self, WlShm}, wl_shm_pool::WlShmPool, wl_surface::WlSurface,
    };
    use wayland_client::{Connection, Dispatch, Proxy, QueueHandle, WEnum, delegate_noop, event_created_child};
    use wayland_protocols::xdg::shell::client::{
        xdg_surface::{self, XdgSurface}, xdg_toplevel::{self, XdgToplevel}, xdg_wm_base::{self, XdgWmBase},
    };

    const SIZE: i32 = 200;

    #[derive(Clone)]
    struct Content {
        kind: String,
        delay: u64,
        action: DndAction,
        lines: Vec<String>,
    }

    static NEXT: Mutex<Option<Content>> = Mutex::new(None);

    #[derive(Default)]
    struct Source {
        compositor: Option<WlCompositor>,
        shm: Option<WlShm>,
        wm_base: Option<XdgWmBase>,
        manager: Option<WlDataDeviceManager>,
        seat: Option<WlSeat>,
        device: Option<WlDataDevice>,
        surface: Option<WlSurface>,
        buffer: Option<WlBuffer>,
    }

    impl Dispatch<wl_registry::WlRegistry, ()> for Source {
        fn event(
            source: &mut Self, registry: &wl_registry::WlRegistry, event: wl_registry::Event, _: &(), _: &Connection,
            queue: &QueueHandle<Self>,
        ) {
            let wl_registry::Event::Global { name, interface, .. } = event else { return };
            match interface.as_str() {
                "wl_compositor" => source.compositor = Some(registry.bind(name, 4, queue, ())),
                "wl_shm" => source.shm = Some(registry.bind(name, 1, queue, ())),
                "xdg_wm_base" => source.wm_base = Some(registry.bind(name, 1, queue, ())),
                "wl_data_device_manager" => source.manager = Some(registry.bind(name, 3, queue, ())),
                "wl_seat" => source.seat = Some(registry.bind(name, 5, queue, ())),
                _ => {}
            }
        }
    }

    impl Dispatch<XdgWmBase, ()> for Source {
        fn event(_: &mut Self, base: &XdgWmBase, event: xdg_wm_base::Event, _: &(), _: &Connection, _: &QueueHandle<Self>) {
            if let xdg_wm_base::Event::Ping { serial } = event {
                base.pong(serial);
            }
        }
    }

    impl Dispatch<XdgSurface, ()> for Source {
        fn event(source: &mut Self, xdg: &XdgSurface, event: xdg_surface::Event, _: &(), _: &Connection, _: &QueueHandle<Self>) {
            if let xdg_surface::Event::Configure { serial } = event {
                xdg.ack_configure(serial);
                let surface = source.surface.as_ref().unwrap();
                surface.attach(source.buffer.as_ref(), 0, 0);
                surface.damage(0, 0, SIZE, SIZE);
                surface.commit();
            }
        }
    }

    impl Dispatch<XdgToplevel, ()> for Source {
        fn event(_: &mut Self, _: &XdgToplevel, event: xdg_toplevel::Event, _: &(), _: &Connection, _: &QueueHandle<Self>) {
            if let xdg_toplevel::Event::Close = event {
                std::process::exit(0);
            }
        }
    }

    impl Dispatch<WlPointer, ()> for Source {
        fn event(source: &mut Self, _: &WlPointer, event: wl_pointer::Event, _: &(), _: &Connection, queue: &QueueHandle<Self>) {
            let wl_pointer::Event::Button { serial, state: WEnum::Value(wl_pointer::ButtonState::Pressed), .. } = event else { return };
            let Some(content) = NEXT.lock().unwrap().clone() else { return };
            let data = source.manager.as_ref().unwrap().create_data_source(queue, content.clone());
            data.offer(content.kind);
            data.set_actions(content.action);
            source.device.as_ref().unwrap().start_drag(Some(&data), source.surface.as_ref().unwrap(), None, serial);
        }
    }

    impl Dispatch<WlDataSource, Content> for Source {
        fn event(_: &mut Self, source: &WlDataSource, event: wl_data_source::Event, content: &Content, _: &Connection, _: &QueueHandle<Self>) {
            match event {
                wl_data_source::Event::Send { fd, .. } => {
                    let content = content.clone();
                    std::thread::spawn(move || {
                        std::thread::sleep(Duration::from_millis(content.delay));
                        let _ = std::fs::File::from(fd).write_all(content.lines.join("\r\n").as_bytes());
                    });
                }
                wl_data_source::Event::DndDropPerformed => println!("dropped"),
                wl_data_source::Event::DndFinished => {
                    println!("finished");
                    source.destroy();
                }
                wl_data_source::Event::Cancelled => {
                    println!("cancelled");
                    source.destroy();
                }
                _ => {}
            }
        }
    }

    impl Dispatch<WlDataDevice, ()> for Source {
        fn event(
            _: &mut Self, _: &WlDataDevice, _: <WlDataDevice as Proxy>::Event, _: &(), _: &Connection, _: &QueueHandle<Self>,
        ) {}

        event_created_child!(Source, WlDataDevice, [
            wayland_client::protocol::wl_data_device::EVT_DATA_OFFER_OPCODE => (WlDataOffer, ()),
        ]);
    }

    delegate_noop!(Source: ignore WlBuffer);
    delegate_noop!(Source: ignore WlCompositor);
    delegate_noop!(Source: ignore WlDataDeviceManager);
    delegate_noop!(Source: ignore WlDataOffer);
    delegate_noop!(Source: ignore WlSeat);
    delegate_noop!(Source: ignore WlShm);
    delegate_noop!(Source: ignore WlShmPool);
    delegate_noop!(Source: ignore WlSurface);

    pub fn main() {
        std::thread::spawn(|| {
            for line in std::io::stdin().lock().lines() {
                let line = line.unwrap();
                let mut words = line.split(' ').map(str::to_owned);
                *NEXT.lock().unwrap() = Some(Content {
                    kind: words.next().unwrap(),
                    delay: words.next().unwrap().parse().unwrap(),
                    action: if words.next().unwrap() == "move" { DndAction::Move } else { DndAction::Copy },
                    lines: words.collect(),
                });
            }
            std::process::exit(0);
        });
        let connection = Connection::connect_to_env().expect("a Wayland session");
        let mut queue = connection.new_event_queue();
        let handle = queue.handle();
        connection.display().get_registry(&handle, ());
        let mut source = Source::default();
        queue.roundtrip(&mut source).unwrap();

        let path = std::env::temp_dir().join(format!("sunglint-drag-{}", std::process::id()));
        let mut file = std::fs::File::options().read(true).write(true).create_new(true).open(&path).unwrap();
        std::fs::remove_file(path).unwrap();
        file.write_all(&vec![0x80; (SIZE * SIZE * 4) as usize]).unwrap();
        let pool = source.shm.as_ref().unwrap().create_pool(file.as_fd(), SIZE * SIZE * 4, &handle, ());
        source.buffer = Some(pool.create_buffer(0, SIZE, SIZE, SIZE * 4, wl_shm::Format::Xrgb8888, &handle, ()));
        let seat = source.seat.as_ref().unwrap();
        seat.get_pointer(&handle, ());
        source.device = Some(source.manager.as_ref().unwrap().get_data_device(seat, &handle, ()));
        let surface = source.compositor.as_ref().unwrap().create_surface(&handle, ());
        let xdg = source.wm_base.as_ref().unwrap().get_xdg_surface(&surface, &handle, ());
        let toplevel = xdg.get_toplevel(&handle, ());
        toplevel.set_title("drag source".into());
        surface.commit();
        source.surface = Some(surface);
        loop {
            queue.blocking_dispatch(&mut source).unwrap();
        }
    }
}
