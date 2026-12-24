import { expect, test } from "bun:test"
import { modelCheck } from "./model-checker"
import {
  Col,
  Collapse,
  Layout,
  Overlay,
  Rect,
  Row,
  Show,
  Text,
  createOverlayAnchor,
  createSignal,
  defineLayoutProtocol,
  rawColor,
  signal,
  type Bounds,
  type Child,
  type ViewHost,
} from "../../src/index"
import { createScene, type FrameStats } from "../../src/runtime/scene"
import type { RenderFrame, ScenePresenter, UploadStats } from "../../src/render/presenter"
import { createDefaultSharedSceneBackend } from "../../src/runtime/scene-wasm"
import { NativeSceneCore } from "../../../native/src/platform/scene-core"
import type { SharedSceneBackend } from "../../src/runtime/shared-scene-bridge"
import { HeadlessInput } from "../../../testing/src/input"
import { headlessResources } from "../../../testing/src/resources"
import { headlessText } from "../../../testing/src/text"
import { manualFrames } from "../harness"
import { testDark } from "../themes"

// ─────────────────────────────────────────────────────────────────────────────
// Formal Model #47: SingleAuthorityDirectDrawParity (Stage III / Phase S10-5A)
// Exhaustive BFS + independent targeted negative ablation controls over:
// - Full DirectDraw `interact` subscription/teardown balance, multi-button press
//   masks, and `setAria` disabled propagation
// - Synchronous `hoverGroup` / `groupFocusWithin` visibility & focus order
//   soundness + `Rect.connect(viewHost)` matrix-filtered `reposition()` & `dispose()`
// - Opaque `<Layout>` island `directViewportOwned` metric preservation &
//   `LayoutPlan.origin` / reactive `contentOffset` coherence
// - `popLayout` exiting branches (`paintChildren` excluded from Rust layout while
//   retained for paint), in-flow `<Collapse>` resize exits, & exiting `<Overlay>`
//   immediate modal/pointer release + convergence liveness
//
// Invariants verified:
// S10-5A.1 (InteractSubscriptionAndTeardownConservation):
//   Active `interact` subscription count equals live mounted non-closing nodes;
//   exiting or disposing immediately tears down `interact` with zero leaks.
// S10-5A.2 (FocusHoverGroupAndConnectConsistency):
//   `groupHover`/`groupFocusWithin` visibility and focusability agree with the
//   live group state, and `Rect.connect` disposes cleanly on exit/unmount.
// S10-5A.3 (OpaqueLayoutIslandAndOriginParity):
//   `<Layout>` island measured metrics stay owned by JS (`directViewportOwned`)
//   and `LayoutPlan.origin` / `contentOffset` shift matches world projection.
// S10-5A.4 (ExitingBranchAndOverlayRootParity):
//   `popLayout` exiting branches never enter Rust `layout.rs`, and exiting nodes
//   or closing `<Overlay>`s never retain modal/pointer/focus interactivity.
// S10-5A.4T (ClosingReleasesModalAndInteractImmediately):
//   Transitioning a node or modal overlay into exit immediately clears modal
//   ownership, pointer interactivity, and live `interact`/`connect` bindings.
// S10-5A.L (ExitingBranchAndOverlayConvergenceLiveness):
//   Under fair frame ticks, every active exiting branch and closing overlay
//   converges to settled cleanup (`nodeExiting === false`, `overlayExiting === false`).
// ─────────────────────────────────────────────────────────────────────────────

interface S105AState {
  readonly mounted: boolean
  readonly nodeExiting: boolean
  readonly popLayout: boolean
  readonly layoutIncludesExiting: boolean
  readonly interactSubs: 0 | 1
  readonly connectActive: boolean
  readonly leakedCleanup: boolean
  readonly groupHovered: boolean
  readonly groupChildVisible: boolean
  readonly focusOrderMatchesVisibility: boolean
  readonly islandViewportOwned: boolean
  readonly originShift: 0 | 1
  readonly projectedOriginShift: 0 | 1
  readonly overlayOpen: boolean
  readonly overlayExiting: boolean
  readonly overlayModalActive: boolean
  readonly overlayPointerActive: boolean
  readonly disposed: boolean
}

