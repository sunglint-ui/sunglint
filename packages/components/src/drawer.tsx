/** @jsxImportSource @sunglint/ui */
import {
  Col, Layers, Row, Show, Text, createContext, createRenderEffect, onCleanup, useContext,
  type Child, type ClassList, type ClassValue, type FocusHandle, type OverlayDismissReason,
  type OverlayPlacement, type StyleVars, type ViewId,
} from "@sunglint/ui"
import { cva } from "@sunglint/tailwind"
import { ActivationWrapper } from "./activation"
import { Modal, ModalCloseButton } from "./modal"
import { motionPresets, resolveMotion, useReducedMotion } from "./motion"
import { useDialog, type DialogController } from "./primitive/dialog"

/** Reusable drawer surface, shadow, and edge-border variants compiled via `cva`. */
export const drawerVariants = cva("bg-s0 dark:bg-s3 shadow-xl", {
  variants: {
    side: {
      right: "border-l border-border",
      left: "border-r border-border",
      top: "border-b border-border",
      bottom: "border-t border-border",
    },
  },
  defaultVariants: {
    side: "right",
  },
})

/** Reusable drawer header container variants compiled via `cva`. */
export const drawerHeaderVariants = cva("gap-1", {
  variants: {
    hasClose: {
      true: "pr-7",
      false: "",
    },
  },
  defaultVariants: {
    hasClose: false,
  },
})

/** Reusable drawer title typography variants compiled via `cva`. */
export const drawerTitleVariants = cva("text-base font-semibold leading-snug text-text")

/** Reusable drawer description typography variants compiled via `cva`. */
export const drawerDescriptionVariants = cva("text-sm leading-relaxed text-muted-text")

/** Reusable drawer body container variants compiled via `cva`. */
export const drawerBodyVariants = cva("gap-3")

/** Reusable drawer footer container variants compiled via `cva`. */
export const drawerFooterVariants = cva("items-center justify-end gap-2 pt-2 border-t border-border")

export type DrawerSide = "right" | "left" | "top" | "bottom"
export type DrawerSize = "sm" | "md" | "lg"

const HORIZONTAL_WIDTHS: Record<DrawerSize, number> = {
  sm: 300,
  md: 380,
  lg: 480,
}

const VERTICAL_HEIGHTS: Record<DrawerSize, number> = {
  sm: 240,
  md: 320,
  lg: 420,
}

interface DrawerContextValue {
  readonly controller: DialogController
  readonly close: () => void
  readonly showCloseButton: () => boolean
}

const DrawerContext = createContext<DrawerContextValue | undefined>(undefined)

export interface DrawerProps {
  id?: ViewId
  /** Accessible dialog name (`role="dialog"`). Defaults to `<DrawerTitle>` text or `"Drawer"`. */
  ariaLabel?: string
  /** Controlled visibility of the drawer. */
  open: boolean
  /** Invoked when the drawer requests closing. */
  onOpenChange?: (open: boolean) => void
  /** Optional focus handle restored when the drawer closes. */
  restoreFocusRef?: FocusHandle
  /** Viewport edge the drawer slides in from. Defaults to `"right"`. */
  side?: DrawerSide
  /** Preset size (`sm` / `md` / `lg`). Defaults to `"md"`. */
  size?: DrawerSize
  /** Explicit width in CSS pixels (used for `left`/`right` drawers). */
  width?: number
  /** Explicit max height in CSS pixels (used for `top`/`bottom` drawers). */
  maxHeight?: number
  /** Allow dismissing by clicking the backdrop. Defaults to `true`. */
  dismissOnBackdrop?: boolean
  /** Allow dismissing with the Escape key. Defaults to `true`. */
  dismissOnEscape?: boolean
  /** Show a top-right `×` close button. Defaults to `true`. */
  showCloseButton?: boolean
  /** Compile-time Tailwind classes applied to the drawer's backdrop scrim. Defaults to `"backdrop-blur-[2px]"`. */
  backdropClass?: ClassValue
  /** Keep the drawer and backdrop inside the content viewport instead of out-painting. */
  clipToContent?: boolean
  /** Compile-time Tailwind classes overriding the drawer surface, edge border, or spacing. */
  class?: ClassValue
  /** SolidJS-style conditional Tailwind class map. */
  classList?: ClassList
  vars?: StyleVars
  children?: Child
}

