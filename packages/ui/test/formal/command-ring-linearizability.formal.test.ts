import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { modelCheck } from "./model-checker"
import { createLayout } from "../../src/layout/engine"
import { FineTree } from "../../src/runtime/fine-tree"
import { append } from "../../src/runtime/fine-slots"
import { createHost } from "../../src/runtime/host-props"
import {
  CMD_FREE_NODE, CMD_SET_ISLAND_METRICS, CommandRingWriter, encodeCmdHeader, hostKindCode,
  SCENE_EVENT_BOUNDS_CHANGED, SCENE_EVENT_STRIDE_WORDS, type SharedSceneBackend,
} from "../../src/runtime/shared-scene-bridge"
import { SOA_DIRTY_LAYOUT } from "../../src/runtime/soa-store"
import { runSharedBackendLayout } from "../../src/runtime/shared-layout-cutover"
import type { HostNode } from "../../src/runtime/tree-nodes"
import { headlessText } from "../../../testing/src/text"
import { WasmSceneCore } from "../../../web/src/scene-wasm"
import { NativeSceneCore } from "../../../native/src/platform/scene-core"

// ─────────────────────────────────────────────────────────────────────────────
// Formal Model #34: CommandRingLinearizability (Phase S8-0)
// Exhaustive BFS + negative ablation controls over the zero-alloc TypedArray
// CommandRing + BatchAlloc + Zero-Copy EventRingBacking protocol:
//
// Invariants verified:
// S8-0.1 (CommandLinearizability):
//   Committed CommandRing batches leave the store bit-identical to sequential
//   scalar execution (`linearized === true`).
// S8-0.2 (MalformedAndStaleCommandIsolation):
//   Stale handles, unknown opcodes, or truncated trailing words are safely
//   skipped without corrupting live nodes or throwing.
// S8-0.3 (DeferredFreeLeakFreedom):
//   Queued `CMD_FREE_NODE` entries flush unconditionally on `commitAndTick`
//   and teardown (`dispose`), guaranteeing `liveHandles === 0 && deferredFrees === 0`.
// S8-0.4 (EventRingBackingGenerationSafety):
//   Growing `EventRingBacking` strictly advances `eventGen`; JS refreshes its
//   cached `ExternalArrayBuffer` / linear-memory view whenever `cachedEventGen !== eventGen`
//   before reading `events[0..eventWords]`.
// S8-0.5 (FlushBeforeBatchAllocSlotReuse):
//   Batch allocation flushes queued deferred frees BEFORE allocating new handles
//   so mount/unmount churn reuses slots without unbounded chunk growth.
// ─────────────────────────────────────────────────────────────────────────────

interface CommandRingState {
  readonly disposed: boolean
  readonly liveHandles: number // 0..2
  readonly deferredFrees: number // 0..2
  readonly pendingCmds: number // 0..2
  readonly hasMalformed: boolean
  readonly chunksUsed: number // 1..2
  readonly eventGen: number // 1..2
  readonly cachedEventGen: number // 1..2
  readonly linearized: boolean
}

type CommandRingEvent =
  | "queueMutation"
  | "queueMalformed"
  | "queueDeferredFree"
  | "batchAlloc"
  | "commitAndTick"
  | "commitAndTickGrowEvents"
  | "dispose"

interface CommandRingResult {
  readonly state: CommandRingState
  readonly skippedMalformed: boolean
  readonly flushedBeforeAlloc: boolean
  readonly readStaleEventView: boolean
  readonly corruptedLiveNode: boolean
}

const initial: CommandRingState = {
  disposed: false,
  liveHandles: 1,
  deferredFrees: 0,
  pendingCmds: 0,
  hasMalformed: false,
  chunksUsed: 1,
  eventGen: 1,
  cachedEventGen: 1,
  linearized: true,
}

