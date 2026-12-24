import { alignedScroll, clampScroll, type ScrollAlignment, type ScrollRequest } from "../runtime/scroll"
import { batch, Observation, signal, untracked, type ReadonlySignal } from "../runtime/reactive"
import type { HostNode } from "../runtime/tree-nodes"
import type { Bounds, EdgeInsets, Point, ScrollAxis, Size, ViewId } from "../runtime/views"
import type { ResolvedSizeLimits } from "./values"
import {
  assertMaxOvercoverage, coversViewport, coversWindow, defineHostLayout, innerScrollWindow, intersectContent,
  sameBounds, visibleScrollWindow,
  type LayoutContext, type LayoutCoverage, type LayoutProtocol, type LayoutViewportResult, type LayoutViewportReuse, type LayoutWindow, type ScrollWindow,
} from "./protocol"

export interface LayoutChild extends Readonly<ResolvedSizeLimits> {
  /** The direct child's view ID, when provided. */
  readonly id?: ViewId
  /** Semantic role supplied via `layoutRole` for classifying direct children. */
  readonly layoutRole?: string
  /** Arbitrary metadata supplied via `layoutData` for custom layout protocols. */
  readonly layoutData?: unknown
  readonly idealWidth: number
}

declare const measuredChild: unique symbol

export interface LayoutMeasurement extends Readonly<Size> {
  readonly [measuredChild]: true
}

export interface LayoutMeasurable extends LayoutChild {
  /** Measure this child once at its assigned width. */
  measure(width: number): LayoutMeasurement
}

type PlaceChild = (child: LayoutMeasurement, position: Readonly<Point & { height?: number }>) => void

export type LayoutViewportRequest =
  | Readonly<{ kind: "id"; id: ViewId; align: ScrollAlignment }>
  | Readonly<{ kind: "edge"; edge: "start" | "end" }>
  | Readonly<{ kind: "rect"; rect: Readonly<Bounds>; align: ScrollAlignment }>
  | Readonly<{ kind: "offset"; x?: number; y?: number }>

export interface LayoutViewport {
  /** The viewport rectangle in inner content coordinates (the same space as `coverage` and `placeChild`). Its origin may be negative while container padding is visible. */
  readonly visible: LayoutWindow["visible"]
  /** Inner container width in CSS px (excluding padding), or the supplied visible width for `Layout`. */
  readonly width: number
  /** Inner container height in CSS px (excluding padding), or the supplied visible height for `Layout`. */
  readonly height: number
  /** Horizontal scroll offset in CSS px for `ScrollView`, or `visible.x` for `Layout`. */
  readonly offsetX: number
  /** Vertical scroll offset in CSS px for `ScrollView`, or `visible.y` for `Layout`. */
  readonly offsetY: number
  /** Enabled scroll axes on `ScrollView`. `Layout` reports `"both"`. */
  readonly axis: ScrollAxis
  /** True when the `ScrollView` is configured with `anchor="end"`. */
  readonly followEnd: boolean
  /** Pending programmatic scroll request from `ScrollController`, if any. */
  readonly request?: LayoutViewportRequest
  /** Container padding in CSS px. */
  readonly padding?: Readonly<Required<EdgeInsets>>
}

/** Extra margin around a resolved viewport rectangle to include in `coverage`. */
export type ViewportOverscan = number | Readonly<Partial<Point>> | Readonly<EdgeInsets>

export interface ResolveViewportWindowOptions {
  /** Total inner content extent (excluding container padding). Omit for unbounded camera/canvas viewports. */
  readonly extent?: Readonly<Size>
  /** Extra margin around the settled visible rectangle to include in `coverage` (in content coordinates). */
  readonly overscan?: ViewportOverscan
  /** Target rectangle in inner content coordinates for resolving a `viewport.request` of kind `"id"`. */
  readonly target?: Readonly<Bounds>
}

export interface ResolvedViewportWindow {
  /** Inner content extent when bounded, or `undefined` for an unbounded viewport. */
  readonly extent?: Readonly<Size>
  /** Settled visible rectangle in inner content coordinates. */
  readonly visible: Readonly<Bounds>
  /** Prepared reusable coverage in inner content coordinates, expanded by `overscan` and clamped to `extent` when bounded. */
  readonly coverage: Readonly<Bounds>
  /** Settled horizontal scroll offset in CSS px (or `visible.x` when unbounded). */
  readonly offsetX: number
  /** Settled vertical scroll offset in CSS px (or `visible.y` when unbounded). */
  readonly offsetY: number
  /** True when `viewport.request` was resolved (`edge`, or `id` with a `target`). */
  readonly handledRequest: boolean
}

const zeroEdgeInsets: Readonly<Required<EdgeInsets>> = Object.freeze({ top: 0, right: 0, bottom: 0, left: 0 })

function viewportPadding(padding: HostNode["padding"]): Readonly<Required<EdgeInsets>> {
  if (padding.horizontal === 0 && padding.vertical === 0) return zeroEdgeInsets
  return Object.freeze({
    top: padding.top,
    right: Math.max(0, padding.horizontal - padding.left),
    bottom: Math.max(0, padding.vertical - padding.top),
    left: padding.left,
  })
}

