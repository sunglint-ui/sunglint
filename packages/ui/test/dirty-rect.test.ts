import { expect, test } from "bun:test"
import { Col, LazyList, Rect, Row, ScrollView, createSignal, defineShaderPaint, signal, type Bounds, type Color, type Theme } from "../src"
import { testDark as darkTheme } from "./themes"
import { createScene, type FrameStats } from "../src/host"
import { manualFrames, noInput, noResources, tablePresenter } from "./harness"

function createFixture(width = 200, height = 100, partialRedraw = true) {
  const clock = manualFrames()
  const frames: FrameStats[] = []
  const renderedDirtyRects: (Readonly<Bounds> | undefined)[] = []
  const background = signal<Color>("#000000")
  const scene = createScene({
    ...noResources,
    viewport: () => ({ width, height, scale: 1 }),
    requestFrame: clock.requestFrame,
    presenter: tablePresenter(frame => { renderedDirtyRects.push(frame.dirtyRect) }, partialRedraw),
    connectInput: noInput,
    theme: {
      get: () => ({ ...darkTheme, colors: { ...darkTheme.colors, background: background.get() } }) as Theme,
    },
    onFrame: frame => frames.push(frame),
    onError: error => { throw error },
  })
  const tick = (now: number) => {
    if (!clock.pending) throw new Error("Expected a scheduled frame")
    clock.run(now)
  }
  return { scene, frames, renderedDirtyRects, background, tick }
}

const pulseShader = defineShaderPaint({
  name: "test-pulse",
  uniformWords: 1,
  usesTime: true,
  fields: [{ name: "phase", kind: "f32", offset: 0 }],
  wgsl: "",
})

test("dirtyRect tracks repaint, shadow, shader uniform, and translation bounds accurately", () => {
  const { scene, renderedDirtyRects, tick } = createFixture(200, 100)
  const fill = signal<Color>("#ff0000")
  const tx = signal(0)
  const phase = signal(0)
  const paused = signal(true)
  try {
    scene.update(() => Col({ children: [
      Row({ children: [
        Rect({ width: 20, height: 10, style: { fill } }),
        Rect({
          width: 24, height: 12,
          transform: { translateX: tx },
          style: {
            fill: "#00ff00",
            shadow: { color: "#00000080", blur: 4, offsetX: 2, offsetY: 3 },
          },
        }),
      ] }),
      Rect({
        width: 30, height: 15,
        style: { fill: pulseShader.bind({ phase }, { paused }) },
      }),
    ] }))

    // Frame 0: initial mount is always full-frame.
    tick(0)
    expect(renderedDirtyRects[0]).toBeUndefined()

    // Frame 1: reactive fill repaint only dirties the 20x10 rect at (0, 0).
    fill.set("#0000ff")
    tick(16)
    expect(renderedDirtyRects[1]).toEqual({ x: 0, y: 0, width: 20, height: 10 })

    // Frame 2: shader uniform signal update only dirties the 30x15 shader rect at (0, 12).
    phase.set(1.5)
    tick(32)
    expect(renderedDirtyRects[2]).toEqual({ x: 0, y: 12, width: 30, height: 15 })

    // Frame 3: time-only shader clock advance only dirties the 30x15 shader rect at (0, 12).
    paused.set(false)
    tick(48)
    tick(64)
    expect(renderedDirtyRects[4]).toEqual({ x: 0, y: 12, width: 30, height: 15 })
    paused.set(true)
    tick(80)

    // Frame 6: translation dirties the union of old and new world bounds including shadow margin.
    // blur=4 -> sigma=2 -> margin=3*2+1=7; base rect at (20, 0, 24, 12); offset=(2, 3)
    // Old shadow: x in [20+2-7, 20+24+2+7] = [15, 53], y in [3-7, 12+3+7] = [-4, 22] -> clamped y in [0, 22]
    // New shadow (tx=10): x in [25, 63], y in [0, 22]
    // Union clamped to viewport: x=15..63 (w=48), y=0..22 (h=22)
    tx.set(10)
    tick(96)
    expect(renderedDirtyRects[6]).toEqual({ x: 15, y: 0, width: 48, height: 22 })
  } finally {
    scene.dispose()
  }
})

