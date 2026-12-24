//! Decides who may commit a window's `wl_surface`, and with which state.
//!
//! Two threads share the surface. The UI worker commits through Vulkan's present; the main thread
//! commits only while the surface has no content: to ask for the first configure, or to unmap.
//! Each mapping gets a new `xdg_surface`, so nothing said about an earlier one still applies.
//! This module has no Wayland types, so the tests below can walk every interleaving.
//!
//! ```text
//!        show            configure          present
//! Bare ───────▶ Configuring ───────▶ Configured ───────▶ Mapped
//!  ▲                                                       │ hide
//!  └───────────────────────────────────────────────────────┘
//! ```

/// `wp_fractional_scale_v1` counts scale in 120ths.
pub(crate) const SCALE_ONE: u32 = 120;

/// The geometry one configure asks for.
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub(crate) struct View {
    /// Logical size.
    pub size: [u32; 2],
    /// In 120ths.
    pub scale: u32,
    serial: u32,
}

impl View {
    /// Physical pixels per logical pixel, for the presenter.
    pub fn factor(self) -> f64 {
        let factor = f64::from(self.scale) / f64::from(SCALE_ONE);
        // The protocol rounds halves up. A factor with no exact binary form may lie just below its
        // true value and round 1006.5 down, so take the next number above.
        if self.scale % 15 == 0 { factor } else { factor.next_up() }
    }

    /// Buffer size in pixels. Must match how the presenter rounds `size * scale`.
    pub fn extent(self) -> [u32; 2] {
        self.size.map(|length| ((f64::from(length) * self.factor() + 0.5).floor() as u32).max(1))
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
enum Role {
    Bare,
    Configuring,
    Configured,
    Mapped,
}

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
enum Callback {
    Idle,
    /// Requested, but the commit that activates it has not happened.
    Armed,
    /// Committed. The compositor answers when it wants another frame.
    Waiting,
}

/// What to send before the content commit.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) struct Commit {
    pub ack: Option<u32>,
    pub size: Option<[u32; 2]>,
    /// Request a frame callback tagged with this mapping.
    pub frame: Option<u32>,
}

#[derive(Clone, PartialEq, Eq, Hash, Debug)]
pub(crate) struct SurfaceState {
    role: Role,
    wanted: bool,
    closed: bool,
    presenting: bool,
    /// The worker is presenting an overlay, whose popup must go before the window does.
    held: bool,
    callback: Callback,
    /// Counts mappings, so events about an earlier one are ignored.
    mapping: u32,
    throttled: bool,
    suspended: bool,
    latest: View,
    /// The geometry the worker is rendering.
    delivered: Option<View>,
    acked: Option<u32>,
    committed_size: Option<[u32; 2]>,
    /// Size to return to when the compositor leaves the choice to us.
    floating: [u32; 2],
    /// Height of the title bar we draw, which is part of every size here.
    title_bar: u32,
    repaint: bool,
    /// The worker had something to show while a frame was outstanding.
    missed: bool,
}

impl SurfaceState {
    pub fn new(size: [u32; 2]) -> Self {
        Self {
            role: Role::Bare,
            wanted: false,
            closed: false,
            presenting: false,
            held: false,
            callback: Callback::Idle,
            mapping: 0,
            throttled: false,
            suspended: false,
            latest: View { size, scale: SCALE_ONE, serial: 0 },
            delivered: None,
            acked: None,
            committed_size: None,
            floating: size,
            title_bar: 0,
            repaint: false,
            missed: false,
        }
    }

    pub fn view(&self) -> View {
        self.latest
    }

    pub fn visible(&self) -> bool {
        self.wanted
            && !self.closed
            && match self.role {
                Role::Configured => true,
                Role::Mapped => !self.suspended && !self.throttled,
                Role::Bare | Role::Configuring => false,
            }
    }

    /// A frame started now could be committed.
    pub fn ready(&self) -> bool {
        self.visible() && !self.waiting()
    }

    pub fn waiting(&self) -> bool {
        self.callback == Callback::Waiting
    }

    pub fn needs_repaint(&self) -> bool {
        self.repaint
    }

    // Main thread.

