/** @jsxImportSource @sunglint/ui */
import {
  Col, Collapse, Row, Show,
  createContext, createFocusHandle, createRovingFocus, createSignal, mergeProps, onCleanup, splitProps, untracked, useContext,
  type Child, type FocusHandle, type RovingFocusController,
} from "@sunglint/ui"
import { usePressable } from "../interact-hooks"
import {
  bindHostSemantics,
  renderPolymorphicHost,
  type ContainerHostComponent,
  type InteractiveHostComponent,
  type PolymorphicPrimitiveProps,
} from "./host"

/* -------------------------------------------------------------------------- */
/*  Primitive.Disclosure                                                      */
/* -------------------------------------------------------------------------- */

interface DisclosureContextValue {
  readonly open: () => boolean
  readonly disabled: () => boolean
  readonly toggle: () => void
  readonly setOpen: (next: boolean) => void
}

const DisclosureContext = createContext<DisclosureContextValue | undefined>(undefined)

export interface PrimitiveDisclosureOwnProps {
  /** Controlled expanded state. */
  readonly open?: boolean
  /** Uncontrolled initial expanded state (defaults to `false`). */
  readonly defaultOpen?: boolean
  /** Invoked whenever expanded state changes. */
  readonly onOpenChange?: (open: boolean) => void
  readonly disabled?: boolean
  /** Optional container host (`as={Col | Row}`). Omit for a zero-node Context Provider. */
  readonly as?: InteractiveHostComponent
  readonly children?: Child
}

export type PrimitiveDisclosureProps<As extends InteractiveHostComponent | undefined = undefined> =
  As extends InteractiveHostComponent
    ? PolymorphicPrimitiveProps<Omit<PrimitiveDisclosureOwnProps, "as" | "children">, As>
    : PrimitiveDisclosureOwnProps

function PrimitiveDisclosureRoot<As extends InteractiveHostComponent | undefined = undefined>(
  props: PrimitiveDisclosureProps<As>,
): Child {
  const [own, rest] = splitProps(props as Record<string, unknown>, [
    "as", "open", "defaultOpen", "onOpenChange", "disabled", "children",
  ])

  const [internalOpen, setInternalOpen] = createSignal(Boolean(own.defaultOpen))
  const isControlled = () => "open" in (props as Record<string, unknown>)
  const isOpen = () => (isControlled() ? Boolean(own.open) : internalOpen())
  const isDisabled = () => Boolean(own.disabled)

  const setOpen = (next: boolean): void => {
    if (isDisabled()) return
    if (!isControlled()) setInternalOpen(next)
    if (isOpen() !== next || isControlled()) {
      ;(own.onOpenChange as ((v: boolean) => void) | undefined)?.(next)
    }
  }

  const toggle = (): void => {
    if (isDisabled()) return
    setOpen(!isOpen())
  }

  const ctx: DisclosureContextValue = {
    open: isOpen,
    disabled: isDisabled,
    toggle,
    setOpen,
  }

  const asComp = own.as as InteractiveHostComponent | undefined
  if (!asComp) {
    return (
      <DisclosureContext.Provider value={ctx}>
        {own.children as Child}
      </DisclosureContext.Provider>
    )
  }

  const Host = asComp as (p: Record<string, unknown>) => Child
  return (
    <DisclosureContext.Provider value={ctx}>
      {Host(mergeProps(rest, { get children() { return own.children } }))}
    </DisclosureContext.Provider>
  )
}

export interface PrimitiveDisclosureTriggerRenderState {
  readonly open: boolean
  readonly disabled: boolean
  readonly focused: boolean
  readonly focusVisible: boolean
}

export interface PrimitiveDisclosureTriggerOwnProps {
  readonly ariaLabel?: string
  readonly disabled?: boolean
}

export type PrimitiveDisclosureTriggerProps<As extends InteractiveHostComponent = typeof Row> =
  PolymorphicPrimitiveProps<PrimitiveDisclosureTriggerOwnProps, As, PrimitiveDisclosureTriggerRenderState>

