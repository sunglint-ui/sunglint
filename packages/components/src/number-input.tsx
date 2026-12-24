/** @jsxImportSource @sunglint/ui */
import {
  Col, Rect, Row, Show, interact, onCleanup,
  type Child, type ClassList, type ClassValue, type ContainerProps, type PaintColor,
  type StyleVars, type ViewId,
} from "@sunglint/ui"
import { cva, defaultFontFamily, resolveClassProps } from "@sunglint/tailwind"
import { useFieldContext } from "./field"
import { useReducedMotion } from "./motion"
import { PrimitiveButton } from "./primitive/button"
import { attachControlRegistration, type ControlHandle } from "./primitive/label"
import { useNumberInput, type NumberInputHandle } from "./primitive/number-input"
import { drawTextFieldSurface, useInputGroup, type InputGroupSize } from "./text-box"

export type NumberInputSize = InputGroupSize
export type NumberInputStepper = "stacked" | "split" | "none"

/** Reusable `<NumberInput>` recessed box container variants compiled at build time via `cva`. */
export const numberInputVariants = cva("items-center rounded-md transition-all duration-150", {
  variants: {
    size: {
      sm: "h-7",
      md: "h-8",
      lg: "h-10 rounded-lg",
    },
    focused: {
      true: "",
      false: "",
    },
    invalid: {
      true: "",
      false: "",
    },
    disabled: {
      true: "bg-panel border border-border cursor-default",
      false: "bg-control dark:bg-s0 cursor-text",
    },
  },
  compoundVariants: [
    {
      disabled: false,
      invalid: true,
      focused: true,
      class: "border border-danger ring-2 ring-danger/25 shadow-xs",
    },
    {
      disabled: false,
      invalid: true,
      focused: false,
      class: "border border-danger shadow-xs",
    },
    {
      disabled: false,
      invalid: false,
      focused: true,
      class: "border border-accent ring-2 ring-focus-ring/25 shadow-xs",
    },
    {
      disabled: false,
      invalid: false,
      focused: false,
      class: "border border-control-border hover:border-muted-text shadow-xs",
    },
  ],
  defaultVariants: {
    size: "md",
    focused: false,
    invalid: false,
    disabled: false,
  },
})

/** Reusable `<NumberInput>` split +/- stepper button variants compiled at build time via `cva`. */
export const numberInputSplitButtonVariants = cva("transition-colors duration-100", {
  variants: {
    side: {
      left: "border-r border-control-border",
      right: "border-l border-control-border",
    },
    disabled: {
      true: "cursor-default",
      false: "cursor-pointer hover:bg-state-hover active:bg-state-active",
    },
  },
  defaultVariants: {
    side: "right",
    disabled: false,
  },
})

/** Reusable `<NumberInput>` stacked stepper button variants compiled at build time via `cva`. */
export const numberInputStepButtonVariants = cva("transition-colors duration-100", {
  variants: {
    disabled: {
      true: "cursor-default",
      false: "cursor-pointer hover:bg-state-hover active:bg-state-active",
    },
  },
  defaultVariants: {
    disabled: false,
  },
})

export interface NumberInputProps {
  id?: ViewId
  /** Controlled numeric value (`undefined` or `NaN` renders empty / placeholder). */
  value: number | undefined
  /** Invoked whenever the numeric value changes. */
  onChange?: (value: number | undefined) => void
  /** Invoked when pressing Enter while focused (after committing/clamping). */
  onSubmit?: (value: number | undefined) => void
  /** Invoked whenever focus enters or leaves the number input. */
  onFocusChange?: (focused: boolean) => void
  /** Minimum allowed value. */
  min?: number
  /** Maximum allowed value. */
  max?: number
  /** Step increment for keyboard arrows, wheel, and stepper buttons. Defaults to `1`. */
  step?: number
  /** Multiplier applied when holding Shift during stepping or pressing PageUp/PageDown. Defaults to `10`. */
  shiftStep?: number
  /** Fixed decimal places shown when formatted (derived naturally when omitted). */
  precision?: number
  /** Custom display formatter applied when not actively editing. */
  format?: (value: number) => string
  /** Custom parser for raw text input. */
  parse?: (raw: string) => number | undefined
  /** Clamp out-of-range typed values on blur or Enter. Defaults to `true`. */
  clampOnBlur?: boolean
  /** Allow clearing the input to `undefined` instead of reverting on blur. Defaults to `false`. */
  allowEmpty?: boolean
  /** Allow stepping with the mouse wheel while focused. Defaults to `true`. */
  wheelStep?: boolean
  /** Stepper button layout: `"stacked"` (default), `"split"`, or `"none"`. */
  stepper?: NumberInputStepper
  /** Compact (`sm`: 28 px), default (`md`: 32 px), or large (`lg`: 40 px) height. Defaults to `"md"`. */
  size?: NumberInputSize
  /** Placeholder text shown when empty. */
  placeholder?: string
  /** Disable pointer and keyboard interaction. */
  disabled?: boolean
  /** Allow focusing, selecting, and copying while preventing edits and stepping. */
  readOnly?: boolean
  /** Highlight the control in the theme's danger state. */
  invalid?: boolean
  /** Accessible name when not inside a `<Field>` or `<Label>`. */
  ariaLabel?: string
  /** Optional handle for `<Label for={handle}>` or `<Primitive.Label for={handle}>` linking. */
  controlRef?: ControlHandle
  /** Imperative `NumberInputHandle` receiver. */
  ref?: (handle: NumberInputHandle) => void
  /** Compile-time Tailwind classes overriding the input box surface, sizing, and text font/color. */
  class?: ClassValue
  /** SolidJS-style conditional Tailwind class map. */
  classList?: ClassList
  vars?: StyleVars
  width?: ContainerProps["width"]
  minWidth?: ContainerProps["minWidth"]
  maxWidth?: ContainerProps["maxWidth"]
  grow?: ContainerProps["grow"]
  alignSelf?: ContainerProps["alignSelf"]
}

