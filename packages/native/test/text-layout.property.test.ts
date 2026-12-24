import { instrumentTextAddon } from "./text-addon"
import { createPureWebText } from "../../web/src/text/web-text-engine"
import type { CanvasMeasureContext } from "../../web/src/text/metrics"
import { expect, test } from "bun:test"
import { PackedGlyphBuffer, ParagraphSelection, graphemeEnds } from "@sunglint/ui/host"
import { checkVisibleRows } from "../../ui/test/text-flow-cases"
import { parseNativeFont } from "../src/text/font"
import { createNativeAtlas } from "../src/gpu/texture-atlas"
import { loadWindowAddon, nativePlatform } from "../src/gpu/addon"
import { createNativeText } from "../src/text/text"

const addon = loadWindowAddon(nativePlatform()!)
const presenter = { maxTextureDimension2D: 4096, uploadTexture: () => 1, releaseTexture() {} }

test("native plain text core preserves CoreText metrics, overhanging ink, and cold/warm determinism across 256 mixed inputs", () => {
  const { text, lineTextures } = createNativeText(addon, presenter)
  let seed = 224
  const pick = (n: number) => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) >>> 2) % n
  const parts = ["a", "V", "ff", "  ", "x y", "🎉", "😀", "1", "2", "🚀", "\u0307", "é", "\u00ad", "\u200d", "\t", "\n",
    "中", "文", "\u200b", "\u00a0", "\u2028", "१२", "🧑‍🦰", "\u0000"]
  const examples = ["Hello", "", "\u200b", "a\u0307\u0307\u0307", "a 🙂 १२३", "AV fi\nxy", "123.45", ...parts]
  try {
    for (let i = 0; i < 256; i++) {
      const value = examples[i] ?? Array.from({ length: 1 + pick(12) }, () => parts[pick(parts.length)]).join("")
      const font = (i === 0 ? 24 : 10 + pick(28)) + "px system-ui, sans-serif"
      const lineHeight = [20, 0, 48][i % 3]
      const face = addon.createTextFont({ ...parseNativeFont(font)!, locale: "" })
      const base = addon.measureText(face, "Hg", false, true)
      const baseAscent = Math.max(base.fontBoundingBoxAscent ?? 0, base.actualBoundingBoxAscent)
      const baseDescent = Math.max(base.fontBoundingBoxDescent ?? 0, base.actualBoundingBoxDescent)
      const plain = text.prepareText(undefined, { text: value, font }, 0)
      const cold = text.prepareText(undefined, { text: value, font }, i + 1)
      expect(plain.idealWidth).toBeCloseTo(cold.idealWidth, 6)
      for (const width of [0, 1, 16, 58, 200, plain.idealWidth, 1000, 16]) for (const maxLines of [1, 3, Infinity]) {
        plain.wrap(width, lineHeight, maxLines)
        cold.wrap(width, lineHeight, maxLines)
        const actual = plain.wrapped!.lines.map(line => {
          if (!("baseline" in line)) throw new Error("Missing line box")
          return [line.text, line.y, line.height, line.baseline]
        })
        const expected = cold.wrapped!.lines.map(line => {
          if (!("baseline" in line)) throw new Error("Missing line box")
          return [line.text, line.y, line.height, line.baseline]
        })
        expect([plain.wrapped!.height, actual], JSON.stringify({ value, font, width, maxLines })).toEqual([cold.wrapped!.height, expected])
        expect(actual.length).toBeLessThanOrEqual(maxLines)
        let y = 0
        for (const line of plain.wrapped!.lines) {
          if (!("baseline" in line)) throw new Error("Missing line box")
          expect(line.y).toBeCloseTo(y, 6)
          expect(line.height).toBeGreaterThanOrEqual(Math.max(lineHeight, baseAscent + baseDescent) - 1e-6)
          y += line.height
        }
        expect(plain.wrapped!.height).toBeCloseTo(y, 6)
      }
    }
  } finally {
    lineTextures.dispose()
    text.clearCache()
  }
})

