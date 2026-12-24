import { instrumentTextAddon } from "./text-addon"
import { expect, test } from "bun:test"
import type { GlyphMetrics, ParagraphCache } from "@sunglint/ui/host"
import { loadWindowAddon, nativePlatform } from "../src/gpu/addon"
import { parseNativeFont } from "../src/text/font"
import { createNativeText } from "../src/text/text"

const addon = loadWindowAddon(nativePlatform()!)
const font = "14px system-ui, sans-serif"
const presenter = { maxTextureDimension2D: 4096, uploadTexture: () => 1, releaseTexture() {} }
const face = (name = font, locale = "") => addon.createTextFont({ ...parseNativeFont(name)!, locale })
const fields = (m: GlyphMetrics) => [m.width, m.actualBoundingBoxLeft, m.actualBoundingBoxRight,
  m.actualBoundingBoxAscent, m.actualBoundingBoxDescent, m.fontBoundingBoxAscent!, m.fontBoundingBoxDescent!]

function random(seed: number) {
  return (n: number) => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) >>> 8) % n
}

const native = test.skipIf(!addon.measureTextMetrics || !addon.measureTextWidths)

test.skipIf(!addon.measureTextMetrics)("independent ink and font metrics commute with permutation across the native dispatch threshold", () => {
  const pick = random(90231)
  const corpus = ["", " ", "a\u0000b", "\ud800", "A\r\nB", "אב", "AV", "👨‍👩‍👧", "e\u0301", "fi", "中", "،", "\u2028", "\u2068", "سلام", "9:40"]
  const texts = [...corpus, ...Array.from({ length: 240 }, () =>
    Array.from({ length: pick(6) }, () => corpus[pick(corpus.length)]).join(""))]
  for (const name of [font, "italic 15px serif", "13px monospace"]) {
    const f = face(name, "de-AT")
    for (const rtl of [true, false]) for (const kern of [true, false]) {
      const expected = texts.map(t => fields(addon.measureText(f, t, rtl, kern)))
      for (const size of [0, 1, 15, 16, 17, 256]) {
        const batch = addon.measureTextMetrics!(f, texts.slice(0, size).reverse(), rtl, kern)
        expect([...batch]).toEqual(expected.slice(0, size).reverse().flat())
      }
    }
  }
})

native("changing language without a cache reset matches the current fallback face on a cold native engine", () => {
  let locale = ""
  const host = createNativeText(addon, presenter, () => locale)
  const input = {
    font: "14px Courier",
    whiteSpace: "pre-wrap" as const,
    lineHeight: 17,
    runs: [{ text: "新\n中\n新\n語\nب 1\n漢字" }],
  }
  let previous: ParagraphCache | undefined
  try {
    for (locale of ["", "de-AT", "ja", "fr-FR", "ar-SA", "tr-TR", "ja", ""]) {
      const cold = createNativeText(addon, presenter, () => locale)
      try {
        const next = host.text.prepareParagraph(previous, input, 0)
        const reference = cold.text.prepareParagraph(undefined, input, 0)
        expect(next.idealWidth).toBe(reference.idealWidth)
        for (const width of [100, 13]) {
          next.wrap(width, input)
          reference.wrap(width, input)
          expect(next.wrapped).toEqual(reference.wrapped)
        }
        previous = next
      } finally { cold.lineTextures.dispose() }
    }
  } finally { host.text.clearCache(); host.lineTextures.dispose() }
})

native("native paragraph widthAtMost stops lazily and matches cold full layout across 1,024 mixed rows", () => {
  const host = createNativeText(addon, presenter)
  try {
    host.text.clearCache()
    const props = {
      font,
      whiteSpace: "pre-wrap" as const,
      runs: [{
        text: Array.from({ length: 1024 }, (_, i) => (i % 2 ? "אבגד " : "hello ") + "word ".repeat(5) + (i + 20000) + "\n").join(""),
      }],
    }
    const cache = host.text.prepareParagraph(undefined, props, 0)
    const width = cache.idealWidth
    expect(width).toBeGreaterThan(100)
    expect(cache.widthAtMost!(1)).toBe(1)
    expect(cache.widthAtMost!(width + 50)).toBe(width)
    cache.wrap(480, props)
    expect(cache.wrapped!.lines).toHaveLength(1024)

    // Repeat with warm cache returns identical geometry.
    const again = host.text.prepareParagraph(undefined, props, 0)
    expect(again.idealWidth).toBe(width)
    again.wrap(480, props)
    expect(again.wrapped).toEqual(cache.wrapped)
  } finally { host.text.clearCache(); host.lineTextures.dispose() }
})

