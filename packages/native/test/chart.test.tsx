/** @jsxImportSource @sunglint/ui */
import { expect, test } from "bun:test"
import { Canvas, CanvasLayer, Col, Rect, createSignal, defineCustomPass } from "@sunglint/ui"
import { createScene, type FrameStats } from "@sunglint/ui/host"
import { darkTheme } from "@sunglint/tailwind"
import { Chart, type ChartDomain, type ChartSeries } from "../../components/src/index"
import { Presenter } from "./gpu-backend"

const noop = () => {}
const unsupported = () => { throw new Error("Unexpected call") }

function createChartScene(width: number, height: number, scale = 1) {
  const presenter = Presenter.createOffscreen()
  let pending: ((now: number) => void) | undefined
  const frames: FrameStats[] = []
  const scene = createScene({
    viewport: () => ({ width, height, scale }),
    requestFrame(callback) { pending = callback; return () => { if (pending === callback) pending = undefined } },
    presenter,
    text: { measureText: () => 0, wrapEditorText: unsupported, prepareText: unsupported, prepareParagraph: unsupported, clearCache: noop },
    lineTextures: { emitText: unsupported, emitTextLine: unsupported, emitParagraph: unsupported, prune: noop, dispose: noop },
    imageTextures: { image: unsupported, svg: unsupported, prune: noop, dispose: noop },
    connectInput: () => ({
      focus: { register: unsupported, hasTarget: () => false, remove: noop, reconcile: noop, dispose: noop },
      pointer: { reconcile: noop, dispose: noop }, viewHost: unsupported, openLink: unsupported,
    }),
    theme: { get: () => ({ ...darkTheme, colors: { ...darkTheme.colors, background: "#000000" } }) },
    onFrame: stats => frames.push(stats),
    onError: error => { throw error },
  })
  const pixelWidth = Math.round(width * scale)
  const pixel = (pixels: Uint8Array, x: number, y: number): [number, number, number, number] => {
    const i = (y * pixelWidth + x) * 4
    return [pixels[i]!, pixels[i + 1]!, pixels[i + 2]!, pixels[i + 3]!]
  }
  const tick = (now: number) => {
    const cb = pending
    if (!cb) throw new Error("Expected scheduled frame")
    pending = undefined
    cb(now)
  }
  return { presenter, scene, frames, pixel, tick }
}