test("Web pure JS two-tier text engine plain and single-run layout agree across fallback fonts, overhanging ink and repeated widths", () => {
  // This cross-host comparison feeds the pure JS Web text engine real platform measurements.
  const faces = new Map<string, ReturnType<typeof addon.createTextFont>>()
  const context = (): CanvasMeasureContext => ({
    font: "14px system-ui", direction: "ltr", textAlign: "left", textBaseline: "alphabetic",
    measureText(value) {
      let face = faces.get(this.font)
      if (!face) {
        face = addon.createTextFont({ ...parseNativeFont(this.font)!, locale: "" })
        faces.set(this.font, face)
      }
      return addon.measureText(face, value, this.direction === "rtl", true)
    },
  })
  const text = createPureWebText(context)
  let seed = 224
  const pick = (n: number) => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) >>> 2) % n
  const parts = ["a", "V", "ff", "  ", "x y", "🎉", "😀", "1", "2", "🚀", "\u0307", "é", "\u00ad", "\u200d", "\t", "\n",
    "中", "文", "\u200b", "\u00a0", "\u2028", "१२", "🧑‍🦰", "\u0000"]
  const examples = ["Hello", "", "\u200b", "a\u0307\u0307\u0307", "a 🙂 १२३", "AV fi\nxy", "123.45", ...parts]
  try {
    text.clearCache()
    for (let i = 0; i < 256; i++) {
      const value = examples[i] ?? Array.from({ length: 1 + pick(12) }, () => parts[pick(parts.length)]).join("")
      const font = (i === 0 ? 24 : 10 + pick(28)) + "px system-ui, sans-serif"
      const props = { font, runs: [{ text: value }], lineHeight: [20, 0, 48][i % 3] }
      const plain = text.prepareText(undefined, { text: value, font }, 0)
      const rich = text.prepareParagraph(undefined, props, 0)
      for (const width of [0, 1, 16, 58, 200, plain.idealWidth, 1000, 16]) for (const maxLines of [1, 3, Infinity]) {
        plain.wrap(width, props.lineHeight, maxLines)
        rich.wrap(width, { ...props, maxLines })
        const actual = plain.wrapped!.lines.map(line => {
          if (!("baseline" in line)) throw new Error("Missing line box")
          return [line.text, line.y, line.height, line.baseline]
        })
        const expected = rich.wrapped!.lines.map(line =>
          [line.fragments.map(f => f.text).join(""), line.y, line.height, line.baseline])
        expect([plain.wrapped!.height, actual], JSON.stringify({ value, font, width, maxLines })).toEqual([rich.wrapped!.height, expected])
      }
    }
  } finally {
    text.dispose()
  }
})

test("a warm numeric font needs no new bounds or advance calls for 600 changing single-line labels", () => {
  let bounds = 0, advances = 0
  const { text, lineTextures } = createNativeText(instrumentTextAddon(addon, {
    measureText(...args) { bounds++; return addon.measureText(...args) },
    measureTextWidth(...args) { advances++; return addon.measureTextWidth(...args) },
  }), presenter, () => "en-GB")
  const layout = (value: string) => {
    const label = text.prepareText(undefined, { text: value, font: "11px system-ui" }, 0)
    label.wrap(120, 14, 1)
    return label.wrapped!.height
  }
  try {
    text.clearCache()
    for (let i = 0; i < 100; i++) layout(String(i).padStart(2, "0") + "." + (i % 10))
    expect(bounds).toBeGreaterThan(0)
    expect(advances).toBeGreaterThan(0)
    const warm = [bounds, advances]
    for (let i = 0; i < 600; i++) expect(layout((100 + i * 1.17).toFixed(2))).toBeGreaterThanOrEqual(14)
    expect([bounds, advances]).toEqual(warm)
    text.clearCache()
    layout("100.00")
    expect(bounds).toBeGreaterThan(warm[0])
    expect(advances).toBeGreaterThan(warm[1])
  } finally {
    lineTextures.dispose()
    text.clearCache()
  }
})

