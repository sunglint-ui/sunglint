/** @jsxImportSource @sunglint/ui */
import {
  Col, Row, Show,
  createContext, createEffect, createRovingFocus, createSignal, mergeProps, splitProps, untracked, useContext,
  type Child, type RovingFocusController,
} from "@sunglint/ui"
import { usePressable } from "../interact-hooks"
import {
  bindHostSemantics,
  renderPolymorphicHost,
  type InteractiveHostComponent,
  type PolymorphicPrimitiveProps,
} from "./host"

export type PrimitiveTabsOrientation = "horizontal" | "vertical"
export type PrimitiveTabsActivationMode = "automatic" | "manual"

export interface UseTabsOptions<T extends string = string> {
  readonly value?: () => T | undefined
  readonly isValueControlled?: () => boolean
  readonly defaultValue?: T
  readonly onChange?: (value: T) => void
  readonly orientation?: () => PrimitiveTabsOrientation
  readonly activationMode?: () => PrimitiveTabsActivationMode
  readonly loop?: () => boolean
}

export interface TabsController {
  readonly value: () => string | undefined
  readonly orientation: () => PrimitiveTabsOrientation
  readonly activationMode: () => PrimitiveTabsActivationMode
  readonly roving: RovingFocusController
  readonly select: (next: string) => void
}

/**
 * Headless tabs controller (`role="tab"` + `selected`) coordinating controlled/uncontrolled selection,
 * `automatic` vs `manual` activation, and horizontal/vertical roving focus.
 */
export function useTabs<T extends string = string>(options: UseTabsOptions<T> = {}): TabsController {
  const [internalValue, setInternalValue] = createSignal<T | undefined>(options.defaultValue)
  let syncingControlled = false

  const orientation = (): PrimitiveTabsOrientation => options.orientation?.() ?? "horizontal"
  const activationMode = (): PrimitiveTabsActivationMode => options.activationMode?.() ?? "automatic"

  const currentValue = (): string | undefined => {
    const controlled = options.isValueControlled?.() ?? false
    const v = controlled ? options.value?.() : internalValue()
    return v !== undefined ? String(v) : undefined
  }

  const select = (next: string): void => {
    roving.setActiveId(next)
    if (currentValue() !== next) {
      const controlled = options.isValueControlled?.() ?? false
      if (!controlled) setInternalValue(next as T)
      options.onChange?.(next as T)
    }
  }

  const roving = createRovingFocus({
    orientation: untracked(orientation),
    loop: options.loop ? untracked(options.loop) : true,
    initialActiveId: untracked(currentValue),
    onActiveChange: (id) => {
      if (syncingControlled) return
      if (activationMode() === "automatic") {
        select(id)
      }
    },
  })

  createEffect(() => {
    const v = currentValue()
    if (v !== undefined) {
      syncingControlled = true
      try {
        roving.setActiveId(v)
      } finally {
        syncingControlled = false
      }
    }
  })

  return {
    value: currentValue,
    orientation,
    activationMode,
    roving,
    select,
  }
}

const PrimitiveTabsContext = createContext<TabsController | undefined>(undefined)

export interface PrimitiveTabsOwnProps<T extends string = string> {
  /** Optional external controller created via `useTabs()`. */
  readonly controller?: TabsController
  /** Controlled active tab value. */
  readonly value?: T
  /** Uncontrolled initial active tab value. */
  readonly defaultValue?: T
  /** Invoked when the active tab changes. */
  readonly onChange?: (value: T) => void
  /** Axis for arrow-key navigation (`"horizontal"` by default). */
  readonly orientation?: PrimitiveTabsOrientation
  /** `"automatic"` (default) activates on arrow focus; `"manual"` requires Enter/Space. */
  readonly activationMode?: PrimitiveTabsActivationMode
  /** Wrap around from last tab back to first (defaults to `true`). */
  readonly loop?: boolean
  /** Optional container host (`as={Col | Row}`). Omit for a zero-node Context Provider. */
  readonly as?: InteractiveHostComponent
  readonly children?: Child
}

