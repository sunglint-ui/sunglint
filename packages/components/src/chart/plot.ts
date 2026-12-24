import {
  createLinearScale, signal, untracked,
  type Bounds, type EdgeInsets, type LinearScale, type Point, type ReadonlySignal, type Size,
} from "@sunglint/ui"
import { lowerBound, type ChartColumn, type ChartDomain, type ChartWindow } from "./data"

export const defaultChartInset: Readonly<Required<EdgeInsets>> = Object.freeze({
  top: 12, right: 12, bottom: 24, left: 48,
})

function insetValue(value: number | undefined): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : 0
}

/** Normalize a uniform or per-side chart inset into finite non-negative edges. */
export function resolveChartInset(inset?: number | EdgeInsets): Readonly<Required<EdgeInsets>> {
  if (inset === undefined) return defaultChartInset
  if (typeof inset === "number") {
    const v = insetValue(inset)
    return Object.freeze({ top: v, right: v, bottom: v, left: v })
  }
  return Object.freeze({
    top: insetValue(inset.top),
    right: insetValue(inset.right),
    bottom: insetValue(inset.bottom),
    left: insetValue(inset.left),
  })
}

/** Shared plot geometry and data ↔ pixel coordinate projection for `<Chart>` layers and pointer handlers. */
export interface ChartPlot {
  /** Outer `<Chart>` canvas size in logical CSS px. */
  readonly canvasSize: Readonly<Size>
  /** Resolved plot inset edges inside `<Chart>`. */
  readonly inset: Readonly<Required<EdgeInsets>>
  /** Inset plot rectangle inside `<Chart>` canvas coordinates. */
  readonly bounds: Readonly<Bounds>
  /** Plot width and height (`bounds.width`, `bounds.height`). */
  readonly size: Readonly<Size>
  /** Resolved 1D X window (`extent`, `visible`, `coverage`, `domain`, `slice`). */
  readonly window: ChartWindow
  /** Resolved X domain `[xMin, xMax]`. */
  readonly xDomain: ChartDomain
  /** Resolved Y domain `[yMin, yMax]` (explicit `yDomain` or auto-computed from visible series). */
  readonly yDomain: ChartDomain
  /** Data X ↔ plot-local pixel X scale (`[xMin, xMax]` ↔ `[0, bounds.width]`). */
  readonly xScale: LinearScale
  /** Data Y ↔ plot-local pixel Y scale (`[yMin, yMax]` ↔ `[bounds.height, 0]`). */
  readonly yScale: LinearScale
  /** Convert a data `(x, y)` value into plot-local pixel coordinates. */
  dataToPlot(x: number, y: number): Point
  /** Convert a plot-local pixel point into data `(x, y)` coordinates. */
  plotToData(point: Readonly<Point>): Point
  /** Convert a `<Chart>` canvas-local pixel point (for example `event.position`) into plot-local coordinates. */
  canvasToPlot(point: Readonly<Point>): Point
  /** Convert a `<Chart>` canvas-local pixel point directly into data `(x, y)` coordinates. */
  canvasToData(point: Readonly<Point>): Point
  /** Whether a `<Chart>` canvas-local pixel point lies inside the inset plot area. */
  containsCanvasPoint(point: Readonly<Point>): boolean
  /** Return the nearest sample index in the shared X column for `dataX`, or `-1` when empty or non-finite. */
  nearestIndex(dataX: number): number
}

