import { expect, test } from "bun:test"
import { Col, Overlay, Rect, rawColor, signal } from "../../src"
import {
  FrameSubmission, completeSubmission, initialSubmissionState, invalidateSubmissionSurface, planSubmission,
  type SubmissionState,
} from "../../src/render/submission-state"
import { stepFrameScheduler, type FrameSchedulerEvent, type FrameSchedulerState } from "../../src/runtime/frame-scheduler"
import { FrameWork, joinWork, needsFullDamage, requiredSurfaces } from "../../src/runtime/invalidation"
import { createScene } from "../../src/runtime/scene"
import { noInput, noResources } from "../harness"
import { modelCheck, type ModelCheckSpec } from "./model-checker"

const actions = ["request", "present", "content", "overlay", "dispose"] as const
type Action = typeof actions[number]
type Phase = "viewport" | "flush" | "issue" | "onFrame"
interface Delivery {
  outcome: "accept" | "hidden" | "reject" | "overlay-surface" | "context-restored" | "throw"
  hook?: { at: Phase; action: Action }
}
type Input = Action | "stale" | Delivery
interface State {
  clock: FrameSchedulerState
  work: FrameWork
  // Scene invalidates content damage only when its own content request failed.
  retryContent: boolean
  host: SubmissionState
}

function observation() {
  return {
    order: [] as string[], requested: 0, written: 0, published: 0,
    uploadAll: false, fullDamage: false, trustedContent: false,
  }
}
type Result = { state: State; seen: ReturnType<typeof observation> }

const accept: Delivery = { outcome: "accept" }
const external: readonly Input[] = [...actions, "stale"]
const surface = {
  pixelWidth: 120, pixelHeight: 100, logicalWidth: 120, logicalHeight: 100,
  clearR: 0, clearG: 0, clearB: 0, clearA: 0,
}

function domain(layered: boolean) {
  const viewport: Input[] = [...external, accept, { outcome: "hidden" }]
  for (const action of actions) {
    for (const outcome of ["accept", "hidden"] as const) viewport.push({ outcome, hook: { at: "viewport", action } })
  }
  const drawing: Input[] = [...viewport, { outcome: "throw" }]
  for (const at of ["flush", "issue", "onFrame"] as const) {
    for (const action of actions) {
      drawing.push({ outcome: "accept", hook: { at, action } })
    }
  }
  for (const outcome of ["reject", "overlay-surface", "context-restored"] as const) {
    if (!layered && outcome === "overlay-surface") continue
    drawing.push({ outcome })
    for (const action of ["present", "content", "overlay"] as const) {
      drawing.push({ outcome, hook: { at: "issue", action } })
    }
  }
  return (s: State) => s.clock !== "scheduled" ? external : s.work ? drawing : viewport
}

