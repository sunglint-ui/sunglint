/** @jsxImportSource @sunglint/ui */
import {
  Rect, withAlpha,
  type Child, type ClassList, type ClassValue, type Color, type ContainerProps,
  type PaintColor, type StyleVars, type ViewId,
} from "@sunglint/ui"
import { cva, resolveClassProps } from "@sunglint/tailwind"
import { useFieldContext } from "./field"
import { motionPresets, resolveMotion, useReducedMotion } from "./motion"
import type { ControlHandle } from "./primitive/label"
import { PrimitiveCheckbox } from "./primitive/selection"

export type CheckboxState = boolean | "indeterminate"
export type CheckboxSize = "sm" | "md"

/** Reusable `<Checkbox>` indicator box variants compiled at build time via `cva`. */
export const checkboxIndicatorVariants = cva(
  "rounded-sm transition-all duration-150 focus-visible:ring-2 focus-visible:ring-offset-2 active:scale-95 group-active:scale-95",
  {
    variants: {
      size: {
        sm: "size-3.5",
        md: "size-4",
      },
      checked: { true: "", false: "" },
      invalid: {
        true: "focus-visible:ring-danger",
        false: "focus-visible:ring-focus-ring",
      },
      disabled: {
        true: "cursor-default",
        false: "cursor-pointer",
      },
    },
    compoundVariants: [
      { checked: true, invalid: false, class: "bg-accent hover:bg-accent-hover group-hover:bg-accent-hover group-hover:border-accent-hover active:bg-accent-active disabled:bg-accent/45 border border-accent hover:border-accent-hover active:border-accent-active disabled:border-accent/45 shadow-xs disabled:shadow-none" },
      { checked: true, invalid: true, class: "bg-danger hover:bg-danger-hover group-hover:bg-danger-hover group-hover:border-danger-hover active:bg-danger-active disabled:bg-danger/45 border border-danger hover:border-danger-hover active:border-danger-active disabled:border-danger/45 shadow-xs disabled:shadow-none" },
      { checked: false, invalid: false, class: "bg-control hover:border-muted-text group-hover:border-muted-text active:bg-s2 group-active:bg-s2 disabled:bg-panel border border-control-border disabled:border-border shadow-xs disabled:shadow-none" },
      { checked: false, invalid: true, class: "bg-control hover:border-danger-hover group-hover:border-danger-hover active:bg-s2 group-active:bg-s2 disabled:bg-panel border border-danger disabled:border-danger/45 shadow-xs disabled:shadow-none" },
    ],
    defaultVariants: {
      size: "md",
      checked: false,
      invalid: false,
      disabled: false,
    },
  },
)

export interface CheckboxProps {
  id?: ViewId
  checked: CheckboxState
  onChange?: (checked: boolean) => void
  size?: CheckboxSize
  disabled?: boolean
  invalid?: boolean
  ariaLabel?: string
  controlRef?: ControlHandle
  class?: ClassValue
  classList?: ClassList
  vars?: StyleVars
  width?: ContainerProps["width"]
  grow?: ContainerProps["grow"]
  alignSelf?: ContainerProps["alignSelf"]
}

export function Checkbox(props: CheckboxProps): Child {
  const field = useFieldContext()
  const reduced = useReducedMotion()
  const isDisabled = () => Boolean(props.disabled || field?.disabled())
  const isInvalid = () => Boolean(props.invalid || field?.invalid())
  const isFilled = () => props.checked === true || props.checked === "indeterminate"
  let lastKind: "check" | "indeterminate" = props.checked === "indeterminate" ? "indeterminate" : "check"

  const resolvedMarkColor = (themeColors: Readonly<Record<string, Color>>): PaintColor => {
    const override = resolveClassProps(props.class, "text").color
    if (override !== undefined) return override as PaintColor
    const role = isInvalid() ? "onDanger" : "onAccent"
    return isDisabled() && themeColors[role] ? withAlpha(themeColors[role], 0.72) : role
  }

  return (
    <PrimitiveCheckbox
      as={Rect}
      id={props.id}
      width={props.width}
      grow={props.grow}
      alignSelf={props.alignSelf}
      checked={props.checked}
      onChange={next => props.onChange?.(next)}
      ariaLabel={props.ariaLabel}
      disabled={isDisabled()}
      invalid={isInvalid()}
      controlRef={props.controlRef}
      vars={props.vars}
      class={checkboxIndicatorVariants({
        size: props.size ?? "md",
        checked: isFilled(),
        invalid: isInvalid(),
        disabled: isDisabled(),
        class: props.class,
      })}
      draw={(canvas, { width, height }) => {
        const val = props.checked
        const filled = val === true || val === "indeterminate"
        if (val === "indeterminate") lastKind = "indeterminate"
        else if (val === true) lastKind = "check"

        const progress = canvas.animated("mark", filled ? 1 : 0, resolveMotion(motionPresets.tactile, reduced()))
        if (progress <= 0.02) return

        const markColor = resolvedMarkColor(canvas.theme.colors)
        const strokeWidth = Math.max(1.5, width * 0.125)
        const p = Math.max(0, Math.min(1, progress))

        canvas.drawVector(0, 0, width, height, v => {
          v.beginPath()
          if (lastKind === "indeterminate") {
            const half = width * 0.25 * p
            v.moveTo(width * 0.5 - half, height * 0.5)
            v.lineTo(width * 0.5 + half, height * 0.5)
          } else {
            const x0 = width * 0.234375, y0 = height * 0.515625
            const x1 = width * 0.421875, y1 = height * 0.703125
            const x2 = width * 0.765625, y2 = height * 0.296875
            v.moveTo(x0, y0)
            if (p <= 0.38) {
              const t = p / 0.38
              v.lineTo(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t)
            } else {
              const t = (p - 0.38) / 0.62
              v.lineTo(x1, y1)
              v.lineTo(x1 + (x2 - x1) * t, y1 + (y2 - y1) * t)
            }
          }
          v.stroke(markColor, { width: strokeWidth, cap: "round", join: "round" })
        })
      }}
    />
  )
}
