//! The clipboard, which on Wayland is a pipe to whoever copied last.
//!
//! The main thread learns what is on offer. Reading happens on the thread that wants the content,
//! because the other application may take its time. What we copied ourselves is read from memory.

use std::io::{Read, Write};
use std::os::fd::{AsFd, OwnedFd};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use sunglint_napi_common::node_api::Result;
use rustix::event::{PollFd, PollFlags, Timespec, poll};
use rustix::pipe::{PipeFlags, pipe_with};
use wayland_client::protocol::{
    wl_data_device::{self, WlDataDevice},
    wl_data_device_manager::{DndAction, WlDataDeviceManager},
    wl_data_offer::{self, WlDataOffer},
    wl_data_source::{self, WlDataSource},
};
use wayland_client::{Connection, Dispatch, QueueHandle, WEnum, delegate_noop, event_created_child};

use crate::app::AppHost;
use crate::seat::SeatId;

/// How long the other application may stay silent.
const PATIENCE: Duration = Duration::from_secs(2);
/// More than this is not something a person copied.
const LIMIT: usize = 512 << 20;

const TEXT: [&str; 3] = ["text/plain;charset=utf-8", "UTF8_STRING", "text/plain"];
/// Prefers what every decoder reads, without loss.
const IMAGES: [&str; 6] = ["image/png", "image/webp", "image/jpeg", "image/gif", "image/tiff", "image/bmp"];

/// What we copied.
pub(crate) struct Copied {
    types: Vec<String>,
    bytes: Vec<u8>,
}

/// Something another application copied or drags.
pub(crate) struct Offer {
    pub proxy: WlDataOffer,
    connection: Connection,
}

impl Drop for Offer {
    fn drop(&mut self) {
        self.proxy.destroy();
    }
}

/// What we know about an offer, which arrives bit by bit.
#[derive(Default)]
pub(crate) struct Offered {
    types: Mutex<Vec<String>>,
    /// The source of a drag lets us copy.
    copyable: AtomicBool,
    /// Both sides of a drag agree on copying.
    copy: AtomicBool,
}

impl Offered {
    pub fn copyable(&self) -> bool {
        self.copyable.load(Ordering::Relaxed)
    }

    pub fn copies(&self) -> bool {
        self.copy.load(Ordering::Relaxed)
    }
}

/// The clipboard at one moment.
#[derive(Clone)]
pub(crate) enum Selection {
    Copied(Arc<Copied>),
    Offer(Arc<Offer>),
}

struct Device {
    seat: SeatId,
    proxy: WlDataDevice,
}

#[derive(Default)]
struct Clipboard {
    connection: Option<(Connection, QueueHandle<AppHost>, WlDataDeviceManager)>,
    devices: Vec<Device>,
    /// The last input, which a copy must quote.
    input: Option<(SeatId, u32)>,
    source: Option<(WlDataSource, Arc<Copied>)>,
    offer: Option<Arc<Offer>>,
    /// The compositor tells only the focused application what is on the clipboard.
    focused: bool,
}

static CLIPBOARD: Mutex<Option<Clipboard>> = Mutex::new(None);

fn state() -> MutexGuard<'static, Option<Clipboard>> {
    CLIPBOARD.lock().unwrap_or_else(PoisonError::into_inner)
}

// Main thread.

pub(crate) fn attach(connection: &Connection, queue: &QueueHandle<AppHost>, manager: &WlDataDeviceManager) {
    *state() = Some(Clipboard {
        connection: Some((connection.clone(), queue.clone(), manager.clone())),
        ..Clipboard::default()
    });
}

pub(crate) fn attached() -> bool {
    state().is_some()
}

pub(crate) fn detach() {
    *state() = None;
}

pub(crate) fn add_device(seat: SeatId, proxy: WlDataDevice) {
    if let Some(clipboard) = &mut *state() {
        clipboard.devices.push(Device { seat, proxy });
    }
}

pub(crate) fn remove_device(seat: SeatId) {
    let mut state = state();
    let Some(clipboard) = &mut *state else { return };
    clipboard.input = clipboard.input.filter(|(input, _)| *input != seat);
    clipboard.devices.retain(|device| {
        if device.seat == seat && wayland_client::Proxy::version(&device.proxy) >= 2 {
            device.proxy.release();
        }
        device.seat != seat
    });
}

