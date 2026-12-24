import { interact } from "../input/interact"
import { defineLayoutProtocol } from "../layout/custom"
import type { LayoutProtocol } from "../layout/protocol"
import { insert, mountHost } from "./fine-tree"
import { signal, untracked, type ReadonlySignal } from "./reactive"
import type { Child, HostNode } from "./tree-nodes"
import { dimension, type ContainerProps, type LayoutProps } from "./views"

/** Stack flow axis across which a zero-footprint seam straddles (`"horizontal"` inside `<Row>`, `"vertical"` inside `<Col>`). */
export type SeamAxis = "horizontal" | "vertical"

/** Alignment of the floating seam overlay box relative to the 0px boundary. */
export type SeamAlign = "center" | "start" | "end"

export interface SeamInset {
  readonly start?: number
  readonly end?: number
}

export interface SeamGeometryOptions {
  /** Stack flow axis: `"horizontal"` (vertical seam inside `<Row>`) or `"vertical"` (horizontal seam inside `<Col>`). */
  readonly axis: () => SeamAxis
  /** Thickness of the floating overlay box across the seam in CSS px. */
  readonly hitSize: () => number
  /** Trim the overlay span from start/end along the seam. */
  readonly inset?: () => number | SeamInset | undefined
  /** Restrict the overlay span to a centered length along the seam in CSS px. */
  readonly length?: () => number | undefined
  /** Alignment of the overlay box relative to the 0px boundary. Defaults to `"center"`. */
  readonly align?: () => SeamAlign | undefined
}

/** Reactive state passed to a `<Seam>` render function. */
export interface SeamState {
  readonly axis: SeamAxis
  /** Whether the pointer is currently hovering the seam's active zone. */
  readonly hovered: ReadonlySignal<boolean>
  /** Whether the seam container or one of its children currently holds keyboard focus. */
  readonly focused: ReadonlySignal<boolean>
  /** Pointer coordinate along the seam (in CSS px from the seam's start edge) while hovering. */
  readonly pointerOffset: ReadonlySignal<number | undefined>
  /** Resolved active length of the seam along the cross axis in CSS px. */
  readonly length: ReadonlySignal<number>
}

export interface SeamProps {
  /** Stack flow axis: `"vertical"` (default, 0px height inside `<Col>`) or `"horizontal"` (0px width inside `<Row>`). */
  readonly axis?: SeamAxis
  /** Straddling overlay hit-region thickness across the seam in CSS px. Defaults to `12`. */
  readonly hitSize?: number
  /** Trim the active seam zone from the start/end edges along the seam. */
  readonly inset?: number | SeamInset
  /** Restrict the active seam zone to a centered span of this length along the seam (in CSS px). */
  readonly length?: number
  /** Alignment of the overlay region relative to the 0px seam. Defaults to `"center"`. */
  readonly align?: SeamAlign
  /** Z-index relative to adjacent siblings. Defaults to `1`. */
  readonly zIndex?: number
  /** Set `false` for non-interactive visual seams (such as gap-neutral hairlines) to disable pointer hit-testing. Defaults to `true`. */
  readonly interactive?: boolean
  /** Optional custom content or render function receiving reactive `SeamState` (`hovered`, `focused`, `pointerOffset`, `length`). */
  readonly children?: Child | ((state: SeamState) => Child)
}

/** Compute the start offset and active span along a seam after applying `inset` and optional centered `length`. */
export function resolveSeamCrossSpan(
  fullCross: number,
  inset: number | SeamInset | undefined,
  length: number | undefined,
): { readonly start: number; readonly size: number } {
  const startInset = Math.max(0, typeof inset === "number" ? inset : (inset?.start ?? 0))
  const endInset = Math.max(0, typeof inset === "number" ? inset : (inset?.end ?? 0))
  const available = Math.max(0, fullCross - startInset - endInset)
  if (length !== undefined && Number.isFinite(length)) {
    const size = Math.max(0, Math.min(available, length))
    return { start: startInset + (available - size) / 2, size }
  }
  return { start: startInset, size: available }
}

/** Main-axis translation (relative to the 0px boundary) for a straddling overlay of thickness `hitSize`. */
export function resolveSeamMainOffset(hitSize: number, align: SeamAlign = "center"): number {
  if (align === "start") return -hitSize
  if (align === "end") return 0
  return -hitSize / 2
}

/** Local coordinate of the 0px seam line inside an overlay box of thickness `hitSize`. */
export function resolveSeamCenter(hitSize: number, align: SeamAlign = "center"): number {
  if (align === "start") return hitSize
  if (align === "end") return 0
  return hitSize / 2
}

/**
 * Shared zero-footprint layout protocol for seam overlays (`<Resizer>`, `<DropSlot>`, `<Seam>`, and gap-neutral `<Separator seam />`).
 * Occupies `0px` along its parent stack's main axis while projecting its single child across the seam.
 */