function resolveOverscan(overscan: ViewportOverscan | undefined): Readonly<Required<EdgeInsets>> {
  if (overscan === undefined) return zeroEdgeInsets
  if (typeof overscan === "number") {
    const value = dimension(overscan, "overscan")
    return { top: value, right: value, bottom: value, left: value }
  }
  if ("x" in overscan || "y" in overscan) {
    const x = dimension(overscan.x ?? 0, "overscan x")
    const y = dimension(overscan.y ?? 0, "overscan y")
    return { top: y, right: x, bottom: y, left: x }
  }
  const edges = overscan as Readonly<EdgeInsets>
  return {
    top: dimension(edges.top ?? 0, "overscan top"),
    right: dimension(edges.right ?? 0, "overscan right"),
    bottom: dimension(edges.bottom ?? 0, "overscan bottom"),
    left: dimension(edges.left ?? 0, "overscan left"),
  }
}

/**
 * Resolve a scroll or camera viewport request, clamp offsets, and expand a reusable coverage window.
 * Pass the returned object to `LayoutPlan.window` to forward its extent, coverage, offsets, and request status.
 */
export function resolveViewportWindow(
  viewport: LayoutViewport,
  options: ResolveViewportWindowOptions & { readonly extent: Readonly<Size> },
): ResolvedViewportWindow & { readonly extent: Readonly<Size> }
export function resolveViewportWindow(
  viewport: LayoutViewport,
  options?: ResolveViewportWindowOptions,
): ResolvedViewportWindow
export function resolveViewportWindow(
  viewport: LayoutViewport,
  options: ResolveViewportWindowOptions = {},
): ResolvedViewportWindow {
  const { extent, target } = options
  const overscan = resolveOverscan(options.overscan)
  if (target) {
    if (!Number.isFinite(target.x) || !Number.isFinite(target.y)) {
      throw new RangeError("Layout target coordinates must be finite.")
    }
    dimension(target.width, "target width")
    dimension(target.height, "target height")
  }
  if (!extent) {
    const { visible } = viewport
    const coverage: Bounds = {
      x: visible.x - overscan.left,
      y: visible.y - overscan.top,
      width: visible.width + overscan.left + overscan.right,
      height: visible.height + overscan.top + overscan.bottom,
    }
    return { visible, coverage, offsetX: visible.x, offsetY: visible.y, handledRequest: false }
  }

  const extentWidth = dimension(extent.width, "extent width")
  const extentHeight = dimension(extent.height, "extent height")
  const normalizedExtent: Size = { width: extentWidth, height: extentHeight }
  const { visible, request, axis } = viewport
  const padLeft = viewport.padding?.left ?? (viewport.offsetX - visible.x)
  const padTop = viewport.padding?.top ?? (viewport.offsetY - visible.y)

  const resolveAxis = (
    position: number, innerSize: number, total: number,
    targetStart: number, targetSize: number,
    rectStart: number, rectSize: number,
    requestedOffset: number | undefined,
  ): number => {
    const max = Math.max(0, total - innerSize)
    let next = position
    if (request?.kind === "edge") next = request.edge === "start" ? 0 : max
    else if (request?.kind === "rect") next = alignedScroll(request.align, rectStart, rectSize, innerSize, position)
    else if (request?.kind === "offset") next = requestedOffset ?? position
    else if (request?.kind === "id" && target) next = alignedScroll(request.align, targetStart, targetSize, innerSize, position)
    return clampScroll(next, max)
  }

  const offsetX = axis === "vertical"
    ? 0
    : resolveAxis(
      viewport.offsetX, viewport.width, extentWidth,
      target?.x ?? 0, target?.width ?? 0,
      request?.kind === "rect" ? request.rect.x : 0, request?.kind === "rect" ? request.rect.width : 0,
      request?.kind === "offset" ? request.x : undefined,
    )
  const offsetY = axis === "horizontal"
    ? 0
    : resolveAxis(
      viewport.offsetY, viewport.height, extentHeight,
      target?.y ?? 0, target?.height ?? 0,
      request?.kind === "rect" ? request.rect.y : 0, request?.kind === "rect" ? request.rect.height : 0,
      request?.kind === "offset" ? request.y : undefined,
    )
  const innerX = axis === "vertical" ? visible.x : offsetX - padLeft
  const innerY = axis === "horizontal" ? visible.y : offsetY - padTop

  const settledVisible = intersectContent(
    { x: innerX, y: innerY, width: visible.width, height: visible.height },
    normalizedExtent,
  )

  let coverageX = 0
  let coverageWidth = extentWidth
  if (axis !== "vertical") {
    coverageX = Math.max(0, innerX - overscan.left)
    const right = Math.min(extentWidth, innerX + visible.width + overscan.right)
    coverageWidth = Math.max(0, right - coverageX)
  }
  let coverageY = 0
  let coverageHeight = extentHeight
  if (axis !== "horizontal") {
    coverageY = Math.max(0, innerY - overscan.top)
    const bottom = Math.min(extentHeight, innerY + visible.height + overscan.bottom)
    coverageHeight = Math.max(0, bottom - coverageY)
  }

  return {
    extent: normalizedExtent,
    visible: settledVisible,
    coverage: { x: coverageX, y: coverageY, width: coverageWidth, height: coverageHeight },
    offsetX,
    offsetY,
    handledRequest: request?.kind === "edge" || request?.kind === "rect" || request?.kind === "offset" ||
      (request?.kind === "id" && target !== undefined),
  }
}

export interface LayoutPlacement {
  /** The allocated inner size of the container. */
  readonly size: Readonly<Size>
  /** The inner extent of all content, including content outside a scroll viewport. */
  readonly extent: Readonly<Size>
  /** Present when the placement was prepared for a viewport. */
  readonly viewport?: LayoutViewport
  /** The settled content window, excluding padding. An unbounded camera has no extent. */
  readonly window?: LayoutWindow<Bounds, Bounds | undefined>
}

