import { describe, expect, test } from "bun:test"
import { Col, Overlay, Rect, createOverlayAnchor, createSignal, rawColor } from "../../src/index"
import { FrameWork, joinWork } from "../../src/runtime/invalidation"
import {
  FrameScheduler,
  stepFrameScheduler,
  type FrameSchedulerEffect,
  type FrameSchedulerEvent,
  type FrameSchedulerState,
  type FrameSchedulerStep,
} from "../../src/runtime/frame-scheduler"
import { createScene } from "../../src/runtime/scene"
import { fallbackTheme } from "../../src/render/theme"
import { HeadlessInput } from "../../../testing/src/input"
import { headlessResources } from "../../../testing/src/resources"
import { headlessText } from "../../../testing/src/text"
import { shrinkTrace, verifySemilattice } from "./laws"
import { finiteTransitionBasis, modelCheck } from "./model-checker"

// A typed record makes a new state, input or output fail typechecking until it is enumerated.
function members<T extends string>(set: Record<T, 1>): T[] { return Object.keys(set) as T[] }
const states = members<FrameSchedulerState>({ idle: 1, scheduled: 1, running: 1, rerun: 1, stopping: 1, disposed: 1 })
const events = members<FrameSchedulerEvent>({ wake: 1, request: 1, frame: 1, complete: 1, "complete-more": 1, dispose: 1 })
const effects = members<FrameSchedulerEffect>({ none: 1, schedule: 1, run: 1, revoke: 1, cleanup: 1 })
const inFrame = (s: FrameSchedulerState) => s === "running" || s === "rerun"
const completes = (e: FrameSchedulerEvent) => e === "complete" || e === "complete-more"

