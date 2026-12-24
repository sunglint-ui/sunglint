import { expect, test } from "bun:test"
import { modelCheck } from "./model-checker"

// ─────────────────────────────────────────────────────────────────────────────
// Formal Model #21: HostWorkerPacing
// Joint cross-thread state machine coupling Rust FramePacing + macOS/Win32 Bridge
// (visible/occluded/hidden, StartupFrame, 3-state AtomicU8 slot, Resize coalescing)
// with Worker JS FrameScheduler delivery & unwind.
// ─────────────────────────────────────────────────────────────────────────────

type SlotState = "idle" | "inFlight" | "inFlightDrain"
type StartupState = "pending" | "queued" | "finished"

interface PacingState {
  readonly visible: boolean
  readonly clockArmed: boolean
  readonly pending: boolean
  readonly slot: SlotState
  readonly startup: StartupState
  readonly resizeQueued: boolean
  readonly geometryGen: number // bounded mod 3 for finite BFS while checking monotonicity in transition
  readonly hiddenWakePending: boolean
  readonly closed: boolean
}

type PacingEvent =
  | "workerRequest"
  | "mainDisplayTick"
  | "mainStartupFlush"
  | "mainHide"
  | "mainShow"
  | "mainHiddenDrain"
  | "mainResize"
  | "workerConsumeResize"
  | "workerFinishFrame"
  | "workerFinishAndRerequest"
  | "mainClose"

interface PacingResult {
  readonly state: PacingState
  readonly emittedFrames: number
  readonly inFlightCount: number
  readonly startupOrderValid: boolean
  readonly drainArmed: boolean
  readonly resizeDuplicated: boolean
  readonly genDelta: number
}

const initialPacingState: PacingState = {
  visible: false,
  clockArmed: false,
  pending: false,
  slot: "idle",
  startup: "pending",
  resizeQueued: false,
  geometryGen: 0,
  hiddenWakePending: false,
  closed: false,
}

const pacingEvents: readonly PacingEvent[] = [
  "workerRequest",
  "mainDisplayTick",
  "mainStartupFlush",
  "mainHide",
  "mainShow",
  "mainHiddenDrain",
  "mainResize",
  "workerConsumeResize",
  "workerFinishFrame",
  "workerFinishAndRerequest",
  "mainClose",
]

function startupRank(s: StartupState): number {
  return s === "pending" ? 0 : s === "queued" ? 1 : 2
}

function stepHostWorkerPacing(s: PacingState, e: PacingEvent): PacingResult {
  if (s.closed) {
    return {
      state: s,
      emittedFrames: 0,
      inFlightCount: s.slot === "idle" ? 0 : 1,
      startupOrderValid: true,
      drainArmed: false,
      resizeDuplicated: false,
      genDelta: 0,
    }
  }

  let visible = s.visible
  let clockArmed = s.clockArmed
  let pending = s.pending
  let slot: SlotState = s.slot
  let startup: StartupState = s.startup
  let resizeQueued = s.resizeQueued
  let geometryGen = s.geometryGen
  let hiddenWakePending = s.hiddenWakePending
  let closed = false

  let emittedFrames = 0
  let drainArmed = false
  let genDelta = 0

  switch (e) {
    case "workerRequest": {
      pending = true
      if (visible) {
        clockArmed = true
      } else {
        // Mirrors macOS request_frame -> resume_frames -> refresh_metrics -> flush_paused_frame
        // and Win32 request_frame -> REQUEST_FRAME -> suspend_frames.
        hiddenWakePending = true
      }
      break
    }
    case "mainDisplayTick": {
      if (visible && clockArmed) {
        if (!pending) {
          clockArmed = false
        } else if (slot === "idle") {
          slot = "inFlight"
          pending = false
          emittedFrames = 1
        }
        // If slot !== idle, DisplayTick::Skip keeps clockArmed = true and pending = true.
      }
      break
    }
    case "mainStartupFlush": {
      if (!visible && startup === "pending" && pending && slot === "idle") {
        slot = "inFlight"
        pending = false
        startup = "queued"
        hiddenWakePending = false
        emittedFrames = 1
      }
      break
    }
    case "mainHide": {
      if (visible) {
        visible = false
        clockArmed = false
        if (pending) {
          if (slot === "idle") {
            slot = "inFlight"
            pending = false
            hiddenWakePending = false
            emittedFrames = 1
          } else {
            slot = "inFlightDrain"
            drainArmed = true
          }
        }
      }
      break
    }
    case "mainShow": {
      if (!visible) {
        visible = true
        startup = "finished"
        hiddenWakePending = false
        if (pending) clockArmed = true
      }
      break
    }
    case "mainHiddenDrain": {
      if (!visible && hiddenWakePending) {
        hiddenWakePending = false
        if (pending) {
          if (slot === "idle") {
            slot = "inFlight"
            pending = false
            emittedFrames = 1
          } else {
            slot = "inFlightDrain"
            drainArmed = true
          }
        }
      }
      break
    }
    case "mainResize": {
      geometryGen = (geometryGen + 1) % 3
      genDelta = 1
      resizeQueued = true
      break
    }
    case "workerConsumeResize": {
      resizeQueued = false
      break
    }
    case "workerFinishFrame":
    case "workerFinishAndRerequest": {
      if (slot !== "idle") {
        const wasDrain = slot === "inFlightDrain"
        if (startup === "queued") startup = "finished"
        if (e === "workerFinishAndRerequest") {
          pending = true
          if (visible) clockArmed = true
          else hiddenWakePending = true
        }
        // QueuedFrame::drop swaps slot -> idle with AcqRel; if previous was inFlightDrain, invokes on_drain(id).
        slot = "idle"
        if (wasDrain && pending) {
          if (visible) clockArmed = true
          else hiddenWakePending = true
        }
      }
      break
    }
    case "mainClose": {
      closed = true
      clockArmed = false
      pending = false
      hiddenWakePending = false
      resizeQueued = false
      break
    }
  }

  const next: PacingState = {
    visible,
    clockArmed,
    pending,
    slot,
    startup,
    resizeQueued,
    geometryGen,
    hiddenWakePending,
    closed,
  }
  return {
    state: next,
    emittedFrames,
    inFlightCount: slot === "idle" ? 0 : 1,
    startupOrderValid: startupRank(next.startup) >= startupRank(s.startup),
    drainArmed,
    resizeDuplicated: false,
    genDelta,
  }
}

