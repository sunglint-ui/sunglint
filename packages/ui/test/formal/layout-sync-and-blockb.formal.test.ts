import { expect, test } from "bun:test"
import { modelCheck } from "./model-checker"
import { envelopeBox, sameBox } from "../../src/render/box"
import { createLayout } from "../../src/layout/engine"
import { resolvePadding, zeroPadding } from "../../src/layout/padding"
import { FineTree } from "../../src/runtime/fine-tree"
import { append, insert, withTreeContext } from "../../src/runtime/fine-slots"
import { createHost, setHostProp } from "../../src/runtime/host-props"
import { signal } from "../../src/runtime/reactive"
import { remainingScroll, wheelDistance } from "../../src/runtime/scroll"
import { createDefaultSharedSceneBackend } from "../../src/runtime/scene-wasm"
import {
  CommandRingWriter, decodeF32Bits, f32Bits, f32Ceil,
  type SharedSceneBackend,
} from "../../src/runtime/shared-scene-bridge"
import {
  prebakeStaticBlockB, reconcileTopoChildren, runSharedBackendLayout, runSharedOverlayLayout,
  syncNodeProps, tryDirectWriteSharedLayoutProp,
} from "../../src/runtime/shared-layout-sync"
import {
  HG_BOUNDS_H, HG_BOUNDS_W, HG_BOUNDS_X, HG_BOUNDS_Y, HL_LAYOUT_FLAGS, NULL_HANDLE,
  SOA_GEO_STRIDE, SOA_LAYOUT_STRIDE, SOA_TOPO_STRIDE, TOPO_FIRST_CHILD, TOPO_NEXT_SIBLING,
  soaHandleChunk, soaHandleSlot,
} from "../../src/runtime/soa-store"
import { clonePropsWithStyle, createHostNode, type HostNode, type OverlayNode } from "../../src/runtime/tree-nodes"
import { createSpec, isContainer, type Alignment, type Bounds, type HostSpec, type Justify, type LayersAlignment } from "../../src/runtime/views"
import { headlessText } from "../../../testing/src/text"

// ─────────────────────────────────────────────────────────────────────────────
// Formal Model #45: LayoutSyncStateMachine
// Exhaustive BFS + targeted negative ablation controls over the unified 4-phase
// layout sync pipeline (`PlanSync` -> `SyncGraph` -> `TickAndResolveIslands` -> `MirrorAndCommit`)
// shared by `runSharedBackendLayout` and `runSharedOverlayLayout`.
//
// Invariants verified:
// LS-1 (NoStaleTopoCommit):
//   WarmSync never ticks Rust with duplicate-handle aliases or drifted container
//   topology in `dirtyNodes`; both strictly escalate to ColdSync.
// LS-2 (FlushBeforeBatchAlloc):
//   Deferred `CMD_FREE_NODE` words in `cmd` are always flushed BEFORE calling
//   `allocNodesBatch`, preventing leaked 48 KiB SoA chunks during churn.
// LS-3 (BoundedTicksAndCleanCmd):
//   Every layout run terminates in `<= 3` ticks (`0` on exact overlay WarmSkip,
//   `1..3` otherwise) and always resets `cmdPending` to `false` on exit.
// LS-4 (ZeroUnmirroredGeometry):
//   After any non-skip layout run, `fullSyncNeeded === false`, `dirty` sets are
//   cleared, `unmirroredChanges === false`, and `scrollContentDrifted === false`.
// LS-5 (WarmSkipExact):
//   Overlay `WarmSkip` (`passes === 0`) occurs iff `!fullSyncNeeded`, `rootAlive`,
//   all dirty channels are empty, and overlay params match bitwise.
// LS-6 (LivenessConvergesToSettled):
//   From any reachable dirty/cold/drifted state, the state machine reaches a
//   clean settled state (`settled === true`) under fair execution.
// ─────────────────────────────────────────────────────────────────────────────

type DirtyTopoKind = "none" | "clean" | "alias"
type DirtyNodeKind = "none" | "scalar" | "topoDrift"

interface LayoutSyncState {
  readonly fullSyncNeeded: boolean
  readonly rootAlive: boolean
  readonly dirtyTopo: DirtyTopoKind
  readonly dirtyNodes: DirtyNodeKind
  readonly dirtyIslands: boolean
  readonly pendingFreeInCmd: boolean
  readonly overlayParamsChanged: boolean
  readonly needMeasureCount: 0 | 1 | 2
  readonly unmirroredChanges: boolean
  readonly scrollContentDrifted: boolean
}

type LayoutSyncEvent =
  | "mutateScalarProp"
  | "mutateTopoClean"
  | "mutateTopoAlias"
  | "mutateTopoDrift"
  | "mutateIsland"
  | "queueDeferredFree"
  | "changeOverlayParams"
  | "scrollContentGrows"
  | "invalidateRoot"
  | "runMainLayout"
  | "runOverlayLayout"

interface LayoutSyncResult {
  readonly state: LayoutSyncState
  readonly mode: "idle" | "warmSkip" | "warmSync" | "coldSync"
  readonly passes: 0 | 1 | 2 | 3
  readonly leakedChunkOnAlloc: boolean
  readonly committedStaleTopo: boolean
}

