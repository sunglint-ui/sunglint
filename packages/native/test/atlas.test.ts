import { expect, test } from "bun:test"
import { Col, Paragraph, Row, Rect, Svg, Text, defineShaderPaint, signal, type Bounds } from "@sunglint/ui"
import { darkTheme } from "@sunglint/tailwind"
import { createScene, type FrameStats } from "@sunglint/ui/host"
import { loadWindowAddon, nativePlatform, type NativeTextureRegions } from "../src/gpu/addon"
import { createNativeImages } from "../src/media/images"
import { createNativeAtlas } from "../src/gpu/texture-atlas"
import { createNativeText } from "../src/text/text"
import { Presenter } from "./gpu-backend"

const loadAddon = () => loadWindowAddon(nativePlatform()!)
const font = "14px system-ui, sans-serif"
const icon = '<svg viewBox="0 0 8 8"><rect width="8" height="8" fill="red"/></svg>'
const box = { x: 0, y: 0, width: 8, height: 8 }
const noop = () => {}
const unexpected = (): never => { throw new Error("Unused host service.") }

function pixel(pixels: Uint8Array, width: number, x: number, y: number): number[] {
  const start = (y * width + x) * 4
  return [...pixels.subarray(start, start + 4)]
}

function overlaps(a: Bounds, b: Bounds): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
}

function contains(outer: Bounds, inner: Bounds): boolean {
  return outer.x <= inner.x && outer.y <= inner.y &&
    outer.x + outer.width >= inner.x + inner.width && outer.y + outer.height >= inner.y + inner.height
}

test.skipIf(process.platform === "win32")("a CoreText glyph and a small SVG icon sample the same texture", () => {
  const addon = loadAddon()
  const presenter = Presenter.createOffscreen()
  const { text, lineTextures } = createNativeText(addon, presenter)
  const images = createNativeImages(presenter, addon)
  try {
    const props = { font, lineHeight: 20, direction: "ltr" as const, runs: [{ text: "Label" }] }
    const paragraph = text.prepareParagraph(undefined, props, 0)
    paragraph.wrap(320, props)
    const line = paragraph.wrapped!.lines[0]
    const fragments = line.fragments.filter(fragment => fragment.text.trim()).map(fragment => ({
      ...fragment, underline: 0, color: "#ffffff" as const,
    }))
    const glyphs = lineTextures.glyphs!.acquire(line, fragments, 0, 2, 0)!
    expect(glyphs.length).toBeGreaterThan(0)

    const sample = images.svg(icon).acquire(box, "contain", 2)
    if (typeof sample === "string") throw new Error(`Icon sample is ${sample}.`)
    expect(sample.texture.id).toBe(glyphs[0].texture.id)
    expect(new Set(glyphs.map(glyph => glyph.texture.id))).toEqual(new Set([sample.texture.id]))
  } finally {
    images.dispose()
    lineTextures.dispose()
    presenter.dispose()
  }
})

test("a label and the icon beside it draw in one call", () => {
  const addon = loadAddon()
  const presenter = Presenter.createOffscreen()
  const services = createNativeText(addon, presenter)
  const images = createNativeImages(presenter, addon)
  const frames: FrameStats[] = []
  let pending: ((now: number) => void) | undefined
  const scene = createScene({
    ...services, presenter, imageTextures: images,
    viewport: () => ({ width: 64, height: 16, scale: 2 }),
    requestFrame(callback) {
      pending = callback
      return () => { pending = undefined }
    },
    connectInput: () => ({
      focus: { register: unexpected, hasTarget: () => false, remove: noop, reconcile: noop, dispose: noop },
      pointer: { reconcile: noop, dispose: noop }, viewHost: unexpected, openLink: unexpected,
    }),
    theme: { get: () => ({ ...darkTheme, colors: { ...darkTheme.colors, background: "#000000" } }) },
    onFrame: frame => frames.push(frame),
    onError: error => { throw error },
  })
  try {
    scene.update(() => Row({ children: [
      Svg({ markup: icon, width: 8, height: 8 }),
      Rect({ width: 48, height: 16, draw: canvas => canvas.fillText("Label", 0, 0, { font, color: "#00ff00" }) }),
    ] }))
    pending!(0)
    expect(frames[0]).toMatchObject({ drawCalls: 1, vectorRasters: 1, atlasVectorCopyBytes: 18 * 18 * 4 })
    const pixels = presenter.readPixels()
    expect(pixel(pixels, 128, 8, 8)).toEqual([255, 0, 0, 255])
    expect(pixels.some((green, i) => i % 4 === 1 && green > 64)).toBe(true)
  } finally {
    scene.dispose()
  }
})

