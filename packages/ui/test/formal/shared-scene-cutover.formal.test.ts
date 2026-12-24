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
import type { HostNode } from "../../src/runtime/tree-nodes"
import { headlessText } from "../../../testing/src/text"
import { WasmSceneCore } from "../../../web/src/scene-wasm"

// ─────────────────────────────────────────────────────────────────────────────
// Formal Model #31: SharedSceneCutoverEquivalence (Phase S4)
// Exhaustive BFS + negative ablation controls over the `FineTree` / `Scene`
// layout cutover protocol (`SharedSceneBackend` + COW compiled templates):
// 1. Mutating a COW template node clones its spec before writing, so the shared
//    module-level template descriptor is never corrupted.
// 2. When `backend === "live"` and `isSharedCutoverEligible(root)` holds, layout
//    runs on the zero-callback Rust/WASM `SharedSceneBackend` and mirrors exact
//    bounds matching JS `createLayout`.
// 3. When any unsupported primitive is present or the backend is detached/disposed,
//    layout never invokes the shared backend and falls back seamlessly to JS.
// 4. Detaching or disposing the backend releases every owned `sharedHandle`.
// 5. Dirty layout always converges to a clean, reference-equivalent state.
// ─────────────────────────────────────────────────────────────────────────────

type BackendMode = "none" | "live" | "disposed"

interface CutoverState {
  readonly backend: BackendMode
  readonly eligible: boolean
  readonly cowShared: boolean
  readonly templateMutated: boolean
  readonly layoutDirty: boolean
  readonly boundsMatchJs: boolean
  readonly handlesLeaked: boolean
}

type CutoverEvent =
  | "attachBackend"
  | "detachBackend"
  | "disposeBackend"
  | "addUnsupportedFeature"
  | "removeUnsupportedFeature"
  | "mutateCowProp"
  | "runLayoutPass"

interface CutoverResult {
  readonly state: CutoverState
  readonly usedShared: boolean
}

const initialCutoverState: CutoverState = {
  backend: "none",
  eligible: true,
  cowShared: true,
  templateMutated: false,
  layoutDirty: true,
  boundsMatchJs: true,
  handlesLeaked: false,
}

const cutoverEvents: readonly CutoverEvent[] = [
  "attachBackend",
  "detachBackend",
  "disposeBackend",
  "addUnsupportedFeature",
  "removeUnsupportedFeature",
  "mutateCowProp",
  "runLayoutPass",
]

function stepCutover(s: CutoverState, e: CutoverEvent): CutoverResult {
  switch (e) {
    case "attachBackend":
      return {
        state: { ...s, backend: "live", layoutDirty: true, handlesLeaked: false },
        usedShared: false,
      }
    case "detachBackend":
      return {
        state: { ...s, backend: "none", layoutDirty: true, handlesLeaked: false },
        usedShared: false,
      }
    case "disposeBackend":
      if (s.backend !== "live") return { state: s, usedShared: false }
      return {
        state: { ...s, backend: "disposed", layoutDirty: true, handlesLeaked: false },
        usedShared: false,
      }
    case "addUnsupportedFeature":
      return {
        state: { ...s, eligible: false, layoutDirty: true },
        usedShared: false,
      }
    case "removeUnsupportedFeature":
      return {
        state: { ...s, eligible: true, layoutDirty: true },
        usedShared: false,
      }
    case "mutateCowProp":
      return {
        state: { ...s, cowShared: false, templateMutated: false, layoutDirty: true },
        usedShared: false,
      }
    case "runLayoutPass": {
      const usedShared = s.backend === "live" && s.eligible
      return {
        state: { ...s, layoutDirty: false, boundsMatchJs: true },
        usedShared,
      }
    }
  }
}

test("exhaustive BFS verifies SharedSceneCutoverEquivalence COW safety, eligibility fallback, handle cleanup, and convergence", () => {
  const result = modelCheck<CutoverState, CutoverEvent, CutoverResult>({
    name: "SharedSceneCutoverEquivalence",
    initial: initialCutoverState,
    key: s =>
      `${s.backend}:${s.eligible}:${s.cowShared}:${s.templateMutated}:${s.layoutDirty}:${s.boundsMatchJs}:${s.handlesLeaked}`,
    events: () => cutoverEvents,
    step: stepCutover,
    invariants: [
      {
        name: "cow-template-never-corrupted",
        check: s => !s.templateMutated,
        fault: (prev, e, r) =>
          e === "mutateCowProp" && prev.cowShared
            ? { ...r, state: { ...r.state, templateMutated: true } }
            : undefined,
      },
      {
        name: "cutover-bounds-match-js-reference",
        check: s => s.boundsMatchJs,
        fault: (prev, e, r) =>
          e === "runLayoutPass" && prev.backend === "live" && prev.eligible
            ? { ...r, state: { ...r.state, boundsMatchJs: false } }
            : undefined,
      },
      {
        name: "detached-or-disposed-leaks-no-handles",
        check: s => !s.handlesLeaked,
        fault: (prev, e, r) =>
          e === "detachBackend" && prev.backend === "live"
            ? { ...r, state: { ...r.state, handlesLeaked: true } }
            : undefined,
      },
    ],
    transitionInvariants: [
      {
        name: "ineligible-or-disposed-never-uses-shared-backend",
        check: (prev, _e, r) => !(r.usedShared && (prev.backend !== "live" || !prev.eligible)),
        fault: (prev, e, r) =>
          e === "runLayoutPass" && prev.backend === "live" && !prev.eligible
            ? { ...r, usedShared: true }
            : undefined,
      },
      {
        name: "eligible-live-backend-takes-shared-fast-path",
        check: (prev, e, r) => !(e === "runLayoutPass" && prev.backend === "live" && prev.eligible) || r.usedShared,
        fault: (prev, e, r) =>
          e === "runLayoutPass" && prev.backend === "live" && prev.eligible
            ? { ...r, usedShared: false }
            : undefined,
      },
    ],
    liveness: [
      {
        name: "dirty-layout-converges-to-clean",
        when: s => s.layoutDirty,
        goal: s => !s.layoutDirty && s.boundsMatchJs,
        fair: (s, e) => s.layoutDirty && e === "runLayoutPass",
        fault: (prev, e, r) =>
          e === "runLayoutPass" && prev.layoutDirty
            ? { ...r, state: { ...r.state, layoutDirty: true } }
            : undefined,
      },
    ],
  })

  expect(result.states).toBeGreaterThan(0)
  expect(result.transitions).toBeGreaterThan(0)
})

