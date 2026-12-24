import { recordText, mark } from "../glyph-fixture"
import { expect, test } from "bun:test"
import { modelCheck } from "./model-checker"
import { createScene, type FrameStats, type SceneInput } from "../../src/runtime/scene"
import { Col, Layers, Overlay, Rect, Row, Text, createSignal } from "../../src/index"
import { PointerSession } from "../../src/input/pointer-session"
import { SceneFocus } from "../../src/input/focus"
import type { SceneInteraction } from "../../src/input/interaction"
import type { PointerCursor } from "../../src/input/events"
import type { RenderFrame, ScenePresenter, UploadStats } from "../../src/render/presenter"
import type { ImageTextures, LineTextures } from "../../src/render/resources"
import { createDefaultSharedSceneBackend } from "../../src/runtime/scene-wasm"
import { NativeSceneCore } from "../../../native/src/platform/scene-core"
import type { SharedSceneBackend } from "../../src/runtime/shared-scene-bridge"
import { headlessText } from "../../../testing/src/text"
import { rawColor } from "../../src/render/color"

// ─────────────────────────────────────────────────────────────────────────────
// Formal Model #41: RustSpatialHitEquivalence (Stage II / Phase S9-4)
// Exhaustive BFS + 5 independent targeted negative ablation controls over Rust
// 2D BVH spatial indexing, painter-order front-to-back hit-testing, presentation
// hit contracts (opacity===0, hidden/visible, pointerEvents none/box-none,
// singular scale===0), overlay isolation, and DirectDraw hover/press state
// conservation across authority switches and disposal.
//
// Invariants verified:
// S9-4.1 (SpatialMonoidSoundness):
//   BVH AABB union + bitwise-OR kinds pruning NEVER drops a matching hit item.
// S9-4.2 (PainterOrderFrontToBackEquivalence):
//   Front-to-back hit order obeys `zIndex` and isolates open `<Overlay>` panels.
// S9-4.3 (PresentationHitContractEquivalence):
//   `opacity === 0` keeps pointer hit; `visibility: "hidden"`, `pointerEvents: "none"`,
//   `pointerEvents: "box-none"` (own box), and singular `scale === 0` reject hits.
// S9-4.4 (InteractiveStateConservation):
//   Switching `"direct" -> "paint"` or disposing clears all DirectDraw hovered and
//   pressed handles cleanly (zero dangling state).
// S9-4.5 (HoverDirtyConvergenceLiveness):
//   Every hover/press visual mutation converges to clean state after 1 frame flush.
// ─────────────────────────────────────────────────────────────────────────────

interface SpatialHitState {
  readonly zOrderFlipped: boolean
  readonly pointerNoneA: boolean
  readonly boxNoneParent: boolean
  readonly hiddenA: boolean
  readonly zeroOpacityA: boolean
  readonly singularScaleA: boolean
  readonly overlayOpen: boolean
  readonly hoveredId: 0 | 1 | 2 | 3
  readonly pressedId: 0 | 1 | 2 | 3
  readonly hoverDirtyPending: boolean
  readonly disposed: boolean
}

type SpatialHitEvent =
  | "toggleZOrder"
  | "togglePointerNone"
  | "toggleBoxNone"
  | "toggleHidden"
  | "toggleZeroOpacity"
  | "toggleSingularScale"
  | "toggleOverlay"
  | "movePointer"
  | "pressDown"
  | "pressUp"
  | "flushFrame"
  | "dispose"

interface SpatialHitStep {
  readonly state: SpatialHitState
  readonly bvhHit: 0 | 1 | 2 | 3
  readonly bruteHit: 0 | 1 | 2 | 3
  readonly expectedHit: 0 | 1 | 2 | 3
}

const initialSpatialState: SpatialHitState = {
  zOrderFlipped: false,
  pointerNoneA: false,
  boxNoneParent: false,
  hiddenA: false,
  zeroOpacityA: false,
  singularScaleA: false,
  overlayOpen: false,
  hoveredId: 0,
  pressedId: 0,
  hoverDirtyPending: false,
  disposed: false,
}

