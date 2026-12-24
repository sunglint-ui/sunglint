import { expect, test } from "bun:test"
import {
  Canvas, CanvasLayer, Col, Rect, Row, defineCustomPass, defineShaderPaint, signal,
  type Bounds, type Color, type Size,
} from "../src"
import { createScene, type Batch, type FrameStats } from "../src/host"
import { runCanvasDraw } from "../src/render/canvas-context"
import { testDark as darkTheme } from "./themes"
import type { DrawCanvas } from "../src/runtime/views"
import { manualFrames, noInput, noResources, noText, noop, tablePresenter } from "./harness"

const text = { ...noText, measureText: (_font: string, value: string) => value.length * 8 }

function createFixture(width = 400, height = 240) {
  const clock = manualFrames()
  const frames: FrameStats[] = []
  const dirtyRects: (Readonly<Bounds> | undefined)[] = []
  const batches: Batch[] = []
  const scene = createScene({
    ...noResources,
    text,
    viewport: () => ({ width, height, scale: 1 }),
    requestFrame: clock.requestFrame,
    presenter: tablePresenter(frame => {
      dirtyRects.push(frame.dirtyRect)
      batches.length = 0
      batches.push(...frame.batches)
    }, true),
    connectInput: noInput,
    theme: { get: () => darkTheme },
    onFrame: frame => frames.push(frame),
    onError: error => { throw error },
  })
  const tick = (now: number) => {
    if (!clock.pending) throw new Error("Expected a scheduled frame")
    clock.run(now)
  }
  return { scene, frames, dirtyRects, batches, tick }
}

test("multi-layer Canvas invalidates only the reactive layer and stays within partial dirtyRect", () => {
  const { scene, frames, dirtyRects, tick } = createFixture(400, 240)
  const seriesVersion = signal(1)
  const cursorX = signal(50)
  let gridCalls = 0
  let seriesCalls = 0
  let crosshairCalls = 0
  let plotSize: Size | undefined

  const drawGrid = (ctx: Parameters<typeof runCanvasDraw>[3] extends (c: infer C) => void ? C : never, size: Readonly<Size>) => {
    gridCalls++
    ctx.strokeRect(0, 0, size.width, size.height, "#334455", 1)
    for (let x = 20; x < size.width; x += 20) {
      ctx.drawLine(x, 0, x, size.height, "#223344", 1)
    }
  }
  const drawSeries = (ctx: Parameters<typeof drawGrid>[0], size: Readonly<Size>) => {
    seriesCalls++
    plotSize = { ...size }
    const v = seriesVersion.get()
    const pts = new Float32Array([0, size.height - 10, size.width * 0.5, 20 + v, size.width, 10])
    ctx.drawPolyline(pts, "#38bdf8", 2)
    ctx.fillCircle(size.width * 0.5, 20 + v, 4, "#facc15")
  }
  const drawCrosshair = (ctx: Parameters<typeof drawGrid>[0], size: Readonly<Size>) => {
    crosshairCalls++
    const x = cursorX.get()
    ctx.drawLine(x, 0, x, size.height, "#f43f5e", 1)
  }

  try {
    scene.update(() => Row({
      children: [
        Canvas({
          width: 200,
          height: 120,
          children: [
            CanvasLayer({ draw: drawGrid }),
            CanvasLayer({ inset: { top: 10, right: 20, bottom: 30, left: 40 }, clip: true, draw: drawSeries }),
            CanvasLayer({ inset: { top: 10, right: 20, bottom: 30, left: 40 }, clip: true, draw: drawCrosshair }),
          ],
        }),
        Rect({ width: 180, height: 120, style: { fill: "#111827" } }),
      ],
    }))

    // Frame 0: initial mount draws all 3 layers (no offscreen vector textures; 1 draw call per distinct scissor clip).
    tick(0)
    expect(gridCalls).toBe(1)
    expect(seriesCalls).toBe(1)
    expect(crosshairCalls).toBe(1)
    expect(plotSize).toEqual({ width: 140, height: 80 })
    expect(frames[0]?.drawCalls).toBeLessThanOrEqual(4)
    expect(frames[0]?.textureUploads).toBe(0)

    // Frame 1: moving crosshair ONLY re-runs drawCrosshair, with partial dirtyRect inside plotArea!
    cursorX.set(80)
    tick(16)
    expect(gridCalls).toBe(1)
    expect(seriesCalls).toBe(1)
    expect(crosshairCalls).toBe(2)
    expect(dirtyRects[1]).toBeDefined()
    expect(dirtyRects[1]!.x).toBeGreaterThanOrEqual(40)
    expect(dirtyRects[1]!.x + dirtyRects[1]!.width).toBeLessThanOrEqual(180)
    expect(dirtyRects[1]!.y).toBeGreaterThanOrEqual(10)
    expect(dirtyRects[1]!.y + dirtyRects[1]!.height).toBeLessThanOrEqual(90)

    // Frame 2: updating series data ONLY re-runs drawSeries!
    seriesVersion.set(2)
    tick(32)
    expect(gridCalls).toBe(1)
    expect(seriesCalls).toBe(2)
    expect(crosshairCalls).toBe(2)
    expect(dirtyRects[2]).toBeDefined()
  } finally {
    scene.dispose()
  }
})

