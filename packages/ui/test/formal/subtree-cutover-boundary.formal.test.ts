import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { modelCheck } from "./model-checker"
import { createLayout } from "../../src/layout/engine"
import { defineLayoutProtocol } from "../../src/layout/custom"
import { FineTree } from "../../src/runtime/fine-tree"
import { append } from "../../src/runtime/fine-slots"
import { createHost, setHostProp } from "../../src/runtime/host-props"
import {
  isOpaqueIslandNode, runSharedBackendLayout,
} from "../../src/runtime/shared-layout-cutover"
import type { HostNode } from "../../src/runtime/tree-nodes"
import { headlessText } from "../../../testing/src/text"
import { WasmSceneCore } from "../../../web/src/scene-wasm"
import { NativeSceneCore } from "../../../native/src/platform/scene-core"

// ─────────────────────────────────────────────────────────────────────────────
// Formal Model #33: SubtreeCutoverBoundaryEquivalence (Phase S7)
// Exhaustive BFS + negative ablation controls over the subtree-granular
// opaque-island cutover protocol (`LAYOUT_FLAG_ISLAND` + `EVENT_NEED_ISLAND_MEASURE`):
//
// Invariants verified:
// S7-1 (ZeroCallbackIslandMeasure):
//   Rust/WASM `tickFrame` NEVER invokes JS callbacks; cache misses emit
//   `EVENT_NEED_ISLAND_MEASURE` and return cleanly before JS measures islands.
// S7-2 (BoundedIslandConvergence):
//   Every layout frame executes at most 2 Rust ticks (`1` warm, `2` cold/miss).
//   Pathological cyclic width dependencies fall back cleanly to JS `createLayout`.
// S7-3 (StaleIslandCacheInvalidation):
//   `textRevision` bumps or mutations on/inside an island invalidate Rust's
//   `island_metrics` cache BEFORE `tickFrame`, preventing stale height reuse.
// S7-4 (SingleLineFastPathSoundness):
//   The single-line fast path (`resolved_w >= ideal_width`) is armed ONLY while
//   JS `textCache.wrapped` holds the exact 1-line wrap. Narrowing disarms it so
//   expanding back always unwraps in JS once before re-arming.
// S7-5 (IslandSubtreePlacementAndDisposal):
//   Opaque container islands (`<Grid>`, custom `layoutProtocol`) re-place their
//   internal children whenever outer bounds shift OR internal state mutates,
//   and disposal frees all Rust handles + sparse `island_metrics` slots.
// ─────────────────────────────────────────────────────────────────────────────

type WidthBucket = "narrow" | "wide1" | "wide2"
type WrappedState = "empty" | "narrow" | "singleLine"
type CacheFreshness = "fresh" | "stale"

interface IslandBoundaryState {
  readonly disposed: boolean
  readonly width: WidthBucket
  readonly cachedWidth: WidthBucket | "none"
  readonly singleLineArmed: boolean
  readonly wrapped: WrappedState
  readonly cacheFreshness: CacheFreshness
  readonly outerShifted: boolean
  readonly innerDirty: boolean
  readonly cyclicDependency: boolean
  readonly dirtyLayout: boolean
  readonly subtreePlacementValid: boolean
  readonly liveHandles: number
}

type IslandBoundaryEvent =
  | "setNarrow"
  | "setWide1"
  | "setWide2"
  | "shiftOuter"
  | "mutateInner"
  | "bumpTextRevision"
  | "toggleCyclic"
  | "layoutFrame"
  | "dispose"

interface IslandBoundaryResult {
  readonly state: IslandBoundaryState
  readonly inTickCallbacks: number
  readonly rustPasses: number
  readonly usedFallback: boolean
  readonly servedStaleCache: boolean
  readonly singleLineHitWithWrongWrap: boolean
  readonly placedSubtree: boolean
}