    /// Returns true when the caller must create the window's role and commit without a buffer.
    pub fn show(&mut self) -> bool {
        self.wanted = true;
        match self.role {
            Role::Configured | Role::Mapped => self.repaint = true,
            Role::Bare if !self.closed => {
                self.role = Role::Configuring;
                return true;
            }
            Role::Bare | Role::Configuring => {}
        }
        false
    }

    /// Returns true when the caller must remove the content and the role. While the worker is presenting,
    /// `end` or `hold` returns that duty instead.
    pub fn hide(&mut self) -> bool {
        self.wanted = false;
        self.unmap()
    }

    fn unmap(&mut self) -> bool {
        if self.role != Role::Mapped || self.wanted || self.presenting || self.held || self.closed {
            return false;
        }
        self.role = Role::Bare;
        self.callback = Callback::Idle;
        self.mapping += 1;
        self.throttled = false;
        self.suspended = false;
        self.delivered = None;
        self.committed_size = None;
        self.missed = false;
        true
    }

    pub fn mapping(&self) -> u32 {
        self.mapping
    }

    /// Applies from the next configure. The application asked for a size without a title bar.
    pub fn set_title_bar(&mut self, height: u32) {
        let previous = std::mem::replace(&mut self.title_bar, height);
        self.floating[1] = self.floating[1].saturating_sub(previous) + height;
    }

    /// `size` is None where the compositor lets the window choose. `managed` marks a size imposed
    /// by a maximized, fullscreen or tiled state, which must not replace the floating size.
    pub fn configure(&mut self, mapping: u32, serial: u32, size: [Option<u32>; 2], managed: bool, suspended: bool) {
        if mapping != self.mapping {
            return;
        }
        if self.role == Role::Configuring {
            self.role = Role::Configured;
        }
        let size = [0, 1].map(|axis| size[axis].unwrap_or(self.floating[axis]).max(1));
        if !managed {
            self.floating = size;
        }
        self.suspended = suspended;
        self.latest = View { size, serial, ..self.latest };
        // Even an unchanged size needs a commit: the compositor may be waiting for the ack.
        self.repaint = true;
    }

    pub fn set_scale(&mut self, scale: u32) {
        let scale = scale.max(1);
        if self.latest.scale != scale {
            self.latest.scale = scale;
            self.repaint = true;
        }
    }

    pub fn frame_done(&mut self, mapping: u32) {
        if mapping != self.mapping {
            return;
        }
        self.callback = Callback::Idle;
        self.throttled = false;
        self.repaint |= std::mem::take(&mut self.missed);
    }

    /// The compositor has not asked for a frame for a long time, so nobody sees the window.
    pub fn throttle(&mut self) {
        if self.waiting() {
            self.throttled = true;
        }
    }

    pub fn close(&mut self) {
        self.closed = true;
    }

    // UI worker.

    /// Hands the latest geometry to the worker. Returns whether it must present again.
    pub fn deliver(&mut self) -> bool {
        if matches!(self.role, Role::Configured | Role::Mapped) {
            self.delivered = Some(self.latest);
        }
        std::mem::take(&mut self.repaint)
    }

    /// Like `deliver`, for a frame that is about to run. A changed geometry makes the worker present
    /// by itself. Otherwise the repaint stays owed.
    pub fn deliver_changed(&mut self) {
        if self.delivered.is_none_or(|view| (view.size, view.scale) != (self.latest.size, self.latest.scale)) {
            self.deliver();
        }
    }

    /// Asks to commit content of `extent` pixels. Must come before acquiring a swapchain image,
    /// because an acquired image cannot be given back. After Some, the worker owns the surface's
    /// pending state until `end`.
    pub fn begin(&mut self, extent: [u32; 2]) -> Option<Commit> {
        if self.closed || self.presenting || !self.wanted {
            return None;
        }
        let view = self.delivered.filter(|view| view.extent() == extent)?;
        if self.waiting() {
            // A second queued frame could block the worker for as long as the window is hidden.
            self.missed = true;
            return None;
        }
        self.presenting = true;
        let commit = Commit {
            ack: (self.acked != Some(view.serial)).then_some(view.serial),
            size: (self.committed_size != Some(view.size)).then_some(view.size),
            frame: (self.callback == Callback::Idle).then_some(self.mapping),
        };
        self.acked = Some(view.serial);
        self.committed_size = Some(view.size);
        self.callback = Callback::Armed;
        Some(commit)
    }

