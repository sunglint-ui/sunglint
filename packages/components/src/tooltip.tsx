/** @jsxImportSource @sunglint/ui */
import {
  Row, Text, createSignal, untracked,
  type Child, type ClassList, type ClassValue, type OverlaySide, type StyleVars, type ViewId,
} from "@sunglint/ui"
import { cva } from "@sunglint/tailwind"
import { renderMenuChildren } from "./dropdown-menu"
import { useReducedMotion } from "./motion"
import { OverlayPanel, anchoredOverlayTransition, type OverlayPanelVariant } from "./overlay"
import { useTooltip } from "./primitive/tooltip"

/** Reusable tooltip text typography variants compiled via `cva`. */
export const tooltipTextVariants = cva("text-xs font-medium leading-tight text-surface")

export type TooltipSide = OverlaySide
export type TooltipAlign = "start" | "center" | "end"
export type TooltipChild = string | number | Child | (() => TooltipChild) | readonly TooltipChild[]

export interface TooltipProps {
  id?: ViewId
  /** Visual preset (`"tooltip"` or `"unstyled"` for headless styling via `class`). Defaults to `"tooltip"`. */
  variant?: Extract<OverlayPanelVariant, "tooltip" | "unstyled">
  /** Compile-time Tailwind classes overriding the tooltip surface, border, radius, shadow, or padding. */
  class?: ClassValue
  /** SolidJS-style conditional Tailwind class map. */
  classList?: ClassList
  vars?: StyleVars
  /** Tooltip text or composable rich content (e.g. strings, `<Row>`, `<Kbd>`). */
  content: TooltipChild
  /** Preferred side relative to the trigger. Auto-flips near viewport edges. Defaults to `"top"`. */
  side?: TooltipSide
  /** Cross-axis alignment relative to the trigger. Defaults to `"center"`. */
  align?: TooltipAlign
  /** Gap between trigger and tooltip in CSS pixels. Defaults to `6`. */
  gap?: number
  /** Hover open delay in milliseconds. Defaults to `300`. Set `0` for immediate display. */
  delayMs?: number
  /** Hover close delay in milliseconds. Defaults to `0`. */
  closeDelayMs?: number
  /** Warm-up window in milliseconds during which sibling tooltips open immediately. Defaults to `350`. */
  skipDelayMs?: number
  /** Optional controlled visibility override. */
  open?: boolean
  /** Invoked whenever the uncontrolled visibility changes. */
  onOpenChange?: (open: boolean) => void
  /** Disable tooltip display entirely. */
  disabled?: boolean
  /** Maximum tooltip width in CSS pixels. Defaults to `260`. */
  maxWidth?: number
  /** Keep the tooltip inside the content viewport instead of out-painting. */
  clipToContent?: boolean
  /** Trigger element(s) wrapped by this tooltip. */
  children: Child
}

export function Tooltip(props: TooltipProps): Child {
  const reduced = useReducedMotion()
  const [inferredText, setInferredText] = createSignal<string | undefined>(undefined)

  const ctrl = useTooltip({
    open: () => Boolean(props.open),
    isOpenControlled: () => "open" in props && props.open !== undefined,
    onOpenChange: next => props.onOpenChange?.(next),
    disabled: () => Boolean(props.disabled),
    delayMs: () => props.delayMs ?? 300,
    closeDelayMs: () => props.closeDelayMs ?? 0,
    skipDelayMs: () => props.skipDelayMs ?? 350,
    announceText: inferredText,
  })

  const side = (): TooltipSide => props.side ?? "top"
  const align = (): TooltipAlign => props.align ?? "center"
  const gap = () => props.gap ?? 6

  return (
    <>
      <Row
        id={props.id}
        anchorRef={ctrl.anchor}
        interact={ctrl.triggerInteract}
      >
        {props.children}
      </Row>

      <OverlayPanel
        open={ctrl.open()}
        variant={props.variant ?? "tooltip"}
        class={props.class}
        vars={props.vars}
        interactive={false}
        dismissOnEscape
        onDismiss={() => ctrl.closeNow()}
        anchor={ctrl.anchor}
        side={side()}
        align={align()}
        sideOffset={gap()}
        clipToContent={props.clipToContent}
        transition={reduced()
          ? { enter: { opacity: 0 }, exit: { opacity: 0 }, enterAnimation: { durationMs: 0 }, exitAnimation: { durationMs: 0 } }
          : anchoredOverlayTransition(side(), 3, 110, 80)}
      >
        <Row maxWidth={props.maxWidth ?? 260} class="items-center gap-2">
          {() =>
            renderMenuChildren(
              () => props.content,
              text => <Text text={text} class={tooltipTextVariants()} />,
              next => {
                const val = next.length > 0 ? next : undefined
                if (untracked(inferredText) !== val) setInferredText(val)
              },
            )
          }
        </Row>
      </OverlayPanel>
    </>
  )
}
