//! Merges pointer motion and scrolling that the UI worker has not read yet.
//!
//! Compositors forward every report of a 1000 Hz mouse. The queue to the worker holds at most one
//! motion or scroll event between two other events, and later reports join it. An idle worker
//! still hears each report at once.

use std::sync::{Arc, Mutex, PoisonError};

use sunglint_host_common::app_events::{PointerState, WindowId};
use sunglint_host_common::input_coalesce::{push_bounded_pointer_sample, push_bounded_wheel_sample};

use crate::pointer::{Phase, Scroll};

#[derive(Clone, PartialEq, Debug)]
pub(crate) enum Stream {
    Move {
        position: [f64; 2],
        timestamp: f64,
        state: PointerState,
        /// Positions passed with a button held, as x, y and timestamp.
        earlier: Vec<[f64; 3]>,
    },
    Scroll {
        /// Each holds x, y, delta x, delta y and timestamp.
        samples: Vec<[f64; 5]>,
        precise: bool,
        inverted: bool,
        phase: Option<Phase>,
        state: PointerState,
    },
}

impl Stream {
    pub fn motion(position: [f64; 2], timestamp: f64, state: PointerState) -> Self {
        Self::Move { position, timestamp, state, earlier: Vec::new() }
    }

    pub fn scroll([x, y]: [f64; 2], timestamp: f64, state: PointerState, scroll: Scroll) -> Self {
        let Scroll { delta: [delta_x, delta_y], precise, inverted, phase } = scroll;
        Self::Scroll { samples: vec![[x, y, delta_x, delta_y, timestamp]], precise, inverted, phase, state }
    }

    /// Returns `next` when it cannot join this one.
    fn join(&mut self, next: Self) -> Option<Self> {
        match (self, next) {
            (
                Self::Move { position, timestamp, state, earlier },
                Self::Move { position: next, timestamp: at, state: same, .. },
            ) if *state == same => {
                if state.buttons != 0 {
                    push_bounded_pointer_sample(earlier, [position[0], position[1], *timestamp]);
                }
                *position = next;
                *timestamp = at;
                None
            }
            (
                Self::Scroll { samples, precise, inverted, phase, state },
                Self::Scroll { samples: next, precise: p, inverted: i, phase: f, state: s },
            ) if (*precise, *inverted, *phase, *state) == (p, i, f, s) => {
                for sample in next {
                    push_bounded_wheel_sample(samples, sample);
                }
                None
            }
            (_, next) => Some(next),
        }
    }
}

/// Empty once the worker has read it.
#[derive(Clone)]
pub(crate) struct Queued(Arc<Mutex<Option<Stream>>>);

impl Queued {
    pub fn take(&self) -> Option<Stream> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner).take()
    }
}

/// The last queued event, while nothing else was queued after it.
#[derive(Default)]
pub(crate) struct Merger(Option<(WindowId, Queued)>);

impl Merger {
    /// Returns an event to queue, unless one already in the queue carries this input.
    pub fn push(&mut self, window: WindowId, mut next: Stream) -> Option<Queued> {
        if let Some((_, queued)) = self.0.as_ref().filter(|(id, _)| *id == window)
            && let Some(unread) = &mut *queued.0.lock().unwrap_or_else(PoisonError::into_inner)
        {
            next = unread.join(next)?;
        }
        let queued = Queued(Arc::new(Mutex::new(Some(next))));
        self.0 = Some((window, queued.clone()));
        Some(queued)
    }

