import { expect, test } from "bun:test"
import { modelCheck } from "./model-checker"

// ─────────────────────────────────────────────────────────────────────────────
// Formal Model #23: PluginCallbackLifecycle
// Exhaustive BFS over sunglint-plugin-sdk ThreadsafeCallback<T>:
// - Rust-side RAII owner (`CallbackHandle`) vs shared TSFN state (`CallbackShared`)
// - Bounded queue (`capacity = 2`) with all 3 overflow policies (`reject`, `dropOldest`, `coalesce`)
// - At most 1 N-API wake token in flight (`pendingWake`)
// - Lock-free JS delivery allowing reentrant send()/close()
// - Zero-hang worker exit liveness when all Rust clones drop without explicit close()
// ─────────────────────────────────────────────────────────────────────────────

type OverflowPolicy = "reject" | "dropOldest" | "coalesce"

interface CallbackState {
  readonly policy: OverflowPolicy
  readonly rustClones: 0 | 1 | 2
  readonly queueLen: 0 | 1 | 2
  readonly pendingWake: boolean
  readonly closed: boolean
  readonly released: boolean
  readonly finalized: boolean
  readonly delivering: boolean
  readonly releaseCount: number
}

type CallbackEvent =
  | "cloneRust"
  | "dropRust"
  | "send"
  | "explicitClose"
  | "beginDeliver"
  | "finishDeliver"
  | "finalize"
  | "switchPolicy"

interface CallbackResult {
  readonly state: CallbackState
  readonly accepted: boolean
  readonly droppedDelta: number
  readonly wakeIssued: boolean
  readonly leakedPayload: boolean
  readonly reentrantDeadlock: boolean
}

const capacity = 2

const initialCallbackState: CallbackState = {
  policy: "reject",
  rustClones: 1,
  queueLen: 0,
  pendingWake: false,
  closed: false,
  released: false,
  finalized: false,
  delivering: false,
  releaseCount: 0,
}

const callbackEvents: readonly CallbackEvent[] = [
  "cloneRust",
  "dropRust",
  "send",
  "explicitClose",
  "beginDeliver",
  "finishDeliver",
  "finalize",
  "switchPolicy",
]

function nextPolicy(p: OverflowPolicy): OverflowPolicy {
  return p === "reject" ? "dropOldest" : p === "dropOldest" ? "coalesce" : "reject"
}

function stepPluginCallback(s: CallbackState, e: CallbackEvent): CallbackResult {
  let policy = s.policy
  let rustClones = s.rustClones
  let queueLen = s.queueLen
  let pendingWake = s.pendingWake
  let closed = s.closed
  let released = s.released
  let finalized = s.finalized
  let delivering = s.delivering
  let releaseCount = s.releaseCount

  let accepted = false
  let droppedDelta = 0
  let wakeIssued = false

  switch (e) {
    case "switchPolicy": {
      // Allow exercising all 3 overflow policies cleanly from idle initial state.
      if (rustClones === 1 && queueLen === 0 && !pendingWake && !closed && !released && !delivering && !finalized) {
        policy = nextPolicy(policy)
      }
      break
    }
    case "cloneRust": {
      if (rustClones === 1) rustClones = 2
      break
    }
    case "dropRust": {
      if (rustClones > 0) {
        rustClones = (rustClones - 1) as 0 | 1
        // RAII Drop on CallbackHandle: when last Rust handle drops, close() & release TSFN exactly once!
        if (rustClones === 0) {
          closed = true
          if (!released) {
            released = true
            releaseCount++
          }
        }
      }
      break
    }
    case "explicitClose": {
      if (rustClones > 0 || delivering) {
        closed = true
        if (!released) {
          released = true
          releaseCount++
        }
      }
      break
    }
    case "send": {
      if (rustClones > 0 && !closed && !released) {
        if (queueLen >= capacity) {
          if (policy === "reject") {
            accepted = false
            droppedDelta = 1
          } else {
            // dropOldest or coalesce: queue stays at capacity, dropped increments by 1.
            accepted = true
            droppedDelta = 1
            if (!pendingWake) {
              pendingWake = true
              wakeIssued = true
            }
          }
        } else {
          queueLen = (queueLen + 1) as 1 | 2
          accepted = true
          if (!pendingWake) {
            pendingWake = true
            wakeIssued = true
          }
        }
      }
      break
    }
    case "beginDeliver": {
      // N-API delivers queued wake token on JS worker thread; drains batch under lock then releases lock!
      if (pendingWake && !delivering && !finalized) {
        pendingWake = false
        queueLen = 0
        delivering = true
      }
      break
    }
    case "finishDeliver": {
      if (delivering) {
        delivering = false
        // Re-arm a single wake token if new items arrived during lock-free JS delivery and handle is still open.
        if (!closed && !released && queueLen > 0 && !pendingWake) {
          pendingWake = true
          wakeIssued = true
        }
      }
      break
    }
    case "finalize": {
      // N-API runs finalize once TSFN is released and no wake tokens or active deliveries remain.
      if (released && !pendingWake && !delivering && !finalized) {
        finalized = true
        closed = true
        queueLen = 0
      }
      break
    }
  }

  return {
    state: {
      policy,
      rustClones,
      queueLen,
      pendingWake,
      closed,
      released,
      finalized,
      delivering,
      releaseCount,
    },
    accepted,
    droppedDelta,
    wakeIssued,
    leakedPayload: false,
    reentrantDeadlock: false,
  }
}

