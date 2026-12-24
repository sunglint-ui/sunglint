import { expect, test } from "bun:test"
import { modelCheck } from "./model-checker"
import { createLayout } from "../../src/layout/engine"
import {
  compileSubtreeTemplate, HL_GAP_MAIN, HL_HEIGHT, HL_LAYOUT_FLAGS, HL_PAD_LEFT, HL_PAD_TOP, HL_WIDTH,
  NULL_HANDLE, SOA_CHANNEL_LAYOUT, SOA_CHANNEL_PAINT, SOA_CHUNK_BYTE_LENGTH,
  SOA_CHUNK_SIZE, SOA_DIRTY_LAYOUT, SOA_DIRTY_PAINT, SOA_DIRTY_SUBTREE_LAYOUT, SOA_GEO_STRIDE,
  SOA_LAYOUT_STRIDE, SOA_TOPO_STRIDE,
  TOPO_DIRTY_MASK, soaHandleChunk, soaHandleGen, soaHandleSlot,
} from "../../src/runtime/soa-store"
import { SoASceneStore } from "./soa-store-reference"
import { runSharedBackendLayout } from "../../src/runtime/shared-layout-cutover"
import { createDefaultSharedSceneBackend } from "../../src/runtime/scene-wasm"
import { FineTree } from "../../src/runtime/fine-tree"
import { append } from "../../src/runtime/fine-slots"
import { createHost, instantiateTemplate, setHostProp, setHostStyle } from "../../src/runtime/host-props"
import type { HostNode } from "../../src/runtime/tree-nodes"
import { headlessText } from "../../../testing/src/text"

// ─────────────────────────────────────────────────────────────────────────────
// Formal Model #29: SoASubtreeTemplateEquivalence (Phase S2)
// Exhaustive BFS + negative ablation controls over the Chunked Generational SoA
// Hot/Cold Scene Store & Compile-Time Static Subtree Template protocol:
// 1. Freeing a slot atomically detaches topology links and releases its sparse
//    Block E cold sidecar slot (zero dangling links or leaked cold slots).
// 2. Any dirty child attached to a parent propagates subtree-dirty flags upward.
// 3. Instantiating a pre-compiled static subtree template yields identical
//    topology and hot layout/paint state to imperative `createHost` + `append`.
// 4. Stale generational handles are unconditionally rejected after free/reuse.
// 5. Reallocating a freed slot strictly advances its non-zero generation tag.
// 6. Freed or dirty slots recover to clean attached live state under fair ops.
// ─────────────────────────────────────────────────────────────────────────────

type SlotGenState = "free" | "liveG1" | "liveG2"

interface SoAState {
  readonly slot: SlotGenState
  readonly everFreedG1: boolean
  readonly staleHandleHeld: boolean
  readonly linked: boolean
  readonly coldLive: boolean
  readonly layoutDirty: boolean
  readonly parentSubtreeDirty: boolean
  readonly templateEquiv: boolean
}

type SoAEvent =
  | "allocImperative"
  | "instantiateTemplate"
  | "attachParent"
  | "detachParent"
  | "mutateHotLayout"
  | "acquireCold"
  | "releaseCold"
  | "freeSlot"
  | "accessStale"
  | "clearLayoutDirty"

interface SoAResult {
  readonly state: SoAState
  readonly staleAccepted: boolean
  readonly reusedSameGen: boolean
}

const initialSoAState: SoAState = {
  slot: "free",
  everFreedG1: false,
  staleHandleHeld: false,
  linked: false,
  coldLive: false,
  layoutDirty: false,
  parentSubtreeDirty: false,
  templateEquiv: true,
}

const soaEvents: readonly SoAEvent[] = [
  "allocImperative",
  "instantiateTemplate",
  "attachParent",
  "detachParent",
  "mutateHotLayout",
  "acquireCold",
  "releaseCold",
  "freeSlot",
  "accessStale",
  "clearLayoutDirty",
]

