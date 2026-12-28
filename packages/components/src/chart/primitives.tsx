/** @jsxImportSource @sunglint/ui */
import {
  Col, For, Layout, Rect, Row, Show, Text,
  clampInterval, createEffect, createMemo, createSignal, onCleanup, rawColor, withAlpha,
  type AccessibilityProps, type Child, type ClassList, type ClassValue, type ContainerProps,
  type HoverInputEvent, type KeyInputEvent, type PaintColor, type Point, type PointerInputEvent,
  type ScaleZoomOptions, type Size, type ViewId, type WheelInputEvent,
} from "@sunglint/ui"
import { cva } from "@sunglint/tailwind"
import { pointerSessionInteract } from "../interact-hooks"
import { Chart } from "./chart"
import {
  ChartRootContext, ChartSubplotContext, useChartRoot, useChartSubplot, useOptionalChartSubplot,
  type ChartHoverState, type ChartPlotClickEvent, type ChartPointSample, type ChartRootContextValue,
  type ChartSeriesMeta, type ChartSeriesSampler, type ChartSubplotContextValue, type ChartSubplotSnapshot,
  type ChartYAxisSide,
} from "./context"
import {
  lowerBound, prepareChartWindow, resolveXDomain, resolveYDomain,
  type ChartColumn, type ChartDomain, type ChartReductionMode, type ChartReductionOptions, type ChartSeries,
} from "./data"
import {
  createChartDataLayout, createChartStackLayout, createSubplotFrameLayout,
  type ChartDataRegion, type ChartPointAnchor, type ChartStackLayoutResult, type SubplotFrameLayoutResult,
} from "./layout"
import {
  createChartScale, estimateAxisGutterWidth,
  type ChartScale, type ChartScaleOptions,
} from "./scale"

let nextChartId = 1

function nearestIndexIn(x: ChartColumn | undefined, dataX: number): number {
  if (!x || x.length === 0 || !Number.isFinite(dataX)) return -1
  const n = x.length
  const i = lowerBound(x, dataX)
  if (i <= 0) return 0
  if (i >= n) return n - 1
  return Math.abs(x[i]! - dataX) < Math.abs(dataX - x[i - 1]!) ? i : i - 1
}

function sameDomain(a: ChartDomain | undefined, b: ChartDomain | undefined): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return a[0] === b[0] && a[1] === b[1]
}

export const chartRootVariants = cva("")

/** Reusable `<ChartSubplot>` header strip & title variants compiled via `cva`. */
export const chartSubplotHeaderVariants = cva("h-[22px] items-center text-[11px] font-semibold text-muted-text")

/** Reusable `<ChartSubplot>` plot frame variants compiled via `cva`. */
export const chartSubplotPlotVariants = cva("", {
  variants: {
    framed: {
      true: "bg-panel border border-border rounded-md",
      false: "",
    },
  },
  defaultVariants: {
    framed: true,
  },
})

/** Reusable `<ChartReferenceArea>` region variants compiled via `cva`. */
export const chartReferenceAreaVariants = cva("p-1 rounded-[4px] bg-sky-500/12 border border-sky-500/45", {
  variants: {
    interactive: {
      true: "cursor-pointer hover:bg-sky-500/20",
      false: "cursor-default",
    },
  },
  defaultVariants: {
    interactive: false,
  },
})

/** Reusable `<ChartReferenceArea>` label pill variants (dual-channel box + text) compiled via `cva`. */
export const chartReferenceLabelVariants = cva("px-1.5 py-0.5 rounded-[4px] bg-surface/90 border border-border text-[10px] font-semibold text-text")

/** Reusable `<ChartBrush>` selection overlay variants compiled via `cva`. */
export const chartBrushVariants = cva("rounded-[4px] bg-sky-500/15 border border-sky-500/80")

/** Reusable `<ChartTooltip>` container variants compiled via `cva`. */
export const chartTooltipVariants = cva("px-2.5 py-2 gap-1 max-w-[260px] rounded-lg bg-panel border border-border shadow-md")

/** Reusable `<ChartTooltip>` header X readout typography variants compiled via `cva`. */
export const chartTooltipTitleVariants = cva("text-[11px] font-semibold font-mono text-text")

/** Reusable `<ChartTooltip>` series label typography variants compiled via `cva`. */
export const chartTooltipLabelVariants = cva("text-[10.5px] font-medium text-muted-text")

/** Reusable `<ChartTooltip>` series numeric value typography variants compiled via `cva`. */
export const chartTooltipValueVariants = cva("text-[10.5px] font-semibold font-mono tabular-nums text-text")

/** Reusable `<ChartLegend>` container variants compiled via `cva`. */
export const chartLegendVariants = cva("w-full items-center gap-1.5 py-0.5")

/** Reusable `<ChartLegend>` item pill variants (dual-channel box + text) compiled via `cva`. */
export const chartLegendItemVariants = cva(
  "px-2 py-[3px] gap-1.5 items-center cursor-pointer rounded-full bg-panel border border-border hover:border-muted-text text-[11px] font-medium text-text",
  {
    variants: {
      visible: {
        true: "opacity-100",
        false: "opacity-45",
      },
    },
    defaultVariants: {
      visible: true,
    },
  },
)

// ---------------------------------------------------------------------------
// ChartRoot — Multi-subplot container with synchronized X domain, hover & gutters
// ---------------------------------------------------------------------------

export interface ChartRootProps {
  id?: ViewId
  /** Shared monotonic X coordinate column across subplots (subplots may also supply their own `x`). */
  readonly x?: ChartColumn
  /** Controlled visible X domain `[min, max]`. */
  readonly xDomain?: ChartDomain
  /** Initial uncontrolled visible X domain `[min, max]`. */
  readonly defaultXDomain?: ChartDomain
  /** Outer pan/zoom clamping bounds for the shared X axis (defaults to full extent of `x`). */
  readonly xBounds?: ChartDomain
  /** Minimum allowed X domain span while zooming. */
  readonly minXSpan?: number
  /** Maximum allowed X domain span while zooming. */
  readonly maxXSpan?: number
  /** X-axis scale configuration (`linear`, `time`, `log`, `band`). */
  readonly xScale?: ChartScaleOptions
  /** Invoked when any subplot pan/zoom/brush updates the shared X domain. */
  readonly onXDomainChange?: (domain: ChartDomain) => void
  /** Controlled hover state across subplots. */
  readonly hover?: ChartHoverState
  /** Invoked when pointer hover changes in any subplot. */
  readonly onHoverChange?: (hover: ChartHoverState | undefined) => void
  /** Vertical gap between adjacent subplots in CSS px (default `8`). */
  readonly paneGap?: number
  /** Vertical gap between chrome (legend / shared axis) and subplots (default `4`). */
  readonly chromeGap?: number
  /** Minimum left Y-axis gutter width across subplots (default `0`, auto-expands to fit widest axis). */
  readonly minLeftGutter?: number
  /** Minimum right Y-axis gutter width across subplots (default `0`). */
  readonly minRightGutter?: number
  readonly width?: ContainerProps["width"]
  readonly height?: ContainerProps["height"]
  readonly grow?: ContainerProps["grow"]
  readonly padding?: ContainerProps["padding"]
  readonly style?: ContainerProps["style"]
  readonly accessibility?: ContainerProps["accessibility"]
  readonly onLayout?: (result: ChartStackLayoutResult) => void
  /** Compile-time Tailwind classes applied to `<ChartRoot>`. */
  readonly class?: ClassValue
  /** SolidJS-style conditional Tailwind class map. */
  readonly classList?: ClassList
  readonly children?: Child
}

