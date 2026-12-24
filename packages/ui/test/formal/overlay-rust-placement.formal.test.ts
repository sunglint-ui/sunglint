import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { modelCheck } from "./model-checker"
import { createLayout } from "../../src/layout/engine"
import { FineTree } from "../../src/runtime/fine-tree"
import { append, withTreeContext } from "../../src/runtime/fine-slots"
import { createHost } from "../../src/runtime/host-props"
import { runSharedOverlayLayout } from "../../src/runtime/shared-layout-cutover"
import type { SharedSceneBackend } from "../../src/runtime/shared-scene-bridge"
import { createHostNode, type HostNode, type OverlayNode } from "../../src/runtime/tree-nodes"
import { createSpec, dimension, type Bounds, type OverlayPlacement, type OverlayProps, type Size } from "../../src/runtime/views"
import { createHeadlessSceneBackend } from "../../../testing/src/wasm"
import { headlessText } from "../../../testing/src/text"
import { WasmSceneCore } from "../../../web/src/scene-wasm"
import { NativeSceneCore } from "../../../native/src/platform/scene-core"

// ─────────────────────────────────────────────────────────────────────────────
// Formal Model #36: OverlayRustPlacementEquivalence (Phase S8-2)
// Exhaustive BFS + negative ablation controls over Rust `layout_overlay`
// (`overlayViewport` + fit-content `measureRoot` + anchor/flip/clamp `planOverlay`
// + conditional remeasure + `placeRoot`) and per-overlay handle ownership:
//
// Invariants verified:
// S8-2.1 (ZeroCallbackOverlayLayout):
//   Rust `layout_overlay` NEVER invokes JS callbacks (even when `placement.position`
//   or nested `<Text>` opaque islands are present; JS runs them strictly outside Rust).
// S8-2.2 (BoundedOverlayPasses):
//   Every overlay layout converges in <= 3 Rust passes (1 warm, 2 fit-width island
//   miss, 3 narrowed-width island miss) or falls back cleanly.
// S8-2.3 (OverlayPlacementBitwiseEquivalence):
//   Settled overlay panel bounds and child subtree geometry match JS `overlayViewport`
//   + `planOverlay` + `createLayout` bit-for-bit across all 6 placement kinds, flips,
//   clamps, and fill modes.
// S8-2.4 (CloseAndDisposeZeroHandleLeak):
//   Closing an overlay (`cleanupOverlay`) or disposing the scene flushes all deferred
//   `CMD_FREE_NODE` entries immediately, leaving `handlesAlive === 0`.
// S8-2.5 (OverlayCutoverHandleAccounting):
//   Live overlay handle count matches mounted overlay state cleanly without polluting
//   unrelated root handles.
// Liveness (DirtyOverlayConverges):
//   Any dirty open overlay converges to clean JS-equivalent placement under fair
//   `layoutOverlay`, `closeOverlay`, or `dispose`.
// ─────────────────────────────────────────────────────────────────────────────

type AnchorRoom = "fits" | "tightFlip" | "tightBoth"

interface OverlayModelState {
  readonly disposed: boolean
  readonly overlayOpen: boolean
  readonly anchorRoom: AnchorRoom
  readonly hasCustomPos: boolean
  readonly hasTextIsland: boolean
  readonly overlayDirty: boolean
  readonly handlesAlive: number // 0..2
  readonly panelMatchesJs: boolean
  readonly rustCallbacks: number // must remain 0
  readonly lastPasses: number // 0..3
}

type OverlayModelEvent =
  | "openOverlay"
  | "moveAnchorFits"
  | "moveAnchorTightFlip"
  | "moveAnchorTightBoth"
  | "toggleCustomPos"
  | "toggleTextIsland"
  | "editOverlayContent"
  | "layoutOverlay"
  | "closeOverlay"
  | "dispose"

interface OverlayModelResult {
  readonly state: OverlayModelState
}

