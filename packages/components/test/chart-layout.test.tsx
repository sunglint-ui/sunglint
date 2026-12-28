/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import { Col, Rect, ScrollView, Text, createSignal, rawColor, type Bounds } from "@sunglint/ui"
import { FineTree } from "@sunglint/ui/host"
import { render } from "../../testing/src/index"
import {
  ChartBarSeries,
  ChartBrush,
  ChartCrosshair,
  ChartDataLayout,
  ChartGrid,
  ChartLegend,
  ChartMarker,
  ChartReferenceArea,
  ChartReferenceLine,
  ChartRoot,
  ChartSeriesLayer,
  ChartSubplot,
  ChartTooltip,
  ChartXAxis,
  ChartYAxis,
  createChartBandScale,
  createChartLinearScale,
  createChartLogScale,
  createChartTimeScale,
  projectDataRegion,
  useChartSubplot,
  type ChartDomain,
  type ChartHoverState,
  type ChartPointAnchor,
  type ChartSeries,
  type SubplotFrameLayoutResult,
} from "../src/index"
import { projectChartInputsForScale } from "../src/chart/scale"

describe("ChartScale algebra & ticks", () => {
  test("linear, time, log, and band scales invert accurately across ascending and inverted ranges", () => {
    // Linear (normal & inverted Y-up)
    for (const range of [[0, 400], [300, 0]] as const) {
      const s = createChartLinearScale([-50, 150], range)
      for (const v of [-50, 0, 25, 100, 150]) {
        expect(s.toDomain(s.toRange(v))).toBeCloseTo(v, 9)
      }
      const ticks = s.ticks(5)
      expect(ticks.length).toBeGreaterThanOrEqual(2)
      for (let i = 1; i < ticks.length; i++) expect(ticks[i]!).toBeGreaterThan(ticks[i - 1]!)
      expect(ticks.every(t => s.formatTick(t).length > 0)).toBe(true)
    }

    // Time scale (epoch ms)
    const t0 = 1_732_900_000_000
    const time = createChartTimeScale([t0, t0 + 300_000], [0, 600])
    expect(time.toDomain(time.toRange(t0 + 123_456))).toBeCloseTo(t0 + 123_456, 6)
    const timeTicks = time.ticks(6)
    expect(timeTicks.length).toBeGreaterThanOrEqual(2)
    for (let i = 1; i < timeTicks.length; i++) expect(timeTicks[i]!).toBeGreaterThan(timeTicks[i - 1]!)
    expect(time.formatTick(timeTicks[0]!)).toMatch(/\d\d:\d\d/)

    // Log scale (multiplicative inversion, pan, and zoom)
    const log = createChartLogScale([1, 10_000], [400, 0])
    for (const v of [1, 10, 50, 1000, 10_000]) {
      expect(log.toDomain(log.toRange(v))).toBeCloseTo(v, 6)
    }
    expect(log.toRange(1000)).toBeLessThan(log.toRange(10))
    const zoomed = log.zoomAt(2, 200, { bounds: [1, 10_000] })
    const logZoomed = createChartLogScale(zoomed, [400, 0])
    expect(logZoomed.toDomain(200)).toBeCloseTo(log.toDomain(200), 4)
    expect(log.ticks(5).length).toBeGreaterThanOrEqual(3)

    // Band scale (categorical)
    const cats = ["Q1", "Q2", "Q3", "Q4"]
    const band = createChartBandScale(cats, [0, 400], 0.2, 0.1)
    expect(band.bandwidth!).toBeGreaterThan(0)
    expect(band.step!).toBeGreaterThan(band.bandwidth!)
    for (let i = 0; i < cats.length; i++) {
      const [b0, b1] = band.categoryRange!(i)
      expect(b1 - b0).toBeCloseTo(band.bandwidth!, 6)
      expect(band.toRange(i)).toBeCloseTo((b0 + b1) / 2, 6)
      expect(band.toDomain(band.toRange(i))).toBeCloseTo(i, 6)
      expect(band.formatTick(i)).toBe(cats[i])
    }
  })

  test("panBy and zoomAt preserve anchor and respect bounds/minSpan invariants", () => {
    const bounds: ChartDomain = [0, 1000]
    const s = createChartLinearScale([200, 600], [0, 400])

    // Drag right by +50px shifts domain left by -50 units, preserving 400-unit span.
    const panned = s.panBy(50, bounds)
    expect(panned[0]).toBeCloseTo(150, 8)
    expect(panned[1]).toBeCloseTo(550, 8)

    // Clamp at left bound
    const clampedLeft = s.panBy(1000, bounds)
    expect(clampedLeft).toEqual([0, 400])

    // Zoom 2x around pixel 100 (data = 300) keeps data 300 at pixel 100
    const zoomed = s.zoomAt(2, 100, { bounds, minSpan: 50 })
    expect(zoomed[1] - zoomed[0]).toBeCloseTo(200, 8)
    const s2 = createChartLinearScale(zoomed, [0, 400])
    expect(s2.toRange(300)).toBeCloseTo(100, 8)

    // Min span clamped
    const minClamped = s.zoomAt(100, 200, { bounds, minSpan: 50 })
    expect(minClamped[1] - minClamped[0]).toBeCloseTo(50, 8)
  })
})

