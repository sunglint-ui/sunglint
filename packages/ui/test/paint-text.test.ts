import { RunTrace, type Trace } from "./glyph-fixture"
import { expect, test } from "bun:test"
import { createTestWasmWebText, type CanvasMeasureContext } from "./wasm-text-helper"
import { Col, Rect, Text, createSignal, resolveThemeColor, signal, type Bounds, type ParagraphProps, type Theme } from "../src"
import { random } from "./harness"
import { PreparedEntries } from "../src/text/prepared-cache"
import { testDark as darkTheme, testLight as lightTheme } from "./themes"
import { createScene, ParagraphSelection, quadRecordWords, type AccessibilityNode, type FrameStats, type SceneOptions, type TextCache } from "../src/host"

const noop = () => {}
const unexpected = (): never => { throw new Error("Unexpected resource or input connection.") }
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" })

test("text measurements are reused by effective font, text and direction until invalidated", () => {
  const small = "10px sans-serif"
  const large = "20px sans-serif"
  let font = small
  let scale = 1
  let calls = 0
  const context: CanvasMeasureContext = {
    get font() { return font },
    set font(value) {
      if (value === small || value === large) font = value
    },
    direction: "inherit", textAlign: "left", textBaseline: "alphabetic",
    measureText(text) {
      calls++
      const width = (font === small ? 10 : 20) * text.length * scale + Number(this.direction === "rtl")
      return { width, actualBoundingBoxLeft: 0, actualBoundingBoxRight: width,
        actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 }
    },
  }
  const engine = createTestWasmWebText(() => context)
  expect(engine.measureText(small, "Hi")).toBe(20)
  expect(engine.measureText(small, "Hi")).toBe(20)
  expect(engine.measureText(small, "Hi", "rtl")).toBe(21)
  expect(engine.measureText(small, "Bye")).toBe(30)
  expect(engine.measureText(large, "Hi")).toBe(40)
  expect(engine.measureText("invalid", "Hi")).toBe(40)
  expect(engine.measureText(small, "Hi")).toBe(20)
  expect(engine.measureText("invalid", "Hi")).toBe(20)
  expect(calls).toBe(4)

  scale = 2
  engine.clearCache()
  expect(engine.measureText(small, "Hi")).toBe(40)
  expect(calls).toBe(5)
})

function fixture(theme?: SceneOptions["theme"]) {
  let pending: ((now: number) => void) | undefined
  let scale = 2
  let time = 0
  let advance = 10
  let measurements = 0
  let prunes = 0
  let dragScale = 0
  const uploads: Trace[] = []
  const instances = new Map<number, number[]>()
  let stats: FrameStats | undefined
  function width(text: string) {
    // Give the suffix a kerning adjustment in one shaped run.
    return [...graphemes.segment(text)].length * advance - (text === "A👩🏽‍💻…" ? 2 : 0)
  }
  const scene = createScene({
    theme,
    viewport: () => ({ width: 96, height: 160, scale }),
    requestFrame(callback) {
      pending = callback
      return () => { if (pending === callback) pending = undefined }
    },
    text: {
      clearCache: noop, prepareText: unexpected, prepareParagraph: unexpected, wrapEditorText: unexpected,
      measureText(_, text) {
        measurements++
        return width(text)
      },
    },
    lineTextures: new class extends RunTrace {
      override prune() {
        prunes++
        super.prune()
      }
    }({
      measure(_, text) {
        const advance = width(text)
        return { width: advance, actualBoundingBoxLeft: 0, actualBoundingBoxRight: advance,
          actualBoundingBoxAscent: 12, actualBoundingBoxDescent: 4 }
      },
      observe(line) { return uploads.push(line) },
      release: noop,
    }),
    imageTextures: { image: unexpected, svg: unexpected, prune: noop, dispose: noop },
    presenter: {
      render({ tables, batches }) {
        const instanceWrites = tables.instances.flush((data, offset, length) => {
          const words = quadRecordWords.instances
          const floats = new Float32Array(data, offset, length / 4)
          for (let start = 0; start < floats.length; start += words) {
            instances.set((offset / 4 + start) / words, [...floats.subarray(start, start + words)])
          }
        })
        return {
          instanceWrites, orderWrites: tables.order.flush(noop), rectWrites: tables.rects.flush(noop),
          anchorWrites: tables.anchors.flush(noop), textureUploads: 0, drawCalls: batches.length,
        }
      },
      dispose: noop,
    },
    connectInput: () => ({
      focus: { register: unexpected, hasTarget: () => false, remove: noop, reconcile: noop, dispose: noop },
      pointer: { reconcile: noop, dispose: noop }, openLink: noop, viewHost: unexpected,
    }),
    onFrame(frame) { stats = frame },
    onWindowDragRegions(_regions, _size, scale) { dragScale = scale },
    onError(error) { throw error },
  })
  return {
    scene, uploads, instances,
    get stats() { return stats },
    get measurements() { return measurements },
    get prunes() { return prunes },
    get dragScale() { return dragScale },
    setAdvance(next: number) { advance = next },
    setScale(next: number) { scale = next; scene.requestFrame() },
    tick() {
      const callback = pending
      if (!callback) throw new Error("Expected a scheduled frame.")
      pending = undefined
      callback(time += 16)
    },
  }
}

