/** @jsxImportSource @sunglint/ui */
/**
 * Thin Mermaid DSL adapter component (`<MermaidDiagram>`) delegating:
 * - Topological diagrams (`flowchart`/`graph`, `sequenceDiagram`, `stateDiagram-v2`)
 *   to standalone `diagram/` canvases inside `DiagramViewport`
 * - Quantitative charts (`xychart-beta`, `pie`) directly to `chart/` components
 *   (`ChartRoot`, `ChartSubplot`, `ChartBarSeries`, `ChartSeriesLayer`, `PieChart`)
 *
 * Markdown no longer owns or maintains any diagram or chart rendering code.
 */
import {
  Col, Match, Row, Show, Switch, Text, ThemeContext, createMemo, rawColor, useContext,
  type Child, type ClassList, type ClassValue, type ContainerProps, type StyleVars,
} from "@sunglint/ui"
import { defaultFontFamily, defaultMonoFamily, type DesignTheme } from "@sunglint/tailwind"
import { Code } from "../code"
import type { ChartIntervalItem } from "../chart/advanced-series"
import type { ChartDomain, ChartSeries } from "../chart/data"
import { CHART_SERIES_PALETTE, PieChart } from "../chart/pie"
import { GanttChart } from "../chart/presets"
import {
  ChartCrosshair, ChartDataLayout, ChartGrid, ChartLegend, ChartMarker,
  ChartReferenceArea, ChartReferenceLine, ChartRoot, ChartSeriesLayer,
  ChartSubplot, ChartTooltip, ChartXAxis, ChartYAxis,
} from "../chart/primitives"
import { ChartBarSeries, ChartScatterSeries, type ChartBarSeriesItem } from "../chart/series"
import { FlowchartCanvas } from "./flowchart"
import type {
  MermaidGanttChart, MermaidPieChart, MermaidQuadrantChart, MermaidXYChart,
} from "./mermaid-chart-parser"
import {
  parseMermaid,
  type MermaidDiagramAst,
  type MermaidFlowchart,
} from "./mermaid-parser"
import { SequenceCanvas } from "./sequence"
import type { MermaidSequenceDiagram } from "./sequence-engine"
import { stateDiagramToFlowchart, type MermaidStateDiagram } from "./state-engine"
import { DiagramViewport } from "./viewport"

export interface MermaidDiagramProps extends Pick<ContainerProps, "id" | "width" | "height" | "grow" | "style"> {
  readonly code: string
  readonly fontFamily?: string
  readonly codeFontFamily?: string
  readonly fontSize?: number
  readonly selectable?: boolean
  /** Show the top toolbar with diagram badge, Zoom/Source toggles, and Copy button. Defaults to `true`. */
  readonly showHeader?: boolean
  readonly class?: ClassValue
  readonly classList?: ClassList
  readonly vars?: StyleVars
}

