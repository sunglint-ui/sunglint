import { expect, test } from "bun:test"
import { random } from "../../ui/test/harness"
import { Col, Overlay, Rect, ScrollView, Show, Layers, batch, createSignal, defineBackdropShader, registerEffect, signal, rawColor, type Bounds, type Child, type ClassValue, type Color } from "@sunglint/ui"
import { darkTheme } from "@sunglint/tailwind"
import { Composition, createScene, publishBatches, quadRecordWords, type FrameStats, type RenderFrame } from "@sunglint/ui/host"
import { NativePresenter } from "../src/gpu/native-presenter"
import { type NativeBackend } from "../src/gpu/addon"
import { Presenter, loadGpuAddon } from "./gpu-backend"

const noop = () => {}
const unsupported = (): never => { throw new Error("Unused host service") }

const blurBackdropClass = (blur: number): ClassValue =>
  ({ __sunglintTw: true, box: { style: { backdropEffect: blur > 0 ? { name: "blur", params: { blur } } : undefined } } }) as unknown as ClassValue

function expectBlendedPixel(pixel: readonly number[], expected: readonly [number, number, number, number]): void {
  expect(pixel).toHaveLength(4)
  // Fixed-point blending can round fractional RGB channels differently across adapters.
  for (const [index, value] of expected.entries()) {
    const tolerance = index < 3 && value > 0 && value < 255 ? 1 : 0
    expect(Math.abs(pixel[index] - value), `channel ${index}: expected ${value}, received ${pixel[index]}`).toBeLessThanOrEqual(tolerance)
  }
}

test("a rejected native frame recaptures if the viewport returns to its previous dimensions", () => {
  let available = true
  const streams: Uint32Array[] = []
  const backend: NativeBackend = {
    deviceName: "transport test", maxTextureDimension2D: 4096,
    render(_view, _buffers, _ranges, _bytes, draws) { streams.push(draws.slice()); return available },
    uploadTexture: unsupported, renderVectorTexture: unsupported, releaseTexture: noop,
    readPixels: () => new Uint8Array(), dispose: noop,
  }
  const presenter = new NativePresenter(backend, unsupported)
  const table = (words: number) => ({ byteLength: words * 4, flush: () => 0 })
  const tables = { order: table(quadRecordWords.order), instances: table(quadRecordWords.instances),
    rects: table(quadRecordWords.rects), anchors: table(quadRecordWords.anchors), uniforms: table(quadRecordWords.uniforms) }
  const scope = new Composition(() => ({ x: 100, y: 0, width: 64, height: 16 }))
  scope.configure(undefined, 0.5)
  const render = (width: number) => presenter.render({ size: { width, height: 256 }, scale: 1, tables,
    batches: [{ start: 0, count: 1, composition: scope }], clearColor: [0, 0, 0, 1] })
  try {
    render(256)
    render(256)
    available = false
    expect(render(128)).toBeUndefined()
    available = true
    render(256)
    render(256)
    expect(streams.map(draws => draws[3])).toEqual([1, 0, 1, 1, 0])
    expect(streams.map(draws => draws[12])).toEqual([80, 80, 32, 80, 80])
  } finally { presenter.dispose() }
})

function fixture(scale: number, initialSide = 32, overlay?: Bounds,
  presenter: NativePresenter = Presenter.createOffscreen({ layered: Boolean(overlay) })) {
  let pending: ((now: number) => void) | undefined
  let side = initialSide
  const frames: FrameStats[] = []
  let submitted!: RenderFrame
  const render = presenter.render.bind(presenter)
  presenter.render = frame => { submitted = frame; return render(frame) }
  const scene = createScene({
    presenter,
    viewport: () => ({ width: side, height: side, scale }),
    overlayViewport: overlay && (() => overlay),
    requestFrame(callback) { pending = callback; return () => { pending = undefined } },
    text: { measureText: unsupported, wrapEditorText: unsupported, prepareText: unsupported, prepareParagraph: unsupported, clearCache: noop },
    lineTextures: { emitText: unsupported, emitTextLine: unsupported, emitParagraph: unsupported, prune: noop, dispose: noop },
    imageTextures: { image: unsupported, svg: unsupported, prune: noop, dispose: noop },
    connectInput: () => ({
      focus: { register: unsupported, hasTarget: () => false, remove: noop, reconcile: noop, dispose: noop },
      pointer: { reconcile: noop, dispose: noop }, viewHost: unsupported, openLink: unsupported,
    }),
    theme: { get: () => ({ ...darkTheme, colors: { ...darkTheme.colors, background: "#000000" } }) },
    onFrame: frame => frames.push(frame), onError: error => { throw error },
  })
  return {
    scene, frames, presenter,
    get submitted() { return submitted },
    pixels() { return presenter.readPixels() },
    resize(value: number) { side = value; scene.requestFrame() },
    tick(now: number) {
      const callback = pending
      pending = undefined
      if (!callback) throw new Error("Expected a scheduled frame")
      callback(now)
    },
    pixel(x: number, y: number) {
      const at = (Math.floor(y * scale) * side * scale + Math.floor(x * scale)) * 4
      return [...presenter.readPixels().subarray(at, at + 4)]
    },
  }
}

