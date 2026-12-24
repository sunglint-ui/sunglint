/** @jsxImportSource @sunglint/ui */
import {
  Rect, createSignal, withAlpha,
  type Child, type ClassList, type ClassValue, type PaintColor, type PointerInputEvent, type ScrollController, type StyleVars,
} from "@sunglint/ui"
import { cva, resolveClassProps } from "@sunglint/tailwind"
import { pointerSessionInteract } from "./interact-hooks"
import { motionPresets, resolveMotion, useReducedMotion } from "./motion"

/** Reusable `<VerticalScrollbar>` and `<HorizontalScrollbar>` rail/cursor variants compiled via `cva`. */
export const scrollbarVariants = cva("", {
  variants: {
    state: {
      idle: "cursor-default",
      scrollable: "cursor-pointer",
      dragging: "cursor-grabbing",
    },
  },
  defaultVariants: {
    state: "idle",
  },
})

export interface VerticalScrollbarProps {
  controller: ScrollController
  /** Inset from top and bottom edges of the viewport in CSS px. Defaults to `4`. */
  inset?: number
  /** Compile-time Tailwind classes overriding cursor or thumb color (`text-*`). */
  class?: ClassValue
  /** SolidJS-style conditional Tailwind class map. */
  classList?: ClassList
  vars?: StyleVars
}

export interface HorizontalScrollbarProps {
  controller: ScrollController
  /** Inset from left and right edges of the viewport in CSS px. Defaults to `4`. */
  inset?: number
  /** Compile-time Tailwind classes overriding cursor or thumb color (`text-*`). */
  class?: ClassValue
  /** SolidJS-style conditional Tailwind class map. */
  classList?: ClassList
  vars?: StyleVars
}

const RAIL_WIDTH = 10
const MIN_THUMB_HEIGHT = 24

function clamp(value: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, value))
}

function thumbGeometry(
  viewportHeight: number,
  contentHeight: number,
  offset: number,
  maxOffset: number,
  railHeight: number,
  inset: number,
): { trackLen: number; thumbLen: number; travel: number; thumbY: number } {
  const trackLen = Math.max(1, railHeight - inset * 2)
  const ratio = contentHeight > 0 ? viewportHeight / contentHeight : 1
  const thumbLen = Math.min(trackLen, Math.max(MIN_THUMB_HEIGHT, ratio * trackLen))
  const travel = Math.max(0, trackLen - thumbLen)
  const frac = maxOffset > 0 ? clamp(offset / maxOffset, 0, 1) : 0
  const thumbY = inset + frac * travel
  return { trackLen, thumbLen, travel, thumbY }
}

/**
 * Floating analytical GPU SDF vertical scrollbar overlay intended as a `sizing="overlay"`
 * child of a `Layers` container wrapping a `ScrollView`. Automatically hides when content does not overflow.
 */
export function VerticalScrollbar(props: VerticalScrollbarProps): Child {
  const reduced = useReducedMotion()
  const [hovered, setHovered] = createSignal(false)
  const [dragging, setDragging] = createSignal(false)
  let dragGrabOffset = 0

  const inset = () => props.inset ?? 4
  const isScrollable = () => props.controller.metrics.get().maxOffset > 0.5

  const scrollToThumbTop = (thumbTop: number, railHeight: number): void => {
    const m = props.controller.metrics.get()
    if (m.maxOffset <= 0.5) return
    const pad = inset()
    const { travel } = thumbGeometry(m.viewportHeight, m.contentHeight, m.offset, m.maxOffset, railHeight, pad)
    const nextOffset = travel > 0 ? clamp((thumbTop - pad) / travel, 0, 1) * m.maxOffset : 0
    props.controller.scrollToOffset({ y: nextOffset })
  }

  const handlePointer = (event: PointerInputEvent): void => {
    if (event.button !== 0 || !isScrollable()) return
    if (event.type === "down") {
      event.preventDefault()
      const m = props.controller.metrics.get()
      const pad = inset()
      const { thumbLen, thumbY } = thumbGeometry(
        m.viewportHeight, m.contentHeight, m.offset, m.maxOffset, event.size.height, pad,
      )
      const y = event.position.y
      if (y >= thumbY && y <= thumbY + thumbLen) {
        dragGrabOffset = y - thumbY
      } else {
        dragGrabOffset = thumbLen / 2
        scrollToThumbTop(y - dragGrabOffset, event.size.height)
      }
      setDragging(true)
    } else if (event.type === "move") {
      if (!dragging()) return
      scrollToThumbTop(event.position.y - dragGrabOffset, event.size.height)
    } else if (event.type === "up" || event.type === "cancel") {
      if (dragging()) setDragging(false)
    }
  }

  return (
    <Rect
      sizing="overlay"
      justifySelf="end"
      alignSelf="start"
      width={RAIL_WIDTH}
      height="100%"
      accessibility={false}
      pointerEvents={() => (isScrollable() ? "auto" : "none")}
      class={scrollbarVariants({
        state: dragging() ? "dragging" : isScrollable() ? "scrollable" : "idle",
        class: props.class,
      })}
      vars={props.vars}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      interact={pointerSessionInteract(handlePointer)}
      draw={(canvas, { width, height }) => {
        const m = props.controller.metrics.get()
        if (m.maxOffset <= 0.5 || m.contentHeight <= 0) return
        const pad = inset()
        const { thumbLen, thumbY } = thumbGeometry(
          m.viewportHeight, m.contentHeight, m.offset, m.maxOffset, height, pad,
        )
        const isDrag = dragging()
        const isHover = hovered()
        const motion = resolveMotion(motionPresets.micro, reduced())
        const thumbW = canvas.animated("sb-w", isDrag || isHover ? 6 : 4.5, motion)
        const alpha = canvas.animated("sb-a", isDrag ? 0.68 : isHover ? 0.52 : 0.34, motion)
        const customColor = resolveClassProps(props.class, "text").color as PaintColor | undefined
        const baseColor = customColor !== undefined ? canvas.resolveColor(customColor) : canvas.theme.colors.mutedText
        const x = width - thumbW - 2
        canvas.fillRect(x, thumbY, thumbW, thumbLen, withAlpha(baseColor, alpha), thumbW / 2)
      }}
    />
  )
}

