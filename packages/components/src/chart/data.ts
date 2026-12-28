import { coversInterval, type LayoutInterval, type LayoutWindow, type PaintColor } from "@sunglint/ui"

/** Columnar numeric storage shared across chart series. */
export type ChartColumn = Float32Array | Float64Array

/** Visible numeric range `[min, max]`. */
export type ChartDomain = LayoutInterval

export type ChartLineCurve = "linear" | "stepAfter" | "stepBefore" | "smooth"

export interface ChartLineSeries {
  readonly kind: "line"
  readonly id?: string
  /** Columnar Y values aligned with the chart's shared X column. `NaN` / non-finite values create a gap. */
  readonly y: ChartColumn
  readonly color: PaintColor
  /** Stroke width in logical pixels (default `1.5`). */
  readonly width?: number
  /** Stroke opacity multiplier in `[0, 1]` (default `1`). */
  readonly opacity?: number
  /** Line interpolation style (`"linear"` | `"stepAfter"` | `"stepBefore"` | `"smooth"`). Defaults to `"linear"`. */
  readonly curve?: ChartLineCurve
  /** Optional dash pattern in CSS px (e.g. `[6, 4]` for dashed target/forecast lines). */
  readonly dash?: readonly number[]
  /** Render circular data point markers on visible samples (default `false`). */
  readonly showPoints?: boolean
  /** Radius of point markers in CSS px when `showPoints` is enabled (default `3`). */
  readonly pointRadius?: number
  /** Optional area fill color between the line and `baseline`. */
  readonly fill?: PaintColor
  /** Area fill opacity multiplier in `[0, 1]` (default `0.22`). */
  readonly fillOpacity?: number
  /** Data-space baseline for the optional area fill (defaults to `yDomain[0]`). */
  readonly baseline?: number
}

export interface ChartBandSeries {
  readonly kind: "band"
  readonly id?: string
  /** Lower-bound Y column aligned with the shared X column. */
  readonly yMin: ChartColumn
  /** Upper-bound Y column aligned with the shared X column. */
  readonly yMax: ChartColumn
  readonly color: PaintColor
  /** Band fill opacity multiplier in `[0, 1]` (default `1`). */
  readonly opacity?: number
}

export type ChartSeries = ChartLineSeries | ChartBandSeries

export type ChartReductionMode = "auto" | "gpu" | "off"

export interface ChartReductionOptions {
  /**
   * Viewport reduction strategy:
   * - `"auto"` (default): switches to min/max/entry/exit viewport reduction when visible points exceed `maxBins * 2`.
   * - `"gpu"`: always reduce on the GPU (or CPU fallback in headless mode) into `maxBins` columns.
   * - `"off"`: always draw every visible segment directly without reduction.
   */
  readonly mode?: ChartReductionMode
  /** Maximum horizontal reduction bins across the plot width (default `1024`). */
  readonly maxBins?: number
}

/** Inclusive-start, exclusive-end index slice into the shared X column, padded by 1 sample at each viewport edge. */
export interface ChartVisibleSlice {
  readonly start: number
  readonly end: number
  readonly count: number
}

/** Packed 4-floats-per-bin `[yMin, yMax, yFirst, yLast]` reduction output (matches GPU `array<vec4f>`). */
export interface ChartReducedBuckets {
  readonly binCount: number
  /** Interleaved `[yMin, yMax, yFirst, yLast]` per bin; `NaN` marks an empty or gap bin. */
  readonly data: Float32Array
}

export interface PackedXColumn {
  readonly originX: number
  readonly data: Float32Array
}

export const DEFAULT_REDUCTION_BINS = 1024

export function resolveReductionOptions(reduction?: ChartReductionMode | ChartReductionOptions): {
  mode: ChartReductionMode
  maxBins: number
} {
  if (!reduction) return { mode: "auto", maxBins: DEFAULT_REDUCTION_BINS }
  if (typeof reduction === "string") return { mode: reduction, maxBins: DEFAULT_REDUCTION_BINS }
  const mode = reduction.mode ?? "auto"
  const rawBins = reduction.maxBins ?? DEFAULT_REDUCTION_BINS
  const maxBins = Number.isFinite(rawBins) ? Math.max(16, Math.min(8192, Math.floor(rawBins))) : DEFAULT_REDUCTION_BINS
  return { mode, maxBins }
}

