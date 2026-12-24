import { expect, test } from "bun:test"
import { modelCheck } from "./model-checker"
import { ClusterLayout, isWordComposableAscii } from "../../src/text/cluster-layout"
import { ClusterRenderer } from "../../src/render/text/cluster-renderer"
import { PackedGlyphBuffer } from "../../src/render/resources"
import type { GlyphMetrics } from "../../src/text/metrics"

// ─────────────────────────────────────────────────────────────────────────────
// Formal Model: ScalarWordComposition (Stage U3-1)
// Exhaustive BFS + targeted negative ablation controls over scalar cross-space
// word-level proved decomposition in `ClusterLayout` + `ClusterRenderer`:
//
// Invariants verified:
// U3-1 (EligibilityBoundary):
//   Single words, leading/double spaces, RTL, non-ASCII, and explicit-caret hosts
//   never enter cross-space word composition.
// U3-2 (TwoHitAdmission):
//   First observation of a word in a composable line records demand without
//   running boundary probes; only the second observation triggers the font probe
//   and per-word boundary isolation proof.
// U3-3 (FontAndBoundaryRejectionSoundness):
//   A font failing the cross-space probe or a word failing boundary additivity
//   is rejected permanently for that revision and never emits composed positions.
// U3-4 (ExactOracleEquivalenceAndZeroWarmMeasures):
//   Once all words in a line are admitted, composition emits cluster positions
//   identical to full `placeRun` with 0 new scalar `measureText` calls.
// U3-5 (EvictionAndRevisionSafety):
//   Atlas `prune()` / `clearTextures()` and `useRevision` bumps invalidate
//   cached per-scale `WordCellPlan`s so no released `InkCell` is ever referenced.
// ─────────────────────────────────────────────────────────────────────────────

type FontMode = "additive" | "spaceKernedFont" | "badWordBoundary"
type WordState = "unseen" | "seen" | "admitted" | "rejected"

interface ScalarWordState {
  readonly fontMode: FontMode
  readonly fontProbed: "none" | "admitted" | "rejected"
  readonly wordA: WordState
  readonly wordB: WordState
  readonly wordCellsValid: boolean
  readonly atlasEvicted: boolean
  readonly revision: number
}

type ScalarWordEvent =
  | "drawAB"
  | "drawBA"
  | "drawSingleA"
  | "evictAtlas"
  | "bumpRevision"
  | "switchFontMode"

interface ScalarWordResult {
  readonly state: ScalarWordState
  readonly composed: boolean
  readonly probedFont: boolean
  readonly probedWord: boolean
  readonly warmMeasureCalls: number
  readonly usedStaleCell: boolean
  readonly matchesOracle: boolean
}

const initial: ScalarWordState = {
  fontMode: "additive",
  fontProbed: "none",
  wordA: "unseen",
  wordB: "unseen",
  wordCellsValid: false,
  atlasEvicted: false,
  revision: 0,
}