test("GPU Chart renders instanced AA line, range band, NaN gap, Float64 timestamps, and pans with zero table uploads", () => {
  const width = 160
  const height = 100
  const inset = { top: 10, right: 20, bottom: 10, left: 20 } // plot: x=[20..140) (120px), y=[10..90) (80px)
  const { presenter, scene, frames, pixel, tick } = createChartScene(width, height, 1)

  const epoch = 1_732_900_000_000
  // 5 samples spanning [epoch, epoch + 100]: left flat at y=0.75, NaN gap at middle, right flat at y=0.25
  const x = new Float64Array([epoch, epoch + 25, epoch + 50, epoch + 75, epoch + 100])
  const lineY = new Float32Array([0.75, 0.75, Number.NaN, 0.25, 0.25])
  const bandLo = new Float32Array([0.1, 0.1, 0.1, 0.1, 0.1])
  const bandHi = new Float32Array([0.4, 0.4, 0.4, 0.4, 0.4])
  const series: ChartSeries[] = [
    { kind: "band", yMin: bandLo, yMax: bandHi, color: "#008000", opacity: 1 },
    { kind: "line", y: lineY, color: "#ff0000", width: 4 },
  ]
  const [xDomain, setXDomain] = createSignal<ChartDomain>([epoch, epoch + 100])

  try {
    scene.update(() => (
      <Chart
        width={width}
        height={height}
        inset={inset}
        x={x}
        series={series}
        xDomain={xDomain()}
        yDomain={[0, 1]}
        reduction="off"
      />
    ))
    tick(0)
    const pixels = presenter.readPixels()

    // Outside plot inset must remain clear black.
    expect(pixel(pixels, 5, 5)).toEqual([0, 0, 0, 255])
    expect(pixel(pixels, 150, 50)).toEqual([0, 0, 0, 255])

    // Left segment at x=12.5% of plot (20 + 15 = 35), y=0.75 -> screen y = 10 + (1 - 0.75) * 80 = 30 -> pure red line!
    const leftLine = pixel(pixels, 35, 30)
    expect(leftLine[0]).toBeGreaterThanOrEqual(240)
    expect(leftLine[1]).toBeLessThanOrEqual(10)
    expect(leftLine[2]).toBeLessThanOrEqual(10)

    // Band at x=35, y=0.25 -> screen y = 10 + (1 - 0.25) * 80 = 70 -> pure green band!
    const bandPx = pixel(pixels, 35, 70)
    expect(bandPx[0]).toBeLessThanOrEqual(10)
    expect(bandPx[1]).toBeGreaterThanOrEqual(120)
    expect(bandPx[2]).toBeLessThanOrEqual(10)

    // Middle NaN gap at x=50% of plot (20 + 60 = 80), y=0.75 (screen y=30) -> clear black (no line across NaN gap!)
    expect(pixel(pixels, 80, 30)).toEqual([0, 0, 0, 255])

    // Right segment at x=87.5% of plot (20 + 105 = 125), y=0.25 (screen y=70) -> red line drawn ON TOP of green band!
    const rightLine = pixel(pixels, 125, 70)
    expect(rightLine[0]).toBeGreaterThanOrEqual(240)
    expect(rightLine[1]).toBeLessThanOrEqual(10)

    // Pan xDomain right by +25: the left flat segment [0..25] shifts off to x=0, while the right segment [75..100]
    // moves to [50%..75%] of plot (x = 80..110). Zero drawCallbacks and zero quad table uploads!
    setXDomain([epoch + 25, epoch + 125])
    tick(16)
    const panFrame = frames.at(-1)!
    expect(panFrame.drawCallbacks).toBe(0)
    expect(panFrame.instanceWrites).toBe(0)
    expect(panFrame.orderWrites).toBe(0)
    expect(panFrame.rectWrites).toBe(0)

    const panned = presenter.readPixels()
    // Old left line position (35, 30) is now empty black.
    expect(pixel(panned, 35, 30)).toEqual([0, 0, 0, 255])
    // Shifted right segment at x=95 (62.5% of plot), y=0.25 (screen y=70) is red.
    expect(pixel(panned, 95, 70)[0]).toBeGreaterThanOrEqual(240)
  } finally {
    scene.dispose()
  }
})

