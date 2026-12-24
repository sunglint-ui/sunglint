/** @jsxImportSource @sunglint/ui */
import { expect, test } from "bun:test"
import {
  CanvasLayer, Col, Rect, ScrollView, createSignal, signal, useCustomPassHost,
  type CustomPassBackend, type CustomPassDrawConfig, type CustomPassHandle, type CustomPassShader,
} from "@sunglint/ui"
import {
  Compositor, FineTree, createScene, isCustomPass,
  type FrameStats, type ScenePresenter,
} from "@sunglint/ui/host"
import { darkTheme } from "@sunglint/tailwind"
import { render } from "../../testing/src/index"
import { Chart } from "../src/chart/chart"
import {
  packBandColumn, packRelativeX, prepareChartWindow, reduceSeriesMinMax, visibleSlice,
  type ChartBandSeries, type ChartDomain, type ChartLineSeries, type ChartSeries,
} from "../src/chart/data"
import { ChartGpuEngine } from "../src/chart/gpu"
import { buildChartPlot, createChartPlot, resolveChartInset, type ChartPlot } from "../src/chart/plot"

const noop = () => {}
const unsupported = () => { throw new Error("Unexpected call") }

interface MockGpuState {
  readonly presenter: ScenePresenter & CustomPassBackend
  readonly liveBuffers: Map<number, Uint8Array>
  readonly livePasses: Map<number, { shader: CustomPassShader; config: CustomPassDrawConfig }>
  readonly registeredShaders: Set<number>
  readonly writes: { id: number; byteLength: number }[]
  readonly frames: FrameStats[]
  lastPlan?: ReturnType<Compositor["plan"]>
}

function createMockGpuPresenter(): MockGpuState {
  const compositor = new Compositor()
  const liveBuffers = new Map<number, Uint8Array>()
  const livePasses = new Map<number, { shader: CustomPassShader; config: CustomPassDrawConfig }>()
  const registeredShaders = new Set<number>()
  const writes: { id: number; byteLength: number }[] = []
  const frames: FrameStats[] = []
  let nextBuf = 1
  let nextPass = 1

  const state: MockGpuState = {
    liveBuffers,
    livePasses,
    registeredShaders,
    writes,
    frames,
    presenter: {
      createStorageBuffer(byteLength) {
        const id = nextBuf++
        liveBuffers.set(id, new Uint8Array(byteLength))
        return id
      },
      writeStorageBuffer(id, offset, data) {
        const buf = liveBuffers.get(id)
        if (!buf) throw new Error(`Unknown buffer ${id}`)
        buf.set(data, offset)
        writes.push({ id, byteLength: data.byteLength })
      },
      releaseStorageBuffer(id) {
        liveBuffers.delete(id)
      },
      registerCustomPassShader(shader) {
        registeredShaders.add(shader.id)
      },
      createCustomPass(shader, config) {
        registeredShaders.add(shader.id)
        const resourceId = nextPass++
        livePasses.set(resourceId, { shader, config: { ...config } })
        return { passKind: shader.id, resourceId, hasCompute: shader.hasCompute }
      },
      updateCustomPass(handle, config) {
        const entry = livePasses.get(handle.resourceId)
        if (!entry) throw new Error(`Unknown custom pass ${handle.resourceId}`)
        entry.config = { ...config }
      },
      releaseCustomPass(handle) {
        livePasses.delete(handle.resourceId)
      },
      render({ size, scale, tables, batches }) {
        const orderWrites = tables.order.flush(noop, false)
        const instanceWrites = tables.instances.flush(noop, false)
        const rectWrites = tables.rects.flush(noop, false)
        const anchorWrites = tables.anchors.flush(noop, false)
        state.lastPlan = compositor.plan(batches, {
          width: size.width, height: size.height,
          pixelWidth: Math.round(size.width * scale), pixelHeight: Math.round(size.height * scale),
        })
        state.lastPlan.commit()
        return { orderWrites, instanceWrites, rectWrites, anchorWrites, textureUploads: 0, drawCalls: state.lastPlan.commands.length }
      },
      dispose: noop,
    },
  }
  return state
}

