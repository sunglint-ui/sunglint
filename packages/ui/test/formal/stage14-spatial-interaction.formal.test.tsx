import { describe, expect, test } from "bun:test"
import { Col, Rect, Row, ScrollView, rawColor } from "../../src/index"
import { SceneFocus } from "../../src/input/focus"
import {
  initialFocusModelState,
  publishedFocus,
  stepFocusModel,
  type FocusModelEvent,
  type FocusModelState,
} from "../../src/input/focus-state"
import type { PointerTarget } from "../../src/input/interaction"
import { PointerSession } from "../../src/input/pointer-session"
import {
  capturedButtonForPointer,
  capturedPointerButton,
  capturedPointerId,
  idlePointerCapture,
  isPointerCaptured,
  stepPointerCapture,
  type PointerCaptureEvent,
  type PointerCaptureState,
  type PointerCaptureStep,
} from "../../src/input/pointer-state"
import { fallbackTheme } from "../../src/render/theme"
import { FineTree } from "../../src/runtime/fine-tree"
import { createScene } from "../../src/runtime/scene"
import type { HostNode, OverlayNode } from "../../src/runtime/tree-nodes"
import { HeadlessInput } from "../../../testing/src/input"
import { headlessResources } from "../../../testing/src/resources"
import { headlessText } from "../../../testing/src/text"
import { modelCheck } from "./model-checker"

