//! Which window receives keys, and when a held key repeats. Wayland leaves repeating to clients.
//! This module has no Wayland types. `keymap` says what a key means.

use std::time::{Duration, Instant};

use sunglint_host_common::app_events::WindowId;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
struct Rate {
    delay: Duration,
    interval: Duration,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
struct Repeat {
    key: u32,
    due: Instant,
}

#[derive(Clone, Default)]
pub(crate) struct Keyboard {
    focus: Option<WindowId>,
    /// Keys whose press the focused window heard.
    held: Vec<u32>,
    rate: Option<Rate>,
    repeat: Option<Repeat>,
}

impl Keyboard {
    pub fn focus(&self) -> Option<WindowId> {
        self.focus
    }

    /// Keys already held at this point stay silent: they were meant for someone else.
    pub fn enter(&mut self, window: WindowId) {
        self.leave();
        self.focus = Some(window);
    }

    pub fn leave(&mut self) {
        self.focus = None;
        self.release_all();
    }

    /// The window was hidden. It keeps the focus, because Hyprland takes none away when a window
    /// unmaps and gives none back when it returns. Do not report presses until then.
    pub fn hide(&mut self, window: WindowId) {
        if self.focus == Some(window) {
            self.release_all();
        }
    }

    fn release_all(&mut self) {
        self.held.clear();
        self.repeat = None;
    }

    pub fn forget(&mut self, window: WindowId) {
        if self.focus == Some(window) {
            self.leave();
        }
    }

    /// `rate` is in keys per second, and zero turns repeating off. `delay` is in milliseconds.
    pub fn set_rate(&mut self, rate: i32, delay: i32) {
        self.rate = (rate > 0).then(|| Rate {
            delay: Duration::from_millis(delay.max(0) as u64),
            interval: Duration::from_secs(1) / rate as u32,
        });
        self.repeat = self.repeat.filter(|_| self.rate.is_some());
    }

    /// The held key may mean something else now.
    pub fn stop_repeating(&mut self) {
        self.repeat = None;
    }

    /// The window that hears this press. `repeats` is false for keys such as Shift.
    pub fn press(&mut self, key: u32, repeats: bool, now: Instant) -> Option<WindowId> {
        let window = self.focus?;
        if self.held.contains(&key) {
            return None;
        }
        self.held.push(key);
        // Pressing Shift while an arrow repeats extends the selection, so it must not stop.
        if repeats {
            self.repeat = self.rate.map(|rate| Repeat { key, due: now + rate.delay });
        }
        Some(window)
    }

    /// The window that hears this release, if it heard the press.
    pub fn release(&mut self, key: u32) -> Option<WindowId> {
        let index = self.held.iter().position(|held| *held == key)?;
        self.held.swap_remove(index);
        self.repeat = self.repeat.filter(|repeat| repeat.key != key);
        self.focus
    }

    /// When to call [`Self::take_repeat`] next.
    pub fn deadline(&self) -> Option<Instant> {
        self.repeat.map(|repeat| repeat.due)
    }