function createGpuScene(mock: MockGpuState, viewTree?: FineTree) {
  let pending: ((now: number) => void) | undefined
  const scene = createScene({
    viewTree,
    viewport: () => ({ width: 400, height: 240, scale: 2 }),
    requestFrame(cb) { pending = cb; return () => { if (pending === cb) pending = undefined } },
    presenter: mock.presenter,
    text: { measureText: () => 0, wrapEditorText: unsupported, prepareText: unsupported, prepareParagraph: unsupported, clearCache: noop },
    lineTextures: { emitText: unsupported, emitTextLine: unsupported, emitParagraph: unsupported, prune: noop, dispose: noop },
    imageTextures: { image: unsupported, svg: unsupported, prune: noop, dispose: noop },
    connectInput: () => ({
      focus: { register: unsupported, hasTarget: () => false, remove: noop, reconcile: noop, dispose: noop },
      pointer: { reconcile: noop, dispose: noop }, viewHost: unsupported, openLink: unsupported,
    }),
    theme: { get: () => darkTheme },
    onFrame: stats => mock.frames.push(stats),
    onError: err => { throw err },
  })
  return {
    scene,
    tick(now = 0) {
      const cb = pending
      if (!cb) throw new Error("Expected a scheduled frame")
      pending = undefined
      cb(now)
    },
    hasPending: () => pending !== undefined,
  }
}

test("visibleSlice pads one sample outside each viewport edge and rejects disjoint domains", () => {
  const x = new Float32Array([0, 10, 20, 30, 40, 50])
  expect(visibleSlice(x, 15, 35)).toEqual({ start: 1, end: 5, count: 4 })
  expect(visibleSlice(x, 0, 50)).toEqual({ start: 0, end: 6, count: 6 })
  expect(visibleSlice(x, 20, 20)).toEqual({ start: 1, end: 4, count: 3 })
  expect(visibleSlice(x, 100, 200)).toEqual({ start: 0, end: 0, count: 0 })
  expect(visibleSlice(x, -50, -10)).toEqual({ start: 0, end: 0, count: 0 })
  expect(visibleSlice(new Float32Array(0), 0, 10)).toEqual({ start: 0, end: 0, count: 0 })
})

test("reusing a chart window preserves exact slices at Float64 edges and duplicate timestamps", () => {
  const epoch = 1_732_900_000_000
  const x = Float64Array.from([0, 0.125, 0.125, 0.25, 0.5, 1, 1, 1.25], time => epoch + time)
  const previous = prepareChartWindow(x, [epoch + 0.2, epoch + 0.85])
  const domains: ChartDomain[] = [
    [epoch + 0.22, epoch + 0.8],
    [epoch + 0.125, epoch + 1],
    [epoch + 0.124, epoch + 1.001],
    [epoch + 2, epoch + 3],
  ]
  for (const domain of domains) {
    expect(prepareChartWindow(x, domain, previous)).toEqual(prepareChartWindow(x, domain))
  }
})

test("packRelativeX preserves sub-millisecond Float64 timestamps and avoids copying Float32Array", () => {
  const f32 = new Float32Array([1, 2, 3, 4])
  const direct = packRelativeX(f32)
  expect(direct.originX).toBe(0)
  expect(direct.data).toBe(f32)

  const epoch = 1_732_900_000_000
  const f64 = new Float64Array([epoch, epoch + 0.25, epoch + 0.5, epoch + 0.75])
  const shifted = packRelativeX(f64)
  expect(shifted.originX).toBe(epoch)
  expect(Array.from(shifted.data)).toEqual([0, 0.25, 0.5, 0.75])
})

