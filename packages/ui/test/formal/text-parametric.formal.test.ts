import { expect, test } from "bun:test"
import { createTestWasmWebText, type CanvasMeasureContext } from "../wasm-text-helper"
import { DecimalRuns } from "../../src/text/decimal-runs"
import { HeadlessInput } from "../../../testing/src/input"
import { Paragraph, type ParagraphProps } from "../../src"
import { createScene, FineTree, ParagraphSelection, type ParagraphCache } from "../../src/host"
import { ParagraphLinks } from "../../src/text/paragraph-links"
import { manualFrames, noResources } from "../harness"
import { observePresenter } from "./engine-presenter"
import { shrinkTrace } from "./laws"

const baseFont = "10px sans-serif"
const italicFont = "italic 10px sans-serif"
const tallFont = "14px sans-serif"
const deepFont = "10px deep"

interface ShapedResult {
  readonly width: number
  readonly stops: readonly number[]
  readonly actualBoundingBoxLeft: number
  readonly actualBoundingBoxRight: number
  readonly actualBoundingBoxAscent: number
  readonly actualBoundingBoxDescent: number
  readonly fontBoundingBoxAscent: number
  readonly fontBoundingBoxDescent: number
}

interface AdversarialShaper {
  shape(text: string, font: string, direction: "ltr" | "rtl"): ShapedResult
}

/**
 * Deterministic adversarial shaper combining:
 * - Non-additive negative & positive kerning ("AV" = 7, "VA" = 11, "To" = 8)
 * - Multi-to-one ligatures ("ffi" = 8, "fi" = 6) with interior caret stops
 * - RTL kerning ("אב" = 8) measured from the logical leading edge
 * - Overhanging italic ink (left = 2.5, right = width + 3.5)
 * - Heterogeneous fallback ascent/descent faces ("14px sans-serif" high ascent, "10px deep" deep descent)
 */
const adversarialShaper: AdversarialShaper = {
  shape(text, font, direction) {
    const italic = font === italicFont
    const tall = font === tallFont
    const deep = font === deepFont
    const stops = [0]
    let x = 0
    for (let i = 0; i < text.length;) {
      if (text.startsWith("ffi", i)) {
        stops.push(x + 2.5, x + 5.5, x + 8)
        x += 8; i += 3
      } else if (text.startsWith("fi", i)) {
        stops.push(x + 3, x + 6)
        x += 6; i += 2
      } else if (text.startsWith("AV", i)) {
        stops.push(x + 3.5, x + 7)
        x += 7; i += 2
      } else if (text.startsWith("VA", i)) {
        stops.push(x + 5.5, x + 11)
        x += 11; i += 2
      } else if (text.startsWith("To", i)) {
        stops.push(x + 4.25, x + 8)
        x += 8; i += 2
      } else if (text.startsWith("אב", i)) {
        stops.push(x + 4, x + 8)
        x += 8; i += 2
      } else {
        const cp = text.codePointAt(i)!
        const len = cp > 0xffff ? 2 : 1
        const ch = text.slice(i, i + len)
        const w = ch === "1" ? 3 : ch === "f" ? 4 : ch === "i" ? 3 : ch === " " ? 4 : 5
        x += w
        if (len === 2) stops.push(x, x)
        else stops.push(x)
        i += len
      }
    }
    const fontAscent = tall ? 12 : deep ? 6 : 8
    const fontDescent = tall ? 4 : deep ? 7 : 2
    const inkAscent = italic ? fontAscent + 1 : fontAscent
    const inkDescent = italic ? fontDescent + 1 : fontDescent
    return {
      width: x,
      stops,
      actualBoundingBoxLeft: italic && text.trim() ? 2.5 : 0,
      actualBoundingBoxRight: italic && text.trim() ? x + 3.5 : x,
      actualBoundingBoxAscent: inkAscent,
      actualBoundingBoxDescent: inkDescent,
      fontBoundingBoxAscent: fontAscent,
      fontBoundingBoxDescent: fontDescent,
    }
  },
}

