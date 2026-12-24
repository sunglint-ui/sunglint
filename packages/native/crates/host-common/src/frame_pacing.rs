use std::sync::{
    Arc,
    atomic::{AtomicU8, Ordering},
};
use std::time::{Duration, Instant};

use crate::app_events::WindowId;

// Keep the display clock available between input events. Only the worker knows whether a tick
// has work to draw, and its request doesn't need to reach the window thread before the next tick.
const IDLE_GRACE: Duration = Duration::from_millis(100);
// Default 60 Hz display refresh period with 5% jitter margin (15.83 ms) so an idle interactive
// input dispatches immediately for the upcoming VSync, while continuous 60/120 Hz streams stay
// VSync-paced without double-submitting inside a single refresh interval.
const DEFAULT_FRAME_INTERVAL: Duration = Duration::from_nanos(15_833_333);

/// 4-state linearizable in-flight frame slot shared between OS main thread and JS worker thread.
///
/// State transitions:
/// - `IDLE -> QUEUED`: acquired when an `Event::Frame` is enqueued into TSFN (`tick`,
///   `startup_tick`, `suspend_for_frame`, or `request_from_worker` immediate fast path).
/// - `QUEUED -> RUNNING`: transitioned by `QueuedFrame::begin_delivery` on the JS worker right
///   before invoking the JS frame callback. While still `QUEUED`, a worker-thread
///   `request_from_worker` call knows this frame has not run yet and will consume `pending`, so it
///   avoids marking a duplicate VSync tick or waking a paused display link.
/// - `QUEUED | RUNNING -> DRAIN`: armed by `suspend_for_frame` when a hidden/occluded window
///   still has pending work while an earlier `QueuedFrame` is in flight on the worker.
/// - `QUEUED | RUNNING | DRAIN -> IDLE`: released by `QueuedFrame::drop` on worker unwind;
///   if the previous state was `DRAIN`, invokes `on_drain(id)` so the pending hidden frame
///   cannot be lost.
const SLOT_IDLE: u8 = 0;
const SLOT_QUEUED: u8 = 1;
const SLOT_RUNNING: u8 = 2;
const SLOT_DRAIN: u8 = 3;

pub struct FramePacing {
    last_request: Option<Instant>,
    pending: bool,
    slot: Arc<AtomicU8>,
    frame_interval: Duration,
    last_active_frame: Option<Instant>,
    last_immediate_input: Option<Instant>,
}

impl Default for FramePacing {
    fn default() -> Self {
        Self {
            last_request: None,
            pending: false,
            slot: Arc::new(AtomicU8::new(SLOT_IDLE)),
            frame_interval: DEFAULT_FRAME_INTERVAL,
            last_active_frame: None,
            last_immediate_input: None,
        }
    }
}

pub enum DisplayTick {
    Pause,
    Skip,
    Send(QueuedFrame),
}

pub enum WorkerFrameRequest {
    /// An `Event::Frame` is already queued in the TSFN FIFO ahead of this worker call and has not
    /// entered JS yet; it will consume the worker's pending callback without needing another tick.
    CoveredByQueued,
    /// The window is visible and idle (`SLOT_IDLE` and outside `frame_interval`); enqueue an
    /// immediate `Event::Frame` right now so Metal/GPU submits before the upcoming VSync.
    Immediate(QueuedFrame),
    /// Defer to the next VSync tick; `wake_clock` is true when a paused display link/timer must wake.
    Deferred { wake_clock: bool },
}

pub enum SuspendTick {
    /// No pending logical frame needed while paused/hidden.
    None,
    /// An earlier frame is still in flight; dropping it will invoke `on_drain(id)` to flush pending work.
    Deferred,
    /// Acquired the exclusive in-flight slot to deliver one hidden logical frame.
    Send(QueuedFrame),
}

/// Held by the native event through its worker callback, including when delivery is cancelled.
pub struct QueuedFrame {
    slot: Arc<AtomicU8>,
    id: WindowId,
    on_drain: Option<fn(WindowId)>,
}

impl QueuedFrame {
    fn new(slot: Arc<AtomicU8>, id: WindowId, on_drain: Option<fn(WindowId)>) -> Self {
        Self { slot, id, on_drain }
    }

    /// Mark that the JS worker has begun delivering this `Event::Frame`. Any `request_from_worker`
    /// issued during the frame callback (e.g., `moreWork` animations) will schedule the next VSync.
    pub fn begin_delivery(&self) {
        let _ = self.slot.compare_exchange(
            SLOT_QUEUED,
            SLOT_RUNNING,
            Ordering::AcqRel,
            Ordering::Acquire,
        );
    }
}