/** First index `i` in `[0, length)` where `x[i] >= target`, or `length` if none. */
export function lowerBound(x: ChartColumn, target: number, lo = 0, hi = x.length): number {
  let left = lo
  let right = hi
  while (left < right) {
    const mid = (left + right) >>> 1
    if (x[mid]! < target) left = mid + 1
    else right = mid
  }
  return left
}

/** First index `i` in `[0, length)` where `x[i] > target`, or `length` if none. */
export function upperBound(x: ChartColumn, target: number, lo = 0, hi = x.length): number {
  let left = lo
  let right = hi
  while (left < right) {
    const mid = (left + right) >>> 1
    if (x[mid]! <= target) left = mid + 1
    else right = mid
  }
  return left
}

/**
 * Compute the `[start, end)` index slice of a monotonic shared-X column overlapping `[xMin, xMax]`,
 * including 1 adjacent point outside each viewport edge so segments entering or leaving the plot clip cleanly.
 */
export function visibleSlice(
  x: ChartColumn, xMin: number, xMax: number, prepared?: ChartVisibleSlice,
): ChartVisibleSlice {
  const n = x.length
  if (n === 0 || !Number.isFinite(xMin) || !Number.isFinite(xMax)) {
    return { start: 0, end: 0, count: 0 }
  }
  const loVal = Math.min(xMin, xMax)
  const hiVal = Math.max(xMin, xMax)
  // Coverage has a coordinate tolerance. Use exact sample comparisons to narrow
  // the searches so a boundary move or equal X values cannot hide newly visible samples.
  const search = prepared && prepared.start < prepared.end && prepared.end <= n ? prepared : undefined
  const lo = search && x[search.start]! < loVal ? search.start : 0
  const hi = search && x[search.end - 1]! > hiVal ? search.end : n
  const firstIn = lowerBound(x, loVal, lo, hi)
  const afterIn = upperBound(x, hiVal, firstIn, hi)
  const start = firstIn > 0 ? firstIn - 1 : 0
  const end = afterIn < n ? afterIn + 1 : n
  if (end <= start) return { start: 0, end: 0, count: 0 }
  // If every point in the padded slice lies strictly to one side of the viewport, nothing can cross it.
  if (x[end - 1]! < loVal || x[start]! > hiVal) return { start: 0, end: 0, count: 0 }
  return { start, end, count: end - start }
}

export function resolveXDomain(x: ChartColumn, domain?: ChartDomain): ChartDomain {
  if (domain && Number.isFinite(domain[0]) && Number.isFinite(domain[1]) && domain[1] > domain[0]) {
    return domain
  }
  if (x.length === 0) return [0, 1]
  const first = x[0]!
  const last = x[x.length - 1]!
  if (!Number.isFinite(first) || !Number.isFinite(last)) return [0, 1]
  if (last > first) return [first, last]
  return [first, first + 1]
}

export interface ChartWindow extends LayoutWindow<ChartDomain> {
  readonly domain: ChartDomain
  readonly slice: ChartVisibleSlice
}

/** Prepare the reusable samples for the requested numeric viewport. */
export function prepareChartWindow(x: ChartColumn, requested?: ChartDomain, previous?: ChartWindow): ChartWindow {
  const extent = resolveXDomain(x)
  const domain = requested ? resolveXDomain(x, requested) : extent
  const clamp = (value: number) => Math.max(extent[0], Math.min(extent[1], value))
  const visible: ChartDomain = [clamp(domain[0]), clamp(domain[1])]
  const intersectsExtent = domain[0] <= extent[1] && domain[1] >= extent[0]
  const prepared = previous && coversInterval(previous.coverage, visible) ? previous.slice : undefined
  const slice = intersectsExtent ? visibleSlice(x, visible[0], visible[1], prepared) : { start: 0, end: 0, count: 0 }
  const coverage: ChartDomain = slice.count > 0
    ? [Math.min(visible[0], x[slice.start]!), Math.max(visible[1], x[slice.end - 1]!)]
    : visible
  return { extent, visible, coverage, domain, slice }
}

