import { instrumentTextAddon } from "./text-addon"
import type { GlyphSample } from "../src/gpu/glyph-atlas"
import { expect, test } from "bun:test"
import { HeadlessInput } from "../../testing/src/input"
import { Code, type CodeProps } from "../../components/src/code"
import { Col, Paragraph, Rect, Text, createSignal, signal, type Color, type Theme } from "@sunglint/ui"
import { darkTheme } from "@sunglint/tailwind"
import { FineTree, GlyphRenderer, packColorU32, type LineTextures, PackedGlyphBuffer, createComponent, createLayout, createScene, type FrameStats, type SceneInteraction } from "@sunglint/ui/host"
import { loadWindowAddon, nativePlatform } from "../src/gpu/addon"
import { NativeInput } from "../src/platform/native-input"
import { createNativeText } from "../src/text/text"
import { createNativeAtlas } from "../src/gpu/texture-atlas"
import { Presenter } from "./gpu-backend"

const addon = loadWindowAddon(nativePlatform()!)
const font = "14px system-ui, sans-serif"

test("a family that does not exist leaves the next one in charge", () => {
  const width = (...families: string[]) => {
    const face = addon.createTextFont({ families, size: 16, style: "normal", weight: 400, stretch: 5, smallCaps: false, locale: "en" })
    return ["iiii", "WWWW", "Ag"].map(text => addon.measureTextWidth(face, text, false, true))
  }
  for (const next of ["system-ui", "sans-serif", "serif", "monospace"]) {
    expect(width("No Such Family", next)).toEqual(width(next))
    expect(width("No Such Family", "Nor This One", next)).toEqual(width(next))
  }
})

test("native advance, ink, glyph positions and painted pixels are independent of request order", () => {
  const face = () => addon.createTextFont({
    families: ["system-ui", "sans-serif"], size: 16, style: "normal", weight: 400,
    stretch: 5, smallCaps: false, locale: "en",
  })
  for (const text of ["AV fi  ", "e\u0301 é", "a\u0000b\ud800", "אב A مرحبا", "中👩🏽‍💻\tX"]) {
    const warm = face()
    for (const rtl of [false, true]) {
      const fresh = face()
      const draw = (font: ReturnType<typeof face>, scale: number) => {
        if (addon.rasterizeCluster) return addon.rasterizeCluster({ font, scale, rtl, text: "é", width: 64, height: 48, left: -1, top: -30 })
        const pixels: Uint8Array[] = []
        for (const { face, glyphs } of addon.shapeTextGlyphs!(font, text, rtl) ?? []) {
          for (let i = 0; i < glyphs.length; i += 4) {
            const bitmap = addon.rasterizeGlyph!(font, face, glyphs[i], scale, 0, 512)
            if (bitmap?.pixels) pixels.push(bitmap.pixels)
          }
        }
        return Buffer.concat(pixels)
      }
      const pixels = draw(fresh, 1.25)
      for (const kern of [true, false]) {
        const width = addon.measureTextWidth(warm, text, rtl, kern)
        const bounds = addon.measureText(fresh, text, rtl, kern)
        expect(width).toBe(bounds.width)
        expect(addon.measureText(warm, text, rtl, kern)).toEqual(bounds)
        expect(addon.measureTextWidth(fresh, text, rtl, kern)).toBe(width)
      }
      const positions = (font: ReturnType<typeof face>) => addon.shapeTextGlyphs?.(font, text, rtl)?.map(run => run.glyphs)
      expect(positions(warm)).toEqual(positions(fresh))
      expect(Buffer.from(draw(warm, 1.25)).equals(pixels)).toBe(true)
      expect(Buffer.from(draw(warm, 2)).equals(draw(fresh, 2))).toBe(true)
    }
  }
})

test.skipIf(!addon.measureTextWidths)("each batched advance equals an independent line regardless of neighbours and shaping features", () => {
  const parts = ["", " ", "\t", "AV", "ffi", "۰", "אב", "\u202e", "\u2068", "سلام", "a\u0301", "👨‍👩‍👧", "\ud800", "\u0000", "。", "\u2029", "00cz"]
  let seed = 65281
  const pick = (n: number) => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) >>> 8) % n
  const texts = [...parts, ...Array.from({ length: 260 }, () =>
    Array.from({ length: pick(7) }, () => parts[pick(parts.length)]).join(""))]
  for (const families of [["system-ui"], ["Times New Roman"], ["Menlo"]]) {
    const face = addon.createTextFont({ families, size: 13.5, style: "normal", weight: 400, stretch: 5, smallCaps: false, locale: "en" })
    expect(addon.measureTextWidths!(face, [], false, true)).toHaveLength(0)
    for (const rtl of [true, false]) for (const kern of [false, true]) {
      const widths = addon.measureTextWidths!(face, texts, rtl, kern)
      const expected = texts.map(text => addon.measureTextWidth(face, text, rtl, kern))
      for (let i = 0; i < texts.length; i++) expect(widths[i], JSON.stringify({ i, text: texts[i], rtl, kern, families })).toBe(expected[i])
      expect([...addon.measureTextWidths!(face, texts.toReversed(), rtl, kern)]).toEqual(expected.toReversed())
    }
  }
})

