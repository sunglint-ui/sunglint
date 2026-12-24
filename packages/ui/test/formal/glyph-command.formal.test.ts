import { expect, test } from "bun:test"
import { PackedGlyphBuffer, type FragmentPaint } from "../../src/render/resources"
import type { ParagraphLine } from "../../src/text/layout"
import type { NativeTextFont } from "../../../native/src/gpu/addon"
import { GlyphAtlas } from "../../../native/src/gpu/glyph-atlas"
import { createNativeAtlas } from "../../../native/src/gpu/texture-atlas"
import { modelCheck } from "./model-checker"

type State = "cold" | "seen" | "cached"
type Event = "red" | "blue" | "invalid" | "clear" | "evict"
type Result = { state: State; copies: number; references: number; words: number[] }

class Probe extends PackedGlyphBuffer {
  copies = 0
  override appendCached(...args: Parameters<PackedGlyphBuffer["appendCached"]>): void {
    this.copies++
    super.appendCached(...args)
  }
}

const line: ParagraphLine = { y: 0, baseline: 8, height: 10, fragments: [], width: 8, left: 0, right: 8, direction: "ltr" }
const font = {} as NativeTextFont

function step(from: State, event: Event): Result {
  const buffer = new Probe()
  const textures = createNativeAtlas({
    maxTextureDimension2D: 64, releaseTexture() {},
    textureRegions: { createTexture: () => 1, writeTexture() {} },
  })!
  const atlas = new GlyphAtlas({
    shapeTextGlyphs: (_, text) => [{ face: 0, glyphs: Float64Array.from(
      [...text].flatMap((c, i) => [c.charCodeAt(0), i, 0, i]),
    ) }],
    rasterizeGlyph: (_, __, id) => id === 32 ? null :
      { width: 1, height: 1, left: 0, top: 0, colored: false, pixels: new Uint8Array(4) },
  }, () => font, textures, 32)
  function draw(color: FragmentPaint["color"]) {
    const f: FragmentPaint = { text: "a a", font: "f", x: 0, direction: "ltr", color, underline: 0 }
    expect(atlas.emitGlyphs(buffer, line, [f, { ...f, text: "b", x: 4, color: "#0f0" }], 0, 1, 0)).toBe(true)
  }
  try {
    for (let i = 0; i < (from === "cached" ? 2 : from === "seen" ? 1 : 0); i++) {
      draw("#f00")
      buffer.releaseAll()
    }
    buffer.copies = 0
    if (event === "clear") atlas.clearCache()
    if (event === "evict") atlas.prune(true)
    if (event === "invalid") expect(() => draw("#error")).toThrow("Invalid hex color")
    if (event === "red" || event === "blue") draw(event === "red" ? "#f00" : "#00f")
    const copies = buffer.copies
    const words = Array.from({ length: buffer.count }, (_, i) => buffer.words[i * 12 + 9])
    const references = buffer.runTextures[0]?.references ?? 0
    buffer.releaseAll()
    // Observe the successor through its next two draws. No private cache access.
    buffer.copies = 0
    draw("#00f")
    buffer.releaseAll()
    draw("#f00")
    const state = (["cold", "seen", "cached"] as const)[buffer.copies]
    return { state, copies, references, words }
  } finally { buffer.releaseAll(); atlas.dispose() }
}

test("exhaustive BFS checks glyph command admission, tint replay and eviction", () => {
  const painted = (e: Event) => e === "red" || e === "blue"
  const report = modelCheck<State, Event, Result>({
    name: "GlyphCommand", initial: "cold", events: () => ["red", "blue", "invalid", "clear", "evict"], step,
    transitionInvariants: [{
      name: "two successful draws admit geometry independent of tint",
      check: (s, e, r) => !painted(e) || r.state === (s === "cold" ? "seen" : "cached"),
      fault: (s, e, r) => s === "seen" && e === "blue" ? { ...r, state: "seen" } : undefined,
    }, {
      name: "eviction revokes page-backed copies and reset clears probation",
      check: (s, e, r) => painted(e) || r.state === (e === "clear" || (e === "evict" && s === "cached") ? "cold" : s),
      fault: (s, e, r) => s === "cached" && e === "evict" ? { ...r, state: s } : undefined,
    }, {
      name: "only an admitted and valid draw copies commands",
      check: (s, e, r) => r.copies === Number(s === "cached" && painted(e)),
      fault: (s, e, r) => s === "cached" && e === "blue" ? { ...r, copies: 0 } : undefined,
    }, {
      name: "a no-ink glyph advances no visible tint ordinal",
      check: (_, e, r) => {
        const tint = e === "red" ? 0xff0000ff : 0xffff0000
        return painted(e) ? r.words.length === 3 && r.words[0] === tint && r.words[1] === tint &&
          r.words[2] === 0xff00ff00 : r.words.length === 0
      },
      fault: (s, e, r) => s === "cached" && e === "blue" ? { ...r, words: [0xffff0000, 0xffff0000, 0xffff0000] } : undefined,
    }, {
      name: "only published occurrences hold references",
      check: (_, e, r) => r.references === (painted(e) ? 3 : 0),
      fault: (_, e, r) => e === "invalid" ? { ...r, references: 1 } : undefined,
    }],
  })
  expect([report.states, report.transitions, report.controls.length]).toEqual([3, 15, 5])
})
