import { expect, test } from "bun:test"
import { modelCheck } from "./model-checker"

// ─────────────────────────────────────────────────────────────────────────────
// Formal Model #30: ZeroCallbackFrameBoundary (Phase S3)
// Exhaustive BFS + negative ablation controls over the unidirectional
// `Commit-before-Tick` boundary shared by Native `napi_create_external_arraybuffer`
// and Web single-threaded WASM `wasm.memory.buffer`:
// 1. Strictly zero reentrant JS callbacks during Rust/WASM `tickFrame()`.
// 2. `wasm.memory.grow()` detaches old `ArrayBuffer` views; `SoAMemoryViews`
//    atomically refreshes (`viewGen === memGen`) before any read/write or tick.
// 3. Native `ExternalArrayBuffer` (`Arc<ChunkBacking>`) remains valid until JS
//    GC finalizer drops it — disposing the scene never causes a dangling read.
// 4. `NEED_ISLAND_MEASURE` backfill is strictly bounded to <= 1
//    batch retry pass per frame (zero per-node reentrancy).
// 5. Any live frame phase converges cleanly back to `idle` under fair progress.
// ─────────────────────────────────────────────────────────────────────────────

type FramePhase = "idle" | "committing" | "ticking" | "postTick" | "disposed"

interface BoundaryState {
  readonly phase: FramePhase
  readonly memGen: 0 | 1
  readonly viewGen: 0 | 1
  readonly textMetricsReady: boolean
  readonly retriesUsed: 0 | 1
  readonly externalRefLive: boolean
  readonly externalBackingAlive: boolean
}

type BoundaryEvent =
  | "beginCommit"
  | "writeDirtyHot"
  | "wasmMemoryGrow"
  | "refreshViews"
  | "enterTick"
  | "completeTick"
  | "backfillIslandAndRetry"
  | "finishPostTick"
  | "dispose"
  | "gcExternalBuffer"

interface BoundaryResult {
  readonly state: BoundaryState
  readonly reenteredJs: boolean
  readonly accessedDetachedView: boolean
  readonly dangledExternal: boolean
}

const initialBoundaryState: BoundaryState = {
  phase: "idle",
  memGen: 0,
  viewGen: 0,
  textMetricsReady: false,
  retriesUsed: 0,
  externalRefLive: true,
  externalBackingAlive: true,
}

const boundaryEvents: readonly BoundaryEvent[] = [
  "beginCommit",
  "writeDirtyHot",
  "wasmMemoryGrow",
  "refreshViews",
  "enterTick",
  "completeTick",
  "backfillIslandAndRetry",
  "finishPostTick",
  "dispose",
  "gcExternalBuffer",
]

function stepBoundary(s: BoundaryState, e: BoundaryEvent): BoundaryResult {
  if (s.phase === "disposed") {
    if (e === "gcExternalBuffer" && s.externalRefLive) {
      return {
        state: { ...s, externalRefLive: false, externalBackingAlive: false },
        reenteredJs: false,
        accessedDetachedView: false,
        dangledExternal: false,
      }
    }
    return {
      state: s,
      reenteredJs: false,
      accessedDetachedView: false,
      dangledExternal: s.externalRefLive && !s.externalBackingAlive,
    }
  }

  switch (e) {
    case "beginCommit": {
      if (s.phase !== "idle") return { state: s, reenteredJs: false, accessedDetachedView: false, dangledExternal: false }
      return {
        state: { ...s, phase: "committing", retriesUsed: 0 },
        reenteredJs: false,
        accessedDetachedView: false,
        dangledExternal: false,
      }
    }
    case "writeDirtyHot": {
      if (s.phase !== "committing") return { state: s, reenteredJs: false, accessedDetachedView: false, dangledExternal: false }
      // `syncBuffer()` always refreshes views before writing to `wasm.memory.buffer`.
      return {
        state: { ...s, viewGen: s.memGen },
        reenteredJs: false,
        accessedDetachedView: false,
        dangledExternal: false,
      }
    }
    case "wasmMemoryGrow": {
      if (s.phase === "ticking") return { state: s, reenteredJs: false, accessedDetachedView: false, dangledExternal: false }
      const nextGen: 0 | 1 = s.memGen === 0 ? 1 : 0
      return {
        state: { ...s, memGen: nextGen },
        reenteredJs: false,
        accessedDetachedView: false,
        dangledExternal: false,
      }
    }
    case "refreshViews": {
      return {
        state: { ...s, viewGen: s.memGen },
        reenteredJs: false,
        accessedDetachedView: false,
        dangledExternal: false,
      }
    }
    case "enterTick": {
      if (s.phase !== "committing") return { state: s, reenteredJs: false, accessedDetachedView: false, dangledExternal: false }
      // Commit boundary ensures views match current linear memory before entering Rust/WASM.
      return {
        state: { ...s, phase: "ticking", viewGen: s.memGen },
        reenteredJs: false,
        accessedDetachedView: false,
        dangledExternal: false,
      }
    }
    case "completeTick": {
      if (s.phase !== "ticking") return { state: s, reenteredJs: false, accessedDetachedView: false, dangledExternal: false }
      // Rust/WASM may have grown linear memory internally; JS immediately calls `syncBuffer()` on return.
      return {
        state: { ...s, phase: "postTick", viewGen: s.memGen },
        reenteredJs: false,
        accessedDetachedView: false,
        dangledExternal: false,
      }
    }
    case "backfillIslandAndRetry": {
      if (s.phase !== "postTick" || s.textMetricsReady || s.retriesUsed >= 1) {
        return { state: s, reenteredJs: false, accessedDetachedView: false, dangledExternal: false }
      }
      return {
        state: {
          ...s,
          phase: "ticking",
          textMetricsReady: true,
          retriesUsed: 1,
          viewGen: s.memGen,
        },
        reenteredJs: false,
        accessedDetachedView: false,
        dangledExternal: false,
      }
    }
    case "finishPostTick": {
      if (s.phase !== "postTick") return { state: s, reenteredJs: false, accessedDetachedView: false, dangledExternal: false }
      return {
        state: { ...s, phase: "idle", retriesUsed: 0, viewGen: s.memGen },
        reenteredJs: false,
        accessedDetachedView: false,
        dangledExternal: false,
      }
    }
    case "dispose": {
      // Scene disposal keeps `Arc<ChunkBacking>` alive while JS still holds an ExternalArrayBuffer.
      return {
        state: {
          ...s,
          phase: "disposed",
          retriesUsed: 0,
          externalBackingAlive: s.externalRefLive,
        },
        reenteredJs: false,
        accessedDetachedView: false,
        dangledExternal: false,
      }
    }
    case "gcExternalBuffer": {
      if (!s.externalRefLive) return { state: s, reenteredJs: false, accessedDetachedView: false, dangledExternal: false }
      return {
        state: { ...s, externalRefLive: false },
        reenteredJs: false,
        accessedDetachedView: false,
        dangledExternal: false,
      }
    }
  }
}

