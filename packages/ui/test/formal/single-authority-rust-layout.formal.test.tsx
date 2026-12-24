import { expect, test } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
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
import { WasmSceneCore } from "../../src/runtime/scene-wasm"
import {
  Col, Layout, LazyList, Rect, Row, Text, createSignal, defineLayoutProtocol,
} from "../../src"
import { createScene } from "../../src/runtime/scene"
import { HeadlessInput } from "../../../testing/src/input"
import { headlessResources } from "../../../testing/src/resources"
import { headlessText } from "../../../testing/src/text"
import { manualFrames, mountScene, noop } from "../harness"
import { NativeSceneCore } from "../../../native/src/platform/scene-core"

// ─────────────────────────────────────────────────────────────────────────────
// Formal Model #37: SingleAuthorityRustLayoutAndIslandReentry (Phase S8-3 + S8-4)
// Exhaustive BFS + negative ablation controls over single-authority Rust/WASM
// layout (zero JS container/overlay fallback) and reentrant detached
// `layout_subtree` island execution:
//
// Invariants verified:
// S8-3.1 (SingleAuthorityNoFallback):
//   Every active scene & overlay layout runs exclusively in Rust/WASM; legacy
//   JS container fallback count remains strictly 0.
// S8-3.2 (DetachedSubtreeIsolation):
//   Detached `layout_subtree` calls inside opaque islands (depth 1..2) never
//   clear/corrupt outer dirty channels or clobber active scratch/event rings.
// S8-3.3 (IslandMutationUpwardInvalidation):
//   Mutating a descendant inside an opaque island marks the enclosing island
//   dirty and converges to exact parity on the next tick.
// S8-3.4 (SubtreeHandleLifecycleConservation):
//   Unmounting islands/subtrees or disposing the scene releases every outer and
//   detached handle (`handlesAlive === 0`, zero leaks).
// S8-3.5 (NoDoubleResizeScaling):
//   Non-text islands with `transition.resizes` report unscaled `naturalHeight`
//   so Rust applies `height_factor` strictly once (`doubleScaled === false`).
// Liveness (DirtySceneConverges):
//   Any dirty scene (outer or nested island) converges to clean parity under
//   fair `tickLayout` or `dispose`.
// ─────────────────────────────────────────────────────────────────────────────

interface SingleAuthorityState {
  readonly disposed: boolean
  readonly mountedOuter: boolean
  readonly islandDepth: 0 | 1 | 2
  readonly hasResizeTransition: boolean
  readonly outerDirty: boolean
  readonly innerDirty: boolean
  readonly outerDirtyCorrupted: boolean
  readonly scratchClobbered: boolean
  readonly innerEditLost: boolean
  readonly doubleScaled: boolean
  readonly jsFallbackCount: number
  readonly outerHandles: number // 0 | 1
  readonly detachedHandles: number // 0..2
}

type SingleAuthorityEvent =
  | "mountOuter"
  | "mountIsland"
  | "mountNestedIsland"
  | "unmountIsland"
  | "toggleResizeTransition"
  | "editOuter"
  | "editInnerDescendant"
  | "tickLayout"
  | "dispose"

interface SingleAuthorityResult {
  readonly state: SingleAuthorityState
}

const initial: SingleAuthorityState = {
  disposed: false,
  mountedOuter: false,
  islandDepth: 0,
  hasResizeTransition: false,
  outerDirty: false,
  innerDirty: false,
  outerDirtyCorrupted: false,
  scratchClobbered: false,
  innerEditLost: false,
  doubleScaled: false,
  jsFallbackCount: 0,
  outerHandles: 0,
  detachedHandles: 0,
}