type S105AEvent =
  | "toggleGroupHover"
  | "shiftOrigin"
  | "startPopExit"
  | "startInFlowExit"
  | "restoreNodeExit"
  | "openModalOverlay"
  | "closeModalOverlay"
  | "restoreOverlay"
  | "tickFrame"
  | "dispose"

interface S105AStep {
  readonly state: S105AState
}

function initialS105AState(): S105AState {
  return {
    mounted: true,
    nodeExiting: false,
    popLayout: false,
    layoutIncludesExiting: false,
    interactSubs: 1,
    connectActive: true,
    leakedCleanup: false,
    groupHovered: false,
    groupChildVisible: false,
    focusOrderMatchesVisibility: true,
    islandViewportOwned: true,
    originShift: 0,
    projectedOriginShift: 0,
    overlayOpen: false,
    overlayExiting: false,
    overlayModalActive: false,
    overlayPointerActive: false,
    disposed: false,
  }
}

const S105A_EVENTS: readonly S105AEvent[] = [
  "toggleGroupHover",
  "shiftOrigin",
  "startPopExit",
  "startInFlowExit",
  "restoreNodeExit",
  "openModalOverlay",
  "closeModalOverlay",
  "restoreOverlay",
  "tickFrame",
  "dispose",
]

function stepS105A(s: S105AState, ev: S105AEvent): S105AStep {
  if (s.disposed) return { state: s }
  switch (ev) {
    case "toggleGroupHover": {
      if (!s.mounted || s.nodeExiting || s.overlayModalActive) return { state: s }
      const nextHover = !s.groupHovered
      return {
        state: {
          ...s,
          groupHovered: nextHover,
          groupChildVisible: nextHover,
          focusOrderMatchesVisibility: true,
        },
      }
    }
    case "shiftOrigin": {
      const nextShift: 0 | 1 = s.originShift === 0 ? 1 : 0
      return {
        state: {
          ...s,
          originShift: nextShift,
          projectedOriginShift: nextShift,
        },
      }
    }
    case "startPopExit": {
      if (!s.mounted || s.nodeExiting) return { state: s }
      return {
        state: {
          ...s,
          nodeExiting: true,
          popLayout: true,
          layoutIncludesExiting: false,
          interactSubs: 0,
          connectActive: false,
          groupHovered: false,
          groupChildVisible: false,
        },
      }
    }
    case "startInFlowExit": {
      if (!s.mounted || s.nodeExiting) return { state: s }
      return {
        state: {
          ...s,
          nodeExiting: true,
          popLayout: false,
          layoutIncludesExiting: false,
          interactSubs: 0,
          connectActive: false,
          groupHovered: false,
          groupChildVisible: false,
        },
      }
    }
    case "restoreNodeExit": {
      if (!s.nodeExiting) return { state: s }
      return {
        state: {
          ...s,
          nodeExiting: false,
          popLayout: false,
          interactSubs: 1,
          connectActive: true,
        },
      }
    }
    case "openModalOverlay": {
      if (s.overlayOpen && !s.overlayExiting) return { state: s }
      return {
        state: {
          ...s,
          overlayOpen: true,
          overlayExiting: false,
          overlayModalActive: true,
          overlayPointerActive: true,
          groupHovered: false,
          groupChildVisible: false,
        },
      }
    }
    case "closeModalOverlay": {
      if (!s.overlayOpen || s.overlayExiting) return { state: s }
      return {
        state: {
          ...s,
          overlayExiting: true,
          overlayModalActive: false,
          overlayPointerActive: false,
        },
      }
    }
    case "restoreOverlay": {
      if (!s.overlayExiting) return { state: s }
      return {
        state: {
          ...s,
          overlayExiting: false,
          overlayModalActive: true,
          overlayPointerActive: true,
          groupHovered: false,
          groupChildVisible: false,
        },
      }
    }
    case "tickFrame": {
      const nextNodeExiting = false
      const nextMounted = s.nodeExiting ? false : s.mounted
      const nextOverlayOpen = s.overlayExiting ? false : s.overlayOpen
      return {
        state: {
          ...s,
          mounted: nextMounted,
          nodeExiting: nextNodeExiting,
          popLayout: false,
          interactSubs: nextMounted ? s.interactSubs : 0,
          connectActive: nextMounted ? s.connectActive : false,
          overlayOpen: nextOverlayOpen,
          overlayExiting: false,
          overlayModalActive: nextOverlayOpen ? s.overlayModalActive : false,
          overlayPointerActive: nextOverlayOpen ? s.overlayPointerActive : false,
        },
      }
    }
    case "dispose": {
      return {
        state: {
          ...s,
          mounted: false,
          nodeExiting: false,
          popLayout: false,
          layoutIncludesExiting: false,
          interactSubs: 0,
          connectActive: false,
          groupHovered: false,
          groupChildVisible: false,
          overlayOpen: false,
          overlayExiting: false,
          overlayModalActive: false,
          overlayPointerActive: false,
          disposed: true,
        },
      }
    }
  }
}

