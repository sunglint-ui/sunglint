import { Col, Text, createSignal, rawColor } from "@sunglint/ui"
import {
  ChartBarSeries, ChartCandlestickSeries, ChartCrosshair, ChartGrid, ChartLegend,
  ChartRoot, ChartSeriesLayer, ChartSubplot, ChartTooltip, ChartXAxis, ChartYAxis,
  type ChartDomain,
} from "@sunglint/components"

const COUNT = 36
const X = Float64Array.from({ length: COUNT }, (_, i) => i + 1)
const OPEN = new Float32Array(COUNT)
const HIGH = new Float32Array(COUNT)
const LOW = new Float32Array(COUNT)
const CLOSE = new Float32Array(COUNT)
const SMA = new Float32Array(COUNT)
const VOL = new Float32Array(COUNT)

let price = 142
for (let i = 0; i < COUNT; i++) {
  const delta = Math.sin(i * 0.45) * 2.8 + Math.cos(i * 0.9) * 1.4
  const o = price
  const c = o + delta
  OPEN[i] = o
  CLOSE[i] = c
  HIGH[i] = Math.max(o, c) + 1.2 + Math.abs(Math.sin(i * 1.3)) * 1.6
  LOW[i] = Math.min(o, c) - 1.1 - Math.abs(Math.cos(i * 1.1)) * 1.4
  VOL[i] = Math.round(900 + Math.abs(delta) * 420 + (i % 5) * 140)
  price = c
}
for (let i = 0; i < COUNT; i++) {
  let sum = 0
  let n = 0
  for (let k = Math.max(0, i - 4); k <= i; k++) { sum += CLOSE[k]!; n++ }
  SMA[i] = sum / n
}
const FULL: ChartDomain = [0, COUNT + 1]

export default function ChartCandlestickDemo() {
  const [selected, setSelected] = createSignal("Click any candle to inspect OHLC · Hover for synchronized OHLC + Volume")

  return (
    <Col class="gap-2">
      <Text text={selected()} class="text-xs text-muted-text" />
      <ChartRoot height={300} x={X} defaultXDomain={FULL} xBounds={FULL} minXSpan={8}>
        <ChartLegend position="top" />
        <ChartSubplot id="price" title="SGLT Price (USD)" weight={2.2}>
          <ChartGrid yTicks={4} xTicks={6} />
          <ChartYAxis tickCount={4} format={v => `$${v.toFixed(0)}`} />
          <ChartCandlestickSeries
            id="ohlc"
            label="SGLT"
            open={OPEN}
            high={HIGH}
            low={LOW}
            close={CLOSE}
            onCandleClick={hit =>
              setSelected(`Day #${hit.index + 1}: O ${hit.open.toFixed(2)}  H ${hit.high.toFixed(2)}  L ${hit.low.toFixed(2)}  C ${hit.close.toFixed(2)}`)
            }
          />
          <ChartSeriesLayer
            series={[{ kind: "line", id: "sma5", y: SMA, color: rawColor("#f59e0b"), width: 1.5 }]}
            labels={{ sma5: "SMA 5" }}
          />
          <ChartCrosshair />
          <ChartTooltip formatX={v => `Day ${Math.round(v)}`} />
        </ChartSubplot>

        <ChartSubplot id="volume" title="Volume" weight={1}>
          <ChartGrid yTicks={2} xTicks={6} />
          <ChartYAxis tickCount={2} format={v => `${(v / 1000).toFixed(1)}k`} />
          <ChartBarSeries
            series={[{ id: "vol", label: "Volume", y: VOL, color: rawColor("#6366f1"), opacity: 0.72 }]}
          />
          <ChartCrosshair />
        </ChartSubplot>

        <ChartXAxis position="bottom" tickCount={6} format={v => `D${Math.round(v)}`} />
      </ChartRoot>
    </Col>
  )
}