test("GPU Chart compute M4 reduction preserves a 1-sample spike in a 100,000-point series and renders reduced bands", () => {
  const width = 200
  const height = 100
  const inset = { top: 0, right: 0, bottom: 0, left: 0 }
  const { presenter, scene, frames, pixel, tick } = createChartScene(width, height, 1)

  const count = 100_000
  const x = new Float32Array(count)
  const y = new Float32Array(count)
  const bandLo = new Float32Array(count)
  const bandHi = new Float32Array(count)
  for (let i = 0; i < count; i++) {
    x[i] = i
    y[i] = 0.2
    bandLo[i] = 0.1
    bandHi[i] = 0.3
  }
  // Inject a single-sample vertical spike at the exact horizontal center (i = 50,000 -> x = 100px) up to y = 0.9!
  y[50_000] = 0.9
  // Inject a band bulge near x = 25% (i = 25,000 -> x = 50px) up to y = 0.85!
  bandHi[25_000] = 0.85
  y.fill(Number.NaN, 65_000, 70_000)
  bandLo.fill(Number.NaN, 65_000, 70_000)
  bandHi.fill(Number.NaN, 65_000, 70_000)

  const series: ChartSeries[] = [
    { kind: "band", yMin: bandLo, yMax: bandHi, color: "#0060ff", opacity: 1 },
    { kind: "line", y, color: "#00ff00", width: 3 },
  ]
  const [xDomain, setXDomain] = createSignal<ChartDomain>([0, count - 1])

  try {
    scene.update(() => (
      <Chart
        width={width}
        height={height}
        inset={inset}
        x={x}
        series={series}
        xDomain={xDomain()}
        yDomain={[0, 1]}
        reduction={{ mode: "auto", maxBins: 200 }}
      />
    ))
    tick(0)
    const pixels = presenter.readPixels()

    // Baseline at x=150, y=0.2 (screen y = 80) must be bright green.
    expect(pixel(pixels, 150, 80)[1]).toBeGreaterThanOrEqual(230)
    // Above baseline at x=150, y=0.6 (screen y = 40) must be clear black.
    expect(pixel(pixels, 150, 40)).toEqual([0, 0, 0, 255])
    // Buckets with no finite samples leave the line and band blank.
    expect(pixel(pixels, 135, 80)).toEqual([0, 0, 0, 255])
    expect(pixel(pixels, 135, 85)).toEqual([0, 0, 0, 255])

    // Single-sample spike at center (x=100, y=0.55 -> screen y=45) MUST be preserved as bright green!
    let spikeGreen = 0
    for (let dx = -1; dx <= 1; dx++) {
      spikeGreen = Math.max(spikeGreen, pixel(pixels, 100 + dx, 45)[1])
    }
    expect(spikeGreen).toBeGreaterThanOrEqual(220)

    // Reduced band bulge at x=50, y=0.7 (screen y=30) MUST be preserved as blue!
    let bulgeBlue = 0
    for (let dx = -1; dx <= 1; dx++) {
      bulgeBlue = Math.max(bulgeBlue, pixel(pixels, 50 + dx, 30)[2])
    }
    expect(bulgeBlue).toBeGreaterThanOrEqual(220)

    // Pan to [25_000, 75_000]: spike at 50,000 stays at center (x=100), zero drawCallbacks & zero quad uploads!
    setXDomain([25_000, 75_000])
    tick(16)
    const panFrame = frames.at(-1)!
    expect(panFrame.drawCallbacks).toBe(0)
    expect(panFrame.instanceWrites).toBe(0)
    const panned = presenter.readPixels()
    let pannedSpike = 0
    for (let dx = -1; dx <= 1; dx++) {
      pannedSpike = Math.max(pannedSpike, pixel(panned, 100 + dx, 45)[1])
    }
    expect(pannedSpike).toBeGreaterThanOrEqual(220)
  } finally {
    scene.dispose()
  }
})

test("GPU Chart renders line area fill above baseline at scale=2 in both direct and reduced modes", () => {
  const width = 120
  const height = 80
  const scale = 2
  const inset = { top: 0, right: 0, bottom: 0, left: 0 }
  const { presenter, scene, pixel, tick } = createChartScene(width, height, scale)

  const count = 200
  const x = new Float32Array(count)
  const y = new Float32Array(count)
  for (let i = 0; i < count; i++) {
    x[i] = i
    y[i] = 0.75
  }
  const [reduction, setReduction] = createSignal<"off" | "gpu">("off")
  const series: ChartSeries[] = [
    { kind: "line", y, color: "#ff0000", width: 2, fill: "#0000ff", fillOpacity: 1, baseline: 0.25 },
  ]

  try {
    scene.update(() => (
      <Chart
        width={width}
        height={height}
        inset={inset}
        x={x}
        series={series}
        xDomain={[0, count - 1]}
        yDomain={[0, 1]}
        reduction={{ mode: reduction(), maxBins: 64 }}
      />
    ))
    tick(0)
    for (const mode of ["off", "gpu"] as const) {
      if (mode === "gpu") {
        setReduction("gpu")
        tick(16)
      }
      const pixels = presenter.readPixels()
      // Physical dimensions are 240 x 160.
      // y=0.9 (above line, py = 0.1 * 160 = 16) -> clear black
      expect(pixel(pixels, 120, 16)).toEqual([0, 0, 0, 255])
      // y=0.75 (on line, py = 0.25 * 160 = 40) -> red stroke on top of blue fill
      expect(pixel(pixels, 120, 40)[0]).toBeGreaterThanOrEqual(230)
      // y=0.5 (between baseline 0.25 and line 0.75, py = 0.5 * 160 = 80) -> blue area fill
      const fillPx = pixel(pixels, 120, 80)
      expect(fillPx[0]).toBeLessThanOrEqual(5)
      expect(fillPx[2]).toBeGreaterThanOrEqual(240)
      // y=0.1 (below baseline 0.25, py = 0.9 * 160 = 144) -> clear black
      expect(pixel(pixels, 120, 144)).toEqual([0, 0, 0, 255])
    }
  } finally {
    scene.dispose()
  }
})

