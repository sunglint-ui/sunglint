/** @jsxImportSource @sunglint/ui */
import {
  Col, Overlay, Row, Show, Text,
  createContext, createFocusHandle, createGeometry, createOverlayAnchor, createSignal,
  interact, mergeProps, onCleanup, splitProps, useContext,
  type Child, type ClassList, type ClassValue, type FocusHandle, type KeyInputEvent,
  type OverlayAnchor, type OverlayDismissReason, type OverlayPlacement, type OverlayProps,
  type OverlaySide, type ViewTransitionProp,
} from "@sunglint/ui"
import { useFieldContext } from "../field"
import { usePressable } from "../interact-hooks"
import {
  bindHostSemantics,
  renderPolymorphicHost,
  type InteractiveHostComponent,
  type PolymorphicPrimitiveProps,
} from "./host"
import { attachControlRegistration, type ControlHandle } from "./label"

export interface SelectItemRegistration {
  readonly id: symbol
  readonly value: () => string
  readonly label: () => string
  readonly disabled: () => boolean
}

interface SelectSnapshotItem {
  readonly value: string
  readonly label: string
  readonly disabled: boolean
}

export interface SelectStaticOption {
  readonly value: string
  readonly label: string
  readonly disabled?: boolean
}

export interface UseSelectOptions<T extends string = string> {
  readonly value?: () => T | undefined
  readonly isValueControlled?: () => boolean
  readonly defaultValue?: T
  readonly onChange?: (value: T) => void
  readonly open?: () => boolean
  readonly isOpenControlled?: () => boolean
  readonly defaultOpen?: boolean
  readonly onOpenChange?: (open: boolean) => void
  readonly disabled?: () => boolean
  readonly invalid?: () => boolean
  readonly loop?: () => boolean
  readonly placeholder?: () => string
  readonly ariaLabel?: () => string | undefined
  /** Optional declarative option list used before popup items mount (enables frame-1 selectedLabel & closed typeahead). */
  readonly items?: () => readonly SelectStaticOption[]
  /** Invoked whenever keyboard/pointer navigation changes the active option value. */
  readonly onActiveChange?: (value: string | undefined) => void
}

export interface SelectController {
  readonly value: () => string | undefined
  readonly open: () => boolean
  readonly disabled: () => boolean
  readonly invalid: () => boolean
  readonly placeholder: () => string
  readonly accessibleLabel: () => string | undefined
  readonly selectedLabel: () => string | undefined
  readonly activeValue: () => string | undefined
  readonly setActiveValue: (val: string | undefined) => void
  readonly highlightId: string
  readonly hoverItem: (val: string, x: number, y: number) => void
  readonly recordPointer: (x: number, y: number) => void
  readonly triggerAnchor: OverlayAnchor
  readonly triggerGeo: ReturnType<typeof createGeometry>
  readonly triggerFocus: FocusHandle
  readonly openMenu: (preferred?: "current" | "first" | "last") => void
  readonly closeMenu: (restoreFocus?: boolean) => void
  readonly toggleMenu: () => void
  readonly choose: (val: string, label?: string, restoreFocus?: boolean) => void
  readonly registerItem: (reg: SelectItemRegistration) => () => void
  readonly rememberLabel: (val: string, label: string) => void
  readonly handleTriggerKeyDown: (event: KeyInputEvent) => void
  readonly handleContentKeyDown: (event: KeyInputEvent) => void
}

let nextSelectHighlightId = 0

/**
 * Headless select controller (`role="combobox"` + `role="option"`), owning controlled/uncontrolled value & open state,
 * keyboard navigation, 500 ms typeahead, overlay anchoring, and trigger focus restoration.
 */