test("a rejected pass can overwrite real targets, then clean hints still reconstruct every pixel", () => {
  const addon = loadGpuAddon()
  const backend = addon.createOffscreen()
  const empty = new Uint32Array(0)
  let interrupt = false
  // Execute just the clears, then report failure. The physical images no longer
  // contain the last logical commit even though its dimensions are unchanged.
  const presenter = new NativePresenter({
    deviceName: backend.deviceName, maxTextureDimension2D: backend.maxTextureDimension2D,
    render: unsupported, uploadTexture: unsupported, renderVectorTexture: unsupported, releaseTexture: unsupported,
    readPixels: () => backend.readPixels(), readOverlayPixels: () => backend.readOverlayPixels!(),
    dispose: () => backend.dispose(),
    renderLayered(drawContent, view, buffers, ranges, bytes, draws, drawOverlay, ovView, ovBuffers, ovDraws) {
      const result = backend.renderLayered!(drawContent, view, buffers, ranges, bytes, interrupt ? empty : draws,
        drawOverlay, ovView, ovBuffers, interrupt ? empty : ovDraws)
      return result && !interrupt
    },
  }, addon.tessellateContours, { layered: true })
  const app = fixture(1, 32, { x: -4, y: -4, width: 40, height: 40 }, presenter)
  const submit = presenter.render.bind(presenter)
  let frame!: RenderFrame
  presenter.render = next => { frame = next; return submit(next) }
  try {
    app.scene.update(() => Col({ children: [
      Rect({ width: 24, height: 16, style: { fill: "#ff0000" } }),
      Overlay({ open: true, width: 12, placement: { kind: "absolute", x: 3, y: 6 },
        get children() { return Rect({ width: 12, height: 16, style: { fill: "#00ff00" } }) } }),
    ] }))
    app.tick(0)
    const content = presenter.readPixels(), overlay = presenter.readOverlayPixels()
    const attempt = (mask: number) => submit({
      ...frame, contentDirty: Boolean(mask & 1), overlay: { ...frame.overlay!, dirty: Boolean(mask & 2) },
    })
    for (const mask of [1, 2, 3]) {
      interrupt = true
      expect(attempt(mask)).toBeUndefined()
      expect(presenter.readPixels().some((v, i) => v !== content[i])).toBe(Boolean(mask & 1))
      expect(presenter.readOverlayPixels().some((v, i) => v !== overlay[i])).toBe(Boolean(mask & 2))
      interrupt = false
      expect(attempt(0)).toBeDefined()
      expect(presenter.readPixels()).toEqual(content)
      expect(presenter.readOverlayPixels()).toEqual(overlay)
    }
  } finally { app.scene.dispose() }
})

test.each([false, true])("a native batch edited in place replaces red pixels with blue (published=%p)", published => {
  const app = fixture(1, 16)
  let frame!: RenderFrame
  const submit = app.presenter.render.bind(app.presenter)
  app.presenter.render = next => { frame = next; return submit(next) }
  try {
    app.scene.update(() => Layers({ width: 16, height: 16, children: [
      Rect({ width: 16, height: 16, style: { fill: "#ff0000" } }),
      Rect({ width: 16, height: 16, style: { fill: "#0000ff" } }),
    ] }))
    app.tick(0)
    expect(frame.batches).toMatchObject([{ count: 2 }])
    const batch = { ...frame.batches[0], count: 1 }
    const batches = [batch]
    const draw = () => {
      if (published) publishBatches(batches)
      expect(submit({ ...frame, batches, dirtyRect: undefined })).toBeDefined()
      return app.pixel(8, 8)
    }
    expect(draw()).toEqual([255, 0, 0, 255])
    batch.start++
    expect(draw()).toEqual([0, 0, 255, 255])
  } finally { app.scene.dispose() }
})

test("moving a captured prefix across clipped draws matches a full offscreen rebuild", () => {
  const app = fixture(1, 32)
  const reference = Presenter.createOffscreen()
  const submit = app.presenter.render.bind(app.presenter)
  let frame!: RenderFrame
  app.presenter.render = next => { frame = next; return submit(next) }
  try {
    app.scene.update(() => Rect({ width: 32, height: 32, draw(canvas) {
      canvas.fillRect(0, 0, 32, 32, "#ff0000")
      canvas.fillRect(0, 0, 24, 32, "#0000ff")
      canvas.fillRect(0, 0, 32, 32, "#00ff00")
    } }))
    app.tick(0)
    expect(frame.batches).toMatchObject([{ count: 3 }])
    const scope = new Composition()
    const clip = { bounds: { x: 0, y: 0, width: 8, height: 32 } }
    const batches = publishBatches([
      { start: 0, count: 1 }, { start: 1, count: 1, composition: scope }, { start: 2, count: 1, clip },
    ])
    for (const opacity of [1, 0.5, 0.25, 0, 1, 0.75, 0.5]) {
      scope.opacity = opacity
      for (const width of [8, 0, 4]) {
        clip.bounds.width = width
        expect(submit({ ...frame, batches, dirtyRect: undefined })).toBeDefined()
        const raw = [batches[0], { ...batches[1], composition: new Composition() }, batches[2]]
        raw[1].composition!.opacity = opacity
        expect(reference.render({ ...frame, batches: raw, tables: { ...frame.tables }, dirtyRect: undefined })).toBeDefined()
        expect(Buffer.compare(app.pixels(), reference.readPixels()), `opacity ${opacity}, width ${width}`).toBe(0)
      }
    }
  } finally { reference.dispose(); app.scene.dispose() }
})

test("an overlay shadow extends beyond its panel even during fractional opacity", () => {
  const app = fixture(1, 64)
  try {
    app.scene.update(() => [
      Rect({ height: 64, style: { fill: "#ffffff" } }),
      Overlay({ open: true, placement: { kind: "center" }, width: 32, opacity: 0.5,
        style: { fill: "#ffffff", radius: 6, shadow: { color: "#000000c0", offsetY: 4, blur: 8 } },
        children: Rect({ height: 16 }) }),
    ])
    app.tick(0)
    expect(app.pixel(32, 32)).toEqual([255, 255, 255, 255])
    expect(app.pixel(32, 42)[0]).toBeLessThan(225)
    expect(app.pixel(32, 48)[0]).toBeGreaterThan(app.pixel(32, 42)[0])
    expect(app.pixel(32, 57)).toEqual([255, 255, 255, 255])
    // Root background + overlay shadow & panel fill (batched) + subtree composite.
    expect(app.frames.at(-1)?.drawCalls).toBe(3)
  } finally { app.scene.dispose() }
})

