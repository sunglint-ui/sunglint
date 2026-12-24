import { expect, test } from "bun:test"
import { DecimalRuns, isShortDecimal } from "@sunglint/ui/host"
import { modelCheck } from "../../../ui/test/formal/model-checker"

const regular = {}, contextual = {}
const metrics = (text: string) => ({
  width: text.length * 4, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2,
  actualBoundingBoxLeft: 0, actualBoundingBoxRight: text.length * 4,
})

function glyphs(text: string): Float64Array {
  const g = new Float64Array(4 * text.length)
  for (let i = 0; i < text.length; i++) {
    g[4 * i] = text.charCodeAt(i)
    g[4 * i + 1] = 4 * i
    g[4 * i + 3] = i
  }
  return g
}

type State = { face: number; seen: number }
const events = ["measure", "draw", "clock", "switch", "revision", "clear"] as const
type Event = typeof events[number]
const initial = { seen: 0, face: 0 }

function machine(seed: State) {
  let calls = 0, face = 0, revision = 0
  const runs = new DecimalRuns({
    fontFor: () => face ? contextual : regular,
    measure: (_, value) => metrics(value),
    advance: (_, value) => metrics(value).width,
    shape(font, text) {
      calls++
      const g = glyphs(text)
      // The middle glyph changes only with BOTH neighbours. Every advance and isolated pair still agrees.
      if (font === contextual) {
        const start = text.indexOf("123")
        if (start >= 0) g[(start + 1) * 4] = 999
      }
      return [{ face: 0, glyphs: g }]
    },
  })
  for (face = 0; face < 2; face++) if (seed.seen & (1 << face)) runs.measure("a", "123", revision)
  face = seed.face
  return (event: Event) => {
    calls = 0
    let accepted = false
    const ids: number[] = []
    switch (event) {
      case "measure": accepted = runs.measure("a", "123", revision)?.width === 12; break
      case "draw": accepted = runs.draw("a", "123", revision, (_, __, id) => { ids.push(id); return true }); break
      case "clock": accepted = !!runs.measure("a", "1:23", revision); break
      case "switch": face ^= 1; break
      case "revision": revision++; break
      case "clear": runs.clear(); break
    }
    return { accepted, probed: calls > 0, ids }
  }
}

test("exhaustive BFS shares decimal admission and rejection across measurement and drawing", () => {
  const reads = (e: Event) => e === "measure" || e === "draw"
  const step = (s: State, e: Event) => {
    const seen = e === "revision" || e === "clear" ? 0 : reads(e) ? s.seen | (1 << s.face) : s.seen
    const state = { seen, face: e === "switch" ? s.face ^ 1 : s.face }
    return { state, ...machine(s)(e) }
  }
  const report = modelCheck<State, Event, ReturnType<typeof step>>({
    name: "DecimalAdmission", initial, events: () => events, step,
    transitionInvariants: [
      {
        name: "reject-contextual-glyphs-even-at-equal-width",
        check: (s, e, r) => r.accepted === (reads(e) && s.face === 0),
        fault: (s, e, r) => s.face && e === "measure" ? { ...r, accepted: true } : undefined,
      }, {
        name: "probe-once-per-face-and-generation",
        check: (s, e, r) => r.probed === (reads(e) && !(s.seen & (1 << s.face))),
        fault: (s, e, r) => s.seen && e === "draw" && !r.probed ? { ...r, probed: true } : undefined,
      }, {
        name: "publish-only-the-admitted-glyph-sequence",
        check: (s, e, r) => r.ids.join() === (e === "draw" && !s.face ? "49,50,51" : ""),
        fault: (s, e, r) => s.face && e === "draw" ? { ...r, ids: [49] } : undefined,
      },
    ],
  }, (trace, { state: _, ...result }) => {
    const run = machine(initial)
    expect(trace.map(run).at(-1)).toEqual(result)
  })
  expect(report.states).toBe(8)
  expect(report.transitions).toBe(48)
})

test("decimal eligibility is the bounded language of unsigned integers and fixed-point labels", () => {
  function visit(text: string, phase: "start" | "integer" | "separator" | "fraction" | "dead") {
    expect(isShortDecimal(text)).toBe(phase === "integer" || phase === "fraction")
    if (text.length >= 5) return
    visit(text + "7", phase === "dead" ? "dead" : phase === "start" || phase === "integer" ? "integer" : "fraction")
    visit(text + ".", phase === "integer" ? "separator" : "dead")
    for (const c of [":", " ", "\n", "１"]) visit(text + c, "dead")
  }
  visit("", "start")
  for (let n = 1; n <= 32; n++) {
    expect(isShortDecimal("0".repeat(n))).toBe(n <= 24)
    expect(isShortDecimal("1." + "9".repeat(n))).toBe(n + 2 <= 24)
  }
})

