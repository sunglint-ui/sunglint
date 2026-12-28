import {
  createLinearScale, panInterval, zoomInterval,
  type LinearScale, type ScaleZoomOptions,
} from "@sunglint/ui"
import { resolveXDomain, resolveYDomain, visibleSlice, type ChartColumn, type ChartDomain, type ChartSeries } from "./data"

export type ChartScaleKind = "linear" | "log" | "time" | "band"

export interface ChartScaleOptions {
  /** Scale kind (default `"linear"`). */
  readonly kind?: ChartScaleKind
  /** Logarithm base for `"log"` scales (default `10`). */
  readonly base?: number
  /** Category labels for `"band"` scales. */
  readonly categories?: readonly string[]
  /** Inner gap fraction `[0, 1)` between bands for `"band"` scales (default `0.2`). */
  readonly paddingInner?: number
  /** Outer margin fraction `[0, 1)` for `"band"` scales (default `0.1`). */
  readonly paddingOuter?: number
}

/** Unified invertible 1D coordinate scale shared across axes, grids, GPU plots, and data-mapped layouts. */
export interface ChartScale {
  readonly kind: ChartScaleKind
  readonly domain: ChartDomain
  readonly range: ChartDomain
  /** Project a data value (or band index) into pixel coordinates. */
  toRange(value: number): number
  /** Project a pixel coordinate back into data space. */
  toDomain(position: number): number
  /** Project a signed data delta into a signed pixel delta (approximate at domain center for log scales). */
  spanToRange(delta: number): number
  /** Project a signed pixel delta into a signed data delta. */
  spanToDomain(delta: number): number
  /** Shift the domain by dragging content by `pixelDelta` pixels, clamped to optional `bounds`. */
  panBy(pixelDelta: number, bounds?: ChartDomain): ChartDomain
  /** Zoom the domain by `factor` (`> 1` zooms in) around pixel coordinate `anchorPosition`. */
  zoomAt(factor: number, anchorPosition: number, options?: ScaleZoomOptions): ChartDomain
  /** Generate monotonically ordered human-friendly tick values within `domain`. */
  ticks(targetCount?: number): readonly number[]
  /** Format a tick value according to this scale's kind and active span. */
  formatTick(value: number): string
  /** Band width in pixels (non-zero only for `"band"` scales). */
  readonly bandwidth?: number
  /** Distance between adjacent band starts in pixels (non-zero only for `"band"` scales). */
  readonly step?: number
  /** Category labels for `"band"` scales. */
  readonly categories?: readonly string[]
  /** Pixel interval `[start, end]` occupied by category index `index` on `"band"` scales. */
  categoryRange?(index: number): ChartDomain
}

function niceStep(rawStep: number): number {
  if (!Number.isFinite(rawStep) || rawStep <= 0) return 1
  const exp = Math.floor(Math.log10(rawStep))
  const pow = 10 ** exp
  const frac = rawStep / pow
  const nice = frac <= 1.5 ? 1 : frac <= 3 ? 2 : frac <= 7 ? 5 : 10
  return nice * pow
}

function generateLinearTicks(domain: ChartDomain, targetCount = 5): readonly number[] {
  const lo = Math.min(domain[0], domain[1])
  const hi = Math.max(domain[0], domain[1])
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return []
  const span = hi - lo
  if (span <= 0) return [lo]
  const count = Math.max(2, Math.min(32, Math.round(targetCount)))
  const step = niceStep(span / count)
  const first = Math.ceil((lo - step * 1e-9) / step) * step
  const ticks: number[] = []
  const maxTicks = 64
  for (let i = 0; i < maxTicks; i++) {
    const raw = first + i * step
    if (raw > hi + step * 1e-6) break
    const cleaned = Math.abs(raw) < step * 1e-9 ? 0 : Number(raw.toPrecision(12))
    ticks.push(cleaned)
  }
  return ticks.length > 0 ? ticks : [lo, hi]
}

