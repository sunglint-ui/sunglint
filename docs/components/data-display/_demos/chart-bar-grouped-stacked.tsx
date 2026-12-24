import { Col, Row, Text, createSignal, rawColor } from "@sunglint/ui"
import {
  Button, ChartBarSeries, ChartCrosshair, ChartGrid, ChartLegend,
  ChartRoot, ChartSubplot, ChartTooltip, ChartXAxis, ChartYAxis,
} from "@sunglint/components"

const QUARTERS = ["Q1", "Q2", "Q3", "Q4", "Q5", "Q6"]
const WEB = new Float32Array([48, 62, 55, 84, 76, 92])
const DESKTOP = new Float32Array([32, 44, 51, 66, 72, 88])
const MOBILE = new Float32Array([18, 24, 29, 36, 42, 49])

export default function ChartBarDemo() {
  const [mode, setMode] = createSignal<"grouped" | "stacked">("grouped")
  const [picked, setPicked] = createSignal("Click any bar or toggle Legend pills")

  return (
    <Col class="gap-2">
      <Row class="items-center justify-between gap-2">
        <Text text={picked()} class="text-xs text-muted-text" />
        <Row class="gap-1">
          <Button size="sm" variant={mode() === "grouped" ? "default" : "outline"} onPress={() => setMode("grouped")}>Grouped</Button>
          <Button size="sm" variant={mode() === "stacked" ? "default" : "outline"} onPress={() => setMode("stacked")}>Stacked</Button>
        </Row>
      </Row>

      <ChartRoot
        height={260}
        xScale={{ kind: "band", categories: QUARTERS }}
        xDomain={[0, QUARTERS.length]}
        xBounds={[0, QUARTERS.length]}
      >
        <ChartLegend position="top" />
        <ChartSubplot id="bars" pan={false} zoom={false}>
          <ChartGrid yTicks={4} vertical={false} />
          <ChartYAxis tickCount={4} format={v => `$${Math.round(v)}k`} />
          <ChartBarSeries
            mode={mode()}
            series={[
              { id: "web", label: "Web", y: WEB, color: rawColor("#38bdf8") },
              { id: "desktop", label: "Desktop", y: DESKTOP, color: rawColor("#a78bfa") },
              { id: "mobile", label: "Mobile", y: MOBILE, color: rawColor("#10b981") },
            ]}
            onBarClick={hit => setPicked(`${QUARTERS[hit.index]} · ${hit.label}: $${hit.value}k`)}
          />
          <ChartCrosshair horizontal={false} />
          <ChartTooltip formatY={v => `$${v.toFixed(0)}k`} />
        </ChartSubplot>
        <ChartXAxis position="bottom" />
      </ChartRoot>
    </Col>
  )
}
