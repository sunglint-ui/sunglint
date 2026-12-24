import { expect, test } from "bun:test"
import {
  Canvas, CanvasLayer, Col, LazyList, Rect, Row, ScrollView, createSignal, defineCustomPass, signal, type Color,
} from "@sunglint/ui"
import { darkTheme } from "@sunglint/tailwind"
import { createScene, type FrameStats } from "@sunglint/ui/host"
import { Presenter } from "./gpu-backend"

const unsupported = () => { throw new Error("Unexpected text or input operation") }
const noop = () => {}

test("shared scene draws ordered batches, clipping and anchor updates through the native presenter", () => {
  const presenter = Presenter.createOffscreen()
  try {
    const texture = { id: presenter.uploadTexture(1, 1, Uint8Array.of(0, 128, 0, 128)), references: 0 }
    const image = {
      vector: false, references: 0,
      acquire(box: { x: number; y: number; width: number; height: number }) {
        texture.references++
        return { box, texture }
      },
    }
    const frames: FrameStats[] = []
    const [offset, setOffset] = createSignal(0)
    const fill = signal<Color>("#ff000080")
    let pending: ((now: number) => void) | undefined
    let width = 32
    const scene = createScene({
      viewport: () => ({ width, height: 24, scale: 2 }),
      requestFrame(callback) {
        expect(pending).toBeUndefined()
        pending = callback
        return () => { pending = undefined }
      },
      presenter,
      text: { measureText: unsupported, wrapEditorText: unsupported, prepareText: unsupported, prepareParagraph: unsupported, clearCache: noop },
      lineTextures: { emitText: unsupported, emitTextLine: unsupported, emitParagraph: unsupported, prune: noop, dispose: noop },
      imageTextures: { image: () => image, svg: unsupported, prune: noop, dispose: () => presenter.releaseTexture(texture.id) },
      connectInput: () => ({
        focus: { register: () => ({ focus: noop, blur: noop, focused: false }), hasTarget: () => false, remove: noop, reconcile: noop, dispose: noop },
        pointer: { reconcile: noop, dispose: noop }, viewHost: unsupported, openLink: unsupported,
      }),
      theme: { get: () => ({ ...darkTheme, colors: { ...darkTheme.colors, background: "#000000" } }) },
      onFrame: frame => frames.push(frame),
      onError: error => { throw error },
    })
    const tick = (now: number) => {
      const callback = pending
      pending = undefined
      if (!callback) throw new Error("Expected a scheduled native frame")
      callback(now)
    }
    const pixel = (pixels: Uint8Array, x: number, y: number) => {
      const start = (y * 2 * width * 2 + x * 2) * 4
      return [...pixels.subarray(start, start + 4)]
    }

    try {
      scene.update(() => Col({ children: [
        Rect({ height: 6, style: { fill: "#0000ff" }, draw: canvas => canvas.fillRect(4, 1, 6, 4, fill.get()) }),
        ScrollView({ width: 16, height: 8, get offset() { return offset() }, onScroll: setOffset, children: [
          Rect({ height: 5, style: { fill: "#ff0000" } }),
          Rect({ height: 5, style: { fill: "#0000ff" }, draw: (canvas, size) => {
            canvas.drawImage("test-image", 0, 0, size.width, size.height, "fill")
          } }),
          Rect({ height: 7, style: { fill: "#ffff00" } }),
        ] }),
        Rect({ width: 12, height: 6, style: { fill: "#ffffff", radius: 2 } }),
      ] }))
      tick(0)
      const initial = presenter.readPixels()
      expect(initial.length).toBe(64 * 48 * 4)
      expect(pixel(initial, 2, 2)).toEqual([0, 0, 255, 255])
      expect(pixel(initial, 6, 3)).toEqual([128, 0, 127, 255])
      expect(pixel(initial, 8, 8)).toEqual([255, 0, 0, 255])
      expect(pixel(initial, 8, 12)).toEqual([0, 128, 127, 255])
      expect(pixel(initial, 14, 16)).toEqual([0, 0, 0, 255])
      expect(pixel(initial, 6, 16)).toEqual([255, 255, 255, 255])
      expect(frames[0]).toMatchObject({ drawCalls: 3, textureUploads: 1, textureUploadBytes: 4 })
      expect(pending).toBeUndefined()

      // Scroll within the same visible set. Only the anchor moves.
      setOffset(1)
      tick(8)
      expect(frames[1]).toMatchObject({
        anchorWrites: 1, orderWrites: 0, rectWrites: 0, instanceWrites: 0, drawCallbacks: 0,
        batchRebuilds: 0, batchItemsScanned: 0, batchRebuildMs: 0, textureUploadBytes: 0,
      })
      expect(pixel(presenter.readPixels(), 8, 10)).toEqual([0, 128, 127, 255])

      // Crossing a culling boundary replaces red + blue with blue + yellow.
      // Scrolling keeps the GPU slots of nodes that stay visible: yellow reuses the slot red gave up, and only the
      // paint order of the three visible quads (blue, its image, yellow) shifts.
      setOffset(5)
      tick(16)
      expect(frames[2]).toMatchObject({
        anchorWrites: 1, orderWrites: 3, instanceWrites: 1, rectWrites: 1, drawCallbacks: 0, layoutPasses: 0, textureUploadBytes: 0,
        batchRebuilds: 0, batchItemsScanned: 0, batchRebuildMs: 0,
        dirtyRect: { x: 0, y: 6, width: 16, height: 8 },
      })
      const scrolled = presenter.readPixels()
      expect(pixel(scrolled, 8, 8)).toEqual([0, 128, 127, 255])
      expect(pixel(scrolled, 8, 12)).toEqual([255, 255, 0, 255])
      expect(pixel(scrolled, 14, 16)).toEqual([0, 0, 0, 255])

      // Submit two updates without waiting for either GPU frame before staging the next one.
      fill.set("#00ff00")
      tick(32)
      fill.set("#ffffff")
      tick(48)
      expect(frames[4]).toMatchObject({ drawCallbacks: 1, instanceWrites: 1, layoutPasses: 0, anchorWrites: 0 })
      expect(pixel(presenter.readPixels(), 6, 3)).toEqual([255, 255, 255, 255])

      width = 40
      scene.requestFrame()
      tick(64)
      expect(presenter.readPixels().length).toBe(80 * 48 * 4)
      expect(pending).toBeUndefined()
    } finally {
      scene.dispose()
    }
  } finally {
    presenter.dispose()
  }
})

