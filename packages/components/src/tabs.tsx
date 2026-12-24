/** @jsxImportSource @sunglint/ui */
import {
  Col, Layers, Rect, Row, Show, Text,
  createContext, createSignal, untracked, useContext,
  type Child, type ClassList, type ClassValue, type ContainerProps, type PaintColor,
  type StyleVars, type ViewId,
} from "@sunglint/ui"
import { cva } from "@sunglint/tailwind"
import { renderMenuChildren, type MenuChild } from "./dropdown-menu"
import { IconContext, type IconContextValue } from "./icon"
import { usePressable } from "./interact-hooks"
import { slidingHighlightTransition, useReducedMotion } from "./motion"
import { useTabs, type TabsController } from "./primitive/tabs"

export type TabsOrientation = "horizontal" | "vertical"
export type TabsVariant = "pill" | "underline"
export type TabsSize = "sm" | "md"
export type TabsActivationMode = "automatic" | "manual"

/** Reusable `<Tabs>` root container variants compiled at build time via `cva`. */
export const tabsVariants = cva("", {
  variants: {
    orientation: {
      horizontal: "",
      vertical: "items-start",
    },
  },
  defaultVariants: {
    orientation: "horizontal",
  },
})

/** Reusable `<TabsList>` strip variants compiled at build time via `cva`. */
export const tabsListVariants = cva("gap-0", {
  variants: {
    variant: {
      pill: "surface-recessed p-1",
      underline: "",
    },
    orientation: {
      horizontal: "items-center",
      vertical: "",
    },
  },
  compoundVariants: [
    { variant: "underline", orientation: "horizontal", class: "border-b border-border" },
    { variant: "underline", orientation: "vertical", class: "border-r border-border" },
  ],
  defaultVariants: {
    variant: "pill",
    orientation: "horizontal",
  },
})

/** Reusable `<TabsTrigger>` interactive host variants compiled at build time via `cva`. */
export const tabsTriggerVariants = cva(
  "transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-focus-ring",
  {
    variants: {
      variant: {
        pill: "rounded-md",
        underline: "",
      },
      orientation: {
        horizontal: "",
        vertical: "",
      },
      disabled: {
        true: "cursor-default",
        false: "cursor-pointer hover:bg-state-hover active:bg-state-active",
      },
    },
    compoundVariants: [
      { variant: "underline", orientation: "horizontal", class: "rounded-t-md" },
    ],
    defaultVariants: {
      variant: "pill",
      orientation: "horizontal",
      disabled: false,
    },
  },
)

/** Reusable `<TabsTrigger>` spring-animated active pill surface compiled via `cva`. */
export const tabsTriggerPillVariants = cva(
  "rounded-md bg-indicator border border-indicator-border shadow-xs",
)

/** Reusable `<TabsTrigger>` inner layout spacing variants compiled via `cva`. */
export const tabsTriggerContentVariants = cva("", {
  variants: {
    size: {
      sm: "h-7 px-2.5",
      md: "h-8 px-3",
    },
    orientation: {
      horizontal: "items-center justify-center gap-1.5",
      vertical: "items-center gap-2",
    },
  },
  defaultVariants: {
    size: "md",
    orientation: "horizontal",
  },
})

/** Reusable `<TabsTrigger>` label typography variants (isolated text channel) compiled via `cva`. */
export const tabsTriggerLabelVariants = cva("font-medium leading-tight", {
  variants: {
    size: {
      sm: "text-xs",
      md: "text-sm",
    },
    state: {
      default: "text-muted-text",
      selected: "text-text",
      disabled: "text-disabled-text",
    },
  },
  defaultVariants: {
    size: "md",
    state: "default",
  },
})

/** Reusable `<TabsTrigger>` underline indicator strip variants compiled via `cva`. */
export const tabsTriggerIndicatorVariants = cva("bg-accent rounded-full")

