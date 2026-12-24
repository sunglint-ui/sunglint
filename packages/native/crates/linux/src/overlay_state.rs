//! Decides where a window's overlays appear, and who may commit their `wl_surface`.
//!
//! Overlays that reach beyond the window are drawn into a popup of their own. Wayland tells no window where it is,
//! so a new popup first asks for more room than any screen has, and may shrink: what is left of it is the screen,
//! seen from the window. Nothing is visible until the UI has laid out for that room and the compositor has agreed to
//! the place. Until then the window goes on without its overlays.
//!
//! ```text
//!        open            answer           answer
//! Closed ─────▶ Probing ───────▶ Moving ───────▶ Placed
//!   ▲                              ▲    place     │
//!   │ close, from any state        └──────────────┘
//! ```
//!
//! As in `surface_state`, the UI worker commits content and the main thread hears the compositor. This module has no
//! Wayland types, so the test below can walk every interleaving of both state machines.

/// Left, top, width and height, in the window's logical coordinates.
pub(crate) type Place = [i32; 4];

/// More room than any screen has, on each axis.
pub(crate) const PROBE: i32 = 20_000;

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
enum Phase {
    Closed,
    Probing,
    Moving,
    Placed,
}

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
enum Callback {
    Idle,
    /// Requested, but the commit that activates it has not happened.
    Armed,
    /// Committed. The compositor answers when it wants another frame.
    Waiting,
    /// It has not answered for a long time, so nobody sees the overlays and nobody waits for them.
    Overdue,
}

/// What the caller must do on the popup.
#[derive(Clone, PartialEq, Eq, Debug)]
pub(crate) enum Request {
    /// Create it and ask for `PROBE`.
    Open,
    /// Ask for a place, quoting the number.
    Move { number: u32, place: Place },
    /// Take the pointer only here, from now on.
    Input(Vec<Place>),
    /// Remove the content and the popup.
    Close,
}

/// What to send before the content commit.
#[derive(Clone, PartialEq, Eq, Debug)]
pub(crate) struct Commit {
    pub ack: Option<u32>,
    pub size: Option<[i32; 2]>,
    /// Take the pointer only here, relative to the surface.
    pub input: Option<Vec<Place>>,
    /// Request a frame callback tagged with this mapping.
    pub frame: Option<u32>,
}

#[derive(Clone, PartialEq, Eq, Hash, Debug)]
pub(crate) struct OverlayState {
    phase: Phase,
    /// Where the UI wants its overlays, if any are open.
    wanted: Option<Place>,
    input: Vec<Place>,
    /// The window's content is on the screen. A popup cannot outlive it.
    parent: bool,
    /// The compositor closed the popup by itself.
    dismissed: bool,
    /// To close as soon as the worker has presented.
    doomed: bool,
    /// Counts popups, so events about an earlier one are ignored.
    mapping: u32,
    /// The last question, and the last one an answer was announced for.
    asked: u32,
    heard: u32,
    serial: u32,
    acked: u32,
    screen: Option<Place>,
    /// The UI has laid out for that screen.
    screen_read: bool,
    presenting: bool,
    callback: Callback,
    /// What the last commit said.
    shown: Option<Place>,
    shown_input: Option<Vec<Place>>,
    /// The worker had something to show that could not be shown.
    missed: bool,
    repaint: bool,
}

impl OverlayState {
    pub fn new() -> Self {
        Self {
            phase: Phase::Closed,
            wanted: None,
            input: Vec::new(),
            parent: false,
            dismissed: false,
            doomed: false,
            mapping: 0,
            asked: 0,
            heard: 0,
            serial: 0,
            acked: 0,
            screen: None,
            screen_read: true,
            presenting: false,
            callback: Callback::Idle,
            shown: None,
            shown_input: None,
            missed: false,
            repaint: false,
        }
    }

    pub fn mapping(&self) -> u32 {
        self.mapping
    }

    /// The window should not draw yet, since its overlays could not be shown.
    pub fn waiting(&self) -> bool {
        self.callback == Callback::Waiting
    }

    pub fn needs_repaint(&self) -> bool {
        self.repaint
    }

    /// The surface's place, to which its input is relative.
    pub fn origin(&self) -> [i32; 2] {
        self.shown.map_or([0; 2], |[x, y, ..]| [x, y])
    }

    /// The compositor is about to say where the overlays go.
    pub fn pending(&self) -> bool {
        self.screen_read && matches!(self.phase, Phase::Probing | Phase::Moving)
    }