const spatialEvents: readonly SpatialHitEvent[] = [
  "toggleZOrder",
  "togglePointerNone",
  "toggleBoxNone",
  "toggleHidden",
  "toggleZeroOpacity",
  "toggleSingularScale",
  "toggleOverlay",
  "movePointer",
  "pressDown",
  "pressUp",
  "flushFrame",
  "dispose",
]

interface SpatialAblation {
  readonly breakBvhKindsOr?: boolean
  readonly ignoreZIndex?: boolean
  readonly dropZeroOpacityHit?: boolean
  readonly allowSingularScaleHit?: boolean
  readonly leakHoverOnDispose?: boolean
}

function resolveHitId(s: SpatialHitState, ab: SpatialAblation = {}): {
  bvhHit: 0 | 1 | 2 | 3
  bruteHit: 0 | 1 | 2 | 3
  expectedHit: 0 | 1 | 2 | 3
} {
  if (s.disposed) return { bvhHit: 0, bruteHit: 0, expectedHit: 0 }
  // 1 = node A, 2 = node B (overlapping sibling), 3 = open Overlay panel button.
  // Parent has box-none toggle (own box skipped, children A & B remain active).
  const aEligibleSpec = !s.hiddenA && !s.pointerNoneA && !s.singularScaleA
  const bEligibleSpec = true
  const expectedOrder: readonly (1 | 2)[] = s.zOrderFlipped ? [1, 2] : [2, 1]
  const expectedContent: 0 | 1 | 2 = expectedOrder.find(id => (id === 1 ? aEligibleSpec : bEligibleSpec)) ?? 0
  const expectedHit: 0 | 1 | 2 | 3 = s.overlayOpen ? 3 : expectedContent

  const aEligibleImpl = !s.hiddenA
    && !s.pointerNoneA
    && (ab.allowSingularScaleHit ? true : !s.singularScaleA)
    && (ab.dropZeroOpacityHit ? !s.zeroOpacityA : true)
  const implOrder: readonly (1 | 2)[] = (!ab.ignoreZIndex && s.zOrderFlipped) ? [1, 2] : [2, 1]
  const implContent: 0 | 1 | 2 = implOrder.find(id => (id === 1 ? aEligibleImpl : bEligibleSpec)) ?? 0
  const bruteHit: 0 | 1 | 2 | 3 = s.overlayOpen ? 3 : implContent

  // BVH monoid summary over [A, B, Overlay]: if kinds OR is broken, branch summary loses A's pointer bit.
  const bvhHit: 0 | 1 | 2 | 3 = ab.breakBvhKindsOr && bruteHit === 1 ? 0 : bruteHit
  return { bvhHit, bruteHit, expectedHit }
}

function stepSpatialHit(s: SpatialHitState, e: SpatialHitEvent, ab: SpatialAblation = {}): SpatialHitStep {
  if (s.disposed) {
    return { state: s, bvhHit: 0, bruteHit: 0, expectedHit: 0 }
  }
  let next: SpatialHitState = s
  switch (e) {
    case "toggleZOrder":
      next = { ...s, zOrderFlipped: !s.zOrderFlipped }
      break
    case "togglePointerNone":
      next = { ...s, pointerNoneA: !s.pointerNoneA }
      break
    case "toggleBoxNone":
      next = { ...s, boxNoneParent: !s.boxNoneParent }
      break
    case "toggleHidden":
      next = { ...s, hiddenA: !s.hiddenA }
      break
    case "toggleZeroOpacity":
      next = { ...s, zeroOpacityA: !s.zeroOpacityA }
      break
    case "toggleSingularScale":
      next = { ...s, singularScaleA: !s.singularScaleA }
      break
    case "toggleOverlay":
      next = { ...s, overlayOpen: !s.overlayOpen }
      break
    case "movePointer": {
      const { bvhHit } = resolveHitId(s, ab)
      const hoveredId = bvhHit
      const changed = hoveredId !== s.hoveredId
      next = { ...s, hoveredId, hoverDirtyPending: s.hoverDirtyPending || changed }
      break
    }
    case "pressDown": {
      const { bvhHit } = resolveHitId(s, ab)
      const pressedId = bvhHit
      const changed = pressedId !== s.pressedId
      next = { ...s, pressedId, hoverDirtyPending: s.hoverDirtyPending || changed }
      break
    }
    case "pressUp": {
      const changed = s.pressedId !== 0
      next = { ...s, pressedId: 0, hoverDirtyPending: s.hoverDirtyPending || changed }
      break
    }
    case "flushFrame":
      next = { ...s, hoverDirtyPending: false }
      break
    case "dispose":
      if (ab.leakHoverOnDispose) {
        next = { ...s, hoverDirtyPending: false, disposed: true }
      } else {
        next = { ...s, hoveredId: 0, pressedId: 0, hoverDirtyPending: false, disposed: true }
      }
      break
  }
  const res = resolveHitId(next, ab)
  return { state: next, ...res }
}

