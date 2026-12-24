import { expect, test } from "bun:test"
import { DecimalRuns } from "@sunglint/ui/host"
import { loadWindowAddon, nativePlatform, type NativeTextFont } from "../src/gpu/addon"
import { parseNativeFont } from "../src/text/font"
import { createNativeText } from "../src/text/text"

const addon = loadWindowAddon(nativePlatform()!)
const font = "14px system-ui, sans-serif"
const presenter = { maxTextureDimension2D: 4096, uploadTexture: () => 1, releaseTexture() {} }
const native = test.skipIf(!addon.measureTextWidths)

native("native paragraph core shapes complete tokens once without joining adjacent lines or mutating frozen snapshots", () => {
  const { text, lineTextures } = createNativeText(addon, presenter)
  try {
    const face = addon.createTextFont({ ...parseNativeFont(font)!, locale: "" })
    for (const size of [2, 15, 16, 17, 255, 256, 257, 1024, 2048]) {
      text.clearCache()
      const words = Array.from({ length: size }, (_, i) => "flight" + (i + 11000))
      const input = {
        font,
        whiteSpace: "pre-wrap" as const,
        runs: [{ text: words.map((w, i) => w + ["\r\n", "\n", "\f"][i % 3]).join("") }],
      }
      const exact = addon.measureTextWidths!(face, words, false, true)
      const cache = text.prepareParagraph(undefined, input, 0)
      expect(cache.idealWidth).toBe(Math.max(...exact))
      cache.wrap(500, input)
      const lines = cache.wrapped!.lines
      expect(lines.map(line => line.fragments[0].text)).toEqual(words)
      expect(lines.map(line => line.width)).toEqual([...exact])
      const saved = structuredClone(lines)
      cache.wrap(17, { ...input, maxLines: 3, overflow: "ellipsis" })
      expect(cache.wrapped!.lines).toHaveLength(3)
      expect(lines).toEqual(saved)
    }
  } finally { text.clearCache(); lineTextures.dispose() }
})

test.skipIf(!addon.shapeTextGlyphs || !addon.measureTextWidths)("projected decimal token widths equal scalar CoreText exactly, including fractional-size fallbacks", () => {
  const proof = new DecimalRuns<NativeTextFont>({
    fontFor: () => { throw Error("a token already has a resolved font") },
    measure: (f, s) => addon.measureText(f, s, false, true),
    advance: (f, s) => addon.measureTextWidth(f, s, false, true),
    shape: (f, s) => addon.shapeTextGlyphs!(f, s, false),
  })
  let seed = 7501
  const pick = (n: number) => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) >>> 8) % n
  const words = Array.from({ length: 512 }, () => {
    const s = Array.from({ length: 3 + pick(21) }, () => pick(10)).join("")
    return pick(2) ? s : s.slice(0, -2) + "." + s.slice(-2)
  })
  let used = 0
  for (const size of [11, 13.33, 14, 14.625, 21.3333, 23.3]) for (const name of ["system-ui", "serif", "Arial", "Courier"]) {
    const f = addon.createTextFont({ ...parseNativeFont(size + "px " + name)!, locale: "de-AT" })
    const project = proof.projector(f, new Set(words))
    for (const word of words) {
      const projected = project?.(word)
      if (projected === undefined) continue
      used++
      expect(projected).toBe(addon.measureTextWidth(f, word, false, true))
    }
  }
  expect(used).toBeGreaterThan(0)
})
