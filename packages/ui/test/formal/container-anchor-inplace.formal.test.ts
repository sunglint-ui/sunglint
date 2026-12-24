import { expect, test } from "bun:test"
import { modelCheck } from "./model-checker"
import { signal, Grid, Rect } from "../../src"
import { createScene, Compositor, FineTree, type FrameStats } from "../../src/host"
import { manualFrames, noInput, noResources, noop, tablePresenter, unexpected } from "../harness"
import type { Bounds, ViewHost } from "../../src"
import type { AccessibilityNode } from "../../src/host"

// ─────────────────────────────────────────────────────────────────────────────
// Formal Model #54: ContainerAnchorInplaceEquivalence (Stage S1 — Axiom A1 + A5)
//
// Exhaustive BFS + built-in non-vacuous negative ablation controls verifying the
// Rust container-level in-place anchor patching + deferred spatial/snapshot flush
// protocol (`ContainerTransformInplaceEntry` + `flush_pending_container_transforms`):
//
//   CA-1 (DeferredFlushBeforeSpatialRead):
//     Every spatial query (`hit_test`, `locate_node_point`, `query_node_spatial`,
//     `query_node_world_bounds`, `query_drag_regions`) observes the exact current
//     container transform (`spatialSyncedPos === containerPos`).
//
//   CA-2 (DeferredFlushBeforePaintGeoOrFullWalk):
//     Any leaf recolor (`dirty_paint`), leaf resize (`dirty_geo`), or full walk
//     reads `prev_painted` at the exact current `containerPos` (never stale pre-move coords).
//
//   CA-3 (NestedLeafParentMatrixCoherence):
//     Any nested transformed leaf inside the container updates its `parent_matrix`
//     synchronously on container move so subsequent leaf-only moves compose accurately.
//
//   CA-4 (GeoResizeWidensContainerEnvelope):
//     Resizing a child inside a registered container widens `containerEnvelope >= childWidth`
//     (Axiom A5 semilattice envelope) before the next container move.
//
//   CA-5 (MoveDamageCoversBothEndpointsAndWidth):
//     Every container move damages both the previous and new world extents covering
//     at least `childWidth`.
// ─────────────────────────────────────────────────────────────────────────────

interface ContainerAnchorState {
  readonly containerPos: number // 0 | 1 | 2
  readonly nestedLeafPos: number // 0 | 1
  readonly childWidth: number // 1 (narrow) | 2 (wide)
  readonly pendingSync: boolean
  readonly spatialPos: number
  readonly prevPaintedPos: number
  readonly nestedParentPos: number
  readonly containerEnvelope: number
  readonly lastObservedSpatialOk: boolean
  readonly lastPaintReadOk: boolean
  readonly lastDamageOk: boolean
}

type ContainerAnchorEvent =
  | "moveContainer0"
  | "moveContainer1"
  | "moveContainer2"
  | "moveNestedLeaf"
  | "recolorChild"
  | "resizeChildWide"
  | "resizeChildNarrow"
  | "querySpatial"
  | "fullWalk"

const EVENTS: readonly ContainerAnchorEvent[] = [
  "moveContainer0",
  "moveContainer1",
  "moveContainer2",
  "moveNestedLeaf",
  "recolorChild",
  "resizeChildWide",
  "resizeChildNarrow",
  "querySpatial",
  "fullWalk",
]

const INIT: ContainerAnchorState = {
  containerPos: 0,
  nestedLeafPos: 0,
  childWidth: 1,
  pendingSync: false,
  spatialPos: 0,
  prevPaintedPos: 0,
  nestedParentPos: 0,
  containerEnvelope: 1,
  lastObservedSpatialOk: true,
  lastPaintReadOk: true,
  lastDamageOk: true,
}

function flushPending(s: ContainerAnchorState): ContainerAnchorState {
  if (!s.pendingSync) return s
  return {
    ...s,
    pendingSync: false,
    spatialPos: s.containerPos,
    prevPaintedPos: s.containerPos,
  }
}

