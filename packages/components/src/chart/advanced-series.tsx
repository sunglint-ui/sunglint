/** @jsxImportSource @sunglint/ui */
/**
 * Specialized Chart P2 series renderers composing directly into `<ChartRoot>` / `<ChartSubplot>`:
 * - `ChartStackedAreaSeries`: cumulative & 100%-normalized stacked area envelopes with legend restacking
 * - `ChartHeatmapSeries`: 2D matrix heatmap with multi-stop color ramp, hover highlight, tooltip & clicks
 * - `ChartIntervalSeries`: horizontal interval / Gantt bars `[start, end]` with progress overlays
 */
import {
  Col, Rect, Row, Text, colorChannels, createEffect, createMemo, onCleanup, rawColor, withAlpha,
  type Child, type Color, type PaintColor,
} from "@sunglint/ui"
import {
  useChartRoot, useChartSubplot,
  type ChartPointSample, type ChartSeriesMeta, type ChartYAxisSide,
} from "./context"
import {
  lowerBound, visibleSlice,
  type ChartColumn, type ChartDomain,
} from "./data"
import { CHART_SERIES_PALETTE } from "./pie"

let nextAdvancedSeriesId = 1

function nearestIndex(x: ChartColumn, target: number): number {
  const n = x.length
  if (n === 0 || !Number.isFinite(target)) return -1
  const i = lowerBound(x, target)
  if (i <= 0) return 0
  if (i >= n) return n - 1
  return Math.abs(x[i]! - target) < Math.abs(target - x[i - 1]!) ? i : i - 1
}

function defaultIndices(length: number): Float64Array {
  const out = new Float64Array(length)
  for (let i = 0; i < length; i++) out[i] = i
  return out
}

// ---------------------------------------------------------------------------
// 1. ChartStackedAreaSeries — Cumulative & 100%-Normalized Stacked Areas
// ---------------------------------------------------------------------------

export interface ChartStackedAreaItem {
  readonly id?: string
  readonly label?: string
  readonly y: ChartColumn
  readonly color: PaintColor
  /** Area fill opacity (default `0.38`). */
  readonly fillOpacity?: number
  /** Top boundary stroke width in CSS px (default `1.5`). */
  readonly width?: number
}

export interface ChartStackedAreaSeriesProps {
  readonly x?: ChartColumn
  readonly series: readonly ChartStackedAreaItem[]
  /** `"stacked"` (cumulative sum) or `"percent"` (normalized `0..100%`). Defaults to `"stacked"`. */
  readonly mode?: "stacked" | "percent"
  readonly yAxis?: ChartYAxisSide
}

