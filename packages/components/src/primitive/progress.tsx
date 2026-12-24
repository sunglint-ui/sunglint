/** @jsxImportSource @sunglint/ui */
import { Rect, splitProps, type Child } from "@sunglint/ui"
import {
  bindHostSemantics,
  renderPolymorphicHost,
  type InteractiveHostComponent,
  type PolymorphicPrimitiveProps,
} from "./host"

export interface PrimitiveProgressRenderState {
  readonly value: number | undefined
  readonly min: number
  readonly max: number
  readonly fraction: number
  readonly percentage: number
  readonly indeterminate: boolean
}

export interface PrimitiveProgressOwnProps {
  /** Current progress value. Omit or pass `undefined` for an indeterminate progress indicator. */
  readonly value?: number
  /** Lower bound (defaults to `0`). */
  readonly min?: number
  /** Upper bound (defaults to `100`). */
  readonly max?: number
  /** Accessible name describing the ongoing operation. */
  readonly ariaLabel?: string
  /** Optional custom value label for assistive technologies (e.g. `"3 of 5 files"`). */
  readonly valueText?: string
}

export type PrimitiveProgressProps<As extends InteractiveHostComponent = typeof Rect> =
  PolymorphicPrimitiveProps<PrimitiveProgressOwnProps, As, PrimitiveProgressRenderState>

/**
 * Zero-style polymorphic progress indicator (`role="progressbar"`, `min`, `max`, `value` / indeterminate).
 * Renders directly onto a single `as={Rect | Row | Col | Layers}` host with zero default visual styling.
 */
export function PrimitiveProgress<As extends InteractiveHostComponent = typeof Rect>(
  props: PrimitiveProgressProps<As>,
): Child {
  const [own, rest] = splitProps(props as Record<string, unknown>, [
    "as", "value", "min", "max", "ariaLabel", "valueText", "children",
  ])

  const minVal = () => {
    const raw = own.min as number | undefined
    return raw !== undefined && Number.isFinite(raw) ? raw : 0
  }
  const maxVal = () => {
    const raw = own.max as number | undefined
    const lo = minVal()
    return raw !== undefined && Number.isFinite(raw) && raw > lo ? raw : lo + 100
  }
  const isIndeterminate = () => {
    const raw = own.value as number | undefined
    return raw === undefined || !Number.isFinite(raw)
  }
  const clampedValue = (): number | undefined => {
    if (isIndeterminate()) return undefined
    const lo = minVal()
    const hi = maxVal()
    return Math.max(lo, Math.min(hi, own.value as number))
  }
  const fraction = (): number => {
    const v = clampedValue()
    if (v === undefined) return 0
    const span = maxVal() - minVal()
    return span > 0 ? Math.max(0, Math.min(1, (v - minVal()) / span)) : 0
  }

  const semantics = bindHostSemantics(() => {
    const v = clampedValue()
    const vt = own.valueText as string | undefined
    if (v === undefined) {
      return {
        role: "progressbar",
        label: (own.ariaLabel as string | undefined) ?? "Progress",
        valuetext: vt ?? "loading",
      }
    }
    return {
      role: "progressbar",
      label: (own.ariaLabel as string | undefined) ?? "Progress",
      valuemin: minVal(),
      valuemax: maxVal(),
      valuenow: v,
      valuetext: vt,
    }
  })

  const renderState: PrimitiveProgressRenderState = {
    get value() { return clampedValue() },
    get min() { return minVal() },
    get max() { return maxVal() },
    get fraction() { return fraction() },
    get percentage() { return Math.round(fraction() * 100) },
    get indeterminate() { return isIndeterminate() },
  }

  return renderPolymorphicHost(
    own.as as InteractiveHostComponent | undefined,
    Rect,
    rest,
    semantics,
    () => own.children,
    renderState,
  )
}