describe("Stage 14 Spatial Monoid & Interaction Formal Verification", () => {
  test("exhaustive BFS safety + Tarjan SCC liveness over production stepPointerCapture", () => {
    interface TrackedState {
      readonly capture: PointerCaptureState
      /** Bitmask of pointer IDs currently captured at the host surface (bit 1 -> id 1, bit 2 -> id 2). */
      readonly hostMask: number
    }

    const actions: readonly PointerCaptureEvent[] = [
      { type: "begin-single", pointerId: 1, button: 0, touchScrollActive: false, hasTarget: true },
      { type: "begin-single", pointerId: 1, button: 1, touchScrollActive: false, hasTarget: true },
      { type: "begin-single", pointerId: 2, button: 0, touchScrollActive: true, hasTarget: false },
      { type: "begin-single", pointerId: 2, button: 0, touchScrollActive: false, hasTarget: false },
      { type: "handoff-touch-scroll", pointerId: 1 },
      { type: "handoff-touch-scroll", pointerId: 2 },
      { type: "begin-touch-pair", idA: 1, idB: 2 },
      { type: "end-single", pointerId: 1, button: 0 },
      { type: "end-single", pointerId: 1, button: 1 },
      { type: "end-single", pointerId: 2, button: 0 },
      { type: "end-touch-finger", pointerId: 1, phase: "end" },
      { type: "end-touch-finger", pointerId: 2, phase: "end" },
      { type: "cancel-pointer", pointerId: 1 },
      { type: "cancel-pointer", pointerId: 2 },
      { type: "cancel-all" },
      { type: "dispose" },
    ]

    const expectedMask = (s: PointerCaptureState): number => {
      switch (s.kind) {
        case "single":
        case "touch-residual":
          return 1 << s.pointerId
        case "touch-pair":
          return (1 << s.idA) | (1 << s.idB)
        default:
          return 0
      }
    }

    function observe(s: TrackedState, step: PointerCaptureStep) {
      let hostMask = s.hostMask
      let doubleRelease = false
      for (const eff of step.effects) {
        if (eff.kind === "capture-host-pointer") hostMask |= 1 << eff.pointerId
        if (eff.kind === "release-host-pointer") {
          const bit = 1 << eff.pointerId
          if (!(hostMask & bit)) doubleRelease = true
          hostMask &= ~bit
        }
      }
      const capture = step.state
      const pointers = [1, 2].map(id => ({
        id, captured: isPointerCaptured(capture, id), button: capturedButtonForPointer(capture, id),
      }))
      return {
        state: { capture, hostMask }, effects: step.effects, accepted: step.accepted, doubleRelease,
        pointers, primary: capturedPointerId(capture), button: capturedPointerButton(capture),
      }
    }
    const result = modelCheck<TrackedState, PointerCaptureEvent, ReturnType<typeof observe>>({
      name: "PointerCapture",
      initial: { capture: idlePointerCapture, hostMask: 0 },
      events: () => actions,
      step: (s, event) => observe(s, stepPointerCapture(s.capture, event)),
      invariants: [
        {
          name: "exact-host-capture-balance",
          check: s => s.hostMask === expectedMask(s.capture),
          fault: (s, e, r) => e.type === "begin-single" && r.accepted
            ? observe(s, { state: r.state.capture, accepted: true, effects: [] }) : undefined,
        },
      ],
      transitionInvariants: [
        {
          name: "query-helpers-agree-with-capture-mask",
          check: (_s, _e, { state: { capture, hostMask }, pointers, primary, button }) => {
            const first = capture.kind === "touch-pair" ? capture.idA
              : "pointerId" in capture ? capture.pointerId : undefined
            const expectedButton = !hostMask ? undefined : capture.kind === "single" ? capture.button : 0
            return primary === first && button === expectedButton && pointers.every(p => {
              const held = !!(hostMask & (1 << p.id))
              return p.captured === held && p.button === (held ? expectedButton : undefined)
            })
          },
          fault: (_s, _e, r) => r.state.capture.kind === "single" ? { ...r, button: 0 } : undefined,
        },
        {
          name: "no-double-release",
          check: (_s, _e, r) => !r.doubleRelease,
          fault: (s, e, r) => e.type === "end-single" && r.accepted
            ? observe(s, { state: r.state.capture, accepted: true, effects: [...r.effects, ...r.effects] }) : undefined,
        },
        {
          name: "no-capture-while-disposed",
          check: (_s, _e, r) => r.state.capture.kind !== "disposed" || !r.effects.some(x => x.kind === "capture-host-pointer"),
          fault: (s, e, r) => e.type === "dispose"
            ? observe(s, { state: r.state.capture, accepted: true, effects: [{ kind: "capture-host-pointer", pointerId: 1 }] })
            : undefined,
        },
        {
          name: "disposed-is-strictly-absorbing",
          check: (s, _e, r) => s.capture.kind !== "disposed" ||
            (!r.accepted && !r.effects.length && r.state.capture.kind === "disposed" && !r.state.hostMask),
          fault: (s, _e, r) => s.capture.kind === "disposed" ? { ...r, accepted: true } : undefined,
        },
        {
          name: "scroll-handoff-cancels-the-previous-target-once",
          check: ({ capture }, e, r) => {
            if (e.type !== "handoff-touch-scroll") return true
            const handoff = capture.kind === "single" && capture.pointerId === e.pointerId && !capture.touchScrollActive
            const cancel = handoff && capture.hasTarget
            return r.accepted === handoff && r.effects.length === Number(cancel) &&
              (!cancel || (r.effects[0].kind === "cancel-single-target" && r.effects[0].pointerId === e.pointerId))
          },
          fault: (_s, e, r) => e.type === "handoff-touch-scroll" ? { ...r, effects: [] } : undefined,
        },
      ],
      liveness: [{
        name: "all-captures-drain-to-idle-or-disposed-under-release-events",
        goal: s => s.capture.kind === "idle" || s.capture.kind === "disposed",
        fair: ({ capture }, e) => {
          if (e.type === "cancel-all") return true
          if (e.type === "end-single") return capture.kind === "single" &&
            e.pointerId === capture.pointerId && e.button === capture.button
          return e.type === "end-touch-finger" && capture.kind !== "single" && !!(expectedMask(capture) & (1 << e.pointerId))
        },
        fault: (s, e) => e.type === "cancel-all"
          ? observe(s, { state: s.capture, effects: [], accepted: false }) : undefined,
      }],
    })

    expect(result.states).toBeGreaterThan(8)
    expect(result.controls).toHaveLength(7)
    expect(result.transitions).toBeGreaterThan(80)
  })

  test("exhaustive BFS safety + Tarjan SCC liveness over production stepFocusModel", () => {
    const allowedSubsets: ReadonlySet<number>[] = [
      new Set(),
      new Set([1]),
      new Set([2]),
      new Set([1, 2]),
    ]
    const modalStacks: readonly (readonly number[])[] = [[], [10], [10, 20], [20]]

    const actions: FocusModelEvent<number, number>[] = [
      { type: "focus", entry: 1, origin: "pointer" },
      { type: "focus", entry: 2, origin: "keyboard" },
      { type: "focus", entry: undefined },
      { type: "blur", entry: 1 },
      { type: "blur", entry: 2 },
      { type: "remove", entry: 1 },
      { type: "remove", entry: 2 },
      { type: "activate", entry: 1 },
      { type: "activate" },
      { type: "keyboard" },
      { type: "surface-blur" },
      { type: "dispose" },
    ]
    for (const allowed of allowedSubsets) {
      const candidates = { canFocus: (e: number) => allowed.has(e), first: () => allowed.values().next().value }
      for (const bit of [false, true]) {
        actions.push({ type: "surface-focus", candidates, suppressDefault: bit })
        for (const modals of modalStacks) actions.push({ type: "reconcile", modals, candidates, surfaceFocused: () => bit })
      }
    }

    type Focus = FocusModelState<number, number>
    type Action = FocusModelEvent<number, number>
    function observe(step: ReturnType<typeof stepFocusModel<number, number>>) {
      return { ...step, published: publishedFocus(step.state, true), unfocused: publishedFocus(step.state, false) }
    }
    const result = modelCheck<Focus, Action, ReturnType<typeof observe>>({
      name: "FocusSession",
      initial: initialFocusModelState,
      // Missing and explicitly undefined slots represent the same empty entry.
      normalize: s => s.kind === "disposed" ? s : {
        kind: "active", active: s.active, blurred: s.blurred, keyboard: s.keyboard,
        modals: s.modals.map(({ node, restore }) => ({ node, restore })),
      },
      events: () => actions,
      formatEvent: e => "candidates" in e ? JSON.stringify({
        ...e, candidates: [1, 2].filter(e.candidates.canFocus),
        surfaceFocused: e.type === "reconcile" ? e.surfaceFocused() : undefined,
      }) : JSON.stringify(e),
      step: (s, e) => observe(stepFocusModel(s, e)),
      invariants: [{
        name: "unique-modal-stack-frames",
        check: s => new Set(s.modals.map(f => f.node)).size === s.modals.length,
        fault: (_s, e, r) => e.type === "reconcile" && r.state.kind === "active" && r.state.modals.length
          ? { ...r, state: { ...r.state, modals: [r.state.modals[0], r.state.modals[0]] } } : undefined,
      }],
      transitionInvariants: [
        {
          name: "unpublished-when-surface-blurred",
          check: (_s, _e, r) => r.unfocused === undefined,
          fault: (_s, _e, r) => ({ ...r, unfocused: r.published }),
        },
        {
          name: "published-matches-active-when-present",
          check: (_s, _e, { state, published }) =>
            published === (state.kind === "active" && !state.blurred ? state.active : undefined),
          fault: (_s, _e, r) => ({ ...r, published: r.state.active }),
        },
        {
          name: "disposed-is-strictly-absorbing",
          check: (s, _e, r) => s.kind !== "disposed" || (r.state.kind === "disposed" && !r.effects.length),
          fault: (s, e, r) => s.kind === "disposed" && e.type === "focus" ? { ...r, effects: ["focus-surface"] } : undefined,
        },
        {
          name: "remove-scrubs-active-and-modal-restore-slots",
          check: (_s, e, { state }) => e.type !== "remove" || state.kind === "disposed" ||
            (state.active !== e.entry && state.modals.every(f => f.restore !== e.entry)),
          fault: (s, e, r) => e.type === "remove" && s.kind === "active" && r.state.kind === "active"
            ? { ...r, state: { ...r.state, modals: s.modals } } : undefined,
        },
        {
          name: "popping-a-modal-suffix-restores-its-outermost-entry",
          check: (s, e, { state }) => {
            if (e.type !== "reconcile" || s.kind === "disposed" || e.modals.length >= s.modals.length ||
                !e.modals.every((node, i) => s.modals[i].node === node)) return true
            const saved = s.modals[e.modals.length].restore
            const valid = saved !== undefined && e.candidates.canFocus(saved)
            const expected = e.modals.length ? (valid ? saved : e.candidates.first())
              : valid && e.surfaceFocused() ? saved : undefined
            return state.kind === "active" && state.active === expected
          },
          fault: (s, e, r) => s.kind === "active" && e.type === "reconcile" && !e.modals.length &&
            s.modals.length > 1 && r.state.kind === "active" && e.surfaceFocused()
            ? observe({ ...r, state: { ...r.state, active: s.modals.at(-1)?.restore } }) : undefined,
        },
      ],
      liveness: [{
        name: "drains-to-disposed-or-clean-empty-state",
        goal: s => s.kind === "disposed" || (!s.modals.length && s.active === undefined),
        fair: (s, e) => s.modals.length
          ? e.type === "reconcile" && !e.modals.length && !e.surfaceFocused() && e.candidates.first() === undefined
          : e.type === "remove" && e.entry === s.active,
        fault: (s, e, r) => e.type === "remove" ? observe({ ...r, state: s }) : undefined,
      }],
    })

    expect(result.states).toBeGreaterThan(20)
    expect(result.controls).toHaveLength(7)
    expect(result.transitions).toBeGreaterThan(500)
  })

  test("surface acknowledgement can reject, remove or dispose the proposed target", () => {
    for (const action of ["accept", "reject", "remove", "dispose"]) {
      const node = { spec: { kind: "rect", props: {} } } as HostNode
      let focused = false
      const calls: boolean[] = []
      const focus: SceneFocus = new SceneFocus({
        isFocused: () => focused,
        focus() { focused = action !== "reject"; if (focused) focus.surfaceFocused() },
        blur() { focused = false },
      }, {
        focusOrder: () => [node], focusAllowed: () => true, overlayKeyDown() {}, overlayBlur() {}, contextMenuFor: () => false,
      })
      focus.register(node, {
        setFocused(next) {
          calls.push(next)
          if (!next) return
          if (action === "dispose") focus.dispose()
          if (action === "remove") focus.remove(node)
        },
      })
      expect(focus.focusNode(node)).toBe(action === "accept")
      expect(focus.focusedNode()).toBe(action === "accept" ? node : undefined)
      expect(calls).toEqual(action === "accept" ? [true] : [true, false])
      expect(focused).toBe(action === "accept")
      focus.dispose()
    }
  })

  test("a superseded activation cannot blur a target which never received focus", () => {
    for (const interrupt of ["dispose", "remove", "redirect"]) {
      const [a, b, c] = [0, 1, 2].map(id => ({ spec: { kind: "rect", props: { id } } }) as HostNode)
      const calls: string[] = []
      const focus = new SceneFocus({ isFocused: () => true, focus() {}, blur() {} }, {
        focusOrder: () => [a, b, c], focusAllowed: () => true, overlayKeyDown() {}, overlayBlur() {}, contextMenuFor: () => false,
      })
      focus.register(a, {
        setFocused(next) {
          calls.push("a:" + next)
          if (next) return
          if (interrupt === "dispose") focus.dispose()
          else if (interrupt === "remove") focus.remove(b)
          else focus.focusNode(c)
        },
      })
      focus.register(b, { setFocused(next) { calls.push("b:" + next) } })
      focus.register(c, { setFocused(next) { calls.push("c:" + next) } })
      focus.focusNode(a)
      focus.focusNode(b)
      expect(focus.focusedNode()).toBe(interrupt === "redirect" ? c : undefined)
      focus.dispose()
      expect(calls).toEqual(["a:true", "a:false", ...(interrupt === "redirect" ? ["c:true", "c:false"] : [])])
    }
  })

  test("host capture is transactional under refusal, cancellation and reentrant disposal", () => {
    const state = { buttons: 1, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false }
    for (const faultId of [1, 2]) {
      for (const fault of ["reject", "dispose", "cancel", "throw", "none"]) {
        const owned = new Set<number>()
        const gestures: string[] = []
        let cancelled = 0
        const target: PointerTarget = {
          interaction: {} as PointerTarget["interaction"],
          acceptsButton: () => true,
          pointerHandler: () => e => { if (e.type === "cancel") cancelled++ },
          focusOnPress: () => false, prepareClick: () => undefined, allowed: () => true,
          locate: position => ({ position, size: { width: 100, height: 100 }, inside: true }),
        }
        let faulted = false
        const session = new PointerSession({
          hitTest: () => target, outsidePointerDown: () => false,
          hitPath: () => [{
            node: {} as HostNode, isSelection: false,
            locate: target.locate, allowed: target.allowed,
            dispatchGesture: event => gestures.push(event.phase),
          }],
        }, {
          contains: () => true,
          capturePointer(id) {
            expect(owned.has(id)).toBe(false)
            if (!faulted && id === faultId) {
              faulted = true
              if (fault === "reject") return false
              if (fault === "throw") throw new Error("host refused")
              if (fault === "dispose") session.dispose()
              if (fault === "cancel") session.cancel()
            }
            owned.add(id)
            return true
          },
          releasePointer(id) { expect(owned.delete(id)).toBe(true) },
        })
        const down = (pointerId: number) => session.down({
          pointerId, pointerType: "touch", point: { x: pointerId * 20, y: 10 }, state, hover: false,
        }, 0)
        try {
          if (faultId === 2) expect(down(1)).toBe(true)
          if (fault === "throw") expect(() => down(faultId)).toThrow("host refused")
          else expect(down(faultId)).toBe(fault === "none")
          for (const id of [1, 2]) expect(session.hasCapture(id)).toBe(owned.has(id))
          if (fault !== "none") expect(gestures).toHaveLength(0)
          if (fault === "reject" || fault === "throw") {
            expect(cancelled).toBe(0)
            expect(session.hasCapture(1)).toBe(faultId === 2)
            expect(down(faultId)).toBe(true)
            if (faultId === 2) expect(gestures).toEqual(["start", "start"])
          }
        } finally {
          session.dispose()
          expect(owned.size).toBe(0)
        }
      }
    }
  })

  test("runtime regressions: PointerSession post-dispose click/touchPair safety & residual touch finger consistency", () => {
    const neutral = { buttons: 1, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false }
    const upState = { buttons: 0, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false }

    // Regression A: dispose() inside pointerup handler must suppress click()
    let clickCount = 0
    let sessionA!: PointerSession
    const targetA: PointerTarget = {
      interaction: {} as any,
      acceptsButton: () => true,
      pointerHandler: () => ev => {
        if (ev.type === "up") sessionA.dispose()
      },
      focusOnPress: () => false,
      prepareClick: () => () => { clickCount++ },
      allowed: () => true,
      locate: point => ({ position: point, size: { width: 100, height: 100 }, inside: true }),
    }
    const capturedIds: number[] = []
    const releasedIds: number[] = []
    sessionA = new PointerSession(
      {
        hitTest: () => targetA,
        outsidePointerDown: () => false,
      },
      {
        contains: () => true,
        capturePointer: id => { capturedIds.push(id); return true },
        releasePointer: id => { releasedIds.push(id) },
      },
    )
    expect(sessionA.down({ pointerId: 1, point: { x: 10, y: 10 }, state: neutral }, 0)).toBe(true)
    sessionA.up({ pointerId: 1, point: { x: 10, y: 10 }, state: upState }, 0)
    expect(clickCount).toBe(0)
    expect(capturedIds).toEqual([1])
    expect(releasedIds).toEqual([1])

    // Regression B: dispose() inside pointercancel triggered by 2-finger touch-pair transfer cleanly
    // releases every captured pointer (exact 1-to-1 capture/release balance) and stays disposed.
    const capturedB: number[] = []
    const releasedB: number[] = []
    let sessionB!: PointerSession
    const targetB: PointerTarget = {
      interaction: {} as any,
      acceptsButton: () => true,
      pointerHandler: () => ev => {
        if (ev.type === "cancel") sessionB.dispose()
      },
      focusOnPress: () => false,
      prepareClick: () => undefined,
      allowed: () => true,
      locate: point => ({ position: point, size: { width: 100, height: 100 }, inside: true }),
    }
    sessionB = new PointerSession(
      {
        hitTest: () => targetB,
        hitPath: () => [{
          node: {} as HostNode,
          isSelection: false,
          dispatchGesture: () => {},
          locate: point => ({ position: point, size: { width: 100, height: 100 }, inside: true }),
          allowed: () => true,
        }],
        outsidePointerDown: () => false,
      },
      {
        contains: () => true,
        capturePointer: id => { capturedB.push(id); return true },
        releasePointer: id => { releasedB.push(id) },
      },
    )
    expect(sessionB.down({ pointerId: 1, pointerType: "touch", point: { x: 10, y: 10 }, state: neutral }, 0)).toBe(true)
    expect(sessionB.down({ pointerId: 2, pointerType: "touch", point: { x: 50, y: 10 }, state: neutral }, 0)).toBe(false)
    expect(capturedB).toEqual([1, 2])
    expect(releasedB).toEqual([1, 2])
    expect(sessionB.hasCapture(1)).toBe(false)
    expect(sessionB.hasCapture(2)).toBe(false)

    // Regression C: lifting finger 1 from active touch-pair keeps finger 2 cleanly in touch-residual
    const capturedC: number[] = []
    const releasedC: number[] = []
    let hoverCalls = 0
    const sessionC2 = new PointerSession(
      {
        hitTest: () => targetA,
        hitPath: () => [{
          node: {} as HostNode,
          isSelection: false,
          dispatchGesture: () => {},
          locate: point => ({ position: point, size: { width: 100, height: 100 }, inside: true }),
          allowed: () => true,
        }],
        outsidePointerDown: () => false,
        resolveHover: () => { hoverCalls++; return undefined },
      },
      {
        contains: () => true,
        capturePointer: id => { capturedC.push(id); return true },
        releasePointer: id => { releasedC.push(id) },
      },
    )
    expect(sessionC2.down({ pointerId: 1, pointerType: "touch", point: { x: 10, y: 10 }, state: neutral, hover: false }, 0)).toBe(true)
    expect(sessionC2.down({ pointerId: 2, pointerType: "touch", point: { x: 60, y: 10 }, state: neutral, hover: false }, 0)).toBe(true)
    expect(capturedC).toEqual([1, 2])
    // Lift finger 1 -> finger 2 enters touch-residual
    sessionC2.up({ pointerId: 1, pointerType: "touch", point: { x: 10, y: 10 }, state: upState, hover: false }, 0)
    expect(releasedC).toEqual([1])
    expect(sessionC2.hasCapture(1)).toBe(false)
    expect(sessionC2.hasCapture(2)).toBe(true)
    expect(sessionC2.capturedId).toBe(2)
    expect(sessionC2.capturedButtonFor(2)).toBe(0)
    const hoverBefore = hoverCalls
    sessionC2.move({ pointerId: 2, pointerType: "touch", point: { x: 70, y: 10 }, state: neutral, hover: false })
    expect(hoverCalls).toBe(hoverBefore)
    sessionC2.up({ pointerId: 2, pointerType: "touch", point: { x: 70, y: 10 }, state: upState, hover: false }, 0)
    expect(releasedC).toEqual([1, 2])
    expect(sessionC2.capturedId).toBeUndefined()
  })

  test("runtime regression: SceneFocus dispose is strictly absorbing and remove scrubs modal restore slots", () => {
    let surfaceFocused = true
    let surfaceFocusCalls = 0
    const setFocusedLog: boolean[] = []
    const nodeA = { spec: { kind: "rect", props: {} } } as unknown as HostNode
    const nodeB = { spec: { kind: "rect", props: {} } } as unknown as HostNode
    const modal = { kind: "overlay" } as unknown as OverlayNode

    const focus = new SceneFocus(
      {
        isFocused: () => surfaceFocused,
        focus: () => { surfaceFocused = true; surfaceFocusCalls++ },
        blur: () => { surfaceFocused = false },
      },
      {
        focusOrder: () => [nodeA, nodeB],
        focusAllowed: () => true,
        overlayKeyDown: () => {},
        overlayBlur: () => {},
        contextMenuFor: () => false,
      },
    )

    const connA = focus.register(nodeA, { setFocused: f => setFocusedLog.push(f) })
    focus.register(nodeB, { setFocused: f => setFocusedLog.push(f) })
    connA.focus("keyboard")
    expect(focus.focusedNode()).toBe(nodeA)

    // Open modal (saves nodeA in modal.restore), remove nodeA, close modal -> must NOT restore removed nodeA
    focus.reconcile([modal])
    focus.remove(nodeA)
    focus.reconcile([])
    expect(focus.focusedNode()).toBeUndefined()

    // Dispose -> subsequent operations are strict no-ops
    focus.dispose()
    const callsBefore = surfaceFocusCalls
    const logBefore = setFocusedLog.length
    const deadConn = focus.register(nodeA, { setFocused: f => setFocusedLog.push(f) })
    deadConn.focus("keyboard")
    expect(focus.focusNode(nodeB)).toBe(false)
    focus.surfaceFocused()
    focus.reconcile([modal])
    expect(surfaceFocusCalls).toBe(callsBefore)
    expect(setFocusedLog.length).toBe(logBefore)
    expect(focus.focusedNode()).toBeUndefined()
  })

  test("pointerup samples coalesced history once and matches an equivalent move+up sequence", () => {
    const neutral = { buttons: 1, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false }
    const upNeutral = { buttons: 0, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false }

    const run = (coalescedOnUp: boolean) => {
      let upVelocity = { x: 0, y: 0 }
      const target: PointerTarget = {
        interaction: {
          hovered: { get: () => false }, pressed: { get: () => false },
          focused: { get: () => false }, focusVisible: { get: () => false },
        },
        acceptsButton: () => true,
        pointerHandler: () => event => { if (event.type === "up") upVelocity = event.velocity },
        focusOnPress: () => false,
        prepareClick: () => undefined,
        allowed: () => true,
        locate: point => ({ position: point, size: { width: 200, height: 200 }, inside: true }),
      }
      const session = new PointerSession(
        { hitTest: () => target, outsidePointerDown: () => false },
        { contains: () => true, capturePointer: () => true, releasePointer: () => {} },
      )
      session.down({ pointerId: 1, point: { x: 0, y: 0 }, timestamp: 0, state: neutral }, 0)
      const samples = [
        { point: { x: 10, y: 0 }, timestamp: 10 },
        { point: { x: 30, y: 0 }, timestamp: 20 },
        { point: { x: 60, y: 0 }, timestamp: 30 },
      ]
      if (coalescedOnUp) {
        session.up({ pointerId: 1, point: { x: 100, y: 0 }, timestamp: 40, coalesced: samples, state: upNeutral }, 0)
      } else {
        for (const s of samples) session.move({ pointerId: 1, point: s.point, timestamp: s.timestamp, state: neutral })
        session.up({ pointerId: 1, point: { x: 100, y: 0 }, timestamp: 40, state: upNeutral }, 0)
      }
      session.dispose()
      return upVelocity
    }

    const fromCoalesced = run(true)
    const fromMoves = run(false)
    expect(fromCoalesced.x).toBeGreaterThan(0)
    expect(fromCoalesced.x).toBeCloseTo(fromMoves.x, 6)
    expect(fromCoalesced.y).toBeCloseTo(fromMoves.y, 6)
  })

  test("focus-within group states follow onNodeFocusChange without extra focusedNode subscriptions", () => {
    let pending: ((now: number) => void) | undefined
    let input!: HeadlessInput
    let focusedReads = 0
    const tree = new FineTree()
    const resources = headlessResources()
    const scene = createScene({
      ...resources,
      presenter: {
        ...resources.presenter,
        render(frame) {
          return {
            orderWrites: 0, instanceWrites: 0, rectWrites: 0, anchorWrites: 0, textureUploads: 0,
            drawCalls: frame.batches.length,
          }
        },
      },
      text: headlessText,
      theme: { get: () => fallbackTheme },
      viewTree: tree,
      viewport: () => ({ width: 200, height: 100, scale: 1 }),
      requestFrame(cb) {
        pending = cb
        return () => { if (pending === cb) pending = undefined }
      },
      connectInput(interaction) {
        input = new HeadlessInput(interaction, () => ({ width: 200, height: 100, scale: 1 }), headlessText, () => {})
        const origFocusedNode = input.focus.focusedNode.bind(input.focus)
        input.focus.focusedNode = () => {
          focusedReads++
          return origFocusedNode()
        }
        return input
      },
      onError(error) { throw error },
    })

    const settle = (t: number) => {
      const cb = pending
      pending = undefined
      cb?.(t)
    }

    let groupAFocused = false
    let groupBFocused = false
    scene.update(() => (
      <Row width={200} height={100}>
        <Col width={100} height={100} hoverGroup="a">
          <Rect
            width={100}
            height={50}
            tabIndex={0}
            groupFocusWithin={{ fill: rawColor("#112233") }}
            draw={() => { groupAFocused = true }}
          />
        </Col>
        <Col width={100} height={100} hoverGroup="b">
          <Rect
            width={100}
            height={50}
            tabIndex={0}
            groupFocusWithin={{ fill: rawColor("#332211") }}
            draw={() => { groupBFocused = true }}
          />
        </Col>
      </Row>
    ))
    settle(0)
    const root = tree.root.children[0] as HostNode
    const btnA = (root.children[0] as HostNode).children[0] as HostNode
    const btnB = (root.children[1] as HostNode).children[0] as HostNode

    input.focus.focusNode(btnA)
    settle(16)
    const readsBefore = focusedReads
    // Moving focus A -> B updates focus-within directly via onNodeFocusChange without reactive focusedNode re-runs.
    input.focus.focusNode(btnB)
    settle(32)
    expect(groupAFocused && groupBFocused).toBe(true)
    expect(input.focus.focusedNode()).toBe(btnB)
    // Only the direct explicit call above + at most 1 untracked query, never 3x observation storms.
    expect(focusedReads - readsBefore).toBeLessThanOrEqual(4)
    scene.dispose()
  })
})
