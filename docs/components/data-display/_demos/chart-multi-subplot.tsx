import { Col, Row, Text, createSignal, rawColor } from "@sunglint/ui"
import {
  Button, ChartBrush, ChartCrosshair, ChartDataLayout, ChartGrid, ChartLegend,
  ChartMarker, ChartReferenceArea, ChartReferenceLine, ChartRoot, ChartSeriesLayer,
  ChartSubplot, ChartTooltip, ChartXAxis, ChartYAxis,
  type ChartDomain,
} from "@sunglint/components"

const N = 240
const X = Float64Array.from({ length: N }, (_, i) => i)
const SIGNAL = Float32Array.from({ length: N }, (_, i) =>
  Math.sin(i * 0.08) * 0.65 + Math.cos(i * 0.21) * 0.25 + (i === 120 ? 0.55 : 0),
)
const LOAD = Float32Array.from({ length: N }, (_, i) =>
  Math.max(8, Math.min(96, 42 + Math.sin(i * 0.06) * 26 + (i > 110 && i < 130 ? 22 : 0))),
)
const FULL: ChartDomain = [0, N - 1]

export default function ChartMultiSubplotDemo() {
  const [xDomain, setXDomain] = createSignal<ChartDomain>(FULL)
  const [alertY, setAlertY] = createSignal(0.72)
  const [status, setStatus] = createSignal("Drag chart to pan, wheel to zoom, or drag Alert line & bottom Brush")

  return (
    <Col class="gap-2">
      <Row class="items-center justify-between gap-2">
        <Text text={status()} maxLines={1} overflow="ellipsis" class="text-xs text-muted-text" />
        <Button size="sm" variant="outline" onPress={() => {
            setXDomain(FULL)
            setAlertY(0.72)
            setStatus("Reset viewport and alert threshold")
          }}>Reset</Button>
      </Row>

      <ChartRoot
        height={290}
        x={X}
        xDomain={xDomain()}
        xBounds={FULL}
        minXSpan={20}
        onXDomainChange={setXDomain}
      >
        <ChartLegend position="top" />
        <ChartSubplot id="signal" title="Signal (V)" weight={1.8} yDomain={[-1.2, 1.4]}>
          <ChartGrid yTicks={4} xTicks={6} />
          <ChartYAxis tickCount={4} format={v => v.toFixed(1)} />
          <ChartSeriesLayer
            series={[{ kind: "line", id: "sig", y: SIGNAL, color: rawColor("#38bdf8"), width: 1.75, fill: rawColor("#38bdf8"), fillOpacity: 0.14 }]}
            labels={{ sig: "Signal" }}
          />
          <ChartDataLayout>
            <ChartReferenceArea
              x={[150, 182]}
              label="Window"
              fill={rawColor("#f59e0b22")}
              hoverFill={rawColor("#f59e0b3a")}
              borderColor={rawColor("#f59e0b99")}
              onClick={() => {
                setXDomain([135, 200])
                setStatus("Zoomed to annotated window [150, 182]")
              }}
            />
            <ChartReferenceLine
              y={alertY()}
              label={`Alert ${alertY().toFixed(2)}`}
              color={rawColor("#f59e0b")}
              draggable
              bounds={[-1.2, 1.4]}
              onChange={v => {
                setAlertY(v)
                setStatus(`Alert threshold moved to ${v.toFixed(2)}V`)
              }}
            />
            <ChartMarker
              x={120}
              y={SIGNAL[120]!}
              anchor="left"
              offsetX={6}
              label="Peak"
              onClick={() => {
                setXDomain([95, 145])
                setStatus("Inspected peak at sample #120")
              }}
            >
              <Row class="px-1.5 py-0.5 rounded-full bg-accent">
                <Text text="Peak" accessibility={false} class="text-xs font-semibold text-on-accent" />
              </Row>
            </ChartMarker>
          </ChartDataLayout>
          <ChartCrosshair />
          <ChartTooltip formatX={v => `t=${Math.round(v)}`} />
        </ChartSubplot>

        <ChartSubplot id="load" title="Compute Load (%)" weight={1} yDomain={[0, 100]}>
          <ChartGrid yTicks={3} xTicks={6} />
          <ChartYAxis tickCount={3} format={v => `${Math.round(v)}%`} />
          <ChartSeriesLayer
            series={[{ kind: "line", id: "cpu", y: LOAD, color: rawColor("#a78bfa"), width: 1.5, fill: rawColor("#a78bfa"), fillOpacity: 0.16 }]}
            labels={{ cpu: "Load" }}
          />
          <ChartCrosshair />
          <ChartTooltip formatX={v => `t=${Math.round(v)}`} />
        </ChartSubplot>

        <ChartXAxis position="bottom" tickCount={6} />
      </ChartRoot>

      <ChartRoot height={32} x={X} xDomain={FULL} xBounds={FULL} minLeftGutter={44}>
        <ChartSubplot id="overview" minHeight={26} plotTopInset={2} plotBottomInset={2} yDomain={[-1.2, 1.4]} pan={false} zoom={false}>
          <ChartSeriesLayer
            series={[{ kind: "line", id: "mini", y: SIGNAL, color: rawColor("#38bdf8"), width: 1 }]}
          />
          <ChartDataLayout>
            <ChartBrush domain={xDomain()} bounds={FULL} minSpan={20} onChange={setXDomain} />
          </ChartDataLayout>
        </ChartSubplot>
      </ChartRoot>
    </Col>
  )
}
