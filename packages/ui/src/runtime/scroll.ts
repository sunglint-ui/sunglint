import type { ScrollUnit } from "../input/events"
import { sameBounds, type LayoutWindow } from "../layout/protocol"
import { batch, signal, untracked, type ReadonlySignal } from "./reactive"
import type { Bounds, ViewId } from "./views"

export type ScrollAlignment = "nearest" | "start" | "center" | "end"

export interface ScrollToOptions {
  /** Defaults to the smallest movement that reveals the target. */
  align?: ScrollAlignment
}

/** Target scroll offset in CSS px. Omitted axes keep their current offset. */
export interface ScrollOffsetTarget {
  readonly x?: number
  readonly y?: number
}

export type ScrollRequest =
  | { readonly id: ViewId; readonly align: ScrollAlignment }
  | { readonly edge: "start" | "end" }
  | { readonly rect: Readonly<Bounds>; readonly align: ScrollAlignment }
  | { readonly offset: Readonly<ScrollOffsetTarget> }

/** Vertical scroll geometry in CSS px. */
export interface ScrollMetrics {
  /** Distance scrolled from the top, between 0 and maxOffset. */
  readonly offset: number
  readonly maxOffset: number
  readonly viewportHeight: number
  readonly contentHeight: number
}

/** Horizontal scroll geometry in CSS px. */
export interface HorizontalScrollMetrics {
  readonly offset: number
  readonly maxOffset: number
  readonly viewportWidth: number
  readonly contentWidth: number
}

export const attachScrollController = Symbol("attach scroll controller")

export interface ScrollBinding {
  publish(metrics: ScrollMetrics, horizontal: HorizontalScrollMetrics, horizontalOnly: boolean, window?: LayoutWindow): void
  detach(): (() => void) | undefined
}

/** The view counts as scrolled to the end within this many CSS px. */
export const scrollEndTolerance = 0.5

export function clampScroll(value: number, max: number): number {
  return Number.isNaN(value) ? 0 : Math.min(max, Math.max(0, value))
}

/** Convert a wheel delta in `pixel` / `line` / `page` units into finite CSS px. */
export function wheelDistance(delta: number, mode: ScrollUnit, extent: number): number {
  const distance = delta * (mode === "line" ? 16 : mode === "page" ? extent : 1)
  return Number.isFinite(distance) ? distance : 0
}

/** Subtract consumed scroll distance along one axis while preserving sign and ignoring non-finite or opposing values. */
export function remainingScroll(delta: number, used: number): number {
  if (!Number.isFinite(used) || Math.sign(used) !== Math.sign(delta)) return delta
  return Math.abs(used) >= Math.abs(delta) ? 0 : delta - used
}

export function alignedScroll(align: ScrollAlignment, start: number, extent: number, viewport: number, current: number): number {
  const end = start + extent - viewport
  switch (align) {
    case "start": return start
    case "center": return (start + end) / 2
    case "end": return end
    case "nearest": return Math.min(Math.max(start, end), Math.max(Math.min(start, end), current))
  }
}

/** Resolve an `edge`, `rect`, or `offset` scroll request along one axis, returning `undefined` when unhandled. */
export function resolveScrollAxisRequest(
  request: ScrollRequest | undefined,
  horizontal: boolean,
  innerExtent: number,
  max: number,
  current: number,
): number | undefined {
  if (!request) return undefined
  if ("edge" in request) return request.edge === "end" ? max : 0
  if ("rect" in request) {
    const start = horizontal ? request.rect.x : request.rect.y
    const length = horizontal ? request.rect.width : request.rect.height
    return clampScroll(alignedScroll(request.align, start, length, innerExtent, current), max)
  }
  if ("offset" in request) {
    const requested = horizontal ? request.offset.x : request.offset.y
    return requested !== undefined ? clampScroll(requested, max) : undefined
  }
  return undefined
}

export interface ScrollController {
  /** Reveal a view by ID or a LazyList item by its key after layout. */
  scrollTo(id: ViewId, options?: ScrollToOptions): void
  /** Reveal a rectangle in inner content coordinates (excluding container padding) after layout. */
  scrollToRect(bounds: Readonly<Bounds>, options?: ScrollToOptions): void
  /** Jump directly to a scroll offset in CSS px. Omitted axes keep their current offset. */
  scrollToOffset(offset: Readonly<ScrollOffsetTarget>): void
  scrollToStart(): void
  scrollToEnd(): void
  /** Vertical geometry as of the latest frame, or zeros while no ScrollView is connected. */
  readonly metrics: ReadonlySignal<ScrollMetrics>
  /** Horizontal geometry as of the latest frame, or zeros while no ScrollView is connected. */
  readonly horizontalMetrics: ReadonlySignal<HorizontalScrollMetrics>
  /** Whether the view shows the end of the vertical axis, or the end of a horizontal-only view. */
  readonly atEnd: ReadonlySignal<boolean>
  /** Latest settled content window in inner coordinates (excluding padding), or `undefined` while disconnected. */
  readonly window: ReadonlySignal<LayoutWindow | undefined>
  /** Prepared reusable coverage in inner content coordinates. Notifies only when `coverage` changes. */
  readonly coverage: ReadonlySignal<Readonly<Bounds> | undefined>
  [attachScrollController](enqueue: (request: ScrollRequest) => void, isCurrent: () => boolean): ScrollBinding
}