/** Build a `ChartPlot` from the outer `<Chart>` canvas size, inset, data column, and resolved domains. */
export function buildChartPlot(
  canvasSize: Readonly<Size>,
  inset: Readonly<Required<EdgeInsets>>,
  x: ChartColumn,
  window: ChartWindow,
  yDomain: ChartDomain,
): ChartPlot {
  const width = Math.max(0, canvasSize.width - inset.left - inset.right)
  const height = Math.max(0, canvasSize.height - inset.top - inset.bottom)
  const bounds: Readonly<Bounds> = Object.freeze({ x: inset.left, y: inset.top, width, height })
  const size: Readonly<Size> = Object.freeze({ width, height })
  const xDomain = window.domain
  const xScale = createLinearScale(xDomain, [0, width])
  const yScale = createLinearScale(yDomain, [height, 0])

  const dataToPlot = (dataX: number, dataY: number): Point => ({
    x: xScale.toRange(dataX),
    y: yScale.toRange(dataY),
  })
  const plotToData = (point: Readonly<Point>): Point => ({
    x: xScale.toDomain(point.x),
    y: yScale.toDomain(point.y),
  })
  const canvasToPlot = (point: Readonly<Point>): Point => ({
    x: point.x - bounds.x,
    y: point.y - bounds.y,
  })

  return Object.freeze({
    canvasSize: Object.freeze({ width: canvasSize.width, height: canvasSize.height }),
    inset,
    bounds,
    size,
    window,
    xDomain,
    yDomain,
    xScale,
    yScale,
    dataToPlot,
    plotToData,
    canvasToPlot,
    canvasToData: (point: Readonly<Point>) => plotToData(canvasToPlot(point)),
    containsCanvasPoint: (point: Readonly<Point>) =>
      width > 0 && height > 0 &&
      point.x >= bounds.x && point.x <= bounds.x + width &&
      point.y >= bounds.y && point.y <= bounds.y + height,
    nearestIndex(dataX: number): number {
      const n = x.length
      if (n === 0 || !Number.isFinite(dataX)) return -1
      const i = lowerBound(x, dataX)
      if (i <= 0) return 0
      if (i >= n) return n - 1
      return Math.abs(x[i]! - dataX) < Math.abs(dataX - x[i - 1]!) ? i : i - 1
    },
  })
}

/** Build a `ChartPlot` from an already-inset plot layer's size (used by `drawBackground` / `drawOverlay`). */
export function buildChartPlotFromSize(
  plotSize: Readonly<Size>,
  inset: Readonly<Required<EdgeInsets>>,
  x: ChartColumn,
  window: ChartWindow,
  yDomain: ChartDomain,
): ChartPlot {
  return buildChartPlot(
    { width: plotSize.width + inset.left + inset.right, height: plotSize.height + inset.top + inset.bottom },
    inset, x, window, yDomain,
  )
}

export const attachChartPlot = Symbol("attach chart plot")

export interface ChartPlotBinding {
  publish(plot: ChartPlot | undefined): void
  detach(): void
}

/** Reactive handle for observing a `<Chart>`'s settled plot geometry and coordinate scales via `plotRef`. */
export interface ChartPlotHandle {
  /** Latest settled `ChartPlot`, or `undefined` while detached or unsized. */
  readonly plot: ReadonlySignal<ChartPlot | undefined>
  /** @internal */
  [attachChartPlot](): ChartPlotBinding
}

function samePlot(a: ChartPlot | undefined, b: ChartPlot | undefined): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return a.canvasSize.width === b.canvasSize.width &&
    a.canvasSize.height === b.canvasSize.height &&
    a.bounds.x === b.bounds.x &&
    a.bounds.y === b.bounds.y &&
    a.bounds.width === b.bounds.width &&
    a.bounds.height === b.bounds.height &&
    a.xDomain[0] === b.xDomain[0] &&
    a.xDomain[1] === b.xDomain[1] &&
    a.yDomain[0] === b.yDomain[0] &&
    a.yDomain[1] === b.yDomain[1] &&
    a.window.slice.start === b.window.slice.start &&
    a.window.slice.end === b.window.slice.end
}

/** Create a reactive handle to attach via `plotRef` on `<Chart>`. */
export function createChartPlot(): ChartPlotHandle {
  const plotSignal = signal<ChartPlot | undefined>(undefined)
  let active: object | undefined
  let revision = 0

  return {
    plot: plotSignal,
    [attachChartPlot]() {
      if (active) throw new Error("A chart plot handle can be attached to only one Chart.")
      const connection = active = {}
      const token = ++revision
      return {
        publish(next) {
          if (active !== connection) return
          if (!samePlot(untracked(() => plotSignal.get()), next)) plotSignal.set(next)
        },
        detach() {
          if (active !== connection) return
          active = undefined
          if (revision === token && untracked(() => plotSignal.get()) !== undefined) plotSignal.set(undefined)
        },
      }
    },
  }
}