// One edge is a host call or one deferred delivery through completion. Compose the three
// production reducers at their public boundaries. The real callback wiring is exercised below.
function pipeline(layered: boolean): ModelCheckSpec<State, Input, Result> {
  const overlaySurface = layered ? surface : undefined
  const committed = { kind: "committed", surface, overlaySurface, overlayUsesBackdrop: false, overlaySamplesBackdrop: false } as const
  function step(from: State, input: Input): Result {
    let { clock, work, retryContent, host } = from
    const seen = observation()
    function dispatch(event: FrameSchedulerEvent) {
      const next = stepFrameScheduler(clock, event)
      clock = next.state
      if (next.effect === "run") {
        if (typeof input === "string") throw new Error("unauthorized delivery")
        deliver(input)
        dispatch(input.outcome !== "hidden" && work !== 0 ? "complete-more" : "complete")
      } else if (next.effect === "schedule") seen.order.push("schedule")
      else if (next.effect === "cleanup" || next.effect === "revoke") {
        if (next.effect === "revoke") seen.order.push("cancel")
        seen.order.push("cleanup")
        work = 0
        retryContent = false
        host = invalidateSubmissionSurface(host, "dispose")
      }
    }
    function act(action: Action) {
      if (clock === "disposed") return
      if (action === "dispose" || action === "request") return dispatch(action)
      work = joinWork(work, action === "present" ? FrameWork.ForcedPresent
        : action === "content" ? FrameWork.ContentPaint : FrameWork.OverlayPaint)
      dispatch("wake")
    }
    function deliver({ outcome, hook }: Delivery) {
      function visit(phase: Phase) {
        seen.order.push(phase)
        if (hook?.at === phase) act(hook.action)
        return clock !== "stopping"
      }
      if (!visit("viewport") || outcome === "hidden" || !work) return
      const claimed = work
      work = 0
      if (!visit("flush")) return
      const requested = requiredSurfaces(claimed, layered ? true : "shared")
      seen.requested = requested
      // A lost context also forgets the table owner. Its uploadAll and repaint-both
      // already force every observable consequence of tablesChanged in this domain.
      const plan = planSubmission(host, {
        surface, overlaySurface, useLayered: layered, overlayUsesBackdrop: false, tablesChanged: false,
        contentDirty: !!(requested & 1), overlayDirty: !!(requested & 2),
      })
      seen.fullDamage = !!(requested & 1) && (needsFullDamage(claimed) || retryContent)
      seen.trustedContent = plan.sameCommittedSurface
      retryContent = false
      seen.written = Number(plan.renderContent) + 2 * Number(plan.renderOverlay)
      seen.uploadAll = plan.uploadAll
      host = plan.pendingState
      const live = visit("issue")
      if (outcome === "throw") return dispatch("dispose")
      if (outcome !== "accept") {
        host = outcome === "reject" ? completeSubmission(host, { kind: "rejected" })
          : invalidateSubmissionSurface(host, outcome)
        work = joinWork(work, requested)
        retryContent = !!(requested & 1)
        return
      }
      // A Scene stop in issue defers presenter teardown until completion. The receipt
      // can still publish internally, but no subsequent Scene callback may begin.
      host = completeSubmission(host, { ...committed, renderContent: plan.renderContent })
      seen.published = seen.written
      if (live) visit("onFrame")
    }
    if (typeof input !== "string") {
      if (clock !== "scheduled") throw new Error("missing delivery")
      dispatch("frame")
      if (input.outcome === "throw") seen.order.push("error")
    } else if (input !== "stale") act(input) // The real host must filter stale callbacks before dispatch.
    return { state: { clock, work, retryContent, host }, seen }
  }

  return {
    name: layered ? "FramePipelineSplit" : "FramePipelineShared",
    initial: { clock: "idle", work: 0, retryContent: false,
      host: completeSubmission(initialSubmissionState, { ...committed, renderContent: true }) },
    events: domain(layered), step,
    normalize: s => s.host.kind === "active" ? { ...s, host: { ...s.host, generation: 0 } } : s,
    transitionInvariants: [{
      name: "one delivery owner through completion or teardown",
      check(s, e, { state, seen }) {
        const wasScheduled = s.clock === "scheduled"
        const order: string[] = []
        if (s.clock === "disposed" || e === "stale") {
          return !seen.order.length && state.clock === s.clock && state.host === s.host && state.work === s.work
        }
        const tick = typeof e !== "string"
        const action = tick ? e.hook?.action : e
        const stop = action === "dispose" || (tick && e.outcome === "throw")
        const needsDelivery = !tick || action === "request" || (e.outcome !== "hidden" && state.work)
        const next = stop ? "disposed" : needsDelivery ? "scheduled" : "idle"
        if (tick) {
          order.push("viewport")
          const before = e.hook?.at === "viewport" ? action : undefined
          const addsPaint = before === "content" || before === "overlay" || before === "present"
          if (e.outcome !== "hidden" && before !== "dispose" && (s.work || addsPaint)) order.push("flush")
          if (seen.requested) {
            order.push("issue")
            if (e.outcome === "accept" && (!stop || e.hook?.at === "onFrame")) order.push("onFrame")
          }
        } else if (stop && wasScheduled) order.push("cancel")
        if (stop) order.push("cleanup")
        if (tick && e.outcome === "throw") order.push("error")
        if (next === "scheduled" && (tick || !wasScheduled)) order.push("schedule")
        return state.clock === next && seen.order.join() === order.join()
      },
      fault: (_, e, r) => typeof e !== "string" && e.hook?.action === "request"
        ? { ...r, state: { ...r.state, clock: "idle" },
          seen: { ...r.seen, order: r.seen.order.filter(x => x !== "schedule") } } : undefined,
    }, {
      name: "claim once and retain both late work and refused targets",
      check(s, e, { state, seen }) {
        // Independent source/consumer equations for this domain, without the join and projection helpers.
        const tick = typeof e !== "string"
        const action = tick ? e.hook?.action : e
        const added = action === "present" ? FrameWork.ForcedPresent : action === "content" ? 1 : action === "overlay" ? 2 : 0
        const stop = s.clock === "disposed" || action === "dispose" || (tick && e.outcome === "throw")
        const before = !tick || e.hook?.at === "viewport"
        const available = s.work | (before ? added : 0)
        const claim = tick && e.outcome !== "hidden" && !(action === "dispose" && (before || e.hook?.at === "flush"))
        const targets = claim && available ? (layered ? available & 3 : 1) : 0
        const retry = tick && e.outcome !== "accept"
        const owed = stop ? 0 : !claim ? available : (retry ? targets : 0) | (before ? 0 : added)
        const full = available === FrameWork.ForcedPresent || s.retryContent
        const retryContent = !stop && (claim ? retry && !!(targets & 1) : s.retryContent)
        return seen.requested === targets && state.work === owed && state.retryContent === retryContent &&
          seen.fullDamage === (!!(targets & 1) && full)
      },
      fault: (_, e, r) => typeof e !== "string" && e.outcome === "reject" && e.hook?.action === "present"
        ? { ...r, state: { ...r.state, work: r.seen.requested } } : undefined,
    }, {
      name: "repair every uncertain target even outside the scene request",
      check(s, e, { state, seen }) {
        if (s.host.kind === "disposed") return state.host.kind === "disposed" && !seen.written
        const writes = seen.requested ? seen.requested | (s.host.repaint & (layered ? 3 : 1)) : 0
        if (seen.written !== writes || seen.uploadAll !== (!!writes && !!s.host.repaint)) return false
        if (state.clock === "disposed") return state.host.kind === "disposed"
        if (state.host.kind !== "active") return false
        if (!writes || typeof e === "string") return state.host === s.host
        const revoked = e.outcome === "overlay-surface" ? 2 : e.outcome === "context-restored" ? 3 : 0
        const uncertain = e.outcome === "accept" ? 0 : s.host.repaint | writes | revoked
        return state.host.repaint === uncertain && state.host.uploadAll === !!uncertain
      },
      fault: (_s, _e, r) => {
        if (layered && r.seen.requested !== r.seen.written) return { ...r, seen: { ...r.seen, written: r.seen.requested } }
        if (!layered && r.seen.uploadAll) return { ...r, seen: { ...r.seen, uploadAll: false } }
      },
    }, {
      name: "storage validity is independent of the damage hint",
      check: (s, _, { seen }) => seen.trustedContent === (!!seen.requested && s.host.kind === "active" && !s.host.repaint),
      // Split: a partial edit may follow an overlay-only context loss. Shared: a forced
      // full present can use intact storage. Substituting the hint fails in both directions.
      fault(_s, _e, r) {
        if (!(r.seen.requested & 1)) return
        if (layered && !r.seen.fullDamage) return { ...r, seen: { ...r.seen, trustedContent: true } }
        if (!layered && r.seen.fullDamage) return { ...r, seen: { ...r.seen, trustedContent: false } }
      },
    }, {
      name: "only a current receipt publishes and advances generation",
      check(s, e, { state, seen }) {
        const receipt = !!seen.written && typeof e !== "string" && e.outcome === "accept"
        if (seen.published !== (receipt ? seen.written : 0)) return false
        return state.host.kind === "disposed" || (s.host.kind === "active" &&
          state.host.generation === s.host.generation + Number(receipt))
      },
      fault: (_, e, r) => typeof e !== "string" && e.outcome === (layered ? "overlay-surface" : "reject")
        ? { ...r, seen: { ...r.seen, published: r.seen.written } } : undefined,
    }],
    liveness: [{
      name: "quiescence after wake and successful delivery",
      goal: s => s.clock === "disposed" || (s.clock === "idle" && !s.work && !s.retryContent &&
        s.host.kind === "active" && !s.host.repaint && !s.host.uploadAll),
      fair: (s, e) => s.clock === "idle" ? e === "request" : e === accept,
      fault: (s, e, r) => e === accept && s.work ? { ...r, state: s } : undefined,
    }],
  }
}