test("native text core avoids globalThis.OffscreenCanvas and isolates sibling windows", () => {
  const before = Object.getOwnPropertyDescriptor(globalThis, "OffscreenCanvas")
  Reflect.deleteProperty(globalThis, "OffscreenCanvas")
  const winA = createNativeText(addon, { maxTextureDimension2D: 4096, uploadTexture: () => 1, releaseTexture() {} }, () => "de-AT")
  const winB = createNativeText(addon, { maxTextureDimension2D: 4096, uploadTexture: () => 1, releaseTexture() {} }, () => "ja")
  const props = (value: string) => ({ font, runs: [{ text: value }] })
  try {
    winA.text.clearCache()
    for (const value of ["Quebec", "Delta Echo", "新漢字"]) {
      const a = winA.text.prepareParagraph(undefined, props(value), 0)
      const b = winB.text.prepareParagraph(undefined, props(value), 0)
      expect(a.idealWidth).toBeGreaterThan(0)
      expect(b.idealWidth).toBeGreaterThan(0)
      a.wrap(200, props(value))
      b.wrap(200, props(value))
      expect(a.wrapped!.lines.length).toBeGreaterThanOrEqual(1)
      expect(b.wrapped!.lines.length).toBeGreaterThanOrEqual(1)
    }
    // Native text core must never install a global OffscreenCanvas shim!
    expect("OffscreenCanvas" in globalThis).toBe(false)
  } finally {
    winA.lineTextures.dispose()
    winB.lineTextures.dispose()
    winA.text.clearCache()
    if (before) Object.defineProperty(globalThis, "OffscreenCanvas", before)
    else Reflect.deleteProperty(globalThis, "OffscreenCanvas")
  }
})

function recordingText(maxTextureDimension2D = 16384) {
  const uploads: { width: number; height: number; pixels: Uint8Array }[] = []
  const services = createNativeText(addon, {
    maxTextureDimension2D,
    uploadTexture(width, height, pixels) { return uploads.push({ width, height, pixels }) },
    releaseTexture() {},
  })
  return { ...services, uploads }
}

test.skipIf(!addon.shapeTextGlyphs)("native paragraph glyphs have identical cardinality with or without region writes", () => {
  let id = 0
  const atlas = createNativeAtlas({
    maxTextureDimension2D: 2048, releaseTexture() {},
    textureRegions: { createTexture: () => ++id, writeTexture() {} },
  })
  const line = { y: 0, baseline: 14, height: 20, left: 0, right: 48, width: 48, direction: "ltr" as const, fragments: [] }
  const fragments = [{ x: 0, font, text: "abc", color: "#112233" as const, direction: "ltr" as const, underline: 0 }]
  for (const useAtlas of [false, true]) {
    const { lineTextures } = createNativeText(addon, {
      maxTextureDimension2D: 2048, uploadTexture: () => ++id, releaseTexture() {}, atlas: useAtlas ? atlas : undefined,
    })
    const target = new PackedGlyphBuffer()
    const start = id
    try {
      for (let i = 0; i < 4; i++) {
        lineTextures.emitParagraph(target, line, fragments, 0, 2, 0)
        expect(target.count).toBe(3)
        const page = target.runTextures[0]!
        expect(page.references).toBe(useAtlas ? 3 : 1)
        target.releaseAll()
        expect(page.references).toBe(0)
        lineTextures.prune()
        expect(id - start).toBe(useAtlas ? 1 : 3)
      }
    } finally { target.releaseAll(); lineTextures.dispose() }
  }
})

test("native wrapping and editor geometry use platform advances", () => {
  const { text, lineTextures } = recordingText()
  try {
    const face = addon.createTextFont({
      families: ["system-ui", "sans-serif"], size: 14, style: "normal", weight: 400,
      stretch: 5, smallCaps: false, locale: "",
    })
    const emoji = "👩🏽‍💻"
    const advance = addon.measureTextWidth(face, emoji, false, true)
    expect(advance).toBeGreaterThan(0)
    expect(text.prepareText(undefined, { text: emoji, font }, 0).idealWidth).toBeCloseTo(advance, 3)
    expect(text.measureText(font, emoji)).toBeCloseTo(advance, 3)

    const word = "AV"
    const wordWidth = text.measureText(font, word)
    expect(text.measureText(font, word + " ")).toBeGreaterThan(wordWidth)
    const source = word + " " + emoji
    const width = Math.max(wordWidth, advance) + 1
    expect(text.wrapEditorText(source, width, font, 20)).toEqual([
      { end: word.length + 1, hyphen: false },
      { end: source.length, hyphen: false },
    ])
  } finally {
    lineTextures.dispose()
  }
})