interface LayoutPlanBase<Result = void> {
  /** Optional resolved viewport window from `resolveViewportWindow()`. Supplies defaults for `width`, `height`, `coverage`, `offsetX`, `offsetY`, and `handledRequest`. */
  readonly window?: ResolvedViewportWindow
  /** Optional total scrollable content width (excluding padding) in a scroll or viewport layout. */
  readonly width?: number
  /** Reusable viewport window in inner content coordinates. Single-axis scroll views may omit the non-scrolling axis. Defaults to `window.coverage` or the viewport used for this measurement. */
  readonly coverage?: LayoutCoverage
  /** Optional floating content origin in content coordinates (for example `{ x: coverage.x, y: coverage.y }`). Child placements are interpreted relative to this origin and shifted by `origin - visible` (or `origin - scrollOffset`) in float64. */
  readonly origin?: Readonly<Point>
  /** Optional adjusted horizontal scroll offset in CSS px for a ScrollView. */
  readonly offsetX?: number
  /** Optional adjusted vertical scroll offset in CSS px for a ScrollView. */
  readonly offsetY?: number
  /** Mark `viewport.request` as handled so the scroll manager does not retry it against mounted descendants. */
  readonly handledRequest?: boolean
  /** Place the measured children relative to the content area's top-left corner (or `origin` when provided). */
  place(placement: LayoutPlacement, placeChild: PlaceChild): Result
}

export type LayoutPlan<Result = void> =
  | (LayoutPlanBase<Result> & {
      /** The natural height for the assigned content width (or total scrollable content height in a viewport layout). */
      readonly height: number
    })
  | (LayoutPlanBase<Result> & {
      /** Resolved bounded viewport window providing `extent.height` (and `extent.width`). */
      readonly window: ResolvedViewportWindow & { readonly extent: Readonly<Size> }
      /** Optional height override when `window.extent` is present. */
      readonly height?: number
    })

export const attachLayoutWindow = Symbol("attach layout window")

export interface LayoutWindowBinding {
  publish(window: LayoutWindow<Bounds, Bounds | undefined>): void
  updateVisible(visible: Readonly<Bounds>): void
  detach(): void
}

/** Reactive handle for observing the settled content window of a `Layout` or `ScrollView`. */
export interface LayoutWindowHandle {
  /** Latest settled content window (inner coordinates, excluding padding), or `undefined` when detached. */
  readonly window: ReadonlySignal<LayoutWindow<Bounds, Bounds | undefined> | undefined>
  /** Prepared reusable coverage in inner content coordinates. Notifies only when `coverage` changes. */
  readonly coverage: ReadonlySignal<Readonly<Bounds> | undefined>
  /** Current visible rectangle in inner content coordinates. */
  readonly visible: ReadonlySignal<Readonly<Bounds> | undefined>
  /** Inner content extent, or `undefined` for an unbounded camera layout. */
  readonly extent: ReadonlySignal<Readonly<Bounds> | undefined>
  /** Force the attached viewport layout to re-prepare on the next frame. */
  invalidate(): void
  /** @internal */
  [attachLayoutWindow](onInvalidate: () => void): LayoutWindowBinding
}

/** Create a reactive window handle to attach via `windowRef` on `Layout` or `ScrollView`. */
export function createLayoutWindow(): LayoutWindowHandle {
  const windowSignal = signal<LayoutWindow<Bounds, Bounds | undefined> | undefined>(undefined)
  const coverageSignal = signal<Readonly<Bounds> | undefined>(undefined)
  const visibleSignal = signal<Readonly<Bounds> | undefined>(undefined)
  const extentSignal = signal<Readonly<Bounds> | undefined>(undefined)
  let active: { invalidate: () => void } | undefined
  let revision = 0

  function reset(): void {
    batch(() => {
      if (untracked(() => windowSignal.get()) !== undefined) windowSignal.set(undefined)
      if (untracked(() => coverageSignal.get()) !== undefined) coverageSignal.set(undefined)
      if (untracked(() => visibleSignal.get()) !== undefined) visibleSignal.set(undefined)
      if (untracked(() => extentSignal.get()) !== undefined) extentSignal.set(undefined)
    })
  }

  function publish(next: LayoutWindow<Bounds, Bounds | undefined>): void {
    const current = untracked(() => windowSignal.get())
    const currentCoverage = untracked(() => coverageSignal.get())
    const currentVisible = untracked(() => visibleSignal.get())
    const currentExtent = untracked(() => extentSignal.get())
    const coverageChanged = !sameBounds(currentCoverage, next.coverage)
    const visibleChanged = !sameBounds(currentVisible, next.visible)
    const extentChanged = !sameBounds(currentExtent, next.extent)
    if (!current || coverageChanged || visibleChanged || extentChanged) {
      batch(() => {
        windowSignal.set(next)
        if (coverageChanged) coverageSignal.set(next.coverage)
        if (visibleChanged) visibleSignal.set(next.visible)
        if (extentChanged) extentSignal.set(next.extent)
      })
    }
  }

  function updateVisible(nextVisible: Readonly<Bounds>): void {
    const current = untracked(() => windowSignal.get())
    if (!current || sameBounds(current.visible, nextVisible)) return
    batch(() => {
      visibleSignal.set(nextVisible)
      windowSignal.set({ ...current, visible: nextVisible })
    })
  }

  return {
    window: windowSignal,
    coverage: coverageSignal,
    visible: visibleSignal,
    extent: extentSignal,
    invalidate() { active?.invalidate() },
    [attachLayoutWindow](onInvalidate) {
      if (active) throw new Error("A layout window handle can be attached to only one view.")
      const connection = active = { invalidate: onInvalidate }
      const token = ++revision
      return {
        publish(next) { if (active === connection) publish(next) },
        updateVisible(nextVisible) { if (active === connection) updateVisible(nextVisible) },
        detach() {
          if (active !== connection) return
          active = undefined
          if (revision === token) reset()
        },
      }
    },
  }
}

