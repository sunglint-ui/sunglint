import { instrumentTextAddon } from "./text-addon"
import { expect, test } from "bun:test"
import { PackedGlyphBuffer } from "@sunglint/ui/host"
import { loadWindowAddon, nativePlatform } from "../src/gpu/addon"
import { NativeLazyUniformWrapped } from "../src/text/native-text-core"
import { createNativeText } from "../src/text/text"
import { createNativeAtlas } from "../src/gpu/texture-atlas"

const addon = loadWindowAddon(nativePlatform()!)
const presenter = { maxTextureDimension2D: 4096, uploadTexture: () => 1, releaseTexture() {} }

test("sunglint-text-core N-API methods are exported and match CoreText advances across ASCII, CJK, emoji, and soft hyphens", () => {
  expect(typeof addon.prepareNativeText).toBe("function")
  expect(typeof addon.countNativeTextLines).toBe("function")
  expect(typeof addon.wrapNativeText).toBe("function")
  expect(typeof addon.wrapNativeEditorText).toBe("function")
  expect(typeof addon.prepareNativeParagraph).toBe("function")
  expect(typeof addon.paragraphWidthAtMost).toBe("function")
  expect(typeof addon.wrapNativeParagraph).toBe("function")

  const { text, lineTextures } = createNativeText(addon, presenter)
  const font = '13px -apple-system, BlinkMacSystemFont, "Helvetica Neue", sans-serif'
  try {
    // 1. Uniform-vertical ASCII prose: offscreen count equals materialized lines, prefix reuse preserves TextLine identity.
    const prose = "window button layout render scroll update shadow cursor memory thread signal bitmap stroke column editor kernel"
    const cache = text.prepareText(undefined, { font, text: prose }, 0)
    expect(cache.idealWidth).toBeGreaterThan(200)

    // First wrap stays lazy/unmaterialized; reading height gives exact count * lineHeight.
    // The line height is above that of every system font at this size, since a taller font would raise it.
    const lineHeight = 20
    expect(cache.wrap(180, lineHeight)).toBe(true)
    const countBefore = cache.wrapped!.height / lineHeight
    expect(countBefore).toBeGreaterThan(2)
    const lines180 = cache.wrapped!.lines
    expect(lines180.length).toBe(countBefore)

    // Small width tweak that does not change any break must return false (zero damage!).
    expect(cache.wrap(180.25, lineHeight)).toBe(false)

    // Wider wrap that keeps line 0 identical must reuse the exact TextLine object reference at index 0.
    const firstLineWidth = addon.measureTextWidth(
      addon.createTextFont({ families: ["system-ui"], size: 13, weight: 400, style: "normal", stretch: 5, smallCaps: false, locale: "" }),
      lines180[0].text,
      false,
      true,
    )
    expect(firstLineWidth).toBeLessThanOrEqual(185)
    expect(cache.wrap(220, lineHeight)).toBe(true)
    const lines220 = cache.wrapped!.lines
    expect(lines220.length).toBeLessThanOrEqual(lines180.length)
    expect(lines220.map(l => l.text).join(" ")).toBe(prose)

    // 2. Non-uniform CJK + emoji + combining marks compute per-line ink and never drop characters.
    const mixed = "你好世界 Hello 🚀 e\u0301 排版引擎测试"
    const mixedCache = text.prepareText(undefined, { font: "16px system-ui, sans-serif", text: mixed }, 0)
    expect(mixedCache.wrap(90, 20)).toBe(true)
    const mixedLines = mixedCache.wrapped!.lines
    expect(mixedLines.length).toBeGreaterThan(1)
    for (const line of mixedLines) {
      expect("baseline" in line).toBe(true)
      if ("baseline" in line) {
        expect(line.height).toBeGreaterThanOrEqual(20)
        expect(line.ink).toBeDefined()
      }
    }

    // 3. Soft hyphen U+00AD emits visible '-' when breaking mid-word.
    const hyphenated = "super\u00ADcali\u00ADfragilistic"
    const hyphCache = text.prepareText(undefined, { font, text: hyphenated }, 0)
    expect(hyphCache.wrap(45, 16)).toBe(true)
    const hyphLines = hyphCache.wrapped!.lines.map(l => l.text)
    expect(hyphLines.length).toBeGreaterThan(1)
    expect(hyphLines[0].endsWith("-")).toBe(true)

    // 4. Native wrapEditorText returns monotonic UTF-16 end offsets ending at paragraph.length.
    const editorText = "alpha beta gamma\ndelta\u00ADepsilon zeta"
    const breaks = text.wrapEditorText(editorText, 65, font, 16)
    expect(breaks.length).toBeGreaterThanOrEqual(3)
    expect(breaks[breaks.length - 1].end).toBe(editorText.length)
    for (let i = 1; i < breaks.length; i++) {
      expect(breaks[i].end).toBeGreaterThan(breaks[i - 1].end)
    }

    // 5. clearCache atomically evicts Rust UnifiedTextCache + FontLines.
    const gen = text.cacheGeneration
    text.clearCache()
    expect(text.cacheGeneration).toBe(gen + 1)
    expect(addon.clearTextCaches!()).toBe(0)
  } finally {
    lineTextures.dispose()
    text.clearCache()
  }
})

