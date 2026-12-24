import { expect, test } from "bun:test"
import { isWordComposable, WordRuns } from "@sunglint/ui/host"
import type { NativeGlyphRun } from "../../src/gpu/addon"
import { modelCheck } from "../../../ui/test/formal/model-checker"

interface MockFont {
  readonly kind: "regular" | "wordContextual" | "crossSpaceBad"
}

const regularFont: MockFont = { kind: "regular" }
const wordContextualFont: MockFont = { kind: "wordContextual" }
const crossSpaceBadFont: MockFont = { kind: "crossSpaceBad" }
const fonts: readonly MockFont[] = [regularFont, wordContextualFont, crossSpaceBadFont]

function charAdvance(ch: string): number {
  if (ch === " ") return 3.5
  return 4 + (ch.charCodeAt(0) % 5) * 0.5
}

/** Realistic pairwise space kerning (like Times New Roman) for boundary letters. */
function pairKern(a: string, b: string): number {
  if (a === "A" && b === " ") return -0.75
  if (a === " " && b === "V") return -0.25
  if (a === "a" && b === " ") return -0.125
  if (a === " " && b === "b") return -0.25
  return 0
}

function oracleMeasure(font: MockFont, text: string): number {
  let w = 0
  for (let i = 0; i < text.length; i++) {
    w += charAdvance(text[i])
    if (i > 0) w += pairKern(text[i - 1], text[i])
  }
  if (font.kind === "crossSpaceBad" && text.includes("f i")) w -= 1
  return w
}

function oracleShape(font: MockFont, text: string): readonly NativeGlyphRun[] {
  const g = new Float64Array(4 * text.length)
  let x = 0
  for (let i = 0; i < text.length; i++) {
    if (i > 0) x += pairKern(text[i - 1], text[i])
    let id = text.charCodeAt(i)
    // wordContextual mutates "fi" ONLY when preceded or followed by a space (word-boundary contextual form).
    if (font.kind === "wordContextual" && text.includes(" fi ") && text[i] === "f" && text[i + 1] === "i") {
      id = 999
    }
    // crossSpaceBad mutates "i" across a space after "f" (cross-space contextual rule).
    if (font.kind === "crossSpaceBad" && i >= 2 && text[i - 2] === "f" && text[i - 1] === " " && text[i] === "i") {
      id = 888
      x -= 1
    }
    g[4 * i] = id
    g[4 * i + 1] = x
    g[4 * i + 2] = 0
    g[4 * i + 3] = i
    x += charAdvance(text[i])
  }
  return [{ face: 0, glyphs: g }]
}

function flattenExpected(runs: readonly NativeGlyphRun[]): string {
  const parts: string[] = []
  for (const r of runs) {
    for (let i = 0; i < r.glyphs.length; i += 4) {
      parts.push(`${r.face}:${r.glyphs[i]}@${r.glyphs[i + 1].toFixed(4)},${r.glyphs[i + 2].toFixed(4)}`)
    }
  }
  return parts.join("|")
}

// Demand admission is independent of the proof itself. The Rust suite
// mutates the shaper. Here the oracle supplies independently calculated plans.
function prepare(font: MockFont, words: readonly string[]) {
  if (font === crossSpaceBadFont) return
  return words.map(text => {
    if (font === wordContextualFont && text === "fi") return null
    const glyphs = oracleShape(font, text)[0].glyphs
    return {
      spaceFace: 0, spaceId: 32, advance: oracleMeasure(font, text),
      afterSpace: charAdvance(" ") + pairKern(" ", text[0]), deltaR: pairKern(text.at(-1)!, " "),
      glyphs: Float64Array.from([...text].flatMap((_, i) => [0, glyphs[4 * i], glyphs[4 * i + 1], glyphs[4 * i + 2]])),
    }
  })
}

type State = {
  readonly font: number
  // Two distinct vocabularies per face. Each count saturates after a second observation.
  readonly seen: readonly number[]
}

const events = ["drawAB", "drawBA", "drawBadWord", "drawSingle", "switch", "revision", "clear"] as const
type Event = typeof events[number]
const initial: State = { font: 0, seen: [0, 0, 0, 0, 0, 0] }
const inputs = { drawAB: "alpha beta", drawBA: "beta alpha", drawBadWord: "alpha fi", drawSingle: "alpha" }

function createMachine(seed: State) {
  let font = 0, revision = 0, batches = 0
  const runs = new WordRuns<MockFont>({
    fontFor: () => fonts[font],
    prepare(face, words) { batches++; return prepare(face, words) },
  })
  for (let i = 0; i < seed.seen.length; i++) {
    font = i >> 1
    for (let j = 0; j < seed.seen[i]; j++) runs.resolve("body", i % 2 ? "alpha fi" : "alpha beta", revision)
  }
  font = seed.font
  return (event: Event) => {
    batches = 0
    const emitted: string[] = []
    let accepted = false, expected = ""
    if (event === "switch") font = (font + 1) % fonts.length
    else if (event === "revision") revision++
    else if (event === "clear") runs.clear()
    else {
      const text = inputs[event]
      expected = flattenExpected(oracleShape(fonts[font], text))
      accepted = runs.resolve("body", text, revision)?.draw((_f, face, id, x, y) => {
        emitted.push(`${face}:${id}@${x.toFixed(4)},${y.toFixed(4)}`)
        return true
      }) ?? false
    }
    return { accepted, batches, exact: !accepted || emitted.join("|") === expected, emitted: emitted.length }
  }
}

