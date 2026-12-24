import type { PointerCursor } from "../input/events"
import { interact, type InteractSubscriber } from "../input/interact"
import { Overlay } from "./composites"
import { createComponent, insert, mountHost, Show } from "./fine-tree"
import { createGeometry } from "./primitives"
import { createMemo, createSignal, onCleanup, signal, untracked, type Accessor } from "./reactive"
import { createSeamLayout, mountSeamHost, resolveSeamCenter, type SeamAlign, type SeamAxis, type SeamInset } from "./seam"
import type { Child, HostNode } from "./tree-nodes"
import {
  createOverlayAnchor, dimension, type Bounds, type ContainerProps, type OverlayAnchor, type Point, type RectProps,
} from "./views"

export interface ActiveDrag<Data = unknown> {
  /** Application-defined item category (for example `"card"`, `"task"`, or `"layer"`). */
  readonly type: string
  /** Payload carried by the drag session. */
  readonly data: Data
  /** Scene-space pointer position where the drag began. */
  readonly startPoint: Readonly<Point>
  /** Current scene-space pointer position. */
  readonly point: Readonly<Point>
  /** Offset from the source view's top-left corner to the initial pointer press, in CSS px. */
  readonly grabOffset: Readonly<Point>
  /** ID of the currently hovered accepting drop target, if any. */
  readonly overTargetId?: string
  /** Optional floating preview renderer supplied by the draggable source. */
  readonly preview?: (data: Data) => Child
}

export interface DragTargetEvent<Data = unknown> {
  readonly type: string
  readonly data: Data
  /** Current pointer position in scene CSS pixels. */
  readonly point: Readonly<Point>
  /** Pointer position relative to the drop target's top-left corner in CSS pixels. */
  readonly localPoint: Readonly<Point>
  /** Drop target bounds in scene CSS pixels. */
  readonly targetBounds: Readonly<Bounds>
  readonly targetId?: string
}

export interface DraggableOptions<Data = unknown> {
  readonly type: string
  readonly data: Data | (() => Data)
  readonly disabled?: boolean | (() => boolean)
  /** Minimum pointer travel in CSS px before drag activation (defaults to `5`). */
  readonly threshold?: number
  /** Optional floating drag ghost rendered inside `<DragOverlay />`. */
  readonly preview?: (data: Data) => Child
  onDragStart?(drag: ActiveDrag<Data>): void
  onDragEnd?(result: {
    readonly drag: ActiveDrag<Data>
    readonly dropped: boolean
    readonly targetId?: string
  }): void
}

export interface DraggableBinding {
  /** Spread onto a host view (`<Rect {...drag.props} />`), or pass `drag.interact` into `interact={[...]}`. */
  readonly props: {
    readonly anchorRef: OverlayAnchor
    readonly interact: InteractSubscriber
    readonly cursor: PointerCursor
  }
  readonly anchorRef: OverlayAnchor
  readonly interact: InteractSubscriber
  /** True while this specific draggable instance is actively being dragged. */
  readonly isDragging: Accessor<boolean>
}

export type DropAccepts<Data = unknown> =
  | string
  | readonly string[]
  | ((type: string, data: Data) => boolean)

export interface DropTargetOptions<Data = unknown> {
  readonly id?: string
  readonly accepts: DropAccepts<Data>
  readonly disabled?: boolean | (() => boolean)
  /** Higher priority wins when targets overlap (defaults to `0`; ties favor smaller area / nested targets). */
  readonly priority?: number
  onDragEnter?(event: DragTargetEvent<Data>): void
  onDragOver?(event: DragTargetEvent<Data>): void
  onDragLeave?(event: DragTargetEvent<Data>): void
  onDrop?(event: DragTargetEvent<Data>): void
}

export interface DropTargetBinding {
  /** Spread onto a host view (`<Col {...drop.props} />`). */
  readonly props: {
    readonly anchorRef: OverlayAnchor
  }
  /** True while an accepted drag is hovering over this drop target. */
  readonly isOver: Accessor<boolean>
  /** True while any active drag matches this target's `accepts` rule. */
  readonly canDrop: Accessor<boolean>
}