test("reduceSeriesMinMax preserves single-sample spikes, NaN gaps, sparse interpolation, and band envelopes", () => {
  const n = 1000
  const x = new Float32Array(n)
  const y = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    x[i] = i
    y[i] = 0
  }
  y[500] = 10
  y[501] = -7
  // Put a NaN gap across an entire bin [200..210)
  for (let i = 200; i < 210; i++) y[i] = Number.NaN

  const line: ChartLineSeries = { kind: "line", y, color: "#38bdf8" }
  const slice = visibleSlice(x, 0, 999)
  const reduced = reduceSeriesMinMax(x, line, slice, 0, 999, 100)
  expect(reduced.binCount).toBe(100)
  // Bin 50 covers [499.5, 509.49) -> must preserve both -7 and +10 spikes
  expect(reduced.data[50 * 4]).toBe(-7)
  expect(reduced.data[50 * 4 + 1]).toBe(10)
  // Bin 20 covers [199.8, 209.79) -> all NaN
  expect(Number.isNaN(reduced.data[20 * 4]!)).toBe(true)

  // Sparse non-uniform interpolation: 2 points at x=0 (y=0) and x=100 (y=100) across 10 bins
  const sparseX = new Float32Array([0, 100])
  const sparseY = new Float32Array([0, 100])
  const sparseReduced = reduceSeriesMinMax(sparseX, { kind: "line", y: sparseY, color: "#fff" }, { start: 0, end: 2, count: 2 }, 0, 100, 10)
  // Bin 5 covers x=[50, 60] -> interpolated yFirst=50, yLast=60
  expect(sparseReduced.data[5 * 4]).toBeCloseTo(50, 4)
  expect(sparseReduced.data[5 * 4 + 1]).toBeCloseTo(60, 4)
  expect(sparseReduced.data[5 * 4 + 2]).toBeCloseTo(50, 4)
  expect(sparseReduced.data[5 * 4 + 3]).toBeCloseTo(60, 4)

  // Band envelope preservation
  const yLo = new Float32Array(n).fill(1)
  const yHi = new Float32Array(n).fill(2)
  yLo[750] = -3
  yHi[752] = 9
  const band: ChartBandSeries = { kind: "band", yMin: yLo, yMax: yHi, color: "#22c55e" }
  const bandReduced = reduceSeriesMinMax(x, band, slice, 0, 999, 100)
  expect(bandReduced.data[75 * 4]).toBe(-3)
  expect(bandReduced.data[75 * 4 + 1]).toBe(9)
  expect(packBandColumn(yLo, yHi, 2)).toEqual(new Float32Array([1, 2, 1, 2]))
})

test("Chart pans across frames with zero X/Y data re-uploads, zero drawCallbacks, zero instanceWrites, and clean disposal", () => {
  const mock = createMockGpuPresenter()
  const { scene, tick } = createGpuScene(mock)
  const count = 2000
  const x = new Float32Array(count)
  const y = new Float32Array(count)
  const bandLo = new Float32Array(count)
  const bandHi = new Float32Array(count)
  for (let i = 0; i < count; i++) {
    x[i] = i
    y[i] = Math.sin(i * 0.05)
    bandLo[i] = y[i]! - 0.25
    bandHi[i] = y[i]! + 0.25
  }
  const series: ChartSeries[] = [
    { kind: "band", yMin: bandLo, yMax: bandHi, color: "#22c55e", opacity: 0.25 },
    { kind: "line", y, color: "#38bdf8", width: 2, fill: "#38bdf8", fillOpacity: 0.15 },
  ]
  const [xDomain, setXDomain] = createSignal<ChartDomain>([0, 400])

  try {
    scene.update(() => (
      <Chart
        width={400}
        height={240}
        x={x}
        series={series}
        xDomain={xDomain()}
        yDomain={[-2, 2]}
        reduction={{ mode: "auto", maxBins: 256 }}
      />
    ))
    tick(0)

    expect(mock.lastPlan!.customPasses.length).toBeGreaterThan(0)
    expect(mock.lastPlan!.commands.some(isCustomPass)).toBe(true)
    const initialBufferCount = mock.liveBuffers.size
    const initialPassCount = mock.livePasses.size
    expect(initialBufferCount).toBeGreaterThanOrEqual(5)
    // Direct mode only creates the 3 active direct passes (band + line fill + line stroke).
    expect(initialPassCount).toBe(3)

    // Pan 5 frames while zoomed in (direct mode): only 64-byte uniform writes should happen.
    mock.writes.length = 0
    for (let step = 1; step <= 5; step++) {
      setXDomain([step * 50, step * 50 + 400])
      tick(step * 16)
      const frame = mock.frames.at(-1)!
      expect(frame.drawCallbacks).toBe(0)
      expect(frame.instanceWrites).toBe(0)
      expect(frame.orderWrites).toBe(0)
      expect(frame.rectWrites).toBe(0)
      expect(frame.layoutPasses).toBe(0)
    }
    // Every write during panning must be a 64-byte uniform update (zero X/Y column re-uploads).
    expect(mock.writes.length).toBeGreaterThan(0)
    expect(mock.writes.every(w => w.byteLength === 64)).toBe(true)

    // Zoom out across the reduction threshold (2000 visible > 256 * 2): switches once to GPU reduced handles,
    // and subsequent pans in reduced mode again have zero drawCallbacks and zero instanceWrites.
    setXDomain([0, 1999])
    tick(160)
    expect(mock.frames.at(-1)!.instanceWrites).toBe(0)
    const activeComputes = [...mock.livePasses.values()].filter(
      p => p.shader.hasCompute && (p.config.workgroups?.[0] ?? 0) > 0,
    )
    expect(activeComputes).toHaveLength(2)

    setXDomain([100, 1899])
    tick(176)
    const reducedPanFrame = mock.frames.at(-1)!
    expect(reducedPanFrame.drawCallbacks).toBe(0)
    expect(reducedPanFrame.instanceWrites).toBe(0)
  } finally {
    scene.dispose()
  }
  // Every GPU buffer and custom pass handle must be released on dispose.
  expect(mock.liveBuffers.size).toBe(0)
  expect(mock.livePasses.size).toBe(0)
})

