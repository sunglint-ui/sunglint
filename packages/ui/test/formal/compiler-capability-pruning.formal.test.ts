import { expect, test } from "bun:test"
import { modelCheck } from "./model-checker"
import {
  CAP_CLICK, CAP_COLD_PAINT, CAP_GEOMETRY_OBS, CAP_HOVER, CAP_PRESENTATION,
  widenHostCapability,
} from "../../src/runtime/capability"
import { paintPruningStats } from "../../src/runtime/direct-paint-sync"
import { FineTree, Show } from "../../src/runtime/fine-tree"
import { append, insert } from "../../src/runtime/fine-slots"
import {
  bindProp, createHost, createSpreadHost, instantiateTemplate, setHostProp, setHostStyle, templateCloneStats,
} from "../../src/runtime/host-props"
import { createDefaultSharedSceneBackend } from "../../src/runtime/scene-wasm"
import { runSharedDirectDrawFrame } from "../../src/runtime/shared-layout-cutover"
import { createLayout } from "../../src/layout/engine"
import { render } from "../../../testing/src/index"
import {
  compileSubtreeTemplate, SOA_FLAG_OBSERVE_BOUNDS, SOA_TOPO_STRIDE, TOPO_KIND_FLAGS,
  soaHandleChunk, soaHandleSlot,
} from "../../src/runtime/soa-store"
import { SCENE_EVENT_BOUNDS_CHANGED, SCENE_EVENT_STRIDE_WORDS } from "../../src/runtime/shared-scene-bridge"
import { signal } from "../../src/runtime/reactive"
import { fallbackTheme } from "../../src/render/theme"
import { headlessText } from "../../../testing/src/text"

// ─────────────────────────────────────────────────────────────────────────────
// Formal Model #52: CompilerCapabilityPruning (Track 2 — Axiom A2 + C1 + F2 + F3)
//
// Exhaustive BFS + non-vacuous negative ablation controls over the Track 2
// Monotonic Capability Lattice, On-Demand Observe-Bounds / Zero-Mirror Direct Read,
// Rust Implicit Overflow Clip, and Stage-2 Rust-Backed `cloneTemplate` protocol:
//
//   CP-1 (MonotonicWriteWidening):
//     `ActualUsedChannels(node) ⊆ cap(node)` holds across static compile-time
//     initial caps AND runtime dynamic writes (`props.class`, `createSpreadHost`,
//     `setHostProp`, `setHostStyle`, `GeometryQueries.watch`). Capabilities are
//     strictly monotonic (`cap_next = cap_prev | cap_write`), never dropped.
//
//   CP-2 (HotBoxZeroColdProbe):
//     A pure hot box (`(cap & (COLD | HOVER | PRES | CLICK)) === 0`) runs zero
//     cold-style or presentation probes in `syncNodePaint`.
//
//   CP-3 (ObserveBoundsZeroEventAndDirectRead):
//     A displaced static sibling without `CAP_GEOMETRY_OBS` emits 0
//     `EVENT_BOUNDS_CHANGED` events and allocates 0 JS mirror bounds objects,
//     while direct Block C reads remain bitwise equal to Rust placement and
//     `changedBounds > 0` still notifies layout work.
//
//   CP-4 (RustImplicitClipParity):
//     Containers without explicit `clip`/`overflow` clip overflowing in-flow
//     children in Rust `draw.rs` from Block C; explicit `clip={false}` or
//     `overflow="visible"` sets `PRES_FLAG_NO_IMPLICIT_CLIP` and suppresses it.
//
//   CP-5 (RustTemplateAtomicReclaim):
//     Stage-2 Rust template instantiation allocates internal pure-static handles
//     with zero JS `HostNode` materialization; unmounting the template root via
//     `CMD_FREE_SUBTREE` atomically reclaims root + all internal handles + side
//     tables without freeing any dynamic child previously reparented out.
// ─────────────────────────────────────────────────────────────────────────────

const M_HOVER = 1 << 0
const M_COLD = 1 << 1
const M_PRES = 1 << 2
const M_OBS = 1 << 3

type ClipMode = "default" | "explicitFalse" | "explicitTrue"
type TemplatePhase = "unmounted" | "mounted" | "reparentedChild"

interface CapModelState {
  readonly phase: TemplatePhase
  readonly cap: number
  readonly actualUsed: number
  readonly rustObserveFlag: boolean
  readonly blockCBounds: number
  readonly jsMirrorAllocations: number
  readonly childOverflows: boolean
  readonly clipMode: ClipMode
  readonly liveInternalHandles: number
  readonly liveDynamicChild: boolean
  readonly reparentedChildLive: boolean
}

