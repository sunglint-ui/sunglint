import {
  Canvas, CanvasLayer, Show, ThemeContext, createGeometry, createLinearScale, createOverlayAnchor,
  createRenderEffect, createSignal, mergeProps, onCleanup, splitProps, useContext, useCustomPassHost, withAlpha,
  type CanvasContext, type CanvasDraw, type CanvasProps, type Child, type ClassList, type ClassValue,
  type CustomPassHandle, type EdgeInsets, type Size, type StyleVars, type ViewInteraction,
} from "@sunglint/ui"
import { cva, resolveClassProps } from "@sunglint/tailwind"
import {
  prepareChartWindow, reduceSeriesMinMax, resolveReductionOptions, resolveYDomain, shouldReduceViewport, type ChartWindow,
  type ChartColumn, type ChartDomain, type ChartLineCurve, type ChartLineSeries, type ChartReductionMode,
  type ChartReductionOptions, type ChartSeries,
} from "./data"
import { ChartGpuEngine } from "./gpu"
import {
  attachChartPlot, buildChartPlot, buildChartPlotFromSize, defaultChartInset, resolveChartInset,
  type ChartPlot, type ChartPlotHandle,
} from "./plot"
import { projectChartInputsForScale, type ChartScaleOptions } from "./scale"

/** Drawing callback for `<Chart>` background and overlay layers, receiving the shared `ChartPlot` projection. */
export type ChartLayerDraw = (
  ctx: CanvasContext,
  size: Readonly<Size>,
  interaction: ViewInteraction,
  plot: ChartPlot,
) => void

/** Reusable `<Chart>` container variants compiled at build time via `cva`. */
export const chartVariants = cva("")

export interface ChartProps extends Omit<CanvasProps, "draw" | "shader" | "customPass" | "children"> {
  /** Compile-time Tailwind classes applied to the outer `<Chart>` canvas surface. */
  readonly class?: ClassValue
  /** SolidJS-style conditional Tailwind class map. */
  readonly classList?: ClassList
  /** Runtime custom CSS variables (`--*`) forwarded to the `<Canvas>` host. */
  readonly vars?: StyleVars
  /** Shared monotonic X coordinate column across all series. */
  readonly x: ChartColumn
  /** Per-series columnar definitions rendered in array order (back to front). */
  readonly series: readonly ChartSeries[]
  /** Visible X domain `[min, max]` in the same units as `x`. Defaults to the full extent of `x`. */
  readonly xDomain?: ChartDomain
  /** Visible Y domain `[min, max]`. Defaults to the finite visible extent across all series. */
  readonly yDomain?: ChartDomain
  /** Optional X-axis scale configuration (`linear`, `time`, `log`, `band`). Defaults to linear. */
  readonly xScale?: ChartScaleOptions
  /** Optional Y-axis scale configuration (`linear`, `log`). Defaults to linear. */
  readonly yScale?: ChartScaleOptions
  /** Plot area inset inside the `<Canvas>` (default `{ top: 12, right: 12, bottom: 24, left: 48 }`). */
  readonly inset?: number | EdgeInsets
  /** Viewport reduction strategy (default `"auto"`). */
  readonly reduction?: ChartReductionMode | ChartReductionOptions
  /** Optional reactive plot handle created with `createChartPlot()` for sharing bounds and scales with axes and pointer handlers. */
  readonly plotRef?: ChartPlotHandle
  /** Optional background canvas layer drawn behind the series (e.g. grid lines, axis ticks). */
  readonly drawBackground?: ChartLayerDraw
  /** Optional foreground canvas layer drawn above the series (e.g. crosshair, hover markers). */
  readonly drawOverlay?: ChartLayerDraw
  /** Optional declarative UI overlays inside the `<Canvas>` (e.g. legends, tooltips). */
  readonly children?: Child
}

/** True when a series uses styled vector features (dash, step/smooth curve, or point dots) outside the WGSL line shader. */
function needsVectorLineOverlay(item: ChartSeries): boolean {
  if (item.kind !== "line") return false
  return Boolean(
    (item.curve && item.curve !== "linear") ||
    (item.dash && item.dash.length > 0) ||
    item.showPoints,
  )
}

