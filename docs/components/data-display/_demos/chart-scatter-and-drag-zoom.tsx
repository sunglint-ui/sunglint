import { Col, Row, Text, createSignal, rawColor } from "@sunglint/ui"
import {
  Button, ChartCrosshair, ChartGrid, ChartRangeSelect, ChartRoot,
  ChartScatterSeries, ChartSubplot, ChartTooltip, ChartXAxis, ChartYAxis,
  type ChartDomain,
} from "@sunglint/components"

const POINTS = 48
const SX = Float64Array.from({ length: POINTS }, (_, i) => 5 + (i / (POINTS - 1)) * 90)
const SY = Float32Array.from({ length: POINTS }, (_, i) => 18 + Math.sin(i * 0.42) * 28 + (i % 7) * 6)
const RADII = Float32Array.from({ length: POINTS }, (_, i) => 3.5 + (i % 5) * 1.6)
const FULL: ChartDomain = [0, 100]

export default function ChartScatterDemo() {
  const [xDomain, setXDomain] = createSignal<ChartDomain>(FULL)
  const [info, setInfo] = createSignal("Drag across the plot to zoom into an X range")

  return (
    <Col class="gap-2">
      <Row class="items-center justify-between gap-2">
        <Text text={info()} class="text-xs text-muted-text" />
        <Button size="sm" variant="outline" onPress={() => {
            setXDomain(FULL)
            setInfo("Reset to full [0, 100] range")
          }}>Reset Zoom</Button>
      </Row>

      <ChartRoot
        height={250}
        x={SX}
        xDomain={xDomain()}
        xBounds={FULL}
        onXDomainChange={setXDomain}
      >
        <ChartSubplot id="scatter" yDomain={[0, 100]} pan={false}>
          <ChartGrid yTicks={4} xTicks={5} />
          <ChartYAxis tickCount={4} format={v => `${Math.round(v)}ms`} />
          <ChartScatterSeries
            id="nodes"
            label="Latency"
            x={SX}
            y={SY}
            size={RADII}
            color={[rawColor("#38bdf8"), rawColor("#a78bfa"), rawColor("#34d399")]}
          />
          <ChartRangeSelect
            zoomOnSelect
            minSpan={8}
            onSelect={range => setInfo(`Zoomed to [${range[0].toFixed(1)}, ${range[1].toFixed(1)}]`)}
          />
          <ChartCrosshair />
          <ChartTooltip formatX={v => `x=${v.toFixed(1)}`} formatY={v => `${v.toFixed(1)}ms`} />
        </ChartSubplot>
        <ChartXAxis position="bottom" tickCount={5} />
      </ChartRoot>
    </Col>
  )
}