impl Drop for QueuedFrame {
    fn drop(&mut self) {
        // Release synchronizes worker frame side effects; AcqRel observes SLOT_DRAIN armed by main thread.
        let previous = self.slot.swap(SLOT_IDLE, Ordering::AcqRel);
        if previous == SLOT_DRAIN
            && let Some(on_drain) = self.on_drain
        {
            on_drain(self.id);
        }
    }
}

impl FramePacing {
    /// Update the display refresh interval used to gate immediate input-driven frames.
    pub fn set_frame_rate(&mut self, fps: f32) {
        if fps.is_finite() && fps > 0.0 {
            let clamped = f64::from(fps.clamp(30.0, 240.0));
            self.frame_interval = Duration::from_secs_f64(0.95 / clamped);
        }
    }

    /// Returns true when the window thread has to wake a paused clock or drain a hidden window.
    pub fn request(&mut self, now: Instant) -> bool {
        self.pending = true;
        self.last_request.replace(now).is_none()
    }

    /// Worker-thread frame request with immediate-idle fast path and queued-frame coalescing.
    ///
    /// Safety invariant: must only be called from the single JS worker thread (the same thread
    /// that calls `QueuedFrame::begin_delivery`), so observing `SLOT_QUEUED` strictly guarantees
    /// the queued `Event::Frame` will run after this call and consume the worker's `pending` hook.
    pub fn request_from_worker(
        &mut self,
        id: WindowId,
        now: Instant,
        visible: bool,
        on_drain: fn(WindowId),
    ) -> WorkerFrameRequest {
        if self.slot.load(Ordering::Acquire) == SLOT_QUEUED {
            self.last_active_frame = Some(now);
            return WorkerFrameRequest::CoveredByQueued;
        }
        let idle_enough = self
            .last_active_frame
            .is_none_or(|last| now.duration_since(last) >= self.frame_interval);
        if visible
            && idle_enough
            && self
                .slot
                .compare_exchange(SLOT_IDLE, SLOT_QUEUED, Ordering::AcqRel, Ordering::Acquire)
                .is_ok()
        {
            self.pending = false;
            self.last_active_frame = Some(now);
            return WorkerFrameRequest::Immediate(QueuedFrame::new(
                self.slot.clone(),
                id,
                Some(on_drain),
            ));
        }
        WorkerFrameRequest::Deferred {
            wake_clock: self.request(now),
        }
    }

    /// Returns true when an idle continuous input (`pointermove` / `wheel`) should be delivered
    /// immediately to JS instead of being held until the next `CADisplayLink` tick.
    #[cfg(any(target_os = "macos", test))]
    pub fn try_immediate_input(&mut self, now: Instant) -> bool {
        if self.slot.load(Ordering::Acquire) != SLOT_IDLE {
            return false;
        }
        let frame_idle = self
            .last_active_frame
            .is_none_or(|last| now.duration_since(last) >= self.frame_interval);
        let input_idle = self
            .last_immediate_input
            .is_none_or(|last| now.duration_since(last) >= self.frame_interval);
        if frame_idle && input_idle {
            self.last_immediate_input = Some(now);
            true
        } else {
            false
        }
    }

    /// Keep the display clock running for VSync-paced input without marking a frame pending.
    #[cfg(any(target_os = "macos", test))]
    pub fn wake_input(&mut self, now: Instant) -> bool {
        self.last_request.replace(now).is_none()
    }

    pub fn tick(&mut self, id: WindowId, now: Instant, on_drain: fn(WindowId)) -> DisplayTick {
        self.tick_with_input(id, now, false, on_drain)
    }

    pub fn tick_with_input(
        &mut self,
        id: WindowId,
        now: Instant,
        has_input: bool,
        on_drain: fn(WindowId),
    ) -> DisplayTick {
        let Some(last_request) = self.last_request else {
            return DisplayTick::Pause;
        };
        // Even after a long run loop stall, an outstanding request gets a frame.
        if !self.pending && now.duration_since(last_request) >= IDLE_GRACE {
            self.last_request = None;
            return DisplayTick::Pause;
        }
        if self
            .slot
            .compare_exchange(SLOT_IDLE, SLOT_QUEUED, Ordering::AcqRel, Ordering::Acquire)
            .is_err()
        {
            return DisplayTick::Skip;
        }
        let active = self.pending || has_input;
        self.pending = false;
        if active {
            self.last_active_frame = Some(now);
        }
        DisplayTick::Send(QueuedFrame::new(self.slot.clone(), id, Some(on_drain)))
    }