/** Trace a contiguous run of points along `linear`, `stepAfter`, `stepBefore`, or monotone cubic `smooth` spline. */
function traceLineRun(
  ctx: CanvasContext,
  xs: Float64Array,
  ys: Float64Array,
  count: number,
  curve: ChartLineCurve,
  moveToFirst: boolean,
): void {
  if (count <= 0) return
  if (moveToFirst) ctx.moveTo(xs[0]!, ys[0]!)
  else ctx.lineTo(xs[0]!, ys[0]!)
  if (count === 1) return

  if (curve === "stepAfter") {
    for (let k = 0; k < count - 1; k++) {
      ctx.lineTo(xs[k + 1]!, ys[k]!)
      ctx.lineTo(xs[k + 1]!, ys[k + 1]!)
    }
    return
  }
  if (curve === "stepBefore") {
    for (let k = 0; k < count - 1; k++) {
      ctx.lineTo(xs[k]!, ys[k + 1]!)
      ctx.lineTo(xs[k + 1]!, ys[k + 1]!)
    }
    return
  }
  if (curve === "smooth" && count >= 3) {
    // Fritsch-Carlson monotone cubic Hermite spline (C¹ continuous, zero overshoot).
    const secant = new Float64Array(count - 1)
    for (let k = 0; k < count - 1; k++) {
      const dx = xs[k + 1]! - xs[k]!
      secant[k] = Math.abs(dx) > 1e-6 ? (ys[k + 1]! - ys[k]!) / dx : 0
    }
    const tangent = new Float64Array(count)
    tangent[0] = secant[0]!
    tangent[count - 1] = secant[count - 2]!
    for (let k = 1; k < count - 1; k++) {
      const dPrev = secant[k - 1]!
      const dNext = secant[k]!
      if (dPrev * dNext <= 0) {
        tangent[k] = 0
      } else {
        const harmonic = (2 * dPrev * dNext) / (dPrev + dNext)
        const limit = 3 * Math.min(Math.abs(dPrev), Math.abs(dNext))
        tangent[k] = Math.max(-limit, Math.min(limit, harmonic))
      }
    }
    for (let k = 0; k < count - 1; k++) {
      const x0 = xs[k]!
      const y0 = ys[k]!
      const x1 = xs[k + 1]!
      const y1 = ys[k + 1]!
      const thirdDx = (x1 - x0) / 3
      ctx.bezierTo(
        x0 + thirdDx,
        y0 + tangent[k]! * thirdDx,
        x1 - thirdDx,
        y1 - tangent[k + 1]! * thirdDx,
        x1,
        y1,
      )
    }
    return
  }

  for (let k = 1; k < count; k++) {
    ctx.lineTo(xs[k]!, ys[k]!)
  }
}

function drawStyledLineSeries(
  ctx: CanvasContext,
  item: ChartLineSeries,
  x: ChartColumn,
  slice: { start: number; end: number },
  toX: (v: number) => number,
  toY: (v: number) => number,
  yMin: number,
  drawLineStroke: boolean,
): void {
  const end = Math.min(slice.end, x.length, item.y.length)
  const curve: ChartLineCurve = item.curve ?? "linear"
  const baseline = item.baseline !== undefined && Number.isFinite(item.baseline) ? item.baseline : yMin
  const basePx = toY(baseline)
  const stroke = withAlpha(ctx.resolveColor(item.color), item.opacity ?? 1)
  const lw = item.width ?? 1.5
  const hasDash = Boolean(item.dash && item.dash.length > 0)

  let i = slice.start
  while (i < end) {
    while (i < end && !Number.isFinite(item.y[i]!)) i++
    const runStart = i
    while (i < end && Number.isFinite(item.y[i]!)) i++
    const runLen = i - runStart
    if (runLen <= 0) continue

    const px = new Float64Array(runLen)
    const py = new Float64Array(runLen)
    for (let k = 0; k < runLen; k++) {
      px[k] = toX(x[runStart + k]!)
      py[k] = toY(item.y[runStart + k]!)
    }

    if (drawLineStroke && runLen >= 2) {
      if (item.fill !== undefined) {
        const fill = withAlpha(ctx.resolveColor(item.fill), item.fillOpacity ?? 0.22)
        ctx.beginPath()
        ctx.moveTo(px[0]!, basePx)
        traceLineRun(ctx, px, py, runLen, curve, false)
        ctx.lineTo(px[runLen - 1]!, basePx)
        ctx.closePath()
        ctx.fill(fill)
      }

      if (curve === "linear" && !hasDash) {
        const pts = new Float32Array(runLen * 2)
        for (let k = 0; k < runLen; k++) {
          pts[k * 2] = px[k]!
          pts[k * 2 + 1] = py[k]!
        }
        ctx.drawPolyline(pts, stroke, lw, { cap: "round" })
      } else {
        ctx.beginPath()
        traceLineRun(ctx, px, py, runLen, curve, true)
        ctx.stroke(stroke, {
          width: lw,
          cap: "round",
          join: "round",
          dash: hasDash ? item.dash : undefined,
        })
      }
    }

    if (item.showPoints && runLen <= 512) {
      const r = Math.max(1.5, item.pointRadius ?? 3)
      const surface = ctx.resolveColor("surface")
      for (let k = 0; k < runLen; k++) {
        ctx.fillCircle(px[k]!, py[k]!, r + 1.25, surface)
        ctx.fillCircle(px[k]!, py[k]!, r, stroke)
      }
    }
  }
}

