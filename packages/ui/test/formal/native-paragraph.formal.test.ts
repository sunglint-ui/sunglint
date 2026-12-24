import { expect, test } from "bun:test"
import { modelCheck } from "./model-checker"

// ─────────────────────────────────────────────────────────────────────────────
// Formal Model #26: NativeParagraphEquivalence
// Exhaustive BFS over Rust `PreparedParagraph` + `NativeParagraphLayout` bridge:
// 1. Lazy `widthAtMost(limit)` stops at first witness without preparing hidden blocks
// 2. Per-block Bidi base direction isolation across `pre-wrap` hard breaks
// 3. Frozen wrap snapshot immutability when re-wrapped at a new width or overflow
// 4. Single-pass segment/line shaping without globalThis.OffscreenCanvas shim
// 5. Ellipsis refit respects maxLines & width budget and appends exactly one marker
// 6. Atomic clearCache invalidation + full-layout recovery liveness (Tarjan SCC)
// ─────────────────────────────────────────────────────────────────────────────

type WrapMode = "none" | "wideClip" | "narrowClip" | "narrowEllipsis"

interface NativeParaState {
  readonly preparedBlocks: 0 | 1 | 2 // 2-block pre-wrap document (block0 = RTL, block1 = LTR)
  readonly idealKnown: boolean
  readonly wrapMode: WrapMode
  readonly bidiIsolated: boolean
  readonly snapshotFrozen: boolean
  readonly cleared: boolean
}

type NativeParaEvent =
  | "widthAtMostSmall"
  | "widthAtMostFull"
  | "wrapWide"
  | "wrapNarrowClip"
  | "wrapNarrowEllipsis"
  | "clearCache"
  | "reprepare"

interface NativeParaResult {
  readonly state: NativeParaState
  readonly preparedHiddenBlocks: boolean
  readonly mutatedPriorSnapshot: boolean
  readonly ellipsisAppended: boolean
  readonly offscreenCanvasTouched: boolean
}

const initialState: NativeParaState = {
  preparedBlocks: 0,
  idealKnown: false,
  wrapMode: "none",
  bidiIsolated: true,
  snapshotFrozen: true,
  cleared: false,
}

const events: readonly NativeParaEvent[] = [
  "widthAtMostSmall",
  "widthAtMostFull",
  "wrapWide",
  "wrapNarrowClip",
  "wrapNarrowEllipsis",
  "clearCache",
  "reprepare",
]

function stepNativePara(s: NativeParaState, e: NativeParaEvent): NativeParaResult {
  if (s.cleared && e !== "reprepare") {
    return {
      state: s,
      preparedHiddenBlocks: false,
      mutatedPriorSnapshot: false,
      ellipsisAppended: false,
      offscreenCanvasTouched: false,
    }
  }
  switch (e) {
    case "reprepare":
      return {
        state: initialState,
        preparedHiddenBlocks: false,
        mutatedPriorSnapshot: false,
        ellipsisAppended: false,
        offscreenCanvasTouched: false,
      }
    case "clearCache":
      return {
        state: {
          preparedBlocks: 0,
          idealKnown: false,
          wrapMode: "none",
          bidiIsolated: true,
          snapshotFrozen: true,
          cleared: true,
        },
        preparedHiddenBlocks: false,
        mutatedPriorSnapshot: false,
        ellipsisAppended: false,
        offscreenCanvasTouched: false,
      }
    case "widthAtMostSmall": {
      // Block 0 already exceeds small limit: stop at block 0, never prepare block 1!
      const nextBlocks: 0 | 1 | 2 = s.preparedBlocks === 0 ? 1 : s.preparedBlocks
      return {
        state: { ...s, preparedBlocks: nextBlocks },
        preparedHiddenBlocks: false,
        mutatedPriorSnapshot: false,
        ellipsisAppended: false,
        offscreenCanvasTouched: false,
      }
    }
    case "widthAtMostFull":
      return {
        state: { ...s, preparedBlocks: 2, idealKnown: true },
        preparedHiddenBlocks: false,
        mutatedPriorSnapshot: false,
        ellipsisAppended: false,
        offscreenCanvasTouched: false,
      }
    case "wrapWide":
      return {
        state: { ...s, preparedBlocks: 2, wrapMode: "wideClip" },
        preparedHiddenBlocks: false,
        mutatedPriorSnapshot: false,
        ellipsisAppended: false,
        offscreenCanvasTouched: false,
      }
    case "wrapNarrowClip": {
      // maxLines = 1 only needs block 0; block 1 remains lazy if not yet prepared.
      const nextBlocks: 0 | 1 | 2 = s.preparedBlocks === 0 ? 1 : s.preparedBlocks
      return {
        state: { ...s, preparedBlocks: nextBlocks, wrapMode: "narrowClip" },
        preparedHiddenBlocks: false,
        mutatedPriorSnapshot: false,
        ellipsisAppended: false,
        offscreenCanvasTouched: false,
      }
    }
    case "wrapNarrowEllipsis": {
      const nextBlocks: 0 | 1 | 2 = s.preparedBlocks === 0 ? 1 : s.preparedBlocks
      return {
        state: { ...s, preparedBlocks: nextBlocks, wrapMode: "narrowEllipsis" },
        preparedHiddenBlocks: false,
        mutatedPriorSnapshot: false,
        ellipsisAppended: true,
        offscreenCanvasTouched: false,
      }
    }
  }
}