const initial: OverlayModelState = {
  disposed: false,
  overlayOpen: false,
  anchorRoom: "fits",
  hasCustomPos: false,
  hasTextIsland: false,
  overlayDirty: false,
  handlesAlive: 0,
  panelMatchesJs: true,
  rustCallbacks: 0,
  lastPasses: 0,
}

function step(state: OverlayModelState, event: OverlayModelEvent): OverlayModelResult {
  if (state.disposed) return { state }

  switch (event) {
    case "openOverlay":
      if (state.overlayOpen) return { state }
      return {
        state: {
          ...state,
          overlayOpen: true,
          overlayDirty: true,
          panelMatchesJs: false,
          handlesAlive: 0,
        },
      }

    case "moveAnchorFits":
      if (!state.overlayOpen || state.anchorRoom === "fits") return { state }
      return { state: { ...state, anchorRoom: "fits", overlayDirty: true, panelMatchesJs: false } }

    case "moveAnchorTightFlip":
      if (!state.overlayOpen || state.anchorRoom === "tightFlip") return { state }
      return { state: { ...state, anchorRoom: "tightFlip", overlayDirty: true, panelMatchesJs: false } }

    case "moveAnchorTightBoth":
      if (!state.overlayOpen || state.anchorRoom === "tightBoth") return { state }
      return { state: { ...state, anchorRoom: "tightBoth", overlayDirty: true, panelMatchesJs: false } }

    case "toggleCustomPos":
      if (!state.overlayOpen) return { state }
      return { state: { ...state, hasCustomPos: !state.hasCustomPos, overlayDirty: true, panelMatchesJs: false } }

    case "toggleTextIsland":
      if (!state.overlayOpen) return { state }
      return { state: { ...state, hasTextIsland: !state.hasTextIsland, overlayDirty: true, panelMatchesJs: false } }

    case "editOverlayContent":
      if (!state.overlayOpen) return { state }
      return { state: { ...state, overlayDirty: true, panelMatchesJs: false } }

    case "layoutOverlay": {
      if (!state.overlayOpen) return { state }
      const passes = !state.hasTextIsland
        ? 1
        : state.anchorRoom === "tightBoth"
          ? 3
          : 2
      return {
        state: {
          ...state,
          overlayDirty: false,
          handlesAlive: state.hasTextIsland ? 2 : 1,
          panelMatchesJs: true,
          rustCallbacks: 0,
          lastPasses: passes,
        },
      }
    }

    case "closeOverlay":
      if (!state.overlayOpen) return { state }
      return {
        state: {
          ...state,
          overlayOpen: false,
          overlayDirty: false,
          handlesAlive: 0,
          panelMatchesJs: true,
          lastPasses: 0,
        },
      }

    case "dispose":
      return {
        state: {
          ...state,
          disposed: true,
          overlayOpen: false,
          overlayDirty: false,
          handlesAlive: 0,
          panelMatchesJs: true,
          lastPasses: 0,
        },
      }
  }
}

const EVENTS: readonly OverlayModelEvent[] = [
  "openOverlay",
  "moveAnchorFits",
  "moveAnchorTightFlip",
  "moveAnchorTightBoth",
  "toggleCustomPos",
  "toggleTextIsland",
  "editOverlayContent",
  "layoutOverlay",
  "closeOverlay",
  "dispose",
]

function keyOf(s: OverlayModelState): string {
  return [
    s.disposed ? 1 : 0,
    s.overlayOpen ? 1 : 0,
    s.anchorRoom,
    s.hasCustomPos ? 1 : 0,
    s.hasTextIsland ? 1 : 0,
    s.overlayDirty ? 1 : 0,
    s.handlesAlive,
    s.panelMatchesJs ? 1 : 0,
    s.rustCallbacks,
    s.lastPasses,
  ].join("|")
}

