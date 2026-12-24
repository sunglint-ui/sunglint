import { describe, expect, test } from "bun:test"
import { Surface } from "../../src/runtime/invalidation"
import {
  completeSubmission,
  initialSubmissionState,
  invalidateSubmissionSurface,
  packPhysicalDamageRects,
  planSubmission,
  type SubmissionPlan,
  type SubmissionPlanInput,
  type SubmissionState,
  type SurfaceSignature,
} from "../../src/render/submission-state"
import { modelCheck } from "./model-checker"

describe("Stage 15 Cross-Surface Submission Formal Verification", () => {
  test("exhaustive BFS safety + Tarjan SCC liveness over production SubmissionState machine", () => {
    const base: SurfaceSignature = {
      pixelWidth: 800, pixelHeight: 600, logicalWidth: 400, logicalHeight: 300, originX: 0, originY: 0,
      clearR: 0, clearG: 0, clearB: 0, clearA: 1,
    }
    // Each field can invalidate the image on its own, including clear alpha.
    const fields = Object.keys(base) as (keyof SurfaceSignature)[]
    const surfaces = [base, ...fields.map(k => ({ ...base, [k]: base[k] === 1 ? 0 : base[k]! + 1 }))]
    type Submit = SubmissionPlanInput & { readonly type: "submit"; readonly accepted: boolean }
    type SubEvent = Submit | { readonly type: "invalidate"; readonly reason: "layered-toggle" | "overlay-surface" | "dispose" }
    type Outcome = { readonly state: SubmissionState; readonly plan?: SubmissionPlan }
    const events: SubEvent[] = [
      { type: "invalidate", reason: "layered-toggle" },
      { type: "invalidate", reason: "overlay-surface" },
      { type: "invalidate", reason: "dispose" },
    ]
    for (const surface of surfaces) for (const useLayered of [false, true]) {
      for (const overlayUsesBackdrop of useLayered ? [false, true] : [false]) {
        for (const contentDirty of [false, true]) for (const tablesChanged of [false, true]) {
          for (const accepted of [false, true]) {
            events.push({ type: "submit", surface, useLayered, contentDirty, overlayUsesBackdrop, tablesChanged, accepted })
          }
        }
      }
    }

    function submit(e: Submit, plan: SubmissionPlan): Outcome {
      const state = completeSubmission(plan.pendingState, e.accepted ? {
        kind: "committed", surface: e.surface, renderContent: plan.renderContent,
        overlayUsesBackdrop: e.overlayUsesBackdrop, overlaySamplesBackdrop: e.overlayUsesBackdrop,
      } : { kind: "rejected" })
      return { state, plan }
    }
    const stats = modelCheck<SubmissionState, SubEvent, Outcome>({
      name: "CrossSurfaceSubmission",
      initial: initialSubmissionState,
      // Check the concrete generation delta before saturating the unbounded counter.
      normalize: s => s.kind === "active" && s.generation > 2 ? { ...s, generation: 2 } : s,
      events: () => events,
      step: (s, e) => e.type === "invalidate" ? { state: invalidateSubmissionSurface(s, e.reason) }
        : submit(e, planSubmission(s, e)),
      transitionInvariants: [
        {
          name: "partial-redraw-only-on-clean-matching-committed-surface",
          check: (s, e, { plan }) => {
            if (s.kind === "disposed" || e.type !== "submit") return true
            const committed = s.committedSurface
            const same = committed !== undefined && fields.every(k => committed[k] === e.surface[k])
            return plan?.sameCommittedSurface === (!s.uploadAll && !(s.repaint & Surface.Content) && !e.tablesChanged && same)
          },
          fault: (s, e) => s.kind === "active" && s.committedSurface && e.type === "submit"
            ? submit(e, planSubmission(s, { ...e, surface: { ...e.surface, clearA: s.committedSurface.clearA } })) : undefined,
        },
        {
          name: "replaced-tables-require-a-full-upload",
          check: (s, e, r) => s.kind === "disposed" || e.type !== "submit" ||
            r.plan?.uploadAll === (s.uploadAll || e.tablesChanged),
          fault: (s, e) => e.type === "submit" ? submit(e, planSubmission(s, { ...e, tablesChanged: false })) : undefined,
        },
        {
          name: "interrupted-upload-keeps-replay-obligation",
          check: (s, e, { plan }) => {
            if (s.kind === "disposed" || e.type !== "submit") return true
            const pending = plan?.pendingState
            return pending?.kind === "active" && pending.generation === s.generation &&
              pending.committedSurface === s.committedSurface && pending.backdropContentAvailable === s.backdropContentAvailable &&
              planSubmission(pending, { ...e, tablesChanged: false }).uploadAll
          },
          fault: (s, e, r) => e.type === "submit" && r.plan ? submit(e, { ...r.plan, pendingState: s }) : undefined,
        },
        {
          name: "layered-backdrop-never-skips-missing-content",
          check: (s, e, r) => s.kind === "disposed" || e.type !== "submit" || !e.useLayered ||
            !e.overlayUsesBackdrop || s.backdropContentAvailable || r.plan?.renderContent === true,
          fault: (s, e) => e.type === "submit" ? submit(e, planSubmission(s, { ...e, overlayUsesBackdrop: false })) : undefined,
        },
        {
          name: "rejected-submission-preserves-committed-state-and-forces-full-upload",
          check: (s, e, { state }) => s.kind === "disposed" || e.type !== "submit" || e.accepted ||
            (state.kind === "active" && state.uploadAll && state.generation === s.generation &&
              state.committedSurface === s.committedSurface && state.backdropContentAvailable === s.backdropContentAvailable),
          fault: (_s, e, r) => e.type === "submit" && !e.accepted && r.state.kind === "active"
            ? { ...r, state: { ...r.state, uploadAll: false } } : undefined,
        },
        {
          name: "disposed-is-strictly-absorbing",
          check: (s, _e, r) => s.kind !== "disposed" || r.state.kind === "disposed",
          fault: (s, e) => s.kind === "disposed" && e.type === "submit" ? { state: initialSubmissionState } : undefined,
        },
        {
          name: "committed-generation-is-strictly-monotonic",
          check: (s, e, { state }) => s.kind === "disposed" || state.kind === "disposed" ||
            state.generation === s.generation + Number(e.type === "submit" && e.accepted),
          fault: (s, e, r) => s.kind === "active" && r.state.kind === "active" && e.type === "submit"
            ? { ...r, state: { ...r.state, generation: s.generation } } : undefined,
        },
      ],
      liveness: [{
        name: "reaches-incremental-clean-state-on-accepted-submission-or-dispose",
        goal: s => s.kind === "disposed" || !s.uploadAll,
        fair: (_s, e) => e.type === "submit" ? e.accepted : e.reason === "dispose",
        fault: (_s, e, r) => e.type === "submit" && e.accepted && r.state.kind === "active"
          ? { ...r, state: { ...r.state, uploadAll: true } } : undefined,
      }],
    })

    expect(stats.states).toBeGreaterThan(10)
    expect(stats.controls).toHaveLength(8)
    expect(stats.transitions).toBeGreaterThan(200)
  })

  test("packPhysicalDamageRects enforces total summed area budget across multi-rect submissions", () => {
    const buf = new Uint32Array(32)
    // The default budget is strict even when several disjoint rectangles exactly fill it.
    for (const width of [64, 65, 66]) for (const split of [0, 10, 32]) {
      const rect = { x: 0, y: 0, width, height: 100 }
      const regions = split ? [{ ...rect, width: split }, { ...rect, x: split, width: width - split }] : undefined
      const count = packPhysicalDamageRects(buf, 0, rect, regions, 8, 100, 100, 100, 100, 0)
      expect(count).toBe(width < 65 ? (split ? 2 : 1) : 0)
    }
    // 4 disjoint rects each covering 25% of 400x400 = 100% total (> 65% budget) MUST fall back to full redraw (0)
    const oversizedMulti = [
      { x: 0, y: 0, width: 200, height: 200 },
      { x: 200, y: 0, width: 200, height: 200 },
      { x: 0, y: 200, width: 200, height: 200 },
      { x: 200, y: 200, width: 200, height: 200 },
    ]
    expect(
      packPhysicalDamageRects(buf, 0, { x: 0, y: 0, width: 400, height: 400 }, oversizedMulti, 8, 400, 400, 400, 400, 2),
    ).toBe(0)

    // 4 small rects covering ~4% total MUST pack all 4 cleanly with 2px padding clamped to surface
    const smallMulti = [
      { x: 0, y: 0, width: 20, height: 20 },
      { x: 100, y: 50, width: 20, height: 20 },
      { x: 200, y: 100, width: 20, height: 20 },
      { x: 380, y: 380, width: 20, height: 20 },
    ]
    expect(
      packPhysicalDamageRects(buf, 0, { x: 0, y: 0, width: 400, height: 400 }, smallMulti, 8, 400, 400, 400, 400, 2),
    ).toBe(4)
    expect(Array.from(buf.subarray(0, 16))).toEqual([
      0, 0, 22, 22,
      98, 48, 24, 24,
      198, 98, 24, 24,
      378, 378, 22, 22,
    ])
  })
})
