import { expect, test } from "bun:test"
import { createTestWasmWebText, type CanvasMeasureContext } from "../wasm-text-helper"
import { isDeepStrictEqual } from "node:util"
import { Paragraph, type Bounds } from "../../src"
import {
  ClusterRenderer, FineTree, ParagraphSelection, createScene, type FragmentPaint,
  type KeyInputEvent, type LineTextures, type ParagraphCache,
} from "../../src/host"
import type { ParagraphSpecProps } from "../../src/runtime/views"
import { occupiedAt } from "../../src/text/paragraph-geometry"
import { ParagraphLinks } from "../../src/text/paragraph-links"
import { HeadlessInput } from "../../../testing/src/input"
import { manualFrames, noResources } from "../harness"
import { observePresenter } from "./engine-presenter"
import { modelCheck } from "./model-checker"

const font = "10px sans-serif"
type Engine = ReturnType<typeof createTestWasmWebText>

function withText(run: (engine: Engine, context: CanvasMeasureContext) => void) {
  const runtime = globalThis as { OffscreenCanvas?: unknown }
  const before = runtime.OffscreenCanvas
  const context: CanvasMeasureContext = {
    font, direction: "ltr", textAlign: "left", textBaseline: "alphabetic",
    measureText(text) {
      const width = text === "1" ? 1 : text.length * 5
      return { width, actualBoundingBoxLeft: 0, actualBoundingBoxRight: width, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 }
    },
  }
  runtime.OffscreenCanvas = class { getContext() { return { ...context } } }
  const engine = createTestWasmWebText(() => context)
  try { run(engine, context) }
  finally { engine.clearCache(); runtime.OffscreenCanvas = before }
}

const initial = { rtl: false, wrap: false, crop: false, inset: false, align: 0, swap: false }
type State = typeof initial
const events = ["rtl", "wrap", "crop", "inset", "align", "swap"] as const
type Event = typeof events[number]
const probes = [0, 9, 10, 14, 15, 19].flatMap(y => Array.from({ length: 31 }, (_, i) => ({ x: i - 1, y })))

// Independent 5×10 grid. Enumerate source cells, transform them, then sample occupied pixels.
function oracle(state: State) {
  const n = state.wrap ? 2 : 4
  const height = state.crop ? 10 : 15
  const count = Math.min(4, n * Math.ceil(height / 10))
  const leading = state.rtl ? 6 : 0
  const left = (state.inset ? 3 : 0) + [leading, 3, 6 - leading][state.align]
  const cells = Array.from({ length: count }, (_, i) => {
    const y = Math.floor(i / n) * 10
    const column = state.rtl ? n - 1 - i % n : i % n
    const box = { x: left + 5 * column, y, width: 5, height: Math.min(10, height - y) }
    return { box, i, href: i % 2 === Number(state.swap) ? "/" + i : undefined }
  })
  const hits = probes.map(({ x, y }) => cells.find(({ box: b }) =>
    b.x <= x && x < b.x + 5 && b.y <= y && y < b.y + b.height)?.href)
  const carets = probes.map(({ x, y }) => {
    if (y >= count / n * 10) return count
    const column = Math.max(0, Math.min(n, Math.round((x - left) / 5)))
    return Math.floor(y / 10) * n + (state.rtl ? n - column : column)
  })
  const selection = probes.map(({ x, y }) => cells.some(({ box: b, i }) =>
    (i === 1 || i === 2) && b.x <= x && x < b.x + 5 && b.y <= y && y < b.y + b.height))
  return { hits, carets, selection, focus: cells.filter(c => c.href).slice(0, 1).map(c => c.box) }
}

function replay(engine: Engine, seed: State, trace: readonly Event[]) {
  let state = seed
  const size = { width: 0, height: 0 }
  let props: ParagraphSpecProps
  let cache: ParagraphCache
  const read = () => ({ cache, size, props, align: props.align, insetLeft: state.inset ? 3 : 0 })
  const links = new ParagraphLinks(read, () => {})
  const selection = new ParagraphSelection(read, engine.measureText)
  function publish() {
    const runs = Array.from(state.rtl ? "אבגד" : "ABCD", (text, i) =>
      ({ text, href: i % 2 === Number(state.swap) ? "/" + i : undefined }))
    props = { font, lineHeight: 10, runs, align: (["start", "center", "end"] as const)[state.align] }
    cache = engine.prepareParagraph(cache, props, 0)
    const width = state.wrap ? 10 : 20
    cache.wrap(width, props)
    size.width = width + 6 + (state.inset ? 3 : 0)
    size.height = state.crop ? 10 : 15
    selection.setRange(1, { offset: 3 })
    links.focus(true)
  }
  publish()
  for (const event of trace) {
    state = event === "align" ? { ...state, align: (state.align + 1) % 3 } : { ...state, [event]: !state[event] }
    publish()
  }
  const boxes = selection.highlights()
  return {
    state, hits: probes.map(p => links.at(p)?.href), carets: probes.map(p => selection.hitCaret(p)?.offset),
    selection: probes.map(({ x, y }) => boxes.some(b => x >= b.x && x < b.x + b.width && y >= b.y && y < b.y + b.height)),
    focus: links.highlights(),
  }
}