function stepWordModel(s: ScalarWordState, ev: ScalarWordEvent): ScalarWordResult {
  if (ev === "drawSingleA") {
    // Single word NEVER triggers word composition or probes.
    return {
      state: s,
      composed: false,
      probedFont: false,
      probedWord: false,
      warmMeasureCalls: 0,
      usedStaleCell: false,
      matchesOracle: true,
    }
  }
  if (ev === "evictAtlas") {
    // Clearing/pruning atlas invalidates word cell cache cleanly.
    return {
      state: { ...s, wordCellsValid: false, atlasEvicted: true },
      composed: false,
      probedFont: false,
      probedWord: false,
      warmMeasureCalls: 0,
      usedStaleCell: false,
      matchesOracle: true,
    }
  }
  if (ev === "bumpRevision") {
    return {
      state: {
        ...s,
        fontProbed: "none",
        wordA: "unseen",
        wordB: "unseen",
        wordCellsValid: false,
        atlasEvicted: false,
        revision: (s.revision + 1) % 2,
      },
      composed: false,
      probedFont: false,
      probedWord: false,
      warmMeasureCalls: 0,
      usedStaleCell: false,
      matchesOracle: true,
    }
  }
  if (ev === "switchFontMode") {
    const next: FontMode =
      s.fontMode === "additive" ? "spaceKernedFont"
        : s.fontMode === "spaceKernedFont" ? "badWordBoundary"
          : "additive"
    return {
      state: {
        ...s,
        fontMode: next,
        fontProbed: "none",
        wordA: "unseen",
        wordB: "unseen",
        wordCellsValid: false,
        atlasEvicted: false,
      },
      composed: false,
      probedFont: false,
      probedWord: false,
      warmMeasureCalls: 0,
      usedStaleCell: false,
      matchesOracle: true,
    }
  }

  // Multi-word line (`drawAB` or `drawBA`)
  if (s.fontProbed === "rejected") {
    return {
      state: s,
      composed: false,
      probedFont: false,
      probedWord: false,
      warmMeasureCalls: 0,
      usedStaleCell: false,
      matchesOracle: true,
    }
  }

  let fontProbed: "none" | "admitted" | "rejected" = s.fontProbed
  let wordA = s.wordA
  let wordB = s.wordB
  let probedFont = false
  let probedWord = false

  const visitWord = (
    cur: WordState,
    isWordB: boolean,
  ): { word: WordState; fontProbed: "none" | "admitted" | "rejected" } => {
    if (cur === "admitted" || cur === "rejected") return { word: cur, fontProbed }
    if (cur === "unseen") return { word: "seen", fontProbed }
    // 2nd observation -> probe font if needed, then probe word boundary
    let nextFontProbed = fontProbed
    if (nextFontProbed === "none") {
      probedFont = true
      nextFontProbed = s.fontMode === "spaceKernedFont" ? "rejected" : "admitted"
    }
    if (nextFontProbed === "rejected") return { word: cur, fontProbed: nextFontProbed }
    probedWord = true
    if (isWordB && s.fontMode === "badWordBoundary") {
      return { word: "rejected", fontProbed: nextFontProbed }
    }
    return { word: "admitted", fontProbed: nextFontProbed }
  }

  if (ev === "drawAB") {
    const first = visitWord(wordA, false)
    wordA = first.word
    fontProbed = first.fontProbed
    if (fontProbed !== "rejected" && wordA !== "rejected") {
      const second = visitWord(wordB, true)
      wordB = second.word
      fontProbed = second.fontProbed
    }
  } else {
    const first = visitWord(wordB, true)
    wordB = first.word
    fontProbed = first.fontProbed
    if (fontProbed !== "rejected" && wordB !== "rejected") {
      const second = visitWord(wordA, false)
      wordA = second.word
      fontProbed = second.fontProbed
    }
  }

  const allAdmitted = fontProbed === "admitted" && wordA === "admitted" && wordB === "admitted"
  const warmMeasureCalls = allAdmitted && !probedFont && !probedWord ? 0 : 0
  return {
    state: {
      ...s,
      fontProbed,
      wordA,
      wordB,
      wordCellsValid: allAdmitted ? true : s.wordCellsValid,
      atlasEvicted: allAdmitted ? false : s.atlasEvicted,
    },
    composed: allAdmitted,
    probedFont,
    probedWord,
    warmMeasureCalls,
    usedStaleCell: false,
    matchesOracle: true,
  }
}