export function ChartRoot(props: ChartRootProps): Child {
  const [internalXDomain, setInternalXDomain] = createSignal<ChartDomain | undefined>(props.defaultXDomain)
  const [internalHover, setInternalHover] = createSignal<ChartHoverState | undefined>(undefined)
  const [rootWidth, setRootWidth] = createSignal(0)
  const [hiddenSeries, setHiddenSeries] = createSignal<ReadonlySet<string>>(new Set())
  const [gutterRevision, setGutterRevision] = createSignal(0)
  const [seriesRevision, setSeriesRevision] = createSignal(0)
  const [subplotRevision, setSubplotRevision] = createSignal(0)

  const leftGutters = new Map<string, number>()
  const rightGutters = new Map<string, number>()
  const registeredSeries = new Map<string, readonly ChartSeriesMeta[]>()
  const registeredSubplots = new Map<string, () => ChartSubplotSnapshot>()

  const xBounds = (): ChartDomain | undefined => {
    if (props.xBounds) return props.xBounds
    const col = props.x
    if (col && col.length > 0) return resolveXDomain(col)
    if (props.xScale?.kind === "band" && props.xScale.categories) {
      return [0, Math.max(1, props.xScale.categories.length)]
    }
    return undefined
  }

  const xDomain = (): ChartDomain => {
    if (props.xDomain) return props.xDomain
    const own = internalXDomain()
    if (own) return own
    const bounds = xBounds()
    if (bounds) return bounds
    return [0, 1]
  }

  const setXDomain = (next: ChartDomain): void => {
    const current = xDomain()
    if (sameDomain(current, next)) return
    if (props.xDomain === undefined) setInternalXDomain(next)
    props.onXDomainChange?.(next)
  }

  const hover = (): ChartHoverState | undefined =>
    props.hover !== undefined ? props.hover : internalHover()

  const setHover = (next: ChartHoverState | undefined): void => {
    const prev = hover()
    if (
      prev === next ||
      (prev && next &&
        prev.dataX === next.dataX &&
        prev.activePaneId === next.activePaneId &&
        prev.paneDataY === next.paneDataY &&
        prev.sampleIndex === next.sampleIndex)
    ) {
      return
    }
    if (props.hover === undefined) setInternalHover(next)
    props.onHoverChange?.(next)
  }

  const xScaleOptions = (): ChartScaleOptions => props.xScale ?? { kind: "linear" }

  const xZoomOptions = (): ScaleZoomOptions => ({
    bounds: xBounds(),
    minSpan: props.minXSpan,
    maxSpan: props.maxXSpan,
  })

  const xScaleForWidth = (plotWidth: number): ChartScale =>
    createChartScale(xDomain(), [0, Math.max(0, plotWidth)], xScaleOptions())

  const gutterLeft = createMemo(() => {
    gutterRevision()
    let maxW = Math.max(0, props.minLeftGutter ?? 0)
    for (const w of leftGutters.values()) {
      if (w > maxW) maxW = w
    }
    return maxW
  })

  const gutterRight = createMemo(() => {
    gutterRevision()
    let maxW = Math.max(0, props.minRightGutter ?? 0)
    for (const w of rightGutters.values()) {
      if (w > maxW) maxW = w
    }
    return maxW
  })

  const setGutter = (key: string, side: "left" | "right", width: number): void => {
    const map = side === "left" ? leftGutters : rightGutters
    const normalized = Math.max(0, Math.ceil(width))
    if (map.get(key) === normalized) return
    map.set(key, normalized)
    setGutterRevision(v => v + 1)
  }

  const removeGutter = (key: string, side: "left" | "right"): void => {
    const map = side === "left" ? leftGutters : rightGutters
    if (map.delete(key)) setGutterRevision(v => v + 1)
  }

  const seriesList = createMemo<readonly ChartSeriesMeta[]>(() => {
    seriesRevision()
    const out: ChartSeriesMeta[] = []
    for (const items of registeredSeries.values()) {
      for (let i = 0; i < items.length; i++) out.push(items[i]!)
    }
    return out
  })

  const subplots = createMemo<readonly ChartSubplotSnapshot[]>(() => {
    subplotRevision()
    const out: ChartSubplotSnapshot[] = []
    for (const read of registeredSubplots.values()) out.push(read())
    return out
  })

  const contextValue: ChartRootContextValue = {
    x: () => props.x,
    xDomain,
    setXDomain,
    xBounds,
    xScaleOptions,
    xZoomOptions,
    xScaleForWidth,
    hover,
    setHover,
    gutterLeft,
    gutterRight,
    setGutter,
    removeGutter,
    rootWidth,
    setRootWidth,
    hiddenSeries,
    isSeriesVisible: id => !hiddenSeries().has(id),
    toggleSeries: id => {
      setHiddenSeries(prev => {
        const next = new Set(prev)
        if (next.has(id)) next.delete(id)
        else next.add(id)
        return next
      })
    },
    registerSeries(ownerKey, items) {
      registeredSeries.set(ownerKey, items)
      setSeriesRevision(v => v + 1)
      return () => {
        if (registeredSeries.delete(ownerKey)) setSeriesRevision(v => v + 1)
      }
    },
    seriesList,
    registerSubplot(id, read) {
      registeredSubplots.set(id, read)
      setSubplotRevision(v => v + 1)
      return () => {
        if (registeredSubplots.delete(id)) setSubplotRevision(v => v + 1)
      }
    },
    subplots,
  }

  const stackLayout = createChartStackLayout({
    paneGap: () => props.paneGap ?? 8,
    chromeGap: () => props.chromeGap ?? 4,
  })

  return (
    <ChartRootContext.Provider value={contextValue}>
      <Layout
        id={props.id}
        width={props.width ?? "100%"}
        height={props.height}
        grow={props.grow}
        padding={props.padding}
        class={chartRootVariants({ class: props.class })}
        style={props.style}
        accessibility={props.accessibility}
        layout={stackLayout}
        onLayout={result => {
          if (result.size.width !== rootWidth()) setRootWidth(result.size.width)
          props.onLayout?.(result)
        }}
      >
        {props.children}
      </Layout>
    </ChartRootContext.Provider>
  )
}

// ---------------------------------------------------------------------------
// ChartSubplot — Synchronized pane with aligned Y gutters, GPU series, & data layout
// ---------------------------------------------------------------------------

export interface ChartSubplotProps {
  /** Unique subplot identifier used for crosshair/tooltip/legend coordination. */
  readonly id?: string
  /** Optional compact pane header title (e.g. `"Latency (ms)"`, `"Volume"`). */
  readonly title?: string
  /** Optional subplot-specific X column (defaults to `<ChartRoot>`'s shared `x`). */
  readonly x?: ChartColumn
  /** Controlled Y domain `[min, max]`. When omitted, auto-scales to visible series in this subplot. */
  readonly yDomain?: ChartDomain
  /** Initial uncontrolled Y domain. */
  readonly defaultYDomain?: ChartDomain
  /** Y-axis scale configuration (`linear`, `log`, `band`). */
  readonly yScale?: ChartScaleOptions
  /** Controlled independent right Y-axis domain `[min, max]`. */
  readonly rightYDomain?: ChartDomain
  /** Initial uncontrolled independent right Y-axis domain. */
  readonly defaultRightYDomain?: ChartDomain
  /** Right Y-axis scale configuration (`linear`, `log`, `band`). */
  readonly rightYScale?: ChartScaleOptions
  /** Relative vertical flex weight among sibling subplots (default `1`). */
  readonly weight?: number
  /** Fixed subplot height in CSS px (overrides `weight`). */
  readonly height?: number
  /** Minimum subplot height in CSS px (default `72`). */
  readonly minHeight?: number
  /** Top plot inset inside the subplot (default `6`). */
  readonly plotTopInset?: number
  /** Bottom plot inset inside the subplot (default `6`). */
  readonly plotBottomInset?: number
  /** Enable drag-to-pan on the plot background (default `true`). */
  readonly pan?: boolean
  /** Enable wheel zoom & horizontal wheel pan on the plot background (default `true`). */
  readonly zoom?: boolean
  /** Reset X domain to `xBounds` on double-click (default `true`). */
  readonly doubleClickReset?: boolean
  /** Enable keyboard navigation (`ArrowLeft`/`ArrowRight`, `Home`/`End`, `+`/`-`, `0`, `Escape`). Defaults to `true`. */
  readonly keyboard?: boolean
  /** Enable plot background fill/border chrome (default `true`). */
  readonly framed?: boolean
  /** Optional accessibility description for the subplot plot area. */
  readonly accessibility?: ContainerProps["accessibility"]
  readonly onLayout?: (result: SubplotFrameLayoutResult) => void
  /** Compile-time Tailwind classes overriding the subplot plot frame. */
  readonly class?: ClassValue
  /** SolidJS-style conditional Tailwind class map. */
  readonly classList?: ClassList
  readonly children?: Child
}