function step(state: SingleAuthorityState, event: SingleAuthorityEvent): SingleAuthorityResult {
  if (state.disposed) return { state }

  switch (event) {
    case "mountOuter":
      if (state.mountedOuter) return { state }
      return {
        state: {
          ...state,
          mountedOuter: true,
          outerDirty: true,
          outerHandles: 1,
        },
      }

    case "mountIsland":
      if (!state.mountedOuter || state.islandDepth >= 1) return { state }
      return {
        state: {
          ...state,
          islandDepth: 1,
          outerDirty: true,
          innerDirty: true,
          detachedHandles: 1,
        },
      }

    case "mountNestedIsland":
      if (!state.mountedOuter || state.islandDepth !== 1) return { state }
      return {
        state: {
          ...state,
          islandDepth: 2,
          outerDirty: true,
          innerDirty: true,
          detachedHandles: 2,
        },
      }

    case "unmountIsland":
      if (state.islandDepth === 0) return { state }
      return {
        state: {
          ...state,
          islandDepth: 0,
          hasResizeTransition: false,
          outerDirty: true,
          innerDirty: false,
          detachedHandles: 0,
        },
      }

    case "toggleResizeTransition":
      if (state.islandDepth === 0) return { state }
      return {
        state: {
          ...state,
          hasResizeTransition: !state.hasResizeTransition,
          outerDirty: true,
        },
      }

    case "editOuter":
      if (!state.mountedOuter) return { state }
      return {
        state: {
          ...state,
          outerDirty: true,
        },
      }

    case "editInnerDescendant":
      if (state.islandDepth === 0) return { state }
      return {
        state: {
          ...state,
          outerDirty: true,
          innerDirty: true,
        },
      }

    case "tickLayout":
      if (!state.mountedOuter || (!state.outerDirty && !state.innerDirty)) return { state }
      return {
        state: {
          ...state,
          outerDirty: false,
          innerDirty: false,
        },
      }

    case "dispose":
      return {
        state: {
          ...state,
          disposed: true,
          mountedOuter: false,
          islandDepth: 0,
          hasResizeTransition: false,
          outerDirty: false,
          innerDirty: false,
          outerHandles: 0,
          detachedHandles: 0,
        },
      }
  }
}

const ALL_EVENTS: readonly SingleAuthorityEvent[] = [
  "mountOuter",
  "mountIsland",
  "mountNestedIsland",
  "unmountIsland",
  "toggleResizeTransition",
  "editOuter",
  "editInnerDescendant",
  "tickLayout",
  "dispose",
]

function keyOf(s: SingleAuthorityState): string {
  return [
    s.disposed ? 1 : 0,
    s.mountedOuter ? 1 : 0,
    s.islandDepth,
    s.hasResizeTransition ? 1 : 0,
    s.outerDirty ? 1 : 0,
    s.innerDirty ? 1 : 0,
    s.outerDirtyCorrupted ? 1 : 0,
    s.scratchClobbered ? 1 : 0,
    s.innerEditLost ? 1 : 0,
    s.doubleScaled ? 1 : 0,
    s.jsFallbackCount,
    s.outerHandles,
    s.detachedHandles,
  ].join(":")
}