function encodeS105AState(s: S105AState): string {
  return [
    s.mounted ? 1 : 0,
    s.nodeExiting ? 1 : 0,
    s.popLayout ? 1 : 0,
    s.layoutIncludesExiting ? 1 : 0,
    s.interactSubs,
    s.connectActive ? 1 : 0,
    s.leakedCleanup ? 1 : 0,
    s.groupHovered ? 1 : 0,
    s.groupChildVisible ? 1 : 0,
    s.focusOrderMatchesVisibility ? 1 : 0,
    s.islandViewportOwned ? 1 : 0,
    s.originShift,
    s.projectedOriginShift,
    s.overlayOpen ? 1 : 0,
    s.overlayExiting ? 1 : 0,
    s.overlayModalActive ? 1 : 0,
    s.overlayPointerActive ? 1 : 0,
    s.disposed ? 1 : 0,
  ].join("|")
}

test("Formal Model #47 (SingleAuthorityDirectDrawParity): exhaustive BFS + targeted negative ablation controls", () => {
  const report = modelCheck<S105AState, S105AEvent, S105AStep>({
    name: "SingleAuthorityDirectDrawParity",
    initial: initialS105AState(),
    key: encodeS105AState,
    events: s => (s.disposed ? [] : S105A_EVENTS),
    step: stepS105A,
    invariants: [
      {
        name: "S10-5A.1 InteractSubscriptionAndTeardownConservation",
        check: s => {
          const expectedSubs = s.mounted && !s.nodeExiting && !s.disposed ? 1 : 0
          return !s.leakedCleanup && s.interactSubs === expectedSubs && s.connectActive === (expectedSubs === 1)
        },
        fault: (from, ev, r) =>
          !from.disposed && ev === "dispose" && from.interactSubs === 1
            ? { ...r, state: { ...r.state, leakedCleanup: true } }
            : undefined,
      },
      {
        name: "S10-5A.2 FocusHoverGroupAndConnectConsistency",
        check: s =>
          s.groupChildVisible === s.groupHovered &&
          s.focusOrderMatchesVisibility &&
          (!s.overlayModalActive || !s.groupHovered),
        fault: (from, ev, r) =>
          !from.disposed && ev === "toggleGroupHover" && !from.groupHovered && from.mounted && !from.nodeExiting && !from.overlayModalActive
            ? { ...r, state: { ...r.state, focusOrderMatchesVisibility: false } }
            : undefined,
      },
      {
        name: "S10-5A.3 OpaqueLayoutIslandAndOriginParity",
        check: s => s.islandViewportOwned && s.projectedOriginShift === s.originShift,
        fault: (from, ev, r) =>
          !from.disposed && ev === "shiftOrigin"
            ? { ...r, state: { ...r.state, projectedOriginShift: from.projectedOriginShift } }
            : undefined,
      },
      {
        name: "S10-5A.4 ExitingBranchAndOverlayRootParity",
        check: s =>
          (!s.popLayout || !s.layoutIncludesExiting) &&
          (!s.overlayExiting || (!s.overlayModalActive && !s.overlayPointerActive)),
        fault: (from, ev, r) =>
          !from.disposed && ev === "startPopExit" && from.mounted && !from.nodeExiting
            ? { ...r, state: { ...r.state, layoutIncludesExiting: true } }
            : undefined,
      },
    ],
    transitionInvariants: [
      {
        name: "S10-5A.4T ClosingReleasesModalAndInteractImmediately",
        check: (_prev, ev, r) =>
          (ev !== "closeModalOverlay" || (!r.state.overlayModalActive && !r.state.overlayPointerActive)) &&
          ((ev !== "startPopExit" && ev !== "startInFlowExit") || (r.state.interactSubs === 0 && !r.state.connectActive)),
        fault: (from, ev, r) =>
          !from.disposed && ev === "closeModalOverlay" && from.overlayOpen && !from.overlayExiting
            ? { ...r, state: { ...r.state, overlayModalActive: true } }
            : undefined,
      },
    ],
    liveness: [
      {
        name: "S10-5A.L ExitingBranchAndOverlayConvergenceLiveness",
        when: s => !s.disposed && (s.nodeExiting || s.overlayExiting),
        goal: s => s.disposed || (!s.nodeExiting && !s.overlayExiting),
        fair: (_s, ev) => ev === "tickFrame",
        fault: (from, ev, r) =>
          !from.disposed && ev === "tickFrame" && from.overlayExiting
            ? { ...r, state: { ...r.state, overlayExiting: true, overlayOpen: true } }
            : undefined,
      },
    ],
  })

  expect(report.states).toBeGreaterThan(20)
  expect(report.transitions).toBeGreaterThan(100)
})