function stepLayoutSync(s: LayoutSyncState, ev: LayoutSyncEvent): LayoutSyncResult {
  const idle = (next: LayoutSyncState): LayoutSyncResult => ({
    state: next,
    mode: "idle",
    passes: 0,
    leakedChunkOnAlloc: false,
    committedStaleTopo: false,
  })
  switch (ev) {
    case "mutateScalarProp":
      return idle({ ...s, dirtyNodes: s.dirtyNodes === "topoDrift" ? "topoDrift" : "scalar" })
    case "mutateTopoClean":
      return idle({ ...s, dirtyTopo: s.dirtyTopo === "alias" ? "alias" : "clean" })
    case "mutateTopoAlias":
      return idle({ ...s, dirtyTopo: "alias" })
    case "mutateTopoDrift":
      return idle({ ...s, dirtyNodes: "topoDrift" })
    case "mutateIsland":
      return idle({ ...s, dirtyIslands: true, needMeasureCount: s.needMeasureCount === 0 ? 1 : 2 })
    case "queueDeferredFree":
      return idle({ ...s, pendingFreeInCmd: true })
    case "changeOverlayParams":
      return idle({ ...s, overlayParamsChanged: true })
    case "scrollContentGrows":
      return idle({ ...s, scrollContentDrifted: true })
    case "invalidateRoot":
      return idle({ ...s, rootAlive: false, fullSyncNeeded: true })
    case "runMainLayout":
    case "runOverlayLayout": {
      const isOverlay = ev === "runOverlayLayout"
      // Phase 1: PlanSync
      let coldSync = s.fullSyncNeeded || !s.rootAlive
      if (!coldSync && s.dirtyTopo === "alias") coldSync = true
      if (!coldSync && s.dirtyNodes === "topoDrift") coldSync = true

      // Overlay O(1) WarmSkip (Invariant I-L3)
      const hasDirty = s.dirtyTopo !== "none" || s.dirtyNodes !== "none" || s.dirtyIslands
      if (isOverlay && !coldSync && !hasDirty && !s.overlayParamsChanged && !s.scrollContentDrifted) {
        return {
          state: { ...s, pendingFreeInCmd: false },
          mode: "warmSkip",
          passes: 0,
          leakedChunkOnAlloc: false,
          committedStaleTopo: false,
        }
      }

      // Phase 2: SyncGraph (Invariant I-H1: flush pending frees BEFORE batchAlloc)
      const needsAlloc = coldSync || s.dirtyTopo === "clean"
      let pendingFree = s.pendingFreeInCmd
      if (needsAlloc && pendingFree) {
        // Flush deferred CMD_FREE_NODE before allocNodesBatch!
        pendingFree = false
      }
      // Phase 3: Bounded island ticks (1 initial + up to 2 measure retries <= 3)
      const passes = (1 + s.needMeasureCount) as 1 | 2 | 3
      // Every tick resets cmd cleanly
      pendingFree = false
      // Phase 4: MirrorAndCommit
      return {
        state: {
          fullSyncNeeded: false,
          rootAlive: true,
          dirtyTopo: "none",
          dirtyNodes: "none",
          dirtyIslands: false,
          pendingFreeInCmd: pendingFree,
          overlayParamsChanged: isOverlay ? false : s.overlayParamsChanged,
          needMeasureCount: 0,
          unmirroredChanges: false,
          scrollContentDrifted: false,
        },
        mode: coldSync ? "coldSync" : "warmSync",
        passes,
        leakedChunkOnAlloc: false,
        committedStaleTopo: false,
      }
    }
  }
}