export function ChartSubplot(props: ChartSubplotProps): Child {
  const root = useChartRoot()
  const paneId = props.id ?? `subplot-${nextChartId++}`

  const [plotSize, setPlotSize] = createSignal<Readonly<Size>>({ width: 0, height: 0 })
  const [autoYDomain, setAutoYDomain] = createSignal<ChartDomain>([0, 1])
  const [internalYDomain, setInternalYDomain] = createSignal<ChartDomain | undefined>(props.defaultYDomain)
  const [internalRightYDomain, setInternalRightYDomain] = createSignal<ChartDomain | undefined>(props.defaultRightYDomain)
  const [domainRevision, setDomainRevision] = createSignal(0)
  const [rightDomainRevision, setRightDomainRevision] = createSignal(0)
  const [samplerRevision, setSamplerRevision] = createSignal(0)
  const [seriesSource, setSeriesSource] = createSignal<{
    readonly x?: ChartColumn
    readonly series: readonly ChartSeries[]
  }>({ series: [] })

  const domainContributions = new Map<string, ChartDomain>()
  const rightDomainContributions = new Map<string, ChartDomain>()
  const samplers = new Map<string, ChartSeriesSampler>()
  const plotClickListeners = new Map<string, (event: ChartPlotClickEvent) => void>()

  let panDrag: { startX: number; scale: ChartScale } | undefined
  let downPos: { x: number; y: number } | undefined
  let lastDownPos: { x: number; y: number } | undefined
  let lastDownAt = 0
  let plotBounds = { x: 0, y: 0, width: 0, height: 0 }

  const combineDomains = (map: Map<string, ChartDomain>, fallback: ChartDomain): ChartDomain => {
    if (map.size === 0) return fallback
    let lo = Infinity
    let hi = -Infinity
    for (const d of map.values()) {
      const a = Math.min(d[0], d[1])
      const b = Math.max(d[0], d[1])
      if (Number.isFinite(a) && a < lo) lo = a
      if (Number.isFinite(b) && b > hi) hi = b
    }
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) return fallback
    return hi > lo ? [lo, hi] : [lo - 1, hi + 1]
  }

  const combinedAutoYDomain = createMemo<ChartDomain>(() => {
    domainRevision()
    return combineDomains(domainContributions, autoYDomain())
  })

  const combinedAutoRightYDomain = createMemo<ChartDomain>(() => {
    rightDomainRevision()
    return combineDomains(rightDomainContributions, [0, 1])
  })

  const xCol = () => props.x ?? root.x()
  const yDomain = (): ChartDomain => props.yDomain ?? internalYDomain() ?? combinedAutoYDomain()
  const yScaleOptions = (): ChartScaleOptions => props.yScale ?? { kind: "linear" }

  const hasRightYAxis = (): boolean => {
    rightDomainRevision()
    return (
      props.rightYDomain !== undefined ||
      internalRightYDomain() !== undefined ||
      props.rightYScale !== undefined ||
      rightDomainContributions.size > 0
    )
  }
  const rightYDomain = (): ChartDomain =>
    hasRightYAxis()
      ? (props.rightYDomain ?? internalRightYDomain() ?? combinedAutoRightYDomain())
      : yDomain()
  const rightYScaleOptions = (): ChartScaleOptions =>
    props.rightYScale ?? (hasRightYAxis() ? { kind: "linear" } : yScaleOptions())

  const yDomainForAxis = (axis: ChartYAxisSide = "left"): ChartDomain =>
    axis === "right" ? rightYDomain() : yDomain()
  const yScaleOptionsForAxis = (axis: ChartYAxisSide = "left"): ChartScaleOptions =>
    axis === "right" ? rightYScaleOptions() : yScaleOptions()

  const xScaleForWidth = (width: number): ChartScale => root.xScaleForWidth(width)
  const yScaleForHeight = (height: number, axis: ChartYAxisSide = "left"): ChartScale =>
    createChartScale(yDomainForAxis(axis), [Math.max(0, height), 0], yScaleOptionsForAxis(axis))
  const rightYScaleForHeight = (height: number): ChartScale => yScaleForHeight(height, "right")

  const xScale = createMemo(() => xScaleForWidth(plotSize().width))
  const yScale = createMemo(() => yScaleForHeight(plotSize().height))

  const sampleAt = (dataX: number, paneDataY: number, isActivePane: boolean): readonly ChartPointSample[] => {
    samplerRevision()
    if (samplers.size > 0) {
      const out: ChartPointSample[] = []
      for (const fn of samplers.values()) {
        const items = fn(dataX, paneDataY, isActivePane)
        for (let i = 0; i < items.length; i++) out.push(items[i]!)
      }
      return out
    }
    // Legacy fallback if a custom layer only called `setSeriesSnapshot`.
    const src = seriesSource()
    const col = src.x ?? xCol()
    if (!col || col.length === 0) return []
    const idx = nearestIndexIn(col, dataX)
    if (idx < 0 || idx >= col.length) return []
    const metas = root.seriesList()
    const out: ChartPointSample[] = []
    for (let i = 0; i < src.series.length; i++) {
      const s = src.series[i]!
      if (s.kind !== "line") continue
      const v = s.y[idx]
      if (v === undefined || !Number.isFinite(v)) continue
      const seriesId = s.id ?? `${paneId}-series-${i}`
      const meta = metas.find(m => m.id === seriesId)
      out.push({
        paneId,
        paneTitle: props.title,
        seriesId,
        label: meta?.label ?? seriesId,
        color: s.color,
        value: v,
        snapX: col[idx],
        snapY: v,
      })
    }
    return out
  }

  const unregisterSubplot = root.registerSubplot(paneId, () => {
    const src = seriesSource()
    return {
      id: paneId,
      title: props.title,
      x: src.x ?? xCol(),
      series: src.series,
      yDomain: yDomain(),
      sampleAt,
    }
  })
  onCleanup(unregisterSubplot)

  const subplotContext: ChartSubplotContextValue = {
    id: paneId,
    title: () => props.title,
    x: xCol,
    yDomain,
    setYDomain: next => {
      if (props.yDomain === undefined) setInternalYDomain(next)
    },
    setAutoYDomain: next => {
      if (!sameDomain(autoYDomain(), next)) setAutoYDomain(next)
    },
    rightYDomain,
    setRightYDomain: next => {
      if (props.rightYDomain === undefined) setInternalRightYDomain(next)
    },
    hasRightYAxis,
    yDomainForAxis,
    registerDomainContribution(key, domain, axis = "left") {
      const target = axis === "right" ? rightDomainContributions : domainContributions
      const other = axis === "right" ? domainContributions : rightDomainContributions
      const bumpTarget = axis === "right"
        ? () => setRightDomainRevision(v => v + 1)
        : () => setDomainRevision(v => v + 1)
      const bumpOther = axis === "right"
        ? () => setDomainRevision(v => v + 1)
        : () => setRightDomainRevision(v => v + 1)

      if (other.delete(key)) bumpOther()
      if (domain) {
        const prev = target.get(key)
        if (!sameDomain(prev, domain)) {
          target.set(key, domain)
          bumpTarget()
        }
      } else if (target.delete(key)) {
        bumpTarget()
      }
      return () => {
        if (target.delete(key)) bumpTarget()
      }
    },
    registerSampler(key, sampler) {
      samplers.set(key, sampler)
      setSamplerRevision(v => v + 1)
      return () => {
        if (samplers.delete(key)) setSamplerRevision(v => v + 1)
      }
    },
    registerPlotClick(key, listener) {
      plotClickListeners.set(key, listener)
      return () => {
        plotClickListeners.delete(key)
      }
    },
    yScaleOptions,
    rightYScaleOptions,
    yScaleOptionsForAxis,
    plotSize,
    xScale,
    yScale,
    xScaleForWidth,
    yScaleForHeight,
    rightYScaleForHeight,
    setSeriesSnapshot: (x, series) => setSeriesSource({ x, series }),
  }

  const frameLayout = createSubplotFrameLayout({
    gutterLeft: root.gutterLeft,
    gutterRight: root.gutterRight,
    plotTopInset: props.plotTopInset ?? 6,
    plotBottomInset: props.plotBottomInset ?? 6,
  })

  function publishHover(plotX: number, plotY: number, width: number, height: number): void {
    if (width <= 0 || height <= 0) return
    const cx = Math.max(0, Math.min(width, plotX))
    const cy = Math.max(0, Math.min(height, plotY))
    const xs = xScaleForWidth(width)
    const ys = yScaleForHeight(height)
    const dataX = xs.toDomain(cx)
    const paneDataY = ys.toDomain(cy)
    root.setHover({
      dataX,
      activePaneId: paneId,
      paneDataY,
      plotX: cx,
      plotY: cy,
      sampleIndex: nearestIndexIn(xCol(), dataX),
    })
  }

  function handlePlotPointer(event: PointerInputEvent): void {
    const canPan = props.pan !== false
    if (event.type === "down") {
      if (event.button !== 0) return
      const now = event.timestamp
      const isDoubleClick =
        props.doubleClickReset !== false &&
        (props.pan !== false || props.zoom !== false) &&
        lastDownPos !== undefined &&
        now - lastDownAt < 300 &&
        Math.hypot(event.position.x - lastDownPos.x, event.position.y - lastDownPos.y) < 12
      if (isDoubleClick) {
        lastDownAt = 0
        lastDownPos = undefined
        const bounds = root.xBounds()
        if (bounds) root.setXDomain(bounds)
        return
      }
      lastDownAt = now
      lastDownPos = { x: event.position.x, y: event.position.y }
      downPos = { x: event.position.x, y: event.position.y }
      if (canPan) {
        panDrag = {
          startX: event.position.x,
          scale: xScaleForWidth(Math.max(1, event.size.width)),
        }
      }
      publishHover(event.position.x, event.position.y, event.size.width, event.size.height)
      return
    }
    if (event.type === "move" && panDrag) {
      const dx = event.position.x - panDrag.startX
      root.setXDomain(panDrag.scale.panBy(dx, root.xBounds()))
      publishHover(event.position.x, event.position.y, event.size.width, event.size.height)
      return
    }
    if (event.type === "up" || event.type === "cancel") {
      const origin = downPos
      downPos = undefined
      panDrag = undefined
      if (
        event.type === "up" &&
        event.inside &&
        origin &&
        plotClickListeners.size > 0 &&
        Math.hypot(event.position.x - origin.x, event.position.y - origin.y) < 4
      ) {
        const w = Math.max(1, event.size.width)
        const h = Math.max(1, event.size.height)
        const cx = Math.max(0, Math.min(w, event.position.x))
        const cy = Math.max(0, Math.min(h, event.position.y))
        const clickEvt: ChartPlotClickEvent = {
          dataX: xScaleForWidth(w).toDomain(cx),
          dataY: yScaleForHeight(h).toDomain(cy),
          plotX: cx,
          plotY: cy,
          plotWidth: w,
          plotHeight: h,
        }
        for (const listener of plotClickListeners.values()) listener(clickEvt)
      }
      if (!event.inside && root.hover()?.activePaneId === paneId) root.setHover(undefined)
    }
  }

  function handleSubplotWheel(event: WheelInputEvent): Point {
    const canZoom = props.zoom !== false
    const canPan = props.pan !== false
    if (!canZoom && !canPan) return { x: 0, y: 0 }

    const width = Math.max(1, plotBounds.width > 0 ? plotBounds.width : event.size.width)
    const current = root.xDomain()
    const scale = xScaleForWidth(width)
    const isHorizontal = Math.abs(event.deltaX) > Math.abs(event.deltaY)

    if (isHorizontal) {
      if (Math.abs(event.deltaX) > 0.5) {
        const next = scale.panBy(-event.deltaX, root.xBounds())
        if (!sameDomain(current, next)) root.setXDomain(next)
      }
      // Always consume wheel delta within an interactive subplot so boundary clamping never leaks to outer ScrollViews or the page.
      return { x: event.deltaX, y: canZoom ? event.deltaY : 0 }
    }

    if (!canZoom) return { x: 0, y: 0 }

    if (Math.abs(event.deltaY) > 0.5) {
      const factor = Math.exp(-event.deltaY * 0.0022)
      const anchorPx = Math.max(0, Math.min(width, event.position.x - plotBounds.x))
      const next = scale.zoomAt(factor, anchorPx, root.xZoomOptions())
      if (!sameDomain(current, next)) root.setXDomain(next)
    }
    return { x: event.deltaX, y: event.deltaY }
  }

  function handlePlotKeyDown(event: KeyInputEvent): void {
    if (props.keyboard === false) return
    const width = Math.max(1, plotBounds.width > 0 ? plotBounds.width : plotSize().width)
    const height = Math.max(1, plotBounds.height > 0 ? plotBounds.height : plotSize().height)
    const xs = xScaleForWidth(width)
    const currentHover = root.hover()
    const col = xCol()

    const publishAtDataX = (dataX: number, idx?: number): void => {
      const px = Math.max(0, Math.min(width, xs.toRange(dataX)))
      const py = currentHover && currentHover.activePaneId === paneId
        ? Math.max(0, Math.min(height, currentHover.plotY))
        : height * 0.5
      root.setHover({
        dataX,
        activePaneId: paneId,
        paneDataY: yScaleForHeight(height).toDomain(py),
        plotX: px,
        plotY: py,
        sampleIndex: idx ?? nearestIndexIn(col, dataX),
      })
    }

    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault()
      const dir = event.key === "ArrowRight" ? 1 : -1
      const stepCount = event.shiftKey ? 10 : 1
      if (col && col.length > 0) {
        const curIdx = currentHover && currentHover.sampleIndex >= 0
          ? currentHover.sampleIndex
          : (dir > 0 ? -1 : col.length)
        const nextIdx = Math.max(0, Math.min(col.length - 1, curIdx + dir * stepCount))
        publishAtDataX(col[nextIdx]!, nextIdx)
      } else {
        const [d0, d1] = root.xDomain()
        const step = xs.kind === "band" ? stepCount : (d1 - d0) * (event.shiftKey ? 0.15 : 0.05)
        const base = currentHover ? currentHover.dataX : (dir > 0 ? d0 : d1)
        const maxBound = xs.kind === "band" ? Math.max(d0, d1 - 1) : d1
        const nextX = Math.max(d0, Math.min(maxBound, base + dir * step))
        publishAtDataX(nextX)
      }
      return
    }

    if (event.key === "Home" || event.key === "End") {
      event.preventDefault()
      if (col && col.length > 0) {
        const idx = event.key === "Home" ? 0 : col.length - 1
        publishAtDataX(col[idx]!, idx)
      } else {
        const [d0, d1] = root.xDomain()
        const target = event.key === "Home" ? d0 : (xs.kind === "band" ? Math.max(d0, d1 - 1) : d1)
        publishAtDataX(target)
      }
      return
    }

    if (event.key === "+" || event.key === "=" || event.key === "-" || event.key === "_") {
      if (props.zoom === false) return
      event.preventDefault()
      const factor = event.key === "+" || event.key === "=" ? 1.25 : 0.8
      const anchorPx = currentHover ? Math.max(0, Math.min(width, currentHover.plotX)) : width * 0.5
      const next = xs.zoomAt(factor, anchorPx, root.xZoomOptions())
      if (!sameDomain(root.xDomain(), next)) root.setXDomain(next)
      return
    }

    if (event.key === "0") {
      if (props.pan === false && props.zoom === false) return
      event.preventDefault()
      const bounds = root.xBounds()
      if (bounds) root.setXDomain(bounds)
      return
    }

    if (event.key === "Escape") {
      if (root.hover() !== undefined) {
        event.preventDefault()
        root.setHover(undefined)
      }
    }
  }

  return (
    <ChartSubplotContext.Provider value={subplotContext}>
      <Layout
        layoutRole="subplot"
        layoutData={{
          id: paneId,
          weight: props.weight ?? 1,
          height: props.height,
          minHeight: props.minHeight ?? 72,
        }}
        width="100%"
        layout={frameLayout}
        onWheel={handleSubplotWheel}
        onPointerLeave={() => {
          if (root.hover()?.activePaneId === paneId) root.setHover(undefined)
        }}
        onLayout={result => {
          plotBounds = {
            x: result.plotBounds.x,
            y: result.plotBounds.y,
            width: result.plotBounds.width,
            height: result.plotBounds.height,
          }
          const prev = plotSize()
          if (prev.width !== result.plotBounds.width || prev.height !== result.plotBounds.height) {
            setPlotSize({ width: result.plotBounds.width, height: result.plotBounds.height })
          }
          props.onLayout?.(result)
        }}
      >
        <Show when={props.title !== undefined && props.title.length > 0}>
          <Row
            layoutRole="header"
            width="100%"
            padding={{ left: root.gutterLeft(), right: root.gutterRight() }}
            class={chartSubplotHeaderVariants()}
          >
            <Text
              text={props.title ?? ""}
              class={chartSubplotHeaderVariants()}
            />
          </Row>
        </Show>

        {/* Base plot backdrop + pan/zoom/hover/keyboard interaction surface */}
        <Rect
          layoutRole="plot"
          cursor={props.pan !== false ? "grab" : "default"}
          tabIndex={props.keyboard !== false ? 0 : undefined}
          accessibility={props.accessibility}
          onKeyDown={handlePlotKeyDown}
          class={chartSubplotPlotVariants({
            framed: props.framed !== false,
            class: props.class,
          })}
          style={props.framed === false && !props.class
            ? { fill: rawColor("#00000000") }
            : undefined}
          interact={pointerSessionInteract(handlePlotPointer, {
            onHoverMove: (event) => {
              publishHover(event.position.x, event.position.y, event.size.width, event.size.height)
            },
          })}
        />

        {props.children}
      </Layout>
    </ChartSubplotContext.Provider>
  )
}

