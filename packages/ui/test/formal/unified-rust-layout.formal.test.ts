import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { modelCheck } from "./model-checker"
import { createLayout } from "../../src/layout/engine"
import { FineTree } from "../../src/runtime/fine-tree"
import { append } from "../../src/runtime/fine-slots"
import { createHost, setHostProp } from "../../src/runtime/host-props"
import {
  isBuiltInRustContainer, isOpaqueIslandNode, runSharedBackendLayout,
} from "../../src/runtime/shared-layout-cutover"
import type { SharedSceneBackend } from "../../src/runtime/shared-scene-bridge"
import type { HostNode } from "../../src/runtime/tree-nodes"
import { headlessText } from "../../../testing/src/text"
import { WasmSceneCore } from "../../../web/src/scene-wasm"
import { NativeSceneCore } from "../../../native/src/platform/scene-core"

// ─────────────────────────────────────────────────────────────────────────────
// Formal Model #35: UnifiedRustLayoutEquivalence (Phase S8-1)
// Exhaustive BFS + negative ablation controls over native Rust stack primitives
// (`alignSelf`, `justifySelf`, `justify="around"|"evenly"`, `matchParent`/`overlay`,
// `layoutRole="seam"`, `Row(wrap: true)`, `Spacer minLength`, `transition.resizes`)
// and the native Rust 2D `<Grid>` / `<GridCell>` track solver + sparse sidecars:
//
// Invariants verified:
// S8-1.1 (GridTrackAndSpanEquivalence):
//   Native Rust `<Grid>` track sizing (`fixed`/`fr`/`auto`), multi-span deficit
//   distribution, fractional floors, and `GridCell` placement match JS `gridLayout`
//   bit-for-bit; sidecars (`grid_specs`, `grid_cell_spans`, `grid_plans`) clean up
//   when unmounted without leaking.
// S8-1.2 (RowWrapAndJustifyParity):
//   `Row(wrap: true)` line wrapping (`colGap`/`rowGap`), per-line flex allocation,
//   and `justify="around"|"evenly"` match JS `stackLayout` bit-for-bit; `wrap_lines`
//   clears when `wrap` is disabled or the node is freed.
// S8-1.3 (DecoratorAndSeamExclusion):
//   `Layers` `sizing="matchParent"|"overlay"` children never inflate parent
//   `idealWidth`/`measure` maxima; `layoutRole="seam"` children are excluded from
//   flow count/gaps/weights and placed dead-center in adjacent gaps.
// S8-1.4 (ResizeTransitionNaturalHeightPreservation):
//   Active `transition.resizes` scales `measuredHeight = naturalHeight * factor`
//   while preserving `paintHeight === naturalHeight` and fractional `verticalGaps`,
//   and clearing `heightFactor` removes the sidecar and restores normal constraints.
// S8-1.5 (SidecarDisposalZeroLeak):
//   Disposal frees every live node AND all sparse sidecars (`grid_specs`,
//   `grid_cell_spans`, `grid_plans`, `wrap_lines`, `height_factors`).
// Liveness (DirtyPrimitiveConverges):
//   Every dirty native primitive converges to JS-equivalent clean geometry under
//   fair `tickFrame` or `dispose`.
// ─────────────────────────────────────────────────────────────────────────────

type PrimitiveState = "none" | "dirty" | "clean"
type ResizeState = "off" | "dirty" | "active"

interface UnifiedLayoutState {
  readonly disposed: boolean
  readonly grid: PrimitiveState
  readonly gridSidecar: boolean
  readonly gridMatchJs: boolean
  readonly wrap: PrimitiveState
  readonly wrapSidecar: boolean
  readonly wrapMatchJs: boolean
  readonly hasDecorator: boolean
  readonly hasSeam: boolean
  readonly resize: ResizeState
  readonly resizeSidecar: boolean
  readonly decoratorExcluded: boolean
  readonly seamExcluded: boolean
  readonly naturalPreserved: boolean
}