test("exhaustive BFS preserves the occupied cells under reflow, placement, clipping and live link edits", () => withText(engine => {
  const report = modelCheck<State, Event, ReturnType<typeof replay>>({
    name: "ParagraphGeometry", initial, events: () => events, step: (s, e) => replay(engine, s, [e]),
    transitionInvariants: [
      {
        name: "half-open-live-link",
        check: (_, __, r) => isDeepStrictEqual(r.hits, oracle(r.state).hits),
        fault: (s, e, r) => e === "swap" ? { ...r, hits: oracle(s).hits } : undefined,
      }, {
        name: "nearest-visual-boundary",
        check: (_, __, r) => isDeepStrictEqual(r.carets, oracle(r.state).carets),
        fault: (_, __, r) => r.state.rtl ? { ...r, carets: oracle({ ...r.state, rtl: false }).carets } : undefined,
      }, {
        name: "clipped-source-selection",
        check: (_, __, r) => isDeepStrictEqual(r.selection, oracle(r.state).selection),
        fault: (_, __, r) => r.state.crop && r.state.wrap ?
          { ...r, selection: oracle({ ...r.state, crop: false }).selection } : undefined,
      }, {
        name: "logical-tab-order",
        check: (_, __, r) => isDeepStrictEqual(r.focus, oracle(r.state).focus),
        fault: (_, __, r) => r.state.rtl && !r.state.wrap ?
          { ...r, focus: r.focus.map(box => ({ ...box, x: box.x - 10 })) } : undefined,
      },
    ],
  }, (trace, result) => expect(replay(engine, initial, trace)).toEqual(result))
  expect([report.states, report.transitions]).toEqual([96, 576])
}))

test("interval lookup agrees with a scan and halves the remaining candidates at every probe", () => {
  for (const count of [0, 1, 2, 3, 31, 128, 4096]) {
    let cursor = 0
    const cells = Array.from({ length: count }, (_, i) => {
      const start = cursor
      const size = (i * 13 % 11) / 4
      cursor += size + (i % 3) / 2
      return { start, size }
    })
    const origin = 1.25
    for (let i = 0; i < count; i += Math.max(1, Math.floor(count / 64))) {
      const { start, size } = cells[i]
      for (const x of [start - 0.125, start, start + size / 2, start + size]) {
        let inspected = 0
        const actual = occupiedAt(cells, origin + x, origin, c => { inspected++; return c.start }, c => c.size)
        expect(actual).toBe(cells.find(c => c.start <= x && x < c.start + c.size))
        expect(inspected).toBeLessThanOrEqual(Math.ceil(Math.log2(count + 1)))
      }
    }
    expect(occupiedAt(cells, origin + cursor, origin, c => c.start, c => c.size)).toBeUndefined()
  }
})

function key(key: string, shiftKey = false): KeyInputEvent {
  return { key, altKey: false, ctrlKey: false, metaKey: false, shiftKey, repeat: false, defaultPrevented: false, preventDefault() {} }
}

test("every displayed cell of an expanded grapheme belongs to its source, across tracking and wraps", () => withText(engine => {
  for (const letterSpacing of [0, 1, -0.5]) for (const columns of [1, 2, 3, 4]) {
    const props = { font, lineHeight: 10, runs: [{ text: "xßa" }], textTransform: "uppercase", letterSpacing } as const
    const cache = engine.prepareParagraph(undefined, props, 0)
    const step = 5 + letterSpacing
    cache.wrap(columns * step, props)
    const size = { width: 100, height: 100 }
    const selection = new ParagraphSelection(() => ({ cache, size, align: undefined }), engine.measureText)
    for (let i = 0; i < 3; i++) {
      selection.setRange(i, { offset: i + 1 })
      expect(selection.copy()).toBe("xßa"[i])
      const boxes = selection.highlights()
      const cells = [0, 1, 2, 3].filter(j => {
        const x = (j % columns + 0.5) * step, y = Math.floor(j / columns) * 10
        return boxes.some(b => b.y === y && b.x <= x && x < b.x + b.width)
      })
      expect(cells, JSON.stringify({ columns, letterSpacing, i })).toEqual([[0], [1, 2], [3]][i])
    }
    if (columns === 4) {
      for (let x = 0; x < 4 * step; x += 0.25) expect(selection.hitCaret({ x, y: 0 })?.x).not.toBe(2 * step)
      selection.setRange(1, { offset: 1 })
      selection.keyDown(key("ArrowRight", true))
      expect(selection.copy()).toBe("ß")
      expect(selection.carets()?.head.x).toBe(3 * step)
    }
  }
}))

