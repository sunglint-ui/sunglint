/** @jsxImportSource @sunglint/ui */
/**
 * High-level declarative chart presets composing `@sunglint/components` `chart/` primitives
 * with zero rendering duplication:
 * - `<Sparkline>` (compact inline trendline/area for tables & KPI cards)
 * - `<LineChart>` (single or dual-axis line chart with optional smooth/step/dashed curves)
 * - `<BarChart>` (vertical or horizontal grouped/stacked bar chart)
 * - `<AreaChart>` (stacked or 100%-normalized stacked area chart)
 * - `<GanttChart>` (timeline / Gantt interval bar chart)
 */
import {
  Col, Rect, Row, Show, Text, createMemo, rawColor, withAlpha,
  type Child, type ClassValue, type ContainerProps, type PaintColor, type StyleVars,
} from "@sunglint/ui"
import {
  ChartBoxPlotSeries,
  ChartColorBar,
  ChartHeatmapSeries,
  ChartIntervalSeries,
  ChartStackedAreaSeries,
  type ChartBoxPlotHit,
  type ChartBoxPlotItem,
  type ChartHeatmapHit,
  type ChartIntervalHit,
  type ChartIntervalItem,
  type ChartStackedAreaItem,
} from "./advanced-series"
import type { ChartYAxisSide } from "./context"
import type { ChartColumn, ChartDomain, ChartLineCurve, ChartSeries } from "./data"
import { CHART_SERIES_PALETTE } from "./pie"
import {
  ChartCrosshair, ChartGrid, ChartLegend, ChartRoot, ChartSeriesLayer,
  ChartSubplot, ChartTooltip, ChartXAxis, ChartYAxis,
} from "./primitives"
import type { ChartScaleOptions } from "./scale"
import {
  ChartBarSeries, ChartScatterSeries,
  type ChartBarHit, type ChartBarSeriesItem, type ChartScatterHit, type ChartScatterShape,
} from "./series"

function toFloat64(values: ChartColumn | readonly number[]): Float64Array {
  if (values instanceof Float64Array) return values
  const out = new Float64Array(values.length)
  for (let i = 0; i < values.length; i++) out[i] = values[i]!
  return out
}

function indexColumn(length: number): Float64Array {
  const out = new Float64Array(length)
  for (let i = 0; i < length; i++) out[i] = i
  return out
}

// ---------------------------------------------------------------------------
// 1. <Sparkline> — Compact Inline Trendline / Area
// ---------------------------------------------------------------------------

export interface SparklineProps {
  readonly data: ChartColumn | readonly number[]
  readonly width?: number
  readonly height?: number
  readonly color?: PaintColor
  /** Fill translucent area under the sparkline (default `true`). */
  readonly fill?: boolean
  readonly strokeWidth?: number
  /** Highlight the final finite value with a circular dot (default `true`). */
  readonly showLastPoint?: boolean
  readonly ariaLabel?: string
}