test("CanvasContext routes fast primitives to quads, auto-batches vector paths, and honors transforms & alpha", () => {
  const fills: { x: number; y: number; w: number; h: number; fill: unknown; radius?: number; rotation?: number }[] = []
  const texts: { text: string; x: number; y: number; fill?: unknown }[] = []
  const vectorBatches: number[] = []
  const order: string[] = []

  const mockBase: DrawCanvas = {
    textRevision: 1,
    theme: darkTheme,
    text,
    resolveColor: color => (color.startsWith("#") ? color as Color : "#ffffff"),
    fillRect(x, y, w, h, fill, radius, rotation) {
      order.push("rect")
      fills.push({ x, y, w, h, fill, radius, rotation })
    },
    fillText(value, x, y, paint) {
      order.push("text")
      texts.push({ text: value, x, y, fill: paint?.fill ?? paint?.color })
    },
    drawImage: () => "ready",
    drawSvg: () => "ready",
    drawVector(_x, _y, _w, _h, draw) {
      order.push("vector")
      let ops = 0
      const stubVector = {
        save: noop, restore: noop, transform: noop, translate: noop, scale: noop, rotate: noop,
        beginPath: noop, moveTo: noop, lineTo: noop, quadTo: noop, bezierTo: noop, closePath: noop,
        rect: noop, roundedRect: noop, circle: noop, ellipse: noop, arc: noop,
        fill() { ops++ },
        stroke() { ops++ },
      }
      draw(stubVector)
      vectorBatches.push(ops)
      return "ready"
    },
    animated: (_k, target) => target,
  }

  runCanvasDraw(mockBase, 200, 100, ctx => {
    // Fast-path primitives with translation + alpha.
    ctx.save()
    ctx.translate(10, 20)
    ctx.setAlpha(0.5)
    ctx.fillCircle(5, 5, 4, "#ff0000")
    ctx.drawLine(0, 0, 10, 0, "#00ff00", 2)
    ctx.restore()

    // Two consecutive vector paths should coalesce into ONE drawVector batch.
    ctx.beginPath()
    ctx.arc(50, 50, 20, 0, Math.PI)
    ctx.fill("#3366ff")
    ctx.beginPath()
    ctx.moveTo(0, 0)
    ctx.bezierTo(10, 20, 30, 40, 50, 60)
    ctx.stroke("#ffaa00", { width: 2 })

    // Text flushes pending vectors first so Z-order is preserved: [rect, rect, vector, text, vector].
    ctx.fillText("label", 12, 14, { color: "#ffffff" })

    // Trailing vector op flushes automatically at end of draw callback.
    ctx.strokeCircle(30, 30, 8, "#22cc88", 1.5)
  })

  expect(order).toEqual(["rect", "rect", "vector", "text", "vector"])
  expect(vectorBatches).toEqual([2, 1])
  // fillCircle(5, 5, 4) translated by (10, 20) -> (11, 21, 8, 8, radius=4) with alpha=0.5 (#ff000080).
  expect(fills[0]).toEqual({ x: 11, y: 21, w: 8, h: 8, fill: "#ff000080", radius: 4, rotation: 0 })
  // drawLine(0, 0, 10, 0, width=2) translated by (10, 20) -> (10, 19, 10, 2).
  expect(fills[1]).toEqual({ x: 10, y: 19, w: 10, h: 2, fill: "#00ff0080", radius: 0, rotation: undefined })
  expect(texts[0]).toEqual({ text: "label", x: 12, y: 14, fill: "#ffffff" })
})

test("explicit-box CanvasLayer respects x, y, width, height inside Canvas", () => {
  const { scene, tick } = createFixture(300, 200)
  let observedSize: Size | undefined
  try {
    scene.update(() => Col({
      children: [
        Canvas({
          width: 300,
          height: 200,
          children: [
            CanvasLayer({
              x: 30,
              y: 25,
              width: 110,
              height: 75,
              clip: true,
              draw: (ctx, size) => {
                observedSize = { ...size }
                ctx.fillRect(0, 0, size.width, size.height, "#445566")
              },
            }),
          ],
        }),
      ],
    }))
    tick(0)
    expect(observedSize).toEqual({ width: 110, height: 75 })
  } finally {
    scene.dispose()
  }
})

const testWaveShader = defineShaderPaint({
  name: "canvas-wave-test",
  uniformWords: 1,
  usesTime: true,
  fields: [{ name: "phase", kind: "f32", offset: 0 }],
  wgsl: "",
})