function formatLinearTick(value: number, span: number): string {
  if (!Number.isFinite(value)) return ""
  const abs = Math.abs(value)
  if (abs === 0) return "0"
  if (abs >= 1e9) return `${Number((value / 1e9).toFixed(2))}G`
  if (abs >= 1e6) return `${Number((value / 1e6).toFixed(2))}M`
  if (abs >= 1e4) return `${Number((value / 1e3).toFixed(1))}k`
  if (abs < 1e-3 && span < 1e-2) return value.toExponential(1)
  const decimals = span > 0 ? Math.max(0, Math.min(4, Math.ceil(-Math.log10(span / 8)))) : 0
  return Number(value.toFixed(decimals)).toString()
}

/** Linear numeric scale with nice tick generation and formatting. */
export function createChartLinearScale(domain: ChartDomain, range: ChartDomain): ChartScale {
  const base: LinearScale = createLinearScale(domain, range)
  const span = Math.abs(base.domain[1] - base.domain[0])
  return Object.freeze({
    kind: "linear",
    domain: base.domain,
    range: base.range,
    toRange: base.toRange,
    toDomain: base.toDomain,
    spanToRange: base.spanToRange,
    spanToDomain: base.spanToDomain,
    panBy: base.panBy,
    zoomAt: base.zoomAt,
    ticks: (targetCount = 5) => generateLinearTicks(base.domain, targetCount),
    formatTick: (value: number) => formatLinearTick(value, span),
  })
}

const TIME_STEPS_MS = [
  10, 50, 100, 250, 500,
  1_000, 2_000, 5_000, 10_000, 15_000, 30_000,
  60_000, 120_000, 300_000, 600_000, 900_000, 1_800_000,
  3_600_000, 7_200_000, 10_800_000, 21_600_000, 43_200_000,
  86_400_000, 172_800_000, 604_800_000, 2_592_000_000, 7_776_000_000, 31_536_000_000,
] as const

function pad2(n: number): string {
  return n < 10 ? `0${n}` : `${n}`
}