function stepContainerAnchor(
  s: ContainerAnchorState,
  ev: ContainerAnchorEvent,
): { readonly state: ContainerAnchorState } {
  if (ev === "moveContainer0" || ev === "moveContainer1" || ev === "moveContainer2") {
    const nextPos = ev === "moveContainer0" ? 0 : ev === "moveContainer1" ? 1 : 2
    if (nextPos === s.containerPos) return { state: s }
    const damageOk = s.containerEnvelope >= s.childWidth
    return {
      state: {
        ...s,
        containerPos: nextPos,
        pendingSync: true,
        nestedParentPos: nextPos,
        lastDamageOk: damageOk,
      },
    }
  }
  if (ev === "moveNestedLeaf") {
    const nextLeaf = s.nestedLeafPos === 0 ? 1 : 0
    return {
      state: {
        ...s,
        nestedLeafPos: nextLeaf,
        lastDamageOk: s.nestedParentPos === s.containerPos,
      },
    }
  }
  if (ev === "recolorChild") {
    const flushed = flushPending(s)
    return {
      state: {
        ...flushed,
        lastPaintReadOk: flushed.prevPaintedPos === flushed.containerPos,
      },
    }
  }
  if (ev === "resizeChildWide" || ev === "resizeChildNarrow") {
    const nextW = ev === "resizeChildWide" ? 2 : 1
    if (nextW === s.childWidth) return { state: s }
    const flushed = flushPending(s)
    return {
      state: {
        ...flushed,
        childWidth: nextW,
        containerEnvelope: Math.max(flushed.containerEnvelope, nextW),
        lastPaintReadOk: flushed.prevPaintedPos === flushed.containerPos,
      },
    }
  }
  if (ev === "querySpatial") {
    const flushed = flushPending(s)
    return {
      state: {
        ...flushed,
        lastObservedSpatialOk: flushed.spatialPos === flushed.containerPos,
      },
    }
  }
  // fullWalk: flush prev_painted first, rebuild exact envelope
  const flushed = flushPending(s)
  return {
    state: {
      ...flushed,
      containerEnvelope: flushed.childWidth,
      nestedParentPos: flushed.containerPos,
      lastPaintReadOk: flushed.prevPaintedPos === flushed.containerPos,
    },
  }
}

test("ContainerAnchorInplaceEquivalence: exhaustive BFS verifies deferred spatial/snapshot flush, nested leaf parent coherence, and conservative envelope widening", () => {
  const report = modelCheck<ContainerAnchorState, ContainerAnchorEvent, { readonly state: ContainerAnchorState }>({
    name: "ContainerAnchorInplaceEquivalence",
    initial: INIT,
    events: () => EVENTS,
    step: stepContainerAnchor,
    key: s =>
      `${s.containerPos}:${s.nestedLeafPos}:${s.childWidth}:${+s.pendingSync}:${s.spatialPos}:${s.prevPaintedPos}:${s.nestedParentPos}:${s.containerEnvelope}:${+s.lastObservedSpatialOk}${+s.lastPaintReadOk}${+s.lastDamageOk}`,
    invariants: [
      {
        name: "CA-1-deferred-flush-before-spatial-query",
        check: s => s.lastObservedSpatialOk,
        fault: (from, ev, res) =>
          ev === "querySpatial" && from.pendingSync
            ? { state: { ...res.state, spatialPos: from.spatialPos, lastObservedSpatialOk: from.spatialPos === from.containerPos } }
            : undefined,
      },
      {
        name: "CA-2-deferred-flush-before-paint-geo-or-fullwalk",
        check: s => s.lastPaintReadOk,
        fault: (from, ev, res) =>
          (ev === "recolorChild" || ev === "fullWalk") && from.pendingSync
            ? { state: { ...res.state, prevPaintedPos: from.prevPaintedPos, lastPaintReadOk: from.prevPaintedPos === from.containerPos } }
            : undefined,
      },
      {
        name: "CA-3-nested-leaf-parent-matrix-coherence",
        check: s => s.nestedParentPos === s.containerPos,
        fault: (from, ev, res) =>
          ev === "moveContainer1" && from.containerPos === 0
            ? { state: { ...res.state, nestedParentPos: from.nestedParentPos } }
            : undefined,
      },
      {
        name: "CA-4-geo-resize-widens-container-envelope",
        check: s => s.containerEnvelope >= s.childWidth,
        fault: (from, ev, res) =>
          ev === "resizeChildWide" && from.childWidth === 1
            ? { state: { ...res.state, containerEnvelope: from.containerEnvelope } }
            : undefined,
      },
      {
        name: "CA-5-move-damage-covers-live-child-width",
        check: s => s.lastDamageOk,
        fault: (from, ev, res) =>
          ev === "moveContainer2" && from.containerPos !== 2
            ? { state: { ...res.state, lastDamageOk: false } }
            : undefined,
      },
    ],
  })
  expect(report.states).toBeGreaterThan(20)
  expect(report.transitions).toBeGreaterThan(150)
})

