import { modelCheck } from "./model-checker"
import { expect, test } from "bun:test"
import { PackedGlyphBuffer } from "../../src/render/resources"
import { ClusterLayout } from "../../src/text/cluster-layout"
import { ClusterRenderer } from "../../src/render/text/cluster-renderer"

const line = { y: 3, height: 12, baseline: 8, direction: "ltr" as const, width: 8, left: 0, right: 8, fragments: [] }
const paints = [{ x: 0, text: "a", font: "f", direction: "ltr" as const, color: "#112233" as const, underline: 0 }]

function measure(_font: string, text: string) {
  const width = text.length * 8
  return { width, actualBoundingBoxLeft: 0, actualBoundingBoxRight: width,
    actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 }
}

test("every prefix, line encoding and tint consumes the same resident ink", () => {
  for (const text of ["Hello world", "l".repeat(64), "12.42 42", "一二三二一"]) {
    const uploads: string[] = []
    const target = new PackedGlyphBuffer()
    const source = new ClusterRenderer({
      maxTextureDimension2D: 128, layout: new ClusterLayout(measure),
      upload: p => ({ id: uploads.push(p.text), uv: [0, 0, 1, 1], release() {} }),
    })
    for (const scale of [1, 1.5, 2]) for (let i = 1; i <= text.length; i++) {
      const label = text.slice(0, i)
      source.emitTextLine(target, label, "f", "#aaaaaa", 0, 0, 12, scale, 0)
      expect(target.count).toBe(label.trim().replaceAll(" ", "").length)
      target.releaseAll()
      source.emitParagraph(target, line, [{ ...paints[0], text: label }], i, scale, 0)
      expect(uploads.length).toBe([1, 1.5, 2].indexOf(scale) * new Set(text.replaceAll(" ", "")).size +
        new Set(label.replaceAll(" ", "")).size)
      target.releaseAll()
    }
    source.dispose()
  }
})

test("the smallest independently drawable unit keeps marks, emoji and connected scripts intact", () => {
  const uploads: string[] = []
  const source = new ClusterRenderer({
    maxTextureDimension2D: 128, layout: new ClusterLayout(measure),
    upload: p => ({ id: uploads.push(p.text), uv: [0, 0, 1, 1], release() {} }),
  })
  const target = new PackedGlyphBuffer()
  source.emitTextLine(target, "e\u0301 👩🏽‍💻 سلام 🇨🇦", "f", "#abcdef", 0, 0, 14, 1, 0)
  expect(uploads).toEqual(["e\u0301", "👩🏽‍💻", "سلام", "🇨🇦"])
  target.releaseAll()
  source.dispose()
})

test("prefix commands acquire before replacement and depend on observed geometry", () => {
  let uploads = 0, encodes = 0
  const source = new class extends ClusterRenderer {
    override emitTextLine(...args: Parameters<ClusterRenderer["emitTextLine"]>) {
      encodes++
      super.emitTextLine(...args)
    }
  }({
    maxTextureDimension2D: 128, layout: new ClusterLayout(measure),
    upload: () => ({ id: ++uploads, uv: [0, 0, 1, 1], release() {} }),
  })
  const row = { text: "A", y: 0, height: 12, baseline: 8, ink: { left: 0, right: 8 } }
  const second = { ...row, y: 12, text: "B" }
  const old = new PackedGlyphBuffer(), next = new PackedGlyphBuffer()
  const prefix = source.emitText(old, { height: 24, lines: [row, second] }, "f", "#112233", 24, 12, 1, 0)
  const page = old.runTextures[0]!
  for (const first of [row, { ...row, y: 1 }, { ...row, height: 13 }, { ...row, baseline: 9 },
    { ...row, ink: { left: -1, right: 8 } }, { ...row, ink: { left: 0, right: 9 } }]) {
    encodes = 0
    source.emitText(next, { height: 24, lines: [first, second] }, "f", "#112233", 24, 12, 1, 0, prefix)
    expect(encodes).toBe(first === row ? 0 : 2)
    expect(next.count).toBe(2)
    expect(page.references).toBe(next.runTextures[0] === page ? 2 : 1)
    next.releaseAll()
    expect(page.references).toBe(1)
  }
  old.releaseAll()
  expect(page.references).toBe(0)
  source.dispose()
})

test("failed reservation publishes no partial command and pruning respects every live cell", () => {
  for (const limit of [2, 3, 8, 16]) {
    let uploads = 0, releases = 0, fail = true
    const source = new ClusterRenderer({
      maxTextureDimension2D: limit, layout: new ClusterLayout(measure),
      upload(p) {
        if (fail && (uploads === 1 || p.text === "b")) throw Error("injected failure")
        return { id: ++uploads, uv: [0, 0, 1, 1], release() { releases++ } }
      },
    })
    const target = new PackedGlyphBuffer()
    const emit = () => source.emitTextLine(target, "ab", "f", "#aaaaaa", 0, 0, 12, 1, 0)
    expect(emit).toThrow("injected")
    expect(target.count).toBe(0)
    fail = false
    emit()
    source.prune(0)
    expect(uploads - releases).toBe(target.count)
    target.releaseAll()
    source.prune(0)
    expect(releases).toBe(uploads)
  }
})

