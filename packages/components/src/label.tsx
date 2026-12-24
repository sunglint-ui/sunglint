/** @jsxImportSource @sunglint/ui */
import {
  Row, Text, createSignal, untracked,
  type Child, type ClassList, type ClassValue, type ContainerProps, type StyleVars, type ViewId,
} from "@sunglint/ui"
import { cva } from "@sunglint/tailwind"
import { PrimitiveLabel, type ControlHandle } from "./primitive/label"

/** Reusable `<Label>` container layout variants compiled via `cva`. */
export const labelVariants = cva("group items-center gap-2", {
  variants: {
    disabled: {
      true: "cursor-default",
      false: "cursor-pointer",
    },
  },
  defaultVariants: { disabled: false },
})

/** Reusable `<Label>` text typography variants compiled via `cva`. */
export const labelTextVariants = cva("text-sm font-medium leading-tight", {
  variants: {
    disabled: {
      true: "text-disabled-text",
      false: "text-text",
    },
  },
  defaultVariants: { disabled: false },
})

export type LabelChild = string | number | Child | (() => LabelChild) | readonly LabelChild[]

export interface LabelProps {
  id?: ViewId
  /** Optional explicit control handle created via `createControlHandle()`. */
  for?: ControlHandle
  /** Accessible text forwarded as the default name for a wrapped control. */
  text?: string
  disabled?: boolean
  class?: ClassValue
  classList?: ClassList
  vars?: StyleVars
  width?: ContainerProps["width"]
  grow?: ContainerProps["grow"]
  alignSelf?: ContainerProps["alignSelf"]
  children?: LabelChild
}

/** Composable label wrapping `Primitive.Label` for linking clicks/accessibility to form controls. */
export function Label(props: LabelProps): Child {
  const isDisabled = () => Boolean(props.disabled)
  const [inferredText, setInferredText] = createSignal<string | undefined>(undefined)

  const renderText = (text: string): Child => (
    <Text
      text={text}
      accessibility={false}
      class={labelTextVariants({ disabled: isDisabled(), class: props.class })}
      vars={props.vars}
    />
  )

  const renderSlot = (part: unknown, parts: string[], idx: number, syncText: () => void): Child => {
    if (part === undefined || part === null || typeof part === "boolean") {
      parts[idx] = ""
      syncText()
      return undefined
    }
    if (typeof part === "string" || typeof part === "number") {
      const raw = String(part)
      const trimmed = raw.trim()
      parts[idx] = trimmed
      syncText()
      return trimmed.length === 0 ? undefined : renderText(raw)
    }
    if (typeof part === "function") {
      return (() => renderSlot((part as () => unknown)(), parts, idx, syncText)) as unknown as Child
    }
    if (Array.isArray(part)) {
      const nested: string[] = []
      const syncNested = () => {
        parts[idx] = nested.filter(Boolean).join(" ")
        syncText()
      }
      return part.map((item, i) => renderSlot(item, nested, i, syncNested)) as unknown as Child
    }
    parts[idx] = ""
    syncText()
    return part as Child
  }

  return (
    <PrimitiveLabel
      as={Row}
      id={props.id}
      for={props.for}
      text={props.text ?? inferredText()}
      disabled={isDisabled()}
      class={labelVariants({ disabled: isDisabled(), class: props.class })}
      vars={props.vars}
      width={props.width}
      grow={props.grow}
      alignSelf={props.alignSelf}
    >
      {() => {
        const parts: string[] = []
        const syncText = () => {
          const joined = parts.filter(Boolean).join(" ")
          const next = joined.length > 0 ? joined : undefined
          if (untracked(inferredText) !== next) setInferredText(next)
        }
        return renderSlot(props.children, parts, 0, syncText)
      }}
    </PrimitiveLabel>
  )
}