test("cross-run graphemes, CRLF, bidi islands and synthetic markers preserve logical ownership", () => withText(engine => {
  for (const value of ["a\u0301", "🙂", "🧑‍🦰", "\r\n"]) for (let i = 1; i < value.length; i++) {
    const props = { font, lineHeight: 10, whiteSpace: "pre-wrap", runs: [{ text: value.slice(0, i) }, { text: value.slice(i) + "z" }] } as const
    const cache = engine.prepareParagraph(undefined, props, 0)
    cache.wrap(100, props)
    const selection = new ParagraphSelection(() => ({ cache, size: { width: 100, height: 30 }, align: undefined }), engine.measureText)
    selection.setRange(0, { offset: i })
    expect(selection.copy()).toBeUndefined()
    for (let x = 0; x < 50; x++) expect([0, value.length, value.length + 1]).toContain(selection.hitCaret({ x, y: 1 })!.offset)
    selection.setRange(0, { offset: value.length })
    expect(selection.copy()).toBe(value)
  }
  const runs = ["a b", " אב", " גד", " c"].map(text => ({ text, href: "/link" }))
  const props = { font, lineHeight: 10, whiteSpace: "pre-wrap", runs, maxLines: 1, overflow: "ellipsis" } as const
  const cache = engine.prepareParagraph(undefined, props, 0)
  const read = () => ({ cache, size: { width: 100, height: 10 }, props, align: undefined })
  const selection = new ParagraphSelection(read, engine.measureText)
  const links = new ParagraphLinks(read, () => {})
  cache.wrap(100, props)
  selection.setRange(6, { offset: 9 })
  expect(selection.highlights()).toEqual([{ x: 20, y: 0, width: 15, height: 10 }])
  cache.wrap(20, props)
  const marker = cache.wrapped!.lines[0].fragments.at(-1)!
  expect(marker.source).toBeUndefined()
  expect(links.at({ x: marker.x + 1, y: 5 })).toBeUndefined()
  selection.setRange(0, { offset: 20 })
  expect(selection.highlights().every(b => b.x + b.width <= marker.x)).toBe(true)
  expect(selection.copy()).not.toContain("…")
}))

test("one lazy measurement serves all consumers of a wrapped snapshot, with no work for full rows", () => withText((engine, context) => {
  const calls: string[] = []
  context.measureTextCarets = text => { calls.push(text); return [0, 3, 10] }
  const props = { font, runs: [{ text: "AV\nTo" }], lineHeight: 10, whiteSpace: "pre-wrap" } as const
  const cache = engine.prepareParagraph(undefined, props, 0)
  cache.wrap(20, props)
  const size = { width: 20, height: 20 }
  const view = () => ({ cache, size, align: "center" as const })
  const make = () => new ParagraphSelection(view, () => { throw new Error("unexpected prefix remeasurement") })
  const first = make()
  first.keyDown({ ...key("a"), ctrlKey: true })
  expect(first.copy()).toBe("AV\nTo")
  expect(first.highlights()).toHaveLength(2)
  expect(calls).toEqual([])
  for (const selection of [first, make()]) {
    expect(selection.hitCaret({ x: 7, y: 1 })).toMatchObject({ offset: 1, x: 3 })
    selection.setRange(0, { offset: 1 })
    expect(selection.highlights()).toEqual([{ x: 5, y: 0, width: 3, height: 10 }])
    selection.keyDown(key("ArrowDown"))
    expect(selection.carets()?.head).toMatchObject({ offset: 4, x: 3 })
  }
  first.setRange(3, { offset: 4 })
  expect(first.highlights()).toEqual([{ x: 5, y: 10, width: 3, height: 10 }])
  expect(calls).toEqual(["AV", "To"])
  size.height = 10
  expect(first.textRange()?.end).toBe(3)
  expect(first.hitCaret({ x: 20, y: 19 })?.offset).toBe(3)
  const retained = cache.wrapped!.lines[0].fragments[0]
  cache.wrap(21, props)
  expect(cache.wrapped!.lines[0].fragments[0]).toBe(retained)
  expect(first.hitCaret({ x: 7, y: 1 })).toMatchObject({ offset: 1, x: 3 })
  expect(calls).toEqual(["AV", "To"])

  const replacement = engine.prepareParagraph(cache, props, 1)
  replacement.wrap(21, props)
  expect(replacement.wrapped!.lines[0].fragments[0]).not.toBe(retained)
  const next = new ParagraphSelection(() => ({ ...view(), cache: replacement }), engine.measureText)
  expect(next.hitCaret({ x: 7, y: 1 })).toMatchObject({ offset: 1, x: 3 })
  expect(calls).toEqual(["AV", "To", "AV"])
}))