export function useSelect<T extends string = string>(options: UseSelectOptions<T> = {}): SelectController {
  const triggerAnchor = createOverlayAnchor()
  const triggerGeo = createGeometry(triggerAnchor, { mode: "layout" })
  const triggerFocus = createFocusHandle()
  const highlightId = `sunglint-select-highlight-${++nextSelectHighlightId}`

  const [internalValue, setInternalValue] = createSignal<T | undefined>(options.defaultValue)
  const [internalOpen, setInternalOpen] = createSignal(Boolean(options.defaultOpen))
  const [activeValue, setActiveValueSignal] = createSignal<string | undefined>(undefined)
  const [labelCache, setLabelCache] = createSignal<ReadonlyMap<string, string>>(new Map())

  const setActiveValue = (next: string | undefined): void => {
    setActiveValueSignal(next)
    options.onActiveChange?.(next)
  }

  const items: SelectItemRegistration[] = []
  let lastSnapshot: SelectSnapshotItem[] = []
  let pendingHighlight: "current" | "first" | "last" | undefined
  let typeaheadBuffer = ""
  let lastTypeaheadAt = 0
  let lastPointerX = Number.NaN
  let lastPointerY = Number.NaN

  const recordPointer = (x: number, y: number): void => {
    lastPointerX = x
    lastPointerY = y
  }

  const hoverItem = (val: string, x: number, y: number): void => {
    if (x === lastPointerX && y === lastPointerY) return
    lastPointerX = x
    lastPointerY = y
    setActiveValue(val)
  }

  const isDisabled = () => Boolean(options.disabled?.())
  const isInvalid = () => Boolean(options.invalid?.())
  const shouldLoop = () => (options.loop ? options.loop() : true)
  const placeholder = () => options.placeholder?.() ?? ""

  const currentValue = (): string | undefined => {
    const controlled = options.isValueControlled?.() ?? false
    const v = controlled ? options.value?.() : internalValue()
    return v !== undefined ? String(v) : undefined
  }

  const isOpen = (): boolean => {
    const controlled = options.isOpenControlled?.() ?? false
    return controlled ? Boolean(options.open?.()) : internalOpen()
  }

  const setOpen = (next: boolean): void => {
    if (next && isDisabled()) return
    const controlled = options.isOpenControlled?.() ?? false
    if (!controlled) setInternalOpen(next)
    if (isOpen() !== next || controlled) {
      options.onOpenChange?.(next)
    }
    if (!next) {
      pendingHighlight = undefined
      setActiveValue(undefined)
    }
  }

  const rememberLabel = (val: string, label: string): void => {
    if (labelCache().get(val) === label) return
    setLabelCache(prev => {
      const next = new Map(prev)
      next.set(val, label)
      return next
    })
  }

  const selectedLabel = (): string | undefined => {
    const cur = currentValue()
    if (cur === undefined) return undefined
    for (const item of items) {
      if (item.value() === cur) return item.label()
    }
    const staticItems = options.items?.()
    if (staticItems) {
      for (const item of staticItems) {
        if (item.value === cur) return item.label
      }
    }
    return labelCache().get(cur)
  }

  const currentSnapshot = (): readonly SelectSnapshotItem[] => {
    if (items.length > 0) {
      lastSnapshot = items.map(it => ({
        value: it.value(),
        label: it.label(),
        disabled: it.disabled(),
      }))
      return lastSnapshot
    }
    const staticItems = options.items?.()
    if (staticItems && staticItems.length > 0) {
      return staticItems.map(it => ({
        value: it.value,
        label: it.label,
        disabled: Boolean(it.disabled),
      }))
    }
    return lastSnapshot
  }

  const enabledItems = (): readonly SelectSnapshotItem[] =>
    currentSnapshot().filter(it => !it.disabled)

  const openMenu = (preferred: "current" | "first" | "last" = "current"): void => {
    if (isDisabled()) return
    const enabled = enabledItems()
    if (enabled.length > 0) {
      if (preferred === "first") {
        setActiveValue(enabled[0].value)
      } else if (preferred === "last") {
        setActiveValue(enabled[enabled.length - 1].value)
      } else {
        const cur = currentValue()
        const match = cur !== undefined ? enabled.find(it => it.value === cur) : undefined
        setActiveValue((match ?? enabled[0]).value)
      }
      pendingHighlight = undefined
    } else {
      pendingHighlight = preferred
    }
    setOpen(true)
  }

  const closeMenu = (restoreFocus = false): void => {
    if (!isOpen()) return
    setOpen(false)
    if (restoreFocus) triggerFocus.focus()
  }

  const toggleMenu = (): void => {
    if (isDisabled()) return
    if (isOpen()) closeMenu(false)
    else openMenu("current")
  }

  const choose = (val: string, label?: string, restoreFocus = false): void => {
    if (isDisabled()) return
    if (label !== undefined) rememberLabel(val, label)
    const controlled = options.isValueControlled?.() ?? false
    if (!controlled) setInternalValue(val as T)
    options.onChange?.(val as T)
    closeMenu(restoreFocus)
  }

  const moveHighlight = (dir: 1 | -1 | "first" | "last"): void => {
    const enabled = enabledItems()
    if (enabled.length === 0) return
    pendingHighlight = undefined
    if (dir === "first") {
      setActiveValue(enabled[0].value)
      return
    }
    if (dir === "last") {
      setActiveValue(enabled[enabled.length - 1].value)
      return
    }
    const cur = activeValue()
    const idx = cur !== undefined ? enabled.findIndex(it => it.value === cur) : -1
    let nextIdx: number
    if (idx === -1) {
      nextIdx = dir > 0 ? 0 : enabled.length - 1
    } else {
      nextIdx = idx + dir
      if (nextIdx < 0 || nextIdx >= enabled.length) {
        if (!shouldLoop()) return
        nextIdx = ((nextIdx % enabled.length) + enabled.length) % enabled.length
      }
    }
    setActiveValue(enabled[nextIdx].value)
  }

  const handleTypeahead = (ch: string, selectImmediately: boolean): boolean => {
    const enabled = enabledItems()
    if (enabled.length === 0) return false
    const now = Date.now()
    typeaheadBuffer = now - lastTypeaheadAt > 500 ? ch.toLowerCase() : typeaheadBuffer + ch.toLowerCase()
    lastTypeaheadAt = now
    const cur = selectImmediately ? currentValue() : activeValue()
    const startIdx = cur !== undefined ? enabled.findIndex(it => it.value === cur) : -1
    const findMatch = (query: string): SelectSnapshotItem | undefined => {
      for (let offset = 1; offset <= enabled.length; offset++) {
        const candidate = enabled[(startIdx + offset + enabled.length) % enabled.length]
        if (candidate.label.toLowerCase().startsWith(query)) return candidate
      }
      return undefined
    }
    let match = findMatch(typeaheadBuffer)
    if (!match && typeaheadBuffer.length > 1) {
      typeaheadBuffer = ch.toLowerCase()
      match = findMatch(typeaheadBuffer)
    }
    if (!match) return false
    if (selectImmediately) {
      if (match.value !== currentValue()) {
        const controlled = options.isValueControlled?.() ?? false
        if (!controlled) setInternalValue(match.value as T)
        options.onChange?.(match.value as T)
      }
    } else {
      pendingHighlight = undefined
      setActiveValue(match.value)
    }
    return true
  }

  const handleTriggerKeyDown = (event: KeyInputEvent): void => {
    if (isDisabled() || isOpen()) return
    if (event.key === "Enter" || event.key === " " || event.key === "ArrowDown") {
      event.preventDefault()
      openMenu("first")
    } else if (event.key === "ArrowUp") {
      event.preventDefault()
      openMenu("last")
    } else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      if (handleTypeahead(event.key, true)) event.preventDefault()
    }
  }

  const handleContentKeyDown = (event: KeyInputEvent): void => {
    if (event.key === "ArrowDown") {
      event.preventDefault()
      moveHighlight(1)
    } else if (event.key === "ArrowUp") {
      event.preventDefault()
      moveHighlight(-1)
    } else if (event.key === "Home") {
      event.preventDefault()
      moveHighlight("first")
    } else if (event.key === "End") {
      event.preventDefault()
      moveHighlight("last")
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault()
      const cur = activeValue()
      const target = cur !== undefined ? enabledItems().find(it => it.value === cur) : undefined
      if (target) choose(target.value, target.label, true)
      else closeMenu(true)
    } else if (event.key === "Escape") {
      event.preventDefault()
      closeMenu(true)
    } else if (event.key === "Tab") {
      closeMenu(false)
    } else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      if (handleTypeahead(event.key, false)) event.preventDefault()
    }
  }

  const registerItem = (reg: SelectItemRegistration): (() => void) => {
    items.push(reg)
    const val = reg.value()
    const lbl = reg.label()
    rememberLabel(val, lbl)
    lastSnapshot = items.map(it => ({ value: it.value(), label: it.label(), disabled: it.disabled() }))

    if (isOpen() && pendingHighlight !== undefined && !reg.disabled()) {
      if (pendingHighlight === "first") {
        pendingHighlight = undefined
        setActiveValue(val)
      } else if (pendingHighlight === "last") {
        setActiveValue(val)
      } else if (pendingHighlight === "current") {
        if (val === currentValue()) {
          pendingHighlight = undefined
          setActiveValue(val)
        } else if (activeValue() === undefined) {
          setActiveValue(val)
        }
      }
    }

    return () => {
      const idx = items.indexOf(reg)
      if (idx >= 0) items.splice(idx, 1)
    }
  }

  return {
    value: currentValue,
    open: isOpen,
    disabled: isDisabled,
    invalid: isInvalid,
    placeholder,
    accessibleLabel: () => options.ariaLabel?.(),
    selectedLabel,
    activeValue,
    setActiveValue,
    highlightId,
    hoverItem,
    recordPointer,
    triggerAnchor,
    triggerGeo,
    triggerFocus,
    openMenu,
    closeMenu,
    toggleMenu,
    choose,
    registerItem,
    rememberLabel,
    handleTriggerKeyDown,
    handleContentKeyDown,
  }
}