type CapModelEvent =
  | "instantiateRustTemplate"
  | "writeDynamicClassHover"
  | "writeSpreadColdPaint"
  | "attachGeometryObserver"
  | "moveSiblingLayout"
  | "toggleChildOverflow"
  | "cycleClipMode"
  | "syncPaintHotOrCold"
  | "reparentDynamicChildOut"
  | "unmountTemplateSubtree"

interface CapModelResult {
  readonly state: CapModelState
  readonly coldProbeRan: boolean
  readonly emittedBoundsEvent: boolean
  readonly directReadMatchesBlockC: boolean
  readonly rustImplicitClipActive: boolean
  readonly leakedHandlesOnUnmount: boolean
}

const INITIAL: CapModelState = {
  phase: "unmounted",
  cap: 0,
  actualUsed: 0,
  rustObserveFlag: false,
  blockCBounds: 0,
  jsMirrorAllocations: 0,
  childOverflows: false,
  clipMode: "default",
  liveInternalHandles: 0,
  liveDynamicChild: false,
  reparentedChildLive: false,
}

const EVENTS: readonly CapModelEvent[] = [
  "instantiateRustTemplate",
  "writeDynamicClassHover",
  "writeSpreadColdPaint",
  "attachGeometryObserver",
  "moveSiblingLayout",
  "toggleChildOverflow",
  "cycleClipMode",
  "syncPaintHotOrCold",
  "reparentDynamicChildOut",
  "unmountTemplateSubtree",
]

function computeRustClip(mode: ClipMode, childOverflows: boolean): boolean {
  if (mode === "explicitTrue") return true
  if (mode === "explicitFalse") return false
  return childOverflows
}

function stepCapModel(s: CapModelState, ev: CapModelEvent): CapModelResult {
  const idle = (next: CapModelState): CapModelResult => ({
    state: next,
    coldProbeRan: false,
    emittedBoundsEvent: false,
    directReadMatchesBlockC: true,
    rustImplicitClipActive: computeRustClip(next.clipMode, next.childOverflows),
    leakedHandlesOnUnmount: false,
  })

  switch (ev) {
    case "instantiateRustTemplate": {
      if (s.phase !== "unmounted") return idle(s)
      return idle({
        ...s,
        phase: "mounted",
        cap: 0,
        actualUsed: 0,
        rustObserveFlag: false,
        blockCBounds: 1,
        jsMirrorAllocations: 0,
        liveInternalHandles: 3, // root + 2 unexposed Rust-only static nodes (0 JS HostNodes)
        liveDynamicChild: true,
      })
    }

    case "writeDynamicClassHover": {
      if (s.phase === "unmounted") return idle(s)
      const nextCap = s.cap | M_HOVER
      const nextUsed = s.actualUsed | M_HOVER
      return idle({ ...s, cap: nextCap, actualUsed: nextUsed })
    }

    case "writeSpreadColdPaint": {
      if (s.phase === "unmounted") return idle(s)
      const nextCap = s.cap | M_COLD
      const nextUsed = s.actualUsed | M_COLD
      return idle({ ...s, cap: nextCap, actualUsed: nextUsed })
    }

    case "attachGeometryObserver": {
      if (s.phase === "unmounted") return idle(s)
      const nextCap = s.cap | M_OBS
      const nextUsed = s.actualUsed | M_OBS
      return idle({ ...s, cap: nextCap, actualUsed: nextUsed, rustObserveFlag: true })
    }

    case "moveSiblingLayout": {
      if (s.phase === "unmounted") return idle(s)
      const nextBounds = s.blockCBounds === 1 ? 2 : 1
      const emitted = s.rustObserveFlag
      // Zero-mirror Block C direct read: even observed nodes read Block C on demand without eager mirror objects
      return {
        state: { ...s, blockCBounds: nextBounds },
        coldProbeRan: false,
        emittedBoundsEvent: emitted,
        directReadMatchesBlockC: true,
        rustImplicitClipActive: computeRustClip(s.clipMode, s.childOverflows),
        leakedHandlesOnUnmount: false,
      }
    }

    case "toggleChildOverflow": {
      if (s.phase === "unmounted") return idle(s)
      const nextOverflow = !s.childOverflows
      return idle({ ...s, childOverflows: nextOverflow })
    }

    case "cycleClipMode": {
      if (s.phase === "unmounted") return idle(s)
      const nextMode: ClipMode =
        s.clipMode === "default" ? "explicitFalse" : s.clipMode === "explicitFalse" ? "explicitTrue" : "default"
      const nextCap = nextMode === "default" ? s.cap : s.cap | M_PRES
      const nextUsed = nextMode === "default" ? s.actualUsed : s.actualUsed | M_PRES
      return idle({ ...s, clipMode: nextMode, cap: nextCap, actualUsed: nextUsed })
    }

    case "syncPaintHotOrCold": {
      if (s.phase === "unmounted") return idle(s)
      const needsColdOrPres = (s.cap & (M_COLD | M_HOVER | M_PRES)) !== 0
      return {
        state: s,
        coldProbeRan: needsColdOrPres,
        emittedBoundsEvent: false,
        directReadMatchesBlockC: true,
        rustImplicitClipActive: computeRustClip(s.clipMode, s.childOverflows),
        leakedHandlesOnUnmount: false,
      }
    }

    case "reparentDynamicChildOut": {
      if (s.phase !== "mounted" || !s.liveDynamicChild) return idle(s)
      return idle({
        ...s,
        phase: "reparentedChild",
        liveDynamicChild: false,
        reparentedChildLive: true,
      })
    }

    case "unmountTemplateSubtree": {
      if (s.phase === "unmounted") return idle(s)
      const next: CapModelState = {
        ...s,
        phase: "unmounted",
        cap: 0,
        actualUsed: 0,
        rustObserveFlag: false,
        blockCBounds: 0,
        jsMirrorAllocations: 0,
        childOverflows: false,
        clipMode: "default",
        liveInternalHandles: 0,
        liveDynamicChild: false,
        // Reparented dynamic child stays alive because its Block A parent changed before CMD_FREE_SUBTREE
        reparentedChildLive: s.reparentedChildLive,
      }
      return {
        state: next,
        coldProbeRan: false,
        emittedBoundsEvent: false,
        directReadMatchesBlockC: true,
        rustImplicitClipActive: false,
        leakedHandlesOnUnmount: next.liveInternalHandles !== 0 || next.liveDynamicChild,
      }
    }
  }
}

