import { expect, test } from "bun:test"
import { Records } from "../../src/render/records"
import type { RenderFrame, UploadStats } from "../../src/render/presenter"
import {
  FrameSubmission, completeSubmission, initialSubmissionState, planSubmission,
  type SubmissionPlan, type SubmissionState, type SurfaceSignature,
} from "../../src/render/submission-state"
import { modelCheck } from "./model-checker"

const surface: SurfaceSignature = {
  pixelWidth: 80, pixelHeight: 60, logicalWidth: 80, logicalHeight: 60,
  clearR: 0, clearG: 0, clearB: 0, clearA: 1,
}

type Attempt = {
  mode: "shared" | "hidden" | "left" | "right"
  dirty: number
  backdrop: boolean
  accept: boolean
}
type Result = { state: SubmissionState; plan: SubmissionPlan }

function step(s: SubmissionState, e: Attempt): Result {
  const overlaySurface = e.mode === "left" || e.mode === "right"
    ? { ...surface, originX: e.mode === "left" ? -10 : 10 } : undefined
  const plan = planSubmission(s, {
    surface, overlaySurface, useLayered: e.mode !== "shared", tablesChanged: false,
    contentDirty: Boolean(e.dirty & 1), overlayDirty: Boolean(e.dirty & 2), overlayUsesBackdrop: e.backdrop,
  })
  const state = completeSubmission(plan.pendingState, e.accept ? {
    kind: "committed", renderContent: plan.renderContent, surface, overlaySurface,
    overlayUsesBackdrop: e.backdrop, overlaySamplesBackdrop: e.backdrop,
  } : { kind: "rejected" })
  return { state, plan }
}

test("exhaustive BFS of target recovery across failed attempts, topology and backdrop dependencies", () => {
  const events: Attempt[] = []
  for (const mode of ["shared", "hidden", "left", "right"] as const) for (let dirty = 0; dirty < 4; dirty++) {
    for (const accept of [false, true]) {
      events.push({ mode, dirty, accept, backdrop: false })
      if (mode === "left" || mode === "right") events.push({ mode, dirty, accept, backdrop: true })
    }
  }
  const stats = modelCheck<SubmissionState, Attempt, Result>({
    name: "SubmissionRecovery", initial: initialSubmissionState, events: () => events, step,
    normalize: s => s.kind === "active" ? { ...s, generation: 0 } : s,
    transitionInvariants: [
      {
        name: "recover-exactly-the-required-targets",
        check(s, e, { plan }) {
          if (s.kind !== "active") return false
          const missing = s.repaint | e.dirty
          const content = e.mode === "shared" || !s.committedSurface || Boolean(missing & 1) ||
            (e.backdrop && !s.backdropContentAvailable)
          const x = e.mode === "left" ? -10 : e.mode === "right" ? 10 : undefined
          const overlay = e.mode !== "shared" &&
            (Boolean(missing & 2) || s.committedOverlay?.originX !== x || (e.backdrop && content))
          return plan.renderContent === content && plan.renderOverlay === overlay
        },
        fault: (s, e) => s.kind === "active" && s.repaint && e.accept ? step({ ...s, repaint: 0 }, e) : undefined,
      },
      {
        name: "abort-preserves-history-and-accumulates-uncertain-writes",
        check(s, e, { state, plan }) {
          if (e.accept) return true
          if (s.kind !== "active" || state.kind !== "active") return false
          const attempted = Number(plan.renderContent) + 2 * Number(plan.renderOverlay)
          return state.uploadAll && state.repaint === (s.repaint | attempted) && state.generation === s.generation &&
            state.committedOverlay === s.committedOverlay && state.committedSurface === s.committedSurface &&
            state.backdropContentAvailable === s.backdropContentAvailable
        },
        fault: (s, e, r) => !e.accept && e.mode === "shared" && r.state.kind === "active"
          ? { ...r, state: { ...r.state, repaint: 1 } } : undefined,
      },
      {
        name: "accept-installs-one-matching-pair",
        check(s, e, { state }) {
          if (!e.accept) return true
          const x = e.mode === "left" ? -10 : e.mode === "right" ? 10 : undefined
          return s.kind === "active" && state.kind === "active" && state.generation === s.generation + 1 &&
            !state.uploadAll && !state.repaint && state.committedSurface === surface &&
            state.committedOverlay?.originX === x && state.backdropContentAvailable === e.backdrop
        },
        fault: (s, e, r) => s.kind === "active" && r.state.kind === "active" && e.accept
          ? { ...r, state: { ...r.state, committedOverlay: s.committedOverlay } } : undefined,
      },
      {
        name: "overlay-damage-needs-a-trusted-projection-and-source",
        check(s, e, { plan }) {
          if (s.kind !== "active") return false
          const x = e.mode === "left" ? -10 : 10
          return plan.reuseOverlay === (e.backdrop && plan.renderContent && !(e.dirty & 2) && !s.uploadAll &&
            !s.repaint && s.backdropContentAvailable && s.committedOverlay?.originX === x)
        },
        fault: (_s, e, r) => e.backdrop && r.plan.renderContent && e.dirty === 1
          ? { ...r, plan: { ...r.plan, reuseOverlay: true } } : undefined,
      },
    ],
  })
  expect(stats.controls).toHaveLength(4)
})

