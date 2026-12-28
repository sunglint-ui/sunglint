import { Col, Row, Text, createSignal } from "@sunglint/ui"
import { HeatmapChart, PieChart, RadarChart } from "@sunglint/components"

const HEAT_ROWS = ["Mon", "Tue", "Wed", "Thu"]
const HEAT_COLS = ["06h", "12h", "18h", "00h"]
const HEAT_VALUES = [18, 54, 72, 24, 22, 68, 86, 30, 16, 61, 79, 28, 25, 74, 92, 34]

export default function ChartPolarAndHeatmapDemo() {
  const [status, setStatus] = createSignal("Hover or click any slice, radar vertex, or heatmap cell")

  return (
    <Col class="gap-4">
      <Text text={status()} class="text-xs text-muted-text" />

      <Row class="gap-4 flex-wrap items-start justify-around">
        <PieChart
          title="Frame Budget"
          size={190}
          showValues
          slices={[
            { label: "GPU Present", value: 44 },
            { label: "Text Shaping", value: 24 },
            { label: "Layout", value: 18 },
            { label: "Headroom", value: 14 },
          ]}
          onSliceClick={hit => setStatus(`Pie · ${hit.label}: ${hit.value} (${hit.percent.toFixed(1)}%)`)}
        />

        <RadarChart
          title="Engine Scorecard"
          size={220}
          axes={[
            { label: "Throughput", max: 100 },
            { label: "Memory", max: 100 },
            { label: "Startup", max: 100 },
            { label: "Typography", max: 100 },
            { label: "A11y", max: 100 },
          ]}
          series={[
            { label: "Sunglint", values: [96, 92, 94, 95, 90] },
            { label: "Baseline", values: [68, 60, 72, 74, 65] },
          ]}
          onPointClick={hit => setStatus(`Radar · ${hit.seriesLabel} · ${hit.axisLabel}: ${hit.value}`)}
        />
      </Row>

      <HeatmapChart
        title="Weekly Request Intensity"
        rows={HEAT_ROWS}
        cols={HEAT_COLS}
        values={HEAT_VALUES}
        showValues
        colorBarTitle="req / min"
        height={230}
        onCellClick={hit => setStatus(`Heatmap · ${hit.rowLabel} ${hit.colLabel}: ${hit.value} req/min`)}
      />
    </Col>
  )
}