const PrimitiveSelectContext = createContext<SelectController | undefined>(undefined)

export interface PrimitiveSelectOwnProps<T extends string = string> {
  /** Controlled selected value. */
  readonly value?: T
  /** Uncontrolled initial selected value. */
  readonly defaultValue?: T
  /** Invoked when an enabled option is chosen. */
  readonly onChange?: (value: T) => void
  /** Controlled popup visibility. */
  readonly open?: boolean
  /** Uncontrolled initial popup visibility (defaults to `false`). */
  readonly defaultOpen?: boolean
  /** Invoked whenever popup visibility changes. */
  readonly onOpenChange?: (open: boolean) => void
  /** Disable opening and selecting options. */
  readonly disabled?: boolean
  readonly invalid?: boolean
  /** Wrap keyboard highlight from last option back to first (defaults to `true`). */
  readonly loop?: boolean
  readonly placeholder?: string
  readonly ariaLabel?: string
  /** Optional container host (`as={Col | Row}`). Omit for a zero-node Context Provider. */
  readonly as?: InteractiveHostComponent
  readonly children?: Child
}

export type PrimitiveSelectProps<
  T extends string = string,
  As extends InteractiveHostComponent | undefined = undefined,
> = As extends InteractiveHostComponent
  ? PolymorphicPrimitiveProps<Omit<PrimitiveSelectOwnProps<T>, "as" | "children">, As>
  : PrimitiveSelectOwnProps<T>