export type PrimitiveTabsProps<
  T extends string = string,
  As extends InteractiveHostComponent | undefined = undefined,
> = As extends InteractiveHostComponent
  ? PolymorphicPrimitiveProps<Omit<PrimitiveTabsOwnProps<T>, "as" | "children">, As>
  : PrimitiveTabsOwnProps<T>

function PrimitiveTabsRoot<
  T extends string = string,
  As extends InteractiveHostComponent | undefined = undefined,
>(props: PrimitiveTabsProps<T, As>): Child {
  const [own, rest] = splitProps(props as Record<string, unknown>, [
    "as", "controller", "value", "defaultValue", "onChange", "orientation", "activationMode", "loop", "children",
  ])

  const ctrl = (own.controller as TabsController | undefined) ?? useTabs<T>({
    value: () => own.value as T | undefined,
    isValueControlled: () => "value" in (props as Record<string, unknown>),
    defaultValue: own.defaultValue as T | undefined,
    onChange: next => (own.onChange as ((v: T) => void) | undefined)?.(next),
    orientation: () => (own.orientation as PrimitiveTabsOrientation | undefined) ?? "horizontal",
    activationMode: () => (own.activationMode as PrimitiveTabsActivationMode | undefined) ?? "automatic",
    loop: () => own.loop !== false,
  })

  const asComp = own.as as InteractiveHostComponent | undefined
  if (!asComp) {
    return (
      <PrimitiveTabsContext.Provider value={ctrl}>
        {own.children as Child}
      </PrimitiveTabsContext.Provider>
    )
  }

  const Host = asComp as (p: Record<string, unknown>) => Child
  return (
    <PrimitiveTabsContext.Provider value={ctrl}>
      {Host(mergeProps(rest, { get children() { return own.children } }))}
    </PrimitiveTabsContext.Provider>
  )
}

export interface PrimitiveTabsListRenderState {
  readonly orientation: PrimitiveTabsOrientation
}

export interface PrimitiveTabsListOwnProps {
  readonly ariaLabel?: string
}

export type PrimitiveTabsListProps<As extends InteractiveHostComponent = typeof Row> =
  PolymorphicPrimitiveProps<PrimitiveTabsListOwnProps, As, PrimitiveTabsListRenderState>

/** Container for `<Primitive.Tabs.Tab>` triggers (`role="tablist"`, defaults to `Row` horizontally, `Col` vertically). */
export function PrimitiveTabsList<As extends InteractiveHostComponent = typeof Row>(
  props: PrimitiveTabsListProps<As>,
): Child {
  const ctx = useContext(PrimitiveTabsContext)
  if (!ctx) throw new Error("<Primitive.Tabs.List> must be rendered inside <Primitive.Tabs>.")

  const [own, rest] = splitProps(props as Record<string, unknown>, ["as", "ariaLabel", "children"])
  const fallback = untracked(ctx.orientation) === "vertical" ? Col : Row
  const semantics = bindHostSemantics(() => ({
    role: "tablist",
    label: (own.ariaLabel as string | undefined) ?? "Tabs",
  }))
  const renderState: PrimitiveTabsListRenderState = {
    get orientation() { return ctx.orientation() },
  }

  return renderPolymorphicHost(
    own.as as InteractiveHostComponent | undefined,
    fallback,
    rest,
    semantics,
    () => own.children,
    renderState,
  )
}

export interface PrimitiveTabRenderState {
  readonly selected: boolean
  readonly disabled: boolean
  readonly focused: boolean
  readonly focusVisible: boolean
}

export interface PrimitiveTabOwnProps<T extends string = string> {
  readonly value: T
  readonly ariaLabel?: string
  readonly disabled?: boolean
}

export type PrimitiveTabProps<
  T extends string = string,
  As extends InteractiveHostComponent = typeof Row,
> = PolymorphicPrimitiveProps<PrimitiveTabOwnProps<T>, As, PrimitiveTabRenderState>