test.each([1, 2])("shared transforms clip rotated content exactly at %dx", scale => {
  const presenter = Presenter.createOffscreen()
  const side = 64
  let pending: ((now: number) => void) | undefined
  const frames: FrameStats[] = []
  const scene = createScene({
    presenter,
    viewport: () => ({ width: side, height: side, scale }),
    requestFrame(callback) { pending = callback; return () => { pending = undefined } },
    text: { measureText: unsupported, wrapEditorText: unsupported, prepareText: unsupported, prepareParagraph: unsupported, clearCache: noop },
    lineTextures: { emitText: unsupported, emitTextLine: unsupported, emitParagraph: unsupported, prune: noop, dispose: noop },
    imageTextures: { image: unsupported, svg: unsupported, prune: noop, dispose: noop },
    connectInput: () => ({
      focus: { register: unsupported, hasTarget: () => false, remove: noop, reconcile: noop, dispose: noop },
      pointer: { reconcile: noop, dispose: noop }, viewHost: unsupported, openLink: unsupported,
    }),
    theme: { get: () => ({ ...darkTheme, colors: { ...darkTheme.colors, background: "#000000" } }) },
    onFrame: frame => frames.push(frame),
    onError: error => { throw error },
  })
  const tick = (now: number) => {
    const callback = pending
    pending = undefined
    if (!callback) throw new Error("Expected a scheduled native frame")
    callback(now)
  }
  const pixel = (pixels: Uint8Array, x: number, y: number) => {
    const start = (Math.floor(y * scale) * side * scale + Math.floor(x * scale)) * 4
    return [...pixels.subarray(start, start + 4)]
  }
  try {
    scene.update(() => Col({ width: 40, height: 20, clip: true,
      transition: { enter: { rotation: Math.PI / 4, scale: 0.75 }, appear: true,
        animation: { durationMs: 100, easing: "linear" } },
      children: Rect({ height: 40, style: { fill: "#ff0000" } }),
    }))
    tick(0)
    const first = presenter.readPixels()
    expect(pixel(first, 20, 20)).toEqual([255, 0, 0, 255])
    expect(pixel(first, 15, 25)).toEqual([0, 0, 0, 255])
    tick(50)
    expect(frames.at(-1)).toMatchObject({ layoutPasses: 0, drawCallbacks: 0, instanceWrites: 0, rectWrites: 0, orderWrites: 0 })
    expect(frames.at(-1)!.anchorWrites).toBeGreaterThan(0)
    tick(100)
    expect(pixel(presenter.readPixels(), 20, 10)).toEqual([255, 0, 0, 255])
    expect(pending).toBeUndefined()
  } finally {
    scene.dispose()
  }
})

test.each([1, 2])("rounded fills and thin borders antialias diagonals at %dx", scale => {
  const presenter = Presenter.createOffscreen()
  const side = 40
  let pending: ((now: number) => void) | undefined
  const scene = createScene({
    presenter,
    viewport: () => ({ width: 3 * side, height: side, scale }),
    requestFrame(callback) {
      pending = callback
      return () => { pending = undefined }
    },
    text: { measureText: unsupported, wrapEditorText: unsupported, prepareText: unsupported, prepareParagraph: unsupported, clearCache: noop },
    lineTextures: { emitText: unsupported, emitTextLine: unsupported, emitParagraph: unsupported, prune: noop, dispose: noop },
    imageTextures: { image: unsupported, svg: unsupported, prune: noop, dispose: noop },
    connectInput: () => ({
      focus: { register: unsupported, hasTarget: () => false, remove: noop, reconcile: noop, dispose: noop },
      pointer: { reconcile: noop, dispose: noop }, viewHost: unsupported, openLink: unsupported,
    }),
    theme: { get: () => ({ ...darkTheme, colors: { ...darkTheme.colors, background: "#000000" } }) },
    onError: error => { throw error },
  })
  try {
    const border = { color: "#ffffff", width: 1 } as const
    scene.update(() => Row({ children: [
      Rect({ width: side, height: side, style: { fill: "#ffffff", radius: 12.5 } }),
      Rect({ width: side, height: side, style: { border, radius: 13.5 } }),
      Rect({ width: side, height: side, style: { border, borderTop: border, radius: 13.5 } }),
    ] }))
    pending!(0)
    const pixels = presenter.readPixels()
    const red = (x: number, y: number) => pixels[(y * 3 * side * scale + x) * 4]
    const diagonal = scale === 1 ? 3 : 7
    // At the diagonal the distance changes on both axes, so its fwidth is about sqrt(2) device pixels.
    const fill = scale === 1 ? 86 : 175
    expect(Math.abs(red(diagonal, diagonal) - fill)).toBeLessThanOrEqual(8)
    const uniformBorder = red(diagonal + (side + 1) * scale, diagonal + scale)
    const sideBorder = red(diagonal + (2 * side + 1) * scale, diagonal + scale)
    expect(Math.abs(uniformBorder - (255 - fill))).toBeLessThanOrEqual(8)
    expect(Math.abs(sideBorder - uniformBorder)).toBeLessThanOrEqual(2)
  } finally {
    scene.dispose()
  }
})