test("useCustomPassHost activates reactively when a pre-mounted FineTree attaches to createScene", () => {
  const tree = new FineTree()
  const observed: boolean[] = []
  function Probe() {
    const host = useCustomPassHost()
    observed.push(host.get() !== undefined)
    return <Chart width={200} height={120} x={new Float32Array([0, 1, 2])} series={[{ kind: "line", y: new Float32Array([0, 1, 0]), color: "#38bdf8" }]} />
  }
  // Mount tree BEFORE createScene (mirrors @sunglint/native window startup).
  tree.mount(() => <Probe />, signal(darkTheme))
  expect(observed).toEqual([false])

  const mock = createMockGpuPresenter()
  const { scene, tick } = createGpuScene(mock, tree)
  try {
    tick(0)
    // Once attached to the GPU presenter, Chart upgrades to GPU CustomPass automatically.
    expect(mock.livePasses.size).toBeGreaterThan(0)
    expect(mock.lastPlan!.customPasses.length).toBeGreaterThan(0)
  } finally {
    scene.dispose()
  }
  expect(mock.liveBuffers.size).toBe(0)
  expect(mock.livePasses.size).toBe(0)
})

test("ChartGpuEngine caches X and Y uploads independently per column", () => {
  const mock = createMockGpuPresenter()
  let presents = 0
  const engine = new ChartGpuEngine({
    ...mock.presenter,
    requestPresent() { presents++ },
  })
  const x = new Float32Array([0, 1, 2, 3])
  const y1 = new Float32Array([1, 2, 3, 4])
  const y2 = new Float32Array([4, 3, 2, 1])
  try {
    engine.sync({
      x,
      series: [{ kind: "line", y: y1, color: "#38bdf8" }, { kind: "line", y: y2, color: "#f97316" }],
      xDomain: [0, 3],
      yDomain: [0, 5],
      theme: darkTheme,
    })
    expect(engine.xUploads).toBe(1)
    expect(engine.yUploads).toBe(2)

    // Pan only -> 0 X uploads, 0 Y uploads
    engine.sync({
      x,
      series: [{ kind: "line", y: y1, color: "#38bdf8" }, { kind: "line", y: y2, color: "#f97316" }],
      xDomain: [1, 3],
      yDomain: [0, 5],
      theme: darkTheme,
    })
    expect(engine.xUploads).toBe(1)
    expect(engine.yUploads).toBe(2)

    // Swap only y2 -> 0 X uploads, +1 Y upload (y1 stays cached!)
    const y2Next = new Float32Array([2, 2, 2, 2])
    engine.sync({
      x,
      series: [{ kind: "line", y: y1, color: "#38bdf8" }, { kind: "line", y: y2Next, color: "#f97316" }],
      xDomain: [1, 3],
      yDomain: [0, 5],
      theme: darkTheme,
    })
    expect(engine.xUploads).toBe(1)
    expect(engine.yUploads).toBe(3)
    expect(presents).toBe(3)
  } finally {
    engine.dispose()
  }
  expect(mock.liveBuffers.size).toBe(0)
  expect(mock.livePasses.size).toBe(0)
})