function step(state: CommandRingState, event: CommandRingEvent): CommandRingResult {
  const noop = (next: CommandRingState): CommandRingResult => ({
    state: next,
    skippedMalformed: false,
    flushedBeforeAlloc: false,
    readStaleEventView: false,
    corruptedLiveNode: false,
  })

  if (state.disposed) return noop(state)

  switch (event) {
    case "queueMutation":
      return noop({ ...state, pendingCmds: Math.min(2, state.pendingCmds + 1) })
    case "queueMalformed":
      return noop({ ...state, pendingCmds: Math.min(2, state.pendingCmds + 1), hasMalformed: true })
    case "queueDeferredFree":
      if (state.liveHandles <= state.deferredFrees) return noop(state)
      return noop({
        ...state,
        deferredFrees: state.deferredFrees + 1,
        pendingCmds: Math.min(2, state.pendingCmds + 1),
      })
    case "batchAlloc": {
      const hadDeferred = state.deferredFrees > 0
      // Flush deferred frees BEFORE allocating so freed slots are reused (Invariant S8-0.5).
      const liveAfterFlush = Math.max(0, state.liveHandles - state.deferredFrees)
      const nextLive = Math.min(2, liveAfterFlush + 1)
      const nextChunks = nextLive > 2 ? 2 : 1
      return {
        state: {
          ...state,
          liveHandles: nextLive,
          deferredFrees: 0,
          pendingCmds: hadDeferred ? 0 : state.pendingCmds,
          hasMalformed: hadDeferred ? false : state.hasMalformed,
          chunksUsed: nextChunks,
          linearized: true,
        },
        skippedMalformed: hadDeferred && state.hasMalformed,
        flushedBeforeAlloc: hadDeferred,
        readStaleEventView: false,
        corruptedLiveNode: false,
      }
    }
    case "commitAndTick":
    case "commitAndTickGrowEvents": {
      const nextLive = Math.max(0, state.liveHandles - state.deferredFrees)
      const grew = event === "commitAndTickGrowEvents" && state.eventGen < 2
      const nextGen = grew ? state.eventGen + 1 : state.eventGen
      // JS inspects `summary[4] === eventGen` and refreshes view BEFORE reading events.
      const nextCachedGen = nextGen
      return {
        state: {
          ...state,
          liveHandles: nextLive,
          deferredFrees: 0,
          pendingCmds: 0,
          hasMalformed: false,
          eventGen: nextGen,
          cachedEventGen: nextCachedGen,
          linearized: true,
        },
        skippedMalformed: state.hasMalformed,
        flushedBeforeAlloc: false,
        readStaleEventView: nextCachedGen !== nextGen,
        corruptedLiveNode: false,
      }
    }
    case "dispose":
      return noop({
        ...state,
        disposed: true,
        liveHandles: 0,
        deferredFrees: 0,
        pendingCmds: 0,
        hasMalformed: false,
        linearized: true,
      })
  }
}

const EVENTS: readonly CommandRingEvent[] = [
  "queueMutation",
  "queueMalformed",
  "queueDeferredFree",
  "batchAlloc",
  "commitAndTick",
  "commitAndTickGrowEvents",
  "dispose",
]