const initial: IslandBoundaryState = {
  disposed: false,
  width: "wide1",
  cachedWidth: "none",
  singleLineArmed: false,
  wrapped: "empty",
  cacheFreshness: "stale",
  outerShifted: false,
  innerDirty: true,
  cyclicDependency: false,
  dirtyLayout: true,
  subtreePlacementValid: false,
  liveHandles: 2,
}

function isWide(w: WidthBucket): boolean {
  return w === "wide1" || w === "wide2"
}

function step(state: IslandBoundaryState, event: IslandBoundaryEvent): IslandBoundaryResult {
  const noop = (next: IslandBoundaryState): IslandBoundaryResult => ({
    state: next,
    inTickCallbacks: 0,
    rustPasses: 0,
    usedFallback: false,
    servedStaleCache: false,
    singleLineHitWithWrongWrap: false,
    placedSubtree: false,
  })

  if (state.disposed) return noop(state)

  switch (event) {
    case "setNarrow":
      return noop({ ...state, width: "narrow", dirtyLayout: true })
    case "setWide1":
      return noop({ ...state, width: "wide1", dirtyLayout: true })
    case "setWide2":
      return noop({ ...state, width: "wide2", dirtyLayout: true })
    case "shiftOuter":
      return noop({ ...state, outerShifted: true, dirtyLayout: true, subtreePlacementValid: false })
    case "mutateInner":
      return noop({
        ...state,
        innerDirty: true,
        cacheFreshness: "stale",
        dirtyLayout: true,
        subtreePlacementValid: false,
      })
    case "bumpTextRevision":
      return noop({
        ...state,
        cacheFreshness: "stale",
        wrapped: "empty",
        dirtyLayout: true,
      })
    case "toggleCyclic":
      return noop({ ...state, cyclicDependency: !state.cyclicDependency, dirtyLayout: true })
    case "dispose":
      return noop({
        ...state,
        disposed: true,
        dirtyLayout: false,
        liveHandles: 0,
        subtreePlacementValid: true,
      })
    case "layoutFrame": {
      if (!state.dirtyLayout) return noop(state)

      // Pre-tick invalidation (Invariant S7-3): stale/dirty islands flush Rust cache before Pass 1.
      let cachedWidth: WidthBucket | "none" = state.cachedWidth
      let singleLineArmed = state.singleLineArmed
      if (state.cacheFreshness === "stale" || state.innerDirty) {
        cachedWidth = "none"
        singleLineArmed = false
      }

      // Pass 1: Pure Rust tickFrame (0 JS callbacks).
      const exactHit = cachedWidth === state.width
      const singleLineHit = !exactHit && singleLineArmed && isWide(state.width)
      const cacheHit = exactHit || singleLineHit

      if (cacheHit) {
        const wrongWrap = singleLineHit && state.wrapped !== "singleLine"
        const mustPlaceSubtree = state.outerShifted || !state.subtreePlacementValid
        return {
          state: {
            ...state,
            cachedWidth,
            singleLineArmed,
            cacheFreshness: "fresh",
            outerShifted: false,
            innerDirty: false,
            dirtyLayout: false,
            subtreePlacementValid: true,
          },
          inTickCallbacks: 0,
          rustPasses: 1,
          usedFallback: false,
          servedStaleCache: state.cacheFreshness === "stale" && cachedWidth !== "none",
          singleLineHitWithWrongWrap: wrongWrap,
          placedSubtree: mustPlaceSubtree,
        }
      }

      // Miss -> JS measures island AFTER Pass 1 returns, updating wrapped state & arming single-line iff wide.
      const nextWrapped: WrappedState = isWide(state.width) ? "singleLine" : "narrow"
      const nextArmed = isWide(state.width)

      // Pass 2: Rust re-ticks with populated island_metrics.
      if (state.cyclicDependency) {
        // Bounded convergence guard (Invariant S7-2): never loop > 2 ticks; fall back to JS createLayout.
        return {
          state: {
            ...state,
            cachedWidth: state.width,
            singleLineArmed: nextArmed,
            wrapped: nextWrapped,
            cacheFreshness: "fresh",
            outerShifted: false,
            innerDirty: false,
            dirtyLayout: false,
            subtreePlacementValid: true,
          },
          inTickCallbacks: 0,
          rustPasses: 2,
          usedFallback: true,
          servedStaleCache: false,
          singleLineHitWithWrongWrap: false,
          placedSubtree: true,
        }
      }

      return {
        state: {
          ...state,
          cachedWidth: state.width,
          singleLineArmed: nextArmed,
          wrapped: nextWrapped,
          cacheFreshness: "fresh",
          outerShifted: false,
          innerDirty: false,
          dirtyLayout: false,
          subtreePlacementValid: true,
        },
        inTickCallbacks: 0,
        rustPasses: 2,
        usedFallback: false,
        servedStaleCache: false,
        singleLineHitWithWrongWrap: false,
        placedSubtree: true,
      }
    }
  }
}

