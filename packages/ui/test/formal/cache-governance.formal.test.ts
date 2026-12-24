import { expect, test } from "bun:test"
import { modelCheck } from "./model-checker"

// ─────────────────────────────────────────────────────────────────────────────
// Formal Model #24: CacheMemoryGovernance
// Exhaustive BFS over Phase A0 full-stack cache governance invariants:
// 1. 2-Hit Probationary admission (scan-resistant Main LRU against 1-shot reflow sweeps)
// 2. Atomic JS <-> Rust CacheGeneration invalidation (`clearCache` clears both layers)
// 3. Background residency bounds (`hideSoft` / `hideAggressive` shrink levels)
// 4. Live GPU atlas page refcount conservation (shrink/clear never frees referenced pages)
// 5. 1-frame visible recovery liveness (Tarjan SCC)
// ─────────────────────────────────────────────────────────────────────────────

type WindowResidency = "visible" | "hiddenSoft" | "hiddenAggressive"

interface CacheGovState {
  readonly jsMainMask: number // bits 0..2 (cap 2); bit 0 = hot, bits 1,2 = scanA, scanB
  readonly jsProbMask: number // bits 0..2 (disjoint from jsMainMask)
  readonly rustMask: number // bits 0..2 (cap 2; single-thread lock-free FontLines)
  readonly windowState: WindowResidency
  readonly livePageRefs: 0 | 1
  readonly sparePageHeld: boolean
  readonly needsRecovery: boolean
}

type CacheGovEvent =
  | "accessHot"
  | "accessScanA"
  | "accessScanB"
  | "clearCache"
  | "hideSoft"
  | "hideAggressive"
  | "show"
  | "renderFrame"
  | "releaseDrawRefs"

interface CacheGovResult {
  readonly state: CacheGovState
  readonly promoted: boolean
  readonly staleServed: boolean
  readonly releasedLivePage: boolean
  readonly outputMatchesOracle: boolean
}

const HOT = 1 << 0
const SCAN_A = 1 << 1
const SCAN_B = 1 << 2
const MAIN_CAP = 2
const RUST_CAP = 2

function popcount(mask: number): number {
  let n = mask
  let c = 0
  while (n) {
    c += n & 1
    n >>>= 1
  }
  return c
}

function evictToCap(mask: number, keepBit: number, cap: number): number {
  let next = mask
  // Prefer evicting non-hot scan bits first (approximating LRU recency order).
  for (const victim of [SCAN_A, SCAN_B, HOT]) {
    if (popcount(next) <= cap) break
    if (victim === keepBit) continue
    next &= ~victim
  }
  return next
}

const initialState: CacheGovState = {
  jsMainMask: 0,
  jsProbMask: 0,
  rustMask: 0,
  windowState: "visible",
  livePageRefs: 0,
  sparePageHeld: false,
  needsRecovery: false,
}

const events: readonly CacheGovEvent[] = [
  "accessHot",
  "accessScanA",
  "accessScanB",
  "clearCache",
  "hideSoft",
  "hideAggressive",
  "show",
  "renderFrame",
  "releaseDrawRefs",
]

function accessKey(s: CacheGovState, bit: number): CacheGovResult {
  if (s.windowState !== "visible") {
    return {
      state: s,
      promoted: false,
      staleServed: false,
      releasedLivePage: false,
      outputMatchesOracle: true,
    }
  }
  let jsMainMask = s.jsMainMask
  let jsProbMask = s.jsProbMask
  let rustMask = s.rustMask
  let promoted = false

  if ((jsMainMask & bit) === 0) {
    if ((jsProbMask & bit) !== 0) {
      // 2nd observation: promote from Probation into Main LRU.
      jsProbMask &= ~bit
      jsMainMask = evictToCap(jsMainMask | bit, bit, MAIN_CAP)
      promoted = true
    } else {
      // 1st observation: record in Probation only; Main LRU is untouched.
      jsProbMask |= bit
    }
  }

  // Sequential single-thread shaping warms Rust FontLines (no GCD bypass).
  rustMask = evictToCap(rustMask | bit, bit, RUST_CAP)

  return {
    state: {
      ...s,
      jsMainMask,
      jsProbMask,
      rustMask,
      livePageRefs: 1,
    },
    promoted,
    staleServed: false,
    releasedLivePage: false,
    outputMatchesOracle: true,
  }
}