export function Sparkline(props: SparklineProps): Child {
  const width = () => Math.max(24, Math.round(props.width ?? 120))
  const height = () => Math.max(12, Math.round(props.height ?? 32))

  return (
    <Rect
      width={width()}
      height={height()}
      accessibility={{
        role: "img",
        label: props.ariaLabel ?? `Sparkline (${props.data.length} points)`,
      }}
      draw={(canvas, size) => {
        const data = props.data
        const n = data.length
        if (n === 0 || size.width <= 2 || size.height <= 2) return

        let lo = Infinity
        let hi = -Infinity
        let lastIdx = -1
        for (let i = 0; i < n; i++) {
          const v = data[i]!
          if (!Number.isFinite(v)) continue
          if (v < lo) lo = v
          if (v > hi) hi = v
          lastIdx = i
        }
        if (lastIdx < 0) return

        const padX = props.showLastPoint !== false ? 4 : 2
        const padY = 4
        const plotW = Math.max(1, size.width - padX * 2)
        const plotH = Math.max(1, size.height - padY * 2)
        const span = hi > lo ? hi - lo : 1
        const px = (i: number) => padX + (n > 1 ? (i / (n - 1)) * plotW : plotW * 0.5)
        const py = (v: number) => padY + plotH - ((v - lo) / span) * plotH

        const color = canvas.resolveColor(props.color ?? "accent")
        const lw = props.strokeWidth ?? 1.6

        canvas.drawVector(0, 0, size.width, size.height, vec => {
          let i = 0
          while (i < n) {
            while (i < n && !Number.isFinite(data[i]!)) i++
            const start = i
            while (i < n && Number.isFinite(data[i]!)) i++
            if (i - start >= 2) {
              if (props.fill !== false) {
                vec.beginPath()
                vec.moveTo(px(start), size.height - padY)
                for (let k = start; k < i; k++) vec.lineTo(px(k), py(data[k]!))
                vec.lineTo(px(i - 1), size.height - padY)
                vec.closePath()
                vec.fill(withAlpha(color, 0.16))
              }
              vec.beginPath()
              vec.moveTo(px(start), py(data[start]!))
              for (let k = start + 1; k < i; k++) vec.lineTo(px(k), py(data[k]!))
              vec.stroke(color, { width: lw, cap: "round", join: "round" })
            }
          }
          if (props.showLastPoint !== false && lastIdx >= 0) {
            vec.beginPath()
            vec.circle(px(lastIdx), py(data[lastIdx]!), 2.6)
            vec.fill(color)
          }
        })
      }}
    />
  )
}

// ---------------------------------------------------------------------------
// 2. <LineChart> — High-Level Single or Dual Y-Axis Line Chart
// ---------------------------------------------------------------------------

export interface LineChartSeriesInput {
  readonly id?: string
  readonly label?: string
  readonly values: ChartColumn | readonly number[]
  readonly color?: PaintColor
  readonly width?: number
  readonly curve?: ChartLineCurve
  readonly dash?: readonly number[]
  readonly showPoints?: boolean
  readonly fill?: boolean
  readonly yAxis?: ChartYAxisSide
}

export interface LineChartProps extends Pick<ContainerProps, "id" | "width" | "height" | "grow" | "style"> {
  readonly x?: ChartColumn | readonly number[]
  readonly categories?: readonly string[]
  readonly series: readonly LineChartSeriesInput[]
  readonly title?: string
  readonly xLabel?: string
  readonly yLabel?: string
  readonly rightYLabel?: string
  readonly xScale?: ChartScaleOptions
  readonly yScale?: ChartScaleOptions
  readonly rightYScale?: ChartScaleOptions
  readonly yDomain?: ChartDomain
  readonly rightYDomain?: ChartDomain
  readonly showGrid?: boolean
  readonly showLegend?: boolean
  readonly showTooltip?: boolean
  readonly class?: ClassValue
  readonly vars?: StyleVars
}

