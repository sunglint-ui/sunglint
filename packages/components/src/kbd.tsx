/** @jsxImportSource @sunglint/ui */
import {
  For, Row, Show, Text,
  type Child, type ClassList, type ClassValue, type ContainerProps, type StyleVars, type ViewId,
} from "@sunglint/ui"
import { cva } from "@sunglint/tailwind"

export type KbdSize = "sm" | "md"

/** Reusable `<Kbd>` keycap container variants compiled via `cva`. */
export const kbdVariants = cva(
  "items-center justify-center rounded-md bg-s2 border border-control-border shadow-xs",
  {
    variants: {
      size: {
        sm: "h-5 min-w-5 px-1",
        md: "h-6 min-w-6 px-1.5",
      },
    },
    defaultVariants: {
      size: "md",
    },
  },
)

/** Reusable `<Kbd>` keycap label typography variants (isolated text channel) compiled via `cva`. */
export const kbdLabelVariants = cva("text-xs font-mono font-medium leading-none text-text")

/** Reusable `<Kbd>` sequence separator typography variants compiled via `cva`. */
export const kbdSeparatorVariants = cva("text-xs text-muted-text leading-none")

export interface KbdProps {
  id?: ViewId
  /** Single key label (e.g. `"⌘K"`) or sequence of keycaps (e.g. `["⌘", "⇧", "P"]`). Optional when passing `children`. */
  keys?: string | readonly string[]
  /** Compact (`sm`) or default (`md`) keycap height. Defaults to `"md"`. */
  size?: KbdSize
  /** Optional separator between multiple keycaps (for example `"+"`). */
  separator?: string
  /** Accessible label override (defaults to joined key text). */
  ariaLabel?: string
  class?: ClassValue
  classList?: ClassList
  vars?: StyleVars
  alignSelf?: ContainerProps["alignSelf"]
  children?: string | number | Child
}

export function Kbd(props: KbdProps): Child {
  const size = (): KbdSize => props.size ?? "md"
  const boxClass = (): ClassValue => kbdVariants({ size: size(), class: props.class })
  const textClass = (): ClassValue => kbdLabelVariants({ class: props.class })

  if (!("keys" in props) && "children" in props) {
    const labelText = (): string => {
      if (props.ariaLabel) return props.ariaLabel
      const ch = props.children
      return typeof ch === "string" || typeof ch === "number" ? String(ch) : "Key"
    }

    return (
      <Row
        id={props.id}
        align="center"
        justify="center"
        alignSelf={props.alignSelf ?? "start"}
        class={boxClass()}
        vars={props.vars}
        accessibility={() => ({ role: "text", label: labelText() })}
      >
        {() => {
          const ch = props.children
          if (typeof ch === "string" || typeof ch === "number") {
            return <Text text={String(ch)} accessibility={false} class={textClass()} vars={props.vars} />
          }
          return ch
        }}
      </Row>
    )
  }

  const list = (): readonly string[] => {
    const raw = props.keys
    if (raw === undefined) return []
    return typeof raw === "string" ? [raw] : raw
  }

  if (typeof props.keys === "string") {
    const singleText = () => props.keys as string
    return (
      <Row
        id={props.id}
        align="center"
        justify="center"
        alignSelf={props.alignSelf ?? "start"}
        class={boxClass()}
        vars={props.vars}
        accessibility={() => ({ role: "text", label: props.ariaLabel ?? singleText() })}
      >
        <Text
          text={singleText()}
          accessibility={false}
          class={textClass()}
          vars={props.vars}
        />
      </Row>
    )
  }

  return (
    <Row
      id={props.id}
      align="center"
      alignSelf={props.alignSelf ?? "start"}
      class="items-center gap-1"
      vars={props.vars}
      accessibility={() => ({ role: "text", label: props.ariaLabel ?? list().join(props.separator ?? " ") })}
    >
      <For each={list()}>
        {(keycap, idx) => (
          <>
            <Show when={idx() > 0 && props.separator !== undefined}>
              <Text
                text={props.separator ?? ""}
                accessibility={false}
                class={kbdSeparatorVariants()}
              />
            </Show>
            <Row
              align="center"
              justify="center"
              class={boxClass()}
              vars={props.vars}
            >
              <Text
                text={keycap}
                accessibility={false}
                class={textClass()}
                vars={props.vars}
              />
            </Row>
          </>
        )}
      </For>
    </Row>
  )
}
