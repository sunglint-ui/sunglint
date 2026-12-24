import { expect, test } from "bun:test"
import { modelCheck } from "./model-checker"

// ─────────────────────────────────────────────────────────────────────────────
// Formal Model #28: NativeGlyphAtlasDirectWrite (Phase S1)
// Exhaustive BFS + negative ablation controls over Rust `AtlasGlyphRegistry` +
// `WordGlyphCache` + `emitPreparedTextLines` zero-callback protocol:
// 1. Zero reentrant JS callbacks during Rust quad emission (cold glyphs return
//    a unique `MissingRasters` batch; buffer overflow returns `BufferTooSmall`).
// 2. Transient atlas capacity exhaustion (`atlas.insert === undefined`) falls
//    back cleanly without poisoning Rust `AtlasGlyphRegistry` as `Oversize`.
// 3. GPU page eviction (`unregisterAtlasPage`) atomically removes all glyphs
//    referencing that page so Rust can never emit stale UVs.
// 4. Warm cross-width reflow executes zero OS shaping calls once word glyphs
//    and atlas slots are resident.
// 5. Dispose/clear synchronization & cold-to-ready recovery liveness.
// ─────────────────────────────────────────────────────────────────────────────

type SlotState = "missing" | "readyP0" | "oversize"

interface AtlasDirectState {
  readonly wordCacheWarm: boolean
  /** Rust registry slot state for glyph A (representative common glyph). */
  readonly slotA: SlotState
  /** Whether GPU atlas page 0 is currently live (not evicted). */
  readonly page0Live: boolean
  /** Whether the output PackedGlyphBuffer has sufficient capacity. */
  readonly bufferSized: boolean
  /** Whether a previous transient atlas failure poisoned slotA as oversize. */
  readonly poisonedOversize: boolean
}

type AtlasDirectEvent =
  | "emitDirect"
  | "growBuffer"
  | "registerBatchSuccess"
  | "registerBatchTransientFull"
  | "registerIntrinsicOversize"
  | "evictPage0"
  | "clearShapes"
  | "clearAtlas"

type EmitCode = "none" | "ok" | "missingRasters" | "bufferTooSmall" | "fallback"

interface AtlasDirectResult {
  readonly state: AtlasDirectState
  readonly code: EmitCode
  readonly reenteredJs: boolean
  readonly emittedStaleUv: boolean
  readonly warmShapeCall: boolean
}

const initialState: AtlasDirectState = {
  wordCacheWarm: false,
  slotA: "missing",
  page0Live: false,
  bufferSized: false,
  poisonedOversize: false,
}

const events: readonly AtlasDirectEvent[] = [
  "emitDirect",
  "growBuffer",
  "registerBatchSuccess",
  "registerBatchTransientFull",
  "registerIntrinsicOversize",
  "evictPage0",
  "clearShapes",
  "clearAtlas",
]

function stepAtlasDirect(s: AtlasDirectState, e: AtlasDirectEvent): AtlasDirectResult {
  const answer = (state: AtlasDirectState, code: EmitCode = "none"): AtlasDirectResult => ({
    state, code, reenteredJs: false,
    emittedStaleUv: code === "ok" && !state.page0Live,
    warmShapeCall: e === "emitDirect" && !s.wordCacheWarm,
  })
  switch (e) {
    case "emitDirect":
      return answer({ ...s, wordCacheWarm: true },
        s.slotA === "missing" ? "missingRasters" : s.slotA === "oversize" ? "fallback" :
          s.bufferSized ? "ok" : "bufferTooSmall")
    case "growBuffer":
      return answer({ ...s, bufferSized: true })
    case "registerBatchSuccess":
      return answer({ ...s, slotA: "readyP0", page0Live: true, poisonedOversize: false })
    case "registerBatchTransientFull":
      return answer(s, "fallback")
    case "registerIntrinsicOversize":
      return answer({ ...s, slotA: "oversize", poisonedOversize: false })
    case "evictPage0":
      return answer({ ...s, page0Live: false, slotA: s.slotA === "readyP0" ? "missing" : s.slotA })
    case "clearShapes":
      return answer({ ...s, wordCacheWarm: false })
    case "clearAtlas":
      return answer({ ...s, slotA: "missing", page0Live: false, poisonedOversize: false })
  }
}