export function LineChart(props: LineChartProps): Child {
  const prepared = createMemo(() => {
    const maxLen = Math.max(
      props.categories?.length ?? 0,
      props.x?.length ?? 0,
      ...props.series.map(s => s.values.length),
      1,
    )
    const xCol = props.x ? toFloat64(props.x) : indexColumn(maxLen)
    const useBand = Boolean(props.categories && props.categories.length > 0 && !props.xScale)
    const xScale: ChartScaleOptions = props.xScale ?? (useBand ? { kind: "band", categories: props.categories } : { kind: "linear" })
    const xDomain: ChartDomain = useBand
      ? [0, maxLen]
      : (xCol.length >= 2 ? [xCol[0]!, xCol[xCol.length - 1]!] : [0, 1])

    const leftSeries: ChartSeries[] = []
    const rightSeries: ChartSeries[] = []
    const leftLabels: Record<string, string> = {}
    const rightLabels: Record<string, string> = {}

    props.series.forEach((s, idx) => {
      const id = s.id ?? `line-${idx}`
      const color = s.color ?? rawColor(CHART_SERIES_PALETTE[idx % CHART_SERIES_PALETTE.length])
      const entry: ChartSeries = {
        kind: "line",
        id,
        y: toFloat64(s.values),
        color,
        width: s.width ?? 2,
        curve: s.curve,
        dash: s.dash,
        showPoints: s.showPoints,
        fill: s.fill ? color : undefined,
      }
      if (s.yAxis === "right") {
        rightSeries.push(entry)
        rightLabels[id] = s.label ?? id
      } else {
        leftSeries.push(entry)
        leftLabels[id] = s.label ?? id
      }
    })

    return { xCol, xScale, xDomain, leftSeries, rightSeries, leftLabels, rightLabels }
  })

  return (
    <Col id={props.id} width={props.width ?? "100%"} height={props.height} grow={props.grow} style={props.style} class={props.class} vars={props.vars} gap={4}>
      <Show when={Boolean(props.title)}>
        <Row shrink={0} justify="center">
          <Text text={props.title ?? ""} class="text-sm font-semibold text-text" />
        </Row>
      </Show>
      <ChartRoot
        width="100%"
        height={props.height !== undefined || props.grow !== undefined ? undefined : 260}
        grow={props.height !== undefined || props.grow !== undefined ? 1 : undefined}
        x={prepared().xCol}
        xDomain={prepared().xDomain}
        xScale={prepared().xScale}
      >
        <Show when={props.showLegend !== false}>
          <ChartLegend />
        </Show>
        <ChartSubplot
          weight={1}
          yDomain={props.yDomain}
          yScale={props.yScale}
          rightYDomain={props.rightYDomain}
          rightYScale={props.rightYScale}
        >
          <Show when={props.showGrid !== false}>
            <ChartGrid horizontal vertical={false} />
          </Show>
          <ChartYAxis side="left" label={props.yLabel} />
          <Show when={prepared().rightSeries.length > 0 || props.rightYLabel !== undefined || props.rightYDomain !== undefined}>
            <ChartYAxis side="right" label={props.rightYLabel} />
          </Show>
          <ChartXAxis label={props.xLabel} />
          <Show when={prepared().leftSeries.length > 0}>
            <ChartSeriesLayer yAxis="left" series={prepared().leftSeries} labels={prepared().leftLabels} />
          </Show>
          <Show when={prepared().rightSeries.length > 0}>
            <ChartSeriesLayer yAxis="right" series={prepared().rightSeries} labels={prepared().rightLabels} />
          </Show>
          <Show when={props.showTooltip !== false}>
            <ChartCrosshair />
            <ChartTooltip />
          </Show>
        </ChartSubplot>
      </ChartRoot>
    </Col>
  )
}

// ---------------------------------------------------------------------------
// 3. <BarChart> — High-Level Vertical / Horizontal Grouped / Stacked Bar Chart
// ---------------------------------------------------------------------------

export interface BarChartSeriesInput {
  readonly id?: string
  readonly label?: string
  readonly values: ChartColumn | readonly number[]
  readonly color?: PaintColor
}

export interface BarChartProps extends Pick<ContainerProps, "id" | "width" | "height" | "grow" | "style"> {
  readonly categories: readonly string[]
  readonly series: readonly BarChartSeriesInput[]
  readonly orientation?: "vertical" | "horizontal"
  readonly mode?: "grouped" | "stacked"
  readonly showLabels?: boolean
  readonly formatLabel?: (v: number) => string
  readonly title?: string
  readonly xLabel?: string
  readonly yLabel?: string
  readonly showLegend?: boolean
  readonly showTooltip?: boolean
  readonly onBarClick?: (hit: ChartBarHit) => void
  readonly class?: ClassValue
  readonly vars?: StyleVars
}