test("Formal Model #34 (CommandRingLinearizability): exhaustive BFS + negative ablation", () => {
  const report = modelCheck<CommandRingState, CommandRingEvent, CommandRingResult>({
    name: "CommandRingLinearizability",
    initial,
    events: () => EVENTS,
    step,
    key: s =>
      `${s.disposed ? 1 : 0}|${s.liveHandles}|${s.deferredFrees}|${s.pendingCmds}|${s.hasMalformed ? 1 : 0}|` +
      `${s.chunksUsed}|${s.eventGen}|${s.cachedEventGen}|${s.linearized ? 1 : 0}`,
    invariants: [
      {
        name: "S8-0.1 CommittedStateLinearized",
        check: s => s.linearized,
        fault: (from, event, out) =>
          event === "commitAndTick" && !from.disposed && from.pendingCmds > 0
            ? { ...out, state: { ...out.state, linearized: false } }
            : undefined,
      },
      {
        name: "S8-0.3 DisposeDrainsAllHandlesAndFrees",
        check: s => !s.disposed || (s.liveHandles === 0 && s.deferredFrees === 0 && s.pendingCmds === 0),
        fault: (from, event, out) =>
          event === "dispose" && !from.disposed && from.deferredFrees > 0
            ? { ...out, state: { ...out.state, liveHandles: 1, deferredFrees: 1 } }
            : undefined,
      },
      {
        name: "S8-0.4 CachedEventGenMatchesBackingGen",
        check: s => s.cachedEventGen === s.eventGen,
        fault: (from, event, out) =>
          event === "commitAndTickGrowEvents" && !from.disposed && from.eventGen < 2
            ? { ...out, state: { ...out.state, cachedEventGen: from.cachedEventGen } }
            : undefined,
      },
      {
        name: "S8-0.5 ChurnSlotReuseBoundsChunks",
        check: s => s.chunksUsed <= 1,
        fault: (from, event, out) =>
          event === "batchAlloc" && !from.disposed && from.deferredFrees > 0
            ? { ...out, state: { ...out.state, chunksUsed: 2 } }
            : undefined,
      },
    ],
    transitionInvariants: [
      {
        name: "S8-0.2 MalformedAndStaleSafelySkipped",
        check: (from, event, out) =>
          !(event === "commitAndTick" && !from.disposed && from.hasMalformed) ||
          (out.skippedMalformed && !out.corruptedLiveNode),
        fault: (from, event, out) =>
          event === "commitAndTick" && !from.disposed && from.hasMalformed
            ? { ...out, corruptedLiveNode: true }
            : undefined,
      },
      {
        name: "S8-0.4 NeverReadStaleEventRingView",
        check: (_from, _event, out) => !out.readStaleEventView,
        fault: (from, event, out) =>
          event === "commitAndTickGrowEvents" && !from.disposed && from.eventGen < 2
            ? { ...out, readStaleEventView: true }
            : undefined,
      },
      {
        name: "S8-0.5 BatchAllocFlushesDeferredFreesFirst",
        check: (from, event, out) =>
          !(event === "batchAlloc" && !from.disposed && from.deferredFrees > 0) || out.flushedBeforeAlloc,
        fault: (from, event, out) =>
          event === "batchAlloc" && !from.disposed && from.deferredFrees > 0
            ? { ...out, flushedBeforeAlloc: false }
            : undefined,
      },
    ],
    liveness: [
      {
        name: "S8-0-Liveness PendingCommandsDrain",
        when: s => !s.disposed && (s.pendingCmds > 0 || s.deferredFrees > 0),
        goal: s => s.disposed || (s.pendingCmds === 0 && s.deferredFrees === 0),
        fair: (_s, e) => e === "commitAndTick",
        fault: (from, event, out) =>
          event === "commitAndTick" && !from.disposed && from.pendingCmds > 0
            ? { ...out, state: { ...out.state, pendingCmds: from.pendingCmds } }
            : undefined,
      },
    ],
  })

  expect(report.states).toBeGreaterThan(20)
})

// ─────────────────────────────────────────────────────────────────────────────
// Concrete End-to-End Verification on BOTH WasmSceneCore and NativeSceneCore:
// 1. CommandRing vs scalar bitwise linearizability + malformed tail isolation
// 2. Zero per-node FFI calls & bounded chunk reuse across 5x 900-node mount-churn cycles
// 3. EventRingBacking growth > 1024 words zero-copy view refresh safety
// ─────────────────────────────────────────────────────────────────────────────

const wasmBytes = readFileSync(resolve(import.meta.dir, "../../wasm/sunglint-scene-core.wasm"))

const BACKENDS = [
  { name: "WasmSceneCore", create: () => WasmSceneCore.instantiate(wasmBytes) },
  { name: "NativeSceneCore", create: async () => new NativeSceneCore() },
] as const