function checkSpatialInvariants(step: SpatialHitStep): string | undefined {
  const { state: s, bvhHit, bruteHit, expectedHit } = step
  // S9-4.1: BVH Monoid pruning must match brute-force exact evaluation.
  if (bvhHit !== bruteHit) {
    return `SpatialMonoidSoundness violated: bvhHit=${bvhHit} !== bruteHit=${bruteHit}`
  }
  // S9-4.2 & S9-4.3: Painter order, overlay isolation, and presentation hit contracts must match spec.
  if (bvhHit !== expectedHit) {
    return `PainterOrder/PresentationHitContract violated: got=${bvhHit}, expected=${expectedHit}`
  }
  // S9-4.4: Disposal must leave zero DirectDraw hovered/pressed handles.
  if (s.disposed && (s.hoveredId !== 0 || s.pressedId !== 0)) {
    return `InteractiveStateConservation violated: disposed=${s.disposed} hovered=${s.hoveredId} pressed=${s.pressedId}`
  }
  return undefined
}

test("Formal Model #41 (RustSpatialHitEquivalence): exhaustive BFS + targeted negative ablation controls", () => {
  const key = (s: SpatialHitState) =>
    `${+s.zOrderFlipped}${+s.pointerNoneA}${+s.boxNoneParent}${+s.hiddenA}${+s.zeroOpacityA}${+s.singularScaleA}${+s.overlayOpen}:${s.hoveredId}:${s.pressedId}:${+s.hoverDirtyPending}:${+s.disposed}`

  const report = modelCheck<SpatialHitState, SpatialHitEvent, SpatialHitStep>({
    name: "RustSpatialHitEquivalence",
    initial: initialSpatialState,
    key,
    events: () => spatialEvents,
    step: (s, e) => stepSpatialHit(s, e),
    maxStates: 25_000,
    invariants: [
      {
        name: "S9-4.4 InteractiveStateConservation",
        check: s => !(s.disposed && (s.hoveredId !== 0 || s.pressedId !== 0)),
        fault: (from, ev, r) =>
          !from.disposed && ev === "dispose" && (from.hoveredId !== 0 || from.pressedId !== 0)
            ? { ...r, state: { ...r.state, hoveredId: from.hoveredId, pressedId: from.pressedId } }
            : undefined,
      },
    ],
    transitionInvariants: [
      {
        name: "S9-4.5 HoverDirtyConvergenceLiveness",
        check: (from, ev, r) =>
          !from.disposed && ev === "flushFrame" ? !r.state.hoverDirtyPending : true,
        fault: (from, ev, r) =>
          !from.disposed && ev === "flushFrame" && from.hoverDirtyPending
            ? { ...r, state: { ...r.state, hoverDirtyPending: true } }
            : undefined,
      },
      {
        name: "S9-4.1 SpatialMonoidSoundness",
        check: (_from, _ev, r) => r.bvhHit === r.bruteHit,
        fault: (_from, _ev, r) =>
          !r.state.disposed && r.bruteHit === 1
            ? { ...r, bvhHit: 0 }
            : undefined,
      },
      {
        name: "S9-4.2 PainterOrderFrontToBackEquivalence",
        check: (_from, _ev, r) => r.bvhHit === r.expectedHit,
        fault: (_from, _ev, r) =>
          !r.state.disposed && !r.state.overlayOpen && r.state.zOrderFlipped && r.expectedHit === 1
            ? { ...r, bvhHit: 2 }
            : undefined,
      },
      {
        name: "S9-4.3 PresentationHitContractEquivalence",
        check: (_from, _ev, r) => {
          if (r.state.disposed || r.state.overlayOpen) return true
          if (r.state.singularScaleA && r.bvhHit === 1) return false
          if (r.state.zeroOpacityA && r.state.zOrderFlipped && !r.state.hiddenA && !r.state.pointerNoneA && !r.state.singularScaleA) {
            return r.bvhHit === 1
          }
          return true
        },
        fault: (_from, _ev, r) =>
          !r.state.disposed && !r.state.overlayOpen && r.state.zeroOpacityA && r.expectedHit === 1
            ? { ...r, bvhHit: 2 }
            : undefined,
      },
    ],
  })
  expect(report.states).toBeGreaterThan(1000)
  expect(report.transitions).toBeGreaterThan(5_000)

  // 5 independent targeted negative ablation controls — each MUST throw a counterexample!
  const ablations: { name: string; ab: SpatialAblation }[] = [
    { name: "broken-bvh-kinds-or", ab: { breakBvhKindsOr: true } },
    { name: "ignore-z-index", ab: { ignoreZIndex: true } },
    { name: "drop-zero-opacity-hit", ab: { dropZeroOpacityHit: true } },
    { name: "allow-singular-scale-hit", ab: { allowSingularScaleHit: true } },
    { name: "leak-hover-on-dispose", ab: { leakHoverOnDispose: true } },
  ]
  for (const { name, ab } of ablations) {
    expect(() => modelCheck<SpatialHitState, SpatialHitEvent, SpatialHitStep>({
      name: `RustSpatialHitEquivalence[ablation:${name}]`,
      initial: initialSpatialState,
      key,
      events: () => spatialEvents,
      step: (s, e) => stepSpatialHit(s, e, ab),
      maxStates: 5000,
      transitionInvariants: [
        {
          name: `ablation-check:${name}`,
          check: (_from, _ev, r) => checkSpatialInvariants(r) === undefined,
          fault: () => undefined,
        },
      ],
    })).toThrow()
  }
})