export function BarChart(props: BarChartProps): Child {
  const prepared = createMemo(() => {
    const n = Math.max(1, props.categories.length)
    const xCol = indexColumn(n)
    const items: ChartBarSeriesItem[] = props.series.map((s, idx) => ({
      id: s.id ?? `bar-${idx}`,
      label: s.label ?? s.id ?? `Series ${idx + 1}`,
      y: toFloat64(s.values),
      color: s.color ?? rawColor(CHART_SERIES_PALETTE[idx % CHART_SERIES_PALETTE.length]),
    }))

    let maxVal = 0
    if (props.mode === "stacked") {
      for (let i = 0; i < n; i++) {
        let sum = 0
        for (let s = 0; s < items.length; s++) {
          const v = items[s]!.y[i]
          if (v !== undefined && Number.isFinite(v) && v > 0) sum += v
        }
        if (sum > maxVal) maxVal = sum
      }
    } else {
      for (let s = 0; s < items.length; s++) {
        for (let i = 0; i < items[s]!.y.length; i++) {
          const v = items[s]!.y[i]
          if (v !== undefined && Number.isFinite(v) && v > maxVal) maxVal = v
        }
      }
    }
    const valueDomain: ChartDomain = [0, maxVal > 0 ? maxVal * 1.12 : 10]
    return { xCol, items, catDomain: [0, n] as ChartDomain, valueDomain }
  })

  return (
    <Col id={props.id} width={props.width ?? "100%"} height={props.height} grow={props.grow} style={props.style} class={props.class} vars={props.vars} gap={4}>
      <Show when={Boolean(props.title)}>
        <Row shrink={0} justify="center">
          <Text text={props.title ?? ""} class="text-sm font-semibold text-text" />
        </Row>
      </Show>
      <Show
        when={props.orientation === "horizontal"}
        fallback={
          <ChartRoot
            width="100%"
            height={props.height !== undefined || props.grow !== undefined ? undefined : 260}
            grow={props.height !== undefined || props.grow !== undefined ? 1 : undefined}
            x={prepared().xCol}
            xDomain={prepared().catDomain}
            xScale={{ kind: "band", categories: props.categories }}
          >
            <Show when={props.showLegend !== false && prepared().items.length > 1}>
              <ChartLegend />
            </Show>
            <ChartSubplot weight={1}>
              <ChartGrid horizontal vertical={false} />
              <ChartYAxis label={props.yLabel} />
              <ChartXAxis label={props.xLabel} />
              <ChartBarSeries
                series={prepared().items}
                mode={props.mode}
                showLabels={props.showLabels}
                formatLabel={props.formatLabel}
                onBarClick={props.onBarClick}
              />
              <Show when={props.showTooltip !== false}>
                <ChartCrosshair />
                <ChartTooltip />
              </Show>
            </ChartSubplot>
          </ChartRoot>
        }
      >
        <ChartRoot
          width="100%"
          height={props.height !== undefined || props.grow !== undefined ? undefined : 260}
          grow={props.height !== undefined || props.grow !== undefined ? 1 : undefined}
          x={prepared().xCol}
          xDomain={prepared().valueDomain}
          xScale={{ kind: "linear" }}
        >
          <Show when={props.showLegend !== false && prepared().items.length > 1}>
            <ChartLegend />
          </Show>
          <ChartSubplot
            weight={1}
            yDomain={prepared().catDomain}
            yScale={{ kind: "band", categories: props.categories }}
          >
            <ChartGrid horizontal={false} vertical />
            <ChartYAxis label={props.yLabel} />
            <ChartXAxis label={props.xLabel} />
            <ChartBarSeries
              orientation="horizontal"
              series={prepared().items}
              mode={props.mode}
              showLabels={props.showLabels}
              formatLabel={props.formatLabel}
              onBarClick={props.onBarClick}
            />
            <Show when={props.showTooltip !== false}>
              <ChartCrosshair />
              <ChartTooltip />
            </Show>
          </ChartSubplot>
        </ChartRoot>
      </Show>
    </Col>
  )
}

// ---------------------------------------------------------------------------
// 4. <AreaChart> — High-Level Stacked / 100%-Percent Area Chart
// ---------------------------------------------------------------------------

export interface AreaChartSeriesInput {
  readonly id?: string
  readonly label?: string
  readonly values: ChartColumn | readonly number[]
  readonly color?: PaintColor
  readonly fillOpacity?: number
}

export interface AreaChartProps extends Pick<ContainerProps, "id" | "width" | "height" | "grow" | "style"> {
  readonly x?: ChartColumn | readonly number[]
  readonly categories?: readonly string[]
  readonly series: readonly AreaChartSeriesInput[]
  readonly mode?: "stacked" | "percent"
  readonly title?: string
  readonly xLabel?: string
  readonly yLabel?: string
  readonly showLegend?: boolean
  readonly showTooltip?: boolean
  readonly class?: ClassValue
  readonly vars?: StyleVars
}

