import {
  defineLayoutProtocol,
  type Bounds, type LayoutMeasurement, type LayoutProtocol, type Size,
} from "@sunglint/ui"
import type { ChartDomain } from "./data"
import type { ChartScale } from "./scale"

export type ChartPointAnchor =
  | "center"
  | "top"
  | "bottom"
  | "left"
  | "right"
  | "topLeft"
  | "topRight"
  | "bottomLeft"
  | "bottomRight"

/**
 * Declarative data-space placement attached via `layoutData` to children of `<ChartDataLayout>`.
 * Every variant projects data coordinates into pixel `Bounds` so regions become real interactive Sunglint views.
 */
export type ChartDataRegion =
  | { readonly kind: "rangeX"; readonly x: ChartDomain; readonly insetY?: number; readonly minWidth?: number }
  | { readonly kind: "rangeY"; readonly y: ChartDomain; readonly insetX?: number; readonly minHeight?: number }
  | { readonly kind: "rect"; readonly x: ChartDomain; readonly y: ChartDomain; readonly minWidth?: number; readonly minHeight?: number }
  | { readonly kind: "lineX"; readonly x: number; readonly hitWidth?: number }
  | { readonly kind: "lineY"; readonly y: number; readonly hitHeight?: number }
  | {
      readonly kind: "point"
      readonly x: number
      readonly y: number
      readonly anchor?: ChartPointAnchor
      readonly offsetX?: number
      readonly offsetY?: number
    }
  | { readonly kind: "fill" }

export interface ProjectedDataRegion extends Bounds {
  /** False when the data interval or point falls completely outside the visible plot area. */
  readonly visible: boolean
}

function isChartDataRegion(value: unknown): value is ChartDataRegion {
  return typeof value === "object" && value !== null && "kind" in value
}

function projectSpan(
  scale: ChartScale,
  interval: ChartDomain,
  minSize: number,
  maxExtent: number,
): { start: number; size: number; visible: boolean } {
  const r0 = scale.toRange(interval[0])
  const r1 = scale.toRange(interval[1])
  if (!Number.isFinite(r0) || !Number.isFinite(r1)) {
    return { start: 0, size: 0, visible: false }
  }
  const rawStart = Math.min(r0, r1)
  const rawEnd = Math.max(r0, r1)
  const rawSize = rawEnd - rawStart
  const size = Math.max(minSize, rawSize)
  const start = size > rawSize ? (rawStart + rawEnd - size) * 0.5 : rawStart
  const visible = maxExtent > 0 && start + size > 0 && start < maxExtent
  return { start, size, visible }
}

function anchorOffset(anchor: ChartPointAnchor, size: Readonly<Size>): { dx: number; dy: number } {
  switch (anchor) {
    case "topLeft": return { dx: 0, dy: 0 }
    case "top": return { dx: -size.width * 0.5, dy: 0 }
    case "topRight": return { dx: -size.width, dy: 0 }
    case "left": return { dx: 0, dy: -size.height * 0.5 }
    case "right": return { dx: -size.width, dy: -size.height * 0.5 }
    case "bottomLeft": return { dx: 0, dy: -size.height }
    case "bottom": return { dx: -size.width * 0.5, dy: -size.height }
    case "bottomRight": return { dx: -size.width, dy: -size.height }
    default: return { dx: -size.width * 0.5, dy: -size.height * 0.5 }
  }
}

