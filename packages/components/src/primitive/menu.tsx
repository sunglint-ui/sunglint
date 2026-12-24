/** @jsxImportSource @sunglint/ui */
import {
  Col, Overlay, Row, Show,
  createContext, createFocusHandle, createOverlayAnchor, createSignal,
  interact, mergeProps, onCleanup, splitProps, useContext,
  type Child, type ClassValue, type FocusHandle, type KeyInputEvent,
  type OverlayAnchor, type OverlayDismissReason, type OverlayPlacement, type OverlayProps,
  type OverlaySide, type Point, type ViewTransitionProp,
} from "@sunglint/ui"
import { createGraceTimer, usePressable } from "../interact-hooks"
import {
  bindHostSemantics,
  renderPolymorphicHost,
  type InteractiveHostComponent,
  type PolymorphicPrimitiveProps,
} from "./host"

export interface MenuItemRegistration {
  readonly id: symbol
  readonly disabled: () => boolean
  readonly activate: () => void
}

export interface UseMenuOptions {
  readonly open?: () => boolean
  readonly isOpenControlled?: () => boolean
  readonly defaultOpen?: boolean
  readonly onOpenChange?: (open: boolean) => void
  readonly loop?: () => boolean
}

export interface MenuController {
  readonly open: () => boolean
  readonly anchor: OverlayAnchor
  readonly anchorPoint: () => Readonly<Point> | undefined
  readonly triggerFocus: FocusHandle
  readonly highlightId: string
  readonly activeId: () => symbol | undefined
  readonly setActiveId: (id: symbol | undefined) => void
  readonly enterItem: (id: symbol) => void
  readonly leaveItem: (id: symbol) => void
  readonly hoverItem: (id: symbol, x: number, y: number) => void
  readonly recordPointer: (x: number, y: number) => void
  readonly openMenu: (preferred?: "first" | "last", point?: Readonly<Point>) => void
  readonly closeMenu: (restoreFocus?: boolean) => void
  readonly toggleMenu: () => void
  readonly registerItem: (reg: MenuItemRegistration) => () => void
  readonly handleTriggerKeyDown: (event: KeyInputEvent) => void
  readonly handleContentKeyDown: (event: KeyInputEvent) => void
}

let menuHighlightSeq = 0

/**
 * Headless menu controller (`role="menuitem"`, optional `checked`, dropdown anchor or pointer-point context menu).
 */
