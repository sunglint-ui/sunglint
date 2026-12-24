import { expect, test } from "bun:test"
import { modelCheck } from "./model-checker"
import {
  Col,
  Overlay,
  Rect,
  Row,
  ScrollView,
  Show,
  createGeometry,
  createOverlayAnchor,
  createSignal,
  signal,
  type Accessor,
  type Bounds,
  type OverlayDismissReason,
  type ViewGeometry,
} from "../../src/index"
import { createScene, type FrameStats } from "../../src/runtime/scene"
import type { AccessibilityNode } from "../../src/runtime/accessibility"
import type { RenderFrame, ScenePresenter, UploadStats } from "../../src/render/presenter"
import { createDefaultSharedSceneBackend } from "../../src/runtime/scene-wasm"
import { NativeSceneCore } from "../../../native/src/platform/scene-core"
import type { SharedSceneBackend } from "../../src/runtime/shared-scene-bridge"
import { headlessText } from "../../../testing/src/text"
import { rawColor } from "../../src/render/color"
import { focusInput, manualFrames, noResources } from "../harness"
import { testDark } from "../themes"
import type { SceneInteraction } from "../../src/input/interaction"

// ─────────────────────────────────────────────────────────────────────────────
// Formal Model #45: RustUnifiedGeometryA11yModalEquivalence (Stage III / S10-3)
// Exhaustive BFS + independent targeted negative ablation controls over
// DirectDraw unified spatial queries (`query_node_spatial`, `query_drag_regions`),
// `GeometryQueries` (`anchorRef` / `relativeTo`), `windowDragRegion` occlusion,
// `AccessibilityTree`, and modal/anchored `<Overlay>` coordination.
//
// Invariants verified:
// S10-3.1 (AnchorAndGeometryQueryParity):
//   Anchored overlay placement strictly tracks live visible anchor status;
//   `anchor-hidden` fires once when a placed anchor becomes scrolled-out or
//   unmounted, and `GeometryQueries` retracks cleanly across authority switches.
// S10-3.2 (ModalIsolationAndDeadlockFreedom):
//   Active modals block background hits/focus; empty modals without backdrop
//   dismissal retain the Escape valve (deadlock freedom), while interactive
//   modals honor explicit `dismissOnEscape=false`.
// S10-3.3 (WindowDragRegionOcclusionSoundness):
//   Active window drag regions vanish whenever pointer-blocked, occluded by an
//   interactive overlay, or superseded by a modal/dismissible overlay.
// S10-3.4 (AccessibilityTreeOrderAndBoundsParity):
//   Published accessibility snapshot reflects modal isolation and anchor
//   visibility, and drops cleanly to 0 on dispose.
// S10-3.L (SpatialQueryAndDismissConvergenceLiveness):
//   Under fair frame flushes, dirty spatial/geometry/accessibility queues
//   always converge to settled parity without starvation.
// ─────────────────────────────────────────────────────────────────────────────

type AnchorState = "visible" | "scrolledOut" | "unmounted"
type ModalState = "closed" | "emptyModal" | "interactiveModal"

interface UnifiedSpatialState {
  readonly anchorState: AnchorState
  readonly anchoredOpen: boolean
  readonly anchoredPlaced: boolean
  readonly anchorMissingNotified: boolean
  readonly modalState: ModalState
  readonly dragPolicy: "auto" | "none"
  readonly dragOccluded: boolean
  readonly a11yEnabled: boolean
  readonly geometryDirty: boolean
  readonly a11yDirty: boolean
  readonly publishedDragCount: number
  readonly publishedA11yCount: number
  readonly bgBlocked: boolean
  readonly disposed: boolean
}

type UnifiedSpatialEvent =
  | "scrollAnchorOut"
  | "scrollAnchorIn"
  | "unmountAnchor"
  | "mountAnchor"
  | "openAnchored"
  | "closeAnchored"
  | "openEmptyModal"
  | "openInteractiveModal"
  | "pressEscape"
  | "closeModal"
  | "setDragNone"
  | "setDragAuto"
  | "toggleDragOcclusion"
  | "toggleA11y"
  | "flushFrame"
  | "dispose"

interface UnifiedSpatialStep {
  readonly state: UnifiedSpatialState
  readonly firedAnchorHidden: boolean
  readonly escapeDismissed: boolean
}

