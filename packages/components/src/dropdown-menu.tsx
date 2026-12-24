/** @jsxImportSource @sunglint/ui */
import {
  Col, Layers, Rect, Row, Text, createContext, createSignal, onCleanup, untracked, useContext,
  type Child, type ClassList, type ClassValue, type OverlayDismissReason, type OverlaySide,
  type PaintColor, type StyleVars, type ViewId,
} from "@sunglint/ui"
import { cn, cva } from "@sunglint/tailwind"
import { ActivationWrapper } from "./activation"
import { IconContext, type IconContextValue } from "./icon"
import { ActiveRowHighlight, motionPresets, resolveMotion, useReducedMotion } from "./motion"
import { OverlayPanel, anchoredOverlayTransition, type OverlayPanelVariant } from "./overlay"
import { useMenu, type MenuController } from "./primitive/menu"

export type MenuChild = string | number | Child | (() => MenuChild) | readonly MenuChild[]

/** Reusable menu row variants compiled via `cva`. */
export const dropdownMenuItemVariants = cva(
  "h-8 px-2.5 items-center gap-2 rounded-md transition-colors duration-100",
  {
    variants: {
      state: {
        idle: "cursor-pointer",
        active: "cursor-pointer bg-state-hover",
        destructive: "cursor-pointer bg-danger/10",
        disabled: "cursor-default",
      },
    },
    defaultVariants: {
      state: "idle",
    },
  },
)

/** Reusable menu item label typography variants compiled via `cva`. */
export const dropdownMenuItemLabelVariants = cva("text-sm leading-tight", {
  variants: {
    tone: {
      default: "text-text",
      destructive: "text-danger",
      disabled: "text-disabled-text",
    },
  },
  defaultVariants: {
    tone: "default",
  },
})

/** Reusable menu section label typography variants compiled via `cva`. */
export const dropdownMenuLabelVariants = cva("text-xs font-medium text-muted-text")

export type DropdownMenuSide = OverlaySide
export type DropdownMenuAlign = "start" | "center" | "end"

/** Shared menu controller context used by `DropdownMenu` and `ContextMenu`. */
export const StyledMenuContext = createContext<MenuController | undefined>(undefined)

export function renderMenuChildren(
  readChildren: () => MenuChild | undefined,
  renderText: (text: string) => Child,
  onLabelChange: (label: string) => void,
): Child {
  const parts: string[] = []
  const syncLabel = () => {
    const joined = parts.filter(Boolean).join(" ")
    onLabelChange(joined)
  }
  const renderSlot = (part: unknown, list: string[], idx: number, sync: () => void): Child => {
    if (part === undefined || part === null || typeof part === "boolean") {
      list[idx] = ""
      sync()
      return undefined
    }
    if (typeof part === "string" || typeof part === "number") {
      const raw = String(part)
      const trimmed = raw.trim()
      list[idx] = trimmed
      sync()
      return trimmed.length === 0 ? undefined : renderText(raw)
    }
    if (typeof part === "function") {
      return (() => renderSlot((part as () => unknown)(), list, idx, sync)) as unknown as Child
    }
    if (Array.isArray(part)) {
      const nested: string[] = []
      const syncNested = () => {
        list[idx] = nested.filter(Boolean).join(" ")
        sync()
      }
      return part.map((item, i) => renderSlot(item, nested, i, syncNested)) as unknown as Child
    }
    list[idx] = ""
    sync()
    return part as Child
  }
  return renderSlot(readChildren(), parts, 0, syncLabel)
}

export interface DropdownMenuProps {
  /** Controlled open state. Omit for uncontrolled mode with `defaultOpen`. */
  open?: boolean
  /** Initial open state when uncontrolled. Defaults to `false`. */
  defaultOpen?: boolean
  /** Invoked whenever the open state changes. */
  onOpenChange?: (open: boolean) => void
  children: Child
}

