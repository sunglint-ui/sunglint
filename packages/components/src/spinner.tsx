/** @jsxImportSource @sunglint/ui */
import {
  Rect, Row, Show, Text, createAnimatedValue, createEffect, keyframes, onCleanup,
  type Child, type ClassList, type ClassValue, type ContainerProps, type PaintColor, type StyleVars, type ViewId,
} from "@sunglint/ui"
import { cva, resolveClassProps } from "@sunglint/tailwind"
import { useReducedMotion } from "./motion"

export type SpinnerSize = "xs" | "sm" | "md" | "lg"
export type SpinnerVariant = "default" | "muted" | "onAccent"

const SPINNER_PX: Record<SpinnerSize, number> = {
  xs: 12,
  sm: 16,
  md: 20,
  lg: 28,
}

const SPIN_CYCLE = keyframes([0, 1], { durationMs: 850, easing: "linear" })

/** Reusable labeled `<Spinner>` outer container variants compiled at build time via `cva`. */
export const spinnerVariants = cva("items-center gap-2")

/** Reusable `<Spinner>` rotating indicator sizing & arc color variants compiled via `cva`. */
export const spinnerRingVariants = cva("", {
  variants: {
    size: {
      xs: "size-3",
      sm: "size-4",
      md: "size-5",
      lg: "size-7",
    },
    variant: {
      default: "text-accent",
      muted: "text-muted-text",
      onAccent: "text-on-accent",
    },
  },
  defaultVariants: {
    size: "md",
    variant: "default",
  },
})

/** Reusable `<Spinner>` inline status label typography variants compiled via `cva`. */
export const spinnerLabelVariants = cva("text-sm leading-tight", {
  variants: {
    variant: {
      default: "text-muted-text",
      muted: "text-muted-text",
      onAccent: "text-on-accent",
    },
  },
  defaultVariants: {
    variant: "default",
  },
})

export interface SpinnerProps {
  id?: ViewId
  /** Diameter (`xs`: 12px, `sm`: 16px, `md`: 20px, `lg`: 28px). Defaults to `"md"`. */
  size?: SpinnerSize
  /** Indicator color role. Defaults to `"default"` (`accent`). */
  variant?: SpinnerVariant
  /** Optional inline text label displayed next to the spinner. */
  label?: string
  /** Accessible name when `label` is omitted. Defaults to `"Loading"`. */
  ariaLabel?: string
  /** Compile-time Tailwind classes overriding the indicator ring (unlabeled) or wrapper & label typography (labeled). */
  class?: ClassValue
  /** SolidJS-style conditional Tailwind class map. */
  classList?: ClassList
  vars?: StyleVars
  alignSelf?: ContainerProps["alignSelf"]
}

export function Spinner(props: SpinnerProps): Child {
  const reduceMotion = useReducedMotion()
  const spin = createAnimatedValue(0)

  const size = (): SpinnerSize => props.size ?? "md"
  const variant = (): SpinnerVariant => props.variant ?? "default"

  createEffect(() => {
    if (reduceMotion()) {
      spin.set(0.25)
      return
    }
    let cancelled = false
    const cycle = (): void => {
      if (cancelled) return
      const playback = spin.play(SPIN_CYCLE)
      void playback.finished.then(result => {
        if (!cancelled && result === "finished") cycle()
      })
    }
    cycle()
    onCleanup(() => {
      cancelled = true
      spin.cancel()
    })
  })

  const hasLabel = () => props.label !== undefined

  const ringClass = (): ClassValue =>
    spinnerRingVariants({
      size: size(),
      variant: variant(),
      class: hasLabel() ? undefined : props.class,
    })

  const resolvedArcColor = (): PaintColor => {
    const overrideText = resolveClassProps(props.class, "text")
    if (overrideText.color !== undefined) return overrideText.color as PaintColor
    const v = variant()
    if (v === "onAccent") return "onAccent"
    if (v === "muted") return "mutedText"
    return "accent"
  }

  const accessibleLabel = () => props.ariaLabel ?? props.label ?? "Loading"

  const px = () => SPINNER_PX[size()]

  const renderRing = (attachRootProps: boolean): Child => (
    <Rect
      id={attachRootProps ? props.id : undefined}
      alignSelf={attachRootProps ? (props.alignSelf ?? "start") : undefined}
      width={px()}
      height={px()}
      class={ringClass()}
      vars={attachRootProps ? props.vars : undefined}
      accessibility={attachRootProps
        ? () => ({ role: "text", label: accessibleLabel() })
        : false}
      transform={{
        rotation: { source: spin, map: t => t * Math.PI * 2 },
        origin: { x: 0.5, y: 0.5 },
      }}
      draw={(canvas, { width, height }) => {
        const cx = width / 2
        const cy = height / 2
        const strokeWidth = width >= 24 ? 2.4 : width >= 16 ? 2 : 1.6
        const radius = Math.max(2, Math.min(cx, cy) - strokeWidth)
        const trackColor: PaintColor = variant() === "onAccent" ? "onAccent/25" : "border"
        const arcColor = resolvedArcColor()

        canvas.drawVector(0, 0, width, height, vector => {
          vector.beginPath()
          vector.arc(cx, cy, radius, 0, Math.PI * 2)
          vector.stroke(trackColor, { width: strokeWidth })

          vector.beginPath()
          vector.arc(cx, cy, radius, -Math.PI / 2, Math.PI * 0.22)
          vector.stroke(arcColor, { width: strokeWidth, cap: "round" })
        })
      }}
    />
  )

  return (
    <Show when={hasLabel()} fallback={renderRing(true)}>
      <Row
        id={props.id}
        align="center"
        alignSelf={props.alignSelf ?? "start"}
        class={spinnerVariants({ class: props.class })}
        vars={props.vars}
        accessibility={() => ({ role: "text", label: accessibleLabel() })}
      >
        {renderRing(false)}
        <Text
          text={props.label ?? ""}
          accessibility={false}
          class={spinnerLabelVariants({
            variant: variant(),
            class: props.class,
          })}
          vars={props.vars}
        />
      </Row>
    </Show>
  )
}