interface LayoutDefinition<Result, ViewportPrepared, Prepared> {
  /** Classify the direct children before measuring. When `viewport.prepare` is also provided, runs after viewport children mount and receives its return value. */
  prepare?(children: readonly LayoutChild[], viewportPrepared?: ViewportPrepared): Prepared
  /** Defaults to the largest child width. */
  idealWidth?(children: readonly LayoutChild[], prepared?: Prepared): number
  /** Measure the direct children and return a placement plan. */
  measure(width: number, children: readonly LayoutMeasurable[], viewport?: LayoutViewport, prepared?: Prepared): LayoutPlan<Result>
  /** Publish the settled result of place(). */
  publish?(result: Result): void
  readonly viewport?: {
    /** Query data or mount the window's children before measuring them. */
    prepare?(viewport: LayoutViewport): ViewportPrepared
    /** Optional shrink/overcoverage or LOD reuse criteria checked while `visible` remains inside `coverage`. */
    readonly reuse?: LayoutViewportReuse
  }
}

function publicViewportRequest(request: ScrollRequest | undefined): LayoutViewportRequest | undefined {
  if (!request) return undefined
  if ("edge" in request) return Object.freeze({ kind: "edge" as const, edge: request.edge })
  if ("rect" in request) return Object.freeze({ kind: "rect" as const, rect: request.rect, align: request.align })
  if ("offset" in request) return Object.freeze({ kind: "offset" as const, x: request.offset.x, y: request.offset.y })
  return Object.freeze({ kind: "id" as const, id: request.id, align: request.align })
}

interface ResolvedCoverage {
  readonly x?: number
  readonly y?: number
  readonly width?: number
  readonly height?: number
}

function formatBounds(bounds: Readonly<Bounds>): string {
  return `{ x: ${bounds.x}, y: ${bounds.y}, width: ${bounds.width}, height: ${bounds.height} }`
}

function reusesLayoutWindow(
  window: LayoutWindow<Bounds, Bounds | undefined>,
  visible: Readonly<Bounds>,
  axis: ScrollAxis,
  reuse?: LayoutViewportReuse,
): boolean {
  const maxOvercoverage = !reuse || sameBounds(window.visible, visible) ? undefined : reuse.maxOvercoverage
  if (!coversWindow(window, visible, maxOvercoverage !== undefined ? { axis, maxOvercoverage } : { axis })) return false
  if (!reuse || sameBounds(window.visible, visible)) return true
  if (reuse.shouldReuse && !untracked(() => reuse.shouldReuse!(window, visible))) return false
  return true
}

function scrollCoverage(
  padding: HostNode["padding"],
  extent: Readonly<Size>,
  coverage: ResolvedCoverage,
  axis: ScrollAxis,
): Bounds {
  const { left, top, horizontal, vertical } = padding
  let x = 0
  let right = extent.width
  if (axis !== "vertical" && coverage.x !== undefined && coverage.width !== undefined) {
    x = coverage.x <= 0 ? 0 : left + coverage.x
    const endX = coverage.x + coverage.width
    right = endX >= extent.width - horizontal ? extent.width : left + endX
  }
  let y = 0
  let bottom = extent.height
  if (axis !== "horizontal" && coverage.y !== undefined && coverage.height !== undefined) {
    y = coverage.y <= 0 ? 0 : top + coverage.y
    const endY = coverage.y + coverage.height
    bottom = endY >= extent.height - vertical ? extent.height : top + endY
  }
  return intersectContent({ x, y, width: Math.max(0, right - x), height: Math.max(0, bottom - y) }, extent)
}

function layoutCallback(node: HostNode): ((result: unknown) => void) | undefined {
  const { spec } = node
  if (spec.kind === "layout" || spec.kind === "scroll") return spec.props.onLayout
  return undefined
}

function windowRefOf(node: HostNode): LayoutWindowHandle | undefined {
  const { spec } = node
  if (spec.kind === "layout" || spec.kind === "scroll") return spec.props.windowRef
  return undefined
}

interface PublishedCustomLayout<Result> {
  readonly result: Result
  readonly window?: LayoutWindow<Bounds, Bounds | undefined>
}