export function ChartStackedAreaSeries(props: ChartStackedAreaSeriesProps): Child {
  const root = useChartRoot()
  const subplot = useChartSubplot()
  const ownerKey = `stacked-area-${nextAdvancedSeriesId++}`

  const resolvedX = createMemo<ChartColumn>(() => {
    const explicit = props.x ?? subplot.x()
    if (explicit && explicit.length > 0) return explicit
    const len = props.series[0]?.y.length ?? 0
    return defaultIndices(len)
  })

  const normalizedSeries = createMemo(() =>
    props.series.map((item, idx) => ({
      ...item,
      id: item.id ?? `${subplot.id}-area-${idx}`,
      label: item.label ?? item.id ?? `Area ${idx + 1}`,
    })),
  )

  const visibleSeries = createMemo(() =>
    normalizedSeries().filter(item => root.isSeriesVisible(item.id)),
  )

  createEffect(() => {
    const metas: ChartSeriesMeta[] = normalizedSeries().map(item => ({
      id: item.id,
      label: item.label,
      color: item.color,
      paneId: subplot.id,
      kind: "line",
    }))
    const unregister = root.registerSeries(ownerKey, metas)
    onCleanup(unregister)
  })

  const stackedEnvelopes = createMemo(() => {
    const x = resolvedX()
    const visible = visibleSeries()
    const n = x.length
    const sCount = visible.length
    const isPercent = props.mode === "percent"
    if (n === 0 || sCount === 0) {
      return { lowers: [] as Float64Array[], uppers: [] as Float64Array[], maxVal: 0 }
    }

    const totals = isPercent ? new Float64Array(n) : undefined
    if (totals) {
      for (let i = 0; i < n; i++) {
        let sum = 0
        for (let s = 0; s < sCount; s++) {
          const v = visible[s]!.y[i]
          if (v !== undefined && Number.isFinite(v) && v > 0) sum += v
        }
        totals[i] = sum
      }
    }

    const lowers: Float64Array[] = new Array(sCount)
    const uppers: Float64Array[] = new Array(sCount)
    const running = new Float64Array(n)
    let maxVal = 0

    for (let s = 0; s < sCount; s++) {
      const col = visible[s]!.y
      const lo = new Float64Array(n)
      const hi = new Float64Array(n)
      for (let i = 0; i < n; i++) {
        const raw = col[i]
        const v = raw !== undefined && Number.isFinite(raw) ? Math.max(0, raw) : 0
        const delta = isPercent
          ? (totals![i]! > 0 ? (v / totals![i]!) * 100 : 0)
          : v
        lo[i] = running[i]!
        running[i] = running[i]! + delta
        hi[i] = running[i]!
        if (hi[i]! > maxVal) maxVal = hi[i]!
      }
      lowers[s] = lo
      uppers[s] = hi
    }

    return { lowers, uppers, maxVal }
  })

  createEffect(() => {
    const env = stackedEnvelopes()
    const x = resolvedX()
    let domain: ChartDomain | undefined
    if (x.length > 0 && visibleSeries().length > 0) {
      if (props.mode === "percent") {
        domain = [0, 100]
      } else {
        const [xMin, xMax] = root.xDomain()
        const slice = visibleSlice(x, xMin, xMax)
        const top = env.uppers[env.uppers.length - 1]
        let hi = 0
        if (top) {
          for (let i = slice.start; i < slice.end; i++) {
            const v = top[i]
            if (v !== undefined && Number.isFinite(v) && v > hi) hi = v
          }
        }
        domain = [0, hi > 0 ? hi * 1.06 : 1]
      }
    }
    const unregister = subplot.registerDomainContribution(ownerKey, domain, props.yAxis ?? "left")
    onCleanup(unregister)
  })

  createEffect(() => {
    const unregister = subplot.registerSampler(ownerKey, dataX => {
      const x = resolvedX()
      const visible = visibleSeries()
      const env = stackedEnvelopes()
      if (x.length === 0 || visible.length === 0) return []
      const idx = nearestIndex(x, dataX)
      if (idx < 0 || idx >= x.length) return []
      const isPercent = props.mode === "percent"
      const activeAxis = props.yAxis ?? "left"
      const out: ChartPointSample[] = []
      for (let s = 0; s < visible.length; s++) {
        const item = visible[s]!
        const raw = item.y[idx]
        if (raw === undefined || !Number.isFinite(raw)) continue
        const topY = env.uppers[s]![idx]!
        const pct = isPercent ? topY - env.lowers[s]![idx]! : undefined
        out.push({
          paneId: subplot.id,
          paneTitle: subplot.title(),
          seriesId: item.id,
          label: item.label,
          color: item.color,
          value: isPercent ? pct! : raw,
          formatted: isPercent ? `${pct!.toFixed(1)}%` : undefined,
          snapX: x[idx],
          snapY: topY,
          yAxis: activeAxis,
        })
      }
      return out
    })
    onCleanup(unregister)
  })

  return (
    <Col layoutRole="plot" clip pointerEvents="none">
      <Rect
        grow={1}
        pointerEvents="none"
        accessibility={false}
        draw={(canvas, size) => {
          const w = size.width
          const h = size.height
          if (w <= 0 || h <= 0) return
          const x = resolvedX()
          const visible = visibleSeries()
          const env = stackedEnvelopes()
          if (x.length < 2 || visible.length === 0) return

          const xs = subplot.xScaleForWidth(w)
          const ys = subplot.yScaleForHeight(h, props.yAxis ?? "left")
          const [xMin, xMax] = root.xDomain()
          const slice = visibleSlice(x, xMin, xMax)
          const start = Math.max(0, slice.start - 1)
          const end = Math.min(x.length, slice.end + 1)
          if (end - start < 2) return

          canvas.drawVector(0, 0, w, h, v => {
            for (let s = 0; s < visible.length; s++) {
              const item = visible[s]!
              const lo = env.lowers[s]!
              const hi = env.uppers[s]!
              const baseColor = canvas.resolveColor(item.color)
              const fillColor = withAlpha(baseColor, item.fillOpacity ?? 0.36)

              v.beginPath()
              v.moveTo(xs.toRange(x[start]!), ys.toRange(hi[start]!))
              for (let i = start + 1; i < end; i++) {
                v.lineTo(xs.toRange(x[i]!), ys.toRange(hi[i]!))
              }
              for (let i = end - 1; i >= start; i--) {
                v.lineTo(xs.toRange(x[i]!), ys.toRange(lo[i]!))
              }
              v.closePath()
              v.fill(fillColor)

              const lw = item.width ?? 1.5
              if (lw > 0) {
                v.beginPath()
                v.moveTo(xs.toRange(x[start]!), ys.toRange(hi[start]!))
                for (let i = start + 1; i < end; i++) {
                  v.lineTo(xs.toRange(x[i]!), ys.toRange(hi[i]!))
                }
                v.stroke(baseColor, { width: lw, cap: "round", join: "round" })
              }
            }
          })
        }}
      />
    </Col>
  )
}