/** Individual tab trigger (`role="tab"`, `selected`, roving `tabIndex`). */
export function PrimitiveTab<
  T extends string = string,
  As extends InteractiveHostComponent = typeof Row,
>(props: PrimitiveTabProps<T, As>): Child {
  const ctx = useContext(PrimitiveTabsContext)
  if (!ctx) throw new Error("<Primitive.Tabs.Tab> must be rendered inside <Primitive.Tabs>.")

  const [own, rest] = splitProps(props as Record<string, unknown>, [
    "as", "value", "ariaLabel", "disabled", "children",
  ])

  const itemValue = () => String(own.value)
  const isDisabled = () => Boolean(own.disabled)
  const isSelected = () => ctx.value() === itemValue()

  const activate = (): void => {
    if (isDisabled()) return
    ctx.select(itemValue())
  }

  const rovingItem = ctx.roving.item({
    id: untracked(itemValue),
    disabled: isDisabled,
  })

  const press = usePressable({
    disabled: isDisabled,
    onPress: activate,
  })

  const semantics = bindHostSemantics(
    () => ({
      role: "tab",
      label: (own.ariaLabel as string | undefined) ?? itemValue(),
      selected: isSelected(),
      disabled: isDisabled(),
      onPress: activate,
    }),
    () => (isDisabled() ? "default" : "pointer"),
  )

  const renderState: PrimitiveTabRenderState = {
    get selected() { return isSelected() },
    get disabled() { return isDisabled() },
    get focused() { return press.focused() },
    get focusVisible() { return press.focusVisible() },
  }

  return renderPolymorphicHost(
    own.as as InteractiveHostComponent | undefined,
    Row,
    rest,
    [press, rovingItem, semantics],
    () => own.children,
    renderState,
    {
      get tabIndex() { return rovingItem.tabIndex() },
      ...(rest.focusRef === undefined ? { focusRef: rovingItem.focusRef } : {}),
    },
  )
}

export interface PrimitiveTabPanelRenderState {
  readonly active: boolean
}

export interface PrimitiveTabPanelOwnProps<T extends string = string> {
  readonly value: T
  readonly ariaLabel?: string
  /** Keep panel mounted even when inactive (defaults to `false`). */
  readonly forceMount?: boolean
}

export type PrimitiveTabPanelProps<
  T extends string = string,
  As extends InteractiveHostComponent = typeof Col,
> = PolymorphicPrimitiveProps<PrimitiveTabPanelOwnProps<T>, As, PrimitiveTabPanelRenderState>

/** Content panel associated with a `<Primitive.Tabs.Tab value={...}>` (`role="tabpanel"`). */
export function PrimitiveTabPanel<
  T extends string = string,
  As extends InteractiveHostComponent = typeof Col,
>(props: PrimitiveTabPanelProps<T, As>): Child {
  const ctx = useContext(PrimitiveTabsContext)
  if (!ctx) throw new Error("<Primitive.Tabs.Panel> must be rendered inside <Primitive.Tabs>.")

  const [own, rest] = splitProps(props as Record<string, unknown>, [
    "as", "value", "ariaLabel", "forceMount", "children",
  ])

  const isActive = () => ctx.value() === String(own.value)
  const semantics = bindHostSemantics(() => ({
    role: "tabpanel",
    label: (own.ariaLabel as string | undefined) ?? String(own.value),
  }))
  const renderState: PrimitiveTabPanelRenderState = {
    get active() { return isActive() },
  }

  return (
    <Show when={Boolean(own.forceMount) || isActive()}>
      {renderPolymorphicHost(
        own.as as InteractiveHostComponent | undefined,
        Col,
        rest,
        semantics,
        () => own.children,
        renderState,
      )}
    </Show>
  )
}

export const PrimitiveTabs = Object.assign(PrimitiveTabsRoot, {
  List: PrimitiveTabsList,
  Tab: PrimitiveTab,
  Panel: PrimitiveTabPanel,
})