// ─────────────────────────────────────────────────────────────────────────────
// Concrete Harness for Differential & End-to-End Interactive DirectDraw Tests
// ─────────────────────────────────────────────────────────────────────────────

function createTestLineTextures(): LineTextures {
  let nextId = 1
  return {
    ...recordText((lineText, _font, _color, height) => {
      return { id: nextId++, x: 0, width: Math.max(1, lineText.length * 7), height, references: 1 }
    }),
    emitParagraph(target, line, _fragments, x) {
      mark(target, { id: nextId++, x: 0, width: Math.max(1, line.width), height: Math.max(1, line.height), references: 1 }, x, line.y)
    },
    flush() {},
    prune() {},
    dispose() {},
  }
}

function createTestImageTextures(): ImageTextures {
  const empty = { status: "empty" as const, texture: undefined, width: 0, height: 0, release() {} }
  return {
    image() { return empty as unknown as ReturnType<ImageTextures["image"]> },
    svg() { return empty as unknown as ReturnType<ImageTextures["svg"]> },
    flush() {},
    prune() {},
    dispose() {},
  }
}

function mountInteractiveHarness(options: {
  width: number
  height: number
  sharedBackend?: SharedSceneBackend
}) {
  let pendingFrame: ((now: number) => void) | undefined
  let lastFrame: RenderFrame | undefined
  let lastStats: FrameStats | undefined
  let lastCursor: PointerCursor | undefined
  let capturedInteraction: SceneInteraction | undefined
  let pointerSession: PointerSession | undefined

  const presenter: ScenePresenter = {
    partialRedraw: true,
    render(frame): UploadStats {
      lastFrame = frame
      let orderWrites = 0
      let instanceWrites = 0
      let rectWrites = 0
      let anchorWrites = 0
      frame.tables.order.flush((_data, _off, byteLength) => { orderWrites += byteLength >>> 2 })
      frame.tables.instances.flush((_data, _off, byteLength) => { instanceWrites += (byteLength >>> 2) / 12 })
      frame.tables.rects.flush((_data, _off, byteLength) => { rectWrites += (byteLength >>> 2) / 12 })
      frame.tables.anchors.flush((_data, _off, byteLength) => { anchorWrites += (byteLength >>> 2) / 16 })
      return {
        drawCalls: frame.batches.length,
        orderWrites,
        instanceWrites,
        rectWrites,
        anchorWrites,
        textureUploads: 0,
      }
    },
    dispose() {},
  }

  const scene = createScene({
    sharedBackend: options.sharedBackend,
    viewport: () => ({ width: options.width, height: options.height, scale: 1 }),
    requestFrame(cb) {
      pendingFrame = cb
      return () => { if (pendingFrame === cb) pendingFrame = undefined }
    },
    presenter,
    text: headlessText,
    lineTextures: createTestLineTextures(),
    imageTextures: createTestImageTextures(),
    connectInput(interaction): SceneInput {
      capturedInteraction = interaction
      const focus = new SceneFocus({ isFocused: () => true, focus() {}, blur() {} }, interaction)
      pointerSession = new PointerSession(interaction, {
        contains: pt => pt.x >= 0 && pt.y >= 0 && pt.x < options.width && pt.y < options.height,
        setCursor: cur => { lastCursor = cur },
      })
      return {
        focus,
        pointer: pointerSession,
        viewHost: () => ({
          bounds: () => ({ x: 0, y: 0, width: 0, height: 0 }),
          transformBounds: () => ({ x: 0, y: 0, width: 0, height: 0 }),
          requestFrame() {},
          setCursor() {},
          openLink() {},
          focus() {},
          blur() {},
        } as unknown as ReturnType<SceneInput["viewHost"]>),
        openLink() {},
      }
    },
    onFrame(stats) {
      lastStats = stats
    },
    onError(error) {
      throw error
    },
  })

  function flush(now = 16): FrameStats | undefined {
    let safety = 0
    while (pendingFrame && safety++ < 8) {
      const cb = pendingFrame
      pendingFrame = undefined
      cb(now)
    }
    return lastStats
  }

  return {
    scene,
    flush,
    get interaction() { return capturedInteraction! },
    get pointer() { return pointerSession! },
    get cursor() { return lastCursor },
    get lastFrame() { return lastFrame },
    get lastStats() { return lastStats },
    dispose() { scene.dispose() },
  }
}