    #[cfg(any(target_os = "macos", test))]
    pub fn startup_tick(&mut self, id: WindowId, now: Instant, on_drain: fn(WindowId)) -> Option<QueuedFrame> {
        if !self.pending {
            return None;
        }
        let DisplayTick::Send(queued) = self.tick(id, now, on_drain) else {
            return None;
        };
        // The next request still needs to wake the window's display link.
        self.last_request = None;
        Some(queued)
    }

    /// Pause display ticks and acquire the exclusive in-flight slot if a hidden logical frame is owed.
    /// Guarantees `in_flight <= 1` across visible -> hidden transitions without losing pending wakeups.
    pub fn suspend_for_frame(&mut self, id: WindowId, on_drain: fn(WindowId)) -> SuspendTick {
        self.last_request = None;
        if !self.pending {
            return SuspendTick::None;
        }
        loop {
            match self
                .slot
                .compare_exchange(SLOT_IDLE, SLOT_QUEUED, Ordering::AcqRel, Ordering::Acquire)
            {
                Ok(_) => {
                    self.pending = false;
                    return SuspendTick::Send(QueuedFrame::new(self.slot.clone(), id, Some(on_drain)));
                }
                Err(current @ (SLOT_QUEUED | SLOT_RUNNING)) => {
                    match self.slot.compare_exchange(
                        current,
                        SLOT_DRAIN,
                        Ordering::AcqRel,
                        Ordering::Acquire,
                    ) {
                        Ok(_) => return SuspendTick::Deferred,
                        Err(SLOT_IDLE) => continue,
                        Err(_) => return SuspendTick::Deferred,
                    }
                }
                Err(_) => return SuspendTick::Deferred,
            }
        }
    }

    /// Stop display ticks and discard any pending demand (used when the subscriber channel is closed).
    pub fn suspend(&mut self) -> bool {
        self.last_request = None;
        std::mem::take(&mut self.pending)
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};

    use super::*;

    static DRAIN_CALLS: AtomicUsize = AtomicUsize::new(0);

    fn record_drain(_id: WindowId) {
        DRAIN_CALLS.fetch_add(1, Ordering::SeqCst);
    }

    #[test]
    fn forwards_ticks_during_grace_and_rearms_after_idle() {
        let mut pacing = FramePacing::default();
        let start = Instant::now();
        let next_tick = start + Duration::from_millis(16);
        let following_tick = next_tick + Duration::from_millis(16);
        let expiry = following_tick + IDLE_GRACE;
        assert!(matches!(pacing.tick(1, start, record_drain), DisplayTick::Pause));
        assert!(pacing.request(start));
        assert!(matches!(pacing.tick(1, next_tick, record_drain), DisplayTick::Send(_)));
        assert!(matches!(pacing.tick(1, following_tick, record_drain), DisplayTick::Send(_)));
        assert!(!pacing.request(following_tick));
        assert!(matches!(pacing.tick(1, expiry, record_drain), DisplayTick::Send(_)));
        assert!(matches!(pacing.tick(1, expiry, record_drain), DisplayTick::Pause));
        assert!(pacing.request(expiry));
    }

    #[test]
    fn a_busy_worker_cannot_queue_a_second_tick_or_lose_new_work() {
        let mut pacing = FramePacing::default();
        let start = Instant::now();
        assert!(pacing.request(start));
        let DisplayTick::Send(frame) = pacing.tick(1, start, record_drain) else {
            panic!("expected a frame")
        };
        let later = start + IDLE_GRACE;
        assert!(!pacing.request(later));
        assert!(matches!(pacing.tick(1, later + IDLE_GRACE, record_drain), DisplayTick::Skip));
        drop(frame);
        assert!(matches!(
            pacing.tick(1, later + IDLE_GRACE, record_drain),
            DisplayTick::Send(_)
        ));
        assert!(matches!(
            pacing.tick(1, later + IDLE_GRACE, record_drain),
            DisplayTick::Pause
        ));
    }