test("windows share font handles and prepare each line under its own locale", () => {
  const locales: string[] = []
  const measured = new Set<string>()
  const language = new WeakMap<ReturnType<typeof addon.createTextFont>, string>()
  const source = instrumentTextAddon(addon, {
    measureTextWidth(...args) {
      measured.add(language.get(args[0])!)
      return addon.measureTextWidth(...args)
    },
    prepareNativeText(...args) {
      measured.add(language.get(args[0])!)
      return addon.prepareNativeText(...args)
    },
    prepareNativeParagraph(...args) {
      for (const face of args[0]) measured.add(language.get(face)!)
      return addon.prepareNativeParagraph(...args)
    },
    wrapNativeEditorText(...args) {
      measured.add(language.get(args[0])!)
      return addon.wrapNativeEditorText(...args)
    },
    createTextFont(spec) {
      const face = addon.createTextFont(spec)
      language.set(face, spec.locale)
      locales.push(spec.locale)
      return face
    },
  })
  const presenter = { maxTextureDimension2D: 4096, uploadTexture: () => 1, releaseTexture() {} }
  let locale = "en"
  const a = createNativeText(source, presenter, () => "en")
  const b = createNativeText(source, presenter, () => locale)
  function using<T>(expected: string, read: () => T): T {
    measured.clear()
    const value = read()
    expect([...measured]).toEqual([expected])
    return value
  }
  try {
    a.text.clearCache()
    a.text.measureText(font, "first")
    b.text.measureText(font, "second")
    const numeric = using("en", () => a.text.prepareText(undefined, { font, text: "123.45" }, 0))
    locale = "ja"
    const paragraph = using("ja", () => b.text.prepareParagraph(undefined, { font, runs: [{ text: "京都" }] }, 0))
    expect(paragraph.idealWidth).toBeGreaterThan(0)
    using("en", () => numeric.wrap(8, 20))
    using("ja", () => b.text.wrapEditorText("東京駅", 16, font, 20))
    expect(locales).toEqual(["en", "ja"])
    a.text.clearCache()
    // Clearing window A's locale ("en") must not evict window B's ("ja") shared font handle.
    b.text.measureText(font, "third")
    a.text.measureText(font, "first")
    expect(locales).toEqual(["en", "ja", "en"])

    // LRU promotion keeps a hot font handle alive past 128 cold font creations.
    const before = locales.length
    for (let i = 0; i < 140; i++) {
      a.text.measureText(`${12 + (i % 140)}px Helvetica`, `cold-${i}`)
      if (i % 32 === 0) a.text.measureText(font, `keep-hot-${i}`)
    }
    const afterCold = locales.length
    expect(afterCold - before).toBeGreaterThanOrEqual(128)
    a.text.measureText(font, "still-hot")
    expect(locales.length).toBe(afterCold)
  } finally {
    a.text.clearCache()
    a.lineTextures.dispose()
    b.lineTextures.dispose()
  }
})

test("native paragraphs preserve kerning and source indices at run boundaries", () => {
  const { text, lineTextures } = recordingText()
  try {
    const font = "24px Times New Roman"
    const whole = { font, lineHeight: 34, runs: [{ text: "AV" }] }
    const split = { ...whole, runs: [{ text: "A" }, { text: "V" }] }
    const joined = text.prepareParagraph(undefined, whole, 0)
    const separate = text.prepareParagraph(joined, split, 0)
    expect(joined.idealWidth).toBeCloseTo(text.measureText(font, "AV"), 3)
    expect(separate.idealWidth).toBeCloseTo(text.measureText(font, "A") + text.measureText(font, "V"), 3)
    separate.wrap(separate.idealWidth + 1, split)
    expect(separate.wrapped!.lines[0].fragments.map(f => f.source)).toEqual([
      { run: 0, start: 0, end: 1 }, { run: 1, start: 1, end: 2 },
    ])
    if (process.platform === "darwin") expect(joined.idealWidth).toBeLessThan(separate.idealWidth)
    if (joined.idealWidth >= separate.idealWidth) return
    const threshold = (joined.idealWidth + separate.idealWidth) / 2
    joined.wrap(threshold, whole)
    separate.wrap(threshold, split)
    expect(joined.wrapped!.lines.map(line => line.fragments.map(f => f.text))).toEqual([["AV"]])
    expect(separate.wrapped!.lines.map(line => line.fragments.map(f => f.source))).toEqual([
      [{ run: 0, start: 0, end: 1 }], [{ run: 1, start: 1, end: 2 }],
    ])
  } finally {
    lineTextures.dispose()
  }
})