/** Disclosure toggle button (`role="button"`, `expanded`, automatically handles `expand`/`collapse`). */
export function PrimitiveDisclosureTrigger<As extends InteractiveHostComponent = typeof Row>(
  props: PrimitiveDisclosureTriggerProps<As>,
): Child {
  const ctx = useContext(DisclosureContext)
  if (!ctx) throw new Error("<Primitive.Disclosure.Trigger> must be rendered inside <Primitive.Disclosure>.")

  const [own, rest] = splitProps(props as Record<string, unknown>, [
    "as", "ariaLabel", "disabled", "children",
  ])

  const focusHandle = (rest.focusRef as FocusHandle | undefined) ?? createFocusHandle()
  const isDisabled = () => Boolean(own.disabled || ctx.disabled())
  const toggle = (): void => {
    if (isDisabled()) return
    ctx.toggle()
  }

  const press = usePressable({
    disabled: isDisabled,
    onPress: toggle,
  })

  const semantics = bindHostSemantics(
    () => ({
      role: "button",
      label: (own.ariaLabel as string | undefined) ?? "Toggle section",
      expanded: ctx.open(),
      disabled: isDisabled(),
      onPress: toggle,
      onExpand: (want: boolean) => { if (!isDisabled()) ctx.setOpen(want) },
    }),
    () => (isDisabled() ? "default" : "pointer"),
  )

  const renderState: PrimitiveDisclosureTriggerRenderState = {
    get open() { return ctx.open() },
    get disabled() { return isDisabled() },
    get focused() { return press.focused() },
    get focusVisible() { return press.focusVisible() },
  }

  return renderPolymorphicHost(
    own.as as InteractiveHostComponent | undefined,
    Row,
    rest,
    [press, semantics],
    () => own.children,
    renderState,
    { focusRef: focusHandle },
  )
}

export interface PrimitiveDisclosureContentOwnProps {
  readonly forceMount?: boolean
  /** Optional override when `as={Collapse}` (defaults to the disclosure's `open` state). */
  readonly expanded?: boolean
}

export type PrimitiveDisclosureContentProps<As extends ContainerHostComponent = typeof Col> =
  PolymorphicPrimitiveProps<PrimitiveDisclosureContentOwnProps, As, { readonly open: boolean }>

/** Collapsible body region of `<Primitive.Disclosure>`. Supports `as={Collapse}` for animated height reveal. */
export function PrimitiveDisclosureContent<As extends ContainerHostComponent = typeof Col>(
  props: PrimitiveDisclosureContentProps<As>,
): Child {
  const ctx = useContext(DisclosureContext)
  if (!ctx) throw new Error("<Primitive.Disclosure.Content> must be rendered inside <Primitive.Disclosure>.")

  const [own, rest] = splitProps(props as Record<string, unknown>, [
    "as", "forceMount", "expanded", "children",
  ])

  const renderState = {
    get open() { return ctx.open() },
  }

  if (own.as === Collapse) {
    return renderPolymorphicHost(
      Collapse,
      Col,
      rest,
      undefined,
      () => own.children,
      renderState,
      { get expanded() { return own.expanded !== undefined ? Boolean(own.expanded) : ctx.open() } },
    )
  }

  return (
    <Show when={Boolean(own.forceMount) || ctx.open()}>
      {renderPolymorphicHost(
        own.as as ContainerHostComponent | undefined,
        Col,
        rest,
        undefined,
        () => own.children,
        renderState,
      )}
    </Show>
  )
}

export const PrimitiveDisclosure = Object.assign(PrimitiveDisclosureRoot, {
  Trigger: PrimitiveDisclosureTrigger,
  Content: PrimitiveDisclosureContent,
})

/* -------------------------------------------------------------------------- */
/*  Primitive.Accordion & useAccordion                                        */
/* -------------------------------------------------------------------------- */

export type PrimitiveAccordionType = "single" | "multiple"

export interface UseAccordionOptions {
  readonly type?: () => PrimitiveAccordionType
  readonly value?: () => string | readonly string[] | undefined
  readonly isValueControlled?: () => boolean
  readonly defaultValue?: string | readonly string[]
  readonly onChange?: (value: string | string[] | undefined) => void
  readonly collapsible?: () => boolean
  readonly disabled?: () => boolean
  readonly loop?: () => boolean
}

export interface AccordionController {
  readonly openValues: () => readonly string[]
  readonly isOpen: (itemValue: string) => boolean
  readonly disabled: () => boolean
  readonly roving: RovingFocusController
  readonly toggle: (itemValue: string) => void
  readonly setItemOpen: (itemValue: string, wantOpen: boolean) => void
  readonly registerItem: (itemValue: () => string) => () => void
  readonly indexOf: (itemValue: string) => number
  readonly isFirst: (itemValue: string) => boolean
}

