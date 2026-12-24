import { expect, test } from "bun:test"
import { modelCheck } from "./model-checker"
import { Col, Grid, Rect, Text, createSignal, signal } from "../../src"
import { resolveNodeFitProof } from "../../src/runtime/shared-layout-sync"
import { mountScene, noop, stubScene } from "../harness"

// ─────────────────────────────────────────────────────────────────────────────
// Formal Model #49: RustNarrowBoundsPropagation
// Exhaustive BFS + targeted negative ablation controls over single-authority
// Rust incremental layout (zero JS bypass / zero JS writes to Block C `geoF32`):
//   1. Every size/text edit marks Rust layout dirty (never bypasses via JS).
//   2. Warm incremental Rust tick emits exact `EVENT_BOUNDS_CHANGED` (`none` | `cell0` | `global`).
//   3. Clamped no-op resizes (0 bounds changes, 0 paint changes) skip GPU render & a11y/geometry work.
//   4. Narrow cell resizes invalidate ONLY the moved cell (0 untouched sibling visits).
//   5. Presentation-only `clip`/`overflow` toggles mark `dirtyPresentation` so clipped subtrees update.
//   6. `resolveNodeFitProof` for `<Text>` disarms whenever `maxLines` or `lineHeight` changes.
// ─────────────────────────────────────────────────────────────────────────────

type MutationKind = "none" | "clampedResize" | "narrowResize" | "topologyChange" | "clipToggle" | "textMaxLines"

interface NarrowBoundsState {
  readonly layoutDirty: boolean
  readonly pendingMutation: MutationKind
  readonly paintDirty: boolean
  readonly presentationDirty: boolean
  readonly textFitProofValid: boolean
  readonly jsBypassUsed: boolean
  readonly siblingTouched: boolean
  readonly redundantRender: boolean
  readonly staleClipSubtree: boolean
  readonly staleFitProofUsed: boolean
}

type NarrowBoundsEvent =
  | "editClampedResize"
  | "editNarrowResize"
  | "editTopology"
  | "toggleClip"
  | "editTextMaxLines"
  | "runFrame"

interface NarrowBoundsResult {
  readonly state: NarrowBoundsState
  readonly ranRustLayout: boolean
  readonly renderedFrame: boolean
  readonly globalInvalidation: boolean
  readonly narrowInvalidated: boolean
}

function stepNarrowBounds(s: NarrowBoundsState, ev: NarrowBoundsEvent): NarrowBoundsResult {
  const idle = (state: NarrowBoundsState): NarrowBoundsResult => ({
    state,
    ranRustLayout: false,
    renderedFrame: false,
    globalInvalidation: false,
    narrowInvalidated: false,
  })

  switch (ev) {
    case "editClampedResize":
      return idle({
        ...s,
        layoutDirty: true,
        pendingMutation: s.pendingMutation === "topologyChange" ? "topologyChange" : "clampedResize",
      })

    case "editNarrowResize":
      return idle({
        ...s,
        layoutDirty: true,
        pendingMutation: s.pendingMutation === "topologyChange" ? "topologyChange" : "narrowResize",
      })

    case "editTopology":
      return idle({
        ...s,
        layoutDirty: true,
        pendingMutation: "topologyChange",
      })

    case "toggleClip":
      return idle({
        ...s,
        layoutDirty: true,
        paintDirty: true,
        presentationDirty: true,
        pendingMutation: s.pendingMutation === "topologyChange" ? "topologyChange" : "clipToggle",
      })

    case "editTextMaxLines":
      return idle({
        ...s,
        layoutDirty: true,
        paintDirty: true,
        textFitProofValid: false,
        pendingMutation: s.pendingMutation === "topologyChange" ? "topologyChange" : "textMaxLines",
      })

    case "runFrame": {
      if (!s.layoutDirty && !s.paintDirty && !s.presentationDirty) return idle(s)
      const ranRustLayout = s.layoutDirty
      const globalInvalidation = s.pendingMutation === "topologyChange"
      const boundsChanged = s.pendingMutation === "narrowResize" || s.pendingMutation === "textMaxLines" || globalInvalidation
      const narrowInvalidated = !globalInvalidation && (boundsChanged || s.presentationDirty)
      const renderedFrame = globalInvalidation || boundsChanged || s.paintDirty
      return {
        state: {
          layoutDirty: false,
          pendingMutation: "none",
          paintDirty: false,
          presentationDirty: false,
          textFitProofValid: true,
          jsBypassUsed: s.jsBypassUsed,
          siblingTouched: s.siblingTouched,
          redundantRender: s.redundantRender,
          staleClipSubtree: s.staleClipSubtree,
          staleFitProofUsed: s.staleFitProofUsed,
        },
        ranRustLayout,
        renderedFrame,
        globalInvalidation,
        narrowInvalidated,
      }
    }
  }
}