function makeContext(shaper: AdversarialShaper, counters?: { measures: number; carets: number }): CanvasMeasureContext {
  return {
    font: baseFont, direction: "ltr", textAlign: "left", textBaseline: "alphabetic",
    measureText(text) {
      if (counters) counters.measures++
      const s = shaper.shape(text, this.font, this.direction === "rtl" ? "rtl" : "ltr")
      return {
        width: s.width,
        actualBoundingBoxLeft: s.actualBoundingBoxLeft,
        actualBoundingBoxRight: s.actualBoundingBoxRight,
        actualBoundingBoxAscent: s.actualBoundingBoxAscent,
        actualBoundingBoxDescent: s.actualBoundingBoxDescent,
        fontBoundingBoxAscent: s.fontBoundingBoxAscent,
        fontBoundingBoxDescent: s.fontBoundingBoxDescent,
      }
    },
    measureTextCarets(text) {
      if (counters) counters.carets++
      return Float64Array.from(shaper.shape(text, this.font, this.direction === "rtl" ? "rtl" : "ltr").stops)
    },
  }
}

function withShaper<T>(shaper: AdversarialShaper, run: (ctx: CanvasMeasureContext, counters: { measures: number; carets: number }) => T): T {
  const runtime = globalThis as { OffscreenCanvas?: unknown }
  const before = runtime.OffscreenCanvas
  const counters = { measures: 0, carets: 0 }
  const ctx = makeContext(shaper, counters)
  runtime.OffscreenCanvas = class { getContext() { return makeContext(shaper) } }
  try { return run(ctx, counters) }
  finally { runtime.OffscreenCanvas = before }
}

interface CaseInput {
  runs: readonly { text: string; font?: string; href?: string; underline?: boolean; strikethrough?: boolean }[]
  width: number
  height: number
  maxLines: number
  lineHeight: number
  whiteSpace: "pre-wrap" | "normal"
  direction: "auto" | "ltr" | "rtl"
  align: "start" | "center" | "end"
  overflow: "clip" | "ellipsis"
  textTransform: "none" | "uppercase" | "lowercase"
  letterSpacing: number
  tabularNums: boolean
}

function observeCase(
  engine: ReturnType<typeof createTestWasmWebText>,
  cache: ParagraphCache | undefined,
  input: CaseInput,
  revision: number,
  cold: boolean,
) {
  if (cold) engine.clearCache()
  const props: ParagraphProps = { ...input, font: baseFont }
  const next = engine.prepareParagraph(cold ? undefined : cache, props, revision)
  // Read every block's natural width before applying the cold reference's line budget.
  if (cold) void next.idealWidth
  next.wrap(input.width, props)
  const layout = next.wrapped!
  const view = () => ({ cache: next, size: input, props, align: input.align })
  const links = new ParagraphLinks(view, () => {})
  const selection = new ParagraphSelection(view, engine.measureText)
  const extent = selection.textRange()
  let copy: string | undefined
  if (extent) {
    selection.setRange(extent.start, { offset: extent.end })
    copy = selection.copy()
  }
  const carets: (readonly [number | undefined, number | undefined])[] = []
  const hitLinks: (string | undefined)[] = []
  for (const line of layout.lines) {
    if (line.y >= input.height) break
    for (let x = -2; x <= input.width + 2; x += 2) {
      const c = selection.hitCaret({ x, y: line.y + 1 })
      carets.push([c?.offset, c?.x !== undefined ? Math.round(c.x * 1e4) / 1e4 : undefined])
      hitLinks.push(links.at({ x, y: line.y + 1 })?.href)
    }
  }
  const highlights: number[][][] = []
  const source = next.text
  if (extent) {
    for (let a = extent.start; a < extent.end; a += Math.max(1, Math.floor((extent.end - extent.start) / 4))) {
      const b = Math.min(extent.end, a + 2)
      selection.setRange(a, { offset: b })
      highlights.push(selection.highlights().map(h => [
        Math.round(h.x * 1e4) / 1e4, Math.round(h.y * 1e4) / 1e4,
        Math.round(h.width * 1e4) / 1e4, Math.round(h.height * 1e4) / 1e4,
      ]))
    }
  }
  return {
    cache: next,
    obs: {
      height: layout.height,
      rows: layout.lines.map(l => ({
        y: l.y, height: l.height, baseline: l.baseline, width: Math.round(l.width * 1e4) / 1e4,
        left: Math.round(l.left * 1e4) / 1e4, right: Math.round(l.right * 1e4) / 1e4, direction: l.direction,
        frags: l.fragments.map(f => [f.text, Math.round(f.x * 1e4) / 1e4, Math.round(f.advance * 1e4) / 1e4, f.direction]),
      })),
      range: extent ? [extent.start, extent.end, copy] : undefined,
      carets,
      hitLinks,
      highlights,
    },
  }
}