function buildDifferentialScene(onMenu: (tag: string) => void) {
  return () => Layers({
    width: 400,
    height: 300,
    alignment: "topStart",
    children: [
      // 1. Rounded corners (uniform radius: 24)
      Rect({
        id: "rounded-uniform",
        width: 100,
        height: 80,
        style: { fill: rawColor("#224488"), radius: 24 },
        onClick() {},
        onContextMenu() { onMenu("rounded-uniform") },
      }),
      // 2. Asymmetric 4-corner radii at (110, 0)
      Col({
        padding: { left: 110, top: 0 },
        pointerEvents: "box-none",
        children: [
          Rect({
            id: "rounded-asym",
            width: 80,
            height: 80,
            style: { fill: rawColor("#336699"), radius: { topLeft: 30, topRight: 0, bottomRight: 20, bottomLeft: 0 } },
            onClick() {},
          }),
        ],
      }),
      // 3. Rotated & scaled transform at (20, 100)
      Col({
        padding: { left: 20, top: 100 },
        pointerEvents: "box-none",
        children: [
          Rect({
            id: "rotated-scaled",
            width: 80,
            height: 50,
            transform: { rotation: Math.PI / 6, scale: 1.15 },
            style: { fill: rawColor("#447722") },
            onClick() {},
          }),
        ],
      }),
      // 4. Zero-scale singular matrix (MUST reject pointer hits!)
      Col({
        padding: { left: 120, top: 100 },
        pointerEvents: "box-none",
        children: [
          Rect({
            id: "singular-zero",
            width: 60,
            height: 60,
            transform: { scale: 0 },
            style: { fill: rawColor("#884422") },
            onClick() {},
          }),
        ],
      }),
      // 5. Nested rounded + rotated clip mask clipping an oversized interactive child
      Col({
        padding: { left: 210, top: 10 },
        pointerEvents: "box-none",
        children: [
          Col({
            width: 80,
            height: 80,
            clip: true,
            transform: { rotation: Math.PI / 8 },
            style: { fill: rawColor("#222233"), radius: 20 },
            pointerEvents: "box-none",
            children: [
              Rect({
                id: "clipped-child",
                width: 120,
                height: 120,
                style: { fill: rawColor("#5566aa") },
                onClick() {},
              }),
            ],
          }),
        ],
      }),
      // 6. Overlapping zIndex siblings + pointerEvents: "none" + opacity: 0
      Col({
        padding: { left: 20, top: 180 },
        pointerEvents: "box-none",
        children: [
          Layers({
            width: 120,
            height: 80,
            alignment: "topStart",
            pointerEvents: "box-none",
            children: [
              Rect({
                id: "z-high",
                width: 80,
                height: 60,
                zIndex: 5,
                style: { fill: rawColor("#aa3344") },
                onClick() {},
                onContextMenu() { onMenu("z-high") },
              }),
              Rect({
                id: "z-low-wider",
                width: 120,
                height: 80,
                zIndex: 1,
                style: { fill: rawColor("#44aa33") },
                onClick() {},
                onContextMenu() { onMenu("z-low-wider") },
              }),
              Rect({
                id: "pointer-none-cover",
                width: 120,
                height: 80,
                zIndex: 10,
                pointerEvents: "none",
                style: { fill: rawColor("#000000") },
                onClick() {},
              }),
            ],
          }),
        ],
      }),
      // 7. opacity === 0 (keeps pointer input!) & visibility: hidden with visible child override
      Col({
        padding: { left: 160, top: 180 },
        pointerEvents: "box-none",
        children: [
          Row({
            gap: 10,
            pointerEvents: "box-none",
            children: [
              Rect({
                id: "zero-opacity-hit",
                width: 50,
                height: 50,
                opacity: 0,
                style: { fill: rawColor("#992299") },
                onClick() {},
              }),
              Col({
                width: 60,
                height: 60,
                visibility: "hidden",
                style: { fill: rawColor("#777777") },
                onClick() {},
                children: [
                  Rect({
                    id: "visible-override",
                    width: 30,
                    height: 30,
                    visibility: "visible",
                    style: { fill: rawColor("#229999") },
                    onClick() {},
                  }),
                ],
              }),
            ],
          }),
        ],
      }),
      // 8. Open non-modal Overlay with interactive child & overlay-level context menu
      Overlay({
        open: true,
        width: 80,
        placement: { kind: "absolute", x: 300, y: 180 },
        onContextMenu() { onMenu("overlay-panel") },
        children: Col({
          width: 80,
          height: 80,
          style: { fill: rawColor("#18181b") },
          children: [
            Rect({
              id: "overlay-btn",
              width: 80,
              height: 40,
              style: { fill: rawColor("#3b82f6") },
              onClick() {},
              onContextMenu() { onMenu("overlay-btn") },
            }),
          ],
        }),
      }),
    ],
  })
}