function formatTimeTick(ms: number, spanMs: number): string {
  if (!Number.isFinite(ms)) return ""
  const d = new Date(ms)
  if (Number.isNaN(d.getTime())) return ""
  if (spanMs < 10_000) {
    const frac = Math.floor(d.getUTCMilliseconds() / 10)
    return `${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}.${pad2(frac)}`
  }
  if (spanMs < 3_600_000) {
    return `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}`
  }
  if (spanMs < 86_400_000 * 2) {
    return `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`
  }
  if (spanMs < 86_400_000 * 180) {
    return `${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`
  }
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}`
}

/** Time scale over Unix epoch milliseconds with calendar-aligned nice ticks. */
export function createChartTimeScale(domain: ChartDomain, range: ChartDomain): ChartScale {
  const base: LinearScale = createLinearScale(domain, range)
  const span = Math.abs(base.domain[1] - base.domain[0])

  const ticks = (targetCount = 6): readonly number[] => {
    const lo = Math.min(base.domain[0], base.domain[1])
    const hi = Math.max(base.domain[0], base.domain[1])
    const total = hi - lo
    if (total <= 0) return [lo]
    const desired = total / Math.max(2, Math.min(24, Math.round(targetCount)))
    let step = TIME_STEPS_MS[TIME_STEPS_MS.length - 1]!
    for (let i = 0; i < TIME_STEPS_MS.length; i++) {
      if (TIME_STEPS_MS[i]! >= desired) {
        step = TIME_STEPS_MS[i]!
        break
      }
    }
    const first = Math.ceil(lo / step) * step
    const out: number[] = []
    for (let i = 0; i < 48; i++) {
      const t = first + i * step
      if (t > hi + step * 1e-6) break
      out.push(t)
    }
    return out.length > 0 ? out : [lo, hi]
  }

  return Object.freeze({
    kind: "time",
    domain: base.domain,
    range: base.range,
    toRange: base.toRange,
    toDomain: base.toDomain,
    spanToRange: base.spanToRange,
    spanToDomain: base.spanToDomain,
    panBy: base.panBy,
    zoomAt: base.zoomAt,
    ticks,
    formatTick: (value: number) => formatTimeTick(value, span),
  })
}

const MIN_LOG_VALUE = 1e-12

function safePositive(v: number): number {
  return Number.isFinite(v) && v > MIN_LOG_VALUE ? v : MIN_LOG_VALUE
}

/** Logarithmic scale for strictly positive domains (`> 0`), supporting multiplicative pan and zoom. */
export function createChartLogScale(domain: ChartDomain, range: ChartDomain, base = 10): ChartScale {
  const safeBase = Number.isFinite(base) && base > 1 ? base : 10
  const logBase = Math.log(safeBase)
  const d0 = safePositive(domain[0])
  const d1 = safePositive(domain[1])
  const frozenDomain: ChartDomain = Object.freeze([d0, d1] as const)
  const logDomain: ChartDomain = [Math.log(d0) / logBase, Math.log(d1) / logBase]
  const linearLog = createLinearScale(logDomain, range)

  const toRange = (value: number): number => linearLog.toRange(Math.log(safePositive(value)) / logBase)
  const toDomain = (position: number): number => safeBase ** linearLog.toDomain(position)

  const toLogBounds = (bounds?: ChartDomain): ChartDomain | undefined =>
    bounds ? [Math.log(safePositive(bounds[0])) / logBase, Math.log(safePositive(bounds[1])) / logBase] : undefined

  const panBy = (pixelDelta: number, bounds?: ChartDomain): ChartDomain => {
    const nextLog = linearLog.panBy(pixelDelta, toLogBounds(bounds))
    return [safeBase ** nextLog[0], safeBase ** nextLog[1]]
  }

  const zoomAt = (factor: number, anchorPosition: number, options?: ScaleZoomOptions): ChartDomain => {
    const nextLog = linearLog.zoomAt(factor, anchorPosition, {
      bounds: toLogBounds(options?.bounds),
      minSpan: options?.minSpan !== undefined ? Math.max(1e-6, Math.log1p(options.minSpan) / logBase) : undefined,
      maxSpan: options?.maxSpan !== undefined ? Math.max(1e-6, Math.log1p(options.maxSpan) / logBase) : undefined,
    })
    return [safeBase ** nextLog[0], safeBase ** nextLog[1]]
  }

  const ticks = (targetCount = 5): readonly number[] => {
    const lo = Math.min(d0, d1)
    const hi = Math.max(d0, d1)
    const expLo = Math.floor(Math.log(lo) / logBase)
    const expHi = Math.ceil(Math.log(hi) / logBase)
    const decades = Math.max(1, expHi - expLo)
    const out: number[] = []
    const multipliers = safeBase === 10 && decades <= 2 ? [1, 2, 5] : [1]
    const expStep = Math.max(1, Math.ceil(decades / Math.max(2, targetCount)))
    for (let e = expLo; e <= expHi; e += expStep) {
      const p = safeBase ** e
      for (const m of multipliers) {
        const v = p * m
        if (v >= lo * (1 - 1e-9) && v <= hi * (1 + 1e-9)) out.push(Number(v.toPrecision(12)))
      }
    }
    return out.length > 0 ? out : [lo, hi]
  }

  const mid = Math.sqrt(d0 * d1)
  return Object.freeze({
    kind: "log",
    domain: frozenDomain,
    range: linearLog.range,
    toRange,
    toDomain,
    spanToRange: (delta: number) => toRange(mid + delta) - toRange(mid),
    spanToDomain: (delta: number) => {
      const centerPx = (linearLog.range[0] + linearLog.range[1]) * 0.5
      return toDomain(centerPx + delta) - toDomain(centerPx)
    },
    panBy,
    zoomAt,
    ticks,
    formatTick: (value: number) => formatLinearTick(value, Math.abs(d1 - d0)),
  })
}

/** Categorical band scale mapping indices `[0, categories.length)` onto evenly spaced bands. */
export function createChartBandScale(
  categories: readonly string[],
  range: ChartDomain,
  paddingInner = 0.2,
  paddingOuter = 0.1,
  domain?: ChartDomain,
): ChartScale {
  const n = Math.max(1, categories.length)
  const pInner = Math.max(0, Math.min(0.95, paddingInner))
  const pOuter = Math.max(0, Math.min(1, paddingOuter))
  const activeDomain: ChartDomain = domain ?? [0, n]
  const base = createLinearScale(activeDomain, range)
  const visibleCount = Math.max(1e-6, Math.abs(activeDomain[1] - activeDomain[0]))
  const rSpan = base.range[1] - base.range[0]
  const denom = Math.max(1e-6, visibleCount - pInner + 2 * pOuter)
  const step = Math.abs(rSpan) / denom
  const bandwidth = Math.max(0, step * (1 - pInner))
  const sign = rSpan >= 0 ? 1 : -1

  const bandStart = (index: number): number => {
    const offset = index - activeDomain[0]
    return base.range[0] + sign * (pOuter + offset) * step
  }

  const categoryRange = (index: number): ChartDomain => {
    const start = bandStart(index)
    return [start, start + sign * bandwidth]
  }

  const toRange = (value: number): number => bandStart(value) + sign * bandwidth * 0.5
  const toDomain = (position: number): number => {
    if (step <= 0) return activeDomain[0]
    const raw = ((position - base.range[0]) * sign) / step - pOuter - (1 - pInner) * 0.5
    return activeDomain[0] + raw
  }

  const ticks = (targetCount = 8): readonly number[] => {
    const lo = Math.max(0, Math.floor(Math.min(activeDomain[0], activeDomain[1])))
    const hi = Math.min(categories.length - 1, Math.ceil(Math.max(activeDomain[0], activeDomain[1])) - 1)
    if (hi < lo) return []
    const count = hi - lo + 1
    const stride = Math.max(1, Math.ceil(count / Math.max(2, Math.round(targetCount))))
    const out: number[] = []
    for (let i = lo; i <= hi; i += stride) out.push(i)
    return out
  }

  return Object.freeze({
    kind: "band",
    domain: base.domain,
    range: base.range,
    bandwidth,
    step,
    categories,
    categoryRange,
    toRange,
    toDomain,
    spanToRange: (delta: number) => delta * sign * step,
    spanToDomain: (delta: number) => (step <= 0 ? 0 : (delta * sign) / step),
    panBy: (pixelDelta: number, bounds?: ChartDomain) => {
      if (step <= 0) return base.domain
      return panInterval(base.domain, -(pixelDelta * sign) / step, bounds ?? [0, n])
    },
    zoomAt: (factor: number, anchorPosition: number, options?: ScaleZoomOptions) => {
      if (step <= 0) return base.domain
      return zoomInterval(base.domain, factor, toDomain(anchorPosition), {
        bounds: options?.bounds ?? [0, n],
        minSpan: options?.minSpan ?? 1,
        maxSpan: options?.maxSpan ?? n,
      })
    },
    ticks,
    formatTick: (value: number) => {
      const idx = Math.round(value)
      return categories[idx] ?? String(idx)
    },
  })
}

/** Factory dispatching to the requested `ChartScaleKind`. */
export function createChartScale(
  domain: ChartDomain,
  range: ChartDomain,
  options?: ChartScaleOptions,
): ChartScale {
  const kind = options?.kind ?? "linear"
  switch (kind) {
    case "log":
      return createChartLogScale(domain, range, options?.base)
    case "time":
      return createChartTimeScale(domain, range)
    case "band":
      return createChartBandScale(
        options?.categories ?? [],
        range,
        options?.paddingInner,
        options?.paddingOuter,
        domain,
      )
    default:
      return createChartLinearScale(domain, range)
  }
}

/** Estimate the horizontal width needed for Y-axis tick labels so multi-subplot gutters align cleanly. */
export function estimateAxisGutterWidth(
  ticks: readonly number[],
  format: (value: number) => string,
  minWidth = 40,
  charWidth = 6.8,
  chromePadding = 16,
): number {
  let longest = 0
  for (let i = 0; i < ticks.length; i++) {
    const len = format(ticks[i]!).length
    if (len > longest) longest = len
  }
  return Math.max(minWidth, Math.ceil(longest * charWidth + chromePadding))
}

const logColumnCache = new WeakMap<ChartColumn, Map<number, Float64Array>>()

function mapColumnToLog(col: ChartColumn, safeBase: number): Float64Array {
  let byBase = logColumnCache.get(col)
  if (!byBase) {
    byBase = new Map()
    logColumnCache.set(col, byBase)
  }
  let cached = byBase.get(safeBase)
  if (cached && cached.length === col.length) return cached
  const logBase = Math.log(safeBase)
  const out = new Float64Array(col.length)
  for (let i = 0; i < col.length; i++) {
    const v = col[i]!
    out[i] = Number.isFinite(v) && v > 0 ? Math.log(v) / logBase : Number.NaN
  }
  byBase.set(safeBase, out)
  return out
}

export interface ProjectedChartInputs {
  readonly x: ChartColumn
  readonly series: readonly ChartSeries[]
  readonly xDomain: ChartDomain | undefined
  readonly yDomain: ChartDomain | undefined
}

/**
 * Project columnar chart inputs into exact linear plot space matching `createChartScale`:
 * - `linear` / `time`: zero-copy identity pass-through.
 * - `band` (X): affine domain adjustment `[bandScale.toDomain(0), bandScale.toDomain(1)]`
 *   so vertices align identically to category band centers without copying columns.
 * - `log` (X or Y): cached `log_base(v)` column transform (`v <= 0` → `NaN` gap) with matching log domain.
 */
export function projectChartInputsForScale(
  x: ChartColumn,
  series: readonly ChartSeries[],
  xDomain: ChartDomain | undefined,
  yDomain: ChartDomain | undefined,
  xScale?: ChartScaleOptions,
  yScale?: ChartScaleOptions,
): ProjectedChartInputs {
  const xKind = xScale?.kind ?? "linear"
  const yKind = yScale?.kind ?? "linear"
  if (xKind !== "band" && xKind !== "log" && yKind !== "log") {
    return { x, series, xDomain, yDomain }
  }

  let nextX: ChartColumn = x
  let nextXDomain = xDomain
  if (xKind === "band") {
    const categories = xScale?.categories ?? []
    const rawDomain: ChartDomain = xDomain ?? (categories.length > 0 ? [0, categories.length] : resolveXDomain(x))
    const band = createChartBandScale(
      categories,
      [0, 1],
      xScale?.paddingInner,
      xScale?.paddingOuter,
      rawDomain,
    )
    nextXDomain = [band.toDomain(0), band.toDomain(1)]
  } else if (xKind === "log") {
    const base = Number.isFinite(xScale?.base) && (xScale?.base ?? 10) > 1 ? (xScale?.base ?? 10) : 10
    const logBase = Math.log(base)
    nextX = mapColumnToLog(x, base)
    const rawX = xDomain ?? resolveXDomain(x)
    nextXDomain = [Math.log(safePositive(rawX[0])) / logBase, Math.log(safePositive(rawX[1])) / logBase]
  }

  let nextSeries = series
  let nextYDomain = yDomain
  if (yKind === "log") {
    const base = Number.isFinite(yScale?.base) && (yScale?.base ?? 10) > 1 ? (yScale?.base ?? 10) : 10
    const logBase = Math.log(base)
    const rawX = xDomain ?? resolveXDomain(x)
    const rawSlice = visibleSlice(x, rawX[0], rawX[1])
    const rawY = yDomain ?? resolveYDomain(series, rawSlice)
    nextYDomain = [Math.log(safePositive(rawY[0])) / logBase, Math.log(safePositive(rawY[1])) / logBase]
    nextSeries = series.map(item => {
      if (item.kind === "band") {
        return {
          ...item,
          yMin: mapColumnToLog(item.yMin, base),
          yMax: mapColumnToLog(item.yMax, base),
        }
      }
      return {
        ...item,
        y: mapColumnToLog(item.y, base),
        baseline: item.baseline !== undefined ? Math.log(safePositive(item.baseline)) / logBase : undefined,
      }
    })
  }

  return {
    x: nextX,
    series: nextSeries,
    xDomain: nextXDomain,
    yDomain: nextYDomain,
  }
}