export interface DropdownMenuTriggerProps {
  id?: ViewId
  /** Accessible name when the children contain no button. Defaults to `"Menu"`. */
  ariaLabel?: string
  disabled?: boolean
  class?: ClassValue
  classList?: ClassList
  vars?: StyleVars
  children: Child
}

export interface DropdownMenuContentProps {
  id?: ViewId
  /** Accessible name for the menu container (`role="menu"`). Defaults to `"Menu"`. */
  ariaLabel?: string
  /** Visual preset (`"default"` or `"unstyled"` for headless styling via `class`). Defaults to `"default"`. */
  variant?: Extract<OverlayPanelVariant, "default" | "unstyled">
  /** Compile-time Tailwind classes overriding the menu panel surface, border, radius, shadow, or padding. */
  class?: ClassValue
  /** SolidJS-style conditional Tailwind class map. */
  classList?: ClassList
  vars?: StyleVars
  /** Preferred side relative to trigger. Auto-flips near viewport edges. Defaults to `"bottom"`. */
  side?: DropdownMenuSide
  /** Cross-axis alignment relative to trigger. Defaults to `"start"`. */
  align?: DropdownMenuAlign
  /** Offset from trigger in CSS pixels. Defaults to `6`. */
  gap?: number
  /** Menu panel width in CSS pixels. Defaults to `210`. */
  width?: number
  /** Maximum menu height in CSS pixels. */
  maxHeight?: number
  /** Keep the menu inside the content viewport instead of out-painting. */
  clipToContent?: boolean
  children: Child
}

export interface DropdownMenuItemProps {
  id?: ViewId
  /** Accessible name when not inferable from string children. */
  ariaLabel?: string
  /** Render in destructive danger color. */
  destructive?: boolean
  /** Disable interaction and skip during keyboard navigation. */
  disabled?: boolean
  /** Close the menu after activation. Defaults to `true`. */
  closeOnSelect?: boolean
  /** Invoked when selected via click or keyboard. */
  onSelect?: () => void
  class?: ClassValue
  classList?: ClassList
  vars?: StyleVars
  children?: MenuChild
}

export interface DropdownMenuCheckboxItemProps {
  id?: ViewId
  /** Accessible name when not inferable from string children. */
  ariaLabel?: string
  /** Checked state. */
  checked: boolean
  /** Invoked with the toggled boolean value. */
  onChange?: (checked: boolean) => void
  /** Disable interaction. */
  disabled?: boolean
  /** Close the menu after toggling. Defaults to `false`. */
  closeOnSelect?: boolean
  class?: ClassValue
  classList?: ClassList
  vars?: StyleVars
  children?: MenuChild
}

export interface DropdownMenuLabelProps {
  id?: ViewId
  class?: ClassValue
  classList?: ClassList
  vars?: StyleVars
  children: string | number
}

export interface DropdownMenuSeparatorProps {
  id?: ViewId
  class?: ClassValue
  classList?: ClassList
  vars?: StyleVars
}

export function DropdownMenu(props: DropdownMenuProps): Child {
  const ctrl = useMenu({
    open: () => Boolean(props.open),
    isOpenControlled: () => "open" in props,
    defaultOpen: props.defaultOpen,
    onOpenChange: next => props.onOpenChange?.(next),
  })

  return (
    <StyledMenuContext.Provider value={ctrl}>
      {props.children}
    </StyledMenuContext.Provider>
  )
}

export function DropdownMenuTrigger(props: DropdownMenuTriggerProps): Child {
  const ctx = useContext(StyledMenuContext)
  if (!ctx) throw new Error("DropdownMenuTrigger must be rendered inside DropdownMenu.")

  return (
    <ActivationWrapper
      id={props.id}
      anchorRef={ctx.anchor}
      focusRef={ctx.triggerFocus}
      class={props.class}
      vars={props.vars}
      disabled={props.disabled}
      expanded={ctx.open()}
      ariaLabel={props.ariaLabel ?? "Menu"}
      onActivate={event => {
        if (event?.source === "keyboard" && !ctx.open()) ctx.openMenu("first")
        else ctx.toggleMenu()
      }}
      onTriggerKey={event => {
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return
        ctx.handleTriggerKeyDown(event)
        return true
      }}
    >
      {props.children}
    </ActivationWrapper>
  )
}