function stepSoA(s: SoAState, e: SoAEvent): SoAResult {
  const isLive = s.slot !== "free"
  switch (e) {
    case "allocImperative": {
      if (isLive) return { state: s, staleAccepted: false, reusedSameGen: false }
      const nextGen: SlotGenState = s.everFreedG1 ? "liveG2" : "liveG1"
      return {
        state: {
          ...s,
          slot: nextGen,
          linked: false,
          coldLive: false,
          layoutDirty: true,
          parentSubtreeDirty: false,
          templateEquiv: true,
        },
        staleAccepted: false,
        reusedSameGen: false,
      }
    }
    case "instantiateTemplate": {
      if (isLive) return { state: s, staleAccepted: false, reusedSameGen: false }
      const nextGen: SlotGenState = s.everFreedG1 ? "liveG2" : "liveG1"
      return {
        state: {
          ...s,
          slot: nextGen,
          linked: true,
          coldLive: false,
          layoutDirty: true,
          parentSubtreeDirty: true,
          templateEquiv: true,
        },
        staleAccepted: false,
        reusedSameGen: false,
      }
    }
    case "attachParent": {
      if (!isLive || s.linked) return { state: s, staleAccepted: false, reusedSameGen: false }
      return {
        state: {
          ...s,
          linked: true,
          parentSubtreeDirty: s.parentSubtreeDirty || s.layoutDirty,
        },
        staleAccepted: false,
        reusedSameGen: false,
      }
    }
    case "detachParent": {
      if (!isLive || !s.linked) return { state: s, staleAccepted: false, reusedSameGen: false }
      return {
        state: { ...s, linked: false },
        staleAccepted: false,
        reusedSameGen: false,
      }
    }
    case "mutateHotLayout": {
      if (!isLive) return { state: s, staleAccepted: false, reusedSameGen: false }
      return {
        state: {
          ...s,
          layoutDirty: true,
          parentSubtreeDirty: s.linked ? true : s.parentSubtreeDirty,
        },
        staleAccepted: false,
        reusedSameGen: false,
      }
    }
    case "acquireCold": {
      if (!isLive) return { state: s, staleAccepted: false, reusedSameGen: false }
      return {
        state: { ...s, coldLive: true },
        staleAccepted: false,
        reusedSameGen: false,
      }
    }
    case "releaseCold": {
      if (!isLive || !s.coldLive) return { state: s, staleAccepted: false, reusedSameGen: false }
      return {
        state: { ...s, coldLive: false },
        staleAccepted: false,
        reusedSameGen: false,
      }
    }
    case "freeSlot": {
      if (!isLive) return { state: s, staleAccepted: false, reusedSameGen: false }
      return {
        state: {
          ...s,
          slot: "free",
          everFreedG1: true,
          staleHandleHeld: true,
          linked: false,
          coldLive: false,
          layoutDirty: false,
        },
        staleAccepted: false,
        reusedSameGen: false,
      }
    }
    case "accessStale": {
      return { state: s, staleAccepted: false, reusedSameGen: false }
    }
    case "clearLayoutDirty": {
      return {
        state: { ...s, layoutDirty: false, parentSubtreeDirty: false },
        staleAccepted: false,
        reusedSameGen: false,
      }
    }
  }
}

