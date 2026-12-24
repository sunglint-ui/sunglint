//! Connects `wl_data_device` drags to [`FileDrops`]. Files are only ever copied, never moved.

use std::sync::Arc;

use sunglint_host_common::app_events::WindowId;
use wayland_client::Proxy;
use wayland_client::protocol::{wl_data_device_manager::DndAction, wl_data_offer::WlDataOffer, wl_surface::WlSurface};

use crate::app::{AppAction, AppHost, Target};
use crate::bridge;
use crate::clipboard::{Offer, Offered, Selection};
use crate::events::Event;
use crate::file_drop::{FileDrops, Output};
use crate::uri;

const FILES: &str = "text/uri-list";
/// Before this version, a drop is not acknowledged.
const NEGOTIATES: u32 = 3;

#[derive(Default)]
pub(crate) struct Drags {
    files: FileDrops,
    /// The offers whose drag has not ended.
    offers: Vec<(u32, Arc<Offer>)>,
    /// What the drag last entered.
    target: Option<Target>,
}

impl Drags {
    fn apply(&mut self, outputs: Vec<Output>) {
        for output in outputs {
            match output {
                Output::Send(window, drag) => {
                    bridge::input(window, Event::Files(drag));
                }
                Output::End { drag, used } => {
                    let ended = self.offers.extract_if(.., |(number, _)| *number == drag);
                    // The last reference to the offer destroys it.
                    for (_, offer) in ended.filter(|_| used) {
                        finish(&offer.proxy);
                    }
                }
            }
        }
    }

    pub fn enter(&mut self, target: Target, serial: u32, position: [f64; 2], offer: Offer) {
        let offer = Arc::new(offer);
        let files = Selection::Offer(offer.clone());
        let negotiates = offer.proxy.version() >= NEGOTIATES;
        // Refuse a source that only moves right away. Some compositors tell it that any accepted drop succeeded,
        // and it would delete the files.
        let copyable = !negotiates || offer.proxy.data::<Offered>().is_some_and(Offered::copyable);
        let kind = files.first_of(&[FILES]).filter(|_| copyable);
        offer.proxy.accept(serial, kind.clone());
        let (number, ended) = self.files.enter(target.window, target.in_window(position));
        self.target = Some(target);
        // Kept even if we want nothing from it: its end tells the other application what became of the drag.
        self.offers.push((number, offer.clone()));
        self.apply(ended);
        let Some(kind) = kind else { return self.named(number, Vec::new()) };
        if negotiates {
            offer.proxy.set_actions(DndAction::Copy, DndAction::Copy);
        }
        std::thread::spawn(move || {
            let list = files.read(&kind).unwrap_or_default();
            let _ = bridge::post(AppAction::FilesNamed(number, uri::paths(&String::from_utf8_lossy(&list))));
        });
    }

    pub fn named(&mut self, number: u32, paths: Vec<String>) {
        let outputs = self.files.named(number, paths);
        self.apply(outputs);
    }

    pub fn motion(&mut self, position: [f64; 2]) {
        let outputs = self.files.motion(self.target.map_or(position, |target| target.in_window(position)));
        self.apply(outputs);
    }

    pub fn drop(&mut self) {
        let outputs = self.files.drop();
        self.apply(outputs);
    }

    pub fn leave(&mut self) {
        let outputs = self.files.leave();
        self.apply(outputs);
    }

    pub fn forget(&mut self, window: WindowId) {
        let outputs = self.files.forget(window);
        self.apply(outputs);
    }
}

/// Without an agreed action this is an error that would end our connection, and the protocol does not promise one.
fn finish(offer: &WlDataOffer) {
    if offer.version() >= NEGOTIATES && offer.data::<Offered>().is_some_and(Offered::copies) {
        offer.finish();
    }
}

impl AppHost {
    pub fn drag_entered(&mut self, surface: &WlSurface, serial: u32, position: [f64; 2], offer: Offer) {
        if let Some(target) = self.target(surface) {
            self.drags.enter(target, serial, position, offer);
        }
    }
}