export interface DragDropController<Data = unknown> {
  /** Current active drag snapshot, or `undefined` when idle. */
  readonly active: Accessor<ActiveDrag<Data> | undefined>
  /** Register a host view as a draggable source (automatically cleaned up with the current reactive owner). */
  draggable(options: DraggableOptions<Data>): DraggableBinding
  /** Register a host view as a drop target (automatically cleaned up with the current reactive owner). */
  dropTarget(options: DropTargetOptions<Data>): DropTargetBinding
  /** Cancel any in-progress drag programmatically. */
  cancel(): void
  /** @internal Reactive session token & pointer position for zero-layout `<DragOverlay />` transforms. */
  readonly _internal: {
    readonly session: Accessor<{ readonly id: number; readonly drag: ActiveDrag<Data> } | undefined>
    readonly position: { get(): { translateX: number; translateY: number } }
  }
}

export interface DragOverlayProps<Data = unknown> {
  readonly controller: DragDropController<Data>
  /** Fallback renderer when a draggable source does not specify its own `preview`. */
  readonly children?: (drag: ActiveDrag<Data>) => Child
}

export interface DropSlotState<Data = unknown> {
  /** True while an accepted drag is hovering over this insertion slot. */
  readonly isOver: Accessor<boolean>
  /** True while an accepted drag is active anywhere in this controller. */
  readonly canDrop: Accessor<boolean>
  /** Active drag snapshot, if any. */
  readonly active: Accessor<ActiveDrag<Data> | undefined>
}

export interface DropSlotProps<Data = unknown> {
  readonly controller: DragDropController<Data>
  /** Optional identifier forwarded to `DropTargetEvent.targetId` and `onDragEnd`. */
  readonly id?: string
  /** Accepted drag type(s) or predicate. */
  readonly accepts: DropAccepts<Data>
  /** Stack flow axis: `"vertical"` (default, 0px height inside `<Col>`) or `"horizontal"` (0px width inside `<Row>`). */
  readonly axis?: SeamAxis
  /** Straddling hit-zone thickness across the seam in CSS px. Defaults to `16`. */
  readonly hitSize?: number
  /** Trim the insertion slot from the start/end edges along the seam. */
  readonly inset?: number | SeamInset
  /** Restrict the insertion slot to a centered length along the seam in CSS px. */
  readonly length?: number
  /** Alignment of the hit region relative to the 0px seam. Defaults to `"center"`. */
  readonly align?: SeamAlign
  /** Z-index relative to adjacent siblings. Defaults to `2`. */
  readonly zIndex?: number
  /** Hit-test priority over overlapping container drop targets. Defaults to `10`. */
  readonly priority?: number
  /** Disable this insertion slot. */
  readonly disabled?: boolean | (() => boolean)
  readonly onDragEnter?: (event: DragTargetEvent<Data>) => void
  readonly onDragOver?: (event: DragTargetEvent<Data>) => void
  readonly onDragLeave?: (event: DragTargetEvent<Data>) => void
  readonly onDrop?: (event: DragTargetEvent<Data>) => void
  /** Optional custom indicator renderer. Omit for an on-demand accent insertion line with end cap. */
  readonly children?: Child | ((state: DropSlotState<Data>) => Child)
}

interface RegisteredTarget<Data> {
  readonly options: DropTargetOptions<Data>
  readonly bounds: () => Bounds | undefined
  readonly setOver: (over: boolean) => void
}

function readBool(source: boolean | (() => boolean) | undefined): boolean {
  return typeof source === "function" ? source() : source === true
}

function matchesAccepts<Data>(accepts: DropAccepts<Data>, type: string, data: Data): boolean {
  if (typeof accepts === "string") return accepts === type
  if (typeof accepts === "function") return accepts(type, data)
  return accepts.includes(type)
}

function containsPoint(bounds: Readonly<Bounds>, point: Readonly<Point>): boolean {
  return point.x >= bounds.x && point.y >= bounds.y &&
    point.x <= bounds.x + bounds.width && point.y <= bounds.y + bounds.height
}

function makeTargetEvent<Data>(
  drag: ActiveDrag<Data>,
  target: RegisteredTarget<Data>,
  bounds: Readonly<Bounds>,
): DragTargetEvent<Data> {
  return {
    type: drag.type,
    data: drag.data,
    point: drag.point,
    localPoint: { x: drag.point.x - bounds.x, y: drag.point.y - bounds.y },
    targetBounds: bounds,
    targetId: target.options.id,
  }
}