pub(crate) fn heard_input(seat: SeatId, serial: u32) {
    if let Some(clipboard) = &mut *state() {
        clipboard.input = Some((seat, serial));
    }
}

pub(crate) fn set_focused(focused: bool) {
    if let Some(clipboard) = &mut *state() {
        clipboard.focused = focused;
    }
}

// Any thread.

pub(crate) fn selection() -> Option<Selection> {
    let state = state();
    let clipboard = state.as_ref()?;
    let copied = clipboard.source.as_ref().map(|(_, copied)| Selection::Copied(copied.clone()));
    copied.or_else(|| clipboard.offer.clone().filter(|_| clipboard.focused).map(Selection::Offer))
}

/// None means that the clipboard is empty. An error, that nobody can tell.
fn readable() -> Result<Option<Selection>> {
    let selection = selection();
    if selection.is_none() && !state().as_ref().is_some_and(|clipboard| clipboard.focused) {
        return Err("Wayland lets an application read the clipboard only while one of its windows has the keyboard focus.".into());
    }
    Ok(selection)
}

/// Returns false when the compositor would refuse: only an application that just received input may copy.
fn copy(types: Vec<String>, bytes: Vec<u8>) -> bool {
    let mut state = state();
    let Some(clipboard) = &mut *state else { return false };
    let (Some((connection, queue, manager)), Some((seat, serial))) = (&clipboard.connection, clipboard.input) else {
        return false;
    };
    let Some(device) = clipboard.devices.iter().find(|device| device.seat == seat) else { return false };
    let copied = Arc::new(Copied { types, bytes });
    let source = manager.create_data_source(queue, copied.clone());
    for kind in &copied.types {
        source.offer(kind.clone());
    }
    device.proxy.set_selection(Some(&source), serial);
    clipboard.source = Some((source, copied));
    connection.flush().is_ok()
}

pub(crate) fn write_text(text: &str) -> bool {
    copy(TEXT.map(str::to_owned).to_vec(), text.as_bytes().to_vec())
}

pub(crate) fn write_image(bytes: &[u8], kind: &str) -> bool {
    copy(vec![kind.to_owned()], bytes.to_vec())
}

pub(crate) fn read_text() -> Result<Option<String>> {
    readable()?.map_or(Ok(None), |selection| selection.text())
}

pub(crate) fn read_image() -> Result<Option<(Vec<u8>, String)>> {
    let Some(selection) = readable()? else { return Ok(None) };
    let Some(kind) = selection.first_of(&IMAGES) else { return Ok(None) };
    Ok(Some((selection.read(&kind)?, kind)))
}

impl Selection {
    pub fn first_of(&self, wanted: &[&str]) -> Option<String> {
        let find = |types: &[String]| {
            wanted.iter().find_map(|kind| types.iter().find(|offered| offered.eq_ignore_ascii_case(kind))).cloned()
        };
        match self {
            Self::Copied(copied) => find(&copied.types),
            Self::Offer(offer) => {
                let offered: &Offered = wayland_client::Proxy::data(&offer.proxy)?;
                find(&offered.types.lock().unwrap_or_else(PoisonError::into_inner))
            }
        }
    }

    pub fn text(&self) -> Result<Option<String>> {
        let Some(kind) = self.first_of(&TEXT) else { return Ok(None) };
        let bytes = self.read(&kind)?;
        Ok(Some(String::from_utf8(bytes).unwrap_or_else(|error| String::from_utf8_lossy(error.as_bytes()).into_owned())))
    }

    pub fn read(&self, kind: &str) -> Result<Vec<u8>> {
        match self {
            Self::Copied(copied) => Ok(copied.bytes.clone()),
            Self::Offer(offer) => {
                let (reader, writer) = pipe_with(PipeFlags::CLOEXEC)?;
                offer.proxy.receive(kind.to_owned(), writer.as_fd());
                offer.connection.flush()?;
                // The pipe ends when the last writer closes it, so ours must not stay open.
                drop(writer);
                drain(reader, PATIENCE)
            }
        }
    }
}