// Run a deferred clock and a simulated device. Observe Scene requests, planned writes,
// receipt publication and user callbacks separately, without reading private dirty flags.
function mount(layered: boolean) {
  const content = signal(rawColor("#112233")), overlay = signal(rawColor("#334455"))
  const failure = new Error("issue failed")
  let pending: ((now: number) => void) | undefined
  let stale: ((now: number) => void) | undefined
  let now = 0, color = 0
  let delivery = accept, seen = observation()
  function publish(target: number) {
    if (seen.published & target) throw new Error("duplicate receipt publication")
    seen.published |= target
  }
  const tx = new FrameSubmission((_frame, plan) => {
    seen.written = Number(plan.renderContent) + 2 * Number(plan.renderOverlay)
    seen.uploadAll = plan.uploadAll
    seen.trustedContent = plan.sameCommittedSurface
    visit("issue")
    if (delivery.outcome === "throw") throw failure
    if (delivery.outcome === "reject") return
    if (delivery.outcome === "overlay-surface" || delivery.outcome === "context-restored") tx.invalidate(delivery.outcome)
    return {
      stats: noResources.presenter.render(),
      content: plan.renderContent ? { commit() { publish(1) } } : undefined,
      overlay: plan.renderOverlay ? { commit() { publish(2) } } : undefined,
    }
  })
  const scene = createScene({
    ...noResources, connectInput: noInput,
    requestFrame(callback) {
      if (pending) throw new Error("two outstanding callbacks")
      seen.order.push("schedule")
      pending = callback
      return () => {
        if (pending !== callback) throw new Error("cancelled the wrong callback")
        seen.order.push("cancel")
        stale = callback
        pending = undefined
      }
    },
    viewport() {
      visit("viewport")
      return { width: delivery.outcome === "hidden" ? 0 : 120, height: 100, scale: 1 }
    },
    lineTextures: { ...noResources.lineTextures, flush() { visit("flush") } },
    presenter: {
      layered, partialRedraw: true,
      render(frame) {
        seen.requested = Number(frame.contentDirty !== false) + (frame.overlay?.dirty ? 2 : 0)
        seen.fullDamage = !!(seen.requested & 1) && !frame.dirtyRect
        return tx.render(frame, layered, 4096)
      },
      dispose() { tx.invalidate("dispose"); seen.order.push("cleanup") },
    },
    onFrame() { visit("onFrame") },
    onError(error) {
      if (error !== failure) throw error
      seen.order.push("error")
    },
  })
  function act(action: Action) {
    switch (action) {
      case "dispose": return scene.dispose()
      case "request": return scene.requestFrame()
      case "present": return scene.requestPresent()
      case "content": case "overlay":
        return (action === "content" ? content : overlay).set(rawColor(`#${(++color).toString(16).padStart(6, "0")}`))
    }
  }
  function visit(at: Phase) {
    seen.order.push(at)
    if (delivery.hook?.at === at) act(delivery.hook.action)
  }
  function send(input: Input) {
    seen = observation()
    if (input === "stale") stale!(now += 16)
    else if (typeof input === "string") act(input)
    else {
      if (!pending) throw new Error("missing scheduled callback")
      delivery = input
      stale = pending
      pending = undefined
      stale(now += 16)
      delivery = accept
    }
    return { seen, scheduled: !!pending }
  }
  scene.update(() => Col({ children: [
    Rect({ width: 20, height: 20, style: { fill: content } }),
    Overlay({ open: true, placement: { kind: "absolute", x: 50, y: 50 }, width: 20,
      get children() { return Rect({ width: 20, height: 20, style: { fill: overlay } }) } }),
  ] }))
  const warm = send(accept)
  if (warm.scheduled || warm.seen.published !== (layered ? 3 : 1)) {
    scene.dispose()
    throw new Error("invalid initial scene")
  }
  return { send, scene }
}