export function AreaChart(props: AreaChartProps): Child {
  const prepared = createMemo(() => {
    const maxLen = Math.max(
      props.categories?.length ?? 0,
      props.x?.length ?? 0,
      ...props.series.map(s => s.values.length),
      1,
    )
    const xCol = props.x ? toFloat64(props.x) : indexColumn(maxLen)
    const useBand = Boolean(props.categories && props.categories.length > 0)
    const xDomain: ChartDomain = useBand
      ? [0, maxLen]
      : (xCol.length >= 2 ? [xCol[0]!, xCol[xCol.length - 1]!] : [0, 1])
    const items: ChartStackedAreaItem[] = props.series.map((s, idx) => ({
      id: s.id ?? `area-${idx}`,
      label: s.label ?? s.id ?? `Series ${idx + 1}`,
      y: toFloat64(s.values),
      color: s.color ?? rawColor(CHART_SERIES_PALETTE[idx % CHART_SERIES_PALETTE.length]),
      fillOpacity: s.fillOpacity,
    }))
    return { xCol, useBand, xDomain, items }
  })

  return (
    <Col id={props.id} width={props.width ?? "100%"} height={props.height} grow={props.grow} style={props.style} class={props.class} vars={props.vars} gap={4}>
      <Show when={Boolean(props.title)}>
        <Row shrink={0} justify="center">
          <Text text={props.title ?? ""} class="text-sm font-semibold text-text" />
        </Row>
      </Show>
      <ChartRoot
        width="100%"
        height={props.height !== undefined || props.grow !== undefined ? undefined : 260}
        grow={props.height !== undefined || props.grow !== undefined ? 1 : undefined}
        x={prepared().xCol}
        xDomain={prepared().xDomain}
        xScale={prepared().useBand ? { kind: "band", categories: props.categories } : { kind: "linear" }}
      >
        <Show when={props.showLegend !== false}>
          <ChartLegend />
        </Show>
        <ChartSubplot weight={1}>
          <ChartGrid horizontal vertical={false} />
          <ChartYAxis
            label={props.yLabel}
            format={props.mode === "percent" ? v => `${Math.round(v)}%` : undefined}
          />
          <ChartXAxis label={props.xLabel} />
          <ChartStackedAreaSeries series={prepared().items} mode={props.mode} />
          <Show when={props.showTooltip !== false}>
            <ChartCrosshair />
            <ChartTooltip />
          </Show>
        </ChartSubplot>
      </ChartRoot>
    </Col>
  )
}

// ---------------------------------------------------------------------------
// 5. <GanttChart> — High-Level Timeline / Gantt Interval Chart
// ---------------------------------------------------------------------------

export interface GanttChartProps extends Pick<ContainerProps, "id" | "width" | "height" | "grow" | "style"> {
  readonly rows: readonly string[]
  readonly items: readonly ChartIntervalItem[]
  readonly title?: string
  readonly xScale?: ChartScaleOptions
  readonly xDomain?: ChartDomain
  readonly showLabels?: boolean
  readonly onIntervalClick?: (hit: ChartIntervalHit) => void
  readonly class?: ClassValue
  readonly vars?: StyleVars
}