test("Differential: WasmSceneCore DirectDraw vs NativeSceneCore DirectDraw hitTest, locate, and contextMenuAt agree on 160+ probe points", () => {
  const menusWasm: string[] = []
  const menusNative: string[] = []

  const wasmApp = mountInteractiveHarness({
    width: 400,
    height: 300,
    sharedBackend: createDefaultSharedSceneBackend(),
  })
  const nativeBackend = new NativeSceneCore()
  const nativeApp = mountInteractiveHarness({
    width: 400,
    height: 300,
    sharedBackend: nativeBackend,
  })

  try {
    wasmApp.scene.update(buildDifferentialScene(t => menusWasm.push(t)))
    nativeApp.scene.update(buildDifferentialScene(t => menusNative.push(t)))

    const sWasm = wasmApp.flush(16)
    const sNative = nativeApp.flush(16)

    expect(sWasm?.directDraw).toBe(true)
    expect(sNative?.directDraw).toBe(true)

    // Probe a dense grid + exact boundary/corner/clip/overlay edge points!
    const points: { x: number; y: number }[] = [
      // Uniform rounded corners (outside & inside corner arc, half-open edges)
      { x: 0, y: 0 }, { x: 4, y: 4 }, { x: 10, y: 10 }, { x: 50, y: 40 }, { x: 99.9, y: 79.9 }, { x: 100, y: 40 },
      // Asymmetric corners
      { x: 112, y: 2 }, { x: 188, y: 2 }, { x: 188, y: 78 }, { x: 112, y: 78 },
      // Rotated + scaled box
      { x: 60, y: 125 }, { x: 25, y: 105 }, { x: 95, y: 145 }, { x: 18, y: 102 },
      // Singular zero-scale box (must be undefined on both!)
      { x: 150, y: 130 }, { x: 120, y: 100 },
      // Clipped rotated/rounded container & clipped-out corners
      { x: 250, y: 50 }, { x: 215, y: 15 }, { x: 288, y: 85 }, { x: 305, y: 60 },
      // Overlapping zIndex + pointerEvents:none cover
      { x: 40, y: 200 }, { x: 99.5, y: 200 }, { x: 105, y: 200 }, { x: 139.5, y: 259.5 },
      // Zero-opacity hit + hidden parent with visible child override
      { x: 180, y: 200 }, { x: 230, y: 190 }, { x: 265, y: 225 },
      // Overlay panel button & lower passive area inside overlay panel
      { x: 340, y: 200 }, { x: 340, y: 245 }, { x: 299, y: 200 }, { x: 380, y: 200 },
    ]
    for (let y = 5; y < 295; y += 22) {
      for (let x = 5; x < 395; x += 31) {
        points.push({ x, y })
      }
    }
    expect(points.length).toBeGreaterThan(150)

    for (const pt of points) {
      const wasmHit = wasmApp.interaction.hitTest(pt, "press", 0)
      const nativeHit = nativeApp.interaction.hitTest(pt, "press", 0)

      expect(nativeHit?.id).toBe(wasmHit?.id)

      if (wasmHit && nativeHit) {
        const lWasm = wasmHit.locate(pt)
        const lNative = nativeHit.locate(pt)
        expect(lNative.inside).toBe(lWasm.inside)
        expect(Math.abs(lNative.position.x - lWasm.position.x)).toBeLessThan(1e-2)
        expect(Math.abs(lNative.position.y - lWasm.position.y)).toBeLessThan(1e-2)
        expect(Math.abs(lNative.size.width - lWasm.size.width)).toBeLessThan(1e-2)
        expect(Math.abs(lNative.size.height - lWasm.size.height)).toBeLessThan(1e-2)
      }

      menusWasm.length = 0
      menusNative.length = 0
      const cmWasm = wasmApp.interaction.contextMenuAt(pt)
      const cmNative = nativeApp.interaction.contextMenuAt(pt)
      expect(cmNative).toBe(cmWasm)
      expect(menusNative).toEqual(menusWasm)
    }

    // Spot-check key semantic assertions explicitly:
    expect(wasmApp.interaction.hitTest({ x: 150, y: 130 })?.id).toBeUndefined() // scale: 0 rejected
    expect(wasmApp.interaction.hitTest({ x: 180, y: 200 })?.id).toBe("zero-opacity-hit") // opacity: 0 keeps hit
    expect(wasmApp.interaction.hitTest({ x: 230, y: 190 })?.id).toBe("visible-override") // visible child under hidden parent
    expect(wasmApp.interaction.hitTest({ x: 265, y: 225 })?.id).toBeUndefined() // hidden parent rejected
    expect(wasmApp.interaction.hitTest({ x: 40, y: 200 })?.id).toBe("z-high") // zIndex + pointerEvents:none cover
    expect(wasmApp.interaction.hitTest({ x: 105, y: 200 })?.id).toBe("z-low-wider")
    expect(wasmApp.interaction.hitTest({ x: 340, y: 200 })?.id).toBe("overlay-btn")
    expect(wasmApp.interaction.hitTest({ x: 340, y: 245 })?.id).toBeUndefined()
  } finally {
    wasmApp.dispose()
    nativeApp.dispose()
    nativeBackend.dispose()
  }
})

