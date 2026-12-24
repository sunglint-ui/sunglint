// bun packages/perf/bench/text-runs.ts [checkout]
import { PackedGlyphBuffer } from "@sunglint/ui/host"
import { strict as assert } from "node:assert"
import { resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { instrumentTextAddon } from "../../native/test/text-addon"
import { loadWindowAddon } from "../../native/src/gpu/addon"
import { createNativeAtlas } from "../../native/src/gpu/texture-atlas"
import { median } from "../src/stats"

const source = resolve(process.argv[2] ?? ".", "packages/native/src/text/text.ts")
const { createNativeText }: typeof import("../../native/src/text/text") = await import(pathToFileURL(source).href)
const native = loadWindowAddon("macos")
const font = "11px system-ui"
let bounds = 0, advances = 0, shapes = 0, rasters = 0, next = 0
const addon = instrumentTextAddon(native, {
  measureText(...args) { bounds++; return native.measureText(...args) },
  measureTextWidth(...args) { advances++; return native.measureTextWidth(...args) },
  shapeTextGlyphs(...args) { shapes++; return native.shapeTextGlyphs!(...args) },
  rasterizeGlyph(...args) { rasters++; return native.rasterizeGlyph!(...args) },
  rasterizeGlyphBatch: native.rasterizeGlyphBatch && ((...args) => {
    rasters += args[0].length
    return native.rasterizeGlyphBatch!(...args)
  }),
})
const atlas = createNativeAtlas({
  maxTextureDimension2D: 2048, releaseTexture() {},
  textureRegions: { createTexture: () => ++next, writeTexture() {} },
})!
const { text, lineTextures } = createNativeText(addon, {
  maxTextureDimension2D: 2048, uploadTexture: () => ++next, releaseTexture() {}, atlas,
})

const commands = new PackedGlyphBuffer()
const labels = Array.from({ length: 600 * 16 }, (_, i) => ({ text: ((i * 7919) % 100000 / 100).toFixed(2), font }))
function frame(offset: number, revision: number, measure: boolean) {
  let count = 0
  for (let index = 0; index < 600; index++) {
    const props = labels[offset + index]
    const cache = text.prepareText(undefined, props, revision)
    cache.wrap(100, 14, 1)
    if (measure) count += Number(text.measureText(font, props.text) === cache.idealWidth)
    lineTextures.emitText(commands, cache.wrapped!, font, "#123456", 14, 14, 2, revision)
    count += Number(commands.count === props.text.length)
    commands.releaseAll()
  }
  lineTextures.flush()
  assert.equal(count, measure ? 1200 : 600)
}

try {
  for (const kind of ["cold", "warm", "warm+width"]) {
    const times: number[] = []
    for (let i = 0; i < 71; i++) {
      if (kind === "cold") text.clearCache()
      bounds = advances = shapes = rasters = 0
      const start = performance.now()
      frame((i % 16) * 600, kind === "cold" ? i : 70, kind === "warm+width")
      const elapsed = performance.now() - start
      if (i >= 20) {
        if (kind !== "cold") assert.equal(bounds + advances + shapes + rasters, 0)
        times.push(elapsed * 1000)
      }
    }
    console.log(JSON.stringify({ name: kind, medianUs: median(times), bounds, advances, shapes, rasters }))
  }
} finally {
  lineTextures.dispose()
  text.clearCache()
}