function MermaidXYChartView(props: { readonly diagram: MermaidXYChart }): Child {
  const prepared = createMemo(() => {
    const d = props.diagram
    let maxLen = d.xCategories?.length ?? 0
    for (let i = 0; i < d.series.length; i++) {
      if (d.series[i].values.length > maxLen) maxLen = d.series[i].values.length
    }
    maxLen = Math.max(1, maxLen)

    const useCategories = Boolean(d.xCategories && d.xCategories.length > 0)
    const xValues = new Float64Array(maxLen)
    let xMin = 0
    let xMax = Math.max(1, maxLen - 1)
    if (!useCategories && d.xRange && d.xRange[1] > d.xRange[0]) {
      xMin = d.xRange[0]
      xMax = d.xRange[1]
      for (let i = 0; i < maxLen; i++) {
        xValues[i] = maxLen > 1 ? xMin + (i / (maxLen - 1)) * (xMax - xMin) : xMin
      }
    } else {
      for (let i = 0; i < maxLen; i++) xValues[i] = i
    }

    const bars: ChartBarSeriesItem[] = []
    const lines: ChartSeries[] = []
    const lineLabels: Record<string, string> = {}
    let yMin = Infinity
    let yMax = -Infinity
    let colorIdx = 0

    for (let i = 0; i < d.series.length; i++) {
      const s = d.series[i]
      const col = new Float64Array(maxLen)
      for (let k = 0; k < maxLen; k++) {
        const v = k < s.values.length ? s.values[k] : Number.NaN
        col[k] = v
        if (Number.isFinite(v)) {
          if (v < yMin) yMin = v
          if (v > yMax) yMax = v
        }
      }
      const color = rawColor(CHART_SERIES_PALETTE[colorIdx++ % CHART_SERIES_PALETTE.length])
      if (s.kind === "bar") {
        bars.push({
          id: `bar-${i}`,
          label: s.label ?? `Bar ${bars.length + 1}`,
          y: col,
          color,
        })
      } else {
        const lineId = `line-${i}`
        lines.push({
          id: lineId,
          kind: "line",
          y: col,
          color,
          width: 2,
        })
        lineLabels[lineId] = s.label ?? `Line ${lines.length}`
      }
    }

    let yDomain: ChartDomain
    if (d.yRange && d.yRange[1] > d.yRange[0]) {
      yDomain = [d.yRange[0], d.yRange[1]]
    } else {
      const lo = bars.length > 0 ? Math.min(0, Number.isFinite(yMin) ? yMin : 0) : (Number.isFinite(yMin) ? yMin : 0)
      const hi = Number.isFinite(yMax) ? yMax : 100
      const span = hi > lo ? hi - lo : 1
      yDomain = [lo, hi + span * 0.1]
    }

    const xDomain: ChartDomain = useCategories ? [0, maxLen] : [xMin, xMax > xMin ? xMax : xMin + 1]
    return { xValues, xDomain, yDomain, useCategories, bars, lines, lineLabels, horizontal: d.horizontal }
  })

  return (
    <Col width="100%" padding={12} gap={6}>
      <Show when={Boolean(props.diagram.title)}>
        <Row justify="center">
          <Text text={props.diagram.title ?? ""} class="text-sm font-semibold text-text" />
        </Row>
      </Show>
      <Show
        when={prepared().horizontal}
        fallback={
          <ChartRoot
            width="100%"
            height={260}
            x={prepared().xValues}
            xDomain={prepared().xDomain}
            xScale={
              prepared().useCategories
                ? { kind: "band", categories: props.diagram.xCategories }
                : { kind: "linear" }
            }
          >
            <ChartLegend />
            <ChartSubplot
              weight={1}
              title={props.diagram.yLabel}
              yDomain={prepared().yDomain}
            >
              <ChartGrid horizontal vertical={false} />
              <ChartYAxis />
              <ChartXAxis label={props.diagram.xLabel} />
              <Show when={prepared().bars.length > 0}>
                <ChartBarSeries series={prepared().bars} />
              </Show>
              <Show when={prepared().lines.length > 0}>
                <ChartSeriesLayer series={prepared().lines} labels={prepared().lineLabels} />
              </Show>
              <ChartCrosshair />
              <ChartTooltip />
            </ChartSubplot>
          </ChartRoot>
        }
      >
        <ChartRoot
          width="100%"
          height={260}
          x={prepared().xValues}
          xDomain={prepared().yDomain}
          xScale={{ kind: "linear" }}
        >
          <ChartLegend />
          <ChartSubplot
            weight={1}
            title={props.diagram.xLabel}
            yDomain={prepared().xDomain}
            yScale={
              prepared().useCategories
                ? { kind: "band", categories: props.diagram.xCategories }
                : { kind: "linear" }
            }
          >
            <ChartGrid horizontal={false} vertical />
            <ChartYAxis />
            <ChartXAxis label={props.diagram.yLabel} />
            <Show when={prepared().bars.length > 0}>
              <ChartBarSeries orientation="horizontal" series={prepared().bars} showLabels />
            </Show>
            <ChartCrosshair />
            <ChartTooltip />
          </ChartSubplot>
        </ChartRoot>
      </Show>
    </Col>
  )
}

function MermaidGanttView(props: { readonly diagram: MermaidGanttChart }): Child {
  const prepared = createMemo(() => {
    const d = props.diagram
    const sectionOrder: string[] = []
    const sectionColor = new Map<string, number>()
    const rows = d.tasks.map(t => t.label)
    const items: ChartIntervalItem[] = d.tasks.map((t, idx) => {
      let cIdx = sectionColor.get(t.section)
      if (cIdx === undefined) {
        cIdx = sectionOrder.length
        sectionOrder.push(t.section)
        sectionColor.set(t.section, cIdx)
      }
      const color = t.status === "crit"
        ? rawColor("#ef4444")
        : rawColor(CHART_SERIES_PALETTE[cIdx % CHART_SERIES_PALETTE.length])
      return {
        id: t.id,
        row: idx,
        label: t.label,
        start: t.startMs,
        end: t.endMs,
        progress: t.status === "done" ? 1 : t.status === "active" ? 0.5 : undefined,
        color,
        section: t.section,
      }
    })
    return { rows, items }
  })

  return (
    <Col width="100%" padding={12}>
      <GanttChart
        title={props.diagram.title}
        rows={prepared().rows}
        items={prepared().items}
      />
    </Col>
  )
}

