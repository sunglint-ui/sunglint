//! The parts of a window that its system draws elsewhere: caption buttons, the areas that move the
//! window, and the edges that resize it. Wayland leaves them to the client when it has no title bar.
//!
//! [`FramedPointer`] stands between `wl_pointer` and [`Pointer`]. Over those parts the pointer has
//! left the content, so the UI never sees half of a press. This module has no Wayland types.

use std::time::{Duration, Instant};

use sunglint_host_common::app_events::WindowId;

use crate::pointer::{Pointer, PointerInput};

pub(crate) const BUTTON_WIDTH: f64 = 46.0;
/// The default height of a `TitleBar`, so that the buttons fill it. An application can ask for taller ones.
pub(crate) const BAR_HEIGHT: f64 = 36.0;
const EDGE: f64 = 6.0;
const CORNER: f64 = 14.0;
/// Moving farther than this with the button down moves the window. Less may become a double click.
const DRAG_THRESHOLD: f64 = 4.0;
const DOUBLE_CLICK: Duration = Duration::from_millis(400);

const LEFT_BUTTON: u32 = 0x110;
const RIGHT_BUTTON: u32 = 0x111;

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub(crate) enum CaptionButton {
    Minimize,
    Maximize,
    Close,
}

/// Which way an edge resizes: -1, 0 or 1 on each axis.
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub(crate) struct Edge(pub i8, pub i8);

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug, Default)]
pub(crate) enum Area {
    #[default]
    Content,
    Move,
    Edge(Edge),
    Button(CaptionButton),
}

/// Where the parts of a window are. The default is a window whose system draws its frame.
pub(crate) struct Layout<'a> {
    pub size: [f64; 2],
    pub resizable: bool,
    /// The caption buttons from left to right, at the top right.
    pub buttons: &'a [CaptionButton],
    pub button_height: f64,
    pub moves: &'a dyn Fn([f64; 2]) -> bool,
}

impl Layout<'_> {
    pub fn area(&self, position: [f64; 2]) -> Area {
        let [x, y] = position;
        let [width, height] = self.size;
        if self.resizable {
            let near = |distance: f64| distance < EDGE;
            if near(x) || near(y) || near(width - x) || near(height - y) {
                // Close to a corner, either edge resizes both ways.
                let side = |start: f64, end: f64| if start < CORNER { -1 } else if end <= CORNER { 1 } else { 0 };
                return Area::Edge(Edge(side(x, width - x), side(y, height - y)));
            }
        }
        let slot = (x - (width - BUTTON_WIDTH * self.buttons.len() as f64)) / BUTTON_WIDTH;
        if (0.0..self.button_height).contains(&y) && slot >= 0.0
            && let Some(&button) = self.buttons.get(slot as usize)
        {
            return Area::Button(button);
        }
        if (self.moves)(position) { Area::Move } else { Area::Content }
    }
}

/// What the compositor is asked to do. Moving and resizing quote the press that began them.
#[derive(Clone, Copy, PartialEq, Debug)]
pub(crate) enum Command {
    Move { serial: u32 },
    Resize { serial: u32, edge: Edge },
    Menu { serial: u32, position: [f64; 2] },
    Press(CaptionButton),
    ToggleMaximized,
}

#[derive(Default)]
pub(crate) struct Heard {
    pub inputs: [Option<PointerInput>; 3],
    pub command: Option<Command>,
}

impl From<Option<PointerInput>> for Heard {
    fn from(input: Option<PointerInput>) -> Self {
        Self { inputs: [input, None, None], command: None }
    }
}

impl From<Command> for Heard {
    fn from(command: Command) -> Self {
        Self { command: Some(command), ..Self::default() }
    }
}

#[derive(Clone, Copy, PartialEq, Debug)]
struct Press {
    area: Area,
    position: [f64; 2],
    serial: u32,
}

#[derive(Clone, Default)]
pub(crate) struct FramedPointer {
    window: Option<WindowId>,
    position: [f64; 2],
    area: Area,
    press: Option<Press>,
    /// The end of the last click on an area that moves the window.
    click: Option<(Instant, [f64; 2])>,
    /// Hears about the pointer only over the content.
    pub content: Pointer,
}

impl FramedPointer {
    pub fn window(&self) -> Option<WindowId> {
        self.window
    }

    pub fn area(&self) -> Area {
        self.area
    }

    /// The caption button to highlight.
    pub fn hovered(&self) -> Option<CaptionButton> {
        match (self.area, self.press) {
            (Area::Button(button), None) => Some(button),
            (Area::Button(button), Some(press)) if press.area == self.area => Some(button),
            _ => None,
        }
    }

