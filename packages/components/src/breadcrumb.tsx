/** @jsxImportSource @sunglint/ui */
import {
  For, Row, Show, Text,
  createSignal, untracked,
  type Child, type ClassList, type ClassValue, type PaintColor, type StyleVars, type ViewId,
} from "@sunglint/ui"
import { cva } from "@sunglint/tailwind"
import { ChevronRight, MoreHorizontal } from "lucide"
import { renderMenuChildren, type MenuChild } from "./dropdown-menu"
import { Icon, IconContext, type IconContextValue } from "./icon"
import { usePressable } from "./interact-hooks"
import { collapseBreadcrumbItems } from "./primitive/breadcrumb"
import { PrimitiveButton } from "./primitive/button"

export type BreadcrumbSize = "sm" | "md"
export type BreadcrumbSeparatorKind = "chevron" | "slash"

/** Reusable `<Breadcrumb>` container variants compiled at build time via `cva`. */
export const breadcrumbVariants = cva("items-center gap-0.5")

/** Reusable `<BreadcrumbItem>` container variants compiled via `cva`. */
export const breadcrumbItemVariants = cva(
  "group items-center gap-1 rounded-md transition-colors duration-100",
  {
    variants: {
      size: {
        sm: "h-6 px-1.5",
        md: "h-7 px-1.5",
      },
      state: {
        interactive: "cursor-pointer hover:bg-state-hover active:bg-state-active focus-visible:ring-2 focus-visible:ring-focus-ring",
        current: "",
        static: "",
        disabled: "cursor-default",
      },
    },
    defaultVariants: {
      size: "md",
      state: "static",
    },
  },
)

/** Reusable `<BreadcrumbItem>` label typography variants (isolated text channel) compiled via `cva`. */
export const breadcrumbItemLabelVariants = cva("leading-tight", {
  variants: {
    size: {
      sm: "text-xs",
      md: "text-sm",
    },
    state: {
      interactive: "text-muted-text group-hover:text-text group-active:text-text",
      current: "font-medium text-text",
      static: "text-muted-text",
      disabled: "text-disabled-text",
    },
  },
  defaultVariants: {
    size: "md",
    state: "static",
  },
})

/** Reusable `<BreadcrumbSeparator>` container variants compiled via `cva`. */
export const breadcrumbSeparatorVariants = cva("px-0.5 items-center justify-center")

/** Reusable `<BreadcrumbEllipsis>` button variants compiled via `cva`. */
export const breadcrumbEllipsisVariants = cva(
  "h-6 px-1.5 items-center justify-center rounded-md transition-colors duration-100",
  {
    variants: {
      interactive: {
        true: "cursor-pointer hover:bg-state-hover active:bg-state-active focus-visible:ring-2 focus-visible:ring-focus-ring",
        false: "",
      },
    },
    defaultVariants: {
      interactive: false,
    },
  },
)

export interface BreadcrumbEntry {
  readonly id?: string
  readonly label: string
  readonly disabled?: boolean
  readonly onPress?: () => void
}

export interface BreadcrumbProps {
  id?: ViewId
  /** Shorthand array of breadcrumb items (renders the final item as the active current page). */
  items?: readonly BreadcrumbEntry[]
  /** Collapse middle items into an interactive ellipsis when `items.length > maxItems`. */
  maxItems?: number
  /** Separator style between shorthand `items`: `"chevron"` (default) or `"slash"`. */
  separator?: BreadcrumbSeparatorKind
  /** Text scale (`sm` or `md`). Defaults to `"md"`. */
  size?: BreadcrumbSize
  /** Accessible name for the breadcrumb trail (`role="navigation"`). Defaults to `"Breadcrumb"`. */
  ariaLabel?: string
  class?: ClassValue
  classList?: ClassList
  vars?: StyleVars
  /** Custom composable breadcrumb children (`BreadcrumbItem`, `BreadcrumbSeparator`, `BreadcrumbEllipsis`). */
  children?: Child
}

export interface BreadcrumbItemProps {
  id?: ViewId
  /** Mark this segment as the active current page (non-clickable, `current="page"`). */
  current?: boolean
  /** Disable click interaction on this segment. */
  disabled?: boolean
  /** Compact (`sm`) or default (`md`) sizing. Defaults to `"md"`. */
  size?: BreadcrumbSize
  /** Accessible name when `children` contains non-text elements. */
  ariaLabel?: string
  class?: ClassValue
  classList?: ClassList
  vars?: StyleVars
  /** Invoked when a non-current segment is clicked or activated via Enter/Space. */
  onPress?: () => void
  children?: MenuChild
}

export interface BreadcrumbSeparatorProps {
  id?: ViewId
  /** `"chevron"` (default) or `"slash"`. */
  kind?: BreadcrumbSeparatorKind
  class?: ClassValue
  classList?: ClassList
  vars?: StyleVars
}

export interface BreadcrumbEllipsisProps {
  id?: ViewId
  /** Invoked when the collapsed ellipsis indicator is clicked. */
  onPress?: () => void
  /** Accessible name. Defaults to `"Show hidden path segments"`. */
  ariaLabel?: string
  class?: ClassValue
  classList?: ClassList
  vars?: StyleVars
}

