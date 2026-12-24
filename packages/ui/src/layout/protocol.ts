import { clampScroll, type ScrollRequest } from "../runtime/scroll"
import { sameBox } from "../render/box"
import type { HostNode } from "../runtime/tree-nodes"
import type { Bounds, Key, ScrollAxis, Size } from "../runtime/views"
import type { EditorTextServices } from "../text/layout"

export type LayoutAxis = "width" | "height"

/** A 1D numeric range `[start, end]`, such as a chart domain or timeline interval. */
export type LayoutInterval = readonly [start: number, end: number]

/** The full range, the current viewport, and the range ready for reuse in content coordinates. */
export interface LayoutWindow<Range = Bounds, Extent = Range> {
  readonly extent: Readonly<Extent>
  readonly visible: Readonly<Range>
  readonly coverage: Readonly<Range>
}

export interface LayoutReuseOptions {
  /**
   * Maximum ratio of prepared `coverage` span to current `visible` span before re-preparing
   * to reclaim offscreen content or raise detail (must be finite and `> 1`).
   */
  readonly maxOvercoverage?: number
}

export interface LayoutWindowReuseOptions extends LayoutReuseOptions {
  /** Active axes to check. Defaults to `"both"`. */
  readonly axis?: ScrollAxis
}

export interface LayoutViewportReuse extends LayoutReuseOptions {
  /**
   * Optional predicate for zoom/LOD or domain-specific invalidation.
   * Invoked untracked while `visible` is still inside `window.coverage`.
   * Return `false` to trigger a fresh viewport preparation.
   */
  shouldReuse?(window: LayoutWindow<Bounds, Bounds | undefined>, visible: Readonly<Bounds>): boolean
}

/**
 * Reusable viewport coverage in inner content coordinates.
 * Single-axis scroll layouts may omit the non-scrolling axis (`{ y, height }` or `{ x, width }`).
 */
export type LayoutCoverage =
  | Readonly<Bounds>
  | Readonly<{ x: number; width: number }>
  | Readonly<{ y: number; height: number }>

/** Internal scroll-content window (including container padding) tracked by ScrollManager. */
export interface ScrollWindow extends LayoutWindow<Bounds, Bounds> {
  readonly axis: ScrollAxis
}

const relativeCoordinateEpsilon = 16 * Number.EPSILON

export function assertMaxOvercoverage(value: number): number {
  if (!Number.isFinite(value) || value <= 1) {
    throw new RangeError("Layout maxOvercoverage must be a finite number greater than 1.")
  }
  return value
}

export { sameBox as sameBounds }

function coordinateEpsilon(a: number, b: number, span: number): number {
  return Math.max(1e-6, Math.max(Math.abs(a), Math.abs(b), Math.abs(span)) * relativeCoordinateEpsilon)
}

/** Whether a 1D prepared interval `[start, end]` still covers `visible` within optional overcoverage bounds. */
export function coversInterval(
  coverage: LayoutInterval,
  visible: LayoutInterval,
  options?: LayoutReuseOptions,
): boolean {
  const visibleSpan = visible[1] - visible[0]
  if (visibleSpan <= 0) return true
  const coverageSpan = coverage[1] - coverage[0]
  if (coverageSpan < 0) return false
  const startEps = coordinateEpsilon(coverage[0], visible[0], visibleSpan)
  const endEps = coordinateEpsilon(coverage[1], visible[1], visibleSpan)
  if (visible[0] < coverage[0] - startEps || visible[1] > coverage[1] + endEps) return false
  const maxOvercoverage = options?.maxOvercoverage
  if (maxOvercoverage !== undefined) {
    assertMaxOvercoverage(maxOvercoverage)
    if (coverageSpan > visibleSpan * maxOvercoverage + endEps) return false
  }
  return true
}

/** Whether a 2D window's `coverage` still covers `visible` on the active axes within optional overcoverage bounds. */
export function coversWindow(
  window: Pick<LayoutWindow, "coverage">,
  visible: Readonly<Bounds>,
  options?: LayoutWindowReuseOptions,
): boolean {
  if (visible.width <= 0 || visible.height <= 0) return true
  const axis = options?.axis ?? "both"
  const { coverage } = window
  return (axis === "vertical" || coversInterval([coverage.x, coverage.x + coverage.width], [visible.x, visible.x + visible.width], options)) &&
    (axis === "horizontal" || coversInterval([coverage.y, coverage.y + coverage.height], [visible.y, visible.y + visible.height], options))
}

export function coversViewport(
  coverage: LayoutWindow["coverage"],
  visible: LayoutWindow["visible"],
  axis: ScrollAxis = "both",
): boolean {
  return coversWindow({ coverage }, visible, { axis })
}

export function intersectContent(bounds: Readonly<Bounds>, extent: Readonly<Size>): Bounds {
  const x = clampScroll(bounds.x, extent.width)
  const y = clampScroll(bounds.y, extent.height)
  return {
    x, y,
    width: Math.max(0, Math.min(extent.width, bounds.x + bounds.width) - x),
    height: Math.max(0, Math.min(extent.height, bounds.y + bounds.height) - y),
  }
}