// ---------------------------------------------------------------------------
// ChartSeriesLayer — GPU-accelerated series bridge inside a ChartSubplot
// ---------------------------------------------------------------------------

export interface ChartSeriesLayerProps {
  /** Optional subplot-local X column (defaults to `<ChartSubplot>` / `<ChartRoot>` shared `x`). */
  readonly x?: ChartColumn
  /** Columnar series rendered via the GPU `CustomPass` engine (or CPU fallback in headless tests). */
  readonly series: readonly ChartSeries[]
  /** Optional display labels keyed by `series.id` for `<ChartLegend>` and `<ChartTooltip>`. */
  readonly labels?: Readonly<Record<string, string>>
  /** Target Y-axis (`"left"` or `"right"`). Defaults to `"left"`. */
  readonly yAxis?: ChartYAxisSide
  /** Viewport reduction strategy (default `"auto"`). */
  readonly reduction?: ChartReductionMode | ChartReductionOptions
}

export function ChartSeriesLayer(props: ChartSeriesLayerProps): Child {
  const root = useChartRoot()
  const subplot = useChartSubplot()
  const ownerKey = `series-${nextChartId++}`
  const axis = (): ChartYAxisSide => props.yAxis ?? "left"

  const resolvedX = () => props.x ?? subplot.x() ?? new Float64Array(0)

  const visibleSeries = createMemo<readonly ChartSeries[]>(() =>
    props.series.filter((item, idx) => root.isSeriesVisible(item.id ?? `${subplot.id}-series-${idx}`)),
  )

  createEffect(() => {
    const metas: ChartSeriesMeta[] = props.series.map((item, idx) => {
      const id = item.id ?? `${subplot.id}-series-${idx}`
      return {
        id,
        label: props.labels?.[id] ?? item.id ?? `Series ${idx + 1}`,
        color: item.color,
        paneId: subplot.id,
        kind: item.kind,
      }
    })
    const unregister = root.registerSeries(ownerKey, metas)
    onCleanup(unregister)
  })

  createEffect(() => {
    const x = resolvedX()
    const visible = visibleSeries()
    subplot.setSeriesSnapshot(x, visible)
    const domain = x.length > 0 && visible.length > 0
      ? resolveYDomain(visible, prepareChartWindow(x, root.xDomain()).slice)
      : undefined
    const unregisterDomain = subplot.registerDomainContribution(ownerKey, domain, axis())
    onCleanup(unregisterDomain)
  })

  createEffect(() => {
    const unregisterSampler = subplot.registerSampler(ownerKey, dataX => {
      const x = resolvedX()
      const visible = visibleSeries()
      if (x.length === 0 || visible.length === 0) return []
      const idx = nearestIndexIn(x, dataX)
      if (idx < 0 || idx >= x.length) return []
      const metas = root.seriesList()
      const activeAxis = axis()
      const out: ChartPointSample[] = []
      for (let i = 0; i < visible.length; i++) {
        const s = visible[i]!
        const seriesId = s.id ?? `${subplot.id}-series-${i}`
        const meta = metas.find(m => m.id === seriesId)
        const label = props.labels?.[seriesId] ?? meta?.label ?? seriesId
        if (s.kind === "line") {
          const v = s.y[idx]
          if (v === undefined || !Number.isFinite(v)) continue
          out.push({
            paneId: subplot.id,
            paneTitle: subplot.title(),
            seriesId,
            label,
            color: s.color,
            value: v,
            snapX: x[idx],
            snapY: v,
            yAxis: activeAxis,
          })
        } else if (s.kind === "band") {
          const lo = s.yMin[idx]
          const hi = s.yMax[idx]
          if (lo === undefined || hi === undefined || !Number.isFinite(lo) || !Number.isFinite(hi)) continue
          const minVal = Math.min(lo, hi)
          const maxVal = Math.max(lo, hi)
          const midVal = (minVal + maxVal) * 0.5
          out.push({
            paneId: subplot.id,
            paneTitle: subplot.title(),
            seriesId,
            label,
            color: s.color,
            value: midVal,
            range: [minVal, maxVal],
            formatted: `${minVal.toFixed(2)} – ${maxVal.toFixed(2)}`,
            snapX: x[idx],
            snapY: midVal,
            yAxis: activeAxis,
          })
        }
      }
      return out
    })
    onCleanup(unregisterSampler)
  })

  return (
    <Chart
      layoutRole="plot"
      x={resolvedX()}
      series={visibleSeries()}
      xDomain={root.xDomain()}
      yDomain={subplot.yDomainForAxis(axis())}
      xScale={root.xScaleOptions()}
      yScale={subplot.yScaleOptionsForAxis(axis())}
      inset={0}
      reduction={props.reduction}
      pointerEvents="none"
    />
  )
}

// ---------------------------------------------------------------------------
// ChartGrid — Crisp grid lines synchronized to active X & Y scale ticks
// ---------------------------------------------------------------------------