test("pair kerning moves the next glyph while evidence of a substitution keeps its ink together", () => {
  const ink: string[] = []
  const source = new ClusterRenderer({
    maxTextureDimension2D: 128,
    layout: new ClusterLayout((font, text, _rtl, kerning) => {
      const m = measure(font, text)
      m.width -= Number(text.includes("fi")) + Number(kerning && text.includes("AV")) * 2
      return m
    }),
    upload: p => ({ id: ink.push(p.text), uv: [0, 0, 1, 1], release() {} }),
  })
  const target = new PackedGlyphBuffer()
  source.emitTextLine(target, "AVfix", "f", "#112233", 0, 0, 12, 1, 0)
  expect(ink).toEqual(["A", "V", "fi", "x"])
  expect(Array.from(ink, (_, i) => target.floats[i * 12])).toEqual([-1, 5, 13, 28])
  target.releaseAll()
  source.dispose()
})

test("exhaustive BFS retains context, unrounded positions and caret witnesses across device changes", () => {
  const variants = [
    { width: 24, stops: [0, 8, 16, 24] },
    { width: 21, stops: [0, 7, 14, 21] },
    { width: 24, stops: [0, 7, 15, 24] },
  ]
  type State = { variant: number; rtl: boolean; large: boolean }
  const initial: State = { variant: 0, rtl: false, large: false }
  const events = ["reshape", "reverse", "scale", "evict", "repaint"] as const
  type Event = typeof events[number]
  const transition = (s: State, e: Event): State => e === "reshape" ? { ...s, variant: (s.variant + 1) % variants.length } :
    e === "reverse" ? { ...s, rtl: !s.rtl } : e === "scale" ? { ...s, large: !s.large } : s
  function machine(state: State) {
    let revision = 0, queries = 0
    const uploads: { left: number; text: string }[] = []
    const layout = new ClusterLayout((font, text) => {
      const m = measure(font, text)
      if (text.length === 3) m.width = variants[state.variant].width
      return m
    }, () => { queries++; return variants[state.variant].stops })
    const source = new ClusterRenderer({ layout, maxTextureDimension2D: 256,
      upload: p => ({ id: uploads.push(p), uv: [0, 0, 1, 1], release() {} }),
    })
    const fragment = () => ({ text: state.rtl ? "אבג" : "ABC", font: "f", x: 0, advance: variants[state.variant].width,
      direction: state.rtl ? "rtl" as const : "ltr" as const })
    let owner = fragment()
    const target = new PackedGlyphBuffer()
    const paint = () => {
      const scale = state.large ? 4 : 1
      const x = 0.375
      source.emitParagraph(target, { ...line, width: owner.advance, fragments: [owner] },
        [{ ...paints[0], ...owner, fragment: owner }], x, scale, revision)
      const carets = layout.caretAdvances(owner, [0, 1, 2, 3])
      const ink = Array.from({ length: target.count }, (_, i) => {
        const cell = uploads[target.runTextures[i]!.id - 1]
        return [cell.text, target.floats[i * 12] * scale - cell.left]
      })
      target.releaseAll()
      return { state, ink, stops: Array.from(carets), queries }
    }
    paint()
    return {
      apply(event: Event) {
        const old = queries
        state = transition(state, event)
        if (event === "reshape") revision++
        if (event === "reshape" || event === "reverse") owner = fragment()
        if (event === "evict") source.clearTextures()
        const result = paint()
        return { ...result, queries: queries - old }
      },
      dispose() { source.dispose() },
    }
  }
  function step(state: State, event: Event) {
    const m = machine(state)
    try { return m.apply(event) } finally { m.dispose() }
  }
  const stats = modelCheck<State, Event, ReturnType<typeof step>>({
    name: "ClusterPlacement", initial, events: () => events, step,
    transitionInvariants: [{
      name: "context-before-quantization",
      check(_, __, { state, ink }) {
        const cells = state.rtl ? ["ג", "ב", "א"] : ["A", "B", "C"]
        const glyphs = state.variant === 0 ? cells : [state.rtl ? "אבג" : "ABC"]
        return glyphs.length === ink.length && glyphs.every((g, i) =>
          ink[i][0] === g && ink[i][1] === Math.round((0.375 + i * 8) * (state.large ? 4 : 1)))
      },
      fault: (_, __, r) => r.state.variant === 2 ? { ...r, ink: [["A", 0], ["B", 8], ["C", 16]] } : undefined,
    }, {
      name: "host-stops-are-preserved",
      check: (_, __, r) => r.stops.every((x, i) => x === variants[r.state.variant].stops[i]) && r.stops.length === 4,
      fault: (_, __, r) => r.state.variant === 2 ? { ...r, stops: variants[0].stops } : undefined,
    }, {
      name: "one-query-per-new-fragment",
      check: (_, e, r) => r.queries === Number(e === "reshape" || e === "reverse"),
      fault: (_, e, r) => e === "evict" ? { ...r, queries: 1 } : undefined,
    }],
  }, (trace, expected) => {
    const m = machine(initial)
    try { expect(trace.map(m.apply).at(-1)).toEqual(expected) } finally { m.dispose() }
  })
  expect(stats.states).toBe(12)
  expect(stats.transitions).toBe(60)
})