test("exhaustive BFS verifies NativeGlyphAtlasDirectWrite zero-callback batching, eviction sync, no transient poisoning, and recovery", () => {
  const result = modelCheck<AtlasDirectState, AtlasDirectEvent, AtlasDirectResult>({
    name: "NativeGlyphAtlasDirectWrite",
    initial: initialState,
    key: s => `${s.wordCacheWarm}:${s.slotA}:${s.page0Live}:${s.bufferSized}:${s.poisonedOversize}`,
    events: () => events,
    step: stepAtlasDirect,
    invariants: [
      {
        name: "ready-page-entry-requires-live-page",
        check: s => s.slotA !== "readyP0" || s.page0Live,
        fault: (prev, e, r) =>
          e === "evictPage0" && prev.slotA === "readyP0"
            ? { ...r, state: { ...r.state, slotA: "readyP0", page0Live: false } }
            : undefined,
      },
      {
        name: "transient-full-never-poisons-oversize",
        check: s => !s.poisonedOversize,
        fault: (prev, e, r) =>
          e === "registerBatchTransientFull" && prev.slotA === "missing"
            ? { ...r, state: { ...r.state, slotA: "oversize", poisonedOversize: true } }
            : undefined,
      },
    ],
    transitionInvariants: [
      {
        name: "independent-shape-and-residency-lifetimes",
        check: (prev, e, r) => e === "clearAtlas"
          ? r.state.wordCacheWarm === prev.wordCacheWarm && r.state.slotA === "missing" && !r.state.page0Live
          : e !== "clearShapes" || (!r.state.wordCacheWarm && r.state.slotA === prev.slotA && r.state.page0Live === prev.page0Live),
        fault: (prev, e, r) => e === "clearAtlas" && prev.wordCacheWarm
          ? { ...r, state: { ...r.state, wordCacheWarm: false } } : undefined,
      },
      {
        name: "zero-reentrant-js-callbacks",
        check: (_prev, _e, r) => !r.reenteredJs,
        fault: (prev, e, r) =>
          e === "emitDirect" && prev.slotA === "missing"
            ? { ...r, reenteredJs: true }
            : undefined,
      },
      {
        name: "never-emits-stale-evicted-uv",
        check: (_prev, _e, r) => !r.emittedStaleUv,
        fault: (prev, e, r) =>
          e === "emitDirect" && prev.slotA === "readyP0" && prev.bufferSized
            ? { ...r, emittedStaleUv: true }
            : undefined,
      },
      {
        name: "warm-reflow-zero-os-shaping",
        check: (prev, e, r) => !(e === "emitDirect" && prev.wordCacheWarm) || !r.warmShapeCall,
        fault: (prev, e, r) =>
          e === "emitDirect" && prev.wordCacheWarm
            ? { ...r, warmShapeCall: true }
            : undefined,
      },
      {
        name: "undersized-buffer-never-claims-ok",
        check: (prev, e, r) => !(e === "emitDirect" && !prev.bufferSized && prev.slotA === "readyP0") || r.code === "bufferTooSmall",
        fault: (prev, e, r) =>
          e === "emitDirect" && !prev.bufferSized && prev.slotA === "readyP0"
            ? { ...r, code: "ok" }
            : undefined,
      },
    ],
    liveness: [
      {
        name: "cold-or-evicted-recovers-to-direct-ok",
        when: s => s.slotA === "missing",
        goal: s => s.slotA === "readyP0" && s.page0Live && s.bufferSized,
        fair: (s, e) => (s.slotA === "missing" && e === "registerBatchSuccess") || (!s.bufferSized && e === "growBuffer"),
        fault: (_prev, e, r) =>
          e === "registerBatchSuccess"
            ? { ...r, state: { ...r.state, slotA: "missing", page0Live: false } }
            : undefined,
      },
    ],
  })

  expect(result.states).toBeGreaterThan(0)
  expect(result.transitions).toBeGreaterThan(0)
})