export interface ChartGridProps {
  /** Draw horizontal grid lines at Y ticks (default `true`). */
  readonly horizontal?: boolean
  /** Draw vertical grid lines at X ticks (default `true`). */
  readonly vertical?: boolean
  /** Target horizontal tick count (default `4`). */
  readonly yTicks?: number
  /** Target vertical tick count (default `6`). */
  readonly xTicks?: number
  /** Which Y-axis scale drives horizontal grid lines (default `"left"`). */
  readonly yAxis?: ChartYAxisSide
  /** Grid stroke color (default `"border"`). */
  readonly color?: PaintColor
  /** Grid opacity multiplier (default `0.55`). */
  readonly opacity?: number
}

export function ChartGrid(props: ChartGridProps = {}): Child {
  const subplot = useChartSubplot()

  return (
    <Rect
      layoutRole="plot"
      pointerEvents="none"
      accessibility={false}
      draw={(canvas, size) => {
        const w = size.width
        const h = size.height
        if (w <= 0 || h <= 0) return
        const stroke = withAlpha(canvas.resolveColor(props.color ?? "border"), props.opacity ?? 0.55)
        if (props.horizontal !== false) {
          const ys = subplot.yScaleForHeight(h, props.yAxis ?? "left")
          const ticks = ys.ticks(props.yTicks ?? 4)
          for (let i = 0; i < ticks.length; i++) {
            const py = Math.round(ys.toRange(ticks[i]!))
            if (py >= 0 && py <= h) canvas.fillRect(0, py, w, 1, stroke)
          }
        }
        if (props.vertical !== false) {
          const xs = subplot.xScaleForWidth(w)
          const ticks = xs.ticks(props.xTicks ?? 6)
          for (let i = 0; i < ticks.length; i++) {
            const px = Math.round(xs.toRange(ticks[i]!))
            if (px >= 0 && px <= w) canvas.fillRect(px, 0, 1, h, stroke)
          }
        }
      }}
    />
  )
}

// ---------------------------------------------------------------------------
// ChartYAxis — Auto-measuring Y axis that aligns gutters across all subplots
// ---------------------------------------------------------------------------

export interface ChartYAxisProps {
  readonly side?: "left" | "right"
  /** Optional axis title drawn rotated along the outer edge of the Y gutter. */
  readonly label?: string
  /** Target number of ticks (default `4`). */
  readonly tickCount?: number
  /** Optional custom tick label formatter. */
  readonly format?: (value: number) => string
  /** Optional explicit width override in CSS px. */
  readonly width?: number
  /** Minimum auto-computed gutter width in CSS px (default `42`). */
  readonly minWidth?: number
  readonly color?: PaintColor
  readonly font?: string
}

export function ChartYAxis(props: ChartYAxisProps = {}): Child {
  const root = useChartRoot()
  const subplot = useChartSubplot()
  const axisKey = `yaxis-${subplot.id}-${nextChartId++}`
  const side = (): ChartYAxisSide => props.side ?? "left"

  const domainScale = createMemo(() =>
    createChartScale(subplot.yDomainForAxis(side()), [100, 0], subplot.yScaleOptionsForAxis(side())),
  )

  const computedTicks = createMemo(() => domainScale().ticks(props.tickCount ?? 4))

  const formatValue = (v: number): string =>
    props.format ? props.format(v) : domainScale().formatTick(v)

  createEffect(() => {
    const activeSide = side()
    const titleExtra = props.label ? 16 : 0
    const desired = props.width !== undefined
      ? props.width
      : estimateAxisGutterWidth(computedTicks(), formatValue, props.minWidth ?? 42) + titleExtra
    root.setGutter(axisKey, activeSide, desired)
    onCleanup(() => root.removeGutter(axisKey, activeSide))
  })

  return (
    <Rect
      layoutRole={side() === "right" ? "y-axis-right" : "y-axis-left"}
      pointerEvents="none"
      accessibility={false}
      draw={(canvas, size) => {
        const w = size.width
        const h = size.height
        if (w <= 0 || h <= 0) return
        const activeSide = side()
        const ys = subplot.yScaleForHeight(h, activeSide)
        const ticks = ys.ticks(props.tickCount ?? 4)
        const ink = props.color ?? "mutedText"
        const tickColor = canvas.resolveColor("border")
        const font = props.font ?? "500 10.5px ui-monospace, SFMono-Regular, Menlo, monospace"
        const isRight = activeSide === "right"
        const titleInset = props.label ? 15 : 0
        const availW = Math.max(8, w - 10 - titleInset)
        for (let i = 0; i < ticks.length; i++) {
          const val = ticks[i]!
          const py = ys.toRange(val)
          if (py < -6 || py > h + 6) continue
          const tickY = Math.max(0, Math.min(h - 1, Math.round(py)))
          const textY = Math.max(0, Math.min(Math.max(0, h - 12), Math.round(py - 6)))
          const label = props.format ? props.format(val) : ys.formatTick(val)
          if (isRight) {
            canvas.fillRect(0, tickY, 4, 1, tickColor)
            canvas.fillText(label, 8, textY, { font, color: ink, align: "start", lineHeight: 12, maxWidth: availW, overflow: "ellipsis" })
          } else {
            canvas.fillRect(w - 4, tickY, 4, 1, tickColor)
            canvas.fillText(label, w - 8, textY, { font, color: ink, align: "end", lineHeight: 12, maxWidth: availW, overflow: "ellipsis" })
          }
        }
        if (props.label && h >= 28) {
          canvas.fillText(props.label, isRight ? w - 8 : 8, h * 0.5 - 6, {
            font: "600 10.5px -apple-system, BlinkMacSystemFont, sans-serif",
            color: ink,
            align: "center",
            lineHeight: 12,
            maxWidth: Math.max(24, h - 8),
            overflow: "ellipsis",
            rotation: isRight ? Math.PI * 0.5 : -Math.PI * 0.5,
          })
        }
      }}
    />
  )
}

// ---------------------------------------------------------------------------
// ChartXAxis — Works both as a shared `<ChartRoot>` axis and per-subplot axis
// ---------------------------------------------------------------------------

export interface ChartXAxisProps {
  readonly position?: "bottom" | "top"
  /** Optional centered axis title rendered below/above the tick labels. */
  readonly label?: string
  /** Target number of ticks (default `6`). */
  readonly tickCount?: number
  /** Minimum horizontal gap in CSS px between adjacent tick labels before thinning (default `8`). */
  readonly minTickGap?: number
  /** Optional custom tick label formatter. */
  readonly format?: (value: number) => string
  readonly height?: number
  readonly color?: PaintColor
  readonly font?: string
}

export function ChartXAxis(props: ChartXAxisProps = {}): Child {
  const root = useChartRoot()
  const subplot = useOptionalChartSubplot()
  const position = () => props.position ?? "bottom"
  const axisHeight = () => props.height ?? (props.label ? 38 : 24)

  return (
    <Rect
      layoutRole={position() === "top" ? "x-axis-top" : "x-axis-bottom"}
      width="100%"
      height={axisHeight()}
      pointerEvents="none"
      accessibility={false}
      draw={(canvas, size) => {
        // Inside a subplot, SubplotFrameLayout already places us at [gutterLeft, plotWidth].
        // At ChartRoot level, we span full width and offset drawing by [gutterLeft, gutterRight] to align identically.
        const offsetX = subplot ? 0 : root.gutterLeft()
        const rightPad = subplot ? 0 : root.gutterRight()
        const plotW = Math.max(0, size.width - offsetX - rightPad)
        const h = size.height
        if (plotW <= 0 || h <= 0) return
        const xs = root.xScaleForWidth(plotW)
        const ticks = xs.ticks(props.tickCount ?? 6)
        const ink = props.color ?? "mutedText"
        const tickColor = canvas.resolveColor("border")
        const font = props.font ?? "500 10.5px ui-monospace, SFMono-Regular, Menlo, monospace"
        const isTop = position() === "top"
        const minGap = Math.max(2, props.minTickGap ?? 8)
        let lastRight = -Infinity

        for (let i = 0; i < ticks.length; i++) {
          const val = ticks[i]!
          const px = xs.toRange(val)
          if (px < -2 || px > plotW + 2) continue
          const drawX = offsetX + px
          const label = props.format ? props.format(val) : xs.formatTick(val)
          const align = px < 22 ? "start" : px > plotW - 22 ? "end" : "center"
          const measured = canvas.text.measureText(font, label)
          const labelW = Number.isFinite(measured) && measured > 0 ? measured : label.length * 6.5
          const leftEdge = align === "start" ? drawX : align === "end" ? drawX - labelW : drawX - labelW * 0.5
          const rightEdge = leftEdge + labelW
          if (leftEdge < lastRight + minGap) continue
          lastRight = rightEdge

          if (isTop) {
            canvas.fillRect(Math.round(drawX), h - 4, 1, 4, tickColor)
            canvas.fillText(label, drawX, Math.max(0, h - 18), { font, color: ink, align, lineHeight: 12 })
          } else {
            canvas.fillRect(Math.round(drawX), 0, 1, 4, tickColor)
            canvas.fillText(label, drawX, 7, { font, color: ink, align, lineHeight: 12 })
          }
        }

        if (props.label) {
          canvas.fillText(props.label, offsetX + plotW * 0.5, isTop ? 2 : Math.max(20, h - 15), {
            font: "600 10.5px -apple-system, BlinkMacSystemFont, sans-serif",
            color: ink,
            align: "center",
            lineHeight: 13,
            maxWidth: Math.max(24, plotW - 8),
            overflow: "ellipsis",
          })
        }
      }}
    />
  )
}

// ---------------------------------------------------------------------------
// ChartDataLayout — Custom Layout mapping data intervals to interactive nodes
// ---------------------------------------------------------------------------