test("LayoutSyncStateMachine (Model #45): exhaustive BFS verifies ColdSync escalation, flush-before-alloc, bounded ticks, mirror completeness, and overlay warm-skip", () => {
  const events: readonly LayoutSyncEvent[] = [
    "mutateScalarProp",
    "mutateTopoClean",
    "mutateTopoAlias",
    "mutateTopoDrift",
    "mutateIsland",
    "queueDeferredFree",
    "changeOverlayParams",
    "scrollContentGrows",
    "invalidateRoot",
    "runMainLayout",
    "runOverlayLayout",
  ]

  const report = modelCheck<LayoutSyncState, LayoutSyncEvent, LayoutSyncResult>({
    name: "LayoutSyncStateMachine",
    initial: {
      fullSyncNeeded: true,
      rootAlive: false,
      dirtyTopo: "none",
      dirtyNodes: "none",
      dirtyIslands: false,
      pendingFreeInCmd: false,
      overlayParamsChanged: false,
      needMeasureCount: 0,
      unmirroredChanges: false,
      scrollContentDrifted: false,
    },
    key: s =>
      `${Number(s.fullSyncNeeded)}|${Number(s.rootAlive)}|${s.dirtyTopo}|${s.dirtyNodes}|` +
      `${Number(s.dirtyIslands)}|${Number(s.pendingFreeInCmd)}|${Number(s.overlayParamsChanged)}|` +
      `${s.needMeasureCount}|${Number(s.unmirroredChanges)}|${Number(s.scrollContentDrifted)}`,
    events: () => events,
    step: stepLayoutSync,
    invariants: [
      {
        name: "LS-4_SettledTreeNeverHoldsUnmirroredGeometry",
        check: s => !s.unmirroredChanges,
        fault: (from, ev, res) =>
          (ev === "runMainLayout" || ev === "runOverlayLayout") && res.mode === "warmSync" && from.dirtyTopo === "clean"
            ? { ...res, state: { ...res.state, unmirroredChanges: true } }
            : undefined,
      },
    ],
    transitionInvariants: [
      {
        name: "LS-1_NoStaleTopoCommit",
        check: (from, ev, res) => {
          if (ev !== "runMainLayout" && ev !== "runOverlayLayout") return true
          if (res.committedStaleTopo) return "committed stale container topology"
          if ((from.dirtyTopo === "alias" || from.dirtyNodes === "topoDrift") && res.mode !== "coldSync") {
            return "failed to escalate alias/topo-drift to coldSync"
          }
          return true
        },
        fault: (from, ev, res) =>
          ev === "runMainLayout" && !from.fullSyncNeeded && from.rootAlive && from.dirtyNodes === "topoDrift"
            ? { ...res, mode: "warmSync", committedStaleTopo: true }
            : undefined,
      },
      {
        name: "LS-2_FlushBeforeBatchAlloc",
        check: (_from, _ev, res) => !res.leakedChunkOnAlloc,
        fault: (from, ev, res) =>
          ev === "runMainLayout" && from.pendingFreeInCmd && (from.fullSyncNeeded || from.dirtyTopo === "clean")
            ? { ...res, leakedChunkOnAlloc: true }
            : undefined,
      },
      {
        name: "LS-3_BoundedTicksAndCleanCmd",
        check: (_from, ev, res) => {
          if (ev !== "runMainLayout" && ev !== "runOverlayLayout") return true
          return res.passes >= 0 && res.passes <= 3 && !res.state.pendingFreeInCmd
        },
        fault: (from, ev, res) =>
          ev === "runMainLayout" && from.pendingFreeInCmd
            ? { ...res, state: { ...res.state, pendingFreeInCmd: true } }
            : undefined,
      },
      {
        name: "LS-4_ScrollContentSyncedAfterLayout",
        check: (_from, ev, res) =>
          (ev !== "runMainLayout" && ev !== "runOverlayLayout") || !res.state.scrollContentDrifted,
        fault: (from, ev, res) =>
          ev === "runMainLayout" && from.scrollContentDrifted && res.mode === "warmSync"
            ? { ...res, state: { ...res.state, scrollContentDrifted: true } }
            : undefined,
      },
      {
        name: "LS-5_WarmSkipExact",
        check: (from, ev, res) => {
          if (ev !== "runOverlayLayout") return true
          const canSkip = !from.fullSyncNeeded && from.rootAlive &&
            from.dirtyTopo === "none" && from.dirtyNodes === "none" && !from.dirtyIslands &&
            !from.overlayParamsChanged && !from.scrollContentDrifted
          return canSkip ? (res.mode === "warmSkip" && res.passes === 0) : (res.mode !== "warmSkip" && res.passes >= 1)
        },
        fault: (from, ev, res) =>
          ev === "runOverlayLayout" && !from.fullSyncNeeded && from.rootAlive && from.overlayParamsChanged
            ? { ...res, mode: "warmSkip", passes: 0 }
            : undefined,
      },
    ],
    liveness: [
      {
        name: "LS-6_LivenessConvergesToSettled",
        goal: s =>
          !s.fullSyncNeeded && s.rootAlive && s.dirtyTopo === "none" && s.dirtyNodes === "none" &&
          !s.dirtyIslands && !s.pendingFreeInCmd && !s.scrollContentDrifted && !s.overlayParamsChanged,
        fair: (s, ev) => (s.overlayParamsChanged ? ev === "runOverlayLayout" : ev === "runMainLayout"),
        fault: (from, ev, res) =>
          (ev === "runMainLayout" || ev === "runOverlayLayout") && from.fullSyncNeeded
            ? { ...res, state: { ...res.state, fullSyncNeeded: true } }
            : undefined,
      },
    ],
  })

  expect(report.states).toBeGreaterThan(200)
  expect(report.controls.length).toBe(7)
})

// ─────────────────────────────────────────────────────────────────────────────
// Formal Model #46: DirectInteractionLifecycle
// Exhaustive BFS + negative ablation controls over single-authority DirectInteraction:
// - DI-1 (DisposedBackendBlocksAllQueries): after `dispose`, `locate`/`hit`/`a11y`/`scroll` return empty/false.
// - DI-2 (LocateOffscreenReturnsZeroBox): locating an offscreen/unindexed node returns inside=false & zero box (never stale JS bounds).
// - DI-3 (ScrollStrictlyOwnedByCoordinator): scroll mutates offset iff coordinator has a live entry for the scroll node.
// - DI-4 (ConnectionsZeroWorkWhenEmpty): `publishConnections` does zero reposition work when `connections === 0` and disposes cleanly on unmount/dispose.
// ─────────────────────────────────────────────────────────────────────────────