test("native glyph commands keep fragment positions, tint and premultiplied coverage", () => {
  const { text, lineTextures, uploads } = recordingText()
  try {
    const props = {
      font, lineHeight: 32, direction: "ltr" as const,
      runs: [{ text: "Ag", font: "italic 20px Georgia" }, { text: " سلام" }],
    }
    const paragraph = text.prepareParagraph(undefined, props, 0)
    paragraph.wrap(320, props)
    const line = paragraph.wrapped!.lines[0]
    const fragments = line.fragments.filter(fragment => fragment.text.trim()).map(fragment => ({
      ...fragment, underline: 0, color: fragment.direction === "rtl" ? "#00ff00" as const : "#ff000080" as const,
    }))
    const scale = 1.25
    const target = new PackedGlyphBuffer()
    lineTextures.emitParagraph(target, line, fragments, 0, scale, 0)
    const cold = uploads.length
    expect(cold).toBeGreaterThan(1)
    expect(target.count).toBeGreaterThan(2)
    const positions = new Float32Array(target.words.buffer)
    let redRight = -Infinity, greenLeft = Infinity
    for (let i = 0; i < target.count; i++) {
      const tint = target.words[i * 12 + 9]
      if (tint === packColorU32("#ff000080")) redRight = Math.max(redRight, positions[i * 12])
      if (tint === packColorU32("#00ff00")) greenLeft = Math.min(greenLeft, positions[i * 12])
    }
    expect(Number.isFinite(redRight)).toBe(true)
    expect(greenLeft).toBeGreaterThan(redRight)
    expect(greenLeft).toBeLessThan(line.right)
    for (const { pixels } of uploads) expect(pixels.some(v => v !== 0)).toBe(true)
    target.releaseAll()
    lineTextures.emitParagraph(target, line, fragments.map(f => ({ ...f, color: "#ffffff" })), 0, scale, 0)
    expect(uploads.length).toBe(cold)
    target.releaseAll()
    lineTextures.emitTextLine(target, "😀", font, "#ffffff", 0, 0, 24, 2, 0)
    expect(target.words[11] & 15).toBe(6)
    target.releaseAll()
    const emoji = uploads.at(-1)!.pixels
    let colored = false
    for (let i = 0; i < emoji.length; i += 4) {
      const [r, g, b, a] = emoji.subarray(i, i + 4)
      if (r !== g || g !== b) colored = true
      if (Math.max(r, g, b) > a) throw new Error("Expected premultiplied RGBA emoji pixels.")
    }
    expect(colored).toBe(true)
  } finally {
    lineTextures.dispose()
  }
})

test("unwrapped Code preserves hard lines and rasterizes glyphs beyond a single texture", () => {
  const limit = 64
  const { text, lineTextures, uploads } = recordingText(limit)
  const tree = new FineTree(() => {}, () => {})
  const code = 'const\tline = "' + "x".repeat(180) + 'TAIL";\n\nconst next = 1;'
  function layoutCode(wrap: boolean) {
    tree.mount(() => createComponent(Code, { code, language: "typescript", width: 88, height: 48, wrap }))
    const layout = createLayout(0, tree.dirtyPaint, text)
    layout.measureRoot(tree.root, 88)
    layout.placeRoot(tree.root, 100)
    const [block] = tree.root.layoutChildren
    const [paragraph] = block.layoutChildren
    return { block, paragraph: paragraph.paragraphCache! }
  }

  try {
    const { block, paragraph } = layoutCode(false)
    expect(block.spec).toMatchObject({ kind: "scroll", props: { axis: "both" } })
    expect(block.bounds.width).toBe(88)
    expect(block.contentWidth).toBeGreaterThan(1000)
    expect(paragraph.text).toBe(code)
    expect(paragraph.wrapped!.lines).toHaveLength(3)

    const line = paragraph.wrapped!.lines[0]
    const fragments = line.fragments.filter(fragment => fragment.text.trim()).map(fragment => ({
      ...fragment, underline: 0, color: "#ffffff" as const,
    }))
    const target = new PackedGlyphBuffer()
    lineTextures.emitParagraph(target, line, fragments, 0, 2, 0)
    expect(target.count).toBeGreaterThan(180)
    expect(target.maxX).toBeGreaterThan(line.right - 10)
    expect(uploads.every(upload => upload.width <= limit && upload.height <= limit)).toBe(true)
    expect(uploads.length).toBeLessThan(target.count / 2)
    const cold = uploads.length
    target.releaseAll()
    lineTextures.emitParagraph(target, line, fragments, 0, 2, 0)
    expect(uploads).toHaveLength(cold)
    target.releaseAll()

    const wrapped = layoutCode(true)
    expect(wrapped.block.contentWidth).toBe(88)
    expect(wrapped.paragraph.wrapped!.lines.length).toBeGreaterThan(3)
  } finally {
    tree.dispose()
    lineTextures.dispose()
  }
})