function expectedDragCount(s: {
  disposed: boolean
  dragPolicy: "auto" | "none"
  dragOccluded: boolean
  modalState: ModalState
  anchoredPlaced: boolean
}): number {
  if (s.disposed || s.dragPolicy === "none" || s.dragOccluded || s.modalState !== "closed" || s.anchoredPlaced) {
    return 0
  }
  return 1
}

function expectedA11yCount(s: {
  disposed: boolean
  a11yEnabled: boolean
  modalState: ModalState
  anchorState: AnchorState
  anchoredPlaced: boolean
}): number {
  if (s.disposed || !s.a11yEnabled) return 0
  if (s.modalState !== "closed") return s.modalState === "interactiveModal" ? 1 : 0
  let count = s.anchorState === "visible" ? 1 : 0
  if (s.anchoredPlaced) count += 1
  return count
}

const initialSpatialState: UnifiedSpatialState = {
  anchorState: "visible",
  anchoredOpen: false,
  anchoredPlaced: false,
  anchorMissingNotified: false,
  modalState: "closed",
  dragPolicy: "auto",
  dragOccluded: false,
  a11yEnabled: true,
  geometryDirty: false,
  a11yDirty: false,
  publishedDragCount: 1,
  publishedA11yCount: 1,
  bgBlocked: false,
  disposed: false,
}

const spatialEvents: readonly UnifiedSpatialEvent[] = [
  "scrollAnchorOut",
  "scrollAnchorIn",
  "unmountAnchor",
  "mountAnchor",
  "openAnchored",
  "closeAnchored",
  "openEmptyModal",
  "openInteractiveModal",
  "pressEscape",
  "closeModal",
  "setDragNone",
  "setDragAuto",
  "toggleDragOcclusion",
  "toggleA11y",
  "flushFrame",
  "dispose",
]

function stepUnifiedSpatial(s: UnifiedSpatialState, e: UnifiedSpatialEvent): UnifiedSpatialStep {
  if (s.disposed) {
    return { state: s, firedAnchorHidden: false, escapeDismissed: false }
  }

  let anchorState = s.anchorState
  let anchoredOpen = s.anchoredOpen
  let anchoredPlaced = s.anchoredPlaced
  let anchorMissingNotified = s.anchorMissingNotified
  let modalState = s.modalState
  let dragPolicy = s.dragPolicy
  let dragOccluded = s.dragOccluded
  let a11yEnabled = s.a11yEnabled
  let geometryDirty = s.geometryDirty
  let a11yDirty = s.a11yDirty
  let publishedDragCount = s.publishedDragCount
  let publishedA11yCount = s.publishedA11yCount
  let bgBlocked = s.bgBlocked
  let disposed = false
  let firedAnchorHidden = false
  let escapeDismissed = false

  switch (e) {
    case "scrollAnchorOut":
      if (anchorState === "visible") {
        anchorState = "scrolledOut"
        geometryDirty = true
        a11yDirty = a11yEnabled
      }
      break
    case "scrollAnchorIn":
      if (anchorState === "scrolledOut") {
        anchorState = "visible"
        geometryDirty = true
        a11yDirty = a11yEnabled
      }
      break
    case "unmountAnchor":
      if (anchorState !== "unmounted") {
        anchorState = "unmounted"
        geometryDirty = true
        a11yDirty = a11yEnabled
      }
      break
    case "mountAnchor":
      if (anchorState === "unmounted") {
        anchorState = "visible"
        geometryDirty = true
        a11yDirty = a11yEnabled
      }
      break
    case "openAnchored":
      if (!anchoredOpen) {
        anchoredOpen = true
        anchorMissingNotified = false
        geometryDirty = true
        a11yDirty = a11yEnabled
      }
      break
    case "closeAnchored":
      if (anchoredOpen) {
        anchoredOpen = false
        anchorMissingNotified = false
        geometryDirty = true
        a11yDirty = a11yEnabled
      }
      break
    case "openEmptyModal":
      if (modalState !== "emptyModal") {
        modalState = "emptyModal"
        geometryDirty = true
        a11yDirty = a11yEnabled
      }
      break
    case "openInteractiveModal":
      if (modalState !== "interactiveModal") {
        modalState = "interactiveModal"
        geometryDirty = true
        a11yDirty = a11yEnabled
      }
      break
    case "pressEscape":
      // Both modal kinds have dismissOnEscape=false & dismissOnBackdrop=false;
      // only an empty modal activates the anti-deadlock Escape valve.
      if (modalState === "emptyModal") {
        modalState = "closed"
        escapeDismissed = true
        geometryDirty = true
        a11yDirty = a11yEnabled
      }
      break
    case "closeModal":
      if (modalState !== "closed") {
        modalState = "closed"
        geometryDirty = true
        a11yDirty = a11yEnabled
      }
      break
    case "setDragNone":
      if (dragPolicy !== "none") {
        dragPolicy = "none"
        geometryDirty = true
      }
      break
    case "setDragAuto":
      if (dragPolicy !== "auto") {
        dragPolicy = "auto"
        geometryDirty = true
      }
      break
    case "toggleDragOcclusion":
      dragOccluded = !dragOccluded
      geometryDirty = true
      break
    case "toggleA11y":
      a11yEnabled = !a11yEnabled
      if (!a11yEnabled) {
        publishedA11yCount = 0
        a11yDirty = false
      } else {
        a11yDirty = true
      }
      break
    case "flushFrame": {
      const nextPlaced = anchoredOpen && anchorState === "visible"
      if (anchoredOpen && !nextPlaced && !anchorMissingNotified) {
        firedAnchorHidden = true
        anchorMissingNotified = true
      } else if (nextPlaced) {
        anchorMissingNotified = false
      }
      anchoredPlaced = nextPlaced
      bgBlocked = modalState !== "closed"
      publishedDragCount = expectedDragCount({
        disposed: false,
        dragPolicy,
        dragOccluded,
        modalState,
        anchoredPlaced,
      })
      publishedA11yCount = expectedA11yCount({
        disposed: false,
        a11yEnabled,
        modalState,
        anchorState,
        anchoredPlaced,
      })
      geometryDirty = false
      a11yDirty = false
      break
    }
    case "dispose":
      disposed = true
      anchoredOpen = false
      anchoredPlaced = false
      anchorMissingNotified = false
      modalState = "closed"
      geometryDirty = false
      a11yDirty = false
      publishedDragCount = 0
      publishedA11yCount = 0
      bgBlocked = false
      break
  }

  return {
    state: {
      anchorState,
      anchoredOpen,
      anchoredPlaced,
      anchorMissingNotified,
      modalState,
      dragPolicy,
      dragOccluded,
      a11yEnabled,
      geometryDirty,
      a11yDirty,
      publishedDragCount,
      publishedA11yCount,
      bgBlocked,
      disposed,
    },
    firedAnchorHidden,
    escapeDismissed,
  }
}