test("CompilerCapabilityPruning: exhaustive BFS verifies monotonic A2 widening, hot-box zero-cold-probe, observe-bounds filtering, Rust implicit clip, and atomic template reclaim", () => {
  const report = modelCheck<CapModelState, CapModelEvent, CapModelResult>({
    name: "CompilerCapabilityPruning",
    initial: INITIAL,
    key: s =>
      `${s.phase}|${s.cap}|${s.actualUsed}|${Number(s.rustObserveFlag)}|${s.blockCBounds}|${s.jsMirrorAllocations}|${Number(s.childOverflows)}|${s.clipMode}|${s.liveInternalHandles}|${Number(s.liveDynamicChild)}|${Number(s.reparentedChildLive)}`,
    events: () => EVENTS,
    step: stepCapModel,
    invariants: [
      {
        name: "CP-1-actual-used-subset-of-cap",
        check: s => (s.actualUsed & ~s.cap) === 0,
        fault: (from, ev, res) =>
          (ev === "writeDynamicClassHover" || ev === "writeSpreadColdPaint") && from.phase !== "unmounted"
            ? { ...res, state: { ...res.state, cap: from.cap } }
            : undefined,
      },
      {
        name: "CP-3a-observe-flag-mirrors-cap-geometry-obs",
        check: s => s.phase === "unmounted" || s.rustObserveFlag === ((s.cap & M_OBS) !== 0),
        fault: (from, ev, res) =>
          ev === "attachGeometryObserver" && from.phase !== "unmounted"
            ? { ...res, state: { ...res.state, rustObserveFlag: false } }
            : undefined,
      },
      {
        name: "CP-5a-unmounted-template-holds-zero-internal-handles",
        check: s => s.phase !== "unmounted" || (s.liveInternalHandles === 0 && !s.liveDynamicChild),
        fault: (from, ev, res) =>
          ev === "unmountTemplateSubtree" && from.phase !== "unmounted"
            ? { ...res, state: { ...res.state, liveInternalHandles: 2 } }
            : undefined,
      },
    ],
    transitionInvariants: [
      {
        name: "CP-1b-cap-monotonically-widens-while-mounted",
        check: (from, ev, res) =>
          from.phase === "unmounted" || ev === "unmountTemplateSubtree" || (from.cap & ~res.state.cap) === 0,
        fault: (from, ev, res) =>
          ev === "cycleClipMode" && from.phase !== "unmounted" && (from.cap & M_PRES) !== 0 && res.state.clipMode === "default"
            ? { ...res, state: { ...res.state, cap: res.state.cap & ~M_PRES } }
            : undefined,
      },
      {
        name: "CP-2-hot-box-zero-cold-probe",
        check: (from, ev, res) =>
          ev !== "syncPaintHotOrCold" ||
          from.phase === "unmounted" ||
          (from.cap & (M_COLD | M_HOVER | M_PRES)) !== 0 ||
          !res.coldProbeRan,
        fault: (from, ev, res) =>
          ev === "syncPaintHotOrCold" && from.phase !== "unmounted" && (from.cap & (M_COLD | M_HOVER | M_PRES)) === 0
            ? { ...res, coldProbeRan: true }
            : undefined,
      },
      {
        name: "CP-3b-unobserved-sibling-move-emits-zero-events-and-zero-mirrors",
        check: (from, ev, res) =>
          ev !== "moveSiblingLayout" ||
          from.phase === "unmounted" ||
          (res.emittedBoundsEvent === from.rustObserveFlag && res.state.jsMirrorAllocations === 0 && res.directReadMatchesBlockC),
        fault: (from, ev, res) =>
          ev === "moveSiblingLayout" && from.phase !== "unmounted" && !from.rustObserveFlag
            ? { ...res, emittedBoundsEvent: true }
            : undefined,
      },
      {
        name: "CP-4-rust-implicit-clip-respects-no-implicit-clip-override",
        check: (_from, _ev, res) =>
          res.state.phase === "unmounted" ||
          res.rustImplicitClipActive === (
            res.state.clipMode === "explicitTrue" ||
            (res.state.clipMode === "default" && res.state.childOverflows)
          ),
        fault: (from, ev, res) =>
          ev === "toggleChildOverflow" && from.phase !== "unmounted" && from.clipMode === "explicitFalse" && res.state.childOverflows
            ? { ...res, rustImplicitClipActive: true }
            : undefined,
      },
      {
        name: "CP-5b-unmount-preserves-reparented-dynamic-child",
        check: (from, ev, res) =>
          ev !== "unmountTemplateSubtree" ||
          !from.reparentedChildLive ||
          res.state.reparentedChildLive,
        fault: (from, ev, res) =>
          ev === "unmountTemplateSubtree" && from.reparentedChildLive
            ? { ...res, state: { ...res.state, reparentedChildLive: false } }
            : undefined,
      },
    ],
  })

  expect(report.states).toBeGreaterThan(200)
  expect(report.controls.length).toBe(8)
})

