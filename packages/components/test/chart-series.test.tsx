/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import { createSignal, rawColor } from "@sunglint/ui"
import { render } from "../../testing/src/index"
import {
  AreaChart,
  BarChart,
  BoxPlotChart,
  ChartBarSeries,
  ChartBoxPlotSeries,
  ChartCandlestickSeries,
  ChartColorBar,
  ChartCrosshair,
  ChartGrid,
  ChartHeatmapSeries,
  ChartIntervalSeries,
  ChartLegend,
  ChartRangeSelect,
  ChartRoot,
  ChartScatterSeries,
  ChartSeriesLayer,
  ChartStackedAreaSeries,
  ChartSubplot,
  ChartTooltip,
  ChartXAxis,
  ChartYAxis,
  GanttChart,
  HeatmapChart,
  LineChart,
  MermaidDiagram,
  PieChart,
  RadarChart,
  ScatterChart,
  Sparkline,
  exportChartCsv,
  exportSeriesSvg,
  type ChartBarHit,
  type ChartBoxPlotHit,
  type ChartCandleHit,
  type ChartDomain,
  type ChartHeatmapHit,
  type ChartHoverState,
  type ChartIntervalHit,
  type ChartScatterHit,
  type PieChartSliceHit,
  type RadarChartVertexHit,
  type SubplotFrameLayoutResult,
} from "../src/index"
import { interpolateColorRamp } from "../src/chart/advanced-series"
import { hitTestPieSlice } from "../src/chart/pie"
import { hitTestRadarVertex } from "../src/chart/radar"