test("exhaustive BFS verifies cold demand, cross-width reuse, isolation rejection and invalidation", () => {
  const step = (s: State, e: Event) => {
    let font = s.font
    const seen = [...s.seen]
    if (e === "revision" || e === "clear") seen.fill(0)
    else if (e === "switch") font = (font + 1) % fonts.length
    else if (e !== "drawSingle") {
      const id = 2 * font + Number(e === "drawBadWord")
      seen[id] = Math.min(seen[id] + 1, 2)
    }
    return { state: { font, seen } as State, ...createMachine(s)(e) }
  }

  const report = modelCheck<State, Event, ReturnType<typeof step>>({
    name: "WordShapingReuse", initial, events: () => events, step,
    transitionInvariants: [{
      name: "reject-cross-space-font-and-boundary-contextual-word",
      check(s, e, r) {
        const [ab, fi] = s.seen.slice(2 * s.font)
        const ok = e === "drawAB" || e === "drawBA" ? ab > 0 :
          e === "drawBadWord" ? fi > 0 && s.font === 0 : e === "drawSingle" && Math.max(ab, fi) === 2
        return r.accepted === (ok && s.font !== 2)
      },
      fault: (s, e, r) => s.font === 1 && e === "drawBadWord" ? { ...r, accepted: true } : undefined,
    }, {
      name: "only-second-demand-batches-missing-proof",
      check(s, e, r) {
        const [ab, fi] = s.seen.slice(2 * s.font)
        const rejected = s.font === 2 && Math.max(ab, fi) === 2
        const count = e === "drawAB" || e === "drawBA" ? ab : e === "drawBadWord" ? fi : 0
        return r.batches === Number(!rejected && count === 1)
      },
      fault: (s, e, r) => e === "drawBA" && !r.batches && s.font === 0 ? { ...r, batches: 1 } : undefined,
    }, {
      name: "composed-glyphs-match-whole-line-oracle-exactly",
      check: (_s, _e, r) => r.exact,
      fault: (_s, e, r) => e === "drawBA" && r.accepted ? { ...r, exact: false } : undefined,
    }, {
      name: "rejected-or-noncomposable-draw-emits-nothing",
      check: (_s, _e, r) => r.accepted || r.emitted === 0,
      fault: (s, e, r) => s.font === 1 && e === "drawBadWord" ? { ...r, emitted: 5 } : undefined,
    }, {
      name: "single-word-never-triggers-word-shaper-probe",
      check: (_s, e, r) => e !== "drawSingle" || !r.batches,
      fault: (_s, e, r) => e === "drawSingle" ? { ...r, batches: 1 } : undefined,
    }],
    liveness: [{
      name: "recovers-zero-shape-reuse-after-invalidation",
      when: s => s.font < 2 && s.seen[s.font * 2] < 2,
      goal: s => s.font < 2 && s.seen[s.font * 2] === 2,
      fair: (_s, e) => e === "drawAB" || e === "drawBA",
      fault: (s, e, r) => s.font === 0 && (e === "drawAB" || e === "drawBA")
        ? { ...r, state: { ...r.state, seen: [0, ...r.state.seen.slice(1)] } } : undefined,
    }],
  }, (trace, { state: _, ...result }) => {
    const run = createMachine(initial)
    expect(trace.map(run).at(-1)).toEqual(result)
  })
  expect(report.states).toBe(3 * 3 ** 6)
  expect(report.transitions).toBe(report.states * events.length)
})

test("word eligibility covers strictly single-space-delimited printable ASCII multi-word lines", () => {
  expect(isWordComposable("a b")).toBe(true)
  expect(isWordComposable("window button layout")).toBe(true)
  expect(isWordComposable("A".repeat(64) + " B")).toBe(true)
  // Rejected cases
  expect(isWordComposable("")).toBe(false)
  expect(isWordComposable("a")).toBe(false)
  expect(isWordComposable("singleword")).toBe(false)
  expect(isWordComposable(" leading space")).toBe(false)
  expect(isWordComposable("trailing space ")).toBe(true)
  expect(isWordComposable("window ")).toBe(true)
  expect(isWordComposable("trailing space  ")).toBe(false)
  expect(isWordComposable("double  space")).toBe(false)
  expect(isWordComposable("line\nbreak")).toBe(false)
  expect(isWordComposable("tab\tword")).toBe(false)
  expect(isWordComposable("café latte")).toBe(false)
  expect(isWordComposable("中文 排版")).toBe(false)
  expect(isWordComposable("A".repeat(65) + " B")).toBe(false)
})