test("an icon drawn on the GPU survives the uploads of the cells around it", () => {
  const presenter = Presenter.createOffscreen()
  const images = createNativeImages(presenter, loadAddon())
  const frames: FrameStats[] = []
  let pending: ((now: number) => void) | undefined
  const scene = createScene({
    presenter, imageTextures: images,
    text: { measureText: unexpected, wrapEditorText: unexpected, prepareText: unexpected, prepareParagraph: unexpected, clearCache: noop },
    lineTextures: { emitText: unexpected, emitTextLine: unexpected, emitParagraph: unexpected, prune: noop, dispose: noop },
    viewport: () => ({ width: 8, height: 8, scale: 1 }),
    requestFrame(callback) {
      pending = callback
      return () => { pending = undefined }
    },
    connectInput: () => ({
      focus: { register: unexpected, hasTarget: () => false, remove: noop, reconcile: noop, dispose: noop },
      pointer: { reconcile: noop, dispose: noop }, viewHost: unexpected, openLink: unexpected,
    }),
    theme: { get: () => ({ ...darkTheme, colors: { ...darkTheme.colors, background: "#000000" } }) },
    onFrame: frame => frames.push(frame),
    onError: error => { throw error },
  })
  try {
    const { atlas } = presenter
    if (!atlas) throw new Error("Expected a shared atlas.")
    // Three equal cells in a row. The one in the middle is the icon, so the union of its neighbours covers it.
    const gray = new Uint8Array(8 * 8 * 4).fill(64)
    const left = atlas.insert(gray, 8, 8)!
    const asset = images.svg(icon)
    const sample = asset.acquire(box, "fill", 1)
    if (typeof sample === "string") throw new Error(`Icon sample is ${sample}.`)
    const right = atlas.insert(gray, 8, 8)!
    expect(new Set([left.id, sample.texture.id, right.id]).size).toBe(1)
    expect(left.uv[0]).toBeLessThan(sample.uv![0])
    expect(sample.uv![0]).toBeLessThan(right.uv[0])

    scene.update(() => Svg({ markup: icon, width: 8, height: 8 }))
    pending!(0)
    expect(pixel(presenter.readPixels(), 8, 4, 4)).toEqual([255, 0, 0, 255])
  } finally {
    scene.dispose()
  }
})

test("uploads leave out the cells that the GPU drew", () => {
  const written: Bounds[] = []
  const drawn: Bounds[] = []
  const released: number[] = []
  let textures = 0
  const regions: NativeTextureRegions = {
    createTexture: () => ++textures,
    writeTexture: (_id, x, y, width, height) => { written.push({ x, y, width, height }) },
    renderVectorRegion: (_id, x, y, width, height) => { drawn.push({ x: x - 1, y: y - 1, width: width + 2, height: height + 2 }) },
  }
  const atlas = createNativeAtlas({ maxTextureDimension2D: 4096, textureRegions: regions, releaseTexture: id => released.push(id) })!
  const mesh = { vertices: new Float32Array(0), indices: new Uint32Array(0) }
  const cells: Bounds[] = []
  const pixels: Bounds[] = []
  const held = []
  // Rasters of mixed sizes, every third one drawn on the GPU.
  for (let i = 0; i < 30; i++) {
    const width = 6 + (i * 7) % 23
    const height = 6 + (i * 5) % 17
    const region = i % 3 === 1
      ? atlas.insert(mesh, width, height)!
      : atlas.insert(new Uint8Array(width * height * 4).fill(1 + i), width, height)!
    held.push(region)
    const cell = { x: Math.round(region.uv[0] * 2048) - 1, y: Math.round(region.uv[1] * 2048) - 1, width: width + 2, height: height + 2 }
    cells.push(cell)
    if (i % 3 !== 1) pixels.push(cell)
  }
  expect(drawn).toHaveLength(10)
  expect(drawn).toEqual(cells.filter((_cell, i) => i % 3 === 1))

  // The union of the pixel cells covers a drawn cell, so one upload would erase it.
  const union = pixels.reduce((a, b) => {
    const x = Math.min(a.x, b.x)
    const y = Math.min(a.y, b.y)
    return { x, y, width: Math.max(a.x + a.width, b.x + b.width) - x, height: Math.max(a.y + a.height, b.y + b.height) - y }
  })
  expect(drawn.some(cell => overlaps(union, cell))).toBe(true)

  atlas.flush()
  expect(written.length).toBeGreaterThan(1)
  for (const area of written) expect(drawn.some(cell => overlaps(area, cell))).toBe(false)
  for (const cell of pixels) expect(written.some(area => contains(area, cell))).toBe(true)

  // Cells that are only drawn on the GPU upload nothing, and nothing uploads twice.
  written.length = 0
  atlas.flush()
  expect(written).toHaveLength(0)

  for (const region of held) region.release()
  expect(released).toEqual([1])
})

