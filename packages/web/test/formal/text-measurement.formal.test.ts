import { expect, test } from "bun:test"
import type { GlyphMetrics, ParagraphCache, ParagraphFragment } from "@sunglint/ui/host"
import { MeasurementCache } from "../../src/text/measurement-cache"
import type { CanvasMeasureContext, MeasurementBatches } from "../../src/text/metrics"
import { modelCheck } from "../../../ui/test/formal/model-checker"

const font = "14px sans-serif"
function metrics(width: number): GlyphMetrics {
  return { width, actualBoundingBoxLeft: 1, actualBoundingBoxRight: width + 2,
    actualBoundingBoxAscent: width + 3, actualBoundingBoxDescent: 4 }
}
function fragment(text: string, rtl = false, face = font): ParagraphFragment {
  return { font: face, text, x: 0, advance: 1, direction: rtl ? "rtl" : "ltr", source: { run: 0, start: 0, end: text.length } }
}
function table(
  scalar: (font: string, rtl: boolean, text: string) => number,
  batch: MeasurementBatches["metrics"], locale?: () => string, withAdvances?: MeasurementBatches["withAdvances"],
) {
  const ctx: CanvasMeasureContext = {
    font, direction: "ltr", textAlign: "left", textBaseline: "alphabetic",
    measureText(text) { return metrics(scalar(this.font, this.direction === "rtl", text)) },
  }
  return new MeasurementCache((face, dir) => {
    ctx.font = face
    ctx.direction = dir
    return ctx
  }, locale, { metrics: batch, withAdvances })
}

const requests = [fragment("a"), fragment("b"), fragment("a", true), fragment("b", true)]
const index = (text: string, rtl: boolean) => Number(text === "b") + 2 * Number(rtl)
const events = ["commit", "fallback", "abort", "clear"].flatMap(action =>
  Array.from({ length: 15 }, (_, mask) => ({ action, mask: mask + 1 })))
type Event = typeof events[number]
const abort = Error("abort placement")

// A bit denotes the presence of one exact (string, direction) pair. Reconstruct
// the state through real scalar reads. Probe residency through subsequent misses.
function step(before: number, { action, mask }: Event) {
  let reads = 0, batches = 0
  const cache = table((_, rtl, text) => { reads++; return index(text, rtl) }, (_, __, rtl, texts) => {
    batches++
    return action === "fallback" ? undefined : texts.map(text => metrics(index(text, rtl)))
  })
  const measure = cache.reader()
  const read = (f: ParagraphFragment) => measure(f.font, f.text, f.direction).width
  requests.forEach((request, i) => { if (before & (1 << i)) read(request) })
  reads = 0
  const selected = requests.filter((_, i) => mask & (1 << i))
  const wave = [...selected, ...selected.slice().reverse()]
  let exact = true
  try {
    measure.batch!(wave, () => {
      for (const request of wave) exact &&= read(request) === requests.indexOf(request)
      if (action === "abort") throw abort
      if (action === "clear") cache.clear()
    })
  } catch (error) { if (error !== abort) throw error }
  const scalar = reads
  let state = 0
  requests.forEach((request, i) => {
    const start = reads
    read(request)
    if (reads === start) state |= 1 << i
  })
  return { state, exact, batches, scalar }
}

test("exhaustive BFS keeps one exact measurement demand per missing key and commits only completed waves", () => {
  const report = modelCheck<number, Event, ReturnType<typeof step>>({
    name: "TextMeasurement", initial: 0, events: () => events, step,
    transitionInvariants: [
      {
        name: "scalar-equivalence",
        check: (_, __, r) => r.exact,
        fault: (_, __, r) => ({ ...r, exact: false }),
      }, {
        name: "atomic-admission",
        check: (s, e, r) => r.state === (e.action === "clear" ? 0 : e.action === "abort" ? s : s | e.mask),
        fault: (_, __, r) => ({ ...r, state: r.state ^ 1 }),
      }, {
        name: "independent-groups",
        check: (s, e, r) => {
          const missing = e.mask & ~s
          return r.batches === Number((missing & 3) === 3) + Number((missing & 12) === 12)
        },
        fault: (_, __, r) => ({ ...r, batches: r.batches + 1 }),
      }, {
        name: "one-fallback-per-miss",
        check: (s, e, r) => {
          const misses = requests.filter((_, i) => (e.mask & ~s) & (1 << i)).length
          return r.scalar === (e.action === "fallback" ? misses : misses - 2 * r.batches)
        },
        fault: (_, __, r) => ({ ...r, scalar: r.scalar + 1 }),
      },
    ],
  })
  expect([report.states, report.transitions]).toEqual([16, 960])
})

test("a sweep does not evict later hits, even one entry over the persistent budget", () => {
  let reads = 0
  const cache = table(() => ++reads, (_, __, ___, texts) => texts.map(() => metrics(++reads)))
  const measure = cache.reader()
  for (let i = 0; i < 1024; i++) measure(font, String(i))
  const rows = Array.from({ length: 1025 }, (_, i) => fragment(String(i - 1)))
  measure.batch!(rows, () => {
    for (let i = 0; i < rows.length; i++) expect(measure(font, rows[i].text).width).toBe(i || 1025)
  })
  expect(reads).toBe(1025)
})