test.skipIf(!addon.shapeTextGlyphs)("whole native runs agree with layout, width and atlas glyph identity at every decimal triple", () => {
  const font = "14px system-ui, sans-serif"
  const face = addon.createTextFont({
    families: ["system-ui", "sans-serif"], size: 14, style: "normal", weight: 400, stretch: 5, smallCaps: false, locale: "",
  })
  let next = 1, advances = 0, bounds = 0
  const shaped: string[] = []
  const atlas = createNativeAtlas({
    maxTextureDimension2D: 2048, releaseTexture() {},
    textureRegions: { createTexture: () => ++next, writeTexture() {} },
  })!
  const { text, lineTextures } = createNativeText(instrumentTextAddon(addon, {
    measureText(...args) { bounds++; return addon.measureText(...args) },
    measureTextWidth(...args) { advances++; return addon.measureTextWidth(...args) },
    shapeTextGlyphs(...args) { shaped.push(args[1]); return addon.shapeTextGlyphs!(...args) },
    prepareGlyph: undefined, prepareGlyphs: undefined, rasterizeGlyphBatch: undefined,
    // Encode glyph identity and subpixel phase into the bearings so atlas hits remain observable.
    rasterizeGlyph: (_, __, id, _scale, phase) =>
      ({ width: 1, height: 1, left: id, top: phase, pixels: new Uint8Array(4), colored: false }),
  }), { ...presenter, atlas })

  function check(value: string, revision = 0) {
    const expected = addon.measureTextWidth(face, value, false, true)
    const label = text.prepareText(undefined, { font, text: value }, revision)
    expect(label.idealWidth, value).toBeCloseTo(expected, 6)
    expect(text.measureText(font, value), value).toBeCloseTo(expected, 6)
    label.wrap(1000, 20, 1)
    const before = shaped.length
    const samples = lineTextures.glyphs!.acquireText(value, font, "#123456", 0, 20, 2, revision, 0, 12)!
    const runs = addon.shapeTextGlyphs!(face, value, false)!
    const boxes = runs.flatMap(({ glyphs }) => Array.from({ length: glyphs.length / 4 }, (_, i) => {
      const x = Math.round(glyphs[4 * i + 1] * 8)
      return [(Math.floor(x / 4) + glyphs[4 * i]) / 2, (Math.round((12 - glyphs[4 * i + 2]) * 2) + x % 4 / 4) / 2]
    }))
    expect(samples.map(s => [s.box.x, s.box.y]), value).toEqual(boxes)
    for (const s of samples) s.texture.references--
    return shaped.slice(before)
  }

  try {
    expect(check("12")).toEqual(["12"])
    expect(shaped).toEqual(["12"])
    // The first clock changed width. The second kept its width but substituted the colon.
    for (const value of ["9:40", "1:23", "-1.20", "3.0%", "1,000", "1234567890123456789012345"]) {
      expect(check(value)).toEqual([value])
    }
    const digits = "0123456789"
    for (const a of digits) for (const b of digits) {
      expect(check(a + ":" + b)).toEqual([a + ":" + b])
      for (const c of digits + ".") expect(check(a + c + b)).toEqual([])
    }
    const warm = [bounds, advances, shaped.length]
    for (let i = 0; i < 600; i++) expect(check((i * 1.17 + 100).toFixed(2))).toEqual([])
    for (let n = 1; n <= 24; n++) check(digits.repeat(3).slice(0, n))
    expect([bounds, advances, shaped.length]).toEqual(warm)
    text.measureText(font, "482.19", "rtl")
    expect([bounds, advances]).toEqual([warm[0], warm[1] + 1])
    check("482.19", 1)
    expect(shaped.length).toBeGreaterThan(warm[2])
    expect(check("1:23", 1)).toEqual(["1:23"])
    expect(check("1:23", 1)).toEqual([])
    const calls = shaped.length
    text.clearCache()
    check("482.19", 1)
    expect(shaped.length).toBeGreaterThan(calls)
    expect(check("1:23", 1)).toEqual(["1:23"])
  } finally {
    lineTextures.dispose()
    text.clearCache()
  }
})

test("bounded mixed-script lines preserve source order and cover the native line advance", () => {
  const { text, lineTextures } = createNativeText(addon, presenter)
  try {
    checkVisibleRows(text, "14px system-ui, sans-serif", 4096)
  } finally {
    lineTextures.dispose()
    text.clearCache()
  }
})