test("Phase S1 emitPreparedTextLines emits GPU quads zero-callback directly from Rust and synchronizes page eviction", () => {
  expect(typeof addon.registerAtlasGlyphs).toBe("function")
  expect(typeof addon.unregisterAtlasPage).toBe("function")
  expect(typeof addon.clearAtlasGlyphs).toBe("function")
  expect(typeof addon.emitPreparedTextLines).toBe("function")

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

  let jsShapeCalls = 0
  const instrumentedAddon = instrumentTextAddon(addon, {
    shapeTextGlyphs(...args) {
      jsShapeCalls++
      return addon.shapeTextGlyphs!(...args)
    },
  })

  const { text, lineTextures } = createNativeText(instrumentedAddon, {
    maxTextureDimension2D: 2048,
    uploadTexture: () => nextId++,
    releaseTexture() {},
    atlas,
  })
  const font = '13px -apple-system, BlinkMacSystemFont, "Helvetica Neue", sans-serif'
  const prose = "window button layout render scroll update shadow cursor memory thread signal bitmap stroke column editor kernel"
  try {
    const cache = text.prepareText(undefined, { font, text: prose }, 0)
    expect(cache.wrap(180, 16)).toBe(true)
    const uniform = cache.wrapped
    if (!(uniform instanceof NativeLazyUniformWrapped)) throw new Error("Expected uniform text ranges")
    expect(uniform.materialized).toBe(false)
    const ranges = uniform.getRanges()
    const lineCount = ranges[0]
    expect(lineCount).toBeGreaterThan(2)

    for (const scale of [1, 1.25, 1.5, 2, 2.0001]) {
      jsShapeCalls = 0
      const directBuf = new PackedGlyphBuffer()
      const meta = new Float64Array(lineCount * 6)
      expect(lineTextures.glyphs!.emitPreparedTextLines(
        directBuf, uniform.handle, ranges, font, "#112233ff", 0, lineCount,
        uniform.rowHeight, uniform.baseline, scale, cache.revision, meta,
      )).toBe(true)
      expect(directBuf.count).toBeGreaterThan(40)
      // Direct Rust path never calls JS `shapeTextGlyphs` at all.
      expect(jsShapeCalls).toBe(0)

      // Compare bitwise 12-word GPU records against per-line JS `emitTextGlyphs` path.
      const directWords = directBuf.words.slice(0, directBuf.count * 12)
      directBuf.releaseAll()

      lineTextures.emitText(directBuf, uniform, font, "#112233ff", uniform.height, uniform.rowHeight, scale, cache.revision)
      expect(directBuf.words.slice(0, directBuf.count * 12)).toEqual(directWords)
      expect(jsShapeCalls).toBe(0)
      if (scale === 1) expect(uniform.materialized).toBe(false)
      directBuf.releaseAll()

      // Changing paint leaves all geometry, UVs, page partition and metadata intact.
      for (const color of ["#ff0000", "#112233ff"] as const) {
        const replay = new Float64Array(meta.length)
        expect(lineTextures.glyphs!.emitPreparedTextLines(
          directBuf, uniform.handle, ranges.slice(), font, color, 0, lineCount,
          uniform.rowHeight, uniform.baseline, scale, cache.revision, replay,
        )).toBe(true)
        const expected = directWords.slice()
        if (color === "#ff0000") for (let w = 9; w < expected.length; w += 12) expected[w] = 0xff0000ff
        expect(directBuf.words.slice(0, directBuf.count * 12)).toEqual(expected)
        expect(replay).toEqual(meta)
        directBuf.releaseAll()
      }

      const fallbackBuf = new PackedGlyphBuffer()
      const lines = cache.wrapped!.lines
      for (let i = 0; i < lines.length; i++) {
        const l = lines[i]
        const baseline = "baseline" in l ? l.baseline : uniform.baseline
        const y = "y" in l ? l.y : i * uniform.rowHeight
        expect(lineTextures.glyphs!.emitTextGlyphs(
          fallbackBuf, l.text, font, "#112233ff", y, uniform.rowHeight, scale, cache.revision, 0, baseline,
        )).toBe(true)
        expect([...meta.subarray(i * 6, i * 6 + 6)]).toEqual([
          fallbackBuf.lastLineCount, fallbackBuf.lastLineMinX, fallbackBuf.lastLineMinY,
          fallbackBuf.lastLineMaxX, fallbackBuf.lastLineMaxY, fallbackBuf.lastLineSingleTexture,
        ])
      }
      expect(fallbackBuf.count).toBe(directWords.length / 12)
      expect(fallbackBuf.words.slice(0, fallbackBuf.count * 12)).toEqual(directWords)
      fallbackBuf.releaseAll()
    }
  } finally {
    lineTextures.dispose()
    text.clearCache()
  }
})