const computeCounterShader = defineCustomPass({
  name: "sunglint.test.compute-counter",
  topology: "triangle-list",
  hasCompute: true,
  wgsl: /* wgsl */ `
struct PassViewport {
  origin: vec2f,
  size: vec2f,
  scale: f32,
  time: f32,
  params0: f32,
  params1: f32,
};
@group(0) @binding(0) var<uniform> vp: PassViewport;
@group(0) @binding(2) var<storage, read> counterRead: array<u32>;
@group(0) @binding(4) var<storage, read_write> counterRw: array<u32>;

@compute @workgroup_size(1)
fn cs(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x == 0u) {
    counterRw[0] = counterRw[0] + 1u;
  }
}

@vertex fn vs(@builtin(vertex_index) vid: u32) -> @builtin(position) vec4f {
  let x = select(-1.0, 3.0, vid == 1u);
  let y = select(-1.0, 3.0, vid == 2u);
  return vec4f(x, y, 0.0, 1.0);
}

@fragment fn fs() -> @location(0) vec4f {
  let r = min(1.0, f32(counterRead[0]) * 50.0 / 255.0);
  return vec4f(r, 0.0, 0.0, 1.0);
}
`,
})

test("computeOnUpdate dispatches compute once per updateCustomPass and skips unchanged frames", () => {
  const width = 48
  const height = 48
  const { presenter, scene, pixel, tick } = createChartScene(width, height, 1)
  const counterBuf = presenter.createStorageBuffer(16)
  presenter.writeStorageBuffer(counterBuf, 0, new Uint8Array(16))
  const handle = presenter.createCustomPass(computeCounterShader, {
    vertexCount: 3,
    data0: counterBuf,
    rwData: counterBuf,
    workgroups: [1, 1, 1],
    computeOnUpdate: true,
  })
  const [markerX, setMarkerX] = createSignal(4)

  try {
    scene.update(() => (
      <Canvas width={width} height={height}>
        <CanvasLayer customPass={handle} />
        <CanvasLayer draw={ctx => { ctx.fillRect(markerX(), 4, 4, 4, "#00ff00") }} />
      </Canvas>
    ))
    // Frame 0: initial compute runs once -> counter = 1 -> R ≈ 50.
    tick(0)
    expect(Math.abs(pixel(presenter.readPixels(), 24, 24)[0] - 50)).toBeLessThanOrEqual(2)

    // Frames 1..3: unrelated overlay repaints must NOT re-dispatch compute -> counter stays 1 (R ≈ 50).
    for (let f = 1; f <= 3; f++) {
      setMarkerX(4 + f * 6)
      tick(f * 16)
      expect(Math.abs(pixel(presenter.readPixels(), 24, 24)[0] - 50)).toBeLessThanOrEqual(2)
    }

    // Explicit updateCustomPass + requestPresent re-arms compute once -> counter = 2 -> R ≈ 100.
    presenter.updateCustomPass(handle, {
      vertexCount: 3,
      data0: counterBuf,
      rwData: counterBuf,
      workgroups: [1, 1, 1],
      computeOnUpdate: true,
    })
    scene.requestPresent()
    tick(64)
    expect(Math.abs(pixel(presenter.readPixels(), 24, 24)[0] - 100)).toBeLessThanOrEqual(2)

    // Subsequent unrelated frame stays at counter = 2 -> R ≈ 100.
    setMarkerX(32)
    tick(80)
    expect(Math.abs(pixel(presenter.readPixels(), 24, 24)[0] - 100)).toBeLessThanOrEqual(2)
  } finally {
    presenter.releaseCustomPass(handle)
    presenter.releaseStorageBuffer(counterBuf)
    scene.dispose()
  }
})