test("fillText fits shaped graphemes and preserves their size and alignment", () => {
  const app = fixture()
  try {
    app.scene.update(() => Rect({ height: 140, draw(canvas) {
      canvas.fillText("A👩🏽‍💻B长", 70, 0, { maxWidth: 28, overflow: "ellipsis", align: "center" })
      canvas.fillText("cafe\u0301XYZ", 70, 20, { maxWidth: 50, overflow: "ellipsis", align: "end" })
      canvas.fillText("ABC", 10, 40, { maxWidth: 30, overflow: "ellipsis" })
      canvas.fillText("word", 10, 60, { maxWidth: 10, overflow: "ellipsis" })
      canvas.fillText("word", 10, 80, { maxWidth: 9, overflow: "ellipsis" })
      canvas.fillText("word", 70, 100, { maxWidth: 20, align: "end" })
    } }))
    app.tick()

    expect(app.uploads.map(line => line.fragments[0].text)).toEqual(["A👩🏽‍💻…", "cafe\u0301…", "ABC", "…", "word"])
    expect([...app.instances.values()].map(instance => instance.slice(0, 4))).toEqual([
      [55.5, 0, 29, 20], [19.5, 20, 51, 20], [9.5, 40, 31, 20], [9.5, 60, 11, 20], [49.75, 100, 20.5, 20],
    ])
  } finally {
    app.scene.dispose()
  }
})

test("theme colors repaint without layout, and font invalidation refits the text", () => {
  const light: Theme = { ...lightTheme, colors: { ...lightTheme.colors, "--status-surface": lightTheme.colors.surface } }
  const dark: Theme = {
    ...darkTheme,
    colors: { ...darkTheme.colors, "--status-surface": "#09101a", danger: darkTheme.colors.pink },
  }
  const theme = signal(light)
  const app = fixture(theme)
  try {
    expect(resolveThemeColor(darkTheme, "danger")).not.toBe(resolveThemeColor(lightTheme, "danger"))
    expect(() => resolveThemeColor(light, "--missing")).toThrow("Unknown theme color: --missing")
    app.scene.update(() => Rect({ height: 40, style: { fill: "--status-surface" }, draw(canvas) {
      canvas.fillText("ABCDE", 10, 8, { color: "danger", maxWidth: 35, overflow: "ellipsis" })
    } }))
    app.tick()
    const measurements = app.measurements
    expect(app.instances.get(0)?.slice(4, 8)).toEqual([1, 1, 1, 1])
    expect(app.uploads.at(-1)?.fragments[0]).toMatchObject({ text: "AB…", color: lightTheme.colors.red })

    theme.set(dark)
    app.tick()
    expect(Array.from(app.instances.get(0)!.slice(4, 8), value => Math.round(value * 255))).toEqual([0x09, 0x10, 0x1a, 255])
    expect(app.uploads.at(-1)?.fragments[0]).toMatchObject({ text: "AB…", color: darkTheme.colors.pink })
    expect(app.stats).toMatchObject({ layoutPasses: 0, drawCallbacks: 1 })
    expect(app.measurements).toBe(measurements)

    app.setAdvance(8)
    app.scene.invalidateText()
    app.tick()
    expect(app.uploads.at(-1)?.fragments[0].text).toBe("ABC…")
  } finally {
    app.scene.dispose()
  }
})