/** Root provider for `<Primitive.Select>`. */
function PrimitiveSelectRoot<
  T extends string = string,
  As extends InteractiveHostComponent | undefined = undefined,
>(props: PrimitiveSelectProps<T, As>): Child {
  const field = useFieldContext()
  const [own, rest] = splitProps(props as Record<string, unknown>, [
    "as", "value", "defaultValue", "onChange", "open", "defaultOpen", "onOpenChange",
    "disabled", "invalid", "loop", "placeholder", "ariaLabel", "children",
  ])

  const ctrl = useSelect<T>({
    value: () => own.value as T | undefined,
    isValueControlled: () => "value" in (props as Record<string, unknown>),
    defaultValue: own.defaultValue as T | undefined,
    onChange: next => (own.onChange as ((v: T) => void) | undefined)?.(next),
    open: () => Boolean(own.open),
    isOpenControlled: () => "open" in (props as Record<string, unknown>),
    defaultOpen: own.defaultOpen as boolean | undefined,
    onOpenChange: next => (own.onOpenChange as ((v: boolean) => void) | undefined)?.(next),
    disabled: () => Boolean(own.disabled || field?.disabled()),
    invalid: () => Boolean(own.invalid || field?.invalid()),
    loop: () => own.loop !== false,
    placeholder: () => (own.placeholder as string | undefined) ?? "",
    ariaLabel: () => (own.ariaLabel as string | undefined) ?? field?.label(),
  })

  const asComp = own.as as InteractiveHostComponent | undefined
  if (!asComp) {
    return (
      <PrimitiveSelectContext.Provider value={ctrl}>
        {own.children as Child}
      </PrimitiveSelectContext.Provider>
    )
  }

  const Host = asComp as (p: Record<string, unknown>) => Child
  const hostProps = mergeProps(rest, { get children() { return own.children } })
  return (
    <PrimitiveSelectContext.Provider value={ctrl}>
      {Host(hostProps)}
    </PrimitiveSelectContext.Provider>
  )
}