function drawCpuFallback(
  ctx: CanvasContext,
  size: Readonly<Size>,
  x: ChartColumn,
  series: readonly ChartSeries[],
  window: ChartWindow,
  resolvedYDomain: ChartDomain,
  reduction: ChartReductionMode | ChartReductionOptions | undefined,
): void {
  const { width, height } = size
  const { domain: [xMin, xMax], slice } = window
  if (slice.count < 1) return
  const [yMin] = resolvedYDomain
  const xScale = createLinearScale(window.domain, [0, width])
  const yScale = createLinearScale(resolvedYDomain, [height, 0])
  const toX = xScale.toRange
  const toY = yScale.toRange
  const { mode, maxBins } = resolveReductionOptions(reduction)
  const reduce = shouldReduceViewport(slice.count, mode, maxBins)

  for (let s = 0; s < series.length; s++) {
    const item = series[s]!
    if (reduce && !needsVectorLineOverlay(item)) {
      const bins = Math.min(maxBins, Math.max(1, Math.ceil(width)))
      const reduced = reduceSeriesMinMax(x, item, slice, xMin, xMax, bins)
      const binW = width / reduced.binCount
      if (item.kind === "band") {
        const fill = withAlpha(ctx.resolveColor(item.color), item.opacity ?? 1)
        for (let b = 0; b < reduced.binCount; b++) {
          const yLo = reduced.data[b * 4]!
          const yHi = reduced.data[b * 4 + 1]!
          if (!Number.isFinite(yLo) || !Number.isFinite(yHi)) continue
          const top = toY(yHi)
          const bot = toY(yLo)
          ctx.fillRect(b * binW, top, Math.max(1, binW), Math.max(1, bot - top), fill)
        }
      } else {
        const baseline = item.baseline !== undefined && Number.isFinite(item.baseline) ? item.baseline : yMin
        if (item.fill !== undefined) {
          const fill = withAlpha(ctx.resolveColor(item.fill), item.fillOpacity ?? 0.22)
          for (let b = 0; b < reduced.binCount; b++) {
            const yLo = reduced.data[b * 4]!
            const yHi = reduced.data[b * 4 + 1]!
            if (!Number.isFinite(yLo) || !Number.isFinite(yHi)) continue
            const top = toY(Math.max(yHi, baseline))
            const bot = toY(Math.min(yLo, baseline))
            ctx.fillRect(b * binW, top, Math.max(1, binW), Math.max(1, bot - top), fill)
          }
        }
        const stroke = withAlpha(ctx.resolveColor(item.color), item.opacity ?? 1)
        const lw = item.width ?? 1.5
        for (let b = 0; b < reduced.binCount; b++) {
          const yLo = reduced.data[b * 4]!
          const yHi = reduced.data[b * 4 + 1]!
          const yLast = reduced.data[b * 4 + 3]!
          if (!Number.isFinite(yLo) || !Number.isFinite(yHi)) continue
          const px = (b + 0.5) * binW
          ctx.drawLine(px, toY(yLo), px, toY(yHi), stroke, lw, "round")
          if (b + 1 < reduced.binCount) {
            const nextFirst = reduced.data[(b + 1) * 4 + 2]!
            if (Number.isFinite(yLast) && Number.isFinite(nextFirst)) {
              ctx.drawLine(px, toY(yLast), (b + 1.5) * binW, toY(nextFirst), stroke, lw, "round")
            }
          }
        }
      }
      continue
    }

    if (item.kind === "band") {
      const end = Math.min(slice.end, x.length, item.yMin.length, item.yMax.length)
      const fill = withAlpha(ctx.resolveColor(item.color), item.opacity ?? 1)
      let i = slice.start
      while (i < end) {
        while (i < end && (!Number.isFinite(item.yMin[i]!) || !Number.isFinite(item.yMax[i]!))) i++
        const runStart = i
        while (i < end && Number.isFinite(item.yMin[i]!) && Number.isFinite(item.yMax[i]!)) i++
        if (i - runStart >= 2) {
          ctx.beginPath()
          ctx.moveTo(toX(x[runStart]!), toY(item.yMax[runStart]!))
          for (let k = runStart + 1; k < i; k++) ctx.lineTo(toX(x[k]!), toY(item.yMax[k]!))
          for (let k = i - 1; k >= runStart; k--) ctx.lineTo(toX(x[k]!), toY(item.yMin[k]!))
          ctx.closePath()
          ctx.fill(fill)
        }
      }
    } else {
      drawStyledLineSeries(ctx, item, x, slice, toX, toY, yMin, true)
    }
  }
}

