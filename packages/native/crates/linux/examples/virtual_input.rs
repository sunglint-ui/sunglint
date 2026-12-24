//! Moves a virtual mouse, types on a virtual keyboard and composes text, for tests. Reads one command per line
//! and answers each with "ok" once the compositor has handled it.
//!
//! ```text
//! extent WIDTH HEIGHT      the size `move` positions refer to
//! move X Y
//! press CODE | release CODE        a mouse button, as a Linux input event code
//! notch AXIS COUNT                 one wheel frame; axis 0 is vertical, 1 horizontal
//! finger AXIS DISTANCE | lift AXIS
//! keymap LAYOUTS VARIANTS          such as "us,ru ,"
//! layout INDEX
//! down CODE | up CODE              a key, as a Linux input event code
//! compose TEXT CURSOR COMMITTED    an input method commits, then shows a preedit; - for none
//! field                            answers "field PURPOSE" or "field none" first
//! ```

#[cfg(target_os = "linux")]
fn main() {
    linux::main();
}

#[cfg(not(target_os = "linux"))]
fn main() {}

#[cfg(target_os = "linux")]
mod linux {
    use std::io::{BufRead, Seek, Write};
    use std::os::fd::AsFd;
    use std::time::Instant;

    use wayland_client::protocol::{wl_pointer, wl_registry, wl_seat::WlSeat};
    use wayland_client::{Connection, Dispatch, EventQueue, QueueHandle, delegate_noop};
    use wayland_protocols_misc::zwp_input_method_v2::client::{
        zwp_input_method_manager_v2::ZwpInputMethodManagerV2, zwp_input_method_v2::{self, ZwpInputMethodV2},
    };
    use wayland_protocols_misc::zwp_virtual_keyboard_v1::client::{
        zwp_virtual_keyboard_manager_v1::ZwpVirtualKeyboardManagerV1, zwp_virtual_keyboard_v1::ZwpVirtualKeyboardV1,
    };
    use wayland_protocols_wlr::virtual_pointer::v1::client::{
        zwlr_virtual_pointer_manager_v1::ZwlrVirtualPointerManagerV1, zwlr_virtual_pointer_v1::ZwlrVirtualPointerV1,
    };
    use xkbcommon::xkb;

    #[derive(Default)]
    struct Globals {
        seat: Option<WlSeat>,
        pointers: Option<ZwlrVirtualPointerManagerV1>,
        keyboards: Option<ZwpVirtualKeyboardManagerV1>,
        input_methods: Option<ZwpInputMethodManagerV2>,
        /// Whether a text field is active and its content purpose, once the compositor is done telling.
        field: Option<u32>,
        pending_field: Option<u32>,
        dones: u32,
    }

    impl Dispatch<ZwpInputMethodV2, ()> for Globals {
        fn event(
            globals: &mut Self, _: &ZwpInputMethodV2, event: zwp_input_method_v2::Event, _: &(), _: &Connection,
            _: &QueueHandle<Self>,
        ) {
            use zwp_input_method_v2::Event;
            match event {
                Event::Activate => globals.pending_field = Some(0),
                Event::Deactivate => globals.pending_field = None,
                Event::ContentType { purpose, .. } => {
                    globals.pending_field = globals.pending_field.map(|_| u32::from(purpose));
                }
                Event::Done => {
                    globals.dones += 1;
                    globals.field = globals.pending_field;
                }
                Event::Unavailable => panic!("another input method is active"),
                _ => {}
            }
        }
    }

    impl Dispatch<wl_registry::WlRegistry, ()> for Globals {
        fn event(
            globals: &mut Self, registry: &wl_registry::WlRegistry, event: wl_registry::Event, _: &(), _: &Connection,
            queue: &QueueHandle<Self>,
        ) {
            let wl_registry::Event::Global { name, interface, .. } = event else { return };
            match interface.as_str() {
                "wl_seat" => globals.seat = Some(registry.bind(name, 1, queue, ())),
                "zwlr_virtual_pointer_manager_v1" => globals.pointers = Some(registry.bind(name, 1, queue, ())),
                "zwp_input_method_manager_v2" => globals.input_methods = Some(registry.bind(name, 1, queue, ())),
                "zwp_virtual_keyboard_manager_v1" => globals.keyboards = Some(registry.bind(name, 1, queue, ())),
                _ => {}
            }
        }
    }

    delegate_noop!(Globals: ignore WlSeat);
    delegate_noop!(Globals: ignore ZwpInputMethodManagerV2);
    delegate_noop!(Globals: ignore ZwlrVirtualPointerManagerV1);
    delegate_noop!(Globals: ignore ZwlrVirtualPointerV1);
    delegate_noop!(Globals: ignore ZwpVirtualKeyboardManagerV1);
    delegate_noop!(Globals: ignore ZwpVirtualKeyboardV1);

    struct Devices {
        started: Instant,
        extent: [u32; 2],
        pointer: ZwlrVirtualPointerV1,
        keyboard: ZwpVirtualKeyboardV1,
        state: xkb::State,
        layout: u32,
    }

    impl Devices {
        fn time(&self) -> u32 {
            self.started.elapsed().as_millis() as u32
        }