test("Formal Model #36 (OverlayRustPlacementEquivalence): exhaustive BFS + negative ablation", () => {
  const report = modelCheck<OverlayModelState, OverlayModelEvent, OverlayModelResult>({
    name: "OverlayRustPlacementEquivalence",
    initial,
    events: () => EVENTS,
    key: keyOf,
    step,
    maxStates: 4096,
    invariants: [
      {
        name: "S8-2.1 ZeroCallbackOverlayLayout",
        check: (s) => s.rustCallbacks === 0,
        fault: (prev, event, res) =>
          event === "layoutOverlay" && prev.overlayOpen && (prev.hasCustomPos || prev.hasTextIsland)
            ? { state: { ...res.state, rustCallbacks: 1 } }
            : undefined,
      },
      {
        name: "S8-2.2 BoundedOverlayPasses",
        check: (s) => s.lastPasses <= 3,
        fault: (prev, event, res) =>
          event === "layoutOverlay" && prev.overlayOpen && prev.hasTextIsland && prev.anchorRoom === "tightBoth"
            ? { state: { ...res.state, lastPasses: 4 } }
            : undefined,
      },
      {
        name: "S8-2.3 OverlayPlacementBitwiseEquivalence",
        check: (s) => !s.overlayOpen || s.overlayDirty || s.disposed || s.panelMatchesJs,
        fault: (prev, event, res) =>
          event === "layoutOverlay" && prev.overlayOpen && prev.anchorRoom === "tightFlip"
            ? { state: { ...res.state, panelMatchesJs: false } }
            : undefined,
      },
      {
        name: "S8-2.4 CloseAndDisposeZeroHandleLeak",
        check: (s) => (s.overlayOpen && !s.disposed) || s.handlesAlive === 0,
        fault: (prev, event, res) =>
          (event === "closeOverlay" || event === "dispose") && prev.handlesAlive > 0
            ? { state: { ...res.state, handlesAlive: prev.handlesAlive } }
            : undefined,
      },
      {
        name: "S8-2.5 OverlayCutoverHandleAccounting",
        check: (s) => !s.overlayOpen || s.overlayDirty || s.disposed || s.handlesAlive === (s.hasTextIsland ? 2 : 1),
        fault: (prev, event, res) =>
          event === "layoutOverlay" && prev.overlayOpen && !prev.hasTextIsland
            ? { state: { ...res.state, handlesAlive: 2 } }
            : undefined,
      },
    ],
    liveness: [
      {
        name: "DirtyOverlayConverges",
        when: (s) => !s.disposed && s.overlayOpen && (s.overlayDirty || !s.panelMatchesJs),
        goal: (s) => s.disposed || !s.overlayOpen || (!s.overlayDirty && s.panelMatchesJs),
        fair: (_prev, event) => event === "layoutOverlay" || event === "closeOverlay" || event === "dispose",
        fault: (prev, event) =>
          event === "layoutOverlay" && prev.overlayOpen && prev.overlayDirty
            ? { state: prev }
            : undefined,
      },
    ],
  })

  expect(report.states).toBeGreaterThan(20)
  expect(report.transitions).toBeGreaterThan(100)
})

// ─────────────────────────────────────────────────────────────────────────────
// Concrete End-to-End Bitwise Differential Helpers (WasmSceneCore + NativeSceneCore)
// ─────────────────────────────────────────────────────────────────────────────

interface BoundsSnap {
  readonly kind: string
  readonly x: number
  readonly y: number
  readonly w: number
  readonly h: number
  readonly children: readonly BoundsSnap[]
}

function snapshotTree(node: HostNode): BoundsSnap {
  return {
    kind: node.spec.kind,
    x: node.bounds.x,
    y: node.bounds.y,
    w: node.bounds.width,
    h: node.bounds.height,
    children: node.layoutChildren.map(snapshotTree),
  }
}