test("display scale repaints fitted text at the new resolution with the same logical measurements", () => {
  const app = fixture()
  try {
    app.scene.update(() => Rect({ height: 40, windowDragRegion: true, draw(canvas) {
      canvas.fillText("ABCDE", 0, 0, { maxWidth: 35, overflow: "ellipsis" })
    } }))
    app.tick()
    const calls = app.measurements
    expect(calls).toBeGreaterThan(0)
    for (const scale of [1, 1.25, 1.5, 2]) {
      app.setScale(scale)
      app.tick()
      expect(app.stats).toMatchObject({ layoutPasses: 0, textLayouts: 0, drawCallbacks: 1 })
      expect(app.dragScale).toBe(scale)
      expect(app.measurements).toBe(calls)
      expect(app.uploads.find(line => line.scale === scale)?.fragments[0].text).toBe("AB…")
    }
  } finally {
    app.scene.dispose()
  }
})

test("the text cache is pruned only after a frame that stops using a texture", () => {
  const app = fixture()
  const fill = signal<`#${string}`>("#ff0000")
  const label = signal("AB")
  const mark = signal(0)
  try {
    app.scene.update(() => [
      Rect({ height: 20, style: { fill } }),
      Rect({ height: 20, draw(canvas) {
        canvas.fillText(label.get(), 0, 0)
        canvas.fillRect(mark.get(), 0, 1, 1, "#ffffff")
      } }),
    ])
    app.tick()
    fill.set("#00ff00")
    app.tick()
    expect(app.stats).toMatchObject({ instanceWrites: 1, drawCallbacks: 0 })
    expect(app.prunes).toBe(0)

    // Repainting the same line keeps its texture in use.
    mark.set(1)
    app.tick()
    expect(app.stats).toMatchObject({ drawCallbacks: 1 })
    expect(app.prunes).toBe(0)

    label.set("ABC")
    app.tick()
    expect(app.uploads.at(-1)?.fragments[0].text).toBe("ABC")
    expect(app.prunes).toBe(1)

    app.scene.update(() => Rect({ height: 20, style: { fill } }))
    app.tick()
    expect(app.prunes).toBe(2)
    fill.set("#0000ff")
    app.tick()
    expect(app.prunes).toBe(2)
  } finally {
    app.scene.dispose()
  }
})

test("fillText stores rotation independently of glyph tint", () => {
  const app = fixture()
  try {
    const angle = -Math.PI / 2
    app.scene.update(() => Rect({
      height: 40,
      draw(canvas) {
        canvas.fillText("Y-Axis", 12, 20, { rotation: angle })
      },
    }))
    app.tick()
    expect(app.instances.get(0)?.[8]).toBeCloseTo(angle, 5)
  } finally {
    app.scene.dispose()
  }
})