// ---------------------------------------------------------------------------
// 2. ChartHeatmapSeries — 2D Matrix Heatmap
// ---------------------------------------------------------------------------

export interface ChartHeatmapHit {
  readonly row: number
  readonly col: number
  readonly rowLabel: string
  readonly colLabel: string
  readonly value: number
}

export interface ChartHeatmapSeriesProps {
  readonly id?: string
  readonly label?: string
  readonly rows: readonly string[]
  readonly cols: readonly string[]
  /** Row-major flat numeric matrix (`values[row * cols.length + col]`). */
  readonly values: Float32Array | Float64Array | readonly number[]
  /** Optional value normalization range `[min, max]`. Auto-computed from finite values when omitted. */
  readonly valueDomain?: ChartDomain
  /** Multi-stop color ramp from low to high value. */
  readonly palette?: readonly Color[]
  /** Cell spacing gap in CSS px (default `2`). */
  readonly gap?: number
  /** Cell corner radius in CSS px (default `3`). */
  readonly radius?: number
  /** Draw numeric value inside each cell (default `false`). */
  readonly showValues?: boolean
  readonly formatValue?: (v: number) => string
  readonly onCellClick?: (hit: ChartHeatmapHit) => void
}

const DEFAULT_HEATMAP_PALETTE: readonly Color[] = [
  "#1e3a8a",
  "#2563eb",
  "#06b6d4",
  "#10b981",
  "#f59e0b",
  "#ef4444",
]

function hexChannel(v: number): string {
  const n = Math.max(0, Math.min(255, Math.round(v * 255)))
  return n.toString(16).padStart(2, "0")
}

export function interpolateColorRamp(t: number, palette: readonly Color[]): Color {
  if (palette.length === 0) return "#3b82f6"
  if (palette.length === 1) return palette[0]!
  const clamped = Number.isFinite(t) ? Math.max(0, Math.min(1, t)) : 0
  const scaled = clamped * (palette.length - 1)
  const idx = Math.min(palette.length - 2, Math.floor(scaled))
  const frac = scaled - idx
  const [r0, g0, b0, a0] = colorChannels(palette[idx]!)
  const [r1, g1, b1, a1] = colorChannels(palette[idx + 1]!)
  const r = r0 + (r1 - r0) * frac
  const g = g0 + (g1 - g0) * frac
  const b = b0 + (b1 - b0) * frac
  const a = a0 + (a1 - a0) * frac
  return `#${hexChannel(r)}${hexChannel(g)}${hexChannel(b)}${hexChannel(a)}` as Color
}