    /// Returns true when the caller must remove the content and the role.
    pub fn end(&mut self, presented: bool) -> bool {
        self.presenting = false;
        if presented {
            self.role = Role::Mapped;
            self.callback = Callback::Waiting;
        } else {
            self.repaint = true;
        }
        self.unmap()
    }

    /// The worker starts or stops presenting an overlay. Returns true when the caller must remove the content and the role.
    pub fn hold(&mut self, held: bool) -> bool {
        self.held = held;
        self.unmap()
    }

    /// Whether the content is on the screen, which an overlay needs.
    pub fn mapped(&self) -> bool {
        self.role == Role::Mapped
    }
}

#[cfg(test)]
mod tests {
    use std::collections::VecDeque;

    use super::*;
    use crate::explore::{Model, explore};

    const SIZES: [[u32; 2]; 2] = [[8, 6], [5, 4]];
    /// Configures the compositor sends beyond the ones the protocol requires.
    const EXTRA_CONFIGURES: u32 = 2;
    const TOGGLES: u32 = 3;

    #[derive(Clone, PartialEq, Eq, Hash, Debug)]
    enum Request {
        Ack(u32),
        Size([u32; 2]),
        Frame(u32),
        Commit,
        Content([u32; 2]),
        Unmap,
    }

    #[derive(Clone, PartialEq, Eq, Hash, Debug)]
    enum Message {
        Configure { mapping: u32, serial: u32, size: [u32; 2] },
        Done(u32),
    }

    /// A compositor that enforces xdg-shell, reached through ordered queues in both directions.
    #[derive(Clone, PartialEq, Eq, Hash, Debug, Default)]
    struct Compositor {
        requests: VecDeque<Request>,
        messages: VecDeque<Message>,
        serial: u32,
        extra: u32,
        mapping: u32,
        initial: bool,
        mapped: bool,
        configures: Vec<(u32, [u32; 2])>,
        acked: Option<[u32; 2]>,
        size: Option<[u32; 2]>,
        armed: Option<u32>,
        frame: Option<u32>,
        /// Callbacks that outlived their mapping. They can still fire at any time.
        late: Vec<u32>,
    }

    impl Compositor {
        fn configure(&mut self, size: [u32; 2]) {
            self.serial += 1;
            self.configures.push((self.serial, size));
            self.messages.push_back(Message::Configure { mapping: self.mapping, serial: self.serial, size });
        }

        fn process(&mut self, request: Request) -> Result<(), String> {
            match request {
                Request::Ack(serial) => {
                    let index = self.configures.iter().position(|&(sent, _)| sent == serial)
                        .ok_or(format!("invalid_serial {serial}"))?;
                    self.acked = Some(self.configures[index].1);
                    self.configures.drain(..=index);
                }
                Request::Size(size) => self.size = Some(size),
                Request::Frame(mapping) => {
                    if self.armed.replace(mapping).is_some() {
                        return Err("two callbacks for one commit".into());
                    }
                }
                Request::Commit => {
                    if self.initial {
                        return Err("second commit without content".into());
                    }
                    self.initial = true;
                    self.configure(SIZES[0]);
                }
                Request::Content(extent) => {
                    let acked = self.acked.ok_or("unconfigured_buffer")?;
                    if self.size != Some(acked) {
                        return Err(format!("acked {acked:?} but committed size {:?}", self.size));
                    }
                    let expected = View { size: acked, scale: SCALE_ONE, serial: 0 }.extent();
                    if extent != expected {
                        return Err(format!("{extent:?} pixels for {expected:?}"));
                    }
                    if self.frame.is_some() {
                        return Err("a second frame was queued behind an unshown one".into());
                    }
                    self.mapped = true;
                    self.frame = self.armed.take();
                }
                Request::Unmap => {
                    if !self.mapped {
                        return Err("unmapped a surface without content".into());
                    }
                    *self = Self {
                        requests: std::mem::take(&mut self.requests),
                        messages: std::mem::take(&mut self.messages),
                        serial: self.serial,
                        extra: self.extra,
                        mapping: self.mapping + 1,
                        // The unmapping commit activates a callback that was still armed.
                        late: self.late.iter().copied().chain(self.frame).chain(self.armed).collect(),
                        ..Self::default()
                    };
                }
            }
            Ok(())
        }
    }

