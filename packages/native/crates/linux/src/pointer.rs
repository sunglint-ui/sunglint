//! Turns one `wl_pointer`'s events into window input, without Wayland types.
//!
//! What the UI may rely on, for every order of events the protocol allows:
//! - A window hears about the pointer only between its enter and its leave.
//! - Every press is followed by its release or by a cancel, and `buttons` is the set held down.
//! - A touchpad scroll that began also ends, and no distance is lost.

use sunglint_host_common::app_events::WindowId;

/// How far one wheel notch scrolls: three lines, as on Windows.
const NOTCH: f64 = 48.0;
/// `wl_pointer.axis_value120` counts notches in 120ths.
const NOTCH_UNITS: i32 = 120;
/// What libinput reports for a notch, for compositors that send no notch count.
const NOTCH_AXIS_VALUE: f64 = 15.0;

/// Bits of a DOM `buttons` value, by DOM button number.
const BUTTON_BITS: [u32; 5] = [1, 4, 2, 8, 16];

/// The DOM button for a Linux input event code.
fn dom_button(code: u32) -> Option<i8> {
    Some(match code {
        0x110 => 0,
        0x111 => 2,
        0x112 => 1,
        // Mice report their thumb buttons as side and extra, a few as back and forward.
        0x113 | 0x116 => 3,
        0x114 | 0x115 => 4,
        _ => return None,
    })
}

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub(crate) enum Source {
    Wheel,
    Finger,
    Continuous,
}

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub(crate) enum Phase {
    Began,
    Changed,
    Ended,
    Cancelled,
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub(crate) struct Scroll {
    /// Logical pixels, x then y.
    pub delta: [f64; 2],
    pub precise: bool,
    pub inverted: bool,
    pub phase: Option<Phase>,
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub(crate) enum Action {
    Move,
    Button { button: i8, pressed: bool },
    Scroll(Scroll),
    Leave,
    /// The pointer left with buttons held, so their release will never arrive.
    Cancel,
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub(crate) struct PointerInput {
    pub window: WindowId,
    pub position: [f64; 2],
    pub buttons: u32,
    pub action: Action,
}

/// The scroll events of one `wl_pointer.frame`. Arrays hold x, then y.
#[derive(Clone, Default)]
struct ScrollFrame {
    source: Option<Source>,
    value: [f64; 2],
    notches: [i32; 2],
    stopped: [bool; 2],
    inverted: bool,
}

#[derive(Clone, Default)]
pub(crate) struct Pointer {
    focus: Option<WindowId>,
    position: [f64; 2],
    buttons: u32,
    frame: ScrollFrame,
    /// Axes on which fingers are scrolling.
    scrolling: [bool; 2],
}

impl Pointer {
    pub fn focus(&self) -> Option<WindowId> {
        self.focus
    }

    pub fn pressed(&self) -> bool {
        self.buttons != 0
    }

    fn input(&self, action: Action) -> Option<PointerInput> {
        self.focus.map(|window| PointerInput { window, position: self.position, buttons: self.buttons, action })
    }

    pub fn enter(&mut self, window: WindowId, position: [f64; 2]) -> Option<PointerInput> {
        *self = Self { focus: Some(window), position, ..Self::default() };
        self.input(Action::Move)
    }

    pub fn leave(&mut self) -> [Option<PointerInput>; 2] {
        let scroll = self.scrolling.contains(&true).then_some(Action::Scroll(Scroll {
            delta: [0.0; 2], precise: true, inverted: false, phase: Some(Phase::Cancelled),
        }));
        let scroll = scroll.and_then(|action| self.input(action));
        let action = if self.buttons == 0 { Action::Leave } else { Action::Cancel };
        self.buttons = 0;
        let left = self.input(action);
        *self = Self::default();
        [scroll, left]
    }

    pub fn motion(&mut self, position: [f64; 2]) -> Option<PointerInput> {
        self.position = position;
        self.input(Action::Move)
    }

    pub fn button(&mut self, code: u32, pressed: bool) -> Option<PointerInput> {
        let button = dom_button(code)?;
        let bit = BUTTON_BITS[button as usize];
        // A button pressed before the pointer entered may still be released here.
        if (self.buttons & bit != 0) == pressed {
            return None;
        }
        self.buttons ^= bit;
        self.input(Action::Button { button, pressed })
    }

    pub fn axis(&mut self, axis: usize, value: f64) {
        self.frame.value[axis] += value;
    }

    pub fn axis_source(&mut self, source: Source) {
        self.frame.source = Some(source);
    }

    /// `units` are 120ths of a notch.
    pub fn axis_notches(&mut self, axis: usize, units: i32) {
        self.frame.notches[axis] += units;
    }

    pub fn axis_stop(&mut self, axis: usize) {
        self.frame.stopped[axis] = true;
    }

    pub fn axis_inverted(&mut self) {
        self.frame.inverted = true;
    }

    /// Ends a group of events that belong together.
    pub fn frame(&mut self) -> Option<PointerInput> {
        let ScrollFrame { source, value, notches, stopped, inverted } = std::mem::take(&mut self.frame);
        self.focus?;
        let notched = notches != [0, 0];
        let (delta, precise, phase) = if notched || source == Some(Source::Wheel) {
            let delta = [0, 1].map(|axis| {
                if notched {
                    f64::from(notches[axis]) / f64::from(NOTCH_UNITS) * NOTCH
                } else {
                    value[axis] / NOTCH_AXIS_VALUE * NOTCH
                }
            });
            (delta, notches.iter().any(|units| units % NOTCH_UNITS != 0), None)
        } else {
            let before = self.scrolling.contains(&true);
            if source == Some(Source::Finger) {
                for axis in [0, 1] {
                    self.scrolling[axis] |= value[axis] != 0.0;
                }
            }
            for axis in [0, 1] {
                self.scrolling[axis] &= !stopped[axis];
            }
            let phase = match (before, self.scrolling.contains(&true)) {
                (false, true) => Some(Phase::Began),
                (true, true) => Some(Phase::Changed),
                (true, false) => Some(Phase::Ended),
                (false, false) => None,
            };
            (value, true, phase)
        };
        let edge = matches!(phase, Some(Phase::Began | Phase::Ended));
        if delta == [0.0; 2] && !edge {
            return None;
        }
        self.input(Action::Scroll(Scroll { delta, precise, inverted, phase }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const LEFT: u32 = 0x110;
    const RIGHT: u32 = 0x111;

    #[derive(Clone, Copy, Debug)]
    enum Step {
        Enter(WindowId),
        Leave,
        Motion,
        Button(u32, bool),
        Finger(usize),
        Lift(usize),
        FingerAndLift(usize),
        Notch,
        Close,
    }

    /// What the UI believes after each event it received.
    #[derive(Clone, Default)]
    struct Witness {
        /// Only a window that heard a move, and no leave since, is under the pointer.
        hovered: Option<WindowId>,
        buttons: u32,
        scrolling: bool,
        distance: f64,
    }

    impl Witness {
        fn hear(&mut self, input: PointerInput) {
            if input.action == Action::Move && self.hovered.is_none() {
                self.hovered = Some(input.window);
            }
            assert_eq!(self.hovered, Some(input.window), "input for a window without the pointer");
            match input.action {
                Action::Move => {}
                Action::Button { button, pressed } => {
                    let bit = BUTTON_BITS[button as usize];
                    assert_eq!(self.buttons & bit == 0, pressed, "press and release do not alternate");
                    self.buttons ^= bit;
                }
                Action::Scroll(scroll) => {
                    match scroll.phase {
                        Some(Phase::Began) => assert!(!std::mem::replace(&mut self.scrolling, true)),
                        Some(Phase::Changed) => assert!(self.scrolling),
                        Some(Phase::Ended | Phase::Cancelled) => {
                            assert!(std::mem::replace(&mut self.scrolling, false));
                        }
                        None => {}
                    }
                    self.distance += scroll.delta[0] + scroll.delta[1];
                }
                Action::Leave => {
                    assert_eq!(self.buttons, 0, "a press was never answered");
                    assert!(!self.scrolling, "a scroll never ended");
                    self.hovered = None;
                }
                Action::Cancel => {
                    assert_ne!(self.buttons, 0, "nothing to cancel");
                    assert!(!self.scrolling, "a scroll never ended");
                    self.buttons = 0;
                    self.hovered = None;
                }
            }
            assert_eq!(input.buttons, self.buttons, "the reported buttons are not the ones held");
        }
    }

    /// `fingers` holds the axes that fingers scroll on, and `sent` the distance so far.
    fn walk(pointer: &Pointer, witness: &Witness, fingers: [bool; 2], sent: f64, depth: usize, visited: &mut usize) {
        *visited += 1;
        assert_eq!(pointer.focus, witness.hovered);
        assert_eq!(witness.scrolling, fingers.contains(&true), "a scroll lasts until the last axis stops");
        assert_eq!(sent, witness.distance, "scroll distance was lost");
        if depth == 0 {
            return;
        }
        let steps: &[Step] = if pointer.focus.is_none() {
            // A release or a stop may arrive after a grab ended elsewhere.
            &[Step::Enter(1), Step::Enter(2), Step::Button(LEFT, false), Step::Lift(0)]
        } else {
            &[
                Step::Leave, Step::Motion, Step::Close, Step::Notch,
                Step::Button(LEFT, true), Step::Button(LEFT, false), Step::Button(RIGHT, true), Step::Button(RIGHT, false),
                Step::Finger(0), Step::Finger(1), Step::Lift(0), Step::Lift(1), Step::FingerAndLift(1),
            ]
        };
        for &step in steps {
            let (mut pointer, mut witness, mut fingers, mut sent) = (pointer.clone(), witness.clone(), fingers, sent);
            let heard = match step {
                Step::Enter(window) => [pointer.enter(window, [1.0, 2.0]), None],
                Step::Leave => {
                    fingers = [false; 2];
                    pointer.leave()
                }
                Step::Motion => [pointer.motion([3.0, 4.0]), None],
                Step::Button(code, pressed) => [pointer.button(code, pressed), None],
                Step::Finger(axis) | Step::Lift(axis) | Step::FingerAndLift(axis) => {
                    pointer.axis_source(Source::Finger);
                    if !matches!(step, Step::Lift(_)) {
                        pointer.axis(axis, 5.0);
                        sent += 5.0;
                    }
                    if !matches!(step, Step::Finger(_)) {
                        pointer.axis_stop(axis);
                    }
                    fingers[axis] = matches!(step, Step::Finger(_));
                    [pointer.frame(), None]
                }
                Step::Notch => {
                    pointer.axis_source(Source::Wheel);
                    pointer.axis(1, 15.0);
                    pointer.axis_notches(1, 120);
                    sent += NOTCH;
                    [pointer.frame(), None]
                }
                Step::Close => {
                    pointer = Pointer::default();
                    fingers = [false; 2];
                    witness = Witness { distance: witness.distance, ..Witness::default() };
                    [None, None]
                }
            };
            heard.into_iter().flatten().for_each(|input| witness.hear(input));
            walk(&pointer, &witness, fingers, sent, depth - 1, visited);
        }
    }

    #[test]
    fn every_order_of_events_keeps_presses_and_scrolls_paired() {
        let mut visited = 0;
        walk(&Pointer::default(), &Witness::default(), [false; 2], 0.0, 6, &mut visited);
        assert!(visited > 100_000, "only {visited} sequences");
    }

    fn scrolled(steps: impl FnOnce(&mut Pointer)) -> Option<Scroll> {
        let mut pointer = Pointer::default();
        pointer.enter(1, [0.0, 0.0]);
        steps(&mut pointer);
        pointer.frame().map(|input| match input.action {
            Action::Scroll(scroll) => scroll,
            other => panic!("{other:?}"),
        })
    }

    #[test]
    fn a_notch_scrolls_three_lines_however_it_is_reported() {
        let notch = Some(Scroll { delta: [0.0, 48.0], precise: false, inverted: false, phase: None });
        let counted = |pointer: &mut Pointer| {
            pointer.axis_source(Source::Wheel);
            // Compositors may scale this by the user's scroll speed, so the count wins.
            pointer.axis(1, 22.5);
            pointer.axis_notches(1, 120);
        };
        assert_eq!(scrolled(counted), notch);
        let uncounted = |pointer: &mut Pointer| {
            pointer.axis_source(Source::Wheel);
            pointer.axis(1, 15.0);
        };
        assert_eq!(scrolled(uncounted), notch);
        let part = scrolled(|pointer| pointer.axis_notches(1, -30)).unwrap();
        assert_eq!((part.delta, part.precise), ([0.0, -12.0], true));
    }
}