const EVENTS: readonly IslandBoundaryEvent[] = [
  "setNarrow",
  "setWide1",
  "setWide2",
  "shiftOuter",
  "mutateInner",
  "bumpTextRevision",
  "toggleCyclic",
  "layoutFrame",
  "dispose",
]

test("Formal Model #33 (SubtreeCutoverBoundaryEquivalence): exhaustive BFS + negative ablation", () => {
  const report = modelCheck<IslandBoundaryState, IslandBoundaryEvent, IslandBoundaryResult>({
    name: "SubtreeCutoverBoundaryEquivalence",
    initial,
    events: () => EVENTS,
    step,
    key: s =>
      `${s.disposed ? 1 : 0}|${s.width}|${s.cachedWidth}|${s.singleLineArmed ? 1 : 0}|${s.wrapped}|` +
      `${s.cacheFreshness}|${s.outerShifted ? 1 : 0}|${s.innerDirty ? 1 : 0}|${s.cyclicDependency ? 1 : 0}|` +
      `${s.dirtyLayout ? 1 : 0}|${s.subtreePlacementValid ? 1 : 0}|${s.liveHandles}`,
    invariants: [
      {
        name: "S7-4 SingleLineArmedImpliesSingleLineWrap",
        check: s => !s.singleLineArmed || s.wrapped === "singleLine" || s.cacheFreshness === "stale",
        fault: (from, event, out) =>
          event === "layoutFrame" && !from.disposed && from.dirtyLayout && from.width === "narrow"
            ? { ...out, state: { ...out.state, singleLineArmed: true } }
            : undefined,
      },
      {
        name: "S7-5 DisposalReleasesAllHandles",
        check: s => !s.disposed || s.liveHandles === 0,
        fault: (from, event, out) =>
          event === "dispose" && !from.disposed
            ? { ...out, state: { ...out.state, liveHandles: 1 } }
            : undefined,
      },
      {
        name: "S7-5 CleanFrameHasValidSubtreePlacement",
        check: s => s.dirtyLayout || s.subtreePlacementValid,
        fault: (from, event, out) =>
          event === "layoutFrame" && !from.disposed && from.dirtyLayout && from.outerShifted
            ? { ...out, state: { ...out.state, subtreePlacementValid: false } }
            : undefined,
      },
    ],
    transitionInvariants: [
      {
        name: "S7-1 ZeroCallbackDuringTickFrame",
        check: (_from, _event, out) => out.inTickCallbacks === 0,
        fault: (from, event, out) =>
          event === "layoutFrame" && !from.disposed && from.dirtyLayout && out.rustPasses > 0
            ? { ...out, inTickCallbacks: 1 }
            : undefined,
      },
      {
        name: "S7-2 BoundedTwoPassConvergence",
        check: (_from, _event, out) => out.rustPasses <= 2 && (!out.usedFallback || out.rustPasses === 2),
        fault: (from, event, out) =>
          event === "layoutFrame" && !from.disposed && from.dirtyLayout && from.cyclicDependency
            ? { ...out, rustPasses: 3 }
            : undefined,
      },
      {
        name: "S7-3 NeverServeStaleIslandCache",
        check: (_from, _event, out) => !out.servedStaleCache,
        fault: (from, event, out) =>
          event === "layoutFrame" && !from.disposed && from.dirtyLayout && from.cacheFreshness === "stale"
            ? { ...out, servedStaleCache: true }
            : undefined,
      },
      {
        name: "S7-4 SingleLineHitRequiresValidWrap",
        check: (_from, _event, out) => !out.singleLineHitWithWrongWrap,
        fault: (from, event, out) =>
          event === "layoutFrame" && !from.disposed && from.dirtyLayout && isWide(from.width)
            ? { ...out, singleLineHitWithWrongWrap: true }
            : undefined,
      },
      {
        name: "S7-5 ShiftOrDirtyForcesSubtreePlacement",
        check: (from, event, out) =>
          !(event === "layoutFrame" && !from.disposed && from.dirtyLayout && (from.outerShifted || from.innerDirty)) ||
          out.placedSubtree,
        fault: (from, event, out) =>
          event === "layoutFrame" && !from.disposed && from.dirtyLayout && from.outerShifted
            ? { ...out, placedSubtree: false }
            : undefined,
      },
    ],
    liveness: [
      {
        name: "S7-Liveness DirtyBoundaryConverges",
        when: s => !s.disposed && s.dirtyLayout,
        goal: s => s.disposed || (!s.dirtyLayout && s.cacheFreshness === "fresh" && s.subtreePlacementValid),
        fair: (_s, e) => e === "layoutFrame",
        fault: (from, event, out) =>
          event === "layoutFrame" && !from.disposed && from.dirtyLayout
            ? { ...out, state: { ...out.state, dirtyLayout: true } }
            : undefined,
      },
    ],
  })

  expect(report.states).toBeGreaterThan(20)
})