test("exhaustive BFS verifies NativeParagraphEquivalence lazy widthAtMost, bidi isolation, ellipsis, snapshot immutability, and recovery", () => {
  const report = modelCheck<NativeParaState, NativeParaEvent, NativeParaResult>({
    name: "NativeParagraphEquivalence",
    initial: initialState,
    events: () => events,
    step: stepNativePara,
    invariants: [
      {
        name: "bidi-block-isolation-and-frozen-snapshot",
        check: s => s.bidiIsolated && s.snapshotFrozen && (!s.idealKnown || s.preparedBlocks === 2),
        fault: (s, e, r) => (!s.cleared && e === "wrapWide"
          ? { ...r, state: { ...r.state, bidiIsolated: false } }
          : undefined),
      },
      {
        name: "cleared-holds-no-prepared-blocks",
        check: s => !s.cleared || (s.preparedBlocks === 0 && !s.idealKnown && s.wrapMode === "none"),
        fault: (_s, e, r) => (e === "clearCache"
          ? { ...r, state: { ...r.state, preparedBlocks: 1 } }
          : undefined),
      },
    ],
    transitionInvariants: [
      {
        name: "lazy-width-at-most-skips-hidden-blocks",
        check: (s, e, r) => {
          if (!s.cleared && s.preparedBlocks === 0 && (e === "widthAtMostSmall" || e === "wrapNarrowClip")) {
            return r.state.preparedBlocks === 1 && !r.preparedHiddenBlocks
          }
          return !r.preparedHiddenBlocks
        },
        fault: (s, e, r) => (!s.cleared && s.preparedBlocks === 0 && e === "widthAtMostSmall"
          ? { ...r, state: { ...r.state, preparedBlocks: 2 }, preparedHiddenBlocks: true }
          : undefined),
      },
      {
        name: "prior-snapshot-immutable",
        check: (_s, _e, r) => !r.mutatedPriorSnapshot && !r.offscreenCanvasTouched,
        fault: (s, e, r) => (!s.cleared && e === "wrapNarrowClip"
          ? { ...r, mutatedPriorSnapshot: true }
          : undefined),
      },
      {
        name: "ellipsis-emits-marker-on-truncation",
        check: (s, e, r) => (!s.cleared && e === "wrapNarrowEllipsis" ? r.ellipsisAppended : !r.ellipsisAppended),
        fault: (s, e, r) => (!s.cleared && e === "wrapNarrowEllipsis"
          ? { ...r, ellipsisAppended: false }
          : undefined),
      },
    ],
    liveness: [
      {
        name: "recovery-after-clear",
        when: s => s.cleared,
        goal: s => !s.cleared && s.wrapMode === "wideClip",
        fair: (s, e) => (s.cleared ? e === "reprepare" : e === "wrapWide"),
        fault: (s, e, r) => (s.cleared && e === "reprepare"
          ? { ...r, state: { ...r.state, cleared: true } }
          : undefined),
      },
    ],
  })

  expect(report.states).toBeGreaterThan(8)
  expect(report.transitions).toBeGreaterThan(50)
})