    #[test]
    fn suspend_for_frame_enforces_single_in_flight_and_drains_on_drop() {
        let before = DRAIN_CALLS.load(Ordering::SeqCst);
        let mut pacing = FramePacing::default();
        let start = Instant::now();
        assert!(pacing.request(start));
        let DisplayTick::Send(visible_frame) = pacing.tick(1, start, record_drain) else {
            panic!("expected visible frame")
        };
        // Worker requests another frame before finishing, then window becomes hidden/occluded.
        assert!(!pacing.request(start));
        assert!(matches!(pacing.suspend_for_frame(1, record_drain), SuspendTick::Deferred));
        // Second suspend while still in flight stays deferred without queueing a duplicate frame.
        assert!(matches!(pacing.suspend_for_frame(1, record_drain), SuspendTick::Deferred));
        assert_eq!(DRAIN_CALLS.load(Ordering::SeqCst), before);
        // Dropping the in-flight frame fires on_drain exactly once, and the next suspend acquires the slot.
        drop(visible_frame);
        assert_eq!(DRAIN_CALLS.load(Ordering::SeqCst), before + 1);
        let SuspendTick::Send(hidden_frame) = pacing.suspend_for_frame(1, record_drain) else {
            panic!("expected hidden drain frame")
        };
        assert!(matches!(pacing.suspend_for_frame(1, record_drain), SuspendTick::None));
        drop(hidden_frame);
        assert_eq!(DRAIN_CALLS.load(Ordering::SeqCst), before + 1);
    }

    #[test]
    fn a_startup_tick_uses_one_request_and_leaves_the_display_clock_paused() {
        let mut pacing = FramePacing::default();
        let now = Instant::now();
        assert!(pacing.startup_tick(1, now, record_drain).is_none());
        assert!(pacing.request(now));
        let startup = pacing.startup_tick(1, now, record_drain).expect("requested startup frame");
        assert!(matches!(pacing.tick(1, now, record_drain), DisplayTick::Pause));

        assert!(pacing.request(now));
        assert!(matches!(pacing.tick(1, now, record_drain), DisplayTick::Skip));
        drop(startup);
        assert!(matches!(pacing.tick(1, now, record_drain), DisplayTick::Send(_)));
    }

    #[test]
    fn idle_worker_request_dispatches_immediate_frame_and_paces_animations_to_vsync() {
        let mut pacing = FramePacing::default();
        let t0 = Instant::now();

        // Visible & idle -> immediate frame without waking display link.
        let WorkerFrameRequest::Immediate(frame1) = pacing.request_from_worker(1, t0, true, record_drain) else {
            panic!("expected immediate frame on idle visible window")
        };

        // Another worker request while frame1 is still queued in TSFN is covered by frame1.
        assert!(matches!(
            pacing.request_from_worker(1, t0 + Duration::from_millis(1), true, record_drain),
            WorkerFrameRequest::CoveredByQueued
        ));

        // Once frame1 begins delivery on the worker, an animation follow-up schedules the next VSync.
        frame1.begin_delivery();
        assert!(matches!(
            pacing.request_from_worker(1, t0 + Duration::from_millis(2), true, record_drain),
            WorkerFrameRequest::Deferred { wake_clock: true }
        ));

        // While frame1 is running, VSync skips; after drop, VSync delivers frame2.
        assert!(matches!(
            pacing.tick(1, t0 + Duration::from_millis(16), record_drain),
            DisplayTick::Skip
        ));
        drop(frame1);
        assert!(matches!(
            pacing.tick(1, t0 + Duration::from_millis(16), record_drain),
            DisplayTick::Send(_)
        ));
    }

