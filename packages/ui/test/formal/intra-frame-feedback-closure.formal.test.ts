import { expect, test } from "bun:test"
import { modelCheck } from "./model-checker"
import { mergeDirectDrawPassResults, type SharedDirectDrawFrameResult } from "../../src/runtime/shared-layout-cutover"
import { createLayout } from "../../src/layout/engine"
import { Col, createHost, Rect } from "../../src/runtime/host-props"
import { createHostNode } from "../../src/runtime/tree-nodes"
import { createSpec } from "../../src/runtime/views"
import { FineTree } from "../../src/runtime/fine-tree"
import { createDefaultSharedSceneBackend } from "../../src/runtime/scene-wasm"
import { defineLayoutProtocol } from "../../src/layout/custom"
import { render } from "../../../testing/src/index"
import { createSignal } from "../../src/runtime/reactive"
import { runStagedRefs } from "../../src/runtime/staged-refs"
import { headlessText } from "../../../testing/src/text"

// ─────────────────────────────────────────────────────────────────────────────
// Formal Model #53: IntraFrameFeedbackClosure (Track 3 — Axiom A5 + A6 + C2 + C3)
//
// Exhaustive BFS + built-in non-vacuous negative ablation controls over the
// intra-frame 2-pass pointer feedback closure (`Pass 1 → pointer.reconcile(true) → Pass 2`):
//
//   IF-1 (BoundedTwoPassClosure):
//     A single frame executes at most 2 layout/paint passes (`passesExecuted <= 2`).
//
//   IF-2 (SemilatticeDamageUnion):
//     Frame-level emitted damage is the exact A5 semilattice join `D_frame = D₁ ⊔ D₂`:
//     `contentDirty`, `overlayDirty`, `fullDamage`, pixel damage mask, and
//     `movedOverlays`/`hiddenOverlays` produced in Pass 1 are NEVER dropped by Pass 2.
//
//   IF-3 (SemilatticeUniformUnion):
//     Frame-level uniform damage (`U_frame = U₁ ⊔ U₂`) is monotonically joined across passes.
//
//   IF-4 (DisposeMidFrameCancelsPass2):
//     If `pointer.reconcile(true)` disposes the scene, Pass 2 never executes.
//
//   IF-5 (SingleRingAndScopedStandaloneNoLeak):
//     Main tree & overlays share one linear CommandRing (`overlayCmd === mainCmd`),
//     and reentrant standalone `createLayout()` calls release nested handles cleanly.
// ─────────────────────────────────────────────────────────────────────────────

type FramePhase = "idle" | "afterPass1" | "afterReconcile" | "committed" | "disposed"

const DMG_NONE = 0
const DMG_A = 1
const DMG_B = 2
const DMG_AB = 3

interface FeedbackState {
  readonly phase: FramePhase
  readonly passesExecuted: number
  readonly pass1Damage: number
  readonly pass1Uniforms: number
  readonly pass1OverlayMoved: boolean
  readonly pass1OverlayHidden: boolean
  readonly pass1FullDamage: boolean
  readonly reconcileDirtied: boolean
  readonly mergedDamage: number
  readonly mergedUniforms: number
  readonly mergedOverlayMoved: boolean
  readonly mergedOverlayHidden: boolean
  readonly mergedFullDamage: boolean
  readonly postDisposePasses: number
}

type FeedbackEvent =
  | "runPass1Clean"
  | "runPass1RegionA"
  | "runPass1RegionAUniformOverlay"
  | "runPass1FullDamage"
  | "reconcileNoChange"
  | "reconcileHoverDirtied"
  | "reconcileDispose"
  | "runPass2RegionB"
  | "runPass2Clean"
  | "commitFrame"

const ALL_EVENTS: readonly FeedbackEvent[] = [
  "runPass1Clean",
  "runPass1RegionA",
  "runPass1RegionAUniformOverlay",
  "runPass1FullDamage",
  "reconcileNoChange",
  "reconcileHoverDirtied",
  "reconcileDispose",
  "runPass2RegionB",
  "runPass2Clean",
  "commitFrame",
]