    #[derive(Clone, PartialEq, Eq, Hash, Debug)]
    struct World {
        surface: SurfaceState,
        compositor: Compositor,
        toggles: u32,
        /// Content the application has not shown yet.
        work: bool,
        /// The worker has a reason to run.
        awake: bool,
        /// Extent of the commit between `begin` and `end`.
        presenting: Option<[u32; 2]>,
    }

    impl World {
        fn new() -> Self {
            let mut world = Self {
                surface: SurfaceState::new(SIZES[1]),
                compositor: Compositor::default(),
                toggles: TOGGLES,
                work: true,
                awake: false,
                presenting: None,
            };
            if world.surface.show() {
                world.compositor.requests.push_back(Request::Commit);
            }
            world
        }

        fn unmap(&mut self) {
            self.compositor.requests.push_back(Request::Unmap);
        }

    }

    impl Model for World {
        const OPTIONAL: &'static [&'static str] = &[
            "compositor resizes", "main toggles", "main closes", "application changes", "worker fails to present",
        ];

        fn next(&self) -> Result<Vec<(&'static str, World)>, String> {
            let mut out = Vec::new();
            let mut step = |name, change: &dyn Fn(&mut World) -> Result<(), String>| self.step(&mut out, name, change);
            if !self.compositor.requests.is_empty() {
                step("compositor reads", &|world| {
                    let request = world.compositor.requests.pop_front().unwrap();
                    world.compositor.process(request)
                })?;
            }
            if self.compositor.mapped && self.compositor.extra < EXTRA_CONFIGURES {
                for size in SIZES {
                    step("compositor resizes", &|world| {
                        world.compositor.extra += 1;
                        world.compositor.configure(size);
                        Ok(())
                    })?;
                }
            }
            if self.compositor.frame.is_some() {
                step("compositor shows the frame", &|world| {
                    let mapping = world.compositor.frame.take().unwrap();
                    world.compositor.messages.push_back(Message::Done(mapping));
                    Ok(())
                })?;
            }
            if !self.compositor.late.is_empty() {
                step("compositor answers late", &|world| {
                    let mapping = world.compositor.late.remove(0);
                    world.compositor.messages.push_back(Message::Done(mapping));
                    Ok(())
                })?;
            }
            if !self.compositor.messages.is_empty() {
                step("main reads", &|world| {
                    match world.compositor.messages.pop_front().unwrap() {
                        Message::Configure { mapping, serial, size } => {
                            world.surface.configure(mapping, serial, size.map(Some), false, false);
                        }
                        Message::Done(mapping) => world.surface.frame_done(mapping),
                    }
                    Ok(())
                })?;
            }
            if self.surface.waiting() && !self.surface.throttled {
                step("main throttles", &|world| {
                    world.surface.throttle();
                    Ok(())
                })?;
            }
            if self.toggles > 0 && !self.surface.closed {
                step("main toggles", &|world| {
                    world.toggles -= 1;
                    if world.surface.wanted {
                        if world.surface.hide() {
                            world.unmap();
                        }
                    } else if world.surface.show() {
                        world.compositor.requests.push_back(Request::Commit);
                    }
                    Ok(())
                })?;
                step("main closes", &|world| {
                    world.surface.close();
                    Ok(())
                })?;
            }
            if self.surface.needs_repaint() && self.presenting.is_none() {
                step("worker reads the geometry", &|world| {
                    if world.surface.deliver() {
                        world.work = true;
                        world.awake = true;
                    }
                    Ok(())
                })?;
            }
            if self.surface.needs_repaint() && self.presenting.is_none() {
                step("worker starts a frame", &|world| {
                    let owed = world.surface.repaint;
                    world.surface.deliver_changed();
                    if owed && !world.surface.repaint {
                        world.work = true;
                        world.awake = true;
                    }
                    Ok(())
                })?;
            }
            if !self.work && self.presenting.is_none() {
                step("application changes", &|world| {
                    world.work = true;
                    world.awake = true;
                    Ok(())
                })?;
            }
            if self.awake && self.presenting.is_none() {
                step("worker begins", &|world| {
                    world.awake = false;
                    let Some(view) = world.surface.delivered else { return Ok(()) };
                    let extent = view.extent();
                    if let Some(commit) = world.surface.begin(extent) {
                        if world.surface.closed {
                            return Err("content after closing".into());
                        }
                        let requests = &mut world.compositor.requests;
                        requests.extend(commit.ack.map(Request::Ack));
                        requests.extend(commit.size.map(Request::Size));
                        requests.extend(commit.frame.map(Request::Frame));
                        world.presenting = Some(extent);
                    }
                    Ok(())
                })?;
            }
            if let Some(extent) = self.presenting {
                step("worker presents", &|world| {
                    world.presenting = None;
                    world.work = false;
                    world.compositor.requests.push_back(Request::Content(extent));
                    if world.surface.end(true) {
                        world.unmap();
                    }
                    Ok(())
                })?;
                step("worker fails to present", &|world| {
                    world.presenting = None;
                    if world.surface.end(false) {
                        world.unmap();
                    }
                    Ok(())
                })?;
            }
            Ok(out)
        }