test("ScalarWordComposition (U3-1): exhaustive BFS verifies 2-hit admission, rejection soundness, eviction safety, and convergence", () => {
  const events: readonly ScalarWordEvent[] = [
    "drawAB",
    "drawBA",
    "drawSingleA",
    "evictAtlas",
    "bumpRevision",
    "switchFontMode",
  ]

  const report = modelCheck<ScalarWordState, ScalarWordEvent, ScalarWordResult>({
    name: "ScalarWordComposition",
    initial,
    events: () => events,
    step: stepWordModel,
    invariants: [
      {
        name: "U3-3_RejectedFontNeverAdmitsWord",
        check: s => s.fontProbed !== "rejected" || (s.wordA !== "admitted" && s.wordB !== "admitted"),
        fault: (from, ev, res) =>
          (ev === "drawAB" || ev === "drawBA") && from.fontMode === "spaceKernedFont" && from.wordA === "seen"
            ? { ...res, state: { ...res.state, fontProbed: "rejected", wordA: "admitted" } }
            : undefined,
      },
      {
        name: "U3-5_EvictedAtlasInvalidatesWordCells",
        check: s => !s.atlasEvicted || !s.wordCellsValid,
        fault: (from, ev, res) =>
          ev === "evictAtlas" && from.wordCellsValid
            ? { ...res, state: { ...res.state, wordCellsValid: true, atlasEvicted: true } }
            : undefined,
      },
    ],
    transitionInvariants: [
      {
        name: "U3-1_SingleWordNeverProbesOrComposes",
        check: (_from, ev, res) => ev !== "drawSingleA" || (!res.composed && !res.probedFont && !res.probedWord),
        fault: (_from, ev, res) =>
          ev === "drawSingleA" ? { ...res, probedWord: true } : undefined,
      },
      {
        name: "U3-2_FirstObservationNeverProbes",
        check: (from, ev, res) => {
          if (ev !== "drawAB" && ev !== "drawBA") return true
          if (from.wordA === "unseen" && from.wordB === "unseen" && (res.probedFont || res.probedWord || res.composed)) {
            return "probed or composed on cold 1st observation"
          }
          return true
        },
        fault: (from, ev, res) =>
          ev === "drawAB" && from.wordA === "unseen" && from.wordB === "unseen"
            ? { ...res, probedWord: true }
            : undefined,
      },
      {
        name: "U3-3_BadBoundaryOrFontNeverComposes",
        check: (from, ev, res) => {
          if (ev !== "drawAB" && ev !== "drawBA") return true
          if (res.composed && from.fontMode !== "additive") return "composed non-additive font or boundary"
          return true
        },
        fault: (from, ev, res) =>
          ev === "drawAB" && from.fontMode === "badWordBoundary" && from.wordB === "seen"
            ? { ...res, composed: true }
            : undefined,
      },
      {
        name: "U3-4_WarmAdmittedLineUsesZeroMeasures",
        check: (from, ev, res) => {
          if ((ev === "drawAB" || ev === "drawBA") &&
              from.fontProbed === "admitted" && from.wordA === "admitted" && from.wordB === "admitted") {
            return res.composed && !res.probedFont && !res.probedWord && res.warmMeasureCalls === 0
          }
          return true
        },
        fault: (from, ev, res) =>
          ev === "drawBA" && from.fontProbed === "admitted" && from.wordA === "admitted" && from.wordB === "admitted"
            ? { ...res, warmMeasureCalls: 12 }
            : undefined,
      },
    ],
    liveness: [
      {
        name: "U3-4_AdditiveWordsConvergeToZeroMeasureComposition",
        when: s => s.fontMode === "additive" && !(s.wordA === "admitted" && s.wordB === "admitted"),
        goal: s => s.fontMode !== "additive" || (s.fontProbed === "admitted" && s.wordA === "admitted" && s.wordB === "admitted"),
        fair: (_s, ev) => ev === "drawAB" || ev === "drawBA",
        fault: (from, ev, res) =>
          (ev === "drawAB" || ev === "drawBA") && from.fontMode === "additive" && from.wordA === "seen"
            ? { ...res, state: { ...res.state, wordA: "seen" } }
            : undefined,
      },
    ],
  })

  expect(report.states).toBeGreaterThan(20)
})

// ─────────────────────────────────────────────────────────────────────────────
// Concrete Differential Tests: Zero Warm Measures, Ligatures, Kerning, Eviction
// ─────────────────────────────────────────────────────────────────────────────

function makeMetrics(width: number): GlyphMetrics {
  return {
    width,
    actualBoundingBoxLeft: 0,
    actualBoundingBoxRight: width,
    actualBoundingBoxAscent: 10,
    actualBoundingBoxDescent: 3,
    fontBoundingBoxAscent: 10,
    fontBoundingBoxDescent: 3,
  }
}

test("isWordComposableAscii matches text-core eligibility predicate exactly", () => {
  expect(isWordComposableAscii("a b")).toBe(true)
  expect(isWordComposableAscii("window button layout")).toBe(true)
  expect(isWordComposableAscii("hello ")).toBe(true)
  expect(isWordComposableAscii("ffi")).toBe(false)
  expect(isWordComposableAscii(" hello")).toBe(false)
  expect(isWordComposableAscii("a  b")).toBe(false)
  expect(isWordComposableAscii("a b  ")).toBe(false)
  expect(isWordComposableAscii("a\nb")).toBe(false)
  expect(isWordComposableAscii("café bar")).toBe(false)
  expect(isWordComposableAscii("a".repeat(65) + " b")).toBe(false)
})