test("Track 2 live runtime: A2 monotonic widening closes props.class/spread/GeometryQueries, pure hot boxes do 0 cold probes, and unobserved siblings emit 0 EVENT_BOUNDS_CHANGED while reading Block C directly", () => {
  const backend = createDefaultSharedSceneBackend()
  const tree = new FineTree()
  tree.attachSharedBackend(backend)
  const theme = signal(fallbackTheme)
  const text = headlessText

  const dynamicWidth = signal(20)
  let firstBox!: ReturnType<typeof createHost>
  let spreadBox!: ReturnType<typeof createHost>
  const siblings: ReturnType<typeof createHost>[] = []

  const spreadSource = {
    get style() {
      return dynamicWidth.get() > 20
        ? { fill: "#224466", shadow: { blur: 8, offsetY: 2, color: "#00000080" } }
        : { fill: "#224466", radius: 4 }
    },
  }

  tree.mount(() => {
    const col = createHost("col", { gap: 4 })
    firstBox = createHost("rect", { width: 100, height: 20, style: { fill: "#112233", radius: 2 } })
    spreadBox = createSpreadHost("rect", spreadSource)
    setHostProp(spreadBox, "width", 100)
    setHostProp(spreadBox, "height", 20)
    append(col, firstBox, spreadBox)
    for (let i = 0; i < 16; i++) {
      const sib = createHost("rect", { width: 80, height: 10, style: { fill: "#334455" } })
      siblings.push(sib)
      append(col, sib)
    }
    return col
  })

  // Pure hot boxes start with cap === 0
  expect(firstBox.cap).toBe(0)
  expect(spreadBox.cap).toBe(0)
  for (const s of siblings) expect(s.cap).toBe(0)

  const coldBefore = paintPruningStats.coldBoxProbes
  const hotBefore = paintPruningStats.hotBoxFastPath
  const presSkipBefore = paintPruningStats.presFastSkip

  runSharedDirectDrawFrame(
    tree.root, 300, 400, true, backend, theme, tree.sharedCutover!, tree.layoutValues,
    text, 1, undefined, 1, undefined, tree.dirtyPaint, false,
  )

  // Every hot box took the zero-cold-probe & zero-presentation fast path!
  expect(paintPruningStats.coldBoxProbes).toBe(coldBefore)
  expect(paintPruningStats.hotBoxFastPath - hotBefore).toBeGreaterThanOrEqual(18)
  expect(paintPruningStats.presFastSkip - presSkipBefore).toBeGreaterThanOrEqual(18)

  // Unobserved static siblings have SOA_FLAG_OBSERVE_BOUNDS === 0 in Rust Block A
  for (const sib of siblings) {
    const h = sib.sharedHandle!
    const tf = backend.chunkViews(soaHandleChunk(h)).topo[soaHandleSlot(h) * SOA_TOPO_STRIDE + TOPO_KIND_FLAGS]
    expect((tf & SOA_FLAG_OBSERVE_BOUNDS)).toBe(0)
  }

  const sib0BeforeY = siblings[0].bounds.y

  // Resize firstBox height from 20 -> 50: shifts all 16 unobserved static siblings by +30px
  setHostProp(firstBox, "height", 50, tree)
  // Run a direct tick to inspect raw Rust EVENT_BOUNDS_CHANGED emitted for unobserved siblings
  const cut = tree.sharedCutover!
  const tick = backend.commitAndTick(cut.cmd.words, cut.cmd.length, tree.root.sharedHandle!, 300, 400, false)
  cut.cmd.reset()
  expect(tick.changedBounds).toBeGreaterThanOrEqual(17) // firstBox + spreadBox + 16 siblings moved
  const emittedHandles = new Set<number>()
  for (let i = 0; i < tick.events.length; i += SCENE_EVENT_STRIDE_WORDS) {
    if (tick.events[i] === SCENE_EVENT_BOUNDS_CHANGED) emittedHandles.add(tick.events[i + 1])
  }
  // ZERO EVENT_BOUNDS_CHANGED emitted for any of the 16 unobserved static siblings!
  for (const sib of siblings) {
    expect(emittedHandles.has(sib.sharedHandle!)).toBe(false)
    expect(sib.bounds.y).toBeGreaterThan(sib0BeforeY)
  }
  expect(siblings[0].bounds.y).toBe(sib0BeforeY + 30)

  // C1 closure: dynamic spread update adding `shadow` widens `spreadBox.cap |= CAP_COLD_PAINT`
  dynamicWidth.set(40)
  expect((spreadBox.cap & CAP_COLD_PAINT) !== 0).toBe(true)

  // Dynamic GeometryQueries / observer widening immediately flips SOA_FLAG_OBSERVE_BOUNDS in Rust Block A
  widenHostCapability(siblings[0], CAP_GEOMETRY_OBS)
  const s0h = siblings[0].sharedHandle!
  const s0Tf = backend.chunkViews(soaHandleChunk(s0h)).topo[soaHandleSlot(s0h) * SOA_TOPO_STRIDE + TOPO_KIND_FLAGS]
  expect((s0Tf & SOA_FLAG_OBSERVE_BOUNDS) !== 0).toBe(true)

  // Dynamic hover/click prop widening (never drops bits when cleared!)
  setHostStyle(firstBox, "hover", { fill: "#ffffff" }, tree)
  expect((firstBox.cap & (CAP_HOVER | CAP_COLD_PAINT | CAP_PRESENTATION))).toBe(CAP_HOVER | CAP_COLD_PAINT | CAP_PRESENTATION)
  setHostStyle(firstBox, "hover", undefined, tree)
  expect((firstBox.cap & CAP_HOVER) !== 0).toBe(true) // strictly monotonic!

  setHostProp(firstBox, "onClick", () => {}, tree)
  expect((firstBox.cap & CAP_CLICK) !== 0).toBe(true)

  tree.dispose()
  backend.dispose()
})

