import { interact } from "../input/interact"
import type { AccessibilityValue } from "./accessibility"
import { insert, mountHost } from "./fine-tree"
import { signal, untracked, type ReadonlySignal } from "./reactive"
import { createSeamLayout, mountSeamHost, resolveSeamCenter, type SeamAlign, type SeamAxis, type SeamInset } from "./seam"
import type { Child, HostNode } from "./tree-nodes"
import {
  dimension,
  type ContainerProps,
  type InteractionProps,
  type RectProps,
} from "./views"

/** Reactive state passed to a custom `<Resizer>` render function. */
export interface ResizerState {
  readonly axis: SeamAxis
  /** Whether the pointer is hovering this resizer's hit area. */
  readonly hovered: ReadonlySignal<boolean>
  /** Whether the user is actively dragging this resizer. */
  readonly dragging: ReadonlySignal<boolean>
  /** Whether this resizer holds keyboard focus. */
  readonly focused: ReadonlySignal<boolean>
  /** Pointer offset along the seam (in CSS px from the resizer's start edge) while hovering or dragging. */
  readonly pointerOffset: ReadonlySignal<number | undefined>
  /** Active length of the resizer along the seam (height for horizontal resizers, width for vertical resizers). */
  readonly length: ReadonlySignal<number>
}

export type ResizerInset = SeamInset

export interface ResizerProps {
  /** Resize axis: `"horizontal"` (default, for `<Row>`) resizes width; `"vertical"` (for `<Col>`) resizes height. */
  readonly axis?: "horizontal" | "vertical"
  /** Which adjacent pane `value` controls: `"start"` (default: left/top) or `"end"` (right/bottom, inverts drag direction). */
  readonly edge?: "start" | "end"
  /** Current controlled pane size in CSS px (paired with `onChange`). */
  readonly value?: number
  /** Reports the clamped next pane size in CSS px during drag or keyboard arrow nudging. */
  readonly onChange?: (value: number) => void
  /** Reports incremental signed CSS px delta during drag or keyboard arrow nudging. */
  readonly onResize?: (delta: number) => void
  readonly onResizeStart?: () => void
  readonly onResizeEnd?: () => void
  /** Minimum clamped size for controlled `value` / `onChange`. Defaults to `0`. */
  readonly min?: number
  /** Maximum clamped size for controlled `value` / `onChange`. Defaults to `Infinity`. */
  readonly max?: number
  /** Keyboard arrow step in CSS px (Shift multiplies by 4). Defaults to `8`. */
  readonly step?: number
  /** Hit-target thickness across the seam in CSS px. Defaults to `8`. */
  readonly hitSize?: number
  /** Trim the interactive resizer region from the start/end of the seam (e.g. `{ start: 44 }` to clear a title bar). */
  readonly inset?: number | ResizerInset
  /** Restrict the interactive resizer region to a centered span of this length along the seam (in CSS px). */
  readonly length?: number
  /** Alignment of the overlay hit region relative to the seam. Defaults to `"center"`. */
  readonly align?: SeamAlign
  /** Z-index of the overlay resizer relative to sibling panes. Defaults to `1`. */
  readonly zIndex?: number
  /** Disable pointer and keyboard resizing. */
  readonly disabled?: boolean
  /** Accessible label for screen readers and testing queries (`role="slider"`). */
  readonly ariaLabel?: string
  /** Optional custom handle view (or render function receiving `ResizerState`). Omit for a default hairline that highlights on hover/drag. */
  readonly children?: Child | ((state: ResizerState) => Child)
}

function clamp(value: number, min: number, max: number): number {
  if (Number.isNaN(value)) return min
  return Math.max(min, Math.min(max, value))
}

/**
 * Zero-footprint overlay seam resizer for `<Row>` and `<Col>`.
 * Occupies `0px` in parent layout flow while straddling the seam above siblings (`zIndex: 1`)
 * to handle hover, drag, cursor, keyboard nudging, and optional on-demand handle rendering.
 */