test("Canvas and CanvasLayer integrate ShaderPaint with isolated uniform updates and partial dirtyRect", () => {
  const { scene, frames, dirtyRects, tick } = createFixture(400, 240)
  const phase = signal(0)
  const paused = signal(true)
  let overlayDrawCalls = 0
  const drawOverlay = (ctx: Parameters<typeof runCanvasDraw>[3] extends (c: infer C) => void ? C : never, size: Readonly<Size>) => {
    overlayDrawCalls++
    ctx.drawLine(0, size.height * 0.5, size.width, size.height * 0.5, "#ffffff", 1)
  }

  try {
    scene.update(() => Row({
      children: [
        Canvas({
          width: 160,
          height: 100,
          children: [
            CanvasLayer({
              inset: { top: 10, right: 20, bottom: 10, left: 20 },
              shader: testWaveShader.bind({ phase }, { paused }),
              radius: 6,
            }),
            CanvasLayer({ draw: drawOverlay }),
          ],
        }),
        Rect({ width: 200, height: 100, style: { fill: "#111827" } }),
      ],
    }))

    // Frame 0: initial mount.
    tick(0)
    expect(overlayDrawCalls).toBe(1)
    expect(dirtyRects[0]).toBeUndefined()

    // Frame 1: updating shader uniform ONLY dirties the inset shader layer (20, 10, 120, 80) without re-running drawOverlay!
    phase.set(2.5)
    tick(16)
    expect(overlayDrawCalls).toBe(1)
    expect(frames[1]?.drawCallbacks).toBe(0)
    expect(frames[1]?.uniformWrites).toBeGreaterThan(0)
    expect(dirtyRects[1]).toEqual({ x: 20, y: 10, width: 120, height: 80 })

    // Frame 2-3: unpausing shader time clock advances only the shader layer's dirtyRect.
    paused.set(false)
    tick(32)
    tick(48)
    expect(overlayDrawCalls).toBe(1)
    expect(dirtyRects[3]).toEqual({ x: 20, y: 10, width: 120, height: 80 })
  } finally {
    scene.dispose()
  }
})

test("Canvas shorthand shader prop and ctx.fillShader work seamlessly", () => {
  const { scene, dirtyRects, tick } = createFixture(400, 240)
  const phase = signal(1)
  const directShader = testWaveShader.bind({ phase }, { paused: true })
  const calls: unknown[] = []
  const mockBase: DrawCanvas = {
    textRevision: 1,
    theme: darkTheme,
    text,
    resolveColor: color => (color.startsWith("#") ? color as Color : "#ffffff"),
    fillRect(x, y, w, h, fill, radius) { calls.push({ x, y, w, h, fill, radius }) },
    fillText: noop,
    drawImage: () => "ready",
    drawSvg: () => "ready",
    drawVector: () => "ready",
    animated: (_k, target) => target,
  }

  runCanvasDraw(mockBase, 120, 60, ctx => {
    ctx.fillShader(directShader, 8)
  })
  expect(calls).toEqual([{ x: 0, y: 0, w: 120, h: 60, fill: directShader, radius: 8 }])

  try {
    scene.update(() => Canvas({ width: 100, height: 80, shader: directShader }))
    tick(0)
    phase.set(3)
    tick(16)
    expect(dirtyRects[1]).toEqual({ x: 0, y: 0, width: 100, height: 80 })
  } finally {
    scene.dispose()
  }
})

test("defineCustomPass and CanvasLayer customPass embed a custom pass handle in the draw stream", () => {
  const customShader = defineCustomPass({
    name: "test-custom-pass",
    topology: "triangle-list",
    wgsl: `
      @compute @workgroup_size(1) fn cs() {}
      @vertex fn vs() -> @builtin(position) vec4f { return vec4f(0.0); }
      @fragment fn fs() -> @location(0) vec4f { return vec4f(1.0); }
    `,
  })
  expect(customShader.id).toBeGreaterThan(0)
  expect(customShader.hasCompute).toBe(true)
  expect(customShader.topology).toBe("triangle-list")

  const handle = { passKind: customShader.id, resourceId: 7, hasCompute: true } as const
  const { scene, batches, tick } = createFixture(200, 120)
  try {
    scene.update(() => Canvas({
      width: 200,
      height: 120,
      children: [
        CanvasLayer({
          inset: { top: 10, right: 20, bottom: 10, left: 20 },
          clip: true,
          customPass: handle,
        }),
      ],
    }))
    tick(0)
    const customBatch = batches.find(batch => batch.custom)
    expect(customBatch?.custom).toMatchObject({ passKind: customShader.id, resourceId: 7, hasCompute: true })
    expect(customBatch?.custom?.measure()).toEqual({ x: 20, y: 10, width: 160, height: 100 })
  } finally {
    scene.dispose()
  }
})