function normalizeAccordionValues(raw: string | readonly string[] | undefined): readonly string[] {
  if (raw === undefined) return []
  if (Array.isArray(raw)) return raw
  return [raw as string]
}

/**
 * Headless accordion controller supporting `"single"` (with `collapsible`) and `"multiple"` expansion,
 * plus vertical roving focus across accordion triggers.
 */
export function useAccordion(options: UseAccordionOptions = {}): AccordionController {
  const [internalValues, setInternalValues] = createSignal<readonly string[]>(
    normalizeAccordionValues(options.defaultValue),
  )

  const mode = (): PrimitiveAccordionType => options.type?.() ?? "single"
  const isDisabled = () => Boolean(options.disabled?.())
  const isCollapsible = () => (options.collapsible ? options.collapsible() : true)

  const openValues = (): readonly string[] => {
    const controlled = options.isValueControlled?.() ?? false
    return controlled ? normalizeAccordionValues(options.value?.()) : internalValues()
  }

  const isOpen = (itemValue: string): boolean => openValues().includes(itemValue)

  const toggle = (itemValue: string): void => {
    if (isDisabled()) return
    const current = openValues()
    const currentlyOpen = current.includes(itemValue)
    let nextList: string[]
    if (mode() === "multiple") {
      nextList = currentlyOpen ? current.filter(v => v !== itemValue) : [...current, itemValue]
    } else {
      if (currentlyOpen) {
        if (!isCollapsible()) return
        nextList = []
      } else {
        nextList = [itemValue]
      }
    }
    const controlled = options.isValueControlled?.() ?? false
    if (!controlled) setInternalValues(nextList)
    if (mode() === "multiple") {
      options.onChange?.(nextList)
    } else {
      options.onChange?.(nextList[0])
    }
  }

  const itemEntries: Array<() => string> = []
  const [itemOrderVersion, setItemOrderVersion] = createSignal(0)

  const registerItem = (getValue: () => string): (() => void) => {
    itemEntries.push(getValue)
    setItemOrderVersion(v => v + 1)
    return () => {
      const idx = itemEntries.indexOf(getValue)
      if (idx >= 0) itemEntries.splice(idx, 1)
      setItemOrderVersion(v => v + 1)
    }
  }

  const indexOf = (itemValue: string): number => {
    itemOrderVersion()
    for (let i = 0; i < itemEntries.length; i++) {
      if (itemEntries[i]() === itemValue) return i
    }
    return -1
  }

  const isFirst = (itemValue: string): boolean => indexOf(itemValue) === 0

  const setItemOpen = (itemValue: string, wantOpen: boolean): void => {
    if (isDisabled()) return
    const currentlyOpen = isOpen(itemValue)
    if (currentlyOpen === wantOpen) return
    toggle(itemValue)
  }

  const roving = createRovingFocus({
    orientation: "vertical",
    loop: options.loop ? untracked(options.loop) : true,
  })

  return {
    openValues,
    isOpen,
    disabled: isDisabled,
    roving,
    toggle,
    setItemOpen,
    registerItem,
    indexOf,
    isFirst,
  }
}

const AccordionContext = createContext<AccordionController | undefined>(undefined)

interface AccordionItemContextValue {
  readonly value: () => string
  readonly open: () => boolean
  readonly disabled: () => boolean
  readonly isFirst: () => boolean
  readonly toggle: () => void
  readonly setOpen: (wantOpen: boolean) => void
}

const AccordionItemContext = createContext<AccordionItemContextValue | undefined>(undefined)

export interface PrimitiveAccordionOwnProps {
  /** Optional external controller created via `useAccordion()`. */
  readonly controller?: AccordionController
  /** `"single"` (default) or `"multiple"` expanded items at once. */
  readonly type?: PrimitiveAccordionType
  /** Controlled value (`string | undefined` in single mode, `readonly string[]` in multiple mode). */
  readonly value?: string | readonly string[]
  /** Uncontrolled initial value. */
  readonly defaultValue?: string | readonly string[]
  /** Invoked when expanded value(s) change. */
  readonly onChange?: (value: any) => void
  /** Allow collapsing the active item in `"single"` mode (defaults to `true`). */
  readonly collapsible?: boolean
  readonly disabled?: boolean
  /** Wrap vertical roving focus across triggers (defaults to `true`). */
  readonly loop?: boolean
  /** Optional container host (`as={Col | Row}`). Omit for a zero-node Context Provider. */
  readonly as?: InteractiveHostComponent
  readonly children?: Child
}