test.each([1, 2])("asymmetric corners clip a gradient child and retain separate ring and offset colors at %dx", scale => {
  const app = fixture(scale, 64)
  try {
    app.scene.update(() => Col({ padding: 8, align: "start", children: Col({
      width: 48, height: 40, clip: true,
      style: { radius: { topLeft: 16 }, ring: { width: 2, color: "#ffffff", offsetWidth: 2, offsetColor: "#00ff00" } },
      children: Rect({ height: 40, style: { fill: { kind: "linear-gradient", direction: "right", from: "#ff0000", to: "#0000ff" } } }),
    }) }))
    app.tick(0)
    expect(app.pixel(8, 8)).toEqual([0, 0, 0, 255])
    expect(app.pixel(54, 10)[2]).toBeGreaterThan(220)
    expect(app.pixel(10, 45)[0]).toBeGreaterThan(220)
    expect(app.pixel(30, 5)).toEqual([255, 255, 255, 255])
    expect(app.pixel(30, 7)).toEqual([0, 255, 0, 255])
    const center = app.pixel(31, 30)
    expect(center[0]).toBeGreaterThan(110)
    expect(center[2]).toBeGreaterThan(120)
  } finally { app.scene.dispose() }
})

test.each([1, 2])("backdrop blur samples prior pixels, follows updates and preserves foreground at %dx", scale => {
  const app = fixture(scale, 64)
  const right = signal<Color>("#0000ff")
  try {
    app.scene.update(() => Layers({ height: 64, alignment: "center", children: [
      Rect({ sizing: "matchParent", draw(canvas) {
        canvas.fillRect(0, 0, 32, 64, "#ff0000")
        canvas.fillRect(32, 0, 32, 64, right.get())
      } }),
      Rect({ width: 12, height: 24, style: { radius: 6, backdropEffect: { name: "blur", params: { blur: 4 } } } }),
      Rect({ width: 4, height: 4, style: { fill: "#00ffff" } }),
    ] }))
    app.tick(0)
    const blurred = app.pixel(31, 27)
    expect(blurred[2]).toBeGreaterThan(40)
    expect(blurred[0]).toBeGreaterThan(40)
    expect(app.pixel(26, 20)).toEqual([255, 0, 0, 255])
    expect(app.pixel(31, 17)).toEqual([255, 0, 0, 255])
    expect(app.pixel(31, 31)).toEqual([0, 255, 255, 255])
    expect(app.frames.at(-1)?.drawCalls).toBe(4)
    right.set("#00ff00")
    app.tick(16)
    const updated = app.pixel(31, 27)
    expect(updated[1]).toBeGreaterThan(40)
    expect(updated[2]).toBe(0)
    expect(app.frames.at(-1)).toMatchObject({ layoutPasses: 0, drawCallbacks: 1 })
  } finally { app.scene.dispose() }
})

test.each([1, 1.25, 2])("sharp lenses obey their declared logical displacement and replay the same pixels at %px", scale => {
  for (const displacement of [0, 12, 48]) {
    const name = "test-sharp-" + displacement
    registerEffect(name, { stage: "backdrop", shader: defineBackdropShader({
      name, fields: [], uniformWords: 0, usesTime: false, needsBlur: false, maxDisplacement: displacement,
      wgsl: `
        fn preparePaint(_offset: u32, _size: vec2f, _scale: f32) {}
        fn shadeBackdrop(_uv: vec2f) -> vec4f { return sunglintSampleBlurred(vec2f(64.0, 0.0)); }
      `,
    }) })
    const side = 192
    const app = fixture(scale, side)
    const reference = Presenter.createOffscreen()
    const color = signal<Color>("#ff0000")
    let frame!: RenderFrame
    const submit = app.presenter.render.bind(app.presenter)
    app.presenter.render = next => { frame = next; return submit(next) }
    try {
      app.scene.update(() => Layers({ width: side, height: side, alignment: "topStart", children: [
        Rect({ width: 4, height: 16, transform: { translateX: 88 + displacement, translateY: 72 },
          get style() { return { fill: color.get() } } }),
        Rect({ width: 32, height: 32, transform: { translateX: 64, translateY: 64 },
          style: { backdropEffect: { name, params: { blur: 10 } } } }),
      ] }))
      app.tick(0)
      expect(app.pixel(90, 80)).toEqual([255, 0, 0, 255])
      color.set("#00ff00")
      app.tick(16)
      expect(frame.dirtyRect).toBeDefined()
      expect(app.pixel(90, 80)).toEqual([0, 255, 0, 255])
      reference.render({ ...frame, tables: { ...frame.tables }, dirtyRect: undefined })
      expect(Buffer.compare(app.pixels(), reference.readPixels())).toBe(0)
    } finally { reference.dispose(); app.scene.dispose() }
  }
})

test("a sparse root pass preserves the gap between two padded scissors", () => {
  // Change the entire source on purpose. A full replay would update the green channel in the gap.
  const side = 768
  const app = fixture(1, side)
  const fill = signal(rawColor("#ff0000"))
  const submit = app.presenter.render.bind(app.presenter)
  const dirtyRects = [{ x: 0, y: 0, width: 8, height: 8 }, { x: 760, y: 760, width: 8, height: 8 }]
  const envelope = { x: 0, y: 0, width: side, height: side }
  let count = 0
  app.presenter.render = frame => submit(++count === 2 ? { ...frame, dirtyRect: envelope, dirtyRects } : frame)
  try {
    app.scene.update(() => Rect({ width: side, height: side, style: { fill } }))
    app.tick(0)
    fill.set(rawColor("#00ff00"))
    app.tick(16)
    const pixels = app.pixels()
    let green = 0
    for (let i = 1; i < pixels.length; i += 4) if (pixels[i]) green++
    expect(green).toBe(200) // Two 10×10 rectangles after padding at the outer edges.
    expect(pixels[1]).toBe(255)
    expect(pixels.at(-3)).toBe(255)
    expect(count).toBe(2)
  } finally { app.scene.dispose() }
})

