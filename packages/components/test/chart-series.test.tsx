/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import { createSignal, rawColor } from "@sunglint/ui"
import { render } from "../../testing/src/index"
import {
  ChartBarSeries, ChartCandlestickSeries, ChartCrosshair, ChartGrid, ChartLegend,
  ChartRangeSelect, ChartRoot, ChartScatterSeries, ChartSeriesLayer, ChartSubplot,
  ChartTooltip, ChartXAxis, ChartYAxis,
  type ChartBarHit, type ChartCandleHit, type ChartDomain, type ChartScatterHit,
  type SubplotFrameLayoutResult,
} from "../src/index"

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
})