export function useMenu(options: UseMenuOptions = {}): MenuController {
  const anchor = createOverlayAnchor()
  const triggerFocus = createFocusHandle()
  const highlightId = `sunglint-menu-hl-${++menuHighlightSeq}`

  const [internalOpen, setInternalOpen] = createSignal(Boolean(options.defaultOpen))
  const [activeId, setActiveId] = createSignal<symbol | undefined>(undefined)
  const [anchorPoint, setAnchorPoint] = createSignal<Readonly<Point> | undefined>(undefined)

  const coyote = createGraceTimer({
    delayMs: 135,
    onExpire: () => setActiveId(undefined),
  })

  const items: MenuItemRegistration[] = []
  let pendingHighlight: "first" | "last" | undefined
  let lastPointerX = Number.NaN
  let lastPointerY = Number.NaN

  const shouldLoop = () => (options.loop ? options.loop() : true)
  const isOpen = () => {
    const controlled = options.isOpenControlled?.() ?? false
    return controlled ? Boolean(options.open?.()) : internalOpen()
  }

  const setOpen = (next: boolean): void => {
    const controlled = options.isOpenControlled?.() ?? false
    const prev = isOpen()
    if (!next) {
      coyote.cancel()
      pendingHighlight = undefined
      setActiveId(undefined)
    }
    if (!controlled) setInternalOpen(next)
    if (prev !== next) {
      options.onOpenChange?.(next)
    }
  }

  const enabledItems = () => items.filter(it => !it.disabled())

  const openMenu = (preferred?: "first" | "last", point?: Readonly<Point>): void => {
    setAnchorPoint(point)
    const enabled = enabledItems()
    if (preferred && enabled.length > 0) {
      setActiveId(preferred === "last" ? enabled[enabled.length - 1].id : enabled[0].id)
      pendingHighlight = undefined
    } else {
      pendingHighlight = preferred
      setActiveId(undefined)
    }
    setOpen(true)
  }

  const closeMenu = (restoreFocus = false): void => {
    if (!isOpen()) return
    setOpen(false)
    if (restoreFocus) triggerFocus.focus()
  }

  const toggleMenu = (): void => {
    if (isOpen()) closeMenu(false)
    else openMenu(undefined, undefined)
  }

  const moveHighlight = (dir: 1 | -1 | "first" | "last"): void => {
    const enabled = enabledItems()
    if (enabled.length === 0) return
    pendingHighlight = undefined
    if (dir === "first") {
      setActiveId(enabled[0].id)
      return
    }
    if (dir === "last") {
      setActiveId(enabled[enabled.length - 1].id)
      return
    }
    const cur = activeId()
    const idx = cur !== undefined ? enabled.findIndex(it => it.id === cur) : -1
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
    setActiveId(enabled[nextIdx].id)
  }

  const handleTriggerKeyDown = (event: KeyInputEvent): void => {
    if (isOpen()) return
    if (event.key === "Enter" || event.key === " " || event.key === "ArrowDown") {
      event.preventDefault()
      openMenu("first")
    } else if (event.key === "ArrowUp") {
      event.preventDefault()
      openMenu("last")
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
      const cur = activeId()
      const target = cur !== undefined ? enabledItems().find(it => it.id === cur) : undefined
      if (target) target.activate()
      else closeMenu(true)
    } else if (event.key === "Escape") {
      event.preventDefault()
      closeMenu(true)
    } else if (event.key === "Tab") {
      closeMenu(false)
    }
  }

  const registerItem = (reg: MenuItemRegistration): (() => void) => {
    items.push(reg)
    if (isOpen() && pendingHighlight !== undefined && !reg.disabled()) {
      if (pendingHighlight === "first") {
        pendingHighlight = undefined
        setActiveId(reg.id)
      } else if (pendingHighlight === "last") {
        setActiveId(reg.id)
      }
    }
    return () => {
      const idx = items.indexOf(reg)
      if (idx >= 0) items.splice(idx, 1)
    }
  }

  const recordPointer = (x: number, y: number): void => {
    lastPointerX = x
    lastPointerY = y
  }

  const enterItem = (id: symbol): void => {
    coyote.cancel()
    setActiveId(id)
  }

  const leaveItem = (id: symbol): void => {
    if (activeId() === id) coyote.leave()
  }

  const hoverItem = (id: symbol, x: number, y: number): void => {
    if (x === lastPointerX && y === lastPointerY) return
    lastPointerX = x
    lastPointerY = y
    enterItem(id)
  }

  return {
    open: isOpen,
    anchor,
    anchorPoint,
    triggerFocus,
    highlightId,
    activeId,
    setActiveId,
    enterItem,
    leaveItem,
    hoverItem,
    recordPointer,
    openMenu,
    closeMenu,
    toggleMenu,
    registerItem,
    handleTriggerKeyDown,
    handleContentKeyDown,
  }
}

const PrimitiveMenuContext = createContext<MenuController | undefined>(undefined)

export interface PrimitiveMenuOwnProps {
  /** Controlled open state. */
  readonly open?: boolean
  /** Uncontrolled initial open state (defaults to `false`). */
  readonly defaultOpen?: boolean
  /** Invoked whenever open state changes. */
  readonly onOpenChange?: (open: boolean) => void
  /** Wrap keyboard highlight from last item back to first (defaults to `true`). */
  readonly loop?: boolean
  /** Optional container host (`as={Col | Row}`). Omit for a zero-node Context Provider. */
  readonly as?: InteractiveHostComponent
  readonly children?: Child
}

export type PrimitiveMenuProps<As extends InteractiveHostComponent | undefined = undefined> =
  As extends InteractiveHostComponent
    ? PolymorphicPrimitiveProps<Omit<PrimitiveMenuOwnProps, "as" | "children">, As>
    : PrimitiveMenuOwnProps