interface InteractionLifecycleState {
  readonly backendDisposed: boolean
  readonly nodeIndexed: boolean
  readonly scrollRegistered: boolean
  readonly connectionCount: 0 | 1
  readonly scrollOffset: 0 | 1
}

type InteractionLifecycleEvent =
  | "paintIndexNode"
  | "clipOffscreen"
  | "registerScroll"
  | "unmountScroll"
  | "mountConnection"
  | "unmountConnection"
  | "locate"
  | "scrollWheel"
  | "publishConnections"
  | "queryA11y"
  | "disposeScene"

interface InteractionLifecycleResult {
  readonly state: InteractionLifecycleState
  readonly locatedInside: boolean
  readonly usedJsBoundsFallback: boolean
  readonly scrollMutated: boolean
  readonly usedManualScrollFallback: boolean
  readonly a11yAllowed: boolean
  readonly connectionWork: boolean
}

function stepInteractionLifecycle(
  s: InteractionLifecycleState,
  ev: InteractionLifecycleEvent,
): InteractionLifecycleResult {
  const base: InteractionLifecycleResult = {
    state: s,
    locatedInside: false,
    usedJsBoundsFallback: false,
    scrollMutated: false,
    usedManualScrollFallback: false,
    a11yAllowed: false,
    connectionWork: false,
  }
  switch (ev) {
    case "paintIndexNode":
      return s.backendDisposed ? base : { ...base, state: { ...s, nodeIndexed: true } }
    case "clipOffscreen":
      return { ...base, state: { ...s, nodeIndexed: false } }
    case "registerScroll":
      return s.backendDisposed ? base : { ...base, state: { ...s, scrollRegistered: true } }
    case "unmountScroll":
      return { ...base, state: { ...s, scrollRegistered: false } }
    case "mountConnection":
      return s.backendDisposed ? base : { ...base, state: { ...s, connectionCount: 1 } }
    case "unmountConnection":
      return { ...base, state: { ...s, connectionCount: 0 } }
    case "locate":
      if (s.backendDisposed || !s.nodeIndexed) return base
      return { ...base, locatedInside: true }
    case "scrollWheel":
      if (s.backendDisposed || !s.scrollRegistered) return base
      return { ...base, state: { ...s, scrollOffset: 1 }, scrollMutated: true }
    case "publishConnections":
      if (s.backendDisposed || s.connectionCount === 0) return base
      return { ...base, connectionWork: true }
    case "queryA11y":
      if (s.backendDisposed || !s.nodeIndexed) return base
      return { ...base, a11yAllowed: true }
    case "disposeScene":
      return {
        ...base,
        state: {
          backendDisposed: true,
          nodeIndexed: false,
          scrollRegistered: false,
          connectionCount: 0,
          scrollOffset: s.scrollOffset,
        },
      }
  }
}

test("DirectInteractionLifecycle (Model #46): exhaustive BFS verifies disposed guard, zero JS bounds fallback, coordinator-only scroll, and empty-connection skip", () => {
  const events: readonly InteractionLifecycleEvent[] = [
    "paintIndexNode",
    "clipOffscreen",
    "registerScroll",
    "unmountScroll",
    "mountConnection",
    "unmountConnection",
    "locate",
    "scrollWheel",
    "publishConnections",
    "queryA11y",
    "disposeScene",
  ]

  const report = modelCheck<InteractionLifecycleState, InteractionLifecycleEvent, InteractionLifecycleResult>({
    name: "DirectInteractionLifecycle",
    initial: {
      backendDisposed: false,
      nodeIndexed: false,
      scrollRegistered: false,
      connectionCount: 0,
      scrollOffset: 0,
    },
    key: s =>
      `${Number(s.backendDisposed)}|${Number(s.nodeIndexed)}|${Number(s.scrollRegistered)}|` +
      `${s.connectionCount}|${s.scrollOffset}`,
    events: () => events,
    step: stepInteractionLifecycle,
    invariants: [
      {
        name: "DI-1_DisposedSceneHoldsNoLiveIndexOrConnections",
        check: s => !s.backendDisposed || (!s.nodeIndexed && !s.scrollRegistered && s.connectionCount === 0),
        fault: (from, ev, res) =>
          ev === "disposeScene" && from.connectionCount === 1
            ? { ...res, state: { ...res.state, connectionCount: 1 } }
            : undefined,
      },
    ],
    transitionInvariants: [
      {
        name: "DI-2_LocateNeverUsesJsBoundsFallback",
        check: (from, ev, res) => {
          if (ev !== "locate") return true
          if (res.usedJsBoundsFallback) return "used JS node.bounds fallback"
          return (!from.backendDisposed && from.nodeIndexed) ? res.locatedInside : !res.locatedInside
        },
        fault: (from, ev, res) =>
          ev === "locate" && !from.backendDisposed && !from.nodeIndexed
            ? { ...res, usedJsBoundsFallback: true }
            : undefined,
      },
      {
        name: "DI-3_ScrollStrictlyOwnedByCoordinator",
        check: (from, ev, res) => {
          if (ev !== "scrollWheel") return true
          if (res.usedManualScrollFallback) return "used manual scroll fallback"
          return (!from.backendDisposed && from.scrollRegistered) ? res.scrollMutated : !res.scrollMutated
        },
        fault: (from, ev, res) =>
          ev === "scrollWheel" && !from.backendDisposed && !from.scrollRegistered
            ? { ...res, scrollMutated: true, usedManualScrollFallback: true }
            : undefined,
      },
      {
        name: "DI-4_ConnectionsZeroWorkWhenEmpty",
        check: (from, ev, res) =>
          ev !== "publishConnections" || from.connectionCount > 0 || !res.connectionWork,
        fault: (from, ev, res) =>
          ev === "publishConnections" && !from.backendDisposed && from.connectionCount === 0
            ? { ...res, connectionWork: true }
            : undefined,
      },
      {
        name: "DI-5_DisposedBackendBlocksA11y",
        check: (from, ev, res) => ev !== "queryA11y" || !from.backendDisposed || !res.a11yAllowed,
        fault: (from, ev, res) =>
          ev === "queryA11y" && from.backendDisposed
            ? { ...res, a11yAllowed: true }
            : undefined,
      },
    ],
  })

  expect(report.states).toBeGreaterThan(10)
  expect(report.controls.length).toBe(5)
})