export function resolveYDomain(
  series: readonly ChartSeries[],
  slice: ChartVisibleSlice,
  domain?: ChartDomain,
): ChartDomain {
  if (domain && Number.isFinite(domain[0]) && Number.isFinite(domain[1]) && domain[1] > domain[0]) {
    return domain
  }
  let lo = Infinity
  let hi = -Infinity
  for (let s = 0; s < series.length; s++) {
    const item = series[s]!
    if (item.kind === "line") {
      const col = item.y
      const end = Math.min(slice.end, col.length)
      for (let i = slice.start; i < end; i++) {
        const v = col[i]!
        if (Number.isFinite(v)) {
          if (v < lo) lo = v
          if (v > hi) hi = v
        }
      }
      if (item.fill !== undefined && item.baseline !== undefined && Number.isFinite(item.baseline)) {
        if (item.baseline < lo) lo = item.baseline
        if (item.baseline > hi) hi = item.baseline
      }
    } else {
      const end = Math.min(slice.end, item.yMin.length, item.yMax.length)
      for (let i = slice.start; i < end; i++) {
        const a = item.yMin[i]!
        const b = item.yMax[i]!
        if (Number.isFinite(a)) {
          if (a < lo) lo = a
          if (a > hi) hi = a
        }
        if (Number.isFinite(b)) {
          if (b < lo) lo = b
          if (b > hi) hi = b
        }
      }
    }
  }
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return [0, 1]
  if (hi <= lo) return [lo - 1, hi + 1]
  const pad = (hi - lo) * 0.05
  return [lo - pad, hi + pad]
}

/**
 * Prepare the shared X column for float32 GPU storage.
 * When `x` is a `Float64Array` (e.g. Unix epoch timestamps), shifts by `originX = x[0]` in float64 before narrowing
 * to float32 so sub-millisecond spacing stays precision-safe. When `x` is already a `Float32Array`, reuses it directly.
 */
export function packRelativeX(x: ChartColumn): PackedXColumn {
  if (x instanceof Float32Array) {
    return { originX: 0, data: x }
  }
  const n = x.length
  const out = new Float32Array(n)
  if (n === 0) return { originX: 0, data: out }
  const originX = Number.isFinite(x[0]!) ? x[0]! : 0
  for (let i = 0; i < n; i++) out[i] = x[i]! - originX
  return { originX, data: out }
}

/** Convert a single Y column to `Float32Array` (zero-copy when already `Float32Array`). */
export function packFloat32Column(col: ChartColumn, length: number): Float32Array {
  if (col instanceof Float32Array && col.length >= length) {
    return col.length === length ? col : col.subarray(0, length)
  }
  const out = new Float32Array(length)
  const copy = Math.min(length, col.length)
  for (let i = 0; i < copy; i++) out[i] = col[i]!
  for (let i = copy; i < length; i++) out[i] = Number.NaN
  return out
}

/** Interleave `[yMin[i], yMax[i]]` pairs into a single `Float32Array` for GPU band storage. */
export function packBandColumn(yMin: ChartColumn, yMax: ChartColumn, length: number): Float32Array {
  const out = new Float32Array(length * 2)
  const copy = Math.min(length, yMin.length, yMax.length)
  for (let i = 0; i < copy; i++) {
    out[i * 2] = yMin[i]!
    out[i * 2 + 1] = yMax[i]!
  }
  for (let i = copy; i < length; i++) {
    out[i * 2] = Number.NaN
    out[i * 2 + 1] = Number.NaN
  }
  return out
}

/** Decide whether viewport reduction should activate for the current visible slice and reduction policy. */
export function shouldReduceViewport(
  visibleCount: number,
  mode: ChartReductionMode,
  maxBins: number,
): boolean {
  if (visibleCount < 2 || mode === "off") return false
  if (mode === "gpu") return true
  return visibleCount > maxBins * 2
}