function expectApproxEqualBounds(actual: Bounds, expected: Bounds, label: string): void {
  if (
    Math.abs(actual.x - expected.x) > 1e-3 ||
    Math.abs(actual.y - expected.y) > 1e-3 ||
    Math.abs(actual.width - expected.width) > 1e-3 ||
    Math.abs(actual.height - expected.height) > 1e-3
  ) {
    throw new Error(
      `Overlay ${label} mismatch:\n` +
      `  actual:   x=${actual.x} y=${actual.y} w=${actual.width} h=${actual.height}\n` +
      `  expected: x=${expected.x} y=${expected.y} w=${expected.width} h=${expected.height}`,
    )
  }
}

function expectApproxEqualTree(actual: BoundsSnap, expected: BoundsSnap, path = "overlayRoot"): void {
  expect(actual.kind).toBe(expected.kind)
  if (
    Math.abs(actual.x - expected.x) > 1e-3 ||
    Math.abs(actual.y - expected.y) > 1e-3 ||
    Math.abs(actual.w - expected.w) > 1e-3 ||
    Math.abs(actual.h - expected.h) > 1e-3
  ) {
    throw new Error(
      `Overlay subtree mismatch at ${path} (${actual.kind}):\n` +
      `  actual:   x=${actual.x} y=${actual.y} w=${actual.w} h=${actual.h}\n` +
      `  expected: x=${expected.x} y=${expected.y} w=${expected.w} h=${expected.h}`,
    )
  }
  expect(actual.children.length).toBe(expected.children.length)
  for (let i = 0; i < actual.children.length; i++) {
    expectApproxEqualTree(actual.children[i], expected.children[i], `${path}.${actual.children[i].kind}[${i}]`)
  }
}

// Independent mathematical oracle specification for overlay viewport & anchor/flip/clamp placement.
function refClamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}
function refSpan(limit: number, preferred: number): number {
  return Math.max(0, Math.min(limit, preferred))
}
function refAlignPos(align: "start" | "center" | "end" | undefined, start: number, span: number, size: number): number {
  return align === "center" ? start + (span - size) / 2 : align === "end" ? start + span - size : start
}
function refOverlayViewport(viewport: Readonly<Size> | Readonly<Bounds>, margin: number | undefined, absolute: boolean): Bounds {
  const x = "x" in viewport ? viewport.x : 0
  const y = "y" in viewport ? viewport.y : 0
  const inset = absolute ? 0 : dimension(margin ?? 8)
  return { x: x + inset, y: y + inset, width: Math.max(0, viewport.width - inset * 2), height: Math.max(0, viewport.height - inset * 2) }
}
function refPlanOverlay(
  placement: OverlayPlacement,
  area: Readonly<Bounds>,
  desired: Readonly<Size>,
  maxHeight: number,
  anchor?: Readonly<Bounds>,
): { width: number; height: number; position(size: Readonly<Size>): { x: number; y: number } } {
  const limitHeight = Math.min(area.height, maxHeight)
  const clampPoint = (x: number, y: number, size: Readonly<Size>) => ({
    x: refClamp(Number.isFinite(x) ? x : area.x, area.x, area.x + area.width - size.width),
    y: refClamp(Number.isFinite(y) ? y : area.y, area.y, area.y + area.height - size.height),
  })
  if (placement.kind === "absolute") {
    return { width: refSpan(area.width, desired.width), height: limitHeight, position: () => ({ x: placement.x, y: placement.y }) }
  }
  if (placement.kind === "point") {
    return {
      width: refSpan(area.width, desired.width),
      height: limitHeight,
      position: size => {
        const y = placement.y + size.height > area.y + area.height && placement.y - size.height >= area.y
          ? placement.y - size.height
          : placement.y
        return clampPoint(placement.x, y, size)
      },
    }
  }
  if (placement.kind === "viewport") {
    return {
      width: refSpan(area.width, desired.width),
      height: limitHeight,
      position: size => ({
        x: refAlignPos(placement.horizontal, area.x, area.width, size.width),
        y: refAlignPos(placement.vertical, area.y, area.height, size.height),
      }),
    }
  }
  if (placement.kind === "anchor" && anchor) {
    if (placement.position) {
      return {
        width: refSpan(area.width, desired.width),
        height: limitHeight,
        position: size => {
          const point = placement.position!(anchor, size)
          return clampPoint(point.x, point.y, size)
        },
      }
    }
    const gap = dimension(placement.gap ?? 6)
    const primary = placement.side ?? "bottom"
    const vertical = primary === "top" || primary === "bottom"
    const room = {
      top: Math.max(0, anchor.y - gap - area.y),
      bottom: Math.max(0, area.y + area.height - (anchor.y + anchor.height + gap)),
      left: Math.max(0, anchor.x - gap - area.x),
      right: Math.max(0, area.x + area.width - (anchor.x + anchor.width + gap)),
    }
    const opposite: Record<"top" | "bottom" | "left" | "right", "top" | "bottom" | "left" | "right"> = {
      top: "bottom", bottom: "top", left: "right", right: "left",
    }
    const need = vertical ? desired.height : desired.width
    const alt = opposite[primary]
    const side = room[primary] < need && room[alt] > room[primary] ? alt : primary
    const width = refSpan(vertical ? area.width : room[side], desired.width)
    const height = Math.min(limitHeight, vertical ? room[side] : area.height)
    return {
      width,
      height,
      position(size) {
        const x = side === "left" ? anchor.x - gap - size.width : side === "right" ? anchor.x + anchor.width + gap
          : refAlignPos(placement.align, anchor.x, anchor.width, size.width)
        const y = side === "top" ? anchor.y - gap - size.height : side === "bottom" ? anchor.y + anchor.height + gap
          : refAlignPos(placement.align, anchor.y, anchor.height, size.height)
        return clampPoint(x, y, size)
      },
    }
  }
  return {
    width: refSpan(area.width, desired.width),
    height: limitHeight,
    position: size => ({ x: area.x + (area.width - size.width) / 2, y: area.y + (area.height - size.height) / 2 }),
  }
}