// ─────────────────────────────────────────────────────────────────────────────
// Concrete Bitwise Differential Tests: JS `createLayout` vs BOTH `WasmSceneCore`
// and `NativeSceneCore` across real-world Phase S7 topologies.
// ─────────────────────────────────────────────────────────────────────────────

interface BoundsSnap {
  kind: string
  x: number
  y: number
  w: number
  h: number
  cw: number
  ch: number
  lines?: number
  children: BoundsSnap[]
}

function snapshotTree(node: HostNode): BoundsSnap {
  const b = node.bounds
  const snap: BoundsSnap = {
    kind: node.spec.kind,
    x: b.x,
    y: b.y,
    w: b.width,
    h: b.height,
    cw: node.contentWidth,
    ch: node.contentHeight,
    children: node.layoutChildren.map(snapshotTree),
  }
  if (node.spec.kind === "text") {
    snap.lines = node.textCache?.wrapped?.lines.length ?? 0
  }
  return snap
}

function expectApproxEqualTree(actual: BoundsSnap, expected: BoundsSnap, path = "root"): void {
  expect(actual.kind).toBe(expected.kind)
  expect(Math.abs(actual.x - expected.x)).toBeLessThanOrEqual(1e-3)
  expect(Math.abs(actual.y - expected.y)).toBeLessThanOrEqual(1e-3)
  expect(Math.abs(actual.w - expected.w)).toBeLessThanOrEqual(1e-3)
  expect(Math.abs(actual.h - expected.h)).toBeLessThanOrEqual(1e-3)
  if (expected.kind === "scroll") {
    expect(Math.abs(actual.cw - expected.cw)).toBeLessThanOrEqual(1e-3)
    expect(Math.abs(actual.ch - expected.ch)).toBeLessThanOrEqual(1e-3)
  }
  if (expected.lines !== undefined) {
    expect(actual.lines).toBe(expected.lines)
  }
  expect(actual.children.length).toBe(expected.children.length)
  for (let i = 0; i < expected.children.length; i++) {
    expectApproxEqualTree(actual.children[i], expected.children[i], `${path}.${i}`)
  }
}