test("all triples occur in the probe and failed evidence never admits a pair", () => {
  for (const fault of ["none", "id", "face", "source", "y", "x", "negative", "nan", "missing", "width", "single", "probe"]) {
    let samples = 0
    const runs = new DecimalRuns({
      fontFor: () => regular,
      measure: (_, text) => metrics(text),
      advance: (_, text) => text === "12" && fault === "width" ? 9 : metrics(text).width,
      shape(_, text) {
        samples++
        const g = glyphs(text)
        if (text.length > 24) {
          if (fault === "none") {
            const windows = new Set(Array.from({ length: text.length - 2 }, (_, i) => text.slice(i, i + 3)))
            expect(windows.size).toBe(11 ** 3)
            expect(new Set(text)).toEqual(new Set(".0123456789"))
          }
          if (fault === "probe") g[text.indexOf("123") * 4 + 5] += 1
        }
        if (text === "1" && fault === "single") g[0] = 70
        if (text === "12") {
          if (fault === "id") g[4] = 70
          if (fault === "face") return [{ face: 1, glyphs: g }]
          if (fault === "source") g[7] = 0
          if (fault === "y") g[6] = 1
          if (fault === "x") g[5] = 5
          if (fault === "negative") g[5] = -1
          if (fault === "nan") g[5] = NaN
          if (fault === "missing") return undefined
        }
        return [{ face: 0, glyphs: g }]
      },
    })
    const width = runs.measure("a", "121", 1)?.width
    const warm = samples
    let emitted = 0
    const drawn = runs.draw("a", "121", 1, () => { emitted++; return true })
    expect([width, drawn, emitted, samples], fault).toEqual(fault === "none" ? [12, true, 3, warm] : [undefined, false, 0, warm])
  }
})

test("position prefixes and terminal width agree for nonuniform advances, kerning and opposing ink extrema", () => {
  const unit = (c: string) => c.charCodeAt(0) % 5 + 2
  const kern = (a: string, b: string) => (a.charCodeAt(0) - b.charCodeAt(0)) / 16
  function width(text: string) {
    let w = 0
    for (let i = 0; i < text.length; i++) w += unit(text[i]) + (i ? kern(text[i - 1], text[i]) : 0)
    return w
  }
  const runs = new DecimalRuns({
    fontFor: () => regular,
    measure: (_, t) => ({ ...metrics(t), width: width(t),
      actualBoundingBoxAscent: t === "7" ? 12 : 8, actualBoundingBoxDescent: t === "9" ? 5 : 2 }),
    advance: (_, t) => width(t),
    shape(_, t) {
      const g = glyphs(t)
      for (let i = 1; i < t.length; i++) {
        g[4 * i + 1] = g[4 * i - 3] + unit(t[i - 1]) + kern(t[i - 1], t[i])
      }
      return [{ face: 0, glyphs: g }]
    },
  })
  for (let n = 1; n <= 24; n++) for (let dot = 0; dot < Math.max(1, n - 1); dot++) {
    const t = Array.from({ length: n }, (_, i) => dot && i === dot ? "." : String((3 * i + n) % 10)).join("")
    const positions: number[] = []
    const draw = () => runs.draw("a", t, 0, (_, __, id, x) => {
      expect(id).toBe(t.charCodeAt(positions.length))
      positions.push(x)
      return true
    })
    // The shortest runs use the whole-run cache until there is a composable label.
    if (n < 3) {
      expect(draw()).toBe(false)
      expect(runs.measure("a", t, 0)).toBeUndefined()
      continue
    }
    expect(draw()).toBe(true)
    const measured = runs.measure("a", t, 0)!
    expect(measured.width).toBe(width(t))
    expect(measured.extents.ascent).toBe(t.includes("7") ? 12 : 8)
    expect(measured.extents.descent).toBe(t.includes("9") ? 5 : 2)
    expect(positions).toEqual(Array.from(t, (c, i) => width(t.slice(0, i + 1)) - unit(c)))
  }
})

test("only exact adjacent advances can replace the shaped token at a fit boundary", () => {
  const words = new Set(Array.from({ length: 121 }, (_, i) => String(10000 + i)))
  const small = new Set([...words].slice(1))
  for (const fault of ["none", "single", "pair", "probe", "context", "unshaped"]) {
    let probes = 0
    const runs = new DecimalRuns({
      fontFor: () => regular,
      measure: (_, text) => ({ ...metrics(text), width: text === "1" && fault === "single" ? 4 + 2 ** -35 : 4 }),
      advance: () => fault === "pair" ? 8 + 2 ** -36 : 8,
      shape: fault === "unshaped" ? undefined : (_, text) => {
        const g = glyphs(text)
        if (text.length > 24) {
          probes++
          if (fault === "probe") g[5] += 2 ** -35
          if (fault === "context") g[4] = 999
        }
        return [{ face: 0, glyphs: g }]
      },
    })
    expect(runs.projector(regular, small)).toBeUndefined()
    expect(runs.projector(regular, new Set([...small, "office"]))).toBeUndefined()
    expect(probes).toBe(0)
    const project = runs.projector(regular, words)
    for (const word of words) expect(project?.(word)).toBe(fault === "none" ? 20 : undefined)
    expect(project?.("12:34")).toBeUndefined()
    expect(runs.projector(regular, small)?.("123")).toBe(fault === "none" ? 12 : undefined)
    expect(runs.projector(contextual, small)).toBeUndefined()
    if (fault === "none") {
      expect(runs.draw("a", "123", 0, () => true)).toBe(true)
      expect(runs.measure("a", "123", 0)?.width).toBe(12)
    }
    expect(probes).toBe(fault === "unshaped" ? 0 : 1)
    runs.clear()
    expect(runs.projector(regular, small)).toBeUndefined()
  }
})
