// bun packages/perf/bench/text-measurement.ts [checkout]
// Set SUNGLINT_NATIVE_DIR to the native build for that checkout.
import { strict as assert } from "node:assert"
import { resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { instrumentTextAddon } from "../../native/test/text-addon"
import { loadWindowAddon, nativePlatform } from "../../native/src/gpu/addon"
import { median } from "../src/stats"

const source = resolve(process.argv[2] ?? ".", "packages/native/src/text/text.ts")
const { createNativeText }: typeof import("../../native/src/text/text") = await import(pathToFileURL(source).href)
const native = loadWindowAddon(nativePlatform()!)
const reset = () => ({ advances: 0, bounds: 0, advanceInputs: 0, boundInputs: 0, shapes: 0, corePrepares: 0, coreWraps: 0 })
let calls = reset()
const addon = instrumentTextAddon(native, {
  shapeTextGlyphs: native.shapeTextGlyphs && ((...args) => {
    calls.shapes++
    return native.shapeTextGlyphs!(...args)
  }),
  measureTextWidth(...args) {
    calls.advances++
    calls.advanceInputs++
    return native.measureTextWidth(...args)
  },
  measureText(...args) {
    calls.bounds++
    calls.boundInputs++
    return native.measureText(...args)
  },
  measureTextWidths: native.measureTextWidths && ((...args) => {
    calls.advances++
    calls.advanceInputs += args[1].length
    return native.measureTextWidths!(...args)
  }),
  measureTextMetrics: native.measureTextMetrics && ((...args) => {
    calls.bounds++
    calls.boundInputs += args[1].length
    return native.measureTextMetrics!(...args)
  }),
  prepareNativeText(...args) { calls.corePrepares++; return native.prepareNativeText(...args) },
  wrapNativeText(...args) { calls.coreWraps++; return native.wrapNativeText(...args) },
  wrapNativeTextInto: native.wrapNativeTextInto && ((...args) => {
    calls.coreWraps++
    return native.wrapNativeTextInto!(...args)
  }),
  prepareNativeParagraph(...args) { calls.corePrepares++; return native.prepareNativeParagraph(...args) },
  wrapNativeParagraph(...args) { calls.coreWraps++; return native.wrapNativeParagraph(...args) },
})
const { text, lineTextures } = createNativeText(addon, {
  maxTextureDimension2D: 4096, uploadTexture: () => 1, releaseTexture() {},
})
const font = "14px system-ui, sans-serif"
const count = 1024
const rounds = 16
const props = (value: string) => ({ font, whiteSpace: "pre-wrap", lineHeight: 20, runs: [{ text: value }] } as const)

function sample(name: string, run: (i: number) => number, repetitions = 1) {
  const elapsed: number[] = [], cpu: number[] = []
  let checksum = 0
  for (let i = 0; i < rounds; i++) {
    calls = reset()
    const usage = process.cpuUsage()
    const start = performance.now()
    for (let j = 0; j < repetitions; j++) checksum += run(i)
    const us = 1000 * (performance.now() - start)
    const { user, system } = process.cpuUsage(usage)
    if (i >= 5) {
      elapsed.push(us / repetitions)
      cpu.push((user + system) / repetitions)
    }
  }
  assert(Number.isFinite(checksum) && checksum > 0)
  console.log(JSON.stringify({ name, medianUs: median(elapsed), cpuUs: median(cpu), checksum, repetitions, lastRound: calls }))
}

try {
  const sections = Array.from({ length: count }, (_, i) => (i % 2 ? "אבגד " : "hello ") + "word ".repeat(5))
  const article = (base: number) => props(sections.map((s, i) => s + (base + i) + "\n").join(""))
  const original = article(0)
  const fresh = Array.from({ length: 2 * rounds }, (_, i) => article(10000 + i * count))
  sample("warm-natural", () => text.prepareParagraph(undefined, original, 0).idealWidth)
  sample("fresh-natural", i => text.prepareParagraph(undefined, fresh[i], 0).idealWidth)
  for (const width of [300, 80]) {
    sample("repeat-" + width, () => {
      const cache = text.prepareParagraph(undefined, original, 0)
      const natural = cache.idealWidth
      cache.wrap(width, original)
      assert(cache.wrapped!.lines.length >= count)
      return natural + cache.wrapped!.height + cache.wrapped!.lines.length
    })
  }
  sample("fresh-layout", i => {
    const input = fresh[rounds + i]
    const cache = text.prepareParagraph(undefined, input, 0)
    const natural = cache.idealWidth
    cache.wrap(300, input)
    assert.equal(cache.wrapped!.lines.length, count)
    return natural + cache.wrapped!.height
  })
  const clipped = { ...original, maxLines: 1 }
  sample("first-row", () => {
    const cache = text.prepareParagraph(undefined, clipped, 0)
    const width = cache.widthAtMost!(50)
    cache.wrap(300, clipped)
    assert.equal(cache.wrapped!.lines.length, 1)
    return width + cache.wrapped!.height
  }, 128)

  for (const kind of ["labels", "sentence", "multi-run", "clipped", "hot"] as const) {
    const width = kind === "clipped" ? 60 : 300
    const inputs = Array.from({ length: rounds + 1 }, (_, r) => Array.from({ length: count }, (_, i) => {
      const suffix = String(100000 + r * count + i)
      const label = kind === "hot" ? "item" + (10000 + (i + r) % count) :
        kind === "labels" ? "Item" + suffix : "Hello world " + suffix
      return { font, lineHeight: 20, maxLines: kind === "clipped" ? 1 : undefined,
        runs: kind === "multi-run" ? [{ text: "Number " }, { text: suffix }] : [{ text: label }] }
    }))
    let previous = inputs[0].map(input => {
      const cache = text.prepareParagraph(undefined, input, 0)
      void cache.idealWidth
      cache.wrap(width, input)
      return cache
    })
    sample("edit-" + kind, r => {
      const changes = previous.map((cache, i) => [cache, inputs[r + 1][i]] as const)
      const finish = text.prefetchParagraphs?.(changes)
      let sum = 0
      try {
        previous = changes.map(([old, input]) => {
          const cache = text.prepareParagraph(old, input, 0)
          sum += cache.idealWidth
          cache.wrap(width, input)
          sum += cache.wrapped!.height + cache.wrapped!.lines[0].width
          return cache
        })
      } finally { finish?.() }
      return sum
    })
  }

  // All inputs below use a fresh sequence of strings. Some rows are also
  // single Pretext tokens, others require context across word boundaries.
  for (const kind of ["words", "words-width", "words-large", "prose", "digits", "fractional", "cold", "short"] as const) {
    const docs = Array.from({ length: rounds }, (_, r) => {
      const length = kind === "short" ? 12 : kind === "words-large" ? 2 * count : count
      const rows = Array.from({ length }, (_, i) => {
        const n = 100000 + 50 * count + r * length + i
        if (kind === "words") return "flight" + n
        if (kind === "words-width") return "Wflight" + n
        if (kind === "words-large") return "office" + n
        if (kind === "prose") return "AV office source" + n
        return kind === "digits" ? String(n + 50000) : "AV office " + (n + 100000)
      })
      return { ...props(rows.join("\n") + "\n"), font: kind === "fractional" ? "13.33px system-ui" : font }
    })
    sample("first-" + kind, i => {
      if (kind === "cold" || kind === "short") text.clearCache()
      const input = docs[i]
      const cache = text.prepareParagraph(undefined, input, 0)
      const natural = cache.idealWidth
      if (kind === "words-width") return natural
      cache.wrap(340, input)
      return natural + cache.wrapped!.height + cache.wrapped!.lines.length
    })
  }
} finally {
  lineTextures.dispose()
  text.clearCache()
}