test("SingleAuthorityRustLayoutAndIslandReentry exhaustive BFS verifies single-authority Rust layout, reentrant detached subtrees, upward invalidation, handle conservation, resize scaling, and convergence", () => {
  const report = modelCheck<SingleAuthorityState, SingleAuthorityEvent, SingleAuthorityResult>({
    name: "SingleAuthorityRustLayoutAndIslandReentry",
    initial,
    key: keyOf,
    events: () => ALL_EVENTS,
    step,
    invariants: [
      {
        name: "S8-3.1 SingleAuthorityNoFallback",
        check: s => s.jsFallbackCount === 0,
        fault: (state, event, result) =>
          event === "tickLayout" && state.mountedOuter && state.outerDirty
            ? { state: { ...result.state, jsFallbackCount: 1 } }
            : undefined,
      },
      {
        name: "S8-3.2 DetachedSubtreeIsolation",
        check: s => !s.outerDirtyCorrupted && !s.scratchClobbered,
        fault: (state, event, result) =>
          event === "tickLayout" && state.islandDepth === 2 && state.innerDirty
            ? { state: { ...result.state, scratchClobbered: true } }
            : undefined,
      },
      {
        name: "S8-3.3 IslandMutationUpwardInvalidation",
        check: s => !s.innerEditLost && (!s.innerDirty || s.outerDirty),
        fault: (state, event, result) =>
          event === "editInnerDescendant" && state.islandDepth >= 1 && !state.outerDirty
            ? { state: { ...result.state, outerDirty: false, innerDirty: true } }
            : undefined,
      },
      {
        name: "S8-3.4 SubtreeHandleLifecycleConservation",
        check: s =>
          (s.disposed ? s.outerHandles === 0 && s.detachedHandles === 0 : true) &&
          s.detachedHandles === s.islandDepth &&
          s.outerHandles === (s.mountedOuter ? 1 : 0),
        fault: (state, event, result) =>
          event === "unmountIsland" && state.islandDepth >= 1
            ? { state: { ...result.state, detachedHandles: state.detachedHandles } }
            : undefined,
      },
      {
        name: "S8-3.5 NoDoubleResizeScaling",
        check: s => !s.doubleScaled,
        fault: (state, event, result) =>
          event === "tickLayout" && state.hasResizeTransition && state.outerDirty
            ? { state: { ...result.state, doubleScaled: true } }
            : undefined,
      },
    ],
    liveness: [
      {
        name: "DirtySceneConverges",
        when: s => !s.disposed && (s.outerDirty || s.innerDirty),
        goal: s => s.disposed || (!s.outerDirty && !s.innerDirty),
        fair: (_s, e) => e === "tickLayout" || e === "dispose",
        fault: (state, event, result) =>
          event === "tickLayout" && state.islandDepth >= 1 && state.innerDirty
            ? { state: { ...result.state, outerDirty: true, innerDirty: true } }
            : undefined,
      },
    ],
  })
  expect(report.states).toBeGreaterThan(10)
})

test("Retired legacy JS container & overlay layout files are physically deleted", () => {
  const layoutDir = resolve(import.meta.dir, "../../src/layout")
  for (const retired of ["stack.ts", "grid.ts", "layers.ts", "overlay-placement.ts", "constraints.ts"]) {
    expect(existsSync(resolve(layoutDir, retired))).toBe(false)
  }
})

function makeBackendProviders(): Array<{ name: string; create(): SharedSceneBackend }> {
  const wasmPath = resolve(import.meta.dir, "../../wasm/sunglint-scene-core.wasm")
  const wasmBytes = readFileSync(wasmPath)
  const mod = new WebAssembly.Module(wasmBytes)
  return [
    { name: "WasmSceneCore", create: () => WasmSceneCore.instantiateSync(mod) },
    { name: "NativeSceneCore", create: () => new NativeSceneCore() },
  ]
}

