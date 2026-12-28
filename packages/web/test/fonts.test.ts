import { expect, test } from "bun:test"
import { createFontRequester } from "../src/text/fonts"
import { createPureWebText, type CanvasMeasureContext } from "../src/text"

type Face = { family: string; status: FontFaceLoadStatus }

/** The part of a page's font set that text uses. `check` and `load` look at the family only. */
class Fonts extends Set<Face> {
  readonly requested: string[] = []
  checks = 0
  private named(font: string): Face[] { return [...this].filter(face => font.includes(face.family)) }
  check(font: string): boolean { this.checks++; return this.named(font).every(face => face.status === "loaded") }
  async load(font: string): Promise<Face[]> {
    this.requested.push(font)
    const faces = this.named(font)
    await Promise.resolve()
    for (const face of faces) face.status = "loaded"
    return faces
  }
}

const setup = (...families: string[]) => {
  const fonts = new Fonts(families.map(family => ({ family, status: "loaded" })))
  return { fonts, request: createFontRequester(fonts as unknown as FontFaceSet) }
}
const nextTask = () => new Promise(resolve => setTimeout(resolve))

function measureContext(): CanvasMeasureContext {
  let font = "10px sans-serif"
  return {
    get font() { return font },
    // A canvas ignores a font that it cannot parse, and writes the others in its own form.
    set font(value) { if (/^\d+px +\S/.test(value)) font = value.replace(/ +/, " ") },
    direction: "ltr", textAlign: "left", textBaseline: "alphabetic",
    measureText(text) {
      const width = Number.parseInt(font) * text.length
      return { width, actualBoundingBoxLeft: 0, actualBoundingBoxRight: width, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 }
    },
  }
}

test("a face that replaces another one is requested", async () => {
  const { fonts, request } = setup("Inter")
  request("10px Inter", "a")
  await nextTask()
  fonts.clear()
  fonts.add({ family: "Brand", status: "unloaded" })
  request("10px Brand", "a")
  expect(fonts.requested).toEqual(["10px Brand"])
})

test("a font is requested once while it loads, and not after it has loaded", async () => {
  const { fonts, request } = setup("Inter")
  fonts.add({ family: "Brand", status: "unloaded" })
  for (let i = 0; i < 3; i++) request("10px Brand", "a")
  await nextTask()
  request("10px Brand", "a")
  request("10px Brand", "b")
  expect(fonts.requested).toEqual(["10px Brand"])
})

test("text that is ready asks the page about its fonts only when they change", async () => {
  const { fonts, request } = setup("Inter")
  fonts.add({ family: "Unused", status: "unloaded" })
  for (let frame = 0; frame < 5; frame++) {
    for (let i = 0; i < 10; i++) request("10px Inter", "a")
    await nextTask()
  }
  expect(fonts.checks).toBe(1)
  fonts.add({ family: "Other", status: "loaded" })
  request("10px Inter", "a")
  expect(fonts.checks).toBe(2)
})

test("a page without faces is never asked", () => {
  const { fonts, request } = setup()
  for (let i = 0; i < 10; i++) request("10px sans-serif", `text ${i}`)
  expect([fonts.checks, fonts.requested]).toEqual([0, []])
})

test("known text requests a face that the page adds after its first use", async () => {
  for (const reuse of [true, false]) for (const paragraph of [true, false]) {
    const { fonts, request } = setup("Inter")
    const text = createPureWebText(measureContext, request)
    const plain = { text: "Hello", font: "10px Brand" }, rich = { font: "10px Brand", runs: [{ text: "Hel" }, { text: "lo" }] }
    const first = paragraph ? undefined : text.prepareText(undefined, plain, 0)
    const firstRich = paragraph ? text.prepareParagraph(undefined, rich, 0) : undefined
    await nextTask()
    fonts.add({ family: "Brand", status: "unloaded" })
    if (paragraph) text.prepareParagraph(reuse ? firstRich : undefined, rich, 0)
    else text.prepareText(reuse ? first : undefined, plain, 0)
    expect(fonts.requested.length, `paragraph ${paragraph}, reuse ${reuse}`).toBeGreaterThan(0)
  }
})

test("a font that the canvas rejects never changes the widths of another font", () => {
  const fonts = ["10px a", "10px  a", "20px a", "bogus", "", "30px b", "40"]
  const size = (font: string) => /^\d+px/.test(font) ? Number.parseInt(font) : undefined
  let state = 7
  const int = (n: number) => { state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff; return (state >>> 8) % n }
  for (let trial = 0; trial < 40; trial++) {
    const engine = createPureWebText(measureContext)
    for (let i = 0; i < 40; i++) {
      const font = fonts[int(fonts.length)], text = "abcdefgh".slice(0, 1 + int(8)), px = size(font)
      const measured = engine.measureText(font, text)
      if (px !== undefined) expect(measured, `${trial}.${i} ${font} ${text}`).toBe(px * text.length)
    }
  }
})