test("native text and fills share one draw while atlas updates preserve neighbouring lines", () => {
  const presenter = Presenter.createOffscreen()
  const viewport = { width: 128, height: 64, scale: 1.25 }
  const value = signal("first value")
  const frames: FrameStats[] = []
  const noop = () => {}
  const unexpected = (): never => { throw new Error("Unused text host service.") }
  let pending: ((now: number) => void) | undefined
  const scene = createScene({
    ...createNativeText(addon, presenter), presenter,
    viewport: () => viewport,
    requestFrame(callback) {
      pending = callback
      return () => { pending = undefined }
    },
    imageTextures: { image: unexpected, svg: unexpected, prune: noop, dispose: noop },
    connectInput: () => ({
      focus: { register: unexpected, hasTarget: () => false, remove: noop, reconcile: noop, dispose: noop },
      pointer: { reconcile: noop, dispose: noop }, viewHost: unexpected, openLink: unexpected,
    }),
    onFrame: frame => frames.push(frame),
    onError: error => { throw error },
  })
  function render(): Uint8Array {
    const callback = pending
    if (!callback) throw new Error("Expected a scheduled frame.")
    pending = undefined
    callback(frames.length * 16)
    return presenter.readPixels()
  }
  try {
    scene.update(() => Col({ children: [
      Rect({ height: 32, style: { fill: "#000000" }, draw: canvas =>
        canvas.fillText("Unchanged", 3.25, 1.5, { font, color: "#ff0000" }) }),
      Rect({ height: 32, style: { fill: "#000000" }, draw: canvas =>
        canvas.fillText(value.get(), 3.25, 1.5, { font, color: "#00ff00" }) }),
    ] }))
    const split = 160 * 40 * 4
    const before = render()
    expect(before.subarray(0, split).some((red, i) => i % 4 === 0 && red > 64)).toBe(true)
    expect(frames[0]).toMatchObject({ drawCalls: 1 })
    expect(frames[0].textureUploads).toBeGreaterThan(0)
    expect(frames[0].textureUploadBytes).toBeGreaterThan(0)

    value.set("second value")
    const after = render()
    expect(after.subarray(0, split)).toEqual(before.subarray(0, split))
    expect(after.subarray(split)).not.toEqual(before.subarray(split))
    expect(frames[1]).toMatchObject({ drawCalls: 1, drawCallbacks: 1 })
    expect(frames[1].textureUploads).toBeGreaterThan(0)
    expect(frames[1].textureUploadBytes).toBeGreaterThan(0)

    // Reusing already cached glyphs at the same horizontal alignment needs zero texture uploads.
    value.set("first value")
    const restored = render()
    expect(restored.subarray(0, split)).toEqual(before.subarray(0, split))
    expect(frames[2]).toMatchObject({ drawCalls: 1, drawCallbacks: 1, textureUploads: 0 })
  } finally {
    scene.dispose()
  }
})

test("numbered Code decorates source lines across wrapping and copies the original text", () => {
  const presenter = Presenter.createOffscreen()
  const services = createNativeText(addon, presenter)
  const noop = () => {}
  const unexpected = (): never => { throw new Error("Unused Code host service.") }
  const tree = new FineTree(noop, noop)
  const viewport = { width: 164, height: 100, scale: 1, visible: true, focused: true, dark: true }
  const background = signal<"#ff0000" | "#0000ff">("#ff0000")
  const [wrap, setWrap] = createSignal(true)
  const code = 'const label = "' + "wide ".repeat(16) + '";\r\n\r\ntail'
  const copied: string[] = []
  const frames: FrameStats[] = []
  let pending: ((now: number) => void) | undefined
  let input!: NativeInput
  const scene = createScene({
    ...services, presenter, viewTree: tree, viewport: () => viewport, theme: { get: () => darkTheme },
    requestFrame(callback) {
      pending = callback
      return () => { pending = undefined }
    },
    imageTextures: { image: unexpected, svg: unexpected, prune: noop, dispose: noop },
    connectInput(interaction, fail) {
      return input = new NativeInput({
        setWindowTextInput: noop, setWindowCursor: noop, openWindowURL: unexpected,
        writeWindowClipboard: value => { copied.push(value) },
      }, interaction, () => viewport, services.text, fail)
    },
    onFrame: frame => frames.push(frame),
    onError(error) { throw error },
  })
  function render(): Uint8Array {
    const callback = pending
    if (!callback) throw new Error("Expected a scheduled frame.")
    pending = undefined
    callback(frames.length * 16)
    return presenter.readPixels()
  }
  function gutterPixel(pixels: Uint8Array, insetLeft: number) {
    const index = (Math.floor(insetLeft - 5) + 4 * viewport.width) * 4
    return [...pixels.subarray(index, index + 4)]
  }

  try {
    const props: CodeProps = {
      code, language: "typescript", lineNumbers: true, height: viewport.height, padding: 0, style: {},
      get wrap() { return wrap() },
      lineGutter: ({ lineNumber }) => [lineNumber === 2 ? null : 20 + lineNumber, lineNumber === 1 ? "+" : null],
      lineBackground: ({ lineNumber }) => lineNumber === 1 ? background.get() : undefined,
    }
    scene.update(() => createComponent(Code, props))
    const initial = render()
    const [block] = tree.root.layoutChildren
    const [paragraph] = block.layoutChildren
    const spec = paragraph.spec
    if (spec.kind !== "paragraph") throw new Error("Expected one selectable paragraph for the code.")
    const insetLeft = paragraph.paragraphInset!.left
    expect(insetLeft).toBeGreaterThan(10)
    expect(gutterPixel(initial, insetLeft)).toEqual([255, 0, 0, 255])
    const lines = paragraph.paragraphCache!.wrapped!.lines
    expect(lines.length).toBeGreaterThan(3)
    const blank = lines.at(-2)!
    const tail = lines.at(-1)!
    expect(blank.fragments.every(fragment => !fragment.text.trim())).toBe(true)
    const labels: [string, number][] = []
    const fills: [number, number, number, number][] = []
    spec.props.drawBackground!({
      fillRect: (x, y, width, height) => { fills.push([x, y, width, height]) },
      fillText: (text, _, y) => { labels.push([text, y]) },
    }, paragraph.bounds, lines, insetLeft)
    expect(labels).toEqual([
      ["1", 0], ["21", 0], ["+", 0], ["2", blank.y], ["3", tail.y], ["23", tail.y],
    ])
    expect(fills).toEqual([[0, 0, viewport.width, blank.y]])

    background.set("#0000ff")
    expect(gutterPixel(render(), insetLeft)).toEqual([0, 0, 255, 255])
    expect(frames.at(-1)).toMatchObject({ layoutPasses: 0, textLayouts: 0, drawCallbacks: 1 })

    input.handle({ type: "wheel", x: 30, y: 30, deltaY: 60 })
    render()
    expect(frames.at(-1)).toMatchObject({ drawCallbacks: 0, layoutPasses: 0, textLayouts: 0, textureUploads: 0 })

    const point = { x: insetLeft + 2, y: 6, button: 0 } as const
    input.handle({ type: "pointerdown", ...point })
    input.handle({ type: "pointerup", ...point })
    input.handle({ type: "keydown", key: "a", repeat: false, altKey: false, ctrlKey: true, metaKey: false, shiftKey: false })
    input.handle({ type: "textcommand", command: "copy" })
    expect(copied).toEqual([code])

    setWrap(false)
    render()
    expect(block.contentWidth).toBeGreaterThan(viewport.width)
    input.handle({ type: "wheel", x: 30, y: 30, deltaX: 80, deltaY: 0 })
    render()
    expect(frames.at(-1)).toMatchObject({ drawCallbacks: 0, layoutPasses: 0, textLayouts: 0, textureUploads: 0 })
  } finally {
    scene.dispose()
  }
})

