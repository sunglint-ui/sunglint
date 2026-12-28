/**
 * Phase S10-4: Zero-Legacy-Dependency DirectDraw Scroll, `LazyList` Virtual Viewport,
 * `ScrollController`, and `bounces` Overscroll Physics Coordinator.
 *
 * Replaces `ScrollManager` for DirectDraw scenes without touching `SpatialManager` `Group`s.
 */
import {
  coversViewport, innerScrollWindow, viewportLayoutOf, visibleScrollWindow,
  type LayoutViewportResult, type LayoutWindow, type ScrollWindow,
} from "../layout/protocol"
import type { createLayout } from "../layout/engine"
import { cancelTimeout, scheduleTimeout, type TimerHandle } from "../input/clock"
import type { GestureStreamPhase, ScrollUnit, WheelSampleMeta } from "../input/events"
import {
  advanceAnimation, rubberBand, sampleAnimation, settledTrack, spring, type AnimationTrack,
} from "./animation"
import { transformBounds } from "./affine"
import { sameBox } from "./box"
import { computeDirectRelativeMatrix } from "./direct-spatial"
import { readHostInput } from "../runtime/host-inputs"
import {
  alignedScroll, attachScrollController, clampScroll, resolveScrollAxisRequest, scrollEndTolerance, wheelDistance,
  type ScrollBinding, type ScrollController, type ScrollRequest,
} from "../runtime/scroll"
import { batch, Observation, signal, untracked, type Signal } from "../runtime/reactive"
import type { SharedSceneBackend } from "../runtime/shared-scene-bridge"
import type { HostNode, OverlayNode } from "../runtime/tree-nodes"
import type { Bounds, Point, ScrollSpecProps, ViewId } from "../runtime/views"

const OVERSCROLL_REBOUND_DELAY_MS = 110
const OVERSCROLL_RESISTANCE = 0.55
const OVERSCROLL_SETTLE_EPSILON = 0.25
const overscrollSpringOptions = spring({ responseMs: 320, dampingRatio: 0.92 })

export interface DirectScrollAxis {
  source?: Signal<number>
  position: Signal<number>
  max: number
  overscroll: number
  overscrollRaw: number
  overscrollSpring?: AnimationTrack | "pending"
  overscrollTimer?: TimerHandle
}

export interface DirectScrollEntry {
  readonly node: HostNode
  window?: ScrollWindow
  lastViewportResult?: LayoutViewportResult
  bounces: boolean
  readonly bouncePolicy: Observation
  readonly offsetObservation: Observation
  x?: DirectScrollAxis
  y?: DirectScrollAxis
  binding?: {
    readonly controller: ScrollController
    readonly publish: ScrollBinding["publish"]
    disconnect(): void
  }
  descendantRequest?: ScrollRequest
  lastVpW: number
  lastVpH: number
  lastPublishedX: number
  lastPublishedY: number
  lastPublishedMaxX: number
  lastPublishedMaxY: number
  lastPublishedVpW: number
  lastPublishedVpH: number
  lastPublishedContentW: number
  lastPublishedContentH: number
}

function overscrollDimension(viewportExtent: number): number {
  return Math.max(48, Math.min(viewportExtent * 0.4, 140))
}

function readAxisPos(axis: DirectScrollAxis | undefined): number {
  return axis ? clampScroll(untracked(() => axis.position.get()), axis.max) : 0
}

function resetAxisOverscroll(axis: DirectScrollAxis): void {
  axis.overscroll = 0
  axis.overscrollRaw = 0
  axis.overscrollSpring = undefined
}

function clearAxisOverscroll(axis: DirectScrollAxis | undefined): boolean {
  if (!axis) return false
  if (axis.overscrollTimer !== undefined) {
    cancelTimeout(axis.overscrollTimer)
    axis.overscrollTimer = undefined
  }
  const had = axis.overscroll !== 0 || axis.overscrollSpring !== undefined
  resetAxisOverscroll(axis)
  return had
}

function bindAxis(
  previous: DirectScrollAxis | undefined, source: Signal<number> | undefined, position: Signal<number>, max: number,
): DirectScrollAxis {
  if (!previous) return { source, position, max, overscroll: 0, overscrollRaw: 0 }
  previous.source = source; previous.position = position; previous.max = max
  return previous
}

function resolveAxisSignal(
  previous: DirectScrollAxis | undefined, source: Signal<number> | undefined, initial = 0,
): Signal<number> {
  if (source) return source
  if (previous && !previous.source) return previous.position
  return signal(previous ? readAxisPos(previous) : initial)
}