    /// Call before queueing anything else, so that later input stays behind it.
    pub fn seal(&mut self) {
        self.0 = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const IDLE: PointerState = PointerState { buttons: 0, shift: false, ctrl: false, alt: false, meta: false };
    const PRESSED: PointerState = PointerState { buttons: 1, ..IDLE };

    enum Entry {
        Stream(Queued),
        Other(usize),
    }

    /// Runs a sequence of steps, then lets the worker read the rest.
    fn run(steps: &[usize]) {
        let mut merger = Merger::default();
        let (mut queue, mut read) = (std::collections::VecDeque::new(), 0);
        // By time: what the worker saw, and what it should have seen by the next boundary.
        let (mut moved, mut last_move, mut scrolled, mut expected_scroll) = (0.0, 0.0, 0.0, 0.0);
        let mut boundaries = Vec::new();
        let pushed: Vec<(f64, PointerState)> = steps.iter().enumerate()
            .filter(|(_, step)| **step < 2)
            .map(|(time, step)| (time as f64 + 1.0, if *step == 0 { IDLE } else { PRESSED }))
            .collect();
        let mut deliver = |entry: Entry, moved: &mut f64, scrolled: &mut f64, boundaries: &Vec<(f64, f64)>| match entry {
            Entry::Other(index) => {
                assert_eq!(index, read, "events changed their order");
                read += 1;
                assert_eq!((*moved, *scrolled), boundaries[index], "input crossed a boundary");
            }
            Entry::Stream(queued) => match queued.take().expect("read twice") {
                Stream::Move { position, timestamp, state, earlier } => {
                    assert_eq!(position[0], timestamp);
                    let path: Vec<f64> = earlier.iter().map(|sample| sample[2]).chain([timestamp]).collect();
                    let carried = pushed.iter().filter(|(time, _)| *moved < *time && *time <= timestamp);
                    assert!(carried.clone().all(|(_, held)| *held == state), "motion changed its buttons");
                    if state == PRESSED {
                        assert!(carried.map(|(time, _)| *time).eq(path), "a drag lost part of its path");
                    } else {
                        assert_eq!(path, [timestamp]);
                    }
                    *moved = timestamp;
                }
                Stream::Scroll { samples, .. } => *scrolled += samples.iter().map(|sample| sample[3]).sum::<f64>(),
            },
        };
        for (time, step) in steps.iter().enumerate() {
            let time = time as f64 + 1.0;
            match step {
                0 | 1 => {
                    let state = if *step == 0 { IDLE } else { PRESSED };
                    last_move = time;
                    queue.extend(merger.push(1, Stream::motion([time, 0.0], time, state)).map(Entry::Stream));
                }
                2 | 3 => {
                    let phase = if *step == 2 { None } else { Some(Phase::Began) };
                    let scroll = Scroll { delta: [0.0, time], precise: true, inverted: false, phase };
                    expected_scroll += time;
                    queue.extend(merger.push(1, Stream::scroll([0.0; 2], time, IDLE, scroll)).map(Entry::Stream));
                }
                4 => {
                    merger.seal();
                    queue.push_back(Entry::Other(boundaries.len()));
                    boundaries.push((last_move, expected_scroll));
                }
                _ => {
                    if let Some(entry) = queue.pop_front() {
                        deliver(entry, &mut moved, &mut scrolled, &boundaries);
                    }
                }
            }
        }
        for entry in queue {
            deliver(entry, &mut moved, &mut scrolled, &boundaries);
        }
        assert_eq!((moved, scrolled), (last_move, expected_scroll), "input was lost");
    }

    #[test]
    fn merging_keeps_the_order_the_last_position_and_the_whole_distance() {
        const LENGTH: u32 = 7;
        for sequence in 0..6usize.pow(LENGTH) {
            let steps: Vec<usize> = (0..LENGTH).map(|digit| sequence / 6usize.pow(digit) % 6).collect();
            run(&steps);
        }
    }

    #[test]
    fn a_busy_worker_owes_one_event_however_much_the_mouse_moves() {
        let mut merger = Merger::default();
        let queued = (0..10_000).filter_map(|time| {
            let time = f64::from(time);
            merger.push(1, Stream::motion([time, 0.0], time, PRESSED))
        }).collect::<Vec<_>>();
        assert_eq!(queued.len(), 1);
        let Some(Stream::Move { position, earlier, .. }) = queued[0].take() else { panic!() };
        assert_eq!(position, [9999.0, 0.0]);
        assert!(earlier.len() <= 64);
        assert!(merger.push(1, Stream::motion([0.0; 2], 10_000.0, PRESSED)).is_some());
    }
}