function MermaidQuadrantView(props: { readonly diagram: MermaidQuadrantChart }): Child {
  const prepared = createMemo(() => {
    const pts = props.diagram.points
    const x = new Float64Array(pts.length)
    const y = new Float64Array(pts.length)
    const colors = pts.map((_, i) => rawColor(CHART_SERIES_PALETTE[i % CHART_SERIES_PALETTE.length]))
    for (let i = 0; i < pts.length; i++) {
      x[i] = pts[i]!.x
      y[i] = pts[i]!.y
    }
    const xLabel = props.diagram.xAxisLow && props.diagram.xAxisHigh
      ? `${props.diagram.xAxisLow} → ${props.diagram.xAxisHigh}`
      : (props.diagram.xAxisLow ?? props.diagram.xAxisHigh)
    const yLabel = props.diagram.yAxisLow && props.diagram.yAxisHigh
      ? `${props.diagram.yAxisLow} → ${props.diagram.yAxisHigh}`
      : (props.diagram.yAxisLow ?? props.diagram.yAxisHigh)
    return { x, y, colors, xLabel, yLabel }
  })

  return (
    <Col width="100%" padding={12} gap={6}>
      <Show when={Boolean(props.diagram.title)}>
        <Row justify="center">
          <Text text={props.diagram.title ?? ""} class="text-sm font-semibold text-text" />
        </Row>
      </Show>
      <ChartRoot width="100%" height={290} xDomain={[0, 1]} xScale={{ kind: "linear" }}>
        <ChartSubplot weight={1} yDomain={[0, 1]} pan={false} zoom={false}>
          <ChartYAxis label={prepared().yLabel} format={v => `${Math.round(v * 100)}%`} />
          <ChartXAxis label={prepared().xLabel} format={v => `${Math.round(v * 100)}%`} />
          <ChartDataLayout>
            <ChartReferenceArea x={[0.5, 1]} y={[0.5, 1]} fill={rawColor("#22c55e18")} label={props.diagram.quadrant1} />
            <ChartReferenceArea x={[0, 0.5]} y={[0.5, 1]} fill={rawColor("#3b82f618")} label={props.diagram.quadrant2} />
            <ChartReferenceArea x={[0, 0.5]} y={[0, 0.5]} fill={rawColor("#94a3b818")} label={props.diagram.quadrant3} />
            <ChartReferenceArea x={[0.5, 1]} y={[0, 0.5]} fill={rawColor("#f59e0b18")} label={props.diagram.quadrant4} />
            <ChartReferenceLine x={0.5} color="border" dashed />
            <ChartReferenceLine y={0.5} color="border" dashed />
            {props.diagram.points.map(pt => (
              <ChartMarker x={pt.x} y={pt.y} anchor="bottom" offsetY={-6}>
                <Text text={pt.label} class="text-[10px] font-medium text-text" />
              </ChartMarker>
            ))}
          </ChartDataLayout>
          <Show when={props.diagram.points.length > 0}>
            <ChartScatterSeries
              id="quadrant-points"
              label="Points"
              x={prepared().x}
              y={prepared().y}
              size={5}
              color={prepared().colors}
            />
          </Show>
          <ChartTooltip />
        </ChartSubplot>
      </ChartRoot>
    </Col>
  )
}

/**
 * Pure-TS GPU-rendered Mermaid diagram block supporting `flowchart`/`graph`, `sequenceDiagram`,
 * `stateDiagram`/`stateDiagram-v2`, `xychart-beta` (via `chart/`), `pie` (via `PieChart`),
 * and `gantt` (via `GanttChart` / `ChartIntervalSeries`).
 */