function syncStandardAxis(
  previous: DirectScrollAxis | undefined, source: Signal<number> | undefined, max: number,
  followEnd: boolean, initial = 0, allowFollowSnap = true,
): DirectScrollAxis {
  const position = resolveAxisSignal(previous, source, initial)
  const rebound = previous !== undefined && source !== undefined && source !== previous.source
  const distance = !previous
    ? 0
    : rebound
      ? max - clampScroll(untracked(() => source.get()), max)
      : previous.max - readAxisPos(previous)
  if (followEnd && allowFollowSnap && distance <= scrollEndTolerance) position.set(max)
  else if (!source) position.set(clampScroll(untracked(() => position.get()), max))
  return bindAxis(previous, source, position, max)
}

function setAxisOffset(axis: DirectScrollAxis, next: number): boolean {
  const cleared = clearAxisOverscroll(axis)
  const clamped = clampScroll(next, axis.max)
  if (Object.is(clamped, untracked(() => axis.position.get()))) return cleared
  axis.position.set(clamped)
  return true
}

function moveAxis(axis: DirectScrollAxis | undefined, delta: number): boolean {
  if (!axis || !(axis.max > 0) || delta === 0) return false
  const cur = readAxisPos(axis), next = clampScroll(cur + delta, axis.max)
  if (next === cur) return false
  axis.position.set(next)
  return true
}

function consumeAxisHard(axis: DirectScrollAxis | undefined, delta: number): number {
  moveAxis(axis, delta)
  return axis && axis.max > 0 ? delta : 0
}

function scrollViewportReady(entry: DirectScrollEntry, bounds: Readonly<Bounds>): boolean {
  if (viewportLayoutOf(entry.node)) return bounds.width > 0 && bounds.height > 0
  return (!entry.x || bounds.width > 0) && (!entry.y || bounds.height > 0)
}

function viewportWindowNeedsRefill(
  node: HostNode, window: ScrollWindow, boundsWidth: number, boundsHeight: number,
  scrollX: number, scrollY: number, vp: NonNullable<ReturnType<typeof viewportLayoutOf>>,
): boolean {
  const visible = visibleScrollWindow(window.extent, { width: boundsWidth, height: boundsHeight }, scrollX, scrollY)
  return !coversViewport(window.coverage, visible, window.axis) || vp.reusesWindow?.(node, window, visible) === false
}

function bindViewportAxes(
  entry: DirectScrollEntry, axis: NonNullable<ScrollSpecProps["axis"]>,
  primarySource: Signal<number> | undefined, primaryPos: Signal<number>,
  offsetX: Signal<number> | undefined, secondaryPos: Signal<number> | undefined,
  contentWidth: number, contentHeight: number, boundsWidth: number, boundsHeight: number,
): void {
  const horizontal = axis === "horizontal"
  const maxX = Math.max(0, contentWidth - boundsWidth), maxY = Math.max(0, contentHeight - boundsHeight)
  entry.x = horizontal ? bindAxis(entry.x, primarySource, primaryPos, maxX) : (axis === "both" ? bindAxis(entry.x, offsetX, secondaryPos!, maxX) : undefined)
  entry.y = horizontal ? undefined : bindAxis(entry.y, primarySource, primaryPos, maxY)
}

function resolveInnerScrollWindow(
  node: HostNode, window: ScrollWindow | undefined, contentWidth: number, contentHeight: number,
  boundsWidth: number, boundsHeight: number, scrollX: number, scrollY: number,
): LayoutWindow {
  if (window) return innerScrollWindow(window, node.padding)
  const extent = { x: 0, y: 0, width: contentWidth, height: contentHeight }
  return innerScrollWindow({ extent, visible: visibleScrollWindow(extent, { width: boundsWidth, height: boundsHeight }, scrollX, scrollY), coverage: extent }, node.padding)
}

function mountedScrollControllers(root: HostNode, overlays: ReadonlySet<OverlayNode>): Set<ScrollController> {
  const controllers = new Set<ScrollController>()
  const visit = (node: HostNode): void => {
    if (node.spec.kind === "scroll" && node.spec.props.controller) controllers.add(node.spec.props.controller)
    for (const child of node.children) visit(child)
  }
  visit(root)
  for (const ov of overlays) visit(ov.root)
  return controllers
}