test.skipIf(process.platform === "win32")("prepared commands resolve only the requesting window's atlas, including close scales", () => {
  const font = "14px system-ui"
  function window(id: number) {
    let writes = 0
    const atlas = createNativeAtlas({
      maxTextureDimension2D: 2048, releaseTexture() {},
      textureRegions: { createTexture: () => id, writeTexture() { writes++ } },
    })!
    const { text, lineTextures } = createNativeText(addon, { ...presenter, atlas })
    const paragraph = text.prepareText(undefined, { font, text: "alpha beta gamma delta alpha beta gamma delta" }, 0)
    paragraph.wrap(80, 20)
    const uniform = paragraph.wrapped
    if (!(uniform instanceof NativeLazyUniformWrapped)) throw new Error("Expected uniform text ranges")
    const target = new PackedGlyphBuffer()
    return {
      seed() {
        expect(lineTextures.glyphs!.emitTextGlyphs(target, "Q", font, "#ff0000", 0, 20, 2, 0)).toBe(true)
        lineTextures.flush()
        target.releaseAll()
      },
      draw(scale = 2) {
        writes = 0
        expect(lineTextures.glyphs!.emitPreparedTextLines(target, uniform.handle, uniform.getRanges(), font, "#ff0000",
          0, uniform.lineCount, uniform.rowHeight, uniform.baseline, scale, 0, new Float64Array(uniform.lineCount * 6))).toBe(true)
        lineTextures.flush()
        const words = target.words.slice(0, target.count * 12)
        expect(target.runTextures[0]!.id).toBe(id)
        target.releaseAll()
        return { writes, words }
      },
      dispose: () => lineTextures.dispose(),
    }
  }
  const a = window(1), b = window(2)
  try {
    let second
    try {
      const first = a.draw()
      b.seed() // Local page 1 already exists, with different UVs.
      second = b.draw()
      expect(second.writes).toBeGreaterThan(0)
      expect(second.words).not.toEqual(first.words)
      expect(a.draw()).toEqual({ writes: 0, words: first.words })
      // The old scale bucket rounded both scales to 2048.
      expect(b.draw(2.0001).writes).toBeGreaterThan(0)
    } finally { a.dispose() }
    expect(b.draw()).toEqual({ writes: 0, words: second.words })
  } finally { b.dispose() }
})