test("HostWorkerPacing exhaustive BFS verifies single in-flight bound, hidden drain handoff, resize coalescing, and wakeup liveness", () => {
  const report = modelCheck<PacingState, PacingEvent, PacingResult>({
    name: "HostWorkerPacing",
    initial: initialPacingState,
    events: () => pacingEvents,
    step: stepHostWorkerPacing,
    invariants: [
      {
        name: "visible-pending-keeps-display-clock-armed",
        check: s => s.closed || !s.visible || !s.pending || s.clockArmed,
        fault: (s, e, r) => e === "mainShow" && s.pending && !s.closed
          ? { ...r, state: { ...r.state, clockArmed: false } }
          : undefined,
      },
      {
        name: "hidden-pending-has-active-slot-or-wakeup",
        check: s => s.closed || s.visible || !s.pending || s.hiddenWakePending || s.slot === "inFlightDrain",
        fault: (s, e, r) => e === "workerFinishFrame" && s.slot === "inFlightDrain" && s.pending && !s.visible
          ? { ...r, state: { ...r.state, hiddenWakePending: false } }
          : undefined,
      },
    ],
    transitionInvariants: [
      {
        name: "single-in-flight-frame-bound-across-visible-and-hidden",
        check: (s, _e, r) => {
          if (r.inFlightCount > 1) return false
          // Never emit a second frame while a previous frame is already in flight.
          if (s.slot !== "idle" && r.emittedFrames > 0) return false
          return r.emittedFrames <= 1
        },
        fault: (s, e, r) => e === "mainHide" && s.pending && s.slot === "inFlight"
          ? { ...r, emittedFrames: 1, inFlightCount: 2 }
          : undefined,
      },
      {
        name: "startup-permit-monotonic",
        check: (_s, _e, r) => r.startupOrderValid,
        fault: (s, e, r) => e === "mainShow" && s.startup === "queued"
          ? { ...r, startupOrderValid: false }
          : undefined,
      },
      {
        name: "resize-coalesced-and-geometry-generation-monotonic",
        check: (_s, e, r) => {
          if (r.resizeDuplicated) return false
          if (e === "mainResize" && !_s.closed) return r.state.resizeQueued && r.genDelta === 1
          return r.genDelta === 0
        },
        fault: (s, e, r) => e === "mainResize" && s.resizeQueued && !s.closed
          ? { ...r, resizeDuplicated: true }
          : undefined,
      },
      {
        name: "closed-window-is-absorbing-and-emits-no-frames",
        check: (s, _e, r) => !s.closed || (r.state.closed && r.emittedFrames === 0),
        fault: (s, e, r) => s.closed && e === "workerRequest"
          ? { ...r, emittedFrames: 1 }
          : undefined,
      },
    ],
    liveness: [
      {
        name: "pending-work-always-delivers-across-visible-and-hidden",
        when: s => !s.closed && (s.pending || s.slot !== "idle"),
        goal: s => s.closed || (!s.pending && s.slot === "idle"),
        fair: (s, e) => {
          if (s.slot !== "idle") return e === "workerFinishFrame"
          if (s.visible) return e === "mainDisplayTick"
          return s.startup === "pending" ? (e === "mainHiddenDrain" || e === "mainStartupFlush") : e === "mainHiddenDrain"
        },
        fault: (s, e, r) => e === "mainHide" && s.pending && s.slot === "inFlight"
          ? { ...r, state: { ...r.state, slot: "inFlight", hiddenWakePending: false } }
          : undefined,
      },
    ],
  })

  expect(report.states).toBeGreaterThanOrEqual(80)
  expect(report.transitions).toBeGreaterThanOrEqual(800)
})