describe("FrameScheduler formal verification", () => {
  test("exhaustive BFS and independent transition laws over production stepFrameScheduler", () => {
    const outcomes = states.flatMap(state => effects.map(effect => ({ state, effect })))
    const laws = finiteTransitionBasis(states, events, outcomes, stepFrameScheduler, [
      {
        name: "slot-balance-and-coalescing",
        check(s, e, { state, effect }) {
          const due = (s === "idle" && (e === "wake" || e === "request")) ||
            (inFrame(s) && completes(e) && (s === "rerun" || e === "complete-more"))
          const change = Number(state === "scheduled") - Number(s === "scheduled")
          return (effect === "schedule") === due &&
            (effect === "revoke") === (s === "scheduled" && e === "dispose") &&
            change === Number(effect === "schedule") - Number(effect === "run" || effect === "revoke")
        },
      }, {
        name: "only-admitted-delivery-enters-a-frame",
        check(s, e, { state, effect }) {
          const starts = s === "scheduled" && e === "frame"
          const continues = inFrame(s) && !completes(e) && e !== "dispose"
          return (effect === "run") === starts && inFrame(state) === (starts || continues)
        },
      }, {
        name: "only-explicit-requests-survive-in-a-running-frame",
        check: (s, e, { state }) => !inFrame(state) || (state === "rerun") === (s === "rerun" || e === "request"),
      }, {
        name: "stop-is-immediate-and-cleanup-occurs-once-at-unwind",
        check(s, e, { state, effect }) {
          const closed = s === "disposed" || s === "stopping" || e === "dispose"
          const unwinding = (inFrame(s) && e === "dispose") || (s === "stopping" && !completes(e))
          return (state === "stopping") === unwinding && (state === "disposed") === (closed && !unwinding) &&
            (effect === "cleanup" || effect === "revoke") === (state === "disposed" && s !== "disposed")
        },
      },
    ])
    const stats = modelCheck<FrameSchedulerState, FrameSchedulerEvent, FrameSchedulerStep>({
      name: "FrameScheduler", initial: "idle", events: () => events, step: stepFrameScheduler,
      transitionInvariants: laws,
      liveness: [{
        name: "quiescence-under-fair-host-progress",
        goal: s => s === "idle" || s === "disposed",
        fair: (s, e) => s === "scheduled" ? e === "frame" : e === "complete",
        fault: (s, e) => s === "running" && e === "complete" ? stepFrameScheduler(s, "complete-more") : undefined,
      }],
    })
    expect(stats.states).toBe(states.length)
    expect(stats.transitions).toBe(states.length * events.length)
    // Every pair of reachable states has a one-event distinguishing suffix.
    const signatures = states.map(s => events.map(e => stepFrameScheduler(s, e).effect).join())
    expect(new Set(signatures).size).toBe(states.length)
  })

  test("a throwing cancel still cleans up exactly once", () => {
    let cleanupAfterCancelThrow = 0
    const throwingScheduler = new FrameScheduler({
      requestFrame() {
        return () => { throw new Error("cancel boom") }
      },
      onFrame: () => false,
      onCleanup() {
        cleanupAfterCancelThrow++
      },
    })
    throwingScheduler.request()
    expect(() => throwingScheduler.dispose()).toThrow("cancel boom")
    expect(cleanupAfterCancelThrow).toBe(1)
    expect(throwingScheduler.isDisposed).toBe(true)
    // Idempotent second dispose does nothing.
    throwingScheduler.dispose()
    expect(cleanupAfterCancelThrow).toBe(1)
  })

  test("finite synchronous chains use one registration at a time and settle before request returns", () => {
    for (const explicit of [false, true]) for (const count of [1, 2, 10_000]) {
      let depth = 0, peak = 0, frames = 0, registrations = 0, cancellations = 0, cleanups = 0
      const scheduler = new FrameScheduler({
        requestFrame(deliver) {
          if (registrations >= count) throw new Error("extra frame")
          peak = Math.max(peak, ++depth)
          try { deliver(++registrations) } finally { depth-- }
          return () => { cancellations++ }
        },
        onFrame(now) {
          if (now !== ++frames) throw new Error("unexpected delivery " + now)
          scheduler.wake()
          if (frames === count) return false
          if (explicit) scheduler.request()
          return !explicit
        },
        onCleanup() { cleanups++ },
      })
      scheduler.request()
      expect({ frames, registrations, depth, peak }).toEqual({ frames: count, registrations: count, depth: 0, peak: 1 })
      scheduler.dispose()
      expect([cancellations, cleanups]).toEqual([0, 1])
    }
  })

  test("delivery stays synchronous, registration never nests and only an undelivered token can be revoked", () => {
    // For each of four deliveries vary both the handoff and the reason for continuing.
    // Every history ends with one deferred request. Stale callbacks straddle each handoff.
    for (let sync = 0; sync < 16; sync++) for (let explicit = 0; explicit < 16; explicit++) {
      const log: string[] = []
      const callbacks: ((now: number) => void)[] = []
      const scheduler = new FrameScheduler({
        requestFrame(deliver) {
          const id = callbacks.push(deliver) - 1
          log.push("begin" + id)
          if (id > 4) throw new Error("unexpected extra registration")
          for (let i = 0; i < id; i++) callbacks[i](-1)
          if (sync & (1 << id)) {
            deliver(id)
            deliver(-1)
          }
          log.push("end" + id)
          return () => { log.push("cancel" + id); deliver(-1) }
        },
        onFrame(id) {
          log.push("frame" + id)
          scheduler.wake()
          if (!(explicit & (1 << id))) return true
          scheduler.request()
          scheduler.request()
          return false
        },
        onCleanup() { log.push("cleanup") },
      })
      scheduler.request()
      const expected: string[] = []
      for (let id = 0; id < 4; id++) {
        expected.push("begin" + id)
        if (sync & (1 << id)) {
          expected.push("frame" + id, "end" + id)
        } else {
          expected.push("end" + id, "frame" + id)
          callbacks[id](id)
        }
      }
      scheduler.dispose()
      for (const callback of callbacks) callback(-1)
      expect(log).toEqual([...expected, "begin4", "end4", "cancel4", "cleanup"])
    }
  })

  test("revocation during registration distinguishes a consumed callback from a pending token", () => {
    for (const stop of ["before", "before-delivery", "running", "after"] as const) {
      const log: string[] = []
      const scheduler = new FrameScheduler({
        requestFrame(deliver) {
          if (log.length) throw new Error("nested registration")
          if (stop === "before" || stop === "before-delivery") scheduler.dispose()
          if (stop !== "before") deliver(1)
          if (stop === "after") scheduler.dispose()
          expect(scheduler.isDisposed).toBe(true)
          log.push("return")
          return () => { log.push("cancel") }
        },
        onFrame() {
          scheduler.request()
          if (stop === "running") scheduler.dispose()
          log.push("unwind")
          return true
        },
        onCleanup() { log.push("cleanup") },
      })
      scheduler.request()
      scheduler.dispose()
      expect(log).toEqual(stop === "before" ? ["return", "cancel", "cleanup"]
        : stop === "before-delivery" ? ["return", "cleanup"] : ["unwind", "cleanup", "return"])
    }
  })

  test("a failed registration finishes exactly the cleanup deferred by revocation", () => {
    for (const order of ["undelivered", "revoked-first", "delivered-first"] as const) {
      const cause = new Error("registration")
      const log: string[] = []
      const scheduler = new FrameScheduler({
        requestFrame(deliver) {
          if (order === "delivered-first") deliver(1)
          scheduler.dispose()
          if (order === "revoked-first") deliver(2)
          log.push("throw")
          throw cause
        },
        onFrame() { log.push("frame"); return true },
        onCleanup() { log.push("cleanup") },
      })
      expect(() => scheduler.request()).toThrow(cause)
      scheduler.dispose()
      expect(log).toEqual(order === "delivered-first" ? ["frame", "cleanup", "throw"] : ["throw", "cleanup"])
    }
  })

  test("a host can request again after synchronous delivery and before returning the old handle", () => {
    const log: string[] = []
    let registrations = 0
    const scheduler = new FrameScheduler({
      requestFrame(deliver) {
        const id = ++registrations
        deliver(id)
        if (id === 1) {
          scheduler.request()
          scheduler.wake()
          deliver(-1)
        }
        log.push("return" + id)
        return () => { log.push("cancel") }
      },
      onFrame(id) { log.push("frame" + id); return false },
      onCleanup() { log.push("cleanup") },
    })
    scheduler.request()
    scheduler.dispose()
    expect(log).toEqual(["frame1", "return1", "frame2", "return2", "cleanup"])
  })

  test("an exception from a synchronous error handler escapes the registration exactly once", () => {
    const cause = new Error("frame")
    const handler = new Error("handler")
    const log: unknown[] = []
    const scheduler = new FrameScheduler({
      requestFrame(deliver) { deliver(1); return () => { log.push("cancel") } },
      onFrame() { throw cause },
      onCleanup() { log.push("cleanup") },
      onError(error) { log.push(error); throw handler },
    })
    expect(() => scheduler.request()).toThrow(handler)
    scheduler.dispose()
    expect(log).toEqual(["cleanup", cause])
  })

  test("a failed frame or registration cannot leave a follow-up without a host token", () => {
    for (const phase of ["sync", "async", "after-delivery", "next-registration"] as const) {
      const cause = new Error(phase)
      const log: unknown[] = []
      let pending: ((now: number) => void) | undefined
      let count = 0
      const scheduler = new FrameScheduler({
        requestFrame(deliver) {
          if (++count > 1) throw cause
          if (phase === "async") pending = deliver
          else deliver(1)
          if (phase === "after-delivery") throw cause
          return () => { log.push("cancel") }
        },
        onFrame() {
          log.push("frame")
          scheduler.request()
          if (phase === "sync" || phase === "async") throw cause
          return false
        },
        onCleanup() { log.push("cleanup") },
        onError(error) { log.push(error) },
      })
      scheduler.request()
      pending?.(1)
      scheduler.request()
      expect(scheduler.isDisposed).toBe(true)
      expect(log).toEqual(["frame", "cleanup", cause])
      expect(count).toBe(phase === "next-registration" ? 2 : 1)
    }
  })

  test("Scene liveness: requestFrame() inside onFrame, onContentSize, and onOverlaySurface is never lost", () => {
    for (const hook of ["onFrame", "onContentSize", "onOverlaySurface"] as const) {
      let width = 100
      let pending: ((now: number) => void) | undefined
      const sampledWidths: number[] = []
      let triggered = false
      const resources = headlessResources()
      let scene!: ReturnType<typeof createScene>

      const triggerResize = () => {
        if (triggered) return
        triggered = true
        width = 200
        scene.requestFrame()
      }

      scene = createScene({
        ...resources,
        presenter: {
          ...resources.presenter,
          render(frame) {
            sampledWidths.push(frame.size.width)
            return {
              orderWrites: 0, instanceWrites: 0, rectWrites: 0, anchorWrites: 0, textureUploads: 0,
              drawCalls: frame.batches.length,
            }
          },
        },
        text: headlessText,
        theme: { get: () => fallbackTheme },
        viewport: () => ({ width, height: 100, scale: 1 }),
        requestFrame(cb) {
          pending = cb
          return () => { if (pending === cb) pending = undefined }
        },
        connectInput(interaction) {
          return new HeadlessInput(interaction, () => ({ width, height: 100, scale: 1 }), headlessText, () => {})
        },
        onFrame: hook === "onFrame" ? triggerResize : undefined,
        onContentSize: hook === "onContentSize" ? triggerResize : undefined,
        onOverlaySurface: hook === "onOverlaySurface" ? triggerResize : undefined,
        onError(error) { throw error },
      })

      scene.update(() =>
        Col({
          width: "100%",
          height: 50,
          children: [
            Rect({ width: 40, height: 20, style: { fill: rawColor("#ffffff") } }),
            ...(hook === "onOverlaySurface"
              ? [Overlay({
                  open: true,
                  placement: { kind: "absolute", x: 10, y: 10 },
                  width: 20,
                  children: Rect({ width: 20, height: 20, style: { fill: rawColor("#ff0000") } }),
                })]
              : []),
          ],
        }),
      )

      let steps = 0
      while (pending && steps < 10) {
        const cb = pending
        pending = undefined
        cb(steps * 16)
        steps++
      }

      expect(triggered).toBe(true)
      expect(sampledWidths).toEqual([100, 200])
      expect(pending).toBeUndefined()
      scene.dispose()
    }
  })

  test("Scene safety: dispose() inside onOverlaySurface / onFrame / onDismiss never calls presenter.render() or post-dispose hooks", () => {
    for (const disposeAt of ["onOverlaySurface", "onFrame", "onDismiss"] as const) {
      let pending: ((now: number) => void) | undefined
      const events: string[] = []
      const [showAnchor, setShowAnchor] = createSignal(true)
      const anchorRef = createOverlayAnchor()
      const resources = headlessResources()
      let scene!: ReturnType<typeof createScene>

      scene = createScene({
        ...resources,
        presenter: {
          ...resources.presenter,
          render(frame) {
            events.push("presenter.render")
            return {
              orderWrites: 0, instanceWrites: 0, rectWrites: 0, anchorWrites: 0, textureUploads: 0,
              drawCalls: frame.batches.length,
            }
          },
          dispose() {
            events.push("presenter.dispose")
          },
        },
        text: headlessText,
        theme: { get: () => fallbackTheme },
        viewport: () => ({ width: 200, height: 100, scale: 1 }),
        requestFrame(cb) {
          pending = cb
          return () => { if (pending === cb) pending = undefined }
        },
        connectInput(interaction) {
          return new HeadlessInput(interaction, () => ({ width: 200, height: 100, scale: 1 }), headlessText, () => {})
        },
        onOverlaySurface() {
          events.push("onOverlaySurface")
          if (disposeAt === "onOverlaySurface") scene.dispose()
        },
        onFrame() {
          events.push("onFrame")
          if (disposeAt === "onFrame") scene.dispose()
        },
        onContentSize() {
          events.push("onContentSize")
        },
        onError(error) { throw error },
      })

      scene.update(() =>
        Col({
          width: "100%",
          height: 80,
          children: [
            () => showAnchor() ? Rect({ width: 40, height: 20, anchorRef, style: { fill: rawColor("#fff") } }) : null,
            Overlay({
              open: true,
              placement: { kind: "anchor", anchor: anchorRef },
              width: 30,
              onDismiss() {
                events.push("onDismiss")
                if (disposeAt === "onDismiss") scene.dispose()
              },
              children: Rect({ width: 30, height: 20, style: { fill: rawColor("#f00") } }),
            }),
          ],
        }),
      )

      const flush = (t: number) => {
        const cb = pending
        pending = undefined
        cb?.(t)
      }

      flush(0)
      if (disposeAt === "onDismiss") {
        events.length = 0
        setShowAnchor(false)
        flush(16)
      }

      const disposedIdx = events.indexOf("presenter.dispose")
      expect(disposedIdx).toBeGreaterThanOrEqual(0)
      // Strict Safety invariant: zero presenter/callback events after presenter.dispose!
      expect(events.slice(disposedIdx + 1)).toEqual([])
      expect(pending).toBeUndefined()
    }
  })

  test("FrameWork satisfies Join-Semilattice laws and shrinkTrace reduces failing traces to minimal counterexamples", () => {
    const levels = [FrameWork.None, FrameWork.Layout, FrameWork.ContentPaint, FrameWork.Layout | FrameWork.ContentPaint]
    verifySemilattice("FrameWork", levels, joinWork, Object.is, FrameWork.None)

    const noisyTrace = Array.from({ length: 60 }, (_, i) => i)
    const minimal = shrinkTrace(noisyTrace, cand => cand.includes(13) && cand.includes(47))
    expect(minimal).toEqual([13, 47])
  })
})