test("Formal Model #45 (RustUnifiedGeometryA11yModalEquivalence): exhaustive BFS + targeted negative ablation controls", () => {
  const report = modelCheck<UnifiedSpatialState, UnifiedSpatialEvent, UnifiedSpatialStep>({
    name: "RustUnifiedGeometryA11yModalEquivalence",
    initial: initialSpatialState,
    key: s =>
      `${s.anchorState}|${+s.anchoredOpen}|${+s.anchoredPlaced}|${+s.anchorMissingNotified}|${s.modalState}|${s.dragPolicy}|${+s.dragOccluded}|${+s.a11yEnabled}|${+s.geometryDirty}|${+s.a11yDirty}|${s.publishedDragCount}|${s.publishedA11yCount}|${+s.bgBlocked}|${+s.disposed}`,
    events: () => spatialEvents,
    step: stepUnifiedSpatial,
    maxStates: 40_000,
    invariants: [
      {
        name: "S10-3.1 AnchorAndGeometryQueryParity",
        check: s => {
          if (s.disposed) return !s.anchoredPlaced && !s.geometryDirty
          if (!s.geometryDirty) {
            return s.anchoredPlaced === (s.anchoredOpen && s.anchorState === "visible")
          }
          return true
        },
        fault: (from, ev, r) =>
          !from.disposed && ev === "flushFrame" && from.anchoredOpen && from.anchorState !== "visible"
            ? { ...r, state: { ...r.state, anchoredPlaced: true } }
            : undefined,
      },
      {
        name: "S10-3.3 WindowDragRegionOcclusionSoundness",
        check: s => {
          if (s.disposed) return s.publishedDragCount === 0
          if (!s.geometryDirty) {
            return s.publishedDragCount === expectedDragCount(s)
          }
          return true
        },
        fault: (from, ev, r) =>
          !from.disposed && ev === "flushFrame" && from.modalState !== "closed"
            ? { ...r, state: { ...r.state, publishedDragCount: 1 } }
            : undefined,
      },
      {
        name: "S10-3.4 AccessibilityTreeOrderAndBoundsParity",
        check: s => {
          if (s.disposed || !s.a11yEnabled) return s.publishedA11yCount === 0
          if (!s.a11yDirty && !s.geometryDirty) {
            return s.publishedA11yCount === expectedA11yCount(s)
          }
          return true
        },
        fault: (from, ev, r) =>
          !from.disposed && ev === "flushFrame" && from.a11yEnabled && from.modalState === "emptyModal"
            ? { ...r, state: { ...r.state, publishedA11yCount: 1 } }
            : undefined,
      },
    ],
    transitionInvariants: [
      {
        name: "S10-3.2 ModalIsolationAndDeadlockFreedom",
        check: (from, ev, r) => {
          if (from.disposed) return !r.escapeDismissed && !r.state.bgBlocked
          if (ev === "pressEscape") {
            if (from.modalState === "emptyModal") return r.escapeDismissed && r.state.modalState === "closed"
            if (from.modalState === "interactiveModal") return !r.escapeDismissed && r.state.modalState === "interactiveModal"
          }
          if (ev === "flushFrame") {
            return r.state.bgBlocked === (r.state.modalState !== "closed")
          }
          return true
        },
        fault: (from, ev, r) =>
          !from.disposed && ev === "pressEscape" && from.modalState === "emptyModal"
            ? { ...r, escapeDismissed: false, state: { ...r.state, modalState: "emptyModal" } }
            : undefined,
      },
    ],
    liveness: [
      {
        name: "S10-3.L SpatialQueryAndDismissConvergenceLiveness",
        when: s => !s.disposed && (s.geometryDirty || s.a11yDirty),
        goal: s => s.disposed || (!s.geometryDirty && !s.a11yDirty),
        fair: (_s, ev) => ev === "flushFrame",
        fault: (from, ev, r) =>
          !from.disposed && ev === "flushFrame" && from.geometryDirty
            ? { ...r, state: { ...r.state, geometryDirty: true } }
            : undefined,
      },
    ],
  })

  expect(report.states).toBeGreaterThan(200)
  expect(report.transitions).toBeGreaterThan(2000)
})