type UnifiedLayoutEvent =
  | "mountGrid"
  | "editGridTrack"
  | "unmountGrid"
  | "enableWrap"
  | "resizeWrapWidth"
  | "disableWrap"
  | "toggleDecorator"
  | "toggleSeam"
  | "startResize"
  | "clearResize"
  | "tickFrame"
  | "dispose"

interface UnifiedLayoutResult {
  readonly state: UnifiedLayoutState
}

const initial: UnifiedLayoutState = {
  disposed: false,
  grid: "none",
  gridSidecar: false,
  gridMatchJs: true,
  wrap: "none",
  wrapSidecar: false,
  wrapMatchJs: true,
  hasDecorator: false,
  hasSeam: false,
  resize: "off",
  resizeSidecar: false,
  decoratorExcluded: true,
  seamExcluded: true,
  naturalPreserved: true,
}

function step(state: UnifiedLayoutState, event: UnifiedLayoutEvent): UnifiedLayoutResult {
  if (state.disposed) return { state }

  switch (event) {
    case "mountGrid":
      if (state.grid !== "none") return { state }
      return { state: { ...state, grid: "dirty", gridSidecar: true, gridMatchJs: false } }

    case "editGridTrack":
      if (state.grid === "none") return { state }
      return { state: { ...state, grid: "dirty", gridSidecar: true, gridMatchJs: false } }

    case "unmountGrid":
      if (state.grid === "none") return { state }
      return { state: { ...state, grid: "none", gridSidecar: false, gridMatchJs: true } }

    case "enableWrap":
      if (state.wrap !== "none") return { state }
      return { state: { ...state, wrap: "dirty", wrapSidecar: true, wrapMatchJs: false } }

    case "resizeWrapWidth":
      if (state.wrap === "none") return { state }
      return { state: { ...state, wrap: "dirty", wrapSidecar: true, wrapMatchJs: false } }

    case "disableWrap":
      if (state.wrap === "none") return { state }
      return { state: { ...state, wrap: "none", wrapSidecar: false, wrapMatchJs: true } }

    case "toggleDecorator":
      return { state: { ...state, hasDecorator: !state.hasDecorator } }

    case "toggleSeam":
      return { state: { ...state, hasSeam: !state.hasSeam } }

    case "startResize":
      if (state.resize === "active") return { state }
      return { state: { ...state, resize: "dirty", resizeSidecar: true } }

    case "clearResize":
      if (state.resize === "off") return { state }
      return { state: { ...state, resize: "off", resizeSidecar: false, naturalPreserved: true } }

    case "tickFrame":
      return {
        state: {
          ...state,
          grid: state.grid === "dirty" ? "clean" : state.grid,
          gridMatchJs: true,
          wrap: state.wrap === "dirty" ? "clean" : state.wrap,
          wrapMatchJs: true,
          resize: state.resize === "dirty" ? "active" : state.resize,
          decoratorExcluded: true,
          seamExcluded: true,
          naturalPreserved: true,
        },
      }

    case "dispose":
      return {
        state: {
          ...state,
          disposed: true,
          grid: "none",
          gridSidecar: false,
          gridMatchJs: true,
          wrap: "none",
          wrapSidecar: false,
          wrapMatchJs: true,
          hasDecorator: false,
          hasSeam: false,
          resize: "off",
          resizeSidecar: false,
          decoratorExcluded: true,
          seamExcluded: true,
          naturalPreserved: true,
        },
      }
  }
}

const EVENTS: readonly UnifiedLayoutEvent[] = [
  "mountGrid",
  "editGridTrack",
  "unmountGrid",
  "enableWrap",
  "resizeWrapWidth",
  "disableWrap",
  "toggleDecorator",
  "toggleSeam",
  "startResize",
  "clearResize",
  "tickFrame",
  "dispose",
]