test.each([1, 1.25, 2])("a rounded border preserves the outer coverage of its fill at %dx", scale => {
  const presenter = Presenter.createOffscreen()
  const width = 40
  const height = 24
  const pixelWidth = width * scale
  let pending: ((now: number) => void) | undefined
  const scene = createScene({
    presenter,
    viewport: () => ({ width: 4 * width, height, scale }),
    requestFrame(callback) {
      pending = callback
      return () => { pending = undefined }
    },
    text: { measureText: unsupported, wrapEditorText: unsupported, prepareText: unsupported, prepareParagraph: unsupported, clearCache: noop },
    lineTextures: { emitText: unsupported, emitTextLine: unsupported, emitParagraph: unsupported, prune: noop, dispose: noop },
    imageTextures: { image: unsupported, svg: unsupported, prune: noop, dispose: noop },
    connectInput: () => ({
      focus: { register: unsupported, hasTarget: () => false, remove: noop, reconcile: noop, dispose: noop },
      pointer: { reconcile: noop, dispose: noop }, viewHost: unsupported, openLink: unsupported,
    }),
    clearColor: "#00000000",
    onError: error => { throw error },
  })
  const box = { width, height }
  const radius = 10
  const fill = "#0000ff"
  try {
    for (const [frame, color] of (["#ff0000", "#ff000080"] as const).entries()) {
      const border = { width: 1, color }
      scene.update(() => Row({ children: [
        Rect({ ...box, style: { fill, radius } }),
        Rect({ ...box, style: { border, radius } }),
        Rect({ ...box, style: { fill, border, radius } }),
        Rect({ ...box, style: { border, radius }, draw: canvas => canvas.fillRect(0, 0, width, height, fill) }),
      ] }))
      pending!(frame * 16)
      const pixels = presenter.readPixels()
      const at = (x: number, y: number, column: number) => ((4 * y + column) * pixelWidth + x) * 4
      const errors = [0, 0]
      let edgePixels = 0
      for (let y = 0; y < height * scale; y++) {
        for (let x = 0; x < pixelWidth; x++) {
          const fillAlpha = pixels[at(x, y, 0) + 3]
          const borderAlpha = pixels[at(x, y, 1) + 3]
          if (fillAlpha > 0 && fillAlpha < 255) edgePixels++
          for (let column = 2; column < 4; column++) {
            const offset = at(x, y, column)
            errors[column - 2] = Math.max(errors[column - 2],
              Math.abs(pixels[offset + 3] - fillAlpha),
              Math.abs(pixels[offset] - borderAlpha),
              Math.abs(pixels[offset + 2] - (fillAlpha - borderAlpha)),
            )
          }
        }
      }
      expect(edgePixels).toBeGreaterThan(0)
      expect(errors[0]).toBeLessThanOrEqual(2)
      expect(errors[1]).toBeLessThanOrEqual(2)
    }
  } finally {
    scene.dispose()
  }
})