        fn keymap(&mut self, layouts: &str, variants: &str) {
            let context = xkb::Context::new(xkb::CONTEXT_NO_FLAGS);
            let keymap = xkb::Keymap::new_from_names(
                &context, "evdev", "pc105", layouts, variants, None, xkb::KEYMAP_COMPILE_NO_FLAGS,
            ).expect("a known layout");
            let mut text = keymap.get_as_string(xkb::KEYMAP_FORMAT_TEXT_V1).into_bytes();
            text.push(0);
            let path = std::env::temp_dir().join(format!("sunglint-keymap-{}", std::process::id()));
            let mut file = std::fs::File::options().read(true).write(true).create_new(true).open(&path).unwrap();
            std::fs::remove_file(path).unwrap();
            file.write_all(&text).unwrap();
            file.rewind().unwrap();
            self.keyboard.keymap(1, file.as_fd(), text.len() as u32);
            self.state = xkb::State::new(&keymap);
            self.layout = 0;
        }

        fn modifiers(&self) {
            let mask = |component| self.state.serialize_mods(component);
            self.keyboard.modifiers(
                mask(xkb::STATE_MODS_DEPRESSED), mask(xkb::STATE_MODS_LATCHED), mask(xkb::STATE_MODS_LOCKED), self.layout,
            );
        }

        fn key(&mut self, code: u32, pressed: bool) {
            self.keyboard.key(self.time(), code, u32::from(pressed));
            let direction = if pressed { xkb::KeyDirection::Down } else { xkb::KeyDirection::Up };
            if self.state.update_key((code + 8).into(), direction) != 0 {
                self.modifiers();
            }
        }

        fn axis(&self, axis: u32) -> wl_pointer::Axis {
            wl_pointer::Axis::try_from(axis).expect("axis 0 or 1")
        }

        fn run(&mut self, words: &[&str]) {
            let number = |index: usize| words[index].parse::<f64>().expect("a number");
            let code = |index: usize| words[index].parse::<u32>().expect("a whole number");
            let time = self.time();
            match words[0] {
                "extent" => self.extent = [code(1), code(2)],
                "move" => self.pointer.motion_absolute(time, code(1), code(2), self.extent[0], self.extent[1]),
                "press" => self.pointer.button(time, code(1), wl_pointer::ButtonState::Pressed),
                "release" => self.pointer.button(time, code(1), wl_pointer::ButtonState::Released),
                // Compositors apply the source to the axis named last.
                "notch" => {
                    let count = number(2);
                    self.pointer.axis_discrete(time, self.axis(code(1)), count * 15.0, count as i32);
                    self.pointer.axis_source(wl_pointer::AxisSource::Wheel);
                }
                "finger" => {
                    self.pointer.axis(time, self.axis(code(1)), number(2));
                    self.pointer.axis_source(wl_pointer::AxisSource::Finger);
                }
                "lift" => {
                    self.pointer.axis_stop(time, self.axis(code(1)));
                    self.pointer.axis_source(wl_pointer::AxisSource::Finger);
                }
                "keymap" => self.keymap(words[1], words.get(2).unwrap_or(&"")),
                "layout" => {
                    self.layout = code(1);
                    self.modifiers();
                }
                "down" => self.key(code(1), true),
                "up" => self.key(code(1), false),
                other => panic!("unknown command {other}"),
            }
            if ["move", "press", "release", "notch", "finger", "lift"].contains(&words[0]) {
                self.pointer.frame();
            }
        }
    }

    pub fn main() {
        let connection = Connection::connect_to_env().expect("a Wayland session");
        let mut queue: EventQueue<Globals> = connection.new_event_queue();
        let handle = queue.handle();
        connection.display().get_registry(&handle, ());
        let mut globals = Globals::default();
        queue.roundtrip(&mut globals).unwrap();
        let seat = globals.seat.clone().expect("a seat");
        let pointers = globals.pointers.clone().expect("zwlr_virtual_pointer_manager_v1");
        let keyboards = globals.keyboards.clone().expect("zwp_virtual_keyboard_manager_v1");
        let empty = xkb::Keymap::new_from_names(
            &xkb::Context::new(xkb::CONTEXT_NO_FLAGS), "", "", "us", "", None, xkb::KEYMAP_COMPILE_NO_FLAGS,
        ).unwrap();
        let mut devices = Devices {
            started: Instant::now(),
            extent: [1, 1],
            pointer: pointers.create_virtual_pointer(Some(&seat), &handle, ()),
            keyboard: keyboards.create_virtual_keyboard(&seat, &handle, ()),
            state: xkb::State::new(&empty),
            layout: 0,
        };
        devices.keymap("us", "");
        // Its presence changes how the compositor treats text fields, so only when a test asks for it.
        let mut input_method = None;
        for line in std::io::stdin().lock().lines() {
            let line = line.unwrap();
            let words: Vec<&str> = line.split(' ').collect();
            if ["compose", "field"].contains(&words[0]) {
                if input_method.is_none() {
                    let manager = globals.input_methods.as_ref().expect("zwp_input_method_manager_v2");
                    input_method = Some(manager.get_input_method(&seat, &handle, ()));
                }
                // The first answers what is active, the second lets a client that just heard of us react.
                queue.roundtrip(&mut globals).unwrap();
                queue.roundtrip(&mut globals).unwrap();
                let input_method = input_method.as_ref().unwrap();
                if let ["compose", text, cursor, committed] = words[..] {
                    if committed != "-" {
                        input_method.commit_string(committed.to_owned());
                    }
                    if text != "-" {
                        let cursor = cursor.parse().expect("a number");
                        input_method.set_preedit_string(text.to_owned(), cursor, cursor);
                    }
                    input_method.commit(globals.dones);
                } else {
                    println!("field {}", globals.field.map_or("none".to_owned(), |purpose| purpose.to_string()));
                }
            } else {
                devices.run(&words);
            }
            queue.roundtrip(&mut globals).unwrap();
            println!("ok");
        }
    }
}