export interface DrawerHeaderProps {
  id?: ViewId
  class?: ClassValue
  classList?: ClassList
  vars?: StyleVars
  children: Child
}

export interface DrawerTitleProps {
  id?: ViewId
  class?: ClassValue
  classList?: ClassList
  vars?: StyleVars
  children: string | number
}

export interface DrawerDescriptionProps {
  id?: ViewId
  class?: ClassValue
  classList?: ClassList
  vars?: StyleVars
  children: string | number
}

export interface DrawerBodyProps {
  id?: ViewId
  gap?: number
  class?: ClassValue
  classList?: ClassList
  vars?: StyleVars
  children: Child
}

export interface DrawerFooterProps {
  id?: ViewId
  class?: ClassValue
  classList?: ClassList
  vars?: StyleVars
  children: Child
}

export interface DrawerCloseProps {
  id?: ViewId
  /** Accessible name when the children contain no button. Defaults to `"Close"`. */
  ariaLabel?: string
  class?: ClassValue
  classList?: ClassList
  vars?: StyleVars
  children: Child
}

function drawerPlacement(side: DrawerSide): OverlayPlacement {
  switch (side) {
    case "left": return { kind: "viewport", horizontal: "start", vertical: "start" }
    case "top": return { kind: "viewport", horizontal: "start", vertical: "start" }
    case "bottom": return { kind: "viewport", horizontal: "start", vertical: "end" }
    case "right":
    default: return { kind: "viewport", horizontal: "end", vertical: "start" }
  }
}

function drawerSlide(side: DrawerSide, span: number): { translateX?: number; translateY?: number } {
  switch (side) {
    case "left": return { translateX: -span }
    case "top": return { translateY: -span }
    case "bottom": return { translateY: span }
    case "right":
    default: return { translateX: span }
  }
}

