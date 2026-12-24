/** @jsxImportSource @sunglint/ui */
import {
  Col, Row, Show, Text, createContext, useContext,
  type Child, type ClassList, type ClassValue, type ContainerProps, type StyleVars, type ViewId,
} from "@sunglint/ui"
import { cva } from "@sunglint/tailwind"
import { motionPresets, resolveMotion, useReducedMotion } from "./motion"
import { PrimitiveLabel, createControlHandle, type ControlHandle } from "./primitive/label"

export type FieldOrientation = "vertical" | "horizontal"

export const fieldVariants = cva("", {
  variants: {
    orientation: {
      vertical: "gap-1.5",
      horizontal: "items-start gap-3",
    },
  },
  defaultVariants: { orientation: "vertical" },
})

export const fieldLabelVariants = cva("text-sm font-medium leading-tight", {
  variants: {
    state: {
      default: "text-text",
      disabled: "text-disabled-text",
      invalid: "text-danger",
    },
  },
  defaultVariants: { state: "default" },
})

export const fieldDescriptionVariants = cva("text-xs leading-snug", {
  variants: {
    invalid: { true: "text-danger", false: "text-muted-text" },
  },
  defaultVariants: { invalid: false },
})

export const fieldErrorVariants = cva("text-xs leading-snug text-danger")
export const fieldHintVariants = cva("text-xs leading-tight text-muted-text")
export const fieldSetVariants = cva("")

export const fieldSetLegendVariants = cva("text-base font-semibold leading-tight", {
  variants: {
    disabled: { true: "text-disabled-text", false: "text-text" },
  },
  defaultVariants: { disabled: false },
})

export const fieldSetDescriptionVariants = cva("text-sm leading-snug text-muted-text")

export interface FieldContextValue {
  readonly label: () => string | undefined
  readonly disabled: () => boolean
  readonly invalid: () => boolean
  readonly readOnly: () => boolean
  readonly required: () => boolean
  readonly controlHandle?: ControlHandle
}

const FieldContext = createContext<FieldContextValue | undefined>(undefined)

export function useFieldContext(): FieldContextValue | undefined {
  return useContext(FieldContext)
}

export interface FieldProps {
  id?: ViewId
  label?: string
  description?: string
  error?: string
  hint?: string
  required?: boolean
  invalid?: boolean
  disabled?: boolean
  readOnly?: boolean
  orientation?: FieldOrientation
  labelWidth?: number
  class?: ClassValue
  classList?: ClassList
  vars?: StyleVars
  width?: ContainerProps["width"]
  grow?: ContainerProps["grow"]
  alignSelf?: ContainerProps["alignSelf"]
  children: Child
}