/** Pure projection from a data-space `ChartDataRegion` into plot-local pixel `Bounds`. */
export function projectDataRegion(
  region: ChartDataRegion,
  xScale: ChartScale,
  yScale: ChartScale,
  plotSize: Readonly<Size>,
  measuredSize: Readonly<Size> = { width: 0, height: 0 },
): ProjectedDataRegion {
  const pw = Math.max(0, plotSize.width)
  const ph = Math.max(0, plotSize.height)
  switch (region.kind) {
    case "fill":
      return { x: 0, y: 0, width: pw, height: ph, visible: pw > 0 && ph > 0 }
    case "rangeX": {
      const span = projectSpan(xScale, region.x, region.minWidth ?? 0, pw)
      const inset = Math.max(0, region.insetY ?? 0)
      const h = Math.max(0, ph - inset * 2)
      return { x: span.start, y: inset, width: span.size, height: h, visible: span.visible && h > 0 }
    }
    case "rangeY": {
      const span = projectSpan(yScale, region.y, region.minHeight ?? 0, ph)
      const inset = Math.max(0, region.insetX ?? 0)
      const w = Math.max(0, pw - inset * 2)
      return { x: inset, y: span.start, width: w, height: span.size, visible: span.visible && w > 0 }
    }
    case "rect": {
      const sx = projectSpan(xScale, region.x, region.minWidth ?? 0, pw)
      const sy = projectSpan(yScale, region.y, region.minHeight ?? 0, ph)
      return { x: sx.start, y: sy.start, width: sx.size, height: sy.size, visible: sx.visible && sy.visible }
    }
    case "lineX": {
      const px = xScale.toRange(region.x)
      const hitW = Math.max(1, region.hitWidth ?? 12)
      if (!Number.isFinite(px)) return { x: 0, y: 0, width: hitW, height: ph, visible: false }
      const x = px - hitW * 0.5
      return { x, y: 0, width: hitW, height: ph, visible: pw > 0 && ph > 0 && x + hitW > 0 && x < pw }
    }
    case "lineY": {
      const py = yScale.toRange(region.y)
      const hitH = Math.max(1, region.hitHeight ?? 12)
      if (!Number.isFinite(py)) return { x: 0, y: 0, width: pw, height: hitH, visible: false }
      const y = py - hitH * 0.5
      return { x: 0, y, width: pw, height: hitH, visible: pw > 0 && ph > 0 && y + hitH > 0 && y < ph }
    }
    case "point": {
      const px = xScale.toRange(region.x)
      const py = yScale.toRange(region.y)
      if (!Number.isFinite(px) || !Number.isFinite(py)) {
        return { x: 0, y: 0, width: measuredSize.width, height: measuredSize.height, visible: false }
      }
      const { dx, dy } = anchorOffset(region.anchor ?? "center", measuredSize)
      const x = px + dx + (region.offsetX ?? 0)
      const y = py + dy + (region.offsetY ?? 0)
      const visible = pw > 0 && ph > 0 && px >= -measuredSize.width && px <= pw + measuredSize.width &&
        py >= -measuredSize.height && py <= ph + measuredSize.height
      return { x, y, width: measuredSize.width, height: measuredSize.height, visible }
    }
  }
}

export interface ChartDataLayoutOptions {
  /** Build an X scale for the given plot width. */
  readonly xScale: (plotWidth: number) => ChartScale
  /** Build a Y scale for the given plot height. */
  readonly yScale: (plotHeight: number) => ChartScale
  /** Natural height when unconstrained vertically (default `0`, letting the parent subplot assign height). */
  readonly naturalHeight?: number
}

export interface ChartDataLayoutResult {
  readonly size: Readonly<Size>
  readonly xScale: ChartScale
  readonly yScale: ChartScale
}

const OFFSCREEN_POS = -100_000

/**
 * Custom `LayoutProtocol` mapping declarative data-space `ChartDataRegion` children directly into
 * interactive plot-local Sunglint views (brushes, reference areas, draggable thresholds, markers, bars).
 */
export function createChartDataLayout(options: ChartDataLayoutOptions): LayoutProtocol<ChartDataLayoutResult> {
  return defineLayoutProtocol<ChartDataLayoutResult>({
    measure(width, children) {
      const pw = Math.max(0, width)
      const xs = options.xScale(pw)
      const entries: { readonly region: ChartDataRegion; readonly measured: LayoutMeasurement }[] = []

      for (let i = 0; i < children.length; i++) {
        const child = children[i]!
        const region: ChartDataRegion = isChartDataRegion(child.layoutData) ? child.layoutData : { kind: "fill" }
        let assignedWidth: number
        switch (region.kind) {
          case "rangeX":
          case "rect": {
            const span = projectSpan(xs, region.x, region.minWidth ?? 0, pw)
            assignedWidth = span.visible ? Math.max(0, span.size) : 0
            break
          }
          case "lineX":
            assignedWidth = Math.max(1, region.hitWidth ?? 12)
            break
          case "rangeY":
            assignedWidth = Math.max(0, pw - Math.max(0, region.insetX ?? 0) * 2)
            break
          case "lineY":
          case "fill":
            assignedWidth = pw
            break
          case "point": {
            const maxW = child.maxWidth !== undefined ? Math.min(pw, child.maxWidth) : pw
            assignedWidth = Math.max(0, Math.min(maxW, Math.max(child.minWidth ?? 0, child.idealWidth)))
            break
          }
        }
        const measured = child.measure(assignedWidth)
        entries.push({ region, measured })
      }

      return {
        height: options.naturalHeight ?? 0,
        place(placement, placeChild) {
          const finalW = Math.max(0, placement.size.width)
          const finalH = Math.max(0, placement.size.height)
          const finalX = options.xScale(finalW)
          const finalY = options.yScale(finalH)
          for (let i = 0; i < entries.length; i++) {
            const { region, measured } = entries[i]!
            const box = projectDataRegion(region, finalX, finalY, placement.size, measured)
            if (!box.visible) {
              placeChild(measured, { x: OFFSCREEN_POS, y: OFFSCREEN_POS, height: 0 })
            } else {
              placeChild(measured, { x: box.x, y: box.y, height: box.height })
            }
          }
          return { size: placement.size, xScale: finalX, yScale: finalY }
        },
      }
    },
  })
}