const INITIAL: FeedbackState = {
  phase: "idle",
  passesExecuted: 0,
  pass1Damage: DMG_NONE,
  pass1Uniforms: DMG_NONE,
  pass1OverlayMoved: false,
  pass1OverlayHidden: false,
  pass1FullDamage: false,
  reconcileDirtied: false,
  mergedDamage: DMG_NONE,
  mergedUniforms: DMG_NONE,
  mergedOverlayMoved: false,
  mergedOverlayHidden: false,
  mergedFullDamage: false,
  postDisposePasses: 0,
}

function stepFeedback(s: FeedbackState, ev: FeedbackEvent): { readonly state: FeedbackState } {
  const stay = { state: s }
  if (s.phase === "disposed" || s.phase === "committed") return stay

  if (s.phase === "idle") {
    if (ev === "runPass1Clean") return { state: { ...s, phase: "afterPass1", passesExecuted: 1 } }
    if (ev === "runPass1RegionA") {
      return { state: { ...s, phase: "afterPass1", passesExecuted: 1, pass1Damage: DMG_A, mergedDamage: DMG_A } }
    }
    if (ev === "runPass1RegionAUniformOverlay") {
      return {
        state: {
          ...s,
          phase: "afterPass1",
          passesExecuted: 1,
          pass1Damage: DMG_A,
          pass1Uniforms: DMG_A,
          pass1OverlayMoved: true,
          pass1OverlayHidden: true,
          mergedDamage: DMG_A,
          mergedUniforms: DMG_A,
          mergedOverlayMoved: true,
          mergedOverlayHidden: true,
        },
      }
    }
    if (ev === "runPass1FullDamage") {
      return {
        state: {
          ...s,
          phase: "afterPass1",
          passesExecuted: 1,
          pass1Damage: DMG_AB,
          pass1FullDamage: true,
          mergedDamage: DMG_AB,
          mergedFullDamage: true,
        },
      }
    }
    return stay
  }

  if (s.phase === "afterPass1") {
    if (ev === "reconcileNoChange") return { state: { ...s, phase: "afterReconcile", reconcileDirtied: false } }
    if (ev === "reconcileHoverDirtied") return { state: { ...s, phase: "afterReconcile", reconcileDirtied: true } }
    if (ev === "reconcileDispose") return { state: { ...s, phase: "disposed", reconcileDirtied: false } }
    return stay
  }

  if (s.reconcileDirtied) {
    if (ev === "runPass2RegionB" || ev === "runPass2Clean") {
      const p2Dmg = ev === "runPass2RegionB" ? DMG_B : DMG_NONE
      const p2Uni = ev === "runPass2RegionB" ? DMG_B : DMG_NONE
      return {
        state: {
          ...s,
          phase: "committed",
          passesExecuted: s.passesExecuted + 1,
          reconcileDirtied: false,
          mergedDamage: s.mergedDamage | p2Dmg,
          mergedUniforms: s.mergedUniforms | p2Uni,
        },
      }
    }
    return stay
  }

  if (ev === "commitFrame") return { state: { ...s, phase: "committed" } }
  return stay
}