test.each([1, 1.25, 2])("sparse motion, clipping, disappearance and overlapping physical padding match full pixels at %px", scale => {
  const side = 217
  const app = fixture(scale, side)
  const reference = Presenter.createOffscreen()
  const fill = signal(rawColor("#ba3e80aa")), marker = signal(rawColor("#187a3588"))
  const x = signal(8), y = signal(8)
  const next = random(732 + scale * 4)
  let frame!: RenderFrame
  let submitted = 0, multi = 0
  const submit = app.presenter.render.bind(app.presenter)
  app.presenter.render = next => { submitted++; frame = next; return submit(next) }
  try {
    app.scene.update(() => Layers({ width: side, height: side, alignment: "topStart", clip: true, children: [
      Rect({ width: side, height: side, style: { fill: rawColor("#a0b0c0") } }),
      Rect({ width: 11, height: 9, transform: { translateX: x, translateY: y },
        style: { fill, radius: 3, shadow: { color: rawColor("#16182888"), offsetX: 2, offsetY: -1, blur: 3 } } }),
      ...[50, 61].map(translateX => Rect({ width: 8, height: 41, transform: { translateX, translateY: 90 }, style: { fill: marker } })),
      Rect({ width: side, height: side, style: { fill: rawColor("#57433047") } }),
    ] }))
    for (let step = 0; step < 48; step++) {
      if (step === 1) marker.set(rawColor("#ed324965"))
      if (step === 2) { x.set(198); y.set(196) }
      if (step > 2) {
        x.set(Math.floor(next() * (side + 12)) - 6 + 0.25)
        y.set(Math.floor(next() * (side + 12)) - 6 + 0.75)
        fill.set(step % 3 ? rawColor("#ba3e80aa") : rawColor("#00000000"))
        if (step % 4 === 0) marker.set(step % 8 ? rawColor("#187a3588") : rawColor("#00000000"))
      }
      app.tick(step * 16)
      if (step === 1 || step === 2) expect(frame.dirtyRects).toHaveLength(2)
      if (frame.dirtyRects) multi++
      expect(reference.render({ ...frame, tables: { ...frame.tables }, dirtyRect: undefined, dirtyRects: undefined })).toBeDefined()
      expect(Buffer.compare(app.pixels(), reference.readPixels()), `step ${step}`).toBe(0)
    }
    expect(multi).toBeGreaterThan(30)
    expect(submitted).toBe(48)
  } finally { reference.dispose(); app.scene.dispose() }
})

test("adjacent, overlapping and fragmented updates agree with a full surface", () => {
  const side = 256
  const app = fixture(1, side)
  const reference = Presenter.createOffscreen()
  const cluster = signal(rawColor("#158b56bb")), scattered = signal(rawColor("#fcba3180"))
  let frame!: RenderFrame
  const submit = app.presenter.render.bind(app.presenter)
  app.presenter.render = next => { frame = next; return submit(next) }
  try {
    app.scene.update(() => Layers({ width: side, height: side, alignment: "topStart", children: [
      ...Array.from({ length: 256 }, (_, i) => Rect({ width: 6, height: 6, style: { fill: scattered },
        transform: { translateX: (i % 16) * 16, translateY: Math.floor(i / 16) * 16 } })),
      ...[0, 8, 12, 240].map(translateX => Rect({ width: 8, height: 12, style: { fill: cluster },
        transform: { translateX, translateY: 6 } })),
    ] }))
    for (let step = 0; step < 5; step++) {
      if (step % 2) cluster.set(step === 1 ? rawColor("#00000000") : rawColor("#99132580"))
      else if (step) scattered.set(step === 2 ? rawColor("#67347640") : rawColor("#00000000"))
      app.tick(16 * step)
      if (step % 2) expect(frame.dirtyRects).toHaveLength(2)
      else expect(frame.dirtyRect).toBeUndefined()
      expect(reference.render({ ...frame, tables: { ...frame.tables }, dirtyRect: undefined, dirtyRects: undefined })).toBeDefined()
      expect(Buffer.compare(app.pixels(), reference.readPixels()), `step ${step}`).toBe(0)
    }
  } finally { reference.dispose(); app.scene.dispose() }
})

test.each([1, 1.25, 2])("local backdrop replay matches full pixels through successive edits at %px", scale => {
  const side = 309
  const app = fixture(scale, side)
  const reference = Presenter.createOffscreen()
  const [color, setColor] = createSignal<Color>("#ff2010")
  const [upper, setUpper] = createSignal<Color>("#1020ff")
  const sigma = signal(2.7)
  try {
    app.scene.update(() => Layers({ width: side, height: side, alignment: "topStart", children: [
      Rect({ width: side, height: side, draw(canvas) {
        for (let i = 0; i < side; i += 7) canvas.fillRect(i, 0, 4, side, i % 2 ? "#66245a" : "#1b6584")
      } }),
      Rect({ width: 12, height: 14, transform: { translateX: 56, translateY: 62 }, get style() { return { fill: color() } } }),
      Rect({ width: 8, height: 11, transform: { translateX: 271, translateY: 249 }, get style() { return { fill: rawColor(color()) } } }),
      Rect({ width: side, height: side, style: { backdropEffect: { name: "blur", params: { blur: 2.25 } } } }),
      Rect({ width: 91, height: 87, transform: { translateX: 43, translateY: 42 },
        style: { radius: 19, backdropEffect: { name: "glass", params: { blur: sigma, refraction: 32, vibrancy: 1.2 } } } }),
      Rect({ width: 6, height: 9, transform: { translateX: 72, translateY: 65 }, get style() { return { fill: upper() } } }),
    ] }))
    for (let i = 0; i < 13; i++) {
      if (i === 2) sigma.set(0)
      // At 1x this changes the shared horizontal allocation from 160 to 192 texels.
      // Normalized sampling changes three far-away channels even though only the glass changed.
      else if (i === 7) sigma.set(1.25)
      else if (i % 3 === 0 && i) setUpper(i % 2 ? "#ef9924" : "#20619a")
      else if (i) setColor((["#18a370", "#2058fd", "#d95398", "#ff2010"] as const)[i % 4])
      app.tick(i * 16)
      const frame = app.submitted
      if (i === 1) {
        expect(frame.dirtyRect).toBeDefined()
        expect(frame.dirtyRects).toHaveLength(2)
        expect(frame.dirtyRects!.every(r => r.width < 30)).toBe(true)
      }
      expect(reference.render({ ...frame, batches: [...frame.batches], tables: { ...frame.tables }, dirtyRect: undefined, dirtyRects: undefined })).toBeDefined()
      expect(Buffer.compare(app.pixels(), reference.readPixels()), `scale ${scale}, frame ${i}`).toBe(0)
    }
  } finally { reference.dispose(); app.scene.dispose() }
})