export function GanttChart(props: GanttChartProps): Child {
  const prepared = createMemo(() => {
    let lo = Infinity
    let hi = -Infinity
    for (let i = 0; i < props.items.length; i++) {
      const it = props.items[i]!
      if (Number.isFinite(it.start) && it.start < lo) lo = it.start
      if (Number.isFinite(it.end) && it.end > hi) hi = it.end
    }
    const span = Number.isFinite(lo) && Number.isFinite(hi) && hi > lo ? hi - lo : 86_400_000
    const pad = span * 0.04
    const xDomain: ChartDomain = props.xDomain ?? (
      Number.isFinite(lo) && Number.isFinite(hi)
        ? [lo - pad, hi + pad]
        : [0, 10]
    )
    const rowCount = Math.max(1, props.rows.length)
    const chartHeight = props.height ?? Math.max(180, Math.min(440, rowCount * 34 + 68))
    return { xDomain, rowCount, chartHeight }
  })

  return (
    <Col id={props.id} width={props.width ?? "100%"} height={props.height} grow={props.grow} style={props.style} class={props.class} vars={props.vars} gap={4}>
      <Show when={Boolean(props.title)}>
        <Row shrink={0} justify="center">
          <Text text={props.title ?? ""} class="text-sm font-semibold text-text" />
        </Row>
      </Show>
      <ChartRoot
        width="100%"
        height={props.height !== undefined || props.grow !== undefined ? undefined : prepared().chartHeight}
        grow={props.height !== undefined || props.grow !== undefined ? 1 : undefined}
        xDomain={prepared().xDomain}
        xScale={props.xScale ?? { kind: "time" }}
      >
        <ChartSubplot
          weight={1}
          yDomain={[0, prepared().rowCount]}
          yScale={{ kind: "band", categories: props.rows }}
        >
          <ChartGrid horizontal={false} vertical />
          <ChartYAxis minWidth={88} />
          <ChartXAxis />
          <ChartIntervalSeries
            items={props.items}
            showLabels={props.showLabels}
            onIntervalClick={props.onIntervalClick}
          />
          <ChartCrosshair />
          <ChartTooltip />
        </ChartSubplot>
      </ChartRoot>
    </Col>
  )
}

// ---------------------------------------------------------------------------
// 6. <HeatmapChart> — High-Level 2D Matrix Heatmap with Color Bar
// ---------------------------------------------------------------------------

export interface HeatmapChartProps extends Pick<ContainerProps, "id" | "width" | "height" | "grow" | "style"> {
  readonly rows: readonly string[]
  readonly cols: readonly string[]
  /** Row-major flat matrix (`values[row * cols.length + col]`). */
  readonly values: ChartColumn | readonly number[]
  readonly title?: string
  readonly xLabel?: string
  readonly yLabel?: string
  readonly palette?: readonly `#${string}`[]
  readonly valueDomain?: ChartDomain
  readonly showValues?: boolean
  readonly showColorBar?: boolean
  readonly colorBarTitle?: string
  readonly formatValue?: (v: number) => string
  readonly onCellClick?: (hit: ChartHeatmapHit) => void
  readonly class?: ClassValue
  readonly vars?: StyleVars
}

export function HeatmapChart(props: HeatmapChartProps): Child {
  const prepared = createMemo(() => {
    const vals = toFloat64(props.values)
    let lo = Infinity
    let hi = -Infinity
    for (let i = 0; i < vals.length; i++) {
      const v = vals[i]!
      if (!Number.isFinite(v)) continue
      if (v < lo) lo = v
      if (v > hi) hi = v
    }
    const domain: ChartDomain = props.valueDomain ?? (
      Number.isFinite(lo) && Number.isFinite(hi) ? (hi > lo ? [lo, hi] : [lo, lo + 1]) : [0, 1]
    )
    return { vals, domain }
  })

  return (
    <Col id={props.id} width={props.width ?? "100%"} height={props.height} grow={props.grow} style={props.style} class={props.class} vars={props.vars} gap={4}>
      <Show when={Boolean(props.title)}>
        <Row shrink={0} justify="center">
          <Text text={props.title ?? ""} class="text-sm font-semibold text-text" />
        </Row>
      </Show>
      <ChartRoot
        width="100%"
        height={props.height !== undefined || props.grow !== undefined ? undefined : 260}
        grow={props.height !== undefined || props.grow !== undefined ? 1 : undefined}
        xDomain={[0, Math.max(1, props.cols.length)]}
        xScale={{ kind: "band", categories: props.cols }}
      >
        <ChartSubplot
          weight={1}
          yDomain={[0, Math.max(1, props.rows.length)]}
          yScale={{ kind: "band", categories: props.rows }}
          pan={false}
          zoom={false}
        >
          <ChartYAxis label={props.yLabel} />
          <ChartXAxis label={props.xLabel} />
          <ChartHeatmapSeries
            rows={props.rows}
            cols={props.cols}
            values={prepared().vals}
            palette={props.palette}
            valueDomain={prepared().domain}
            showValues={props.showValues}
            formatValue={props.formatValue}
            onCellClick={props.onCellClick}
          />
          <ChartTooltip />
        </ChartSubplot>
        <Show when={props.showColorBar !== false}>
          <ChartColorBar
            domain={prepared().domain}
            palette={props.palette}
            title={props.colorBarTitle}
            format={props.formatValue}
          />
        </Show>
      </ChartRoot>
    </Col>
  )
}