test.skipIf(process.platform === "win32")("Code reuses glyphs across scroll, theme changes and edits", () => {
  const presenter = Presenter.createOffscreen()
  const viewport = { width: 120, height: 48, scale: 2 }
  const theme = signal<Theme>({ ...darkTheme, colors: { ...darkTheme.colors, background: "#000", text: "#00ff0080" } })
  const source = "A" + "x".repeat(1200) + "中👩🏽‍💻\nB"
  const frames: FrameStats[] = []
  const noop = () => {}
  const unexpected = (): never => { throw new Error("Unused Code host service.") }
  let pending: ((now: number) => void) | undefined
  let interaction: SceneInteraction
  const scene = createScene({
    ...createNativeText(addon, presenter), presenter, theme,
    viewport: () => viewport,
    requestFrame(callback) {
      pending = callback
      return () => { pending = undefined }
    },
    imageTextures: { image: unexpected, svg: unexpected, prune: noop, dispose: noop },
    connectInput(value) {
      interaction = value
      return {
        focus: { register: unexpected, hasTarget: () => false, remove: noop, reconcile: noop, dispose: noop },
        pointer: { reconcile: noop, dispose: noop }, viewHost: unexpected, openLink: unexpected,
      }
    },
    onFrame: frame => frames.push(frame),
    onError: error => { throw error },
  })
  const [code, setCode] = createSignal("")
  const showCode = (next: string) => {
    if (code() === "") {
      setCode(next)
      scene.update(() => createComponent(Code, {
        get code() { return code() },
        width: viewport.width, height: viewport.height, font: "13px Menlo, monospace", padding: 0, wrap: false, variant: "flush", style: {}, selectable: false,
      }))
    } else setCode(next)
  }
  function render() {
    const callback = pending
    pending = undefined
    if (!callback) throw new Error("Expected a scheduled frame.")
    callback(frames.length * 16)
    return presenter.readPixels()
  }
  function hasWarmPixel(pixels: Uint8Array) {
    return pixels.some((red, i) => i % 4 === 0 && red > 35 && red > pixels[i + 1] && red > pixels[i + 2])
  }

  try {
    showCode(source)
    const start = render()
    expect(start.some((green, i) => i % 4 === 1 && green > 64 && green <= 128)).toBe(true)
    expect(hasWarmPixel(start)).toBe(false)
    expect(frames[0]).toMatchObject({ drawCalls: 1 })
    expect(frames[0].textureUploads).toBeGreaterThan(0)
    expect(frames[0].instanceWrites).toBeGreaterThan(1200)

    expect(interaction!.scroll({ x: 10, y: 10 }, { x: 20_000, y: 0 }, "pixel")).toBe(true)
    expect(hasWarmPixel(render())).toBe(true)
    expect(frames[1]).toMatchObject({ anchorWrites: 1, orderWrites: 0, instanceWrites: 0, textureUploads: 0, textLayouts: 0 })

    theme.set({ ...theme.get(), colors: { ...theme.get().colors, text: "#0000ff80" } })
    expect(hasWarmPixel(render())).toBe(true)
    expect(frames[2]).toMatchObject({ drawCalls: 1, textureUploads: 0 })

    expect(interaction!.scroll({ x: 10, y: 10 }, { x: -20_000, y: 0 }, "pixel")).toBe(true)
    const blue = render()
    expect(blue.some((channel, i) => i % 4 === 2 && channel > 64 && channel <= 128 && blue[i - 1] === 0)).toBe(true)

    showCode("Z" + source.slice(1))
    expect(render()).not.toEqual(blue)
    expect(frames[4]).toMatchObject({ textureUploads: 1, instanceWrites: 1, drawCalls: 1 })
  } finally {
    scene.dispose()
  }
})