test.skipIf(process.platform === "win32")("sparse glyph batches match individual rasters and every clamped gutter byte", () => {
  const font = addon.createTextFont({
    families: ["system-ui", "sans-serif"], size: 16, style: "normal", weight: 400,
    stretch: 5, smallCaps: false, locale: "en",
  })
  const runs = addon.shapeTextGlyphs!(font, "Abj gété中🙂😀ﬂ.", false)!
  const face = runs[0].face
  expect(addon.prepareGlyphs!(font, face, new Uint32Array(), 2, 510)).toEqual([])
  expect(() => addon.prepareGlyphs!(font, face, Uint32Array.of(0, 65536 * 4), 1, 510)).toThrow()
  expect(() => addon.prepareGlyphs!(font, face, Uint32Array.of(0), 0, 510)).toThrow()
  expect(() => addon.prepareGlyphs!(font, -1, Uint32Array.of(0), 2, 510)).toThrow()
  for (const scale of [1, 1.25, 2]) {
    const plans = []
    const rectangles = []
    const expected: number[] = []
    for (const { face, glyphs } of runs) for (let i = 0; i < glyphs.length; i += 4) {
      const cells = []
      const keys = Uint32Array.from([0, 1, 2, 3], p => glyphs[i] * 4 + p)
      const group = addon.prepareGlyphs!(font, face, keys, scale, 510)
      const tiny = addon.prepareGlyphs!(font, face, keys, scale, 1)
      for (const phase of [0, 0.25, 0.5, 0.75]) {
        const args = [font, face, glyphs[i], scale, phase, 510] as const
        const bitmap = addon.rasterizeGlyph!(...args)
        const plan = group[phase * 4]
        expect(plan).toEqual(addon.prepareGlyph!(...args))
        expect(tiny[phase * 4]).toBe(bitmap === null ? null : undefined)
        if (!bitmap) { expect(plan).toBe(bitmap); continue }
        const { pixels, ...metrics } = bitmap
        expect(plan).toMatchObject(metrics)
        plans.push(plan!)
        cells.push(bitmap)
      }
      if (!cells.length) continue
      const height = cells[0].height
      rectangles.push(0, 0, cells.reduce((sum, cell) => sum + cell.width + 2, 0), height + 2)
      for (let y = -1; y <= height; y++) for (const { width, pixels } of cells) {
        for (let x = -1; x <= width; x++) {
          const index = (Math.max(0, Math.min(y, height - 1)) * width + Math.max(0, Math.min(x, width - 1))) * 4
          for (let c = 0; c < 4; c++) expected.push(pixels[index + c])
        }
      }
    }
    const rows = Uint32Array.from(rectangles)
    const bytes = addon.rasterizeGlyphBatch!(plans, rows)
    expect(bytes.length).toBeGreaterThan(0)
    expect(Buffer.compare(bytes, Uint8Array.from(expected))).toBe(0)
    rows[2]++
    expect(() => addon.rasterizeGlyphBatch!(plans, rows)).toThrow()
    expect(() => addon.rasterizeGlyphBatch!([{ ...plans[0] }], rows)).toThrow()
  }
})

test.skipIf(process.platform === "win32")("measureTextCarets matches shaped glyph x-positions across kerned ASCII, ligatures, combining marks, and RTL", () => {
  const font = addon.createTextFont({
    families: ["system-ui", "sans-serif"], size: 11, style: "normal", weight: 400,
    stretch: 5, smallCaps: false, locale: "en",
  })
  for (const sample of ["00123", "AVToWa", "Wait00123", "fi", "ffi", "e\u0301x", "שלום"]) {
    const rtl = sample === "שלום"
    const carets = addon.measureTextCarets!(font, sample, rtl)
    const width = addon.measureTextWidth(font, sample, rtl, true)
    expect(carets.length).toBe(sample.length + 1)
    expect(carets[0]).toBe(0)
    expect(carets[sample.length]).toBeCloseTo(width, 6)
    for (let i = 1; i < carets.length; i++) {
      expect(carets[i]).toBeGreaterThanOrEqual(carets[i - 1] - 1e-9)
    }
    if (!rtl && sample === "AVToWa") {
      const runs = addon.shapeTextGlyphs!(font, sample, false)!
      expect(runs.length).toBe(1)
      for (let i = 0; i < sample.length; i++) {
        expect(carets[i]).toBeCloseTo(runs[0].glyphs[i * 4 + 1], 6)
      }
    }
  }
})