native("edited native paragraph snapshots remain frozen and agree with cold preparations across mixed scripts and budgets", () => {
  const host = createNativeText(addon, presenter)
  const oracle = createNativeText(addon, presenter)
  const pick = random(51031)
  const atoms = ["aW ", "אב 1", "hello", "AV T", "😀", "a\u0301", "مرحبا", "中", "\u2066x\u2069", "a\tb", "0", "·", "ß", "a\u00adb", ""]
  const rows = Array.from({ length: 24 }, (_, i) => ({ text: atoms[i % atoms.length] + "\n", font: i % 3 ? font : "15px serif" }))
  let previous: ParagraphCache | undefined
  try {
    for (let i = 1; i <= 128; i++) {
      const j = pick(rows.length)
      rows[j] = { ...rows[j], text: atoms[pick(atoms.length)] + atoms[pick(atoms.length)] + ["\r", "\n", "\r\n", "\f"][pick(4)] }
      const props: Parameters<typeof host.text.prepareParagraph>[1] = {
        runs: rows.slice(),
        font,
        whiteSpace: "pre-wrap",
        overflow: pick(2) ? "clip" : "ellipsis",
        direction: pick(2) ? "auto" : "rtl",
        maxLines: [1, 2, 5, 12, Infinity][pick(5)],
        textTransform: pick(4) ? "none" : "uppercase",
      }
      const oldSnapshot = previous?.wrapped ? structuredClone(previous.wrapped) : undefined
      const next = host.text.prepareParagraph(previous, props, 0)
      const cold = oracle.text.prepareParagraph(undefined, props, i)
      if (i % 2) expect(next.idealWidth).toBe(cold.widthAtMost!(Number.MAX_VALUE))
      const width = [1, 23, 66, 300][pick(4)]
      next.wrap(width, props)
      cold.wrap(width, props)
      expect(next.wrapped).toEqual(cold.wrapped)
      if (oldSnapshot) expect(previous!.wrapped).toEqual(oldSnapshot)
      previous = next
    }
  } finally {
    host.text.clearCache()
    oracle.text.clearCache()
    host.lineTextures.dispose()
    oracle.lineTextures.dispose()
  }
})

native("native clearTextCaches and shrinkTextCaches synchronize Rust FontLines and UnifiedTextCache with JS clearCache", () => {
  expect(typeof addon.clearTextCaches).toBe("function")
  expect(typeof addon.shrinkTextCaches).toBe("function")
  const host = createNativeText(addon, presenter)
  try {
    host.text.clearCache()
    const gen0 = host.text.cacheGeneration
    const f = face()
    const batch = Array.from({ length: 600 }, (_, i) => `cache-gov-line-${i}`)
    const widths = addon.measureTextWidths!(f, batch, false, true)
    expect(widths.length).toBe(600)

    // Level 1 (soft) shrinks the 1024-entry FontLines budget to 512.
    expect(addon.shrinkTextCaches!(1)).toBeGreaterThanOrEqual(88)
    // Level 2 (aggressive) shrinks to 256.
    expect(addon.shrinkTextCaches!(2)).toBeGreaterThanOrEqual(256)
    // JS clearCache() increments generation and atomically empties remaining Rust caches.
    host.text.clearCache()
    expect(host.text.cacheGeneration).toBe(gen0 + 1)
    expect(addon.clearTextCaches!()).toBe(0)
  } finally {
    host.text.clearCache()
    host.lineTextures.dispose()
  }
})

native("capped paragraph queries share only proven bounds across wrappers and query orders", () => {
  const pick = random(0xc0ffee)
  const reference = createNativeText(addon, presenter)
  let probes = 0
  const measured = instrumentTextAddon(addon, {
    paragraphWidthAtMost(handle, limit) {
      probes++
      return addon.paragraphWidthAtMost(handle, limit)
    },
  })
  const host = createNativeText(measured, presenter)
  try {
    for (const text of ["", "a", "first\na much wider second line", "אב גד\n新\t世界", "👨‍👩‍👧\n12345678"]) {
      const props = { runs: [{ text }], font, whiteSpace: "pre-wrap" as const }
      const width = reference.text.prepareParagraph(undefined, props, 0).idealWidth
      for (let rev = 0; rev < 8; rev++) {
        const wrappers = [0, 1].map(() => host.text.prepareParagraph(undefined, props, rev))
        let lower = 0
        // Preparing an empty paragraph already reports its exact width, so it never needs a probe.
        let exact = text === ""
        let expected = probes
        const caps = [width / 2, width / 4, width / 2, ...Array.from({ length: 12 }, () => width * pick(6) / 4),
          width, width + 1, Infinity, 1]
        for (const cap of caps) {
          if (!exact && cap > lower) {
            expected++
            if (cap > width) exact = true
            else lower = cap
          }
          expect(wrappers[pick(2)].widthAtMost!(cap)).toBe(Math.min(width, cap))
          expect(probes).toBe(expected)
        }
        expect(wrappers[0].idealWidth).toBe(width)
        expect(probes).toBe(expected)
      }
    }
  } finally {
    for (const h of [host, reference]) { h.text.clearCache(); h.lineTextures.dispose() }
  }
})