const NARROW_EVENTS: readonly NarrowBoundsEvent[] = [
  "editClampedResize",
  "editNarrowResize",
  "editTopology",
  "toggleClip",
  "editTextMaxLines",
  "runFrame",
]

function narrowKey(s: NarrowBoundsState): string {
  return [
    s.layoutDirty ? 1 : 0,
    s.pendingMutation,
    s.paintDirty ? 1 : 0,
    s.presentationDirty ? 1 : 0,
    s.textFitProofValid ? 1 : 0,
    s.jsBypassUsed ? 1 : 0,
    s.siblingTouched ? 1 : 0,
    s.redundantRender ? 1 : 0,
    s.staleClipSubtree ? 1 : 0,
    s.staleFitProofUsed ? 1 : 0,
  ].join("|")
}

test("Formal Model #49 (RustNarrowBoundsPropagation): exhaustive BFS verifies zero JS bypass, narrow Rust EVENT_BOUNDS_CHANGED propagation, clamped no-op render skip, clip subtree sync, and text fit-proof soundness", () => {
  const initial: NarrowBoundsState = {
    layoutDirty: false,
    pendingMutation: "none",
    paintDirty: false,
    presentationDirty: false,
    textFitProofValid: true,
    jsBypassUsed: false,
    siblingTouched: false,
    redundantRender: false,
    staleClipSubtree: false,
    staleFitProofUsed: false,
  }

  const report = modelCheck<NarrowBoundsState, NarrowBoundsEvent, NarrowBoundsResult>({
    name: "RustNarrowBoundsPropagation",
    initial,
    events: () => NARROW_EVENTS,
    key: narrowKey,
    step: stepNarrowBounds,
    invariants: [
      {
        name: "NB-1_ZeroJsLayoutBypass",
        check: s => !s.jsBypassUsed,
        fault: (from, ev, res) =>
          ev === "editNarrowResize"
            ? { ...res, state: { ...res.state, layoutDirty: false, jsBypassUsed: true } }
            : undefined,
      },
      {
        name: "NB-2_NoUntouchedSiblingInvalidation",
        check: s => !s.siblingTouched,
        fault: (from, ev, res) =>
          ev === "runFrame" && from.pendingMutation === "narrowResize"
            ? { ...res, globalInvalidation: true, state: { ...res.state, siblingTouched: true } }
            : undefined,
      },
      {
        name: "NB-3_NoRedundantRenderOnClampedResize",
        check: s => !s.redundantRender,
        fault: (from, ev, res) =>
          ev === "runFrame" && from.pendingMutation === "clampedResize" && !from.paintDirty && !from.presentationDirty
            ? { ...res, renderedFrame: true, state: { ...res.state, redundantRender: true } }
            : undefined,
      },
      {
        name: "NB-4_ClipToggleInvalidatesClippedSubtree",
        check: s => !s.staleClipSubtree,
        fault: (from, ev, res) =>
          ev === "runFrame" && from.pendingMutation === "clipToggle"
            ? { ...res, narrowInvalidated: false, state: { ...res.state, staleClipSubtree: true } }
            : undefined,
      },
      {
        name: "NB-5_TextMaxLinesDisarmsStaleFitProof",
        check: s => !s.staleFitProofUsed,
        fault: (from, ev, res) =>
          ev === "runFrame" && from.pendingMutation === "textMaxLines" && !from.textFitProofValid
            ? { ...res, state: { ...res.state, staleFitProofUsed: true } }
            : undefined,
      },
    ],
    transitionInvariants: [
      {
        name: "NB-6_ClampedNoOpSkipsPresentAndGlobalInvalidation",
        check: (prev, ev, res) => {
          if (ev !== "runFrame" || prev.pendingMutation !== "clampedResize" || prev.paintDirty || prev.presentationDirty) return true
          return res.ranRustLayout && !res.renderedFrame && !res.globalInvalidation && !res.narrowInvalidated
        },
        fault: (prev, ev, res) =>
          ev === "runFrame" && prev.pendingMutation === "clampedResize" && !prev.paintDirty && !prev.presentationDirty
            ? { ...res, renderedFrame: true }
            : undefined,
      },
    ],
    liveness: [
      {
        name: "NB-7_DirtyStateConvergesInOneFrame",
        when: s => s.layoutDirty || s.paintDirty || s.presentationDirty,
        goal: s => !s.layoutDirty && !s.paintDirty && !s.presentationDirty && s.textFitProofValid,
        fair: (_s, ev) => ev === "runFrame",
        fault: (from, ev, res) =>
          ev === "runFrame" && from.layoutDirty
            ? { ...res, state: from }
            : undefined,
      },
    ],
  })

  expect(report.states).toBeGreaterThan(10)
  expect(report.transitions).toBeGreaterThan(50)
  expect(report.controls.length).toBe(7)
})

