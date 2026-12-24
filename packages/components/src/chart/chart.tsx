import {
  Canvas, CanvasLayer, Show, ThemeContext, createGeometry, createLinearScale, createOverlayAnchor,
  createRenderEffect, createSignal, mergeProps, onCleanup, splitProps, useContext, useCustomPassHost, withAlpha,
  type CanvasContext, type CanvasDraw, type CanvasProps, type Child, type ClassList, type ClassValue,
  type CustomPassHandle, type EdgeInsets, type Size, type StyleVars, type ViewInteraction,
} from "@sunglint/ui"
import { cva, resolveClassProps } from "@sunglint/tailwind"
import {
  prepareChartWindow, reduceSeriesMinMax, resolveReductionOptions, resolveYDomain, shouldReduceViewport, type ChartWindow,
  type ChartColumn, type ChartDomain, type ChartReductionMode, type ChartReductionOptions, type ChartSeries,
} from "./data"
import { ChartGpuEngine } from "./gpu"
import {
  attachChartPlot, buildChartPlot, buildChartPlotFromSize, defaultChartInset, resolveChartInset,
  type ChartPlot, type ChartPlotHandle,
} from "./plot"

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
  if (slice.count < 2) return
  const [yMin] = resolvedYDomain
  const xScale = createLinearScale(window.domain, [0, width])
  const yScale = createLinearScale(resolvedYDomain, [height, 0])
  const toX = xScale.toRange
  const toY = yScale.toRange
  const { mode, maxBins } = resolveReductionOptions(reduction)
  const reduce = shouldReduceViewport(slice.count, mode, maxBins)

  for (let s = 0; s < series.length; s++) {
    const item = series[s]!
    if (reduce) {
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
      const end = Math.min(slice.end, x.length, item.y.length)
      const baseline = item.baseline !== undefined && Number.isFinite(item.baseline) ? item.baseline : yMin
      const basePx = toY(baseline)
      if (item.fill !== undefined) {
        const fill = withAlpha(ctx.resolveColor(item.fill), item.fillOpacity ?? 0.22)
        let i = slice.start
        while (i < end) {
          while (i < end && !Number.isFinite(item.y[i]!)) i++
          const runStart = i
          while (i < end && Number.isFinite(item.y[i]!)) i++
          if (i - runStart >= 2) {
            ctx.beginPath()
            ctx.moveTo(toX(x[runStart]!), basePx)
            for (let k = runStart; k < i; k++) ctx.lineTo(toX(x[k]!), toY(item.y[k]!))
            ctx.lineTo(toX(x[i - 1]!), basePx)
            ctx.closePath()
            ctx.fill(fill)
          }
        }
      }
      const stroke = withAlpha(ctx.resolveColor(item.color), item.opacity ?? 1)
      const lw = item.width ?? 1.5
      let i = slice.start
      while (i < end) {
        while (i < end && !Number.isFinite(item.y[i]!)) i++
        const runStart = i
        while (i < end && Number.isFinite(item.y[i]!)) i++
        const runLen = i - runStart
        if (runLen >= 2) {
          const pts = new Float32Array(runLen * 2)
          for (let k = 0; k < runLen; k++) {
            pts[k * 2] = toX(x[runStart + k]!)
            pts[k * 2 + 1] = toY(item.y[runStart + k]!)
          }
          ctx.drawPolyline(pts, stroke, lw, { cap: "round" })
        }
      }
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
    "x", "series", "xDomain", "yDomain", "inset", "reduction", "plotRef", "anchorRef",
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
    if (
      cachedDomains &&
      cachedDomains.x === x &&
      cachedDomains.series === series &&
      cachedDomains.xDomain === xDomain &&
      cachedDomains.yDomain === yDomain
    ) {
      return cachedDomains
    }
    const window = prepareChartWindow(x, xDomain, cachedDomains?.window)
    const resolvedYDomain = resolveYDomain(series, window.slice, yDomain)
    return cachedDomains = { x, series, xDomain, yDomain, window, resolvedYDomain }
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
    const { handles, handlesChanged } = engine.sync({
      x: props.x,
      series: props.series,
      xDomain: props.xDomain,
      yDomain: props.yDomain,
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
      return
    }
    const { x, series } = props
    if (size.width <= 0 || size.height <= 0 || x.length < 2 || series.length === 0) return
    const { window, resolvedYDomain } = readChartDomains()
    drawCpuFallback(ctx, size, x, series, window, resolvedYDomain, props.reduction)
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