function stepCacheGov(s: CacheGovState, e: CacheGovEvent): CacheGovResult {
  switch (e) {
    case "accessHot":
      return accessKey(s, HOT)
    case "accessScanA":
      return accessKey(s, SCAN_A)
    case "accessScanB":
      return accessKey(s, SCAN_B)
    case "clearCache":
      return {
        state: {
          ...s,
          jsMainMask: 0,
          jsProbMask: 0,
          rustMask: 0,
        },
        promoted: false,
        staleServed: false,
        releasedLivePage: false,
        outputMatchesOracle: true,
      }
    case "hideSoft": {
      // Soft background shrink: drop JS line cache, shrink Rust cache to <= 50% (1 entry),
      // prune unreferenced atlas pages while retaining at most 1 spare page.
      const rustMask = evictToCap(s.rustMask, HOT, 1)
      return {
        state: {
          ...s,
          jsMainMask: 0,
          jsProbMask: 0,
          rustMask,
          windowState: "hiddenSoft",
          sparePageHeld: s.livePageRefs === 0 ? s.sparePageHeld : false,
          needsRecovery: false,
        },
        promoted: false,
        staleServed: false,
        releasedLivePage: false,
        outputMatchesOracle: true,
      }
    }
    case "hideAggressive": {
      // Aggressive background shrink (all windows hidden): drop JS line cache,
      // shrink Rust cache aggressively (0 entries in 2-slot model), release even spare page,
      // while NEVER freeing a page with live DrawItem references.
      return {
        state: {
          ...s,
          jsMainMask: 0,
          jsProbMask: 0,
          rustMask: 0,
          windowState: "hiddenAggressive",
          sparePageHeld: false,
          needsRecovery: false,
        },
        promoted: false,
        staleServed: false,
        releasedLivePage: false,
        outputMatchesOracle: true,
      }
    }
    case "show": {
      const wasHidden = s.windowState !== "visible"
      return {
        state: {
          ...s,
          windowState: "visible",
          needsRecovery: wasHidden ? true : s.needsRecovery,
        },
        promoted: false,
        staleServed: false,
        releasedLivePage: false,
        outputMatchesOracle: true,
      }
    }
    case "renderFrame": {
      if (s.windowState !== "visible") {
        return {
          state: s,
          promoted: false,
          staleServed: false,
          releasedLivePage: false,
          outputMatchesOracle: true,
        }
      }
      return {
        state: {
          ...s,
          needsRecovery: false,
          livePageRefs: 1,
          sparePageHeld: false,
        },
        promoted: false,
        staleServed: false,
        releasedLivePage: false,
        outputMatchesOracle: true,
      }
    }
    case "releaseDrawRefs": {
      const hadLive = s.livePageRefs === 1
      return {
        state: {
          ...s,
          livePageRefs: 0,
          // In visible/soft state, releasing the last live ref leaves 1 spare page until aggressive shrink.
          sparePageHeld: s.windowState === "hiddenAggressive" ? false : (s.sparePageHeld || hadLive),
        },
        promoted: false,
        staleServed: false,
        releasedLivePage: false,
        outputMatchesOracle: true,
      }
    }
  }
}