test("GPU Chart supports partial dirty-rect redraw for both crosshair overlays and disjoint sibling updates", () => {
  const width = 200
  const height = 140
  const { presenter, scene, frames, pixel, tick } = createChartScene(width, height, 1)
  const count = 4000
  const x = new Float32Array(count)
  const y = new Float32Array(count)
  for (let i = 0; i < count; i++) {
    x[i] = i
    y[i] = 0.5
  }
  const [cursorX, setCursorX] = createSignal(40)
  const [badgeColor, setBadgeColor] = createSignal("#0000ff")
  const series: ChartSeries[] = [{ kind: "line", y, color: "#ff0000", width: 4 }]

  try {
    scene.update(() => (
      <Col width={width} height={height}>
        <Rect width={24} height={24} style={{ fill: badgeColor() }} />
        <Chart
          width={width}
          height={100}
          inset={{ top: 0, right: 0, bottom: 0, left: 0 }}
          x={x}
          series={series}
          xDomain={[0, count - 1]}
          yDomain={[0, 1]}
          reduction={{ mode: "auto", maxBins: 200 }}
          drawOverlay={(ctx, size) => {
            ctx.drawLine(cursorX(), 0, cursorX(), size.height, "#ffffff", 2)
          }}
        />
      </Col>
    ))
    tick(0)
    const initial = presenter.readPixels()
    // Chart sits at y=[24..124), so y=0.5 is at screen y = 24 + 50 = 74.
    expect(pixel(initial, 12, 12)[2]).toBeGreaterThanOrEqual(240)
    expect(pixel(initial, 40, 74)).toEqual([255, 255, 255, 255])
    expect(pixel(initial, 150, 74)[0]).toBeGreaterThanOrEqual(240)

    // 1. Update ONLY the disjoint sibling Rect outside the chart -> partial dirtyRect, chart untouched.
    setBadgeColor("#00ff00")
    tick(16)
    const siblingFrame = frames.at(-1)!
    if (presenter.partialRedraw) {
      expect(siblingFrame.dirtyRect).toBeDefined()
      expect(siblingFrame.dirtyRect!.y + siblingFrame.dirtyRect!.height).toBeLessThanOrEqual(24)
    }
    const afterSibling = presenter.readPixels()
    expect(pixel(afterSibling, 12, 12)[1]).toBeGreaterThanOrEqual(240)
    expect(pixel(afterSibling, 150, 74)[0]).toBeGreaterThanOrEqual(240)

    // 2. Move crosshair inside chart from x=40 to x=60 -> narrow partial dirtyRect erases x=40 and paints x=60.
    setCursorX(60)
    tick(32)
    const crosshairFrame = frames.at(-1)!
    if (presenter.partialRedraw) {
      expect(crosshairFrame.dirtyRect).toBeDefined()
      expect(crosshairFrame.dirtyRect!.width).toBeLessThan(60)
    }
    const afterCrosshair = presenter.readPixels()
    // Old crosshair at x=40 must revert cleanly to red line at y=74 and black background at y=40!
    expect(pixel(afterCrosshair, 40, 40)).toEqual([0, 0, 0, 255])
    expect(pixel(afterCrosshair, 40, 74)[0]).toBeGreaterThanOrEqual(240)
    expect(pixel(afterCrosshair, 40, 74)[1]).toBeLessThanOrEqual(10)
    // New crosshair at x=60 is bright white!
    expect(pixel(afterCrosshair, 60, 40)).toEqual([255, 255, 255, 255])
    // Untouched region outside dirtyRect (x=150) retains red chart line and green sibling badge.
    expect(pixel(afterCrosshair, 150, 74)[0]).toBeGreaterThanOrEqual(240)
    expect(pixel(afterCrosshair, 12, 12)[1]).toBeGreaterThanOrEqual(240)
  } finally {
    scene.dispose()
  }
})