/** What a controller reports while no ScrollView is connected. */
const unmeasuredScroll: ScrollMetrics = { offset: 0, maxOffset: 0, viewportHeight: 0, contentHeight: 0 }
const unmeasuredHorizontal: HorizontalScrollMetrics = { offset: 0, maxOffset: 0, viewportWidth: 0, contentWidth: 0 }

interface ScrollConnection {
  enqueue(request: ScrollRequest): void
  isCurrent(): boolean
}

export function createScrollController(): ScrollController {
  let pending: ScrollRequest | undefined
  let connection: ScrollConnection | undefined
  let revision = 0
  const metrics = signal(unmeasuredScroll)
  const horizontalMetrics = signal(unmeasuredHorizontal)
  const atEnd = signal(true)
  const windowSignal = signal<LayoutWindow | undefined>(undefined)
  const coverageSignal = signal<Readonly<Bounds> | undefined>(undefined)
  function publish(
    next: ScrollMetrics, horizontal: HorizontalScrollMetrics, horizontalOnly: boolean, nextWindow?: LayoutWindow,
  ): void {
    const current = untracked(() => metrics.get())
    const currentHorizontal = untracked(() => horizontalMetrics.get())
    const currentWindow = untracked(() => windowSignal.get())
    const currentCoverage = untracked(() => coverageSignal.get())
    const primary = horizontalOnly ? horizontal : next
    // Observers see both axes, the end state, and the content window change together.
    batch(() => {
      if (current.offset !== next.offset || current.maxOffset !== next.maxOffset ||
          current.viewportHeight !== next.viewportHeight || current.contentHeight !== next.contentHeight) metrics.set(next)
      if (currentHorizontal.offset !== horizontal.offset || currentHorizontal.maxOffset !== horizontal.maxOffset ||
          currentHorizontal.viewportWidth !== horizontal.viewportWidth ||
          currentHorizontal.contentWidth !== horizontal.contentWidth) horizontalMetrics.set(horizontal)
      atEnd.set(primary.maxOffset - primary.offset <= scrollEndTolerance)
      if (!nextWindow) {
        if (currentWindow !== undefined) windowSignal.set(undefined)
        if (currentCoverage !== undefined) coverageSignal.set(undefined)
      } else {
        if (!currentWindow || !sameBounds(currentWindow.extent, nextWindow.extent) ||
            !sameBounds(currentWindow.visible, nextWindow.visible) ||
            !sameBounds(currentWindow.coverage, nextWindow.coverage)) {
          windowSignal.set(nextWindow)
        }
        if (!sameBounds(currentCoverage, nextWindow.coverage)) coverageSignal.set(nextWindow.coverage)
      }
    })
  }
  function request(next: ScrollRequest): void {
    if (connection?.isCurrent()) connection.enqueue(next)
    else pending = next
  }
  return {
    metrics, horizontalMetrics, atEnd, window: windowSignal, coverage: coverageSignal,
    scrollTo(id, { align = "nearest" } = {}) { request({ id, align }) },
    scrollToRect(bounds, { align = "nearest" } = {}) {
      if (!Number.isFinite(bounds.x) || !Number.isFinite(bounds.y)) {
        throw new RangeError("Scroll target rect coordinates must be finite.")
      }
      if (!Number.isFinite(bounds.width) || bounds.width < 0 || !Number.isFinite(bounds.height) || bounds.height < 0) {
        throw new RangeError("Scroll target rect dimensions must be finite and non-negative.")
      }
      request({
        rect: Object.freeze({ x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height }),
        align,
      })
    },
    scrollToOffset(offset) {
      if (offset.x !== undefined && !Number.isFinite(offset.x)) {
        throw new RangeError("Scroll target offset x must be finite.")
      }
      if (offset.y !== undefined && !Number.isFinite(offset.y)) {
        throw new RangeError("Scroll target offset y must be finite.")
      }
      if (offset.x === undefined && offset.y === undefined) return
      request({ offset: Object.freeze({ x: offset.x, y: offset.y }) })
    },
    scrollToStart() { request({ edge: "start" }) },
    scrollToEnd() { request({ edge: "end" }) },
    [attachScrollController](enqueue, isCurrent) {
      if (connection?.isCurrent()) throw new Error("A scroll controller can be attached to only one ScrollView.")
      const attached = connection = { enqueue, isCurrent }
      const attachmentRevision = ++revision
      if (pending) enqueue(pending)
      pending = undefined
      return {
        publish(metrics, horizontal, horizontalOnly, nextWindow) {
          if (connection === attached && isCurrent()) publish(metrics, horizontal, horizontalOnly, nextWindow)
        },
        detach() {
          if (connection !== attached) return
          connection = undefined
          // A newer attachment invalidates this reset even if it has since detached.
          return () => {
            if (revision === attachmentRevision) publish(unmeasuredScroll, unmeasuredHorizontal, false, undefined)
          }
        },
      }
    },
  }
}