        fn settled(&self) -> bool {
            let compositor = &self.compositor;
            if self.surface.closed {
                return true;
            }
            if !self.surface.wanted {
                return !compositor.mapped && compositor.requests.is_empty();
            }
            !self.work
                && compositor.mapped
                && compositor.configures.is_empty()
                && compositor.requests.is_empty()
                && compositor.messages.is_empty()
        }
    }

    #[test]
    fn every_interleaving_obeys_the_protocol_and_settles_by_itself() {
        let explored = explore(World::new()).unwrap_or_else(|error| panic!("{error}"));
        assert!(explored.stuck.is_none(), "{:#?}", explored.stuck);
        assert!(explored.states > 10_000, "only {} states", explored.states);
    }

    #[test]
    fn pixels_match_the_protocol_rounding() {
        for scale in SCALE_ONE..=4 * SCALE_ONE {
            for length in 1..=2048 {
                let [pixels, _] = View { size: [length, 1], scale, serial: 0 }.extent();
                assert_eq!(pixels, (length * scale + SCALE_ONE / 2) / SCALE_ONE, "{length} at {scale}/120");
            }
        }
    }

    fn mapped() -> SurfaceState {
        let mut surface = SurfaceState::new([800, 600]);
        assert!(surface.show());
        surface.configure(0, 1, [None, None], false, false);
        surface.deliver();
        assert_eq!(
            surface.begin([800, 600]),
            Some(Commit { ack: Some(1), size: Some([800, 600]), frame: Some(0) }),
        );
        assert!(!surface.end(true));
        surface
    }

    #[test]
    fn leaving_a_managed_size_restores_the_floating_one() {
        let mut surface = mapped();
        surface.configure(0, 2, [Some(1920), Some(1080)], true, false);
        assert_eq!(surface.view().size, [1920, 1080]);
        surface.configure(0, 3, [None, None], false, false);
        assert_eq!(surface.view().size, [800, 600]);
    }

    #[test]
    fn a_title_bar_adds_to_the_size_the_application_chose_and_to_no_other() {
        let mut surface = SurfaceState::new([800, 600]);
        surface.show();
        for (serial, bar, size, expected) in [
            (1, 36, None, 636), (2, 36, None, 636), (3, 36, Some(500), 500), (4, 0, None, 464), (5, 36, None, 500),
        ] {
            surface.set_title_bar(bar);
            surface.configure(0, serial, [None, size], false, false);
            assert_eq!(surface.view().size, [800, expected], "configure {serial}");
        }
    }

    #[test]
    fn a_scale_change_keeps_the_logical_size() {
        let mut surface = mapped();
        surface.frame_done(0);
        surface.set_scale(150);
        // The worker still renders the old geometry, and that frame stays valid.
        assert!(surface.begin([1000, 750]).is_none());
        assert_eq!(surface.begin([800, 600]), Some(Commit { ack: None, size: None, frame: Some(0) }));
        surface.end(true);
        surface.frame_done(0);
        assert!(surface.deliver());
        assert_eq!(surface.begin([1000, 750]), Some(Commit { ack: None, size: None, frame: Some(0) }));
    }

    #[test]
    fn a_window_nobody_sees_turns_invisible_until_the_compositor_asks_again() {
        let mut surface = mapped();
        assert!(surface.visible() && !surface.ready());
        surface.throttle();
        assert!(!surface.visible());
        assert!(surface.begin([800, 600]).is_none());
        surface.frame_done(0);
        assert!(surface.ready() && surface.needs_repaint());
    }
}