function findDescendantById(root: HostNode, id: ViewId): HostNode | undefined {
  const stack: HostNode[] = [...root.layoutChildren]
  while (stack.length > 0) {
    const cur = stack.pop()!
    if (cur.spec.props.id === id) return cur
    if (cur.spec.kind === "scroll") continue
    const kids = cur.layoutChildren
    for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i])
  }
  return undefined
}

export interface DirectScrollSyncResult {
  readonly scrollX: number
  readonly scrollY: number
  readonly maxX: number
  readonly maxY: number
  readonly viewportRefilled: boolean
  readonly contentWidth: number
  readonly contentHeight: number
}

export class DirectScrollCoordinator {
  private readonly entries = new Map<HostNode, DirectScrollEntry>()
  private readonly dirtyMetrics = new Set<HostNode>()
  private readonly dirtyViewports = new Set<HostNode>()
  private readonly bouncingNodes = new Set<HostNode>()
  private readonly releasedControllers = new Map<ScrollController, () => void>()
  private readonly deferredRequests = new Map<HostNode, ScrollRequest>()
  private readonly requests = new Map<OverlayNode | undefined, Map<HostNode, ScrollRequest>>()
  private readonly seededOffsets = new WeakMap<HostNode, [number, number]>()

  constructor(
    private readonly markNodeDirty: (node: HostNode) => void,
    private readonly wake: () => void,
  ) {}

  get hasScrollRequests(): boolean { return this.requests.size > 0 }
  get hasOverscrollWork(): boolean { return this.bouncingNodes.size > 0 }
  get activeOverscrollAnimations(): number { return this.bouncingNodes.size }
  get hasDirtyViewports(): boolean { return this.dirtyViewports.size > 0 }
  getEntry(node: HostNode): DirectScrollEntry | undefined { return this.entries.get(node) }
  seedOffset(node: HostNode, x: number, y: number): void { this.seededOffsets.set(node, [x, y]) }

  private markScrollDirty(node: HostNode, wake = false): void {
    this.markNodeDirty(node)
    this.dirtyMetrics.add(node)
    if (wake) this.wake()
  }

  private clearRequest(overlay: OverlayNode | undefined, node: HostNode, expected?: ScrollRequest): void {
    const map = this.requests.get(overlay)
    if (!map || (expected !== undefined && map.get(node) !== expected)) return
    map.delete(node)
    if (map.size === 0) this.requests.delete(overlay)
  }

  exportOffsets(emit: (node: HostNode, x: number, y: number) => void): void {
    for (const [node, entry] of this.entries) {
      const x = readAxisPos(entry.x), y = readAxisPos(entry.y)
      if (x !== 0 || y !== 0) emit(node, x, y)
    }
  }

  exportViewportResults(emit: (node: HostNode, result: LayoutViewportResult) => void): void {
    for (const [node, entry] of this.entries) {
      if (entry.lastViewportResult) { emit(node, entry.lastViewportResult); entry.lastViewportResult = undefined }
    }
  }

  /** Advance active rubber-band overscroll springs on the frame clock (zero layout passes). */
  advanceOverscroll(now: number, isReducedMotion?: (node: HostNode) => boolean): boolean {
    if (this.bouncingNodes.size === 0) return false
    let anyMoved = false
    for (const node of [...this.bouncingNodes]) {
      const entry = this.entries.get(node)
      if (!entry) { this.bouncingNodes.delete(node); continue }
      const reduced = isReducedMotion?.(node) === true
      let stillActive = false
      for (const axis of [entry.x, entry.y]) {
        const track = axis?.overscrollSpring
        if (!axis || !track) continue
        if (reduced) {
          resetAxisOverscroll(axis)
        } else {
          const next = track === "pending"
            ? sampleAnimation(settledTrack(axis.overscroll, now), 0, now, overscrollSpringOptions)
            : advanceAnimation(track, now)
          if (next.done || (Math.abs(next.value) < OVERSCROLL_SETTLE_EPSILON && Math.abs(next.velocity) < 0.01)) {
            resetAxisOverscroll(axis)
          } else {
            axis.overscrollSpring = next; axis.overscroll = next.value; stillActive = true
          }
        }
        this.markScrollDirty(node)
        anyMoved = true
      }
      if (!stillActive) this.bouncingNodes.delete(node)
    }
    return anyMoved
  }

