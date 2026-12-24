/** @jsxImportSource @sunglint/ui */
import {
  Rect, spring, withAlpha,
  type Child, type ClassList, type ClassValue, type ContainerProps, type PaintColor, type StyleVars, type ViewId,
} from "@sunglint/ui"
import { cva, resolveClassProps } from "@sunglint/tailwind"
import { useFieldContext } from "./field"
import { resolveMotion, useReducedMotion } from "./motion"
import { useSlider } from "./primitive"

export type SliderOrientation = "horizontal" | "vertical"

/** Reusable `<Slider>` track host variants compiled at build time via `cva`. */
export const sliderVariants = cva("", {
  variants: {
    state: {
      disabled: "cursor-default",
      dragging: "cursor-grabbing",
      idle: "cursor-pointer",
    },
  },
  defaultVariants: {
    state: "idle",
  },
})

interface SliderBaseProps {
  id?: ViewId
  /** Minimum value. Defaults to `0`. */
  min?: number
  /** Maximum value. Defaults to `100`. */
  max?: number
  /** Discrete step increment. Defaults to `1`. */
  step?: number
  /** Axis of the slider. `"vertical"` grows from bottom (`min`) to top (`max`). Defaults to `"horizontal"`. */
  orientation?: SliderOrientation
  /** Render subtle step tick marks along the track. */
  showTicks?: boolean
  /** Disable pointer and keyboard interaction. */
  disabled?: boolean
  /** Accessible name for single sliders (or prefix for range sliders). */
  ariaLabel?: string
  /** Accessible names for the two thumbs in range mode. Defaults to `["Minimum", "Maximum"]`. */
  thumbLabels?: readonly [string, string]
  /** Minimum number of steps separating the two thumbs in range mode. Defaults to `0`. */
  minStepsBetweenThumbs?: number
  /** Invoked when a drag gesture ends or a keyboard adjustment commits. */
  onCommit?: (value: number | [number, number]) => void
  /** Compile-time Tailwind classes overriding the host track box or accent (`text-*`) color. */
  class?: ClassValue
  /** SolidJS-style conditional Tailwind class map. */
  classList?: ClassList
  /** Runtime custom CSS variables (`--*`) driving `var(--*)` utilities in `class` / `cva`. */
  vars?: StyleVars
  width?: ContainerProps["width"]
  height?: ContainerProps["height"]
  grow?: ContainerProps["grow"]
  alignSelf?: ContainerProps["alignSelf"]
}

export interface SingleSliderProps extends SliderBaseProps {
  value: number
  onChange?: (value: number) => void
}

export interface RangeSliderProps extends SliderBaseProps {
  value: readonly [number, number]
  onChange?: (value: [number, number]) => void
}

export type SliderProps = SingleSliderProps | RangeSliderProps

const TRACK_THICKNESS = 6
const THUMB_RADIUS = 8
const TRACK_INSET = 12
const SNAP_SPRING = spring({ responseMs: 160, dampingRatio: 0.88, hitstopMs: 35 })