for (const provider of makeBackendProviders()) {
  test(`[${provider.name}] Reentrant nested <Layout> -> <Col> -> <Layout> -> <Row> + <Text> converges and conserves all handles on unmount`, () => {
    const backend = provider.create()
    const tree = new FineTree()
    tree.attachSharedBackend(backend)

    const outerProto = defineLayoutProtocol({
      idealWidth: children => children.reduce((sum, c) => Math.max(sum, c.idealWidth), 0) + 16,
      measure: (width, children) => {
        const innerW = Math.max(0, width - 16)
        const measured = children.map(c => c.measure(innerW))
        let y = 8
        for (const m of measured) y += m.height
        return {
          height: y + 8,
          place: (_p, placeChild) => {
            let cy = 8
            for (const m of measured) {
              placeChild(m, { x: 8, y: cy, height: m.height })
              cy += m.height
            }
          },
        }
      },
    })

    const innerProto = defineLayoutProtocol({
      idealWidth: children => children.reduce((sum, c) => sum + c.idealWidth, 0) + 12,
      measure: (width, children) => {
        const innerW = Math.max(0, width - 12)
        const measured = children.map(c => c.measure(innerW))
        const h = measured.reduce((m, c) => Math.max(m, c.height), 0)
        return {
          height: h + 12,
          place: (_p, placeChild) => {
            for (const m of measured) placeChild(m, { x: 6, y: 6, height: h })
          },
        }
      },
    })

    let innerText!: ReturnType<typeof createHost>
    let nestedRow!: ReturnType<typeof createHost>
    let innerIsland!: ReturnType<typeof createHost>
    let outerIsland!: ReturnType<typeof createHost>
    let midCol!: ReturnType<typeof createHost>
    let footer!: ReturnType<typeof createHost>

    tree.mount(() => {
      const rootCol = createHost("col", { padding: 10, gap: 10 })
      outerIsland = createHost("layout", { layout: outerProto })
      midCol = createHost("col", { gap: 6 })
      innerIsland = createHost("layout", { layout: innerProto })
      nestedRow = createHost("row", { gap: 8 })
      const badge = createHost("rect", { width: 24, height: 16 })
      innerText = createHost("text", { text: "Short", lineHeight: 16 })
      append(nestedRow, badge, innerText)
      append(innerIsland, nestedRow)
      append(midCol, innerIsland)
      append(outerIsland, midCol)
      footer = createHost("rect", { height: 20 })
      append(rootCol, outerIsland, footer)
      return rootCol
    })

    expect(isOpaqueIslandNode(outerIsland)).toBe(true)
    expect(isBuiltInRustContainer(midCol)).toBe(true)
    expect(isOpaqueIslandNode(innerIsland)).toBe(true)
    expect(isBuiltInRustContainer(nestedRow)).toBe(true)

    const tick = (vw: number, vh: number) => {
      const jsLayout = createLayout(1, tree.dirtyPaint, headlessText, tree.layoutValues, tree.layoutCache, backend)
      return runSharedBackendLayout(
        tree.root, vw, vh, backend, tree.dirtyPaint, tree.sharedCutover!, headlessText, 1, jsLayout, tree.layoutValues,
      )
    }

    const r1 = tick(320, 400)
    expect(r1.passes).toBe(2)
    // root padding 10 + outerIsland pad 8+8 + innerIsland pad 6+6 + 1 line (16) = 44 outerIsland height
    expect(outerIsland.bounds).toEqual({ x: 10, y: 10, width: 300, height: 44 })
    expect(midCol.bounds).toEqual({ x: 18, y: 18, width: 284, height: 28 })
    expect(innerIsland.bounds).toEqual({ x: 18, y: 18, width: 284, height: 28 })
    expect(nestedRow.bounds).toEqual({ x: 24, y: 24, width: 272, height: 16 })
    expect(footer.bounds.y).toBe(64)

    // Mutate deep <Text> inside depth-2 nested island -> upward invalidation updates outer footer!
    setHostProp(innerText, "text", "This long line wraps across multiple lines inside the depth-2 nested island row", tree)
    const r2 = tick(220, 400)
    expect(r2.passes).toBe(2)
    expect(innerText.bounds.height).toBeGreaterThan(16)
    expect(outerIsland.bounds.height).toBe(innerText.bounds.height + 28)
    expect(footer.bounds.y).toBe(10 + outerIsland.bounds.height + 10)

    // Dispose tree -> every outer + detached handle MUST be freed (`nodeCount() === 0`).
    tree.dispose()
    expect(backend.nodeCount).toBe(0)
    backend.dispose()
  })

  test(`[${provider.name}] LazyList vertical <-> horizontal axis switch reallocates detached row hosts and frees all handles on dispose`, () => {
    const backend = provider.create()
    const [axis, setAxis] = createSignal<"vertical" | "horizontal">("vertical")
    const items = [0, 1, 2]
    const tree = new FineTree()
    const clock = manualFrames()
    const viewport = { width: 300, height: 240, scale: 1 }
    const scene = createScene({
      ...headlessResources(),
      viewTree: tree,
      sharedBackend: backend,
      text: headlessText,
      viewport: () => viewport,
      requestFrame: clock.requestFrame,
      connectInput: interaction => new HeadlessInput(interaction, () => viewport, headlessText, noop),
      onError(error) { throw error },
    })

    try {
      scene.update(() => (
        <LazyList
          items={items}
          itemKey={item => item}
          axis={axis()}
          width={240}
          height={180}
          overscan={200}
          estimatedItemHeight={20}
          estimatedItemWidth={20}
          renderItem={() => () => [
            <Rect width={15} height={11} />,
            <Rect width={15} height={11} />,
          ]}
        />
      ))
      clock.run(0)
      const list = tree.root.children[0]
      expect(list.children.length).toBe(3)
      // Vertical: each row stacks 2 rects vertically -> height 22 -> starts at y = 0, 22, 44
      expect(list.children.map(r => r.bounds.y)).toEqual([0, 22, 44])

      // Switch to horizontal: row fragment host mutates kind "col" -> "row" in place -> width 30 -> starts at x = 0, 30, 60
      setAxis("horizontal")
      clock.run(16)
      expect(list.children.map(r => r.bounds.x)).toEqual([0, 30, 60])
    } finally {
      scene.dispose()
    }
    expect(backend.nodeCount).toBe(0)
    backend.dispose()
  })
}