    #[test]
    fn immediate_frame_cooldown_respects_display_refresh_rate() {
        let mut pacing = FramePacing::default();
        let t0 = Instant::now();

        // 60 Hz default (~15.83 ms cooldown).
        let WorkerFrameRequest::Immediate(frame1) = pacing.request_from_worker(1, t0, true, record_drain) else {
            panic!("expected immediate frame")
        };
        frame1.begin_delivery();
        drop(frame1);

        assert!(matches!(
            pacing.request_from_worker(1, t0 + Duration::from_millis(8), true, record_drain),
            WorkerFrameRequest::Deferred { wake_clock: true }
        ));

        // After a full 60 Hz interval, immediate dispatch re-opens (even if pending was false).
        let mut pacing60 = FramePacing::default();
        let WorkerFrameRequest::Immediate(f) = pacing60.request_from_worker(1, t0, true, record_drain) else {
            panic!("expected immediate frame")
        };
        drop(f);
        assert!(matches!(
            pacing60.request_from_worker(1, t0 + Duration::from_millis(16), true, record_drain),
            WorkerFrameRequest::Immediate(_)
        ));

        // 120 Hz ProMotion (~7.92 ms cooldown).
        let mut pacing120 = FramePacing::default();
        pacing120.set_frame_rate(120.0);
        let WorkerFrameRequest::Immediate(f) = pacing120.request_from_worker(1, t0, true, record_drain) else {
            panic!("expected immediate frame at 120Hz")
        };
        drop(f);
        assert!(matches!(
            pacing120.request_from_worker(1, t0 + Duration::from_millis(4), true, record_drain),
            WorkerFrameRequest::Deferred { wake_clock: true }
        ));
        let mut pacing120b = FramePacing::default();
        pacing120b.set_frame_rate(120.0);
        let WorkerFrameRequest::Immediate(f) = pacing120b.request_from_worker(1, t0, true, record_drain) else {
            panic!("expected immediate frame at 120Hz")
        };
        drop(f);
        assert!(matches!(
            pacing120b.request_from_worker(1, t0 + Duration::from_millis(8), true, record_drain),
            WorkerFrameRequest::Immediate(_)
        ));
    }

    #[test]
    fn hidden_window_never_fires_immediate_frame() {
        let mut pacing = FramePacing::default();
        let t0 = Instant::now();
        assert!(matches!(
            pacing.request_from_worker(1, t0, false, record_drain),
            WorkerFrameRequest::Deferred { wake_clock: true }
        ));
    }

    #[test]
    fn try_immediate_input_delivers_first_idle_move_and_coalesces_burst() {
        let mut pacing = FramePacing::default();
        let t0 = Instant::now();

        assert!(pacing.try_immediate_input(t0));
        // 2 ms later: coalesced onto display link.
        assert!(!pacing.try_immediate_input(t0 + Duration::from_millis(2)));
        // After refresh interval: immediate delivery re-opens.
        assert!(pacing.try_immediate_input(t0 + Duration::from_millis(16)));
        // While a frame is queued/running: coalesced.
        let WorkerFrameRequest::Immediate(frame) =
            pacing.request_from_worker(1, t0 + Duration::from_millis(16), true, record_drain)
        else {
            panic!("expected immediate frame")
        };
        assert!(!pacing.try_immediate_input(t0 + Duration::from_millis(40)));
        drop(frame);
        assert!(pacing.try_immediate_input(t0 + Duration::from_millis(40)));
    }

    #[test]
    fn empty_grace_tick_does_not_block_subsequent_immediate_input_frame() {
        let mut pacing = FramePacing::default();
        let t0 = Instant::now();
        assert!(pacing.request(t0));
        // Active VSync frame at t0.
        let DisplayTick::Send(active) = pacing.tick_with_input(1, t0, false, record_drain) else {
            panic!("expected active frame")
        };
        drop(active);

        // Empty IDLE_GRACE tick at t0 + 20 ms (pending == false, has_input == false).
        let DisplayTick::Send(empty) =
            pacing.tick_with_input(1, t0 + Duration::from_millis(20), false, record_drain)
        else {
            panic!("expected grace tick")
        };
        drop(empty);

        // Input 4 ms after the empty grace tick (24 ms after last active frame) still fires immediately!
        let t_in = t0 + Duration::from_millis(24);
        assert!(pacing.try_immediate_input(t_in));
        assert!(matches!(
            pacing.request_from_worker(1, t_in, true, record_drain),
            WorkerFrameRequest::Immediate(_)
        ));
    }

    #[test]
    fn suspend_for_frame_drains_even_when_armed_while_queued_and_begin_delivery_runs() {
        let before = DRAIN_CALLS.load(Ordering::SeqCst);
        let mut pacing = FramePacing::default();
        let t0 = Instant::now();
        let WorkerFrameRequest::Immediate(frame) = pacing.request_from_worker(1, t0, true, record_drain) else {
            panic!("expected immediate frame")
        };
        assert!(pacing.request(t0));
        // Arm drain while still SLOT_QUEUED.
        assert!(matches!(pacing.suspend_for_frame(1, record_drain), SuspendTick::Deferred));
        // Worker begins delivery: must NOT overwrite SLOT_DRAIN!
        frame.begin_delivery();
        drop(frame);
        assert_eq!(DRAIN_CALLS.load(Ordering::SeqCst), before + 1);
    }
}