/**
 * Pure CPU M4 (min/max/entry/exit) viewport reducer matching the GPU compute shader semantics.
 * Used both for headless/CPU fallback rendering and unit verification.
 */
export function reduceSeriesMinMax(
  x: ChartColumn,
  series: ChartSeries,
  slice: ChartVisibleSlice,
  xMin: number,
  xMax: number,
  binCount: number,
): ChartReducedBuckets {
  const bins = Math.max(1, Math.floor(binCount))
  const data = new Float32Array(bins * 4)
  data.fill(Number.NaN)
  const span = xMax - xMin
  if (slice.count === 0 || !(span > 0)) return { binCount: bins, data }

  const isBand = series.kind === "band"
  const endLimit = isBand
    ? Math.min(slice.end, x.length, series.yMin.length, series.yMax.length)
    : Math.min(slice.end, x.length, series.y.length)
  if (endLimit <= slice.start) return { binCount: bins, data }

  for (let b = 0; b < bins; b++) {
    const bx0 = xMin + (b / bins) * span
    const bx1 = xMin + ((b + 1) / bins) * span
    const lo = lowerBound(x, bx0, slice.start, endLimit)
    const hi = b + 1 === bins
      ? upperBound(x, bx1, lo, endLimit)
      : lowerBound(x, bx1, lo, endLimit)
    const base = b * 4
    if (lo < hi) {
      let yLo = Infinity
      let yHi = -Infinity
      let yFirst = Number.NaN
      let yLast = Number.NaN
      let any = false
      if (isBand) {
        for (let i = lo; i < hi; i++) {
          const a = series.yMin[i]!
          const c = series.yMax[i]!
          if (Number.isFinite(a) && Number.isFinite(c)) {
            const minV = a < c ? a : c
            const maxV = a > c ? a : c
            if (minV < yLo) yLo = minV
            if (maxV > yHi) yHi = maxV
            const mid = (a + c) * 0.5
            if (!any) yFirst = mid
            yLast = mid
            any = true
          }
        }
      } else {
        for (let i = lo; i < hi; i++) {
          const v = series.y[i]!
          if (Number.isFinite(v)) {
            if (v < yLo) yLo = v
            if (v > yHi) yHi = v
            if (!any) yFirst = v
            yLast = v
            any = true
          }
        }
      }
      if (any) {
        data[base] = yLo
        data[base + 1] = yHi
        data[base + 2] = yFirst
        data[base + 3] = yLast
      }
    } else if (lo > slice.start && lo < endLimit) {
      const xA = x[lo - 1]!
      const xB = x[lo]!
      const dx = xB - xA
      if (dx > 0) {
        const t0 = (bx0 - xA) / dx
        const t1 = (bx1 - xA) / dx
        if (isBand) {
          const a0 = series.yMin[lo - 1]!
          const a1 = series.yMin[lo]!
          const b0 = series.yMax[lo - 1]!
          const b1 = series.yMax[lo]!
          if (Number.isFinite(a0) && Number.isFinite(a1) && Number.isFinite(b0) && Number.isFinite(b1)) {
            const lo0 = a0 + (a1 - a0) * t0
            const lo1 = a0 + (a1 - a0) * t1
            const hi0 = b0 + (b1 - b0) * t0
            const hi1 = b0 + (b1 - b0) * t1
            data[base] = Math.min(lo0, lo1, hi0, hi1)
            data[base + 1] = Math.max(lo0, lo1, hi0, hi1)
            data[base + 2] = (lo0 + hi0) * 0.5
            data[base + 3] = (lo1 + hi1) * 0.5
          }
        } else {
          const yA = series.y[lo - 1]!
          const yB = series.y[lo]!
          if (Number.isFinite(yA) && Number.isFinite(yB)) {
            const y0 = yA + (yB - yA) * t0
            const y1 = yA + (yB - yA) * t1
            data[base] = y0 < y1 ? y0 : y1
            data[base + 1] = y0 > y1 ? y0 : y1
            data[base + 2] = y0
            data[base + 3] = y1
          }
        }
      }
    }
  }
  return { binCount: bins, data }
}