    fn open(&mut self) -> Option<Request> {
        if self.phase != Phase::Closed || self.wanted.is_none() || !self.parent || self.dismissed {
            return None;
        }
        self.phase = Phase::Probing;
        Some(Request::Open)
    }

    fn close(&mut self) -> Option<Request> {
        if self.presenting {
            self.doomed = true;
            return None;
        }
        if self.phase == Phase::Closed {
            return None;
        }
        self.phase = Phase::Closed;
        self.doomed = false;
        self.mapping += 1;
        self.callback = Callback::Idle;
        self.shown = None;
        self.shown_input = None;
        Some(Request::Close)
    }

    fn ask(&mut self, place: Place) -> Option<Request> {
        self.phase = Phase::Moving;
        self.asked += 1;
        Some(Request::Move { number: self.asked, place })
    }

    // Main thread.

    /// The window's content appeared.
    pub fn parent_shown(&mut self) -> Option<Request> {
        self.parent = true;
        self.open()
    }

    /// The window is about to lose its content. `SurfaceState::hold` keeps this from happening while presenting.
    pub fn parent_gone(&mut self) -> Option<Request> {
        self.parent = false;
        self.close()
    }

    pub fn dismiss(&mut self, mapping: u32) -> Option<Request> {
        if mapping != self.mapping {
            return None;
        }
        self.dismissed = true;
        self.close()
    }

    /// The compositor turned to the window again, so it may take a popup that it closed before.
    pub fn revive(&mut self) -> Option<Request> {
        self.dismissed = false;
        self.open()
    }

    /// Announces the answer to a question, which `configure` completes.
    pub fn answer(&mut self, number: u32) {
        self.heard = number;
    }

    pub fn configure(&mut self, mapping: u32, serial: u32, [x, y, width, height]: Place) -> Option<Request> {
        if mapping != self.mapping {
            return None;
        }
        self.serial = serial;
        match self.phase {
            Phase::Probing => {
                // Not every compositor shrinks popups. Then the overlays stay inside the window.
                let shrunk = [width, height].iter().all(|side| (1..PROBE).contains(side));
                let screen = shrunk.then_some([x, y, width, height]);
                if self.screen != screen {
                    self.screen = screen;
                    self.screen_read = false;
                }
                self.wanted.and_then(|place| self.ask(place))
            }
            Phase::Moving if self.heard == self.asked => {
                self.phase = Phase::Placed;
                self.repaint |= std::mem::take(&mut self.missed);
                None
            }
            _ => None,
        }
    }

    pub fn frame_done(&mut self, mapping: u32) {
        if mapping == self.mapping {
            self.callback = Callback::Idle;
            self.repaint |= std::mem::take(&mut self.missed);
        }
    }

    /// The compositor has not asked for a frame for a long time.
    pub fn give_up(&mut self) {
        if self.waiting() {
            self.callback = Callback::Overdue;
        }
    }

    // UI worker.

    /// The room for overlays, if known. The UI must lay out for it before the next `begin`.
    pub fn screen(&mut self) -> Option<Place> {
        self.screen_read = true;
        self.screen
    }

    pub fn deliver(&mut self) -> bool {
        std::mem::take(&mut self.repaint)
    }

    /// `input` lists where the overlays take the pointer, in the window's coordinates.
    pub fn place(&mut self, wanted: Option<Place>, input: &[Place]) -> Option<Request> {
        let moved = self.wanted != wanted;
        self.wanted = wanted;
        self.dismissed &= !moved;
        let Some(place) = wanted else { return self.close() };
        self.input = input.iter().map(|&[x, y, width, height]| [x - place[0], y - place[1], width, height]).collect();
        match self.phase {
            Phase::Closed => self.open(),
            Phase::Moving | Phase::Placed if moved => self.ask(place),
            // With a commit of its own, unless that would also activate a callback that is meant for content.
            Phase::Placed if self.shown == wanted && self.callback != Callback::Armed => {
                self.changed_input().map(Request::Input)
            }
            _ => None,
        }
    }

    fn changed_input(&mut self) -> Option<Vec<Place>> {
        if self.shown_input.as_ref() == Some(&self.input) {
            return None;
        }
        self.shown_input = Some(self.input.clone());
        self.shown_input.clone()
    }