export interface PrimitiveSelectTriggerRenderState {
  readonly open: boolean
  readonly value: string | undefined
  readonly selectedLabel: string | undefined
  readonly disabled: boolean
  readonly invalid: boolean
  readonly focused: boolean
  readonly focusVisible: boolean
}

export interface PrimitiveSelectTriggerOwnProps {
  readonly ariaLabel?: string
  readonly disabled?: boolean
  readonly controlRef?: ControlHandle
}

export type PrimitiveSelectTriggerProps<As extends InteractiveHostComponent = typeof Row> =
  PolymorphicPrimitiveProps<PrimitiveSelectTriggerOwnProps, As, PrimitiveSelectTriggerRenderState>

/** Combobox trigger (`role="combobox"`, `expanded`, `value`, `anchorRef`, `focusRef`). */
export function PrimitiveSelectTrigger<As extends InteractiveHostComponent = typeof Row>(
  props: PrimitiveSelectTriggerProps<As>,
): Child {
  const ctx = useContext(PrimitiveSelectContext)
  if (!ctx) throw new Error("<Primitive.Select.Trigger> must be rendered inside <Primitive.Select>.")
  const field = useFieldContext()

  const [own, rest] = splitProps(props as Record<string, unknown>, [
    "as", "ariaLabel", "disabled", "controlRef", "children",
  ])

  const isDisabled = () => Boolean(own.disabled || ctx.disabled())

  const { labelCtx, labelGuard } = attachControlRegistration(
    (own.controlRef as ControlHandle | undefined) ?? field?.controlHandle,
    {
      activate: () => { if (!isDisabled()) ctx.toggleMenu() },
      focus: () => ctx.triggerFocus.focus(),
    },
  )

  const press = usePressable({
    disabled: isDisabled,
    onPress: () => ctx.toggleMenu(),
    onKeyDown: (ev) => {
      if (ev.key === "Enter" || ev.key === " " || ev.key === "ArrowDown" || ev.key === "ArrowUp") {
        ctx.handleTriggerKeyDown(ev)
        return true
      }
      if (ev.key.length === 1 && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
        ctx.handleTriggerKeyDown(ev)
        return true
      }
      return undefined
    },
  })

  const semantics = bindHostSemantics(
    () => ({
      role: "combobox",
      label: (own.ariaLabel as string | undefined) ?? labelCtx?.label() ?? ctx.accessibleLabel() ?? ctx.placeholder() ?? "Select",
      expanded: ctx.open(),
      valuetext: ctx.selectedLabel() ?? ctx.value() ?? "",
      disabled: isDisabled(),
      onPress: () => ctx.toggleMenu(),
      onExpand: expanded => (expanded ? ctx.openMenu("current") : ctx.closeMenu(false)),
    }),
    () => (isDisabled() ? "default" : "pointer"),
  )

  const renderState: PrimitiveSelectTriggerRenderState = {
    get open() { return ctx.open() },
    get value() { return ctx.value() },
    get selectedLabel() { return ctx.selectedLabel() },
    get disabled() { return isDisabled() },
    get invalid() { return ctx.invalid() },
    get focused() { return press.focused() },
    get focusVisible() { return press.focusVisible() },
  }

  return renderPolymorphicHost(
    own.as as InteractiveHostComponent | undefined,
    Row,
    rest,
    [press, semantics, labelGuard],
    () => own.children,
    renderState,
    {
      anchorRef: ctx.triggerAnchor,
      focusRef: (rest.focusRef as FocusHandle | undefined) ?? ctx.triggerFocus,
    },
  )
}

export interface PrimitiveSelectValueRenderState {
  readonly value: string | undefined
  readonly label: string | undefined
  readonly placeholder: string
  readonly hasValue: boolean
  readonly disabled: boolean
}

export interface PrimitiveSelectValueProps {
  readonly placeholder?: string
  readonly displayValue?: string
  readonly class?: ClassValue
  readonly classList?: ClassList
  readonly children?: (state: PrimitiveSelectValueRenderState) => Child
}