export interface ChartSubplotLayoutData {
  readonly id?: string
  /** Relative vertical flex weight among subplots (default `1`). */
  readonly weight?: number
  /** Optional explicit fixed height in CSS px (overrides weight distribution). */
  readonly height?: number
  /** Minimum height in CSS px when distributed by weight (default `72`). */
  readonly minHeight?: number
}

export interface ChartStackLayoutOptions {
  /** Vertical gap between adjacent subplots in CSS px (default `8`). */
  readonly paneGap?: () => number
  /** Vertical gap between top/bottom chrome bands and subplots (default `4`). */
  readonly chromeGap?: () => number
}

export interface ChartStackLayoutResult {
  readonly size: Readonly<Size>
  readonly subplots: readonly { readonly id?: string; readonly bounds: Readonly<Bounds> }[]
}

function readSubplotData(data: unknown): ChartSubplotLayoutData {
  if (typeof data === "object" && data !== null) return data as ChartSubplotLayoutData
  return {}
}

/**
 * Custom `LayoutProtocol` for `<ChartRoot>`: stacks optional top chrome (legend / top X axis),
 * one or more weighted `<ChartSubplot>` panes, and optional bottom chrome (shared X axis / legend / minimap).
 */
export function createChartStackLayout(options: ChartStackLayoutOptions = {}): LayoutProtocol<ChartStackLayoutResult> {
  return defineLayoutProtocol<ChartStackLayoutResult>({
    measure(width, children) {
      const paneGap = Math.max(0, options.paneGap?.() ?? 8)
      const chromeGap = Math.max(0, options.chromeGap?.() ?? 4)
      const top: LayoutMeasurement[] = []
      const subplots: { readonly data: ChartSubplotLayoutData; readonly measured: LayoutMeasurement }[] = []
      const bottom: LayoutMeasurement[] = []

      for (let i = 0; i < children.length; i++) {
        const child = children[i]!
        const role = child.layoutRole
        const measured = child.measure(width)
        if (role === "legend-top" || role === "x-axis-top" || role === "header") {
          top.push(measured)
        } else if (role === "x-axis-bottom" || role === "legend-bottom" || role === "minimap" || role === "footer") {
          bottom.push(measured)
        } else {
          subplots.push({ data: readSubplotData(child.layoutData), measured })
        }
      }

      let naturalHeight = 0
      for (const m of top) naturalHeight += m.height + chromeGap
      for (let i = 0; i < subplots.length; i++) {
        const { data, measured } = subplots[i]!
        const h = data.height ?? Math.max(data.minHeight ?? 96, measured.height > 0 ? measured.height : 160)
        naturalHeight += h + (i > 0 ? paneGap : 0)
      }
      for (const m of bottom) naturalHeight += chromeGap + m.height

      return {
        height: naturalHeight,
        place(placement, placeChild) {
          const totalH = Math.max(0, placement.size.height)
          let chromeH = 0
          for (const m of top) chromeH += m.height + chromeGap
          for (const m of bottom) chromeH += chromeGap + m.height
          const interPaneGap = subplots.length > 1 ? paneGap * (subplots.length - 1) : 0
          const availableForPanes = Math.max(0, totalH - chromeH - interPaneGap)

          // Distribute available vertical height: fixed-height panes first, weighted panes share the remainder.
          const paneHeights = new Array<number>(subplots.length).fill(0)
          let fixedSum = 0
          let flexWeightSum = 0
          for (let i = 0; i < subplots.length; i++) {
            const { data } = subplots[i]!
            if (data.height !== undefined && Number.isFinite(data.height) && data.height >= 0) {
              paneHeights[i] = data.height
              fixedSum += data.height
            } else {
              flexWeightSum += Math.max(0.05, data.weight ?? 1)
            }
          }
          const flexAvailable = Math.max(0, availableForPanes - fixedSum)
          if (flexWeightSum > 0) {
            let assignedFlex = 0
            const flexIndices: number[] = []
            for (let i = 0; i < subplots.length; i++) {
              if (subplots[i]!.data.height === undefined) flexIndices.push(i)
            }
            for (let k = 0; k < flexIndices.length; k++) {
              const idx = flexIndices[k]!
              const { data } = subplots[idx]!
              const w = Math.max(0.05, data.weight ?? 1)
              const h = k === flexIndices.length - 1
                ? Math.max(0, flexAvailable - assignedFlex)
                : Math.floor((flexAvailable * w) / flexWeightSum)
              paneHeights[idx] = Math.max(0, h)
              assignedFlex += paneHeights[idx]!
            }
          }

          let y = 0
          for (const m of top) {
            placeChild(m, { x: 0, y, height: m.height })
            y += m.height + chromeGap
          }

          const settledSubplots: { readonly id?: string; readonly bounds: Readonly<Bounds> }[] = []
          for (let i = 0; i < subplots.length; i++) {
            const { data, measured } = subplots[i]!
            const h = paneHeights[i]!
            placeChild(measured, { x: 0, y, height: h })
            settledSubplots.push({ id: data.id, bounds: { x: 0, y, width: placement.size.width, height: h } })
            y += h + (i + 1 < subplots.length ? paneGap : 0)
          }

          for (const m of bottom) {
            y += chromeGap
            placeChild(m, { x: 0, y, height: m.height })
            y += m.height
          }

          return { size: placement.size, subplots: settledSubplots }
        },
      }
    },
  })
}

