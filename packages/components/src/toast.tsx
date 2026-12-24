/** @jsxImportSource @sunglint/ui */
import {
  Col, For, Overlay, Rect, Row, Show, Text, createEffect, createSignal, onCleanup, useAnnouncer,
  type Child, type ClassList, type ClassValue, type OverlayPlacement, type StyleVars, type ViewId,
} from "@sunglint/ui"
import { cn, cva } from "@sunglint/tailwind"
import { Button } from "./button"
import { motionPresets, resolveMotion, useReducedMotion } from "./motion"
import { PrimitiveButton } from "./primitive/button"

/** Reusable toast notification card variants compiled via `cva`. */
export const toastVariants = cva(
  "p-3.5 items-start gap-2.5 rounded-xl bg-s0 dark:bg-s3 shadow-lg",
  {
    variants: {
      variant: {
        default: "border border-border",
        success: "border border-border",
        warning: "border border-border",
        destructive: "border border-danger",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  },
)

/** Reusable toast title typography variants compiled via `cva`. */
export const toastTitleVariants = cva("text-sm font-medium leading-snug text-text")

/** Reusable toast description typography variants compiled via `cva`. */
export const toastDescriptionVariants = cva("text-xs leading-relaxed text-muted-text")

/** Reusable toast dismiss icon-button variants compiled via `cva`. */
export const toastCloseButtonVariants = cva(
  "size-6 items-center justify-center rounded-md cursor-pointer transition-all duration-150 hover:bg-state-hover active:bg-state-active active:scale-95 focus-visible:ring-2 focus-visible:ring-focus-ring",
)

export type ToastVariant = "default" | "success" | "warning" | "destructive"
export type ToastPosition =
  | "top-left" | "top-center" | "top-right"
  | "bottom-left" | "bottom-center" | "bottom-right"

export interface ToastAction {
  readonly label: string
  readonly onPress: () => void
}

export interface ToastOptions {
  /** Optional stable identifier (replaces any active toast with the same id). */
  readonly id?: string
  /** Primary notification heading (also announced to assistive technologies). */
  readonly title: string
  /** Optional secondary detail line. */
  readonly description?: string
  /** Optional custom renderer replacing the default toast body inside the floating card. */
  readonly content?: (ctx: { readonly item: ToastItem; readonly dismiss: () => void }) => Child
  /** Semantic status tone. Defaults to `"default"`. */
  readonly variant?: ToastVariant
  /** Auto-dismiss timeout in milliseconds. Set `0` or `Infinity` to keep open until dismissed. Defaults to `4000`. */
  readonly durationMs?: number
  /** Optional inline action button (for example, `"Undo"`). */
  readonly action?: ToastAction
  /** Show a manual close button. Defaults to `true`. */
  readonly dismissible?: boolean
  /** Compile-time Tailwind classes overriding the toast card surface, border, or spacing. */
  readonly class?: ClassValue
  /** SolidJS-style conditional Tailwind class map. */
  readonly classList?: ClassList
}

export interface ToastItem extends ToastOptions {
  readonly id: string
  readonly variant: ToastVariant
  readonly durationMs: number
  readonly dismissible: boolean
}

export interface ToasterOptions {
  /** Maximum number of visible toasts in the stack. Defaults to `4`. */
  readonly maxVisible?: number
  /** Default auto-dismiss duration in milliseconds. Defaults to `4000`. */
  readonly defaultDurationMs?: number
}

export interface ToasterController {
  /** Reactive accessor for currently active toasts. */
  readonly toasts: () => readonly ToastItem[]
  /** Enqueue a toast notification and return its id. */
  readonly show: (options: ToastOptions) => string
  readonly success: (title: string, options?: Omit<ToastOptions, "title" | "variant">) => string
  readonly warning: (title: string, options?: Omit<ToastOptions, "title" | "variant">) => string
  readonly error: (title: string, options?: Omit<ToastOptions, "title" | "variant">) => string
  /** Dismiss a single toast by id. */
  readonly dismiss: (id: string) => void
  /** Dismiss all active toasts. */
  readonly dismissAll: () => void
  /** Pause or resume auto-dismiss timers (e.g. while hovered). */
  readonly setPaused: (paused: boolean) => void
}

export interface ToasterProps {
  id?: ViewId
  /** Controller created via `createToaster()`. Defaults to the shared `defaultToaster`. */
  toaster?: ToasterController
  /** Viewport corner or edge where toasts stack. Defaults to `"bottom-right"`. */
  position?: ToastPosition
  /** Toast stack width in CSS pixels. Defaults to `340`. */
  width?: number
  /** Vertical gap between toast cards in CSS pixels. Defaults to `8`. */
  gap?: number
  /** Viewport edge inset in CSS pixels. Defaults to `16`. */
  margin?: number
  /** Keep toasts inside the content viewport instead of out-painting. */
  clipToContent?: boolean
  /** Default compile-time Tailwind classes applied to every toast card rendered by this toaster. */
  class?: ClassValue
  /** SolidJS-style conditional Tailwind class map. */
  classList?: ClassList
  vars?: StyleVars
}

type TimerHandle = unknown
interface TimerHost {
  setTimeout?: (callback: () => void, ms: number) => TimerHandle
  clearTimeout?: (handle: TimerHandle) => void
}

function setTimer(callback: () => void, ms: number): TimerHandle | undefined {
  const host = globalThis as unknown as TimerHost
  if (typeof host.setTimeout === "function") return host.setTimeout(callback, ms)
  return undefined
}

function clearTimer(handle: TimerHandle | undefined): void {
  if (handle === undefined) return
  const host = globalThis as unknown as TimerHost
  host.clearTimeout?.(handle)
}

export function createToaster(options: ToasterOptions = {}): ToasterController {
  const maxVisible = Math.max(1, options.maxVisible ?? 4)
  const defaultDuration = options.defaultDurationMs ?? 4000
  const [list, setList] = createSignal<readonly ToastItem[]>([])
  const timers = new Map<string, TimerHandle>()
  let paused = false
  let counter = 0

  const clearItemTimer = (id: string): void => {
    const handle = timers.get(id)
    if (handle !== undefined) {
      clearTimer(handle)
      timers.delete(id)
    }
  }

  const scheduleDismiss = (item: ToastItem): void => {
    clearItemTimer(item.id)
    if (paused || item.durationMs <= 0 || !Number.isFinite(item.durationMs)) return
    const handle = setTimer(() => {
      timers.delete(item.id)
      dismiss(item.id)
    }, item.durationMs)
    if (handle !== undefined) timers.set(item.id, handle)
  }

  const dismiss = (id: string): void => {
    clearItemTimer(id)
    setList(prev => prev.filter(item => item.id !== id))
  }

  const dismissAll = (): void => {
    for (const handle of timers.values()) clearTimer(handle)
    timers.clear()
    setList([])
  }

  const show = (opts: ToastOptions): string => {
    const id = opts.id ?? `toast-${++counter}`
    const item: ToastItem = {
      ...opts,
      id,
      variant: opts.variant ?? "default",
      durationMs: opts.durationMs ?? defaultDuration,
      dismissible: opts.dismissible ?? true,
    }
    setList(prev => {
      const next = [...prev.filter(existing => existing.id !== id), item]
      if (next.length > maxVisible) {
        const dropped = next.slice(0, next.length - maxVisible)
        for (const old of dropped) clearItemTimer(old.id)
        return next.slice(next.length - maxVisible)
      }
      return next
    })
    scheduleDismiss(item)
    return id
  }

  const setPaused = (nextPaused: boolean): void => {
    if (paused === nextPaused) return
    paused = nextPaused
    if (paused) {
      for (const handle of timers.values()) clearTimer(handle)
      timers.clear()
    } else {
      for (const item of list()) scheduleDismiss(item)
    }
  }

  return {
    toasts: list,
    show,
    success: (title, rest) => show({ ...rest, title, variant: "success" }),
    warning: (title, rest) => show({ ...rest, title, variant: "warning" }),
    error: (title, rest) => show({ ...rest, title, variant: "destructive" }),
    dismiss,
    dismissAll,
    setPaused,
  }
}

/** Shared default toaster controller for global notifications. */
export const defaultToaster: ToasterController = createToaster()

// Overlay `panelContent` clips descendants to `Overlay` bounds; reserve outer bleed
// covering `shadow-lg` (20.5 px X, 10.5 px top + 8 px enter/exit slide, 30.5 px bottom).
const TOAST_SHADOW_BLEED_X = 24
const TOAST_SHADOW_BLEED_TOP = 20
const TOAST_SHADOW_BLEED_BOTTOM = 32

function toastPlacement(position: ToastPosition): OverlayPlacement {
  const [v, h] = position.split("-") as ["top" | "bottom", "left" | "center" | "right"]
  return {
    kind: "viewport",
    vertical: v === "top" ? "start" : "end",
    horizontal: h === "left" ? "start" : h === "center" ? "center" : "end",
  }
}

function ToastStatusIcon(props: { variant: ToastVariant }): Child {
  return (
    <Show when={props.variant !== "default"}>
      <Rect
        class="size-4"
        accessibility={false}
        draw={(canvas, { width, height }) => {
          const cx = width / 2
          const cy = height / 2
          if (props.variant === "success") {
            canvas.drawVector(0, 0, width, height, vector => {
              vector.beginPath()
              vector.arc(cx, cy, 6.2, 0, Math.PI * 2)
              vector.stroke("success", { width: 1.4 })
              vector.beginPath()
              vector.moveTo(cx - 2.6, cy + 0.2)
              vector.lineTo(cx - 0.6, cy + 2.2)
              vector.lineTo(cx + 3, cy - 2)
              vector.stroke("success", { width: 1.4, cap: "round", join: "round" })
            })
          } else if (props.variant === "warning") {
            canvas.drawVector(0, 0, width, height, vector => {
              vector.beginPath()
              vector.moveTo(cx, 2)
              vector.lineTo(width - 1.8, height - 2.4)
              vector.lineTo(1.8, height - 2.4)
              vector.closePath()
              vector.stroke("warning", { width: 1.4, join: "round" })
              vector.beginPath()
              vector.moveTo(cx, 6.4)
              vector.lineTo(cx, 9.6)
              vector.moveTo(cx, 11.7)
              vector.lineTo(cx, 11.9)
              vector.stroke("warning", { width: 1.5, cap: "round" })
            })
          } else if (props.variant === "destructive") {
            canvas.drawVector(0, 0, width, height, vector => {
              vector.beginPath()
              vector.arc(cx, cy, 6.2, 0, Math.PI * 2)
              vector.stroke("danger", { width: 1.4 })
              vector.beginPath()
              vector.moveTo(cx, 4.8)
              vector.lineTo(cx, 8.6)
              vector.moveTo(cx, 11)
              vector.lineTo(cx, 11.2)
              vector.stroke("danger", { width: 1.5, cap: "round" })
            })
          }
        }}
      />
    </Show>
  )
}

export function Toaster(props: ToasterProps): Child {
  const reduced = useReducedMotion()
  const announcer = useAnnouncer()
  const controller = () => props.toaster ?? defaultToaster
  const position = (): ToastPosition => props.position ?? "bottom-right"
  const isTop = () => position().startsWith("top")
  const cardWidth = () => props.width ?? 340
  const edgeMargin = () => Math.max(0, props.margin ?? 16)
  const overlayPadding = () => {
    const pos = position()
    const m = edgeMargin()
    return {
      top: pos.startsWith("top") ? Math.max(m, TOAST_SHADOW_BLEED_TOP) : TOAST_SHADOW_BLEED_TOP,
      right: pos.endsWith("right") ? Math.max(m, TOAST_SHADOW_BLEED_X) : TOAST_SHADOW_BLEED_X,
      bottom: pos.startsWith("bottom") ? Math.max(m, TOAST_SHADOW_BLEED_BOTTOM) : TOAST_SHADOW_BLEED_BOTTOM,
      left: pos.endsWith("left") ? Math.max(m, TOAST_SHADOW_BLEED_X) : TOAST_SHADOW_BLEED_X,
    }
  }

  const announced = new Set<string>()
  createEffect(() => {
    const active = controller().toasts()
    const currentIds = new Set<string>()
    for (let i = 0; i < active.length; i++) {
      const item = active[i]
      currentIds.add(item.id)
      if (!announced.has(item.id)) {
        announced.add(item.id)
        const text = item.description ? `${item.title}. ${item.description}` : item.title
        announcer(text, item.variant === "destructive" ? "assertive" : "polite")
      }
    }
    for (const id of announced) {
      if (!currentIds.has(id)) announced.delete(id)
    }
  })

  onCleanup(() => {
    controller().setPaused(false)
  })

  return (
    <Overlay
      open={controller().toasts().length > 0}
      placement={() => toastPlacement(position())}
      width={cardWidth() + overlayPadding().left + overlayPadding().right}
      margin={0}
      clipToContent={props.clipToContent}
    >
      <Col
        id={props.id}
        padding={overlayPadding()}
        gap={props.gap ?? 8}
        pointerEvents="box-none"
        onPointerEnter={() => controller().setPaused(true)}
        onPointerLeave={() => controller().setPaused(false)}
      >
        <For
          each={controller().toasts()}
          itemKey={item => item.id}
          transition={{
            enter: { opacity: 0, translateY: isTop() ? -8 : 8, scale: 0.97 },
            exit: { opacity: 0, translateY: isTop() ? -8 : 8, scale: 0.97 },
            enterAnimation: resolveMotion(motionPresets.panel, reduced()),
            exitAnimation: resolveMotion(motionPresets.exit, reduced()),
          }}
        >
          {item => {
            const close = () => controller().dismiss(item.id)
            return (
              <Row
                layoutTransition={resolveMotion(motionPresets.panel, reduced())}
                class={cn(toastVariants({ variant: item.variant }), props.class, item.class)}
                vars={props.vars}
              >
                <Show
                  when={item.content === undefined}
                  fallback={item.content?.({ item, dismiss: close })}
                >
                  <Show when={item.variant !== "default"}>
                    <Col class="pt-0.5">
                      <ToastStatusIcon variant={item.variant} />
                    </Col>
                  </Show>

                  <Col grow={1} class="gap-0.5">
                    <Text text={item.title} class={toastTitleVariants()} />
                    <Show when={item.description !== undefined}>
                      <Text text={item.description ?? ""} class={toastDescriptionVariants()} />
                    </Show>
                    <Show when={item.action !== undefined}>
                      <Row class="pt-1.5">
                        <Button
                          size="sm"
                          variant="outline"
                          onPress={() => {
                            item.action?.onPress()
                            close()
                          }}
                        >
                          {item.action?.label ?? ""}
                        </Button>
                      </Row>
                    </Show>
                  </Col>

                  <Show when={item.dismissible}>
                    <PrimitiveButton
                      as={Row}
                      ariaLabel={`Dismiss ${item.title}`}
                      onPress={close}
                      class={toastCloseButtonVariants()}
                    >
                      <Rect
                        class="size-3"
                        accessibility={false}
                        pointerEvents="none"
                        draw={(canvas, { width, height }) => {
                          canvas.drawVector(0, 0, width, height, vector => {
                            vector.beginPath()
                            vector.moveTo(2, 2)
                            vector.lineTo(width - 2, height - 2)
                            vector.moveTo(width - 2, 2)
                            vector.lineTo(2, height - 2)
                            vector.stroke("mutedText", { width: 1.4, cap: "round" })
                          })
                        }}
                      />
                    </PrimitiveButton>
                  </Show>
                </Show>
              </Row>
            )
          }}
        </For>
      </Col>
    </Overlay>
  )
}