    /// Asks to commit the overlays at the place last given. After None, the frame goes on without them, and
    /// `needs_repaint` tells when to draw them again. After Some, the worker owns the surface's pending state until `end`.
    pub fn begin(&mut self) -> Option<Commit> {
        let place = self.wanted?;
        self.repaint |= !self.screen_read;
        if self.phase != Phase::Placed || !self.screen_read || matches!(self.callback, Callback::Waiting | Callback::Overdue) {
            self.missed = true;
            return None;
        }
        self.presenting = true;
        let size = [place[2], place[3]];
        let commit = Commit {
            ack: (self.acked != self.serial).then_some(self.serial),
            size: self.shown.is_none_or(|shown| [shown[2], shown[3]] != size).then_some(size),
            input: self.changed_input(),
            frame: (self.callback == Callback::Idle).then_some(self.mapping),
        };
        self.acked = self.serial;
        self.shown = Some(place);
        self.callback = Callback::Armed;
        Some(commit)
    }

    pub fn end(&mut self, presented: bool) -> Option<Request> {
        self.presenting = false;
        if presented {
            self.callback = Callback::Waiting;
        } else {
            self.repaint = true;
        }
        if self.doomed { self.close() } else { None }
    }
}

#[cfg(test)]
mod tests {
    use std::collections::VecDeque;

    use super::*;
    use crate::explore::{Model, explore};
    use crate::surface_state::SurfaceState;

    const SIZE: [u32; 2] = [8, 6];

    #[derive(Clone, PartialEq, Eq, Hash, Debug)]
    enum Message {
        Configure { mapping: u32, serial: u32 },
        Shown(u32),
        PopupAnswer(u32),
        PopupConfigure { mapping: u32, serial: u32, place: Place },
        PopupShown(u32),
        PopupDone(u32),
    }

    #[derive(Clone, PartialEq, Eq, Hash, Debug, Default)]
    struct Popup {
        mapping: u32,
        /// Where each unacknowledged configure put it.
        configures: Vec<(u32, Option<Place>)>,
        acked: Option<Option<Place>>,
        latest: Option<Place>,
        armed: bool,
        /// Its content, until the compositor shows it.
        queued: bool,
        content: Option<Place>,
        input: Option<Vec<Place>>,
        dismissed: bool,
    }

    /// Reads requests at once and answers later.
    #[derive(Clone, PartialEq, Eq, Hash, Debug, Default)]
    struct Compositor {
        messages: VecDeque<Message>,
        serial: u32,
        mapping: u32,
        mapped: bool,
        armed: bool,
        queued: bool,
        popup: Option<Popup>,
        /// A frame callback of a popup that is gone, which stays with the surface.
        late: Option<u32>,
        /// It is known to have closed the popup, and neither the application nor the window has moved since.
        refuses: bool,
        /// Which part of the screen the window is on, and what it was last told of that.
        side: i32,
        told: Option<i32>,
        moves: u32,
        turns: u32,
        dismissals: u32,
    }

    #[derive(Clone, PartialEq, Eq, Hash, Debug)]
    struct World {
        surface: SurfaceState,
        overlay: OverlayState,
        compositor: Compositor,
        /// The open overlay. The third is where the first is, and takes the pointer elsewhere.
        open: Option<i32>,
        changes: u32,
        toggles: u32,
        shown: bool,
        work: bool,
        overlay_work: bool,
        awake: bool,
        /// Between layout and presentation. The place, if overlays are open.
        laid_out: Option<Option<Place>>,
        presenting: Option<(bool, Option<Place>)>,
    }

    fn check(ok: bool, message: &str) -> Result<(), String> {
        if ok { Ok(()) } else { Err(message.into()) }
    }

    impl World {
        /// How often the application changes its overlays and hides or shows the window, the user moves the window,
        /// the compositor closes the popup, and the user turns to the window.
        fn new(open: Option<i32>, [changes, toggles, moves, dismissals, turns]: [u32; 5]) -> Self {
            let mut world = Self {
                surface: SurfaceState::new(SIZE),
                overlay: OverlayState::new(),
                compositor: Compositor { side: 1, moves, turns, dismissals, ..Compositor::default() },
                open,
                changes,
                toggles,
                shown: true,
                work: true,
                overlay_work: true,
                awake: false,
                laid_out: None,
                presenting: None,
            };
            world.surface.show();
            world.compositor.configure();
            world
        }