export interface ChartDataLayoutProps {
  /** Clip child interactive regions to the subplot's plot area (default `true`). */
  readonly clip?: boolean
  readonly children?: Child
}

export function ChartDataLayout(props: ChartDataLayoutProps): Child {
  const subplot = useChartSubplot()
  const dataLayout = createChartDataLayout({
    xScale: width => subplot.xScaleForWidth(width),
    yScale: height => subplot.yScaleForHeight(height),
  })

  return (
    <Layout
      layoutRole="plot"
      clip={props.clip !== false}
      pointerEvents="box-none"
      layout={dataLayout}
    >
      {props.children}
    </Layout>
  )
}

// ---------------------------------------------------------------------------
// Stage 2 Interactive Data-Region Components
// ---------------------------------------------------------------------------

export interface ChartReferenceAreaProps {
  /** Data-space X interval `[x0, x1]`. Omit to span the full plot width (horizontal band). */
  readonly x?: ChartDomain
  /** Data-space Y interval `[y0, y1]`. Omit to span the full plot height (vertical band). */
  readonly y?: ChartDomain
  /** Optional caption pill displayed inside the region. */
  readonly label?: string
  readonly fill?: PaintColor
  readonly hoverFill?: PaintColor
  readonly borderColor?: PaintColor
  readonly radius?: number
  readonly onClick?: () => void
  readonly accessibilityLabel?: string
  readonly class?: ClassValue
  readonly classList?: ClassList
  readonly children?: Child
}

export function ChartReferenceArea(props: ChartReferenceAreaProps): Child {
  const region = (): ChartDataRegion => {
    if (props.x && props.y) return { kind: "rect", x: props.x, y: props.y, minWidth: 2, minHeight: 2 }
    if (props.x) return { kind: "rangeX", x: props.x, minWidth: 2 }
    if (props.y) return { kind: "rangeY", y: props.y, minHeight: 2 }
    return { kind: "fill" }
  }

  const interactive = () => Boolean(props.onClick)
  const customStyle = () => {
    if (
      props.fill === undefined &&
      props.borderColor === undefined &&
      props.radius === undefined &&
      props.hoverFill === undefined
    ) {
      return undefined
    }
    return {
      ...(props.fill !== undefined ? { fill: props.fill } : {}),
      ...(props.borderColor !== undefined ? { border: { width: 1, color: props.borderColor } } : {}),
      ...(props.radius !== undefined ? { radius: props.radius } : {}),
      ...(interactive() && props.hoverFill !== undefined ? { hover: { fill: props.hoverFill } } : {}),
    }
  }
  const labelPillClass = () => chartReferenceLabelVariants()

  return (
    <Col
      layoutData={region()}
      clip
      pointerEvents={interactive() ? "auto" : "none"}
      tabIndex={interactive() ? 0 : undefined}
      class={chartReferenceAreaVariants({
        interactive: interactive(),
        class: props.class,
      })}
      style={customStyle()}
      accessibility={interactive()
        ? (): AccessibilityProps => ({
            role: "button",
            label: props.accessibilityLabel ?? props.label ?? "Chart region",
            onPress: () => props.onClick?.(),
          })
        : false}
      onClick={event => {
        if (!props.onClick) return
        event.stopPropagation()
        props.onClick()
      }}
      onKeyDown={(event: KeyInputEvent) => {
        if (!props.onClick) return
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault()
          props.onClick()
        }
      }}
    >
      <Show when={props.label !== undefined && props.label.length > 0}>
        <Row
          class={labelPillClass()}
          pointerEvents="none"
        >
          <Text
            text={props.label ?? ""}
            accessibility={false}
            class={labelPillClass()}
          />
        </Row>
      </Show>
      {props.children}
    </Col>
  )
}

export interface ChartReferenceLineProps {
  /** Data-space X value for a vertical reference line. Mutually exclusive with `y`. */
  readonly x?: number
  /** Data-space Y value for a horizontal reference line. Mutually exclusive with `x`. */
  readonly y?: number
  /** Optional label pill drawn along the line. */
  readonly label?: string
  readonly color?: PaintColor
  readonly strokeWidth?: number
  readonly dashed?: boolean
  /** Allow dragging the line directly in data space! */
  readonly draggable?: boolean
  /** Optional clamping bounds for dragging. */
  readonly bounds?: ChartDomain
  readonly onChange?: (value: number) => void
  readonly onCommit?: (value: number) => void
  readonly ariaLabel?: string
}

export function ChartReferenceLine(props: ChartReferenceLineProps): Child {
  const subplot = useChartSubplot()
  const [dragging, setDragging] = createSignal(false)
  const [hovered, setHovered] = createSignal(false)
  let dragOrigin: { startCanvas: number; startValue: number; scale: ChartScale } | undefined

  const isVertical = () => props.x !== undefined
  const value = () => (isVertical() ? (props.x ?? 0) : (props.y ?? 0))

  const clampValue = (v: number): number => {
    const b = props.bounds ?? (isVertical() ? subplot.xScale().domain : subplot.yDomain())
    const lo = Math.min(b[0], b[1])
    const hi = Math.max(b[0], b[1])
    return Math.max(lo, Math.min(hi, v))
  }

  const region = (): ChartDataRegion =>
    isVertical()
      ? { kind: "lineX", x: value(), hitWidth: props.draggable ? 16 : 4 }
      : { kind: "lineY", y: value(), hitHeight: props.draggable || props.label ? 20 : 4 }

  const handlePointer = (event: PointerInputEvent): void => {
    if (!props.draggable || event.button !== 0) return
    if (event.type === "down") {
      event.preventDefault()
      const size = subplot.plotSize()
      dragOrigin = {
        startCanvas: isVertical() ? event.canvasPosition.x : event.canvasPosition.y,
        startValue: value(),
        scale: isVertical() ? subplot.xScaleForWidth(size.width) : subplot.yScaleForHeight(size.height),
      }
      setDragging(true)
      return
    }
    if (event.type === "move" && dragOrigin) {
      const currentCanvas = isVertical() ? event.canvasPosition.x : event.canvasPosition.y
      const deltaPx = currentCanvas - dragOrigin.startCanvas
      const next = clampValue(dragOrigin.startValue + dragOrigin.scale.spanToDomain(deltaPx))
      props.onChange?.(next)
      return
    }
    if ((event.type === "up" || event.type === "cancel") && dragOrigin) {
      const currentCanvas = isVertical() ? event.canvasPosition.x : event.canvasPosition.y
      const deltaPx = currentCanvas - dragOrigin.startCanvas
      const finalVal = clampValue(dragOrigin.startValue + dragOrigin.scale.spanToDomain(deltaPx))
      dragOrigin = undefined
      setDragging(false)
      props.onChange?.(finalVal)
      props.onCommit?.(finalVal)
    }
  }

  return (
    <Rect
      layoutData={region()}
      cursor={props.draggable ? (isVertical() ? "ew-resize" : "ns-resize") : "default"}
      pointerEvents={props.draggable ? "auto" : "none"}
      tabIndex={props.draggable ? 0 : undefined}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      interact={pointerSessionInteract(handlePointer)}
      onKeyDown={(event: KeyInputEvent) => {
        if (!props.draggable) return
        const domain = isVertical() ? subplot.xScale().domain : subplot.yDomain()
        const step = Math.abs(domain[1] - domain[0]) * 0.02
        const dec = isVertical() ? event.key === "ArrowLeft" : event.key === "ArrowDown"
        const inc = isVertical() ? event.key === "ArrowRight" : event.key === "ArrowUp"
        if (dec || inc) {
          event.preventDefault()
          const next = clampValue(value() + (inc ? step : -step))
          props.onChange?.(next)
          props.onCommit?.(next)
        }
      }}
      accessibility={props.draggable
        ? (): AccessibilityProps => {
            const domain = isVertical() ? subplot.xScale().domain : subplot.yDomain()
            return {
              role: "slider",
              label: props.ariaLabel ?? props.label ?? (isVertical() ? "X Reference Line" : "Y Reference Line"),
              min: Math.min(domain[0], domain[1]),
              max: Math.max(domain[0], domain[1]),
              value: Number(value().toFixed(3)),
            }
          }
        : false}
      draw={(canvas, size) => {
        const active = hovered() || dragging()
        const baseColor = canvas.resolveColor(props.color ?? "accent")
        const stroke = active ? baseColor : withAlpha(baseColor, 0.85)
        const thickness = (props.strokeWidth ?? 1.5) + (active ? 0.5 : 0)
        const dash = props.dashed !== false

        if (isVertical()) {
          const cx = Math.round(size.width * 0.5)
          if (dash) {
            for (let y = 0; y < size.height; y += 8) {
              canvas.fillRect(cx - thickness * 0.5, y, thickness, Math.min(4, size.height - y), stroke)
            }
          } else {
            canvas.fillRect(cx - thickness * 0.5, 0, thickness, size.height, stroke)
          }
          if (props.label) {
            const pillW = Math.max(36, props.label.length * 6.4 + 12)
            canvas.fillRect(cx + 4, 4, pillW, 16, baseColor, 4)
            canvas.fillText(props.label, cx + 10, 6, {
              font: "600 10px system-ui, -apple-system, sans-serif",
              color: rawColor("#ffffff"),
              lineHeight: 12,
            })
          }
        } else {
          const cy = Math.round(size.height * 0.5)
          if (dash) {
            for (let x = 0; x < size.width; x += 8) {
              canvas.fillRect(x, cy - thickness * 0.5, Math.min(4, size.width - x), thickness, stroke)
            }
          } else {
            canvas.fillRect(0, cy - thickness * 0.5, size.width, thickness, stroke)
          }
          if (props.label) {
            const pillW = Math.max(32, props.label.length * 6.4 + 12)
            const pillY = Math.max(0, Math.round(cy - 8))
            canvas.fillRect(size.width - pillW - 6, pillY, pillW, 16, baseColor, 4)
            canvas.fillText(props.label, size.width - pillW, pillY + 2, {
              font: "600 10px system-ui, -apple-system, sans-serif",
              color: rawColor("#ffffff"),
              lineHeight: 12,
            })
          }
        }
      }}
    />
  )
}