/** Displays the selected option's label or placeholder (supports render-prop customization). */
export function PrimitiveSelectValue(props: PrimitiveSelectValueProps): Child {
  const ctx = useContext(PrimitiveSelectContext)
  if (!ctx) throw new Error("<Primitive.Select.Value> must be rendered inside <Primitive.Select>.")

  const hasValue = () => ctx.value() !== undefined
  const resolvedPlaceholder = () => props.placeholder ?? ctx.placeholder()
  const resolvedText = () =>
    props.displayValue ??
    ctx.selectedLabel() ??
    (ctx.value() !== undefined ? String(ctx.value()) : resolvedPlaceholder())

  if (typeof props.children === "function") {
    const state: PrimitiveSelectValueRenderState = {
      get value() { return ctx.value() },
      get label() { return props.displayValue ?? ctx.selectedLabel() },
      get placeholder() { return resolvedPlaceholder() },
      get hasValue() { return hasValue() },
      get disabled() { return ctx.disabled() },
    }
    return props.children(state)
  }

  return (
    <Text
      text={resolvedText()}
      accessibility={false}
      class={props.class}
    />
  )
}

export interface PrimitiveSelectContentOwnProps {
  readonly side?: OverlaySide
  readonly align?: "start" | "center" | "end"
  readonly gap?: number
  readonly width?: number
  readonly maxHeight?: number
  readonly clipToContent?: boolean
  readonly dismissOnOutsidePress?: boolean
  readonly dismissOnEscape?: boolean
  readonly placement?: OverlayPlacement | (() => OverlayPlacement)
  readonly transition?: ViewTransitionProp
  readonly onDismiss?: (reason: OverlayDismissReason) => void
  readonly overlayClass?: ClassValue
  readonly style?: OverlayProps["style"]
  readonly ariaLabel?: string
}

export type PrimitiveSelectContentProps<As extends InteractiveHostComponent = typeof Col> =
  PolymorphicPrimitiveProps<PrimitiveSelectContentOwnProps, As, { readonly open: boolean }>

/** Zero-style anchored `<Overlay>` popup hosting `<Primitive.Select.Item>` options. */
export function PrimitiveSelectContent<As extends InteractiveHostComponent = typeof Col>(
  props: PrimitiveSelectContentProps<As>,
): Child {
  const ctx = useContext(PrimitiveSelectContext)
  if (!ctx) throw new Error("<Primitive.Select.Content> must be rendered inside <Primitive.Select>.")

  const [own, rest] = splitProps(props as Record<string, unknown>, [
    "as", "side", "align", "gap", "width", "maxHeight", "clipToContent",
    "dismissOnOutsidePress", "dismissOnEscape", "placement", "transition",
    "onDismiss", "overlayClass", "style", "ariaLabel", "children",
  ])

  const semantics = bindHostSemantics(() => ({
    role: "listbox",
    label: (own.ariaLabel as string | undefined) ?? ctx.accessibleLabel() ?? "Options",
  }))

  const placement = (): OverlayPlacement | (() => OverlayPlacement) => {
    const custom = own.placement as OverlayPlacement | (() => OverlayPlacement) | undefined
    if (custom !== undefined) return custom
    return () => ({
      kind: "anchor",
      anchor: ctx.triggerAnchor,
      side: (own.side as OverlaySide | undefined) ?? "bottom",
      align: (own.align as "start" | "center" | "end" | undefined) ?? "start",
      gap: (own.gap as number | undefined) ?? 4,
    })
  }

  const popupWidth = () => {
    const explicit = own.width as number | undefined
    if (explicit !== undefined) return explicit
    const triggerW = ctx.triggerGeo()?.size.width
    return triggerW !== undefined && triggerW > 0 ? triggerW : undefined
  }

  const renderState = {
    get open() { return ctx.open() },
  }

  return (
    <Overlay
      open={ctx.open()}
      placement={placement()}
      width={popupWidth()}
      maxHeight={own.maxHeight as number | undefined}
      clipToContent={own.clipToContent as boolean | undefined}
      dismissOnBackdrop={own.dismissOnOutsidePress !== false}
      dismissOnEscape={own.dismissOnEscape !== false}
      dismissOnBlur
      class={own.overlayClass as ClassValue}
      style={own.style as OverlayProps["style"]}
      transition={own.transition as ViewTransitionProp | undefined}
      onDismiss={(reason) => {
        ctx.closeMenu(reason === "escape")
        ;(own.onDismiss as ((r: OverlayDismissReason) => void) | undefined)?.(reason)
      }}
      onKeyDown={(ev) => ctx.handleContentKeyDown(ev)}
    >
      <Show when={ctx.open()}>
        {renderPolymorphicHost(
          own.as as InteractiveHostComponent | undefined,
          Col,
          rest,
          semantics,
          () => own.children,
          renderState,
          { width: "100%" },
        )}
      </Show>
    </Overlay>
  )
}