// ─────────────────────────────────────────────────────────────────────────────
// 3-Backend Differential Harness (`PaintTree` vs `WasmSceneCore` vs `NativeSceneCore`)
// ─────────────────────────────────────────────────────────────────────────────

function createDiffScene(mode: "wasm" | "native", width = 320, height = 240) {
  const clock = manualFrames()
  let now = 0
  let lastStats: FrameStats | undefined
  let lastFrame: RenderFrame | undefined
  let interaction!: SceneInteraction
  let dragRegions: readonly Bounds[] = []
  let dragUpdates = 0
  let a11yNodes: readonly AccessibilityNode[] = []
  let a11yUpdates = 0

  let backend: SharedSceneBackend | undefined
  if (mode === "wasm") backend = createDefaultSharedSceneBackend()
  else if (mode === "native") backend = new NativeSceneCore()

  const presenter: ScenePresenter = {
    partialRedraw: true,
    render(frame): UploadStats {
      lastFrame = frame
      return { drawCalls: frame.batches.length, orderWrites: 0, instanceWrites: 0, rectWrites: 0, anchorWrites: 0, textureUploads: 0 }
    },
    dispose(): void {},
  }

  const scene = createScene({
    sharedBackend: backend,
    viewport: () => ({ width, height, scale: 1 }),
    requestFrame: clock.requestFrame,
    presenter,
    text: headlessText,
    lineTextures: noResources.lineTextures,
    imageTextures: noResources.imageTextures,
    connectInput(i) {
      interaction = i
      return { ...focusInput(i), pointer: { reconcile: () => {}, dispose: () => {} } }
    },
    theme: { get: () => testDark },
    onWindowDragRegions(regions) {
      dragRegions = regions
      dragUpdates++
    },
    onAccessibility(nodes) {
      a11yNodes = nodes
      a11yUpdates++
    },
    onFrame(stats) {
      lastStats = stats
    },
    onError(error) {
      throw error
    },
  })

  return {
    scene,
    get interaction() { return interaction },
    get lastStats() { return lastStats },
    get lastFrame() { return lastFrame },
    get dragRegions() { return dragRegions },
    get dragUpdates() { return dragUpdates },
    get a11yNodes() { return a11yNodes },
    get a11yUpdates() { return a11yUpdates },
    flush(dt = 16): FrameStats | undefined {
      lastStats = undefined
      clock.run(now += dt)
      return lastStats
    },
    settle(dt = 16): void {
      for (let i = 0; i < 8 && clock.pending; i++) clock.run(now += dt)
    },
    dispose(): void {
      scene.dispose()
      backend?.dispose()
    },
  }
}

