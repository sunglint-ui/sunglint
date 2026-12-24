import { expect, test } from "bun:test"
import { modelCheck } from "./model-checker"

// ─────────────────────────────────────────────────────────────────────────────
// Formal Model #25: NativeTextCoreEquivalence
// Exhaustive BFS over `sunglint-text-core` + `NativeTextCore` JS bridge:
// 1. Single-pass shaping bound (0 native shape calls on warm uniform wrap)
// 2. Zero-materialization offscreen count (`countNativeTextLines`)
// 3. Uniform-vertical zero per-line `image_bounds` invariant
// 4. Identical-range width change returns `changed === false` (zero spurious damage)
// 5. Non-uniform vertical text always computes exact per-line ink metrics
// 6. Atomic `clearCache` invalidation + recovery liveness (Tarjan SCC)
// ─────────────────────────────────────────────────────────────────────────────

type WidthBucket = "none" | "narrow" | "mediumSameBreaks" | "wideSingle"

interface NativeTextState {
  readonly prepared: boolean
  readonly uniformVertical: boolean
  readonly materialized: boolean
  readonly width: WidthBucket
  readonly singleCached: boolean
}

type NativeTextEvent =
  | "prepareUniform"
  | "prepareNonUniform"
  | "countOffscreen"
  | "wrapNarrow"
  | "wrapMediumSameBreaks"
  | "wrapWide"
  | "materialize"
  | "clearCache"

interface NativeTextResult {
  readonly state: NativeTextState
  readonly changed: boolean
  readonly warmShapeCalls: number
  readonly perLineInkCalls: number
  readonly lineCountExact: boolean
}

const initialState: NativeTextState = {
  prepared: false,
  uniformVertical: false,
  materialized: false,
  width: "none",
  singleCached: false,
}

const events: readonly NativeTextEvent[] = [
  "prepareUniform",
  "prepareNonUniform",
  "countOffscreen",
  "wrapNarrow",
  "wrapMediumSameBreaks",
  "wrapWide",
  "materialize",
  "clearCache",
]

function sameBreaks(a: WidthBucket, b: WidthBucket): boolean {
  if (a === b) return true
  return (a === "narrow" && b === "mediumSameBreaks") || (a === "mediumSameBreaks" && b === "narrow")
}

function stepNativeText(s: NativeTextState, e: NativeTextEvent): NativeTextResult {
  switch (e) {
    case "prepareUniform":
      return {
        state: {
          prepared: true,
          uniformVertical: true,
          materialized: false,
          width: "none",
          singleCached: false,
        },
        changed: false,
        warmShapeCalls: 0,
        perLineInkCalls: 0,
        lineCountExact: true,
      }
    case "prepareNonUniform":
      return {
        state: {
          prepared: true,
          uniformVertical: false,
          materialized: false,
          width: "none",
          singleCached: false,
        },
        changed: false,
        warmShapeCalls: 0,
        perLineInkCalls: 0,
        lineCountExact: true,
      }
    case "clearCache":
      return {
        state: initialState,
        changed: false,
        warmShapeCalls: 0,
        perLineInkCalls: 0,
        lineCountExact: true,
      }
    case "countOffscreen": {
      if (!s.prepared || !s.uniformVertical || s.materialized) {
        return { state: s, changed: false, warmShapeCalls: 0, perLineInkCalls: 0, lineCountExact: true }
      }
      return {
        state: { ...s, width: "narrow", materialized: false },
        changed: s.width !== "narrow",
        warmShapeCalls: 0,
        perLineInkCalls: 0,
        lineCountExact: true,
      }
    }
    case "materialize": {
      if (!s.prepared || s.width === "none" || s.materialized) {
        return { state: s, changed: false, warmShapeCalls: 0, perLineInkCalls: 0, lineCountExact: true }
      }
      return {
        state: { ...s, materialized: true },
        changed: false,
        warmShapeCalls: 0,
        perLineInkCalls: 0,
        lineCountExact: true,
      }
    }
    case "wrapNarrow":
    case "wrapMediumSameBreaks":
    case "wrapWide": {
      if (!s.prepared) {
        return { state: s, changed: false, warmShapeCalls: 0, perLineInkCalls: 0, lineCountExact: true }
      }
      const target: WidthBucket =
        e === "wrapNarrow" ? "narrow" : e === "wrapMediumSameBreaks" ? "mediumSameBreaks" : "wideSingle"

      if (s.width === target) {
        return { state: s, changed: false, warmShapeCalls: 0, perLineInkCalls: 0, lineCountExact: true }
      }

      if (target === "wideSingle") {
        const inkCalls = s.uniformVertical || s.singleCached ? 0 : 1
        return {
          state: { ...s, width: target, materialized: true, singleCached: true },
          changed: s.width !== "wideSingle",
          warmShapeCalls: 0,
          perLineInkCalls: inkCalls,
          lineCountExact: true,
        }
      }

      if (s.uniformVertical) {
        if (s.materialized && sameBreaks(s.width, target)) {
          // Packed Int32Array [start, end, flags] prefix matches 100%: zero redraw/damage!
          return {
            state: { ...s, width: target },
            changed: false,
            warmShapeCalls: 0,
            perLineInkCalls: 0,
            lineCountExact: true,
          }
        }
        return {
          state: { ...s, width: target, materialized: false },
          changed: true,
          warmShapeCalls: 0,
          perLineInkCalls: 0,
          lineCountExact: true,
        }
      }

      // Non-uniform vertical text computes per-line ink bounds and materializes immediately.
      const breaksIdentical = s.materialized && sameBreaks(s.width, target)
      return {
        state: { ...s, width: target, materialized: true },
        changed: !breaksIdentical,
        warmShapeCalls: 0,
        perLineInkCalls: 1,
        lineCountExact: true,
      }
    }
  }
}