export function Slider(props: SliderProps): Child {
  const field = useFieldContext()
  const reduced = useReducedMotion()
  const isVertical = () => props.orientation === "vertical"
  const isDisabled = () => Boolean(props.disabled || field?.disabled())

  const slider = useSlider({
    value: () => props.value,
    onChange: next => (props.onChange as ((value: number | [number, number]) => void) | undefined)?.(next),
    onCommit: next => props.onCommit?.(next),
    min: () => props.min ?? 0,
    max: () => props.max ?? 100,
    step: () => props.step ?? 1,
    orientation: () => props.orientation ?? "horizontal",
    disabled: isDisabled,
    ariaLabel: () => props.ariaLabel ?? field?.label() ?? "Slider",
    thumbLabels: props.thumbLabels,
    minStepsBetweenThumbs: props.minStepsBetweenThumbs,
    inset: TRACK_INSET,
    thumbRadius: THUMB_RADIUS,
  })

  const state = () =>
    isDisabled() ? "disabled" : slider.draggingThumb() !== -1 ? "dragging" : "idle"
  const hostClass = (): ClassValue =>
    sliderVariants({ state: state(), class: props.class })
  const boxOverrides = () => resolveClassProps(props.class, "box")
  const textOverrides = () => resolveClassProps(props.class, "text")

  return (
    <Rect
      id={props.id}
      class={hostClass()}
      vars={props.vars}
      width={props.width ?? (boxOverrides().width !== undefined ? undefined : (isVertical() ? 28 : undefined))}
      height={props.height ?? (boxOverrides().height !== undefined ? undefined : (isVertical() ? 160 : 28))}
      minWidth={isVertical() ? 28 : 120}
      minHeight={isVertical() ? 80 : 28}
      grow={props.grow}
      alignSelf={props.alignSelf}
      interact={slider.interact}
      accessibility={slider.accessibility}
      connect={slider.connect}
      draw={(canvas, size) => {
        const disabled = slider.disabled()
        const vertical = slider.vertical()
        const fracs = slider.fractions()
        const activeStart = slider.activeStart()
        const activeEnd = slider.activeEnd()
        const trackRadius = TRACK_THICKNESS / 2
        const accentOverride = textOverrides().color as PaintColor | undefined
        const trackColor: PaintColor = disabled
          ? withAlpha(canvas.theme.colors.disabledText, 0.22)
          : "track"
        const trackEdgeColor = withAlpha(canvas.theme.colors.border, disabled ? 0.2 : 0.65)
        const activeColor: PaintColor = disabled
          ? withAlpha(canvas.theme.colors.disabledText, 0.52)
          : (accentOverride ?? "accent")

        // 1. Recessed track rail + active fill range
        if (vertical) {
          const usable = Math.max(1, size.height - TRACK_INSET * 2)
          const x = (size.width - TRACK_THICKNESS) / 2
          canvas.fillRect(x - 0.5, TRACK_INSET - 0.5, TRACK_THICKNESS + 1, usable + 1, trackEdgeColor, trackRadius + 0.5)
          canvas.fillRect(x, TRACK_INSET, TRACK_THICKNESS, usable, trackColor, trackRadius)
          const yTop = TRACK_INSET + (1 - activeEnd) * usable
          const yBottom = TRACK_INSET + (1 - activeStart) * usable
          const activeH = Math.max(0, yBottom - yTop)
          if (activeH > 0.5) {
            canvas.fillRect(x, yTop, TRACK_THICKNESS, activeH, activeColor, trackRadius)
          }
        } else {
          const usable = Math.max(1, size.width - TRACK_INSET * 2)
          const y = (size.height - TRACK_THICKNESS) / 2
          canvas.fillRect(TRACK_INSET - 0.5, y - 0.5, usable + 1, TRACK_THICKNESS + 1, trackEdgeColor, trackRadius + 0.5)
          canvas.fillRect(TRACK_INSET, y, usable, TRACK_THICKNESS, trackColor, trackRadius)
          const xLeft = TRACK_INSET + activeStart * usable
          const xRight = TRACK_INSET + activeEnd * usable
          const activeW = Math.max(0, xRight - xLeft)
          if (activeW > 0.5) {
            canvas.fillRect(xLeft, y, activeW, TRACK_THICKNESS, activeColor, trackRadius)
          }
        }

        // 2. Optional step ticks (analytical GPU SDF circles)
        if (props.showTicks) {
          const lo = slider.min()
          const hi = slider.max()
          const st = slider.step()
          const count = Math.floor((hi - lo) / st)
          if (count > 0 && count <= 50) {
            const inactiveTick = withAlpha(canvas.theme.colors.mutedText, 0.55)
            const activeTick = withAlpha(canvas.theme.colors.onAccent, 0.78)
            for (let i = 0; i <= count; i++) {
              const f = Math.max(0, Math.min(1, (i * st) / (hi - lo)))
              const c = slider.thumbCenter(f, size)
              const insideActive = f >= activeStart - 1e-6 && f <= activeEnd + 1e-6
              canvas.fillRect(c.x - 1.5, c.y - 1.5, 3, 3, insideActive ? activeTick : inactiveTick, 1.5)
            }
          }
        }

        // 3. Tactile thumbs (analytical GPU SDF circles with theme shadow & focus/drag halo)
        const drag = slider.draggingThumb()
        const hover = slider.hoveredThumb()
        const isFocusVis = slider.focused() && slider.keyboardFocus()
        const focusIdx = fracs.length === 2 ? slider.focusedThumb() : 0
        const haloColor = withAlpha(canvas.theme.colors.focusRing, 0.28)
        const shadowColor = withAlpha(canvas.theme.colors.shadow, 0.16)
        const borderColor: PaintColor = disabled
          ? withAlpha(canvas.theme.colors.disabledText, 0.52)
          : (accentOverride ?? "accent")
        const fillColor: PaintColor = disabled
          ? "panel"
          : accentOverride !== undefined
            ? "thumb"
            : "onAccent"
        const snapAnim = resolveMotion(SNAP_SPRING, reduced())
        const radiusAnim = resolveMotion({ durationMs: 120, easing: "ease-out" }, reduced())
        const haloAnim = resolveMotion({ durationMs: 140, easing: "ease-out" }, reduced())

        for (let i = 0; i < fracs.length; i++) {
          const isDragging = drag === i
          const isHovered = hover === i
          const isFocusedThumb = isFocusVis && focusIdx === i
          const animatedFrac = canvas.animated(`pos-${i}`, fracs[i], isDragging ? { durationMs: 0 } : snapAnim)
          const center = slider.thumbCenter(animatedFrac, size)
          const targetRadius = disabled
            ? THUMB_RADIUS
            : isDragging
              ? THUMB_RADIUS * 1.12
              : isHovered
                ? THUMB_RADIUS * 1.05
                : THUMB_RADIUS
          const radius = canvas.animated(`r-${i}`, targetRadius, radiusAnim)
          const haloTarget = isFocusedThumb ? radius + 5 : (isDragging || isHovered) && !disabled ? radius + 3.5 : radius
          const haloRadius = canvas.animated(`h-${i}`, haloTarget, haloAnim)

          if (haloRadius > radius + 0.25) {
            canvas.fillRect(center.x - haloRadius, center.y - haloRadius, haloRadius * 2, haloRadius * 2, haloColor, haloRadius)
          }

          if (!disabled) {
            const shadowOffset = isDragging ? 2 : 1
            canvas.fillRect(center.x - radius, center.y - radius + shadowOffset, radius * 2, radius * 2, shadowColor, radius)
          }

          canvas.fillRect(center.x - radius, center.y - radius, radius * 2, radius * 2, borderColor, radius)
          const inner = Math.max(0, radius - 2)
          if (inner > 0) {
            canvas.fillRect(center.x - inner, center.y - inner, inner * 2, inner * 2, fillColor, inner)
          }
        }
      }}
    />
  )
}