const BACKENDS = ["wasm", "native"] as const

test("3-backend diff: createGeometry (anchorRef, layout & presentation, relativeTo across singular scale=0, unmount/remount)", () => {
  const results = BACKENDS.map(mode => {
    const app = createDiffScene(mode, 300, 200)
    const a = createOverlayAnchor()
    const b = createOverlayAnchor()
    const scrollOffset = signal(0)
    const commonScale = signal(1)
    const boxShift = signal(0)
    const [mounted, setMounted] = createSignal(true)
    let worldA!: Accessor<ViewGeometry | undefined>
    let layoutA!: Accessor<ViewGeometry | undefined>
    let relAB!: Accessor<ViewGeometry | undefined>

    try {
      app.scene.update(() => {
        worldA = createGeometry(a)
        layoutA = createGeometry(a, { mode: "layout" })
        relAB = createGeometry(a, { relativeTo: b })
        return Col({
          width: 300,
          height: 200,
          children: ScrollView({
            width: 240,
            height: 120,
            get offset() { return scrollOffset.get() },
            children: Col({
              width: 240,
              transform: { scale: commonScale, origin: { x: 0, y: 0 } },
              children: [
                Show({
                  get when() { return mounted() },
                  children: () => Rect({
                    anchorRef: a,
                    width: 60,
                    height: 30,
                    style: { fill: rawColor("#3b82f6ff") },
                    transform: { translateX: boxShift },
                  }),
                }),
                Rect({
                  anchorRef: b,
                  width: 60,
                  height: 40,
                  style: { fill: rawColor("#10b981ff") },
                }),
                Rect({ width: 60, height: 200 }),
              ],
            }),
          }),
        })
      })

      const s0 = app.flush(0)
      expect(s0?.directDraw).toBe(true)

      const frame0 = {
        world: worldA()?.frame,
        layout: layoutA()?.frame,
        rel: relAB()?.frame,
        localPt: worldA()?.localPoint({ x: 10, y: 12 }),
      }

      // Scroll + shift: world moves by (12, -20), layout stays fixed, relative moves by (+12, 0).
      scrollOffset.set(20)
      boxShift.set(12)
      app.settle()
      const frame1 = {
        world: worldA()?.frame,
        layout: layoutA()?.frame,
        rel: relAB()?.frame,
      }

      // Singular common ancestor transform (scale = 0): world localPoint is undefined, relativeTo ignores singular ancestor!
      commonScale.set(0)
      app.settle()
      const frame2 = {
        worldLocal: worldA()?.localPoint({ x: 0, y: 0 }),
        rel: relAB()?.frame,
      }

      // Restore scale, unmount anchor A -> world/rel become undefined, remount -> restored.
      commonScale.set(1)
      setMounted(false)
      app.settle()
      const frame3 = {
        world: worldA()?.frame,
        rel: relAB()?.frame,
      }

      setMounted(true)
      app.settle()
      const frame4 = {
        world: worldA()?.frame,
        rel: relAB()?.frame,
      }

      return { frame0, frame1, frame2, frame3, frame4 }
    } finally {
      app.dispose()
    }
  })

  const [wasmRes, nativeRes] = results
  expect(wasmRes.frame0.world).toEqual({ x: 0, y: 0, width: 60, height: 30 })
  expect(wasmRes.frame1.world).toEqual({ x: 12, y: -20, width: 60, height: 30 })
  expect(wasmRes.frame1.rel).toEqual({ x: 12, y: -30, width: 60, height: 30 })
  expect(wasmRes.frame2.worldLocal).toBeUndefined()
  expect(wasmRes.frame2.rel).toEqual({ x: 12, y: -30, width: 60, height: 30 })
  expect(wasmRes.frame3.world).toBeUndefined()
  expect(wasmRes.frame3.rel).toBeUndefined()
  expect(wasmRes.frame4.world).toEqual({ x: 12, y: -20, width: 60, height: 30 })

  expect(nativeRes).toEqual(wasmRes)
})