test.each([1, 1.25])("a stable out-painted overlay samples only changing content and matches full pixels at %px", scale => {
  const bounds = { x: -17.5, y: -11.25, width: 349, height: 341 }
  const app = fixture(scale, 309, bounds)
  const reference = Presenter.createOffscreen({ layered: true })
  const [fill, setFill] = createSignal<Color>("#e1412e")
  try {
    app.scene.update(() => [
      Rect({ width: 15, height: 19, transform: { translateX: 75, translateY: 61 }, get style() { return { fill: fill() } } }),
      Rect({ width: 13, height: 11, transform: { translateX: 261, translateY: 234 }, get style() { return { fill: rawColor(fill()) } } }),
      Overlay({ open: true, backdropClass: blurBackdropClass(3.25), placement: { kind: "point", x: 60, y: 40 }, width: 75,
        style: { fill: "#50403042", radius: 7 }, children: Rect({ height: 35 }) }),
    ])
    for (let i = 0; i < 8; i++) {
      if (i) setFill(i % 2 ? "#295aff" : "#e1412e")
      app.tick(16 * i)
      const frame = app.submitted
      if (i) {
        expect(frame.contentDirty).toBe(true)
        expect(frame.overlay?.dirty).toBe(false)
        expect(frame.dirtyRects).toHaveLength(2)
      }
      expect(reference.render({ ...frame, tables: { ...frame.tables }, dirtyRect: undefined, dirtyRects: undefined, contentDirty: true,
        overlay: { ...frame.overlay!, batches: [...frame.overlay!.batches], dirty: true } })).toBeDefined()
      expect(Buffer.compare(app.pixels(), reference.readPixels())).toBe(0)
      expect(Buffer.compare(app.presenter.readOverlayPixels(), reference.readOverlayPixels()), `frame ${i}`).toBe(0)
    }
  } finally { reference.dispose(); app.scene.dispose() }
})

test("successive backdrops sample the cropped opacity surface in its own coordinates", () => {
  const app = fixture(1, 96)
  const [opacity, setOpacity] = createSignal(0.5)
  const children = () => [
    Rect({ sizing: "matchParent", draw(canvas) {
      canvas.fillRect(0, 0, 32, 48, "#ff0000")
      canvas.fillRect(32, 0, 32, 48, "#0000ff")
    } }),
    Rect({ width: 16, height: 8, alignSelf: "start", transform: { translateY: 9 }, style: { backdropEffect: { name: "blur", params: { blur: 3 } } } }),
    Rect({ width: 20, height: 12, alignSelf: "end", transform: { translateY: -9 }, style: { backdropEffect: { name: "blur", params: { blur: 4 } } } }),
  ]
  try {
    app.scene.update(() => [
      Rect({ height: 24 }),
      Layers({ width: 64, height: 48, alignment: "center", get opacity() { return opacity() }, children: children() }),
    ])
    app.tick(0)
    for (const y of [36, 57]) {
      const [r, g, b, a] = app.pixel(31, y)
      expect(r).toBeGreaterThan(30)
      expect(b).toBeGreaterThan(30)
      expect(Math.abs(r + b - 128)).toBeLessThanOrEqual(2)
      expect([g, a]).toEqual([0, 255])
    }
    expectBlendedPixel(app.pixel(31, 46), [128, 0, 0, 255])
    expect(app.frames.at(-1)).toMatchObject({ compositionRenders: 1, drawCalls: 6 })
    setOpacity(0.75)
    app.tick(16)
    expect(app.frames.at(-1)).toMatchObject({ compositionRenders: 0, drawCalls: 1, layoutPasses: 0, drawCallbacks: 0 })
    expectBlendedPixel(app.pixel(31, 46), [191, 0, 0, 255])
  } finally { app.scene.dispose() }
})

test("a modal blurs the window behind its panel while fading in", () => {
  const app = fixture(1, 64)
  const opacity = signal(0)
  const [backdropBlur, setBackdropBlur] = createSignal(8)
  try {
    app.scene.update(() => [
      Rect({ height: 64, draw(canvas) {
        canvas.fillRect(0, 0, 32, 64, "#ff0000")
        canvas.fillRect(32, 0, 32, 64, "#0000ff")
      } }),
      Overlay({ open: true, modal: true, width: 20, placement: { kind: "center" }, get backdropClass() { return blurBackdropClass(backdropBlur()) },
        opacity, style: { fill: "#00ffff" }, children: Rect({ height: 16 }) }),
    ])
    app.tick(0)
    expect(app.pixel(31, 16)).toEqual([255, 0, 0, 255])
    opacity.set(0.5)
    app.tick(16)
    const halfBlur = app.pixel(31, 16)[2]
    expect(halfBlur).toBeGreaterThan(40)
    opacity.set(1)
    app.tick(32)
    const fullBlur = app.pixel(31, 16)[2]
    expect(Math.abs(fullBlur - halfBlur * 2)).toBeLessThanOrEqual(2)
    expect(app.pixel(31, 31)).toEqual([0, 255, 255, 255])
    setBackdropBlur(0)
    app.tick(48)
    expect(app.pixel(31, 16)).toEqual([255, 0, 0, 255])
    expect(app.pixel(31, 31)).toEqual([0, 255, 255, 255])
  } finally { app.scene.dispose() }
})