    /// The key to repeat now. A late caller gets one repeat, not all the missed ones.
    pub fn take_repeat(&mut self, now: Instant) -> Option<(WindowId, u32)> {
        let (window, rate, repeat) = (self.focus?, self.rate?, self.repeat.as_mut()?);
        if now < repeat.due {
            return None;
        }
        repeat.due = (repeat.due + rate.interval).max(now + rate.interval / 2);
        Some((window, repeat.key))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ARROW: u32 = 1;
    const LETTER: u32 = 2;
    const SHIFT: u32 = 3;
    const DELAY: u32 = 4;
    const INTERVAL: u32 = 2;

    fn tick(count: u32) -> Duration {
        Duration::from_millis(50) * count
    }

    fn keyboard() -> Keyboard {
        let mut keyboard = Keyboard::default();
        keyboard.set_rate(10, 200);
        assert_eq!(keyboard.rate, Some(Rate { delay: tick(DELAY), interval: tick(INTERVAL) }));
        keyboard
    }

    /// Follows the definition instead of a timer: the last repeating key that is still held
    /// repeats, counted from its press.
    #[derive(Clone, Default)]
    struct Reference {
        focus: Option<WindowId>,
        held: Vec<u32>,
        repeating: Option<(u32, u32)>,
    }

    fn walk(keyboard: &Keyboard, reference: &Reference, start: Instant, time: u32, depth: usize, visited: &mut usize) {
        *visited += 1;
        assert_eq!(keyboard.focus, reference.focus);
        assert_eq!(keyboard.deadline().is_some(), reference.repeating.is_some(), "a stuck or missing repeat");
        if depth == 0 {
            return;
        }
        let next = |change: &mut dyn FnMut(&mut Keyboard, &mut Reference), time: u32, visited: &mut usize| {
            let (mut keyboard, mut reference) = (keyboard.clone(), reference.clone());
            change(&mut keyboard, &mut reference);
            walk(&keyboard, &reference, start, time, depth - 1, visited);
        };
        for window in [1, 2] {
            next(&mut |keyboard, reference| {
                keyboard.enter(window);
                *reference = Reference { focus: Some(window), ..Reference::default() };
            }, time, visited);
        }
        next(&mut |keyboard, reference| {
            keyboard.leave();
            *reference = Reference::default();
        }, time, visited);
        next(&mut |keyboard, reference| {
            keyboard.hide(2);
            if reference.focus == Some(2) {
                *reference = Reference { focus: Some(2), ..Reference::default() };
            }
        }, time, visited);
        for key in [ARROW, LETTER, SHIFT] {
            next(&mut |keyboard, reference| {
                let heard = keyboard.press(key, key != SHIFT, start + tick(time));
                let expected = reference.focus.filter(|_| !reference.held.contains(&key));
                assert_eq!(heard, expected);
                if expected.is_some() {
                    reference.held.push(key);
                    if key != SHIFT {
                        reference.repeating = Some((key, time));
                    }
                }
            }, time, visited);
            next(&mut |keyboard, reference| {
                let expected = reference.focus.filter(|_| reference.held.contains(&key));
                assert_eq!(keyboard.release(key), expected, "a release without its press");
                reference.held.retain(|held| *held != key);
                reference.repeating = reference.repeating.filter(|(repeating, _)| *repeating != key);
            }, time, visited);
        }
        next(&mut |keyboard, reference| {
            let expected = reference.repeating.filter(|(_, pressed)| {
                let elapsed = time + 1 - pressed;
                elapsed >= DELAY && (elapsed - DELAY) % INTERVAL == 0
            });
            let repeated = keyboard.take_repeat(start + tick(time + 1));
            assert_eq!(repeated, expected.map(|(key, _)| (reference.focus.unwrap(), key)));
        }, time + 1, visited);
    }

    #[test]
    fn only_the_last_held_key_repeats_and_never_after_its_window_hid_or_lost_the_focus() {
        let mut visited = 0;
        let start = Instant::now();
        walk(&keyboard(), &Reference::default(), start, 0, 5, &mut visited);
        // Time alone, so that several repeats fit.
        let (mut held, mut reference) = (keyboard(), Reference::default());
        held.enter(1);
        held.press(ARROW, true, start);
        reference.focus = Some(1);
        reference.held.push(ARROW);
        reference.repeating = Some((ARROW, 0));
        for time in 1..DELAY {
            assert_eq!(held.take_repeat(start + tick(time)), None);
        }
        walk(&held, &reference, start, DELAY - 1, 5, &mut visited);
        assert!(visited > 100_000, "only {visited} sequences");
    }

    #[test]
    fn a_stalled_loop_repeats_once_instead_of_catching_up() {
        let start = Instant::now();
        let mut keyboard = keyboard();
        keyboard.enter(1);
        keyboard.press(ARROW, true, start);
        let late = start + Duration::from_secs(30);
        assert_eq!(keyboard.take_repeat(late), Some((1, ARROW)));
        assert_eq!(keyboard.take_repeat(late), None);
    }

    #[test]
    fn a_rate_of_zero_turns_repeating_off() {
        let mut keyboard = keyboard();
        keyboard.enter(1);
        keyboard.press(ARROW, true, Instant::now());
        keyboard.set_rate(0, 200);
        assert_eq!(keyboard.deadline(), None);
        keyboard.press(LETTER, true, Instant::now());
        assert_eq!(keyboard.deadline(), None);
    }
}