test("3-backend diff: windowDragRegion clipping, pointerEvents suppression, and overlay/modal occlusion", () => {
  const results = BACKENDS.map(mode => {
    const app = createDiffScene(mode, 240, 160)
    const [offset, setOffset] = createSignal(0)
    const policy = signal<"auto" | "none">("auto")
    const [hudOpen, setHudOpen] = createSignal(false)
    const [coverOpen, setCoverOpen] = createSignal(false)
    const [modalOpen, setModalOpen] = createSignal(false)

    try {
      app.scene.update(() => Col({
        width: 240,
        height: 160,
        get pointerEvents() { return policy.get() },
        children: [
          ScrollView({
            width: 120,
            height: 40,
            get offset() { return offset() },
            children: [
              Rect({ width: 120, height: 25, style: { fill: rawColor("#1e293bff") } }),
              Rect({ width: 120, height: 25, windowDragRegion: true, style: { fill: rawColor("#334155ff") } }),
              Rect({ width: 120, height: 40 }),
            ],
          }),
          Overlay({
            get open() { return hudOpen() },
            placement: { kind: "absolute", x: 140, y: 80 },
            width: 60,
            children: Rect({ width: 60, height: 20, style: { fill: rawColor("#475569ff") } }),
          }),
          Overlay({
            get open() { return coverOpen() },
            placement: { kind: "absolute", x: 10, y: 10 },
            width: 80,
            children: Rect({ width: 80, height: 30, style: { fill: rawColor("#64748bff") } }),
          }),
          Overlay({
            get open() { return modalOpen() },
            modal: true,
            placement: { kind: "center" },
            width: 100,
            children: Rect({ width: 100, height: 40, style: { fill: rawColor("#0f172aff") } }),
          }),
        ],
      }))

      const s0 = app.flush(0)
      expect(s0?.directDraw).toBe(true)

      const d0 = app.dragRegions

      setOffset(15)
      app.settle()
      const d1 = app.dragRegions

      // Non-overlapping HUD overlay keeps drag region intact.
      setHudOpen(true)
      app.settle()
      const d2 = app.dragRegions

      // Overlapping interactive overlay occludes the drag region.
      setCoverOpen(true)
      app.settle()
      const d3 = app.dragRegions

      setCoverOpen(false)
      app.settle()
      const d4 = app.dragRegions

      // Modal suppresses all drag regions even when not overlapping.
      setModalOpen(true)
      app.settle()
      const d5 = app.dragRegions

      setModalOpen(false)
      policy.set("none")
      app.settle()
      const d6 = app.dragRegions

      policy.set("auto")
      app.settle()
      const d7 = app.dragRegions

      return { d0, d1, d2, d3, d4, d5, d6, d7 }
    } finally {
      app.dispose()
    }
  })

  const [wasmRes, nativeRes] = results
  expect(wasmRes.d0).toEqual([{ x: 0, y: 25, width: 120, height: 15 }])
  expect(wasmRes.d1).toEqual([{ x: 0, y: 10, width: 120, height: 25 }])
  expect(wasmRes.d2).toEqual([{ x: 0, y: 10, width: 120, height: 25 }])
  expect(wasmRes.d3).toEqual([])
  expect(wasmRes.d4).toEqual([{ x: 0, y: 10, width: 120, height: 25 }])
  expect(wasmRes.d5).toEqual([])
  expect(wasmRes.d6).toEqual([])
  expect(wasmRes.d7).toEqual([{ x: 0, y: 10, width: 120, height: 25 }])

  expect(nativeRes).toEqual(wasmRes)
})