/** Create a layout for Layout or ScrollView using scoped child measurement and placement handles. */
export function defineLayoutProtocol<Result = void, ViewportPrepared = void, Prepared = ViewportPrepared>(
  definition: LayoutDefinition<Result, ViewportPrepared, Prepared>,
): LayoutProtocol<Result> {
  const viewportDefinition = definition.viewport
  const reuse = viewportDefinition?.reuse
  if (reuse?.maxOvercoverage !== undefined) assertMaxOvercoverage(reuse.maxOvercoverage)

  function prepareChildren(node: HostNode, context: LayoutContext, viewport?: LayoutViewport, reuseWindow = false): void {
    const state = node.customLayout!
    const prepareViewport = viewport && viewportDefinition?.prepare
    if (viewport && prepareViewport) {
      if (!reuseWindow || state.needsViewportPreparation(viewport.visible, reuse)) {
        state.prepareViewport(prepareViewport, viewport)
      }
    } else {
      state.clearViewportPreparation()
    }
    if (viewport) context.prepareChildren(node)
    for (const child of node.layoutChildren) context.idealWidth(child)
    if (definition.prepare) {
      state.prepareChildren(definition.prepare, node.layoutChildren)
    } else {
      state.useViewportPreparation()
    }
  }

  function commit(node: HostNode, context: LayoutContext, viewport?: LayoutViewport, window?: LayoutPlacement["window"]): void {
    const { x, y, width, height } = node.bounds
    const padding = node.padding
    const contentHeight = node.spec.kind === "scroll" && viewport ? height : node.naturalHeight ?? height
    const size = {
      width: Math.max(0, width - padding.horizontal),
      height: Math.max(0, contentHeight - padding.vertical),
    }
    const extent = window?.extent ? { width: window.extent.width, height: window.extent.height } : node.spec.kind === "scroll" ? {
      width: Math.max(0, node.contentWidth - padding.horizontal),
      height: Math.max(0, node.contentHeight - padding.vertical),
    } : size
    const left = x + padding.left
    const top = y + padding.top
    const protocol = node.layoutProtocol
    const state = node.customLayout!
    state.committedWindow = window
    state.committedOrigin = state.measuredOrigin
    state.attachWindow(windowRefOf(node))
    const result = state.place({ size, extent, viewport, window }, (child, childX, childY, childHeight) => {
      context.place(child, left + childX, top + childY, childHeight, node)
    })
    if (node.layoutProtocol === protocol && (definition.publish || layoutCallback(node) || (window && windowRefOf(node)))) {
      context.afterLayout(node, { result, window } satisfies PublishedCustomLayout<unknown>)
    }
  }

  return defineHostLayout<Result>({
    prepare(node, context) {
      if (node.spec.kind === "scroll" && viewportDefinition) return
      const state = node.customLayout!
      state.attachWindow(windowRefOf(node))
      const viewport = state.readExternalViewport(
        node.spec.kind === "layout" ? node.spec.props.viewport : undefined,
        node.padding,
        reuse,
      )
      prepareChildren(node, context, viewport, true)
      state.idealWidth(definition.idealWidth, node.layoutChildren)
    },

    idealWidth(node) {
      const width = node.spec.kind === "scroll" && viewportDefinition ? 0 : node.customLayout!.lastIdealWidth
      return width + node.padding.horizontal
    },

    measure(node, width, context) {
      const scroll = node.spec.kind === "scroll" ? node.spec.props : undefined
      if (scroll && viewportDefinition) {
        node.contentWidth = width
        node.contentHeight = 0
        return 0
      }
      const { horizontal, vertical } = node.padding
      const state = node.customLayout!
      const viewport = state.externalViewport
      const innerWidth = Math.max(0, width - horizontal)
      const scrollsHorizontally = scroll?.axis === "horizontal" || scroll?.axis === "both"
      const contentWidth = scrollsHorizontally ? Math.max(innerWidth, state.lastIdealWidth) : innerWidth
      const plan = state.measure(
        children => definition.measure(contentWidth, children, viewport, state.prepared as Prepared | undefined),
        node.layoutChildren, context.measure, viewport,
      )
      if (viewport) {
        const coverage: Bounds = plan.coverage
          ? { x: plan.coverage.x!, y: plan.coverage.y!, width: plan.coverage.width!, height: plan.coverage.height! }
          : viewport.visible
        state.commitExternalWindow({
          extent: plan.width === undefined ? undefined : { x: 0, y: 0, width: plan.width, height: plan.height },
          visible: viewport.visible, coverage,
        })
      }
      const height = plan.height + vertical
      if (scroll) {
        node.contentWidth = scrollsHorizontally ? Math.max(innerWidth, plan.width ?? contentWidth) + horizontal : width
        node.contentHeight = height
      }
      return height
    },

    place(node, context) {
      if (node.spec.kind === "scroll" && viewportDefinition) return
      const state = node.customLayout!
      commit(node, context, state.externalViewport, state.externalWindow)
    },

    publishLayout(node, payload) {
      const { result, window } = payload as unknown as PublishedCustomLayout<Result>
      untracked(() => {
        if (window) node.customLayout?.publishWindow(window)
        definition.publish?.(result)
        layoutCallback(node)?.(result)
      })
    },

    viewport: viewportDefinition && {
      invalidate(node) {
        node.customLayout?.invalidate()
      },

      reusesWindow: reuse ? (node, window, visible) => {
        const committed = node.customLayout?.committedWindow
        if (!committed) return true
        const inner = innerScrollWindow({ ...window, visible }, node.padding)
        return reusesLayoutWindow(committed, inner.visible, window.axis, reuse)
      } : undefined,

      layout(node, input, context): LayoutViewportResult | undefined {
        if (node.spec.kind !== "scroll") return
        const state = node.customLayout
        const { width, height } = node.bounds
        if (!state || width <= 0 || height <= 0) return

        const axis = node.spec.props.axis ?? "vertical"
        const padding = node.padding
        const innerWidth = Math.max(0, width - padding.horizontal)
        const innerHeight = Math.max(0, height - padding.vertical)
        let offsetX = axis === "horizontal" ? input.offset : axis === "both" ? input.offsetX : 0
        let offsetY = axis === "horizontal" ? 0 : input.offset
        const request = publicViewportRequest(input.request)
        const insets = viewportPadding(padding)
        const viewportAt = (x: number, y: number, pending?: LayoutViewportRequest): LayoutViewport => Object.freeze({
          visible: Object.freeze({ x: x - padding.left, y: y - padding.top, width, height }),
          width: innerWidth, height: innerHeight, offsetX: x, offsetY: y, axis, followEnd: input.followEnd,
          request: pending, padding: insets,
        })

        let handledRequest = false
        let lastWindow: ScrollWindow | undefined
        for (let pass = 0; pass < 4; pass++) {
          const pending: LayoutViewportRequest | undefined = handledRequest ? undefined : request
          const viewport = viewportAt(offsetX, offsetY, pending)
          prepareChildren(node, context, viewport)
          const children = node.layoutChildren
          const plan = state.measure(
            items => definition.measure(innerWidth, items, viewport, state.prepared as Prepared | undefined),
            children, context.measure, viewport,
          )
          const contentWidth = plan.width ?? (definition.idealWidth || axis !== "vertical"
            ? state.idealWidth(definition.idealWidth, children) : innerWidth)
          const extent = {
            x: 0, y: 0, width: axis === "vertical" ? width : contentWidth + padding.horizontal,
            height: axis === "horizontal" ? height : plan.height + padding.vertical,
          }
          // Apply a programmatic correction once. Retries fill the chosen position and can reclamp it.
          const correction = pass === 0 || (pending !== undefined && plan.handledRequest)
          const finalX = clampScroll((correction ? plan.offsetX : undefined) ?? offsetX, Math.max(0, extent.width - width))
          const finalY = clampScroll((correction ? plan.offsetY : undefined) ?? offsetY, Math.max(0, extent.height - height))
          const window: ScrollWindow = {
            axis,
            extent,
            visible: visibleScrollWindow(extent, node.bounds, finalX, finalY),
            coverage: plan.coverage ? scrollCoverage(padding, extent, plan.coverage, axis) :
              intersectContent({ x: offsetX, y: offsetY, width, height }, extent),
          }
          lastWindow = window
          handledRequest ||= Boolean(pending && plan.handledRequest)
          const moved = finalX !== offsetX || finalY !== offsetY
          if (coversViewport(window.coverage, window.visible, axis)) {
            node.contentWidth = extent.width
            node.contentHeight = extent.height
            const settled = moved || pending !== request ? viewportAt(finalX, finalY, request) : viewport
            commit(node, context, settled, innerScrollWindow(window, padding))
            return { window, writeHorizontalOffset: axis === "both", handledRequest }
          }
          if (!moved) break
          offsetX = finalX
          offsetY = finalY
        }
        const detail = lastWindow
          ? ` (axis=${lastWindow.axis}, visible=${formatBounds(lastWindow.visible)}, coverage=${formatBounds(lastWindow.coverage)}, extent=${formatBounds(lastWindow.extent)})`
          : ""
        throw new RangeError(`Layout coverage must contain the settled scroll viewport${detail}.`)
      },
    },
  })
}