test.each([1, 2])("group opacity composites overlapping children once and caches unchanged content at %dx", scale => {
  const app = fixture(scale)
  const color = signal<Color>("#0000ff")
  const [offset, setOffset] = createSignal(0)
  const [shown, setShown] = createSignal(true)
  const transition = { enter: { opacity: 0 }, appear: true, animation: { durationMs: 100, easing: "linear" as const } }
  try {
    app.scene.update(() => Show({ get when() { return shown() }, get children() {
      return ScrollView({ width: 24, height: 16, get offset() { return offset() }, onScroll: setOffset, transition, children: [
        Rect({ height: 24, draw(canvas) {
          canvas.fillRect(0, 0, 16, 16, "#ff0000")
          canvas.fillRect(8, 0, 16, 16, color.get())
        } }),
      ] })
    } }))
    app.tick(0)
    expect(app.pixel(12, 4)).toEqual([0, 0, 0, 255])
    app.tick(25)
    expect(app.frames.at(-1)).toMatchObject({ compositionRenders: 1, drawCalls: 2, drawCallbacks: 0 })
    app.tick(50)
    expectBlendedPixel(app.pixel(4, 4), [128, 0, 0, 255])
    expectBlendedPixel(app.pixel(12, 4), [0, 0, 128, 255])
    expect(app.pixel(28, 4)).toEqual([0, 0, 0, 255])
    expect(app.frames.at(-1)).toMatchObject({ compositionRenders: 0, drawCalls: 1,
      layoutPasses: 0, drawCallbacks: 0, instanceWrites: 0, rectWrites: 0, anchorWrites: 0, orderWrites: 0 })
    color.set("#00ff00")
    app.tick(50)
    expectBlendedPixel(app.pixel(12, 4), [0, 128, 0, 255])
    expect(app.frames.at(-1)).toMatchObject({ compositionRenders: 1, drawCallbacks: 1 })
    setOffset(8)
    app.tick(50)
    expect(app.pixel(12, 12)).toEqual([0, 0, 0, 255])
    expect(app.frames.at(-1)!.compositionRenders).toBe(1)
    app.resize(40)
    app.tick(50)
    expectBlendedPixel(app.pixel(4, 4), [128, 0, 0, 255])
    app.tick(100)
    expect(app.frames.at(-1)).toMatchObject({ compositionRenders: 0, drawCalls: 1 })
    expect(app.pixel(12, 4)).toEqual([0, 255, 0, 255])
    // Removing a view at full opacity starts a retained exit; cleanup still waits for its tracks.
    setShown(false)
    app.tick(110)
    app.tick(160)
    expectBlendedPixel(app.pixel(12, 4), [0, 128, 0, 255])
    app.tick(210)
    expect(app.pixel(12, 4)).toEqual([0, 0, 0, 255])
  } finally { app.scene.dispose() }
})

test("nested group opacity multiplies composited surfaces and retains paint order", () => {
  const app = fixture(1)
  const transition = { enter: { opacity: 0 }, appear: true, animation: { durationMs: 100, easing: "linear" as const } }
  const nested = (children: Child) => Col({ width: 16, height: 16, transition, children })
  try {
    app.scene.update(() => nested(nested(Rect({ height: 16, style: { fill: "#ffffff" } }))))
    app.tick(0)
    app.tick(50)
    const [r, g, b, a] = app.pixel(4, 4)
    expect(r).toBeWithin(63, 65)
    expect([g, b, a]).toEqual([r, r, 255])
    expect(app.frames.at(-1)).toMatchObject({ compositionRenders: 2, drawCalls: 3 })
    app.tick(75)
    expect(app.pixel(4, 4)[0]).toBeWithin(142, 145)
  } finally { app.scene.dispose() }
})

test("overlay opacity composites its backdrop and panel together", () => {
  const app = fixture(1)
  try {
    app.scene.update(() => Overlay({ open: signal(true), width: 16, margin: 0,
      placement: { kind: "absolute", x: 0, y: 0 },
      style: { fill: "#0000ff" }, backdrop: "#ff0000", modal: true,
      transition: { enter: { opacity: 0 }, appear: true, animation: { durationMs: 100, easing: "linear" } },
      children: Rect({ height: 16 }),
    }))
    app.tick(0)
    app.tick(50)
    expectBlendedPixel(app.pixel(4, 4), [0, 0, 128, 255])
    expectBlendedPixel(app.pixel(24, 24), [128, 0, 0, 255])
    expect(app.frames.at(-1)!.compositionRenders).toBe(1)
    app.tick(75)
    expect(app.frames.at(-1)!.compositionRenders).toBe(0)
  } finally { app.scene.dispose() }
})

test.each([1, 2])("mounted opacity targets preserve overlap colours and reuse captures at %dx", scale => {
  const app = fixture(scale)
  const opacity = signal(1)
  try {
    app.scene.update(() => Col({ width: 24, height: 16, opacity,
      transition: { opacity: { durationMs: 100, easing: "linear" } },
      children: Rect({ height: 16, draw(canvas) {
        canvas.fillRect(0, 0, 16, 16, "#ff0000")
        canvas.fillRect(8, 0, 16, 16, "#0000ff")
      } }),
    }))
    app.tick(0)
    expect(app.pixel(12, 4)).toEqual([0, 0, 255, 255])
    opacity.set(0.5)
    app.tick(10)
    app.tick(60)
    expect(app.frames.at(-1)!.compositionRenders).toBe(1)
    app.tick(110)
    expectBlendedPixel(app.pixel(4, 4), [128, 0, 0, 255])
    expectBlendedPixel(app.pixel(12, 4), [0, 0, 128, 255])
    expect(app.frames.at(-1)).toMatchObject({ compositionRenders: 0, drawCalls: 1,
      layoutPasses: 0, drawCallbacks: 0, instanceWrites: 0, rectWrites: 0, anchorWrites: 0, orderWrites: 0 })
    opacity.set(0)
    app.tick(120)
    app.tick(220)
    expect(app.pixel(12, 4)).toEqual([0, 0, 0, 255])
    expect(app.frames.at(-1)).toMatchObject({ compositionRenders: 0, drawCalls: 0 })
  } finally { app.scene.dispose() }
})

test("mounted affine targets move cached content while keeping its natural layout", () => {
  const app = fixture(1)
  const scale = signal(1)
  const rotation = signal(0)
  const x = signal(0)
  try {
    app.scene.update(() => Rect({ width: 16, height: 16, style: { fill: "#ff0000" },
      transform: { scale, rotation, translateX: x, origin: { x: 0, y: 0 } },
      transition: { transform: { durationMs: 100, easing: "linear" } },
    }))
    app.tick(0)
    expect(app.pixel(4, 4)).toEqual([255, 0, 0, 255])
    batch(() => { scale.set(0.5); rotation.set(Math.PI / 2); x.set(16) })
    app.tick(10)
    app.tick(110)
    expect(app.pixel(12, 4)).toEqual([255, 0, 0, 255])
    expect(app.pixel(4, 4)).toEqual([0, 0, 0, 255])
    expect(app.pixel(12, 12)).toEqual([0, 0, 0, 255])
    expect(app.frames.at(-1)).toMatchObject({ layoutPasses: 0, drawCallbacks: 0, instanceWrites: 0, rectWrites: 0, orderWrites: 0 })
  } finally { app.scene.dispose() }
})