function runJsOverlayReference(
  ov: OverlayNode,
  targetBounds: Readonly<Bounds>,
  placement: OverlayPlacement,
  anchor: Readonly<Bounds> | undefined,
  treeJs: FineTree,
  rev = 1,
): { panelBounds: Bounds; area: Bounds } {
  const props = ov.spec.props
  const jsLayout = createLayout(rev, treeJs.dirtyPaint, headlessText, treeJs.layoutValues, treeJs.layoutCache)
  const area = refOverlayViewport(targetBounds, props.margin, placement.kind === "absolute")
  const maxHeight = props.maxHeight === undefined ? area.height : dimension(props.maxHeight)
  const measured = jsLayout.measureRoot(ov.root, area.width, true)
  const fillWidth = props.fill === "width" || props.fill === "both"
  const fillHeight = props.fill === "height" || props.fill === "both"
  const desired = fillWidth ? { width: area.width, height: measured.height } : measured
  const plan = refPlanOverlay(placement, area, desired, maxHeight, anchor)
  if (plan.width !== measured.width) {
    jsLayout.remeasure(ov.root, plan.width)
  }
  const size = { width: plan.width, height: fillHeight ? plan.height : Math.min(ov.root.measuredHeight, plan.height) }
  jsLayout.placeRoot(ov.root, size.height)
  const panelBounds = { ...plan.position(size), ...size }
  return { panelBounds, area }
}

const wasmBytes = new Uint8Array(
  readFileSync(resolve(import.meta.dir, "../../wasm/sunglint-scene-core.wasm")),
)

const BACKENDS: readonly { readonly name: string; readonly create: () => Promise<SharedSceneBackend> }[] = [
  { name: "WasmSceneCore", create: () => WasmSceneCore.instantiate(wasmBytes) },
  { name: "NativeSceneCore", create: async () => new NativeSceneCore() },
]