test("centered digit ink, both decoration paths, selection and the live link share an occupied cell", () => withText(text => {
  for (const glyphs of [false, true]) for (const align of ["left", "center", "right"] as const) {
    const gpu = observePresenter(false, [])
    const tree = new FineTree()
    const clock = manualFrames()
    const viewport = () => ({ width: 25, height: 10, scale: 1 })
    const ink: FragmentPaint[] = []
    const lineTextures: LineTextures = {
      ...gpu.lineTextures,
      emitParagraph(target, line, fragments, x, scale, rev) {
        if (glyphs) ink.push(...fragments)
        else gpu.lineTextures.emitParagraph(target, line, fragments, x, scale, rev)
      },
    }
    const scene = createScene({
      ...noResources, text, lineTextures, viewport, requestFrame: clock.requestFrame,
      presenter: gpu.presenter, viewTree: tree,
      connectInput: host => new HeadlessInput(host, viewport, text, () => {}),
      onError(error) { throw error },
    })
    try {
      const props = { font, align, width: 25, height: 10, lineHeight: 10, tabularNums: true,
        runs: [{ text: "1", href: "/one", strikethrough: true }] }
      scene.update(() => Paragraph(props))
      clock.run(0)
      const { paint, ink: textures } = gpu.observe()
      expect(glyphs ? ink.map(f => [f.x, f.underline]) : textures[0][3].map(f => [f[1], f[3]])).toEqual([[2, 0]])
      const x = align === "left" ? 0 : align === "center" ? 10 : 20
      const box: Bounds = { x, y: 0, width: 5, height: 10 }
      expect(paint.filter(d => d[0] === 0).map(d => d[1])).toEqual([[x, 9, 5, 1], [x, 5, 5, 1]])
      const read = () => ({ cache: tree.root.children[0].paragraphCache!, props, size: viewport(), align })
      const selection = new ParagraphSelection(read, text.measureText)
      selection.setRange(0, { offset: 1 })
      expect(selection.highlights()).toEqual([box])
      const links = new ParagraphLinks(read, () => {})
      expect(links.at({ x, y: 0 })?.box).toEqual(box)
      expect(links.at({ x: x + 5, y: 0 })).toBeUndefined()
    } finally { scene.dispose() }
  }
}))

test("direct paint, links and partial selection consume the same contextual fragment", () => withText((text, context) => {
  let queries = 0
  const stops = [0, 4, 9, 15]
  context.measureTextCarets = () => { queries++; return stops }
  const tree = new FineTree()
  const clock = manualFrames()
  const viewport = () => ({ width: 40, height: 12, scale: 2 })
  const ink: string[] = []
  const lineTextures = new ClusterRenderer({
    layout: text.clusters, maxTextureDimension2D: 128,
    upload: p => ({ id: ink.push(p.text), uv: [0, 0, 1, 1], release() {} }),
  })
  const scene = createScene({
    ...noResources, text, lineTextures, viewport, viewTree: tree, requestFrame: clock.requestFrame,
    connectInput: host => new HeadlessInput(host, viewport, text, () => {}),
    onError(error) { throw error },
  })
  try {
    const props = { font, width: 40, lineHeight: 12, runs: [{ text: "ABC", href: "/abc" }] }
    scene.update(() => Paragraph(props))
    clock.run(0)
    expect(ink).toEqual(["ABC"])
    expect(queries).toBe(1)
    // The host is allowed to recycle its scratch buffer after the query.
    stops.fill(0)
    const read = () => ({ cache: tree.root.children[0].paragraphCache!, props, size: viewport(), align: undefined })
    const selection = new ParagraphSelection(read, text.measureText)
    expect(selection.hitCaret({ x: 4, y: 6 })).toMatchObject({ offset: 1, x: 4 })
    selection.setRange(1, { offset: 2 })
    expect(selection.highlights()).toEqual([{ x: 4, y: 0, width: 5, height: 12 }])
    const links = new ParagraphLinks(read, () => {})
    expect(links.at({ x: 14.99, y: 6 })?.href).toBe("/abc")
    expect(links.at({ x: 15, y: 6 })).toBeUndefined()
    expect(queries).toBe(1)
  } finally { scene.dispose() }
}))