export type PrimitiveAccordionProps<As extends InteractiveHostComponent | undefined = undefined> =
  As extends InteractiveHostComponent
    ? PolymorphicPrimitiveProps<Omit<PrimitiveAccordionOwnProps, "as" | "children">, As>
    : PrimitiveAccordionOwnProps

function PrimitiveAccordionRoot<As extends InteractiveHostComponent | undefined = undefined>(
  props: PrimitiveAccordionProps<As>,
): Child {
  const [own, rest] = splitProps(props as Record<string, unknown>, [
    "as", "controller", "type", "value", "defaultValue", "onChange", "collapsible", "disabled", "loop", "children",
  ])

  const ctrl = (own.controller as AccordionController | undefined) ?? useAccordion({
    type: () => (own.type as PrimitiveAccordionType | undefined) ?? "single",
    value: () => own.value as string | readonly string[] | undefined,
    isValueControlled: () => "value" in (props as Record<string, unknown>),
    defaultValue: own.defaultValue as string | readonly string[] | undefined,
    onChange: next => (own.onChange as ((v: any) => void) | undefined)?.(next),
    collapsible: () => own.collapsible !== false,
    disabled: () => Boolean(own.disabled),
    loop: () => own.loop !== false,
  })

  const asComp = own.as as InteractiveHostComponent | undefined
  if (!asComp) {
    return (
      <AccordionContext.Provider value={ctrl}>
        {own.children as Child}
      </AccordionContext.Provider>
    )
  }

  const Host = asComp as (p: Record<string, unknown>) => Child
  return (
    <AccordionContext.Provider value={ctrl}>
      {Host(mergeProps(rest, { get children() { return own.children } }))}
    </AccordionContext.Provider>
  )
}

export interface PrimitiveAccordionItemRenderState {
  readonly open: boolean
  readonly disabled: boolean
  readonly isFirst: boolean
}

export interface PrimitiveAccordionItemOwnProps {
  readonly value: string
  readonly disabled?: boolean
  readonly as?: InteractiveHostComponent
  readonly children?: Child | ((state: PrimitiveAccordionItemRenderState) => Child)
}

export type PrimitiveAccordionItemProps<As extends InteractiveHostComponent | undefined = undefined> =
  As extends InteractiveHostComponent
    ? PolymorphicPrimitiveProps<Omit<PrimitiveAccordionItemOwnProps, "as" | "children">, As, PrimitiveAccordionItemRenderState>
    : PrimitiveAccordionItemOwnProps

/** Section item inside `<Primitive.Accordion>`. */
export function PrimitiveAccordionItem<As extends InteractiveHostComponent | undefined = undefined>(
  props: PrimitiveAccordionItemProps<As>,
): Child {
  const acc = useContext(AccordionContext)
  if (!acc) throw new Error("<Primitive.Accordion.Item> must be rendered inside <Primitive.Accordion>.")

  const [own, rest] = splitProps(props as Record<string, unknown>, [
    "as", "value", "disabled", "children",
  ])

  const itemValue = () => String(own.value)
  onCleanup(acc.registerItem(itemValue))

  const isDisabled = () => Boolean(own.disabled || acc.disabled())
  const isOpen = () => acc.isOpen(itemValue())
  const isFirst = () => acc.isFirst(itemValue())

  const itemCtx: AccordionItemContextValue = {
    value: itemValue,
    open: isOpen,
    disabled: isDisabled,
    isFirst,
    toggle: () => {
      if (!isDisabled()) acc.toggle(itemValue())
    },
    setOpen: (wantOpen: boolean) => {
      if (!isDisabled()) acc.setItemOpen(itemValue(), wantOpen)
    },
  }

  const renderState: PrimitiveAccordionItemRenderState = {
    get open() { return isOpen() },
    get disabled() { return isDisabled() },
    get isFirst() { return isFirst() },
  }

  const resolveChildren = (): Child => {
    const raw = own.children
    return typeof raw === "function" ? (raw as (s: PrimitiveAccordionItemRenderState) => Child)(renderState) : (raw as Child)
  }

  const asComp = own.as as InteractiveHostComponent | undefined
  if (!asComp) {
    return (
      <AccordionItemContext.Provider value={itemCtx}>
        {resolveChildren()}
      </AccordionItemContext.Provider>
    )
  }

  const Host = asComp as (p: Record<string, unknown>) => Child
  return (
    <AccordionItemContext.Provider value={itemCtx}>
      {Host(mergeProps(rest, { get children() { return resolveChildren() } }))}
    </AccordionItemContext.Provider>
  )
}