test("exhaustive BFS verifies SoASubtreeTemplateEquivalence generational safety, topology cleanup, dirty propagation, and recovery", () => {
  const result = modelCheck<SoAState, SoAEvent, SoAResult>({
    name: "SoASubtreeTemplateEquivalence",
    initial: initialSoAState,
    key: s =>
      `${s.slot}:${s.everFreedG1}:${s.staleHandleHeld}:${s.linked}:${s.coldLive}:${s.layoutDirty}:${s.parentSubtreeDirty}:${s.templateEquiv}`,
    events: () => soaEvents,
    step: stepSoA,
    invariants: [
      {
        name: "free-slot-never-linked-or-holds-cold",
        check: s => s.slot !== "free" || (!s.linked && !s.coldLive),
        fault: (prev, e, r) =>
          e === "freeSlot" && prev.coldLive
            ? { ...r, state: { ...r.state, coldLive: true } }
            : undefined,
      },
      {
        name: "dirty-child-propagates-to-linked-parent",
        check: s => !(s.linked && s.layoutDirty) || s.parentSubtreeDirty,
        fault: (prev, e, r) =>
          e === "mutateHotLayout" && prev.linked && !prev.parentSubtreeDirty
            ? { ...r, state: { ...r.state, parentSubtreeDirty: false } }
            : undefined,
      },
      {
        name: "template-matches-imperative",
        check: s => s.templateEquiv,
        fault: (prev, e, r) =>
          e === "instantiateTemplate" && prev.slot === "free"
            ? { ...r, state: { ...r.state, templateEquiv: false } }
            : undefined,
      },
    ],
    transitionInvariants: [
      {
        name: "stale-handle-always-rejected",
        check: (prev, e, r) => !(e === "accessStale" && prev.staleHandleHeld) || !r.staleAccepted,
        fault: (prev, e, r) =>
          e === "accessStale" && prev.staleHandleHeld
            ? { ...r, staleAccepted: true }
            : undefined,
      },
      {
        name: "realloc-advances-generation",
        check: (prev, e, r) =>
          !((e === "allocImperative" || e === "instantiateTemplate") && prev.slot === "free" && prev.everFreedG1) ||
          (!r.reusedSameGen && r.state.slot === "liveG2"),
        fault: (prev, e, r) =>
          e === "allocImperative" && prev.slot === "free" && prev.everFreedG1
            ? { ...r, reusedSameGen: true, state: { ...r.state, slot: "liveG1" } }
            : undefined,
      },
    ],
    liveness: [
      {
        name: "freed-or-dirty-recovers-to-clean-attached",
        when: s => s.slot === "free" || s.layoutDirty,
        goal: s => s.slot !== "free" && s.linked && !s.layoutDirty,
        fair: (s, e) =>
          (s.slot === "free" && e === "instantiateTemplate") ||
          (s.slot !== "free" && !s.linked && e === "attachParent") ||
          (s.slot !== "free" && s.linked && s.layoutDirty && e === "clearLayoutDirty"),
        fault: (_prev, e, r) =>
          e === "clearLayoutDirty"
            ? { ...r, state: { ...r.state, layoutDirty: true } }
            : undefined,
      },
    ],
  })

  expect(result.states).toBeGreaterThan(0)
  expect(result.transitions).toBeGreaterThan(0)
})

// ─────────────────────────────────────────────────────────────────────────────
// Concrete Differential & Stress Verification against real SoASceneStore & FineTree
// ─────────────────────────────────────────────────────────────────────────────

function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

test("SoASceneStore enforces 48 KiB ABI layout, multi-chunk growth (>256 nodes), non-zero gen wrap, and stale rejection", () => {
  expect(SOA_CHUNK_BYTE_LENGTH).toBe(49_152)
  expect(SOA_CHUNK_SIZE).toBe(256)

  const store = new SoASceneStore()

  // Allocate 700 nodes across 3 chunks (256 + 256 + 188)
  const handles: number[] = []
  for (let i = 0; i < 700; i++) {
    const h = store.allocNode(i % 2 === 0 ? "rect" : "text")
    expect(h).not.toBe(NULL_HANDLE)
    expect(store.isAlive(h)).toBe(true)
    handles.push(h)
  }
  expect(store.nodeCount).toBe(700)
  expect(store.chunkCount).toBe(3)
  expect(soaHandleChunk(handles[0])).toBe(0)
  expect(soaHandleChunk(handles[256])).toBe(1)
  expect(soaHandleChunk(handles[512])).toBe(2)

  // Free and reallocate slot 0 in chunk 0 across 300 cycles to verify 255 -> 1 wrap (never 0)
  let h0 = handles[0]
  const seenStale: number[] = []
  for (let cycle = 0; cycle < 300; cycle++) {
    const prevGen = soaHandleGen(h0)
    expect(prevGen).toBeGreaterThanOrEqual(1)
    expect(prevGen).toBeLessThanOrEqual(255)
    expect(store.freeNode(h0)).toBe(true)
    expect(store.freeNode(h0)).toBe(false) // double-free rejected
    expect(store.isAlive(h0)).toBe(false)
    seenStale.push(h0)

    const next = store.allocNode("rect")
    expect(soaHandleChunk(next)).toBe(0)
    expect(soaHandleSlot(next)).toBe(0)
    const nextGen = soaHandleGen(next)
    expect(nextGen).toBe(prevGen === 255 ? 1 : prevGen + 1)
    expect(nextGen).not.toBe(0)
    // Previous handle must fail all mutations
    expect(store.setHotLayoutF32(h0, HL_WIDTH, 999)).toBe(false)
    expect(store.acquireColdSlot(h0)).toBeUndefined()
    h0 = next
  }
  // Even after generation wrap (300 > 255), all other generations are rejected
  expect(store.isAlive(seenStale[seenStale.length - 1])).toBe(false)
  expect(store.nodeCount).toBe(700)
})