export interface ChartBrushProps {
  /** Selected data-space X interval `[start, end]`. */
  readonly domain: ChartDomain
  /** Clamping bounds for dragging/resizing (defaults to `<ChartRoot>`'s `xBounds` or `xDomain`). */
  readonly bounds?: ChartDomain
  /** Minimum allowed brush span in data units. */
  readonly minSpan?: number
  /** Invoked continuously while dragging or resizing the brush interval. */
  readonly onChange: (next: ChartDomain) => void
  /** Invoked when a drag or resize gesture finishes. */
  readonly onCommit?: (next: ChartDomain) => void
  readonly fill?: PaintColor
  readonly borderColor?: PaintColor
  readonly ariaLabel?: string
  readonly class?: ClassValue
  readonly classList?: ClassList
}

const BRUSH_HANDLE_W = 8

export function ChartBrush(props: ChartBrushProps): Child {
  const root = useChartRoot()
  const subplot = useChartSubplot()
  const [mode, setMode] = createSignal<"idle" | "move" | "start" | "end">("idle")
  let drag: {
    readonly kind: "move" | "start" | "end"
    readonly startCanvasX: number
    readonly initial: ChartDomain
    readonly scale: ChartScale
  } | undefined

  const activeBounds = (): ChartDomain => props.bounds ?? root.xBounds() ?? root.xDomain()
  const resolvedMinSpan = (): number => {
    if (props.minSpan !== undefined && props.minSpan > 0) return props.minSpan
    const b = activeBounds()
    return Math.max(1e-9, Math.abs(b[1] - b[0]) * 0.01)
  }

  const applyDelta = (kind: "move" | "start" | "end", initial: ChartDomain, deltaDomain: number): ChartDomain => {
    const b = activeBounds()
    const bLo = Math.min(b[0], b[1])
    const bHi = Math.max(b[0], b[1])
    const minSpan = Math.min(resolvedMinSpan(), Math.max(0, bHi - bLo))
    let lo = Math.min(initial[0], initial[1])
    let hi = Math.max(initial[0], initial[1])

    if (kind === "move") {
      return clampInterval([lo + deltaDomain, hi + deltaDomain], [bLo, bHi])
    }
    if (kind === "start") {
      lo = Math.max(bLo, Math.min(hi - minSpan, lo + deltaDomain))
      return [lo, hi]
    }
    hi = Math.min(bHi, Math.max(lo + minSpan, hi + deltaDomain))
    return [lo, hi]
  }

  const startDrag = (kind: "move" | "start" | "end", event: PointerInputEvent): void => {
    if (event.button !== 0) return
    event.preventDefault()
    const width = Math.max(1, subplot.plotSize().width)
    drag = {
      kind,
      startCanvasX: event.canvasPosition.x,
      initial: props.domain,
      scale: subplot.xScaleForWidth(width),
    }
    setMode(kind)
  }

  const handlePointer = (kind: "move" | "start" | "end") => (event: PointerInputEvent): void => {
    if (event.type === "down") {
      startDrag(kind, event)
      return
    }
    if (event.type === "move" && drag && drag.kind === kind) {
      const deltaPx = event.canvasPosition.x - drag.startCanvasX
      const next = applyDelta(kind, drag.initial, drag.scale.spanToDomain(deltaPx))
      props.onChange(next)
      return
    }
    if ((event.type === "up" || event.type === "cancel") && drag && drag.kind === kind) {
      const deltaPx = event.canvasPosition.x - drag.startCanvasX
      const finalDomain = applyDelta(kind, drag.initial, drag.scale.spanToDomain(deltaPx))
      drag = undefined
      setMode("idle")
      props.onChange(finalDomain)
      props.onCommit?.(finalDomain)
    }
  }

  const brushCustomStyle = () => {
    if (props.fill === undefined && props.borderColor === undefined) return undefined
    return {
      ...(props.fill !== undefined ? { fill: props.fill } : {}),
      ...(props.borderColor !== undefined ? { border: { width: 1, color: props.borderColor } } : {}),
    }
  }

  return (
    <Row
      layoutData={{ kind: "rangeX", x: props.domain, minWidth: BRUSH_HANDLE_W * 2 + 4 } satisfies ChartDataRegion}
      align="stretch"
      pointerEvents="auto"
      class={chartBrushVariants({ class: props.class })}
      style={brushCustomStyle()}
    >
      {/* Left resize handle */}
      <Rect
        width={BRUSH_HANDLE_W}
        cursor="ew-resize"
        tabIndex={0}
        accessibility={(): AccessibilityProps => ({
          role: "slider",
          label: `${props.ariaLabel ?? "Brush selection"} start`,
          min: activeBounds()[0],
          max: props.domain[1],
          value: props.domain[0],
        })}
        interact={pointerSessionInteract(handlePointer("start"))}
        onKeyDown={(event: KeyInputEvent) => {
          const b = activeBounds()
          const step = Math.abs(b[1] - b[0]) * 0.02
          if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
            event.preventDefault()
            const next = applyDelta("start", props.domain, event.key === "ArrowRight" ? step : -step)
            props.onChange(next)
            props.onCommit?.(next)
          }
        }}
        draw={(canvas, size) => {
          const fill = canvas.resolveColor(props.borderColor ?? "accent")
          const gripH = Math.min(20, Math.max(8, size.height * 0.35))
          const gy = (size.height - gripH) * 0.5
          canvas.fillRect(1, gy, 3, gripH, fill, 1.5)
        }}
      />
      {/* Draggable brush body */}
      <Row
        grow={1}
        cursor={mode() === "move" ? "grabbing" : "grab"}
        tabIndex={0}
        accessibility={(): AccessibilityProps => ({
          role: "slider",
          label: props.ariaLabel ?? "Brush selection",
          min: activeBounds()[0],
          max: activeBounds()[1],
          value: props.domain[0],
        })}
        interact={pointerSessionInteract(handlePointer("move"))}
        onKeyDown={(event: KeyInputEvent) => {
          const b = activeBounds()
          const step = Math.abs(b[1] - b[0]) * 0.02
          if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
            event.preventDefault()
            const next = applyDelta("move", props.domain, event.key === "ArrowRight" ? step : -step)
            props.onChange(next)
            props.onCommit?.(next)
          }
        }}
      />
      {/* Right resize handle */}
      <Rect
        width={BRUSH_HANDLE_W}
        cursor="ew-resize"
        tabIndex={0}
        accessibility={(): AccessibilityProps => ({
          role: "slider",
          label: `${props.ariaLabel ?? "Brush selection"} end`,
          min: props.domain[0],
          max: activeBounds()[1],
          value: props.domain[1],
        })}
        interact={pointerSessionInteract(handlePointer("end"))}
        onKeyDown={(event: KeyInputEvent) => {
          const b = activeBounds()
          const step = Math.abs(b[1] - b[0]) * 0.02
          if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
            event.preventDefault()
            const next = applyDelta("end", props.domain, event.key === "ArrowRight" ? step : -step)
            props.onChange(next)
            props.onCommit?.(next)
          }
        }}
        draw={(canvas, size) => {
          const fill = canvas.resolveColor(props.borderColor ?? "accent")
          const gripH = Math.min(20, Math.max(8, size.height * 0.35))
          const gy = (size.height - gripH) * 0.5
          canvas.fillRect(size.width - 4, gy, 3, gripH, fill, 1.5)
        }}
      />
    </Row>
  )
}

export interface ChartMarkerProps {
  /** Data-space X coordinate. */
  readonly x: number
  /** Data-space Y coordinate. */
  readonly y: number
  /** Placement anchor relative to `(x, y)` (default `"center"`). */
  readonly anchor?: ChartPointAnchor
  readonly offsetX?: number
  readonly offsetY?: number
  readonly onClick?: () => void
  readonly label?: string
  readonly children?: Child
}

export function ChartMarker(props: ChartMarkerProps): Child {
  const interactive = () => Boolean(props.onClick)
  return (
    <Row
      layoutData={{
        kind: "point",
        x: props.x,
        y: props.y,
        anchor: props.anchor ?? "center",
        offsetX: props.offsetX,
        offsetY: props.offsetY,
      } satisfies ChartDataRegion}
      cursor={interactive() ? "pointer" : "default"}
      pointerEvents={interactive() || props.children !== undefined ? "auto" : "none"}
      tabIndex={interactive() ? 0 : undefined}
      accessibility={interactive()
        ? (): AccessibilityProps => ({
            role: "button",
            label: props.label ?? "Chart marker",
            onPress: () => props.onClick?.(),
          })
        : false}
      onClick={event => {
        if (!props.onClick) return
        event.stopPropagation()
        props.onClick()
      }}
      onKeyDown={(event: KeyInputEvent) => {
        if (!props.onClick) return
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault()
          props.onClick()
        }
      }}
    >
      {props.children ?? (
        <Rect
          width={10}
          height={10}
          style={{
            fill: "accent",
            border: { width: 2, color: "surface" },
            radius: 5,
          }}
        />
      )}
    </Row>
  )
}

// ---------------------------------------------------------------------------
// ChartCrosshair — Synchronized vertical crosshair across all subplots
// ---------------------------------------------------------------------------

export interface ChartCrosshairProps {
  /** Show horizontal hairline in the directly hovered subplot (default `true`). */
  readonly horizontal?: boolean
  /** Highlight nearest series sample dots in every subplot (default `true`). */
  readonly snapDots?: boolean
  readonly color?: PaintColor
}