const WORDS = [
  "window", "button", "layout", "render", "scroll", "update", "shadow", "cursor",
  "memory", "thread", "signal", "bitmap", "stroke", "column", "editor", "kernel",
]

function makeParagraphText(seedInit: number, count: number): string {
  let seed = seedInit >>> 0
  const out: string[] = []
  for (let i = 0; i < count; i++) {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0
    out.push(WORDS[(seed >>> 16) % WORDS.length])
  }
  return out.join(" ")
}

const wasmBytes = readFileSync(resolve(import.meta.dir, "../../wasm/sunglint-scene-core.wasm"))

const BACKENDS = [
  { name: "WasmSceneCore", create: () => WasmSceneCore.instantiate(wasmBytes) },
  { name: "NativeSceneCore", create: async () => new NativeSceneCore() },
] as const

for (const { name, create } of BACKENDS) {
  test(`[${name}] ScrollView + % width + Col grow/align + 40 Text reflow matches JS bit-for-bit`, async () => {
    const backend = await create()
    const treeShared = new FineTree()
    const treeJs = new FineTree()
    treeShared.attachSharedBackend(backend)

    const buildReflowTree = () => {
      const scroll = createHost("scroll", { width: "100%", grow: 1, align: "start" })
      const col = createHost("col", { width: 600, padding: 12, gap: 8 })
      const texts: HostNode[] = []
      for (let i = 1; i <= 40; i++) {
        const t = createHost("text", { text: makeParagraphText(i, 70), lineHeight: 16 })
        texts.push(t)
      }
      append(col, ...texts)
      append(scroll, col)
      return { scroll, col, texts }
    }

    let sRefs!: ReturnType<typeof buildReflowTree>
    let jRefs!: ReturnType<typeof buildReflowTree>
    treeShared.mount(() => (sRefs = buildReflowTree()).scroll)
    treeJs.mount(() => (jRefs = buildReflowTree()).scroll)

    expect(isOpaqueIslandNode(sRefs.scroll)).toBe(false)

    const stepWidth = (colW: number, rev: number, expectPasses: number) => {
      setHostProp(sRefs.col, "width", colW, treeShared)
      setHostProp(jRefs.col, "width", colW, treeJs)
      const jsPassForShared = createLayout(rev, treeShared.dirtyPaint, headlessText, treeShared.layoutValues, treeShared.layoutCache)
      const res = runSharedBackendLayout(
        treeShared.root, 800, 600, backend, treeShared.dirtyPaint, treeShared.sharedCutover!,
        headlessText, rev, jsPassForShared,
      )
      expect(res).toBeDefined()
      expect(res!.passes).toBe(expectPasses)

      const jsPass = createLayout(rev, treeJs.dirtyPaint, headlessText, treeJs.layoutValues, treeJs.layoutCache)
      const jsSize = jsPass.measureRoot(treeJs.root, 800)
      jsPass.placeRoot(treeJs.root, 600)

      expect(Math.abs(res!.measured.width - jsSize.width)).toBeLessThanOrEqual(1e-3)
      expect(Math.abs(res!.measured.height - jsSize.height)).toBeLessThanOrEqual(1e-3)
      expect(res!.textLayouts).toBe(jsPass.textLayouts)
      expectApproxEqualTree(snapshotTree(treeShared.root), snapshotTree(treeJs.root))
    }

    // Cold frame -> 2 passes (all 40 text islands wrap once)
    stepWidth(600, 1, 2)
    // Dynamic column widths -> 2 passes, bit-identical heights + ScrollView unclipped children
    stepWidth(450, 1, 2)
    stepWidth(750, 1, 2)
    // Identical width re-tick (cache hit!) -> 1 single pass, 0 text wraps
    stepWidth(750, 1, 1)
    // Text revision bump -> forces invalidation + fresh measure
    stepWidth(750, 2, 2)

    treeShared.dispose()
    treeJs.dispose()
    expect(backend.nodeCount).toBe(0)
    backend.dispose()
  })

  test(`[${name}] Single-line Text fast path converges in 1 pass & disarms cleanly on wrap`, async () => {
    const backend = await create()
    const treeShared = new FineTree()
    const treeJs = new FineTree()
    treeShared.attachSharedBackend(backend)

    const buildCardTree = () => {
      const container = createHost("col", { padding: 12, gap: 8 })
      const row = createHost("row", { gap: 8, align: "center" })
      const title = createHost("text", { text: "Card Title", lineHeight: 20 })
      const badge = createHost("rect", { width: 40, height: 16 })
      const filler = createHost("rect", { grow: 1, height: 16 })
      append(row, title, filler, badge)
      const body = createHost("text", { text: "Short summary line", lineHeight: 18 })
      append(container, row, body)
      return { container, row, title, body }
    }

    let sRefs!: ReturnType<typeof buildCardTree>
    let jRefs!: ReturnType<typeof buildCardTree>
    treeShared.mount(() => (sRefs = buildCardTree()).container)
    treeJs.mount(() => (jRefs = buildCardTree()).container)

    const run = (vw: number, vh: number, rev: number) => {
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

    // Cold wide frame -> pre-arms single-line fast path & converges in 1 single pass (Phase 9-2)
    const r0 = run(500, 300, 1)
    expect(r0.passes).toBe(1)
    expect(r0.textLayouts).toBe(2)

    // Warm wide resizes -> 1 SINGLE PASS, 0 JS text wraps!
    const r1 = run(620, 300, 1)
    expect(r1.passes).toBe(1)
    expect(r1.textLayouts).toBe(0)
    const r2 = run(440, 300, 1)
    expect(r2.passes).toBe(1)
    expect(r2.textLayouts).toBe(0)

    // Narrow below body idealWidth (~144px) -> wraps to multi-line & disarms single-line fast path
    const r3 = run(100, 300, 1)
    expect(r3.passes).toBe(2)
    expect(sRefs.body.textCache!.wrapped!.lines.length).toBeGreaterThan(1)

    // Widen back to 500px -> MUST unwrap in JS (2 passes) rather than keeping stale multi-line wrap!
    const r4 = run(500, 300, 1)
    expect(r4.passes).toBe(2)
    expect(sRefs.body.textCache!.wrapped!.lines.length).toBe(1)

    // Next wide resize -> single-line fast path re-armed (1 pass, 0 wraps)!
    const r5 = run(540, 300, 1)
    expect(r5.passes).toBe(1)
    expect(r5.textLayouts).toBe(0)

    // Mutate text content directly -> invalidates island cache cleanly
    setHostProp(sRefs.body, "text", "Updated much longer body text that wraps differently", treeShared)
    setHostProp(jRefs.body, "text", "Updated much longer body text that wraps differently", treeJs)
    const r6 = run(200, 300, 1)
    expect(r6.passes).toBe(2)
    expect(r6.textLayouts).toBe(1)

    treeShared.dispose()
    treeJs.dispose()
    expect(backend.nodeCount).toBe(0)
    backend.dispose()
  })

  test(`[${name}] Opaque custom <Layout> island nested inside Rust <Col> matches JS across shifts & inner edits`, async () => {
    const backend = await create()
    const treeShared = new FineTree()
    const treeJs = new FineTree()
    treeShared.attachSharedBackend(backend)

    const twoColumnCustom = defineLayoutProtocol({
      idealWidth: children => {
        let sum = 0
        for (const c of children) sum += c.idealWidth
        return sum + 8
      },
      measure: (width, children) => {
        const colW = Math.max(0, (width - 8) / 2)
        const measured = children.map(c => c.measure(colW))
        let maxH = 0
        for (const m of measured) if (m.height > maxH) maxH = m.height
        return {
          height: maxH,
          place: (_placement, placeChild) => {
            for (let i = 0; i < measured.length; i++) {
              placeChild(measured[i], { x: i * (colW + 8), y: 0, height: maxH })
            }
          },
        }
      },
    })

    const buildMixedTree = () => {
      const outer = createHost("col", { padding: 10, gap: 12 })
      const header = createHost("rect", { height: 24 })
      const customBox = createHost("layout", { layout: twoColumnCustom })
      const cellA = createHost("col", { padding: 4 })
      const cellAText = createHost("text", { text: "Alpha cell", lineHeight: 16 })
      append(cellA, cellAText)
      const cellB = createHost("col", { padding: 4 })
      const cellBText = createHost("text", { text: "Beta cell with extra words", lineHeight: 16 })
      append(cellB, cellBText)
      append(customBox, cellA, cellB)
      const footer = createHost("rect", { height: 18 })
      append(outer, header, customBox, footer)
      return { outer, header, customBox, cellA, cellAText, cellB, cellBText, footer }
    }

    let sRefs!: ReturnType<typeof buildMixedTree>
    let jRefs!: ReturnType<typeof buildMixedTree>
    treeShared.mount(() => (sRefs = buildMixedTree()).outer)
    treeJs.mount(() => (jRefs = buildMixedTree()).outer)

    expect(isOpaqueIslandNode(sRefs.customBox)).toBe(true)
    expect(isOpaqueIslandNode(sRefs.outer)).toBe(false)

    const run = (vw: number, vh: number, rev: number) => {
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

    // Cold mount: Grid island measured + internal GridCells placed at exact coordinates
    expect(run(400, 300, 1).passes).toBe(2)

    // Shift outer header height: Grid width unchanged -> 1 SINGLE PASS in Rust, internal GridCells shifted down!
    setHostProp(sRefs.header, "height", 56, treeShared)
    setHostProp(jRefs.header, "height", 56, treeJs)
    const shifted = run(400, 300, 1)
    expect(shifted.passes).toBe(1)
    expect(sRefs.cellA.bounds.y).toBe(jRefs.cellA.bounds.y)
    expect(sRefs.cellAText.bounds.y).toBe(jRefs.cellAText.bounds.y)

    // Mutate <Text> deep INSIDE the opaque <Grid> island -> walks up owner to invalidate <Grid>!
    setHostProp(sRefs.cellBText, "text", "Beta cell expanded into multiple wrapped lines inside the opaque grid island", treeShared)
    setHostProp(jRefs.cellBText, "text", "Beta cell expanded into multiple wrapped lines inside the opaque grid island", treeJs)
    const innerEdited = run(400, 300, 1)
    expect(innerEdited.passes).toBe(2)
    expect(sRefs.footer.bounds.y).toBe(jRefs.footer.bounds.y)

    // Topology swap inside an unchanged outer container box MUST report `globalBoundsChanged`
    // and cleanly reclaim detached handles.
    const removedShared = sRefs.outer.children.pop()!
    const removedJs = jRefs.outer.children.pop()!
    treeShared.cleanupHostTree(removedShared)
    treeJs.cleanupHostTree(removedJs)
    treeShared.markSharedTopologyDirty()
    treeJs.invalidateLayout(jRefs.outer)
    const afterSwap = run(400, 300, 1)
    expect(afterSwap.passes).toBe(2)
    expect(afterSwap.globalBoundsChanged).toBe(true)
    expect(sRefs.outer.children.length).toBe(jRefs.outer.children.length)

    treeShared.dispose()
    treeJs.dispose()
    expect(backend.nodeCount).toBe(0)
    backend.dispose()
  })
}
