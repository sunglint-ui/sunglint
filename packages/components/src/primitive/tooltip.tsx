/** @jsxImportSource @sunglint/ui */
import {
  Overlay, Row,
  createContext, createOverlayAnchor, createSignal, interact, onCleanup, splitProps,
  useAnnouncer, useContext,
  type Child, type ClassList, type ClassValue, type InteractInput, type OverlayAnchor,
  type OverlayPlacement, type OverlayProps, type OverlaySide, type StyleVars, type ViewTransitionProp,
} from "@sunglint/ui"
import { createGraceTimer } from "../interact-hooks"
import {
  renderPolymorphicHost,
  type InteractiveHostComponent,
  type PolymorphicPrimitiveProps,
} from "./host"

type TimerHandle = unknown
interface TimerHost {
  setTimeout?: (callback: () => void, ms: number) => TimerHandle
  clearTimeout?: (handle: TimerHandle) => void
}

/** Shared warm-up timestamp across sibling tooltips so rapid pointer sweeps skip delayMs. */
let lastTooltipClosedAt = -Infinity

/** Reset module-level tooltip warm-up state (useful for deterministic tests). */
export function resetTooltipWarmup(): void {
  lastTooltipClosedAt = -Infinity
}

export interface UseTooltipOptions {
  readonly open?: () => boolean
  readonly isOpenControlled?: () => boolean
  readonly defaultOpen?: boolean
  readonly onOpenChange?: (open: boolean) => void
  readonly disabled?: () => boolean
  /** Hover open delay in ms (default `300`). Skipped automatically during sibling warm-up. */
  readonly delayMs?: () => number
  /** Grace window before closing on pointer leave (default `0`). */
  readonly closeDelayMs?: () => number
  /** Warm-up skip-delay window in ms after another tooltip closes (default `350`). Set `0` to disable. */
  readonly skipDelayMs?: () => number
  /** Text announced politely to screen readers when the tooltip opens via keyboard focus. */
  readonly announceText?: () => string | undefined
}

export interface TooltipController {
  readonly anchor: OverlayAnchor
  readonly open: () => boolean
  readonly disabled: () => boolean
  readonly openNow: (source?: "pointer" | "focus" | "programmatic") => void
  readonly scheduleOpen: () => void
  readonly closeNow: () => void
  readonly scheduleClose: () => void
  readonly cancelPending: () => void
  readonly triggerInteract: InteractInput
}

/**
 * Headless Tooltip controller with shared warm-up/skip-delay across sibling tooltips,
 * `createGraceTimer` close grace, Escape/click dismissal, and keyboard focus live announcements.
 */
export function useTooltip(options: UseTooltipOptions = {}): TooltipController {
  const anchor = createOverlayAnchor()
  const announcer = useAnnouncer()
  const [internalOpen, setInternalOpen] = createSignal(Boolean(options.defaultOpen))

  const timerHost = globalThis as unknown as TimerHost
  let openTimer: TimerHandle | undefined

  const isDisabled = () => Boolean(options.disabled?.())
  const isControlled = () => Boolean(options.isOpenControlled?.())
  const isOpen = () => !isDisabled() && (isControlled() ? Boolean(options.open?.()) : internalOpen())

  const clearOpenTimer = (): void => {
    if (openTimer !== undefined) {
      timerHost.clearTimeout?.(openTimer)
      openTimer = undefined
    }
  }

  const commitOpen = (next: boolean, source: "pointer" | "focus" | "programmatic" = "programmatic"): void => {
    const prev = isOpen()
    if (!next && prev) {
      lastTooltipClosedAt = Date.now()
    }
    if (!isControlled()) setInternalOpen(next)
    if (next !== prev) {
      options.onOpenChange?.(next)
      if (next && source === "focus") {
        const text = options.announceText?.()
        if (text) announcer(text, "polite")
      }
    }
  }

  const closeGrace = createGraceTimer({
    delayMs: () => Math.max(0, options.closeDelayMs?.() ?? 0),
    onExpire: () => commitOpen(false, "pointer"),
  })

  const cancelPending = (): void => {
    clearOpenTimer()
    closeGrace.cancel()
  }

  const openNow = (source: "pointer" | "focus" | "programmatic" = "programmatic"): void => {
    cancelPending()
    if (isDisabled()) return
    commitOpen(true, source)
  }

  const scheduleOpen = (): void => {
    if (isDisabled()) return
    closeGrace.cancel()
    if (isOpen()) return
    clearOpenTimer()
    const baseDelay = Math.max(0, options.delayMs?.() ?? 300)
    const skipWindow = Math.max(0, options.skipDelayMs?.() ?? 350)
    const warm = skipWindow > 0 && Date.now() - lastTooltipClosedAt <= skipWindow
    const delay = warm ? 0 : baseDelay
    if (delay === 0 || typeof timerHost.setTimeout !== "function") {
      commitOpen(true, "pointer")
      return
    }
    openTimer = timerHost.setTimeout(() => {
      openTimer = undefined
      if (!isDisabled()) commitOpen(true, "pointer")
    }, delay)
  }

  const closeNow = (): void => {
    cancelPending()
    commitOpen(false, "programmatic")
  }

  const scheduleClose = (): void => {
    clearOpenTimer()
    if (!isOpen()) return
    const closeDelay = Math.max(0, options.closeDelayMs?.() ?? 0)
    if (closeDelay === 0) {
      commitOpen(false, "pointer")
      return
    }
    closeGrace.leave()
  }

  onCleanup(() => {
    clearOpenTimer()
    closeGrace.cancel()
  })

  const triggerInteract = interact((target) => {
    const offEnter = target.on("pointerenter", () => scheduleOpen())
    const offLeave = target.on("pointerleave", () => scheduleClose())
    const offDown = target.on("pointerdown", () => closeNow())
    const offClick = target.on("click", () => closeNow())
    const offFocusIn = target.on("focusin", () => openNow("focus"))
    const offFocusOut = target.on("focusout", () => closeNow())
    return () => {
      offEnter()
      offLeave()
      offDown()
      offClick()
      offFocusIn()
      offFocusOut()
    }
  })

  return {
    anchor,
    open: isOpen,
    disabled: isDisabled,
    openNow,
    scheduleOpen,
    closeNow,
    scheduleClose,
    cancelPending,
    triggerInteract,
  }
}