export interface SubplotFrameLayoutOptions {
  /** Shared left Y-axis gutter width across all subplots in the `<ChartRoot>`. */
  readonly gutterLeft: () => number
  /** Shared right Y-axis gutter width across all subplots in the `<ChartRoot>`. */
  readonly gutterRight: () => number
  /** Top plot inset inside this subplot (default `6`). */
  readonly plotTopInset?: number
  /** Bottom plot inset inside this subplot (default `6`). */
  readonly plotBottomInset?: number
}

export interface SubplotFrameLayoutResult {
  readonly size: Readonly<Size>
  readonly plotBounds: Readonly<Bounds>
}

/**
 * Custom `LayoutProtocol` for `<ChartSubplot>`: aligns left/right Y axes to the `<ChartRoot>`'s shared
 * horizontal gutters and assigns the exact remaining rectangle to the subplot's plot area and optional X axis.
 */
export function createSubplotFrameLayout(options: SubplotFrameLayoutOptions): LayoutProtocol<SubplotFrameLayoutResult> {
  return defineLayoutProtocol<SubplotFrameLayoutResult>({
    measure(width, children) {
      const leftGutter = Math.max(0, Math.round(options.gutterLeft()))
      const rightGutter = Math.max(0, Math.round(options.gutterRight()))
      const plotW = Math.max(0, width - leftGutter - rightGutter)

      let header: LayoutMeasurement | undefined
      let xAxisTop: LayoutMeasurement | undefined
      let xAxisBottom: LayoutMeasurement | undefined
      let yAxisLeft: LayoutMeasurement | undefined
      let yAxisRight: LayoutMeasurement | undefined
      const plots: LayoutMeasurement[] = []

      for (let i = 0; i < children.length; i++) {
        const child = children[i]!
        switch (child.layoutRole) {
          case "header":
            header = child.measure(width)
            break
          case "x-axis-top":
            xAxisTop = child.measure(plotW)
            break
          case "x-axis-bottom":
            xAxisBottom = child.measure(plotW)
            break
          case "y-axis-left":
            yAxisLeft = child.measure(leftGutter)
            break
          case "y-axis-right":
            yAxisRight = child.measure(rightGutter)
            break
          default:
            plots.push(child.measure(plotW))
            break
        }
      }

      const chromeH = (header?.height ?? 0) + (xAxisTop?.height ?? 0) + (xAxisBottom?.height ?? 0)
      let plotNaturalH = 0
      for (const p of plots) plotNaturalH = Math.max(plotNaturalH, p.height)

      return {
        height: chromeH + Math.max(72, plotNaturalH),
        place(placement, placeChild) {
          const totalW = Math.max(0, placement.size.width)
          const totalH = Math.max(0, placement.size.height)
          const finalPlotW = Math.max(0, totalW - leftGutter - rightGutter)
          const topPad = Math.max(0, options.plotTopInset ?? 6)
          const botPad = Math.max(0, options.plotBottomInset ?? 6)

          let y = 0
          if (header) {
            placeChild(header, { x: 0, y, height: header.height })
            y += header.height
          }
          if (xAxisTop) {
            placeChild(xAxisTop, { x: leftGutter, y, height: xAxisTop.height })
            y += xAxisTop.height
          }
          const bottomH = xAxisBottom?.height ?? 0
          const bandH = Math.max(0, totalH - y - bottomH)
          const plotY = y + topPad
          const plotH = Math.max(0, bandH - topPad - botPad)

          if (yAxisLeft) placeChild(yAxisLeft, { x: 0, y: plotY, height: plotH })
          if (yAxisRight) placeChild(yAxisRight, { x: leftGutter + finalPlotW, y: plotY, height: plotH })
          for (const p of plots) placeChild(p, { x: leftGutter, y: plotY, height: plotH })
          if (xAxisBottom) placeChild(xAxisBottom, { x: leftGutter, y: y + bandH, height: bottomH })

          return {
            size: placement.size,
            plotBounds: { x: leftGutter, y: plotY, width: finalPlotW, height: plotH },
          }
        },
      }
    },
  })
}