/**
 * High-performance columnar chart component powered by portable GPU `CustomPass` storage buffers
 * (shared X column, per-series columnar Y buffers, optional GPU M4 viewport reduction, and instanced
 * anti-aliased lines and bands). Falls back automatically to 2D `CanvasLayer` drawing in headless scenes.
 */
export function Chart(props: ChartProps): Child {
  const [chartLocal, canvasRest] = splitProps(props, [
    "x", "series", "xDomain", "yDomain", "xScale", "yScale", "inset", "reduction", "plotRef", "anchorRef",
    "drawBackground", "drawOverlay", "children", "class", "classList",
  ])
  const resolvedClass = (): ClassValue => chartVariants({ class: chartLocal.class })
  const hostOverrides = () => resolveClassProps(resolvedClass(), "box")
  const canvasProps = mergeProps(hostOverrides, canvasRest)
  const hostSignal = useCustomPassHost()
  const themeSignal = useContext(ThemeContext)
  const [gpuHandles, setGpuHandles] = createSignal<readonly CustomPassHandle[] | undefined>(undefined)

  let cachedDomains: {
    x: ChartColumn
    series: readonly ChartSeries[]
    xDomain: ChartDomain | undefined
    yDomain: ChartDomain | undefined
    xScale: ChartScaleOptions | undefined
    yScale: ChartScaleOptions | undefined
    projectedX: ChartColumn
    projectedSeries: readonly ChartSeries[]
    projectedXDomain: ChartDomain | undefined
    projectedYDomain: ChartDomain | undefined
    window: ChartWindow
    resolvedYDomain: ChartDomain
  } | undefined
  let engine: ChartGpuEngine | undefined
  let activeHost = hostSignal.get()
  let publishedHandles = false

  const fallbackAnchor = createOverlayAnchor()
  const canvasAnchor = () => props.anchorRef ?? (props.plotRef ? fallbackAnchor : undefined)
  const geometry = createGeometry(() => (props.plotRef ? canvasAnchor() : undefined))

  function readChartDomains() {
    const x = props.x
    const series = props.series
    const xDomain = props.xDomain
    const yDomain = props.yDomain
    const xScale = props.xScale
    const yScale = props.yScale
    if (
      cachedDomains &&
      cachedDomains.x === x &&
      cachedDomains.series === series &&
      cachedDomains.xDomain === xDomain &&
      cachedDomains.yDomain === yDomain &&
      cachedDomains.xScale === xScale &&
      cachedDomains.yScale === yScale
    ) {
      return cachedDomains
    }
    const projected = projectChartInputsForScale(x, series, xDomain, yDomain, xScale, yScale)
    const window = prepareChartWindow(projected.x, projected.xDomain, cachedDomains?.window)
    const resolvedYDomain = resolveYDomain(projected.series, window.slice, projected.yDomain)
    return cachedDomains = {
      x,
      series,
      xDomain,
      yDomain,
      xScale,
      yScale,
      projectedX: projected.x,
      projectedSeries: projected.series,
      projectedXDomain: projected.xDomain,
      projectedYDomain: projected.yDomain,
      window,
      resolvedYDomain,
    }
  }

  const plotInset = () => props.inset ?? defaultChartInset
  const resolvedInset = () => resolveChartInset(plotInset())

  createRenderEffect(() => {
    const handle = props.plotRef
    if (!handle) return
    const binding = handle[attachChartPlot]()
    onCleanup(() => binding.detach())
    createRenderEffect(() => {
      const size = geometry()?.size
      if (!size || size.width <= 0 || size.height <= 0) {
        binding.publish(undefined)
        return
      }
      const { x, window, resolvedYDomain } = readChartDomains()
      binding.publish(buildChartPlot(size, resolvedInset(), x, window, resolvedYDomain))
    })
  })

  const releaseEngine = () => {
    engine?.dispose()
    engine = undefined
    activeHost = undefined
    publishedHandles = false
  }
  onCleanup(releaseEngine)

  createRenderEffect(() => {
    const host = hostSignal.get()
    if (!host) {
      if (engine || publishedHandles) {
        releaseEngine()
        setGpuHandles(undefined)
      }
      return
    }
    if (!engine || activeHost !== host) {
      releaseEngine()
      activeHost = host
      engine = new ChartGpuEngine(host)
    }
    const d = readChartDomains()
    const gpuSeries = d.projectedSeries.filter(s => !needsVectorLineOverlay(s) || (s.kind === "line" && (!s.curve || s.curve === "linear") && !(s.dash && s.dash.length > 0)))
    const { handles, handlesChanged } = engine.sync({
      x: d.projectedX,
      series: gpuSeries,
      xDomain: d.projectedXDomain,
      yDomain: d.projectedYDomain,
      reduction: props.reduction,
      theme: themeSignal.get(),
    })
    if (handlesChanged || !publishedHandles) {
      publishedHandles = true
      setGpuHandles([...handles])
    }
  })

  const drawPlot: CanvasDraw = (ctx, size) => {
    const handles = gpuHandles()
    if (handles) {
      for (let i = 0; i < handles.length; i++) {
        ctx.drawCustom?.(0, 0, size.width, size.height, handles[i]!)
      }
      // Paint vector-styled overlays (dashed/step/smooth lines and point markers) on top of GPU passes.
      const styled = props.series.some(needsVectorLineOverlay)
      if (styled && size.width > 0 && size.height > 0 && props.x.length >= 1) {
        const { projectedX, projectedSeries, window, resolvedYDomain } = readChartDomains()
        const xScale = createLinearScale(window.domain, [0, size.width])
        const yScale = createLinearScale(resolvedYDomain, [size.height, 0])
        for (let i = 0; i < projectedSeries.length; i++) {
          const item = projectedSeries[i]!
          if (item.kind !== "line" || !needsVectorLineOverlay(item)) continue
          const gpuDrewStroke = (!item.curve || item.curve === "linear") && !(item.dash && item.dash.length > 0)
          drawStyledLineSeries(ctx, item, projectedX, window.slice, xScale.toRange, yScale.toRange, resolvedYDomain[0], !gpuDrewStroke)
        }
      }
      return
    }
    if (size.width <= 0 || size.height <= 0 || props.x.length < 1 || props.series.length === 0) return
    const { projectedX, projectedSeries, window, resolvedYDomain } = readChartDomains()
    drawCpuFallback(ctx, size, projectedX, projectedSeries, window, resolvedYDomain, props.reduction)
  }

  return (
    <Canvas {...canvasProps} anchorRef={canvasAnchor()}>
      <Show when={Boolean(props.drawBackground)}>
        <CanvasLayer inset={plotInset()} draw={(ctx, size, interaction) => {
          const draw = props.drawBackground
          if (!draw) return
          const { x, window, resolvedYDomain } = readChartDomains()
          draw(ctx, size, interaction, buildChartPlotFromSize(size, resolvedInset(), x, window, resolvedYDomain))
        }} />
      </Show>
      <CanvasLayer inset={plotInset()} clip draw={drawPlot} />
      <Show when={Boolean(props.drawOverlay)}>
        <CanvasLayer inset={plotInset()} clip draw={(ctx, size, interaction) => {
          const draw = props.drawOverlay
          if (!draw) return
          const { x, window, resolvedYDomain } = readChartDomains()
          draw(ctx, size, interaction, buildChartPlotFromSize(size, resolvedInset(), x, window, resolvedYDomain))
        }} />
      </Show>
      {props.children}
    </Canvas>
  )
}