        fn apply(&mut self, request: Option<Request>) -> Result<(), String> {
            let Some(request) = request else { return Ok(()) };
            let Compositor { popup, serial, messages, side, told, mapped, late, refuses, .. } = &mut self.compositor;
            match request {
                Request::Open => {
                    check(*mapped, "a popup without a window")?;
                    check(popup.is_none(), "two popups")?;
                    check(!*refuses, "a popup that the compositor just closed")?;
                    *serial += 1;
                    *told = Some(*side);
                    let mapping = self.overlay.mapping();
                    *popup = Some(Popup { mapping, configures: vec![(*serial, None)], ..Popup::default() });
                    messages.push_back(Message::PopupConfigure { mapping, serial: *serial, place: [*side, 0, 9, 9] });
                }
                Request::Move { number, place } => {
                    let popup = popup.as_mut().ok_or("moved a popup that is gone")?;
                    *serial += 1;
                    popup.latest = Some(place);
                    popup.configures.push((*serial, Some(place)));
                    let mapping = popup.mapping;
                    messages.push_back(Message::PopupAnswer(number));
                    messages.push_back(Message::PopupConfigure { mapping, serial: *serial, place });
                }
                Request::Input(input) => {
                    let popup = popup.as_mut().ok_or("input for a popup that is gone")?;
                    check(popup.content.is_some() && !popup.armed, "a commit without content")?;
                    check(popup.content == self.overlay.wanted, "input for another place")?;
                    popup.input = Some(input);
                }
                Request::Close => {
                    check(self.presenting.is_none_or(|(_, overlay)| overlay.is_none()), "closed while presenting")?;
                    let popup = popup.take().ok_or("closed a popup that is gone")?;
                    *late = (popup.queued || popup.armed).then_some(popup.mapping).or(*late);
                }
            }
            Ok(())
        }

        /// Where the open overlay takes the pointer.
        fn takes_from(&self) -> i32 {
            i32::from(self.open == Some(3))
        }

        fn unmap(&mut self) -> Result<(), String> {
            let request = self.overlay.parent_gone();
            self.apply(request)?;
            check(self.compositor.popup.is_none(), "the window went before its popup")?;
            self.compositor.mapped = false;
            self.compositor.refuses = false;
            self.compositor.armed = false;
            self.compositor.queued = false;
            self.compositor.mapping += 1;
            Ok(())
        }
    }

    impl Compositor {
        fn configure(&mut self) {
            self.serial += 1;
            self.messages.push_back(Message::Configure { mapping: self.mapping, serial: self.serial });
        }
    }

    impl Model for World {
        const OPTIONAL: &'static [&'static str] = &[
            "compositor closes the popup", "compositor shows the popup", "compositor answers late", "user moves the window", "user turns to the window", "main toggles",
            "application changes", "worker fails to present",
        ];