test("mounted overlay targets fade the panel and backdrop as one group", () => {
  const app = fixture(1)
  const opacity = signal(1)
  try {
    app.scene.update(() => Overlay({ open: signal(true), width: 16, margin: 0,
      placement: { kind: "absolute", x: 0, y: 0 }, style: { fill: "#0000ff" }, backdrop: "#ff0000",
      opacity, transition: { opacity: { durationMs: 100, easing: "linear" } }, children: Rect({ height: 16 }),
    }))
    app.tick(0)
    opacity.set(0.5)
    app.tick(10)
    app.tick(60)
    app.tick(110)
    expectBlendedPixel(app.pixel(4, 4), [0, 0, 128, 255])
    expectBlendedPixel(app.pixel(24, 24), [128, 0, 0, 255])
    expect(app.frames.at(-1)).toMatchObject({ compositionRenders: 0, drawCallbacks: 0, layoutPasses: 0 })
  } finally { app.scene.dispose() }
})

test("a moving composition retains its bounded capture on opacity changes and tracks its own ink", () => {
  const app = fixture(1, 256)
  const opacity = signal(0.5)
  const translateX = signal(0)
  const magnification = signal(1)
  const rotation = signal(0)
  try {
    app.scene.update(() => Col({ width: 256, height: 256, contentOffset: () => ({ x: 34, y: 50 }), children: [
      Col({ width: 24, height: 16, opacity, transform: { translateX, scale: magnification, rotation },
        children: Rect({ height: 16, draw(canvas) {
          canvas.fillRect(0, 0, 16, 16, "#ff0000")
          canvas.fillRect(8, 0, 16, 16, "#0000ff")
        } }),
      }),
      ...Array.from({ length: 128 }, () => Rect({ width: 128, height: 1, style: { fill: "#003300" } })),
    ] }))
    app.tick(0)
    expectBlendedPixel(app.pixel(38, 54), [128, 0, 0, 255])
    expectBlendedPixel(app.pixel(46, 54), [0, 0, 128, 255])
    expect(app.pixel(4, 4)).toEqual([0, 0, 0, 255])
    const scope = app.submitted.batches[0]!.composition!
    expect(scope.measure!()).toEqual({ x: 34, y: 50, width: 24, height: 16 })
    const revision = scope.revision
    expect(app.frames.at(-1)).toMatchObject({
      compositionRenders: 1, compositionTextureBytes: 32 * 32 * 4, compositionBoundsItemsScanned: 0,
    })
    opacity.set(0.25)
    app.tick(10)
    expectBlendedPixel(app.pixel(38, 54), [64, 0, 0, 255])
    expect(app.submitted.batches[0]!.composition).toBe(scope)
    expect(scope.revision).toBe(revision)
    expect(app.frames.at(-1)).toMatchObject({ compositionRenders: 0, compositionBoundsItemsScanned: 0 })
    translateX.set(32)
    app.tick(20)
    expectBlendedPixel(app.pixel(70, 54), [64, 0, 0, 255])
    expect(scope.measure!()).toEqual({ x: 66, y: 50, width: 24, height: 16 })
    expect(app.pixel(38, 54)).toEqual([0, 0, 0, 255])
    expect(app.frames.at(-1)).toMatchObject({ compositionTextureBytes: 32 * 32 * 4, compositionBoundsItemsScanned: 0,
      compositionRenders: 1, layoutPasses: 0, drawCallbacks: 0, instanceWrites: 0 })
    batch(() => { magnification.set(0.5); rotation.set(Math.PI / 2) })
    app.tick(30)
    expectBlendedPixel(app.pixel(80, 54), [64, 0, 0, 255])
    expectBlendedPixel(app.pixel(78, 58), [0, 0, 64, 255])
    expect(app.frames.at(-1)).toMatchObject({ compositionBoundsItemsScanned: 0, layoutPasses: 0, drawCallbacks: 0 })
    app.resize(128)
    app.tick(40)
    expectBlendedPixel(app.pixel(80, 54), [64, 0, 0, 255])
  } finally { app.scene.dispose() }
})

test("nested bounded captures retain overflowing descendants and composite relative to their parent's origin", () => {
  const app = fixture(1, 256)
  const outer = signal(0.5)
  const inner = signal(0.5)
  try {
    app.scene.update(() => Col({ contentOffset: () => ({ x: 34, y: 50 }), children:
      Col({ width: 16, height: 16, clip: false, opacity: outer, children: [
        Rect({ width: 8, height: 8, style: { fill: "#ff0000" } }),
        Col({ width: 8, height: 8, contentOffset: () => ({ x: 32, y: 24 }), children:
          Col({ width: 8, height: 8, opacity: inner,
            children: Rect({ height: 8, style: { fill: "#ffffff" } }),
          }),
        }),
      ] }),
    }))
    app.tick(0)
    expectBlendedPixel(app.pixel(38, 54), [128, 0, 0, 255])
    expectBlendedPixel(app.pixel(70, 86), [64, 64, 64, 255])
    expect(app.pixel(54, 70)).toEqual([0, 0, 0, 255])
    expect(app.frames.at(-1)!.compositionTextureBytes).toBe((48 * 48 + 16 * 16) * 4)
    outer.set(0.75)
    app.tick(10)
    expectBlendedPixel(app.pixel(70, 86), [96, 96, 96, 255])
    expect(app.frames.at(-1)).toMatchObject({ compositionRenders: 0, compositionBoundsItemsScanned: 0 })
    inner.set(0.25)
    app.tick(20)
    expectBlendedPixel(app.pixel(70, 86), [48, 48, 48, 255])
    expect(app.frames.at(-1)!.compositionRenders).toBe(2)
  } finally { app.scene.dispose() }
})