export interface FieldSetProps {
  id?: ViewId
  legend?: string
  description?: string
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

export function FieldSet(props: FieldSetProps): Child {
  const parent = useFieldContext()
  const isDisabled = () => Boolean(props.disabled || parent?.disabled())
  const isInvalid = () => Boolean(props.invalid || parent?.invalid())
  const hasHeader = () => Boolean(props.legend) || Boolean(props.description)

  const contextValue: FieldContextValue = {
    label: () => parent?.label(),
    disabled: isDisabled,
    invalid: isInvalid,
    readOnly: () => Boolean(parent?.readOnly()),
    required: () => Boolean(parent?.required()),
  }

  return (
    <FieldContext.Provider value={contextValue}>
      <Col
        id={props.id}
        gap={props.gap ?? 16}
        class={fieldSetVariants({ class: props.class })}
        vars={props.vars}
        width={props.width}
        grow={props.grow}
        alignSelf={props.alignSelf}
      >
        <Show when={hasHeader()}>
          <Col class="gap-1">
            <Show when={Boolean(props.legend)}>
              <Text text={props.legend ?? ""} class={fieldSetLegendVariants({ disabled: isDisabled() })} />
            </Show>
            <Show when={Boolean(props.description)}>
              <Text text={props.description ?? ""} class={fieldSetDescriptionVariants()} />
            </Show>
          </Col>
        </Show>
        {props.children}
      </Col>
    </FieldContext.Provider>
  )
}

export function Field(props: FieldProps): Child {
  const parent = useFieldContext()
  const reduced = useReducedMotion()
  const controlHandle = createControlHandle()
  const hasError = () => Boolean(props.error)
  const hasDescription = () => Boolean(props.description)
  const hasLabel = () => Boolean(props.label)
  const hasHint = () => Boolean(props.hint)
  const isDisabled = () => Boolean(props.disabled || parent?.disabled())
  const isInvalid = () => Boolean(props.invalid || hasError() || parent?.invalid())
  const isReadOnly = () => Boolean(props.readOnly || parent?.readOnly())
  const isRequired = () => Boolean(props.required)
  const labelWidth = () => Math.max(64, Math.round(props.labelWidth ?? 140))
  const labelState = (): "default" | "disabled" | "invalid" =>
    isInvalid() ? "invalid" : isDisabled() ? "disabled" : "default"

  const contextValue: FieldContextValue = {
    label: () => props.label ?? parent?.label(),
    disabled: isDisabled,
    invalid: isInvalid,
    readOnly: isReadOnly,
    required: isRequired,
    controlHandle,
  }

  const renderLabel = (width?: number, minHeight?: number): Child => (
    <PrimitiveLabel as={Row} for={controlHandle} disabled={isDisabled()} width={width} minHeight={minHeight} class="items-center gap-1">
      <Text text={props.label ?? ""} accessibility={false} class={fieldLabelVariants({ state: labelState() })} />
      <Show when={isRequired()}>
        <Text text="*" accessibility={false} class="text-sm font-medium leading-tight text-danger" />
      </Show>
    </PrimitiveLabel>
  )

  const renderMessage = (): Child => (
    <Show
      when={hasError()}
      fallback={
        <Show when={hasDescription()}>
          <Text text={props.description ?? ""} accessibility={false} class={fieldDescriptionVariants({ invalid: isInvalid() })} />
        </Show>
      }
    >
      <Text
        text={props.error ?? ""}
        class={fieldErrorVariants()}
        transition={{
          enter: { opacity: 0, translateY: -3 },
          enterAnimation: resolveMotion(motionPresets.micro, reduced()),
        }}
      />
    </Show>
  )

  return (
    <FieldContext.Provider value={contextValue}>
      <Show
        when={props.orientation === "horizontal"}
        fallback={
          <Col id={props.id} class={fieldVariants({ orientation: "vertical", class: props.class })} vars={props.vars} width={props.width} grow={props.grow} alignSelf={props.alignSelf}>
            <Show when={hasLabel() || hasHint()}>
              <Row class="items-center justify-between gap-2">
                {renderLabel()}
                <Show when={hasHint()}>
                  <Text text={props.hint ?? ""} accessibility={false} class={fieldHintVariants()} />
                </Show>
              </Row>
            </Show>
            {props.children}
            {renderMessage()}
          </Col>
        }
      >
        <Row id={props.id} class={fieldVariants({ orientation: "horizontal", class: props.class })} vars={props.vars} width={props.width} grow={props.grow} alignSelf={props.alignSelf}>
          <Show when={hasLabel() || hasHint()}>
            <Show when={hasHint()} fallback={renderLabel(labelWidth(), 32)}>
              <Col width={labelWidth()} padding={{ top: 7 }} class="gap-0.5">
                {renderLabel()}
                <Text text={props.hint ?? ""} accessibility={false} class={fieldHintVariants()} />
              </Col>
            </Show>
          </Show>
          <Col grow={1} class="gap-1.5">
            <Col minHeight={32} justify="center">{props.children}</Col>
            {renderMessage()}
          </Col>
        </Row>
      </Show>
    </FieldContext.Provider>
  )
}