/**
 * Create a coordinated in-app Drag & Drop controller built on `interact` pointer capture
 * and `<Overlay>` for smooth, zero-layout-shift floating previews and hit-tested drop targets.
 */
export function createDragDrop<Data = unknown>(): DragDropController<Data> {
  const [active, setActive] = createSignal<ActiveDrag<Data> | undefined>(undefined)
  const [session, setSession] = createSignal<{ readonly id: number; readonly drag: ActiveDrag<Data> } | undefined>(undefined)
  const previewPos = signal<{ translateX: number; translateY: number }>({ translateX: 0, translateY: 0 })

  const targets = new Set<RegisteredTarget<Data>>()
  let nextSessionId = 0
  let activeSourceKey: symbol | undefined
  let activeOnDragEnd: DraggableOptions<Data>["onDragEnd"]
  let hoveredTarget: RegisteredTarget<Data> | undefined
  let hoveredBounds: Bounds | undefined

  function findHitTarget(drag: ActiveDrag<Data>): { target: RegisteredTarget<Data>; bounds: Bounds } | undefined {
    let best: { target: RegisteredTarget<Data>; bounds: Bounds; priority: number; area: number } | undefined
    for (const target of targets) {
      if (untracked(() => readBool(target.options.disabled))) continue
      if (!matchesAccepts(target.options.accepts, drag.type, drag.data)) continue
      const bounds = untracked(target.bounds)
      if (!bounds || bounds.width <= 0 || bounds.height <= 0) continue
      if (!containsPoint(bounds, drag.point)) continue
      const priority = target.options.priority ?? 0
      const area = bounds.width * bounds.height
      if (!best || priority > best.priority || (priority === best.priority && area <= best.area)) {
        best = { target, bounds, priority, area }
      }
    }
    return best ? { target: best.target, bounds: best.bounds } : undefined
  }

  function updateHover(drag: ActiveDrag<Data>): ActiveDrag<Data> {
    const hit = findHitTarget(drag)
    const nextTarget = hit?.target
    const nextBounds = hit?.bounds
    if (hoveredTarget !== nextTarget) {
      if (hoveredTarget && hoveredBounds) {
        hoveredTarget.setOver(false)
        hoveredTarget.options.onDragLeave?.(makeTargetEvent(drag, hoveredTarget, hoveredBounds))
      }
      hoveredTarget = nextTarget
      hoveredBounds = nextBounds
      if (hoveredTarget && hoveredBounds) {
        hoveredTarget.setOver(true)
        hoveredTarget.options.onDragEnter?.(makeTargetEvent(drag, hoveredTarget, hoveredBounds))
      }
    } else if (hoveredTarget && nextBounds) {
      hoveredBounds = nextBounds
    }
    if (hoveredTarget && hoveredBounds) {
      hoveredTarget.options.onDragOver?.(makeTargetEvent(drag, hoveredTarget, hoveredBounds))
    }
    const overTargetId = hoveredTarget?.options.id
    return overTargetId === drag.overTargetId ? drag : { ...drag, overTargetId }
  }

  function finish(commitDrop: boolean): void {
    const current = untracked(active)
    const endCallback = activeOnDragEnd
    const target = hoveredTarget
    const bounds = hoveredBounds
    hoveredTarget = undefined
    hoveredBounds = undefined
    activeSourceKey = undefined
    activeOnDragEnd = undefined
    if (target) target.setOver(false)
    setActive(undefined)
    setSession(undefined)
    if (!current) return

    let dropped = false
    let targetId: string | undefined
    if (commitDrop && target && bounds) {
      dropped = true
      targetId = target.options.id
      target.options.onDrop?.(makeTargetEvent(current, target, bounds))
    } else if (target && bounds) {
      target.options.onDragLeave?.(makeTargetEvent(current, target, bounds))
    }
    endCallback?.({ drag: current, dropped, targetId })
  }

  function cancel(): void {
    finish(false)
  }

  function draggable(options: DraggableOptions<Data>): DraggableBinding {
    const sourceKey = Symbol("draggable")
    const anchorRef = createOverlayAnchor()
    const geometry = createGeometry(anchorRef)
    const isDragging = createMemo(() => active() !== undefined && activeSourceKey === sourceKey)

    const stepPointer = (event: { canvasPosition: Readonly<Point> }, commit: boolean) => {
      const current = untracked(active)
      if (!current || activeSourceKey !== sourceKey) return
      const point = { x: event.canvasPosition.x, y: event.canvasPosition.y }
      previewPos.set({ translateX: point.x - current.grabOffset.x, translateY: point.y - current.grabOffset.y })
      setActive(() => updateHover({ ...current, point }))
      if (commit) finish(true)
    }

    const threshold = Math.max(0, options.threshold ?? 5)

    const dragSub = interact((target) => {
      let sessionCleanup: (() => void) | null = null
      const clearSession = (): void => {
        if (sessionCleanup) {
          const fn = sessionCleanup
          sessionCleanup = null
          fn()
        }
      }

      const offDown = target.on("pointerdown", (downEv) => {
        if (downEv.button !== 0 || readBool(options.disabled)) return
        clearSession()
        const activeId = downEv.pointerId
        const startPoint = { x: downEv.canvasPosition.x, y: downEv.canvasPosition.y }
        let started = false

        const beginSession = (point: Point): void => {
          started = true
          if (untracked(active)) finish(false)
          const data = typeof options.data === "function" ? (options.data as () => Data)() : options.data
          const frame = untracked(geometry)?.frame
          const grabOffset = frame
            ? { x: startPoint.x - frame.x, y: startPoint.y - frame.y }
            : { x: 0, y: 0 }
          activeSourceKey = sourceKey
          activeOnDragEnd = options.onDragEnd
          previewPos.set({ translateX: point.x - grabOffset.x, translateY: point.y - grabOffset.y })
          let drag: ActiveDrag<Data> = {
            type: options.type,
            data,
            startPoint,
            point,
            grabOffset,
            preview: options.preview,
          }
          setActive(() => drag)
          setSession({ id: ++nextSessionId, drag })
          options.onDragStart?.(drag)
          if (activeSourceKey !== sourceKey) return
          drag = updateHover(drag)
          setActive(() => drag)
        }

        if (threshold === 0) beginSession(startPoint)

        const offMove = target.on("pointermove", (mv) => {
          if (mv.pointerId !== activeId) return
          if (!started) {
            const dist = Math.hypot(mv.canvasPosition.x - startPoint.x, mv.canvasPosition.y - startPoint.y)
            if (dist < threshold) return
            beginSession({ x: mv.canvasPosition.x, y: mv.canvasPosition.y })
            return
          }
          stepPointer(mv, false)
        })
        const offUp = target.on("pointerup", (up) => {
          if (up.pointerId !== activeId) return
          clearSession()
          if (started) stepPointer(up, true)
        })
        const offCancel = target.on("pointercancel", (cn) => {
          if (cn.pointerId !== activeId) return
          clearSession()
          if (started && activeSourceKey === sourceKey) finish(false)
        })
        sessionCleanup = () => {
          offMove()
          offUp()
          offCancel()
        }
      })

      return () => {
        clearSession()
        offDown()
      }
    })

    onCleanup(() => {
      if (activeSourceKey === sourceKey) finish(false)
    })

    return {
      props: { anchorRef, interact: dragSub, cursor: "grab" },
      anchorRef,
      interact: dragSub,
      isDragging,
    }
  }

  function dropTarget(options: DropTargetOptions<Data>): DropTargetBinding {
    const anchorRef = createOverlayAnchor()
    const geometry = createGeometry(anchorRef)
    const [isOver, setOver] = createSignal(false)
    const canDrop = createMemo(() => {
      const current = active()
      if (!current || readBool(options.disabled)) return false
      return matchesAccepts(options.accepts, current.type, current.data)
    })
    const entry: RegisteredTarget<Data> = {
      options,
      bounds: () => geometry()?.frame,
      setOver,
    }
    targets.add(entry)
    onCleanup(() => {
      if (hoveredTarget === entry) {
        hoveredTarget = undefined
        hoveredBounds = undefined
      }
      targets.delete(entry)
    })
    return {
      props: { anchorRef },
      isOver,
      canDrop,
    }
  }

  return {
    active,
    draggable,
    dropTarget,
    cancel,
    _internal: {
      session,
      position: previewPos,
    },
  }
}