    pub fn enter(&mut self, window: WindowId, position: [f64; 2], layout: &Layout) -> Heard {
        *self = Self { window: Some(window), position, area: layout.area(position), click: self.click, ..Self::default() };
        if self.area == Area::Content { self.content.enter(window, position).into() } else { Heard::default() }
    }

    pub fn leave(&mut self) -> Heard {
        let heard = self.leave_content(None);
        *self = Self { click: self.click, ..Self::default() };
        heard
    }

    fn leave_content(&mut self, first: Option<PointerInput>) -> Heard {
        let [scroll, left] = self.content.leave();
        Heard { inputs: [first, scroll, left], command: None }
    }

    pub fn forget(&mut self, window: WindowId) {
        if self.window == Some(window) {
            *self = Self::default();
        }
    }

    pub fn motion(&mut self, position: [f64; 2], layout: &Layout) -> Heard {
        self.position = position;
        let Some(window) = self.window else { return Heard::default() };
        // A drag that began in the content stays there, wherever it goes.
        if self.content.pressed() {
            return self.content.motion(position).into();
        }
        self.area = layout.area(position);
        if let Some(press) = self.press {
            if press.area == Area::Move && distance(press.position, position) > DRAG_THRESHOLD {
                self.press = None;
                return Command::Move { serial: press.serial }.into();
            }
            return Heard::default();
        }
        match (self.area, self.content.focus()) {
            (Area::Content, None) => self.content.enter(window, position).into(),
            (Area::Content, Some(_)) => self.content.motion(position).into(),
            (_, Some(_)) => self.leave_content(None),
            (_, None) => Heard::default(),
        }
    }

    pub fn button(&mut self, code: u32, pressed: bool, serial: u32, now: Instant, layout: &Layout) -> Heard {
        if self.content.focus().is_some() {
            let input = self.content.button(code, pressed);
            // A drag out of the content just ended.
            self.area = if self.content.pressed() { Area::Content } else { layout.area(self.position) };
            return if self.area == Area::Content { input.into() } else { self.leave_content(input) };
        }
        if self.window.is_none() {
            return Heard::default();
        }
        if pressed {
            // The window may have changed under a pointer that did not move.
            self.area = layout.area(self.position);
            return match (code, self.area) {
                (LEFT_BUTTON, Area::Edge(edge)) => Command::Resize { serial, edge }.into(),
                (LEFT_BUTTON, Area::Move | Area::Button(_)) => {
                    self.press = Some(Press { area: self.area, position: self.position, serial });
                    Heard::default()
                }
                (RIGHT_BUTTON, Area::Move) => Command::Menu { serial, position: self.position }.into(),
                _ => Heard::default(),
            };
        }
        let press = self.press.take_if(|_| code == LEFT_BUTTON);
        let mut heard = match press.map(|press| press.area) {
            Some(Area::Button(button)) if self.area == Area::Button(button) => Command::Press(button).into(),
            Some(Area::Move) => {
                let again = self.click.take().is_some_and(|(at, position)| {
                    now.saturating_duration_since(at) <= DOUBLE_CLICK && distance(position, self.position) <= DRAG_THRESHOLD
                });
                if again {
                    Command::ToggleMaximized.into()
                } else {
                    self.click = Some((now, self.position));
                    Heard::default()
                }
            }
            _ => Heard::default(),
        };
        // A press that began on the frame may end over the content.
        if self.press.is_none() && self.area == Area::Content && let Some(window) = self.window {
            heard.inputs[0] = self.content.enter(window, self.position);
        }
        heard
    }
}