export interface PrimitiveSelectItemRenderState {
  readonly selected: boolean
  readonly highlighted: boolean
  readonly disabled: boolean
}

export interface PrimitiveSelectItemOwnProps<T extends string = string> {
  readonly value: T
  /** Accessible & typeahead label (defaults to `String(value)`). */
  readonly label?: string
  readonly disabled?: boolean
}

export type PrimitiveSelectItemProps<
  T extends string = string,
  As extends InteractiveHostComponent = typeof Row,
> = PolymorphicPrimitiveProps<PrimitiveSelectItemOwnProps<T>, As, PrimitiveSelectItemRenderState>

/** Zero-style selectable option (`role="option"`, `selected`, `disabled`, `onPress`). */
export function PrimitiveSelectItem<
  T extends string = string,
  As extends InteractiveHostComponent = typeof Row,
>(props: PrimitiveSelectItemProps<T, As>): Child {
  const ctx = useContext(PrimitiveSelectContext)
  if (!ctx) throw new Error("<Primitive.Select.Item> must be rendered inside <Primitive.Select>.")

  const [own, rest] = splitProps(props as Record<string, unknown>, [
    "as", "value", "label", "disabled", "children",
  ])

  const itemValue = () => String(own.value)
  const itemLabel = () => (own.label as string | undefined) ?? itemValue()
  const isDisabled = () => Boolean(own.disabled || ctx.disabled())
  const isSelected = () => ctx.value() === itemValue()
  const isHighlighted = () => !isDisabled() && ctx.activeValue() === itemValue()

  const id = Symbol("PrimitiveSelectItem")
  const unregister = ctx.registerItem({
    id,
    value: itemValue,
    label: itemLabel,
    disabled: isDisabled,
  })
  onCleanup(unregister)

  const choose = (): void => {
    if (isDisabled()) return
    ctx.choose(itemValue(), itemLabel(), true)
  }

  const itemInteract = interact((target) => [
    target.on("pointerenter", (ev) => {
      if (!isDisabled()) ctx.hoverItem(itemValue(), ev.canvasPosition.x, ev.canvasPosition.y)
    }),
    target.on("click", (ev) => {
      if (isDisabled()) return
      ev.stopPropagation()
      ctx.recordPointer(ev.canvasPosition.x, ev.canvasPosition.y)
      choose()
    }),
  ])

  const semantics = bindHostSemantics(
    () => ({
      role: "option",
      label: itemLabel(),
      selected: isSelected(),
      disabled: isDisabled(),
      onPress: choose,
    }),
    () => (isDisabled() ? "default" : "pointer"),
  )

  const renderState: PrimitiveSelectItemRenderState = {
    get selected() { return isSelected() },
    get highlighted() { return isHighlighted() },
    get disabled() { return isDisabled() },
  }

  return renderPolymorphicHost(
    own.as as InteractiveHostComponent | undefined,
    Row,
    rest,
    [itemInteract, semantics],
    () => own.children,
    renderState,
  )
}

export interface PrimitiveSelectGroupOwnProps {
  readonly as?: InteractiveHostComponent
  readonly children?: Child
}

export type PrimitiveSelectGroupProps<As extends InteractiveHostComponent | undefined = undefined> =
  As extends InteractiveHostComponent
    ? PolymorphicPrimitiveProps<Record<never, never>, As>
    : PrimitiveSelectGroupOwnProps

/** Optional grouping container inside `<Primitive.Select.Content>`. */
export function PrimitiveSelectGroup<As extends InteractiveHostComponent | undefined = undefined>(
  props: PrimitiveSelectGroupProps<As>,
): Child {
  const [own, rest] = splitProps(props as Record<string, unknown>, ["as", "children"])
  const asComp = own.as as InteractiveHostComponent | undefined
  if (!asComp) return own.children as Child
  const Host = asComp as (p: Record<string, unknown>) => Child
  return Host(mergeProps(rest, { get children() { return own.children } }))
}

export const PrimitiveSelect = Object.assign(PrimitiveSelectRoot, {
  Trigger: PrimitiveSelectTrigger,
  Value: PrimitiveSelectValue,
  Content: PrimitiveSelectContent,
  Item: PrimitiveSelectItem,
  Group: PrimitiveSelectGroup,
})