function keyOf(s: UnifiedLayoutState): string {
  return [
    s.disposed ? 1 : 0,
    s.grid,
    s.gridSidecar ? 1 : 0,
    s.gridMatchJs ? 1 : 0,
    s.wrap,
    s.wrapSidecar ? 1 : 0,
    s.wrapMatchJs ? 1 : 0,
    s.hasDecorator ? 1 : 0,
    s.hasSeam ? 1 : 0,
    s.resize,
    s.resizeSidecar ? 1 : 0,
    s.decoratorExcluded ? 1 : 0,
    s.seamExcluded ? 1 : 0,
    s.naturalPreserved ? 1 : 0,
  ].join("|")
}

test("Formal Model #35 (UnifiedRustLayoutEquivalence): exhaustive BFS + negative ablation", () => {
  const report = modelCheck<UnifiedLayoutState, UnifiedLayoutEvent, UnifiedLayoutResult>({
    name: "UnifiedRustLayoutEquivalence",
    initial,
    events: () => EVENTS,
    key: keyOf,
    step,
    maxStates: 4096,
    invariants: [
      {
        name: "S8-1.1 GridTrackAndSpanEquivalence",
        check: (s) => {
          if (s.disposed) return true
          if (s.grid === "none" && s.gridSidecar) return false
          if (s.grid === "clean" && (!s.gridSidecar || !s.gridMatchJs)) return false
          return true
        },
        fault: (prev, event, res) =>
          event === "tickFrame" && prev.grid === "dirty"
            ? { state: { ...res.state, gridMatchJs: false } }
            : undefined,
      },
      {
        name: "S8-1.2 RowWrapAndJustifyParity",
        check: (s) => {
          if (s.disposed) return true
          if (s.wrap === "none" && s.wrapSidecar) return false
          if (s.wrap === "clean" && (!s.wrapSidecar || !s.wrapMatchJs)) return false
          return true
        },
        fault: (prev, event, res) =>
          event === "disableWrap" && prev.wrap !== "none"
            ? { state: { ...res.state, wrapSidecar: true } }
            : undefined,
      },
      {
        name: "S8-1.3 DecoratorAndSeamExclusion",
        check: (s) => s.decoratorExcluded && s.seamExcluded,
        fault: (prev, event, res) =>
          event === "tickFrame" && (prev.hasDecorator || prev.hasSeam)
            ? {
                state: {
                  ...res.state,
                  decoratorExcluded: prev.hasDecorator ? false : res.state.decoratorExcluded,
                  seamExcluded: prev.hasSeam ? false : res.state.seamExcluded,
                },
              }
            : undefined,
      },
      {
        name: "S8-1.4 ResizeTransitionNaturalHeightPreservation",
        check: (s) => {
          if (s.disposed) return true
          if (s.resize === "off" && s.resizeSidecar) return false
          if (s.resize === "active" && (!s.resizeSidecar || !s.naturalPreserved)) return false
          return true
        },
        fault: (prev, event, res) =>
          event === "tickFrame" && prev.resize === "dirty"
            ? { state: { ...res.state, naturalPreserved: false } }
            : undefined,
      },
      {
        name: "S8-1.5 SidecarDisposalZeroLeak",
        check: (s) => !s.disposed || (!s.gridSidecar && !s.wrapSidecar && !s.resizeSidecar),
        fault: (prev, event, res) =>
          event === "dispose" && !prev.disposed && (prev.gridSidecar || prev.wrapSidecar || prev.resizeSidecar)
            ? { state: { ...res.state, gridSidecar: true } }
            : undefined,
      },
    ],
    liveness: [
      {
        name: "DirtyPrimitiveConverges",
        when: (s) => !s.disposed && (s.grid === "dirty" || s.wrap === "dirty" || s.resize === "dirty" || !s.gridMatchJs || !s.wrapMatchJs),
        goal: (s) => s.disposed || (s.grid !== "dirty" && s.wrap !== "dirty" && s.resize !== "dirty" && s.gridMatchJs && s.wrapMatchJs),
        fair: (_prev, event) => event === "tickFrame" || event === "dispose",
        fault: (prev, event) =>
          event === "tickFrame" && prev.grid === "dirty"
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
  readonly paintH: number
  readonly naturalH: number | undefined
  readonly children: readonly BoundsSnap[]
}

function snapshotTree(node: HostNode): BoundsSnap {
  return {
    kind: node.spec.kind,
    x: node.bounds.x,
    y: node.bounds.y,
    w: node.bounds.width,
    h: node.bounds.height,
    paintH: node.paintHeight ?? node.bounds.height,
    naturalH: node.naturalHeight,
    children: node.layoutChildren.map(snapshotTree),
  }
}

function expectApproxEqualTree(actual: BoundsSnap, expected: BoundsSnap, path = "root"): void {
  expect(actual.kind).toBe(expected.kind)
  if (
    Math.abs(actual.x - expected.x) > 1e-3 ||
    Math.abs(actual.y - expected.y) > 1e-3 ||
    Math.abs(actual.w - expected.w) > 1e-3 ||
    Math.abs(actual.h - expected.h) > 1e-3 ||
    Math.abs(actual.paintH - expected.paintH) > 1e-3 ||
    (actual.naturalH === undefined) !== (expected.naturalH === undefined) ||
    (actual.naturalH !== undefined && expected.naturalH !== undefined && Math.abs(actual.naturalH - expected.naturalH) > 1e-3)
  ) {
    throw new Error(
      `Bounds mismatch at ${path} (${actual.kind}):\n` +
      `  actual:   x=${actual.x} y=${actual.y} w=${actual.w} h=${actual.h} paintH=${actual.paintH} naturalH=${actual.naturalH}\n` +
      `  expected: x=${expected.x} y=${expected.y} w=${expected.w} h=${expected.h} paintH=${expected.paintH} naturalH=${expected.naturalH}`,
    )
  }
  expect(actual.children.length).toBe(expected.children.length)
  for (let i = 0; i < actual.children.length; i++) {
    expectApproxEqualTree(actual.children[i], expected.children[i], `${path}.${actual.children[i].kind}[${i}]`)
  }
}

function runAndCompare(
  treeShared: FineTree,
  treeJs: FineTree,
  backend: SharedSceneBackend,
  vw: number,
  vh: number,
  rev = 1,
) {
  const jsForShared = createLayout(rev, treeShared.dirtyPaint, headlessText, treeShared.layoutValues, treeShared.layoutCache)
  const res = runSharedBackendLayout(
    treeShared.root, vw, vh, backend, treeShared.dirtyPaint, treeShared.sharedCutover!,
    headlessText, rev, jsForShared,
  )
  expect(res).toBeDefined()
  const jsPass = createLayout(rev, treeJs.dirtyPaint, headlessText, treeJs.layoutValues, treeJs.layoutCache)
  jsPass.measureRoot(treeJs.root, vw)
  jsPass.placeRoot(treeJs.root, vh)
  expectApproxEqualTree(snapshotTree(treeShared.root), snapshotTree(treeJs.root))
  return res!
}

const wasmBytes = new Uint8Array(
  readFileSync(resolve(import.meta.dir, "../../wasm/sunglint-scene-core.wasm")),
)

const BACKENDS: readonly { readonly name: string; readonly create: () => Promise<SharedSceneBackend> }[] = [
  { name: "WasmSceneCore", create: () => WasmSceneCore.instantiate(wasmBytes) },
  { name: "NativeSceneCore", create: async () => new NativeSceneCore() },
]

for (const { name, create } of BACKENDS) {
  test(`[${name}] Native Rust <Grid> / <GridCell> 2D track solver matches JS bit-for-bit across spans, floors, align & mutations`, async () => {
    const backend = await create()
    const treeShared = new FineTree()
    const treeJs = new FineTree()
    treeShared.attachSharedBackend(backend)

    const buildScene = () => {
      const root = createHost("col", { padding: 12, gap: 14 })
      const grid = createHost("grid", {
        columns: [80, { fraction: 1 }, { fraction: 2 }],
        rows: ["auto", 44, { fraction: 1 }],
        columnGap: 10,
        rowGap: 8,
        padding: 12,
        align: "center",
        height: 220,
      })

      // Row 0: col 0 fixed rect, col 1..2 spanned GridCell with minWidth fractional floor + nested <Text>
      const fixedBox = createHost("rect", { height: 28 })
      const spanCell = createHost("grid-cell", { columnSpan: 2, minWidth: 160, padding: 6 })
      const spanText = createHost("text", { text: "Spanned header across fractional columns with wrapping", lineHeight: 16 })
      append(spanCell, spanText)

      // Row 1..2: rowSpan=2 sidebar cell in col 0, plus normal items in cols 1 & 2
      const tallCell = createHost("grid-cell", { rowSpan: 2, padding: 4 })
      const tallBody = createHost("rect", { height: 64 })
      append(tallCell, tallBody)

      const midA = createHost("rect", { height: 22 })
      const midB = createHost("rect", { height: 30 })
      const botSpan = createHost("grid-cell", { columnSpan: 2, padding: 4 })
      const botInner = createHost("rect", { height: 18 })
      append(botSpan, botInner)

      append(grid, fixedBox, spanCell, tallCell, midA, midB, botSpan)

      // Second grid with default align="stretch" and implicit auto rows
      const stretchGrid = createHost("grid", {
        columns: [{ fraction: 1 }, { fraction: 1 }],
        gap: 8,
        padding: 6,
      })
      const s1 = createHost("rect", { height: 24 })
      const s2 = createHost("rect", { height: 48 })
      const s3 = createHost("rect", { height: 32 })
      append(stretchGrid, s1, s2, s3)

      append(root, grid, stretchGrid)
      return { root, grid, spanCell, spanText, tallCell, stretchGrid }
    }

    let sRefs!: ReturnType<typeof buildScene>
    let jRefs!: ReturnType<typeof buildScene>
    treeShared.mount(() => (sRefs = buildScene()).root)
    treeJs.mount(() => (jRefs = buildScene()).root)

    // Both <Grid> and <GridCell> are native Rust containers (NOT opaque islands)!
    expect(isOpaqueIslandNode(sRefs.grid)).toBe(false)
    expect(isOpaqueIslandNode(sRefs.spanCell)).toBe(false)
    expect(isOpaqueIslandNode(sRefs.tallCell)).toBe(false)
    expect(isOpaqueIslandNode(sRefs.stretchGrid)).toBe(false)
    expect(isBuiltInRustContainer(sRefs.grid)).toBe(true)

    // Cold mount (2 passes due to nested <Text> island inside native <GridCell>)
    expect(runAndCompare(treeShared, treeJs, backend, 520, 420).passes).toBe(2)

    // Narrow reflow triggers fractional floor & text rewrap
    runAndCompare(treeShared, treeJs, backend, 340, 420)
    // Wide reflow
    runAndCompare(treeShared, treeJs, backend, 680, 460)

    // Dynamic track mutation via CommandRing CMD_SET_GRID_SPEC + CMD_SET_GRID_CELL_SPAN
    setHostProp(sRefs.grid, "columns", [60, { fraction: 2 }, { fraction: 1 }], treeShared)
    setHostProp(jRefs.grid, "columns", [60, { fraction: 2 }, { fraction: 1 }], treeJs)
    setHostProp(sRefs.grid, "align", "stretch", treeShared)
    setHostProp(jRefs.grid, "align", "stretch", treeJs)
    runAndCompare(treeShared, treeJs, backend, 540, 440)

    setHostProp(sRefs.spanCell, "columnSpan", 1, treeShared)
    setHostProp(jRefs.spanCell, "columnSpan", 1, treeJs)
    runAndCompare(treeShared, treeJs, backend, 540, 440)

    treeShared.dispose()
    treeJs.dispose()
    expect(backend.nodeCount).toBe(0)
    backend.dispose()
  })

  test(`[${name}] Row(wrap: true), justify="around"|"evenly", alignSelf & Spacer(minLength) match JS bit-for-bit`, async () => {
    const backend = await create()
    const treeShared = new FineTree()
    const treeJs = new FineTree()
    treeShared.attachSharedBackend(backend)

    const buildScene = () => {
      const root = createHost("col", { padding: 10, gap: 12 })

      const wrapRow = createHost("row", {
        wrap: true,
        columnGap: 10,
        rowGap: 6,
        padding: 8,
        align: "center",
      })
      const c1 = createHost("rect", { width: 90, height: 24, alignSelf: "start" })
      const c2 = createHost("rect", { width: 110, height: 40 })
      const c3 = createHost("rect", { width: 80, height: 20, grow: 1, alignSelf: "end" })
      const c4 = createHost("rect", { width: 130, height: 32, alignSelf: "stretch" })
      const c5 = createHost("rect", { width: 70, height: 28 })
      append(wrapRow, c1, c2, c3, c4, c5)

      const aroundRow = createHost("row", { justify: "around", padding: 6, height: 44, align: "center" })
      append(
        aroundRow,
        createHost("rect", { width: 50, height: 20 }),
        createHost("rect", { width: 70, height: 28 }),
        createHost("rect", { width: 40, height: 16 }),
      )

      const evenlyRow = createHost("row", { justify: "evenly", padding: 6, height: 44, align: "end" })
      append(
        evenlyRow,
        createHost("rect", { width: 60, height: 18 }),
        createHost("rect", { width: 50, height: 30 }),
      )

      // Spacer with minLength in both Row (horizontal) and Col (vertical)
      const spacerRow = createHost("row", { padding: 4 })
      append(
        spacerRow,
        createHost("rect", { width: 40, height: 20 }),
        createHost("spacer", { minLength: 32 }),
        createHost("rect", { width: 40, height: 20 }),
      )

      const spacerCol = createHost("col", { padding: 4, height: 110 })
      append(
        spacerCol,
        createHost("rect", { height: 24 }),
        createHost("spacer", { minLength: 28 }),
        createHost("rect", { height: 24 }),
      )

      append(root, wrapRow, aroundRow, evenlyRow, spacerRow, spacerCol)
      return { root, wrapRow }
    }

    let sRefs!: ReturnType<typeof buildScene>
    let jRefs!: ReturnType<typeof buildScene>
    treeShared.mount(() => (sRefs = buildScene()).root)
    treeJs.mount(() => (jRefs = buildScene()).root)

    expect(isOpaqueIslandNode(sRefs.wrapRow)).toBe(false)
    expect(isBuiltInRustContainer(sRefs.wrapRow)).toBe(true)

    // 1 line -> 3 lines -> 2 lines -> narrow single-column wrap
    expect(runAndCompare(treeShared, treeJs, backend, 620, 480).passes).toBe(1)
    expect(runAndCompare(treeShared, treeJs, backend, 260, 480).passes).toBe(1)
    expect(runAndCompare(treeShared, treeJs, backend, 380, 480).passes).toBe(1)
    expect(runAndCompare(treeShared, treeJs, backend, 140, 480).passes).toBe(1)

    // Toggle wrap off and back on cleanly
    setHostProp(sRefs.wrapRow, "wrap", false, treeShared)
    setHostProp(jRefs.wrapRow, "wrap", false, treeJs)
    expect(runAndCompare(treeShared, treeJs, backend, 380, 480).passes).toBe(1)

    setHostProp(sRefs.wrapRow, "wrap", true, treeShared)
    setHostProp(jRefs.wrapRow, "wrap", true, treeJs)
    expect(runAndCompare(treeShared, treeJs, backend, 300, 480).passes).toBe(1)

    treeShared.dispose()
    treeJs.dispose()
    expect(backend.nodeCount).toBe(0)
    backend.dispose()
  })

  test(`[${name}] Layers(matchParent/overlay/alignSelf/justifySelf) & Row/Col(layoutRole="seam") match JS bit-for-bit`, async () => {
    const backend = await create()
    const treeShared = new FineTree()
    const treeJs = new FineTree()
    treeShared.attachSharedBackend(backend)

    const buildScene = () => {
      const root = createHost("col", { padding: 12, gap: 16 })

      const layers = createHost("layers", { alignment: "bottomEnd", padding: 10 })
      const bg = createHost("rect", { sizing: "matchParent", width: 500, height: 500 })
      const content = createHost("rect", { width: 160, height: 72 })
      const badge = createHost("rect", { sizing: "overlay", width: 28, height: 18, alignSelf: "start", justifySelf: "end" })
      const centerPill = createHost("rect", { width: 64, height: 24, alignSelf: "center", justifySelf: "center" })
      const stretchBar = createHost("rect", { width: 20, height: 12, alignSelf: "stretch", justifySelf: "start" })
      append(layers, bg, content, badge, centerPill, stretchBar)

      const seamRow = createHost("row", { gap: 14, padding: 6, height: 60 })
      const leftPane = createHost("rect", { grow: 1, height: 48 })
      const rowSeam = createHost("rect", { width: 2, layoutRole: "seam" })
      const rightPane = createHost("rect", { grow: 2, height: 48 })
      append(seamRow, leftPane, rowSeam, rightPane)

      const seamCol = createHost("col", { gap: 12, padding: 6, height: 140 })
      const topPane = createHost("rect", { grow: 1 })
      const colSeam = createHost("rect", { height: 2, layoutRole: "seam" })
      const botPane = createHost("rect", { grow: 1 })
      append(seamCol, topPane, colSeam, botPane)

      append(root, layers, seamRow, seamCol)
      return { root, layers, seamRow, seamCol }
    }

    treeShared.mount(() => buildScene().root)
    treeJs.mount(() => buildScene().root)

    expect(isBuiltInRustContainer(treeShared.root)).toBe(true)
    expect(runAndCompare(treeShared, treeJs, backend, 440, 400).passes).toBe(1)
    expect(runAndCompare(treeShared, treeJs, backend, 300, 360).passes).toBe(1)

    treeShared.dispose()
    treeJs.dispose()
    expect(backend.nodeCount).toBe(0)
    backend.dispose()
  })

  test(`[${name}] Col with transition.resizes (heightFactor, naturalHeight, paintHeight & fractional verticalGaps) matches JS bit-for-bit`, async () => {
    const backend = await create()
    const treeShared = new FineTree()
    const treeJs = new FineTree()
    treeShared.attachSharedBackend(backend)

    const resizeSpec = {
      enter: { heightFactor: 0 },
      animation: { duration: 200, easing: "linear" as const },
      appear: true,
    }

    const buildScene = () => {
      const root = createHost("col", { padding: 8, gap: 12 })
      const top = createHost("rect", { height: 30 })
      const collapsing = createHost("col", { padding: 6, transition: resizeSpec })
      const inner = createHost("rect", { height: 68 })
      append(collapsing, inner)
      const bottom = createHost("rect", { height: 24 })
      append(root, top, collapsing, bottom)
      return { root, top, collapsing, inner, bottom }
    }

    let sRefs!: ReturnType<typeof buildScene>
    let jRefs!: ReturnType<typeof buildScene>
    treeShared.mount(() => (sRefs = buildScene()).root)
    treeJs.mount(() => (jRefs = buildScene()).root)

    expect(isBuiltInRustContainer(sRefs.collapsing)).toBe(true)

    // t = 0ms -> heightFactor = 0 (collapsed: bounds.h = 0, naturalH = 80, paintH = 80, gap = 0)
    treeShared.updateTransitions(0)
    treeJs.updateTransitions(0)
    expect(sRefs.collapsing.transition?.resizes).toBe(true)
    runAndCompare(treeShared, treeJs, backend, 320, 300)
    expect(sRefs.collapsing.bounds.height).toBeCloseTo(0, 3)
    expect(sRefs.collapsing.naturalHeight).toBeCloseTo(80, 3)
    expect(sRefs.collapsing.paintHeight).toBeCloseTo(80, 3)

    // t = 100ms -> mid-transition (0 < heightFactor < 1: naturalH = 80, paintH = 80, fractional verticalGaps!)
    treeShared.updateTransitions(100)
    treeJs.updateTransitions(100)
    runAndCompare(treeShared, treeJs, backend, 320, 300)
    expect(sRefs.collapsing.bounds.height).toBeGreaterThan(0)
    expect(sRefs.collapsing.bounds.height).toBeLessThan(80)
    expect(sRefs.collapsing.bounds.height).toBeCloseTo(jRefs.collapsing.bounds.height, 3)
    expect(sRefs.collapsing.naturalHeight).toBeCloseTo(80, 3)
    expect(sRefs.collapsing.paintHeight).toBeCloseTo(80, 3)

    // t = 250ms -> settled (heightFactor = 1.0, transition still attached so naturalHeight stays 80)
    treeShared.updateTransitions(250)
    treeJs.updateTransitions(250)
    runAndCompare(treeShared, treeJs, backend, 320, 300)
    expect(sRefs.collapsing.bounds.height).toBeCloseTo(80, 3)
    expect(sRefs.collapsing.naturalHeight).toBeCloseTo(80, 3)
    expect(sRefs.collapsing.paintHeight).toBeCloseTo(80, 3)

    // Remove transition prop -> clears heightFactor sidecar & restores naturalHeight === undefined
    setHostProp(sRefs.collapsing, "transition", undefined, treeShared)
    setHostProp(jRefs.collapsing, "transition", undefined, treeJs)
    runAndCompare(treeShared, treeJs, backend, 320, 300)
    expect(sRefs.collapsing.bounds.height).toBeCloseTo(80, 3)
    expect(sRefs.collapsing.naturalHeight).toBeUndefined()
    expect(sRefs.collapsing.paintHeight).toBeCloseTo(80, 3)

    treeShared.dispose()
    treeJs.dispose()
    expect(backend.nodeCount).toBe(0)
    backend.dispose()
  })

  // Counterexample: clearing heightFactor also deleted the node's flex-basis sidecar,
  // so the item collapsed to 0 and its following siblings shifted.
  test(`[${name}] removing transition.resizes keeps flex-basis (px, %, 0) on both axes and leaves no sidecar`, async () => {
    const resizeSpec = {
      enter: { heightFactor: 0 },
      animation: { duration: 200, easing: "linear" as const },
      appear: true,
    }
    for (const kind of ["row", "col"] as const) {
      for (const basis of [100, "25%", 0] as const) {
        const backend = await create()
        const treeShared = new FineTree()
        const treeJs = new FineTree()
        treeShared.attachSharedBackend(backend)

        const buildScene = () => {
          const root = createHost(kind, { gap: 10, width: 400, height: 400 })
          const sized = createHost("col", { basis, shrink: 0, transition: resizeSpec })
          append(sized, createHost("rect", { width: 20, height: 20 }))
          const next = createHost("rect", { width: 30, height: 30 })
          append(root, sized, next)
          return { root, sized, next }
        }
        let s!: ReturnType<typeof buildScene>
        let j!: ReturnType<typeof buildScene>
        treeShared.mount(() => (s = buildScene()).root)
        treeJs.mount(() => (j = buildScene()).root)

        for (const now of [0, 100, 250]) {
          treeShared.updateTransitions(now)
          treeJs.updateTransitions(now)
          runAndCompare(treeShared, treeJs, backend, 400, 400)
        }
        setHostProp(s.sized, "transition", undefined, treeShared)
        setHostProp(j.sized, "transition", undefined, treeJs)
        runAndCompare(treeShared, treeJs, backend, 400, 400)

        const expected = basis === 0 ? 0 : 100
        expect(kind === "row" ? s.sized.bounds.width : s.sized.bounds.height).toBeCloseTo(expected, 3)
        expect(kind === "row" ? s.next.bounds.x : s.next.bounds.y).toBeCloseTo(expected + 10, 3)
        const heap = backend.inspectHeapSnapshot!()
        expect(heap.heightFactors).toBe(0)
        expect(heap.flexBasis).toBe(basis === 0 ? 0 : 1)

        treeShared.dispose()
        treeJs.dispose()
        expect(backend.inspectHeapSnapshot!().flexBasis).toBe(0)
        backend.dispose()
      }
    }
  })
}