test("SoASceneStore doubly-linked topology matches reference Map tree across 250 seeded random operations", () => {
  const rand = mulberry32(0x50a_2026)
  const store = new SoASceneStore()
  const root = store.allocNode("col")

  const refChildren = new Map<number, number[]>([[root, []]])
  const refParent = new Map<number, number>([[root, NULL_HANDLE]])
  const live: number[] = [root]

  function assertTreeMatches(): void {
    expect(store.nodeCount).toBe(live.length)
    for (const h of live) {
      expect(store.isAlive(h)).toBe(true)
      expect(store.parentOf(h)).toBe(refParent.get(h)!)
      expect(store.childrenOf(h)).toEqual(refChildren.get(h)!)
    }
  }

  function isDescendant(candidate: number, ancestor: number): boolean {
    let cur = candidate
    while (cur !== NULL_HANDLE) {
      if (cur === ancestor) return true
      cur = refParent.get(cur) ?? NULL_HANDLE
    }
    return false
  }

  for (let step = 0; step < 250; step++) {
    const op = rand()
    if (op < 0.35 || live.length < 4) {
      // Allocate & append to random parent
      const parent = live[Math.floor(rand() * live.length)]
      const child = store.allocNode(rand() < 0.5 ? "col" : "rect")
      live.push(child)
      refChildren.set(child, [])
      refParent.set(child, parent)
      refChildren.get(parent)!.push(child)
      expect(store.appendChild(parent, child)).toBe(true)
    } else if (op < 0.55) {
      // insertBefore random sibling
      const parent = live[Math.floor(rand() * live.length)]
      const kids = refChildren.get(parent)!
      const child = store.allocNode("rect")
      live.push(child)
      refChildren.set(child, [])
      refParent.set(child, parent)
      if (kids.length === 0) {
        kids.push(child)
        expect(store.insertBefore(parent, child, NULL_HANDLE)).toBe(true)
      } else {
        const idx = Math.floor(rand() * kids.length)
        const before = kids[idx]
        kids.splice(idx, 0, child)
        expect(store.insertBefore(parent, child, before)).toBe(true)
      }
    } else if (op < 0.72) {
      // Reparent an existing non-root node
      const child = live[1 + Math.floor(rand() * (live.length - 1))]
      const newParent = live[Math.floor(rand() * live.length)]
      if (!isDescendant(newParent, child)) {
        const oldParent = refParent.get(child)!
        if (oldParent !== NULL_HANDLE) {
          const oldKids = refChildren.get(oldParent)!
          oldKids.splice(oldKids.indexOf(child), 1)
        }
        refParent.set(child, newParent)
        refChildren.get(newParent)!.push(child)
        expect(store.appendChild(newParent, child)).toBe(true)
      }
    } else if (op < 0.86) {
      // Shuffle & replaceChildren on a parent with children
      const parent = live[Math.floor(rand() * live.length)]
      const kids = [...refChildren.get(parent)!]
      if (kids.length >= 2) {
        kids.reverse()
        refChildren.set(parent, kids)
        store.replaceChildren(parent, kids)
      }
    } else {
      // Free a non-root node (detaching its parent and orphaning its direct children)
      const idx = 1 + Math.floor(rand() * (live.length - 1))
      const target = live[idx]
      const p = refParent.get(target)!
      if (p !== NULL_HANDLE) {
        const pKids = refChildren.get(p)!
        pKids.splice(pKids.indexOf(target), 1)
      }
      for (const orphan of refChildren.get(target)!) {
        refParent.set(orphan, NULL_HANDLE)
      }
      refChildren.delete(target)
      refParent.delete(target)
      live.splice(idx, 1)
      expect(store.freeNode(target)).toBe(true)
    }
    assertTreeMatches()
  }
})