test("adversarial kerning and ligatures use exact caretAdvances without prefix measurement", () => withShaper(adversarialShaper, (ctx, counters) => {
  const engine = createTestWasmWebText(() => ctx)
  try {
    for (const [text, direction, expectedStops] of [
      ["AV", "ltr", [0, 3.5, 7]],
      ["VA", "ltr", [0, 5.5, 11]],
      ["To", "ltr", [0, 4.25, 8]],
      ["fi", "ltr", [0, 3, 6]],
      ["ffi", "ltr", [0, 2.5, 5.5, 8]],
      ["אב", "rtl", [8, 4, 0]], // RTL visual stops ordered from logical leading edge (right=8) to trailing (left=0)
    ] as const) {
      const props: ParagraphProps = { font: baseFont, whiteSpace: "pre-wrap", direction, runs: [{ text }], align: "left" }
      const cache = engine.prepareParagraph(undefined, props, 0)
      cache.wrap(100, props)
      const selection = new ParagraphSelection(() => ({ cache, size: { width: 100, height: 50 }, align: "left" }), engine.measureText)
      const measuresBefore = counters.measures
      const caretsBefore = counters.carets
      for (let i = 0; i < expectedStops.length; i++) {
        const x = expectedStops[i]
        const hit = selection.hitCaret({ x, y: 1 })
        expect(hit?.offset, `${text}[${i}]`).toBe(i)
        expect(hit?.x, `${text}[${i}]`).toBeCloseTo(x, 5)
      }
      // Exactly one measureTextCarets call per fragment and zero prefix measureText calls.
      expect(counters.carets).toBe(caretsBefore + 1)
      expect(counters.measures).toBe(measuresBefore)
    }
  } finally {
    engine.clearCache()
  }
}))

test("overhanging italic ink and opposing ascent/descent faces keep LineExtents union and strict cell bounds", () => withShaper(adversarialShaper, ctx => {
  const engine = createTestWasmWebText(() => ctx)
  const gpu = observePresenter(false, [])
  const clock = manualFrames()
  const viewport = () => ({ width: 120, height: 80, scale: 1 })
  const scene = createScene({
    ...noResources, viewTree: new FineTree(), text: engine, presenter: gpu.presenter, lineTextures: gpu.lineTextures,
    viewport, requestFrame: clock.requestFrame, connectInput: host => new HeadlessInput(host, viewport, engine, () => {}),
    onError(error) { throw error },
  })
  try {
    // Mix tall ascent (12/4), deep descent (6/7), and italic overhang (left=2.5, right=+3.5) on one line.
    const runs = [
      { text: "fi", font: italicFont, href: "/italic", underline: true },
      { text: "AV", font: tallFont, href: "/tall" },
      { text: "To", font: deepFont, strikethrough: true },
    ]
    const props: ParagraphProps = { font: baseFont, whiteSpace: "pre-wrap", lineHeight: 10, runs, align: "left" }
    const cache = engine.prepareParagraph(undefined, props, 0)
    cache.wrap(120, props)
    const line = cache.wrapped!.lines[0]
    // Coordinate-wise max: ascent = max(8, 9, 12, 6) = 12, descent = max(2, 3, 4, 7) = 7 -> height = 19, baseline = 12.
    expect(line.height).toBe(19)
    expect(line.baseline).toBe(12)
    expect(line.width).toBe(6 + 7 + 8)
    expect(line.left).toBe(-2.5)
    expect(line.right).toBe(21) // italic "fi" ends at 6 + 3.5 = 9.5 <= 21

    // Link hit-testing strictly uses occupied cell [0, 6), never ink overhang at x = -1.
    const links = new ParagraphLinks(() => ({ cache, size: { width: 120, height: 80 }, props, align: "left" }), () => {})
    expect(links.at({ x: -1, y: 5 })).toBeUndefined()
    expect(links.at({ x: 0, y: 5 })?.href).toBe("/italic")
    expect(links.at({ x: 5.99, y: 5 })?.href).toBe("/italic")
    expect(links.at({ x: 6, y: 5 })?.href).toBe("/tall")
    expect(links.at({ x: 13, y: 5 })).toBeUndefined()

    // Scene recording draws underlines strictly over occupied link cells [0, 6) and [6, 13), and strikethrough over [13, 21).
    scene.update(() => Paragraph({ font: baseFont, width: 120, height: 80, lineHeight: 10, whiteSpace: "pre-wrap", runs }))
    clock.run(0)
    const rules = gpu.observe().paint.filter(([kind]) => kind === 0).map(([, box]) => box)
    expect(rules).toEqual([[0, 13, 6, 1], [6, 13, 7, 1], [13, 8, 8, 1]])
  } finally {
    scene.dispose()
    engine.clearCache()
  }
}))