test.skipIf(process.platform === "win32")("plain Text reuses cached glyphs across content and color updates", () => {
  const presenter = Presenter.createOffscreen()
  const services = createNativeText(addon, presenter)
  const noop = () => {}
  const unexpected = (): never => { throw new Error("Unused text host service.") }
  const viewport = { width: 120, height: 32, scale: 2 }
  const [label, setLabel] = createSignal("1212")
  const [tint, setTint] = createSignal<Color>("#00ff00")
  const frames: FrameStats[] = []
  let pending: ((now: number) => void) | undefined
  const scene = createScene({
    ...services, presenter, viewport: () => viewport,
    requestFrame(callback) {
      pending = callback
      return () => { pending = undefined }
    },
    imageTextures: { image: unexpected, svg: unexpected, prune: noop, dispose: noop },
    connectInput: () => ({
      focus: { register: unexpected, hasTarget: () => false, remove: noop, reconcile: noop, dispose: noop },
      pointer: { reconcile: noop, dispose: noop }, viewHost: unexpected, openLink: unexpected,
    }),
    theme: { get: () => ({ ...darkTheme, colors: { ...darkTheme.colors, background: "#000000" } }) },
    onFrame: frame => frames.push(frame),
    onError: error => { throw error },
  })
  function render() {
    const callback = pending
    pending = undefined
    if (!callback) throw new Error("Expected a scheduled frame.")
    callback(frames.length * 16)
    return presenter.readPixels()
  }
  const Label = () => Text({ get text() { return label() }, font: "14px Menlo", get color() { return tint() } })
  try {
    scene.update(() => createComponent(Label, {}))
    const first = render()
    expect(first.some((green, i) => i % 4 === 1 && green > 64)).toBe(true)
    expect(frames[0]).toMatchObject({ drawCalls: 1 })
    expect(frames[0].textureUploads).toBeGreaterThan(0)

    // Warm both digits across all four subpixel phases, then switch to an unseen string and color.
    setLabel("2121")
    setTint("#ff0000")
    const second = render()
    expect(second).not.toEqual(first)
    expect(second.some((red, i) => i % 4 === 0 && red > 64)).toBe(true)
    expect(frames[1]).toMatchObject({ drawCalls: 1, instanceWrites: 4 })

    setLabel("1122")
    setTint("#0000ff")
    const third = render()
    expect(third).not.toEqual(second)
    expect(third.some((blue, i) => i % 4 === 2 && blue > 64)).toBe(true)
    expect(frames[2]).toMatchObject({ drawCalls: 1, instanceWrites: 4, textureUploads: 0 })
  } finally {
    scene.dispose()
  }
})

test("GlyphAtlas numeric fast path matches CoreText shaping positions and avoids shapeTextGlyphs after warmup", () => {
  let shapeCalls = 0
  const instrumentedAddon = instrumentTextAddon(addon, {
    shapeTextGlyphs: addon.shapeTextGlyphs && ((...args) => {
      shapeCalls++
      return addon.shapeTextGlyphs!(...args)
    }),
  })

  let nextId = 1
  const atlas = createNativeAtlas({
    maxTextureDimension2D: 2048,
    maxTextureArrayLayers: 16,
    releaseTexture() {},
    textureRegions: {
      createTexture: () => nextId++,
      growTextureArray() {},
      writeTexture() {},
    },
  })
  const { text, lineTextures } = createNativeText(instrumentedAddon, {
    maxTextureDimension2D: 2048,
    uploadTexture: () => nextId++,
    releaseTexture() {},
    atlas,
  })

  try {
    // Warm digits '0'..'9' and '.' plus all digit pairs on one small font:
    const acquireText = lineTextures.glyphs!.acquireText.bind(lineTextures.glyphs!)
    const testFont = "11px system-ui"
    const face = addon.createTextFont({
      families: ["system-ui", "sans-serif"], size: 11, style: "normal", weight: 400,
      stretch: 5, smallCaps: false, locale: "",
    })
    for (let a = 0; a < 10; a++) {
      for (let b = 0; b < 10; b++) acquireText(`${a}${b}.${a}`, testFont, "#000000", 0, 14, 2, 0)
    }
    const callsBefore = shapeCalls

    // Steady-state unseen numeric combinations must execute zero native shapeTextGlyphs calls and match CoreText x/y.
    const samples = ["01.23", "94.56", "78.09", "32.10", "55.44"]
    for (const s of samples) {
      const prepared = text.prepareText(undefined, { text: s, font: testFont }, 0)
      expect(prepared.idealWidth).toBeCloseTo(addon.measureTextWidth(face, s, false, true), 3)
      expect(prepared.wrap(100, 14, 1)).toBe(true)
      expect(prepared.wrapped?.lines.map(line => line.text)).toEqual([s])
      expect(prepared.wrap(16, 14, 2)).toBe(true)
      expect(prepared.wrapped?.lines.length).toBeGreaterThanOrEqual(1)

      const fastGlyphs = acquireText(s, testFont, "#000000", 0, 14, 2, 0)!
      expect(shapeCalls).toBe(callsBefore)
      expect(fastGlyphs.length).toBe(s.length)

      const nativeRuns = addon.shapeTextGlyphs!(face, s, false)!
      expect(nativeRuns.length).toBe(1)
      expect(fastGlyphs.length).toBe(nativeRuns[0].glyphs.length / 4)
      for (let i = 0; i < fastGlyphs.length; i++) {
        // Every glyph's quantized screen origin must stay within 0.5px of direct native shaping.
        expect(Math.abs(fastGlyphs[i].box.x - nativeRuns[0].glyphs[i * 4 + 1])).toBeLessThan(8)
      }
    }
  } finally {
    lineTextures.dispose()
  }
})