export function ChartHeatmapSeries(props: ChartHeatmapSeriesProps): Child {
  const root = useChartRoot()
  const subplot = useChartSubplot()
  const ownerKey = `heatmap-${nextAdvancedSeriesId++}`
  const seriesId = () => props.id ?? `${subplot.id}-heatmap`
  const label = () => props.label ?? "Heatmap"

  const resolvedDomain = createMemo<ChartDomain>(() => {
    if (props.valueDomain) return props.valueDomain
    const vals = props.values
    let lo = Infinity
    let hi = -Infinity
    for (let i = 0; i < vals.length; i++) {
      const v = vals[i]!
      if (!Number.isFinite(v)) continue
      if (v < lo) lo = v
      if (v > hi) hi = v
    }
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) return [0, 1]
    return hi > lo ? [lo, hi] : [lo - 1, hi + 1]
  })

  createEffect(() => {
    const unregister = subplot.registerDomainContribution(ownerKey, [0, Math.max(1, props.rows.length)], "left")
    onCleanup(unregister)
  })

  createEffect(() => {
    const unregister = subplot.registerSampler(ownerKey, (dataX, paneDataY) => {
      const rCount = props.rows.length
      const cCount = props.cols.length
      if (rCount === 0 || cCount === 0) return []
      const col = Math.max(0, Math.min(cCount - 1, Math.round(dataX)))
      const row = Math.max(0, Math.min(rCount - 1, Math.round(paneDataY)))
      const v = props.values[row * cCount + col]
      if (v === undefined || !Number.isFinite(v)) return []
      const [lo, hi] = resolvedDomain()
      const t = hi > lo ? (v - lo) / (hi - lo) : 0.5
      const pal = props.palette ?? DEFAULT_HEATMAP_PALETTE
      const fmt = props.formatValue ?? ((n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(2)))
      return [{
        paneId: subplot.id,
        paneTitle: subplot.title(),
        seriesId: seriesId(),
        label: `${props.rows[row]} · ${props.cols[col]}`,
        color: rawColor(interpolateColorRamp(t, pal)),
        value: v,
        formatted: fmt(v),
        snapX: col,
        snapY: row,
      }]
    })
    onCleanup(unregister)
  })

  createEffect(() => {
    const onCellClick = props.onCellClick
    if (!onCellClick) return
    const unregister = subplot.registerPlotClick(ownerKey, evt => {
      const rCount = props.rows.length
      const cCount = props.cols.length
      if (rCount === 0 || cCount === 0) return
      const col = Math.max(0, Math.min(cCount - 1, Math.round(evt.dataX)))
      const row = Math.max(0, Math.min(rCount - 1, Math.round(evt.dataY)))
      const v = props.values[row * cCount + col]
      if (v === undefined || !Number.isFinite(v)) return
      onCellClick({
        row,
        col,
        rowLabel: props.rows[row]!,
        colLabel: props.cols[col]!,
        value: v,
      })
    })
    onCleanup(unregister)
  })

  return (
    <Col layoutRole="plot" clip pointerEvents="none">
      <Rect
        grow={1}
        pointerEvents="none"
        accessibility={{
          role: "img",
          label: `${label()} (${props.rows.length}x${props.cols.length})`,
        }}
        draw={(canvas, size) => {
          const w = size.width
          const h = size.height
          const rCount = props.rows.length
          const cCount = props.cols.length
          if (w <= 0 || h <= 0 || rCount === 0 || cCount === 0) return

          const xs = subplot.xScaleForWidth(w)
          const ys = subplot.yScaleForHeight(h, "left")
          const [lo, hi] = resolvedDomain()
          const span = hi > lo ? hi - lo : 1
          const pal = props.palette ?? DEFAULT_HEATMAP_PALETTE
          const gap = Math.max(0, props.gap ?? 2)
          const radius = Math.max(0, props.radius ?? 3)
          const cellW = Math.max(2, (xs.step ?? w / cCount) - gap)
          const cellH = Math.max(2, (ys.step ?? h / rCount) - gap)
          const hover = root.hover()
          const hoveredCol = hover ? Math.round(hover.dataX) : -1
          const hoveredRow = hover && hover.activePaneId === subplot.id ? Math.round(hover.paneDataY) : -1
          const fmt = props.formatValue ?? ((n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1)))
          const textFont = "500 10px ui-monospace, SFMono-Regular, Menlo, monospace"

          for (let r = 0; r < rCount; r++) {
            const cy = ys.toRange(r)
            const y0 = cy - cellH * 0.5
            if (y0 + cellH < 0 || y0 > h) continue
            for (let c = 0; c < cCount; c++) {
              const v = props.values[r * cCount + c]
              if (v === undefined || !Number.isFinite(v)) continue
              const cx = xs.toRange(c)
              const x0 = cx - cellW * 0.5
              if (x0 + cellW < 0 || x0 > w) continue
              const t = (v - lo) / span
              const fill = interpolateColorRamp(t, pal)
              const isHov = r === hoveredRow && c === hoveredCol
              canvas.fillRect(x0, y0, cellW, cellH, rawColor(fill), radius)
              if (isHov) {
                canvas.drawVector(x0, y0, cellW, cellH, vec => {
                  vec.beginPath()
                  vec.roundedRect(0.75, 0.75, Math.max(1, cellW - 1.5), Math.max(1, cellH - 1.5), radius)
                  vec.stroke("text", { width: 1.5 })
                })
              }
              if (props.showValues && cellW >= 24 && cellH >= 14) {
                canvas.fillText(fmt(v), cx, cy - 6, {
                  font: textFont,
                  color: t > 0.65 ? rawColor("#0f172a") : rawColor("#ffffff"),
                  align: "center",
                  lineHeight: 12,
                })
              }
            }
          }
        }}
      />
    </Col>
  )
}

// ---------------------------------------------------------------------------
// 3. ChartIntervalSeries — Horizontal Interval / Gantt Timeline Bars
// ---------------------------------------------------------------------------

export interface ChartIntervalItem {
  readonly id?: string
  /** 0-based row index on the Y band axis. */
  readonly row: number
  readonly label: string
  /** Interval start in X-axis domain units (epoch ms for time scale, or numeric). */
  readonly start: number
  /** Interval end in X-axis domain units. */
  readonly end: number
  /** Optional completion progress in `[0, 1]`. */
  readonly progress?: number
  readonly color?: PaintColor
  readonly section?: string
}

export interface ChartIntervalHit {
  readonly index: number
  readonly item: ChartIntervalItem
}

export interface ChartIntervalSeriesProps {
  readonly items: readonly ChartIntervalItem[]
  /** Fraction of row slot height occupied by each bar (default `0.62`). */
  readonly barRatio?: number
  /** Corner radius in CSS px (default `4`). */
  readonly radius?: number
  /** Show item label inside or right of each interval bar (default `true`). */
  readonly showLabels?: boolean
  readonly yAxis?: ChartYAxisSide
  readonly onIntervalClick?: (hit: ChartIntervalHit) => void
}