for (const layered of [false, true]) {
  const model = pipeline(layered)
  test(model.name + " exhaustive BFS replays each edge against Scene and FrameSubmission", () => {
    let edges = 0, cancellations = 0
    const stats = modelCheck(model, (trace, result) => {
      function replay(suffix: Input[]) {
        const { send, scene } = mount(layered)
        try {
          for (const event of trace.slice(0, -1)) send(event)
          function check(event: Input, expected: Result) {
            expect(send(event), JSON.stringify(event)).toEqual({
              seen: expected.seen, scheduled: expected.state.clock === "scheduled",
            })
          }
          check(trace.at(-1)!, result)
          let current = result
          for (const event of suffix) {
            current = model.step(current.state, event)
            check(event, current)
          }
        } finally { scene.dispose() }
      }
      // Unpark any latent work. A terminal scene must ignore both a request and a stale delivery.
      replay(["request", result.state.clock === "disposed" ? "stale" : accept])
      edges++
      // Delivery alone cannot prove ownership of a cancellation handle after a stale callback.
      if (result.state.clock === "scheduled") {
        replay(["dispose", "stale"])
        cancellations++
      }
    })
    expect(edges).toBe(stats.transitions)
    expect([stats.states, stats.transitions, cancellations]).toEqual(layered ? [35, 862, 571] : [23, 510, 321])
  }, 30_000)
}

test("equal recovery targets can require different scene damage hints", () => {
  function recover(first: "content" | "overlay") {
    const { scene, send } = mount(true)
    try {
      send(first)
      send({ outcome: "context-restored", hook: { at: "issue", action: first === "content" ? "overlay" : "content" } })
      return send(accept).seen
    } finally { scene.dispose() }
  }
  const partial = recover("overlay")
  expect(partial).toMatchObject({
    requested: 3, written: 3, published: 3, fullDamage: false, trustedContent: false, uploadAll: true,
  })
  expect(recover("content")).toEqual({ ...partial, fullDamage: true })
})