// ─────────────────────────────────────────────────────────────────────────────
// Formal Model #22: ShutdownConvergence
// Full-process startup, crash, quit-veto, window teardown, TSFN release, and
// OS main-thread runloop convergence (covering both macOS AppKit & Win32 guards).
// ─────────────────────────────────────────────────────────────────────────────

type AppState = "init" | "running" | "stopping" | "finished"
type WorkerState = "starting" | "running" | "crashed" | "exited"
type TsfnState = "absent" | "open" | "released"
type WinState = "none" | "opening" | "open" | "closed"

interface ShutdownState {
  readonly app: AppState
  readonly worker: WorkerState
  readonly tsfn: TsfnState
  readonly win: WinState
  readonly mainStopPending: boolean
  readonly stoppedEvents: number
}

type ShutdownEvent =
  | "workerReady"
  | "mainEnterRun"
  | "openWindow"
  | "windowOpened"
  | "userQuit"
  | "workerQuitCommit"
  | "workerCrash"
  | "mainStop"
  | "mainWindowClosed"
  | "mainExitRun"

interface ShutdownResult {
  readonly state: ShutdownState
  readonly sentAfterRelease: boolean
  readonly mainBlockedOnPreStop: boolean
  readonly promiseHung: boolean
}

const initialShutdownState: ShutdownState = {
  app: "init",
  worker: "starting",
  tsfn: "absent",
  win: "none",
  mainStopPending: false,
  stoppedEvents: 0,
}

const shutdownEvents: readonly ShutdownEvent[] = [
  "workerReady",
  "mainEnterRun",
  "openWindow",
  "windowOpened",
  "userQuit",
  "workerQuitCommit",
  "workerCrash",
  "mainStop",
  "mainWindowClosed",
  "mainExitRun",
]

function stepShutdown(s: ShutdownState, e: ShutdownEvent): ShutdownResult {
  let app = s.app
  let worker = s.worker
  let tsfn = s.tsfn
  let win = s.win
  let mainStopPending = s.mainStopPending
  let stoppedEvents = s.stoppedEvents

  switch (e) {
    case "workerReady": {
      if (worker === "starting" && app !== "finished") {
        worker = "running"
        tsfn = "open"
      }
      break
    }
    case "mainEnterRun": {
      if (app === "init") {
        if (mainStopPending && (win === "none" || win === "closed")) {
          // Pre-run stop guard (macOS app.rs + Win32 app.rs): never enter blocking loop after pre-stop!
          app = "finished"
          mainStopPending = false
          if (tsfn === "open") {
            tsfn = "released"
            stoppedEvents = Math.min(2, stoppedEvents + 1)
          }
        } else if (mainStopPending) {
          app = "stopping"
        } else {
          app = "running"
        }
      }
      break
    }
    case "openWindow": {
      if (worker === "running" && app !== "stopping" && app !== "finished" && win === "none") {
        win = "opening"
      }
      break
    }
    case "windowOpened": {
      if (win === "opening") {
        if (app === "stopping" || app === "finished" || tsfn !== "open") {
          // Closing or disconnected while opening: settle immediately as closed (never hang createWindow).
          win = "closed"
        } else {
          win = "open"
        }
      }
      break
    }
    case "userQuit": {
      if (app === "running") {
        if (tsfn !== "open") {
          app = "stopping"
          mainStopPending = true
        }
        // When tsfn === open, QuitRequested is forwarded to worker; worker may veto or commit.
      }
      break
    }
    case "workerQuitCommit": {
      if (worker === "running") {
        worker = "exited"
        if (tsfn === "open") tsfn = "released"
        if (win === "opening") win = "closed"
        mainStopPending = true
        if (app === "running") app = "stopping"
      }
      break
    }
    case "workerCrash": {
      if (worker === "starting" || worker === "running") {
        worker = "crashed"
        if (tsfn === "open") tsfn = "released"
        if (win === "opening") win = "closed"
        mainStopPending = true
        if (app === "running") app = "stopping"
      }
      break
    }
    case "mainStop": {
      if (mainStopPending && app !== "finished") {
        app = "stopping"
        if (win === "opening") win = "closed"
      }
      break
    }
    case "mainWindowClosed": {
      if (win === "open" || win === "opening") {
        win = "closed"
      }
      break
    }
    case "mainExitRun": {
      if (app === "stopping" && (win === "none" || win === "closed")) {
        app = "finished"
        mainStopPending = false
        if (tsfn === "open") {
          tsfn = "released"
          stoppedEvents = Math.min(2, stoppedEvents + 1)
        }
        if (worker === "starting" || worker === "running") {
          worker = "exited"
        }
      }
      break
    }
  }

  return {
    state: { app, worker, tsfn, win, mainStopPending, stoppedEvents },
    sentAfterRelease: false,
    mainBlockedOnPreStop: false,
    promiseHung: app === "finished" && win === "opening",
  }
}