test("predictions expire independently and cannot change the face, locale, direction or text of a demand", () => {
  let locale = "ja", hits = 0
  const cache = table(() => ++hits, (_, __, ___, texts) => texts.map(() => metrics(400)), () => locale)
  const measure = cache.reader()
  const prior: ParagraphCache = {
    font, text: "old", runs: [{ text: "old" }], revision: 0, idealWidth: 10, whiteSpace: "normal", direction: "auto",
    wrapped: { lines: [{ fragments: [fragment("old")], height: 10, baseline: 8, y: 0, width: 10, left: 0, right: 10, direction: "ltr" }],
      lineHeight: 10, width: 20, height: 10, maxLines: 1, overflow: "clip" },
    wrap: () => false,
  }
  const start = (suffix: string) => cache.prefetch(["a", "b"].map(value =>
    [prior, { font, runs: [{ text: value + suffix }] }] as const))
  const endA = start("A"), endB = start("B")
  endA?.()
  expect(measure(font, "aA").width).toBe(1)
  expect(measure("16px serif", "aB").width).toBe(2)
  expect(measure(font, "aB", "rtl").width).toBe(3)
  locale = "en"
  expect(measure(font, "aB").width).toBe(4)
  locale = "ja"
  expect(measure(font, "aB").width).toBe(400)
  endB?.()
  expect(measure(font, "aB").width).toBe(400)
  expect(measure(font, "bB").width).toBe(5)
  expect(measure(font, "bA").width).toBe(6)
})

test("exhaustive BFS scopes full row evidence to successful preparations in the current generation", () => {
  const bodies = ["AV", "office"]
  const source = "AV\r\noffice\n"
  const actions = ["commit", "warm", "abort", "clear", "partial", "bidi", "space", "oversize"] as const
  type Action = typeof actions[number]
  const step = (before: number, action: Action) => {
    let scalar = 0, full = 0, accepted = false
    const cache = table(() => ++scalar, (_, __, ___, words) => {
      full++
      return action === "partial" ? [metrics(9)] : words.map(text => metrics(text.length))
    }, undefined, (_, __, ___, prepare, prime) => {
      if (action !== "warm") accepted = !!prime?.(action === "oversize" ? ["A".repeat(256), "office"] : bodies)
      return prepare()
    })
    const measure = cache.reader()
    const owner = {}
    if (before) for (const text of bodies) measure(font, text)
    try {
      const packed = action === "bidi" ? "אב\noffice\n" : action === "space" ? "AV office\n" : source
      measure.prepareRows!(owner)!(font, "", packed, () => {
        if (action === "clear") cache.clear()
        if (action === "abort") throw abort
      })
    } catch (error) { if (error !== abort) throw error }
    const finish = measure.placeRows!(owner)
    const start = scalar
    for (const text of bodies) measure(font, text)
    finish?.()
    const cost = scalar - start
    return { state: Number(!cost), cost, full, accepted }
  }
  const report = modelCheck<number, Action, ReturnType<typeof step>>({
    name: "PreparedShaping", initial: 0, events: () => actions, step,
    transitionInvariants: [
      {
        name: "retain-after-success",
        check: (s, e, r) => r.state === (e === "clear" ? 0 : e === "commit" ? 1 : s) && r.cost === 2 * (1 - r.state),
        fault: (_, __, r) => ({ ...r, cost: 1 }),
      }, {
        name: "no-unrelated-ink",
        check: (_, e, r) => r.full === Number(["commit", "abort", "clear", "partial"].includes(e)),
        fault: (_, __, r) => ({ ...r, full: r.full + 1 }),
      }, {
        name: "complete-reply",
        check: (_, e, r) => r.accepted === ["commit", "abort", "clear"].includes(e),
        fault: (_, __, r) => ({ ...r, accepted: !r.accepted }),
      },
    ],
  })
  expect([report.states, report.transitions]).toEqual([2, 16])
})

test("prepared ink belongs to one paragraph and one placement even if another paragraph wraps first", () => {
  let reads = 0
  const cache = table(() => ++reads, (_, __, ___, texts) => texts.map(() => metrics(100)), undefined,
    (_, __, source, prepare, prime) => {
      prime?.(source.trim().split("\n"))
      return prepare()
    })
  const measure = cache.reader()
  const a = {}, b = {}
  const prepare = (owner: object, source: string) => measure.prepareRows!(owner)!(font, "", source, () => {})
  prepare(a, "apple\napricot\n")
  prepare(b, "banana\nberry\n")
  const finish = measure.placeRows!(b)
  expect(measure(font, "apple").width).toBe(1)
  expect(measure(font, "banana").width).toBe(100)
  finish?.()
  expect(measure.placeRows!(b)).toBeUndefined()
  expect(measure(font, "banana").width).toBe(100)
  expect(measure(font, "berry").width).toBe(2)
  const end = measure.placeRows!(a)
  expect(measure(font, "apricot", "rtl").width).toBe(3)
  expect(measure(font, "apricot").width).toBe(100)
  end?.()
  prepare(b, "pear\npeach\n")
  cache.clear()
  expect(measure.placeRows!(b)).toBeUndefined()
  expect(measure(font, "pear").width).toBe(4)
})