// ─────────────────────────────────────────────────────────────────────────────
// Deterministic PRNG for Property Tests
// ─────────────────────────────────────────────────────────────────────────────

function createRng(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s / 0x100000000
  }
}

function readBlockBWords(backend: SharedSceneBackend, handle: number): Uint32Array {
  const views = backend.chunkViews(soaHandleChunk(handle))
  const base = soaHandleSlot(handle) * SOA_LAYOUT_STRIDE
  const out = new Uint32Array(SOA_LAYOUT_STRIDE)
  for (let i = 0; i < HL_LAYOUT_FLAGS; i++) {
    out[i] = f32Bits(views.layoutF32[base + i])
  }
  out[HL_LAYOUT_FLAGS] = views.layoutU32[base + HL_LAYOUT_FLAGS]
  return out
}

// ─────────────────────────────────────────────────────────────────────────────
// Property Test 1: Block B Tri-Path Bitwise Equivalence
//   `prebakeStaticBlockB` === `tryDirectWriteSharedLayoutProp` === `syncNodeProps`
// ─────────────────────────────────────────────────────────────────────────────

test("Property (I-B1): prebakeStaticBlockB, tryDirectWriteSharedLayoutProp, and syncNodeProps are bitwise-identical across all eligible kinds & mutations", () => {
  const rng = createRng(0x5a17b001)
  const kinds = ["col", "row", "layers", "rect", "spacer", "text"] as const
  const aligns: readonly (Alignment | undefined)[] = [undefined, "start", "center", "end", "stretch"]
  const justifies: readonly (Justify | undefined)[] = [undefined, "start", "center", "end", "between", "around", "evenly"]
  const layerAligns: readonly (LayersAlignment | undefined)[] = [
    undefined, "topStart", "topCenter", "topEnd", "centerStart", "center", "centerEnd", "bottomStart", "bottomCenter", "bottomEnd",
  ]
  const optDims = [undefined, 0, 12, 48.5, 120, -5, Number.NaN] as const

  const backend = createDefaultSharedSceneBackend()
  const refBackend = createDefaultSharedSceneBackend()
  const scratchTree = new FineTree()
  const outF32 = new Float32Array(SOA_LAYOUT_STRIDE)
  const outFlags = new Uint32Array(1)

  for (let trial = 0; trial < 200; trial++) {
    const kind = kinds[Math.floor(rng() * kinds.length)]
    const props: Record<string, unknown> = {}
    const pick = <T,>(arr: readonly T[]): T => arr[Math.floor(rng() * arr.length)]

    props.width = pick(optDims)
    props.height = pick(optDims)
    props.minWidth = pick(optDims)
    props.maxWidth = pick(optDims)
    props.minHeight = pick(optDims)
    props.maxHeight = pick(optDims)
    props.gap = pick([undefined, 0, 4, 8.5, -2])
    props.columnGap = pick([undefined, 0, 6])
    props.rowGap = pick([undefined, 0, 10])
    props.padding = pick([undefined, 0, 8, { top: 2, right: 4, bottom: 6, left: 8 }])
    props.grow = pick([undefined, 0, 1, 2.5])
    props.shrink = pick([undefined, 0, 1])
    props.alignSelf = pick(aligns)
    props.justifySelf = pick(aligns)
    props.layoutRole = pick([undefined, "seam"])
    props.sizing = pick([undefined, "overlay"])
    if (kind === "layers") props.alignment = pick(layerAligns)
    else {
      props.align = pick(aligns)
      props.justify = pick(justifies)
    }
    if (kind === "row") props.wrap = rng() < 0.5
    if (kind === "spacer") props.minLength = pick([undefined, 0, 16])
    if (kind === "text") props.text = "hello"

    const spec = { kind, props } as unknown as HostSpec
    const pad = isContainer(spec)
      ? resolvePadding(props as { padding?: number | { top?: number; right?: number; bottom?: number; left?: number } })
      : zeroPadding
    const baked = prebakeStaticBlockB(spec, pad, outF32, outFlags, 0)
    expect(baked.ok).toBe(true)

    const refCmd = new CommandRingWriter(64)
    const node = withTreeContext(scratchTree, undefined, () => createHost(kind, props as never))
    const h = syncNodeProps(node, refBackend, baked.isIsland, refCmd, "invalidate")
    const syncedWords = readBlockBWords(refBackend, h)

    for (let i = 0; i < HL_LAYOUT_FLAGS; i++) {
      expect(f32Bits(outF32[i])).toBe(syncedWords[i])
    }
    expect(outFlags[0]).toBe(syncedWords[HL_LAYOUT_FLAGS])
    refBackend.freeNode(h)
  }
  scratchTree.dispose()

  // Test direct-write mutations vs full syncNodeProps on a live FineTree
  const tree = new FineTree()
  tree.attachSharedBackend(backend)
  let box!: HostNode
  let row!: HostNode
  let spacer!: HostNode
  let layers!: HostNode
  tree.mount(() => {
    box = createHost("rect", { width: 40, height: 20 })
    spacer = createHost("spacer", { minLength: 8 })
    row = createHost("row", { gap: 4, padding: 6, align: "center", justify: "between" })
    layers = createHost("layers", { alignment: "topEnd" })
    append(row, box, spacer)
    append(layers, row)
    return layers
  })
  runSharedBackendLayout(tree.root, 400, 300, backend, tree.dirtyPaint, tree.sharedCutover!, headlessText, 1)

  const mutations: readonly [HostNode, string, unknown][] = [
    [box, "width", 88.25],
    [box, "height", undefined],
    [box, "minWidth", 10],
    [box, "maxWidth", 200],
    [box, "minHeight", 5],
    [box, "maxHeight", Number.NaN],
    [box, "grow", 2],
    [box, "shrink", 0],
    [box, "alignSelf", "end"],
    [box, "justifySelf", "center"],
    [row, "padding", { top: 1, right: 2, bottom: 3, left: 4 }],
    [row, "columnGap", 12],
    [row, "rowGap", 7],
    [row, "wrap", true],
    [row, "align", "stretch"],
    [row, "justify", "evenly"],
    [spacer, "minLength", 24],
    [spacer, "grow", undefined],
    [layers, "alignment", "bottomStart"],
  ]

  for (const [target, key, val] of mutations) {
    setHostProp(target, key, val, tree)
    const ok = tryDirectWriteSharedLayoutProp(target, key, val, tree.sharedCutover)
    expect(ok).toBe(true)
    const directWords = readBlockBWords(backend, target.sharedHandle!)

    // Compare against a fresh full syncNodeProps into refBackend
    const refH = syncNodeProps(target, refBackend, false, new CommandRingWriter(64), "invalidate", undefined, new Map())
    const fullWords = readBlockBWords(refBackend, refH)
    expect(Array.from(directWords)).toEqual(Array.from(fullWords))
    refBackend.freeNode(refH)
  }

  // Ineligible direct writes MUST return false and leave Block B bitwise untouched
  const beforePct = readBlockBWords(backend, box.sharedHandle!)
  expect(tryDirectWriteSharedLayoutProp(box, "width", "50%", tree.sharedCutover)).toBe(false)
  expect(tryDirectWriteSharedLayoutProp(box, "unknownProp", 42, tree.sharedCutover)).toBe(false)
  expect(Array.from(readBlockBWords(backend, box.sharedHandle!))).toEqual(Array.from(beforePct))

  tree.dispose()
  backend.dispose()
  refBackend.dispose()
})

