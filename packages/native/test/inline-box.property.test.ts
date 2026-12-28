import { afterAll, describe, expect, test } from "bun:test"
import type { InlineBox, TextRun } from "@sunglint/ui"
import { placedBoxes, prepareParagraph } from "../../ui/src/text/inline-box"
import { loadWindowAddon, nativePlatform } from "../src/gpu/addon"
import { createNativeText } from "../src/text/text"

const host = createNativeText(loadWindowAddon(nativePlatform()!), { maxTextureDimension2D: 4096, uploadTexture: () => 1, releaseTexture() {} })
const text = host.text
afterAll(() => host.lineTextures.dispose())

function random(seed: number) {
  return () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff
    return seed / 0x7fffffff
  }
}

function box(width: number, ascent: number, descent: number): InlineBox {
  return { measure: () => ({ width, ascent, descent }), draw() {} }
}

const words = ["one", "a", "sentence", "with", "text", "around", "it", ".", "公式在句子裡", "שלום", "(x)"]

function randomRuns(next: () => number): TextRun[] {
  return Array.from({ length: 1 + Math.floor(next() * 7) }, (_, i) => next() < 0.4
    ? { text: `\\frac{${i}}{2}`, box: box(5 + next() * 90, 6 + next() * 30, 2 + next() * 25) }
    : { text: Array.from({ length: 1 + Math.floor(next() * 9) }, () => words[Math.floor(next() * words.length)]).join(" ") + (next() < 0.7 ? " " : "") })
}

describe("the system text engine", () => {
  test("a drawing stands inside its line at every width, once, without touching the lines around it", () => {
    const next = random(5)
    for (let run = 0; run < 400; run++) {
      const runs = randomRuns(next), props = { runs, whiteSpace: "pre-wrap" as const }
      let cache: ReturnType<typeof prepareParagraph> | undefined
      for (let step = 0; step < 4; step++) {
        cache = prepareParagraph(text, cache, props, 1)
        const width = 100 + Math.floor(next() * 400)
        cache.wrap(width, props)
        const { lines, height } = cache.wrapped!, placed = placedBoxes(cache)
        expect(placed.map(({ run }) => run).sort((a, b) => a - b)).toEqual(runs.flatMap((run, i) => run.box ? [i] : []))
        let bottom = 0
        for (const line of lines) {
          expect(line.y).toBeCloseTo(bottom, 6)
          bottom = line.y + line.height
        }
        expect(height).toBeCloseTo(bottom, 6)
        for (const { run, line, x } of placed) {
          const size = runs[run].box!.measure({} as never)
          // One line holds all of the space reserved for it.
          expect(lines.filter(line => line.fragments.some(fragment => fragment.source?.run === run && fragment.text.includes("\u00a0")))).toHaveLength(1)
          expect(x).toBeGreaterThanOrEqual(0)
          expect(x + size.width).toBeLessThanOrEqual(line.width + 1e-6)
          const reserved = line.fragments.find(fragment => fragment.source?.run === run && fragment.text.includes("\u00a0"))!
          expect(reserved.advance - size.width).toBeLessThan(3)
          expect(line.baseline).toBeGreaterThanOrEqual(size.ascent)
          expect(line.height - line.baseline).toBeGreaterThanOrEqual(size.descent)
        }
      }
    }
  })
})