test.skipIf(!addon.measureTextCarets)("shaped caret distances match hit testing and partial selection without measuring prefixes", () => {
  const { measureTextCarets } = addon
  const calls: string[] = []
  let measures = 0
  const { text, lineTextures } = createNativeText(instrumentTextAddon(addon, {
    measureText(...args) { measures++; return addon.measureText(...args) },
    measureTextWidth(...args) { measures++; return addon.measureTextWidth(...args) },
    measureTextCarets(...args) { calls.push(args[1]); return measureTextCarets!(...args) },
  }), presenter)
  try {
    for (const size of [14, 24]) {
      const font = size + "px system-ui, sans-serif"
      const face = addon.createTextFont({
        families: ["system-ui", "sans-serif"], size, style: "normal", weight: 400, stretch: 5, smallCaps: false, locale: "",
      })
      for (const value of ["AV", "To", "ffi", "βγ", "🙂a", "a\u0301V", "中日", "אבג", "مرحبا", "AV".repeat(128)]) {
        const rtl = /[א-תء-ي]/.test(value)
        const distances = measureTextCarets!(face, value, rtl)
        const width = addon.measureTextWidth(face, value, rtl, true)
        expect(distances.length).toBe(value.length + 1)
        expect(distances[0]).toBe(0)
        expect(distances.at(-1)).toBe(width)
        const props = { font, runs: [{ text: value }], align: "left" } as const
        const cache = text.prepareParagraph(undefined, props, 0)
        cache.wrap(10000, props)
        const line = cache.wrapped!.lines[0]
        expect(line.fragments).toHaveLength(1)
        const view = () => ({ cache, size: { width: 10000, height: 100 }, align: props.align })
        const selection = new ParagraphSelection(view, text.measureText)
        const before = measures
        calls.length = 0
        let last = 0
        const ends = graphemeEnds(value)
        for (const offset of ends) {
          const advance = Math.max(last, Math.min(line.width, offset === value.length ? line.width : distances[offset]))
          const x = rtl ? line.width - advance : advance
          expect(selection.hitCaret({ x, y: 1 })?.x).toBeCloseTo(x, 5)
          if (advance > last) {
            selection.setRange(0, { offset })
            const box = selection.highlights()[0]
            expect(box.x).toBeCloseTo(rtl ? x : 0, 5)
            expect(box.width).toBeCloseTo(advance, 5)
          }
          last = advance
        }
        expect(calls).toEqual([value])
        expect(measures).toBe(before)
      }
    }
  } finally {
    lineTextures.dispose()
    text.clearCache()
  }
})