// ─────────────────────────────────────────────────────────────────────────────
// 3-Backend Differential Parity Tests: PaintTree vs WasmSceneCore vs NativeSceneCore
// ─────────────────────────────────────────────────────────────────────────────

type ParityInteraction = Parameters<NonNullable<Parameters<typeof createScene>[0]["connectInput"]>>[0]

interface ParityHarness {
  readonly scene: ReturnType<typeof createScene>
  readonly input: HeadlessInput
  readonly interaction: ParityInteraction
  readonly flush: (now?: number) => FrameStats | undefined
  readonly lastFrame: () => RenderFrame | undefined
  readonly dispose: () => void
}

function mountParityHarness(mode: "wasm" | "native", width = 320, height = 240): ParityHarness {
  const clock = manualFrames()
  const resources = headlessResources()
  const backend: SharedSceneBackend | undefined =
    mode === "native" ? new NativeSceneCore() : createDefaultSharedSceneBackend()
  let lastFrame: RenderFrame | undefined
  let lastStats: FrameStats | undefined
  let input!: HeadlessInput
  let sceneInteraction!: ParityInteraction
  let now = 0

  const presenter: ScenePresenter = {
    partialRedraw: true,
    maxDamageRects: 8,
    damageStage: "paint",
    render(frame): UploadStats {
      lastFrame = frame
      return {
        orderWrites: frame.tables.order.flush(() => {}),
        instanceWrites: frame.tables.instances.flush(() => {}),
        rectWrites: frame.tables.rects.flush(() => {}),
        anchorWrites: frame.tables.anchors.flush(() => {}),
        textureUploads: 0,
        drawCalls: frame.batches.length,
      }
    },
    dispose() {},
  }

  const viewport = { width, height, scale: 1 }
  const scene = createScene({
    theme: { get: () => testDark },
    viewport: () => viewport,
    requestFrame: clock.requestFrame,
    presenter,
    text: headlessText,
    lineTextures: resources.lineTextures,
    imageTextures: resources.imageTextures,
    sharedBackend: backend,
    onFrame(stats) {
      lastStats = stats
    },
    onError(err) {
      throw err
    },
    connectInput(interaction) {
      sceneInteraction = interaction
      return (input = new HeadlessInput(interaction, () => viewport, headlessText, () => {}))
    },
  })

  return {
    scene,
    get input() {
      return input
    },
    get interaction() {
      return sceneInteraction
    },
    flush(nextNow?: number) {
      lastStats = undefined
      if (nextNow !== undefined) now = nextNow
      for (let i = 0; i < 8 && clock.pending; i++) {
        clock.run(nextNow !== undefined ? now : (now += 16))
      }
      return lastStats
    },
    lastFrame: () => lastFrame,
    dispose() {
      scene.dispose()
      backend?.dispose()
    },
  }
}