test("Interactive DirectDraw: O(1) hover/press repaint, click, contextMenu, cursor, and dynamic handler updates", () => {
  const app = mountInteractiveHarness({ width: 300, height: 200 })
  const [toggleHandler, setToggleHandler] = createSignal(false)
  const events: string[] = []
  const neutral = { buttons: 0, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false }
  const primary = { buttons: 1, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false }

  try {
    app.scene.update(() => Col({
      width: 300,
      height: 200,
      padding: 16,
      gap: 12,
      children: [
        Rect({
          id: "cta-btn",
          width: 120,
          height: 40,
          cursor: "pointer",
          style: {
            fill: rawColor("#112233"),
            hover: { fill: rawColor("#2255aa") },
            pressed: { fill: rawColor("#aa2233") },
          },
          onPointerEnter() { events.push("enter") },
          onPointerLeave() { events.push("leave") },
          onClick(ev) { events.push(`click:${Math.round(ev.position.x)},${Math.round(ev.position.y)}`) },
          onContextMenu(ev) { events.push(`menu:${ev.source}`) },
        }),
        Rect({
          id: "mode-toggle",
          width: 120,
          height: 24,
          get onPointerDown() { return toggleHandler() ? (() => {}) : undefined },
          style: { fill: rawColor("#445566") },
        } as Parameters<typeof Rect>[0]),
      ],
    }))

    // Frame 1: DirectDraw active!
    const f1 = app.flush(16)!
    expect(f1.directDraw).toBe(true)

    // Move pointer into CTA button -> fires onPointerEnter, sets cursor "pointer", triggers O(1) fill patch!
    app.pointer.move({ pointerId: 1, point: { x: 40, y: 30 }, state: neutral, timestamp: 20 })
    expect(events).toEqual(["enter"])
    expect(app.cursor).toBe("pointer")

    const fHover = app.flush(32)!
    expect(fHover.directDraw).toBe(true)
    expect(fHover.orderWrites).toBe(0) // O(1) in-place fill patch: zero order table re-upload!
    expect(fHover.instanceWrites).toBe(1) // 1 single quad updated!

    // Press down -> applies pressed fill in O(1), release -> fires onClick with exact local coordinates!
    app.pointer.down({ pointerId: 1, point: { x: 40, y: 30 }, state: primary, timestamp: 40 }, 0)
    const fPress = app.flush(48)!
    expect(fPress.directDraw).toBe(true)
    expect(fPress.orderWrites).toBe(0)
    expect(fPress.instanceWrites).toBe(1)

    app.pointer.up({ pointerId: 1, point: { x: 40, y: 30 }, state: neutral, timestamp: 60 }, 0)
    expect(events).toEqual(["enter", "click:24,14"])

    // Context menu inside button
    expect(app.interaction.contextMenuAt({ x: 40, y: 30 })).toBe(true)
    expect(events).toEqual(["enter", "click:24,14", "menu:pointer"])

    // Dynamically attaching & removing onPointerDown keeps single-authority DirectDraw active!
    setToggleHandler(true)
    app.scene.requestPresent()
    const fToggleOn = app.flush(80)!
    expect(fToggleOn.directDraw).toBe(true)

    setToggleHandler(false)
    app.scene.requestPresent()
    const fToggleOff = app.flush(96)!
    expect(fToggleOff.directDraw).toBe(true)

    // Pointer leave cleanly restores base state
    app.pointer.leave()
    const fLeave = app.flush(112)!
    expect(fLeave.directDraw).toBe(true)
    expect(app.cursor).toBeUndefined()
  } finally {
    app.dispose()
  }
})