test("SoASceneStore dirty bitsets, ancestor propagation, and sparse cold sidecar pool stay leak-free", () => {
  const store = new SoASceneStore()
  const root = store.allocNode("col")
  const child = store.allocNode("row")
  const leaf = store.allocNode("rect")
  store.appendChild(root, child)
  store.appendChild(child, leaf)
  store.clearDirtyChannel(SOA_CHANNEL_LAYOUT)
  store.clearDirtyChannel(SOA_CHANNEL_PAINT)

  // Hot-only nodes allocate zero cold slots
  expect(store.coldCount).toBe(0)
  expect(store.getCold(leaf)).toBeUndefined()

  // Dirty leaf layout propagates SOA_DIRTY_SUBTREE_LAYOUT to child and root
  expect(store.setHotLayoutF32(leaf, HL_WIDTH, 120)).toBe(true)
  expect(store.setHotLayoutF32(leaf, HL_WIDTH, 120)).toBe(false) // idempotent

  const dirtyLayout: number[] = []
  store.forEachDirty(SOA_CHANNEL_LAYOUT, h => dirtyLayout.push(h))
  expect(dirtyLayout).toEqual([leaf])

  const rootChunk = store.chunks[soaHandleChunk(root)]
  const rootSlot = soaHandleSlot(root)
  expect((rootChunk.topo[rootSlot * SOA_TOPO_STRIDE + TOPO_DIRTY_MASK] & SOA_DIRTY_SUBTREE_LAYOUT) !== 0).toBe(true)

  store.clearDirtyChannel(SOA_CHANNEL_LAYOUT)
  const afterClear: number[] = []
  store.forEachDirty(SOA_CHANNEL_LAYOUT, h => afterClear.push(h))
  expect(afterClear).toEqual([])
  expect(rootChunk.topo[rootSlot * SOA_TOPO_STRIDE + TOPO_DIRTY_MASK] & SOA_DIRTY_SUBTREE_LAYOUT).toBe(0)

  // Acquire cold slot on leaf and verify freeNode automatically releases it
  const cold = store.acquireColdSlot(leaf)!
  cold.hasShadow = true
  expect(store.coldCount).toBe(1)
  store.freeNode(leaf)
  expect(store.coldCount).toBe(0)
})