const stats: UploadStats = {
  orderWrites: 0, instanceWrites: 0, rectWrites: 0, anchorWrites: 0, textureUploads: 0, drawCalls: 0,
}
function frame(tables: Records[]): RenderFrame {
  const [order, instances, rects, anchors, uniforms] = tables
  return {
    size: { width: 80, height: 60 }, scale: 1, clearColor: [0, 0, 0, 1], batches: [],
    tables: { order, instances, rects, anchors, uniforms },
    overlay: { active: true, bounds: { x: 1, y: 1, width: 10, height: 5 }, dirty: true,
      hitRegions: [], modal: false, dismissOnOutside: false, clearColor: [0, 0, 0, 0], batches: [] },
  }
}

test("a retry reconstructs all five consumed tables from current records after every upload prefix", () => {
  for (let stop = 0; stop <= 5; stop++) for (const failure of ["throw", "reject", "replace", "restore", "dispose"]) {
    const tables = Array.from({ length: 5 }, () => new Records(1))
    const source = frame(tables)
    const gpu = tables.map(() => new Uint32Array(130))
    const committed: number[] = [], replay: boolean[] = []
    let attempt = 0
    const tx = new FrameSubmission((_frame, plan) => {
      const id = ++attempt
      replay.push(plan.uploadAll)
      for (let i = 0; i <= tables.length; i++) {
        if (id === 2 && i === stop) {
          if (failure === "throw") throw new Error("upload failed")
          if (failure === "reject") return
          tx.invalidate(failure === "replace" ? "overlay-surface" : failure === "restore" ? "context-restored" : "dispose")
          break
        }
        if (i < tables.length) tables[i].flush((data, offset, length) =>
          gpu[i].set(new Uint32Array(data, offset, length / 4), offset / 4), plan.uploadAll)
      }
      return { stats, content: { commit() { committed.push(id) } }, overlay: { commit() { committed.push(-id) } } }
    })
    const submit = () => tx.render(source, true, 1000)
    for (const table of tables) table.writeWord(129, 7)
    expect(submit()).toBe(stats)
    for (const table of tables) table.writeWord(1, 80)
    if (failure === "throw") expect(submit).toThrow("upload failed")
    else expect(submit()).toBeUndefined()
    expect(committed).toEqual([1, -1])
    if (failure === "dispose") {
      expect(submit()).toBeUndefined()
      expect(attempt).toBe(2)
      continue
    }
    for (const [i, table] of tables.entries()) {
      gpu[i].fill(0)
      table.writeWord(64, 100 + i)
    }
    expect(submit()).toBe(stats)
    expect(committed).toEqual([1, -1, 3, -3])
    for (const [i, data] of gpu.entries()) {
      const expected = new Uint32Array(130)
      expected[1] = 80
      expected[64] = 100 + i
      expected[129] = 7
      expect(data).toEqual(expected)
    }
    expect(submit()).toBe(stats)
    expect(replay).toEqual([true, false, true, false])
  }
})