test.each([1, 2])("per-side borders share a draw and preserve rounded joins at %dx", scale => {
  const presenter = Presenter.createOffscreen()
  const viewportWidth = 48
  const frames: FrameStats[] = []
  let pending: ((now: number) => void) | undefined
  const scene = createScene({
    presenter,
    viewport: () => ({ width: viewportWidth, height: 24, scale }),
    requestFrame(callback) {
      pending = callback
      return () => { pending = undefined }
    },
    text: { measureText: unsupported, wrapEditorText: unsupported, prepareText: unsupported, prepareParagraph: unsupported, clearCache: noop },
    lineTextures: { emitText: unsupported, emitTextLine: unsupported, emitParagraph: unsupported, prune: noop, dispose: noop },
    imageTextures: { image: unsupported, svg: unsupported, prune: noop, dispose: noop },
    connectInput: () => ({
      focus: { register: unsupported, hasTarget: () => false, remove: noop, reconcile: noop, dispose: noop },
      pointer: { reconcile: noop, dispose: noop }, viewHost: unsupported, openLink: unsupported,
    }),
    theme: { get: () => ({ ...darkTheme, colors: { ...darkTheme.colors, background: "#000000" } }) },
    onFrame: frame => frames.push(frame),
    onError: error => { throw error },
  })
  const left = signal<Color>("#0000ff")
  const pixel = (pixels: Uint8Array, x: number, y: number) => {
    const start = (y * viewportWidth * scale + x) * scale * 4
    return [...pixels.subarray(start, start + 4)]
  }
  try {
    scene.update(() => Row({ children: [
      Rect({ width: 24, height: 24, style: {
        radius: 8, border: { width: 2, color: "#ff0000" },
        borderTop: { width: 5, color: "#00ff00" },
        borderLeft: { width: 4, color: left },
        borderRight: { width: 0, color: "#ffffff" },
      } }),
      Col({ width: 24, padding: { top: 2, bottom: 3, left: 3, right: 4 }, style: { borderBottom: { width: 3, color: "#ffffff" } },
        children: Rect({ height: 12, style: { fill: "#ff00ff" } }) }),
    ] }))
    pending!(0)
    const pixels = presenter.readPixels()
    expect(pixel(pixels, 12, 1)).toEqual([0, 255, 0, 255])
    expect(pixel(pixels, 1, 12)).toEqual([0, 0, 255, 255])
    expect(pixel(pixels, 12, 23)).toEqual([255, 0, 0, 255])
    expect(pixel(pixels, 23, 12)).toEqual([0, 0, 0, 255])
    expect(pixel(pixels, 0, 0)).toEqual([0, 0, 0, 255])
    expect(pixel(pixels, 3, 3)).toEqual([0, 255, 0, 255])
    expect(pixel(pixels, 12, 12)).toEqual([0, 0, 0, 255])
    expect(pixel(pixels, 28, 6)).toEqual([255, 0, 255, 255])
    expect(pixel(pixels, 34, 15)).toEqual([255, 255, 255, 255])
    expect(frames[0]?.drawCalls).toBe(1)

    left.set("#ff00ff")
    pending!(16)
    expect(pixel(presenter.readPixels(), 1, 12)).toEqual([255, 0, 255, 255])
    expect(frames[1]).toMatchObject({ layoutPasses: 0, rectWrites: 0, orderWrites: 0, instanceWrites: 1, drawCalls: 1 })
  } finally {
    scene.dispose()
  }
})

