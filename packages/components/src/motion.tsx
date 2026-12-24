/** @jsxImportSource @sunglint/ui */
import {
  Rect, Show, ThemeContext, spring, useContext,
  type AnimationOptions, type Child, type ClassList, type ClassValue, type LayoutTransitionProp,
  type StyleVars,
} from "@sunglint/ui"
import { cva } from "@sunglint/tailwind"

/**
 * Canonical Sunglint motion presets shared across built-in components.
 * All springs are critically/near-critically damped to feel crisp without oscillation.
 */
export const motionPresets = {
  /** Fast tactile spring for thumb snaps, checkmarks, and small indicator pills. */
  tactile: spring({ responseMs: 180, dampingRatio: 0.88 }),
  /** Smooth spring for sliding tab/menu/segment indicators (`layoutId` FLIP). */
  indicator: spring({ responseMs: 220, dampingRatio: 0.9 }),
  /** Crisp spring for modal/popover/drawer presentation. */
  panel: spring({ responseMs: 240, dampingRatio: 0.92 }),
  /** Quick ease-out for micro-transitions (chevrons, focus halos, fade-ins). */
  micro: { durationMs: 140, easing: "ease-out" } as AnimationOptions,
  /** Collapse/expand reveal timing. */
  collapse: { durationMs: 190, easing: "ease-out" } as AnimationOptions,
  /** Exit fade/scale timing (slightly faster than entrance). */
  exit: { durationMs: 110, easing: "ease-in-out" } as AnimationOptions,
} as const

/** Reactive accessor reading the active theme's `motion.reduce` preference. */
export function useReducedMotion(): () => boolean {
  const theme = useContext(ThemeContext)
  return () => Boolean(theme.get()?.motion?.reduce)
}

/** Returns an instant `{ durationMs: 0 }` animation when reduced motion is active. */
export function resolveMotion(
  animation: AnimationOptions,
  reduced: boolean,
): AnimationOptions {
  return reduced ? { durationMs: 0 } : animation
}

/** Default FLIP handoff layout transition for sliding active highlights (`Menu`, `Select`, `Tabs`, etc.). */
export function slidingHighlightTransition(reduced = false): LayoutTransitionProp {
  return reduced
    ? { scope: "handoff", durationMs: 0 }
    : { scope: "handoff", ...motionPresets.indicator }
}

export const activeRowHighlightVariants = cva("rounded-md", {
  variants: {
    tone: {
      default: "bg-state-hover",
      destructive: "bg-danger/10",
      indicator: "bg-indicator border border-indicator-border shadow-xs",
    },
  },
  defaultVariants: {
    tone: "default",
  },
})

export type ActiveRowHighlightTone = "default" | "destructive" | "indicator"

export interface ActiveRowHighlightProps {
  /** Whether this row/slot currently holds the shared highlight. */
  readonly active: boolean
  /** Shared `layoutId` connecting sibling rows inside the same menu/listbox/tablist. */
  readonly layoutId: string
  readonly tone?: ActiveRowHighlightTone
  readonly class?: ClassValue
  readonly classList?: ClassList
  readonly vars?: StyleVars
}

/**
 * Shared GPU FLIP sliding highlight layer placed as the first child of a `<Layers>` row/slot.
 * Moves smoothly across sibling items via `layoutId` with zero JS per-frame layout work.
 */
export function ActiveRowHighlight(props: ActiveRowHighlightProps): Child {
  const reduced = useReducedMotion()
  return (
    <Show when={props.active}>
      <Rect
        sizing="matchParent"
        pointerEvents="none"
        accessibility={false}
        layoutId={props.layoutId}
        layoutTransition={slidingHighlightTransition(reduced())}
        class={activeRowHighlightVariants({
          tone: props.tone ?? "default",
          class: props.class,
        })}
        vars={props.vars}
      />
    </Show>
  )
}