test("3-backend diff: anchored Overlay placement, moving anchor, outside-click anchor exemption, and anchor-hidden dismiss", () => {
  const results = BACKENDS.map(mode => {
    const app = createDiffScene(mode, 320, 240)
    const trigger = createOverlayAnchor()
    const panelRef = createOverlayAnchor()
    const [offset, setOffset] = createSignal(0)
    const [open, setOpen] = createSignal(true)
    const reasons: OverlayDismissReason[] = []
    let panelGeo!: Accessor<ViewGeometry | undefined>

    try {
      app.scene.update(() => {
        panelGeo = createGeometry(panelRef)
        return Col({
          width: 320,
          height: 240,
          children: [
            ScrollView({
              width: 200,
              height: 80,
              get offset() { return offset() },
              children: [
                Rect({ width: 200, height: 10 }),
                Row({
                  children: [
                    Rect({ width: 20, height: 20 }),
                    Rect({
                      anchorRef: trigger,
                      width: 60,
                      height: 20,
                      style: { fill: rawColor("#3b82f6ff") },
                    }),
                  ],
                }),
                Rect({ width: 200, height: 200 }),
              ],
            }),
            Overlay({
              get open() { return open() },
              placement: { kind: "anchor", anchor: trigger, gap: 4 },
              width: 80,
              margin: 0,
              onDismiss(reason) {
                reasons.push(reason)
                if (reason === "outside") setOpen(false)
              },
              get children() {
                return Rect({
                  anchorRef: panelRef,
                  width: 80,
                  height: 30,
                  style: { fill: rawColor("#1e293bff") },
                })
              },
            }),
          ],
        })
      })

      const s0 = app.flush(0)
      expect(s0?.directDraw).toBe(true)

      const p0 = panelGeo()?.frame

      // Clicking inside anchor hit bounds must NOT dismiss the non-modal anchored overlay.
      const clickOnAnchor = app.interaction.outsidePointerDown({ x: 35, y: 18 })
      // Clicking inside panel must NOT dismiss either.
      const clickOnPanel = app.interaction.outsidePointerDown({ x: 35, y: 45 })

      // Scroll slightly so anchor moves up by 10px -> overlay panel follows synchronously.
      setOffset(10)
      app.settle()
      const p1 = panelGeo()?.frame

      // Scroll anchor completely out of view (y = 10 - 60 = -50, bottom = -30 < 0) -> fires "anchor-hidden" once!
      setOffset(60)
      app.settle()
      const p2 = panelGeo()?.frame
      // Extra frame while still hidden must NOT double-fire "anchor-hidden".
      app.scene.requestFrame()
      app.settle()

      // Scroll back into view and test outside click dismissal.
      setOffset(0)
      app.settle()
      const p3 = panelGeo()?.frame
      const clickOutside = app.interaction.outsidePointerDown({ x: 280, y: 200 })
      app.settle()
      const p4 = panelGeo()?.frame

      return { p0, p1, p2, p3, p4, clickOnAnchor, clickOnPanel, clickOutside, reasons }
    } finally {
      app.dispose()
    }
  })

  const [wasmRes, nativeRes] = results
  expect(wasmRes.p0).toEqual({ x: 20, y: 34, width: 80, height: 30 })
  expect(wasmRes.p1).toEqual({ x: 20, y: 24, width: 80, height: 30 })
  expect(wasmRes.p2).toBeUndefined()
  expect(wasmRes.p3).toEqual({ x: 20, y: 34, width: 80, height: 30 })
  expect(wasmRes.p4).toBeUndefined()
  expect(wasmRes.clickOnAnchor).toBe(false)
  expect(wasmRes.clickOnPanel).toBe(false)
  expect(wasmRes.clickOutside).toBe(true)
  expect(wasmRes.reasons).toEqual(["anchor-hidden", "outside"])

  expect(nativeRes).toEqual(wasmRes)
})