function childInfo(node: HostNode): LayoutChild {
  const { id, layoutRole, layoutData } = node.spec.props
  const idealWidth = node.idealWidth ?? 0
  const limits = node.sizeLimits
  if (!limits) return { id, layoutRole, layoutData, idealWidth }
  const { minWidth, maxWidth, minHeight, maxHeight } = limits
  return { id, layoutRole, layoutData, idealWidth, minWidth, maxWidth, minHeight, maxHeight }
}

function dimension(value: number, name: string): number {
  if (!Number.isFinite(value) || value < 0) throw new RangeError(`Layout ${name} must be finite and non-negative.`)
  return value
}

function optionalOffset(value: number | undefined, name: string): number | undefined {
  if (value === undefined) return undefined
  if (!Number.isFinite(value)) throw new RangeError(`Layout ${name} must be finite.`)
  return value
}

function validateOrigin(origin: Readonly<Point>): Readonly<Point> {
  if (!Number.isFinite(origin.x) || !Number.isFinite(origin.y)) {
    throw new RangeError("Layout origin coordinates must be finite.")
  }
  return Object.freeze({ x: origin.x, y: origin.y })
}

function validateCoverage(coverage: LayoutCoverage, axis: ScrollAxis): ResolvedCoverage {
  const raw = coverage as Partial<Bounds>
  const hasX = raw.x !== undefined || raw.width !== undefined
  const hasY = raw.y !== undefined || raw.height !== undefined
  if (axis !== "vertical" && !hasX) {
    throw new RangeError("Layout coverage must include x and width for horizontal or two-axis viewports.")
  }
  if (axis !== "horizontal" && !hasY) {
    throw new RangeError("Layout coverage must include y and height for vertical or two-axis viewports.")
  }
  let x: number | undefined
  let width: number | undefined
  if (hasX) {
    if (typeof raw.x !== "number" || !Number.isFinite(raw.x)) throw new RangeError("Layout coverage coordinates must be finite.")
    x = raw.x
    width = dimension(raw.width as number, "coverage width")
  }
  let y: number | undefined
  let height: number | undefined
  if (hasY) {
    if (typeof raw.y !== "number" || !Number.isFinite(raw.y)) throw new RangeError("Layout coverage coordinates must be finite.")
    y = raw.y
    height = dimension(raw.height as number, "coverage height")
  }
  return { x, y, width, height }
}

