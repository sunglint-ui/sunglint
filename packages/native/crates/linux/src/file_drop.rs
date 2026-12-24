//! Follows files that another application drags over our windows, without Wayland types.
//!
//! Their names come through a pipe, and the other application may take its time. The user may have
//! dropped them, or gone on to another window, before we know them. For every order of events:
//! - A window hears `Over`, once or more, then exactly one `Leave` or `Drop`. No event is empty.
//! - Dropped files arrive even if their names came later.
//! - Each drag ends once, which is when its offer can go. Only a delivered drop counts as used.

use std::sync::Arc;

use sunglint_host_common::app_events::WindowId;

pub(crate) type Paths = Arc<[String]>;

#[derive(Clone, PartialEq, Debug)]
pub(crate) enum FileDrag {
    Over { position: [f64; 2], paths: Paths },
    Leave,
    Drop { position: [f64; 2], paths: Paths },
}

#[derive(Clone, PartialEq, Debug)]
pub(crate) enum Output {
    Send(WindowId, FileDrag),
    /// We are done with this drag, and took its files or not.
    End { drag: u32, used: bool },
}

#[derive(Clone)]
struct Drag {
    number: u32,
    window: WindowId,
    position: [f64; 2],
    /// None until the other application has named them.
    paths: Option<Paths>,
    dropped: bool,
}

#[derive(Clone, Default)]
pub(crate) struct FileDrops {
    drag: Option<Drag>,
    last: u32,
}

impl FileDrops {
    /// Returns the number under which to report the names, too.
    pub fn enter(&mut self, window: WindowId, position: [f64; 2]) -> (u32, Vec<Output>) {
        let ended = self.abandon();
        self.last += 1;
        self.drag = Some(Drag { number: self.last, window, position, paths: None, dropped: false });
        (self.last, ended)
    }

    pub fn motion(&mut self, position: [f64; 2]) -> Vec<Output> {
        match &mut self.drag {
            Some(drag) if !drag.dropped => {
                drag.position = position;
                self.over()
            }
            _ => Vec::new(),
        }
    }

    pub fn named(&mut self, number: u32, paths: Vec<String>) -> Vec<Output> {
        match &mut self.drag {
            Some(drag) if drag.number == number => {
                drag.paths = Some(paths.into());
                if drag.dropped { self.settle() } else { self.over() }
            }
            _ => Vec::new(),
        }
    }

    pub fn drop(&mut self) -> Vec<Output> {
        match &mut self.drag {
            Some(drag) => {
                drag.dropped = true;
                if drag.paths.is_some() { self.settle() } else { Vec::new() }
            }
            None => Vec::new(),
        }
    }

    /// Some compositors also send this after a drop.
    pub fn leave(&mut self) -> Vec<Output> {
        if self.drag.as_ref().is_some_and(|drag| drag.dropped) { Vec::new() } else { self.abandon() }
    }

    /// The window is gone or hidden.
    pub fn forget(&mut self, window: WindowId) -> Vec<Output> {
        if self.drag.as_ref().is_some_and(|drag| drag.window == window) { self.abandon() } else { Vec::new() }
    }

    fn over(&self) -> Vec<Output> {
        let Some(Drag { window, position, paths: Some(paths), .. }) = &self.drag else { return Vec::new() };
        if paths.is_empty() {
            return Vec::new();
        }
        vec![Output::Send(*window, FileDrag::Over { position: *position, paths: paths.clone() })]
    }

    fn abandon(&mut self) -> Vec<Output> {
        let Some(drag) = self.drag.take() else { return Vec::new() };
        let shown = !drag.dropped && drag.paths.is_some_and(|paths| !paths.is_empty());
        let end = Output::End { drag: drag.number, used: false };
        shown.then_some(Output::Send(drag.window, FileDrag::Leave)).into_iter().chain([end]).collect()
    }