test("a clipped composition retains viewport bounds and emits only visible rows across scroll", () => {
  const app = fixture(1, 256)
  const [offset, setOffset] = createSignal(0)
  try {
    app.scene.update(() => ScrollView({ width: 64, height: 32, get offset() { return offset() }, onScroll: setOffset, opacity: 0.5, children:
      Array.from({ length: 200 }, (_, index) => Rect({ height: 1, style: { fill: index % 2 ? "#0000ff" : "#ff0000" } })),
    }))
    app.tick(0)
    expectBlendedPixel(app.pixel(4, 4), [128, 0, 0, 255])
    const scope = app.submitted.batches[0]!.composition!
    const revision = scope.revision
    function expectViewportCapture() {
      const batches = app.submitted.batches
      expect(batches).toHaveLength(1)
      expect(batches[0]!.composition).toBe(scope)
      expect(batches[0]!.count).toBe(32)
      expect(scope.measure!()).toEqual({ x: 0, y: 0, width: 64, height: 32 })
      // A one-pixel guard rounds the right and bottom edges up to 16-pixel tiles.
      expect(app.frames.at(-1)).toMatchObject({
        compositionBoundsItemsScanned: 0, compositionRenders: 1, compositionTextureBytes: 80 * 48 * 4,
      })
    }
    expectViewportCapture()
    setOffset(1)
    app.tick(10)
    expectBlendedPixel(app.pixel(4, 4), [0, 0, 128, 255])
    expectViewportCapture()
    expect(scope.revision).toBeGreaterThan(revision)
    expect(app.frames.at(-1)).toMatchObject({ anchorWrites: 1, drawCallbacks: 0, layoutPasses: 0 })
  } finally { app.scene.dispose() }
})

test.each([1, 1.25, 2])("bounded captures preserve rotated clips at fractional positions and %dx scale", scale => {
  const app = fixture(scale, 256)
  const opacity = signal(1)
  try {
    app.scene.update(() => Col({ contentOffset: () => ({ x: 53.25, y: 27.5 }), children:
      ScrollView({ width: 48, height: 32, offset: 8, children:
        Col({ width: 48, height: 64, clip: true, opacity, transform: { rotation: Math.PI / 5 },
          children: Rect({ height: 96, style: { fill: "#ffffff", radius: 5 } }),
        }),
      }),
    }))
    app.tick(0)
    const opaque = app.pixels()
    opacity.set(0.5)
    app.tick(10)
    const faded = app.pixels()
    let difference = 0
    let mismatch: unknown
    let visible = 0
    for (let offset = 0; offset < faded.length; offset += 4) {
      visible += Number(opaque[offset] > 0)
      for (let channel = 0; channel < 3; channel++) {
        const delta = Math.abs(faded[offset + channel] - Math.round(opaque[offset + channel] * 0.5))
        if (delta > difference) {
          difference = delta
          mismatch = { x: (offset / 4) % (256 * scale), y: Math.floor(offset / 4 / (256 * scale)),
            opaque: opaque[offset + channel], faded: faded[offset + channel] }
        }
      }
    }
    expect(visible).toBeGreaterThan(100)
    if (difference > 1) throw new Error(`Capture pixels differ at ${scale}x: ${JSON.stringify(mismatch)}`)
    expect(difference).toBeLessThanOrEqual(1)
    expect(app.frames.at(-1)!.compositionTextureBytes).toBeLessThan(faded.length / 8)
  } finally { app.scene.dispose() }
})

test("a changed ancestor clip invalidates cached descendants even when their placements stay fixed", () => {
  const app = fixture(1)
  const transition = { enter: { opacity: 0 }, appear: true, animation: { durationMs: 100, easing: "linear" as const } }
  const [height, setHeight] = createSignal(16)
  try {
    app.scene.update(() => ScrollView({ width: 24, get height() { return height() }, children:
      Col({ width: 24, height: 32, transition, children: Rect({ height: 32, style: { fill: "#0000ff" } }) }),
    }))
    app.tick(0)
    app.tick(50)
    expectBlendedPixel(app.pixel(4, 12), [0, 0, 128, 255])
    setHeight(8)
    app.tick(50)
    expectBlendedPixel(app.pixel(4, 4), [0, 0, 128, 255])
    expect(app.pixel(4, 12)).toEqual([0, 0, 0, 255])
    expect(app.frames.at(-1)!.compositionRenders).toBe(1)
  } finally { app.scene.dispose() }
})

test.each([1, 2])("incremental presentation matches remounts through nested fades and backdrop isolation at %dx", scale => {
  const live = fixture(scale, 96)
  const fresh = fixture(scale, 96)
  const outer = signal(0.75), inner = signal(0.5)
  const view = (retained: boolean) => {
    const parent = outer.get(), child = inner.get()
    return Layers({ width: 96, height: 96, alignment: "center", children: [
      Rect({ width: 96, height: 96, draw(canvas) {
        canvas.fillRect(0, 0, 48, 96, "#ff0000")
        canvas.fillRect(48, 0, 48, 96, "#0000ff")
      } }),
      Layers({ width: 32, height: 32, alignment: "center",
        get opacity() { return retained ? outer.get() : parent },
        children: [
          Rect({ width: 32, height: 32, style: { backdropEffect: { name: "blur", params: { blur: 3 } } } }),
          Rect({ width: 24, height: 12, opacity: retained ? inner : child,
            style: { fill: "#00ff00", shadow: { blur: 4, offsetX: 4, color: "#00000080" } } }),
        ],
      }),
      Rect({ width: 8, height: 8, style: { fill: "#ffffff" } }),
    ] })
  }
  try {
    live.scene.update(() => view(true))
    let now = 0
    const states = [0.75, 0.25, 0, 0.5, 1, 0.75]
    for (const [i, a] of states.entries()) {
      for (const b of i % 2 ? states : [...states].reverse()) {
        batch(() => { outer.set(a); inner.set(b) })
        fresh.scene.update(() => view(false))
        live.tick(now)
        fresh.tick(now)
        expect(Buffer.compare(live.pixels(), fresh.pixels()), `parent ${a}, child ${b}`).toBe(0)
        now += 16
      }
    }
  } finally { live.scene.dispose(); fresh.scene.dispose() }
})