interface MeasuredPlan {
  readonly coverage?: ResolvedCoverage
  readonly origin?: Readonly<Point>
  readonly height: number
  readonly width?: number
  readonly offsetX?: number
  readonly offsetY?: number
  readonly handledRequest?: boolean
}

interface ExternalViewportState {
  readonly source: () => Readonly<Bounds>
  readonly observation: Observation
  reuse?: LayoutViewportReuse
  visible?: Readonly<Bounds>
  preparing?: LayoutViewport
  window?: LayoutPlacement["window"]
}

export class CustomLayoutState {
  private readonly intrinsic: Observation
  private readonly viewportPreparing: Observation
  private readonly childrenPreparing: Observation
  private readonly measuring: Observation
  private readonly placing: Observation
  private readonly liveVisibleSignal = signal<Readonly<Bounds> | undefined>(undefined)
  private external?: ExternalViewportState
  private windowHandle?: LayoutWindowHandle
  private windowBinding?: LayoutWindowBinding
  private preparationDirty = true
  private plan?: { result: LayoutPlan<unknown>; measured: Map<LayoutMeasurement, HostNode>; origin?: Readonly<Point> }
  private ideal = 0
  private viewportPrepared: unknown
  prepared: unknown
  committedWindow?: LayoutPlacement["window"]
  committedOrigin?: Readonly<Point>

  constructor(
    private readonly onInvalidate: () => void,
    private readonly withViewportMount: <T>(fn: () => T) => T = fn => fn(),
  ) {
    this.intrinsic = new Observation(onInvalidate)
    this.viewportPreparing = new Observation(() => {
      this.preparationDirty = true
      onInvalidate()
    })
    this.childrenPreparing = new Observation(onInvalidate)
    this.measuring = new Observation(onInvalidate)
    this.placing = new Observation(onInvalidate)
  }

  get lastIdealWidth(): number {
    return this.ideal
  }

  get externalViewport(): LayoutViewport | undefined {
    return this.external?.preparing
  }

  get externalWindow(): LayoutPlacement["window"] {
    return this.external?.window
  }

  get measuredOrigin(): Readonly<Point> | undefined {
    return this.plan?.origin
  }

  get liveVisible(): ReadonlySignal<Readonly<Bounds> | undefined> {
    return this.liveVisibleSignal
  }

  invalidate(): void {
    this.onInvalidate()
  }

  invalidateViewport(): void {
    this.preparationDirty = true
    this.onInvalidate()
  }

  attachWindow(handle: LayoutWindowHandle | undefined): void {
    if (handle === this.windowHandle) return
    this.windowBinding?.detach()
    this.windowBinding = undefined
    this.windowHandle = handle
    if (handle) {
      this.windowBinding = handle[attachLayoutWindow](() => this.invalidateViewport())
    }
  }

  publishWindow(window: LayoutWindow<Bounds, Bounds | undefined>): void {
    this.windowBinding?.publish(window)
  }

  publishLiveWindow(window: LayoutWindow<Bounds, Bounds | undefined>): void {
    if (!this.windowBinding) return
    if (this.committedWindow) this.windowBinding.updateVisible(window.visible)
    else this.windowBinding.publish(window)
  }

  clearViewportPreparation(): void {
    this.viewportPreparing.clear()
    this.viewportPrepared = undefined
  }

  useViewportPreparation(): void {
    this.childrenPreparing.clear()
    this.prepared = this.viewportPrepared
  }

  prepareChildren<ViewportPrepared, Prepared>(
    prepare: (children: readonly LayoutChild[], viewportPrepared?: ViewportPrepared) => Prepared,
    nodes: readonly HostNode[],
  ): void {
    this.prepared = this.childrenPreparing.run(() => prepare(nodes.map(childInfo), this.viewportPrepared as ViewportPrepared | undefined))
  }

  prepareViewport<ViewportPrepared>(prepare: (viewport: LayoutViewport) => ViewportPrepared, viewport: LayoutViewport): void {
    this.preparationDirty = false
    this.viewportPrepared = this.withViewportMount(() => this.viewportPreparing.run(() => prepare(viewport)))
  }

  private updateLiveVisible(next: Readonly<Bounds> | undefined): void {
    const current = untracked(() => this.liveVisibleSignal.get())
    if (!sameBounds(current, next)) this.liveVisibleSignal.set(next)
  }

  readExternalViewport(
    source: (() => Readonly<Bounds>) | undefined,
    padding: HostNode["padding"],
    reuse?: LayoutViewportReuse,
  ): LayoutViewport | undefined {
    if (source !== this.external?.source) {
      this.external?.observation.clear()
      this.external = undefined
      if (source) {
        const observation = new Observation(() => {
          const external = this.external
          if (!external) return
          const next = external.visible = this.sampleVisible(external)
          batch(() => {
            this.updateLiveVisible(next)
            if (!external.window || !reusesLayoutWindow(external.window, next, "both", external.reuse)) {
              this.onInvalidate()
            } else {
              this.windowBinding?.updateVisible(next)
            }
          })
        })
        const external: ExternalViewportState = { source, observation, reuse }
        this.external = external
        external.visible = this.sampleVisible(external)
        this.updateLiveVisible(external.visible)
      } else {
        this.updateLiveVisible(undefined)
      }
    }
    const external = this.external
    if (external) external.reuse = reuse
    const visible = external?.visible
    if (!external || !visible) return
    return external.preparing = Object.freeze({
      visible, width: visible.width, height: visible.height, offsetX: visible.x, offsetY: visible.y,
      axis: "both", followEnd: false, padding: viewportPadding(padding),
    })
  }