fn distance(from: [f64; 2], to: [f64; 2]) -> f64 {
    (from[0] - to[0]).hypot(from[1] - to[1])
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pointer::Action;

    const ALL: [CaptionButton; 3] = [CaptionButton::Minimize, CaptionButton::Maximize, CaptionButton::Close];
    const CONTENT: [f64; 2] = [200.0, 200.0];
    const BAR: [f64; 2] = [100.0, 18.0];
    const FAR: [f64; 2] = [140.0, 18.0];
    const CLOSE: [f64; 2] = [380.0, 18.0];
    const MAXIMIZE: [f64; 2] = [330.0, 18.0];
    const LEFT_EDGE: [f64; 2] = [1.0, 150.0];

    fn layout() -> Layout<'static> {
        Layout {
            size: [400.0, 300.0], resizable: true, buttons: &ALL, button_height: BAR_HEIGHT, moves: &|[_, y]| y < BAR_HEIGHT,
        }
    }

    #[test]
    fn every_point_has_one_area_and_edges_win() {
        let layout = layout();
        for (position, expected) in [
            (CONTENT, Area::Content), (BAR, Area::Move), (LEFT_EDGE, Area::Edge(Edge(-1, 0))),
            (CLOSE, Area::Button(CaptionButton::Close)), (MAXIMIZE, Area::Button(CaptionButton::Maximize)),
            ([264.0, 18.0], Area::Button(CaptionButton::Minimize)), ([261.0, 18.0], Area::Move),
            ([399.0, 1.0], Area::Edge(Edge(1, -1))), ([10.0, 299.0], Area::Edge(Edge(-1, 1))),
            ([399.0, 290.0], Area::Edge(Edge(1, 1))), ([200.0, 2.0], Area::Edge(Edge(0, -1))),
        ] {
            assert_eq!(layout.area(position), expected, "{position:?}");
        }
        let maximized = Layout { resizable: false, ..layout };
        assert_eq!(maximized.area([399.0, 0.0]), Area::Button(CaptionButton::Close), "the corner must reach the button");
        assert_eq!(maximized.area([0.0, 150.0]), Area::Content);
        let tall = Layout { button_height: 44.0, ..maximized };
        assert_eq!(tall.area([380.0, 43.0]), Area::Button(CaptionButton::Close), "all of a tall button must react");
        assert_eq!(tall.area([380.0, 44.0]), Area::Content);
        let system = Layout { size: [400.0, 300.0], resizable: false, buttons: &[], button_height: 0.0, moves: &|_| false };
        for position in [CONTENT, BAR, CLOSE, LEFT_EDGE] {
            assert_eq!(system.area(position), Area::Content);
        }
    }

    #[derive(Clone, Copy, Debug, PartialEq)]
    enum Step {
        Enter,
        Leave,
        Motion([f64; 2]),
        Button(u32, bool),
    }

    /// The user's mouse, and what the UI believes about it.
    #[derive(Clone, Default)]
    struct World {
        pointer: FramedPointer,
        over: Option<[f64; 2]>,
        held: Vec<u32>,
        hovering: bool,
        buttons: u32,
        /// Where the left button went down, until it is released.
        origin: Option<Area>,
        dragged: bool,
        serial: u32,
    }

    impl World {
        fn step(&mut self, step: Step, now: Instant) -> Option<()> {
            let layout = layout();
            let heard = match step {
                Step::Enter => {
                    self.over.is_none().then_some(())?;
                    self.over = Some(BAR);
                    self.pointer.enter(1, BAR, &layout)
                }
                Step::Leave => {
                    self.over.take()?;
                    self.held.clear();
                    self.origin = None;
                    self.pointer.leave()
                }
                Step::Motion(position) => {
                    self.over.replace(position)?;
                    self.pointer.motion(position, &layout)
                }
                Step::Button(code, pressed) => {
                    let position = self.over?;
                    (self.held.contains(&code) != pressed).then_some(())?;
                    if pressed { self.held.push(code) } else { self.held.retain(|held| *held != code) }
                    self.serial += 1;
                    if code == LEFT_BUTTON && pressed {
                        // While another button drags the content, this one belongs to it too.
                        self.origin = Some(if self.hovering { Area::Content } else { layout.area(position) });
                        self.dragged = false;
                    }
                    self.pointer.button(code, pressed, self.serial, now, &layout)
                }
            };
            for input in heard.inputs.into_iter().flatten() {
                assert!(input.action != Action::Cancel || step == Step::Leave, "a drag ended although its button is down");
                self.hear(input);
            }
            self.check(heard.command, step);
            if step == Step::Button(LEFT_BUTTON, false) {
                self.origin = None;
            }
            Some(())
        }

        fn hear(&mut self, input: PointerInput) {
            match input.action {
                Action::Move => self.hovering = true,
                Action::Button { pressed, .. } => {
                    assert!(self.hovering, "a button outside the content");
                    assert_ne!(input.buttons, self.buttons);
                    assert_eq!(input.buttons.count_ones() > self.buttons.count_ones(), pressed);
                }
                Action::Leave | Action::Cancel => {
                    assert!(std::mem::take(&mut self.hovering), "left twice");
                    assert_eq!(input.action == Action::Cancel, self.buttons != 0);
                }
                Action::Scroll(_) => unreachable!(),
            }
            self.buttons = input.buttons;
        }

        fn check(&mut self, command: Option<Command>, step: Step) {
            let area = self.over.map(|position| layout().area(position));
            // While something is pressed, the side where it began keeps the pointer.
            if self.held.is_empty() {
                assert_eq!(self.hovering, area == Some(Area::Content), "the UI is wrong about the pointer after {step:?}");
                assert_eq!(self.buttons, 0, "a press never ended");
            }
            match command {
                Some(Command::Press(button)) => {
                    assert_eq!((self.origin, area), (Some(Area::Button(button)), Some(Area::Button(button))));
                }
                Some(Command::Move { serial }) => {
                    assert_eq!(self.origin, Some(Area::Move));
                    assert!(serial <= self.serial && !std::mem::replace(&mut self.dragged, true), "moved twice");
                }
                Some(Command::Resize { edge, .. }) => assert_eq!(self.origin, Some(Area::Edge(edge))),
                Some(Command::ToggleMaximized) => assert_eq!((self.origin, self.dragged), (Some(Area::Move), false)),
                Some(Command::Menu { .. }) => assert_eq!(area, Some(Area::Move)),
                None => {}
            }
            if let Some(Area::Button(button)) = area && self.origin == area && step == Step::Button(LEFT_BUTTON, false) {
                assert_eq!(command, Some(Command::Press(button)), "a click was lost");
            }
            if let Some(button) = self.pointer.hovered() {
                assert_eq!(area, Some(Area::Button(button)));
                let pressed = self.origin.filter(|_| self.held.contains(&LEFT_BUTTON));
                assert!(!matches!(pressed, Some(Area::Button(pressed)) if pressed != button), "two buttons light up");
            }
        }
    }

    fn walk(world: &World, now: Instant, depth: usize, visited: &mut usize) {
        *visited += 1;
        if depth == 0 {
            return;
        }
        for step in [
            Step::Enter, Step::Leave, Step::Motion(CONTENT), Step::Motion(BAR), Step::Motion(FAR), Step::Motion(CLOSE),
            Step::Motion(MAXIMIZE), Step::Motion(LEFT_EDGE), Step::Button(LEFT_BUTTON, true), Step::Button(LEFT_BUTTON, false),
            Step::Button(RIGHT_BUTTON, true), Step::Button(RIGHT_BUTTON, false),
        ] {
            let mut next = world.clone();
            if next.step(step, now).is_some() {
                walk(&next, now, depth - 1, visited);
            }
        }
    }

    #[test]
    fn a_press_belongs_to_the_side_it_began_on() {
        let mut visited = 0;
        walk(&World::default(), Instant::now(), 8, &mut visited);
        assert!(visited > 100_000, "only {visited} sequences");
    }

    #[test]
    fn a_double_click_maximizes_and_a_slow_or_distant_one_does_not() {
        let start = Instant::now();
        let clicked = |delay: u64, position: [f64; 2]| {
            let layout = layout();
            let mut pointer = FramedPointer::default();
            pointer.enter(1, BAR, &layout);
            let mut last = None;
            for (time, position) in [(0, BAR), (delay, position)] {
                let now = start + Duration::from_millis(time);
                pointer.motion(position, &layout);
                assert_eq!(pointer.button(LEFT_BUTTON, true, 1, now, &layout).command, None);
                last = pointer.button(LEFT_BUTTON, false, 2, now, &layout).command;
            }
            last
        };
        assert_eq!(clicked(200, BAR), Some(Command::ToggleMaximized));
        assert_eq!(clicked(900, BAR), None);
        assert_eq!(clicked(200, FAR), None);
    }

    #[test]
    fn a_press_uses_the_layout_of_its_moment() {
        let mut pointer = FramedPointer::default();
        pointer.enter(1, LEFT_EDGE, &layout());
        let maximized = Layout { resizable: false, ..layout() };
        assert_eq!(pointer.button(LEFT_BUTTON, true, 1, Instant::now(), &maximized).command, None);
    }

    #[test]
    fn a_drag_moves_the_window_with_the_serial_of_its_press() {
        let layout = layout();
        let mut pointer = FramedPointer::default();
        pointer.enter(1, BAR, &layout);
        pointer.button(LEFT_BUTTON, true, 7, Instant::now(), &layout);
        assert_eq!(pointer.motion([BAR[0] + 2.0, BAR[1]], &layout).command, None);
        assert_eq!(pointer.motion(FAR, &layout).command, Some(Command::Move { serial: 7 }));
        assert_eq!(pointer.motion(BAR, &layout).command, None);
    }
}