test("dirty-rect rendering matches full frames across repaints, translations, scrolls, shadows and borders", () => {
  if (process.platform === "win32") return
  const full = Presenter.createOffscreen()
  const dirty = Presenter.createOffscreen()
  const [fill, setFill] = createSignal<Color>("#ff2244")
  const badgeFill = signal<Color>("#22cc8880")
  const [tx, setTx] = createSignal(0)
  const [ty, setTy] = createSignal(0)
  const [clippedFill, setClippedFill] = createSignal<Color>("#3366ff")
  const [scrollOffset, setScrollOffset] = createSignal(0)
  const [lazyOffset, setLazyOffset] = createSignal(0)
  const groupOffsetX = signal(0)
  const [splitPosition, setSplitPosition] = createSignal(24)
  const lazyItems = Array.from({ length: 40 }, (_, i) => i)
  const background = signal<Color>("#10141c")
  let width = 160
  let height = 120
  const buildTree = () => Col({
    padding: 8,
    gap: 6,
    children: [
      Row({
        gap: 8,
        children: [
          Rect({
            width: 44, height: 32,
            get style() {
              return {
                fill: fill(),
                radius: 8,
                border: { width: 2, color: "#ffffffaa" as const },
              }
            },
            draw: canvas => canvas.fillRect(10, 8, 24, 16, badgeFill.get(), 4),
          }),
          Rect({
            width: 34, height: 24,
            get transform() { return { translateX: tx(), translateY: ty() } },
            style: {
              fill: "#ffaa22" as const,
              radius: 6,
              shadow: { color: "#000000cc" as const, blur: 6, offsetX: 2, offsetY: 4 },
            },
          }),
        ],
      }),
      Row({
        gap: 6,
        children: [
          ScrollView({
            width: 56, height: 28,
            get offset() { return scrollOffset() },
            onScroll: setScrollOffset,
            children: [
              Rect({ width: 72, height: 20, get style() { return { fill: clippedFill(), radius: 5 } } }),
              Rect({ width: 72, height: 20, style: { fill: "#8844ff" } }),
              Rect({ width: 72, height: 20, style: { fill: "#22aacc" } }),
            ],
          }),
          LazyList({
            width: 56, height: 28,
            items: lazyItems,
            itemKey: item => item,
            estimatedItemHeight: 10,
            overscan: 20,
            get offset() { return lazyOffset() },
            onScroll: setLazyOffset,
            renderItem: item => Rect({ height: 10, style: { fill: item % 2 === 0 ? "#44aa66" : "#aa6644" } }),
          }),
        ],
      }),
      Row({
        gap: 6,
        children: [
          Col({
            width: 28, height: 20, clip: false,
            contentOffset: () => ({ x: groupOffsetX.get(), y: 0 }),
            children: [
              Rect({ width: 28, height: 20, style: { fill: "#223344", radius: 6, border: { width: 1, color: "#66aaff" } } }),
            ],
          }),
          Rect({ width: 28, height: 20, style: { fill: "#334422", radius: 6, shadow: { color: "#00000080", blur: 4 } } }),
        ],
      }),
    ],
  })

  const makeRunner = (presenter: InstanceType<typeof Presenter>) => {
    let pending: ((now: number) => void) | undefined
    const frames: FrameStats[] = []
    const scene = createScene({
      viewport: () => ({ width, height, scale: 2 }),
      requestFrame(callback) {
        pending = callback
        return () => { if (pending === callback) pending = undefined }
      },
      presenter,
      text: { measureText: unsupported, wrapEditorText: unsupported, prepareText: unsupported, prepareParagraph: unsupported, clearCache: noop },
      lineTextures: { emitText: unsupported, emitTextLine: unsupported, emitParagraph: unsupported, prune: noop, dispose: noop },
      imageTextures: { image: unsupported, svg: unsupported, prune: noop, dispose: noop },
      connectInput: () => ({
        focus: { register: () => ({ focus: noop, blur: noop, focused: false }), hasTarget: () => false, remove: noop, reconcile: noop, dispose: noop },
        pointer: { reconcile: noop, dispose: noop }, viewHost: unsupported, openLink: unsupported,
      }),
      theme: { get: () => ({ ...darkTheme, colors: { ...darkTheme.colors, background: background.get() } }) },
      onFrame: frame => frames.push(frame),
      onError: error => { throw error },
    })
    return {
      scene,
      frames,
      tick(now: number) {
        const callback = pending
        pending = undefined
        if (!callback) throw new Error("Expected a scheduled native frame")
        callback(now)
      },
    }
  }

  const ref = makeRunner(full)
  const exp = makeRunner(dirty)
  const compareFrame = (now: number) => {
    ref.scene.requestPresent()
    ref.tick(now)
    exp.tick(now)
    expect(ref.frames.at(-1)?.dirtyRect).toBeUndefined()
    expect(dirty.readPixels()).toEqual(full.readPixels())
  }

  try {
    ref.scene.update(() => buildTree())
    exp.scene.update(() => buildTree())
    compareFrame(0)
    expect(exp.frames[0]?.dirtyRect).toBeUndefined()

    // Partial repaint of rounded bordered rect with translucent inner quad.
    setFill("#2244ff")
    badgeFill.set("#ffff0060")
    compareFrame(16)
    expect(exp.frames[1]?.dirtyRect).toBeDefined()
    expect(exp.frames[1]!.dirtyRect!.width * exp.frames[1]!.dirtyRect!.height).toBeLessThan(width * height * 0.25)

    // Translation with drop shadow leaves old pixels cleanly restored and draws new shadow.
    setTx(28)
    setTy(14)
    compareFrame(32)
    expect(exp.frames[2]?.dirtyRect).toBeDefined()

    // Repaint inside clipped ScrollView.
    setClippedFill("#ff5500")
    compareFrame(48)
    expect(exp.frames.at(-1)?.dirtyRect).toBeDefined()

    // ScrollView scroll uses its clipped viewport dirty rect and stays bit-identical.
    setScrollOffset(14)
    compareFrame(56)
    expect(exp.frames.at(-1)?.dirtyRect).toEqual({ x: 8, y: 46, width: 56, height: 28 })

    // LazyList window-shift scroll (layoutPasses = 1) and within-window scroll (layoutPasses = 0) stay partial & bit-identical.
    setLazyOffset(200)
    compareFrame(60)
    expect(exp.frames.at(-1)?.layoutPasses).toBe(1)
    expect(exp.frames.at(-1)?.dirtyRect).toEqual({ x: 70, y: 46, width: 56, height: 28 })

    setLazyOffset(204)
    compareFrame(62)
    expect(exp.frames.at(-1)?.layoutPasses).toBe(0)
    expect(exp.frames.at(-1)?.dirtyRect).toEqual({ x: 70, y: 46, width: 56, height: 28 })

    // Unclipped group contentOffset move updates old + new bounds and stays bit-identical.
    groupOffsetX.set(12)
    compareFrame(63)
    expect(exp.frames.at(-1)?.dirtyRect).toBeDefined()

    // Resize falls back cleanly, then subsequent dirty-rect update stays bit-identical.
    width = 180
    height = 130
    exp.scene.requestFrame()
    compareFrame(64)
    expect(exp.frames.at(-1)?.dirtyRect).toBeUndefined()

    setTx(4)
    setTy(2)
    compareFrame(80)
    expect(exp.frames.at(-1)?.dirtyRect).toBeDefined()

    // Clear color change falls back to full clear.
    background.set("#24182c")
    compareFrame(96)
    expect(exp.frames.at(-1)?.dirtyRect).toBeUndefined()
  } finally {
    ref.scene.dispose()
    exp.scene.dispose()
  }
})

