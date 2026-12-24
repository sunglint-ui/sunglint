import { expect, test } from "bun:test"
import { ClusterRenderer, PackedGlyphBuffer, type ClusterPaint } from "@sunglint/ui/host"
import { createTextureAtlas } from "../src/render/atlas"
import type { CanvasMeasureContext } from "../src/text/metrics"
import { createPureWebText } from "../src/text/web-text-engine"
import { WebGlyphRenderer } from "../src/render/raster"
import type { TexturePresenter } from "../src/render/texture-presenter"

test("Web paints only missing clusters and uploads a cold run together before replay", () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "OffscreenCanvas")
  const fills: string[] = []
  let writes = 0, release = 0, copies = 0, fail = false
  class Surface {
    constructor(public width: number, public height: number) {}
    getContext() {
      return {
        measureText(text: string) {
          return { width: text.length * 8, actualBoundingBoxLeft: 0, actualBoundingBoxRight: 8,
            actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 }
        },
        save() {}, restore() {}, beginPath() {}, rect() {}, clip() {}, setTransform() {}, clearRect() {},
        fillText(text: string) { fills.push(text) },
        drawImage() { copies++ },
        getImageData: () => ({ data: Uint8ClampedArray.of(255, 99, 0, 255) }),
      }
    }
  }
  Object.defineProperty(globalThis, "OffscreenCanvas", { configurable: true, value: Surface })
  const presenter: TexturePresenter = {
    maxTextureDimension2D: 512, maxTextureArrayLayers: 4, createTexture: () => 1,
    writeTexture() { if (fail) throw Error("write failed"); writes++ },
    growTextureArray() {}, uploadTexture() { throw Error("unexpected standalone texture") },
    releaseTexture() { release++ },
  }
  const target = new PackedGlyphBuffer()
  try {
    const text = createPureWebText(() => new OffscreenCanvas(1, 1).getContext("2d"))
    const glyphs = new WebGlyphRenderer(presenter, createTextureAtlas(presenter), text.clusters)
    const draw = (text: string, offset: number) =>
      glyphs.emitTextLine(target, text, "16px sans-serif", offset ? "#ff0000" : "#ffffff", offset, 0, 20, 2, 0)
    draw("Hello world", 0)
    expect(fills).toEqual([])
    expect(target.count).toBe(10)
    glyphs.flush()
    expect(fills.sort()).toEqual([..."Hdelorw"])
    expect([writes, copies]).toEqual([1, 0])
    target.releaseAll()
    for (let i = 1; i <= 64; i++) {
      draw("l".repeat(i), i)
      glyphs.flush()
      target.releaseAll()
    }
    expect([writes, fills.length]).toEqual([1, 7])
    draw("👩🏽‍💻", 0)
    expect(target.words[11] & 15).toBe(6)
    expect(fills.at(-1)).toBe("👩🏽‍💻")
    target.releaseAll()
    draw("e\u0301", 0)
    fail = true
    expect(() => glyphs.flush()).toThrow("write failed")
    fail = false
    glyphs.flush()
    expect(fills.at(-1)).toBe("e\u0301")
    expect(writes).toBe(3)
    target.releaseAll()
    glyphs.dispose()
    text.dispose()
    expect(release).toBe(1)
  } finally {
    if (descriptor) Object.defineProperty(globalThis, "OffscreenCanvas", descriptor)
    else Reflect.deleteProperty(globalThis, "OffscreenCanvas")
  }
})

test("Chrome 159 Futura trace uses the same contextual positions for plain and rich ffi", () => {
  const normal: Record<string, number> = { f: 9.5, i: 7.96875, ff: 20.0625, fi: 16.984375, ffi: 26.484375 }
  const font = "32px Futura"
  const ctx: CanvasMeasureContext = {
    font, direction: "ltr", textAlign: "left", textBaseline: "alphabetic", fontKerning: "auto",
    measureText(value) {
      const width = value === "ff" && this.fontKerning === "none" ? 19 : normal[value]
      if (width === undefined) throw new Error("Unexpected demand " + value)
      return { width, actualBoundingBoxLeft: 0, actualBoundingBoxRight: width, actualBoundingBoxAscent: 24, actualBoundingBoxDescent: 4 }
    },
  }
  const engine = createPureWebText(() => ctx)
  const cells: ClusterPaint[] = []
  const renderer = new ClusterRenderer({ layout: engine.clusters, maxTextureDimension2D: 256,
    upload: p => ({ id: cells.push(p), uv: [0, 0, 1, 1], release() {} }),
  })
  const target = new PackedGlyphBuffer()
  const box = { text: "ffi", height: 40, baseline: 32, y: 0 }
  const fragment = { font, text: "ffi", x: 0, direction: "ltr" as const, advance: normal.ffi }
  const row = { ...box, fragments: [fragment], direction: fragment.direction, width: normal.ffi, left: 0, right: normal.ffi }
  try {
    expect(normal.ff - normal.f + normal.fi).toBe(27.546875)
    for (const scale of [1, 1.5, 2, 4]) {
      renderer.emitTextLine(target, box.text, font, "#ffffff", 0, 0, 40, scale, 0, box)
      const words = target.words.slice(0, target.count * 12)
      const last = cells[target.runTextures[target.runCount - 1]!.id - 1]
      const end = target.floats[(target.count - 1) * 12] - last.left / scale + normal[last.text]
      expect(Math.abs(end - normal.ffi) * scale).toBeLessThanOrEqual(0.50001)
      if (scale === 4) expect(end).toBe(normal.ffi)
      target.releaseAll()
      renderer.emitParagraph(target, row, [{ ...fragment, fragment, color: "#ffffff", underline: 0 }], 0, scale, 0)
      expect(target.words.slice(0, target.count * 12)).toEqual(words)
      expect(ctx.fontKerning).toBe("auto")
      target.releaseAll()
    }
  } finally {
    renderer.dispose()
    engine.dispose()
  }
})
