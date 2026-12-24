/** @jsxImportSource @sunglint/ui */
import {
  Rect, spring, withAlpha,
  type Child, type ClassList, type ClassValue, type ContainerProps,
  type PaintColor, type PointerInputEvent, type StyleVars, type ViewId,
} from "@sunglint/ui"
import { cva, resolveClassProps } from "@sunglint/tailwind"
import { useFieldContext } from "./field"
import { resolveMotion, useReducedMotion } from "./motion"
import type { ControlHandle } from "./primitive/label"
import { PrimitiveSwitch } from "./primitive/selection"

export type SwitchSize = "sm" | "md"

/** Reusable `<Switch>` track variants compiled at build time via `cva`. */
export const switchTrackVariants = cva(
  "rounded-full transition-all duration-150 focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-offset-2",
  {
    variants: {
      size: {
        sm: "w-8 h-[18px]",
        md: "w-9 h-5",
      },
      checked: {
        true: "bg-accent hover:bg-accent-hover group-hover:bg-accent-hover active:bg-accent-active disabled:bg-accent/45",
        false: "bg-track hover:bg-track-hover group-hover:bg-track-hover active:bg-track-hover disabled:bg-track/50",
      },
      disabled: {
        true: "cursor-default",
        false: "cursor-pointer",
      },
    },
    defaultVariants: {
      size: "md",
      checked: false,
      disabled: false,
    },
  },
)

export interface SwitchProps {
  id?: ViewId
  checked: boolean
  onChange?: (checked: boolean) => void
  size?: SwitchSize
  disabled?: boolean
  ariaLabel?: string
  controlRef?: ControlHandle
  class?: ClassValue
  classList?: ClassList
  vars?: StyleVars
  width?: ContainerProps["width"]
  grow?: ContainerProps["grow"]
  alignSelf?: ContainerProps["alignSelf"]
}

const THUMB_SPRING = spring({ responseMs: 220, dampingRatio: 0.86, hitstopMs: 35 })

function getSwitchFraction(event: PointerInputEvent): number {
  const pad = 2
  const diameter = Math.max(2, event.size.height - pad * 2)
  const travel = Math.max(1, event.size.width - pad * 2 - diameter)
  return Math.max(0, Math.min(1, (event.position.x - pad - diameter / 2) / travel))
}

export function Switch(props: SwitchProps): Child {
  const field = useFieldContext()
  const reduced = useReducedMotion()
  const isDisabled = () => Boolean(props.disabled || field?.disabled())

  return (
    <PrimitiveSwitch
      as={Rect}
      id={props.id}
      width={props.width}
      grow={props.grow}
      alignSelf={props.alignSelf}
      checked={props.checked}
      onChange={next => props.onChange?.(next)}
      ariaLabel={props.ariaLabel}
      disabled={isDisabled()}
      controlRef={props.controlRef}
      getFraction={getSwitchFraction}
      vars={props.vars}
      class={switchTrackVariants({
        size: props.size ?? "md",
        checked: props.checked,
        disabled: isDisabled(),
        class: props.class,
      })}
      draw={(canvas, { width, height }) => {
        const pad = 2
        const diameter = Math.max(2, height - pad * 2)
        const radius = diameter / 2
        const travel = Math.max(0, width - pad * 2 - diameter)
        const pos = canvas.animated("pos", props.checked ? 1 : 0, resolveMotion(THUMB_SPRING, reduced()))
        const x = pad + pos * travel
        const override = resolveClassProps(props.class, "text").color as PaintColor | undefined
        const thumbColor: PaintColor = override ?? (
          isDisabled()
            ? (props.checked ? withAlpha(canvas.theme.colors.onAccent, 0.72) : "s4")
            : (props.checked ? "onAccent" : "thumb")
        )
        canvas.fillRect(x, pad + 0.75, diameter, diameter, withAlpha(canvas.theme.colors.shadow, 0.14), radius)
        canvas.fillRect(x, pad, diameter, diameter, thumbColor, radius)
      }}
    />
  )
}