describe("projectDataRegion", () => {
  const xScale = createChartLinearScale([0, 100], [0, 500])
  const yScale = createChartLinearScale([0, 100], [200, 0])
  const size = { width: 500, height: 200 }

  test("projects rangeX, rangeY, rect, lineX, lineY, and offscreen visibility accurately", () => {
    const rx = projectDataRegion({ kind: "rangeX", x: [20, 40], insetY: 10 }, xScale, yScale, size)
    expect(rx).toEqual({ x: 100, y: 10, width: 100, height: 180, visible: true })

    const ry = projectDataRegion({ kind: "rangeY", y: [25, 75] }, xScale, yScale, size)
    expect(ry).toEqual({ x: 0, y: 50, width: 500, height: 100, visible: true })

    const rect = projectDataRegion({ kind: "rect", x: [10, 30], y: [50, 90] }, xScale, yScale, size)
    expect(rect).toEqual({ x: 50, y: 20, width: 100, height: 80, visible: true })

    // Thin rect respects minWidth / minHeight centered on mapped coordinates
    const thin = projectDataRegion({ kind: "rect", x: [50, 50], y: [50, 50], minWidth: 10, minHeight: 12 }, xScale, yScale, size)
    expect(thin).toEqual({ x: 245, y: 94, width: 10, height: 12, visible: true })

    const lx = projectDataRegion({ kind: "lineX", x: 50, hitWidth: 12 }, xScale, yScale, size)
    expect(lx).toEqual({ x: 244, y: 0, width: 12, height: 200, visible: true })

    const ly = projectDataRegion({ kind: "lineY", y: 25, hitHeight: 14 }, xScale, yScale, size)
    expect(ly).toEqual({ x: 0, y: 143, width: 500, height: 14, visible: true })

    const offLeft = projectDataRegion({ kind: "rangeX", x: [-40, -10] }, xScale, yScale, size)
    expect(offLeft.visible).toBe(false)
  })

  test("projects point markers across all 9 anchors", () => {
    const measured = { width: 40, height: 20 }
    const expected: Record<ChartPointAnchor, [number, number]> = {
      topLeft: [250, 100],
      top: [230, 100],
      topRight: [210, 100],
      left: [250, 90],
      center: [230, 90],
      right: [210, 90],
      bottomLeft: [250, 80],
      bottom: [230, 80],
      bottomRight: [210, 80],
    }
    for (const [anchor, [ex, ey]] of Object.entries(expected) as [ChartPointAnchor, [number, number]][]) {
      const box = projectDataRegion({ kind: "point", x: 50, y: 50, anchor }, xScale, yScale, size, measured)
      expect(box).toEqual({ x: ex, y: ey, width: 40, height: 20, visible: true })
    }
  })
})