test("dirtyRect reports scroll viewports, LazyList window shifts, and group contentOffset moves", () => {
  const { scene, renderedDirtyRects, frames, tick } = createFixture(200, 100)
  const [scroll, setScroll] = createSignal(0)
  const [lazyScroll, setLazyScroll] = createSignal(0)
  const offsetX = signal(0)
  const items = Array.from({ length: 100 }, (_, i) => i)
  try {
    scene.update(() => Row({ children: [
      ScrollView({ width: 40, height: 60, get offset() { return scroll() }, children: [
        Rect({ height: 200, style: { fill: "#333333" } }),
      ] }),
      LazyList({
        width: 50,
        height: 60,
        items,
        itemKey: item => item,
        estimatedItemHeight: 10,
        overscan: 30,
        get offset() { return lazyScroll() },
        renderItem: item => Rect({ height: 10, style: { fill: item % 2 === 0 ? "#444444" : "#555555" } }),
      }),
      Col({
        width: 40,
        height: 40,
        clip: false,
        contentOffset: () => ({ x: offsetX.get(), y: 0 }),
        children: [Rect({ width: 10, height: 12, style: { fill: "#666666" } })],
      }),
    ] }))

    // Frame 0: initial mount is full-frame.
    tick(0)
    expect(renderedDirtyRects.at(-1)).toBeUndefined()

    // ScrollView scroll reports only its clipped viewport (0, 0, 40, 60).
    setScroll(20)
    tick(16)
    expect(renderedDirtyRects.at(-1)).toEqual({ x: 0, y: 0, width: 40, height: 60 })

    // LazyList large scroll (triggers window shift / layoutPasses = 1) still reports only its clipped viewport!
    setLazyScroll(400)
    tick(32)
    expect(frames.at(-1)?.layoutPasses).toBe(1)
    expect(renderedDirtyRects.at(-1)).toEqual({ x: 40, y: 0, width: 50, height: 60 })

    // LazyList small scroll (within window / layoutPasses = 0) reports only its clipped viewport (40, 0, 50, 60).
    setLazyScroll(405)
    tick(48)
    expect(frames.at(-1)?.layoutPasses).toBe(0)
    expect(renderedDirtyRects.at(-1)).toEqual({ x: 40, y: 0, width: 50, height: 60 })

    // Unclipped group contentOffset move reports union of old (90..100, 0..12) and new (105..115, 0..12).
    offsetX.set(15)
    tick(64)
    expect(renderedDirtyRects.at(-1)).toEqual({ x: 90, y: 0, width: 25, height: 12 })
  } finally {
    scene.dispose()
  }
})

test("dirtyRect tracks scoped layout moves and falls back to full-frame on oversized scroll, background, oversized area, or composition", () => {
  const { scene, renderedDirtyRects, background, tick } = createFixture(200, 100)
  const w = signal(20)
  const [bigScroll, setBigScroll] = createSignal(0)
  const bigFill = signal<Color>("#111111")
  const smallFill = signal<Color>("#222222")
  const [opacity, setOpacity] = createSignal(1)
  const build = () => Col({ children: [
    Row({ children: [
      Rect({ width: w, height: 10, style: { fill: smallFill } }),
      Rect({ width: 10, height: 10, get opacity() { return opacity() }, style: { fill: "#444444" } }),
    ] }),
    ScrollView({ width: 180, height: 80, get offset() { return bigScroll() }, children: [
      Rect({ height: 200, style: { fill: bigFill } }),
    ] }),
  ] })
  try {
    scene.update(build)

    tick(0)
    expect(renderedDirtyRects[0]).toBeUndefined()

    // Layout-preserving width change -> scoped partial damage covering old and new bounds of both rects.
    w.set(24)
    tick(16)
    expect(renderedDirtyRects[1]).toEqual({ x: 0, y: 0, width: 34, height: 10 })

    // Oversized ScrollView (180*80 = 14400 >= 65% of 200*100 = 13000) -> full frame.
    setBigScroll(10)
    tick(32)
    expect(renderedDirtyRects[2]).toBeUndefined()

    // Theme background change -> full frame.
    background.set("#123456")
    tick(48)
    expect(renderedDirtyRects[3]).toBeUndefined()

    // Oversized dirty rect (180*80 >= 65%) -> full frame.
    bigFill.set("#abcdef")
    tick(64)
    expect(renderedDirtyRects[4]).toBeUndefined()

    // Composition active (opacity < 1) -> full frame even when an unrelated small rect repaints.
    setOpacity(0.5)
    tick(80)
    expect(renderedDirtyRects[5]).toBeUndefined()
    smallFill.set("#ff00ff")
    tick(96)
    expect(renderedDirtyRects[6]).toBeUndefined()
  } finally {
    scene.dispose()
  }
})

test("a presenter without partial redraw never receives a dirtyRect", () => {
  const app = createFixture(200, 100, false)
  const fill = signal<Color>("#ff0000")
  try {
    app.scene.update(() => Row({ children: [Rect({ width: 20, height: 20, style: { fill } }), Rect({ width: 20, height: 20, style: { fill: "#00ff00" } })] }))
    app.tick(0)
    fill.set("#0000ff")
    app.tick(16)
    expect(app.renderedDirtyRects).toEqual([undefined, undefined])
    expect(app.frames.every(frame => frame.dirtyRect === undefined)).toBe(true)
  } finally {
    app.scene.dispose()
  }
})