  /** Check whether any tracked `LazyList` viewport needs a window refill due to offset/request changes. */
  prepareLazyViewports(): boolean {
    let anyInvalidated = false
    for (const [node, entry] of this.entries) {
      const vp = viewportLayoutOf(node)
      if (!vp) continue
      const needsRefill = Boolean(this.requests.get(node.overlay)?.has(node)) || (
        Boolean(entry.window) && scrollViewportReady(entry, node.bounds) &&
        viewportWindowNeedsRefill(node, entry.window!, node.bounds.width, node.bounds.height, readAxisPos(entry.x), readAxisPos(entry.y), vp)
      )
      if (!needsRefill) continue
      vp.invalidate(node)
      this.dirtyViewports.add(node)
      this.markNodeDirty(node)
      anyInvalidated = true
    }
    return anyInvalidated
  }

  /** Synchronize a `ScrollView` / `LazyList` node (layoutViewport if virtualized, controller, anchor, bounces). */
  syncScrollNode(
    node: HostNode, jsLayout: ReturnType<typeof createLayout>, boundsWidth: number, boundsHeight: number,
    contentWidth: number, contentHeight: number, forceViewportLayout: boolean,
    focusedNode?: HostNode, retainExtra?: readonly (HostNode | undefined)[],
  ): DirectScrollSyncResult {
    const { axis = "vertical", offset, offsetX, anchor, controller } = node.spec.props as ScrollSpecProps
    let entry = this.entries.get(node)
    const isNew = !entry
    if (!entry) {
      entry = {
        node, bounces: false,
        bouncePolicy: new Observation(() => this.syncBouncePolicy(node)),
        offsetObservation: new Observation(() => this.markScrollDirty(node, true)),
        lastVpW: NaN, lastVpH: NaN,
        lastPublishedX: NaN, lastPublishedY: NaN, lastPublishedMaxX: NaN, lastPublishedMaxY: NaN,
        lastPublishedVpW: NaN, lastPublishedVpH: NaN, lastPublishedContentW: NaN, lastPublishedContentH: NaN,
      }
      this.entries.set(node, entry)
    }

    // Clear before internal signal writes (clamp, anchor="end", layoutViewport writeback) so they
    // do not fire `offsetObservation` -> `this.wake()` and schedule a redundant extra frame;
    // `entry.offsetObservation.run(...)` below re-subscribes immediately after resolution.
    entry.offsetObservation.clear()

    if (entry.binding?.controller !== controller) {
      entry.binding?.disconnect()
      entry.binding = controller ? this.bindController(node, controller) : undefined
    }

    const seeded = isNew ? this.seededOffsets.get(node) : undefined
    if (seeded) this.seededOffsets.delete(node)

    let viewportRefilled = false, resolvedContentW = contentWidth, resolvedContentH = contentHeight
    const prevX = entry.x, prevY = entry.y, vpImpl = viewportLayoutOf(node)
    const pendingReq = this.requests.get(node.overlay)?.get(node) ?? this.deferredRequests.get(node)

    if (vpImpl) {
      const horizontal = axis === "horizontal"
      const primarySource = horizontal ? offsetX : offset, prevPrimary = horizontal ? entry.x : entry.y
      const primaryPos = resolveAxisSignal(prevPrimary, primarySource, horizontal ? (seeded?.[0] ?? 0) : (seeded?.[1] ?? 0))
      const secondaryPos = axis === "both" ? resolveAxisSignal(entry.x, offsetX, seeded?.[0] ?? 0) : undefined
      const currentOffset = untracked(() => primaryPos.get())
      const currentOffsetX = secondaryPos ? untracked(() => secondaryPos.get()) : (horizontal ? currentOffset : 0)

      const boundsChanged = entry.lastVpW !== boundsWidth || entry.lastVpH !== boundsHeight
      let needViewportLayout = forceViewportLayout || isNew || !entry.window || boundsChanged || this.dirtyViewports.has(node) || Boolean(pendingReq)
      if (!needViewportLayout && entry.window && boundsWidth > 0 && boundsHeight > 0) {
        const curMaxX = Math.max(0, entry.window.extent.width - boundsWidth)
        const curMaxY = Math.max(0, entry.window.extent.height - boundsHeight)
        const curClampedX = axis !== "vertical" ? clampScroll(horizontal ? currentOffset : currentOffsetX, curMaxX) : 0
        const curClampedY = axis !== "horizontal" ? clampScroll(currentOffset, curMaxY) : 0
        if (viewportWindowNeedsRefill(node, entry.window, boundsWidth, boundsHeight, curClampedX, curClampedY, vpImpl)) {
          vpImpl.invalidate(node); needViewportLayout = true
        }
      }

      let vpResult: LayoutViewportResult | undefined
      if (needViewportLayout && boundsWidth > 0 && boundsHeight > 0) {
        this.dirtyViewports.delete(node)
        vpResult = jsLayout.layoutViewport(node, {
          offset: currentOffset, offsetX: currentOffsetX,
          preserveOffset: !prevPrimary || !primarySource || primarySource === prevPrimary.source,
          followEnd: anchor === "end", request: pendingReq,
          retain: retainExtra && retainExtra.length > 0 ? [focusedNode, ...retainExtra] : [focusedNode],
        })
        if (vpResult) {
          viewportRefilled = true
          entry.window = vpResult.window
          entry.lastViewportResult = vpResult
          resolvedContentW = vpResult.window.extent.width
          resolvedContentH = vpResult.window.extent.height
          node.contentWidth = resolvedContentW
          node.contentHeight = resolvedContentH
        }
      } else {
        resolvedContentW = entry.window?.extent.width ?? resolvedContentW
        resolvedContentH = entry.window?.extent.height ?? resolvedContentH
        node.contentWidth = resolvedContentW
        node.contentHeight = resolvedContentH
      }
      bindViewportAxes(entry, axis, primarySource, primaryPos, offsetX, secondaryPos, resolvedContentW, resolvedContentH, boundsWidth, boundsHeight)
      if (vpResult) {
        if (pendingReq && vpResult.handledRequest) {
          clearAxisOverscroll(entry.x); clearAxisOverscroll(entry.y)
          this.bouncingNodes.delete(node); this.deferredRequests.delete(node)
          this.clearRequest(node.overlay, node, pendingReq)
          entry.descendantRequest = undefined
        } else {
          entry.descendantRequest = pendingReq
        }
        batch(() => {
          primaryPos.set(horizontal ? vpResult!.window.visible.x : vpResult!.window.visible.y)
          if (axis === "both" && entry.x && (vpResult!.writeHorizontalOffset || !offsetX)) setAxisOffset(entry.x, vpResult!.window.visible.x)
        })
        this.dirtyViewports.delete(node)
      } else if (!pendingReq) {
        entry.descendantRequest = undefined
      }
    } else {
      node.contentWidth = contentWidth; node.contentHeight = contentHeight
      const maxX = axis !== "vertical" ? Math.max(0, contentWidth - boundsWidth) : 0
      const maxY = axis !== "horizontal" ? Math.max(0, contentHeight - boundsHeight) : 0
      const allowFollowSnapX = isNew || forceViewportLayout || !prevX || prevX.max !== maxX || (offsetX !== undefined && offsetX !== prevX.source)
      const allowFollowSnapY = isNew || forceViewportLayout || !prevY || prevY.max !== maxY || (offset !== undefined && offset !== prevY.source)
      entry.x = axis !== "vertical" ? syncStandardAxis(entry.x, offsetX, maxX, axis === "horizontal" && anchor === "end", seeded?.[0] ?? 0, allowFollowSnapX) : undefined
      entry.y = axis !== "horizontal" ? syncStandardAxis(entry.y, offset, maxY, anchor === "end", seeded?.[1] ?? 0, allowFollowSnapY) : undefined
    }

    if (isNew) this.syncBouncePolicy(node)
    entry.lastVpW = boundsWidth; entry.lastVpH = boundsHeight
    if (!entry.x) clearAxisOverscroll(prevX)
    if (!entry.y) clearAxisOverscroll(prevY)
    if (!entry.x?.overscrollSpring && !entry.y?.overscrollSpring) this.bouncingNodes.delete(node)

    const deferred = scrollViewportReady(entry, { x: node.bounds.x, y: node.bounds.y, width: boundsWidth, height: boundsHeight })
      ? this.deferredRequests.get(node) : undefined
    if (deferred) { this.deferredRequests.delete(node); this.enqueueRequest(node.overlay, node, deferred) }

    // Track controlled/uncontrolled scroll signals so external writes wake DirectDraw immediately.
    const [clampedX, clampedY] = entry.offsetObservation.run(() => [
      entry!.x ? clampScroll(entry!.x.position.get(), entry!.x.max) : 0,
      entry!.y ? clampScroll(entry!.y.position.get(), entry!.y.max) : 0,
    ] as const)

    const scrollX = clampedX + (entry.x?.overscroll ?? 0), scrollY = clampedY + (entry.y?.overscroll ?? 0)
    if (entry.window) {
      const vis = visibleScrollWindow(entry.window.extent, { width: boundsWidth, height: boundsHeight }, scrollX, scrollY)
      if (!sameBox(vis, entry.window.visible)) entry.window = { ...entry.window, visible: vis }
    }
    if (node.customLayout) {
      node.customLayout.publishWindow(resolveInnerScrollWindow(node, entry.window, resolvedContentW, resolvedContentH, boundsWidth, boundsHeight, scrollX, scrollY))
    }
    const maxX = entry.x?.max ?? 0, maxY = entry.y?.max ?? 0
    if (
      entry.lastPublishedX !== scrollX || entry.lastPublishedY !== scrollY ||
      entry.lastPublishedMaxX !== maxX || entry.lastPublishedMaxY !== maxY ||
      entry.lastPublishedVpW !== boundsWidth || entry.lastPublishedVpH !== boundsHeight ||
      entry.lastPublishedContentW !== resolvedContentW || entry.lastPublishedContentH !== resolvedContentH ||
      viewportRefilled || isNew
    ) {
      this.dirtyMetrics.add(node)
    }

    return { scrollX, scrollY, maxX, maxY, viewportRefilled, contentWidth: resolvedContentW, contentHeight: resolvedContentH }
  }