test("plain Text prunes full-tree layout when ideal width and wrapped height stay equal", () => {
  let pending: ((now: number) => void) | undefined
  let time = 0
  const frames: FrameStats[] = []
  const dirtyRects: (Readonly<Bounds> | undefined)[] = []
  const uploads: Trace[] = []
  let latestAccessibility: readonly AccessibilityNode[] = []
  const charWidth = 10
  const makeCache = (text: string, font: string, revision: number): TextCache => {
    const idealWidth = text.length * charWidth
    let wrappedWidth: number | undefined
    const cache: TextCache = {
      text, font, revision, idealWidth,
      wrap(width, lineHeight) {
        if (cache.wrapped && wrappedWidth === width && cache.lineHeight === lineHeight) return false
        wrappedWidth = width
        cache.lineHeight = lineHeight
        if (width === 0 || idealWidth === 0) {
          cache.wrapped = { height: 0, lines: [] }
        } else {
          const perLine = Math.max(1, Math.floor(width / charWidth))
          const lines: { text: string }[] = []
          for (let i = 0; i < text.length; i += perLine) lines.push({ text: text.slice(i, i + perLine) })
          cache.wrapped = { height: lines.length * lineHeight, lines }
        }
        return true
      },
    }
    return cache
  }
  const scene = createScene({
    viewport: () => ({ width: 200, height: 100, scale: 1 }),
    requestFrame(callback) {
      pending = callback
      return () => { if (pending === callback) pending = undefined }
    },
    text: {
      clearCache: noop,
      prepareText(previous, props, revision) {
        const font = props.font ?? "14px sans-serif"
        if (previous?.text === props.text && previous.font === font && previous.revision === revision) return previous
        return makeCache(props.text, font, revision)
      },
      prepareParagraph: unexpected,
      measureText: (_, t) => t.length * charWidth,
      wrapEditorText: unexpected,
    },
    lineTextures: new RunTrace({
      measure(_, t) {
        const width = t.length * charWidth
        return { width, actualBoundingBoxLeft: 0, actualBoundingBoxRight: width, actualBoundingBoxAscent: 12, actualBoundingBoxDescent: 4 }
      },
      observe(line) { return uploads.push(line) },
      release: noop,
    }),
    imageTextures: { image: unexpected, svg: unexpected, prune: noop, dispose: noop },
    presenter: {
      partialRedraw: true,
      render({ tables, batches, dirtyRect }) {
        dirtyRects.push(dirtyRect)
        return {
          instanceWrites: tables.instances.flush(noop),
          orderWrites: tables.order.flush(noop),
          rectWrites: tables.rects.flush(noop),
          anchorWrites: tables.anchors.flush(noop),
          textureUploads: 0,
          drawCalls: batches.length,
        }
      },
      dispose: noop,
    },
    connectInput: () => ({
      focus: { register: unexpected, hasTarget: () => false, remove: noop, reconcile: noop, dispose: noop },
      pointer: { reconcile: noop, dispose: noop }, openLink: noop, viewHost: unexpected,
    }),
    onAccessibility(nodes) { latestAccessibility = nodes },
    onFrame(frame) { frames.push(frame) },
    onError(error) { throw error },
  })
  const tick = () => {
    const callback = pending
    if (!callback) throw new Error("Expected a scheduled frame.")
    pending = undefined
    callback(time += 16)
  }

  const [first, setFirst] = createSignal("12")
  const [second, setSecond] = createSignal("abc")
  const [third, setThird] = createSignal("xy")
  try {
    // Auto-width text + fixed-width wrapped text
    scene.update(() => Col({ align: "start", children: [
      Text({ get text() { return first() } }),
      Text({ width: 30, get text() { return second() } }),
      Text({ width: 30, height: 20, get text() { return third() } }),
    ] }))
    tick()
    expect(frames.at(-1)?.layoutPasses).toBe(1)

    // Same-width auto text ("12" -> "34"): incremental Rust layout keeps exact bounds, updates paint, accessibility, and dirtyRect!
    setFirst("34")
    tick()
    expect(frames.at(-1)).toMatchObject({ layoutPasses: 1, textLayouts: 1 })
    expect(uploads.at(-1)?.fragments[0].text).toBe("34")
    expect(latestAccessibility.map(n => n.label)).toEqual(["34", "abc", "xy"])
    // Includes the 1px right overhang padding emitted by RunTrace (left overhang clamped at x=0).
    expect(dirtyRects.at(-1)).toEqual({ x: 0, y: 0, width: 21, height: 20 })

    // Fixed-width text staying single-line ("abc" -> "de"): single incremental Rust layout pass!
    setSecond("de")
    tick()
    expect(frames.at(-1)).toMatchObject({ layoutPasses: 1, textLayouts: 1 })
    expect(uploads.at(-1)?.fragments[0].text).toBe("de")

    // Fixed-width + fixed-height text growing to 2 lines ("xy" -> "abcdef"): single incremental Rust layout pass!
    setThird("abcdef")
    tick()
    expect(frames.at(-1)).toMatchObject({ layoutPasses: 1, textLayouts: 1 })

    // The fixed-width siblings still determine the column's intrinsic width.
    setFirst("100")
    tick()
    expect(frames.at(-1)?.layoutPasses).toBe(1)
    expect(uploads.at(-1)?.fragments[0].text).toBe("100")

    // Crossing the previous maximum changes the column's intrinsic width.
    setFirst("100000")
    tick()
    expect(frames.at(-1)?.layoutPasses).toBe(1)

    // Fixed-width text wrapping to 2 lines ("de" -> "abcdef"): must run layout!
    setSecond("abcdef")
    tick()
    expect(frames.at(-1)?.layoutPasses).toBe(1)
  } finally {
    scene.dispose()
  }
})