// ---------------------------------------------------------------------------
// 7. <ScatterChart> — High-Level 2D Scatter & Bubble Chart
// ---------------------------------------------------------------------------

export interface ScatterChartSeriesInput {
  readonly id?: string
  readonly label?: string
  readonly x: ChartColumn | readonly number[]
  readonly y: ChartColumn | readonly number[]
  readonly size?: number | ChartColumn | readonly number[]
  readonly color?: PaintColor
  readonly shape?: ChartScatterShape
}

export interface ScatterChartProps extends Pick<ContainerProps, "id" | "width" | "height" | "grow" | "style"> {
  readonly series: readonly ScatterChartSeriesInput[]
  readonly title?: string
  readonly xLabel?: string
  readonly yLabel?: string
  readonly xDomain?: ChartDomain
  readonly yDomain?: ChartDomain
  readonly showGrid?: boolean
  readonly showLegend?: boolean
  readonly showTooltip?: boolean
  readonly onPointClick?: (hit: ChartScatterHit) => void
  readonly class?: ClassValue
  readonly vars?: StyleVars
}

export function ScatterChart(props: ScatterChartProps): Child {
  const prepared = createMemo(() => {
    let xLo = Infinity
    let xHi = -Infinity
    const items = props.series.map((s, idx) => {
      const x = toFloat64(s.x)
      const y = toFloat64(s.y)
      for (let i = 0; i < x.length; i++) {
        const v = x[i]!
        if (!Number.isFinite(v)) continue
        if (v < xLo) xLo = v
        if (v > xHi) xHi = v
      }
      const size = s.size === undefined || typeof s.size === "number" ? s.size : toFloat64(s.size)
      return {
        id: s.id ?? `scatter-${idx}`,
        label: s.label ?? s.id ?? `Series ${idx + 1}`,
        x,
        y,
        size,
        color: s.color ?? rawColor(CHART_SERIES_PALETTE[idx % CHART_SERIES_PALETTE.length]),
        shape: s.shape,
      }
    })
    const xPad = Number.isFinite(xLo) && Number.isFinite(xHi) && xHi > xLo ? (xHi - xLo) * 0.08 : 1
    const xDomain: ChartDomain = props.xDomain ?? (
      Number.isFinite(xLo) && Number.isFinite(xHi) ? [xLo - xPad, xHi + xPad] : [0, 10]
    )
    return { items, xDomain }
  })

  return (
    <Col id={props.id} width={props.width ?? "100%"} height={props.height} grow={props.grow} style={props.style} class={props.class} vars={props.vars} gap={4}>
      <Show when={Boolean(props.title)}>
        <Row shrink={0} justify="center">
          <Text text={props.title ?? ""} class="text-sm font-semibold text-text" />
        </Row>
      </Show>
      <ChartRoot
        width="100%"
        height={props.height !== undefined || props.grow !== undefined ? undefined : 260}
        grow={props.height !== undefined || props.grow !== undefined ? 1 : undefined}
        xDomain={prepared().xDomain}
        xScale={{ kind: "linear" }}
      >
        <Show when={props.showLegend !== false && prepared().items.length > 1}>
          <ChartLegend />
        </Show>
        <ChartSubplot weight={1} yDomain={props.yDomain}>
          <Show when={props.showGrid !== false}>
            <ChartGrid horizontal vertical />
          </Show>
          <ChartYAxis label={props.yLabel} />
          <ChartXAxis label={props.xLabel} />
          {prepared().items.map(s => (
            <ChartScatterSeries
              id={s.id}
              label={s.label}
              x={s.x}
              y={s.y}
              size={s.size}
              color={s.color}
              shape={s.shape}
              onPointClick={props.onPointClick}
            />
          ))}
          <Show when={props.showTooltip !== false}>
            <ChartCrosshair />
            <ChartTooltip />
          </Show>
        </ChartSubplot>
      </ChartRoot>
    </Col>
  )
}