export function DropdownMenuContent(props: DropdownMenuContentProps): Child {
  const ctx = useContext(StyledMenuContext)
  if (!ctx) throw new Error("DropdownMenuContent must be rendered inside DropdownMenu.")

  const side = (): DropdownMenuSide => props.side ?? "bottom"
  const align = (): DropdownMenuAlign => props.align ?? "start"
  const gap = () => props.gap ?? 6

  const handleDismiss = (reason: OverlayDismissReason): void => {
    ctx.closeMenu(reason === "escape")
  }

  return (
    <OverlayPanel
      id={props.id}
      open={ctx.open()}
      anchor={ctx.anchor}
      side={side()}
      align={align()}
      sideOffset={gap()}
      width={props.width ?? 210}
      maxHeight={props.maxHeight}
      padding={4}
      gap={0}
      clipToContent={props.clipToContent}
      dismissOnBackdrop
      dismissOnBlur
      onDismiss={handleDismiss}
      onKeyDown={ctx.handleContentKeyDown}
      variant={props.variant}
      class={props.class}
      vars={props.vars}
      transition={anchoredOverlayTransition(side(), 4, 130, 90)}
    >
      <Col
        width="100%"
        accessibility={() => ({
          role: "menu",
          label: props.ariaLabel ?? "Menu",
        })}
      >
        {props.children}
      </Col>
    </OverlayPanel>
  )
}

export function DropdownMenuItem(props: DropdownMenuItemProps): Child {
  const ctx = useContext(StyledMenuContext)
  if (!ctx) throw new Error("DropdownMenuItem must be rendered inside DropdownMenu.")

  const itemId = Symbol("menu-item")
  const isDisabled = () => Boolean(props.disabled)
  const isDestructive = () => Boolean(props.destructive)
  const isActive = () => ctx.activeId() === itemId
  const [inferredLabel, setInferredLabel] = createSignal("")

  const activate = (): void => {
    if (isDisabled()) return
    props.onSelect?.()
    if (props.closeOnSelect !== false) ctx.closeMenu(false)
  }

  onCleanup(ctx.registerItem({ id: itemId, disabled: isDisabled, activate }))

  const iconColor = (): PaintColor =>
    isDisabled() ? "disabledText" : isDestructive() ? "danger" : "mutedText"

  const iconCtx: IconContextValue = {
    color: iconColor,
    size: () => "sm",
    disabled: isDisabled,
  }

  return (
    <Layers
      id={props.id}
      alignment="centerStart"
      width="100%"
      accessibility={() => ({
        role: "menuitem",
        label: props.ariaLabel ?? inferredLabel(),
        disabled: isDisabled(),
        onPress: activate,
      })}
      onPointerEnter={() => { if (!isDisabled()) ctx.enterItem(itemId) }}
      onPointerLeave={() => { if (!isDisabled()) ctx.leaveItem(itemId) }}
      onClick={activate}
    >
      <ActiveRowHighlight
        active={!isDisabled() && isActive()}
        layoutId={ctx.highlightId}
        tone={isDestructive() ? "destructive" : "default"}
      />
      <Row
        width="100%"
        class={dropdownMenuItemVariants({
          state: isDisabled() ? "disabled" : "idle",
          class: props.class,
        })}
        vars={props.vars}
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
                  class={dropdownMenuItemLabelVariants({
                    tone: isDisabled() ? "disabled" : isDestructive() ? "destructive" : "default",
                  })}
                />
              ),
              next => { if (untracked(inferredLabel) !== next) setInferredLabel(next) },
            )
          }
        </IconContext.Provider>
      </Row>
    </Layers>
  )
}