test("growing the native atlas keeps cached pixels and gutters inside a merged upload", () => {
  const side = 64
  const mirror = new Uint8Array(side * side * 4)
  const atlas = createNativeAtlas({
    maxTextureDimension2D: side,
    releaseTexture: noop,
    textureRegions: {
      createTexture: () => 1,
      writeTexture(_id, x, y, width, height, pixels) {
        for (let row = 0; row < height; row++) {
          mirror.set(pixels.subarray(row * width * 4, (row + 1) * width * 4), ((y + row) * side + x) * 4)
        }
      },
    },
  })!
  const cell = (value: number) => atlas.insert(new Uint8Array(2 * 2 * 4).fill(value), 2, 2)!
  const left = cell(16)
  const middle = cell(64)
  const right = cell(32)
  atlas.flush()

  left.release()
  right.release()
  cell(96)
  atlas.insert(new Uint8Array(62 * 20 * 4).fill(48), 62, 20)
  cell(128)
  // The next upload spans the old center cell and the newly staged rows.
  atlas.flush()
  const x = middle.uv[0] * side
  const y = middle.uv[1] * side
  expect(pixel(mirror, side, x, y)).toEqual([64, 64, 64, 64])
  expect(pixel(mirror, side, x - 1, y - 1)).toEqual([64, 64, 64, 64])
  expect(pixel(mirror, side, x - 3, y)).toEqual([96, 96, 96, 96])
  expect(pixel(mirror, side, x, y + 8)).toEqual([48, 48, 48, 48])
})

test("glyphs, small icons, and 256px thumbnails pack into texture_2d_array layers and render in one draw call", () => {
  const addon = loadAddon()
  const presenter = Presenter.createOffscreen()
  const services = createNativeText(addon, presenter)
  const images = createNativeImages(presenter, addon)
  const frames: FrameStats[] = []
  let pending: ((now: number) => void) | undefined
  const scene = createScene({
    ...services, presenter, imageTextures: images,
    viewport: () => ({ width: 320, height: 256, scale: 1 }),
    requestFrame(callback) {
      pending = callback
      return () => { pending = undefined }
    },
    connectInput: () => ({
      focus: { register: unexpected, hasTarget: () => false, remove: noop, reconcile: noop, dispose: noop },
      pointer: { reconcile: noop, dispose: noop }, viewHost: unexpected, openLink: unexpected,
    }),
    theme: { get: () => ({ ...darkTheme, colors: { ...darkTheme.colors, background: "#000000" } }) },
    onFrame: frame => frames.push(frame),
    onError: error => { throw error },
  })
  try {
    // 256x256 solid blue SVG triggers the medium "image" layer (>128px, <=512px) inside the same texture_2d_array.
    const blueThumb = '<svg viewBox="0 0 256 256"><rect width="256" height="256" fill="#0000ff"/></svg>'
    const smallSample = images.svg(icon).acquire({ x: 0, y: 0, width: 16, height: 16 }, "fill", 1)
    const mediumSample = images.svg(blueThumb).acquire({ x: 0, y: 0, width: 256, height: 256 }, "fill", 1)
    if (typeof smallSample === "string" || typeof mediumSample === "string") throw new Error("Expected atlas samples.")
    expect(mediumSample.texture.id).toBe(smallSample.texture.id)
    expect(smallSample.texture.layer).toBe(0)
    expect(mediumSample.texture.layer).toBe(1)
    smallSample.texture.references--
    mediumSample.texture.references--

    scene.update(() => Row({ children: [
      Svg({ markup: icon, width: 16, height: 16 }),
      Rect({ width: 48, height: 16, draw: canvas => canvas.fillText("Hi", 0, 0, { font, color: "#00ff00" }) }),
      Svg({ markup: blueThumb, width: 256, height: 256 }),
    ] }))
    pending!(0)
    expect(frames[0]).toMatchObject({ drawCalls: 1 })
    const pixels = presenter.readPixels()
    expect(pixel(pixels, 320, 8, 8)).toEqual([255, 0, 0, 255])
    expect(pixel(pixels, 320, 192, 128)).toEqual([0, 0, 255, 255])
    expect(pixels.some((green, i) => i % 4 === 1 && green > 64)).toBe(true)
  } finally {
    scene.dispose()
  }
})