    fn settle(&mut self) -> Vec<Output> {
        let Some(Drag { number, window, position, paths: Some(paths), .. }) = self.drag.take() else { return Vec::new() };
        let used = !paths.is_empty();
        let drop = used.then(|| Output::Send(window, FileDrag::Drop { position, paths }));
        drop.into_iter().chain([Output::End { drag: number, used }]).collect()
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use super::*;

    #[derive(Clone, Copy, Debug, PartialEq)]
    enum Step {
        Enter(WindowId),
        Motion,
        /// The names of the drag that many enters ago arrive.
        Names(u32, bool),
        Drop,
        Leave,
        Forget(WindowId),
    }

    /// What the compositor and a careful observer know.
    #[derive(Clone, Default)]
    struct Model {
        drops: FileDrops,
        /// The compositor is in the middle of a drag over one of our surfaces.
        dragging: bool,
        /// The window under it, unless that is gone.
        over: Option<WindowId>,
        /// Names still under way, by drag.
        pending: Vec<u32>,
        named: HashMap<u32, bool>,
        dropped: Option<(u32, WindowId)>,
        shown: HashMap<WindowId, bool>,
        ended: HashMap<u32, bool>,
        delivered: u32,
    }

    impl Model {
        fn step(&mut self, step: Step, trace: &[Step]) -> bool {
            let number = self.drops.last;
            let outputs = match step {
                Step::Enter(window) if !self.dragging => {
                    self.dragging = true;
                    self.over = Some(window);
                    let (number, outputs) = self.drops.enter(window, [1.0, 1.0]);
                    self.pending.push(number);
                    // The new drag is not the old one's business.
                    self.dropped = None;
                    outputs
                }
                Step::Motion if self.dragging => self.drops.motion([2.0, 2.0]),
                Step::Names(ago, files) if number > ago && self.pending.contains(&(number - ago)) => {
                    let number = number - ago;
                    self.pending.retain(|pending| *pending != number);
                    self.named.insert(number, files);
                    self.drops.named(number, if files { vec!["/a".into()] } else { Vec::new() })
                }
                Step::Drop if self.dragging => {
                    self.dragging = false;
                    self.dropped = self.over.take().map(|window| (number, window));
                    self.drops.drop()
                }
                // Also right after a drop.
                Step::Leave if self.dragging || trace.iter().rev().nth(1) == Some(&Step::Drop) => {
                    self.dragging = false;
                    self.over = None;
                    self.drops.leave()
                }
                Step::Forget(window) => {
                    if self.dropped.is_some_and(|(_, dropped)| dropped == window) {
                        self.dropped = None;
                    }
                    self.over = self.over.filter(|over| *over != window);
                    self.drops.forget(window)
                }
                _ => return false,
            };
            for output in outputs {
                match output {
                    Output::Send(window, FileDrag::Over { paths, .. }) => {
                        assert!(!paths.is_empty() && self.over == Some(window), "{trace:?}");
                        self.shown.insert(window, true);
                    }
                    Output::Send(window, FileDrag::Leave) => {
                        assert_eq!(self.shown.insert(window, false), Some(true), "{trace:?}");
                    }
                    Output::Send(window, FileDrag::Drop { paths, .. }) => {
                        assert!(!paths.is_empty(), "{trace:?}");
                        assert_eq!(self.dropped.map(|(_, window)| window), Some(window), "{trace:?}");
                        self.shown.insert(window, false);
                        self.delivered += 1;
                    }
                    Output::End { drag, used } => assert_eq!(self.ended.insert(drag, used), None, "{trace:?}"),
                }
            }
            // A window that hears nothing more is not left with files hovering over it.
            for (window, shown) in &self.shown {
                assert!(!shown || self.over == Some(*window), "{trace:?}");
            }
            // Every drag but the current one is over, and so is a dropped one with names.
            for number in 1..=self.drops.last {
                let waits = self.dropped.is_some_and(|(dropped, _)| dropped == number) && !self.named.contains_key(&number);
                let current = number == self.drops.last && self.over.is_some();
                assert!(self.ended.contains_key(&number) || waits || current, "{number} {trace:?}");
            }
            if let Some((number, _)) = self.dropped
                && let Some(files) = self.named.get(&number)
            {
                assert_eq!(self.ended.get(&number), Some(files), "{trace:?}");
            }
            assert_eq!(self.ended.values().filter(|used| **used).count() as u32, self.delivered, "{trace:?}");
            true
        }
    }

    #[test]
    fn every_order_of_events_ends_each_drag_once() {
        use Step::*;
        fn walk(model: &Model, trace: &mut Vec<Step>, count: &mut u32) {
            for step in [
                Enter(1), Enter(2), Motion, Names(0, true), Names(0, false), Names(1, true), Drop, Leave, Forget(1),
            ] {
                let mut next = model.clone();
                trace.push(step);
                if next.step(step, trace) {
                    *count += 1;
                    if trace.len() < 8 {
                        walk(&next, trace, count);
                    }
                }
                trace.pop();
            }
        }
        let mut count = 0;
        walk(&Model::default(), &mut Vec::new(), &mut count);
        assert!(count > 10_000, "{count}");
    }
}
