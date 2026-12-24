// bun packages/perf/bench/text-shaping.ts [checkout] [macos.node]
// Real Core Text and glyph rasterization with a counting upload sink.
import { PackedGlyphBuffer } from "@sunglint/ui/host"
import { resolve } from "node:path"
import { pathToFileURL } from "node:url"
import type { NativeTextAddon } from "../../native/src/gpu/addon"
import { instrumentTextAddon } from "../../native/test/text-addon"
import { createNativeAtlas } from "../../native/src/gpu/texture-atlas"

const root = resolve(process.argv[2] ?? ".", "packages/native")
const source = pathToFileURL(resolve(root, "src/text/text.ts"))
const { createNativeText }: typeof import("../../native/src/text/text") = await import(source.href)
const native: NativeTextAddon = require(resolve(process.argv[3] ?? resolve(root, "dist/macos.node")))
const font = "14px system-ui"
const vocabulary = "one two three four five six seven eight nine ten".split(" ")
const permutations = vocabulary.flatMap(a => vocabulary.flatMap(b => vocabulary.map(c => [a, b, c].join(" "))))
const unique = Array.from({ length: 600 }, (_, i) => "start" + i + " end" + i)
const counters = () => ({ shapes: 0, widths: 0, batches: 0, words: 0, raster: 0, uploads: 0, glyphs: 0 })

function trial(labels: string[], rich: boolean, mode: string) {
  let calls = counters(), id = 0
  const addon = instrumentTextAddon(native, {
    shapeTextGlyphs(...args) { calls.shapes++; return native.shapeTextGlyphs!(...args) },
    prepareGlyphWords: native.prepareGlyphWords && ((...args) => {
      calls.batches++
      calls.words += args[1].length
      return native.prepareGlyphWords!(...args)
    }),
    measureTextWidth(...args) { calls.widths++; return native.measureTextWidth(...args) },
    rasterizeGlyphBatch(...args) { calls.raster++; return native.rasterizeGlyphBatch!(...args) },
  })
  const atlas = createNativeAtlas({
    maxTextureDimension2D: 2048, releaseTexture() {},
    textureRegions: { createTexture: () => ++id, writeTexture() { calls.uploads++ } },
  })!
  const { text, lineTextures: encoder } = createNativeText(addon, {
    maxTextureDimension2D: 2048, uploadTexture: () => ++id, releaseTexture() {}, atlas,
  })
  const target = new PackedGlyphBuffer()
  const project = (value: string) => {
    if (rich) {
      const props = { font, runs: [{ text: value }], lineHeight: 19 }
      const cache = text.prepareParagraph(undefined, props, 0)
      cache.wrap(500, props)
      const line = cache.wrapped!.lines[0]
      return (color: "#134567" | "#aabbcc") => encoder.emitParagraph(target, line,
        line.fragments.map(fragment => ({ ...fragment, fragment, color, underline: 0 })), 0, 2, 0)
    }
    const cache = text.prepareText(undefined, { font, text: value }, 0)
    cache.wrap(500, 19, 1)
    return (color: "#134567" | "#aabbcc") => encoder.emitText(target, cache.wrapped!, font, color, 19, 19, 2, 0)
  }
  const draw = (rows: ReturnType<typeof project>[], tint: "#134567" | "#aabbcc") => {
    for (const emit of rows) {
      emit(tint)
      calls.glyphs += target.count
      target.releaseAll()
    }
    encoder.flush()
  }
  try {
    let start = performance.now()
    const rows = labels.map(project)
    let ready = performance.now()
    draw(rows, "#134567")
    if (mode === "repaint" || mode === "evict") {
      if (mode === "evict") encoder.shrink(2)
      calls = counters()
      start = ready = performance.now()
      draw(rows, "#aabbcc")
    }
    const end = performance.now()
    return {
      us: Math.round((end - start) * 1000),
      layoutUs: Math.round((ready - start) * 1000),
      drawUs: Math.round((end - ready) * 1000),
      ...calls,
    }
  } finally {
    encoder.dispose()
    text.clearCache()
  }
}

for (const rich of [false, true]) {
  for (const mode of ["cold", "unique", "recombine", "repaint", "evict"]) {
    const labels = mode === "cold" ? ["Hello world"] : mode === "unique" ? unique : permutations
    const samples = Array.from({ length: mode === "cold" ? 35 : 9 }, () => trial(labels, rich, mode))
    // Stage medians need not add up to the median end-to-end time.
    const median = (key: "us" | "layoutUs" | "drawUs") => samples.sort((a, b) => a[key] - b[key])[samples.length >> 1]
    const total = median("us")
    console.log(JSON.stringify({
      host: rich ? "Paragraph" : "Text", mode, ...total,
      layoutUs: median("layoutUs").layoutUs, drawUs: median("drawUs").drawUs,
    }))
  }
}