test("tracking, tabular digits, and uppercase share wrapped paragraph geometry", () => {
  const font = "10px sans-serif"
  const advances: Record<string, number> = { i: 3, l: 3, "1": 4, "0": 8, " ": 4 }
  const width = (text: string) => Array.from(text).reduce((sum, letter) => sum + (advances[letter] ?? 8), 0)
  const context: CanvasMeasureContext = {
    textAlign: "left", textBaseline: "alphabetic", direction: "ltr", font,
    measureText: text => ({ width: width(text), actualBoundingBoxLeft: 0, actualBoundingBoxRight: width(text),
      actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 }),
  }
  const runtime = globalThis as { OffscreenCanvas?: unknown }
  const before = runtime.OffscreenCanvas
  runtime.OffscreenCanvas = class { getContext() { return { ...context } } }
  const engine = createTestWasmWebText(() => context)
  engine.clearCache()
  try {
    const props = { runs: [{ text: "il il" }], font, letterSpacing: "0.2em", align: "end" } as const
    const tracked = engine.prepareParagraph(undefined, props, 0)
    expect(tracked.wrap(12, props)).toBe(true)
    expect(tracked.wrapped?.lines.map(line => line.fragments.map(fragment => fragment.text).join("").trim())).toEqual(["il", "il"])
    expect(tracked.wrapped?.lines[0].fragments.filter(fragment => fragment.text.trim()).map(fragment => fragment.x)).toEqual([0, 5])

    const numbers = { runs: [{ text: "10" }], font, tabularNums: true }
    const tabular = engine.prepareParagraph(undefined, numbers, 0)
    tabular.wrap(40, numbers)
    expect(tabular.wrapped?.lines[0].fragments.map(fragment =>
      [fragment.text, fragment.x + (fragment.paintOffset ?? 0), fragment.advance])).toEqual([["1", 2, 8], ["0", 8, 8]])
    expect(engine.prepareParagraph(tabular, { ...numbers, tabularNums: false }, 0).idealWidth).toBe(12)

    const source = { runs: [{ text: "ß il" }], font, textTransform: "uppercase", selectable: true } as const
    const upper = engine.prepareParagraph(undefined, source, 0)
    upper.wrap(96, source)
    expect(upper.text).toBe("ß il")
    expect(upper.wrapped?.lines[0].fragments.map(fragment => fragment.text).join("")).toBe("SS IL")
    const selection = new ParagraphSelection(() => ({ cache: upper, props: source, size: { width: 96, height: 24 } }),
      engine.measureText)
    selection.setRange(0, selection.hitCaret({ x: 95, y: 10 })!)
    expect(selection.copy()).toBe("ß il")
    expect(engine.prepareParagraph(upper, source, 0)).toBe(upper)

    const rtl = { runs: [{ text: "אב il 10" }], font, direction: "rtl", letterSpacing: 1, maxLines: 1, overflow: "ellipsis" } as const
    const clipped = engine.prepareParagraph(undefined, rtl, 0)
    clipped.wrap(32, rtl)
    expect(clipped.wrapped?.lines).toHaveLength(1)
    expect(clipped.wrapped?.lines[0].direction).toBe("rtl")
    expect(clipped.wrapped?.lines[0].fragments[0].text).toBe("…")

    // Per-run em letterSpacing resolves against each run's own font size.
    const mixed = {
      runs: [{ text: "il", font: "10px sans-serif" }, { text: "il", font: "20px sans-serif" }],
      font, letterSpacing: "0.2em",
    } as const
    const mixedPrepared = engine.prepareParagraph(undefined, mixed, 0)
    mixedPrepared.wrap(96, mixed)
    const xs = mixedPrepared.wrapped?.lines[0].fragments.map(fragment => fragment.x)
    expect(xs).toEqual([0, 5, 10, 17])
  } finally {
    engine.clearCache()
    runtime.OffscreenCanvas = before
  }
})