test("FineTree instantiateTemplate is bitwise-equivalent to imperative createHost+append across SharedSceneBackend blocks, layout, and isolated per-instance mutation", () => {
  const tpl = compileSubtreeTemplate([
    { kind: "col", parentIndex: -1, props: { width: 200, padding: 12, gap: 8 } },
    { kind: "row", parentIndex: 0, props: { gap: 4 } },
    { kind: "rect", parentIndex: 1, props: { width: 24, height: 24, style: { radius: 6, fill: "#112233" } } },
    { kind: "text", parentIndex: 1, props: { text: "Hello", color: "#ffffff" } },
    { kind: "rect", parentIndex: 0, props: { height: 10, style: { fill: "#445566" } } },
  ], [0, 2, 4])

  const backendTpl = createDefaultSharedSceneBackend()
  const backendImp = createDefaultSharedSceneBackend()
  const treeTpl = new FineTree()
  const treeImp = new FineTree()
  treeTpl.attachSharedBackend(backendTpl)
  treeImp.attachSharedBackend(backendImp)
  let tplExposed!: HostNode[]
  let impRoot!: HostNode
  let impRect1!: HostNode
  let impRect2!: HostNode

  treeTpl.mount(() => {
    tplExposed = instantiateTemplate(tpl)
    return tplExposed[0]
  })
  treeImp.mount(() => {
    impRoot = createHost("col", { width: 200, padding: 12, gap: 8 })
    const row = createHost("row", { gap: 4 })
    impRect1 = createHost("rect", { width: 24, height: 24, style: { radius: 6, fill: "#112233" } })
    const txt = createHost("text", { text: "Hello", color: "#ffffff" })
    impRect2 = createHost("rect", { height: 10, style: { fill: "#445566" } })
    append(row, impRect1, txt)
    append(impRoot, row, impRect2)
    return impRoot
  })

  interface SoASnapshot {
    kind: string
    bounds: { x: number; y: number; width: number; height: number }
    layout: number[]
    layoutFlags: number
    geo: number[]
    children: SoASnapshot[]
  }

  function readNodeSoA(node: HostNode): SoASnapshot {
    const backend = node.sharedBackend!
    const h = node.sharedHandle!
    const views = backend.chunkViews(soaHandleChunk(h))
    const slot = soaHandleSlot(h)
    return {
      kind: node.spec.kind,
      bounds: { ...node.bounds },
      layout: Array.from(views.layoutF32.subarray(slot * SOA_LAYOUT_STRIDE, slot * SOA_LAYOUT_STRIDE + 14)),
      layoutFlags: views.layoutU32[slot * SOA_LAYOUT_STRIDE + HL_LAYOUT_FLAGS],
      geo: Array.from(views.geoF32.subarray(slot * SOA_GEO_STRIDE, (slot + 1) * SOA_GEO_STRIDE)),
      children: node.children.map(readNodeSoA),
    }
  }

  function runLayout(tree: FineTree, rev: number): void {
    const layout = createLayout(rev, tree.dirtyPaint, headlessText, tree.layoutValues, tree.layoutCache, tree.sharedBackend)
    runSharedBackendLayout(tree.root, 400, 300, tree.sharedBackend!, tree.dirtyPaint, tree.sharedCutover!, headlessText, rev, layout, tree.layoutValues)
  }

  runLayout(treeTpl, 1)
  runLayout(treeImp, 1)

  expect(readNodeSoA(tplExposed[0])).toEqual(readNodeSoA(impRoot))
  expect(backendTpl.nodeCount).toBe(backendImp.nodeCount)

  // Mutate both via setHostProp (scalar + direct Block B flags) / setHostStyle and verify continued equivalence
  setHostProp(tplExposed[0], "width", 260, treeTpl)
  setHostProp(impRoot, "width", 260, treeImp)
  setHostProp(tplExposed[0], "align", "center", treeTpl)
  setHostProp(impRoot, "align", "center", treeImp)
  setHostStyle(tplExposed[1], "fill", "#abcdef", treeTpl)
  setHostStyle(impRect1, "fill", "#abcdef", treeImp)
  setHostProp(tplExposed[2], "height", 18, treeTpl)
  setHostProp(impRect2, "height", 18, treeImp)

  runLayout(treeTpl, 2)
  runLayout(treeImp, 2)
  expect(readNodeSoA(tplExposed[0])).toEqual(readNodeSoA(impRoot))

  // Instantiate a second copy of the SAME template and verify earlier mutations did not leak into the template!
  const backendTpl2 = createDefaultSharedSceneBackend()
  const treeTpl2 = new FineTree()
  treeTpl2.attachSharedBackend(backendTpl2)
  let tplExposed2!: HostNode[]
  treeTpl2.mount(() => {
    tplExposed2 = instantiateTemplate(tpl)
    return tplExposed2[0]
  })
  runLayout(treeTpl2, 1)
  expect(tplExposed2[0].readSharedLayoutF32!(HL_WIDTH)).toBe(200)
  expect(tplExposed2[0].readSharedLayoutF32!(HL_PAD_TOP)).toBe(12)
  expect(tplExposed2[0].readSharedLayoutF32!(HL_PAD_LEFT)).toBe(12)
  expect(tplExposed2[0].readSharedLayoutF32!(HL_GAP_MAIN)).toBe(8)
  expect((tplExposed2[1].spec.props as { style?: { fill?: string } }).style?.fill).toBe("#112233")
  expect((tplExposed[1].spec.props as { style?: { fill?: string } }).style?.fill).toBe("#abcdef")
  expect(tplExposed2[2].readSharedLayoutF32!(HL_HEIGHT)).toBe(10)

  treeTpl.dispose()
  treeImp.dispose()
  treeTpl2.dispose()
  // Disposal frees every mounted node in SharedSceneBackend with zero leaked handles
  expect(backendTpl.nodeCount).toBe(0)
  expect(backendImp.nodeCount).toBe(0)
  expect(backendTpl2.nodeCount).toBe(0)
  backendTpl.dispose()
  backendImp.dispose()
  backendTpl2.dispose()
})
