/** @jsxImportSource @sunglint/ui */
import {
  Col, Rect,
  clampInterval, createEffect, createMemo, createSignal, onCleanup, rawColor, withAlpha,
  type Child, type PaintColor, type PointerInputEvent,
} from "@sunglint/ui"
import {
  useChartRoot, useChartSubplot,
  type ChartPointSample, type ChartSeriesMeta, type ChartYAxisSide,
} from "./context"
import {
  lowerBound, visibleSlice,
  type ChartColumn, type ChartDomain,
} from "./data"
import type { ChartScale } from "./scale"
import { pointerSessionInteract } from "../interact-hooks"

let nextSeriesLayerId = 1

function nearestMonotonicIndex(x: ChartColumn, target: number): number {
  const n = x.length
  if (n === 0 || !Number.isFinite(target)) return -1
  const i = lowerBound(x, target)
  if (i <= 0) return 0
  if (i >= n) return n - 1
  return Math.abs(x[i]! - target) < Math.abs(target - x[i - 1]!) ? i : i - 1
}

function defaultBandIndices(length: number): Float64Array {
  const out = new Float64Array(length)
  for (let i = 0; i < length; i++) out[i] = i
  return out
}

function estimateColumnSlotWidth(x: ChartColumn, xs: ChartScale, plotWidth: number, start: number, end: number): number {
  if (xs.kind === "band") {
    const bw = xs.bandwidth
    if (bw !== undefined && Number.isFinite(bw) && bw > 0) return bw
    const step = xs.step
    if (step !== undefined && Number.isFinite(step) && step > 0) return step * 0.72
  }
  const visibleCount = Math.max(1, end - start)
  if (x.length >= 2) {
    let minGapPx = Infinity
    const sampleLimit = Math.min(end - 1, start + 64)
    for (let i = Math.max(0, start); i < sampleLimit; i++) {
      const gap = Math.abs(xs.toRange(x[i + 1]!) - xs.toRange(x[i]!))
      if (Number.isFinite(gap) && gap > 0.5 && gap < minGapPx) minGapPx = gap
    }
    if (Number.isFinite(minGapPx) && minGapPx < Infinity) return minGapPx
  }
  return Math.max(4, plotWidth / visibleCount)
}

// ---------------------------------------------------------------------------
// ChartBarSeries — Grouped & Stacked Categorical / Numeric Bar Renderer
// ---------------------------------------------------------------------------

export interface ChartBarSeriesItem {
  readonly id?: string
  readonly label?: string
  readonly y: ChartColumn
  readonly color: PaintColor
  readonly opacity?: number
}

export interface ChartBarHit {
  readonly seriesId: string
  readonly label: string
  readonly index: number
  readonly x: number
  readonly value: number
  readonly stackBase: number
  readonly stackTop: number
}

export interface ChartBarSeriesProps {
  /** Optional X column (defaults to `<ChartSubplot>` / `<ChartRoot>` shared `x`, or `[0.5, 1.5, ...]` for band scales). */
  readonly x?: ChartColumn
  /** One or more bar series rendered side-by-side (`"grouped"`) or stacked (`"stacked"`). */
  readonly series: readonly ChartBarSeriesItem[]
  /** Layout mode for multiple bar series (default `"grouped"`). */
  readonly mode?: "grouped" | "stacked"
  /** Bar orientation (`"vertical"` along Y-values or `"horizontal"` along X-values). Defaults to `"vertical"`. */
  readonly orientation?: "vertical" | "horizontal"
  /** Baseline value for bars (default `0`). */
  readonly baseline?: number
  /** Corner radius of bar caps in CSS px (default `3`). */
  readonly radius?: number
  /** Fractional width of each category slot occupied by bars in `(0, 1]` (default `0.72`). */
  readonly barRatio?: number
  /** Gap between adjacent grouped bars in CSS px (default `2`). */
  readonly barGap?: number
  /** Explicit pixel width cap per bar (optional). */
  readonly maxBarWidth?: number
  /** Render compact numeric value labels on bar tips (default `false`). */
  readonly showLabels?: boolean
  /** Optional custom formatter for bar data labels. */
  readonly formatLabel?: (value: number) => string
  /** Target Y-axis (`"left"` or `"right"`). Defaults to `"left"`. */
  readonly yAxis?: ChartYAxisSide
  /** Invoked when a bar is clicked (without interfering with pan/zoom gestures). */
  readonly onBarClick?: (hit: ChartBarHit) => void
}

