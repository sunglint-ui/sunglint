/** @jsxImportSource @sunglint/ui */
import {
  Row, Show, createSignal,
  type Child, type ClassList, type ClassValue, type ContainerProps, type KeyInputEvent, type PaintColor,
  type StyleVars, type ViewId,
} from "@sunglint/ui"
import { cva, defaultFontFamily, resolveClassProps } from "@sunglint/tailwind"
import { useFieldContext } from "./field"
import { type ControlHandle } from "./primitive/label"
import {
  InputGroupContext, TextBox, useInputGroup,
  type InputGroupContextValue, type InputGroupSize, type TextBoxHandle,
} from "./text-box"

export type InputSize = InputGroupSize
export type InputType = "text" | "password" | "search" | "email" | "url" | "tel"

/** Reusable `<Input>` / `<InputGroup>` recessed field container variants compiled at build time via `cva`. */
export const inputVariants = cva("items-center rounded-md transition-all duration-150", {
  variants: {
    size: {
      sm: "h-7 px-2 gap-1.5 text-xs",
      md: "h-8 px-2.5 gap-2 text-sm",
      lg: "h-10 px-3.5 gap-2 rounded-lg text-sm",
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

export interface InputGroupProps {
  id?: ViewId
  size?: InputSize
  disabled?: boolean
  invalid?: boolean
  class?: ClassValue
  classList?: ClassList
  vars?: StyleVars
  width?: ContainerProps["width"]
  minWidth?: ContainerProps["minWidth"]
  maxWidth?: ContainerProps["maxWidth"]
  grow?: ContainerProps["grow"]
  alignSelf?: ContainerProps["alignSelf"]
  children: Child
}

/**
 * Composable input shell that shares `inputVariants` styling and focus ring across
 * any combination of `<Input>`, `<NumberInput>`, `<TextBox>`, icons, buttons, prefixes, and suffixes.
 */
export function InputGroup(props: InputGroupProps): Child {
  const field = useFieldContext()
  const [focused, setFocused] = createSignal(false)
  let focusPrimary: (() => void) | undefined

  const size = (): InputSize => props.size ?? "md"
  const isDisabled = () => Boolean(props.disabled || field?.disabled())
  const isInvalid = () => Boolean(props.invalid || field?.invalid())

  const ctx: InputGroupContextValue = {
    size,
    disabled: isDisabled,
    invalid: isInvalid,
    setFocused,
    registerFocus: (fn) => {
      focusPrimary = fn
      return () => {
        if (focusPrimary === fn) focusPrimary = undefined
      }
    },
  }

  return (
    <Row
      id={props.id}
      class={inputVariants({
        size: size(),
        focused: focused(),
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
      onClick={() => {
        if (!isDisabled()) focusPrimary?.()
      }}
    >
      <InputGroupContext.Provider value={ctx}>
        {props.children}
      </InputGroupContext.Provider>
    </Row>
  )
}

export interface InputProps {
  id?: ViewId
  /** Controlled text value. */
  value: string
  /** Invoked whenever the text changes. */
  onChange?: (value: string) => void
  /** Invoked when pressing Enter while focused. */
  onSubmit?: (value: string) => void
  /** Invoked before built-in key handling; return `true` to suppress default input key behavior. */
  onKeyDown?: (event: KeyInputEvent) => boolean | void
  /** Invoked whenever focus enters or leaves the input field. */
  onFocusChange?: (focused: boolean) => void
  /** Focus the input automatically when mounted. */
  autoFocus?: boolean
  /** Select the current text automatically when auto-focused. */
  selectOnFocus?: boolean
  /** Placeholder text shown when `value` is empty. */
  placeholder?: string
  /** Input semantic type (`"password"` masks characters and disables copy/cut). Defaults to `"text"`. */
  type?: InputType
  /** Compact (`sm`: 28 px), default (`md`: 32 px), or large (`lg`: 40 px) height. Defaults to `"md"`. */
  size?: InputSize
  /** Disable pointer and keyboard interaction. */
  disabled?: boolean
  /** Allow focusing, selecting, and copying while preventing edits. */
  readOnly?: boolean
  /** Highlight the control in the theme's danger state. */
  invalid?: boolean
  /** Optional maximum UTF-16 character length. */
  maxLength?: number
  /** Accessible name when not inside a `<Field>` or `<Label>`. */
  ariaLabel?: string
  /** Optional handle for `<Label for={handle}>` or `<Primitive.Label for={handle}>` linking. */
  controlRef?: ControlHandle
  /** Imperative `TextBoxHandle` receiver. */
  ref?: (handle: TextBoxHandle) => void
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

export function Input(props: InputProps): Child {
  const field = useFieldContext()
  const group = useInputGroup()
  const size = () => props.size ?? group?.size() ?? "md"
  const isDisabled = () => Boolean(props.disabled || group?.disabled() || field?.disabled())
  const isReadOnly = () => Boolean(props.readOnly || field?.readOnly())
  const isInvalid = () => Boolean(props.invalid || group?.invalid() || field?.invalid())
  const isMasked = () => props.type === "password"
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
  const [focused, setFocused] = createSignal(Boolean(props.autoFocus))
  let boxHandle: TextBoxHandle | undefined

  const renderInner = (): Child => (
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
      <TextBox
        ref={h => {
          boxHandle = h
          props.ref?.(h)
        }}
        controlRef={props.controlRef}
        grow={1}
        height="100%"
        multiline={false}
        value={props.value}
        onChange={props.onChange}
        onSubmit={props.onSubmit}
        onKeyDown={props.onKeyDown}
        onFocusChange={next => {
          setFocused(next)
          props.onFocusChange?.(next)
        }}
        autoFocus={props.autoFocus}
        selectOnFocus={props.selectOnFocus}
        disabled={isDisabled()}
        readOnly={isReadOnly()}
        invalid={isInvalid()}
        mask={isMasked()}
        maxLength={props.maxLength}
        placeholder={props.placeholder}
        ariaLabel={props.ariaLabel}
        font={font()}
        fontSize={fontSize()}
        lineHeight={lineHeight()}
        textColor={textColor()}
        vars={group ? props.vars : undefined}
      />
    </Row>
  )

  return (
    <Show
      when={group === undefined}
      fallback={renderInner()}
    >
      <Row
        id={props.id}
        class={inputVariants({
          size: size(),
          focused: focused(),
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
        onClick={() => boxHandle?.focus("pointer")}
      >
        {renderInner()}
      </Row>
    </Show>
  )
}