test("Single-authority createScene runs every scene via Rust/WASM without explicit sharedBackend", () => {
  const [open, setOpen] = createSignal(true)
  const app = mountScene(() => (
    <Col padding={8} gap={6}>
      <Row gap={4}>
        <Rect width={40} height={20} />
        <Text text="Single authority" />
      </Row>
      {open() ? <Rect width={100} height={30} /> : null}
    </Col>
  ))
  try {
    expect(app.tree.sharedBackend).toBeDefined()
    expect(app.tree.sharedBackend!.disposed).toBe(false)
    app.tick()
    expect(app.tree.root.layoutChildren[0].bounds.height).toBe(72)
    setOpen(false)
    app.tick()
    expect(app.tree.root.layoutChildren[0].bounds.height).toBe(36)
  } finally {
    app.dispose()
  }
})

test("Phase 9-1: HostNode decodes Block B/C TypedArrays directly across direct writes, same-frame coldSync, wasm.memory.grow, and unbindShared", () => {
  const [boxH, setBoxH] = createSignal(24)
  const [showExtra, setShowExtra] = createSignal(true)
  const app = mountScene(() => (
    <Col padding={10} gap={6}>
      <Rect width={80} height={boxH()} />
      {showExtra() ? <Rect width={40} height={12} /> : null}
    </Col>
  ))
  try {
    app.tick()
    const col = app.tree.root.layoutChildren[0]
    const rect = col.layoutChildren[0]
    const backend = app.tree.sharedBackend!
    expect(rect.sharedBackend).toBe(backend)
    expect(rect.sharedHandle).toBeGreaterThan(0)
    // Direct Block B float read matches layout prop, and direct Block C decode matches bounds.
    expect(rect.readSharedLayoutF32!(0)).toBe(80)
    expect(rect.readSharedLayoutF32!(1)).toBe(24)
    expect(rect.measuredWidth).toBe(80)
    expect(rect.measuredHeight).toBe(24)
    expect(rect.decodeSharedBounds!()).toEqual(rect.bounds)

    // Same-frame direct Block B write (`height: 24 -> 40`) + topology toggle -> Rust memo MUST NOT return stale 24.
    setBoxH(40)
    expect(rect.readSharedLayoutF32!(1)).toBe(40)
    setShowExtra(false)
    app.tick()
    expect(rect.measuredHeight).toBe(40)
    expect(rect.bounds.height).toBe(40)
    expect(col.measuredHeight).toBe(60) // 10 + 40 + 10

    // Force Wasm memory growth (>20 chunks = >1 MiB) and confirm live HostNode getters auto-refresh views without detached buffer errors.
    const filler: number[] = []
    for (let i = 0; i < 256 * 24; i++) filler.push(backend.allocNode("rect"))
    expect(rect.measuredWidth).toBe(80)
    expect(rect.measuredHeight).toBe(40)
    expect(rect.decodeSharedBounds!()).toEqual(rect.bounds)
    for (const h of filler) backend.freeNode(h)

    // Snapshot survives unbindShared() cleanly.
    rect.unbindShared!()
    expect(rect.sharedBackend).toBeUndefined()
    expect(rect.measuredWidth).toBe(80)
    expect(rect.measuredHeight).toBe(40)
  } finally {
    app.dispose()
  }
})