export function ChartBarSeries(props: ChartBarSeriesProps): Child {
  const root = useChartRoot()
  const subplot = useChartSubplot()
  const ownerKey = `bars-${nextSeriesLayerId++}`

  const resolvedX = createMemo<ChartColumn>(() => {
    const explicit = props.x ?? subplot.x()
    if (explicit && explicit.length > 0) return explicit
    const maxLen = props.series.reduce((acc, s) => Math.max(acc, s.y.length), 0)
    return defaultBandIndices(maxLen)
  })

  const normalizedSeries = createMemo(() =>
    props.series.map((item, idx) => {
      const id = item.id ?? `${subplot.id}-bar-${idx}`
      return {
        ...item,
        id,
        label: item.label ?? item.id ?? `Bars ${idx + 1}`,
      }
    }),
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
      kind: "bar",
    }))
    const unregister = root.registerSeries(ownerKey, metas)
    onCleanup(unregister)
  })

  createEffect(() => {
    const x = resolvedX()
    const visible = visibleSeries()
    const horizontal = props.orientation === "horizontal"
    const baseline = props.baseline ?? 0
    const stacked = props.mode === "stacked"
    let domain: ChartDomain | undefined
    if (x.length > 0 && visible.length > 0) {
      if (horizontal) {
        domain = [0, x.length]
      } else {
        const [xMin, xMax] = root.xDomain()
        const slice = visibleSlice(x, xMin, xMax)
        let lo = baseline
        let hi = baseline
        if (stacked) {
          for (let i = slice.start; i < slice.end; i++) {
            let pos = baseline
            let neg = baseline
            for (let s = 0; s < visible.length; s++) {
              const v = visible[s]!.y[i]
              if (v === undefined || !Number.isFinite(v)) continue
              if (v >= 0) pos += v
              else neg += v
            }
            if (pos > hi) hi = pos
            if (neg < lo) lo = neg
          }
        } else {
          for (let s = 0; s < visible.length; s++) {
            const col = visible[s]!.y
            const end = Math.min(slice.end, col.length)
            for (let i = slice.start; i < end; i++) {
              const v = col[i]
              if (v === undefined || !Number.isFinite(v)) continue
              if (v < lo) lo = v
              if (v > hi) hi = v
            }
          }
        }
        if (Number.isFinite(lo) && Number.isFinite(hi)) {
          const span = hi - lo
          const pad = span > 0 ? span * 0.08 : 1
          domain = [lo < baseline ? lo - pad : baseline, hi > baseline ? hi + pad : baseline + pad]
        }
      }
    }
    const unregister = subplot.registerDomainContribution(ownerKey, domain, props.yAxis ?? "left")
    onCleanup(unregister)
  })

  createEffect(() => {
    const unregister = subplot.registerSampler(ownerKey, (dataX, paneDataY) => {
      const x = resolvedX()
      const visible = visibleSeries()
      if (x.length === 0 || visible.length === 0) return []
      const horizontal = props.orientation === "horizontal"
      const idx = nearestMonotonicIndex(x, horizontal ? paneDataY : dataX)
      if (idx < 0 || idx >= x.length) return []
      const stacked = props.mode === "stacked"
      const baseline = props.baseline ?? 0
      const activeAxis = props.yAxis ?? "left"
      let posAcc = baseline
      let negAcc = baseline
      const out: ChartPointSample[] = []
      for (let s = 0; s < visible.length; s++) {
        const item = visible[s]!
        const v = item.y[idx]
        if (v === undefined || !Number.isFinite(v)) continue
        let snapVal = v
        if (stacked) {
          if (v >= 0) {
            posAcc += v
            snapVal = posAcc
          } else {
            negAcc += v
            snapVal = negAcc
          }
        }
        out.push({
          paneId: subplot.id,
          paneTitle: subplot.title(),
          seriesId: item.id,
          label: item.label,
          color: item.color,
          value: v,
          snapX: horizontal ? snapVal : x[idx],
          snapY: horizontal ? x[idx] : snapVal,
          yAxis: activeAxis,
        })
      }
      return out
    })
    onCleanup(unregister)
  })

  createEffect(() => {
    const onBarClick = props.onBarClick
    if (!onBarClick) return
    const unregister = subplot.registerPlotClick(ownerKey, evt => {
      const x = resolvedX()
      const visible = visibleSeries()
      if (x.length === 0 || visible.length === 0) return
      const horizontal = props.orientation === "horizontal"
      const idx = nearestMonotonicIndex(x, horizontal ? evt.dataY : evt.dataX)
      if (idx < 0 || idx >= x.length) return

      const baseline = props.baseline ?? 0
      const stacked = props.mode === "stacked"

      if (horizontal) {
        const ys = subplot.yScaleForHeight(evt.plotHeight, props.yAxis ?? "left")
        const slotH = estimateColumnSlotWidth(x, ys, evt.plotHeight, 0, x.length)
        const ratio = Math.max(0.1, Math.min(1, props.barRatio ?? 0.72))
        const groupH = Math.max(2, slotH * ratio)
        const centerY = ys.toRange(x[idx]!)
        if (Math.abs(evt.plotY - centerY) > Math.max(12, groupH * 0.65)) return
        if (stacked) {
          let posAcc = baseline
          let negAcc = baseline
          let hit: ChartBarHit | undefined
          let bestDist = Infinity
          for (let s = 0; s < visible.length; s++) {
            const item = visible[s]!
            const v = item.y[idx]
            if (v === undefined || !Number.isFinite(v)) continue
            const base = v >= 0 ? posAcc : negAcc
            const top = base + v
            if (v >= 0) posAcc = top
            else negAcc = top
            const lo = Math.min(base, top)
            const hi = Math.max(base, top)
            if (evt.dataX >= lo && evt.dataX <= hi) {
              hit = { seriesId: item.id, label: item.label, index: idx, x: x[idx]!, value: v, stackBase: base, stackTop: top }
              break
            }
            const dist = Math.abs(evt.dataX - (lo + hi) * 0.5)
            if (dist < bestDist) {
              bestDist = dist
              hit = { seriesId: item.id, label: item.label, index: idx, x: x[idx]!, value: v, stackBase: base, stackTop: top }
            }
          }
          if (hit) onBarClick(hit)
        } else {
          const count = visible.length
          const gap = count > 1 ? Math.max(0, props.barGap ?? 2) : 0
          let barH = Math.max(1, (groupH - gap * (count - 1)) / count)
          if (props.maxBarWidth !== undefined) barH = Math.min(barH, props.maxBarWidth)
          const totalH = barH * count + gap * (count - 1)
          const top0 = centerY - totalH * 0.5
          let sIdx = Math.floor((evt.plotY - top0) / Math.max(1, barH + gap))
          sIdx = Math.max(0, Math.min(count - 1, sIdx))
          const item = visible[sIdx]!
          const v = item.y[idx]
          if (v !== undefined && Number.isFinite(v)) {
            onBarClick({ seriesId: item.id, label: item.label, index: idx, x: x[idx]!, value: v, stackBase: baseline, stackTop: v })
          }
        }
        return
      }

      const xs = subplot.xScaleForWidth(evt.plotWidth)
      const [xMin, xMax] = root.xDomain()
      const slice = visibleSlice(x, xMin, xMax)
      const slotW = estimateColumnSlotWidth(x, xs, evt.plotWidth, slice.start, slice.end)
      const ratio = Math.max(0.1, Math.min(1, props.barRatio ?? 0.72))
      const groupW = Math.max(2, slotW * ratio)
      const centerX = xs.toRange(x[idx]!)
      if (Math.abs(evt.plotX - centerX) > Math.max(12, groupW * 0.65)) return

      if (stacked) {
        let posAcc = baseline
        let negAcc = baseline
        let hit: ChartBarHit | undefined
        let bestDist = Infinity
        for (let s = 0; s < visible.length; s++) {
          const item = visible[s]!
          const v = item.y[idx]
          if (v === undefined || !Number.isFinite(v)) continue
          const base = v >= 0 ? posAcc : negAcc
          const top = base + v
          if (v >= 0) posAcc = top
          else negAcc = top
          const lo = Math.min(base, top)
          const hi = Math.max(base, top)
          if (evt.dataY >= lo && evt.dataY <= hi) {
            hit = { seriesId: item.id, label: item.label, index: idx, x: x[idx]!, value: v, stackBase: base, stackTop: top }
            break
          }
          const mid = (lo + hi) * 0.5
          const dist = Math.abs(evt.dataY - mid)
          if (dist < bestDist) {
            bestDist = dist
            hit = { seriesId: item.id, label: item.label, index: idx, x: x[idx]!, value: v, stackBase: base, stackTop: top }
          }
        }
        if (hit) onBarClick(hit)
      } else {
        const count = visible.length
        const gap = count > 1 ? Math.max(0, props.barGap ?? 2) : 0
        let barW = Math.max(1, (groupW - gap * (count - 1)) / count)
        if (props.maxBarWidth !== undefined) barW = Math.min(barW, props.maxBarWidth)
        const totalW = barW * count + gap * (count - 1)
        const left0 = centerX - totalW * 0.5
        let sIdx = Math.floor((evt.plotX - left0) / Math.max(1, barW + gap))
        sIdx = Math.max(0, Math.min(count - 1, sIdx))
        const item = visible[sIdx]!
        const v = item.y[idx]
        if (v !== undefined && Number.isFinite(v)) {
          onBarClick({
            seriesId: item.id,
            label: item.label,
            index: idx,
            x: x[idx]!,
            value: v,
            stackBase: baseline,
            stackTop: v,
          })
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
        accessibility={false}
        draw={(canvas, size) => {
        const w = size.width
        const h = size.height
        if (w <= 0 || h <= 0) return
        const x = resolvedX()
        const visible = visibleSeries()
        if (x.length === 0 || visible.length === 0) return

        const xs = subplot.xScaleForWidth(w)
        const ys = subplot.yScaleForHeight(h, props.yAxis ?? "left")
        const horizontal = props.orientation === "horizontal"
        const baseline = props.baseline ?? 0
        const stacked = props.mode === "stacked"
        const radius = Math.max(0, props.radius ?? 3)
        const ratio = Math.max(0.1, Math.min(1, props.barRatio ?? 0.72))
        const hover = root.hover()
        const showLabels = Boolean(props.showLabels)
        const formatLabel = props.formatLabel ?? ((v: number) => (Number.isInteger(v) ? String(v) : v.toFixed(1)))
        const labelFont = "500 10px ui-monospace, SFMono-Regular, Menlo, monospace"

        if (horizontal) {
          const hoveredIdx = hover ? nearestMonotonicIndex(x, hover.paneDataY) : -1
          const slotH = estimateColumnSlotWidth(x, ys, h, 0, x.length)
          const groupH = Math.max(2, slotH * ratio)
          if (hoveredIdx >= 0 && hoveredIdx < x.length) {
            const hy = ys.toRange(x[hoveredIdx]!)
            const hlH = Math.max(groupH + 6, slotH * 0.88)
            canvas.fillRect(0, hy - hlH * 0.5, w, hlH, withAlpha(canvas.resolveColor("accent"), 0.08), 4)
          }

          if (stacked) {
            let barH = groupH
            if (props.maxBarWidth !== undefined) barH = Math.min(barH, props.maxBarWidth)
            for (let i = 0; i < x.length; i++) {
              const cy = ys.toRange(x[i]!)
              const by = cy - barH * 0.5
              if (by + barH < 0 || by > h) continue
              let posAcc = baseline
              let negAcc = baseline
              const isHovered = i === hoveredIdx
              for (let s = 0; s < visible.length; s++) {
                const item = visible[s]!
                const v = item.y[i]
                if (v === undefined || !Number.isFinite(v) || v === 0) continue
                const x0 = v >= 0 ? posAcc : negAcc
                const x1 = x0 + v
                if (v >= 0) posAcc = x1
                else negAcc = x1
                const px0 = xs.toRange(x0)
                const px1 = xs.toRange(x1)
                const left = Math.min(px0, px1)
                const bw = Math.max(1, Math.abs(px1 - px0))
                const alpha = isHovered ? Math.min(1, (item.opacity ?? 0.88) + 0.12) : (item.opacity ?? 0.88)
                const fill = withAlpha(canvas.resolveColor(item.color), alpha)
                const r = s === visible.length - 1 ? Math.min(radius, bw * 0.5, barH * 0.5) : 0
                canvas.fillRect(left, by, bw, barH, fill, r)
              }
              if (showLabels && posAcc !== baseline) {
                const tipX = Math.min(w - 4, xs.toRange(posAcc) + 5)
                canvas.fillText(formatLabel(posAcc), tipX, cy - 6, { font: labelFont, color: "mutedText", align: "start", lineHeight: 12 })
              }
            }
          } else {
            const count = visible.length
            const gap = count > 1 ? Math.max(0, props.barGap ?? 2) : 0
            let barH = Math.max(1, (groupH - gap * (count - 1)) / count)
            if (props.maxBarWidth !== undefined) barH = Math.min(barH, props.maxBarWidth)
            const totalH = barH * count + gap * (count - 1)
            const baseX = xs.toRange(baseline)

            for (let i = 0; i < x.length; i++) {
              const cy = ys.toRange(x[i]!)
              const top0 = cy - totalH * 0.5
              if (top0 + totalH < 0 || top0 > h) continue
              const isHovered = i === hoveredIdx
              for (let s = 0; s < count; s++) {
                const item = visible[s]!
                const v = item.y[i]
                if (v === undefined || !Number.isFinite(v)) continue
                const px = xs.toRange(v)
                const left = Math.min(baseX, px)
                const bw = Math.max(1, Math.abs(px - baseX))
                const by = top0 + s * (barH + gap)
                const alpha = isHovered ? Math.min(1, (item.opacity ?? 0.88) + 0.12) : (item.opacity ?? 0.88)
                const fill = withAlpha(canvas.resolveColor(item.color), alpha)
                const r = Math.min(radius, bw * 0.5, barH * 0.5)
                canvas.fillRect(left, by, bw, barH, fill, r)
                if (showLabels) {
                  const isNeg = v < baseline
                  const lx = isNeg ? Math.max(4, left - 4) : Math.min(w - 4, left + bw + 5)
                  canvas.fillText(formatLabel(v), lx, by + barH * 0.5 - 6, {
                    font: labelFont,
                    color: "mutedText",
                    align: isNeg ? "end" : "start",
                    lineHeight: 12,
                  })
                }
              }
            }
          }
          return
        }

        const [xMin, xMax] = root.xDomain()
        const slice = visibleSlice(x, xMin, xMax)
        if (slice.count === 0) return

        const slotW = estimateColumnSlotWidth(x, xs, w, slice.start, slice.end)
        const groupW = Math.max(2, slotW * ratio)
        const hoveredIdx = hover ? nearestMonotonicIndex(x, hover.dataX) : -1

        // Subtle column highlight behind hovered category/bin
        if (hoveredIdx >= slice.start && hoveredIdx < slice.end) {
          const hx = xs.toRange(x[hoveredIdx]!)
          const hlW = Math.max(groupW + 6, slotW * 0.88)
          canvas.fillRect(hx - hlW * 0.5, 0, hlW, h, withAlpha(canvas.resolveColor("accent"), 0.08), 4)
        }

        if (stacked) {
          let barW = groupW
          if (props.maxBarWidth !== undefined) barW = Math.min(barW, props.maxBarWidth)
          for (let i = slice.start; i < slice.end; i++) {
            const cx = xs.toRange(x[i]!)
            const bx = cx - barW * 0.5
            if (bx + barW < 0 || bx > w) continue
            let posAcc = baseline
            let negAcc = baseline
            const isHovered = i === hoveredIdx
            for (let s = 0; s < visible.length; s++) {
              const item = visible[s]!
              const v = item.y[i]
              if (v === undefined || !Number.isFinite(v) || v === 0) continue
              const y0 = v >= 0 ? posAcc : negAcc
              const y1 = y0 + v
              if (v >= 0) posAcc = y1
              else negAcc = y1
              const py0 = ys.toRange(y0)
              const py1 = ys.toRange(y1)
              const top = Math.min(py0, py1)
              const bh = Math.max(1, Math.abs(py1 - py0))
              const alpha = isHovered ? Math.min(1, (item.opacity ?? 0.88) + 0.12) : (item.opacity ?? 0.88)
              const fill = withAlpha(canvas.resolveColor(item.color), alpha)
              const r = s === visible.length - 1 ? Math.min(radius, barW * 0.5, bh * 0.5) : 0
              canvas.fillRect(bx, top, barW, bh, fill, r)
            }
            if (showLabels && posAcc !== baseline) {
              const labelY = Math.max(1, ys.toRange(posAcc) - 14)
              canvas.fillText(formatLabel(posAcc), cx, labelY, { font: labelFont, color: "mutedText", align: "center", lineHeight: 12 })
            }
          }
        } else {
          const count = visible.length
          const gap = count > 1 ? Math.max(0, props.barGap ?? 2) : 0
          let barW = Math.max(1, (groupW - gap * (count - 1)) / count)
          if (props.maxBarWidth !== undefined) barW = Math.min(barW, props.maxBarWidth)
          const totalW = barW * count + gap * (count - 1)
          const baseY = ys.toRange(baseline)

          for (let i = slice.start; i < slice.end; i++) {
            const cx = xs.toRange(x[i]!)
            const left0 = cx - totalW * 0.5
            if (left0 + totalW < 0 || left0 > w) continue
            const isHovered = i === hoveredIdx
            for (let s = 0; s < count; s++) {
              const item = visible[s]!
              const v = item.y[i]
              if (v === undefined || !Number.isFinite(v)) continue
              const py = ys.toRange(v)
              const top = Math.min(baseY, py)
              const bh = Math.max(1, Math.abs(py - baseY))
              const bx = left0 + s * (barW + gap)
              const alpha = isHovered ? Math.min(1, (item.opacity ?? 0.88) + 0.12) : (item.opacity ?? 0.88)
              const fill = withAlpha(canvas.resolveColor(item.color), alpha)
              const r = Math.min(radius, barW * 0.5, bh * 0.5)
              canvas.fillRect(bx, top, barW, bh, fill, r)
              if (showLabels) {
                const ly = v < baseline ? Math.min(h - 12, top + bh + 2) : Math.max(1, top - 14)
                canvas.fillText(formatLabel(v), bx + barW * 0.5, ly, { font: labelFont, color: "mutedText", align: "center", lineHeight: 12 })
              }
            }
          }
        }
      }}
    />
    </Col>
  )
}

// ---------------------------------------------------------------------------
// ChartCandlestickSeries — Financial OHLC Candlestick Renderer
// ---------------------------------------------------------------------------

export interface ChartCandleHit {
  readonly index: number
  readonly x: number
  readonly open: number
  readonly high: number
  readonly low: number
  readonly close: number
  readonly bullish: boolean
}

export interface ChartCandlestickSeriesProps {
  readonly id?: string
  readonly label?: string
  /** Optional X column (defaults to `<ChartSubplot>` / `<ChartRoot>` shared `x`). */
  readonly x?: ChartColumn
  readonly open: ChartColumn
  readonly high: ChartColumn
  readonly low: ChartColumn
  readonly close: ChartColumn
  /** Bullish (`close >= open`) candle color (default `#10b981`). */
  readonly upColor?: PaintColor
  /** Bearish (`close < open`) candle color (default `#ef4444`). */
  readonly downColor?: PaintColor
  /** Render bullish candles as hollow outlines (default `false`). */
  readonly hollowUp?: boolean
  /** Wick stroke width in CSS px (default `1.25`). */
  readonly wickWidth?: number
  /** Fractional width of each X slot occupied by candle bodies (default `0.68`). */
  readonly candleRatio?: number
  /** Optional max candle body width in CSS px (default `18`). */
  readonly maxCandleWidth?: number
  /** Optional OHLC formatter for `<ChartTooltip>`. */
  readonly formatValue?: (v: number) => string
  /** Target Y-axis (`"left"` or `"right"`). Defaults to `"left"`. */
  readonly yAxis?: ChartYAxisSide
  /** Invoked when a candle is clicked. */
  readonly onCandleClick?: (hit: ChartCandleHit) => void
}

const DEFAULT_UP_COLOR = rawColor("#10b981")
const DEFAULT_DOWN_COLOR = rawColor("#ef4444")

export function ChartCandlestickSeries(props: ChartCandlestickSeriesProps): Child {
  const root = useChartRoot()
  const subplot = useChartSubplot()
  const ownerKey = `candles-${nextSeriesLayerId++}`
  const seriesId = () => props.id ?? `${subplot.id}-candles`
  const label = () => props.label ?? "OHLC"
  const upColor = () => props.upColor ?? DEFAULT_UP_COLOR
  const downColor = () => props.downColor ?? DEFAULT_DOWN_COLOR

  const resolvedX = createMemo<ChartColumn>(() => {
    const explicit = props.x ?? subplot.x()
    if (explicit && explicit.length > 0) return explicit
    return defaultBandIndices(props.close.length)
  })

  const visible = () => root.isSeriesVisible(seriesId())

  createEffect(() => {
    const meta: ChartSeriesMeta = {
      id: seriesId(),
      label: label(),
      color: upColor(),
      paneId: subplot.id,
      kind: "candlestick",
    }
    const unregister = root.registerSeries(ownerKey, [meta])
    onCleanup(unregister)
  })

  createEffect(() => {
    const x = resolvedX()
    let domain: ChartDomain | undefined
    if (visible() && x.length > 0) {
      const [xMin, xMax] = root.xDomain()
      const slice = visibleSlice(x, xMin, xMax)
      const end = Math.min(slice.end, props.low.length, props.high.length)
      let lo = Infinity
      let hi = -Infinity
      for (let i = slice.start; i < end; i++) {
        const l = props.low[i]
        const h = props.high[i]
        if (l !== undefined && Number.isFinite(l) && l < lo) lo = l
        if (h !== undefined && Number.isFinite(h) && h > hi) hi = h
      }
      if (Number.isFinite(lo) && Number.isFinite(hi)) {
        const pad = hi > lo ? (hi - lo) * 0.06 : 1
        domain = [lo - pad, hi + pad]
      }
    }
    const unregister = subplot.registerDomainContribution(ownerKey, domain, props.yAxis ?? "left")
    onCleanup(unregister)
  })

  createEffect(() => {
    const unregister = subplot.registerSampler(ownerKey, dataX => {
      if (!visible()) return []
      const x = resolvedX()
      if (x.length === 0) return []
      const idx = nearestMonotonicIndex(x, dataX)
      if (idx < 0 || idx >= x.length) return []
      const o = props.open[idx]
      const h = props.high[idx]
      const l = props.low[idx]
      const c = props.close[idx]
      if (
        o === undefined || h === undefined || l === undefined || c === undefined ||
        !Number.isFinite(o) || !Number.isFinite(h) || !Number.isFinite(l) || !Number.isFinite(c)
      ) {
        return []
      }
      const fmt = props.formatValue ?? ((v: number) => v.toFixed(2))
      const bullish = c >= o
      return [{
        paneId: subplot.id,
        paneTitle: subplot.title(),
        seriesId: seriesId(),
        label: label(),
        color: bullish ? upColor() : downColor(),
        value: c,
        formatted: `O ${fmt(o)} · H ${fmt(h)} · L ${fmt(l)} · C ${fmt(c)}`,
        snapX: x[idx],
        snapY: c,
        yAxis: props.yAxis ?? "left",
      }]
    })
    onCleanup(unregister)
  })

  createEffect(() => {
    const onCandleClick = props.onCandleClick
    if (!onCandleClick) return
    const unregister = subplot.registerPlotClick(ownerKey, evt => {
      if (!visible()) return
      const x = resolvedX()
      if (x.length === 0) return
      const idx = nearestMonotonicIndex(x, evt.dataX)
      if (idx < 0 || idx >= x.length) return
      const o = props.open[idx]
      const h = props.high[idx]
      const l = props.low[idx]
      const c = props.close[idx]
      if (
        o === undefined || h === undefined || l === undefined || c === undefined ||
        !Number.isFinite(o) || !Number.isFinite(h) || !Number.isFinite(l) || !Number.isFinite(c)
      ) {
        return
      }
      onCandleClick({
        index: idx,
        x: x[idx]!,
        open: o,
        high: h,
        low: l,
        close: c,
        bullish: c >= o,
      })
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
        if (!visible()) return
        const w = size.width
        const h = size.height
        if (w <= 0 || h <= 0) return
        const x = resolvedX()
        const n = Math.min(x.length, props.open.length, props.high.length, props.low.length, props.close.length)
        if (n === 0) return

        const xs = subplot.xScaleForWidth(w)
        const ys = subplot.yScaleForHeight(h, props.yAxis ?? "left")
        const [xMin, xMax] = root.xDomain()
        const slice = visibleSlice(x, xMin, xMax)
        const end = Math.min(slice.end, n)
        if (slice.start >= end) return

        const slotW = estimateColumnSlotWidth(x, xs, w, slice.start, end)
        const ratio = Math.max(0.15, Math.min(0.95, props.candleRatio ?? 0.68))
        const bodyW = Math.max(2, Math.min(props.maxCandleWidth ?? 18, slotW * ratio))
        const wickW = Math.max(1, props.wickWidth ?? 1.25)
        const up = canvas.resolveColor(upColor())
        const down = canvas.resolveColor(downColor())
        const surface = canvas.resolveColor("panel")
        const hover = root.hover()
        const hoveredIdx = hover ? nearestMonotonicIndex(x, hover.dataX) : -1

        if (hoveredIdx >= slice.start && hoveredIdx < end) {
          const hx = xs.toRange(x[hoveredIdx]!)
          canvas.fillRect(hx - Math.max(bodyW + 4, slotW * 0.85) * 0.5, 0, Math.max(bodyW + 4, slotW * 0.85), h, withAlpha(canvas.resolveColor("accent"), 0.08), 3)
        }

        for (let i = slice.start; i < end; i++) {
          const o = props.open[i]!
          const hi = props.high[i]!
          const lo = props.low[i]!
          const c = props.close[i]!
          if (!Number.isFinite(o) || !Number.isFinite(hi) || !Number.isFinite(lo) || !Number.isFinite(c)) continue

          const cx = xs.toRange(x[i]!)
          if (cx + bodyW < 0 || cx - bodyW > w) continue

          const yHigh = ys.toRange(hi)
          const yLow = ys.toRange(lo)
          const yOpen = ys.toRange(o)
          const yClose = ys.toRange(c)
          const bullish = c >= o
          const tone = bullish ? up : down

          // High-Low wick
          const wickTop = Math.min(yHigh, yLow)
          const wickH = Math.max(1, Math.abs(yLow - yHigh))
          canvas.fillRect(cx - wickW * 0.5, wickTop, wickW, wickH, tone)

          // Open-Close body
          const bodyTop = Math.min(yOpen, yClose)
          const bodyH = Math.max(1.5, Math.abs(yClose - yOpen))
          const bx = cx - bodyW * 0.5
          const r = bodyW >= 5 && bodyH >= 4 ? 1.5 : 0
          if (bullish && props.hollowUp && bodyW >= 4 && bodyH >= 4) {
            canvas.fillRect(bx, bodyTop, bodyW, bodyH, tone, r)
            canvas.fillRect(bx + 1.25, bodyTop + 1.25, Math.max(1, bodyW - 2.5), Math.max(1, bodyH - 2.5), surface, Math.max(0, r - 0.5))
          } else {
            canvas.fillRect(bx, bodyTop, bodyW, bodyH, tone, r)
          }
        }
      }}
    />
    </Col>
  )
}

// ---------------------------------------------------------------------------
// ChartScatterSeries — 2D Scatter & Bubble Series Renderer
// ---------------------------------------------------------------------------

export type ChartScatterShape = "circle" | "square" | "diamond"

export interface ChartScatterHit {
  readonly seriesId: string
  readonly label: string
  readonly index: number
  readonly x: number
  readonly y: number
  readonly radius: number
}

export interface ChartScatterSeriesProps {
  readonly id?: string
  readonly label?: string
  /** X coordinate column (defaults to `<ChartSubplot>` / `<ChartRoot>` shared `x`). */
  readonly x?: ChartColumn
  /** Y coordinate column. */
  readonly y: ChartColumn
  /** Scalar radius or per-point radius column in CSS px (default `4`). */
  readonly size?: number | ChartColumn
  /** Single paint color or per-point color palette array. */
  readonly color?: PaintColor | readonly PaintColor[]
  /** Point fill opacity (default `0.85`). */
  readonly opacity?: number
  /** Point glyph shape (default `"circle"`). */
  readonly shape?: ChartScatterShape
  /** Max 2D pixel distance for hover snap and click hit-testing (default `20`). */
  readonly hitRadius?: number
  /** Target Y-axis (`"left"` or `"right"`). Defaults to `"left"`. */
  readonly yAxis?: ChartYAxisSide
  /** Invoked when a scatter point is clicked. */
  readonly onPointClick?: (hit: ChartScatterHit) => void
}

const DEFAULT_SCATTER_COLOR = rawColor("#38bdf8")

export function ChartScatterSeries(props: ChartScatterSeriesProps): Child {
  const root = useChartRoot()
  const subplot = useChartSubplot()
  const ownerKey = `scatter-${nextSeriesLayerId++}`
  const seriesId = () => props.id ?? `${subplot.id}-scatter`
  const label = () => props.label ?? "Scatter"

  const resolvedX = createMemo<ChartColumn>(() => {
    const explicit = props.x ?? subplot.x()
    if (explicit && explicit.length > 0) return explicit
    return defaultBandIndices(props.y.length)
  })

  const pointRadius = (index: number): number => {
    const s = props.size
    if (s === undefined) return 4
    if (typeof s === "number") return Math.max(1.5, s)
    const v = s[index]
    return v !== undefined && Number.isFinite(v) ? Math.max(1.5, v) : 4
  }

  const pointColor = (index: number): PaintColor => {
    const c = props.color
    if (!c) return DEFAULT_SCATTER_COLOR
    if (Array.isArray(c)) return c[index % c.length] ?? DEFAULT_SCATTER_COLOR
    return c as PaintColor
  }

  const legendColor = (): PaintColor => {
    const c = props.color
    if (!c) return DEFAULT_SCATTER_COLOR
    return Array.isArray(c) ? (c[0] ?? DEFAULT_SCATTER_COLOR) : (c as PaintColor)
  }

  const visible = () => root.isSeriesVisible(seriesId())

  const findNearestPoint = (
    dataX: number,
    paneDataY: number,
    plotW: number,
    plotH: number,
    use2D: boolean,
  ): number => {
    const x = resolvedX()
    const y = props.y
    const n = Math.min(x.length, y.length)
    if (n === 0 || plotW <= 0 || plotH <= 0) return -1
    const xs = subplot.xScaleForWidth(plotW)
    const pointerYs = subplot.yScaleForHeight(plotH, "left")
    const ys = subplot.yScaleForHeight(plotH, props.yAxis ?? "left")
    const px = xs.toRange(dataX)
    const py = pointerYs.toRange(paneDataY)
    const maxDist = props.hitRadius ?? 20
    const maxDistSq = maxDist * maxDist

    let bestIdx = -1
    let bestScore = Infinity
    for (let i = 0; i < n; i++) {
      const xv = x[i]!
      const yv = y[i]!
      if (!Number.isFinite(xv) || !Number.isFinite(yv)) continue
      const sx = xs.toRange(xv)
      const sy = ys.toRange(yv)
      if (sx < -maxDist || sx > plotW + maxDist || sy < -maxDist || sy > plotH + maxDist) continue
      const dx = sx - px
      if (!use2D) {
        const adx = Math.abs(dx)
        if (adx <= maxDist && adx < bestScore) {
          bestScore = adx
          bestIdx = i
        }
      } else {
        const dy = sy - py
        const d2 = dx * dx + dy * dy
        if (d2 <= maxDistSq && d2 < bestScore) {
          bestScore = d2
          bestIdx = i
        }
      }
    }
    return bestIdx
  }

  createEffect(() => {
    const meta: ChartSeriesMeta = {
      id: seriesId(),
      label: label(),
      color: legendColor(),
      paneId: subplot.id,
      kind: "scatter",
    }
    const unregister = root.registerSeries(ownerKey, [meta])
    onCleanup(unregister)
  })

  createEffect(() => {
    const x = resolvedX()
    const y = props.y
    let domain: ChartDomain | undefined
    if (visible() && x.length > 0 && y.length > 0) {
      const [xMin, xMax] = root.xDomain()
      const loX = Math.min(xMin, xMax)
      const hiX = Math.max(xMin, xMax)
      const n = Math.min(x.length, y.length)
      let lo = Infinity
      let hi = -Infinity
      for (let i = 0; i < n; i++) {
        const xv = x[i]!
        const yv = y[i]!
        if (!Number.isFinite(xv) || !Number.isFinite(yv)) continue
        if (xv < loX || xv > hiX) continue
        if (yv < lo) lo = yv
        if (yv > hi) hi = yv
      }
      if (Number.isFinite(lo) && Number.isFinite(hi)) {
        const pad = hi > lo ? (hi - lo) * 0.08 : 1
        domain = [lo - pad, hi + pad]
      }
    }
    const unregister = subplot.registerDomainContribution(ownerKey, domain, props.yAxis ?? "left")
    onCleanup(unregister)
  })

  createEffect(() => {
    const unregister = subplot.registerSampler(ownerKey, (dataX, paneDataY, isActivePane) => {
      if (!visible()) return []
      const size = subplot.plotSize()
      const idx = findNearestPoint(dataX, paneDataY, size.width, size.height, isActivePane)
      if (idx < 0) return []
      const x = resolvedX()
      const xv = x[idx]!
      const yv = props.y[idx]!
      return [{
        paneId: subplot.id,
        paneTitle: subplot.title(),
        seriesId: seriesId(),
        label: label(),
        color: pointColor(idx),
        value: yv,
        snapX: xv,
        snapY: yv,
        yAxis: props.yAxis ?? "left",
      }]
    })
    onCleanup(unregister)
  })

  createEffect(() => {
    const onPointClick = props.onPointClick
    if (!onPointClick) return
    const unregister = subplot.registerPlotClick(ownerKey, evt => {
      if (!visible()) return
      const idx = findNearestPoint(evt.dataX, evt.dataY, evt.plotWidth, evt.plotHeight, true)
      if (idx < 0) return
      const x = resolvedX()
      onPointClick({
        seriesId: seriesId(),
        label: label(),
        index: idx,
        x: x[idx]!,
        y: props.y[idx]!,
        radius: pointRadius(idx),
      })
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
        if (!visible()) return
        const w = size.width
        const h = size.height
        if (w <= 0 || h <= 0) return
        const x = resolvedX()
        const y = props.y
        const n = Math.min(x.length, y.length)
        if (n === 0) return

        const xs = subplot.xScaleForWidth(w)
        const ys = subplot.yScaleForHeight(h, props.yAxis ?? "left")
        const opacity = props.opacity ?? 0.85
        const shape = props.shape ?? "circle"
        const hover = root.hover()
        const hoveredIdx = hover
          ? findNearestPoint(hover.dataX, hover.paneDataY, w, h, hover.activePaneId === subplot.id)
          : -1
        const ringColor = canvas.resolveColor("text")

        for (let i = 0; i < n; i++) {
          const xv = x[i]!
          const yv = y[i]!
          if (!Number.isFinite(xv) || !Number.isFinite(yv)) continue
          const sx = xs.toRange(xv)
          const sy = ys.toRange(yv)
          const r = pointRadius(i)
          if (sx + r < 0 || sx - r > w || sy + r < 0 || sy - r > h) continue
          const fill = withAlpha(canvas.resolveColor(pointColor(i)), i === hoveredIdx ? 1 : opacity)

          if (i === hoveredIdx) {
            canvas.fillRect(sx - r - 3, sy - r - 3, (r + 3) * 2, (r + 3) * 2, withAlpha(ringColor, 0.25), r + 3)
          }

          if (shape === "square") {
            canvas.fillRect(sx - r, sy - r, r * 2, r * 2, fill, 2)
          } else if (shape === "diamond") {
            canvas.drawVector(sx - r, sy - r, r * 2, r * 2, v => {
              v.beginPath()
              v.moveTo(r, 0)
              v.lineTo(r * 2, r)
              v.lineTo(r, r * 2)
              v.lineTo(0, r)
              v.closePath()
              v.fill(fill)
            })
          } else {
            canvas.fillRect(sx - r, sy - r, r * 2, r * 2, fill, r)
          }
        }
      }}
    />
    </Col>
  )
}

// ---------------------------------------------------------------------------
// ChartRangeSelect — Drag-to-Select / Drag-to-Zoom Overlay in Data Space
// ---------------------------------------------------------------------------

export interface ChartRangeSelectProps {
  /** Enable drag-to-select interaction (default `true`). Pair with `<ChartSubplot pan={false}>` for direct drag-zoom. */
  readonly enabled?: boolean
  /** Minimum drag span in CSS px before emitting a selection (default `8`). */
  readonly minDragPx?: number
  /** Clamping bounds in data space (defaults to `<ChartRoot>`'s `xBounds`). */
  readonly bounds?: ChartDomain
  /** Minimum resulting data span (optional). */
  readonly minSpan?: number
  /** Optional automatic zoom: when `true`, updates `<ChartRoot>`'s `xDomain` directly on release (default `false`). */
  readonly zoomOnSelect?: boolean
  /** Invoked when a drag selection completes with the selected `[x0, x1]` data interval. */
  readonly onSelect?: (domain: ChartDomain) => void
  readonly fill?: PaintColor
  readonly borderColor?: PaintColor
}

export function ChartRangeSelect(props: ChartRangeSelectProps = {}): Child {
  const root = useChartRoot()
  const subplot = useChartSubplot()
  const [selectionPx, setSelectionPx] = createSignal<{ readonly start: number; readonly end: number } | undefined>(undefined)

  let drag: { readonly startX: number; readonly width: number } | undefined

  const enabled = () => props.enabled !== false

  const handlePointer = (event: PointerInputEvent): void => {
    if (!enabled() || event.button !== 0) return
    const width = Math.max(1, event.size.width)
    const cx = Math.max(0, Math.min(width, event.position.x))
    if (event.type === "down") {
      event.preventDefault()
      drag = { startX: cx, width }
      setSelectionPx({ start: cx, end: cx })
      return
    }
    if (event.type === "move" && drag) {
      setSelectionPx({ start: drag.startX, end: cx })
      return
    }
    if ((event.type === "up" || event.type === "cancel") && drag) {
      const origin = drag
      drag = undefined
      setSelectionPx(undefined)
      if (event.type === "cancel") return
      const minPx = props.minDragPx ?? 8
      if (Math.abs(cx - origin.startX) < minPx) return

      const xs = subplot.xScaleForWidth(origin.width)
      const a = xs.toDomain(origin.startX)
      const b = xs.toDomain(cx)
      let lo = Math.min(a, b)
      let hi = Math.max(a, b)
      if (props.minSpan !== undefined && hi - lo < props.minSpan) {
        const mid = (lo + hi) * 0.5
        lo = mid - props.minSpan * 0.5
        hi = mid + props.minSpan * 0.5
      }
      const bounds = props.bounds ?? root.xBounds()
      const resolved: ChartDomain = bounds ? clampInterval([lo, hi], bounds) : [lo, hi]
      if (props.zoomOnSelect) root.setXDomain(resolved)
      props.onSelect?.(resolved)
    }
  }

  return (
    <Rect
      layoutRole="plot"
      cursor={enabled() ? "ew-resize" : "default"}
      pointerEvents={enabled() ? "auto" : "none"}
      accessibility={false}
      interact={pointerSessionInteract(handlePointer)}
      draw={(canvas, size) => {
        const sel = selectionPx()
        if (!sel || size.width <= 0 || size.height <= 0) return
        const left = Math.min(sel.start, sel.end)
        const right = Math.max(sel.start, sel.end)
        const rw = right - left
        if (rw < 1) return
        const fill = props.fill ?? withAlpha(canvas.resolveColor("accent"), 0.2)
        const border = props.borderColor ?? canvas.resolveColor("accent")
        canvas.fillRect(left, 0, rw, size.height, fill)
        canvas.fillRect(left, 0, 1.5, size.height, border)
        canvas.fillRect(Math.max(left, right - 1.5), 0, 1.5, size.height, border)
      }}
    />
  )
}