test("exhaustive BFS verifies NativeTextCoreEquivalence single-pass bounds, lazy offscreen count, unchanged-break elision, and recovery", () => {
  const report = modelCheck<NativeTextState, NativeTextEvent, NativeTextResult>({
    name: "NativeTextCoreEquivalence",
    initial: initialState,
    events: () => events,
    step: stepNativeText,
    invariants: [
      {
        name: "unprepared-holds-no-wrapped-snapshot",
        check: s => s.prepared || (!s.materialized && s.width === "none" && !s.singleCached),
        fault: (_s, e, r) => (e === "clearCache"
          ? { ...r, state: { ...r.state, singleCached: true } }
          : undefined),
      },
    ],
    transitionInvariants: [
      {
        name: "warm-wrap-zero-shaping",
        check: (_s, _e, r) => r.warmShapeCalls === 0 && r.lineCountExact,
        fault: (s, e, r) => (s.prepared && e === "wrapNarrow" ? { ...r, warmShapeCalls: 1 } : undefined),
      },
      {
        name: "offscreen-count-never-materializes",
        check: (s, e, r) => (e === "countOffscreen" && s.prepared && s.uniformVertical && !s.materialized
          ? !r.state.materialized && r.perLineInkCalls === 0
          : true),
        fault: (s, e, r) => (e === "countOffscreen" && s.prepared && s.uniformVertical && !s.materialized
          ? { ...r, state: { ...r.state, materialized: true } }
          : undefined),
      },
      {
        name: "uniform-vertical-zero-per-line-ink",
        check: (s, _e, r) => (s.prepared && s.uniformVertical ? r.perLineInkCalls === 0 : true),
        fault: (s, e, r) => (s.prepared && s.uniformVertical && e === "wrapNarrow"
          ? { ...r, perLineInkCalls: 1 }
          : undefined),
      },
      {
        name: "unchanged-break-returns-false",
        check: (s, e, r) => {
          if (s.prepared && s.materialized && s.width === "narrow" && e === "wrapMediumSameBreaks") {
            return r.changed === false
          }
          return true
        },
        fault: (s, e, r) => (s.prepared && s.materialized && s.width === "narrow" && e === "wrapMediumSameBreaks"
          ? { ...r, changed: true }
          : undefined),
      },
      {
        name: "non-uniform-computes-per-line-ink",
        check: (s, e, r) => {
          if (s.prepared && !s.uniformVertical && (e === "wrapNarrow" || e === "wrapMediumSameBreaks")) {
            if (s.width !== (e === "wrapNarrow" ? "narrow" : "mediumSameBreaks")) {
              return r.perLineInkCalls > 0 && r.state.materialized
            }
          }
          return true
        },
        fault: (s, e, r) => (s.prepared && !s.uniformVertical && e === "wrapNarrow" && s.width !== "narrow"
          ? { ...r, perLineInkCalls: 0 }
          : undefined),
      },
    ],
    liveness: [
      {
        name: "recovery-after-clear",
        when: s => !s.prepared,
        goal: s => s.prepared && s.materialized,
        fair: (s, e) => (!s.prepared ? e === "prepareUniform" : s.width === "none" ? e === "wrapNarrow" : e === "materialize"),
        fault: (s, e, r) => (!s.prepared && e === "prepareUniform"
          ? { ...r, state: { ...r.state, prepared: false } }
          : undefined),
      },
    ],
  })

  expect(report.states).toBeGreaterThan(10)
  expect(report.transitions).toBeGreaterThan(80)
})