test("hot incremental engine matches cold full-text reference under adversarial kerning, ligatures, overhang and bidi", () => withShaper(adversarialShaper, ctx => {
  const hot = createTestWasmWebText(() => ctx)
  const cold = createTestWasmWebText(() => makeContext(adversarialShaper))
  const fragments = [
    "AVfi", "VA To", "ffi12", "אבAV", "AVאבfi", "אב גד", "To\nAVfi", "fi\r\nאב12", "AV\fTo", "1234", "",
  ]
  const fonts = [undefined, italicFont, tallFont, deepFont] as const

  function genCase(seed: number): CaseInput {
    let s = seed
    const next = (n: number) => ((s = (Math.imul(1664525, s) + 1013904223) >>> 0) >>> 8) % n
    const pick = <T,>(arr: readonly T[]) => arr[next(arr.length)]
    const runCount = 1 + next(3)
    const runs = Array.from({ length: runCount }, (_, i) => ({
      text: pick(fragments),
      font: pick(fonts),
      href: next(2) ? `/r${i}` : undefined,
      underline: Boolean(next(3) === 0),
    }))
    return {
      runs,
      width: pick([0, 6, 10, 15, 24, 48]),
      height: pick([0, 14, 30, 80]),
      maxLines: pick([0, 1, 2, 4, Infinity]),
      lineHeight: pick([10, 16, 22]),
      whiteSpace: pick(["pre-wrap", "normal"] as const),
      direction: pick(["auto", "ltr", "rtl"] as const),
      align: pick(["start", "center", "end"] as const),
      overflow: pick(["clip", "ellipsis"] as const),
      textTransform: pick(["none", "uppercase", "lowercase"] as const),
      letterSpacing: pick([0, -1, 1]),
      tabularNums: Boolean(next(2)),
    }
  }

  type Step = { input: CaseInput; revision: number }
  function replay(steps: readonly Step[]) {
    hot.clearCache()
    let hotCache: ParagraphCache | undefined
    for (let i = 0; i < steps.length; i++) {
      const { input, revision } = steps[i]
      const h = observeCase(hot, hotCache, input, revision, false)
      hotCache = h.cache
      const c = observeCase(cold, undefined, input, revision, true)
      if (!Bun.deepEquals(h.obs, c.obs)) return { step: i, expected: c.obs, actual: h.obs }
    }
  }

  try {
    for (let seed = 1; seed <= 48; seed++) {
      const steps: Step[] = []
      let revision = 0
      let current = genCase(seed * 7919)
      for (let j = 0; j < 20; j++) {
        const next = genCase((seed * 31 + j) * 104729)
        if (j % 6 === 5) revision++
        current = j % 3 === 0 ? next : { ...current, width: next.width, maxLines: next.maxLines, overflow: next.overflow, align: next.align }
        steps.push({ input: current, revision })
      }
      const failure = replay(steps)
      if (failure) {
        const reduced = shrinkTrace(steps.slice(0, failure.step + 1), trace => Boolean(replay(trace)))
        throw new Error(`Adversarial mismatch on seed ${seed}: ${JSON.stringify(replay(reduced))}\nReduced: ${JSON.stringify(reduced)}`)
      }
    }
  } finally {
    hot.clearCache()
    cold.clearCache()
  }
}))