// ─────────────────────────────────────────────────────────────────────────────
// Property Test 2: Unified Algebraic Primitives (`f32Ceil`, `envelopeBox`, `remainingScroll`, `clonePropsWithStyle`)
// ─────────────────────────────────────────────────────────────────────────────

test("Property: unified f32 bit ops, envelopeBox monoid, remainingScroll, and clonePropsWithStyle obey all algebraic laws", () => {
  const rng = createRng(0x1337c0de)

  // 1. f32Ceil minimal upward rounding + decodeF32Bits roundtrip
  const edges = [0, -0, 1e-7, 0.1, 1 / 3, Math.PI, 100.000001, 4096.0002, 1e20]
  for (const x of edges) {
    const c = f32Ceil(x)
    expect(c).toBeGreaterThanOrEqual(x)
    expect(Math.fround(c)).toBe(c)
    if (c > 0) {
      expect(decodeF32Bits(f32Bits(c) - 1)).toBeLessThan(x)
    }
  }
  for (let i = 0; i < 400; i++) {
    const x = rng() * Math.pow(10, Math.floor(rng() * 8) - 2)
    const c = f32Ceil(x)
    expect(c).toBeGreaterThanOrEqual(x)
    expect(Math.fround(c)).toBe(c)
    expect(decodeF32Bits(f32Bits(c))).toBe(c)
    if (c > 0) expect(decodeF32Bits(f32Bits(c) - 1)).toBeLessThan(x)
  }
  expect(Number.isNaN(f32Ceil(-0.001))).toBe(true)
  expect(Number.isNaN(f32Ceil(Number.NaN))).toBe(true)
  expect(Number.isNaN(f32Ceil(Infinity))).toBe(true)

  // 2. envelopeBox monoid laws (identity, commutativity, associativity, idempotence, non-aliasing, covering)
  const randBox = (): Bounds => ({
    x: Math.floor(rng() * 400) - 100,
    y: Math.floor(rng() * 400) - 100,
    width: Math.floor(rng() * 200),
    height: Math.floor(rng() * 200),
  })
  expect(envelopeBox(undefined, undefined)).toBeUndefined()
  for (let i = 0; i < 400; i++) {
    const a = randBox()
    const b = randBox()
    const c = randBox()
    const idL = envelopeBox(undefined, a)!
    const idR = envelopeBox(a, undefined)!
    expect(sameBox(idL, a)).toBe(true)
    expect(sameBox(idR, a)).toBe(true)
    expect(idL).not.toBe(a) // fresh copy, never aliases caller input
    expect(sameBox(envelopeBox(a, a), a)).toBe(true) // idempotence
    const ab = envelopeBox(a, b)!
    const ba = envelopeBox(b, a)!
    expect(sameBox(ab, ba)).toBe(true) // commutativity
    expect(sameBox(envelopeBox(ab, c), envelopeBox(a, envelopeBox(b, c)))).toBe(true) // associativity
    // Covering: contains both inputs
    expect(ab.x).toBeLessThanOrEqual(Math.min(a.x, b.x))
    expect(ab.y).toBeLessThanOrEqual(Math.min(a.y, b.y))
    expect(ab.x + ab.width).toBeGreaterThanOrEqual(Math.max(a.x + a.width, b.x + b.width))
    expect(ab.y + ab.height).toBeGreaterThanOrEqual(Math.max(a.y + a.height, b.y + b.height))
  }

  // 3. remainingScroll & wheelDistance laws
  for (let i = 0; i < 300; i++) {
    const delta = (rng() - 0.5) * 400
    const used = (rng() - 0.5) * 400
    const rem = remainingScroll(delta, used)
    expect(Math.abs(rem)).toBeLessThanOrEqual(Math.abs(delta) + 1e-12)
    if (Math.sign(used) !== Math.sign(delta)) expect(rem).toBe(delta)
    else if (Math.abs(used) >= Math.abs(delta)) expect(rem).toBe(0)
    else expect(rem).toBeCloseTo(delta - used, 10)
  }
  expect(remainingScroll(50, Number.NaN)).toBe(50)
  expect(wheelDistance(3, "line", 200)).toBe(48)
  expect(wheelDistance(1, "page", 240)).toBe(240)
  expect(wheelDistance(Number.NaN, "pixel", 240)).toBe(0)

  // 4. clonePropsWithStyle isolation
  const origStyle = { fill: "#111111", radius: 6 }
  const orig = { width: 100, style: origStyle }
  const cloned = clonePropsWithStyle(orig)
  expect(cloned).not.toBe(orig)
  expect(cloned.style).not.toBe(origStyle)
  ;(cloned.style as Record<string, unknown>).fill = "#ffffff"
  cloned.width = 200
  expect(orig.width).toBe(100)
  expect(origStyle.fill).toBe("#111111")
})