export function MermaidDiagram(props: MermaidDiagramProps): Child {
  const theme = useContext(ThemeContext)
  const typography = () => (theme.get() as DesignTheme).typography
  const fontFamily = () => props.fontFamily ?? typography()?.family ?? defaultFontFamily
  const codeFontFamily = () => props.codeFontFamily ?? typography()?.monoFamily ?? defaultMonoFamily
  const fontSize = () => Math.max(11, Math.round((props.fontSize ?? 13) * (typography()?.scale ?? 1)))
  const parsed = createMemo(() => parseMermaid(props.code))

  const diagramAst = createMemo<MermaidDiagramAst | undefined>(() => {
    const res = parsed()
    return res.ok ? res.diagram : undefined
  })
  const stateFlowchart = createMemo<MermaidFlowchart | undefined>(() => {
    const ast = diagramAst()
    return ast?.kind === "state" ? stateDiagramToFlowchart(ast) : undefined
  })
  const isChartKind = () => {
    const k = diagramAst()?.kind
    return k === "xychart" || k === "pie" || k === "gantt" || k === "quadrant"
  }

  const badgeLabel = () => {
    const res = parsed()
    if (res.ok) {
      if (res.diagram.kind === "flowchart") return `mermaid · flowchart (${res.diagram.direction})`
      if (res.diagram.kind === "sequence") return "mermaid · sequence"
      if (res.diagram.kind === "state") return `mermaid · state (${res.diagram.direction})`
      if (res.diagram.kind === "xychart") return "mermaid · xychart"
      if (res.diagram.kind === "gantt") return "mermaid · gantt"
      if (res.diagram.kind === "quadrant") return "mermaid · quadrant"
      return "mermaid · pie"
    }
    return res.diagramType ? `mermaid · ${res.diagramType}` : "mermaid"
  }

  return (
    <DiagramViewport
      id={props.id}
      width={props.width}
      height={props.height}
      grow={props.grow}
      style={props.style}
      class={props.class}
      vars={props.vars}
      badge={badgeLabel()}
      ariaSubject="Mermaid diagram"
      showHeader={props.showHeader}
      zoomable={parsed().ok && !isChartKind()}
      pannable={!isChartKind()}
      bareBody={isChartKind()}
      copyText={props.code}
      canShowSource={parsed().ok}
      forceSource={!parsed().ok}
      renderSource={() => (
        <Col gap={0}>
          <Show when={!parsed().ok}>
            <Row class="bg-warning/10 border-b border-border px-3 py-1.5 items-center gap-2">
              <Text
                text={!parsed().ok ? (parsed() as { error: string }).error : ""}
                class="text-xs text-warning"
              />
            </Row>
          </Show>
          <Code
            variant="flush"
            code={props.code}
            language="mermaid"
            font={`400 ${Math.max(11, fontSize() - 1)}px ${codeFontFamily()}`}
            selectable={props.selectable ?? true}
            wrap={false}
          />
        </Col>
      )}
    >
      {zoom => (
        <Switch>
          <Match when={diagramAst()?.kind === "flowchart"}>
            <FlowchartCanvas
              diagram={diagramAst() as MermaidFlowchart}
              fontSize={fontSize()}
              fontFamily={fontFamily()}
              zoom={zoom}
            />
          </Match>
          <Match when={diagramAst()?.kind === "sequence"}>
            <SequenceCanvas
              diagram={diagramAst() as MermaidSequenceDiagram}
              fontSize={fontSize()}
              fontFamily={fontFamily()}
              zoom={zoom}
            />
          </Match>
          <Match when={diagramAst()?.kind === "state" && stateFlowchart()}>
            <FlowchartCanvas
              diagram={stateFlowchart()!}
              fontSize={fontSize()}
              fontFamily={fontFamily()}
              zoom={zoom}
              ariaLabel={`Mermaid state diagram (${(diagramAst() as MermaidStateDiagram).states.length} states)`}
            />
          </Match>
          <Match when={diagramAst()?.kind === "xychart"}>
            <MermaidXYChartView diagram={diagramAst() as MermaidXYChart} />
          </Match>
          <Match when={diagramAst()?.kind === "pie"}>
            <PieChart
              title={(diagramAst() as MermaidPieChart).title}
              slices={(diagramAst() as MermaidPieChart).slices}
              showValues={(diagramAst() as MermaidPieChart).showData}
            />
          </Match>
          <Match when={diagramAst()?.kind === "gantt"}>
            <MermaidGanttView diagram={diagramAst() as MermaidGanttChart} />
          </Match>
          <Match when={diagramAst()?.kind === "quadrant"}>
            <MermaidQuadrantView diagram={diagramAst() as MermaidQuadrantChart} />
          </Match>
        </Switch>
      )}
    </DiagramViewport>
  )
}
