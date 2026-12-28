import { expect, test } from "bun:test"
import { ClusterLayout, ClusterRenderer, PackedGlyphBuffer, quadRecordWords, type GlyphMetrics } from "../src/host"
import { rawColor } from "../src"
import { random } from "./harness"

const metrics = (font: string, text: string): GlyphMetrics => {
  const width = text.length * Number.parseInt(font) * 0.6
  return { width, actualBoundingBoxLeft: 0, actualBoundingBoxRight: width, actualBoundingBoxAscent: 9, actualBoundingBoxDescent: 3 }
}

/** The texture coordinates of a glyph name what it shows, and `released` holds those that the renderer gave back. */
function renderer(released = new Set<number>()) {
  return new ClusterRenderer({
    maxTextureDimension2D: 4096,
    layout: new ClusterLayout(metrics),
    upload(cell) {
      let hash = 7
      for (const char of `${cell.font}|${cell.text}|${cell.rtl}|${cell.scale}`) hash = (Math.imul(hash, 31) + char.charCodeAt(0)) >>> 0
      const name = hash % 65521
      released.delete(name)
      return { id: 1, uv: [name, 0, 1, 1], release() { released.add(name) } }
    },
  })
}

const texts = ["ab", "a", "ab cd", "x y z", "12.5%", "مرحبا", "é", "fi", " ", "ab ", "1:a", "|", "a line that is longer than the cache accepts, so it is always drawn"]
const fonts = ["10px a", "10px a", "20px a"], colors = [rawColor("#ff0000ff"), rawColor("#00ff00ff")]

function randomLine(next: () => number) {
  const pick = <T>(from: readonly T[]) => from[Math.floor(next() * from.length)]
  const scale = pick([1, 1.1, 1.25, 1.5, 2, 3]), x = pick([0, 3, 5.3]), y = pick([0, 20])
  const fragments = Array.from({ length: pick([1, 1, 2, 2, 3, 4]) }, () => ({
    text: pick(texts), font: pick(fonts), x: pick([0, 0, 12]), color: pick(colors), direction: pick(["ltr", "ltr", "rtl"] as const), underline: 0,
  }))
  const plain = next() < 0.3
  return {
    scale,
    emit(to: ClusterRenderer, target: PackedGlyphBuffer, revision = 0) {
      target.releaseAll()
      const { text, font, color } = fragments[0]
      if (plain) to.emitTextLine(target, text, font, color, x, y, 20, scale, revision)
      else to.emitParagraph(target, { y, baseline: 14, height: 20, width: 0, left: 0, right: 0, direction: "ltr", fragments: [] }, fragments, x, scale, revision)
      return Array.from(target.words.slice(0, target.count * quadRecordWords.instances))
    },
  }
}

test("a line from the cache has the quads that a new renderer draws", () => {
  const next = random(1), kept = renderer(), target = new PackedGlyphBuffer(), expected = new PackedGlyphBuffer()
  for (let i = 0; i < 4000; i++) {
    const line = randomLine(next), revision = Math.floor(i / 1000)
    expect(line.emit(kept, target, revision), `line ${i}`).toEqual(line.emit(renderer(), expected, revision))
    expect([target.minX, target.minY, target.maxX, target.maxY]).toEqual([expected.minX, expected.minY, expected.maxX, expected.maxY])
  }
})

test("a line starts on a device pixel, divided by the scale and not multiplied by its reciprocal", () => {
  const next = random(2), kept = renderer(), target = new PackedGlyphBuffer()
  for (let i = 0; i < 2000; i++) {
    const { scale, emit } = randomLine(next)
    if (!emit(kept, target).length) continue
    // The quads are f32 and hide the difference. The bounds, which decide the damage, are not.
    for (const value of [target.minX, target.minY]) expect(value).toBe(Math.round(value * scale) / scale)
  }
})

test("no line uses a glyph after the renderer has released it", () => {
  const next = random(3), released = new Set<number>(), kept = renderer(released), target = new PackedGlyphBuffer()
  const lines = Array.from({ length: 12 }, () => randomLine(next))
  let releases = 0
  for (let i = 0; i < 1500; i++) {
    lines[Math.floor(next() * lines.length)].emit(kept, target)
    const uvs = new Float32Array(target.words.buffer)
    for (let g = 0; g < target.count; g++) expect(released.has(uvs[g * quadRecordWords.instances + 4])).toBe(false)
    if (next() < 0.1) {
      target.releaseAll()
      kept.prune(4)
      releases += released.size
    }
  }
  expect(releases).toBeGreaterThan(0)
})

test("the text of a line cannot pass for another line's key", () => {
  const kept = renderer(), target = new PackedGlyphBuffer(), red = "#ff0000ff"
  const line = { y: 0, baseline: 14, height: 20, width: 0, left: 0, right: 0, direction: "ltr" as const, fragments: [] }
  const fragment = (text: string, x = 0) => ({ text, x, font: "10px a", color: rawColor(red), direction: "ltr" as const, underline: 0 })
  const emit = (...fragments: ReturnType<typeof fragment>[]) => {
    target.releaseAll()
    kept.emitParagraph(target, line, fragments, 0, 1, 0)
    return Array.from(target.words.slice(0, target.count * quadRecordWords.instances))
  }
  const two = [fragment("ab"), fragment("c", 12)], one = fragment(`ab|12ltr${red}|1:c`)
  const drawn = [emit(...two), emit(...two), emit(one), emit(one)]
  expect(emit(...two)).toEqual(drawn[0])
  expect(emit(one)).toEqual(drawn[2])
  expect(drawn[2]).not.toEqual(drawn[0])
})