  /** Consume wheel / trackpad scroll on `node` (supports `bounces` rubber-banding + `onScroll` + `LazyList`). */
  consumeWheel(
    node: HostNode, dx: number, dy: number, mode: ScrollUnit, viewportW: number, viewportH: number, meta?: WheelSampleMeta,
  ): { readonly consumedX: number; readonly consumedY: number } {
    const entry = this.entries.get(node)
    if (!entry) return { consumedX: 0, consumedY: 0 }
    const rx = wheelDistance(dx, mode, viewportW), ry = wheelDistance(dy, mode, viewportH), { bounces } = entry
    let consumedX = 0, consumedY = 0
    batch(() => {
      consumedX = this.consumeAxis(entry, entry.x, rx, viewportW, bounces, meta?.phase, meta?.momentumPhase)
      consumedY = this.consumeAxis(entry, entry.y, ry, viewportH, bounces, meta?.phase, meta?.momentumPhase)
    })
    if (consumedX !== 0 || consumedY !== 0) this.markScrollDirty(node, true)
    return { consumedX, consumedY }
  }

  setAxisOffset(node: HostNode, axis: "x" | "y", next: number): boolean {
    const target = axis === "x" ? this.entries.get(node)?.x : this.entries.get(node)?.y
    if (!target) return false
    const moved = setAxisOffset(target, next)
    if (moved) this.markScrollDirty(node, true)
    return moved
  }