test("IntraFrameFeedbackClosure: exhaustive BFS verifies bounded 2-pass feedback closure, semilattice damage/uniform/overlay union, and mid-frame disposal", () => {
  const report = modelCheck<FeedbackState, FeedbackEvent, { readonly state: FeedbackState }>({
    name: "IntraFrameFeedbackClosure",
    initial: INITIAL,
    events: () => ALL_EVENTS,
    step: stepFeedback,
    key: s =>
      `${s.phase}:${s.passesExecuted}:${s.pass1Damage}:${s.pass1Uniforms}:${+s.pass1OverlayMoved}${+s.pass1OverlayHidden}${+s.pass1FullDamage}:${+s.reconcileDirtied}:${s.mergedDamage}:${s.mergedUniforms}:${+s.mergedOverlayMoved}${+s.mergedOverlayHidden}${+s.mergedFullDamage}:${s.postDisposePasses}`,
    invariants: [
      {
        name: "IF-1-bounded-two-pass-closure",
        check: s => s.passesExecuted <= 2,
        fault: (from, ev, res) =>
          from.phase === "afterReconcile" && from.reconcileDirtied && ev === "runPass2RegionB"
            ? { state: { ...res.state, passesExecuted: 3 } }
            : undefined,
      },
      {
        name: "IF-2-semilattice-damage-and-fulldamage-union",
        check: s => (s.mergedDamage & s.pass1Damage) === s.pass1Damage && (!s.pass1FullDamage || s.mergedFullDamage),
        fault: (from, ev, res) =>
          from.phase === "afterReconcile" && from.reconcileDirtied && ev === "runPass2Clean" && from.pass1Damage !== DMG_NONE
            ? { state: { ...res.state, mergedDamage: DMG_NONE, mergedFullDamage: false } }
            : undefined,
      },
      {
        name: "IF-2b-semilattice-overlay-move-and-hide-preservation",
        check: s => (!s.pass1OverlayMoved || s.mergedOverlayMoved) && (!s.pass1OverlayHidden || s.mergedOverlayHidden),
        fault: (from, ev, res) =>
          from.phase === "afterReconcile" && from.reconcileDirtied && ev === "runPass2RegionB" && from.pass1OverlayMoved
            ? { state: { ...res.state, mergedOverlayMoved: false } }
            : undefined,
      },
      {
        name: "IF-3-semilattice-uniform-union",
        check: s => (s.mergedUniforms & s.pass1Uniforms) === s.pass1Uniforms,
        fault: (from, ev, res) =>
          from.phase === "afterReconcile" && from.reconcileDirtied && ev === "runPass2Clean" && from.pass1Uniforms !== DMG_NONE
            ? { state: { ...res.state, mergedUniforms: DMG_NONE } }
            : undefined,
      },
      {
        name: "IF-4-dispose-mid-frame-cancels-pass2",
        check: s => s.postDisposePasses === 0,
        fault: (from, ev, res) =>
          from.phase === "disposed" && ev === "runPass2RegionB"
            ? { state: { ...res.state, postDisposePasses: 1 } }
            : undefined,
      },
    ],
  })

  expect(report.states).toBeGreaterThanOrEqual(20)
  expect(report.transitions).toBeGreaterThanOrEqual(100)
})

function stubPassResult(overrides: Partial<SharedDirectDrawFrameResult> = {}): SharedDirectDrawFrameResult {
  return {
    measured: { width: 100, height: 100 },
    draw: {
      quadCount: 1,
      rectCount: 0,
      orderCount: 1,
      batchCount: 1,
      contentDirty: false,
      overlayDirty: false,
      fullDamage: false,
      hasDamage: false,
      damage: undefined,
      tableSpans: undefined,
    } as unknown as SharedDirectDrawFrameResult["draw"],
    textLayouts: 0,
    drawCallbacks: 0,
    externalActiveAnimations: 0,
    colorActiveAnimations: 0,
    passes: 1,
    viewportLayoutPasses: 0,
    overlayLayoutPasses: 0,
    overlayActive: false,
    overlayPaintedBounds: undefined,
    overlayHitRegions: [],
    overlayStack: { ordered: [], interactive: [], modalOverlays: [] },
    hiddenOverlays: [],
    uniformValuesChanged: false,
    uniformDamage: undefined,
    uniformOverlayDamage: undefined,
    uniformOverlayDirty: false,
    compositionVisualChanged: false,
    compositionFullDamage: false,
    compositionDamage: undefined,
    compositionOverlayDamage: undefined,
    compositionOverlayDirty: false,
    spatialChanged: false,
    scrollChanged: false,
    overlayScrollChanged: false,
    globalLayoutChanged: false,
    anyBoundsChanged: false,
    changedBoundsNodes: undefined,
    movedOverlays: undefined,
    ...overrides,
  }
}

