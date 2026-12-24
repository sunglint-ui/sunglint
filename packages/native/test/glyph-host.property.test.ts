import { describe, expect, test } from "bun:test"
import { loadWindowAddon, nativePlatform, type NativeTextFont } from "../src/gpu/addon"

// Holds for every host that hands out single glyphs, whatever fonts are installed.
const addon = loadWindowAddon(nativePlatform()!)
const texts = ["Hamburgefonstiv 0123", "AVATAR To, fi ffl", "e\u0301gÅ|_", "中文，「字」", "שלום 12 abc", "سلام لا", "ไทย हिन्दी", "😀👩🏽‍💻❤️1️⃣", "a😀中"]
const styles = [
  ["normal", 400], ["normal", 700], ["italic", 400], ["italic", 800],
] as const

function face(size: number, families = ["sans-serif"], [style, weight]: readonly ["normal" | "italic", number] = styles[0], smallCaps = false) {
  return addon.createTextFont({ families, size, style, weight, stretch: 5, smallCaps, locale: "en" })
}

/** The painted pixels of every glyph around the line's origin, in device pixels with y pointing down. */
function painted(font: NativeTextFont, text: string, rtl: boolean, scale: number) {
  const cells = []
  for (const run of addon.shapeTextGlyphs(font, text, rtl)!) {
    for (let at = 0; at < run.glyphs.length; at += 4) {
      const [id, x, y] = run.glyphs.slice(at, at + 3)
      const bitmap = addon.rasterizeGlyph(font, run.face, id, scale, 0, 4096)
      if (!bitmap) continue
      let [left, right, top, bottom, alpha] = [Infinity, -Infinity, Infinity, -Infinity, 0]
      for (let row = 0; row < bitmap.height; row++) for (let column = 0; column < bitmap.width; column++) {
        const value = bitmap.pixels[(row * bitmap.width + column) * 4 + 3]
        alpha += value
        if (value < 8) continue
        left = Math.min(left, column); right = Math.max(right, column + 1)
        top = Math.min(top, row); bottom = Math.max(bottom, row + 1)
        // The edge stays clear, so linear sampling never cuts a glyph.
        expect(column > 0 && row > 0 && column < bitmap.width - 1 && row < bitmap.height - 1).toBe(true)
      }
      if (right > left) cells.push({
        left: bitmap.left + left + x * scale, right: bitmap.left + right + x * scale,
        top: bitmap.top + top - y * scale, bottom: bitmap.top + bottom - y * scale, alpha, colored: bitmap.colored,
      })
    }
  }
  return cells
}