  scrollBy(node: HostNode, dx: number, dy: number): boolean {
    const entry = this.entries.get(node)
    if (!entry) return false
    const moved = batch(() => { const mx = moveAxis(entry.x, dx); const my = moveAxis(entry.y, dy); return mx || my })
    if (moved) this.markScrollDirty(node, true)
    return moved
  }

  resolveScrollRequests(
    overlay: OverlayNode | undefined, backend: SharedSceneBackend,
  ): false | "offset" | "window" {
    const reqs = this.requests.get(overlay)
    if (!reqs || reqs.size === 0) return false
    this.requests.delete(overlay)
    return batch(() => {
      let changed: false | "offset" | "window" = false
      for (const [node, request] of reqs) {
        const entry = this.entries.get(node)
        if (!entry) continue
        if (!scrollViewportReady(entry, node.bounds)) { this.deferredRequests.set(node, request); continue }
        if (viewportLayoutOf(node) && entry.descendantRequest !== request) { this.enqueueRequest(overlay, node, request); continue }
        const { x, y } = entry
        let moved = false
        if (!("id" in request)) {
          const nextX = x && resolveScrollAxisRequest(request, true, Math.max(0, node.bounds.width - node.padding.horizontal), x.max, readAxisPos(x))
          const nextY = y && resolveScrollAxisRequest(request, false, Math.max(0, node.bounds.height - node.padding.vertical), y.max, readAxisPos(y))
          const movedX = Boolean(x && nextX !== undefined && setAxisOffset(x, nextX))
          const movedY = Boolean(y && nextY !== undefined && setAxisOffset(y, nextY))
          moved = movedX || movedY
        } else {
          const target = findDescendantById(node, request.id)
          const rel = target && computeDirectRelativeMatrix(target, node, backend)
          if (!target || !rel) continue
          const box = transformBounds(rel, { x: 0, y: 0, width: target.bounds.width, height: target.naturalHeight ?? target.bounds.height })
          const curX = readAxisPos(x), curY = readAxisPos(y)
          // `rel` already includes `-curX, -curY` scroll translation; add `curX, curY` back to obtain content coordinates.
          const movedX = Boolean(x && setAxisOffset(x, alignedScroll(request.align, box.x + curX, box.width, node.bounds.width, curX)))
          const movedY = Boolean(y && setAxisOffset(y, alignedScroll(request.align, box.y + curY, box.height, node.bounds.height, curY)))
          moved = movedX || movedY
        }
        if (moved) {
          if (!entry.x?.overscrollSpring && !entry.y?.overscrollSpring) this.bouncingNodes.delete(node)
          this.markScrollDirty(node)
          changed = entry.window ? "window" : changed || "offset"
        }
      }
      return changed
    })
  }

