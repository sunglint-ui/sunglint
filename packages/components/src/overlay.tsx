/** @jsxImportSource @sunglint/ui */
import {
  Col, Overlay, Show,
  type BoxStyle, type Child, type ClassList, type ClassValue, type ContainerProps,
  type OverlayAnchor, type OverlayDismissReason, type OverlayPlacement, type OverlayProps,
  type OverlaySide, type PaintColor, type StyleVars, type ViewId, type ViewTransitionProp,
} from "@sunglint/ui"
import { cva } from "@sunglint/tailwind"

export type OverlayPanelVariant = "default" | "modal" | "tooltip" | "unstyled"
export type OverlayPanelAlign = "start" | "center" | "end"

/** Reusable Tailwind class variants for solid elevated overlay panels (`default`, `modal`, `tooltip`). */
export const overlayVariants = cva("", {
  variants: {
    variant: {
      default: "surface-floating rounded-xl",
      modal: "surface-floating",
      tooltip: "bg-text border border-border/20 rounded-lg shadow-md px-2.5 py-1.5",
    },
  },
  defaultVariants: {
    variant: "default",
  },
})

/** Default directional enter/exit transition for anchor-positioned overlays. */
export function anchoredOverlayTransition(
  side: OverlaySide = "bottom",
  distance = 4,
  enterMs = 140,
  exitMs = 100,
): ViewTransitionProp {
  const motion = (() => {
    switch (side) {
      case "top": return { translateY: distance, origin: { x: 0.5, y: 1 } }
      case "left": return { translateX: distance, origin: { x: 1, y: 0.5 } }
      case "right": return { translateX: -distance, origin: { x: 0, y: 0.5 } }
      case "bottom":
      default: return { translateY: -distance, origin: { x: 0.5, y: 0 } }
    }
  })()
  return {
    enter: { opacity: 0, scale: 0.97, translateX: motion.translateX, translateY: motion.translateY },
    exit: { opacity: 0, scale: 0.97, translateX: motion.translateX, translateY: motion.translateY },
    origin: motion.origin,
    enterAnimation: { durationMs: enterMs, easing: "ease-out" },
    exitAnimation: { durationMs: exitMs, easing: "ease-in-out" },
  }
}

export interface OverlayPanelProps {
  id?: ViewId
  open: boolean
  variant?: OverlayPanelVariant
  class?: ClassValue
  classList?: ClassList
  vars?: StyleVars
  placement?: OverlayPlacement | (() => OverlayPlacement)
  anchor?: OverlayAnchor
  side?: OverlaySide
  align?: OverlayPanelAlign
  sideOffset?: number
  width?: number
  maxHeight?: number
  fill?: OverlayProps["fill"]
  margin?: number
  padding?: ContainerProps["padding"]
  gap?: ContainerProps["gap"]
  style?: BoxStyle
  interactive?: boolean
  modal?: boolean
  backdrop?: PaintColor
  backdropClass?: ClassValue
  clipToContent?: boolean
  dismissOnBackdrop?: boolean
  dismissOnEscape?: boolean
  dismissOnBlur?: boolean
  onDismiss?: (reason: OverlayDismissReason) => void
  onKeyDown?: OverlayProps["onKeyDown"]
  onContextMenu?: OverlayProps["onContextMenu"]
  transition?: ViewTransitionProp
  transform?: OverlayProps["transform"]
  opacity?: OverlayProps["opacity"]
  /** Shared-element key: hands off scene-space bounds between a resting host and this overlay panel. */
  layoutId?: string
  /** FLIP layout transition for `layoutId` handoffs and panel bounds updates. */
  layoutTransition?: OverlayProps["layoutTransition"]
  children?: Child
}

/** Shared solid-elevated (`surface-floating`) overlay panel wrapping `@sunglint/ui` `<Overlay>`. */
export function OverlayPanel(props: OverlayPanelProps): Child {
  const variant = (): OverlayPanelVariant => props.variant ?? "default"

  const resolvedClass = (): ClassValue =>
    variant() === "unstyled"
      ? props.class
      : overlayVariants({
          variant: variant() as Exclude<OverlayPanelVariant, "unstyled">,
          class: props.class,
        })

  const resolvedPlacement = (): OverlayPlacement | (() => OverlayPlacement) => {
    if (props.placement !== undefined) return props.placement
    if (props.anchor !== undefined) {
      const anchor = props.anchor
      return () => ({
        kind: "anchor",
        anchor,
        side: props.side ?? "bottom",
        align: props.align ?? "start",
        gap: props.sideOffset ?? 6,
      })
    }
    return { kind: "center" }
  }

  const resolvedTransition = (): ViewTransitionProp | undefined => {
    if (props.transition !== undefined) return props.transition
    if (props.anchor !== undefined) {
      return anchoredOverlayTransition(props.side ?? "bottom", variant() === "tooltip" ? 3 : 4)
    }
    return undefined
  }

  const needsInnerContainer = (): boolean =>
    props.id !== undefined || props.padding !== undefined || props.gap !== undefined

  return (
    <Overlay
      open={props.open}
      class={resolvedClass()}
      vars={props.vars}
      placement={resolvedPlacement()}
      width={props.width}
      maxHeight={props.maxHeight}
      fill={props.fill}
      margin={props.margin}
      interactive={props.interactive}
      modal={props.modal}
      backdrop={props.backdrop}
      backdropClass={props.backdropClass}
      clipToContent={props.clipToContent}
      dismissOnBackdrop={props.dismissOnBackdrop}
      dismissOnEscape={props.dismissOnEscape}
      dismissOnBlur={props.dismissOnBlur}
      onDismiss={props.onDismiss}
      onKeyDown={props.onKeyDown}
      onContextMenu={props.onContextMenu}
      style={props.style}
      transition={resolvedTransition()}
      transform={props.transform}
      opacity={props.opacity}
      layoutId={props.layoutId}
      layoutTransition={props.layoutTransition}
    >
      <Show when={needsInnerContainer()} fallback={props.children}>
        <Col id={props.id} padding={props.padding} gap={props.gap} align="stretch" grow={props.fill === "height" || props.fill === "both" ? 1 : undefined}>
          {props.children}
        </Col>
      </Show>
    </Overlay>
  )
}