test("Stage S1 live integration: transforming a 64-cell Grid with a nested transformed child patches only anchors (0 order/instance/rect writes) and preserves exact bounds & hit-testing", () => {
  const side = 8
  const cells = side * side
  const tree = new FineTree()
  const compositor = new Compositor()
  const clock = manualFrames()
  const target = { width: side * 12, height: side * 12, pixelWidth: side * 12, pixelHeight: side * 12, scale: 1 }
  const shift = signal(0)
  const all = signal(0)
  const width = signal(8)
  let now = 0
  let lastStats: FrameStats | undefined
  let latestA11y: readonly AccessibilityNode[] = []
  const boxes: Bounds[] = []

  const scene = createScene({
    ...noResources,
    viewTree: tree,
    viewport: () => target,
    requestFrame: clock.requestFrame,
    connectInput: () => ({
      ...noInput(),
      viewHost: (_, bounds, transform) => ({
        text: noResources.text,
        clientBounds: bounds,
        toClientBounds: transform,
        isFocused: () => true,
        registerFocus: unexpected,
      }),
    }),
    presenter: tablePresenter(frame => compositor.plan(frame.batches, target).commit(), true),
    onAccessibility(nodes) { latestA11y = nodes },
    onFrame(stats) { lastStats = stats },
    onError(error) { throw error },
  })

  try {
    scene.update(() => Grid({
      columns: Array(side).fill(12),
      rows: Array(side).fill(12),
      transform: { translateY: all },
      children: Array.from({ length: cells }, (_, i) => Rect({
        width: i === 1 ? width : 8,
        height: 8,
        style: { fill: "accent" },
        transform: i === 0 ? { translateX: shift } : undefined,
        connect: (host: ViewHost) => ({
          reposition() { boxes[i] = host.clientBounds() },
          dispose: noop,
        }),
        accessibility() { return { role: "text", label: String(i) } },
      })),
    }))
    clock.run(now)
    expect(latestA11y.length).toBe(cells)

    // Back-to-back container transforms: MUST patch only anchors (0 order/instance/rect writes!)
    all.set(10)
    clock.run(now += 16)
    expect(lastStats?.orderWrites).toBe(0)
    expect(lastStats?.instanceWrites).toBe(0)
    expect(lastStats?.rectWrites).toBe(0)
    expect(lastStats?.anchorWrites).toBeGreaterThan(0)
    expect(lastStats?.anchorWrites).toBeLessThanOrEqual(2)
    expect(boxes[0]).toEqual({ x: 0, y: 10, width: 8, height: 8 })
    expect(boxes[1]).toEqual({ x: 12, y: 10, width: 8, height: 8 })
    expect(latestA11y[0].bounds).toEqual(boxes[0])
    expect(latestA11y[1].bounds).toEqual(boxes[1])

    // Nested leaf transform after container move composes with y = 10
    shift.set(4)
    clock.run(now += 16)
    expect(lastStats?.orderWrites).toBe(0)
    expect(lastStats?.instanceWrites).toBe(0)
    expect(lastStats?.rectWrites).toBe(0)
    expect(lastStats?.anchorWrites).toBe(1)
    expect(boxes[0]).toEqual({ x: 4, y: 10, width: 8, height: 8 })
    expect(latestA11y[0].bounds).toEqual(boxes[0])

    // Child resize followed by another container move
    width.set(10)
    clock.run(now += 16)
    expect(lastStats?.orderWrites).toBe(0)
    expect(lastStats?.rectWrites).toBe(1)
    expect(boxes[1]).toEqual({ x: 12, y: 10, width: 10, height: 8 })

    all.set(20)
    clock.run(now += 16)
    expect(lastStats?.orderWrites).toBe(0)
    expect(lastStats?.instanceWrites).toBe(0)
    expect(lastStats?.rectWrites).toBe(0)
    expect(boxes[0]).toEqual({ x: 4, y: 20, width: 8, height: 8 })
    expect(boxes[1]).toEqual({ x: 12, y: 20, width: 10, height: 8 })
    expect(latestA11y[0].bounds).toEqual(boxes[0])
    expect(latestA11y[1].bounds).toEqual(boxes[1])
  } finally {
    scene.dispose()
  }
})