export function Resizer(props: ResizerProps): HostNode {
  const hovered = signal(false)
  const dragging = signal(false)
  const focused = signal(false)
  const pointerOffset = signal<number | undefined>(undefined)
  const seamLength = signal(0)

  let activeDrag: { readonly id: number; readonly startValue: number | undefined; lastValue: number | undefined } | undefined

  const isVertical = () => props.axis === "vertical"
  const isEnabled = () => !props.disabled && (props.onChange !== undefined || props.onResize !== undefined)
  const directionSign = () => (props.edge === "end" ? -1 : 1)
  const resolvedHitSize = () => Math.max(1, dimension(props.hitSize ?? 8))
  const minBound = () => props.min ?? 0
  const maxBound = () => props.max ?? Infinity
  const stepSize = () => Math.max(1, dimension(props.step ?? 8))

  const state: ResizerState = {
    get axis() { return props.axis ?? "horizontal" },
    hovered,
    dragging,
    focused,
    pointerOffset,
    length: seamLength,
  }

  const applyControlled = (nextRaw: number): void => {
    const onChange = props.onChange
    if (!onChange) return
    const next = clamp(nextRaw, minBound(), maxBound())
    const current = props.value
    if (next !== current) onChange(next)
  }

  const nudgeBy = (signedDelta: number): void => {
    if (!isEnabled()) return
    const current = props.value
    if (props.onChange && current !== undefined) {
      applyControlled(current + signedDelta)
    }
    if (props.onResize && signedDelta !== 0) {
      props.onResize(signedDelta)
    }
  }

  const layout = createSeamLayout({
    axis: () => props.axis ?? "horizontal",
    hitSize: resolvedHitSize,
    inset: () => props.inset,
    length: () => props.length,
    align: () => props.align,
  })

  const crossCoord = (event: { readonly position: { readonly x: number; readonly y: number } }) =>
    isVertical() ? event.position.x : event.position.y

  const resizerInteract = interact((target) => {
    const finishDrag = (): void => {
      if (!activeDrag) return
      activeDrag = undefined
      dragging.set(false)
      if (!untracked(hovered.get)) pointerOffset.set(undefined)
      props.onResizeEnd?.()
    }

    const offEnter = target.on("pointerenter", (ev) => {
      if (!isEnabled()) {
        if (untracked(hovered.get)) hovered.set(false)
        return
      }
      hovered.set(true)
      pointerOffset.set(crossCoord(ev))
    })
    const offLeave = target.on("pointerleave", () => {
      hovered.set(false)
      if (!activeDrag) pointerOffset.set(undefined)
    })
    const offMove = target.on("pointermove", (event) => {
      const currentDrag = activeDrag
      if (!currentDrag) {
        if (isEnabled()) pointerOffset.set(crossCoord(event))
        return
      }
      const vertical = isVertical()
      const sign = directionSign()
      pointerOffset.set(crossCoord(event))
      const translation = vertical ? event.translation.y : event.translation.x
      const delta = vertical ? event.delta.y : event.delta.x
      if (props.onChange && currentDrag.startValue !== undefined) {
        const next = clamp(currentDrag.startValue + sign * translation, minBound(), maxBound())
        if (next !== currentDrag.lastValue) {
          currentDrag.lastValue = next
          props.onChange(next)
        }
      }
      if (props.onResize && delta !== 0) {
        props.onResize(sign * delta)
      }
    })
    const offFocus = target.on("focus", () => focused.set(true))
    const offBlur = target.on("blur", () => focused.set(false))
    const offDown = target.on("pointerdown", (downEv) => {
      if (!isEnabled()) return
      downEv.preventDefault()
      const current = props.value
      activeDrag = { id: downEv.pointerId, startValue: current, lastValue: current }
      dragging.set(true)
      pointerOffset.set(crossCoord(downEv))
      props.onResizeStart?.()
    })
    const offUp = target.on("pointerup", finishDrag)
    const offCancel = target.on("pointercancel", finishDrag)

    return () => {
      offCancel()
      offUp()
      offDown()
      offBlur()
      offFocus()
      offMove()
      offLeave()
      offEnter()
    }
  })

  const interaction: InteractionProps = {
    interact: resizerInteract,
    get cursor() {
      if (!isEnabled()) return undefined
      return isVertical() ? "ns-resize" : "ew-resize"
    },
    get accessibility() {
      const label = props.ariaLabel
      if (!label) return undefined
      const enabled = isEnabled()
      const min = minBound()
      const max = maxBound()
      return {
        role: "slider" as const,
        label,
        disabled: !enabled,
        min: Number.isFinite(min) ? min : undefined,
        max: Number.isFinite(max) ? max : undefined,
        step: stepSize(),
        value: props.value,
        onSetValue: enabled && props.onChange ? (next: AccessibilityValue) => {
          const num = Number(next)
          if (Number.isFinite(num)) applyControlled(num)
        } : undefined,
        onAdjust: enabled ? (direction: -1 | 1) => nudgeBy(direction * stepSize()) : undefined,
      }
    },
    onKeyDown(event) {
      if (!isEnabled()) return
      const vertical = isVertical()
      const before = vertical ? "ArrowUp" : "ArrowLeft"
      const after = vertical ? "ArrowDown" : "ArrowRight"
      if (event.key !== "Home" && event.key !== "End" && event.key !== before && event.key !== after) return
      const sign = directionSign()
      const delta = stepSize() * (event.shiftKey ? 4 : 1)
      if (event.key === "Home") {
        if (props.onChange && Number.isFinite(minBound())) {
          event.preventDefault()
          applyControlled(minBound())
        }
        return
      }
      if (event.key === "End") {
        if (props.onChange && Number.isFinite(maxBound())) {
          event.preventDefault()
          applyControlled(maxBound())
        }
        return
      }
      event.preventDefault()
      nudgeBy((event.key === before ? -delta : delta) * sign)
    },
  }

  const hasCustomChildren = untracked(() => "children" in props && props.children !== undefined)
  let hitBox: HostNode
  if (hasCustomChildren) {
    hitBox = mountHost("col", { clip: false, align: "stretch", ...interaction } as ContainerProps)
    const raw = untracked(() => props.children)
    if (typeof raw === "function") {
      insert(hitBox, () => (raw as (state: ResizerState) => Child)(state))
    } else {
      insert(hitBox, () => props.children as Child)
    }
  } else {
    hitBox = mountHost("rect", {
      ...interaction,
      draw(canvas, { width, height }, viewInteraction) {
        const active = viewInteraction.pressed.get() || viewInteraction.hovered.get() || viewInteraction.focused.get()
        const fill = active ? "accent" : "border"
        const center = resolveSeamCenter(isVertical() ? height : width, props.align)
        if (isVertical()) {
          const thickness = Math.min(height, active ? 2 : 1)
          const y = clamp(center - thickness / 2, 0, Math.max(0, height - thickness))
          canvas.fillRect(0, y, width, thickness, fill)
        } else {
          const thickness = Math.min(width, active ? 2 : 1)
          const x = clamp(center - thickness / 2, 0, Math.max(0, width - thickness))
          canvas.fillRect(x, 0, thickness, height, fill)
        }
      },
    } as RectProps)
  }

  return mountSeamHost({
    layout,
    isVertical,
    zIndex: () => props.zIndex ?? 1,
    onLayout(len) { if (untracked(seamLength.get) !== len) seamLength.set(len) },
    hitBox,
  })
}