const PrimitiveTooltipContext = createContext<TooltipController | null>(null)

export interface PrimitiveTooltipProps {
  /** Optional external controller created via `useTooltip()`. */
  readonly controller?: TooltipController
  readonly open?: boolean
  readonly defaultOpen?: boolean
  readonly onOpenChange?: (open: boolean) => void
  readonly disabled?: boolean
  readonly delayMs?: number
  readonly closeDelayMs?: number
  readonly skipDelayMs?: number
  readonly announceText?: string
  readonly children?: Child | ((controller: TooltipController) => Child)
}

function PrimitiveTooltipRoot(props: PrimitiveTooltipProps): Child {
  const ctrl = props.controller ?? useTooltip({
    open: () => Boolean(props.open),
    isOpenControlled: () => props.open !== undefined,
    defaultOpen: props.defaultOpen,
    onOpenChange: next => props.onOpenChange?.(next),
    disabled: () => Boolean(props.disabled),
    delayMs: () => props.delayMs ?? 300,
    closeDelayMs: () => props.closeDelayMs ?? 0,
    skipDelayMs: () => props.skipDelayMs ?? 350,
    announceText: () => props.announceText,
  })

  return (
    <PrimitiveTooltipContext.Provider value={ctrl}>
      {(() => {
        const raw = props.children
        return typeof raw === "function" ? raw(ctrl) : raw
      })()}
    </PrimitiveTooltipContext.Provider>
  )
}

export interface PrimitiveTooltipTriggerRenderState {
  readonly open: boolean
  readonly disabled: boolean
}

export type PrimitiveTooltipTriggerProps<As extends InteractiveHostComponent = typeof Row> =
  PolymorphicPrimitiveProps<Record<never, never>, As, PrimitiveTooltipTriggerRenderState>

/** Anchored trigger wrapper attaching hover/focus/Escape tooltip listeners and `anchorRef`. */
export function PrimitiveTooltipTrigger<As extends InteractiveHostComponent = typeof Row>(
  props: PrimitiveTooltipTriggerProps<As>,
): Child {
  const ctx = useContext(PrimitiveTooltipContext)
  if (!ctx) throw new Error("<Primitive.Tooltip.Trigger> must be rendered inside <Primitive.Tooltip>.")

  const [own, rest] = splitProps(props as Record<string, unknown>, ["as", "children"])
  const renderState: PrimitiveTooltipTriggerRenderState = {
    get open() { return ctx.open() },
    get disabled() { return ctx.disabled() },
  }

  return renderPolymorphicHost(
    own.as as InteractiveHostComponent | undefined,
    Row,
    rest,
    ctx.triggerInteract,
    () => own.children,
    renderState,
    { anchorRef: ctx.anchor },
  )
}

export interface PrimitiveTooltipContentProps {
  readonly side?: OverlaySide
  readonly align?: "start" | "center" | "end"
  readonly sideOffset?: number
  readonly placement?: OverlayPlacement | (() => OverlayPlacement)
  readonly transition?: ViewTransitionProp
  readonly class?: ClassValue
  readonly classList?: ClassList
  readonly vars?: StyleVars
  readonly style?: OverlayProps["style"]
  readonly children?: Child
}

/** Headless non-interactive anchored tooltip overlay panel. */
export function PrimitiveTooltipContent(props: PrimitiveTooltipContentProps): Child {
  const ctx = useContext(PrimitiveTooltipContext)
  if (!ctx) throw new Error("<Primitive.Tooltip.Content> must be rendered inside <Primitive.Tooltip>.")

  const resolvedPlacement = (): OverlayPlacement | (() => OverlayPlacement) => {
    if (props.placement !== undefined) return props.placement
    return () => ({
      kind: "anchor",
      anchor: ctx.anchor,
      side: props.side ?? "top",
      align: props.align ?? "center",
      gap: props.sideOffset ?? 6,
    })
  }

  return (
    <Overlay
      open={ctx.open()}
      placement={resolvedPlacement()}
      interactive={false}
      dismissOnBackdrop={false}
      dismissOnBlur={false}
      dismissOnEscape={true}
      onDismiss={() => ctx.closeNow()}
      class={props.class}
      vars={props.vars}
      style={props.style}
      transition={props.transition}
    >
      {props.children}
    </Overlay>
  )
}

export const PrimitiveTooltip = Object.assign(PrimitiveTooltipRoot, {
  Trigger: PrimitiveTooltipTrigger,
  Content: PrimitiveTooltipContent,
})