for (const { name, create } of BACKENDS) {
  test(`[${name}] CommandRing commitAndTick is bitwise-linearizable with scalar API & skips malformed tail`, async () => {
    const batched = await create()
    const scalar = await create()
    try {
      const kinds = new Uint8Array([hostKindCode("col"), hostKindCode("rect"), hostKindCode("text")])
      const bh = new Uint32Array(3)
      expect(batched.allocNodesBatch!(kinds, 3, bh)).toBe(3)
      const sh = [scalar.allocNode("col"), scalar.allocNode("rect"), scalar.allocNode("text")]
      expect(Array.from(bh)).toEqual(sh)

      const writer = new CommandRingWriter(64)
      writer.appendChild(bh[0], bh[1])
      writer.appendChild(bh[0], bh[2])
      writer.setIslandMetrics(bh[2], 96, 96, 18, 96, 18)
      writer.markDirty(bh[1], SOA_DIRTY_LAYOUT)
      // Inject stale handle + unknown opcode + truncated tail (Invariant S8-0.2)
      writer.freeNode(0xdeadbeef)
      const extraBase = writer.length
      const padded = new Uint32Array(extraBase + 4)
      padded.set(writer.words.subarray(0, extraBase), 0)
      padded[extraBase] = encodeCmdHeader(99, 2) // unknown opcode
      padded[extraBase + 1] = 0
      padded[extraBase + 2] = encodeCmdHeader(CMD_SET_ISLAND_METRICS, 6) // truncated: only 2 words left!
      padded[extraBase + 3] = bh[2]

      const tickB = batched.commitAndTick!(padded, padded.length, bh[0], 320, 200, true)
      expect(tickB.commandsExecuted).toBe(4)
      expect(tickB.commandsSkipped).toBe(3)

      scalar.appendChild(sh[0], sh[1])
      scalar.appendChild(sh[0], sh[2])
      scalar.setIslandMetrics!(sh[2], 96, 96, 18, 96, 18)
      scalar.markDirty(sh[1], SOA_DIRTY_LAYOUT)
      const tickS = scalar.tickFrame(sh[0], 320, 200, true)

      expect(tickB.laidOutNodes).toBe(tickS.laidOutNodes)
      expect(tickB.changedBounds).toBe(tickS.changedBounds)
      expect(Array.from(tickB.events)).toEqual(Array.from(tickS.events))

      // Flush deferred frees via commitCommands -> 0 leaked handles
      const freeWriter = new CommandRingWriter(16)
      freeWriter.freeNode(bh[1])
      freeWriter.freeNode(bh[2])
      freeWriter.freeNode(bh[0])
      const fStats = batched.commitCommands!(freeWriter.words, freeWriter.length)
      expect(fStats).toEqual({ executed: 3, skipped: 0 })
      expect(batched.nodeCount).toBe(0)
    } finally {
      batched.dispose()
      scalar.dispose()
    }
  })

  test(`[${name}] 900-node mount-churn uses 0 per-node FFI calls, grows EventRing cleanly, and reuses chunks`, async () => {
    const inner = await create()
    const counts = {
      allocNode: 0,
      freeNode: 0,
      appendChild: 0,
      removeChild: 0,
      markDirty: 0,
      setIslandMetrics: 0,
      allocNodesBatch: 0,
      commitCommands: 0,
      commitAndTick: 0,
    }
    const spy: SharedSceneBackend = {
      get disposed() { return inner.disposed },
      get nodeCount() { return inner.nodeCount },
      get chunkCount() { return inner.chunkCount },
      get viewGeneration() { return inner.viewGeneration },
      allocNode(k) { counts.allocNode++; return inner.allocNode(k) },
      freeNode(h) { counts.freeNode++; return inner.freeNode(h) },
      isAlive(h) { return inner.isAlive(h) },
      appendChild(p, c) { counts.appendChild++; return inner.appendChild(p, c) },
      insertBefore(p, c, b) { return inner.insertBefore(p, c, b) },
      removeChild(p, c) { counts.removeChild++; return inner.removeChild(p, c) },
      markDirty(h, m) { counts.markDirty++; inner.markDirty(h, m) },
      setIslandMetrics(h, iw, mw, mh, fmw, fh) { counts.setIslandMetrics++; return inner.setIslandMetrics(h, iw, mw, mh, fmw, fh) },
      invalidateIslandMetrics(h) { return inner.invalidateIslandMetrics(h) },
      chunkViews(id) { return inner.chunkViews(id) },
      tickFrame(r, vw, vh, f) { return inner.tickFrame(r, vw, vh, f) },
      allocNodesBatch(k, n, out) { counts.allocNodesBatch++; return inner.allocNodesBatch(k, n, out) },
      commitCommands(w, l) { counts.commitCommands++; return inner.commitCommands(w, l) },
      commitAndTick(w, l, r, vw, vh, f) { counts.commitAndTick++; return inner.commitAndTick(w, l, r, vw, vh, f) },
      layoutOverlay(w, l, r, p, out) { return inner.layoutOverlay(w, l, r, p, out) },
      layoutSubtree(w, l, r, p, out) { return inner.layoutSubtree(w, l, r, p, out) },
      emitDrawTables(r) { return inner.emitDrawTables(r) },
      markDirectDrawFullUpload() { inner.markDirectDrawFullUpload() },
      hitTest(x, y, m, out) { return inner.hitTest(x, y, m, out) },
      locateNodePoint(h, x, y, out) { return inner.locateNodePoint(h, x, y, out) },
      queryNodeWorldBounds(h, out) { return inner.queryNodeWorldBounds(h, out) },
      queryOverlayPaintedBounds(out) { return inner.queryOverlayPaintedBounds(out) },
      queryCompositionState(id, out) { return inner.queryCompositionState(id, out) },
      queryNodeSpatial(h, out) { return inner.queryNodeSpatial(h, out) },
      computeNodeSpatial(h, ox, oy, out) { return inner.computeNodeSpatial(h, ox, oy, out) },
      queryRelativeMatrix(n, r, out) { return inner.queryRelativeMatrix(n, r, out) },
      queryDragRegions(out) { return inner.queryDragRegions(out) },
      queryDamageRects(max, out) { return inner.queryDamageRects(max, out) },
      dispose() { inner.dispose() },
    }

    const tree = new FineTree()
    tree.attachSharedBackend(spy)

    const buildRows = (): HostNode => {
      const col = createHost("col", { gap: 2 })
      for (let i = 0; i < 300; i++) {
        const row = createHost("row", { gap: 8 })
        append(row, createHost("rect", { width: 16, height: 16 }), createHost("text", { text: `Row ${i}`, lineHeight: 16 }))
        append(col, row)
      }
      return col
    }

    // 5 full mount/unmount churn cycles of 900+ nodes (forces EventRingBacking growth > 3600 words!)
    for (let cycle = 0; cycle < 5; cycle++) {
      tree.mount(() => buildRows())
      const jsLayout = createLayout(cycle + 1, tree.dirtyPaint, headlessText, tree.layoutValues, tree.layoutCache)
      const res = runSharedBackendLayout(
        tree.root, 1440, 900, spy, tree.dirtyPaint, tree.sharedCutover!, headlessText, cycle + 1, jsLayout,
      )
      expect(res).toBeDefined()
      expect(res!.textLayouts).toBe(300)
      expect(res!.passes).toBe(1)
      expect(inner.nodeCount).toBe(902) // root + col + 300*(row + rect + text)
      // Verify EventRingBacking growth did not truncate or lose bounds on the 300th row!
      const lastRow = tree.root.layoutChildren[0].layoutChildren[299]
      expect(lastRow.bounds.width).toBe(1440)
      expect(lastRow.bounds.height).toBeGreaterThan(0)
    }

    // Strict zero per-node scalar FFI calls across all 4,500+ mounted/unmounted nodes!
    expect(counts.allocNode).toBe(0)
    expect(counts.freeNode).toBe(0)
    expect(counts.appendChild).toBe(0)
    expect(counts.removeChild).toBe(0)
    expect(counts.markDirty).toBe(0)
    expect(counts.setIslandMetrics).toBe(0)
    expect(counts.allocNodesBatch).toBe(5)
    expect(counts.commitAndTick).toBe(5) // 1 pass x 5 cycles (Phase 9-2 cold single-line fast path)

    // Slot reuse across 5 cycles of 902 nodes keeps chunk count bounded at ceil(902 / 256) === 4!
    expect(inner.chunkCount).toBe(4)

    // Dispose flushes all deferred frees cleanly (Invariant S8-0.3)
    tree.dispose()
    expect(inner.nodeCount).toBe(0)
    expect(CMD_FREE_NODE).toBe(1)
    expect(SCENE_EVENT_BOUNDS_CHANGED).toBe(1)
    expect(SCENE_EVENT_STRIDE_WORDS).toBe(4)
    inner.dispose()
  })
}