/**
 * Floating analytical GPU SDF horizontal scrollbar overlay intended as a `sizing="overlay"`
 * child of a `Layers` container wrapping a `ScrollView`. Automatically hides when content does not overflow.
 */
export function HorizontalScrollbar(props: HorizontalScrollbarProps): Child {
  const reduced = useReducedMotion()
  const [hovered, setHovered] = createSignal(false)
  const [dragging, setDragging] = createSignal(false)
  let dragGrabOffset = 0

  const inset = () => props.inset ?? 4
  const isScrollable = () => props.controller.horizontalMetrics.get().maxOffset > 0.5

  const scrollToThumbLeft = (thumbLeft: number, railWidth: number): void => {
    const m = props.controller.horizontalMetrics.get()
    if (m.maxOffset <= 0.5) return
    const pad = inset()
    const { travel } = thumbGeometry(m.viewportWidth, m.contentWidth, m.offset, m.maxOffset, railWidth, pad)
    const nextOffset = travel > 0 ? clamp((thumbLeft - pad) / travel, 0, 1) * m.maxOffset : 0
    props.controller.scrollToOffset({ x: nextOffset })
  }

  const handlePointer = (event: PointerInputEvent): void => {
    if (event.button !== 0 || !isScrollable()) return
    const m = props.controller.horizontalMetrics.get()
    const pad = inset()
    const { thumbLen, thumbY: thumbX } = thumbGeometry(
      m.viewportWidth, m.contentWidth, m.offset, m.maxOffset, event.size.width, pad,
    )

    if (event.type === "down") {
      setDragging(true)
      const inThumb = event.position.x >= thumbX && event.position.x <= thumbX + thumbLen
      if (inThumb) {
        dragGrabOffset = event.position.x - thumbX
      } else {
        dragGrabOffset = thumbLen / 2
        scrollToThumbLeft(event.position.x - dragGrabOffset, event.size.width)
      }
    } else if (event.type === "move" && dragging()) {
      scrollToThumbLeft(event.position.x - dragGrabOffset, event.size.width)
    } else if (event.type === "up" || event.type === "cancel") {
      setDragging(false)
    }
  }

  return (
    <Rect
      sizing="overlay"
      alignSelf="end"
      justifySelf="start"
      width="100%"
      height={RAIL_WIDTH}
      accessibility={false}
      pointerEvents={() => (isScrollable() ? "auto" : "none")}
      class={scrollbarVariants({
        state: dragging() ? "dragging" : isScrollable() ? "scrollable" : "idle",
        class: props.class,
      })}
      vars={props.vars}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      interact={pointerSessionInteract(handlePointer)}
      draw={(canvas, { width, height }) => {
        const m = props.controller.horizontalMetrics.get()
        if (m.maxOffset <= 0.5 || m.contentWidth <= 0) return
        const pad = inset()
        const { thumbLen, thumbY: thumbX } = thumbGeometry(
          m.viewportWidth, m.contentWidth, m.offset, m.maxOffset, width, pad,
        )
        const isDrag = dragging()
        const isHover = hovered()
        const motion = resolveMotion(motionPresets.micro, reduced())
        const thumbH = canvas.animated("hsb-h", isDrag || isHover ? 6 : 4.5, motion)
        const alpha = canvas.animated("hsb-a", isDrag ? 0.68 : isHover ? 0.52 : 0.34, motion)
        const customColor = resolveClassProps(props.class, "text").color as PaintColor | undefined
        const baseColor = customColor !== undefined ? canvas.resolveColor(customColor) : canvas.theme.colors.mutedText
        const y = height - thumbH - 2
        canvas.fillRect(thumbX, y, thumbLen, thumbH, withAlpha(baseColor, alpha), thumbH / 2)
      }}
    />
  )
}