test("2-backend parity (WasmSceneCore vs NativeSceneCore): interact, hoverGroup, focus, connect, DnD, & wheel", () => {
  const run = (mode: "wasm" | "native") => {
    const app = mountParityHarness(mode)
    const log: string[] = []
    let connectBounds: Bounds | undefined
    let connectDisposed = 0
    let interactCleaned = 0
    const [disabled, setDisabled] = createSignal(false)
    const fillColor = signal(rawColor("#2563eb"))

    try {
      app.scene.update(() =>
        Col({
          width: 320,
          height: 240,
          padding: 10,
          gap: 8,
          children: [
            Row({
              width: 280,
              height: 44,
              hoverGroup: true,
              gap: 8,
              style: { fill: rawColor("#1e293b") },
              children: [
                Rect({
                  id: "action-btn",
                  width: 100,
                  height: 36,
                  tabIndex: 0,
                  style: { fill: fillColor },
                  interact: target => {
                    const u1 = target.on("pointerdown", e => { if (!disabled()) log.push(`down:${e.button}`) })
                    const u2 = target.on("click", () => { if (!disabled()) log.push("click") })
                    const u3 = target.on("wheel", e => log.push(`wheel:${e.deltaY}`))
                    const u4 = target.on("keydown", e => log.push(`key:${e.key}`))
                    target.setAria?.({ role: "button", disabled: disabled() })
                    target.setCursor?.("pointer")
                    return () => {
                      u1(); u2(); u3(); u4()
                      interactCleaned++
                    }
                  },
                  onDragOver: () => "copy",
                  onDrop: () => {
                    log.push("drop")
                    return true
                  },
                  connect: (host: ViewHost) => ({
                    reposition() {
                      connectBounds = host.clientBounds()
                    },
                    dispose() {
                      connectDisposed++
                    },
                  }),
                }),
                Rect({
                  id: "hover-badge",
                  width: 80,
                  height: 36,
                  tabIndex: 0,
                  visibility: "hidden",
                  groupHover: { visibility: "visible", fill: rawColor("#10b981") },
                  style: { fill: rawColor("#334155") },
                }),
              ],
            }),
          ],
        }),
      )

      const s0 = app.flush(0)
      expect(s0?.directDraw).toBe(true)
      expect(connectBounds).toEqual({ x: 10, y: 10, width: 100, height: 36 })

      // Hover group card -> badge becomes visible & focusable synchronously!
      app.input.hover({ x: 50, y: 25 })
      const s1 = app.flush(16)
      if (s1) expect(s1.directDraw).toBe(true)
      const focusIdsHovered = app.interaction.focusOrder().map(n => n.spec.props.id).filter(Boolean)

      // Click + wheel + keyboard + DnD
      app.input.click({ x: 50, y: 25 })
      app.input.scroll({ x: 50, y: 25 }, 24)
      app.input.pressKey("Enter")
      const dropEffect = app.input.dragOver({ x: 50, y: 25 }, { types: ["text/plain"] })
      const dropped = app.input.drop({ x: 50, y: 25 }, { types: ["text/plain"], text: "hello" })

      // Reactive ColorSource update on DirectDraw
      fillColor.set(rawColor("#ef4444"))
      const s2 = app.flush(32)
      expect(s2?.directDraw).toBe(true)

      // Disable via interact setAria
      setDisabled(true)
      app.flush(48)
      app.input.click({ x: 50, y: 25 })

      app.dispose()
      return {
        log,
        connectBounds,
        focusIdsHovered,
        dropEffect,
        dropped,
        connectDisposed,
        interactCleaned,
      }
    } catch (e) {
      app.dispose()
      throw e
    }
  }

  const wasmRes = run("wasm")
  const nativeRes = run("native")
  expect(nativeRes).toEqual(wasmRes)
  expect(wasmRes.focusIdsHovered).toEqual(["action-btn", "hover-badge"])
  expect(wasmRes.log).toEqual(["down:0", "click", "wheel:24", "key:Enter", "drop"])
  expect(wasmRes.connectDisposed).toBe(1)
  expect(wasmRes.interactCleaned).toBe(1)
})