describe("Multi-subplot ChartRoot & interactive data regions", () => {
  function sampleData() {
    const n = 101
    const x = new Float64Array(n)
    const price = new Float32Array(n)
    const volume = new Float32Array(n)
    for (let i = 0; i < n; i++) {
      x[i] = i
      price[i] = 50 + Math.sin(i * 0.1) * 30
      volume[i] = (i % 20) * 5
    }
    return { x, price, volume }
  }

  test("aligns plot gutters across multiple subplots with different Y label widths and distributes weighted heights", () => {
    const data = sampleData()
    let priceLayout: SubplotFrameLayoutResult | undefined
    let volumeLayout: SubplotFrameLayoutResult | undefined
    let rsiLayout: SubplotFrameLayoutResult | undefined

    const priceSeries: readonly ChartSeries[] = [
      { kind: "line", id: "price", y: data.price, color: rawColor("#0284c7") },
    ]
    const volumeSeries: readonly ChartSeries[] = [
      { kind: "line", id: "volume", y: data.volume, color: rawColor("#10b981") },
    ]

    const view = render(
      () => (
        <ChartRoot x={data.x} xDomain={[0, 100]} height={520} width="100%">
          <ChartLegend position="top" />
          <ChartSubplot
            id="price"
            title="Price"
            weight={2}
            yDomain={[0, 100_000]}
            onLayout={r => { priceLayout = r }}
          >
            <ChartYAxis side="left" format={v => `${Math.round(v).toLocaleString()} ms`} />
            <ChartGrid />
            <ChartSeriesLayer series={priceSeries} labels={{ price: "Latency" }} />
          </ChartSubplot>
          <ChartSubplot
            id="volume"
            title="Volume"
            weight={1}
            yDomain={[0, 1]}
            onLayout={r => { volumeLayout = r }}
          >
            <ChartYAxis side="left" format={v => v.toFixed(1)} />
            <ChartGrid />
            <ChartSeriesLayer series={volumeSeries} labels={{ volume: "Throughput" }} />
          </ChartSubplot>
          <ChartSubplot
            id="rsi"
            weight={1}
            yDomain={[0, 100]}
            onLayout={r => { rsiLayout = r }}
          >
            <ChartYAxis side="left" />
            <ChartGrid />
          </ChartSubplot>
          <ChartXAxis position="bottom" />
        </ChartRoot>
      ),
      { size: { width: 800, height: 520 } },
    )

    try {
      view.advanceTime(16)
      expect(priceLayout).toBeDefined()
      expect(volumeLayout).toBeDefined()
      expect(rsiLayout).toBeDefined()

      // All 3 subplots share the EXACT same horizontal plot column driven by the widest Y axis ("100,000 ms").
      expect(priceLayout!.plotBounds.x).toBeGreaterThanOrEqual(70)
      expect(volumeLayout!.plotBounds.x).toBe(priceLayout!.plotBounds.x)
      expect(rsiLayout!.plotBounds.x).toBe(priceLayout!.plotBounds.x)
      expect(volumeLayout!.plotBounds.width).toBe(priceLayout!.plotBounds.width)
      expect(rsiLayout!.plotBounds.width).toBe(priceLayout!.plotBounds.width)

      // Weighted height ratio: weight 2 pane is roughly twice weight 1 panes.
      expect(priceLayout!.size.height).toBeGreaterThan(volumeLayout!.size.height * 1.7)
      expect(Math.abs(volumeLayout!.size.height - rsiLayout!.size.height)).toBeLessThanOrEqual(2)

      // Legend exposes series from both subplots and toggles visibility cleanly.
      const latencyBtn = view.getByRole("button", { name: "Toggle Latency" })
      const throughputBtn = view.getByRole("button", { name: "Toggle Throughput" })
      expect(latencyBtn.checked).toBe(true)
      expect(throughputBtn.checked).toBe(true)
      view.click(latencyBtn)
      view.advanceTime(16)
      expect(view.getByRole("button", { name: "Toggle Latency" }).checked).toBe(false)
    } finally {
      view.unmount()
    }
  })

  test("synchronizes pan, wheel zoom, crosshair hover, and multi-subplot tooltip across panes", () => {
    const data = sampleData()
    const [xDomain, setXDomain] = createSignal<ChartDomain>([0, 100])
    const [hoverState, setHoverState] = createSignal<ChartHoverState | undefined>(undefined)
    let topBounds: Bounds | undefined

    const priceSeries: readonly ChartSeries[] = [
      { kind: "line", id: "price", y: data.price, color: rawColor("#0284c7") },
    ]
    const volumeSeries: readonly ChartSeries[] = [
      { kind: "line", id: "volume", y: data.volume, color: rawColor("#f97316") },
    ]

    const view = render(
      () => (
        <ChartRoot
          x={data.x}
          xDomain={xDomain()}
          xBounds={[0, 100]}
          minXSpan={10}
          onXDomainChange={setXDomain}
          onHoverChange={setHoverState}
          height={420}
          width="100%"
        >
          <ChartSubplot id="top" weight={1} yDomain={[0, 100]} onLayout={r => { topBounds = r.plotBounds }}>
            <ChartYAxis side="left" width={50} />
            <ChartGrid />
            <ChartSeriesLayer series={priceSeries} labels={{ price: "Price" }} />
            <ChartCrosshair />
            <ChartTooltip />
          </ChartSubplot>
          <ChartSubplot id="bottom" weight={1} yDomain={[0, 100]}>
            <ChartYAxis side="left" width={50} />
            <ChartGrid />
            <ChartSeriesLayer series={volumeSeries} labels={{ volume: "Volume" }} />
            <ChartCrosshair />
          </ChartSubplot>
          <ChartXAxis position="bottom" />
        </ChartRoot>
      ),
      { size: { width: 650, height: 420 } },
    )

    try {
      view.advanceTime(16)
      expect(topBounds).toBeDefined()
      const cx = topBounds!.x + topBounds!.width * 0.5
      const cy = topBounds!.y + topBounds!.height * 0.5

      // Hovering top subplot publishes synchronized dataX and displays tooltip with both subplots' series.
      view.hover({ x: cx, y: cy })
      view.advanceTime(16)
      expect(hoverState()).toBeDefined()
      expect(hoverState()!.activePaneId).toBe("top")
      expect(hoverState()!.dataX).toBeCloseTo(50, 0)
      expect(view.snapshot().some(n => n.label === "Price")).toBe(true)
      expect(view.snapshot().some(n => n.label === "Volume")).toBe(true)

      // Wheel zoom in on top subplot narrows shared xDomain around center (~50).
      view.scroll({ x: cx, y: cy }, -120)
      view.advanceTime(16)
      const [z0, z1] = xDomain()
      expect(z1 - z0).toBeLessThan(95)
      expect((z0 + z1) / 2).toBeCloseTo(50, 0)

      // Dragging left inside top subplot pans shared xDomain right.
      const beforePan = xDomain()
      view.drag({ x: cx, y: cy }, { x: cx - 60, y: cy })
      view.advanceTime(16)
      expect(xDomain()[0]).toBeGreaterThan(beforePan[0])
      expect(xDomain()[1] - xDomain()[0]).toBeCloseTo(beforePan[1] - beforePan[0], 4)

      // Leaving window clears hover cleanly.
      view.hover()
      view.advanceTime(16)
      expect(hoverState()).toBeUndefined()
    } finally {
      view.unmount()
    }
  })

  test("ChartDataLayout maps Brush, ReferenceArea, draggable ReferenceLine, and Marker into interactive views", () => {
    const data = sampleData()
    const [brush, setBrush] = createSignal<ChartDomain>([20, 60])
    const [sla, setSla] = createSignal(50)
    let regionClicks = 0
    let markerClicks = 0
    let plotBounds: Bounds | undefined

    const view = render(
      () => (
        <ChartRoot x={data.x} xDomain={[0, 100]} xBounds={[0, 100]} height={320} width="100%">
          <ChartSubplot
            id="main"
            yDomain={[0, 100]}
            onLayout={r => { plotBounds = r.plotBounds }}
          >
            <ChartYAxis side="left" width={50} />
            <ChartDataLayout>
              <ChartReferenceArea
                x={[65, 85]}
                label="Incident"
                onClick={() => { regionClicks++ }}
              />
              <ChartReferenceLine
                y={sla()}
                label="SLA"
                draggable
                bounds={[0, 100]}
                onChange={setSla}
              />
              <ChartBrush
                domain={brush()}
                minSpan={10}
                onChange={setBrush}
              />
              <ChartMarker
                x={10}
                y={80}
                label="Peak Marker"
                onClick={() => { markerClicks++ }}
              >
                <Rect width={16} height={16} style={{ fill: rawColor("#ef4444"), radius: 8 }} />
              </ChartMarker>
            </ChartDataLayout>
          </ChartSubplot>
        </ChartRoot>
      ),
      { size: { width: 550, height: 320 } },
    )

    try {
      view.advanceTime(16)
      expect(plotBounds).toBeDefined()
      expect(plotBounds!.width).toBe(500)

      // 1. ReferenceArea maps [65, 85] to x = 50 + [325, 425] (width = 100) and responds to clicks
      // (click near top of Incident so it doesn't land on the y=50 draggable SLA ReferenceLine above it).
      const areaBtn = view.getByRole("button", { name: "Incident" })
      expect(areaBtn.bounds.x).toBeCloseTo(50 + 325, 0)
      expect(areaBtn.bounds.width).toBeCloseTo(100, 0)
      view.click({ x: areaBtn.bounds.x + 20, y: areaBtn.bounds.y + 24 })
      expect(regionClicks).toBe(1)

      // 2. Marker maps (10, 80) to (50 + 50, plotY + plotH * 0.2) and responds to clicks.
      const markerBtn = view.getByRole("button", { name: "Peak Marker" })
      expect(markerBtn.bounds.x + markerBtn.bounds.width / 2).toBeCloseTo(100, 0)
      view.click(markerBtn)
      expect(markerClicks).toBe(1)
      for (const [index, key] of ["Enter", " "].entries()) {
        expect(view.focus(view.getByRole("button", { name: "Peak Marker" }))).toBe(true)
        view.pressKey(key)
        expect(markerClicks).toBe(2 + index)
      }
      view.press(view.getByRole("button", { name: "Peak Marker" }))
      expect(markerClicks).toBe(4)

      // 3. Draggable ReferenceLine moves Y threshold upward in data space.
      const lineSlider = view.getByRole("slider", { name: "SLA" })
      const lineCenter = {
        x: lineSlider.bounds.x + lineSlider.bounds.width * 0.85,
        y: lineSlider.bounds.y + lineSlider.bounds.height / 2,
      }
      view.drag(lineCenter, { x: lineCenter.x, y: lineCenter.y - 60 })
      view.advanceTime(16)
      expect(sla()).toBeGreaterThan(65)

      // 4. ChartBrush body drag shifts [20, 60] right while preserving 40-unit span.
      const brushBody = view.getByRole("slider", { name: "Brush selection" })
      const bodyCenter = {
        x: brushBody.bounds.x + brushBody.bounds.width / 2,
        y: brushBody.bounds.y + brushBody.bounds.height / 2,
      }
      view.drag(bodyCenter, { x: bodyCenter.x + 50, y: bodyCenter.y })
      view.advanceTime(16)
      expect(brush()[0]).toBeCloseTo(30, 0)
      expect(brush()[1]).toBeCloseTo(70, 0)

      // 5. ChartBrush right handle drag expands/shrinks end while keeping start fixed.
      const rightHandle = view.getByRole("slider", { name: "Brush selection end" })
      const rhCenter = {
        x: rightHandle.bounds.x + rightHandle.bounds.width / 2,
        y: rightHandle.bounds.y + rightHandle.bounds.height / 2,
      }
      view.drag(rhCenter, { x: rhCenter.x + 50, y: rhCenter.y })
      view.advanceTime(16)
      expect(brush()[0]).toBeCloseTo(30, 0)
      expect(brush()[1]).toBeCloseTo(80, 0)
    } finally {
      view.unmount()
    }
  })

  test("ChartSubplot consumes wheel zoom/pan at domain limits and over data regions without leaking to outer ScrollView", () => {
    const data = sampleData()
    const [xDomain, setXDomain] = createSignal<ChartDomain>([0, 100])
    let outerScrollY = 0
    let plotBounds: Bounds | undefined

    const view = render(
      () => (
        <ScrollView width={640} height={240} onScroll={y => { outerScrollY = y }}>
          <Col width="100%" gap={16}>
            <ChartRoot
              x={data.x}
              xDomain={xDomain()}
              xBounds={[0, 100]}
              minXSpan={20}
              onXDomainChange={setXDomain}
              height={200}
              width="100%"
            >
              <ChartSubplot id="main" yDomain={[0, 100]} onLayout={r => { plotBounds = r.plotBounds }}>
                <ChartYAxis side="left" width={48} />
                <ChartSeriesLayer series={[{ kind: "line", id: "p", y: data.price, color: rawColor("#38bdf8") }]} />
                <ChartDataLayout>
                  <ChartReferenceArea x={[35, 65]} label="Focus Zone" onClick={() => {}} />
                </ChartDataLayout>
              </ChartSubplot>
            </ChartRoot>
            <Rect height={400} width="100%" />
          </Col>
        </ScrollView>
      ),
      { size: { width: 640, height: 240 } },
    )

    try {
      view.advanceTime(16)
      expect(plotBounds).toBeDefined()
      const cx = plotBounds!.x + plotBounds!.width * 0.5
      const cy = plotBounds!.y + plotBounds!.height * 0.5

      // 1. Already at full [0, 100] xBounds: zooming OUT further must NOT leak to outer ScrollView.
      view.scroll({ x: cx, y: cy }, 240)
      view.advanceTime(16)
      expect(outerScrollY).toBe(0)
      expect(xDomain()).toEqual([0, 100])

      // 2. Scrolling directly over the interactive ReferenceArea zooms in AND does not leak.
      const area = view.getByRole("button", { name: "Focus Zone" })
      const areaCenter = {
        x: area.bounds.x + area.bounds.width * 0.5,
        y: area.bounds.y + area.bounds.height * 0.5,
      }
      view.scroll(areaCenter, -300)
      view.advanceTime(16)
      expect(outerScrollY).toBe(0)
      expect(xDomain()[1] - xDomain()[0]).toBeLessThan(85)

      // 3. Zooming in repeatedly past minXSpan (20) must remain clamped and never leak.
      for (let i = 0; i < 6; i++) view.scroll(areaCenter, -400)
      view.advanceTime(16)
      expect(outerScrollY).toBe(0)
      expect(xDomain()[1] - xDomain()[0]).toBeCloseTo(20, 1)

      // 4. Scrolling below the chart (outside ChartSubplot) still scrolls the outer ScrollView normally.
      view.scroll({ x: 100, y: 225 }, 80)
      view.advanceTime(16)
      expect(outerScrollY).toBeGreaterThan(0)
    } finally {
      view.unmount()
    }
  })

  test("ChartRoot, ChartSubplot, ChartLegend, and ChartDataLayout primitives accept cva class overrides", () => {
    const data = sampleData()
    const tree = new FineTree(() => {}, () => {})
    tree.mount(() => (
      <ChartRoot
        x={data.x}
        height={220}
        class="p-2 rounded-xl bg-surface/85 border border-border"
      >
        <ChartLegend class="gap-2" />
        <ChartSubplot
          id="styled-pane"
          title="Latency"
          class="rounded-xl bg-panel border border-accent/50"
        >
          <ChartYAxis side="left" width={48} />
          <ChartSeriesLayer series={[{ kind: "line", id: "p", y: data.price, color: rawColor("#38bdf8") }]} />
          <ChartDataLayout>
            <ChartReferenceArea
              x={[20, 40]}
              label="Zone"
              class="rounded-md bg-accent/15 border border-accent/50"
            />
            <ChartBrush
              domain={[10, 50]}
              onChange={() => {}}
              class="rounded-lg border border-accent"
            />
          </ChartDataLayout>
        </ChartSubplot>
      </ChartRoot>
    ))

    const rootNode = tree.root.children[0]
    const rootProps = rootNode.spec.props as Record<string, any>
    expect(rootProps.padding).toBe(8)
    expect(rootProps.style.fill).toBe("surface/85")
    expect(rootProps.style.radius).toBe(12)

    const subplotNode = rootNode.children[1]
    const plotRect = subplotNode.children.find(c => c.spec.props.layoutRole === "plot" && c.spec.kind === "rect")!
    const plotProps = plotRect.spec.props as Record<string, any>
    expect(plotProps.style.radius).toBe(12)
    expect(plotProps.style.border).toEqual({ width: 1, color: "accent/50" })
  })

  test("P0 (CH-1): projectChartInputsForScale aligns band X and log Y projections identically to ChartScale", () => {
    // 50 randomized band X scales: linear projection on projected xDomain equals bandScale.toRange to < 1e-9 px.
    let seed = 0x12345678
    const rng = () => {
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
      return seed / 0x100000000
    }
    for (let trial = 0; trial < 50; trial++) {
      const n = 2 + Math.floor(rng() * 12)
      const cats = Array.from({ length: n }, (_, i) => `C${i}`)
      const pInner = rng() * 0.6
      const pOuter = rng() * 0.5
      const plotW = 120 + rng() * 600
      const x = Float64Array.from({ length: n }, (_, i) => i)
      const y = Float64Array.from({ length: n }, () => 10 + rng() * 90)
      const series: ChartSeries[] = [{ kind: "line", id: "l", y, color: rawColor("#38bdf8") }]
      const xScale = { kind: "band" as const, categories: cats, paddingInner: pInner, paddingOuter: pOuter }
      const proj = projectChartInputsForScale(x, series, [0, n], [0, 100], xScale, { kind: "linear" })

      const bandScale = createChartBandScale(cats, [0, plotW], pInner, pOuter, [0, n])
      const linearProj = createChartLinearScale(proj.xDomain!, [0, plotW])
      for (let i = 0; i < n; i++) {
        expect(Math.abs(linearProj.toRange(proj.x[i]!) - bandScale.toRange(i))).toBeLessThan(1e-9)
      }
    }

    // 50 randomized log Y scales (base 10 & base 2): projected Y maps identically to createChartLogScale, and <=0 becomes NaN gap.
    for (let trial = 0; trial < 50; trial++) {
      const base = trial % 2 === 0 ? 10 : 2
      const plotH = 120 + rng() * 400
      const d0 = 0.1 + rng() * 5
      const d1 = d0 * (10 + rng() * 1000)
      const x = Float64Array.from([0, 1, 2, 3, 4])
      const y = Float64Array.from([d0, -5, Math.sqrt(d0 * d1), 0, d1])
      const series: ChartSeries[] = [{ kind: "line", id: "log-l", y, color: rawColor("#10b981") }]
      const proj = projectChartInputsForScale(x, series, [0, 4], [d0, d1], { kind: "linear" }, { kind: "log", base })

      const logScale = createChartLogScale([d0, d1], [plotH, 0], base)
      const linearProj = createChartLinearScale(proj.yDomain!, [plotH, 0])
      const projY = (proj.series[0] as Extract<ChartSeries, { kind: "line" }>).y
      expect(Number.isNaN(projY[1]!)).toBe(true)
      expect(Number.isNaN(projY[3]!)).toBe(true)
      for (const idx of [0, 2, 4]) {
        expect(Math.abs(linearProj.toRange(projY[idx]!) - logScale.toRange(y[idx]!))).toBeLessThan(1e-9)
      }
    }
  })

  test("P0 (CH-2 & CH-3): independent dual Y-axis domains, band tooltip range, and right-axis mirror fallback", () => {
    const cats = ["Q1", "Q2", "Q3", "Q4"]
    const x = Float64Array.from([0, 1, 2, 3])
    const revenue = Float64Array.from([1000, 2000, 3000, 4000])
    const margin = Float64Array.from([0.1, 0.25, 0.4, 0.55])
    const bandLo = Float64Array.from([800, 1700, 2600, 3500])
    const bandHi = Float64Array.from([1200, 2300, 3400, 4500])

    let plotBounds: Bounds | undefined
    let capturedSub: ReturnType<typeof useChartSubplot> | undefined

    function Probe() {
      capturedSub = useChartSubplot()
      return null
    }

    const view = render(
      () => (
        <ChartRoot
          x={x}
          xDomain={[0, 4]}
          xScale={{ kind: "band", categories: cats }}
          width="100%"
          height={280}
        >
          <ChartLegend />
          <ChartSubplot id="dual" onLayout={r => { plotBounds = r.plotBounds }}>
            <ChartGrid horizontal vertical={false} />
            <ChartYAxis side="left" />
            <ChartYAxis side="right" format={v => `${Math.round(v * 100)}%`} />
            <ChartXAxis />
            <ChartBarSeries
              yAxis="left"
              series={[{ id: "rev", label: "Revenue", y: revenue, color: rawColor("#3b82f6") }]}
            />
            <ChartSeriesLayer
              yAxis="left"
              series={[{ kind: "band", id: "ci", yMin: bandLo, yMax: bandHi, color: rawColor("#3b82f6"), opacity: 0.2 }]}
              labels={{ ci: "Confidence" }}
            />
            <ChartSeriesLayer
              yAxis="right"
              series={[{ kind: "line", id: "margin", y: margin, color: rawColor("#f59e0b"), width: 2 }]}
              labels={{ margin: "Margin" }}
            />
            <ChartCrosshair />
            <ChartTooltip />
            <Probe />
          </ChartSubplot>
        </ChartRoot>
      ),
      { size: { width: 640, height: 280 } },
    )

    try {
      view.advanceTime(16)
      expect(plotBounds).toBeDefined()
      expect(capturedSub).toBeDefined()
      expect(capturedSub!.hasRightYAxis()).toBe(true)
      // Left axis spans revenue & confidence band (~[0, 4500]); right axis stays strictly isolated around margin [0.1, 0.55].
      expect(capturedSub!.yDomain()[1]).toBeGreaterThanOrEqual(4000)
      expect(capturedSub!.rightYDomain()[0]).toBeGreaterThan(0)
      expect(capturedSub!.rightYDomain()[0]).toBeLessThanOrEqual(0.1)
      expect(capturedSub!.rightYDomain()[1]).toBeGreaterThanOrEqual(0.55)
      expect(capturedSub!.rightYDomain()[1]).toBeLessThan(1)

      // Hover over Q2 (band center index 1) and verify Tooltip displays bar, band range, AND right-axis line!
      const band = createChartBandScale(cats, [0, plotBounds!.width], 0.2, 0.1, [0, 4])
      const hoverX = plotBounds!.x + band.toRange(1)
      const hoverY = plotBounds!.y + plotBounds!.height * 0.5
      view.hover({ x: hoverX, y: hoverY })
      view.advanceTime(16)

      const snap = view.snapshot()
      expect(snap.some(n => n.label === "Q2")).toBe(true)
      expect(snap.some(n => n.label === "Revenue")).toBe(true)
      expect(snap.some(n => n.label === "Confidence")).toBe(true)
      expect(snap.some(n => n.label === "1700.00 – 2300.00")).toBe(true)
      expect(snap.some(n => n.label === "Margin")).toBe(true)
      expect(snap.some(n => n.label === "0.25")).toBe(true)
    } finally {
      view.unmount()
    }

    // Verify backward compat: a subplot with NO right-axis series mirrors left yDomain on <ChartYAxis side="right" />.
    let mirroredLeft: ChartDomain | undefined
    let mirroredRight: ChartDomain | undefined
    let mirroredHasRight = true
    function MirrorProbe() {
      const sub = useChartSubplot()
      mirroredLeft = sub.yDomain()
      mirroredRight = sub.rightYDomain()
      mirroredHasRight = sub.hasRightYAxis()
      return null
    }
    const mirrorView = render(
      () => (
        <ChartRoot x={x} xDomain={[0, 3]} width="100%" height={200}>
          <ChartSubplot id="single" yDomain={[10, 90]}>
            <ChartYAxis side="right" />
            <MirrorProbe />
          </ChartSubplot>
        </ChartRoot>
      ),
      { size: { width: 400, height: 200 } },
    )
    try {
      mirrorView.advanceTime(16)
      expect(mirroredHasRight).toBe(false)
      expect(mirroredLeft).toEqual([10, 90])
      expect(mirroredRight).toEqual([10, 90])
    } finally {
      mirrorView.unmount()
    }
  })
})