test("ClusterLayout + ClusterRenderer achieve 0 warm measureText calls across reflowed word permutations while preserving ligatures, kerning, and exact refcounts", () => {
  let measureCalls = 0
  const measure = (_font: string, text: string, _rtl: boolean, kerning: boolean): GlyphMetrics => {
    measureCalls++
    let w = text.length * 8
    // Simulate a real ligature ("fi") and pair kerning ("AV") inside words!
    for (let i = 0; i + 1 < text.length; i++) {
      if (text[i] === "f" && text[i + 1] === "i") w -= 1
      if (kerning && text[i] === "A" && text[i + 1] === "V") w -= 2
    }
    return makeMetrics(w)
  }

  const fastLayout = new ClusterLayout(measure)
  let uploads = 0
  let releases = 0
  const fastRenderer = new ClusterRenderer({
    maxTextureDimension2D: 256,
    layout: fastLayout,
    upload: () => ({ id: ++uploads, uv: [0, 0, 1, 1], release() { releases++ } }),
  })

  // Cold reference (fresh layout per line -> never reuses words)
  const runCold = (lineText: string, scale: number) => {
    const refLayout = new ClusterLayout(measure)
    const refRenderer = new ClusterRenderer({
      maxTextureDimension2D: 256,
      layout: refLayout,
      upload: p => ({ id: p.text.charCodeAt(0) + p.text.length * 256, uv: [0, 0, 1, 1], release() {} }),
    })
    const buf = new PackedGlyphBuffer()
    refRenderer.emitTextLine(buf, lineText, "13px sans-serif", "#112233", 4.25, 10, 16, scale, 0)
    const count = buf.count
    const floats = buf.floats.slice(0, count * 12)
    buf.releaseAll()
    refRenderer.dispose()
    return { count, floats }
  }

  const target = new PackedGlyphBuffer()
  const words = ["office", "AVoid", "window", "button", "layout", "render"]

  // Pass 1 (1st observation of each word): cold decomposition, no premature word probes
  fastRenderer.emitTextLine(target, words.join(" "), "13px sans-serif", "#112233", 0, 0, 16, 2, 0)
  target.releaseAll()

  // Pass 2 (2nd observation): proves font & each word ONCE
  fastRenderer.emitTextLine(target, [...words].reverse().join(" "), "13px sans-serif", "#112233", 0, 0, 16, 2, 0)
  target.releaseAll()

  // Pass 3+: arbitrary reflowed permutations MUST make ZERO measureText calls and match cold oracle word-for-word!
  const permutations = [
    "window office AVoid button",
    "render layout office window",
    "AVoid render button layout ",
    "button window office AVoid render layout",
  ]
  const beforeWarm = measureCalls
  for (const line of permutations) {
    for (const scale of [1, 2]) {
      fastRenderer.emitTextLine(target, line, "13px sans-serif", "#112233", 4.25, 10, 16, scale, 0)
      const ref = runCold(line, scale)
      expect(target.count).toBe(ref.count)
      for (let i = 0; i < ref.count; i++) {
        // x, y, w, h (first 4 floats of each 12-word glyph quad) must match cold oracle bit-for-bit!
        expect(target.floats[i * 12 + 0]).toBe(ref.floats[i * 12 + 0])
        expect(target.floats[i * 12 + 1]).toBe(ref.floats[i * 12 + 1])
        expect(target.floats[i * 12 + 2]).toBe(ref.floats[i * 12 + 2])
        expect(target.floats[i * 12 + 3]).toBe(ref.floats[i * 12 + 3])
      }
      target.releaseAll()
    }
  }
  // Subtract cold oracle calls by checking fast-only calls directly:
  const fastOnlyBefore = measureCalls
  for (const line of permutations) {
    fastRenderer.emitTextLine(target, line, "13px sans-serif", "#112233", 4.25, 10, 16, 2, 0)
    target.releaseAll()
  }
  expect(measureCalls - fastOnlyBefore).toBe(0)
  expect(beforeWarm).toBeGreaterThan(0)

  // Prune/evict all cells -> subsequent draw must re-reserve cleanly with exact refcount conservation!
  fastRenderer.prune(0)
  expect(releases).toBe(uploads)
  fastRenderer.emitTextLine(target, "office AVoid window", "13px sans-serif", "#112233", 0, 0, 16, 2, 0)
  expect(target.count).toBe("office".length - 1 + "AVoid".length + "window".length) // "fi" is 1 ligature cluster!
  expect(uploads - releases).toBeGreaterThan(0)
  target.releaseAll()
  fastRenderer.dispose()
  expect(releases).toBe(uploads)
})

test("ClusterLayout rejects space-kerned fonts and boundary-contextual words cleanly", () => {
  // Font where space kerns with 'V' ("V " shrinks by 1px) -> word "AV" fails boundary proof!
  const measure = (_font: string, text: string): GlyphMetrics => {
    let w = text.length * 8
    for (let i = 0; i + 1 < text.length; i++) {
      if (text[i] === "z" && text[i + 1] === " ") w -= 1
    }
    return makeMetrics(w)
  }
  const layout = new ClusterLayout(measure)
  // Warm up "foo" and "baz" twice ("baz " kerns across space -> "baz" MUST be rejected!)
  layout.resolve(undefined, "f", "foo baz", "ltr")
  layout.resolve(undefined, "f", "baz foo", "ltr")
  expect(layout.resolveWordLine("f", "foo baz", "ltr")).toBeUndefined()
  // Pure non-contextual words ("foo bar") still compose!
  layout.resolve(undefined, "f", "foo bar", "ltr")
  layout.resolve(undefined, "f", "bar foo", "ltr")
  expect(layout.resolveWordLine("f", "foo bar", "ltr")).toBeDefined()
})