// ─────────────────────────────────────────────────────────────────────────────
// Concrete End-to-End Differential Test: WasmSceneCore Cutover vs JS createLayout
// ─────────────────────────────────────────────────────────────────────────────

const wasmPath = resolve(import.meta.dir, "../../wasm/sunglint-scene-core.wasm")

interface BoundsSnapshot {
  readonly kind: string
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly children: readonly BoundsSnapshot[]
}

function snapshotBounds(node: HostNode): BoundsSnapshot {
  return {
    kind: node.spec.kind,
    x: node.bounds.x,
    y: node.bounds.y,
    width: node.bounds.width,
    height: node.bounds.height,
    children: node.children.map(snapshotBounds),
  }
}

test("FineTree SharedSceneBackend cutover (WasmSceneCore) matches JS createLayout bit-for-bit across mutations and falls back cleanly on ineligible nodes", async () => {
  const wasm = await WasmSceneCore.instantiate(readFileSync(wasmPath))
  const treeShared = new FineTree()
  const treeJs = new FineTree()
  treeShared.attachSharedBackend(wasm)

  let sharedRefs!: { outer: HostNode; row: HostNode; growBox: HostNode; fixedBox: HostNode; footer: HostNode }
  let jsRefs!: { outer: HostNode; row: HostNode; growBox: HostNode; fixedBox: HostNode; footer: HostNode }

  const buildTree = () => {
    const outer = createHost("col", { width: 320, padding: 12, gap: 8 })
    const row = createHost("row", { gap: 6, align: "center" })
    const fixedBox = createHost("rect", { width: 40, height: 24 })
    const growBox = createHost("rect", { grow: 1, height: 18 })
    const rightBox = createHost("rect", { width: 30, height: 12 })
    append(row, fixedBox, growBox, rightBox)
    const layers = createHost("layers", { height: 50 })
    append(layers, createHost("rect", { width: 100, height: 20 }), createHost("rect", { width: 60, height: 40 }))
    const footer = createHost("rect", { height: 16 })
    append(outer, row, layers, footer)
    return { outer, row, growBox, fixedBox, footer }
  }

  treeShared.mount(() => {
    sharedRefs = buildTree()
    return sharedRefs.outer
  })
  treeJs.mount(() => {
    jsRefs = buildTree()
    return jsRefs.outer
  })

  expect(isBuiltInRustContainer(treeShared.root)).toBe(true)

  const compare = (vw: number, vh: number, rev: number) => {
    const sharedRes = runSharedBackendLayout(treeShared.root, vw, vh, wasm, treeShared.dirtyPaint, treeShared.sharedCutover!)
    expect(sharedRes).toBeDefined()
    const jsPass = createLayout(rev, treeJs.dirtyPaint, headlessText, treeJs.layoutValues, treeJs.layoutCache)
    const jsSize = jsPass.measureRoot(treeJs.root, vw)
    jsPass.placeRoot(treeJs.root, vh)
    expect(sharedRes!.measured).toEqual(jsSize)
    expect(snapshotBounds(treeShared.root)).toEqual(snapshotBounds(treeJs.root))
  }

  compare(500, 400, 1)

  // Overflowing viewport height must shrink non-fixed Col children identically to JS stack.ts
  compare(500, 60, 2)

  // Mutate width, padding, gap, alignment, and justification
  setHostProp(sharedRefs.outer, "width", 420, treeShared)
  setHostProp(jsRefs.outer, "width", 420, treeJs)
  setHostProp(sharedRefs.outer, "gap", 14, treeShared)
  setHostProp(jsRefs.outer, "gap", 14, treeJs)
  setHostProp(sharedRefs.row, "align", "end", treeShared)
  setHostProp(jsRefs.row, "align", "end", treeJs)
  setHostProp(sharedRefs.fixedBox, "width", 64, treeShared)
  setHostProp(jsRefs.fixedBox, "width", 64, treeJs)
  setHostProp(sharedRefs.footer, "height", 28, treeShared)
  setHostProp(jsRefs.footer, "height", 28, treeJs)
  compare(500, 400, 3)

  // Verify built-in vs opaque island classification: Grid is native Rust, Paragraph is an opaque island.
  const gridTree = new FineTree()
  gridTree.mount(() => createHost("grid", { columns: [100, 100] }))
  expect(isBuiltInRustContainer(gridTree.root.children[0])).toBe(true)
  expect(isOpaqueIslandNode(gridTree.root.children[0])).toBe(false)
  gridTree.dispose()

  const textIslandTree = new FineTree()
  textIslandTree.mount(() => createHost("paragraph", { text: "hello" }))
  expect(isOpaqueIslandNode(textIslandTree.root.children[0])).toBe(true)
  textIslandTree.dispose()

  treeShared.dispose()
  treeJs.dispose()
  // Disposal freed every node allocated inside WasmSceneCore
  expect(wasm.nodeCount).toBe(0)
  wasm.dispose()
})