export function ChartIntervalSeries(props: ChartIntervalSeriesProps): Child {
  const root = useChartRoot()
  const subplot = useChartSubplot()
  const ownerKey = `interval-${nextAdvancedSeriesId++}`

  const rowCount = createMemo(() => {
    let maxRow = -1
    for (let i = 0; i < props.items.length; i++) {
      if (props.items[i]!.row > maxRow) maxRow = props.items[i]!.row
    }
    return Math.max(1, maxRow + 1)
  })

  createEffect(() => {
    const unregister = subplot.registerDomainContribution(ownerKey, [0, rowCount()], props.yAxis ?? "left")
    onCleanup(unregister)
  })

  const itemColor = (item: ChartIntervalItem, idx: number): PaintColor =>
    item.color ?? rawColor(CHART_SERIES_PALETTE[idx % CHART_SERIES_PALETTE.length])

  createEffect(() => {
    const unregister = subplot.registerSampler(ownerKey, (dataX, paneDataY) => {
      if (props.items.length === 0) return []
      const targetRow = Math.round(paneDataY)
      const xs = subplot.xScale()
      const out: ChartPointSample[] = []
      for (let i = 0; i < props.items.length; i++) {
        const item = props.items[i]!
        if (item.row !== targetRow) continue
        if (dataX >= Math.min(item.start, item.end) && dataX <= Math.max(item.start, item.end)) {
          out.push({
            paneId: subplot.id,
            paneTitle: subplot.title(),
            seriesId: item.id ?? `interval-${i}`,
            label: item.label,
            color: itemColor(item, i),
            value: item.end - item.start,
            formatted: `${xs.formatTick(item.start)} → ${xs.formatTick(item.end)}`,
            snapX: (item.start + item.end) * 0.5,
            snapY: item.row,
            yAxis: props.yAxis ?? "left",
          })
        }
      }
      return out
    })
    onCleanup(unregister)
  })

  createEffect(() => {
    const onIntervalClick = props.onIntervalClick
    if (!onIntervalClick) return
    const unregister = subplot.registerPlotClick(ownerKey, evt => {
      const targetRow = Math.round(evt.dataY)
      for (let i = 0; i < props.items.length; i++) {
        const item = props.items[i]!
        if (item.row !== targetRow) continue
        if (evt.dataX >= Math.min(item.start, item.end) && evt.dataX <= Math.max(item.start, item.end)) {
          onIntervalClick({ index: i, item })
          return
        }
      }
    })
    onCleanup(unregister)
  })

  return (
    <Col layoutRole="plot" clip pointerEvents="none">
      <Rect
        grow={1}
        pointerEvents="none"
        accessibility={{
          role: "img",
          label: `Interval chart (${props.items.length} intervals)`,
        }}
        draw={(canvas, size) => {
          const w = size.width
          const h = size.height
          if (w <= 0 || h <= 0 || props.items.length === 0) return

          const xs = subplot.xScaleForWidth(w)
          const ys = subplot.yScaleForHeight(h, props.yAxis ?? "left")
          const ratio = Math.max(0.2, Math.min(0.92, props.barRatio ?? 0.62))
          const stepH = ys.step ?? h / rowCount()
          const barH = Math.max(8, stepH * ratio)
          const radius = Math.max(0, props.radius ?? 4)
          const showLabels = props.showLabels !== false
          const hover = root.hover()
          const hoveredRow = hover && hover.activePaneId === subplot.id ? Math.round(hover.paneDataY) : -1
          const labelFont = "500 10.5px -apple-system, BlinkMacSystemFont, sans-serif"

          for (let i = 0; i < props.items.length; i++) {
            const item = props.items[i]!
            const x0 = xs.toRange(item.start)
            const x1 = xs.toRange(item.end)
            const left = Math.min(x0, x1)
            const bw = Math.max(4, Math.abs(x1 - x0))
            if (left + bw < 0 || left > w) continue
            const cy = ys.toRange(item.row)
            const top = cy - barH * 0.5
            if (top + barH < 0 || top > h) continue

            const isHov = hover !== undefined && hoveredRow === item.row &&
              hover.dataX >= Math.min(item.start, item.end) && hover.dataX <= Math.max(item.start, item.end)
            const baseColor = canvas.resolveColor(itemColor(item, i))
            const fill = withAlpha(baseColor, isHov ? 0.95 : 0.78)
            const r = Math.min(radius, bw * 0.5, barH * 0.5)
            canvas.fillRect(left, top, bw, barH, fill, r)

            if (item.progress !== undefined && Number.isFinite(item.progress)) {
              const p = Math.max(0, Math.min(1, item.progress))
              if (p > 0) {
                canvas.fillRect(left, top, Math.max(2, bw * p), barH, baseColor, r)
              }
            }

            if (showLabels && item.label) {
              const fitsInside = bw >= item.label.length * 6.4 + 12
              if (fitsInside) {
                canvas.fillText(item.label, left + 8, cy - 6, {
                  font: labelFont,
                  color: rawColor("#ffffff"),
                  align: "start",
                  lineHeight: 12,
                  maxWidth: bw - 12,
                  overflow: "ellipsis",
                })
              } else if (left + bw + 6 < w - 12) {
                canvas.fillText(item.label, left + bw + 6, cy - 6, {
                  font: labelFont,
                  color: "text",
                  align: "start",
                  lineHeight: 12,
                  maxWidth: Math.max(12, w - (left + bw + 10)),
                  overflow: "ellipsis",
                })
              }
            }
          }
        }}
      />
    </Col>
  )
}