test("scalar three-character contexts match the complete advance in plain and rich commands", () => {
  for (const delta of [-3, -1.125, 0.25, 4]) for (const scale of [1, 1.5, 2, 4]) {
    const width = 24 + delta
    const layout = new ClusterLayout((font, value) => {
      const m = measure(font, value)
      if (value.includes("ABC")) m.width += delta
      return m
    })
    const ink: string[] = []
    const renderer = new ClusterRenderer({ layout, maxTextureDimension2D: 256,
      upload: p => ({ id: ink.push(p.text), uv: [0, 0, 1, 1], release() {} }),
    })
    const target = new PackedGlyphBuffer()
    const text = "xABCy"
    renderer.emitTextLine(target, text, "f", "#112233", 0, 3, 12, scale, 0, { ...line, text })
    const words = target.words.slice(0, target.count * 12)
    expect(ink).toEqual(["x", "ABC", "y"])
    expect(target.floats[24]).toBeCloseTo((Math.round((8 + width) * scale) - 1) / scale, 5)
    target.releaseAll()
    renderer.emitParagraph(target, line, [{ ...paints[0], text }], 0, scale, 0)
    expect(target.words.slice(0, target.count * 12)).toEqual(words)
    expect(ink).toHaveLength(3)
    target.releaseAll()
    renderer.dispose()
  }
})

test("cache admission never chooses the unit of ink, including overlong runs", () => {
  const requests: string[] = []
  const layout = new ClusterLayout((font, text) => {
    requests.push(text)
    return measure(font, text)
  })
  const uploads: string[] = []
  const source = new ClusterRenderer({ layout, maxTextureDimension2D: 128,
    upload: p => ({ id: uploads.push(p.text), uv: [0, 0, 1, 1], release() {} }),
  })
  const target = new PackedGlyphBuffer()
  for (const length of [255, 256, 257, 512, 2049]) {
    const text = "l".repeat(length)
    const owner = { ...line, text }
    source.emitTextLine(target, text, "f", "#112233", 0, 0, 12, 1, 0, owner)
    expect([target.count, uploads]).toEqual([length, ["l"]])
    expect(target.floats[(length - 1) * 12]).toBe((length - 1) * 8 - 1)
    target.releaseAll()
    requests.length = 0
    source.emitTextLine(target, text, "f", "#abcdef", 0, 0, 12, 1, 0, owner)
    expect(requests).toHaveLength(0)
    target.releaseAll()
  }
  source.dispose()
})

test("new labels reuse certified subspans without carrying carets between contexts", () => {
  const reads: string[] = []
  const layout = new ClusterLayout((font, text) => {
    reads.push(text)
    return measure(font, text)
  }, (_, text) => text === "ABCxyz" ? [0, 7, 15, 24, 32, 40, 48] : undefined)
  const words = Array.from({ length: 25 }, (_, i) => "ab" + String.fromCharCode(65 + i))
  for (let step = 0; step < words.length; step++) {
    reads.length = 0
    for (let i = 0; i < words.length; i++) {
      const text = words[i] + words[(i + step) % words.length]
      const fresh = layout.resolve(undefined, "f", text, "ltr")
      expect(fresh.map(g => g.x)).toEqual([0, 8, 16, 24, 32, 40])
    }
    if (step) expect(reads.filter(text => text.length < 6)).toEqual([])
  }
  for (const text of ["ABCdef", "ABCxyz", "ABCdef"]) {
    const fragment = { text, font: "f", x: 0, advance: 48, direction: "ltr" as const }
    const ink = layout.resolve(fragment, "f", text, "ltr")
    expect(ink.map(g => g.text)).toEqual(text === "ABCxyz" ? ["ABC", "x", "y", "z"] : [...text])
    expect(layout.caretAdvances(fragment, [0, 1, 2, 3, 4, 5, 6])[1]).toBe(text === "ABCxyz" ? 7 : 8)
  }
})

test("eviction of the split table preserves published geometry and cold reconstruction", () => {
  const layout = new ClusterLayout(measure)
  const box = { ...line, text: "left right" }
  const original = layout.resolve(box, "f", box.text, "ltr")
  const other = layout.resolve(undefined, "f", box.text, "rtl")
  for (let i = 0; i < 8300; i++) layout.measure("f", "span-" + i)
  expect(layout.resolve(box, "f", box.text, "ltr")).toBe(original)
  expect(layout.resolve(undefined, "f", box.text, "ltr")).toEqual(original)
  expect(layout.resolve(undefined, "f", box.text, "rtl")).toEqual(other)
  layout.useRevision(1)
  layout.useRevision(2)
  expect(layout.resolve(box, "f", box.text, "ltr")).not.toBe(original)
})