test("ChartGpuEngine skips reducePass updateCustomPass when only yDomain or styling changes", () => {
  const mock = createMockGpuPresenter()
  let reduceUpdates = 0
  const host = {
    ...mock.presenter,
    updateCustomPass(handle: CustomPassHandle, config: CustomPassDrawConfig) {
      if (handle.hasCompute) reduceUpdates++
      mock.presenter.updateCustomPass(handle, config)
    },
    requestPresent() {},
  }
  const engine = new ChartGpuEngine(host)
  const n = 2000
  const x = new Float32Array(n)
  const y = new Float32Array(n)
  for (let i = 0; i < n; i++) { x[i] = i; y[i] = Math.sin(i * 0.01) }

  try {
    engine.sync({
      x,
      series: [{ kind: "line", y, color: "#38bdf8", width: 1.5 }],
      xDomain: [0, n - 1],
      yDomain: [-1, 1],
      reduction: { mode: "gpu", maxBins: 128 },
      theme: darkTheme,
    })
    expect(reduceUpdates).toBe(1)
    const reducePass = [...mock.livePasses.values()].find(p => p.shader.hasCompute)!
    expect(reducePass.config.computeOnUpdate).toBe(true)

    // Changing only yDomain, color, and lineWidth must NOT re-trigger reducePass!
    engine.sync({
      x,
      series: [{ kind: "line", y, color: "#f97316", width: 3 }],
      xDomain: [0, n - 1],
      yDomain: [-2, 2],
      reduction: { mode: "gpu", maxBins: 128 },
      theme: darkTheme,
    })
    expect(reduceUpdates).toBe(1)

    // Changing xDomain DOES re-trigger reducePass!
    engine.sync({
      x,
      series: [{ kind: "line", y, color: "#f97316", width: 3 }],
      xDomain: [200, n - 1],
      yDomain: [-2, 2],
      reduction: { mode: "gpu", maxBins: 128 },
      theme: darkTheme,
    })
    expect(reduceUpdates).toBe(2)
  } finally {
    engine.dispose()
  }
})

test("Chart falls back cleanly to 2D CanvasLayer rendering in headless scenes without a CustomPassBackend", () => {
  const x = new Float32Array([0, 1, 2, 3, 4])
  const y = new Float32Array([0.2, 0.8, Number.NaN, 0.4, 0.9])
  const lo = new Float32Array([0.1, 0.5, 0.2, 0.2, 0.6])
  const hi = new Float32Array([0.3, 0.9, 0.4, 0.6, 1.0])
  const app = render(() => (
    <Chart
      width={320}
      height={200}
      x={x}
      series={[
        { kind: "band", yMin: lo, yMax: hi, color: "#22c55e", opacity: 0.25 },
        { kind: "line", y, color: "#38bdf8", width: 2, fill: "#38bdf8", fillOpacity: 0.2 },
      ]}
      yDomain={[0, 1]}
      drawOverlay={(ctx, size) => { ctx.drawLine(size.width * 0.5, 0, size.width * 0.5, size.height, "#ffffff", 1) }}
    />
  ))
  try {
    expect(() => app.flush()).not.toThrow()
  } finally {
    app.unmount()
  }
})

test("Chart wheel handler returning consumed delta prevents ScrollView leakage at domain boundaries", () => {
  let scrolled = 0
  const x = new Float32Array([0, 10, 20, 30, 40])
  const y = new Float32Array([0, 1, 0.5, 1, 0])
  let wheelEvents = 0
  const app = render(() => (
    <ScrollView height={200} onScroll={next => { scrolled = next }}>
      <Col gap={12}>
        <Chart
          height={160}
          x={x}
          series={[{ kind: "line", y, color: "#38bdf8" }]}
          xDomain={[0, 40]}
          yDomain={[0, 1]}
          onWheel={event => ({ x: event.deltaX, y: event.deltaY })}
        >
          <CanvasLayer
            inset={{ top: 12, right: 12, bottom: 24, left: 48 }}
            onWheel={event => {
              wheelEvents++
              return { x: event.deltaX, y: event.deltaY }
            }}
          />
        </Chart>
        <Rect height={400} />
      </Col>
    </ScrollView>
  ), { size: { width: 320, height: 200 } })
  try {
    app.flush()
    // Wheel over the chart plot area: consumed by Chart, parent ScrollView stays at 0.
    app.scroll({ x: 160, y: 80 }, 120)
    app.scroll({ x: 160, y: 80 }, { x: 80, y: 0 })
    app.flush()
    expect(wheelEvents).toBe(2)
    expect(scrolled).toBe(0)

    // Wheel over the chart axis margin (x = 12, outside plot inset left = 48): still consumed by Chart's outer onWheel.
    app.scroll({ x: 12, y: 80 }, 120)
    app.flush()
    expect(scrolled).toBe(0)

    // Wheel below the chart (y = 180): scrolls the outer ScrollView normally.
    app.scroll({ x: 160, y: 180 }, 120)
    app.flush()
    expect(scrolled).toBeGreaterThan(0)
  } finally {
    app.unmount()
  }
})