test("Single-authority Rust incremental layout: clamped Grid resize skips render & a11y, narrow resize moves 1 cell with 0 sibling visits", () => {
  const app = stubScene({ width: 96, height: 96 }, true)
  const w = signal(14)
  const moved: number[] = []
  try {
    app.scene.update(() => Grid({
      columns: [12, 12, 12, 12],
      rows: [12, 12],
      children: Array.from({ length: 8 }, (_, i) => Rect({
        id: String(i),
        width: i === 0 ? w : 8,
        height: 8,
        onClick: noop,
        style: { fill: "text" },
        connect: () => ({ reposition() { moved.push(i) }, dispose: noop }),
      })),
    }))
    app.tick()
    const grid = app.tree.root.layoutChildren[0]
    const sibling = grid.layoutChildren[7]
    const spec = sibling.spec
    let siblingSpecReads = 0
    Object.defineProperty(sibling, "spec", { configurable: true, get() { siblingSpecReads++; return spec } })
    moved.length = 0

    // Clamped no-op resize inside fixed 12px track: Rust runs incrementally, 0 bounds changed -> 0 renders, 0 repositions!
    w.set(13)
    app.tick()
    expect(app.frames).toHaveLength(1)
    expect(moved).toEqual([])
    expect(siblingSpecReads).toBe(0)

    // Narrow resize inside fixed 12px track: Rust emits 1 EVENT_BOUNDS_CHANGED -> 1 reposition, 0 sibling reads!
    w.set(6)
    app.tick()
    expect(app.frames).toHaveLength(2)
    expect(app.frames.at(-1)).toMatchObject({ layoutPasses: 1, rectWrites: 1 })
    expect(moved).toEqual([0])
    expect(siblingSpecReads).toBe(0)
  } finally {
    app.scene.dispose()
  }
})

test("resolveNodeFitProof disarms on <Text> when maxLines or lineHeight mutates", () => {
  const [maxLines, setMaxLines] = createSignal<number | undefined>(2)
  const [lineHeight, setLineHeight] = createSignal(20)
  const app = mountScene(() => Col({
    width: 120,
    children: Text({
      text: "A\nA",
      get maxLines() { return maxLines() },
      get lineHeight() { return lineHeight() },
    }),
  }))
  try {
    app.tick()
    const textNode = app.tree.root.layoutChildren[0].layoutChildren[0]
    expect(textNode.bounds.height).toBe(40)

    // Changing maxLines 2 -> 1 must disarm stale fit proof and shrink height 40 -> 20 cleanly.
    setMaxLines(1)
    expect(Number.isNaN(resolveNodeFitProof(textNode)[0])).toBe(true)
    app.tick()
    expect(textNode.bounds.height).toBe(20)

    // Changing lineHeight 20 -> 30 must disarm stale fit proof and resize height 20 -> 30 cleanly.
    setLineHeight(30)
    expect(Number.isNaN(resolveNodeFitProof(textNode)[0])).toBe(true)
    app.tick()
    expect(textNode.bounds.height).toBe(30)
  } finally {
    app.dispose()
  }
})