export function NumberInput(props: NumberInputProps): Child {
  const field = useFieldContext()
  const group = useInputGroup()
  const reduced = useReducedMotion()

  const size = () => props.size ?? group?.size() ?? "md"
  const stepper = (): NumberInputStepper => props.stepper ?? (group ? "none" : "stacked")
  const isDisabled = () => Boolean(props.disabled || group?.disabled() || field?.disabled())
  const isReadOnly = () => Boolean(props.readOnly || field?.readOnly())
  const isInvalid = () => Boolean(props.invalid || group?.invalid() || field?.invalid())
  const fontSize = () => (size() === "sm" ? 12 : 14)
  const lineHeight = () => (size() === "sm" ? 18 : 20)
  const textOverrides = () => resolveClassProps(props.class, "text")
  const font = () => {
    const customFont = textOverrides().font
    return typeof customFont === "string" ? customFont : `${fontSize()}px ${defaultFontFamily}`
  }
  const textColor = (): PaintColor => {
    const custom = textOverrides().color
    if (custom !== undefined) return custom as PaintColor
    return isDisabled() ? "disabledText" : "text"
  }

  const { labelCtx, labelGuard } = attachControlRegistration(
    props.controlRef ?? field?.controlHandle,
    { focus: () => ctrl.focus("pointer") },
  )
  const accessibleLabel = () =>
    props.ariaLabel ?? labelCtx?.label() ?? field?.label() ?? props.placeholder ?? "Number input"

  const ctrl = useNumberInput({
    value: () => props.value,
    onChange: next => props.onChange?.(next),
    onSubmit: next => props.onSubmit?.(next),
    onFocusChange: active => {
      group?.setFocused(active)
      props.onFocusChange?.(active)
    },
    min: () => props.min,
    max: () => props.max,
    step: () => props.step,
    shiftStep: () => props.shiftStep,
    precision: () => props.precision,
    format: props.format,
    parse: props.parse,
    clampOnBlur: () => props.clampOnBlur !== false,
    allowEmpty: () => Boolean(props.allowEmpty),
    wheelStep: () => props.wheelStep !== false,
    disabled: isDisabled,
    readOnly: isReadOnly,
    invalid: isInvalid,
    label: accessibleLabel,
    font,
    lineHeight,
  })
  const { core, atMin, atMax, stepBy } = ctrl

  if (group) {
    const unregister = group.registerFocus(() => core.focusField("pointer"))
    onCleanup(unregister)
  }

  if (props.ref) {
    props.ref({
      increment: ctrl.increment,
      decrement: ctrl.decrement,
      commit: ctrl.commit,
      focus: ctrl.focus,
      selectAll: ctrl.selectAll,
      value: ctrl.value,
      focused: ctrl.focused,
      canIncrement: ctrl.canIncrement,
      canDecrement: ctrl.canDecrement,
    })
  }

  let lastShiftKey = false
  const captureShift = interact(target => [
    target.on("pointerdown", e => { lastShiftKey = e.shiftKey }),
  ])
  const stepPress = (dir: 1 | -1) => {
    stepBy(dir, lastShiftKey)
    lastShiftKey = false
    core.focusField("pointer")
  }

  const renderSplitButton = (kind: "dec" | "inc"): Child => {
    const dir = kind === "inc" ? 1 : -1
    const btnDisabled = () => isDisabled() || isReadOnly() || (kind === "inc" ? atMax() : atMin())
    return (
      <PrimitiveButton
        as={Rect}
        preserveFocus
        stopPropagation
        disabled={btnDisabled()}
        ariaLabel={kind === "inc" ? `Increment ${accessibleLabel()}` : `Decrement ${accessibleLabel()}`}
        onPress={() => stepPress(dir)}
        interact={captureShift}
        height="100%"
        width={size() === "sm" ? 26 : size() === "lg" ? 36 : 30}
        class={numberInputSplitButtonVariants({
          side: kind === "dec" ? "left" : "right",
          disabled: btnDisabled(),
        })}
        draw={(canvas, { width, height }) => {
          const cx = width / 2
          const cy = height / 2
          const arm = size() === "sm" ? 3.5 : 4
          const color = btnDisabled() ? "disabledText" : "mutedText"
          canvas.fillRect(cx - arm, cy - 0.75, arm * 2, 1.5, color, 0.75)
          if (kind === "inc") {
            canvas.fillRect(cx - 0.75, cy - arm, 1.5, arm * 2, color, 0.75)
          }
        }}
      />
    )
  }

  const renderStackedStepper = (): Child => {
    const incDisabled = () => isDisabled() || isReadOnly() || atMax()
    const decDisabled = () => isDisabled() || isReadOnly() || atMin()
    return (
      <Col
        height="100%"
        width={size() === "sm" ? 20 : size() === "lg" ? 26 : 22}
        class="border-l border-control-border"
      >
        <PrimitiveButton
          as={Rect}
          preserveFocus
          stopPropagation
          disabled={incDisabled()}
          ariaLabel={`Increment ${accessibleLabel()}`}
          onPress={() => stepPress(1)}
          interact={captureShift}
          grow={1}
          width="100%"
          class={numberInputStepButtonVariants({ disabled: incDisabled() })}
          draw={(canvas, { width, height }) => {
            const cx = width / 2
            const cy = height / 2 + 0.5
            const color = incDisabled() ? "disabledText" : "mutedText"
            canvas.drawVector(0, 0, width, height, vector => {
              vector.beginPath()
              vector.moveTo(cx - 3.2, cy + 1.4)
              vector.lineTo(cx, cy - 1.8)
              vector.lineTo(cx + 3.2, cy + 1.4)
              vector.stroke(color, { width: 1.4, cap: "round", join: "round" })
            })
          }}
        />
        <Rect height={1} width="100%" class="bg-control-border" />
        <PrimitiveButton
          as={Rect}
          preserveFocus
          stopPropagation
          disabled={decDisabled()}
          ariaLabel={`Decrement ${accessibleLabel()}`}
          onPress={() => stepPress(-1)}
          interact={captureShift}
          grow={1}
          width="100%"
          class={numberInputStepButtonVariants({ disabled: decDisabled() })}
          draw={(canvas, { width, height }) => {
            const cx = width / 2
            const cy = height / 2 - 0.5
            const color = decDisabled() ? "disabledText" : "mutedText"
            canvas.drawVector(0, 0, width, height, vector => {
              vector.beginPath()
              vector.moveTo(cx - 3.2, cy - 1.4)
              vector.lineTo(cx, cy + 1.8)
              vector.lineTo(cx + 3.2, cy - 1.4)
              vector.stroke(color, { width: 1.4, cap: "round", join: "round" })
            })
          }}
        />
      </Col>
    )
  }

  const renderFieldRect = (): Child => (
    <Row
      id={group ? props.id : undefined}
      clip
      grow={group ? (props.grow ?? 1) : 1}
      width={group ? props.width : undefined}
      minWidth={group ? props.minWidth : undefined}
      maxWidth={group ? props.maxWidth : undefined}
      alignSelf={group ? props.alignSelf : undefined}
      height="100%"
      class="items-center"
    >
      <Rect
        grow={1}
        height="100%"
        vars={group ? props.vars : undefined}
        cursor={isDisabled() ? "default" : "text"}
        accessibility={ctrl.accessibility}
        connect={ctrl.connect}
        interact={labelGuard ? [ctrl.interact, labelGuard] : ctrl.interact}
        onWheel={ctrl.handleWheel}
        draw={(canvas, { width, height }) => {
          drawTextFieldSurface(canvas, {
            core,
            width,
            height,
            font: font(),
            fontSize: fontSize(),
            lineHeight: lineHeight(),
            padX: 2,
            padY: 0,
            multiline: false,
            placeholder: props.placeholder,
            textColor: textColor(),
            placeholderColor: "mutedText",
            caretColor: isInvalid() ? "danger" : "accent",
            disabled: isDisabled(),
            reducedMotion: reduced(),
          })
        }}
      />
    </Row>
  )

  return (
    <Show when={group === undefined} fallback={renderFieldRect()}>
      <Row
        id={props.id}
        clip
        class={numberInputVariants({
          size: size(),
          focused: core.focused,
          invalid: isInvalid(),
          disabled: isDisabled(),
          class: props.class,
        })}
        vars={props.vars}
        width={props.width}
        minWidth={props.minWidth ?? 100}
        maxWidth={props.maxWidth}
        grow={props.grow}
        alignSelf={props.alignSelf}
      >
        <Show when={stepper() === "split"}>
          {renderSplitButton("dec")}
        </Show>

        <Row
          grow={1}
          height="100%"
          class={size() === "sm" ? "items-center px-2" : size() === "lg" ? "items-center px-3" : "items-center px-2.5"}
          onClick={() => core.focusField("pointer")}
        >
          {renderFieldRect()}
        </Row>

        <Show when={stepper() === "stacked"}>
          {renderStackedStepper()}
        </Show>

        <Show when={stepper() === "split"}>
          {renderSplitButton("inc")}
        </Show>
      </Row>
    </Show>
  )
}