test("DecimalRuns admits local pair kerning, rejects order-3 contextual substitution, and documents order-4 boundary", () => {
  // Helper: build a synthetic DecimalRuns shaper where pair kerning is non-uniform, with optional contextual override.
  const baseWidth = (ch: string) => ch === "1" ? 4 : ch === "." ? 3 : 6
  const kern = (a: string, b: string) => a === "1" && b === "." ? -0.5 : a === "7" && b === "4" ? -0.75 : 0
  function makeDecimalComposer(override?: { pattern: string; delta: number }) {
    const face = { name: baseFont }
    const measure = (text: string) => {
      let width = 0
      const positions: number[] = []
      for (let i = 0; i < text.length; i++) {
        positions.push(width)
        width += baseWidth(text[i]) + (i + 1 < text.length ? kern(text[i], text[i + 1]) : 0)
      }
      if (override && text.includes(override.pattern)) width += override.delta
      return { width, positions }
    }
    return new DecimalRuns({
      fontFor: () => face,
      measure(_font, text) {
        const { width } = measure(text)
        return {
          width, actualBoundingBoxLeft: 0, actualBoundingBoxRight: width,
          actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2,
          fontBoundingBoxAscent: 8, fontBoundingBoxDescent: 2,
        }
      },
      advance: (_font, text) => measure(text).width,
      shape(_font, text) {
        const { positions } = measure(text)
        const hitIndex = override ? text.indexOf(override.pattern) : -1
        const glyphs = new Float64Array(text.length * 4)
        for (let i = 0; i < text.length; i++) {
          glyphs[4 * i] = hitIndex >= 0 && i === hitIndex ? 999 : text.charCodeAt(i)
          glyphs[4 * i + 1] = positions[i] + (hitIndex >= 0 && i > hitIndex ? override!.delta : 0)
          glyphs[4 * i + 2] = 0
          glyphs[4 * i + 3] = i
        }
        return [{ face: 0, glyphs }]
      },
    })
  }

  // 1. Local pairwise kerning (non-uniform, non-additive) is admitted and exact for valid decimals up to 24 UTF-16 units.
  const local = makeDecimalComposer()
  const sample = "747412345678901.741"
  const composed = local.measure(baseFont, sample, 0)
  expect(composed).toBeDefined()
  let expectedWidth = 0
  for (let i = 0; i < sample.length; i++) {
    expectedWidth += baseWidth(sample[i]) + (i + 1 < sample.length ? kern(sample[i], sample[i + 1]) : 0)
  }
  expect(composed!.width).toBeCloseTo(expectedWidth, 6)
  // Non-decimal inputs (multiple dots, clocks, commas, signs) are never admitted.
  expect(local.measure(baseFont, "1.2.3", 0)).toBeUndefined()
  expect(local.measure(baseFont, "12:34", 0)).toBeUndefined()
  expect(local.measure(baseFont, "1,234", 0)).toBeUndefined()
  expect(local.measure(baseFont, "-12.3", 0)).toBeUndefined()

  // 2. Order-3 contextual substitution ("741") is detected by the order-3 de Bruijn probe and rejected cleanly.
  const order3 = makeDecimalComposer({ pattern: "741", delta: -1 })
  expect(order3.measure(baseFont, "123.45", 0)).toBeUndefined()
  expect(order3.measure(baseFont, "741", 0)).toBeUndefined()

  // 3. Revision change clears rejection/admission table cleanly.
  const order4 = makeDecimalComposer({ pattern: "1234", delta: 0 })
  expect(order4.measure(baseFont, "123.45", 0)).toBeDefined()
  order4.clear()
  expect(order4.measure(baseFont, "123.45", 1)).toBeDefined()
})