test("standalone large textures (>512px) generate mipmaps and filter smoothly when minified", () => {
  const presenter = Presenter.createOffscreen()
  const size = 1024
  const checker = new Uint8Array(size * size * 4)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4
      const v = ((x ^ y) & 1) ? 255 : 0
      checker[i] = v
      checker[i + 1] = v
      checker[i + 2] = v
      checker[i + 3] = 255
    }
  }
  const id = presenter.uploadTexture(size, size, checker)
  const tex = { id, references: 1 }
  let pending: ((now: number) => void) | undefined
  const scene = createScene({
    presenter,
    text: { measureText: unexpected, wrapEditorText: unexpected, prepareText: unexpected, prepareParagraph: unexpected, clearCache: noop },
    lineTextures: { emitText: unexpected, emitTextLine: unexpected, emitParagraph: unexpected, prune: noop, dispose: noop },
    imageTextures: {
      image: () => ({ vector: false, references: 0, acquire: b => ({ box: b, texture: tex }) }),
      svg: unexpected, prune: noop, dispose: noop,
    },
    viewport: () => ({ width: 16, height: 16, scale: 1 }),
    requestFrame(callback) {
      pending = callback
      return () => { pending = undefined }
    },
    connectInput: () => ({
      focus: { register: unexpected, hasTarget: () => false, remove: noop, reconcile: noop, dispose: noop },
      pointer: { reconcile: noop, dispose: noop }, viewHost: unexpected, openLink: unexpected,
    }),
    theme: { get: () => ({ ...darkTheme, colors: { ...darkTheme.colors, background: "#000000" } }) },
    onError: error => { throw error },
  })
  try {
    scene.update(() => Rect({
      width: 16, height: 16,
      draw: canvas => canvas.drawImage("checker", 0, 0, 16, 16, "fill"),
    }))
    pending!(0)
    const pixels = presenter.readPixels()
    // With mipmaps, minifying a 1024x1024 1px checkerboard to 16x16 averages to ~128 gray (not aliased 0 or 255).
    const center = pixel(pixels, 16, 8, 8)
    expect(center[0]).toBeGreaterThan(100)
    expect(center[0]).toBeLessThan(156)
    expect(center[3]).toBe(255)
  } finally {
    scene.dispose()
    presenter.releaseTexture(id)
  }
})

test.skipIf(process.platform === "win32")("one batch serves Text, Paragraph and Canvas, with scalar-equivalent pixels through recoloring", () => {
  const raw = loadAddon()
  function render(batched: boolean) {
    let batches = 0, plans = 0, queries = 0
    const addon = Object.create(raw, {
      prepareGlyphs: { value: batched ? (...args: Parameters<NonNullable<typeof raw.prepareGlyphs>>) => {
        plans += args[2].length
        queries++
        return raw.prepareGlyphs!(...args)
      } : undefined },
      prepareGlyph: { value: batched ? (...args: Parameters<NonNullable<typeof raw.prepareGlyph>>) => {
        plans++
        return raw.prepareGlyph!(...args)
      } : undefined },
      rasterizeGlyphBatch: { value: batched ? (...args: Parameters<NonNullable<typeof raw.rasterizeGlyphBatch>>) => {
        batches++
        return raw.rasterizeGlyphBatch!(...args)
      } : undefined },
    })
    const presenter = Presenter.createOffscreen()
    const services = createNativeText(addon, presenter)
    const color = signal<"#112233" | "#ff2200">("#112233")
    const frames: FrameStats[] = []
    let pending: ((now: number) => void) | undefined
    const scene = createScene({
      ...services, presenter, imageTextures: createNativeImages(presenter, addon),
      viewport: () => ({ width: 280, height: 72, scale: 2 }),
      requestFrame(f) { pending = f; return () => { pending = undefined } },
      connectInput: () => ({
        focus: { register: unexpected, hasTarget: () => false, remove: noop, reconcile: noop, dispose: noop },
        pointer: { reconcile: noop, dispose: noop }, viewHost: unexpected, openLink: unexpected,
      }),
      onFrame: frame => frames.push(frame),
      onError: error => { throw error },
    })
    try {
      const opts = { font, color, width: 280, height: 24, lineHeight: 24 }
      scene.update(() => Col({ children: [
        Text({ ...opts, text: "ABBA 0123456789" }),
        Paragraph({ ...opts, selectable: false, runs: [{ text: "中文 " }, { text: "e\u0301 👋" }] }),
        Rect({ width: 280, height: 24, draw: ctx => ctx.fillText("xy 🙂 ffi", 0, 0, { font, color: color.get() }) }),
      ] }))
      pending!(0)
      const first = presenter.readPixels().slice()
      const cold = plans
      color.set("#ff2200")
      pending!(16)
      const second = presenter.readPixels().slice()
      expect(Buffer.compare(first, second)).not.toBe(0)
      expect(frames[0].drawCalls).toBe(1)
      expect(frames[1].textureUploads).toBe(0)
      expect(batches).toBe(Number(batched))
      expect(plans).toBe(cold)
      if (batched) {
        expect(queries).toBeGreaterThan(0)
        expect(queries).toBeLessThan(cold)
      }
      return { first, second, bytes: frames[0].textureUploadBytes }
    } finally { scene.dispose() }
  }
  const scalar = render(false)
  const batch = render(true)
  expect(batch.bytes).toBe(scalar.bytes)
  expect(Buffer.compare(batch.first, scalar.first)).toBe(0)
  expect(Buffer.compare(batch.second, scalar.second)).toBe(0)
})