test.skipIf(!addon.shapeTextGlyphs)("cross-width word shaping matches whole native runs across space-kerned fonts with zero reflow shaping calls", () => {
  const fonts = [
    '13px -apple-system, BlinkMacSystemFont, "Helvetica Neue", sans-serif',
    '14px "Helvetica Neue", sans-serif',
    "14px Georgia, serif",
    "13px Menlo, monospace",
    '14px "Times New Roman", serif',
  ]
  const vocab = [
    "window", "button", "layout", "render", "scroll", "update", "shadow", "cursor",
    "AV", "Wa", "Ta", "Ya", "office", "wifi", "format", "cipher",
  ]
  const paragraph = Array.from({ length: 48 }, (_, i) => vocab[(i * 7 + 3) % vocab.length]).join(" ")

  let next = 1
  let wordBatches = 0
  const shaped: string[] = []
  const atlas = createNativeAtlas({
    maxTextureDimension2D: 2048, releaseTexture() {},
    textureRegions: { createTexture: () => ++next, writeTexture() {} },
  })!
  const { text, lineTextures } = createNativeText(instrumentTextAddon(addon, {
    measureText: (...args) => addon.measureText(...args),
    measureTextWidth: (...args) => addon.measureTextWidth(...args),
    shapeTextGlyphs(...args) { shaped.push(args[1]); return addon.shapeTextGlyphs!(...args) },
    prepareGlyph: undefined, prepareGlyphs: undefined, rasterizeGlyphBatch: undefined,
    prepareGlyphWords(...args) { wordBatches++; return addon.prepareGlyphWords!(...args) },
    // Encode glyph identity, face, and subpixel phase into bearings so mismatches fail immediately.
    rasterizeGlyph: (_, face, id, _scale, phase) =>
      ({ width: 1, height: 1, left: face * 10000 + id, top: phase, pixels: new Uint8Array(4), colored: false }),
  }), { ...presenter, atlas })

  try {
    for (const font of fonts) {
      const beforeWords = wordBatches
      const parsed = parseNativeFont(font)!
      const face = addon.createTextFont({ ...parsed, locale: "" })
      const cache = text.prepareText(undefined, { font, text: paragraph }, 0)

      // Warm all words at width 320.
      cache.wrap(320, 18)
      for (const line of cache.wrapped!.lines) {
        const samples = lineTextures.glyphs!.acquireText(line.text, font, "#111111", 0, 18, 2, 0, 0, 12)!
        for (const s of samples) s.texture.references--
      }
      const warmShapeCount = shaped.length
      const warmWordCount = wordBatches
      expect(warmWordCount).toBeGreaterThan(beforeWords)

      // Reflow across distinct widths producing unseen multi-word line strings: zero new shape calls!
      for (const width of [220, 255, 290, 350, 410, 470]) {
        cache.wrap(width, 18)
        for (const line of cache.wrapped!.lines) {
          if (!line.text.includes(" ")) continue
          const samples = lineTextures.glyphs!.acquireText(line.text, font, "#111111", 0, 18, 2, 0, 0, 12)!
          const oracleRuns = addon.shapeTextGlyphs!(face, line.text, false)!
          const expected = oracleRuns.flatMap(({ face: f, glyphs }) => Array.from({ length: glyphs.length / 4 }, (_, i) => {
            const x = Math.round(glyphs[4 * i + 1] * 8)
            return [
              (Math.floor(x / 4) + f * 10000 + glyphs[4 * i]) / 2,
              (Math.round((12 - glyphs[4 * i + 2]) * 2) + (x & 3) / 4) / 2,
            ]
          }))
          expect(samples.map(s => [s.box.x, s.box.y]), `${font} @ ${width}: ${line.text}`).toEqual(expected)
          for (const s of samples) s.texture.references--
        }
      }
      expect(shaped.length, `${font} must incur 0 shapeTextGlyphs calls on warm cross-width reflow`).toBe(warmShapeCount)
      expect(wordBatches).toBe(warmWordCount)
    }

    // Revision bump must invalidate cached words and re-probe cleanly.
    const beforeRev = shaped.length
    const s = lineTextures.glyphs!.acquireText("window button", fonts[0], "#111111", 0, 18, 2, 1, 0, 12)!
    expect(shaped.length).toBeGreaterThan(beforeRev)
    for (const g of s) g.texture.references--
  } finally {
    lineTextures.dispose()
    text.clearCache()
  }
})

test.skipIf(!addon.measureTextCarets)("opaque native commands share one host caret query with a retained selection", () => {
  let queries = 0, rasters = 0
  const { text, lineTextures } = createNativeText(instrumentTextAddon(addon, {
    shapeTextGlyphs: undefined, rasterizeGlyph: undefined,
    measureTextCarets(...args) { queries++; return addon.measureTextCarets!(...args) },
    rasterizeCluster({ width, height }) { rasters++; return new Uint8Array(width * height * 4) },
  }), presenter)
  const target = new PackedGlyphBuffer()
  try {
    for (const [value, before] of [["office", false], ["אבג", true]] as const) {
      const props = { font: "24px system-ui", runs: [{ text: value }] }
      const cache = text.prepareParagraph(undefined, props, 0)
      cache.wrap(300, props)
      const line = cache.wrapped!.lines[0]
      const selection = new ParagraphSelection(() => ({ cache, size: { width: 300, height: 60 }, align: undefined }), text.measureText)
      const fragments = line.fragments.map(fragment => ({ ...fragment, fragment, color: "#ffffff" as const, underline: 0 }))
      const start = queries
      if (before) selection.hitCaret({ x: 5, y: 5 })
      for (const scale of [1, 2, 1]) {
        lineTextures.emitParagraph(target, line, fragments, 0, scale, 0)
        expect(target.count).toBeGreaterThan(0)
        target.releaseAll()
        expect(selection.hitCaret({ x: 5, y: 5 })?.x).toBeFinite()
      }
      expect(queries - start).toBe(1)
    }
    expect(rasters).toBeGreaterThan(0)
  } finally {
    target.releaseAll()
    lineTextures.dispose()
    text.clearCache()
  }
})
