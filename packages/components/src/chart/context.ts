import { createContext, useContext, type PaintColor, type ScaleZoomOptions, type Size } from "@sunglint/ui"
import type { ChartColumn, ChartDomain, ChartSeries } from "./data"
import type { ChartScale, ChartScaleOptions } from "./scale"

export type ChartSeriesKind = ChartSeries["kind"] | "bar" | "scatter" | "candlestick"

export type ChartYAxisSide = "left" | "right"

export interface ChartHoverState {
  /** Synchronized hovered data-space X coordinate across all subplots. */
  readonly dataX: number
  /** ID of the subplot directly under the pointer. */
  readonly activePaneId: string
  /** Hovered data-space Y coordinate inside `activePaneId`. */
  readonly paneDataY: number
  /** Plot-local pointer X in CSS px inside `activePaneId`. */
  readonly plotX: number
  /** Plot-local pointer Y in CSS px inside `activePaneId`. */
  readonly plotY: number
  /** Nearest sample index in the active X column, or `-1` when unavailable. */
  readonly sampleIndex: number
}

export interface ChartSeriesMeta {
  readonly id: string
  readonly label: string
  readonly color: PaintColor
  readonly paneId: string
  readonly kind: ChartSeriesKind
}

export interface ChartPointSample {
  readonly paneId: string
  readonly paneTitle?: string
  readonly seriesId: string
  readonly label: string
  readonly color: PaintColor
  readonly value: number
  /** Optional lower/upper range `[yMin, yMax]` for band/interval series. */
  readonly range?: readonly [number, number]
  /** Optional custom display string (e.g. OHLC summary for candlesticks or band range). */
  readonly formatted?: string
  /** Optional data-space X coordinate for crosshair snap highlight. */
  readonly snapX?: number
  /** Optional data-space Y coordinate for crosshair snap highlight. */
  readonly snapY?: number
  /** Which Y-axis scale (`"left"` or `"right"`) this sample belongs to. Defaults to `"left"`. */
  readonly yAxis?: ChartYAxisSide
}

export interface ChartPlotClickEvent {
  readonly dataX: number
  readonly dataY: number
  readonly plotX: number
  readonly plotY: number
  readonly plotWidth: number
  readonly plotHeight: number
}

export type ChartSeriesSampler = (
  dataX: number,
  paneDataY: number,
  isActivePane: boolean,
) => readonly ChartPointSample[]

export interface ChartSubplotSnapshot {
  readonly id: string
  readonly title?: string
  readonly x?: ChartColumn
  readonly series: readonly ChartSeries[]
  readonly yDomain: ChartDomain
  readonly sampleAt: (dataX: number, paneDataY: number, isActivePane: boolean) => readonly ChartPointSample[]
}

export interface ChartRootContextValue {
  readonly x: () => ChartColumn | undefined
  readonly xDomain: () => ChartDomain
  readonly setXDomain: (next: ChartDomain) => void
  readonly xBounds: () => ChartDomain | undefined
  readonly xScaleOptions: () => ChartScaleOptions
  readonly xZoomOptions: () => ScaleZoomOptions
  readonly xScaleForWidth: (plotWidth: number) => ChartScale
  readonly hover: () => ChartHoverState | undefined
  readonly setHover: (next: ChartHoverState | undefined) => void
  readonly gutterLeft: () => number
  readonly gutterRight: () => number
  readonly setGutter: (key: string, side: "left" | "right", width: number) => void
  readonly removeGutter: (key: string, side: "left" | "right") => void
  readonly rootWidth: () => number
  readonly setRootWidth: (width: number) => void
  readonly hiddenSeries: () => ReadonlySet<string>
  readonly isSeriesVisible: (id: string) => boolean
  readonly toggleSeries: (id: string) => void
  readonly registerSeries: (ownerKey: string, items: readonly ChartSeriesMeta[]) => () => void
  readonly seriesList: () => readonly ChartSeriesMeta[]
  readonly registerSubplot: (id: string, read: () => ChartSubplotSnapshot) => () => void
  readonly subplots: () => readonly ChartSubplotSnapshot[]
}

export interface ChartSubplotContextValue {
  readonly id: string
  readonly title: () => string | undefined
  readonly x: () => ChartColumn | undefined
  readonly yDomain: () => ChartDomain
  readonly setYDomain: (next: ChartDomain) => void
  readonly setAutoYDomain: (next: ChartDomain) => void
  readonly rightYDomain: () => ChartDomain
  readonly setRightYDomain: (next: ChartDomain) => void
  readonly hasRightYAxis: () => boolean
  readonly yDomainForAxis: (axis?: ChartYAxisSide) => ChartDomain
  readonly registerDomainContribution: (
    key: string,
    domain: ChartDomain | undefined,
    axis?: ChartYAxisSide,
  ) => () => void
  readonly registerSampler: (key: string, sampler: ChartSeriesSampler) => () => void
  readonly registerPlotClick: (key: string, listener: (event: ChartPlotClickEvent) => void) => () => void
  readonly yScaleOptions: () => ChartScaleOptions
  readonly rightYScaleOptions: () => ChartScaleOptions
  readonly yScaleOptionsForAxis: (axis?: ChartYAxisSide) => ChartScaleOptions
  readonly plotSize: () => Readonly<Size>
  readonly xScale: () => ChartScale
  readonly yScale: () => ChartScale
  readonly xScaleForWidth: (width: number) => ChartScale
  readonly yScaleForHeight: (height: number, axis?: ChartYAxisSide) => ChartScale
  readonly rightYScaleForHeight: (height: number) => ChartScale
  readonly setSeriesSnapshot: (x: ChartColumn | undefined, series: readonly ChartSeries[]) => void
}

export const ChartRootContext = createContext<ChartRootContextValue | undefined>(undefined)
export const ChartSubplotContext = createContext<ChartSubplotContextValue | undefined>(undefined)

/** Read the enclosing `<ChartRoot>` context (throws if used outside `<ChartRoot>`). */
export function useChartRoot(): ChartRootContextValue {
  const ctx = useContext(ChartRootContext)
  if (!ctx) throw new Error("Chart components must be rendered inside <ChartRoot>.")
  return ctx
}

/** Read the enclosing `<ChartSubplot>` context (throws if used outside `<ChartSubplot>`). */
export function useChartSubplot(): ChartSubplotContextValue {
  const ctx = useContext(ChartSubplotContext)
  if (!ctx) throw new Error("Subplot components must be rendered inside <ChartSubplot>.")
  return ctx
}

/** Optional variant returning `undefined` when used at `<ChartRoot>` level (e.g. shared `<ChartXAxis>`). */
export function useOptionalChartSubplot(): ChartSubplotContextValue | undefined {
  return useContext(ChartSubplotContext)
}