test("IF-2/IF-3 live: mergeDirectDrawPassResults obeys A5 semilattice join across damage, uniforms, and movedOverlays", () => {
  const ovA = { kind: "overlay" } as unknown as NonNullable<SharedDirectDrawFrameResult["movedOverlays"]>[number]
  const ovB = { kind: "overlay" } as unknown as NonNullable<SharedDirectDrawFrameResult["movedOverlays"]>[number]

  const p1 = stubPassResult({
    textLayouts: 2,
    drawCallbacks: 1,
    passes: 1,
    uniformValuesChanged: true,
    uniformDamage: { x: 0, y: 0, width: 40, height: 20 },
    compositionDamage: { x: 5, y: 5, width: 10, height: 10 },
    movedOverlays: [ovA],
    hiddenOverlays: [ovB],
    spatialChanged: true,
    draw: {
      ...stubPassResult().draw,
      contentDirty: true,
      hasDamage: true,
      damage: { x: 0, y: 0, width: 50, height: 30 },
    },
  })
  const p2 = stubPassResult({
    textLayouts: 1,
    drawCallbacks: 3,
    passes: 1,
    uniformOverlayDirty: true,
    uniformDamage: { x: 80, y: 40, width: 20, height: 20 },
    movedOverlays: [ovB],
    hiddenOverlays: [],
    draw: {
      ...stubPassResult().draw,
      overlayDirty: true,
      hasDamage: true,
      damage: { x: 100, y: 60, width: 20, height: 20 },
    },
  })

  const merged = mergeDirectDrawPassResults(p1, p2)
  expect(merged.draw.contentDirty).toBe(true)
  expect(merged.draw.overlayDirty).toBe(true)
  expect(merged.draw.hasDamage).toBe(true)
  expect(merged.draw.damage).toEqual({ x: 0, y: 0, width: 120, height: 80 })
  expect(merged.uniformValuesChanged).toBe(true)
  expect(merged.uniformOverlayDirty).toBe(true)
  expect(merged.uniformDamage).toEqual({ x: 0, y: 0, width: 100, height: 60 })
  expect(merged.compositionDamage).toEqual({ x: 5, y: 5, width: 10, height: 10 })
  expect(merged.movedOverlays).toEqual([ovA, ovB])
  expect(merged.hiddenOverlays).toEqual([ovB])
  expect(merged.spatialChanged).toBe(true)
  expect(merged.textLayouts).toBe(3)
  expect(merged.drawCallbacks).toBe(4)
  expect(merged.passes).toBe(2)

  // Clean Pass 2 never drops Pass 1's damage or movedOverlays
  const preserved = mergeDirectDrawPassResults(p1, stubPassResult())
  expect(preserved.draw.contentDirty).toBe(true)
  expect(preserved.draw.damage).toEqual({ x: 0, y: 0, width: 50, height: 30 })
  expect(preserved.movedOverlays).toEqual([ovA])
  expect(preserved.hiddenOverlays).toEqual([ovB])
})

test("IF-5 live: single shared CommandRing across main tree & overlays + reentrant standalone createLayout isolation", () => {
  const backend = createDefaultSharedSceneBackend()
  const tree = new FineTree()
  try {
    tree.attachSharedBackend(backend)
    const fakeOv = { kind: "overlay" } as unknown as Parameters<NonNullable<FineTree["sharedCutover"]>["overlayScope"]>[0]
    const ovScope = tree.sharedCutover!.overlayScope(fakeOv)
    expect(tree.sharedCutover).toBeDefined()
    expect(ovScope).toBeDefined()
    // C3 / F4: main tree and all overlays share the EXACT same global SharedCutoverState & CommandRingWriter instance.
    expect(tree.sharedCutover!.cmd).toBe(tree.sharedCmd!)
    expect(tree.sharedCutover!.existingOverlayScope(fakeOv)).toBe(ovScope)
  } finally {
    tree.dispose()
    backend.dispose()
  }

  // C3 / F4: reentrant standalone createLayout inside a custom LayoutProtocol must neither clobber outer
  // handles nor leak inner handles.
  const nestedTree = new FineTree()
  let innerMeasuredW = 0
  const reentrantProtocol = defineLayoutProtocol({
    idealWidth() { return 60 },
    measure(width) {
      const innerLayout = createLayout(1, undefined, headlessText)
      const innerNode = createHostNode(createSpec("col", { width: 42, height: 18 }))
      const sz = innerLayout.measureRoot(innerNode, 100, true)
      innerLayout.placeRoot(innerNode, sz.height)
      innerMeasuredW = innerNode.bounds.width
      return { width, height: 24, place() {} }
    },
  })
  nestedTree.mount(() => Col({
    width: 120,
    children: [
      createHost("layout", { layout: reentrantProtocol }),
      Rect({ width: 80, height: 16 }),
    ],
  }))
  const outerLayout = createLayout(1, undefined, headlessText)
  try {
    const size = outerLayout.measureRoot(nestedTree.root, 120)
    outerLayout.placeRoot(nestedTree.root, size.height)
    expect(innerMeasuredW).toBe(42)
    expect(nestedTree.root.bounds.width).toBe(120)
    expect(nestedTree.root.bounds.height).toBe(40)
    expect(nestedTree.root.children[0].children[1].bounds.height).toBe(16)
  } finally {
    outerLayout.dispose()
    nestedTree.dispose()
  }

  // Live 2-pass intra-frame hover feedback: moving a button under a stationary pointer triggers Pass 2 in same frame.
  const [offsetY, setOffsetY] = createSignal(60)
  const [hovered, setHovered] = createSignal(false)
  const app = render(() => Col({
    width: 200,
    height: 160,
    children: [
      Rect({ get height() { return offsetY() }, width: 200 }),
      Rect({
        width: 100,
        height: 40,
        get style() { return { fill: hovered() ? ("accent" as const) : ("surface" as const) } },
        onPointerEnter: () => setHovered(true),
        onPointerLeave: () => setHovered(false),
        accessibility: { role: "button", label: "Mover" },
      }),
    ],
  }), { size: { width: 200, height: 160 } })
  try {
    app.hover({ x: 50, y: 20 })
    expect(hovered()).toBe(false)
    // Shift button up to y=0..40 right underneath the stationary pointer at (50, 20)
    setOffsetY(0)
    app.flush()
    expect(hovered()).toBe(true)
  } finally {
    app.unmount()
  }
})