        fn next(&self) -> Result<Vec<(&'static str, World)>, String> {
            let mut out = Vec::new();
            let mut step = |name, change: &dyn Fn(&mut World) -> Result<(), String>| self.step(&mut out, name, change);
            let popup = self.compositor.popup.as_ref();
            if self.compositor.queued {
                step("compositor shows the window", &|world| {
                    world.compositor.queued = false;
                    let mapping = world.compositor.mapping;
                    world.compositor.messages.push_back(Message::Shown(mapping));
                    Ok(())
                })?;
            }
            if popup.is_some_and(|popup| popup.queued) {
                step("compositor shows the popup", &|world| {
                    let popup = world.compositor.popup.as_mut().unwrap();
                    popup.queued = false;
                    world.compositor.messages.push_back(Message::PopupShown(popup.mapping));
                    Ok(())
                })?;
            }
            if self.compositor.late.is_some() {
                step("compositor answers late", &|world| {
                    let mapping = world.compositor.late.take().unwrap();
                    world.compositor.messages.push_back(Message::PopupShown(mapping));
                    Ok(())
                })?;
            }
            if popup.is_some_and(|popup| !popup.dismissed) && self.compositor.dismissals > 0 {
                step("compositor closes the popup", &|world| {
                    world.compositor.dismissals -= 1;
                    let popup = world.compositor.popup.as_mut().unwrap();
                    popup.dismissed = true;
                    world.compositor.messages.push_back(Message::PopupDone(popup.mapping));
                    Ok(())
                })?;
            }
            if self.overlay.waiting() {
                step("main gives up on the popup", &|world| {
                    world.overlay.give_up();
                    Ok(())
                })?;
            }
            if self.compositor.turns > 0 && self.compositor.mapped {
                step("user turns to the window", &|world| {
                    world.compositor.turns -= 1;
                    world.compositor.configure();
                    Ok(())
                })?;
            }
            if self.compositor.moves > 0 {
                step("user moves the window", &|world| {
                    world.compositor.moves -= 1;
                    world.compositor.side += 1;
                    Ok(())
                })?;
            }
            if !self.compositor.messages.is_empty() {
                step("main reads", &|world| {
                    let request = match world.compositor.messages.pop_front().unwrap() {
                        Message::Configure { mapping, serial } => {
                            world.surface.configure(mapping, serial, SIZE.map(Some), false, false);
                            world.compositor.refuses = false;
                            world.overlay.revive()
                        }
                        Message::Shown(mapping) => {
                            world.surface.frame_done(mapping);
                            None
                        }
                        Message::PopupAnswer(number) => {
                            world.overlay.answer(number);
                            None
                        }
                        Message::PopupConfigure { mapping, serial, place } => world.overlay.configure(mapping, serial, place),
                        Message::PopupShown(mapping) => {
                            world.overlay.frame_done(mapping);
                            None
                        }
                        Message::PopupDone(mapping) => {
                            world.compositor.refuses |= world.compositor.popup.as_ref().is_some_and(|popup| popup.mapping == mapping);
                            world.overlay.dismiss(mapping)
                        }
                    };
                    world.apply(request)
                })?;
            }
            if self.toggles > 0 {
                step("main toggles", &|world| {
                    world.toggles -= 1;
                    world.shown = !world.shown;
                    if world.shown {
                        if world.surface.show() {
                            world.compositor.configure();
                        }
                    } else if world.surface.hide() {
                        world.unmap()?;
                    }
                    Ok(())
                })?;
            }
            // The application runs on the worker.
            let idle = self.laid_out.is_none() && self.presenting.is_none();
            if idle && self.changes > 0 {
                for open in [None, Some(1), Some(2), Some(3)].into_iter().filter(|open| *open != self.open) {
                    step("application changes", &|world| {
                        world.changes -= 1;
                        world.open = open;
                        world.overlay_work = true;
                        world.awake = true;
                        Ok(())
                    })?;
                }
            }
            if idle && (self.surface.needs_repaint() || self.overlay.needs_repaint()) {
                step("worker hears of a repaint", &|world| {
                    let window = world.surface.deliver();
                    if world.overlay.deliver() || window {
                        world.work = true;
                        world.overlay_work = true;
                        world.awake = true;
                    }
                    Ok(())
                })?;
            }
            if idle && self.awake {
                step("worker lays out", &|world| {
                    world.awake = false;
                    let room = world.overlay.screen().map_or(0, |[x, ..]| x);
                    let place = world.open.map(|open| [open % 2, room, 1, 1]);
                    world.laid_out = Some(place);
                    let input: Vec<Place> = place.map(|[x, y, ..]| [x + world.takes_from(), y, 1, 1]).into_iter().collect();
                    world.compositor.refuses &= place.is_some() && place == world.overlay.wanted;
                    let request = world.overlay.place(place, &input);
                    world.apply(request)
                })?;
            }
            if let Some(place) = self.laid_out {
                step("worker begins", &|world| {
                    world.laid_out = None;
                    let mut content = false;
                    if world.work {
                        let Some(commit) = world.surface.begin(SIZE) else { return Ok(()) };
                        world.compositor.armed |= commit.frame.is_some();
                        content = true;
                    }
                    let mut overlay = None;
                    if world.overlay_work && let Some(commit) = world.overlay.begin() {
                        overlay = place;
                        check(!world.surface.hold(true), "unmapped by a hold")?;
                        let popup = world.compositor.popup.as_mut().ok_or("content for a popup that is gone")?;
                        if let Some(serial) = commit.ack {
                            let index = popup.configures.iter().position(|&(sent, _)| sent == serial).ok_or("invalid serial")?;
                            popup.acked = Some(popup.configures[index].1);
                            popup.configures.drain(..=index);
                        }
                        if commit.frame.is_some() {
                            check(!std::mem::replace(&mut popup.armed, true), "two callbacks for one commit")?;
                        }
                        popup.input = commit.input.or(popup.input.take());
                    }
                    // A skipped overlay counts as shown to the UI. Only a repaint brings it back.
                    world.overlay_work = false;
                    world.presenting = Some((content, overlay));
                    Ok(())
                })?;
            }
            if let Some((content, overlay)) = self.presenting {
                step("worker presents", &|world| {
                    if content {
                        world.work = false;
                        world.compositor.mapped = true;
                        check(!std::mem::replace(&mut world.compositor.queued, true), "a second frame of the window")?;
                        world.compositor.armed = false;
                        check(!world.surface.end(true) || overlay.is_none(), "unmapped before the overlay was presented")?;
                    }
                    if let Some(place) = overlay {
                        let input = Some(vec![[world.takes_from(), 0, 1, 1]]);
                        let popup = world.compositor.popup.as_mut().ok_or("content for a popup that is gone")?;
                        check(popup.acked == Some(Some(place)), "content at another place")?;
                        check(Some(place[1]) == world.compositor.told, "laid out for another screen")?;
                        check(popup.input == input, "input elsewhere")?;
                        check(!std::mem::replace(&mut popup.queued, true), "a second frame of the popup")?;
                        popup.armed = false;
                        popup.content = Some(place);
                    }
                    world.presented(content, overlay, true)
                })?;
                step("worker fails to present", &|world| {
                    if content {
                        check(!world.surface.end(false) || overlay.is_none(), "unmapped before the overlay was presented")?;
                    }
                    world.presented(content, overlay, false)
                })?;
            }
            Ok(out)
        }

