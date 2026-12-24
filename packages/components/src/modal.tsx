/** @jsxImportSource @sunglint/ui */
import {
  Rect, Row,
  type BoxStyle, type Child, type ClassList, type ClassValue, type ContainerProps,
  type FocusHandle, type OverlayDismissReason, type OverlayPlacement, type OverlayProps,
  type PaintColor, type StyleVars, type ViewId, type ViewTransitionProp,
} from "@sunglint/ui"
import { cva } from "@sunglint/tailwind"
import { OverlayPanel, type OverlayPanelVariant } from "./overlay"
import { PrimitiveButton } from "./primitive/button"
import type { DialogController } from "./primitive/dialog"

/** Reusable `<ModalCloseButton>` icon-button variants compiled at build time via `cva`. */
export const modalCloseButtonVariants = cva(
  "size-7 items-center justify-center rounded-md cursor-pointer transition-all duration-150 hover:bg-state-hover active:bg-state-active active:scale-95 focus-visible:ring-2 focus-visible:ring-focus-ring",
)

/** Default centered modal enter/exit transition preset. */
export function defaultModalTransition(
  offsetY = 6,
  enterMs = 160,
  exitMs = 120,
): ViewTransitionProp {
  return {
    enter: { opacity: 0, scale: 0.96, translateY: offsetY },
    exit: { opacity: 0, scale: 0.96, translateY: offsetY },
    origin: { x: 0.5, y: 0.5 },
    enterAnimation: { durationMs: enterMs, easing: "ease-out" },
    exitAnimation: { durationMs: exitMs, easing: "ease-in-out" },
  }
}

export interface ModalProps {
  id?: ViewId
  /** Controlled modal visibility. */
  open: boolean
  /** Invoked when the modal requests closing via backdrop, Escape, or inner triggers. */
  onOpenChange?: (open: boolean) => void
  /** Optional `Primitive.Dialog` controller for coordinated focus restoration. */
  controller?: DialogController
  /** Optional focus handle restored when the modal closes (used when `controller` is omitted). */
  restoreFocusRef?: FocusHandle
  /** Overlay panel preset (`"modal"` or `"unstyled"` for custom `class`). Defaults to `"modal"`. */
  variant?: Extract<OverlayPanelVariant, "modal" | "unstyled">
  /** Compile-time Tailwind classes overriding the modal surface, border, radius, or shadow. */
  class?: ClassValue
  /** SolidJS-style conditional Tailwind class map. */
  classList?: ClassList
  /** Runtime custom CSS variables (`--*`) driving `var(--*)` utilities in `class` / `cva`. */
  vars?: StyleVars
  /** Modal placement inside the viewport. Defaults to `{ kind: "center" }`. */
  placement?: OverlayPlacement | (() => OverlayPlacement)
  width?: number
  maxHeight?: number
  fill?: OverlayProps["fill"]
  margin?: number
  padding?: ContainerProps["padding"]
  gap?: ContainerProps["gap"]
  style?: BoxStyle
  /** Backdrop scrim fill token. Defaults to `"backdrop"`. */
  backdrop?: PaintColor
  /** Compile-time Tailwind classes applied to the modal's backdrop scrim. Defaults to `"backdrop-blur-[2px]"`. */
  backdropClass?: ClassValue
  /** Keep the modal and backdrop inside the content viewport instead of out-painting. */
  clipToContent?: boolean
  /** Allow dismissing when clicking the backdrop. Defaults to `true`. */
  dismissOnBackdrop?: boolean
  /** Allow dismissing with Escape. Defaults to `true`. */
  dismissOnEscape?: boolean
  /** Optional custom dismiss hook invoked when permitted dismissal fires. */
  onDismiss?: (reason: OverlayDismissReason) => void
  onKeyDown?: OverlayProps["onKeyDown"]
  transition?: ViewTransitionProp
  /** Shared-element key: hands off scene-space bounds between a resting host and this modal panel. */
  layoutId?: string
  /** FLIP layout transition for `layoutId` handoffs and panel bounds updates. */
  layoutTransition?: OverlayProps["layoutTransition"]
  children?: Child
}

export interface ModalCloseButtonProps {
  id?: ViewId
  onClose: () => void
  ariaLabel?: string
  disabled?: boolean
  class?: ClassValue
  classList?: ClassList
  vars?: StyleVars
}

/** Shared accessible `×` close icon button built on `Primitive.Button` and reused across `Dialog`, `Drawer`, and `Toaster`. */
export function ModalCloseButton(props: ModalCloseButtonProps): Child {
  return (
    <PrimitiveButton
      as={Row}
      id={props.id}
      ariaLabel={props.ariaLabel ?? "Close"}
      disabled={props.disabled}
      onPress={() => props.onClose()}
      class={modalCloseButtonVariants({ class: props.class })}
      vars={props.vars}
    >
      <Rect
        class="size-3.5"
        accessibility={false}
        pointerEvents="none"
        draw={(canvas, { width, height }) => {
          canvas.drawVector(0, 0, width, height, vector => {
            vector.beginPath()
            vector.moveTo(2.5, 2.5)
            vector.lineTo(width - 2.5, height - 2.5)
            vector.moveTo(width - 2.5, 2.5)
            vector.lineTo(2.5, height - 2.5)
            vector.stroke("mutedText", { width: 1.5, cap: "round" })
          })
        }}
      />
    </PrimitiveButton>
  )
}

/** Reusable modal overlay shell handling backdrop scrim, blur, dismissal policy, focus restoration, and glass/solid surface material. */
export function Modal(props: ModalProps): Child {
  const allowBackdrop = () => props.dismissOnBackdrop ?? true
  const allowEscape = () => props.dismissOnEscape ?? true

  const close = (restoreFocus = true): void => {
    if (!props.open) return
    if (props.controller) {
      props.controller.closeDialog(restoreFocus)
      return
    }
    props.onOpenChange?.(false)
    if (restoreFocus) props.restoreFocusRef?.focus()
  }

  const handleDismiss = (reason: OverlayDismissReason): void => {
    if (reason === "escape" && !allowEscape()) return
    if (reason === "outside" && !allowBackdrop()) return
    props.onDismiss?.(reason)
    close(reason === "escape")
  }

  return (
    <OverlayPanel
      id={props.id}
      open={props.open}
      variant={props.variant ?? "modal"}
      class={props.class}
      vars={props.vars}
      placement={props.placement ?? { kind: "center" }}
      width={props.width}
      maxHeight={props.maxHeight}
      fill={props.fill}
      margin={props.margin ?? 20}
      padding={props.padding}
      gap={props.gap}
      style={props.style}
      modal
      backdrop={props.backdrop ?? "backdrop"}
      backdropClass={props.backdropClass ?? "backdrop-blur-[2px]"}
      clipToContent={props.clipToContent}
      dismissOnBackdrop={allowBackdrop()}
      dismissOnEscape={allowEscape()}
      onDismiss={handleDismiss}
      onKeyDown={props.onKeyDown}
      transition={props.transition ?? defaultModalTransition()}
      layoutId={props.layoutId}
      layoutTransition={props.layoutTransition}
    >
      {props.children}
    </OverlayPanel>
  )
}