export function ChartCrosshair(props: ChartCrosshairProps = {}): Child {
  const root = useChartRoot()
  const subplot = useChartSubplot()

  return (
    <Rect
      layoutRole="plot"
      pointerEvents="none"
      accessibility={false}
      draw={(canvas, size) => {
        const hover = root.hover()
        if (!hover || size.width <= 0 || size.height <= 0) return
        const xs = subplot.xScaleForWidth(size.width)
        const ys = subplot.yScaleForHeight(size.height)
        const px = xs.toRange(hover.dataX)
        if (!Number.isFinite(px) || px < 0 || px > size.width) return

        const stroke = withAlpha(canvas.resolveColor(props.color ?? "mutedText"), 0.55)
        for (let y = 0; y < size.height; y += 6) {
          canvas.fillRect(Math.round(px), y, 1, Math.min(3, size.height - y), stroke)
        }

        if (props.horizontal !== false && hover.activePaneId === subplot.id) {
          const py = ys.toRange(hover.paneDataY)
          if (py >= 0 && py <= size.height) {
            for (let x = 0; x < size.width; x += 6) {
              canvas.fillRect(x, Math.round(py), Math.min(3, size.width - x), 1, stroke)
            }
          }
        }

        if (props.snapDots !== false) {
          const snapshot = root.subplots().find(p => p.id === subplot.id)
          if (!snapshot) return
          const samples = snapshot.sampleAt(hover.dataX, hover.paneDataY, hover.activePaneId === subplot.id)
          const surface = canvas.resolveColor("surface")
          for (let i = 0; i < samples.length; i++) {
            const sample = samples[i]!
            if (sample.snapX === undefined) continue
            const sx = xs.toRange(sample.snapX)
            if (!Number.isFinite(sx) || sx < -6 || sx > size.width + 6) continue
            const sampleYs = subplot.yScaleForHeight(size.height, sample.yAxis ?? "left")
            const fill = canvas.resolveColor(sample.color)
            if (sample.range) {
              const syLo = sampleYs.toRange(sample.range[0])
              const syHi = sampleYs.toRange(sample.range[1])
              if (Number.isFinite(syLo) && Number.isFinite(syHi)) {
                const top = Math.min(syLo, syHi)
                const bot = Math.max(syLo, syHi)
                canvas.fillRect(sx - 1, top, 2, Math.max(1, bot - top), withAlpha(fill, 0.55))
                if (syLo >= -6 && syLo <= size.height + 6) {
                  canvas.fillRect(sx - 3.5, syLo - 3.5, 7, 7, surface, 3.5)
                  canvas.fillRect(sx - 2.25, syLo - 2.25, 4.5, 4.5, fill, 2.25)
                }
                if (syHi >= -6 && syHi <= size.height + 6) {
                  canvas.fillRect(sx - 3.5, syHi - 3.5, 7, 7, surface, 3.5)
                  canvas.fillRect(sx - 2.25, syHi - 2.25, 4.5, 4.5, fill, 2.25)
                }
              }
              continue
            }
            if (sample.snapY === undefined) continue
            const sy = sampleYs.toRange(sample.snapY)
            if (!Number.isFinite(sy) || sy < -6 || sy > size.height + 6) continue
            canvas.fillRect(sx - 4.5, sy - 4.5, 9, 9, surface, 4.5)
            canvas.fillRect(sx - 3, sy - 3, 6, 6, fill, 3)
          }
        }
      }}
    />
  )
}

// ---------------------------------------------------------------------------
// ChartTooltip — Smart-flipping floating readout inside the active subplot
// ---------------------------------------------------------------------------

export type ChartTooltipSample = ChartPointSample

export interface ChartTooltipPayload {
  readonly hover: ChartHoverState
  readonly formattedX: string
  readonly samples: readonly ChartTooltipSample[]
}

export interface ChartTooltipProps {
  /** Scope to only this subplot or aggregate all subplots in `<ChartRoot>` (default `"all"`). */
  readonly scope?: "subplot" | "all"
  /** Optional custom X formatter. */
  readonly formatX?: (dataX: number) => string
  /** Optional custom Y value formatter. */
  readonly formatY?: (value: number, sample: ChartTooltipSample) => string
  /** Optional custom tooltip renderer. */
  readonly render?: (payload: ChartTooltipPayload) => Child
  /** Compile-time Tailwind classes overriding the tooltip container. */
  readonly class?: ClassValue
  /** SolidJS-style conditional Tailwind class map. */
  readonly classList?: ClassList
}

export function ChartTooltip(props: ChartTooltipProps = {}): Child {
  const root = useChartRoot()
  const subplot = useChartSubplot()

  const payload = createMemo<ChartTooltipPayload | undefined>(() => {
    const hover = root.hover()
    if (!hover || hover.activePaneId !== subplot.id) return undefined
    const xs = subplot.xScale()
    const formattedX = props.formatX ? props.formatX(hover.dataX) : xs.formatTick(hover.dataX)
    const panes = props.scope === "subplot"
      ? root.subplots().filter(p => p.id === subplot.id)
      : root.subplots()
    const samples: ChartTooltipSample[] = []
    for (let p = 0; p < panes.length; p++) {
      const pane = panes[p]!
      const paneSamples = pane.sampleAt(hover.dataX, hover.paneDataY, hover.activePaneId === pane.id)
      for (let i = 0; i < paneSamples.length; i++) samples.push(paneSamples[i]!)
    }
    return { hover, formattedX, samples }
  })

  const dataLayout = createChartDataLayout({
    xScale: width => subplot.xScaleForWidth(width),
    yScale: height => subplot.yScaleForHeight(height),
  })

  return (
    <Show when={payload() !== undefined}>
      <Layout layoutRole="plot" clip pointerEvents="none" layout={dataLayout}>
        {(() => {
          const info = () => payload()
          const plotW = () => subplot.plotSize().width
          const plotH = () => subplot.plotSize().height
          const flipLeft = () => (info()?.hover.plotX ?? 0) > plotW() * 0.62
          const flipUp = () => (info()?.hover.plotY ?? 0) > plotH() * 0.58
          const region = (): ChartDataRegion => {
            const left = flipLeft()
            const up = flipUp()
            const anchor: ChartPointAnchor = up
              ? (left ? "bottomRight" : "bottomLeft")
              : (left ? "topRight" : "topLeft")
            return {
              kind: "point",
              x: info()?.hover.dataX ?? 0,
              y: info()?.hover.paneDataY ?? 0,
              anchor,
              offsetX: left ? -12 : 12,
              offsetY: up ? -8 : 8,
            }
          }
          return (
            <Col
              layoutData={region()}
              pointerEvents="none"
              class={chartTooltipVariants({ class: props.class })}
            >
              {props.render
                ? (() => {
                    const current = info()
                    return current ? props.render(current) : null
                  })()
                : (
                  <>
                    <Text
                      text={info()?.formattedX ?? ""}
                      class={chartTooltipTitleVariants()}
                    />
                    <For each={info()?.samples ?? []} itemKey={s => `${s.paneId}:${s.seriesId}`}>
                      {sample => (
                        <Row align="center" gap={6}>
                          <Rect width={7} height={7} style={{ fill: sample.color, radius: 4 }} />
                          <Text
                            text={sample.label}
                            class={chartTooltipLabelVariants()}
                          />
                          <Text
                            text={
                              props.formatY
                                ? (sample.range
                                  ? `${props.formatY(sample.range[0], sample)} – ${props.formatY(sample.range[1], sample)}`
                                  : props.formatY(sample.value, sample))
                                : (sample.formatted ?? sample.value.toFixed(2))
                            }
                            class={chartTooltipValueVariants()}
                          />
                        </Row>
                      )}
                    </For>
                  </>
                )}
            </Col>
          )
        })()}
      </Layout>
    </Show>
  )
}

// ---------------------------------------------------------------------------
// ChartLegend — Interactive multi-subplot legend with series visibility toggle
// ---------------------------------------------------------------------------

export interface ChartLegendProps {
  readonly position?: "top" | "bottom"
  /** Optional filter to show series from only one subplot ID. */
  readonly paneId?: string
  /** Compile-time Tailwind classes overriding the legend bar. */
  readonly class?: ClassValue
  /** SolidJS-style conditional Tailwind class map. */
  readonly classList?: ClassList
}

export function ChartLegend(props: ChartLegendProps = {}): Child {
  const root = useChartRoot()
  const position = () => props.position ?? "top"

  const items = createMemo(() => {
    const all = root.seriesList()
    return props.paneId ? all.filter(item => item.paneId === props.paneId) : all
  })

  return (
    <Row
      layoutRole={position() === "bottom" ? "legend-bottom" : "legend-top"}
      wrap
      padding={{ left: root.gutterLeft(), right: root.gutterRight() }}
      class={chartLegendVariants({ class: props.class })}
    >
      <For each={items()} itemKey={item => item.id}>
        {item => {
          const visible = () => root.isSeriesVisible(item.id)
          const itemPillClass = () => chartLegendItemVariants({ visible: visible() })
          return (
            <Row
              tabIndex={0}
              class={itemPillClass()}
              accessibility={(): AccessibilityProps => ({
                role: "button",
                label: `Toggle ${item.label}`,
                checked: visible(),
                onPress: () => root.toggleSeries(item.id),
              })}
              onClick={() => root.toggleSeries(item.id)}
              onKeyDown={(event: KeyInputEvent) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault()
                  root.toggleSeries(item.id)
                }
              }}
            >
              <Rect width={8} height={8} style={{ fill: item.color, radius: 4 }} />
              <Text
                text={item.label}
                accessibility={false}
                class={itemPillClass()}
              />
            </Row>
          )
        }}
      </For>
    </Row>
  )
}