  flushScrollReleases(root?: HostNode, overlays?: ReadonlySet<OverlayNode>): void {
    if (this.releasedControllers.size === 0) return
    const mounted = root ? mountedScrollControllers(root, overlays ?? new Set()) : undefined
    for (const [controller, reset] of [...this.releasedControllers]) {
      if (mounted?.has(controller) || this.releasedControllers.get(controller) !== reset) continue
      this.releasedControllers.delete(controller)
      reset()
    }
  }

  publishScrollMetrics(root: HostNode, overlays: ReadonlySet<OverlayNode>): void {
    this.flushScrollReleases(root, overlays)
    if (this.dirtyMetrics.size === 0) return
    const nodes = [...this.dirtyMetrics]
    this.dirtyMetrics.clear()
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i], entry = this.entries.get(node)
      if (!entry) continue
      const offX = entry.x ? readAxisPos(entry.x) + entry.x.overscroll : 0
      const offY = entry.y ? readAxisPos(entry.y) + entry.y.overscroll : 0
      entry.lastPublishedX = offX; entry.lastPublishedY = offY
      entry.lastPublishedMaxX = entry.x?.max ?? 0; entry.lastPublishedMaxY = entry.y?.max ?? 0
      entry.lastPublishedVpW = node.bounds.width; entry.lastPublishedVpH = node.bounds.height
      entry.lastPublishedContentW = node.contentWidth; entry.lastPublishedContentH = node.contentHeight
      const innerWindow = resolveInnerScrollWindow(node, entry.window, node.contentWidth, node.contentHeight, node.bounds.width, node.bounds.height, offX, offY)
      node.customLayout?.publishLiveWindow(innerWindow)
      entry.binding?.publish(
        { offset: offY, maxOffset: entry.y?.max ?? 0, viewportHeight: node.bounds.height, contentHeight: node.contentHeight },
        { offset: offX, maxOffset: entry.x?.max ?? 0, viewportWidth: node.bounds.width, contentWidth: node.contentWidth },
        entry.y === undefined, innerWindow,
      )
    }
  }

  removeNode(node: HostNode): void {
    this.dirtyMetrics.delete(node); this.dirtyViewports.delete(node)
    this.bouncingNodes.delete(node); this.deferredRequests.delete(node)
    for (const [ov, map] of this.requests) { map.delete(node); if (map.size === 0) this.requests.delete(ov) }
    const entry = this.entries.get(node)
    if (!entry) return
    this.entries.delete(node)
    entry.bouncePolicy.clear(); entry.offsetObservation.clear()
    clearAxisOverscroll(entry.x); clearAxisOverscroll(entry.y)
    entry.binding?.disconnect()
  }

  releaseAll(flushControllers = false): void {
    for (const node of [...this.entries.keys()]) this.removeNode(node)
    if (flushControllers) this.flushScrollReleases()
  }

  dispose(): void { this.releaseAll(true); this.releasedControllers.clear() }

  private syncBouncePolicy(node: HostNode): void {
    const entry = this.entries.get(node)
    if (!entry) return
    entry.bounces = entry.bouncePolicy.run(() => Boolean(readHostInput(node, "bounces")))
    if (entry.bounces) return
    const clearedX = clearAxisOverscroll(entry.x), clearedY = clearAxisOverscroll(entry.y)
    this.bouncingNodes.delete(node)
    if (clearedX || clearedY) { this.markNodeDirty(node); this.wake() }
  }

  private startSpringBack(entry: DirectScrollEntry, axis: DirectScrollAxis): void {
    if (axis.overscrollTimer !== undefined) { cancelTimeout(axis.overscrollTimer); axis.overscrollTimer = undefined }
    if (Math.abs(axis.overscroll) < OVERSCROLL_SETTLE_EPSILON) {
      resetAxisOverscroll(axis)
    } else {
      axis.overscrollSpring = "pending"
      this.bouncingNodes.add(entry.node)
    }
    this.markNodeDirty(entry.node); this.wake()
  }

  private armReboundTimer(entry: DirectScrollEntry, axis: DirectScrollAxis): void {
    if (axis.overscrollTimer !== undefined) cancelTimeout(axis.overscrollTimer)
    axis.overscrollTimer = scheduleTimeout(() => {
      axis.overscrollTimer = undefined
      if (axis.overscroll !== 0) this.startSpringBack(entry, axis)
    }, OVERSCROLL_REBOUND_DELAY_MS)
  }

  private applyOverscroll(
    entry: DirectScrollEntry, axis: DirectScrollAxis, nextRaw: number, bandExtent: number, phase: GestureStreamPhase | undefined,
  ): void {
    axis.overscrollRaw = nextRaw
    axis.overscroll = Math.sign(nextRaw) * rubberBand(Math.abs(nextRaw), bandExtent, OVERSCROLL_RESISTANCE)
    this.markNodeDirty(entry.node); this.wake()
    if (phase === undefined) this.armReboundTimer(entry, axis)
  }

  private consumeAxis(
    entry: DirectScrollEntry, axis: DirectScrollAxis | undefined, delta: number, viewportExtent: number,
    bounces: boolean, phase: GestureStreamPhase | undefined, momentumPhase: GestureStreamPhase | undefined,
  ): number {
    if (!bounces) return consumeAxisHard(axis, delta)
    if (!axis || !(axis.max > 0)) return 0
    if (phase === "ended" || phase === "cancelled") {
      if (axis.overscroll !== 0 && !axis.overscrollSpring) this.startSpringBack(entry, axis)
      return 0
    }
    if (momentumPhase !== undefined) {
      if (axis.overscroll !== 0) { if (!axis.overscrollSpring) this.startSpringBack(entry, axis); return delta }
      return consumeAxisHard(axis, delta)
    }
    if (delta === 0) return 0
    if (axis.overscrollSpring) {
      axis.overscrollSpring = undefined
      if (!entry.x?.overscrollSpring && !entry.y?.overscrollSpring) this.bouncingNodes.delete(entry.node)
    }
    if (axis.overscrollTimer !== undefined) { cancelTimeout(axis.overscrollTimer); axis.overscrollTimer = undefined }

    const bandExtent = overscrollDimension(viewportExtent)
    let remaining = delta
    if (axis.overscroll !== 0 && Math.sign(remaining) !== Math.sign(axis.overscroll)) {
      const raw = axis.overscrollRaw || axis.overscroll
      if (Math.abs(remaining) >= Math.abs(raw)) {
        remaining += raw; axis.overscrollRaw = 0; axis.overscroll = 0
        this.markNodeDirty(entry.node); this.wake()
      } else {
        this.applyOverscroll(entry, axis, raw + remaining, bandExtent, phase)
        return delta
      }
    }

    const cur = readAxisPos(axis), rawNext = cur + remaining, clamped = clampScroll(rawNext, axis.max)
    if (clamped !== cur) axis.position.set(clamped)
    const overflow = rawNext - clamped
    if (overflow !== 0) this.applyOverscroll(entry, axis, axis.overscrollRaw + overflow, bandExtent, phase)
    return delta
  }

  private bindController(node: HostNode, controller: ScrollController) {
    const overlay = node.overlay
    const binding = controller[attachScrollController](
      request => { this.deferredRequests.delete(node); this.enqueueRequest(overlay, node, request); this.markNodeDirty(node); this.wake() },
      () => node.spec.kind === "scroll" && node.spec.props.controller === controller,
    )
    this.releasedControllers.delete(controller)
    return {
      controller, publish: binding.publish,
      disconnect: () => {
        const reset = binding.detach()
        if (reset) this.releasedControllers.set(controller, reset)
        this.deferredRequests.delete(node)
        this.clearRequest(overlay, node)
      },
    }
  }

  private enqueueRequest(overlay: OverlayNode | undefined, node: HostNode, request: ScrollRequest): void {
    let map = this.requests.get(overlay)
    if (!map) this.requests.set(overlay, map = new Map())
    map.set(node, request)
  }
}