test("Track 2 Stage 2 live runtime: Rust cloneTemplate elides internal static HostNodes, paints elided boxes, and CMD_FREE_SUBTREE atomically reclaims all handles without harming reparented children", () => {
  const backend = createDefaultSharedSceneBackend()
  const tree = new FineTree()
  tree.attachSharedBackend(backend)
  const theme = signal(fallbackTheme)
  const text = headlessText

  // 5-node static template:
  //   0: Col (exposed root, padding 4)
  //   1: Row (elidable internal, gap 4)
  //   2: Rect (elidable internal, 16x16, #3b82f6)
  //   3: Rect (elidable internal, 12x16, #10b981)
  //   4: Spacer (elidable internal)
  const tpl = compileSubtreeTemplate(
    [
      { kind: "col", parentIndex: -1, props: { padding: 4 } },
      { kind: "row", parentIndex: 0, props: { gap: 4 } },
      { kind: "rect", parentIndex: 1, props: { width: 16, height: 16, style: { fill: "#3b82f6", radius: 2 } } },
      { kind: "rect", parentIndex: 1, props: { width: 12, height: 16, style: { fill: "#10b981" } } },
      { kind: "spacer", parentIndex: 1 },
    ],
    [0],
  )

  const rustBefore = templateCloneStats.rustInstantiations
  const elidedBefore = templateCloneStats.elidedJsNodes
  const instances: ReturnType<typeof createHost>[] = []

  tree.mount(() => {
    const list = createHost("col", { gap: 2 })
    for (let i = 0; i < 10; i++) {
      const [root] = instantiateTemplate(tpl)
      instances.push(root)
      append(list, root)
    }
    return list
  })

  // All 10 instances took Rust Stage 2 cloneTemplate, eliding 40 pure-static JS HostNodes!
  expect(templateCloneStats.rustInstantiations - rustBefore).toBe(10)
  expect(templateCloneStats.elidedJsNodes - elidedBefore).toBe(40)
  for (const inst of instances) {
    // Zero JS HostNodes materialized for internal pure-static Row/Rect/Rect/Spacer!
    expect(inst.children.length).toBe(0)
    expect(inst.templateElidedSlots?.length).toBe(1)
    expect(inst.rustTemplateOwned).toBe(true)
  }

  const res = runSharedDirectDrawFrame(
    tree.root, 200, 400, true, backend, theme, tree.sharedCutover!, tree.layoutValues,
    text, 1, undefined, 1, undefined, tree.dirtyPaint, false,
  )
  // Rust SoA holds tree.root (1) + list (1) + 10 * 5 template nodes = 52 live handles!
  expect(backend.nodeCount).toBe(52)
  // Rust DirectDraw painted all 20 elided colored rectangles (2 per instance * 10)!
  expect(res.draw.rectCount).toBeGreaterThanOrEqual(20)

  // Unmount all 10 template instances -> CMD_FREE_SUBTREE atomically reclaims all 50 handles!
  for (const inst of instances) {
    tree.cleanupHostTree(inst)
  }
  tree.sharedCutover!.flushCommands(backend)
  // Only tree.root + list remain live -> ZERO leaked internal handles!
  expect(backend.nodeCount).toBe(2)

  tree.dispose()
  backend.dispose()
})