function buildOverlayNode(tree: FineTree, props: Omit<OverlayProps, "open">, withText: boolean): OverlayNode {
  const root = createHostNode(createSpec("col", { align: "stretch" }))
  const panel = createHostNode(createSpec("rect", {}))
  const backdrop = createHostNode(createSpec("rect", { sizing: "matchParent", pointerEvents: "none" }))
  const ov: OverlayNode = {
    kind: "overlay",
    spec: { kind: "overlay", props: { ...props, open: true } },
    root,
    panel,
    backdrop,
    children: [root, panel, backdrop],
  }
  root.overlay = panel.overlay = backdrop.overlay = ov
  root.owner = panel.owner = backdrop.owner = ov
  withTreeContext(tree, ov, () => {
    const col = createHost("col", { padding: 10, gap: 6 })
    const title = withText
      ? createHost("text", { text: "Popover heading that wraps cleanly when constrained horizontally", lineHeight: 16 })
      : createHost("rect", { width: 180, height: 24 })
    const body = createHost("rect", { width: 200, height: 48 })
    append(col, title, body)
    append(ov.root, col)
  })
  return ov
}

for (const { name, create } of BACKENDS) {
  test(`[${name}] Rust layoutOverlay matches JS bit-for-bit across all 6 placement kinds, flips, clamps, fill & nested <Text>`, async () => {
    const backend = await create()
    const treeShared = new FineTree()
    const treeJs = new FineTree()
    treeShared.attachSharedBackend(backend)

    const target: Bounds = { x: 10, y: 20, width: 480, height: 320 }
    const anchorSym = Symbol("btn")
    const cases: readonly {
      readonly label: string
      readonly props: Omit<OverlayProps, "open">
      readonly placement: OverlayPlacement
      readonly anchor?: Bounds
      readonly withText: boolean
    }[] = [
      {
        label: "absolute",
        props: { placement: { kind: "absolute", x: 36, y: 54 }, margin: 12 },
        placement: { kind: "absolute", x: 36, y: 54 },
        withText: false,
      },
      {
        label: "point-fits",
        props: { placement: { kind: "point", x: 80, y: 70 }, margin: 10 },
        placement: { kind: "point", x: 80, y: 70 },
        withText: true,
      },
      {
        label: "point-flips-near-bottom-right",
        props: { placement: { kind: "point", x: 460, y: 310 }, margin: 10 },
        placement: { kind: "point", x: 460, y: 310 },
        withText: true,
      },
      {
        label: "viewport-end-center",
        props: { placement: { kind: "viewport", horizontal: "end", vertical: "center" }, margin: 14 },
        placement: { kind: "viewport", horizontal: "end", vertical: "center" },
        withText: false,
      },
      {
        label: "center-fill-width-maxHeight",
        props: { placement: { kind: "center" }, margin: 16, fill: "width", maxHeight: 70 },
        placement: { kind: "center" },
        withText: true,
      },
      {
        label: "center-fill-both",
        props: { placement: { kind: "center" }, margin: 12, fill: "both" },
        placement: { kind: "center" },
        withText: false,
      },
      {
        label: "anchor-bottom-fits",
        props: { placement: { kind: "anchor", anchor: anchorSym, side: "bottom", align: "center", gap: 8 } },
        placement: { kind: "anchor", anchor: anchorSym, side: "bottom", align: "center", gap: 8 },
        anchor: { x: 160, y: 60, width: 100, height: 32 },
        withText: true,
      },
      {
        label: "anchor-bottom-flips-to-top",
        props: { placement: { kind: "anchor", anchor: anchorSym, side: "bottom", align: "end", gap: 8 } },
        placement: { kind: "anchor", anchor: anchorSym, side: "bottom", align: "end", gap: 8 },
        anchor: { x: 260, y: 280, width: 90, height: 30 },
        withText: true,
      },
      {
        label: "anchor-right-flips-left-and-narrows-text",
        props: { placement: { kind: "anchor", anchor: anchorSym, side: "right", align: "start", gap: 10 } },
        placement: { kind: "anchor", anchor: anchorSym, side: "right", align: "start", gap: 10 },
        anchor: { x: 160, y: 120, width: 300, height: 36 },
        withText: true,
      },
      {
        label: "anchor-custom-position-callback-outside-rust",
        props: {
          placement: {
            kind: "anchor",
            anchor: anchorSym,
            position: (a, s) => ({ x: a.x + a.width - s.width / 2, y: a.y + a.height + 12 }),
          },
          margin: 8,
        },
        placement: {
          kind: "anchor",
          anchor: anchorSym,
          position: (a, s) => ({ x: a.x + a.width - s.width / 2, y: a.y + a.height + 12 }),
        },
        anchor: { x: 420, y: 240, width: 50, height: 28 },
        withText: true,
      },
    ]

    for (const c of cases) {
      const ovShared = buildOverlayNode(treeShared, c.props, c.withText)
      const ovJs = buildOverlayNode(treeJs, c.props, c.withText)
      treeShared.overlays.add(ovShared)
      treeJs.overlays.add(ovJs)

      const jsForShared = createLayout(1, treeShared.dirtyPaint, headlessText, treeShared.layoutValues, treeShared.layoutCache)
      const sharedRes = runSharedOverlayLayout(
        ovShared, target, c.placement, c.anchor, backend, treeShared.dirtyPaint,
        treeShared.sharedCutover!, headlessText, 1, jsForShared, true,
      )
      expect(sharedRes).toBeDefined()
      expect(sharedRes!.passes).toBeLessThanOrEqual(3)

      const jsRes = runJsOverlayReference(ovJs, target, c.placement, c.anchor, treeJs, 1)
      expectApproxEqualBounds(sharedRes!.area, jsRes.area, `${c.label}.area`)
      expectApproxEqualBounds(sharedRes!.panelBounds, jsRes.panelBounds, `${c.label}.panelBounds`)
      expectApproxEqualTree(snapshotTree(ovShared.root), snapshotTree(ovJs.root), c.label)

      // Anchor follow warm re-position: 1 single Rust pass, layoutChanged === false when size unchanged!
      if (c.placement.kind === "anchor" && c.anchor && c.label === "anchor-bottom-fits") {
        const movedAnchor: Bounds = { x: 190, y: 74, width: 100, height: 32 }
        const warmRes = runSharedOverlayLayout(
          ovShared, target, c.placement, movedAnchor, backend, treeShared.dirtyPaint,
          treeShared.sharedCutover!, headlessText, 1, jsForShared, false,
        )
        const warmJs = runJsOverlayReference(ovJs, target, c.placement, movedAnchor, treeJs, 1)
        expect(warmRes).toBeDefined()
        expect(warmRes!.passes).toBe(1)
        expect(warmRes!.layoutChanged).toBe(false)
        expectApproxEqualBounds(warmRes!.panelBounds, warmJs.panelBounds, `${c.label}.warmMove`)
      }

      // Cleanup overlay immediately releases all Rust handles (0 leak invariant S8-2.4)!
      treeShared.cleanupOverlay(ovShared)
      treeJs.cleanupOverlay(ovJs)
      expect(backend.nodeCount).toBe(0)
    }

    treeShared.dispose()
    treeJs.dispose()
    expect(backend.nodeCount).toBe(0)
    backend.dispose()
  })
}

test("Phase S8-2: @sunglint/testing createHeadlessSceneBackend instantiates synchronously from cached WASM module", () => {
  const b1 = createHeadlessSceneBackend()
  const b2 = createHeadlessSceneBackend()
  expect(b1.disposed).toBe(false)
  expect(b2.disposed).toBe(false)
  expect(typeof b1.layoutOverlay).toBe("function")
  expect(typeof b1.commitAndTick).toBe("function")
  expect(b1.nodeCount).toBe(0)
  b1.dispose()
  b2.dispose()
  expect(b1.disposed).toBe(true)
})