/**
 * Renders the active drag preview inside a non-interactive `<Overlay>` using GPU transforms
 * so dragging floats smoothly across clipped containers with zero layout passes.
 */
export function DragOverlay<Data = unknown>(props: DragOverlayProps<Data>): Child {
  const { session, position } = props.controller._internal
  return createComponent(Overlay, {
    get open() { return session() !== undefined },
    interactive: false,
    placement: { kind: "absolute", x: 0, y: 0 },
    transform: position,
    get children() {
      return createComponent(Show, {
        get when() { return session() },
        keyed: true,
        children(entry: Accessor<{ readonly id: number; readonly drag: ActiveDrag<Data> }>) {
          const drag = untracked(entry).drag
          const content = drag.preview ? drag.preview(drag.data) : props.children?.(drag)
          if (content == null) return null
          const host = mountHost("col", { pointerEvents: "none" })
          insert(host, () => content)
          return host
        },
      })
    },
  })
}

/**
 * Zero-footprint DnD insertion slot for `<Col>` lists, trees, and `<Row>` strips.
 * Occupies `0px` in parent layout flow (and never doubles parent `gap` spacing) while projecting a
 * straddling hit target that activates for matching drags and mounts an insertion indicator on hover.
 */
export function DropSlot<Data = unknown>(props: DropSlotProps<Data>): HostNode {
  const axis = (): SeamAxis => props.axis ?? "vertical"
  const isVertical = () => axis() === "vertical"
  const resolvedHitSize = () => Math.max(2, dimension(props.hitSize ?? 16))

  const drop = props.controller.dropTarget({
    get id() { return props.id },
    get accepts() { return props.accepts },
    get priority() { return props.priority ?? 10 },
    disabled: () => readBool(props.disabled),
    onDragEnter: event => props.onDragEnter?.(event),
    onDragOver: event => props.onDragOver?.(event),
    onDragLeave: event => props.onDragLeave?.(event),
    onDrop: event => props.onDrop?.(event),
  })

  const state: DropSlotState<Data> = {
    isOver: drop.isOver,
    canDrop: drop.canDrop,
    active: props.controller.active,
  }

  const layout = createSeamLayout({
    axis,
    hitSize: resolvedHitSize,
    inset: () => props.inset,
    length: () => props.length,
    align: () => props.align,
  })

  const boxProps: ContainerProps = {
    anchorRef: drop.props.anchorRef,
    clip: false,
    align: "stretch",
    pointerEvents: "none",
  }

  const hitBox = mountHost("col", boxProps)
  const hasCustomChildren = untracked(() => "children" in props && props.children !== undefined)

  if (hasCustomChildren) {
    const raw = untracked(() => props.children)
    if (typeof raw === "function") {
      insert(hitBox, () => (raw as (slotState: DropSlotState<Data>) => Child)(state))
    } else {
      insert(hitBox, () => props.children as Child)
    }
  } else {
    insert(hitBox, () => createComponent(Show, {
      get when() { return drop.isOver() },
      get children() {
        const rectProps: RectProps = {
          grow: 1,
          pointerEvents: "none",
          accessibility: false,
          draw(canvas, { width, height }) {
            const center = resolveSeamCenter(isVertical() ? height : width, props.align)
            if (isVertical()) {
              const barY = Math.max(0, Math.min(height - 2, center - 1))
              const dotSize = Math.min(6, height)
              const dotY = Math.max(0, Math.min(height - dotSize, center - dotSize / 2))
              canvas.fillRect(0, dotY, dotSize, dotSize, "accent", dotSize / 2)
              canvas.fillRect(Math.max(0, dotSize - 1), barY, Math.max(0, width - dotSize + 1), 2, "accent", 1)
            } else {
              const barX = Math.max(0, Math.min(width - 2, center - 1))
              const dotSize = Math.min(6, width)
              const dotX = Math.max(0, Math.min(width - dotSize, center - dotSize / 2))
              canvas.fillRect(dotX, 0, dotSize, dotSize, "accent", dotSize / 2)
              canvas.fillRect(barX, Math.max(0, dotSize - 1), 2, Math.max(0, height - dotSize + 1), "accent", 1)
            }
          },
        }
        return mountHost("rect", rectProps)
      },
    }))
  }

  return mountSeamHost({
    layout,
    isVertical,
    zIndex: () => props.zIndex ?? 2,
    pointerEvents: () => "none",
    hitBox,
  })
}