/** Reusable `<TabsContent>` panel variants compiled at build time via `cva`. */
export const tabsContentVariants = cva("")

let tabsInstanceSeq = 0

interface StyledTabsContextValue {
  readonly ctrl: TabsController
  readonly indicatorId: string
  readonly variant: () => TabsVariant
  readonly size: () => TabsSize
  readonly fullWidth: () => boolean
}

const StyledTabsContext = createContext<StyledTabsContextValue | undefined>(undefined)

export interface TabsProps<T extends string = string> {
  id?: ViewId
  /** Controlled active tab value. */
  value?: T
  /** Uncontrolled initial active tab value. */
  defaultValue?: T
  /** Invoked when the active tab changes. */
  onChange?: (value: T) => void
  /** Tab list layout orientation. Defaults to `"horizontal"`. */
  orientation?: TabsOrientation
  /** Visual style: `"pill"` (segmented control, default) or `"underline"`. */
  variant?: TabsVariant
  /** Compact (`sm`) or default (`md`) trigger sizing. Defaults to `"md"`. */
  size?: TabsSize
  /** `"automatic"` (default) activates tabs on arrow navigation; `"manual"` requires Enter/Space. */
  activationMode?: TabsActivationMode
  /** Gap between `TabsList` and `TabsContent` in pixels. Defaults to `12` (horizontal) or `16` (vertical). */
  gap?: number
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

export interface TabsListProps {
  id?: ViewId
  /** Accessible label for the tab list (`role="tablist"`). Defaults to `"Tabs"`. */
  ariaLabel?: string
  /** Stretch triggers equally across the full width of the list (horizontal mode). */
  fullWidth?: boolean
  class?: ClassValue
  classList?: ClassList
  vars?: StyleVars
  width?: ContainerProps["width"]
  minWidth?: ContainerProps["minWidth"]
  maxWidth?: ContainerProps["maxWidth"]
  children: Child
}

export interface TabsTriggerProps<T extends string = string> {
  id?: ViewId
  /** Unique value matching its corresponding `TabsContent`. */
  value: T
  /** Disable interaction for this tab. */
  disabled?: boolean
  /** Accessible name when `children` contains non-text elements. */
  ariaLabel?: string
  class?: ClassValue
  classList?: ClassList
  vars?: StyleVars
  children?: MenuChild
}

export interface TabsContentProps<T extends string = string> {
  id?: ViewId
  /** Tab value that activates this panel. */
  value: T
  /** Accessible label for the active tab panel (`role="tabpanel"`). Defaults to `String(value)`. */
  ariaLabel?: string
  class?: ClassValue
  classList?: ClassList
  vars?: StyleVars
  grow?: ContainerProps["grow"]
  children: Child
}

/** Accessible tabs component backed by `useTabs()` with FLIP sliding indicators for both pill and underline variants. */
export function Tabs<T extends string = string>(props: TabsProps<T>): Child {
  const indicatorId = `sunglint-tabs-indicator-${++tabsInstanceSeq}`
  const orientation = (): TabsOrientation => props.orientation ?? "horizontal"
  const variant = (): TabsVariant => props.variant ?? "pill"
  const size = (): TabsSize => props.size ?? "md"

  const ctrl = useTabs<T>({
    value: () => props.value,
    isValueControlled: () => "value" in props,
    defaultValue: props.defaultValue,
    onChange: next => props.onChange?.(next),
    orientation,
    activationMode: () => props.activationMode ?? "automatic",
  })

  const contextValue: StyledTabsContextValue = {
    ctrl,
    indicatorId,
    variant,
    size,
    fullWidth: () => false,
  }

  return (
    <StyledTabsContext.Provider value={contextValue}>
      <Show
        when={orientation() === "vertical"}
        fallback={
          <Col
            id={props.id}
            gap={props.gap ?? 12}
            width={props.width}
            minWidth={props.minWidth}
            maxWidth={props.maxWidth}
            grow={props.grow}
            alignSelf={props.alignSelf}
            class={tabsVariants({ orientation: "horizontal", class: props.class })}
            vars={props.vars}
          >
            {props.children}
          </Col>
        }
      >
        <Row
          id={props.id}
          gap={props.gap ?? 16}
          class={tabsVariants({ orientation: "vertical", class: props.class })}
          vars={props.vars}
          width={props.width}
          minWidth={props.minWidth}
          maxWidth={props.maxWidth}
          grow={props.grow}
          alignSelf={props.alignSelf}
        >
          {props.children}
        </Row>
      </Show>
    </StyledTabsContext.Provider>
  )
}

export function TabsList(props: TabsListProps): Child {
  const parent = useContext(StyledTabsContext)
  if (!parent) throw new Error("TabsList must be rendered inside Tabs.")

  const childContext: StyledTabsContextValue = {
    ...parent,
    fullWidth: () => Boolean(props.fullWidth),
  }

  const isVertical = () => parent.ctrl.orientation() === "vertical"
  const isUnderline = () => parent.variant() === "underline"

  return (
    <StyledTabsContext.Provider value={childContext}>
      <Show
        when={isVertical()}
        fallback={
          <Row
            id={props.id}
            clip={!isUnderline()}
            width={props.width}
            minWidth={props.minWidth}
            maxWidth={props.maxWidth}
            alignSelf={props.fullWidth || props.width !== undefined || isUnderline() ? undefined : "start"}
            accessibility={() => ({
              role: "tablist",
              label: props.ariaLabel ?? "Tabs",
            })}
            class={tabsListVariants({
              variant: parent.variant(),
              orientation: "horizontal",
              class: props.class,
            })}
            vars={props.vars}
          >
            {props.children}
          </Row>
        }
      >
        <Col
          id={props.id}
          clip={!isUnderline()}
          width={props.width ?? 160}
          minWidth={props.minWidth}
          maxWidth={props.maxWidth}
          accessibility={() => ({
            role: "tablist",
            label: props.ariaLabel ?? "Tabs",
          })}
          class={tabsListVariants({
            variant: parent.variant(),
            orientation: "vertical",
            class: props.class,
          })}
          vars={props.vars}
        >
          {props.children}
        </Col>
      </Show>
    </StyledTabsContext.Provider>
  )
}

export function TabsTrigger<T extends string = string>(props: TabsTriggerProps<T>): Child {
  const ctx = useContext(StyledTabsContext)
  if (!ctx) throw new Error("TabsTrigger must be rendered inside Tabs.")

  const reduced = useReducedMotion()
  const ctrl = ctx.ctrl
  const [inferredLabel, setInferredLabel] = createSignal("")

  const valueStr = () => String(props.value)
  const isSelected = () => ctrl.value() === valueStr()
  const isDisabled = () => Boolean(props.disabled)
  const isVertical = () => ctrl.orientation() === "vertical"
  const isUnderline = () => ctx.variant() === "underline"
  const stretchContent = () => isVertical() || ctx.fullWidth()
  const accessibleLabel = () => props.ariaLabel ?? (inferredLabel() || valueStr())

  const activate = (): void => {
    if (isDisabled()) return
    ctrl.select(valueStr())
  }

  const rovingItem = ctrl.roving.item({
    id: untracked(valueStr),
    disabled: isDisabled,
  })
  const press = usePressable({
    disabled: isDisabled,
    onPress: activate,
  })

  const state = () => (isDisabled() ? "disabled" : isSelected() ? "selected" : "default")
  const iconColor = (): PaintColor =>
    isDisabled() ? "disabledText" : isSelected() ? "text" : "mutedText"
  const iconCtx: IconContextValue = {
    color: iconColor,
    size: () => (ctx.size() === "sm" ? "xs" : "sm"),
    disabled: isDisabled,
  }

  return (
    <Layers
      id={props.id}
      grow={!isVertical() && ctx.fullWidth() ? 1 : undefined}
    >
      {/* Layer 1: Native GPU hit, hover/active state, and roving keyboard focus host */}
      <Rect
        sizing="matchParent"
        class={tabsTriggerVariants({
          variant: ctx.variant(),
          orientation: ctrl.orientation(),
          disabled: isDisabled(),
        })}
        style={isUnderline() && isVertical() && isSelected() ? { fill: "stateActive" } : undefined}
        accessibility={() => ({
          role: "tab",
          label: accessibleLabel(),
          selected: isSelected(),
          disabled: isDisabled(),
          onPress: activate,
        })}
        focusRef={rovingItem.focusRef}
        tabIndex={rovingItem.tabIndex()}
        interact={[press, rovingItem]}
      />

      {/* Layer 2: Shared FLIP Sliding Indicator (pill capsule OR underline bar) */}
      <Show when={!isUnderline() && isSelected()}>
        <Rect
          sizing="matchParent"
          pointerEvents="none"
          layoutId={ctx.indicatorId}
          layoutTransition={slidingHighlightTransition(reduced())}
          class={tabsTriggerPillVariants()}
        />
      </Show>

      <Show when={isUnderline() && !isVertical() && isSelected()}>
        <Rect
          sizing="overlay"
          alignSelf="end"
          width="100%"
          height={2}
          pointerEvents="none"
          accessibility={false}
          layoutId={ctx.indicatorId}
          layoutTransition={slidingHighlightTransition(reduced())}
          class={tabsTriggerIndicatorVariants()}
        />
      </Show>

      <Show when={isUnderline() && isVertical() && isSelected()}>
        <Rect
          sizing="overlay"
          justifySelf="end"
          width={2}
          height="100%"
          pointerEvents="none"
          accessibility={false}
          layoutId={ctx.indicatorId}
          layoutTransition={slidingHighlightTransition(reduced())}
          class={tabsTriggerIndicatorVariants()}
        />
      </Show>

      {/* Layer 3: Foreground Content */}
      <Row
        width={stretchContent() ? "100%" : undefined}
        pointerEvents="none"
        class={tabsTriggerContentVariants({
          size: ctx.size(),
          orientation: ctrl.orientation(),
          class: props.class,
        })}
        vars={props.vars}
      >
        <IconContext.Provider value={iconCtx}>
          {() =>
            "children" in props
              ? renderMenuChildren(
                  () => props.children,
                  text => (
                    <Text
                      text={text}
                      accessibility={false}
                      maxLines={1}
                      overflow="ellipsis"
                      class={tabsTriggerLabelVariants({
                        size: ctx.size(),
                        state: state(),
                        class: props.class,
                      })}
                      vars={props.vars}
                    />
                  ),
                  next => { if (untracked(inferredLabel) !== next) setInferredLabel(next) },
                )
              : (
                <Text
                  text={valueStr()}
                  accessibility={false}
                  maxLines={1}
                  overflow="ellipsis"
                  class={tabsTriggerLabelVariants({
                    size: ctx.size(),
                    state: state(),
                    class: props.class,
                  })}
                  vars={props.vars}
                />
              )
          }
        </IconContext.Provider>
      </Row>
    </Layers>
  )
}

export function TabsContent<T extends string = string>(props: TabsContentProps<T>): Child {
  const ctx = useContext(StyledTabsContext)
  if (!ctx) throw new Error("TabsContent must be rendered inside Tabs.")

  return (
    <Show when={ctx.ctrl.value() === String(props.value)}>
      <Col
        id={props.id}
        grow={props.grow ?? (ctx.ctrl.orientation() === "vertical" ? 1 : undefined)}
        accessibility={() => ({
          role: "tabpanel",
          label: props.ariaLabel ?? String(props.value),
        })}
        class={tabsContentVariants({ class: props.class })}
        vars={props.vars}
      >
        {props.children}
      </Col>
    </Show>
  )
}