function PrimitiveMenuRoot<As extends InteractiveHostComponent | undefined = undefined>(
  props: PrimitiveMenuProps<As>,
): Child {
  const [own, rest] = splitProps(props as Record<string, unknown>, [
    "as", "open", "defaultOpen", "onOpenChange", "loop", "children",
  ])

  const ctrl = useMenu({
    open: () => Boolean(own.open),
    isOpenControlled: () => "open" in (props as Record<string, unknown>),
    defaultOpen: own.defaultOpen as boolean | undefined,
    onOpenChange: next => (own.onOpenChange as ((v: boolean) => void) | undefined)?.(next),
    loop: () => own.loop !== false,
  })

  const asComp = own.as as InteractiveHostComponent | undefined
  if (!asComp) {
    return (
      <PrimitiveMenuContext.Provider value={ctrl}>
        {own.children as Child}
      </PrimitiveMenuContext.Provider>
    )
  }

  const Host = asComp as (p: Record<string, unknown>) => Child
  return (
    <PrimitiveMenuContext.Provider value={ctrl}>
      {Host(mergeProps(rest, { get children() { return own.children } }))}
    </PrimitiveMenuContext.Provider>
  )
}

export type PrimitiveMenuTriggerMode = "click" | "contextmenu"

export interface PrimitiveMenuTriggerRenderState {
  readonly open: boolean
  readonly disabled: boolean
  readonly focused: boolean
  readonly focusVisible: boolean
}

export interface PrimitiveMenuTriggerOwnProps {
  /** `"click"` (default, dropdown trigger with `role="button"` + `expanded`) or `"contextmenu"` (right-click area). */
  readonly triggerMode?: PrimitiveMenuTriggerMode
  readonly ariaLabel?: string
  readonly disabled?: boolean
}

export type PrimitiveMenuTriggerProps<As extends InteractiveHostComponent = typeof Row> =
  PolymorphicPrimitiveProps<PrimitiveMenuTriggerOwnProps, As, PrimitiveMenuTriggerRenderState>

/** Trigger for `<Primitive.Menu>` (`"click"` dropdown button or `"contextmenu"` right-click region). */
export function PrimitiveMenuTrigger<As extends InteractiveHostComponent = typeof Row>(
  props: PrimitiveMenuTriggerProps<As>,
): Child {
  const ctx = useContext(PrimitiveMenuContext)
  if (!ctx) throw new Error("<Primitive.Menu.Trigger> must be rendered inside <Primitive.Menu>.")

  const [own, rest] = splitProps(props as Record<string, unknown>, [
    "as", "triggerMode", "ariaLabel", "disabled", "children",
  ])

  const isDisabled = () => Boolean(own.disabled)
  const mode = (): PrimitiveMenuTriggerMode => (own.triggerMode as PrimitiveMenuTriggerMode | undefined) ?? "click"

  if (mode() === "contextmenu") {
    const ctxInteract = interact((target) =>
      target.on("contextmenu", (ev) => {
        if (isDisabled()) return
        ev.preventDefault?.()
        ctx.recordPointer(ev.canvasPosition.x, ev.canvasPosition.y)
        ctx.openMenu("first", ev.canvasPosition)
      }),
    )
    const renderState: PrimitiveMenuTriggerRenderState = {
      get open() { return ctx.open() },
      get disabled() { return isDisabled() },
      focused: false,
      focusVisible: false,
    }
    return renderPolymorphicHost(
      own.as as InteractiveHostComponent | undefined,
      Row,
      rest,
      ctxInteract,
      () => own.children,
      renderState,
      {
        anchorRef: ctx.anchor,
        focusRef: (rest.focusRef as FocusHandle | undefined) ?? ctx.triggerFocus,
      },
    )
  }

  const press = usePressable({
    disabled: isDisabled,
    onPress: () => ctx.toggleMenu(),
    onKeyDown: (ev) => {
      if (ev.key === "Enter" || ev.key === " " || ev.key === "ArrowDown" || ev.key === "ArrowUp") {
        ctx.handleTriggerKeyDown(ev)
        return true
      }
      return undefined
    },
  })

  const semantics = bindHostSemantics(
    () => ({
      role: "button",
      label: (own.ariaLabel as string | undefined) ?? "Menu",
      expanded: ctx.open(),
      disabled: isDisabled(),
      onPress: () => ctx.toggleMenu(),
    }),
    () => (isDisabled() ? "default" : "pointer"),
  )

  const renderState: PrimitiveMenuTriggerRenderState = {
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
    {
      anchorRef: ctx.anchor,
      focusRef: (rest.focusRef as FocusHandle | undefined) ?? ctx.triggerFocus,
    },
  )
}

