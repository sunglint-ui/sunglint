/** @jsxImportSource @sunglint/ui */
import {
  Col, useContext,
  type Child, type ClassList, type ClassValue, type ContextMenuEvent, type OverlayDismissReason,
  type StyleVars, type ViewId,
} from "@sunglint/ui"
import {
  DropdownMenuCheckboxItem, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator,
  StyledMenuContext, dropdownMenuItemLabelVariants, dropdownMenuItemVariants, dropdownMenuLabelVariants,
  type DropdownMenuCheckboxItemProps, type DropdownMenuItemProps, type DropdownMenuLabelProps,
  type DropdownMenuSeparatorProps,
} from "./dropdown-menu"
import { motionPresets, resolveMotion, useReducedMotion } from "./motion"
import { OverlayPanel, type OverlayPanelVariant } from "./overlay"
import { useMenu } from "./primitive/menu"

/** Reusable context menu row variants compiled via `cva`. */
export const contextMenuItemVariants = dropdownMenuItemVariants

/** Reusable context menu item label variants compiled via `cva`. */
export const contextMenuItemLabelVariants = dropdownMenuItemLabelVariants

/** Reusable context menu section label variants compiled via `cva`. */
export const contextMenuLabelVariants = dropdownMenuLabelVariants

export interface ContextMenuProps {
  /** Invoked whenever the context menu opens or closes. */
  onOpenChange?: (open: boolean) => void
  children: Child
}

export interface ContextMenuTriggerProps {
  id?: ViewId
  /** Disable opening the context menu on this target. */
  disabled?: boolean
  class?: ClassValue
  classList?: ClassList
  vars?: StyleVars
  children: Child
}

export interface ContextMenuContentProps {
  id?: ViewId
  /** Accessible name for the menu container (`role="menu"`). Defaults to `"Context menu"`. */
  ariaLabel?: string
  /** Visual preset (`"default"` or `"unstyled"` for headless styling via `class`). Defaults to `"default"`. */
  variant?: Extract<OverlayPanelVariant, "default" | "unstyled">
  /** Compile-time Tailwind classes overriding the menu panel surface, border, radius, shadow, or padding. */
  class?: ClassValue
  /** SolidJS-style conditional Tailwind class map. */
  classList?: ClassList
  vars?: StyleVars
  /** Menu width in CSS pixels. Defaults to `210`. */
  width?: number
  /** Optional maximum height in CSS pixels. */
  maxHeight?: number
  /** Keep the menu inside the content viewport instead of out-painting. */
  clipToContent?: boolean
  children: Child
}

export type ContextMenuItemProps = DropdownMenuItemProps
export type ContextMenuCheckboxItemProps = DropdownMenuCheckboxItemProps
export type ContextMenuLabelProps = DropdownMenuLabelProps
export type ContextMenuSeparatorProps = DropdownMenuSeparatorProps

export function ContextMenu(props: ContextMenuProps): Child {
  const ctrl = useMenu({
    onOpenChange: next => props.onOpenChange?.(next),
  })

  return (
    <StyledMenuContext.Provider value={ctrl}>
      {props.children}
    </StyledMenuContext.Provider>
  )
}

export function ContextMenuTrigger(props: ContextMenuTriggerProps): Child {
  const ctx = useContext(StyledMenuContext)
  if (!ctx) throw new Error("ContextMenuTrigger must be rendered inside ContextMenu.")

  const handleContextMenu = (event: ContextMenuEvent): void => {
    if (props.disabled) return
    ctx.openMenu(undefined, event.canvasPosition)
  }

  return (
    <Col id={props.id} class={props.class} vars={props.vars} onContextMenu={handleContextMenu}>
      {props.children}
    </Col>
  )
}

export function ContextMenuContent(props: ContextMenuContentProps): Child {
  const ctx = useContext(StyledMenuContext)
  if (!ctx) throw new Error("ContextMenuContent must be rendered inside ContextMenu.")
  const reduced = useReducedMotion()

  const handleDismiss = (_reason: OverlayDismissReason): void => {
    ctx.closeMenu(false)
  }

  return (
    <OverlayPanel
      id={props.id}
      open={ctx.open()}
      placement={() => {
        const pt = ctx.anchorPoint()
        return { kind: "point", x: pt?.x ?? 0, y: pt?.y ?? 0 }
      }}
      width={props.width ?? 210}
      maxHeight={props.maxHeight}
      padding={4}
      gap={0}
      clipToContent={props.clipToContent}
      dismissOnBackdrop
      dismissOnBlur
      onDismiss={handleDismiss}
      onKeyDown={ctx.handleContentKeyDown}
      onContextMenu={pt => ctx.openMenu(undefined, pt)}
      variant={props.variant}
      class={props.class}
      vars={props.vars}
      transition={{
        enter: { opacity: 0, scale: 0.96 },
        exit: { opacity: 0, scale: 0.96 },
        origin: { x: 0, y: 0 },
        enterAnimation: resolveMotion(motionPresets.micro, reduced()),
        exitAnimation: resolveMotion(motionPresets.exit, reduced()),
      }}
    >
      <Col
        width="100%"
        accessibility={() => ({
          role: "menu",
          label: props.ariaLabel ?? "Context menu",
        })}
      >
        {props.children}
      </Col>
    </OverlayPanel>
  )
}

export const ContextMenuItem = DropdownMenuItem
export const ContextMenuCheckboxItem = DropdownMenuCheckboxItem
export const ContextMenuLabel = DropdownMenuLabel
export const ContextMenuSeparator = DropdownMenuSeparator