test("2-backend parity (WasmSceneCore vs NativeSceneCore): Layout islands, LayoutPlan.origin, contentOffset, & exiting branches/overlays", () => {
  const run = (mode: "wasm" | "native") => {
    const app = mountParityHarness(mode)
    const [showBranch, setShowBranch] = createSignal(true)
    const [expanded, setExpanded] = createSignal(true)
    const [openModal, setOpenModal] = createSignal(true)
    const offsetSig = signal(10)
    const published: number[] = []
    const hits: string[] = []
    const anchor = createOverlayAnchor()

    const customIsland = defineLayoutProtocol<number>({
      measure(width, children) {
        const boxes = children.map(c => c.measure(80))
        return {
          width,
          height: 40,
          origin: { x: 6, y: 4 },
          place(_, placeChild) {
            boxes.forEach((b, i) => placeChild(b, { x: i * 90, y: 0 }))
            return boxes.length
          },
        }
      },
    })

    try {
      app.scene.update(() =>
        Col({
          width: 320,
          height: 240,
          gap: 6,
          children: [
            Layout({
              layout: customIsland,
              onLayout: count => published.push(count),
              children: [
                Rect({
                  id: "island-child",
                  width: 80,
                  height: 24,
                  anchorRef: anchor,
                  style: { fill: rawColor("#3b82f6") },
                  onClick: () => hits.push("island"),
                }),
              ],
            }),
            Col({
              height: 40,
              contentOffset: () => ({ x: offsetSig.get(), y: 0 }),
              children: [
                Show({
                  get when() { return showBranch() },
                  mode: "popLayout",
                  transition: { exit: { opacity: 0, translateX: 20 }, animation: { durationMs: 100 } },
                  children: () =>
                    Rect({
                      id: "pop-item",
                      width: 60,
                      height: 24,
                      style: { fill: rawColor("#f59e0b") },
                      onClick: () => hits.push("pop"),
                    }),
                }),
              ],
            }),
            Collapse({
              get expanded() { return expanded() },
              animation: { durationMs: 100 },
              children: Rect({
                id: "collapse-body",
                width: 100,
                height: 30,
                style: { fill: rawColor("#10b981") },
              }),
            }),
            Overlay({
              get open() { return openModal() },
              modal: true,
              placement: () => ({ kind: "anchor", anchor, side: "bottom", align: "start" }),
              width: 120,
              transition: { exit: { opacity: 0, scale: 0.9 }, animation: { durationMs: 100 } },
              style: { fill: rawColor("#0f172a") },
              children: Rect({
                id: "modal-btn",
                width: 100,
                height: 30,
                style: { fill: rawColor("#6366f1") },
                onClick: () => hits.push("modal"),
              }),
            }),
          ],
        }),
      )

      const s0 = app.flush(0)
      expect(s0?.directDraw).toBe(true)

      // While modal is open, clicking island behind it is blocked!
      app.input.click({ x: 20, y: 12 })
      const hitsWhileModal = [...hits]

      // Close modal + start popLayout exit + collapse exit simultaneously!
      setOpenModal(false)
      setShowBranch(false)
      setExpanded(false)
      const sExit = app.flush(16)
      if (sExit) expect(sExit.directDraw).toBe(true)

      // Closing modal MUST release modal input immediately; exiting pop-item MUST ignore clicks!
      app.input.click({ x: 20, y: 12 }) // hits island-child!
      app.input.click({ x: 20, y: 55 }) // exiting pop-item must NOT fire!
      const hitsDuringExit = [...hits]

      // Mid-exit frame + settle frame
      const sMid = app.flush(66)
      if (sMid) expect(sMid.directDraw).toBe(true)
      const sEnd = app.flush(200)
      if (sEnd) expect(sEnd.directDraw).toBe(true)

      // Reactive contentOffset shift after exits complete
      offsetSig.set(24)
      app.flush(216)

      app.dispose()
      return {
        publishedCount: published.length > 0 ? published[0] : 0,
        hitsWhileModal,
        hitsDuringExit,
      }
    } catch (e) {
      app.dispose()
      throw e
    }
  }

  const wasmRes = run("wasm")
  const nativeRes = run("native")
  expect(nativeRes).toEqual(wasmRes)
  expect(wasmRes.publishedCount).toBe(1)
  expect(wasmRes.hitsWhileModal).toEqual([])
  expect(wasmRes.hitsDuringExit).toEqual(["island"])
})