test.skipIf(process.platform === "win32")("the packed glyph pipeline matches legacy GlyphSample[] pixel-for-pixel across reflow, prefix reuse, and multi-run Paragraph", () => {
  const renderWithMode = (usePacked: boolean) => {
    const presenter = Presenter.createOffscreen()
    const rawServices = createNativeText(addon, presenter)
    const raw = rawServices.lineTextures
    function reference(target: PackedGlyphBuffer, samples: readonly GlyphSample[] | undefined) {
      if (!samples) throw Error("unexpected unavailable glyph in the reference fixture")
      target.beginLine()
      for (const { box, uv, color, colored, texture } of samples) {
        target.push(box.x, box.y, box.width, box.height, uv[0], uv[1], uv[2], uv[3], packColorU32(color), colored, texture)
      }
      target.commitLine("transfer")
    }
    const lineTextures: LineTextures = usePacked ? raw : {
      emitText: GlyphRenderer.prototype.emitText,
      emitTextLine(target, text, font, color, x, y, height, scale, rev, box) {
        reference(target, raw.glyphs!.acquireText(text, font, color, y, height, scale, rev, x, box?.baseline))
      },
      emitParagraph(target, line, fragments, x, scale, rev) {
        reference(target, raw.glyphs!.acquire(line, fragments, x, scale, rev))
      },
      flush: raw.flush.bind(raw), prune: raw.prune.bind(raw), dispose: raw.dispose.bind(raw),
    }
    const noop = () => {}
    const unexpected = (): never => { throw new Error("Unused host service.") }
    const viewport = { width: 320, height: 220, scale: 2 }
    const [colWidth, setColWidth] = createSignal(280)
    let pending: ((now: number) => void) | undefined
    let frameIndex = 0
    const scene = createScene({
      text: rawServices.text,
      lineTextures,
      presenter,
      viewport: () => viewport,
      requestFrame(callback) {
        pending = callback
        return () => { pending = undefined }
      },
      imageTextures: { image: unexpected, svg: unexpected, prune: noop, dispose: noop },
      connectInput: interaction => new HeadlessInput(interaction, () => viewport, rawServices.text, unexpected),
      theme: { get: () => ({ ...darkTheme, colors: { ...darkTheme.colors, background: "#101418" } }) },
      onError: error => { throw error },
    })
    const prose = "window button layout render scroll update shadow cursor memory thread signal bitmap stroke column editor kernel packet vector syntax buffer format cipher socket module"
    const View = () => Col({
      get width() { return colWidth() },
      padding: 8,
      gap: 8,
      children: [
        Text({ text: prose, font: "13px system-ui, sans-serif", lineHeight: 16, color: "#e6edf3" }),
        Paragraph({
          font: "13px system-ui, sans-serif",
          lineHeight: 17,
          runs: [
            { text: "Alpha ", color: "#58a6ff" },
            { text: "42.75 ", color: "#3fb950", font: "13px Menlo" },
            { text: "中🚀 ", color: "#f78166" },
            { text: "omega reflow check", color: "#d2a8ff", underline: true },
          ],
        }),
      ],
    })
    const capture = () => {
      const cb = pending
      pending = undefined
      if (!cb) throw new Error("Expected scheduled frame.")
      cb(frameIndex++ * 16)
      return new Uint8Array(presenter.readPixels())
    }
    try {
      scene.update(() => createComponent(View, {}))
      const snaps: Uint8Array[] = [capture()]
      for (const nextWidth of [220, 170, 260, 290]) {
        setColWidth(nextWidth)
        snaps.push(capture())
      }
      return snaps
    } finally {
      scene.dispose()
    }
  }

  const packedSnaps = renderWithMode(true)
  const legacySnaps = renderWithMode(false)
  expect(packedSnaps.length).toBe(legacySnaps.length)
  for (let i = 0; i < packedSnaps.length; i++) {
    expect(packedSnaps[i]).toEqual(legacySnaps[i])
  }
})