// ---------------------------------------------------------------------------
// 8. <BoxPlotChart> — High-Level Statistical Distribution Box Plot
// ---------------------------------------------------------------------------

export interface BoxPlotChartProps extends Pick<ContainerProps, "id" | "width" | "height" | "grow" | "style"> {
  readonly items: readonly ChartBoxPlotItem[]
  readonly orientation?: "vertical" | "horizontal"
  readonly title?: string
  readonly xLabel?: string
  readonly yLabel?: string
  readonly showOutliers?: boolean
  readonly formatValue?: (v: number) => string
  readonly onBoxClick?: (hit: ChartBoxPlotHit) => void
  readonly class?: ClassValue
  readonly vars?: StyleVars
}

export function BoxPlotChart(props: BoxPlotChartProps): Child {
  const prepared = createMemo(() => {
    const categories = props.items.map((it, idx) => it.label ?? `Group ${idx + 1}`)
    let lo = Infinity
    let hi = -Infinity
    for (let i = 0; i < props.items.length; i++) {
      const it = props.items[i]!
      const vals = [it.min, it.q1, it.median, it.q3, it.max, ...(it.outliers ?? [])]
      for (let k = 0; k < vals.length; k++) {
        const v = vals[k]!
        if (!Number.isFinite(v)) continue
        if (v < lo) lo = v
        if (v > hi) hi = v
      }
    }
    const pad = Number.isFinite(lo) && Number.isFinite(hi) && hi > lo ? (hi - lo) * 0.08 : 1
    const valueDomain: ChartDomain = Number.isFinite(lo) && Number.isFinite(hi) ? [lo - pad, hi + pad] : [0, 10]
    const catDomain: ChartDomain = [0, Math.max(1, props.items.length)]
    return { categories, valueDomain, catDomain }
  })

  return (
    <Col id={props.id} width={props.width ?? "100%"} height={props.height} grow={props.grow} style={props.style} class={props.class} vars={props.vars} gap={4}>
      <Show when={Boolean(props.title)}>
        <Row shrink={0} justify="center">
          <Text text={props.title ?? ""} class="text-sm font-semibold text-text" />
        </Row>
      </Show>
      <Show
        when={props.orientation === "horizontal"}
        fallback={
          <ChartRoot
            width="100%"
            height={props.height !== undefined || props.grow !== undefined ? undefined : 260}
            grow={props.height !== undefined || props.grow !== undefined ? 1 : undefined}
            xDomain={prepared().catDomain}
            xScale={{ kind: "band", categories: prepared().categories }}
          >
            <ChartSubplot weight={1}>
              <ChartGrid horizontal vertical={false} />
              <ChartYAxis label={props.yLabel} />
              <ChartXAxis label={props.xLabel} />
              <ChartBoxPlotSeries
                items={props.items}
                showOutliers={props.showOutliers}
                formatValue={props.formatValue}
                onBoxClick={props.onBoxClick}
              />
              <ChartCrosshair />
              <ChartTooltip />
            </ChartSubplot>
          </ChartRoot>
        }
      >
        <ChartRoot
          width="100%"
          height={props.height !== undefined || props.grow !== undefined ? undefined : 260}
          grow={props.height !== undefined || props.grow !== undefined ? 1 : undefined}
          xDomain={prepared().valueDomain}
          xScale={{ kind: "linear" }}
        >
          <ChartSubplot
            weight={1}
            yDomain={prepared().catDomain}
            yScale={{ kind: "band", categories: prepared().categories }}
          >
            <ChartGrid horizontal={false} vertical />
            <ChartYAxis label={props.yLabel} />
            <ChartXAxis label={props.xLabel} />
            <ChartBoxPlotSeries
              orientation="horizontal"
              items={props.items}
              showOutliers={props.showOutliers}
              formatValue={props.formatValue}
              onBoxClick={props.onBoxClick}
            />
            <ChartCrosshair />
            <ChartTooltip />
          </ChartSubplot>
        </ChartRoot>
      </Show>
    </Col>
  )
}