test("multi-layer Canvas renders fast-path quads, clipped inset layers, and partial crosshair updates bit-identically", () => {
  if (process.platform === "win32") return
  const full = Presenter.createOffscreen()
  const dirty = Presenter.createOffscreen()
  const cursorX = signal(20)
  const width = 160
  const height = 100

  const buildTree = () => Row({
    padding: 8,
    gap: 8,
    children: [
      Canvas({
        width: 80,
        height: 80,
        style: { fill: "#161b22", radius: 4 },
        children: [
          CanvasLayer({
            inset: 8,
            clip: true,
            draw: (ctx, size) => {
              // Fast-path polyline + circles + overflowing line that must be clipped to inset.
              ctx.drawPolyline(
                new Float32Array([0, size.height - 6, size.width * 0.5, 10, size.width, size.height - 14]),
                "#38bdf8",
                2,
              )
              ctx.fillCircle(size.width * 0.5, 10, 4, "#facc15")
              ctx.drawLine(-20, 20, size.width + 20, 20, "#22c55e", 2)
            },
          }),
          CanvasLayer({
            inset: 8,
            clip: true,
            draw: (ctx, size) => {
              const x = cursorX.get()
              ctx.drawLine(x, 0, x, size.height, "#f43f5e", 2)
            },
          }),
        ],
      }),
      Rect({ width: 56, height: 80, style: { fill: "#263248", radius: 6 } }),
    ],
  })

  const makeRunner = (presenter: InstanceType<typeof Presenter>) => {
    let pending: ((now: number) => void) | undefined
    const frames: FrameStats[] = []
    const scene = createScene({
      viewport: () => ({ width, height, scale: 2 }),
      requestFrame(callback) {
        pending = callback
        return () => { if (pending === callback) pending = undefined }
      },
      presenter,
      text: { measureText: unsupported, wrapEditorText: unsupported, prepareText: unsupported, prepareParagraph: unsupported, clearCache: noop },
      lineTextures: { emitText: unsupported, emitTextLine: unsupported, emitParagraph: unsupported, prune: noop, dispose: noop },
      imageTextures: { image: unsupported, svg: unsupported, prune: noop, dispose: noop },
      connectInput: () => ({
        focus: { register: () => ({ focus: noop, blur: noop, focused: false }), hasTarget: () => false, remove: noop, reconcile: noop, dispose: noop },
        pointer: { reconcile: noop, dispose: noop }, viewHost: unsupported, openLink: unsupported,
      }),
      theme: { get: () => darkTheme },
      onFrame: frame => frames.push(frame),
      onError: error => { throw error },
    })
    return {
      scene,
      frames,
      tick(now: number) {
        const callback = pending
        pending = undefined
        if (!callback) throw new Error("Expected a scheduled frame")
        callback(now)
      },
    }
  }

  const ref = makeRunner(full)
  const exp = makeRunner(dirty)
  try {
    ref.scene.update(() => buildTree())
    exp.scene.update(() => buildTree())
    ref.scene.requestPresent()
    ref.tick(0)
    exp.tick(0)
    expect(dirty.readPixels()).toEqual(full.readPixels())

    // Moving crosshair only dirties the thin vertical crosshair strip inside the inset plot area.
    cursorX.set(44)
    ref.scene.requestPresent()
    ref.tick(16)
    exp.tick(16)
    const rect = exp.frames.at(-1)?.dirtyRect
    expect(rect).toBeDefined()
    expect(rect!.width * rect!.height).toBeLessThan(width * height * 0.2)
    expect(dirty.readPixels()).toEqual(full.readPixels())
  } finally {
    ref.scene.dispose()
    exp.scene.dispose()
  }
})

test("Metal reports the GPU time of every finished frame", () => {
  // The Vulkan and D3D12 backends do not measure GPU time yet.
  if (process.platform !== "darwin") return
  const presenter = Presenter.createOffscreen()
  const fill = signal<Color>("#ff0000")
  let pending: ((now: number) => void) | undefined
  const scene = createScene({
    viewport: () => ({ width: 64, height: 64, scale: 2 }),
    requestFrame(callback) { pending = callback; return () => { if (pending === callback) pending = undefined } },
    presenter,
    text: { measureText: unsupported, wrapEditorText: unsupported, prepareText: unsupported, prepareParagraph: unsupported, clearCache: noop },
    lineTextures: { emitText: unsupported, emitTextLine: unsupported, emitParagraph: unsupported, prune: noop, dispose: noop },
    imageTextures: { image: unsupported, svg: unsupported, prune: noop, dispose: noop },
    connectInput: () => ({
      focus: { register: unsupported, hasTarget: () => false, remove: noop, reconcile: noop, dispose: noop },
      pointer: { reconcile: noop, dispose: noop }, viewHost: unsupported, openLink: unsupported,
    }),
    theme: { get: () => darkTheme },
    onError: error => { throw error },
  })
  try {
    scene.update(() => Rect({ height: 64, style: { fill, radius: 8 } }))
    for (let frame = 0; frame < 5; frame++) {
      fill.set(frame % 2 ? "#ff0000" : "#0000ff")
      const callback = pending
      pending = undefined
      callback!(frame * 16)
    }
    presenter.readPixels()
    const times = presenter.takeGpuFrameTimes()!
    expect(times).toHaveLength(5)
    for (const time of times) expect(time).toBeGreaterThan(0)
    expect(presenter.takeGpuFrameTimes()).toHaveLength(0)
  } finally {
    scene.dispose()
  }
})