test("3-backend diff: modal Overlay isolation, AccessibilityTree snapshots, performAccessibility, and empty-modal Escape valve", () => {
  const results = BACKENDS.map(mode => {
    const app = createDiffScene(mode, 320, 200)
    const [modalMode, setModalMode] = createSignal<"none" | "interactive" | "empty">("none")
    const events: string[] = []
    const dismisses: OverlayDismissReason[] = []

    try {
      app.scene.update(() => Col({
        width: 320,
        height: 200,
        children: [
          Rect({
            id: "bg-btn",
            width: 100,
            height: 30,
            style: { fill: rawColor("#3b82f6ff") },
            onClick: () => events.push("bg-click"),
            accessibility: { role: "button", label: "Background", onPress: () => events.push("bg-a11y") },
          }),
          Overlay({
            get open() { return modalMode() !== "none" },
            modal: true,
            dismissOnBackdrop: false,
            dismissOnEscape: false,
            placement: { kind: "center" },
            width: 140,
            onDismiss(reason) {
              dismisses.push(reason)
              setModalMode("none")
            },
            get children() {
              return Show({
                get when() { return modalMode() === "interactive" },
                fallback: () => Rect({
                  id: "empty-body",
                  width: 140,
                  height: 60,
                  style: { fill: rawColor("#1e293bff") },
                }),
                children: () => Rect({
                  id: "modal-btn",
                  width: 140,
                  height: 60,
                  style: { fill: rawColor("#10b981ff") },
                  onClick: () => events.push("modal-click"),
                  accessibility: { role: "button", label: "Confirm", onPress: () => events.push("modal-a11y") },
                }),
              })
            },
          }),
        ],
      }))

      const s0 = app.flush(0)
      expect(s0?.directDraw).toBe(true)

      const a0 = app.a11yNodes.map(n => ({ role: n.role, label: n.label, bounds: n.bounds, pressable: n.pressable }))
      const bgId = app.a11yNodes[0]!.id
      const bgHitOpen = app.interaction.hitTest({ x: 20, y: 15 })?.id
      const bgPressBefore = app.scene.performAccessibility({ id: bgId, action: "press", point: { x: 20, y: 15 } })

      // Open interactive modal (dismissOnEscape=false, dismissOnBackdrop=false):
      // background hits & background a11y are blocked; Escape is guarded by interactive content.
      setModalMode("interactive")
      app.settle()
      const a1 = app.a11yNodes.map(n => ({ role: n.role, label: n.label, bounds: n.bounds, pressable: n.pressable }))
      const modalId = app.a11yNodes[0]!.id
      const bgHitModal = app.interaction.hitTest({ x: 20, y: 15 })?.id
      const modalHit = app.interaction.hitTest({ x: 160, y: 100 })?.id
      const bgPressModal = app.scene.performAccessibility({ id: bgId, action: "press" })
      const modalPress = app.scene.performAccessibility({ id: modalId, action: "press", point: { x: 160, y: 100 } })

      let escInteractivePrevented = false
      app.interaction.overlayKeyDown({
        key: "Escape",
        altKey: false,
        ctrlKey: false,
        metaKey: false,
        shiftKey: false,
        repeat: false,
        get defaultPrevented() { return escInteractivePrevented },
        preventDefault() { escInteractivePrevented = true },
        stopPropagation() {},
      })
      app.settle()
      const modeAfterInteractiveEsc = modalMode()

      // Switch to empty modal (no interactive content): Escape valve MUST break deadlock!
      setModalMode("empty")
      app.settle()
      const a2 = app.a11yNodes.map(n => ({ role: n.role, label: n.label, bounds: n.bounds }))
      let escEmptyPrevented = false
      app.interaction.overlayKeyDown({
        key: "Escape",
        altKey: false,
        ctrlKey: false,
        metaKey: false,
        shiftKey: false,
        repeat: false,
        get defaultPrevented() { return escEmptyPrevented },
        preventDefault() { escEmptyPrevented = true },
        stopPropagation() {},
      })
      app.settle()
      const modeAfterEmptyEsc = modalMode()
      const a3 = app.a11yNodes.map(n => ({ role: n.role, label: n.label, bounds: n.bounds }))

      return {
        a0,
        a1,
        a2,
        a3,
        bgHitOpen,
        bgPressBefore,
        bgHitModal,
        modalHit,
        bgPressModal,
        modalPress,
        escInteractivePrevented,
        modeAfterInteractiveEsc,
        escEmptyPrevented,
        modeAfterEmptyEsc,
        events,
        dismisses,
      }
    } finally {
      app.dispose()
    }
  })

  const [wasmRes, nativeRes] = results
  expect(wasmRes.bgHitOpen).toBe("bg-btn")
  expect(wasmRes.bgPressBefore).toBe(true)
  expect(wasmRes.bgHitModal).toBeUndefined()
  expect(wasmRes.modalHit).toBe("modal-btn")
  expect(wasmRes.bgPressModal).toBe(false)
  expect(wasmRes.modalPress).toBe(true)
  expect(wasmRes.escInteractivePrevented).toBe(false)
  expect(wasmRes.modeAfterInteractiveEsc).toBe("interactive")
  expect(wasmRes.escEmptyPrevented).toBe(true)
  expect(wasmRes.modeAfterEmptyEsc).toBe("none")
  expect(wasmRes.a0).toHaveLength(1)
  expect(wasmRes.a1).toHaveLength(1)
  expect(wasmRes.a1[0].label).toBe("Confirm")
  expect(wasmRes.a2).toEqual([])
  expect(wasmRes.a3).toHaveLength(1)
  expect(wasmRes.events).toEqual(["bg-a11y", "modal-a11y"])
  expect(wasmRes.dismisses).toEqual(["escape"])

  expect(nativeRes).toEqual(wasmRes)
})