export function DropdownMenuCheckboxItem(props: DropdownMenuCheckboxItemProps): Child {
  const ctx = useContext(StyledMenuContext)
  if (!ctx) throw new Error("DropdownMenuCheckboxItem must be rendered inside DropdownMenu.")

  const reduced = useReducedMotion()
  const itemId = Symbol("menu-checkbox-item")
  const isDisabled = () => Boolean(props.disabled)
  const isActive = () => ctx.activeId() === itemId
  const [inferredLabel, setInferredLabel] = createSignal("")

  const activate = (): void => {
    if (isDisabled()) return
    props.onChange?.(!props.checked)
    if (props.closeOnSelect) ctx.closeMenu(false)
  }

  onCleanup(ctx.registerItem({ id: itemId, disabled: isDisabled, activate }))

  const iconCtx: IconContextValue = {
    color: () => (isDisabled() ? "disabledText" : "mutedText"),
    size: () => "sm",
    disabled: isDisabled,
  }

  return (
    <Layers
      id={props.id}
      alignment="centerStart"
      width="100%"
      accessibility={() => ({
        role: "menuitem",
        label: props.ariaLabel ?? inferredLabel(),
        checked: props.checked,
        disabled: isDisabled(),
        onPress: activate,
      })}
      onPointerEnter={() => { if (!isDisabled()) ctx.enterItem(itemId) }}
      onPointerLeave={() => { if (!isDisabled()) ctx.leaveItem(itemId) }}
      onClick={activate}
    >
      <ActiveRowHighlight
        active={!isDisabled() && isActive()}
        layoutId={ctx.highlightId}
      />
      <Row
        width="100%"
        class={dropdownMenuItemVariants({
          state: isDisabled() ? "disabled" : "idle",
          class: props.class,
        })}
        vars={props.vars}
      >
        <Rect
          class="size-3.5"
          accessibility={false}
          draw={(canvas, { width, height }) => {
            const p = canvas.animated(
              "check",
              props.checked ? 1 : 0,
              resolveMotion(motionPresets.tactile, reduced()),
            )
            if (p <= 0.02) return
            const color = isDisabled() ? "disabledText" : "accent"
            const x0 = 2.2
            const y0 = height * 0.54
            const x1 = width * 0.42
            const y1 = height * 0.78
            const x2 = width - 2.2
            const y2 = height * 0.24
            const s1 = Math.min(1, p * 2.4)
            const s2 = Math.max(0, (p - 0.35) / 0.65)
            canvas.drawVector(0, 0, width, height, vector => {
              vector.beginPath()
              vector.moveTo(x0, y0)
              vector.lineTo(x0 + (x1 - x0) * s1, y0 + (y1 - y0) * s1)
              if (s2 > 0) {
                vector.lineTo(x1 + (x2 - x1) * s2, y1 + (y2 - y1) * s2)
              }
              vector.stroke(color, { width: 1.6, cap: "round", join: "round" })
            })
          }}
        />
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
                  class={dropdownMenuItemLabelVariants({
                    tone: isDisabled() ? "disabled" : "default",
                  })}
                />
              ),
              next => { if (untracked(inferredLabel) !== next) setInferredLabel(next) },
            )
          }
        </IconContext.Provider>
      </Row>
    </Layers>
  )
}

export function DropdownMenuLabel(props: DropdownMenuLabelProps): Child {
  return (
    <Row id={props.id} class={cn("px-2.5 py-1.5", props.class)} vars={props.vars}>
      <Text text={String(props.children)} class={dropdownMenuLabelVariants()} />
    </Row>
  )
}

export function DropdownMenuSeparator(props: DropdownMenuSeparatorProps): Child {
  return (
    <Col id={props.id} class={cn("py-1", props.class)} vars={props.vars}>
      <Rect height={1} accessibility={false} class="bg-border" />
    </Col>
  )
}
