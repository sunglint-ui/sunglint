/** @jsxImportSource @sunglint/ui */
import {
  Col, Rect, Row, Show, withAlpha,
  type Child, type ClassList, type ClassValue, type Color, type ContainerProps,
  type PaintColor, type StyleVars, type ViewId,
} from "@sunglint/ui"
import { cva, resolveClassProps } from "@sunglint/tailwind"
import { motionPresets, resolveMotion, useReducedMotion } from "./motion"
import type { ControlHandle } from "./primitive/label"
import { PrimitiveRadio, PrimitiveRadioGroup, useRadioGroup } from "./primitive/selection"

export type RadioOrientation = "vertical" | "horizontal"

/** Reusable `<RadioGroup>` container variants compiled at build time via `cva`. */
export const radioGroupVariants = cva("")

/** Reusable `<Radio>` circular indicator variants compiled at build time via `cva`. */
export const radioIndicatorVariants = cva(
  "size-4 rounded-full transition-all duration-150 focus-visible:ring-2 focus-visible:ring-offset-2",
  {
    variants: {
      selected: { true: "", false: "" },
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
      { selected: true, invalid: true, class: "bg-control border border-danger shadow-xs active:bg-s2 active:scale-95 group-active:bg-s2 group-active:scale-95 disabled:bg-panel disabled:border-danger/45 disabled:shadow-none" },
      { selected: true, invalid: false, class: "bg-control border border-accent shadow-xs active:bg-s2 active:scale-95 group-active:bg-s2 group-active:scale-95 disabled:bg-panel disabled:border-accent/45 disabled:shadow-none" },
      { selected: false, invalid: true, class: "bg-control border border-danger shadow-xs hover:border-danger-hover group-hover:border-danger-hover active:bg-s2 active:scale-95 group-active:bg-s2 group-active:scale-95 disabled:bg-panel disabled:border-danger/45 disabled:shadow-none" },
      { selected: false, invalid: false, class: "bg-control border border-control-border shadow-xs hover:border-muted-text group-hover:border-muted-text active:bg-s2 active:scale-95 group-active:bg-s2 group-active:scale-95 disabled:bg-panel disabled:border-border disabled:shadow-none" },
    ],
    defaultVariants: {
      selected: false,
      invalid: false,
      disabled: false,
    },
  },
)

export interface RadioGroupProps<T extends string = string> {
  id?: ViewId
  ariaLabel?: string
  value: T
  onChange?: (value: T) => void
  orientation?: RadioOrientation
  disabled?: boolean
  invalid?: boolean
  gap?: number
  class?: ClassValue
  classList?: ClassList
  vars?: StyleVars
  width?: ContainerProps["width"]
  grow?: ContainerProps["grow"]
  alignSelf?: ContainerProps["alignSelf"]
  children: Child
}

export function RadioGroup<T extends string = string>(props: RadioGroupProps<T>): Child {
  const gap = () => props.gap ?? (props.orientation === "horizontal" ? 16 : 10)

  return (
    <Show
      when={props.orientation === "horizontal"}
      fallback={
        <PrimitiveRadioGroup
          as={Col}
          id={props.id}
          ariaLabel={props.ariaLabel}
          value={props.value}
          onChange={next => props.onChange?.(next)}
          disabled={props.disabled}
          invalid={props.invalid}
          orientation="both"
          gap={gap()}
          class={radioGroupVariants({ class: props.class })}
          vars={props.vars}
          width={props.width}
          grow={props.grow}
          alignSelf={props.alignSelf}
        >
          {props.children}
        </PrimitiveRadioGroup>
      }
    >
      <PrimitiveRadioGroup
        as={Row}
        id={props.id}
        ariaLabel={props.ariaLabel}
        value={props.value}
        onChange={next => props.onChange?.(next)}
        disabled={props.disabled}
        invalid={props.invalid}
        orientation="both"
        gap={gap()}
        align="center"
        class={radioGroupVariants({ class: props.class })}
        vars={props.vars}
        width={props.width}
        grow={props.grow}
        alignSelf={props.alignSelf}
      >
        {props.children}
      </PrimitiveRadioGroup>
    </Show>
  )
}

export interface RadioProps<T extends string = string> {
  id?: ViewId
  value: T
  disabled?: boolean
  ariaLabel?: string
  controlRef?: ControlHandle
  class?: ClassValue
  classList?: ClassList
  vars?: StyleVars
  width?: ContainerProps["width"]
  grow?: ContainerProps["grow"]
  alignSelf?: ContainerProps["alignSelf"]
  /** Optional custom content rendered beside the indicator inside the clickable radio host (e.g. for radio cards). */
  children?: Child
}

export function Radio<T extends string = string>(props: RadioProps<T>): Child {
  const group = useRadioGroup<T>()
  const reduced = useReducedMotion()
  const isDisabled = () => Boolean(props.disabled || group?.disabled())
  const isInvalid = () => Boolean(group?.invalid())
  const isSelected = () => group?.value() === props.value
  const hasChildren = () => "children" in props

  const resolvedDotColor = (themeColors: Readonly<Record<string, Color>>): PaintColor => {
    if (!hasChildren()) {
      const override = resolveClassProps(props.class, "text").color
      if (override !== undefined) return override as PaintColor
    }
    const role = isInvalid() ? "danger" : "accent"
    return isDisabled() && themeColors[role] ? withAlpha(themeColors[role], 0.5) : role
  }

  const drawDot: NonNullable<Parameters<typeof Rect>[0]["draw"]> = (canvas, { width, height }) => {
    const maxRadius = Math.max(2, Math.min(width, height) * 0.25)
    const r = canvas.animated("dot", isSelected() ? maxRadius : 0, resolveMotion(motionPresets.tactile, reduced()))
    if (r <= 0.15) return
    canvas.fillRect(width / 2 - r, height / 2 - r, r * 2, r * 2, resolvedDotColor(canvas.theme.colors), r)
  }

  return (
    <Show
      when={hasChildren()}
      fallback={
        <PrimitiveRadio
          as={Rect}
          id={props.id}
          value={props.value}
          ariaLabel={props.ariaLabel}
          disabled={props.disabled}
          controlRef={props.controlRef}
          width={props.width}
          grow={props.grow}
          alignSelf={props.alignSelf}
          vars={props.vars}
          class={radioIndicatorVariants({
            selected: isSelected(),
            invalid: isInvalid(),
            disabled: isDisabled(),
            class: props.class,
          })}
          draw={drawDot}
        />
      }
    >
      <PrimitiveRadio
        as={Row}
        id={props.id}
        value={props.value}
        ariaLabel={props.ariaLabel}
        disabled={props.disabled}
        controlRef={props.controlRef}
        width={props.width}
        grow={props.grow}
        alignSelf={props.alignSelf}
        vars={props.vars}
        class={props.class}
      >
        <Rect
          accessibility={false}
          pointerEvents="none"
          class={radioIndicatorVariants({
            selected: isSelected(),
            invalid: isInvalid(),
            disabled: isDisabled(),
          })}
          draw={drawDot}
        />
        {props.children}
      </PrimitiveRadio>
    </Show>
  )
}