describe.skipIf(!addon.shapeTextGlyphs || !addon.rasterizeGlyph)("glyph host", () => {
  test("the measured ink holds every painted pixel", () => {
    // Adwaita Sans is one variable font for every weight, where measuring and drawing could disagree.
    for (const families of [["sans-serif"], ["monospace"], ["serif"], ["Adwaita Sans"]]) for (const style of styles) {
      const font = face(24, families, style)
      for (const text of texts) for (const rtl of [false, true]) {
        const line = addon.measureText(font, text, rtl, true)
        for (const scale of [1, 2.5]) for (const cell of painted(font, text, rtl, scale)) {
          // Antialiasing covers whole pixels, and a resized bitmap blends one more.
          const slack = cell.colored ? 2.5 : 1.01
          expect(cell.left).toBeGreaterThanOrEqual(-line.actualBoundingBoxLeft * scale - slack)
          expect(cell.right).toBeLessThanOrEqual(line.actualBoundingBoxRight * scale + slack)
          expect(-cell.top).toBeLessThanOrEqual(line.actualBoundingBoxAscent * scale + slack)
          expect(cell.bottom).toBeLessThanOrEqual(line.actualBoundingBoxDescent * scale + slack)
        }
      }
    }
  })

  test("no installed font is chosen for a character it cannot draw", () => {
    for (const families of [["sans-serif"], ["monospace"], ["serif"]]) for (const style of styles) {
      const font = face(24, families, style)
      for (const text of [...texts, "❤", "✈☎→√∞", "Русский Ελληνικά"]) {
        const missing = addon.shapeTextGlyphs(font, text, false)!.filter(run =>
          run.glyphs.some((id, at) => at % 4 === 0 && id === 0))
        expect({ text, missing }).toEqual({ text, missing: [] })
      }
    }
  })

  test("a glyph grows with the font size, outline or bitmap", () => {
    for (const text of ["H", "中", "😀"]) {
      const heights = [48, 160, 400].map(size => {
        const [cell] = painted(face(size), text, false, 1)
        return (cell.bottom - cell.top) / size
      })
      for (const height of heights) expect(Math.abs(height / heights[2] - 1)).toBeLessThan(0.08)
    }
  })

  test("a phase moves the glyph by its part of a pixel", () => {
    // Core Graphics draws colour bitmaps at whole pixels.
    for (const text of process.platform === "darwin" ? ["l", "中"] : ["l", "中", "😀"]) {
      const font = face(20)
      const [run] = addon.shapeTextGlyphs(font, text, false)!
      const centers = [0, 0.25, 0.5, 0.75].map(phase => {
        const bitmap = addon.rasterizeGlyph(font, run.face, run.glyphs[0], 1, phase, 512)!
        let sum = 0, moment = 0
        for (let at = 0; at < bitmap.pixels.length; at += 4) {
          sum += bitmap.pixels[at + 3]
          moment += bitmap.pixels[at + 3] * (at / 4 % bitmap.width + 0.5)
        }
        return bitmap.left + moment / sum
      })
      for (let at = 1; at < 4; at++) expect(Math.abs(centers[at] - centers[0] - at / 4)).toBeLessThan(0.1)
    }
  })

  test("bold is heavier, italic leans and emoji have colours", () => {
    for (const families of [["sans-serif"], ["monospace"]]) {
      const ink = (style: typeof styles[number]) => painted(face(40, families, style), "l", false, 1)[0].alpha
      expect(ink(styles[1])).toBeGreaterThan(ink(styles[0]) * 1.15)
      const width = (style: typeof styles[number]) => {
        const [cell] = painted(face(80, families, style), "H", false, 1)
        return cell.right - cell.left
      }
      expect(width(styles[2])).toBeGreaterThan(width(styles[0]) * 1.08)
    }
    for (const text of ["😀", "❤️", "1️⃣", "👩🏽‍💻"]) {
      const cells = painted(face(20), text, false, 1)
      expect(cells.map(cell => cell.colored)).toEqual([true])
    }
    expect(painted(face(20), "❤︎1a", false, 1).some(cell => cell.colored)).toBe(false)
  })

  test("a line is as tall as the tallest font in it", () => {
    const font = face(20)
    const box = (text: string) => {
      const line = addon.measureText(font, text, false, true)
      return [line.fontBoundingBoxAscent!, line.fontBoundingBoxDescent!]
    }
    const [latin, chinese, both] = [box("a"), box("中"), box("a中")]
    // A fallback font can be taller on one side only, as Noto Sans CJK is next to Noto Sans.
    for (const side of [0, 1]) expect(chinese[side]).toBeGreaterThanOrEqual(latin[side])
    expect(chinese[0] + chinese[1]).toBeGreaterThan(latin[0] + latin[1])
    expect(both).toEqual([Math.max(latin[0], chinese[0]), Math.max(latin[1], chinese[1])])
  })

  test("a variable font takes every weight", () => {
    const width = (family: string, weight: number) =>
      addon.measureTextWidth(face(100, [family, "sans-serif"], ["normal", weight]), "Hamburg", false, true)
    const family = process.platform === "darwin" ? "system-ui" : "Adwaita Sans"
    if (width(family, 400) === width("No Such Family", 400)) return // Not installed.
    const widths = [400, 430, 450, 480, 500].map(weight => width(family, weight))
    for (let at = 1; at < widths.length; at++) expect(widths[at]).toBeGreaterThan(widths[at - 1])
  })

  test("small capitals come from the font", () => {
    const changed = ["system-ui", "Noto Sans"].filter(family => {
      const width = (smallCaps: boolean) => addon.measureTextWidth(face(20, [family], styles[0], smallCaps), "small", false, true)
      return width(true) !== width(false)
    })
    expect(changed.length).toBeGreaterThan(0)
  })

  test("carets run from edge to edge, and letters in one glyph share it", () => {
    // Noto Serif has ligatures.
    for (const families of [["sans-serif"], ["serif"], ["monospace"], ["Noto Serif"]]) {
      const font = face(20, families)
      for (const [text, rtl] of [["Hamburg ffl fi", false], ["中文，字", false], ["שלום", true], ["سلام لا", true]] as const) {
        const stops = [...addon.measureTextCarets!(font, text, rtl)]
        expect(stops).toHaveLength(text.length + 1)
        expect(stops[0]).toBe(0)
        expect(stops.at(-1)).toBe(addon.measureTextWidth(font, text, rtl, true))
        for (let at = 1; at < stops.length; at++) expect(stops[at]).toBeGreaterThan(stops[at - 1])
      }
      // A line starts at its own edge, even if its first word runs the other way.
      expect(addon.measureTextCarets!(font, "12 שלום", true)[0]).toBe(0)
      // A caret never lands inside a character.
      const stops = addon.measureTextCarets!(font, "a👩🏽‍💻b", false)
      for (const stop of stops.slice(1, -1)) expect([stops[1], stops.at(-2)]).toContain(stop)
    }
  })

  // Where each part of the text sits: the glyph origins of the units in it, from left to right.
  const origins = (font: NativeTextFont, text: string, rtl: boolean) =>
    addon.shapeTextGlyphs(font, text, rtl)!.flatMap(run => {
      const glyphs = []
      for (let at = 0; at < run.glyphs.length; at += 4) glyphs.push({ x: run.glyphs[at + 1], unit: run.glyphs[at + 3] })
      return glyphs
    }).sort((a, b) => a.x - b.x)

  test("spaces that end a right-to-left line lie left of the word", () => {
    for (const families of [["system-ui"], ["sans-serif"], ["serif"], ["monospace"]]) {
      const font = face(20, families)
      for (const word of ["abc", "123", "שלום", "مرحبا", "中文", "😀"]) for (const space of [" ", "  ", "\u00a0", "\u3000", " \u200f"]) {
        const text = word + space
        const width = addon.measureTextWidth(font, text, true, true)
        const wordWidth = addon.measureTextWidth(font, word, true, true)
        const spaceWidth = width - wordWidth
        expect(spaceWidth).toBeGreaterThan(0)
        // The line covers 0 to its width, spaces first, and the word looks as it does alone.
        const glyphs = origins(font, text, true)
        const inWord = glyphs.filter(glyph => glyph.unit < word.length)
        for (const glyph of glyphs.filter(glyph => glyph.unit >= word.length)) {
          expect(glyph.x).toBeGreaterThan(-0.01)
          expect(glyph.x).toBeLessThan(spaceWidth + 0.01)
        }
        const alone = origins(font, word, true)
        expect(inWord.map(glyph => glyph.unit)).toEqual(alone.map(glyph => glyph.unit))
        inWord.forEach((glyph, at) => expect(glyph.x).toBeCloseTo(alone[at].x + spaceWidth, 2))
        // The ink moves with the glyphs, and the caret between word and space stands between them.
        const [ink, aloneInk] = [text, word].map(line => addon.measureText(font, line, true, true))
        expect(ink.actualBoundingBoxLeft).toBeCloseTo(aloneInk.actualBoundingBoxLeft - spaceWidth, 2)
        expect(ink.actualBoundingBoxRight).toBeCloseTo(aloneInk.actualBoundingBoxRight + spaceWidth, 2)
        const stops = addon.measureTextCarets!(font, text, true)
        const aloneStops = addon.measureTextCarets!(font, word, true)
        for (let at = 0; at <= word.length; at++) expect(stops[at]).toBeCloseTo(aloneStops[at], 2)
        expect(stops[text.length]).toBe(width)
      }
    }
  })

  test("a right-to-left line placed word by word looks like the whole line", () => {
    const words = ["abc", "123", "שלום", "مرحبا", "عالم", "中文"]
    const isRtl = (word: string) => /[\u0590-\u06ff]/.test(word)
    let seed = 7
    const random = (count: number) => (seed = Math.imul(seed, 48271) >>> 0) % count
    for (const family of ["system-ui", "serif"]) {
      const font = face(20, [family])
      for (let round = 0; round < 200; round++) {
        // Left-to-right words next to each other form one group, so keep a right-to-left word between them.
        const line: string[] = []
        for (let count = 2 + random(5); count > 0; count--) {
          const choices = line.length && !isRtl(line.at(-1)!) ? words.filter(isRtl) : words
          line.push(choices[random(choices.length)])
        }
        const parts = line.map((word, at) => at < line.length - 1 || round % 2 ? `${word} ` : word)
        const text = parts.join("")
        const whole = origins(font, text, true)
        const placed = []
        let right = addon.measureTextWidth(font, text, true, true), start = 0
        for (const part of parts) {
          right -= addon.measureTextWidth(font, part, true, true)
          for (const glyph of origins(font, part, true)) placed.push({ x: right + glyph.x, unit: start + glyph.unit })
          start += part.length
        }
        expect(right).toBeCloseTo(0, 2)
        placed.sort((a, b) => a.x - b.x)
        expect({ text, units: placed.map(glyph => glyph.unit) }).toEqual({ text, units: whole.map(glyph => glyph.unit) })
        placed.forEach((glyph, at) => expect(glyph.x).toBeCloseTo(whole[at].x, 1))
      }
    }
  })

  test("turning kerning off leaves each letter its own advance", () => {
    const font = face(40)
    const alone = addon.measureTextWidth(font, "A", false, false) + addon.measureTextWidth(font, "V", false, false)
    expect(addon.measureTextWidth(font, "AV", false, false)).toBeCloseTo(alone, 6)
    expect(addon.measureTextWidth(font, "AV", false, true)).toBeLessThan(alone)
  })

  test("an oversized glyph is reported and not drawn", () => {
    const font = face(100)
    for (const text of ["H", "😀"]) {
      const [run] = addon.shapeTextGlyphs(font, text, false)!
      expect(addon.rasterizeGlyph(font, run.face, run.glyphs[0], 1, 0, 40)).toBeUndefined()
      expect(addon.rasterizeGlyph(font, run.face, run.glyphs[0], 1, 0, 400)).toBeTruthy()
      expect(addon.rasterizeGlyph(font, run.face, run.glyphs[0], 1000, 0, 400)).toBeUndefined()
    }
  })
})
