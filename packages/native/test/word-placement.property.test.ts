import { expect, test } from "bun:test"
import { PackedGlyphBuffer } from "@sunglint/ui/host"
import { loadWindowAddon, nativePlatform } from "../src/gpu/addon"
import { createNativeAtlas } from "../src/gpu/texture-atlas"
import { createNativeText } from "../src/text/text"
import { instrumentTextAddon } from "./text-addon"

const native = loadWindowAddon(nativePlatform()!)
const testGlyphs = test.skipIf(!native.shapeTextGlyphs)
const font = "14px system-ui"

function host(composition: boolean) {
  let id = 0
  const calls = { shapes: 0, widths: 0, batches: 0, raster: 0 }
  const pixels: Uint8Array[] = []
  const atlas = createNativeAtlas({
    maxTextureDimension2D: 2048, releaseTexture() {},
    textureRegions: {
      createTexture: () => ++id,
      writeTexture(_id, _x, _y, _w, _h, bytes) { pixels.push(bytes.slice()) },
    },
  })!
  const { text, lineTextures } = createNativeText(instrumentTextAddon(native, {
    prepareGlyphWords: composition ? (...args) => {
      calls.batches++
      return native.prepareGlyphWords!(...args)
    } : undefined,
    shapeTextGlyphs(...args) { calls.shapes++; return native.shapeTextGlyphs!(...args) },
    measureTextWidth(...args) { calls.widths++; return native.measureTextWidth(...args) },
    rasterizeGlyphBatch(...args) { calls.raster++; return native.rasterizeGlyphBatch!(...args) },
  }), { maxTextureDimension2D: 2048, uploadTexture: () => ++id, releaseTexture() {}, atlas })
  const target = new PackedGlyphBuffer()
  function row(value: string, rich: boolean, face = font) {
    if (rich) {
      const props = { font: face, runs: [{ text: value }], lineHeight: 22 }
      const cache = text.prepareParagraph(undefined, props, 0)
      cache.wrap(500, props)
      const line = cache.wrapped!.lines[0]
      return (scale: number, color: "#123456" | "#abcdef") => lineTextures.emitParagraph(target, line,
        line.fragments.map(fragment => ({ ...fragment, fragment, color, underline: 0 })), 0, scale, 0)
    }
    const cache = text.prepareText(undefined, { font: face, text: value }, 0)
    cache.wrap(500, 22, 1)
    return (scale: number, color: "#123456" | "#abcdef") => lineTextures.emitText(target, cache.wrapped!, face, color, 22, 22, scale, 0)
  }
  return {
    calls, row, evict() { lineTextures.shrink(2) },
    draw(emit: ReturnType<typeof row>, scale = 2, color: "#123456" | "#abcdef" = "#123456") {
      try {
        emit(scale, color)
        lineTextures.flush()
        return { words: target.words.slice(0, target.count * 12), pixels: pixels.splice(0) }
      } finally { target.releaseAll() }
    },
    close() { lineTextures.dispose(); text.clearCache() },
  }
}

testGlyphs("native reordering preserves exact packed commands and raster bytes with composition ablated", () => {
  expect(native.prepareGlyphWords).toBeFunction()
  for (const rich of [false, true]) for (const face of [font, '14px "Times New Roman"']) {
    const fast = host(true), exact = host(false)
    try {
      const inputs = ["Hello world", "world Hello", "AV office", "office AV", "AV world office", "world AV", "office", "世界", "אבג"]
      const rows = inputs.map(t => [fast.row(t, rich, face), exact.row(t, rich, face)] as const)
      for (const scale of [2, 1, 1.5, 2]) {
        for (const [a, b] of rows) expect(fast.draw(a, scale)).toEqual(exact.draw(b, scale))
      }
      expect(fast.calls.batches).toBeGreaterThan(0)
      expect(fast.calls.shapes).toBeLessThan(exact.calls.shapes)
      for (const client of [fast, exact]) client.evict()
      const before = { ...fast.calls }
      for (const [a, b] of rows) expect(fast.draw(a, 2, "#abcdef")).toEqual(exact.draw(b, 2, "#abcdef"))
      expect(fast.calls).toEqual({ ...before, raster: fast.calls.raster })
      expect(fast.calls.raster).toBeGreaterThan(before.raster)
    } finally { fast.close(); exact.close() }
  }
})

testGlyphs("single-use vocabulary needs no probes, retained rows survive both bounded tables and device eviction", () => {
  for (const rich of [false, true]) {
    const client = host(true)
    try {
      const first = client.row("Hello world", rich)
      client.draw(first)
      expect(client.calls).toEqual({ shapes: 1, widths: 0, batches: 0, raster: 1 })
      // The same occurrence at a different scale cannot train the vocabulary.
      client.draw(first, 1.5, "#abcdef")
      expect([client.calls.batches, client.calls.shapes]).toEqual([0, 1])
      const composed = client.row("world Hello", rich)
      client.draw(composed)
      expect(client.calls.batches).toBe(1)
      for (let i = 0; i < 1100; i++) client.draw(client.row("left" + i + " right" + i, rich))
      expect(client.calls.shapes).toBe(1101)
      expect(client.calls.batches).toBe(1)
      const before = { ...client.calls }
      client.evict()
      for (const row of [first, composed]) client.draw(row, 1.5, "#abcdef")
      expect(client.calls.shapes).toBe(before.shapes)
      expect(client.calls.batches).toBe(before.batches)
      expect(client.calls.raster).toBeGreaterThan(before.raster)
      const replay = { ...client.calls }
      for (const row of [first, composed]) client.draw(row, 1.5)
      expect(client.calls).toEqual(replay)
    } finally { client.close() }
  }
})
