import { Col, Row, Text } from "@sunglint/ui"
import {
  AreaChart, BoxPlotChart, LineChart, Sparkline,
} from "@sunglint/components"

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun"]

export default function ChartPresetsAndDualAxisDemo() {
  return (
    <Col class="gap-4">
      <Row class="items-center justify-between gap-3 rounded-lg border border-border bg-panel px-3 py-2">
        <Col class="gap-0.5">
          <Text text="Frame Throughput (fps)" class="text-xs text-muted-text" />
          <Text text="118.4 fps" class="text-sm font-semibold text-text" />
        </Col>
        <Sparkline data={[92, 104, 98, 112, 115, 118, 116, 120, 118]} width={160} height={32} />
      </Row>

      <LineChart
        title="Requests vs Error Rate (Dual Y-Axis)"
        categories={MONTHS}
        yLabel="Req / s"
        rightYLabel="Error %"
        height={230}
        series={[
          { label: "Throughput", values: [1200, 1480, 1620, 1890, 2150, 2410], curve: "smooth", showPoints: true, fill: true },
          { label: "Error Rate", values: [0.42, 0.35, 0.38, 0.26, 0.21, 0.18], dash: [6, 4], yAxis: "right" },
        ]}
      />

      <AreaChart
        title="Memory Allocation Share (100% Stacked)"
        categories={MONTHS}
        mode="percent"
        height={210}
        series={[
          { label: "GPU Atlas", values: [42, 46, 48, 50, 52, 54] },
          { label: "Layout Arena", values: [28, 26, 25, 24, 23, 22] },
          { label: "JS Heap", values: [30, 28, 27, 26, 25, 24] },
        ]}
      />

      <BoxPlotChart
        title="Render Latency Distribution (ms)"
        yLabel="ms"
        height={210}
        items={[
          { label: "Parse", min: 0.4, q1: 0.9, median: 1.4, q3: 2.1, max: 3.0, outliers: [4.2] },
          { label: "Layout", min: 0.8, q1: 1.5, median: 2.2, q3: 3.1, max: 4.4 },
          { label: "Paint", min: 1.1, q1: 1.8, median: 2.6, q3: 3.4, max: 4.8, outliers: [6.1] },
        ]}
      />
    </Col>
  )
}