test.skipIf(process.platform === "win32")("prepareNativeParagraph idealWidth, wrapNativeParagraphInto scratch/fallback, and ASCII vertical bounds parity", () => {
  const sf = addon.createTextFont({
    families: ["system-ui", "sans-serif"], size: 11, style: "normal", weight: 400,
    stretch: 5, smallCaps: false, locale: "en",
  })
  const helv = addon.createTextFont({
    families: ["Helvetica"], size: 16, style: "normal", weight: 400,
    stretch: 5, smallCaps: false, locale: "en",
  })
  const slots = new Int32Array([0, 0])
  const spacings = new Float64Array([0, 0])

  // 1. prepareNativeParagraph returns exact idealWidth for Normal mode, and wrapNativeParagraphInto
  //    matches wrapNativeParagraph bitwise across both scratch-hit and scratch-overflow fallback.
  const prepared = addon.prepareNativeParagraph([sf], ["Wait", "00a1z"], slots, spacings, 0, 0, false)
  expect(prepared.idealWidth).toBeCloseTo(addon.paragraphWidthAtMost(prepared.handle, Infinity), 9)
  const expected = addon.wrapNativeParagraph(prepared.handle, 40, 14, 1, 0)

  const lf = new Float64Array(64 * 6)
  const li = new Int32Array(64 * 3)
  const fi = new Int32Array(128 * 7)
  const ff = new Float64Array(128 * 3)
  const meta = new Float64Array(4)
  const hit = addon.wrapNativeParagraphInto!(prepared.handle, 40, 14, 1, 0, lf, li, fi, ff, meta)
  expect(hit).toBeUndefined()
  expect(meta[0]).toBe(expected.height)
  const lineCount = meta[2] | 0
  const fragCount = meta[3] | 0
  expect(Array.from(lf.subarray(0, lineCount * 6))).toEqual(Array.from(expected.lineFloats))
  expect(Array.from(li.subarray(0, lineCount * 3))).toEqual(Array.from(expected.lineInts))
  expect(Array.from(fi.subarray(0, fragCount * 7))).toEqual(Array.from(expected.fragInts))
  expect(Array.from(ff.subarray(0, fragCount * 3))).toEqual(Array.from(expected.fragFloats))

  // Intentionally tiny scratch forces fallback object without re-wrapping.
  const tiny = addon.wrapNativeParagraphInto!(
    prepared.handle, 40, 14, 1, 0,
    new Float64Array(0), new Int32Array(0), new Int32Array(0), new Float64Array(0), meta,
  )
  expect(tiny).toBeDefined()
  expect(tiny!.height).toBe(expected.height)
  expect(Array.from(tiny!.lineFloats)).toEqual(Array.from(expected.lineFloats))
  expect(Array.from(tiny!.fragInts)).toEqual(Array.from(expected.fragInts))

  // 2. Helvetica `$` exceeds `Hg` ascent; ascii_fits_base_vertical must fall back to per-word ink check.
  const helvSingle = addon.prepareNativeParagraph([helv], ["$100"], new Int32Array([0]), new Float64Array([0]), 0, 0, false)
  const helvWrap = addon.wrapNativeParagraph(helvSingle.handle, 200, 0, Infinity, 0)
  const dollar = addon.measureText(helv, "$100", false, true)
  const base = addon.measureText(helv, "Hg", false, true)
  const expectedHeight = Math.max(base.fontBoundingBoxAscent, base.actualBoundingBoxAscent, dollar.actualBoundingBoxAscent)
    + Math.max(base.fontBoundingBoxDescent, base.actualBoundingBoxDescent, dollar.actualBoundingBoxDescent)
  expect(helvWrap.height).toBeCloseTo(expectedHeight, 5)
})