describe("Phase 3 chart series renderers", () => {
  test("ChartBarSeries supports grouped and stacked band scales, legend toggle, tooltip, and onBarClick", () => {
    const categories = ["Q1", "Q2", "Q3", "Q4"]
    const rev = new Float32Array([120, 180, 150, 240])
    const cost = new Float32Array([80, 100, 95, 130])
    const hits: ChartBarHit[] = []
    let layout: SubplotFrameLayoutResult | undefined
    const [mode, setMode] = createSignal<"grouped" | "stacked">("grouped")

    const view = render(
      () => (
        <ChartRoot
          width={640}
          height={320}
          xScale={{ kind: "band", categories }}
          xDomain={[0, 4]}
          xBounds={[0, 4]}
        >
          <ChartLegend position="top" />
          <ChartSubplot
            id="finance"
            title="Quarterly Revenue vs Cost"
            pan={false}
            zoom={false}
            onLayout={res => { layout = res }}
          >
            <ChartGrid />
            <ChartYAxis />
            <ChartBarSeries
              mode={mode()}
              series={[
                { id: "rev", label: "Revenue", y: rev, color: rawColor("#38bdf8") },
                { id: "cost", label: "Cost", y: cost, color: rawColor("#f97316") },
              ]}
              onBarClick={hit => hits.push(hit)}
            />
            <ChartCrosshair />
            <ChartTooltip />
          </ChartSubplot>
          <ChartXAxis position="bottom" />
        </ChartRoot>
      ),
      { size: { width: 640, height: 320 } },
    )

    try {
      expect(layout).toBeDefined()
      const pb = layout!.plotBounds
      // Hover over Q2 (center = 1.5 / 4 = 37.5% across plot)
      const q2X = pb.x + pb.width * (1.5 / 4)
      const midY = pb.y + pb.height * 0.5
      // Note subplot header + legend offset: use accessibility bounds of subplot or hover directly
      const legendBtn = view.getByRole("button", { name: "Toggle Revenue" })
      expect(legendBtn).toBeDefined()
      expect(view.getByRole("button", { name: "Toggle Cost" })).toBeDefined()

      // Find exact plot canvas y from legend bottom + header
      const headerNode = view.snapshot().find(n => n.label === "Quarterly Revenue vs Cost")!
      const plotCanvasY = headerNode.bounds.y + headerNode.bounds.height + 6 + pb.height * 0.5
      const plotCanvasX = pb.x + pb.width * (1.5 / 4)

      view.hover({ x: plotCanvasX, y: plotCanvasY })
      const snap = view.snapshot()
      expect(snap.some(n => n.label === "Q2")).toBe(true)
      expect(snap.some(n => n.label === "180.00")).toBe(true)
      expect(snap.some(n => n.label === "100.00")).toBe(true)

      // Click left half of Q2 group -> hits Revenue bar (index 1, value 180)
      view.click({ x: plotCanvasX - 18, y: plotCanvasY })
      expect(hits.length).toBe(1)
      expect(hits[0]!.seriesId).toBe("rev")
      expect(hits[0]!.index).toBe(1)
      expect(hits[0]!.value).toBe(180)

      // Switch to stacked mode and click near top of Q4 (index 3)
      setMode("stacked")
      view.flush()
      const q4X = pb.x + pb.width * (3.5 / 4)
      const q4TopY = headerNode.bounds.y + headerNode.bounds.height + 6 + pb.height * 0.25
      view.click({ x: q4X, y: q4TopY })
      expect(hits.length).toBe(2)
      expect(hits[1]!.index).toBe(3)
      expect(hits[1]!.seriesId).toBe("cost")
      expect(hits[1]!.stackBase).toBe(240)
      expect(hits[1]!.stackTop).toBe(370)

      // Toggle Revenue off via legend -> tooltip should only show Cost
      expect(view.click(view.getByRole("button", { name: "Toggle Revenue" }))).toBe(true)
      view.hover({ x: plotCanvasX, y: plotCanvasY })
      const snapAfter = view.snapshot()
      expect(snapAfter.some(n => n.label === "180.00")).toBe(false)
      expect(snapAfter.some(n => n.label === "100.00")).toBe(true)
    } finally {
      view.unmount()
    }
  })

  test("ChartCandlestickSeries + moving average + Volume Bar multi-subplot aggregates OHLC and Volume in tooltip", () => {
    const x = new Float64Array([1, 2, 3, 4, 5, 6])
    const open = new Float32Array([100, 105, 102, 108, 112, 109])
    const high = new Float32Array([108, 109, 110, 115, 116, 114])
    const low = new Float32Array([98, 101, 100, 106, 107, 105])
    const close = new Float32Array([105, 102, 108, 112, 109, 113])
    const sma = new Float32Array([102, 103, 105, 107, 109, 111])
    const volume = new Float32Array([1200, 950, 1800, 2400, 1500, 2100])

    const candleHits: ChartCandleHit[] = []
    let priceLayout: SubplotFrameLayoutResult | undefined
    let volLayout: SubplotFrameLayoutResult | undefined

    const view = render(
      () => (
        <ChartRoot width={700} height={420} x={x} xDomain={[0.5, 6.5]} xBounds={[0.5, 6.5]}>
          <ChartLegend position="top" />
          <ChartSubplot
            id="price"
            title="AAPL OHLC"
            weight={2}
            onLayout={res => { priceLayout = res }}
          >
            <ChartGrid />
            <ChartYAxis />
            <ChartCandlestickSeries
              id="ohlc"
              label="AAPL"
              open={open}
              high={high}
              low={low}
              close={close}
              onCandleClick={hit => candleHits.push(hit)}
            />
            <ChartSeriesLayer
              series={[{ kind: "line", id: "sma", y: sma, color: rawColor("#f59e0b"), width: 1.5 }]}
              labels={{ sma: "SMA 5" }}
            />
            <ChartCrosshair />
            <ChartTooltip />
          </ChartSubplot>

          <ChartSubplot
            id="volume"
            title="Volume"
            weight={1}
            onLayout={res => { volLayout = res }}
          >
            <ChartGrid yTicks={2} />
            <ChartYAxis tickCount={2} />
            <ChartBarSeries
              series={[{ id: "vol", label: "Vol", y: volume, color: rawColor("#6366f1") }]}
            />
            <ChartCrosshair />
          </ChartSubplot>

          <ChartXAxis position="bottom" />
        </ChartRoot>
      ),
      { size: { width: 700, height: 420 } },
    )

    try {
      expect(priceLayout).toBeDefined()
      expect(volLayout).toBeDefined()
      // Shared horizontal gutter alignment across OHLC (100..116) and Volume (0..2400)
      expect(priceLayout!.plotBounds.x).toBe(volLayout!.plotBounds.x)
      expect(priceLayout!.plotBounds.width).toBe(volLayout!.plotBounds.width)

      // Hover over candle #4 (x=4 -> frac = (4 - 0.5) / 6)
      const headerNode = view.snapshot().find(n => n.label === "AAPL OHLC")!
      const pb = priceLayout!.plotBounds
      const candle4X = pb.x + pb.width * ((4 - 0.5) / 6)
      const candle4Y = headerNode.bounds.y + headerNode.bounds.height + 6 + pb.height * 0.45

      view.hover({ x: candle4X, y: candle4Y })
      const snap = view.snapshot()
      expect(snap.some(n => n.label.includes("O 108.00 · H 115.00 · L 106.00 · C 112.00"))).toBe(true)
      expect(snap.some(n => n.label === "SMA 5")).toBe(true)
      expect(snap.some(n => n.label === "107.00")).toBe(true)
      expect(snap.some(n => n.label === "Vol")).toBe(true)
      expect(snap.some(n => n.label === "2400.00")).toBe(true)

      // Clicking candle #4 triggers onCandleClick with full OHLC payload
      view.click({ x: candle4X, y: candle4Y })
      expect(candleHits.length).toBe(1)
      expect(candleHits[0]!.index).toBe(3)
      expect(candleHits[0]!.close).toBe(112)
      expect(candleHits[0]!.bullish).toBe(true)
    } finally {
      view.unmount()
    }
  })

  test("ChartScatterSeries supports 2D nearest-point hover/click and ChartRangeSelect drag-zooms xDomain", () => {
    const sx = new Float64Array([10, 30, 50, 70, 90])
    const sy = new Float32Array([20, 80, 45, 90, 30])
    const sizes = new Float32Array([4, 7, 5, 8, 6])
    const scatterHits: ChartScatterHit[] = []
    const [domain, setDomain] = createSignal<ChartDomain>([0, 100])
    let selectedRange: ChartDomain | undefined
    let plotBounds: { x: number; y: number; width: number; height: number } | undefined

    const view = render(
      () => (
        <ChartRoot
          width={560}
          height={280}
          x={sx}
          xDomain={domain()}
          xBounds={[0, 100]}
          onXDomainChange={setDomain}
        >
          <ChartSubplot
            id="scatter-pane"
            title="Latency Distribution"
            yDomain={[0, 100]}
            pan={false}
            onLayout={res => { plotBounds = res.plotBounds }}
          >
            <ChartGrid />
            <ChartYAxis />
            <ChartScatterSeries
              id="nodes"
              label="Nodes"
              x={sx}
              y={sy}
              size={sizes}
              shape="diamond"
              color={[rawColor("#38bdf8"), rawColor("#a78bfa")]}
              onPointClick={hit => scatterHits.push(hit)}
            />
            <ChartCrosshair />
            <ChartTooltip />
          </ChartSubplot>
          <ChartXAxis position="bottom" />
        </ChartRoot>
      ),
      { size: { width: 560, height: 280 } },
    )

    try {
      expect(plotBounds).toBeDefined()
      const headerNode = view.snapshot().find(n => n.label === "Latency Distribution")!
      const plotTop = headerNode.bounds.y + headerNode.bounds.height + 6
      // Point #2 is at (50, 45) -> px = 50% width, py = (100 - 45)% = 55% height
      const ptX = plotBounds!.x + plotBounds!.width * 0.5
      const ptY = plotTop + plotBounds!.height * 0.55

      view.hover({ x: ptX + 2, y: ptY - 2 })
      expect(view.snapshot().some(n => n.label === "45.00")).toBe(true)

      view.click({ x: ptX + 2, y: ptY - 2 })
      expect(scatterHits.length).toBe(1)
      expect(scatterHits[0]!.index).toBe(2)
      expect(scatterHits[0]!.x).toBe(50)
      expect(scatterHits[0]!.y).toBe(45)
      expect(scatterHits[0]!.radius).toBe(5)
    } finally {
      view.unmount()
    }

    // Separate render verifying ChartRangeSelect drag-to-zoom updates shared xDomain
    const zoomView = render(
      () => (
        <ChartRoot
          width={560}
          height={240}
          x={sx}
          xDomain={domain()}
          xBounds={[0, 100]}
          onXDomainChange={setDomain}
        >
          <ChartSubplot
            id="range-pane"
            yDomain={[0, 100]}
            pan={false}
            onLayout={res => { plotBounds = res.plotBounds }}
          >
            <ChartYAxis />
            <ChartScatterSeries x={sx} y={sy} />
            <ChartRangeSelect zoomOnSelect onSelect={d => { selectedRange = d }} />
          </ChartSubplot>
        </ChartRoot>
      ),
      { size: { width: 560, height: 240 } },
    )

    try {
      const pb = plotBounds!
      const startX = pb.x + pb.width * 0.2
      const endX = pb.x + pb.width * 0.6
      const midY = pb.y + pb.height * 0.5
      zoomView.drag({ x: startX, y: midY }, { x: endX, y: midY })
      expect(selectedRange).toBeDefined()
      expect(selectedRange![0]).toBeCloseTo(20, 0)
      expect(selectedRange![1]).toBeCloseTo(60, 0)
      expect(domain()[0]).toBeCloseTo(20, 0)
      expect(domain()[1]).toBeCloseTo(60, 0)
    } finally {
      zoomView.unmount()
    }
  })

  test("P1: styled line curves/dashes/points, horizontal bars + labels, axis titles, and interactive PieChart", () => {
    const categories = ["Service A", "Service B", "Service C", "Service D"]
    const x = Float64Array.from([0, 1, 2, 3])
    const vals = Float64Array.from([40, 85, 62, 95])
    const target = Float64Array.from([50, 75, 70, 90])
    const horizHits: ChartBarHit[] = []
    let hLayout: SubplotFrameLayoutResult | undefined

    // 1. Styled lines (smooth, stepAfter, dashed, showPoints) + axis titles + horizontal bars + Mermaid xychart horizontal.
    const view = render(
      () => (
        <>
          <ChartRoot width={520} height={240} x={x} xDomain={[0, 4]} xScale={{ kind: "band", categories }}>
            <ChartSubplot id="styled-lines" yDomain={[0, 100]}>
              <ChartGrid />
              <ChartYAxis side="left" label="Throughput" />
              <ChartXAxis label="Services" minTickGap={10} />
              <ChartSeriesLayer
                series={[
                  { kind: "line", id: "smooth", y: vals, color: rawColor("#3b82f6"), curve: "smooth", showPoints: true, fill: rawColor("#3b82f6") },
                  { kind: "line", id: "target", y: target, color: rawColor("#f59e0b"), curve: "stepAfter", dash: [6, 4] },
                ]}
              />
            </ChartSubplot>
          </ChartRoot>

          <ChartRoot width={520} height={240} x={x} xDomain={[0, 110]} xScale={{ kind: "linear" }}>
            <ChartSubplot
              id="horiz-bars"
              yDomain={[0, 4]}
              yScale={{ kind: "band", categories }}
              onLayout={r => { hLayout = r }}
            >
              <ChartGrid horizontal={false} vertical />
              <ChartYAxis side="left" label="Service" />
              <ChartXAxis label="Latency (ms)" />
              <ChartBarSeries
                orientation="horizontal"
                showLabels
                series={[{ id: "lat", label: "Latency", y: vals, color: rawColor("#10b981") }]}
                onBarClick={hit => horizHits.push(hit)}
              />
            </ChartSubplot>
          </ChartRoot>

          <MermaidDiagram
            code={[
              "xychart-beta horizontal",
              "  title \"Horizontal Metrics\"",
              "  x-axis [Alpha, Beta, Gamma]",
              "  y-axis \"Score\" 0 --> 100",
              "  bar [30, 70, 55]",
            ].join("\n")}
          />
        </>
      ),
      { size: { width: 560, height: 900 } },
    )

    try {
      view.advanceTime(16)
      expect(hLayout).toBeDefined()
      // Axis title expands Y gutter beyond minimum 42px.
      expect(hLayout!.plotBounds.x).toBeGreaterThan(56)
      // Clicking the horizontal bar row (second ChartRoot starts at y = 240) triggers onBarClick cleanly.
      const pb = hLayout!.plotBounds
      view.click({ x: pb.x + pb.width * 0.4, y: 240 + pb.y + pb.height * 0.35 })
      expect(horizHits.length).toBe(1)
      expect(horizHits[0]!.seriesId).toBe("lat")
      expect(view.snapshot().some(n => n.label === "Horizontal Metrics")).toBe(true)
    } finally {
      view.unmount()
    }

    // 2. Polar hitTestPieSlice unit checks (top-right Q1 = slice 0, bottom-right Q2 = slice 1, inside hole = -1, outside = -1).
    const testSlices = [
      { sourceIndex: 0, startAngle: -Math.PI * 0.5, endAngle: 0 },
      { sourceIndex: 1, startAngle: 0, endAngle: Math.PI * 0.5 },
      { sourceIndex: 2, startAngle: Math.PI * 0.5, endAngle: Math.PI * 1.5 },
    ]
    expect(hitTestPieSlice(30, -30, 20, 80, testSlices)).toBe(0)
    expect(hitTestPieSlice(30, 30, 20, 80, testSlices)).toBe(1)
    expect(hitTestPieSlice(-40, 0, 20, 80, testSlices)).toBe(2)
    expect(hitTestPieSlice(5, 5, 20, 80, testSlices)).toBe(-1)
    expect(hitTestPieSlice(100, 0, 20, 80, testSlices)).toBe(-1)

    // 3. Interactive <PieChart>: click slice, hover slice, and toggle legend visibility recomputing percentages.
    const pieClicks: PieChartSliceHit[] = []
    const pieHovers: (PieChartSliceHit | undefined)[] = []
    const pieView = render(
      () => (
        <PieChart
          title="Resource Split"
          size={180}
          showValues
          slices={[
            { label: "CPU", value: 50 },
            { label: "GPU", value: 50 },
          ]}
          onSliceClick={hit => pieClicks.push(hit)}
          onSliceHover={hit => pieHovers.push(hit)}
        />
      ),
      { size: { width: 460, height: 260 } },
    )
    try {
      const img = pieView.getByRole("img", { name: "Pie chart: Resource Split (2 slices)" })
      // Right half of pie (50/50 split) is CPU (slice 0).
      const rightMid = { x: img.bounds.x + img.bounds.width * 0.78, y: img.bounds.y + img.bounds.height * 0.5 }
      pieView.hover(rightMid)
      expect(pieHovers.at(-1)?.label).toBe("CPU")
      pieView.click(rightMid)
      expect(pieClicks).toHaveLength(1)
      expect(pieClicks[0]!.label).toBe("CPU")
      expect(pieClicks[0]!.percent).toBeCloseTo(50, 1)

      // Toggle CPU off via legend button -> GPU becomes 100.0% and active slice count becomes 1!
      const toggleCpu = pieView.getByRole("button", { name: "Toggle CPU" })
      expect(pieView.click(toggleCpu)).toBe(true)
      expect(pieView.getByRole("img", { name: "Pie chart: Resource Split (1 slices)" })).toBeDefined()
      expect(pieView.snapshot().some(n => n.label === "50 (100.0%)")).toBe(true)
    } finally {
      pieView.unmount()
    }
  })

  test("P2: StackedArea, Heatmap, Interval/Gantt series, Sparkline, and high-level presets", () => {
    // 1. interpolateColorRamp bounds & output format
    expect(interpolateColorRamp(0, ["#000000", "#ffffff"])).toBe("#000000ff")
    expect(interpolateColorRamp(1, ["#000000", "#ffffff"])).toBe("#ffffffff")
    expect(interpolateColorRamp(0.5, ["#000000", "#ffffff"])).toBe("#808080ff")

    // 2. Heatmap click & tooltip
    const hmRows = ["Mon", "Tue", "Wed"]
    const hmCols = ["AM", "PM", "Eve"]
    const hmVals = new Float32Array([10, 40, 25, 30, 80, 55, 15, 60, 90])
    const hmHits: ChartHeatmapHit[] = []
    let hmBounds: SubplotFrameLayoutResult | undefined

    const hmView = render(
      () => (
        <ChartRoot width={420} height={240} xDomain={[0, 3]} xScale={{ kind: "band", categories: hmCols }}>
          <ChartSubplot
            id="hm"
            yDomain={[0, 3]}
            yScale={{ kind: "band", categories: hmRows }}
            onLayout={r => { hmBounds = r }}
          >
            <ChartYAxis />
            <ChartXAxis />
            <ChartHeatmapSeries
              rows={hmRows}
              cols={hmCols}
              values={hmVals}
              showValues
              onCellClick={hit => hmHits.push(hit)}
            />
            <ChartTooltip />
          </ChartSubplot>
        </ChartRoot>
      ),
      { size: { width: 420, height: 240 } },
    )
    try {
      hmView.advanceTime(16)
      expect(hmBounds).toBeDefined()
      const pb = hmBounds!.plotBounds
      const center = { x: pb.x + pb.width * 0.5, y: pb.y + pb.height * 0.5 }
      hmView.hover(center)
      expect(hmView.snapshot().some(n => n.label === "Tue · PM")).toBe(true)
      hmView.click(center)
      expect(hmHits).toHaveLength(1)
      expect(hmHits[0]).toEqual({ row: 1, col: 1, rowLabel: "Tue", colLabel: "PM", value: 80 })
    } finally {
      hmView.unmount()
    }

    // 3. StackedArea (percent mode) + GanttChart + Sparkline + LineChart + BarChart + AreaChart presets
    const intervalHits: ChartIntervalHit[] = []
    const presetView = render(
      () => (
        <>
          <Sparkline data={[12, 18, 15, 27, 24, 35]} width={120} height={32} ariaLabel="CPU Sparkline" />
          <LineChart
            title="Traffic vs Error"
            categories={["Jan", "Feb", "Mar", "Apr"]}
            yLabel="Requests"
            rightYLabel="Errors %"
            height={220}
            series={[
              { label: "Requests", values: [1200, 1500, 1800, 2100], curve: "smooth", showPoints: true },
              { label: "Error Rate", values: [0.4, 0.3, 0.5, 0.2], dash: [5, 4], yAxis: "right" },
            ]}
          />
          <BarChart
            title="Team Velocity"
            categories={["Alpha", "Beta", "Gamma"]}
            orientation="horizontal"
            showLabels
            height={200}
            series={[{ label: "Points", values: [42, 68, 55] }]}
          />
          <AreaChart
            title="Memory Share"
            categories={["T1", "T2", "T3", "T4"]}
            mode="percent"
            height={200}
            series={[
              { label: "Heap", values: [40, 50, 45, 60] },
              { label: "Atlas", values: [60, 50, 55, 40] },
            ]}
          />
          <GanttChart
            title="Build Schedule"
            rows={["Compile", "Test", "Deploy"]}
            xScale={{ kind: "linear" }}
            xDomain={[0, 10]}
            items={[
              { id: "c", row: 0, label: "Compile", start: 0, end: 3, progress: 1 },
              { id: "t", row: 1, label: "Test", start: 3, end: 7, progress: 0.5 },
              { id: "d", row: 2, label: "Deploy", start: 7, end: 10 },
            ]}
            onIntervalClick={hit => intervalHits.push(hit)}
          />
        </>
      ),
      { size: { width: 640, height: 1200 } },
    )
    try {
      presetView.advanceTime(16)
      const snap = presetView.snapshot()
      expect(snap.some(n => n.label === "CPU Sparkline")).toBe(true)
      expect(snap.some(n => n.label === "Traffic vs Error")).toBe(true)
      expect(snap.some(n => n.label === "Team Velocity")).toBe(true)
      expect(snap.some(n => n.label === "Memory Share")).toBe(true)
      expect(snap.some(n => n.label === "Build Schedule")).toBe(true)
      const ganttPlot = presetView.getByRole("img", { name: "Interval chart (3 intervals)" })
      // Middle row (row 1 = "Test", start=3..7 in xDomain [0, 10]) sits right at plot center (50%, 50%).
      presetView.click({
        x: ganttPlot.bounds.x + ganttPlot.bounds.width * 0.5,
        y: ganttPlot.bounds.y + ganttPlot.bounds.height * 0.5,
      })
      expect(intervalHits).toHaveLength(1)
      expect(intervalHits[0]!.item.id).toBe("t")
      expect(intervalHits[0]!.item.label).toBe("Test")
    } finally {
      presetView.unmount()
    }
  })

  test("P3: BoxPlot, ColorBar, RadarChart, keyboard subplot navigation, presets, and CSV/SVG export", () => {
    // 1. Pure CSV & SVG export (RFC 4180 escaping, NaN -> nullValue, XML escaping)
    const csv = exportChartCsv([
      { header: "Region, Name", values: ["US \"East\"", "EU", "APAC"] },
      { header: "Latency", values: Float64Array.from([12.5, Number.NaN, 18]) },
    ], { nullValue: "N/A" })
    expect(csv).toBe('"Region, Name",Latency\n"US ""East""",12.5\nEU,N/A\nAPAC,18')

    const svg = exportSeriesSvg({
      title: "Q1 <Latency> & Throughput",
      categories: ["Jan", "Feb", "Mar"],
      xLabel: "Month",
      yLabel: "ms",
      series: [
        { kind: "bar", label: "P50", values: [10, 14, 12] },
        { kind: "line", label: "P95", values: [22, 28, 25], dash: [4, 2] },
        { kind: "area", label: "Baseline", values: [5, 6, 5] },
        { kind: "scatter", label: "Peak", values: [30, 34, 29] },
      ],
    })
    expect(svg.startsWith("<svg ")).toBe(true)
    expect(svg.endsWith("</svg>")).toBe(true)
    expect(svg).toContain("Q1 &lt;Latency&gt; &amp; Throughput")
    expect(svg).toContain('stroke-dasharray="4 2"')
    expect(svg).toContain("<circle ")

    // 2. RadarChart geometry hit-test + interactive hover/click/legend toggle
    const radarAxes = [
      { label: "Speed", max: 100 },
      { label: "Memory", max: 100 },
      { label: "FPS", max: 100 },
      { label: "Bundle", max: 100 },
    ]
    const normSeries = [{
      sourceIndex: 0,
      id: "r0",
      label: "Sunglint",
      values: [100, 80, 95, 90],
      color: rawColor("#3b82f6"),
      fillOpacity: 0.22,
    }]
    // Axis 0 ("Speed", 100/100) sits straight up at 12 o'clock: (cx, cy - radius).
    const topHit = hitTestRadarVertex(120, 40, 120, 120, 80, radarAxes, normSeries, 12)
    expect(topHit?.axisLabel).toBe("Speed")
    expect(topHit?.value).toBe(100)
    expect(hitTestRadarVertex(120, 120, 120, 120, 80, radarAxes, normSeries, 12)).toBeUndefined()

    const radarClicks: RadarChartVertexHit[] = []
    const radarView = render(
      () => (
        <RadarChart
          title="Engine Scorecard"
          size={240}
          axes={radarAxes}
          series={[
            { id: "sg", label: "Sunglint", values: [100, 80, 95, 90] },
            { id: "base", label: "Baseline", values: [50, 60, 55, 70] },
          ]}
          onPointClick={h => radarClicks.push(h)}
        />
      ),
      { size: { width: 320, height: 340 } },
    )
    try {
      const img = radarView.getByRole("img", { name: "Radar chart: Engine Scorecard (2 series)" })
      // Radius = 240/2 - 38 = 82; axis 0 vertex for Sunglint (100/100) is at (cx, cy - 82).
      const vertexPt = { x: img.bounds.x + 120, y: img.bounds.y + 120 - 82 }
      radarView.hover(vertexPt)
      expect(radarView.snapshot().some(n => n.label === "Sunglint · Speed: 100")).toBe(true)
      radarView.click(vertexPt)
      expect(radarClicks).toHaveLength(1)
      expect(radarClicks[0]!.seriesLabel).toBe("Sunglint")

      // Toggle Sunglint off via legend button -> active series drops to 1.
      expect(radarView.click(radarView.getByRole("button", { name: "Toggle Sunglint" }))).toBe(true)
      expect(radarView.getByRole("img", { name: "Radar chart: Engine Scorecard (1 series)" })).toBeDefined()
    } finally {
      radarView.unmount()
    }

    // 3. BoxPlotChart (vertical click + tooltip), HeatmapChart (with ColorBar), ScatterChart presets
    const boxHits: ChartBoxPlotHit[] = []
    const p3Presets = render(
      () => (
        <>
          <BoxPlotChart
            title="Latency Distribution"
            height={220}
            items={[
              { id: "a", label: "Core", min: 5, q1: 12, median: 18, q3: 24, max: 32, outliers: [44] },
              { id: "b", label: "Web", min: 8, q1: 16, median: 26, q3: 35, max: 48 },
            ]}
            onBoxClick={h => boxHits.push(h)}
          />
          <HeatmapChart
            title="Build Matrix"
            rows={["macOS", "Linux"]}
            cols={["Debug", "Release"]}
            values={[12, 4, 15, 5]}
            colorBarTitle="Seconds"
            height={220}
          />
          <ScatterChart
            title="Throughput vs RAM"
            height={220}
            series={[
              { label: "Run A", x: [10, 20, 30], y: [100, 180, 240] },
              { label: "Run B", x: [12, 24, 36], y: [90, 150, 210] },
            ]}
          />
        </>
      ),
      { size: { width: 640, height: 820 } },
    )
    try {
      p3Presets.advanceTime(16)
      const snap = p3Presets.snapshot()
      expect(snap.some(n => n.label === "Latency Distribution")).toBe(true)
      expect(snap.some(n => n.label === "Build Matrix")).toBe(true)
      expect(snap.some(n => n.label === "Seconds: 4 to 15")).toBe(true)
      expect(snap.some(n => n.label === "Throughput vs RAM")).toBe(true)
      const boxImg = p3Presets.getByRole("img", { name: "Box plot (2 groups)" })
      // Click first box ("Core") at x = 25% of plot width
      const firstBoxPt = { x: boxImg.bounds.x + boxImg.bounds.width * 0.25, y: boxImg.bounds.y + boxImg.bounds.height * 0.5 }
      p3Presets.hover(firstBoxPt)
      expect(p3Presets.snapshot().some(n => n.label === "med 18 · IQR 12–24 · [5..32]")).toBe(true)
      p3Presets.click(firstBoxPt)
      expect(boxHits).toHaveLength(1)
      expect(boxHits[0]!.item.id).toBe("a")
    } finally {
      p3Presets.unmount()
    }

    // 4. ChartSubplot keyboard navigation (ArrowRight, End, +, 0, Escape)
    const xCol = Float64Array.from([0, 1, 2, 3, 4])
    const yCol = Float64Array.from([10, 25, 18, 40, 32])
    const [domain, setDomain] = createSignal<ChartDomain>([0, 4])
    const [hover, setHover] = createSignal<ChartHoverState | undefined>(undefined)

    const kbView = render(
      () => (
        <ChartRoot
          width={480}
          height={220}
          x={xCol}
          xDomain={domain()}
          xBounds={[0, 4]}
          onXDomainChange={setDomain}
          hover={hover()}
          onHoverChange={setHover}
        >
          <ChartSubplot
            id="kb-pane"
            accessibility={{ role: "region", label: "Keyboard chart plot" }}
          >
            <ChartYAxis />
            <ChartXAxis />
            <ChartSeriesLayer series={[{ kind: "line", id: "s", y: yCol, color: rawColor("#3b82f6") }]} />
            <ChartTooltip />
          </ChartSubplot>
        </ChartRoot>
      ),
      { size: { width: 480, height: 220 } },
    )
    try {
      kbView.advanceTime(16)
      const region = kbView.getByRole("region", { name: "Keyboard chart plot" })
      expect(kbView.focus(region)).toBe(true)
      kbView.pressKey("ArrowRight")
      expect(hover()?.sampleIndex).toBe(0)
      kbView.pressKey("ArrowRight")
      expect(hover()?.sampleIndex).toBe(1)
      kbView.pressKey("End")
      expect(hover()?.sampleIndex).toBe(4)
      kbView.pressKey("+")
      expect(domain()[1] - domain()[0]).toBeLessThan(4)
      kbView.pressKey("0")
      expect(domain()).toEqual([0, 4])
      kbView.pressKey("Escape")
      expect(hover()).toBeUndefined()
    } finally {
      kbView.unmount()
    }
  })
})