// ---------------------------------------------------------------------------
// 4. ChartBoxPlotSeries — Statistical 5-Number Summary (Min/Q1/Median/Q3/Max)
// ---------------------------------------------------------------------------

export interface ChartBoxPlotItem {
  readonly id?: string
  /** Coordinate on the categorical axis (defaults to item index `0, 1, ...`). */
  readonly x?: number
  readonly label?: string
  readonly min: number
  readonly q1: number
  readonly median: number
  readonly q3: number
  readonly max: number
  readonly outliers?: readonly number[]
  readonly color?: PaintColor
}

export interface ChartBoxPlotHit {
  readonly index: number
  readonly item: ChartBoxPlotItem
}

export interface ChartBoxPlotSeriesProps {
  readonly items: readonly ChartBoxPlotItem[]
  /** `"vertical"` (categories on X, distribution on Y) or `"horizontal"` (categories on Y, distribution on X). Defaults to `"vertical"`. */
  readonly orientation?: "vertical" | "horizontal"
  /** Fractional width of each category slot occupied by the IQR box (default `0.52`). */
  readonly boxRatio?: number
  /** Whisker cap width as a fraction of the IQR box width (default `0.48`). */
  readonly whiskerCapRatio?: number
  /** Render outlier dots outside `[min, max]` (default `true`). */
  readonly showOutliers?: boolean
  readonly formatValue?: (v: number) => string
  readonly yAxis?: ChartYAxisSide
  readonly onBoxClick?: (hit: ChartBoxPlotHit) => void
}

function defaultBoxFormat(v: number): string {
  if (!Number.isFinite(v)) return "—"
  if (Math.abs(v) >= 100 || Number.isInteger(v)) return String(Math.round(v * 10) / 10)
  return v.toFixed(2)
}