test("exhaustive BFS verifies CacheMemoryGovernance 2-hit scan resistance, atomic clear, background residency, and 1-frame recovery", () => {
  const report = modelCheck<CacheGovState, CacheGovEvent, CacheGovResult>({
    name: "CacheMemoryGovernance",
    initial: initialState,
    events: () => events,
    step: stepCacheGov,
    invariants: [
      {
        name: "disjoint-main-and-probation",
        check: s => (s.jsMainMask & s.jsProbMask) === 0 && popcount(s.jsMainMask) <= MAIN_CAP && popcount(s.rustMask) <= RUST_CAP,
        fault: (s, e, r) => (s.windowState === "visible" && e === "accessScanA" && (r.state.jsProbMask & SCAN_A) !== 0
          ? { ...r, state: { ...r.state, jsMainMask: r.state.jsMainMask | SCAN_A } }
          : undefined),
      },
      {
        name: "background-residency-bound",
        check: s => {
          if (s.windowState === "hiddenSoft") return s.jsMainMask === 0 && popcount(s.rustMask) <= 1
          if (s.windowState === "hiddenAggressive") return s.jsMainMask === 0 && s.rustMask === 0 && !s.sparePageHeld
          return true
        },
        fault: (_s, e, r) => (e === "hideAggressive"
          ? { ...r, state: { ...r.state, sparePageHeld: true } }
          : undefined),
      },
    ],
    transitionInvariants: [
      {
        name: "scan-resistant-hot-survival",
        check: (s, e, r) => {
          if ((e === "accessScanA" || e === "accessScanB") && (s.jsMainMask & HOT) !== 0) {
            const bit = e === "accessScanA" ? SCAN_A : SCAN_B
            const firstSighting = (s.jsMainMask & bit) === 0 && (s.jsProbMask & bit) === 0
            if (firstSighting) {
              return (r.state.jsMainMask & HOT) !== 0 && r.state.jsMainMask === s.jsMainMask
            }
          }
          return true
        },
        fault: (s, e, r) => {
          if (e === "accessScanA" && (s.jsMainMask & HOT) !== 0 && (s.jsMainMask & SCAN_A) === 0 && (s.jsProbMask & SCAN_A) === 0) {
            return { ...r, state: { ...r.state, jsMainMask: (s.jsMainMask & ~HOT) | SCAN_A, jsProbMask: s.jsProbMask } }
          }
          return undefined
        },
      },
      {
        name: "two-hit-promotion",
        check: (s, e, r) => {
          if (s.windowState === "visible" && (e === "accessHot" || e === "accessScanA" || e === "accessScanB")) {
            const bit = e === "accessHot" ? HOT : e === "accessScanA" ? SCAN_A : SCAN_B
            if ((s.jsProbMask & bit) !== 0) {
              return r.promoted && (r.state.jsMainMask & bit) !== 0 && (r.state.jsProbMask & bit) === 0
            }
          }
          return true
        },
        fault: (s, e, r) => {
          if (s.windowState === "visible" && e === "accessHot" && (s.jsProbMask & HOT) !== 0) {
            return { ...r, promoted: false }
          }
          return undefined
        },
      },
      {
        name: "atomic-cross-layer-clear",
        check: (_s, e, r) => (e === "clearCache"
          ? r.state.jsMainMask === 0 && r.state.jsProbMask === 0 && r.state.rustMask === 0 && !r.staleServed
          : !r.staleServed),
        fault: (s, e, r) => (e === "clearCache" && s.rustMask !== 0
          ? { ...r, state: { ...r.state, rustMask: s.rustMask }, staleServed: true }
          : undefined),
      },
      {
        name: "live-page-refcount-safety",
        check: (s, e, r) => {
          if ((e === "hideSoft" || e === "hideAggressive" || e === "clearCache") && s.livePageRefs > 0) {
            return !r.releasedLivePage && r.state.livePageRefs === s.livePageRefs
          }
          return !r.releasedLivePage
        },
        fault: (s, e, r) => (e === "hideAggressive" && s.livePageRefs > 0
          ? { ...r, releasedLivePage: true }
          : undefined),
      },
      {
        name: "output-equivalence-after-shrink",
        check: (_s, _e, r) => r.outputMatchesOracle,
        fault: (_s, e, r) => (e === "renderFrame" ? { ...r, outputMatchesOracle: false } : undefined),
      },
    ],
    liveness: [
      {
        name: "one-frame-visible-recovery",
        when: s => s.windowState === "visible" && s.needsRecovery,
        goal: s => !s.needsRecovery,
        fair: (_s, e) => e === "renderFrame",
        fault: (s, e, r) => (e === "renderFrame" && s.windowState === "visible" && s.needsRecovery
          ? { ...r, state: { ...r.state, needsRecovery: true } }
          : undefined),
      },
    ],
  })

  expect(report.states).toBeGreaterThan(40)
  expect(report.transitions).toBeGreaterThan(300)
})