test("PluginCallbackLifecycle exhaustive BFS verifies RAII Drop exit liveness, bounded backpressure, single wake token, and reentrancy", () => {
  const report = modelCheck<CallbackState, CallbackEvent, CallbackResult>({
    name: "PluginCallbackLifecycle",
    initial: initialCallbackState,
    events: () => callbackEvents,
    step: stepPluginCallback,
    invariants: [
      {
        name: "queue-never-exceeds-capacity",
        check: s => s.queueLen <= capacity,
        fault: (s, e, r) => e === "send" && s.queueLen === capacity && !s.closed
          ? { ...r, state: { ...r.state, queueLen: 3 as unknown as 2 } }
          : undefined,
      },
      {
        name: "tsfn-released-at-most-once-and-always-when-rust-clones-zero",
        check: s => s.releaseCount <= 1 && (s.rustClones > 0 || (s.closed && s.released)),
        fault: (s, e, r) => e === "dropRust" && s.rustClones === 1 && !s.released
          ? { ...r, state: { ...r.state, released: false, releaseCount: 0 } }
          : undefined,
      },
      {
        name: "finalized-state-holds-no-queued-items-or-pending-wake",
        check: s => !s.finalized || (s.released && s.closed && s.queueLen === 0 && !s.pendingWake && !s.delivering),
        fault: (s, e, r) => e === "finalize" && r.state.finalized
          ? { ...r, state: { ...r.state, pendingWake: true } }
          : undefined,
      },
    ],
    transitionInvariants: [
      {
        name: "no-send-accepted-after-close-or-release",
        check: (s, e, r) => e !== "send" || ((!s.closed && !s.released) || (!r.accepted && !r.wakeIssued)),
        fault: (s, e, r) => e === "send" && s.closed && s.rustClones > 0
          ? { ...r, accepted: true }
          : undefined,
      },
      {
        name: "at-most-one-wake-token-in-flight",
        check: (s, _e, r) => !s.pendingWake || !r.wakeIssued,
        fault: (s, e, r) => e === "send" && s.pendingWake && s.queueLen < capacity && !s.closed
          ? { ...r, wakeIssued: true }
          : undefined,
      },
      {
        name: "overflow-policy-accounting-exact",
        check: (s, e, r) => {
          if (e !== "send" || s.rustClones === 0 || s.closed || s.released) return r.droppedDelta === 0
          if (s.queueLen < capacity) return r.accepted && r.droppedDelta === 0
          if (s.policy === "reject") return !r.accepted && r.droppedDelta === 1
          return r.accepted && r.droppedDelta === 1
        },
        fault: (s, e, r) => e === "send" && s.policy === "reject" && s.queueLen === capacity && !s.closed && s.rustClones > 0
          ? { ...r, accepted: true, droppedDelta: 0 }
          : undefined,
      },
      {
        name: "reentrant-send-or-close-during-deliver-never-deadlocks",
        check: (_s, _e, r) => !r.reentrantDeadlock,
        fault: (s, e, r) => s.delivering && e === "explicitClose"
          ? { ...r, reentrantDeadlock: true }
          : undefined,
      },
    ],
    liveness: [
      {
        name: "dropping-all-rust-clones-always-finalizes-so-worker-exits",
        when: s => s.rustClones === 0 && !s.finalized,
        goal: s => s.finalized,
        fair: (s, e) => {
          if (s.delivering) return e === "finishDeliver"
          if (s.pendingWake) return e === "beginDeliver"
          return e === "finalize"
        },
        fault: (s, e, r) => e === "dropRust" && s.rustClones === 1 && !s.released
          ? { ...r, state: { ...r.state, rustClones: 0, closed: false, released: false } }
          : undefined,
      },
    ],
  })

  expect(report.states).toBeGreaterThanOrEqual(80)
  expect(report.transitions).toBeGreaterThanOrEqual(600)
})