/** Convert an internal scroll-content window (including padding) into inner content coordinates. */
export function innerScrollWindow(window: LayoutWindow, padding: HostNode["padding"]): LayoutWindow {
  const extent = { x: 0, y: 0, width: Math.max(0, window.extent.width - padding.horizontal),
    height: Math.max(0, window.extent.height - padding.vertical) }
  const inner = (bounds: Readonly<Bounds>) => intersectContent({ ...bounds, x: bounds.x - padding.left, y: bounds.y - padding.top }, extent)
  return { extent, visible: inner(window.visible), coverage: inner(window.coverage) }
}

/** The part of a scroll viewport inside its zero-origin content extent. */
export function visibleScrollWindow(extent: Readonly<Size>, viewport: Readonly<Size>, x: number, y: number): Bounds {
  return {
    x, y,
    width: Math.max(0, Math.min(viewport.width, extent.width - x)),
    height: Math.max(0, Math.min(viewport.height, extent.height - y)),
  }
}

const implementation: unique symbol = Symbol("layout")
declare const resultType: unique symbol

/** A layout created with defineLayoutProtocol. */
export interface LayoutProtocol<Result = void> {
  readonly [implementation]: LayoutImplementation<Result>
  readonly [resultType]?: Result
}

export function defineHostLayout<Result = unknown>(layout: LayoutImplementation<Result>): LayoutProtocol<Result> {
  return { [implementation]: layout }
}

export function layoutOf(node: HostNode): LayoutImplementation | undefined {
  return node.layoutProtocol?.[implementation]
}

export function viewportLayoutOf(node: HostNode): LayoutViewportImplementation | undefined {
  return node.spec.kind === "scroll" ? layoutOf(node)?.viewport : undefined
}

export interface LayoutContext {
  readonly revision: number
  readonly text: EditorTextServices
  prepareChildren(node: HostNode): readonly HostNode[]
  /** Resolve an assigned width or request a preference, optionally capped by the parent's allocation. */
  idealWidth(node: HostNode, axis?: LayoutAxis, assignedWidth?: number, limit?: number): number
  measure(node: HostNode, width: number, axis?: LayoutAxis, assignedHeight?: number): number
  place(node: HostNode, x: number, y: number, height: number, parent: HostNode): void
  /** Queue the node's last placement result for its protocol to publish after layout. */
  afterLayout(node: HostNode, result: unknown): void
}

export interface LayoutViewportInput {
  readonly offset: number
  readonly offsetX: number
  readonly preserveOffset: boolean
  readonly followEnd: boolean
  readonly request?: ScrollRequest
  readonly retain: readonly (HostNode | undefined)[]
}

export interface LayoutViewportResult {
  /** Committed window in scroll-content coordinates, including any covered padding. */
  readonly window: ScrollWindow
  /** Write the window's horizontal offset even when a two-axis list uses a controlled offset. */
  readonly writeHorizontalOffset?: boolean
  readonly handledRequest: boolean
  readonly retainedShift?: number
}

/** Logical ordering remains available for items without a mounted host. */
export interface LayoutItemOrder {
  itemKey(node: HostNode): Key | undefined
  itemIndex(key: Key): number | undefined
}

export interface LayoutViewportImplementation {
  readonly items?: LayoutItemOrder
  /** Handle a prop owned by this viewport. Other props follow normal host invalidation. */
  setInput?(key: string, value: unknown): boolean
  /** Mark this viewport container dirty so the next frame resolves its window. */
  invalidate(node: HostNode): void
  /** Optional shrink/LOD check called while `visible` is still inside `window.coverage`. */
  reusesWindow?(node: HostNode, window: ScrollWindow, visible: Readonly<Bounds>): boolean
  /** Resolve viewport-dependent children when their viewport and scroll position are available. */
  layout(node: HostNode, input: LayoutViewportInput, context: LayoutContext): LayoutViewportResult | undefined
}

/** Layout in logical pixels. Widths and heights include padding. */
interface LayoutImplementation<PlacementResult = unknown> {
  /** Equal proposals and unchanged tracked inputs allow reuse of measurement and placement. */
  readonly cacheable?: boolean
  /** Prepare children and any layout-specific state before the intrinsic pass. */
  prepare?(node: HostNode, context: LayoutContext): void
  /** The engine applies assigned or explicit widths after preparing the node. */
  idealWidth(node: HostNode, context: LayoutContext, assignedWidth?: number): number
  /** The engine applies assigned or explicit heights after measuring. */
  measure(node: HostNode, width: number, context: LayoutContext, assignedHeight?: number): number
  /** Place children using the container's allocation. The context commits their bounds. */
  place(node: HostNode, context: LayoutContext): void
  publishLayout?(node: HostNode, result: PlacementResult): void
  /** Optional viewport-driven virtualization protocol (for example, LazyList). */
  readonly viewport?: LayoutViewportImplementation
}