// ─────────────────────────────────────────────────────────────────────────────
// Differential / Integration Test: Unified Main + Overlay + Topo Reconcile Pipeline
// ─────────────────────────────────────────────────────────────────────────────

test("Unified 4-phase layout pipeline: dirty topology, scroll growth, reconcileTopoChildren, and overlay warm-skip", () => {
  const backend = createDefaultSharedSceneBackend()
  const tree = new FineTree()
  tree.attachSharedBackend(backend)

  let list!: HostNode
  let scroll!: HostNode
  let itemA!: HostNode
  let itemB!: HostNode
  let itemC!: HostNode
  const showC = signal(false)
  const showB = signal(true)

  tree.mount(() => {
    itemA = createHost("rect", { width: 100, height: 30 })
    itemB = createHost("rect", { width: 100, height: 40 })
    itemC = createHost("rect", { width: 100, height: 50 })
    list = createHost("col", { gap: 4 })
    insert(list, () => {
      const arr: HostNode[] = [itemA]
      if (showB.get()) arr.push(itemB)
      if (showC.get()) arr.push(itemC)
      return arr
    })
    scroll = createHost("scroll", { width: 200, height: 100 })
    append(scroll, list)
    return scroll
  })

  // Cold sync
  const r0 = runSharedBackendLayout(tree.root, 300, 200, backend, tree.dirtyPaint, tree.sharedCutover!, headlessText, 1)
  expect(r0.passes).toBe(1)
  expect(tree.sharedCutover!.main.fullSyncNeeded).toBe(false)
  expect(scroll.contentHeight).toBe(74) // 30 + 4 + 40

  // Dirty topology insert -> ScrollView content grows -> marks globalBoundsChanged without full coldSync
  showC.set(true)
  const r1 = runSharedBackendLayout(tree.root, 300, 200, backend, tree.dirtyPaint, tree.sharedCutover!, headlessText, 1)
  expect(r1.passes).toBe(1)
  expect(scroll.contentHeight).toBe(128) // 30 + 4 + 40 + 4 + 50
  expect(r1.globalBoundsChanged).toBe(true)

  // Verify reconcileTopoChildren idempotence + exact mutation
  const cmd = new CommandRingWriter(64)
  const lh = list.sharedHandle!
  expect(reconcileTopoChildren(lh, [itemA.sharedHandle!, itemB.sharedHandle!, itemC.sharedHandle!], backend, cmd)).toBe(false)
  expect(cmd.length).toBe(0)
  // Reorder via reconcileTopoChildren
  expect(reconcileTopoChildren(lh, [itemC.sharedHandle!, itemA.sharedHandle!, itemB.sharedHandle!], backend, cmd)).toBe(true)
  expect(cmd.length).toBeGreaterThan(0)
  backend.commitCommands!(cmd.words, cmd.length)
  cmd.reset()
  const first = backend.chunkViews(soaHandleChunk(lh)).topo[soaHandleSlot(lh) * SOA_TOPO_STRIDE + TOPO_FIRST_CHILD]
  expect(first).toBe(itemC.sharedHandle!)
  const second = backend.chunkViews(soaHandleChunk(first)).topo[soaHandleSlot(first) * SOA_TOPO_STRIDE + TOPO_NEXT_SIBLING]
  expect(second).toBe(itemA.sharedHandle!)

  // Remove itemB and verify clean convergence
  showB.set(false)
  runSharedBackendLayout(tree.root, 300, 200, backend, tree.dirtyPaint, tree.sharedCutover!, headlessText, 1)
  expect(scroll.contentHeight).toBe(84) // 30 + 4 + 50

  // Overlay pipeline: cold -> exact warm-skip (passes === 0) -> param change (passes === 1)
  const ovRoot = createHostNode(createSpec("col", { align: "stretch" }))
  const ovPanel = createHostNode(createSpec("rect", {}))
  const ovBackdrop = createHostNode(createSpec("rect", { sizing: "matchParent", pointerEvents: "none" }))
  const ov: OverlayNode = {
    kind: "overlay",
    spec: { kind: "overlay", props: { open: true, placement: { kind: "center" } } },
    root: ovRoot,
    panel: ovPanel,
    backdrop: ovBackdrop,
    children: [ovRoot, ovPanel, ovBackdrop],
  }
  ovRoot.overlay = ovPanel.overlay = ovBackdrop.overlay = ov
  ovRoot.owner = ovPanel.owner = ovBackdrop.owner = ov
  let ovCard!: HostNode
  withTreeContext(tree, ov, () => {
    ovCard = createHost("rect", { width: 120, height: 60 })
    append(ov.root, ovCard)
  })
  const cut = tree.sharedCutover!
  const jsLayout = createLayout(1, tree.dirtyPaint, headlessText, tree.layoutValues, tree.layoutCache, backend)
  const vp: Bounds = { x: 0, y: 0, width: 400, height: 300 }

  const ov0 = runSharedOverlayLayout(ov, vp, { kind: "center" }, undefined, backend, tree.dirtyPaint, cut, headlessText, 1, jsLayout, false, tree.layoutValues)
  expect(ov0.passes).toBe(1)
  expect(ov0.layoutChanged).toBe(true)
  expect(ov0.panelBounds).toEqual({ x: 140, y: 120, width: 120, height: 60 })

  const ov1 = runSharedOverlayLayout(ov, vp, { kind: "center" }, undefined, backend, tree.dirtyPaint, cut, headlessText, 1, jsLayout, false, tree.layoutValues)
  expect(ov1.passes).toBe(0)
  expect(ov1.layoutChanged).toBe(false)

  const ov2 = runSharedOverlayLayout(ov, { x: 0, y: 0, width: 500, height: 300 }, { kind: "center" }, undefined, backend, tree.dirtyPaint, cut, headlessText, 1, jsLayout, false, tree.layoutValues)
  expect(ov2.passes).toBe(1)
  expect(ov2.panelBounds).toEqual({ x: 190, y: 120, width: 120, height: 60 })

  // Verify Block C mirrored bounds on ovCard
  const cv = backend.chunkViews(soaHandleChunk(ovCard.sharedHandle!))
  const cb = soaHandleSlot(ovCard.sharedHandle!) * SOA_GEO_STRIDE
  expect({
    x: cv.geoF32[cb + HG_BOUNDS_X],
    y: cv.geoF32[cb + HG_BOUNDS_Y],
    width: cv.geoF32[cb + HG_BOUNDS_W],
    height: cv.geoF32[cb + HG_BOUNDS_H],
  }).toEqual(ovCard.bounds)

  cut.disposeOverlayScope(ov, backend)
  tree.dispose()
  backend.dispose()
})