export function ChartBoxPlotSeries(props: ChartBoxPlotSeriesProps): Child {
  const root = useChartRoot()
  const subplot = useChartSubplot()
  const ownerKey = `boxplot-${nextAdvancedSeriesId++}`

  const isHorizontal = () => props.orientation === "horizontal"
  const itemPos = (item: ChartBoxPlotItem, idx: number): number => item.x ?? idx
  const itemColor = (item: ChartBoxPlotItem, idx: number): PaintColor =>
    item.color ?? rawColor(CHART_SERIES_PALETTE[idx % CHART_SERIES_PALETTE.length])

  createEffect(() => {
    const items = props.items
    if (items.length === 0) {
      const unregister = subplot.registerDomainContribution(ownerKey, undefined, props.yAxis ?? "left")
      onCleanup(unregister)
      return
    }
    if (isHorizontal()) {
      const unregister = subplot.registerDomainContribution(ownerKey, [0, Math.max(1, items.length)], props.yAxis ?? "left")
      onCleanup(unregister)
      return
    }
    let lo = Infinity
    let hi = -Infinity
    for (let i = 0; i < items.length; i++) {
      const it = items[i]!
      const vals = [it.min, it.q1, it.median, it.q3, it.max, ...(it.outliers ?? [])]
      for (let k = 0; k < vals.length; k++) {
        const v = vals[k]!
        if (!Number.isFinite(v)) continue
        if (v < lo) lo = v
        if (v > hi) hi = v
      }
    }
    const domain: ChartDomain | undefined = Number.isFinite(lo) && Number.isFinite(hi)
      ? (() => {
          const pad = hi > lo ? (hi - lo) * 0.08 : 1
          return [lo - pad, hi + pad] as ChartDomain
        })()
      : undefined
    const unregister = subplot.registerDomainContribution(ownerKey, domain, props.yAxis ?? "left")
    onCleanup(unregister)
  })

  const nearestItem = (coord: number): number => {
    const items = props.items
    if (items.length === 0 || !Number.isFinite(coord)) return -1
    let best = -1
    let bestDist = Infinity
    for (let i = 0; i < items.length; i++) {
      const d = Math.abs(itemPos(items[i]!, i) - coord)
      if (d < bestDist) {
        bestDist = d
        best = i
      }
    }
    return best
  }

  createEffect(() => {
    const unregister = subplot.registerSampler(ownerKey, (dataX, paneDataY) => {
      const idx = nearestItem(isHorizontal() ? paneDataY : dataX)
      if (idx < 0) return []
      const item = props.items[idx]!
      const fmt = props.formatValue ?? defaultBoxFormat
      const pos = itemPos(item, idx)
      return [{
        paneId: subplot.id,
        paneTitle: subplot.title(),
        seriesId: item.id ?? `box-${idx}`,
        label: item.label ?? `Group ${idx + 1}`,
        color: itemColor(item, idx),
        value: item.median,
        formatted: `med ${fmt(item.median)} · IQR ${fmt(item.q1)}–${fmt(item.q3)} · [${fmt(item.min)}..${fmt(item.max)}]`,
        snapX: isHorizontal() ? item.median : pos,
        snapY: isHorizontal() ? pos : item.median,
        yAxis: props.yAxis ?? "left",
      }]
    })
    onCleanup(unregister)
  })

  createEffect(() => {
    const onBoxClick = props.onBoxClick
    if (!onBoxClick) return
    const unregister = subplot.registerPlotClick(ownerKey, evt => {
      const idx = nearestItem(isHorizontal() ? evt.dataY : evt.dataX)
      if (idx < 0) return
      onBoxClick({ index: idx, item: props.items[idx]! })
    })
    onCleanup(unregister)
  })

  return (
    <Col layoutRole="plot" clip pointerEvents="none">
      <Rect
        grow={1}
        pointerEvents="none"
        accessibility={{
          role: "img",
          label: `Box plot (${props.items.length} groups)`,
        }}
        draw={(canvas, size) => {
          const w = size.width
          const h = size.height
          const items = props.items
          if (w <= 0 || h <= 0 || items.length === 0) return

          const xs = subplot.xScaleForWidth(w)
          const ys = subplot.yScaleForHeight(h, props.yAxis ?? "left")
          const horiz = isHorizontal()
          const boxRatio = Math.max(0.15, Math.min(0.88, props.boxRatio ?? 0.52))
          const capRatio = Math.max(0.15, Math.min(1, props.whiskerCapRatio ?? 0.48))
          const showOutliers = props.showOutliers !== false
          const stepPx = horiz
            ? (ys.step ?? h / Math.max(1, items.length))
            : (xs.step ?? w / Math.max(1, items.length))
          const boxThick = Math.max(8, Math.min(48, stepPx * boxRatio))
          const halfBox = boxThick * 0.5
          const halfCap = halfBox * capRatio
          const hover = root.hover()
          const hoveredIdx = hover && hover.activePaneId === subplot.id
            ? nearestItem(horiz ? hover.paneDataY : hover.dataX)
            : -1

          canvas.drawVector(0, 0, w, h, vec => {
            for (let i = 0; i < items.length; i++) {
              const item = items[i]!
              const pos = itemPos(item, i)
              const baseColor = canvas.resolveColor(itemColor(item, i))
              const isHov = i === hoveredIdx
              const fill = withAlpha(baseColor, isHov ? 0.36 : 0.22)
              const strokeW = isHov ? 2 : 1.5

              if (!horiz) {
                const cx = xs.toRange(pos)
                if (cx + halfBox < 0 || cx - halfBox > w) continue
                const yMin = ys.toRange(item.min)
                const yQ1 = ys.toRange(item.q1)
                const yMed = ys.toRange(item.median)
                const yQ3 = ys.toRange(item.q3)
                const yMax = ys.toRange(item.max)
                const boxTop = Math.min(yQ1, yQ3)
                const boxH = Math.max(2, Math.abs(yQ3 - yQ1))

                // Whisker stems & caps
                vec.beginPath()
                vec.moveTo(cx, yMin)
                vec.lineTo(cx, Math.max(yQ1, yQ3))
                vec.moveTo(cx, yMax)
                vec.lineTo(cx, Math.min(yQ1, yQ3))
                vec.moveTo(cx - halfCap, yMin)
                vec.lineTo(cx + halfCap, yMin)
                vec.moveTo(cx - halfCap, yMax)
                vec.lineTo(cx + halfCap, yMax)
                vec.stroke(baseColor, { width: 1.25, cap: "round" })

                // IQR box
                vec.beginPath()
                vec.roundedRect(cx - halfBox, boxTop, boxThick, boxH, 2.5)
                vec.fill(fill)
                vec.stroke(baseColor, { width: strokeW })

                // Median line
                vec.beginPath()
                vec.moveTo(cx - halfBox + 1, yMed)
                vec.lineTo(cx + halfBox - 1, yMed)
                vec.stroke(baseColor, { width: 2.2, cap: "round" })

                // Outliers
                if (showOutliers && item.outliers) {
                  for (let k = 0; k < item.outliers.length; k++) {
                    const ov = item.outliers[k]!
                    if (!Number.isFinite(ov)) continue
                    const oy = ys.toRange(ov)
                    if (oy < -6 || oy > h + 6) continue
                    vec.beginPath()
                    vec.circle(cx, oy, 3)
                    vec.fill(withAlpha(baseColor, 0.25))
                    vec.stroke(baseColor, { width: 1.25 })
                  }
                }
              } else {
                const cy = ys.toRange(pos)
                if (cy + halfBox < 0 || cy - halfBox > h) continue
                const xMin = xs.toRange(item.min)
                const xQ1 = xs.toRange(item.q1)
                const xMed = xs.toRange(item.median)
                const xQ3 = xs.toRange(item.q3)
                const xMax = xs.toRange(item.max)
                const boxLeft = Math.min(xQ1, xQ3)
                const boxW = Math.max(2, Math.abs(xQ3 - xQ1))

                vec.beginPath()
                vec.moveTo(xMin, cy)
                vec.lineTo(Math.min(xQ1, xQ3), cy)
                vec.moveTo(xMax, cy)
                vec.lineTo(Math.max(xQ1, xQ3), cy)
                vec.moveTo(xMin, cy - halfCap)
                vec.lineTo(xMin, cy + halfCap)
                vec.moveTo(xMax, cy - halfCap)
                vec.lineTo(xMax, cy + halfCap)
                vec.stroke(baseColor, { width: 1.25, cap: "round" })

                vec.beginPath()
                vec.roundedRect(boxLeft, cy - halfBox, boxW, boxThick, 2.5)
                vec.fill(fill)
                vec.stroke(baseColor, { width: strokeW })

                vec.beginPath()
                vec.moveTo(xMed, cy - halfBox + 1)
                vec.lineTo(xMed, cy + halfBox - 1)
                vec.stroke(baseColor, { width: 2.2, cap: "round" })

                if (showOutliers && item.outliers) {
                  for (let k = 0; k < item.outliers.length; k++) {
                    const ov = item.outliers[k]!
                    if (!Number.isFinite(ov)) continue
                    const ox = xs.toRange(ov)
                    if (ox < -6 || ox > w + 6) continue
                    vec.beginPath()
                    vec.circle(ox, cy, 3)
                    vec.fill(withAlpha(baseColor, 0.25))
                    vec.stroke(baseColor, { width: 1.25 })
                  }
                }
              }
            }
          })
        }}
      />
    </Col>
  )
}