test("shared paragraph geometry respects shaping inputs, revision and each host's current wrap", () => {
  const font = "13px sans-serif"
  const context: CanvasMeasureContext = {
    font, direction: "ltr", textAlign: "left", textBaseline: "alphabetic",
    measureText(text) {
      const width = [...text].length * 6 - (text === "AV" ? 2 : 0)
      return { width, actualBoundingBoxLeft: 0, actualBoundingBoxRight: width, actualBoundingBoxAscent: 9, actualBoundingBoxDescent: 3 }
    },
  }
  const runtime = globalThis as { OffscreenCanvas?: unknown }
  const original = runtime.OffscreenCanvas
  runtime.OffscreenCanvas = class { getContext() { return { ...context } } }
  const requests: string[][] = []
  const engine = createTestWasmWebText(() => context, (face, sample) => requests.push([face, sample]))
  engine.clearCache()
  try {
    const sources = [["AV"], ["A", "V"], ["", "AV"], ["ß", "  il"], ["אב", "\t12"], ["👩🏽‍💻", "\u0000|"]]
    for (const parts of sources) {
      for (const style of [{}, { textTransform: "uppercase" }, { letterSpacing: "0.1em", tabularNums: true },
        { direction: "rtl", whiteSpace: "pre-wrap" }] as const) {
        const props: ParagraphProps = { font, ...style, runs: parts.map(text => ({ text })) }
        const decorated: ParagraphProps = { ...props, align: "end", runs: props.runs.map(run => ({ ...run, href: "link" })) }
        requests.length = 0
        const first = engine.prepareParagraph(undefined, props, 0)
        const samples = requests.splice(0)
        first.wrap(100, props)
        const second = engine.prepareParagraph(undefined, decorated, 0)
        expect(requests).toEqual(samples)
        expect(second.runs).toBe(decorated.runs)
        expect(second.wrap(100, decorated)).toBe(true)
        expect(second.wrapped).toBe(first.wrapped)
        const wide = first.wrapped
        const clipped: ParagraphProps = { ...decorated, lineHeight: 32, maxLines: 1, overflow: "ellipsis" }
        expect(second.wrap(15, clipped)).toBe(true)
        expect(first.wrap(100, props)).toBe(false)
        expect(first.wrapped).toBe(wide)
        const fresh = createTestWasmWebText(() => context).prepareParagraph(undefined, props, 0)
        fresh.wrap(15, clipped)
        expect(second.wrapped).toEqual(fresh.wrapped)
        expect(first.idealWidth).toBe(fresh.idealWidth)
        const revised = engine.prepareParagraph(second, decorated, 1)
        revised.wrap(15, clipped)
        expect(revised.wrapped).not.toBe(second.wrapped)
      }
    }
    // Keep every other wrap input fixed. Exercise both the host and the shared content cache.
    const line = { font, maxLines: 1, runs: [{ text: "one two three" }] }
    for (const reuseHost of [true, false]) for (const width of [24, 30, 42]) {
      let previous = engine.prepareParagraph(undefined, line, 0)
      for (const overflow of ["clip", "ellipsis", "clip"] as const) {
        const options = { ...line, overflow }
        previous = engine.prepareParagraph(reuseHost ? previous : undefined, options, 0)
        previous.wrap(width, options)
        const ink = previous.wrapped!.lines[0].fragments.map(f => f.text).join("")
        expect(ink.endsWith("…")).toBe(overflow === "ellipsis")
      }
    }
    const props = { font, runs: [{ text: "AV" }] }
    const before = engine.prepareParagraph(undefined, props, 0)
    before.wrap(50, props)
    engine.clearCache()
    const after = engine.prepareParagraph(undefined, props, 0)
    after.wrap(50, props)
    expect(after.wrapped).not.toBe(before.wrapped)
  } finally {
    engine.clearCache()
    runtime.OffscreenCanvas = original
  }
})