        fn settled(&self) -> bool {
            let compositor = &self.compositor;
            if self.presenting.is_some() || !compositor.messages.is_empty() {
                return false;
            }
            if !self.shown {
                return !compositor.mapped && compositor.popup.is_none();
            }
            let overlay = match (self.open, &compositor.popup) {
                (None, popup) => popup.is_none(),
                (Some(_), None) => compositor.refuses,
                (Some(open), Some(popup)) => {
                    let right = popup.content.is_some_and(|[x, room, ..]| x == open % 2 && Some(room) == compositor.told)
                        && popup.input == Some(vec![[self.takes_from(), 0, 1, 1]]);
                    // Nobody can see it. The window still goes on.
                    let unseen = popup.queued && self.overlay.callback == Callback::Overdue;
                    !popup.dismissed && (right || unseen)
                }
            };
            compositor.mapped && !self.work && !self.overlay_work && !self.awake && overlay
        }
    }

    impl World {
        fn presented(&mut self, content: bool, overlay: Option<Place>, presented: bool) -> Result<(), String> {
            self.presenting = None;
            if overlay.is_some() {
                let request = self.overlay.end(presented);
                self.apply(request)?;
                self.surface.hold(false);
            }
            // Whichever ended last was told, and says so only once.
            if !self.surface.mapped() && self.compositor.mapped {
                return self.unmap();
            }
            if content && self.surface.mapped() {
                let request = self.overlay.parent_shown();
                self.apply(request)?;
            }
            Ok(())
        }
    }

    fn check_all(open: Option<i32>, budget: [u32; 5]) {
        let explored = explore(World::new(open, budget)).unwrap_or_else(|error| panic!("{error}"));
        assert!(explored.stuck.is_none(), "{:#?}", explored.stuck);
        assert!(explored.states > 1_000, "only {} states", explored.states);
        println!("{} states", explored.states);
    }

    // Overlays appear only where they belong, and never hold up their window.

    #[test]
    fn an_overlay_that_opens_again_is_ready_at_once() {
        let mut overlay = OverlayState::new();
        overlay.parent_shown();
        let place = [0, 10, 5, 5];
        let mut serial = 0;
        let mut open = |overlay: &mut OverlayState| {
            assert_eq!(overlay.place(Some(place), &[place]), Some(Request::Open));
            serial += 2;
            let Some(Request::Move { number, .. }) = overlay.configure(overlay.mapping(), serial, [-100, -100, 900, 700]) else {
                panic!("not asked for a place");
            };
            overlay.answer(number);
            assert_eq!(overlay.configure(overlay.mapping(), serial + 1, place), None);
            overlay.begin().is_some()
        };
        assert!(!open(&mut overlay), "the UI does not know the screen yet");
        assert_eq!(overlay.screen(), Some([-100, -100, 900, 700]));
        overlay.place(None, &[]);
        assert!(open(&mut overlay));
    }

    #[test]
    fn while_the_application_moves_and_closes_them() {
        check_all(None, [3, 0, 0, 0, 0]);
    }

    #[test]
    fn while_the_window_hides_and_returns() {
        check_all(Some(1), [1, 2, 0, 0, 0]);
    }

    #[test]
    fn while_the_user_moves_the_window() {
        check_all(None, [3, 0, 1, 0, 0]);
    }

    #[test]
    fn while_the_compositor_closes_them() {
        check_all(Some(1), [2, 0, 0, 1, 0]);
        check_all(Some(1), [0, 1, 0, 1, 1]);
    }
}