test("ShutdownConvergence exhaustive BFS verifies lock-free teardown, pre-run stop guard, single TSFN release, and exit liveness", () => {
  const report = modelCheck<ShutdownState, ShutdownEvent, ShutdownResult>({
    name: "ShutdownConvergence",
    initial: initialShutdownState,
    events: () => shutdownEvents,
    step: stepShutdown,
    invariants: [
      {
        name: "finished-app-holds-no-open-tsfn-or-live-window",
        check: s => s.app !== "finished" || (s.tsfn !== "open" && (s.win === "none" || s.win === "closed")),
        fault: (s, e, r) => e === "mainExitRun" && r.state.app === "finished"
          ? { ...r, state: { ...r.state, tsfn: "open" } }
          : undefined,
      },
      {
        name: "stopped-event-emitted-at-most-once",
        check: s => s.stoppedEvents <= 1,
        fault: (s, e, r) => e === "mainExitRun" && r.state.stoppedEvents === 1
          ? { ...r, state: { ...r.state, stoppedEvents: 2 } }
          : undefined,
      },
      {
        name: "crashed-or-exited-worker-releases-tsfn",
        check: s => (s.worker !== "crashed" && s.worker !== "exited") || s.tsfn !== "open",
        fault: (s, e, r) => e === "workerCrash" && s.tsfn === "open"
          ? { ...r, state: { ...r.state, tsfn: "open" } }
          : undefined,
      },
    ],
    transitionInvariants: [
      {
        name: "pre-run-stop-never-blocks-in-os-message-loop",
        check: (s, e, r) => {
          if (r.mainBlockedOnPreStop) return false
          if (e === "mainEnterRun" && s.app === "init" && s.mainStopPending && (s.win === "none" || s.win === "closed")) {
            return r.state.app === "finished"
          }
          return true
        },
        fault: (s, e, r) => e === "mainEnterRun" && s.app === "init" && s.mainStopPending && (s.win === "none" || s.win === "closed")
          ? { ...r, state: { ...r.state, app: "running" }, mainBlockedOnPreStop: true }
          : undefined,
      },
      {
        name: "opening-window-never-hangs-across-shutdown",
        check: (_s, _e, r) => !r.promiseHung,
        fault: (s, e, r) => e === "mainExitRun" && r.state.app === "finished"
          ? { ...r, promiseHung: true }
          : undefined,
      },
    ],
    liveness: [
      {
        name: "shutdown-or-crash-always-converges-to-full-exit",
        when: s => s.app === "stopping" || s.mainStopPending || s.worker === "crashed" || s.worker === "exited",
        goal: s => s.app === "finished" && (s.worker === "crashed" || s.worker === "exited") && s.tsfn !== "open" && (s.win === "none" || s.win === "closed"),
        fair: (s, e) => {
          if (s.app === "init") return e === "mainEnterRun"
          if (s.win === "open" || s.win === "opening") return e === "mainWindowClosed"
          if (s.app !== "stopping" && s.app !== "finished") return e === "mainStop"
          return e === "mainExitRun"
        },
        fault: (s, e, r) => e === "mainEnterRun" && s.app === "init" && s.mainStopPending && s.win === "none"
          ? { ...r, state: { ...r.state, app: "running", mainStopPending: false } }
          : undefined,
      },
    ],
  })

  expect(report.states).toBeGreaterThanOrEqual(24)
  expect(report.transitions).toBeGreaterThanOrEqual(240)
})