const storageQuadPass = defineCustomPass({
  name: "native-storage-quad",
  topology: "triangle-list",
  wgsl: /* wgsl */ `
    struct PassViewport {
      origin: vec2f,
      size: vec2f,
      scale: f32,
      time: f32,
      params0: f32,
      params1: f32,
    }
    struct TintUniform {
      color: vec4f,
    }
    struct VertexOut {
      @builtin(position) pos: vec4f,
      @location(0) color: vec4f,
    }
    @group(0) @binding(0) var<uniform> vp: PassViewport;
    @group(0) @binding(1) var<uniform> tint: TintUniform;
    @group(0) @binding(2) var<storage, read> verts: array<vec4f>;

    @vertex fn vs(@builtin(vertex_index) vid: u32) -> VertexOut {
      let v = verts[vid];
      var out: VertexOut;
      out.pos = vec4f(v.xy, 0.0, 1.0);
      out.color = vec4f(tint.color.rgb * vp.params0, tint.color.a);
      return out;
    }

    @fragment fn fs(in: VertexOut) -> @location(0) vec4f {
      return in.color;
    }
  `,
})

const computeToVertexPass = defineCustomPass({
  name: "native-compute-to-vertex",
  topology: "triangle-list",
  wgsl: /* wgsl */ `
    struct PassViewport {
      origin: vec2f,
      size: vec2f,
      scale: f32,
      time: f32,
      params0: f32,
      params1: f32,
    }
    struct VertexOut {
      @builtin(position) pos: vec4f,
      @location(0) color: vec4f,
    }
    @group(0) @binding(0) var<uniform> vp: PassViewport;
    @group(0) @binding(2) var<storage, read> dataIn: array<vec4f>;
    @group(0) @binding(4) var<storage, read_write> rwOut: array<vec4f>;

    @compute @workgroup_size(1)
    fn cs(@builtin(global_invocation_id) gid: vec3u) {
      if (gid.x == 0u) {
        rwOut[0] = vec4f(0.0, vp.params0, 1.0, 1.0);
      }
    }

    @vertex fn vs(@builtin(vertex_index) vid: u32) -> VertexOut {
      var positions = array<vec2f, 3>(
        vec2f(-1.0, -1.0),
        vec2f(3.0, -1.0),
        vec2f(-1.0, 3.0),
      );
      var out: VertexOut;
      out.pos = vec4f(positions[vid], 0.0, 1.0);
      out.color = dataIn[0];
      return out;
    }

    @fragment fn fs(in: VertexOut) -> @location(0) vec4f {
      return in.color;
    }
  `,
})

test("native runtime WGSL custom pass renders with storage buffers, uniforms, scissor clipping and Z-ordered CanvasLayer overlay", () => {
  const presenter = Presenter.createOffscreen()
  const width = 64
  const height = 48
  const scale = 2
  let pending: ((now: number) => void) | undefined
  const scene = createScene({
    viewport: () => ({ width, height, scale }),
    requestFrame(callback) { pending = callback; return () => { if (pending === callback) pending = undefined } },
    presenter,
    text: { measureText: unsupported, wrapEditorText: unsupported, prepareText: unsupported, prepareParagraph: unsupported, clearCache: noop },
    lineTextures: { emitText: unsupported, emitTextLine: unsupported, emitParagraph: unsupported, prune: noop, dispose: noop },
    imageTextures: { image: unsupported, svg: unsupported, prune: noop, dispose: noop },
    connectInput: () => ({
      focus: { register: unsupported, hasTarget: () => false, remove: noop, reconcile: noop, dispose: noop },
      pointer: { reconcile: noop, dispose: noop }, viewHost: unsupported, openLink: unsupported,
    }),
    theme: { get: () => ({ ...darkTheme, colors: { ...darkTheme.colors, background: "#000000" } }) },
    onError: error => { throw error },
  })
  const pixel = (pixels: Uint8Array, lx: number, ly: number) => {
    const px = Math.floor(lx * scale)
    const py = Math.floor(ly * scale)
    const i = (py * width * scale + px) * 4
    return [pixels[i], pixels[i + 1], pixels[i + 2], pixels[i + 3]]
  }
  const verts = presenter.createStorageBuffer(6 * 4 * 4)
  const uniform = presenter.createStorageBuffer(16)
  // Oversized full-clip-space triangle pair covering the entire pass viewport.
  const quadVerts = new Float32Array([
    -1, -1, 0, 0,
     1, -1, 0, 0,
     1,  1, 0, 0,
    -1, -1, 0, 0,
     1,  1, 0, 0,
    -1,  1, 0, 0,
  ])
  const tint = new Float32Array([1.0, 0.0, 0.5, 1.0])
  presenter.writeStorageBuffer(verts, 0, new Uint8Array(quadVerts.buffer))
  presenter.writeStorageBuffer(uniform, 0, new Uint8Array(tint.buffer))
  const handle = presenter.createCustomPass(storageQuadPass, {
    vertexCount: 6,
    uniformBuffer: uniform,
    data0: verts,
    params: [1.0, 0.0],
  })
  try {
    scene.update(() => Canvas({
      width,
      height,
      children: [
        CanvasLayer({
          inset: { top: 8, right: 12, bottom: 8, left: 12 },
          clip: true,
          customPass: handle,
        }),
        CanvasLayer({
          draw: ctx => {
            // Solid green marker drawn ON TOP of the custom pass at (28..36, 20..28).
            ctx.fillRect(28, 20, 8, 8, "#00ff00")
          },
        }),
      ],
    }))
    pending!(0)
    const pixels = presenter.readPixels()
    // Outside inset (12..52, 8..40) must remain clear black.
    expect(pixel(pixels, 4, 4)).toEqual([0, 0, 0, 255])
    expect(pixel(pixels, 60, 44)).toEqual([0, 0, 0, 255])
    // Inside inset (not covered by overlay) must match WGSL shader output (255, 0, 128, 255).
    const inside = pixel(pixels, 18, 14)
    expect(inside[0]).toBeGreaterThanOrEqual(253)
    expect(inside[1]).toBeLessThanOrEqual(2)
    expect(Math.abs(inside[2]! - 128)).toBeLessThanOrEqual(2)
    expect(inside[3]).toBe(255)
    // Overlay marker must composite strictly on top of the custom pass.
    expect(pixel(pixels, 32, 24)).toEqual([0, 255, 0, 255])

    // Update uniform tint and params0, then re-present.
    const nextTint = new Float32Array([0.0, 0.5, 1.0, 1.0])
    presenter.writeStorageBuffer(uniform, 0, new Uint8Array(nextTint.buffer))
    presenter.updateCustomPass(handle, {
      vertexCount: 6,
      uniformBuffer: uniform,
      data0: verts,
      params: [0.5, 0.0],
    })
    scene.requestPresent()
    pending!(16)
    const updated = pixel(presenter.readPixels(), 18, 14)
    expect(updated[0]).toBeLessThanOrEqual(2)
    expect(Math.abs(updated[1]! - 64)).toBeLessThanOrEqual(2)
    expect(Math.abs(updated[2]! - 128)).toBeLessThanOrEqual(2)
    expect(updated[3]).toBe(255)
  } finally {
    presenter.releaseCustomPass(handle)
    presenter.releaseStorageBuffer(verts)
    presenter.releaseStorageBuffer(uniform)
    scene.dispose()
  }
})