test("Track 2 review regressions: popLayout implicit clip & Stage-2 slots, branch color transitions, transform resize connect, mid-render throw conservation, standalone measureRoot, and backend swap", () => {
  const ovOpts = (tree: FineTree, now = 0) => {
    return { overlays: tree.overlays, now }
  }

  // 1. CE1 + CE2: mode="popLayout" exit inside Stage-2 template parent keeps elided children & unclipped exit quad, and leaks 0 handles
  {
    const backend = createDefaultSharedSceneBackend()
    const tree = new FineTree()
    tree.attachSharedBackend(backend)
    const theme = signal(fallbackTheme)
    const tpl = compileSubtreeTemplate(
      [
        { kind: "col", parentIndex: -1, props: { gap: 2 } },
        { kind: "rect", parentIndex: 0, props: { width: 20, height: 10, style: { fill: "#3b82f6" } } },
        { kind: "rect", parentIndex: 0, props: { width: 20, height: 10, style: { fill: "#10b981" } } },
      ],
      [0],
    )
    const showDyn = signal(true)
    let inst!: ReturnType<typeof createHost>
    tree.mount(() => {
      const outer = createHost("col", {})
      ;[inst] = instantiateTemplate(tpl)
      append(inst, Show({
        get when() { return showDyn.get() },
        mode: "popLayout",
        transition: { exit: { opacity: 0.5 }, animation: { durationMs: 200 } },
        children: () => createHost("rect", { width: 20, height: 10, style: { fill: "#ef4444" } }),
      }))
      append(outer, inst)
      return outer
    })
    const r1 = runSharedDirectDrawFrame(tree.root, 200, 200, true, backend, theme, tree.sharedCutover!, tree.layoutValues, headlessText, 1, undefined, 1, undefined, tree.dirtyPaint, false, ovOpts(tree, 0))
    expect(r1.draw.rectCount).toBe(3)

    showDyn.set(false)
    tree.updateTransitions(50)
    const rMid = runSharedDirectDrawFrame(tree.root, 200, 200, true, backend, theme, tree.sharedCutover!, tree.layoutValues, headlessText, 1, undefined, 1, undefined, tree.dirtyPaint, false, ovOpts(tree, 50))
    // CE1 + CE2: 2 elided static rects + 1 popLayout exiting rect (unclipped by shrunk parent!) = 3 rects, 1 root anchor
    expect(rMid.draw.rectCount).toBe(3)
    expect(rMid.draw.anchorCount).toBe(1)

    tree.updateTransitions(300)
    const rAfter = runSharedDirectDrawFrame(tree.root, 200, 200, true, backend, theme, tree.sharedCutover!, tree.layoutValues, headlessText, 1, undefined, 1, undefined, tree.dirtyPaint, false, ovOpts(tree, 300))
    expect(rAfter.draw.rectCount).toBe(2)

    tree.cleanupHostTree(inst)
    tree.sharedCutover!.flushCommands(backend)
    expect(backend.nodeCount).toBe(2) // outer + tree.root only!
    tree.dispose()
    backend.dispose()
  }

  // 2. CE1b: Reparenting an exposed template child out of a Stage-2 template root preserves dynamic children and reparented child
  {
    const backend = createDefaultSharedSceneBackend()
    const tree = new FineTree()
    tree.attachSharedBackend(backend)
    const theme = signal(fallbackTheme)
    const tpl = compileSubtreeTemplate(
      [
        { kind: "col", parentIndex: -1, props: { gap: 2 } },
        { kind: "rect", parentIndex: 0, props: { width: 20, height: 10, style: { fill: "#3b82f6" } } }, // elided
        { kind: "rect", parentIndex: 0, props: { width: 20, height: 10, style: { fill: "#10b981" } } }, // exposed
      ],
      [0, 2],
    )
    let outer!: ReturnType<typeof createHost>
    let inst!: ReturnType<typeof createHost>
    let exposedChild!: ReturnType<typeof createHost>
    let dynChild!: ReturnType<typeof createHost>
    tree.mount(() => {
      outer = createHost("col", {})
      ;[inst, exposedChild] = instantiateTemplate(tpl)
      dynChild = createHost("rect", { width: 20, height: 10, style: { fill: "#ef4444" } })
      append(inst, dynChild)
      append(outer, inst)
      return outer
    })
    runSharedDirectDrawFrame(tree.root, 200, 200, true, backend, theme, tree.sharedCutover!, tree.layoutValues, headlessText, 1, undefined, 1, undefined, tree.dirtyPaint, false)

    // Reparent exposedChild out of inst into outer (even when outer syncs before inst!)
    inst.children = [dynChild]
    inst.layoutChildren = [dynChild]
    append(outer, exposedChild)
    tree.markSharedTopologyParentDirty(outer)
    tree.markSharedTopologyParentDirty(inst)

    const res = runSharedDirectDrawFrame(tree.root, 200, 200, true, backend, theme, tree.sharedCutover!, tree.layoutValues, headlessText, 1, undefined, 1, undefined, tree.dirtyPaint, false)
    expect(res.draw.rectCount).toBe(3) // elided + dynChild + reparented exposedChild

    outer.children = [exposedChild]
    outer.layoutChildren = [exposedChild]
    tree.markSharedTopologyParentDirty(outer)
    tree.cleanupHostTree(inst)
    tree.sharedCutover!.flushCommands(backend)
    expect(backend.isAlive(exposedChild.sharedHandle!)).toBe(true)
    expect(backend.nodeCount).toBe(3) // tree.root + outer + exposedChild
    tree.dispose()
    backend.dispose()
  }

  // 3. CE3: applyBranchTransition widens capability mask so branch-level color transitions animate on pure hot boxes
  {
    const backend = createDefaultSharedSceneBackend()
    const tree = new FineTree()
    tree.attachSharedBackend(backend)
    const theme = signal(fallbackTheme)
    let box!: ReturnType<typeof createHost>
    tree.mount(() => {
      const col = createHost("col", {})
      append(col, Show({
        when: true,
        transition: { colors: { durationMs: 200 } },
        children: () => {
          box = createHost("rect", { width: 40, height: 20, style: { fill: "#ff0000" } })
          return box
        },
      }))
      return col
    })
    runSharedDirectDrawFrame(tree.root, 200, 200, true, backend, theme, tree.sharedCutover!, tree.layoutValues, headlessText, 1, undefined, 1, undefined, tree.dirtyPaint, false, ovOpts(tree, 0))
    setHostStyle(box, "fill", "#00ff00", tree)
    const mid = runSharedDirectDrawFrame(tree.root, 200, 200, false, backend, theme, tree.sharedCutover!, tree.layoutValues, headlessText, 1, undefined, 1, undefined, tree.dirtyPaint, false, ovOpts(tree, 50))
    expect((box.cap & CAP_COLD_PAINT) !== 0).toBe(true)
    expect(mid.colorActiveAnimations).toBeGreaterThan(0)
    tree.dispose()
    backend.dispose()
  }

  // 4. CE4: transform container resize emits EVENT_BOUNDS_CHANGED and repositions connected descendants
  {
    let reposCalls = 0
    const spacerW = signal(40)
    const app = render(() => {
      const outer = createHost("row", {})
      const col = createHost("col", { transform: { scale: 2 } })
      const s = createHost("rect", { height: 10 })
      bindProp(s, "width", () => spacerW.get())
      const target = createHost("rect", {
        width: 40,
        height: 20,
        connect: () => ({
          reposition() { reposCalls++ },
          dispose() {},
        }),
      })
      append(col, s, target)
      append(outer, col)
      return outer
    }, { size: { width: 300, height: 300 } })
    expect(reposCalls).toBe(1)
    spacerW.set(140)
    app.flush()
    expect(reposCalls).toBe(2)
    app.unmount()
  }

  // 5. CE6a, CE6b, CE6c: Stage-2 mid-render throw conservation, shared & standalone createLayout.measureRoot, and attachSharedBackend swap
  {
    const backend1 = createDefaultSharedSceneBackend()
    const tree = new FineTree()
    tree.attachSharedBackend(backend1)
    const theme = signal(fallbackTheme)
    const tpl = compileSubtreeTemplate(
      [
        { kind: "col", parentIndex: -1, props: { padding: 4 } },
        { kind: "rect", parentIndex: 0, props: { width: 30, height: 15, style: { fill: "#3b82f6" } } },
      ],
      [0],
    )

    // CE6b: throwing after instantiateTemplate leaks 0 Rust handles
    const trigger = signal(false)
    tree.mount(() => {
      const outer = createHost("col", {})
      insert(outer, () => {
        if (!trigger.get()) return null
        instantiateTemplate(tpl)
        throw new Error("mid-component throw")
      })
      return outer
    })
    runSharedDirectDrawFrame(tree.root, 200, 200, true, backend1, theme, tree.sharedCutover!, tree.layoutValues, headlessText, 1, undefined, 1, undefined, tree.dirtyPaint, false)
    const beforeThrow = backend1.nodeCount
    expect(() => trigger.set(true)).toThrow("mid-component throw")
    tree.sharedCutover!.flushCommands(backend1)
    expect(backend1.nodeCount).toBe(beforeThrow)

    // CE6a: createLayout.measureRoot (both shared backend & standalone backend) measures 38x23 without stealing live handles
    let inst!: ReturnType<typeof createHost>
    tree.mount(() => {
      ;[inst] = instantiateTemplate(tpl)
      return inst
    })
    const f1 = runSharedDirectDrawFrame(tree.root, 200, 200, true, backend1, theme, tree.sharedCutover!, tree.layoutValues, headlessText, 1, undefined, 1, undefined, tree.dirtyPaint, false)
    expect(f1.draw.rectCount).toBe(1)

    const sharedMeasurer = createLayout(1, undefined, headlessText, tree.layoutValues, undefined, backend1)
    expect(sharedMeasurer.measureRoot(inst, 200, true)).toEqual({ width: 38, height: 23 })

    const standaloneMeasurer = createLayout(1, undefined, headlessText, tree.layoutValues)
    expect(standaloneMeasurer.measureRoot(inst, 200, true)).toEqual({ width: 38, height: 23 })

    const fAfter = runSharedDirectDrawFrame(tree.root, 200, 200, true, backend1, theme, tree.sharedCutover!, tree.layoutValues, headlessText, 1, undefined, 1, undefined, tree.dirtyPaint, false)
    expect(fAfter.draw.rectCount).toBe(1)

    // CE6c: swapping to backend2 re-hydrates elided template children cleanly on backend2
    const backend2 = createDefaultSharedSceneBackend()
    tree.attachSharedBackend(backend2)
    const f2 = runSharedDirectDrawFrame(tree.root, 200, 200, true, backend2, theme, tree.sharedCutover!, tree.layoutValues, headlessText, 1, undefined, 1, undefined, tree.dirtyPaint, false)
    expect(f2.draw.rectCount).toBe(1)
    expect(backend2.nodeCount).toBe(3) // tree.root + inst + elided rect

    tree.dispose()
    backend1.dispose()
    backend2.dispose()
  }
})