export function BreadcrumbSeparator(props: BreadcrumbSeparatorProps): Child {
  const kind = (): BreadcrumbSeparatorKind => props.kind ?? "chevron"

  return (
    <Row
      id={props.id}
      accessibility={false}
      class={breadcrumbSeparatorVariants({ class: props.class })}
      vars={props.vars}
    >
      <Show
        when={kind() === "slash"}
        fallback={<Icon icon={ChevronRight} size={13} color="disabledText" />}
      >
        <Text text="/" accessibility={false} class="text-xs text-disabled-text" />
      </Show>
    </Row>
  )
}

export function BreadcrumbEllipsis(props: BreadcrumbEllipsisProps): Child {
  const interactive = () => props.onPress !== undefined

  return (
    <Show
      when={interactive()}
      fallback={
        <Row
          id={props.id}
          accessibility={false}
          class={breadcrumbEllipsisVariants({ interactive: false, class: props.class })}
          vars={props.vars}
        >
          <Icon icon={MoreHorizontal} size={14} color="mutedText" />
        </Row>
      }
    >
      <PrimitiveButton
        id={props.id}
        as={Row}
        ariaLabel={props.ariaLabel ?? "Show hidden path segments"}
        onPress={() => props.onPress?.()}
        accessibility={() => ({
          role: "button",
          label: props.ariaLabel ?? "Show hidden path segments",
          expanded: false,
          onPress: () => props.onPress?.(),
          onExpand: expanded => { if (expanded) props.onPress?.() },
        })}
        class={breadcrumbEllipsisVariants({ interactive: true, class: props.class })}
        vars={props.vars}
      >
        <Icon icon={MoreHorizontal} size={14} color="mutedText" />
      </PrimitiveButton>
    </Show>
  )
}

export function BreadcrumbItem(props: BreadcrumbItemProps): Child {
  const [inferredLabel, setInferredLabel] = createSignal("")
  const isCurrent = () => Boolean(props.current)
  const isDisabled = () => Boolean(props.disabled)
  const isInteractive = () => !isCurrent() && !isDisabled() && props.onPress !== undefined
  const size = (): BreadcrumbSize => (props.size === "sm" ? "sm" : "md")
  const itemState = () =>
    isDisabled()
      ? "disabled"
      : isCurrent()
        ? "current"
        : isInteractive()
          ? "interactive"
          : "static"

  const accessibleLabel = () => props.ariaLabel ?? inferredLabel()

  const activate = (): void => {
    if (!isInteractive()) return
    props.onPress?.()
  }

  const press = usePressable({
    disabled: () => !isInteractive(),
    onPress: activate,
  })

  const iconColor = (): PaintColor =>
    isDisabled() ? "disabledText" : isCurrent() ? "text" : "mutedText"
  const iconCtx: IconContextValue = {
    color: iconColor,
    size: () => (size() === "sm" ? "xs" : "sm"),
    disabled: isDisabled,
  }

  return (
    <Row
      id={props.id}
      class={breadcrumbItemVariants({ size: size(), state: itemState(), class: props.class })}
      vars={props.vars}
      interact={isInteractive() ? press : undefined}
      accessibility={isInteractive()
        ? () => ({
            role: "link",
            label: accessibleLabel(),
            onPress: activate,
          })
        : () => ({
            role: "text",
            label: accessibleLabel(),
            current: isCurrent() ? "page" : undefined,
            disabled: isDisabled() || undefined,
          })}
    >
      <IconContext.Provider value={iconCtx}>
        {() =>
          renderMenuChildren(
            () => props.children,
            text => (
              <Text
                text={text}
                accessibility={false}
                maxLines={1}
                overflow="ellipsis"
                class={breadcrumbItemLabelVariants({
                  size: size(),
                  state: itemState(),
                  class: props.class,
                })}
                vars={props.vars}
              />
            ),
            next => { if (untracked(inferredLabel) !== next) setInferredLabel(next) },
          )
        }
      </IconContext.Provider>
    </Row>
  )
}

/** Accessible breadcrumb navigation landmark (`role="navigation"`, `current="page"`) backed by `collapseBreadcrumbItems`. */
export function Breadcrumb(props: BreadcrumbProps): Child {
  const [expanded, setExpanded] = createSignal(false)

  const tokens = () => collapseBreadcrumbItems(props.items ?? [], props.maxItems, expanded())

  return (
    <Row
      id={props.id}
      alignSelf="start"
      class={breadcrumbVariants({ class: props.class })}
      vars={props.vars}
      accessibility={() => ({
        role: "navigation",
        label: props.ariaLabel ?? "Breadcrumb",
      })}
    >
      <Show
        when={props.items !== undefined}
        fallback={() => props.children}
      >
        <For
          each={tokens()}
          itemKey={tok =>
            tok.kind === "ellipsis"
              ? "__ellipsis__"
              : (tok.item.id ?? `${tok.index}-${tok.item.label}`)
          }
        >
          {(tok, idx) => (
            <>
              <Show when={idx() > 0}>
                <BreadcrumbSeparator kind={props.separator} />
              </Show>
              <Show
                when={tok.kind === "ellipsis"}
                fallback={() => {
                  const itemTok = tok as Extract<typeof tok, { kind: "item" }>
                  return (
                    <BreadcrumbItem
                      current={itemTok.current}
                      disabled={itemTok.item.disabled}
                      size={props.size}
                      onPress={itemTok.item.onPress}
                    >
                      {itemTok.item.label}
                    </BreadcrumbItem>
                  )
                }}
              >
                <BreadcrumbEllipsis onPress={() => setExpanded(true)} />
              </Show>
            </>
          )}
        </For>
      </Show>
    </Row>
  )
}