fn drain(pipe: OwnedFd, patience: Duration) -> Result<Vec<u8>> {
    let mut pipe = std::fs::File::from(pipe);
    let mut bytes = Vec::new();
    let mut chunk = vec![0; 64 << 10];
    loop {
        let deadline = Instant::now() + patience;
        loop {
            let wait = deadline.saturating_duration_since(Instant::now());
            let timeout = Timespec { tv_sec: wait.as_secs() as _, tv_nsec: wait.subsec_nanos() as _ };
            match poll(&mut [PollFd::new(&pipe, PollFlags::IN)], Some(&timeout)) {
                Ok(0) => return Err("The application that owns the clipboard does not answer.".into()),
                Ok(_) => break,
                Err(rustix::io::Errno::INTR) => {}
                Err(error) => return Err(error.into()),
            }
        }
        match pipe.read(&mut chunk)? {
            0 => return Ok(bytes),
            length if bytes.len() + length > LIMIT => return Err("The clipboard holds too much to read.".into()),
            length => bytes.extend_from_slice(&chunk[..length]),
        }
    }
}

impl Dispatch<WlDataSource, Arc<Copied>> for AppHost {
    fn event(
        _: &mut Self, source: &WlDataSource, event: wl_data_source::Event, copied: &Arc<Copied>, _: &Connection,
        _: &QueueHandle<Self>,
    ) {
        match event {
            // The reader may be slow, or be this application, so never write on this thread.
            wl_data_source::Event::Send { mime_type, fd } if copied.types.contains(&mime_type) => {
                let copied = copied.clone();
                std::thread::spawn(move || {
                    // The reader may close the pipe early. Bun ignores SIGPIPE, so that is just an error.
                    let _ = std::fs::File::from(fd).write_all(&copied.bytes);
                });
            }
            wl_data_source::Event::Cancelled => {
                source.destroy();
                if let Some(clipboard) = &mut *state()
                    && clipboard.source.as_ref().is_some_and(|(current, _)| current == source)
                {
                    clipboard.source = None;
                }
            }
            _ => {}
        }
    }
}

impl Dispatch<WlDataOffer, Offered> for AppHost {
    fn event(_: &mut Self, _: &WlDataOffer, event: wl_data_offer::Event, offered: &Offered, _: &Connection, _: &QueueHandle<Self>) {
        match event {
            wl_data_offer::Event::Offer { mime_type } => {
                offered.types.lock().unwrap_or_else(PoisonError::into_inner).push(mime_type);
            }
            wl_data_offer::Event::SourceActions { source_actions: WEnum::Value(actions) } => {
                offered.copyable.store(actions.contains(DndAction::Copy), Ordering::Relaxed);
            }
            wl_data_offer::Event::Action { dnd_action } => {
                offered.copy.store(dnd_action == WEnum::Value(DndAction::Copy), Ordering::Relaxed);
            }
            _ => {}
        }
    }
}

impl Dispatch<WlDataDevice, SeatId> for AppHost {
    fn event(host: &mut Self, _: &WlDataDevice, event: wl_data_device::Event, _: &SeatId, connection: &Connection, _: &QueueHandle<Self>) {
        let offer = |proxy| Offer { proxy, connection: connection.clone() };
        match event {
            wl_data_device::Event::Selection { id } => {
                if let Some(clipboard) = &mut *state() {
                    clipboard.offer = id.map(offer).map(Arc::new);
                }
            }
            wl_data_device::Event::Enter { serial, surface, x, y, id: Some(id) } => {
                host.drag_entered(&surface, serial, [x, y], offer(id));
            }
            wl_data_device::Event::Motion { x, y, .. } => host.drags.motion([x, y]),
            wl_data_device::Event::Drop => host.drags.drop(),
            wl_data_device::Event::Leave => host.drags.leave(),
            _ => {}
        }
    }

    event_created_child!(AppHost, WlDataDevice, [
        wl_data_device::EVT_DATA_OFFER_OPCODE => (WlDataOffer, Offered::default()),
    ]);
}

delegate_noop!(AppHost: ignore WlDataDeviceManager);

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_silent_owner_is_given_up_and_a_slow_one_is_not() {
        let (reader, writer) = pipe_with(PipeFlags::CLOEXEC).unwrap();
        let slow = std::thread::spawn(move || {
            let mut writer = std::fs::File::from(writer);
            for _ in 0..4 {
                std::thread::sleep(Duration::from_millis(60));
                writer.write_all(b"part").unwrap();
            }
        });
        assert_eq!(drain(reader, Duration::from_millis(150)).unwrap(), b"part".repeat(4));
        slow.join().unwrap();
        let (reader, _writer) = pipe_with(PipeFlags::CLOEXEC).unwrap();
        assert!(drain(reader, Duration::from_millis(50)).is_err());
    }
}