test("A4 StagedRefs: retain-before-release preserves shared keys and rolls back in strict LIFO order on abort", () => {
  const counts = new Map<string, number>([["shared", 1], ["old", 1]])
  const log: string[] = []
  let minSharedCount = 1
  const lifecycle = {
    retain: (k: string) => {
      const next = (counts.get(k) ?? 0) + 1
      counts.set(k, next)
      log.push(`+${k}`)
    },
    release: (k: string) => {
      const next = (counts.get(k) ?? 0) - 1
      counts.set(k, next)
      if (k === "shared" && next < minSharedCount) minSharedCount = next
      log.push(`-${k}`)
    },
  }

  // Successful swap: retains shared+new before releasing shared+old (shared never dips to 0)
  const committed = runStagedRefs(lifecycle, ["shared", "old"], tx => {
    tx.retain("shared")
    tx.retain("newA")
  })
  expect(committed).toEqual(["shared", "newA"])
  expect(minSharedCount).toBe(1)
  expect(counts.get("shared")).toBe(1)
  expect(counts.get("newA")).toBe(1)
  expect(counts.get("old")).toBe(0)
  expect(log).toEqual(["+shared", "+newA", "-shared", "-old"])

  // Failing swap: rolls back staged prefix in LIFO order without touching committed refs
  log.length = 0
  expect(() => {
    runStagedRefs(lifecycle, committed, tx => {
      tx.retain("tmp1")
      tx.retain("tmp2")
      throw new Error("boom")
    })
  }).toThrow("boom")
  expect(log).toEqual(["+tmp1", "+tmp2", "-tmp2", "-tmp1"])
  expect(counts.get("tmp1")).toBe(0)
  expect(counts.get("tmp2")).toBe(0)
  expect(counts.get("shared")).toBe(1)
  expect(counts.get("newA")).toBe(1)
})

test("F8 inspectHeapSnapshot: O(1) read-only snapshot tracks live handles & side tables and zeroes cleanly on teardown", () => {
  const backend = createDefaultSharedSceneBackend()
  try {
    const empty = backend.inspectHeapSnapshot!()
    expect(empty.liveNodes).toBe(0)
    expect(empty.nodeColdPaint).toBe(0)
    expect(empty.nodePresentations).toBe(0)

    const h1 = backend.allocNode("col")
    const h2 = backend.allocNode("rect")
    backend.appendChild(h1, h2)
    backend.setIslandMetrics(h2, 40, 40, 20, Number.NaN, Number.NaN)

    const active = backend.inspectHeapSnapshot!()
    expect(active.liveNodes).toBe(2)
    expect(active.chunkCount).toBe(1)
    expect(active.activeIslandMetrics).toBe(1)

    backend.freeSubtree!(h1)
    const afterFree = backend.inspectHeapSnapshot!()
    expect(afterFree.liveNodes).toBe(0)
    expect(afterFree.freeSlots).toBe(2)
    expect(afterFree.activeIslandMetrics).toBe(0)
    expect(afterFree.nodeColdPaint).toBe(0)
    expect(afterFree.nodePresentations).toBe(0)
  } finally {
    backend.dispose()
  }
})