test("texture region packets reject invalid spans and byte counts before accepting a valid packet", () => {
  const presenter = Presenter.createOffscreen()
  const regions = presenter.textureRegions!
  const id = regions.createTexture(8, 8, 1)
  try {
    const write = (rects: number[], bytes: number) => regions.writeTextureRegions!(id, 0, Uint32Array.from(rects), new Uint8Array(bytes))
    const valid = [0, 0, 2, 2, 5, 3, 1, 2]
    expect(() => write(valid.slice(0, -1), 24)).toThrow()
    expect(() => write([...valid.slice(0, 4), 7, 7, 1, 2], 24)).toThrow()
    expect(() => write(valid, 23)).toThrow()
    expect(() => write(valid, 25)).toThrow()
    write(valid, 24)
  } finally {
    presenter.releaseTexture(id)
    presenter.dispose()
  }
})

test.skipIf(process.platform === "win32")("fitted and rotated glyphs share one continuous shader frame and resident ink", () => {
  const addon = loadAddon()
  const presenter = Presenter.createOffscreen()
  const services = createNativeText(addon, presenter)
  const mask = defineShaderPaint({
    name: "glyph-run-bisector", uniformWords: 0, fields: [], usesTime: false,
    wgsl: `
      fn preparePaint(_offset: u32, _size: vec2f, _scale: f32) {}
      fn shade(uv: vec2f) -> vec4f {
        return select(vec4f(1, 0, 0, 1), vec4f(0, 0, 1, 1), uv.x > 0.5);
      }
    `,
  }).bind({})
  const angle = signal(0)
  const frames: FrameStats[] = []
  let pending: ((now: number) => void) | undefined
  const scene = createScene({
    ...services, presenter, imageTextures: createNativeImages(presenter, addon),
    viewport: () => ({ width: 100, height: 100, scale: 1 }),
    requestFrame(f) { pending = f; return noop },
    connectInput: () => ({
      focus: { register: unexpected, hasTarget: () => false, remove: noop, reconcile: noop, dispose: noop },
      pointer: { reconcile: noop, dispose: noop }, viewHost: unexpected, openLink: unexpected,
    }),
    onFrame: frame => frames.push(frame), onError: error => { throw error },
  })
  try {
    scene.update(() => Rect({ width: 100, height: 100, draw(canvas) {
      canvas.fillText("MMMMMMMM", 50, 36, {
        font: "22px Helvetica", lineHeight: 28, maxWidth: 72, align: "center", rotation: angle.get(), fill: mask,
      })
    } }))
    for (const turn of [0, 1, 2, 3]) {
      angle.set(turn * Math.PI / 2)
      pending!(turn * 16)
      const pixels = presenter.readPixels()
      let red = 0, blue = 0, wrong = 0
      for (let y = 0; y < 100; y++) for (let x = 0; x < 100; x++) {
        const at = (y * 100 + x) * 4
        const delta = pixels[at] - pixels[at + 2]
        if (Math.abs(delta) < 60) continue
        const side = [x - 49.5, y - 49.5, 49.5 - x, 49.5 - y][turn]
        if (delta > 0) red++
        else blue++
        if (side * delta > 0 || Math.abs(side) > 36) wrong++
      }
      expect(red).toBeGreaterThan(40)
      expect(blue).toBeGreaterThan(40)
      expect(wrong).toBe(0)
      if (turn) expect(frames.at(-1)!.textureUploads).toBe(0)
    }
  } finally { scene.dispose() }
})