test("native runtime WGSL compute pre-pass writes storage buffer consumed by vertex/fragment stage", () => {
  const presenter = Presenter.createOffscreen()
  const width = 32
  const height = 32
  let pending: ((now: number) => void) | undefined
  const scene = createScene({
    viewport: () => ({ width, height, scale: 1 }),
    requestFrame(callback) { pending = callback; return () => { if (pending === callback) pending = undefined } },
    presenter,
    text: { measureText: unsupported, wrapEditorText: unsupported, prepareText: unsupported, prepareParagraph: unsupported, clearCache: noop },
    lineTextures: { emitText: unsupported, emitTextLine: unsupported, emitParagraph: unsupported, prune: noop, dispose: noop },
    imageTextures: { image: unsupported, svg: unsupported, prune: noop, dispose: noop },
    connectInput: () => ({
      focus: { register: unsupported, hasTarget: () => false, remove: noop, reconcile: noop, dispose: noop },
      pointer: { reconcile: noop, dispose: noop }, viewHost: unsupported, openLink: unsupported,
    }),
    theme: { get: () => ({ ...darkTheme, colors: { ...darkTheme.colors, background: "#000000" } }) },
    onError: error => { throw error },
  })
  const sharedBuf = presenter.createStorageBuffer(16)
  // Initialize buffer to zeros so only the compute shader can produce (0, 255, 255, 255).
  presenter.writeStorageBuffer(sharedBuf, 0, new Uint8Array(16))
  const handle = presenter.createCustomPass(computeToVertexPass, {
    vertexCount: 3,
    data0: sharedBuf,
    rwData: sharedBuf,
    workgroups: [1, 1, 1],
    params: [1.0, 0.0],
  })
  try {
    scene.update(() => Canvas({ width, height, customPass: handle }))
    pending!(0)
    const pixels = presenter.readPixels()
    const i = (16 * width + 16) * 4
    expect([pixels[i], pixels[i + 1], pixels[i + 2], pixels[i + 3]]).toEqual([0, 255, 255, 255])
  } finally {
    presenter.releaseCustomPass(handle)
    presenter.releaseStorageBuffer(sharedBuf)
    scene.dispose()
  }
})

test("native runtime WGSL custom pass rejects invalid shaders cleanly", () => {
  const presenter = Presenter.createOffscreen()
  try {
    const missingFragment = defineCustomPass({
      name: "invalid-missing-fs",
      wgsl: `@vertex fn vs() -> @builtin(position) vec4f { return vec4f(0.0); }`,
    })
    expect(() => presenter.registerCustomPassShader(missingFragment)).toThrow(/fs/)

    const badGroup = defineCustomPass({
      name: "invalid-group-1",
      wgsl: `
        @group(1) @binding(0) var<uniform> bad: vec4f;
        @vertex fn vs() -> @builtin(position) vec4f { return bad; }
        @fragment fn fs() -> @location(0) vec4f { return vec4f(1.0); }
      `,
    })
    expect(() => presenter.registerCustomPassShader(badGroup)).toThrow(/group\(0\)/)
  } finally {
    presenter.dispose()
  }
})
