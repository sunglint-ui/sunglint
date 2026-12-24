/** @jsxImportSource @sunglint/ui */
import {
  Rect, Row, Show, createAnimatedValue, createEffect, createGeometry,
  createOverlayAnchor, keyframes, onCleanup,
  type BoxRadius, type Child, type ClassList, type ClassValue, type ContainerProps,
  type PaintColor, type StyleVars, type ViewId,
} from "@sunglint/ui"
import { cva, resolveClassProps } from "@sunglint/tailwind"
import { resolveMotion, useReducedMotion } from "./motion"
import { PrimitiveProgress } from "./primitive/progress"

export type ProgressSize = "sm" | "md" | "lg"
export type ProgressVariant = "default" | "success" | "warning" | "danger"

/** Reusable `<Progress>` recessed track variants compiled via `cva`. */
export const progressTrackVariants = cva("rounded-full bg-s2 dark:bg-s0 border border-border/50", {
  variants: {
    size: { sm: "h-1", md: "h-2", lg: "h-3" },
  },
  defaultVariants: { size: "md" },
})

/** Reusable `<Progress>` indicator bar variants compiled via `cva`. */
export const progressIndicatorVariants = cva("rounded-full", {
  variants: {
    variant: {
      default: "bg-accent",
      success: "bg-success",
      warning: "bg-warning",
      danger: "bg-danger",
    },
    size: { sm: "h-1", md: "h-2", lg: "h-3" },
  },
  defaultVariants: { variant: "default", size: "md" },
})

export interface ProgressProps {
  id?: ViewId
  value?: number
  max?: number
  size?: ProgressSize
  variant?: ProgressVariant
  ariaLabel?: string
  class?: ClassValue
  classList?: ClassList
  vars?: StyleVars
  width?: ContainerProps["width"]
  grow?: ContainerProps["grow"]
  alignSelf?: ContainerProps["alignSelf"]
}

const INDETERMINATE_SWEEP = keyframes([0, 1], { durationMs: 1350, easing: "ease-in-out" })
const VARIANT_FILL: Record<ProgressVariant, PaintColor> = {
  default: "accent",
  success: "success",
  warning: "warning",
  danger: "danger",
}

export function Progress(props: ProgressProps): Child {
  const reduced = useReducedMotion()
  const trackAnchor = createOverlayAnchor()
  const trackGeo = createGeometry(trackAnchor, { mode: "layout" })
  const sweep = createAnimatedValue(0)

  const size = (): ProgressSize => props.size ?? "md"
  const variant = (): ProgressVariant => props.variant ?? "default"
  const maxVal = () => (props.max !== undefined && Number.isFinite(props.max) && props.max > 0 ? props.max : 100)
  const isIndeterminate = () => props.value === undefined || !Number.isFinite(props.value)
  const fraction = () => (isIndeterminate() ? 0 : Math.max(0, Math.min(1, props.value! / maxVal())))
  const trackClass = (): ClassValue => progressTrackVariants({ size: size(), class: props.class })
  const trackBox = () => resolveClassProps(trackClass(), "box")

  createEffect(() => {
    if (!isIndeterminate() || reduced()) { sweep.set(0.5); return }
    let cancelled = false
    const loop = (): void => {
      if (cancelled) return
      void sweep.play(INDETERMINATE_SWEEP).finished.then(r => { if (!cancelled && r === "finished") loop() })
    }
    loop()
    onCleanup(() => { cancelled = true; sweep.cancel() })
  })

  return (
    <Show
      when={isIndeterminate()}
      fallback={
        <PrimitiveProgress
          as={Rect}
          id={props.id}
          width={props.width}
          grow={props.grow}
          alignSelf={props.alignSelf}
          minWidth={48}
          value={props.value}
          max={maxVal()}
          ariaLabel={props.ariaLabel}
          class={trackClass()}
          vars={props.vars}
          draw={(canvas, { width, height }) => {
            const rawRadius = (trackBox().style as { radius?: BoxRadius } | undefined)?.radius
            const radius = typeof rawRadius === "number" ? Math.min(rawRadius, height / 2) : height / 2
            const animated = canvas.animated("progress", fraction(), resolveMotion({ durationMs: 220, easing: "ease-out" }, reduced()))
            const fillW = Math.max(0, Math.min(1, animated)) * width
            if (fillW > 0.5) {
              canvas.fillRect(0, 0, fillW, height, VARIANT_FILL[variant()], Math.min(radius, fillW / 2))
            }
          }}
        />
      }
    >
      <PrimitiveProgress
        as={Row}
        id={props.id}
        anchorRef={trackAnchor}
        clip
        width={props.width}
        grow={props.grow}
        alignSelf={props.alignSelf}
        minWidth={48}
        value={undefined}
        max={maxVal()}
        ariaLabel={props.ariaLabel}
        class={trackClass()}
        vars={props.vars}
      >
        <Rect
          class={progressIndicatorVariants({ variant: variant(), size: size() })}
          width={Math.max(24, (trackGeo()?.size.width ?? 160) * 0.36)}
          height={trackGeo()?.size.height ?? (size() === "sm" ? 4 : size() === "lg" ? 12 : 8)}
          transform={{
            translateX: {
              source: sweep,
              map: t => {
                const trackW = trackGeo()?.size.width ?? 160
                const barW = Math.max(24, trackW * 0.36)
                return -barW + t * (trackW + barW)
              },
            },
          }}
        />
      </PrimitiveProgress>
    </Show>
  )
}