export interface PrimitiveAccordionTriggerRenderState {
  readonly open: boolean
  readonly disabled: boolean
  readonly focused: boolean
  readonly focusVisible: boolean
}

export interface PrimitiveAccordionTriggerOwnProps {
  readonly ariaLabel?: string
  readonly disabled?: boolean
}

export type PrimitiveAccordionTriggerProps<As extends InteractiveHostComponent = typeof Row> =
  PolymorphicPrimitiveProps<PrimitiveAccordionTriggerOwnProps, As, PrimitiveAccordionTriggerRenderState>

/** Accordion trigger (`role="button"`, `expanded`, vertical roving focus, `expand`/`collapse` actions). */
export function PrimitiveAccordionTrigger<As extends InteractiveHostComponent = typeof Row>(
  props: PrimitiveAccordionTriggerProps<As>,
): Child {
  const acc = useContext(AccordionContext)
  const item = useContext(AccordionItemContext)
  if (!acc || !item) {
    throw new Error("<Primitive.Accordion.Trigger> must be rendered inside <Primitive.Accordion.Item>.")
  }

  const [own, rest] = splitProps(props as Record<string, unknown>, [
    "as", "ariaLabel", "disabled", "children",
  ])

  const isDisabled = () => Boolean(own.disabled || item.disabled())
  const toggle = (): void => {
    if (!isDisabled()) item.toggle()
  }

  const rovingItem = acc.roving.item({
    id: untracked(item.value),
    disabled: isDisabled,
  })

  const press = usePressable({
    disabled: isDisabled,
    onPress: toggle,
  })

  const semantics = bindHostSemantics(
    () => ({
      role: "button",
      label: (own.ariaLabel as string | undefined) ?? item.value(),
      expanded: item.open(),
      disabled: isDisabled(),
      onPress: toggle,
      onExpand: (want: boolean) => { if (!isDisabled()) item.setOpen(want) },
    }),
    () => (isDisabled() ? "default" : "pointer"),
  )

  const renderState: PrimitiveAccordionTriggerRenderState = {
    get open() { return item.open() },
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

export interface PrimitiveAccordionContentOwnProps {
  readonly forceMount?: boolean
  /** Optional override when `as={Collapse}` (defaults to the item's `open` state). */
  readonly expanded?: boolean
}

export type PrimitiveAccordionContentProps<As extends ContainerHostComponent = typeof Col> =
  PolymorphicPrimitiveProps<PrimitiveAccordionContentOwnProps, As, { readonly open: boolean }>

/** Collapsible body panel of `<Primitive.Accordion.Item>`. Supports `as={Collapse}` for animated reveal. */
export function PrimitiveAccordionContent<As extends ContainerHostComponent = typeof Col>(
  props: PrimitiveAccordionContentProps<As>,
): Child {
  const item = useContext(AccordionItemContext)
  if (!item) {
    throw new Error("<Primitive.Accordion.Content> must be rendered inside <Primitive.Accordion.Item>.")
  }

  const [own, rest] = splitProps(props as Record<string, unknown>, [
    "as", "forceMount", "expanded", "children",
  ])

  const renderState = {
    get open() { return item.open() },
  }

  if (own.as === Collapse) {
    return renderPolymorphicHost(
      Collapse,
      Col,
      rest,
      undefined,
      () => own.children,
      renderState,
      { get expanded() { return own.expanded !== undefined ? Boolean(own.expanded) : item.open() } },
    )
  }

  return (
    <Show when={Boolean(own.forceMount) || item.open()}>
      {renderPolymorphicHost(
        own.as as ContainerHostComponent | undefined,
        Col,
        rest,
        undefined,
        () => own.children,
        renderState,
      )}
    </Show>
  )
}

export const PrimitiveAccordion = Object.assign(PrimitiveAccordionRoot, {
  Item: PrimitiveAccordionItem,
  Trigger: PrimitiveAccordionTrigger,
  Content: PrimitiveAccordionContent,
})
