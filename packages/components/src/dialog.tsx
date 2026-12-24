/** @jsxImportSource @sunglint/ui */
import {
  Col, Layers, Row, Show, Text, createContext, createRenderEffect, onCleanup, useContext,
  type Child, type ClassList, type ClassValue, type FocusHandle, type OverlayDismissReason,
  type StyleVars, type ViewId,
} from "@sunglint/ui"
import { cva } from "@sunglint/tailwind"
import { ActivationWrapper } from "./activation"
import { Modal, ModalCloseButton } from "./modal"
import { motionPresets, resolveMotion, useReducedMotion } from "./motion"
import { type OverlayPanelVariant } from "./overlay"
import { useDialog, type DialogController } from "./primitive/dialog"

/** Reusable dialog header container variants compiled via `cva`. */
export const dialogHeaderVariants = cva("gap-1.5", {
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

/** Reusable dialog title typography variants compiled via `cva`. */
export const dialogTitleVariants = cva("text-base font-semibold leading-snug text-text")

/** Reusable dialog description typography variants compiled via `cva`. */
export const dialogDescriptionVariants = cva("text-sm leading-relaxed text-muted-text")

/** Reusable dialog body container variants compiled via `cva`. */
export const dialogBodyVariants = cva("gap-3")

/** Reusable dialog footer container variants compiled via `cva`. */
export const dialogFooterVariants = cva("items-center justify-end gap-2 pt-1")

export type DialogSize = "sm" | "md" | "lg"

const DIALOG_WIDTHS: Record<DialogSize, number> = {
  sm: 360,
  md: 440,
  lg: 560,
}

interface DialogContextValue {
  readonly controller: DialogController
  readonly close: () => void
  readonly showCloseButton: () => boolean
}

const DialogContext = createContext<DialogContextValue | undefined>(undefined)

export interface DialogProps {
  id?: ViewId
  /** Accessible dialog name (`role="dialog"`). Defaults to `<DialogTitle>` text or `"Dialog"`. */
  ariaLabel?: string
  /** Visual preset (`"modal"` or `"unstyled"` for headless styling via `class`). Defaults to `"modal"`. */
  variant?: Extract<OverlayPanelVariant, "modal" | "unstyled">
  /** Compile-time Tailwind classes overriding the dialog panel surface, border, radius, or shadow. */
  class?: ClassValue
  /** SolidJS-style conditional Tailwind class map. */
  classList?: ClassList
  vars?: StyleVars
  /** Controlled visibility of the dialog. */
  open: boolean
  /** Invoked when the dialog requests closing (close button, backdrop, Escape, or `DialogClose`). */
  onOpenChange?: (open: boolean) => void
  /** Optional focus handle restored when the dialog closes. */
  restoreFocusRef?: FocusHandle
  /** Preset dialog width (`sm`: 360px, `md`: 440px, `lg`: 560px). Defaults to `"md"`. */
  size?: DialogSize
  /** Explicit dialog width in CSS pixels (overrides `size`). */
  width?: number
  /** Maximum height in CSS pixels before internal scrolling is needed. */
  maxHeight?: number
  /**
   * Alert confirmation mode: defaults `dismissOnBackdrop` and `showCloseButton` to `false` so
   * destructive or critical actions require an explicit button choice.
   */
  alert?: boolean
  /** Allow dismissing by clicking the backdrop. Defaults to `!alert`. */
  dismissOnBackdrop?: boolean
  /** Allow dismissing with the Escape key. Defaults to `true`. */
  dismissOnEscape?: boolean
  /** Show a top-right `×` close button. Defaults to `!alert`. */
  showCloseButton?: boolean
  /** Compile-time Tailwind classes applied to the dialog's backdrop scrim. Defaults to `"backdrop-blur-[2px]"`. */
  backdropClass?: ClassValue
  /** Keep the dialog and backdrop inside the content viewport instead of out-painting. */
  clipToContent?: boolean
  children?: Child
}

export interface DialogHeaderProps {
  id?: ViewId
  class?: ClassValue
  classList?: ClassList
  vars?: StyleVars
  children: Child
}

export interface DialogTitleProps {
  id?: ViewId
  class?: ClassValue
  classList?: ClassList
  vars?: StyleVars
  children: string | number
}

export interface DialogDescriptionProps {
  id?: ViewId
  class?: ClassValue
  classList?: ClassList
  vars?: StyleVars
  children: string | number
}

export interface DialogBodyProps {
  id?: ViewId
  gap?: number
  class?: ClassValue
  classList?: ClassList
  vars?: StyleVars
  children: Child
}

export interface DialogFooterProps {
  id?: ViewId
  class?: ClassValue
  classList?: ClassList
  vars?: StyleVars
  children: Child
}

export interface DialogCloseProps {
  id?: ViewId
  /** Accessible name when the children contain no button. Defaults to `"Close"`. */
  ariaLabel?: string
  class?: ClassValue
  classList?: ClassList
  vars?: StyleVars
  children: Child
}

export function Dialog(props: DialogProps): Child {
  const reduced = useReducedMotion()
  const isAlert = () => Boolean(props.alert)
  const allowBackdrop = () => props.dismissOnBackdrop ?? !isAlert()
  const allowEscape = () => props.dismissOnEscape ?? true
  const showClose = () => props.showCloseButton ?? !isAlert()
  const resolvedWidth = () => props.width ?? DIALOG_WIDTHS[props.size ?? "md"]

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

  const contextValue: DialogContextValue = {
    controller,
    close,
    showCloseButton: showClose,
  }

  return (
    <DialogContext.Provider value={contextValue}>
      <Modal
        open={props.open}
        onOpenChange={props.onOpenChange}
        controller={controller}
        restoreFocusRef={props.restoreFocusRef}
        variant={props.variant ?? "modal"}
        class={props.class}
        vars={props.vars}
        width={resolvedWidth()}
        maxHeight={props.maxHeight}
        margin={20}
        backdropClass={props.backdropClass}
        clipToContent={props.clipToContent}
        dismissOnBackdrop={allowBackdrop()}
        dismissOnEscape={allowEscape()}
        onDismiss={handleDismiss}
        transition={{
          enter: { opacity: 0, scale: 0.96, translateY: 8 },
          exit: { opacity: 0, scale: 0.97, translateY: 4 },
          origin: { x: 0.5, y: 0.5 },
          enterAnimation: resolveMotion(motionPresets.panel, reduced()),
          exitAnimation: resolveMotion(motionPresets.exit, reduced()),
        }}
      >
        <Layers
          id={props.id}
          alignment="topStart"
          accessibility={() => ({
            role: "dialog",
            label: props.ariaLabel ?? controller.titleText() ?? "Dialog",
          })}
        >
          <Col width="100%" class="p-5 gap-4">
            {props.children}
          </Col>

          <Show when={showClose()}>
            <Row sizing="overlay" justifySelf="end" alignSelf="start" class="p-3">
              <ModalCloseButton onClose={close} />
            </Row>
          </Show>
        </Layers>
      </Modal>
    </DialogContext.Provider>
  )
}

export function DialogHeader(props: DialogHeaderProps): Child {
  const ctx = useContext(DialogContext)
  return (
    <Col
      id={props.id}
      class={dialogHeaderVariants({
        hasClose: Boolean(ctx?.showCloseButton()),
        class: props.class,
      })}
      vars={props.vars}
    >
      {props.children}
    </Col>
  )
}

export function DialogTitle(props: DialogTitleProps): Child {
  const ctx = useContext(DialogContext)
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
      class={dialogTitleVariants({ class: props.class })}
      vars={props.vars}
    />
  )
}

export function DialogDescription(props: DialogDescriptionProps): Child {
  const text = () => String(props.children)
  return (
    <Text
      id={props.id}
      text={text()}
      class={dialogDescriptionVariants({ class: props.class })}
      vars={props.vars}
    />
  )
}

export function DialogBody(props: DialogBodyProps): Child {
  return (
    <Col
      id={props.id}
      class={dialogBodyVariants({ class: props.class })}
      vars={props.vars}
      gap={props.gap}
    >
      {props.children}
    </Col>
  )
}

export function DialogFooter(props: DialogFooterProps): Child {
  return (
    <Row id={props.id} class={dialogFooterVariants({ class: props.class })} vars={props.vars}>
      {props.children}
    </Row>
  )
}

export function DialogClose(props: DialogCloseProps): Child {
  const ctx = useContext(DialogContext)
  if (!ctx) throw new Error("DialogClose must be rendered inside Dialog.")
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