export function Drawer(props: DrawerProps): Child {
  const reduced = useReducedMotion()
  let latchedSide: DrawerSide = props.side ?? "right"
  const side = (): DrawerSide => {
    if (props.open) latchedSide = props.side ?? "right"
    return latchedSide
  }
  const size = (): DrawerSize => props.size ?? "md"
  const isSideEdge = () => side() === "left" || side() === "right"
  const resolvedWidth = () => props.width ?? HORIZONTAL_WIDTHS[size()]
  const resolvedMaxHeight = () => props.maxHeight ?? VERTICAL_HEIGHTS[size()]
  const allowBackdrop = () => props.dismissOnBackdrop ?? true
  const allowEscape = () => props.dismissOnEscape ?? true
  const showClose = () => props.showCloseButton ?? true

  const controller = useDialog({
    open: () => props.open,
    isOpenControlled: () => true,
    onOpenChange: next => props.onOpenChange?.(next),
    modal: () => true,
  })

  const close = (): void => {
    if (!props.open) return
    controller.closeDialog(true)
    props.restoreFocusRef?.focus()
  }

  const handleDismiss = (reason: OverlayDismissReason): void => {
    if (reason === "escape" && !allowEscape()) return
    if (reason === "outside" && !allowBackdrop()) return
    close()
  }

  const contextValue: DrawerContextValue = {
    controller,
    close,
    showCloseButton: showClose,
  }

  const slide = () => drawerSlide(side(), isSideEdge() ? resolvedWidth() : resolvedMaxHeight())

  return (
    <DrawerContext.Provider value={contextValue}>
      <Modal
        open={props.open}
        onOpenChange={props.onOpenChange}
        controller={controller}
        restoreFocusRef={props.restoreFocusRef}
        variant="unstyled"
        class={drawerVariants({ side: side(), class: props.class })}
        vars={props.vars}
        placement={() => drawerPlacement(side())}
        width={isSideEdge() ? resolvedWidth() : undefined}
        maxHeight={!isSideEdge() ? resolvedMaxHeight() : undefined}
        fill={isSideEdge() ? "height" : "width"}
        margin={0}
        backdropClass={props.backdropClass}
        clipToContent={props.clipToContent}
        dismissOnBackdrop={allowBackdrop()}
        dismissOnEscape={allowEscape()}
        onDismiss={handleDismiss}
        transition={{
          enter: { opacity: 0, translateX: slide().translateX, translateY: slide().translateY },
          exit: { opacity: 0, translateX: slide().translateX, translateY: slide().translateY },
          enterAnimation: resolveMotion(motionPresets.panel, reduced()),
          exitAnimation: resolveMotion(motionPresets.exit, reduced()),
        }}
      >
        <Layers
          id={props.id}
          alignment="topStart"
          grow={1}
          accessibility={() => ({
            role: "dialog",
            label: props.ariaLabel ?? controller.titleText() ?? "Drawer",
          })}
        >
          <Col width="100%" height={isSideEdge() ? "100%" : undefined} class="p-5 gap-4">
            {props.children}
          </Col>

          <Show when={showClose()}>
            <Row sizing="overlay" justifySelf="end" alignSelf="start" class="p-3">
              <ModalCloseButton onClose={close} />
            </Row>
          </Show>
        </Layers>
      </Modal>
    </DrawerContext.Provider>
  )
}

export function DrawerHeader(props: DrawerHeaderProps): Child {
  const ctx = useContext(DrawerContext)
  return (
    <Col
      id={props.id}
      class={drawerHeaderVariants({
        hasClose: Boolean(ctx?.showCloseButton()),
        class: props.class,
      })}
      vars={props.vars}
    >
      {props.children}
    </Col>
  )
}

export function DrawerTitle(props: DrawerTitleProps): Child {
  const ctx = useContext(DrawerContext)
  const text = () => String(props.children)

  if (ctx) {
    createRenderEffect(() => {
      const next = text().trim()
      ctx.controller.setTitleText(next || undefined)
    })
    onCleanup(() => ctx.controller.setTitleText(undefined))
  }

  return (
    <Text
      id={props.id}
      text={text()}
      accessibility={() => ({ role: "heading", level: 2, label: text() })}
      class={drawerTitleVariants({ class: props.class })}
      vars={props.vars}
    />
  )
}

export function DrawerDescription(props: DrawerDescriptionProps): Child {
  const text = () => String(props.children)
  return (
    <Text
      id={props.id}
      text={text()}
      class={drawerDescriptionVariants({ class: props.class })}
      vars={props.vars}
    />
  )
}

export function DrawerBody(props: DrawerBodyProps): Child {
  return (
    <Col
      id={props.id}
      grow={1}
      class={drawerBodyVariants({ class: props.class })}
      vars={props.vars}
      gap={props.gap}
    >
      {props.children}
    </Col>
  )
}

export function DrawerFooter(props: DrawerFooterProps): Child {
  return (
    <Row id={props.id} class={drawerFooterVariants({ class: props.class })} vars={props.vars}>
      {props.children}
    </Row>
  )
}

export function DrawerClose(props: DrawerCloseProps): Child {
  const ctx = useContext(DrawerContext)
  if (!ctx) throw new Error("DrawerClose must be rendered inside Drawer.")
  return (
    <ActivationWrapper
      id={props.id}
      class={props.class}
      vars={props.vars}
      ariaLabel={props.ariaLabel ?? "Close"}
      onActivate={ctx.close}
    >
      {props.children}
    </ActivationWrapper>
  )
}
