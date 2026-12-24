/** @jsxImportSource @sunglint/ui */
import {
  Rect, createAnimatedValue, createEffect, keyframes, onCleanup,
  type Child, type ClassList, type ClassValue, type ContainerProps, type StyleVars, type ViewId,
} from "@sunglint/ui"
import { cva } from "@sunglint/tailwind"
import { useReducedMotion } from "./motion"

/** Reusable `<Skeleton>` placeholder variants compiled at build time via `cva`. */
export const skeletonVariants = cva("bg-border", {
  variants: {
    circle: {
      true: "rounded-full",
      false: "rounded-md",
    },
  },
  defaultVariants: {
    circle: false,
  },
})

export interface SkeletonProps {
  id?: ViewId
  /** Placeholder width (px or percentage). Defaults to `"100%"` (or `height` when `circle` is `true`). */
  width?: ContainerProps["width"]
  /** Placeholder height in CSS pixels. Defaults to `16`. */
  height?: number
  /** Render a circular skeleton (uses `height` for both width and radius). */
  circle?: boolean
  /** Explicit corner radius in CSS pixels. Overrides default `rounded-md` / `rounded-full`. */
  radius?: number
  /** Animate a smooth GPU pulse. Defaults to `true` (honors reduced motion). */
  animate?: boolean
  /** Compile-time Tailwind classes overriding placeholder dimensions, radius, fill, or border. */
  class?: ClassValue
  /** SolidJS-style conditional Tailwind class map. */
  classList?: ClassList
  vars?: StyleVars
  grow?: ContainerProps["grow"]
  alignSelf?: ContainerProps["alignSelf"]
}

const PULSE_CYCLE = keyframes([0, 1], { durationMs: 1400, easing: "ease-in-out" })

export function Skeleton(props: SkeletonProps): Child {
  const reduced = useReducedMotion()
  const phase = createAnimatedValue(0)

  const height = () => props.height ?? 16
  const isCircle = () => Boolean(props.circle)
  const resolvedWidth = () => (isCircle() ? height() : (props.width ?? "100%"))
  const shouldAnimate = () => props.animate !== false && !reduced()

  const resolvedClass = (): ClassValue =>
    skeletonVariants({
      circle: isCircle(),
      class: props.class,
    })

  createEffect(() => {
    if (!shouldAnimate()) {
      phase.set(0.5)
      return
    }
    let cancelled = false
    const cycle = (): void => {
      if (cancelled) return
      const playback = phase.play(PULSE_CYCLE)
      void playback.finished.then(result => {
        if (!cancelled && result === "finished") cycle()
      })
    }
    cycle()
    onCleanup(() => {
      cancelled = true
      phase.cancel()
    })
  })

  return (
    <Rect
      id={props.id}
      width={resolvedWidth()}
      height={height()}
      grow={props.grow}
      alignSelf={props.alignSelf}
      accessibility={false}
      opacity={shouldAnimate()
        ? { source: phase, map: t => 0.45 + 0.55 * (0.5 - 0.5 * Math.cos(t * Math.PI * 2)) }
        : 0.75}
      class={resolvedClass()}
      vars={props.vars}
      style={props.radius !== undefined ? { radius: props.radius } : undefined}
    />
  )
}