  private sampleVisible(external: ExternalViewportState): Readonly<Bounds> {
    return external.observation.run(() => {
      const { x, y, width, height } = external.source()
      if (!Number.isFinite(x) || !Number.isFinite(y)) throw new RangeError("Layout viewport coordinates must be finite.")
      return Object.freeze({ x, y, width: dimension(width, "viewport width"), height: dimension(height, "viewport height") })
    })
  }

  needsViewportPreparation(visible: Readonly<Bounds>, reuse?: LayoutViewportReuse): boolean {
    return this.preparationDirty || !this.externalWindow || !reusesLayoutWindow(this.externalWindow, visible, "both", reuse)
  }

  commitExternalWindow(window: NonNullable<LayoutPlacement["window"]>): void {
    const external = this.external
    if (!external) return
    external.window = { ...window, coverage: { ...window.coverage } }
    // A prepare callback can move its external viewport before this placement is committed.
    if (external.visible && external.visible !== window.visible &&
        !reusesLayoutWindow(external.window, external.visible, "both", external.reuse)) {
      this.onInvalidate()
    }
  }

  idealWidth<Prepared>(
    preferred: ((children: readonly LayoutChild[], prepared?: Prepared) => number) | undefined,
    nodes: readonly HostNode[],
  ): number {
    return this.ideal = this.intrinsic.run(() => preferred
      ? dimension(preferred(nodes.map(childInfo), this.prepared as Prepared | undefined), "ideal width")
      : nodes.reduce((width, node) => Math.max(width, node.idealWidth ?? 0), 0))
  }

  measure(
    measureChildren: (children: readonly LayoutMeasurable[]) => LayoutPlan<unknown>,
    nodes: readonly HostNode[],
    measureNode: (node: HostNode, width: number) => number,
    viewport?: LayoutViewport,
  ): MeasuredPlan {
    const measured = new Map<LayoutMeasurement, HostNode>()
    let measuring = true
    const children: LayoutMeasurable[] = nodes.map(node => {
      let didMeasure = false
      const child = childInfo(node) as LayoutMeasurable
      child.measure = width => {
        if (!measuring) throw new Error("Measure Layout children during the measure callback.")
        if (didMeasure) throw new Error("Measure each Layout child once per pass.")
        const assigned = dimension(width, "child width")
        didMeasure = true
        const height = measureNode(node, assigned)
        const measurement = Object.freeze({ width: node.measuredWidth, height }) as LayoutMeasurement
        measured.set(measurement, node)
        return measurement
      }
      return child
    })
    let result: LayoutPlan<unknown>
    try {
      result = this.measuring.run(() => measureChildren(children))
      if (measured.size !== nodes.length) throw new Error("Measure every direct Layout child before returning a plan.")
    } finally {
      measuring = false
    }
    const resolvedWindow = result.window
    const height = dimension(result.height ?? resolvedWindow?.extent?.height ?? NaN, "height")
    const rawWidth = result.width ?? resolvedWindow?.extent?.width
    const contentWidth = rawWidth !== undefined ? dimension(rawWidth, "width") : undefined
    const offsetX = optionalOffset(result.offsetX ?? (resolvedWindow?.extent ? resolvedWindow.offsetX : undefined), "offsetX")
    const offsetY = optionalOffset(result.offsetY ?? (resolvedWindow?.extent ? resolvedWindow.offsetY : undefined), "offsetY")
    const rawCoverage = result.coverage ?? resolvedWindow?.coverage
    const coverage = viewport && rawCoverage ? validateCoverage(rawCoverage, viewport.axis) : undefined
    const origin = result.origin ? validateOrigin(result.origin) : undefined
    const handledRequest = result.handledRequest ?? resolvedWindow?.handledRequest
    this.plan = { result, measured, origin }
    return { height, width: contentWidth, coverage, origin, offsetX, offsetY, handledRequest }
  }

  place(placement: LayoutPlacement, placeNode: (node: HostNode, x: number, y: number, height: number) => void): unknown {
    const plan = this.plan
    if (!plan) throw new Error("Measure the Layout before placing it.")
    const placed = new Set<LayoutMeasurement>()
    let placing = true
    try {
      const published = this.placing.run(() => plan.result.place(placement, (child, position) => {
        if (!placing) throw new Error("Place Layout children during the place callback.")
        const node = plan.measured.get(child)
        if (!node) throw new Error("Place only Layout children measured in this pass.")
        if (placed.has(child)) throw new Error("Place each Layout child once per pass.")
        const { x, y, height = child.height } = position
        if (!Number.isFinite(x) || !Number.isFinite(y)) throw new RangeError("Layout child coordinates must be finite.")
        placeNode(node, x, y, dimension(height, "child height"))
        placed.add(child)
      }))
      if (placed.size !== plan.measured.size) throw new Error("Place every measured Layout child.")
      return published
    } finally {
      placing = false
    }
  }

  dispose(): void {
    this.windowBinding?.detach()
    this.windowBinding = undefined
    this.windowHandle = undefined
    this.external?.observation.clear()
    this.external = undefined
    this.updateLiveVisible(undefined)
    this.intrinsic.clear()
    this.viewportPreparing.clear()
    this.childrenPreparing.clear()
    this.measuring.clear()
    this.placing.clear()
    this.plan = undefined
    this.viewportPrepared = undefined
    this.prepared = undefined
    this.committedWindow = undefined
    this.committedOrigin = undefined
  }
}