export interface PrimitiveMenuContentOwnProps {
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

export type PrimitiveMenuContentProps<As extends InteractiveHostComponent = typeof Col> =
  PolymorphicPrimitiveProps<PrimitiveMenuContentOwnProps, As, { readonly open: boolean }>

/** Zero-style anchored `<Overlay>` popup hosting `<Primitive.Menu.Item>` entries. */
export function PrimitiveMenuContent<As extends InteractiveHostComponent = typeof Col>(
  props: PrimitiveMenuContentProps<As>,
): Child {
  const ctx = useContext(PrimitiveMenuContext)
  if (!ctx) throw new Error("<Primitive.Menu.Content> must be rendered inside <Primitive.Menu>.")

  const [own, rest] = splitProps(props as Record<string, unknown>, [
    "as", "side", "align", "gap", "width", "maxHeight", "clipToContent",
    "dismissOnOutsidePress", "dismissOnEscape", "placement", "transition",
    "onDismiss", "overlayClass", "style", "ariaLabel", "children",
  ])

  const semantics = bindHostSemantics(
    () => ({
      role: "menu",
      label: (own.ariaLabel as string | undefined) ?? "Menu",
    }),
  )

  const placement = (): OverlayPlacement | (() => OverlayPlacement) => {
    const custom = own.placement as OverlayPlacement | (() => OverlayPlacement) | undefined
    if (custom !== undefined) return custom
    return (): OverlayPlacement => {
      const pt = ctx.anchorPoint()
      if (pt) return { kind: "point", x: pt.x, y: pt.y }
      return {
        kind: "anchor",
        anchor: ctx.anchor,
        side: (own.side as OverlaySide | undefined) ?? "bottom",
        align: (own.align as "start" | "center" | "end" | undefined) ?? "start",
        gap: (own.gap as number | undefined) ?? 6,
      }
    }
  }

  const renderState = {
    get open() { return ctx.open() },
  }

  return (
    <Overlay
      open={ctx.open()}
      placement={placement()}
      width={own.width as number | undefined}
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

export interface PrimitiveMenuItemRenderState {
  readonly highlighted: boolean
  readonly disabled: boolean
}

export interface PrimitiveMenuItemOwnProps {
  readonly label?: string
  readonly ariaLabel?: string
  readonly disabled?: boolean
  /** Close menu after selection (defaults to `true`). */
  readonly closeOnSelect?: boolean
  readonly onSelect?: () => void
}

export type PrimitiveMenuItemProps<As extends InteractiveHostComponent = typeof Row> =
  PolymorphicPrimitiveProps<PrimitiveMenuItemOwnProps, As, PrimitiveMenuItemRenderState>

/** Individual action item (`role="menuitem"`). */
export function PrimitiveMenuItem<As extends InteractiveHostComponent = typeof Row>(
  props: PrimitiveMenuItemProps<As>,
): Child {
  const ctx = useContext(PrimitiveMenuContext)
  if (!ctx) throw new Error("<Primitive.Menu.Item> must be rendered inside <Primitive.Menu>.")

  const [own, rest] = splitProps(props as Record<string, unknown>, [
    "as", "label", "ariaLabel", "disabled", "closeOnSelect", "onSelect", "children",
  ])

  const id = Symbol("PrimitiveMenuItem")
  const isDisabled = () => Boolean(own.disabled)
  const isHighlighted = () => !isDisabled() && ctx.activeId() === id

  const activate = (): void => {
    if (isDisabled()) return
    ;(own.onSelect as (() => void) | undefined)?.()
    if (own.closeOnSelect !== false) ctx.closeMenu(true)
  }

  onCleanup(ctx.registerItem({ id, disabled: isDisabled, activate }))

  const itemInteract = interact((target) => [
    target.on("pointerenter", (ev) => {
      if (!isDisabled()) ctx.hoverItem(id, ev.canvasPosition.x, ev.canvasPosition.y)
    }),
    target.on("click", (ev) => {
      if (isDisabled()) return
      ev.stopPropagation()
      ctx.recordPointer(ev.canvasPosition.x, ev.canvasPosition.y)
      activate()
    }),
  ])

  const semantics = bindHostSemantics(
    () => ({
      role: "menuitem",
      label: (own.ariaLabel as string | undefined) ?? (own.label as string | undefined) ?? "",
      disabled: isDisabled(),
      onPress: activate,
    }),
    () => (isDisabled() ? "default" : "pointer"),
  )

  const renderState: PrimitiveMenuItemRenderState = {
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

export interface PrimitiveMenuCheckboxItemRenderState {
  readonly checked: boolean
  readonly highlighted: boolean
  readonly disabled: boolean
}

export interface PrimitiveMenuCheckboxItemOwnProps {
  readonly checked: boolean
  readonly onChange?: (checked: boolean) => void
  readonly label?: string
  readonly ariaLabel?: string
  readonly disabled?: boolean
  /** Close menu after toggling (defaults to `false`). */
  readonly closeOnSelect?: boolean
}

export type PrimitiveMenuCheckboxItemProps<As extends InteractiveHostComponent = typeof Row> =
  PolymorphicPrimitiveProps<PrimitiveMenuCheckboxItemOwnProps, As, PrimitiveMenuCheckboxItemRenderState>

/** Toggleable checkbox menu item (`role="menuitem"` + `checked`). */
export function PrimitiveMenuCheckboxItem<As extends InteractiveHostComponent = typeof Row>(
  props: PrimitiveMenuCheckboxItemProps<As>,
): Child {
  const ctx = useContext(PrimitiveMenuContext)
  if (!ctx) throw new Error("<Primitive.Menu.CheckboxItem> must be rendered inside <Primitive.Menu>.")

  const [own, rest] = splitProps(props as Record<string, unknown>, [
    "as", "checked", "onChange", "label", "ariaLabel", "disabled", "closeOnSelect", "children",
  ])

  const id = Symbol("PrimitiveMenuCheckboxItem")
  const isChecked = () => Boolean(own.checked)
  const isDisabled = () => Boolean(own.disabled)
  const isHighlighted = () => !isDisabled() && ctx.activeId() === id

  const toggle = (): void => {
    if (isDisabled()) return
    ;(own.onChange as ((next: boolean) => void) | undefined)?.(!isChecked())
    if (own.closeOnSelect === true) ctx.closeMenu(true)
  }

  onCleanup(ctx.registerItem({ id, disabled: isDisabled, activate: toggle }))

  const itemInteract = interact((target) => [
    target.on("pointerenter", (ev) => {
      if (!isDisabled()) ctx.hoverItem(id, ev.canvasPosition.x, ev.canvasPosition.y)
    }),
    target.on("click", (ev) => {
      if (isDisabled()) return
      ev.stopPropagation()
      ctx.recordPointer(ev.canvasPosition.x, ev.canvasPosition.y)
      toggle()
    }),
  ])

  const semantics = bindHostSemantics(
    () => ({
      role: "menuitem",
      label: (own.ariaLabel as string | undefined) ?? (own.label as string | undefined) ?? "",
      checked: isChecked(),
      disabled: isDisabled(),
      onPress: toggle,
    }),
    () => (isDisabled() ? "default" : "pointer"),
  )

  const renderState: PrimitiveMenuCheckboxItemRenderState = {
    get checked() { return isChecked() },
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

export const PrimitiveMenu = Object.assign(PrimitiveMenuRoot, {
  Trigger: PrimitiveMenuTrigger,
  Content: PrimitiveMenuContent,
  Item: PrimitiveMenuItem,
  CheckboxItem: PrimitiveMenuCheckboxItem,
})