test("buildChartPlot projects inset coordinates, data/pixel conversions, and nearestIndex accurately", () => {
  const x = new Float64Array([10, 20, 30, 40, 50])
  const inset = resolveChartInset({ top: 10, right: 20, bottom: 30, left: 40 })
  const window = prepareChartWindow(x, [10, 50])
  const plot = buildChartPlot({ width: 260, height: 140 }, inset, x, window, [0, 100])

  expect(plot.bounds).toEqual({ x: 40, y: 10, width: 200, height: 100 })
  expect(plot.dataToPlot(30, 25)).toEqual({ x: 100, y: 75 })
  expect(plot.plotToData({ x: 100, y: 75 })).toEqual({ x: 30, y: 25 })
  expect(plot.canvasToPlot({ x: 140, y: 85 })).toEqual({ x: 100, y: 75 })
  expect(plot.canvasToData({ x: 140, y: 85 })).toEqual({ x: 30, y: 25 })
  expect(plot.containsCanvasPoint({ x: 40, y: 10 })).toBe(true)
  expect(plot.containsCanvasPoint({ x: 39, y: 10 })).toBe(false)
  expect(plot.containsCanvasPoint({ x: 241, y: 10 })).toBe(false)

  expect(plot.nearestIndex(0)).toBe(0)
  expect(plot.nearestIndex(24)).toBe(1)
  expect(plot.nearestIndex(26)).toBe(2)
  expect(plot.nearestIndex(999)).toBe(4)
  expect(plot.nearestIndex(Number.NaN)).toBe(-1)
})

test("Chart shares ChartPlot across plotRef, drawBackground, and drawOverlay with inset and zero GPU re-uploads on zoom", () => {
  const mock = createMockGpuPresenter()
  const tree = new FineTree(noop, noop)
  const { scene, tick } = createGpuScene(mock, tree)
  const plotRef = createChartPlot()

  const x = new Float32Array([0, 10, 20, 30, 40])
  const y = new Float32Array([0, 50, 100, 50, 0])
  const [xDomain, setXDomain] = createSignal<ChartDomain>([0, 40])
  const bgPlots: ChartPlot[] = []
  const overlayPlots: ChartPlot[] = []

  try {
    scene.update(() => (
      <Chart
        width={400}
        height={240}
        inset={{ top: 20, right: 20, bottom: 20, left: 60 }}
        x={x}
        series={[{ kind: "line", y, color: "#38bdf8" }]}
        xDomain={xDomain()}
        plotRef={plotRef}
        drawBackground={(_ctx, _size, _interaction, plot) => { bgPlots.push(plot) }}
        drawOverlay={(_ctx, _size, _interaction, plot) => { overlayPlots.push(plot) }}
      />
    ))
    tick(16)

    const plot = plotRef.plot.get()
    expect(plot).toBeDefined()
    expect(plot!.bounds).toEqual({ x: 60, y: 20, width: 320, height: 200 })
    expect(plot!.xDomain).toEqual([0, 40])
    // Auto-resolved yDomain from [0, 100] with 5% padding => [-5, 105]
    expect(plot!.yDomain[0]).toBeCloseTo(-5, 6)
    expect(plot!.yDomain[1]).toBeCloseTo(105, 6)
    expect(bgPlots[bgPlots.length - 1]!.bounds).toEqual(plot!.bounds)
    expect(overlayPlots[overlayPlots.length - 1]!.bounds).toEqual(plot!.bounds)
    expect(plot!.canvasToData({ x: 220, y: 120 }).x).toBeCloseTo(20, 6)

    // Zoom 2x around canvas X = 220 (plot X = 160 -> data X = 20) using plotRef's shared scale.
    const nextDomain = plot!.xScale.zoomAt(2, plot!.canvasToPlot({ x: 220, y: 120 }).x, { bounds: plot!.window.extent })
    expect(nextDomain).toEqual([10, 30])
    setXDomain(nextDomain)
    tick(32)

    const zoomedPlot = plotRef.plot.get()!
    expect(zoomedPlot.xDomain).toEqual([10, 30])
    expect(zoomedPlot.dataToPlot(20, 50).x).toBeCloseTo(160, 6)
    expect(overlayPlots[overlayPlots.length - 1]!.xDomain).toEqual([10, 30])

    // Unmounting detaches and resets plotRef.
    scene.update(() => <Rect width={10} height={10} />)
    tick(48)
    expect(plotRef.plot.get()).toBeUndefined()
  } finally {
    scene.dispose()
  }
})