test("exhaustive BFS verifies ZeroCallbackFrameBoundary commit-before-tick, detached-view refresh, external buffer safety, and convergence", () => {
  const result = modelCheck<BoundaryState, BoundaryEvent, BoundaryResult>({
    name: "ZeroCallbackFrameBoundary",
    initial: initialBoundaryState,
    key: s =>
      `${s.phase}:${s.memGen}:${s.viewGen}:${s.textMetricsReady}:${s.retriesUsed}:${s.externalRefLive}:${s.externalBackingAlive}`,
    events: () => boundaryEvents,
    step: stepBoundary,
    invariants: [
      {
        name: "ticking-never-runs-with-stale-views",
        check: s => s.phase !== "ticking" || s.viewGen === s.memGen,
        fault: (prev, e, r) =>
          e === "enterTick" && prev.phase === "committing" && prev.viewGen !== prev.memGen
            ? { ...r, state: { ...r.state, viewGen: prev.viewGen } }
            : undefined,
      },
      {
        name: "external-ref-requires-live-backing",
        check: s => !s.externalRefLive || s.externalBackingAlive,
        fault: (prev, e, r) =>
          e === "dispose" && prev.externalRefLive
            ? { ...r, state: { ...r.state, externalBackingAlive: false } }
            : undefined,
      },
      {
        name: "disposed-holds-zero-active-retries",
        check: s => s.phase !== "disposed" || s.retriesUsed === 0,
        fault: (prev, e, r) =>
          e === "dispose" && prev.retriesUsed === 1
            ? { ...r, state: { ...r.state, retriesUsed: 1 } }
            : undefined,
      },
    ],
    transitionInvariants: [
      {
        name: "zero-reentrant-js-callbacks-during-tick",
        check: (_prev, _e, r) => !r.reenteredJs,
        fault: (prev, e, r) =>
          e === "completeTick" && prev.phase === "ticking" && !prev.textMetricsReady
            ? { ...r, reenteredJs: true }
            : undefined,
      },
      {
        name: "no-detached-buffer-access",
        check: (_prev, _e, r) => !r.accessedDetachedView,
        fault: (prev, e, r) =>
          e === "writeDirtyHot" && prev.phase === "committing" && prev.viewGen !== prev.memGen
            ? { ...r, accessedDetachedView: true }
            : undefined,
      },
      {
        name: "external-buffer-never-dangles-after-dispose",
        check: (_prev, _e, r) => !r.dangledExternal,
        fault: (prev, e, r) =>
          e === "dispose" && prev.externalRefLive
            ? { ...r, dangledExternal: true }
            : undefined,
      },
    ],
    liveness: [
      {
        name: "active-frame-converges-to-idle",
        when: s => s.phase !== "idle" && s.phase !== "disposed",
        goal: s => s.phase === "idle",
        fair: (s, e) =>
          (s.phase === "committing" && e === "enterTick") ||
          (s.phase === "ticking" && e === "completeTick") ||
          (s.phase === "postTick" && !s.textMetricsReady && s.retriesUsed === 0 && e === "backfillIslandAndRetry") ||
          (s.phase === "postTick" && (s.textMetricsReady || s.retriesUsed === 1) && e === "finishPostTick"),
        fault: (prev, e, r) =>
          e === "finishPostTick" && prev.phase === "postTick"
            ? { ...r, state: { ...r.state, phase: "postTick" } }
            : undefined,
      },
    ],
  })

  expect(result.states).toBeGreaterThan(0)
  expect(result.transitions).toBeGreaterThan(0)
})