export function createSeamLayout(options: SeamGeometryOptions): LayoutProtocol<number> {
  return defineLayoutProtocol<number>({
    idealWidth() {
      return 0
    },
    measure(width, children) {
      const vertical = options.axis() === "vertical"
      const hit = Math.max(1, dimension(options.hitSize()))
      const child = children[0]
      if (!child) {
        return { width: vertical ? width : 0, height: 0, place: () => 0 }
      }
      const inset = options.inset?.()
      const length = options.length?.()
      const align = options.align?.()
      if (vertical) {
        const cross = resolveSeamCrossSpan(width, inset, length)
        const measured = child.measure(cross.size)
        return {
          width,
          height: 0,
          place(_, placeChild) {
            const offsetY = resolveSeamMainOffset(hit, align)
            placeChild(measured, { x: cross.start, y: offsetY, height: hit })
            return cross.size
          },
        }
      }
      const measured = child.measure(hit)
      return {
        width: 0,
        height: 0,
        place(placement, placeChild) {
          const cross = resolveSeamCrossSpan(placement.size.height, inset, length)
          const offsetX = resolveSeamMainOffset(hit, align)
          placeChild(measured, { x: offsetX, y: cross.start, height: cross.size })
          return cross.size
        },
      }
    },
  })
}

export function mountSeamHost<T>(options: {
  layout: LayoutProtocol<T>
  isVertical: () => boolean
  zIndex: () => number
  pointerEvents?: () => "box-none" | "none"
  onLayout?: (length: number) => void
  hitBox: HostNode
}): HostNode {
  return mountHost("layout", {
    layout: options.layout,
    layoutRole: "seam",
    clip: false,
    get pointerEvents() { return options.pointerEvents ? options.pointerEvents() : "box-none" },
    get zIndex() { return options.zIndex() },
    get width() { return options.isVertical() ? "100%" : 0 },
    get height() { return options.isVertical() ? 0 : undefined },
    get sizing() { return options.isVertical() ? undefined : "matchParent" },
    onLayout: options.onLayout,
    children: options.hitBox,
  } as LayoutProps<T>)
}

/**
 * Zero-footprint seam overlay primitive for `<Col>` and `<Row>`.
 * Occupies `0px` in parent layout flow (and never doubles parent `gap` spacing) while projecting a
 * straddling or edge-aligned overlay zone above adjacent siblings — ideal for hover-revealed `+`
 * block inserters, edge reveal strips, and gap-neutral hairlines.
 */
export function Seam(props: SeamProps): HostNode {
  const hovered = signal(false)
  const focused = signal(false)
  const pointerOffset = signal<number | undefined>(undefined)
  const seamLength = signal(0)

  const axis = (): SeamAxis => props.axis ?? "vertical"
  const isVertical = () => axis() === "vertical"
  const isInteractive = () => props.interactive !== false

  const state: SeamState = {
    get axis() { return axis() },
    hovered,
    focused,
    pointerOffset,
    length: seamLength,
  }

  const layout = createSeamLayout({
    axis,
    hitSize: () => props.hitSize ?? 12,
    inset: () => props.inset,
    length: () => props.length,
    align: () => props.align,
  })

  const seamInteract = interact((target) => [
    target.on("pointermove", (event) => {
      if (!isInteractive()) return
      pointerOffset.set(isVertical() ? event.position.x : event.position.y)
    }),
    target.on("pointerenter", (event) => {
      if (!isInteractive()) {
        if (untracked(hovered.get)) hovered.set(false)
        return
      }
      hovered.set(true)
      pointerOffset.set(isVertical() ? event.position.x : event.position.y)
    }),
    target.on("pointerleave", () => {
      hovered.set(false)
      pointerOffset.set(undefined)
    }),
    target.on("focusin", () => focused.set(true)),
    target.on("focusout", () => focused.set(false)),
  ])

  const boxProps: ContainerProps = {
    clip: false,
    align: "stretch",
    get pointerEvents() { return isInteractive() ? "auto" : "none" },
    interact: seamInteract,
  }

  const hitBox = mountHost("col", boxProps)
  const raw = untracked(() => props.children)
  if (typeof raw === "function") {
    insert(hitBox, () => (raw as (state: SeamState) => Child)(state))
  } else if (raw !== undefined) {
    insert(hitBox, () => props.children as Child)
  }

  return mountSeamHost({
    layout,
    isVertical,
    zIndex: () => props.zIndex ?? 1,
    pointerEvents: () => isInteractive() ? "box-none" : "none",
    onLayout(len) { if (untracked(seamLength.get) !== len) seamLength.set(len) },
    hitBox,
  })
}