test("bounded paragraphs agree with full preparation across wrap widths, line limits and source offsets", () => {
  const calls = new Set<string>()
  const font = "14px sans-serif"
  const context: CanvasMeasureContext = {
    font, direction: "ltr", textAlign: "left", textBaseline: "alphabetic",
    measureText(text) {
      calls.add(text)
      const width = [...text].length * 5 - Number(text.includes("AV"))
      return { width, actualBoundingBoxLeft: 0, actualBoundingBoxRight: width, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 3 }
    },
  }
  const runtime = globalThis as { OffscreenCanvas?: unknown }
  const before = runtime.OffscreenCanvas
  runtime.OffscreenCanvas = class { getContext() { return { ...context } } }
  const actual = createTestWasmWebText(() => context, undefined, () => "fr-CA")
  const reference = createTestWasmWebText(() => context, undefined, () => "fr-CA")
  actual.clearCache()
  try {
    const stable = { font, whiteSpace: "pre-wrap", maxLines: 1, runs: [{ text: "first long line\nnext\nHiddenWitness" }] } as const
    const cache = actual.prepareParagraph(undefined, stable, 0)
    expect(cache.widthAtMost!(12, 1)).toBe(12)
    cache.wrap(12, stable)
    expect(calls.has("HiddenWitness")).toBe(false)
    expect(cache.idealWidth).toBeGreaterThan(12)
    expect(calls.has("HiddenWitness")).toBe(true)

    const next = random(64912)
    const pick = (n: number) => Math.floor(next() * n)
    const parts = ["", "AV ", "ß", "אב", "A\tB", "e\u0301", "中", "ب 1", "👨‍👩‍👧", "\r", "\n", "  ", "\u00ad"]
    for (let step = 0; step < 96; step++) {
      const runs = Array.from({ length: 3 + pick(7) }, (_, i) => ({
        text: parts[pick(parts.length)] + (i % 2 ? "\n" : "") + parts[pick(parts.length)],
        font: i % 3 ? undefined : "18px serif",
      }))
      const props: ParagraphProps = {
        font, runs, whiteSpace: step % 4 ? "pre-wrap" : "normal",
        textTransform: (["none", "uppercase", "lowercase"] as const)[pick(3)],
        direction: (["auto", "rtl", "ltr"] as const)[pick(3)],
        letterSpacing: [-0.5, 0, 1][pick(3)], tabularNums: step % 3 === 0,
      }
      const bounded = actual.prepareParagraph(undefined, props, step)
      const eager = reference.prepareParagraph(undefined, props, step)
      const natural = eager.idealWidth
      for (const maxLines of [1, 2, 0, 3, undefined]) {
        const width = [0, 4, 13.25, 39, 200][pick(5)]
        const options: ParagraphProps = { ...props, maxLines, overflow: pick(2) ? "ellipsis" : "clip" }
        bounded.wrap(width, options)
        eager.wrap(width, options)
        expect(bounded.wrapped, `case ${step}, width ${width}, maxLines ${maxLines}`).toEqual(eager.wrapped)
        expect(bounded.widthAtMost!(width, maxLines)).toBe(Math.min(width, natural))
      }
      expect(bounded.idealWidth).toBe(natural)
    }
  } finally {
    actual.clearCache()
    runtime.OffscreenCanvas = before
  }
})

test("bounded prepared entries match insertion order across replacement, eviction and clearing", () => {
  const entries = new PreparedEntries<number>()
  const expected = new Map<string, number>()
  for (let step = 0; step < 6000; step++) {
    if (step === 2700) {
      entries.clear()
      expected.clear()
    }
    const key = String(step % 5 ? step % 1500 : (step + 1499) % 1500)
    if (!expected.has(key) && expected.size === 1024) expected.delete(expected.keys().next().value!)
    expected.set(key, step)
    entries.set(key, step)
    if (step % 100 === 0) {
      for (let i = 0; i < 1500; i++) expect(entries.get(String(i))).toBe(expected.get(String(i)))
    }
  }
})