// ---------------------------------------------------------------------------
// 5. ChartColorBar — Continuous Color Ramp Legend (for Heatmaps & Scales)
// ---------------------------------------------------------------------------

export interface ChartColorBarProps {
  readonly domain: ChartDomain
  readonly palette?: readonly `#${string}`[]
  readonly title?: string
  readonly format?: (v: number) => string
  readonly width?: number
  readonly height?: number
}

export function ChartColorBar(props: ChartColorBarProps): Child {
  const barWidth = () => Math.max(80, Math.round(props.width ?? 180))
  const barHeight = () => Math.max(8, Math.round(props.height ?? 12))
  const fmt = (v: number) => (props.format ?? defaultBoxFormat)(v)
  const mid = () => (props.domain[0] + props.domain[1]) * 0.5

  return (
    <Col layoutRole="chrome" gap={3} align="center" width="100%">
      {props.title ? <Text text={props.title} class="text-[11px] font-medium text-muted-text" /> : null}
      <Row gap={8} align="center">
        <Text text={fmt(props.domain[0])} class="text-[10px] font-mono text-muted-text" />
        <Rect
          width={barWidth()}
          height={barHeight()}
          accessibility={{
            role: "img",
            label: props.title
              ? `${props.title}: ${fmt(props.domain[0])} to ${fmt(props.domain[1])}`
              : `Color scale: ${fmt(props.domain[0])} to ${fmt(props.domain[1])}`,
          }}
          draw={(canvas, size) => {
            const w = size.width
            const h = size.height
            if (w <= 0 || h <= 0) return
            const pal = props.palette ?? DEFAULT_HEATMAP_PALETTE
            const steps = Math.max(16, Math.min(64, Math.ceil(w / 3)))
            const sw = w / steps
            for (let i = 0; i < steps; i++) {
              const t = steps > 1 ? i / (steps - 1) : 0
              canvas.fillRect(i * sw, 0, Math.ceil(sw) + 0.5, h, rawColor(interpolateColorRamp(t, pal)), 0)
            }
            canvas.drawVector(0, 0, w, h, vec => {
              vec.beginPath()
              vec.roundedRect(0.5, 0.5, Math.max(1, w - 1), Math.max(1, h - 1), 2)
              vec.stroke("border", { width: 1 })
            })
          }}
        />
        <Text text={fmt(mid())} class="text-[10px] font-mono text-muted-text" />
        <Text text={fmt(props.domain[1])} class="text-[10px] font-mono text-muted-text" />
      </Row>
    </Col>
  )
}
