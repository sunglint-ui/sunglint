import type { AccessibilityCurrent, AccessibilityRole, AccessibilityValue, LiveRegionPoliteness } from "../runtime/accessibility"
import type { Bounds, Point, Size } from "../runtime/views"
import type {
  ClickInputEvent,
  ContextMenuEvent,
  DragOverEvent,
  DropEvent,
  FocusInputEvent,
  HoverInputEvent,
  InputModifiers,
  KeyInputEvent,
  PointerButton,
  PointerCursor,
  PointerInputEvent,
  WheelInputEvent,
} from "./events"

export const SUB_POINTER_DOWN = 1 << 0
export const SUB_POINTER_MOVE = 1 << 1
export const SUB_POINTER_UP = 1 << 2
export const SUB_POINTER_CANCEL = 1 << 3
export const SUB_POINTER_ENTER = 1 << 4
export const SUB_POINTER_LEAVE = 1 << 5
export const SUB_CLICK = 1 << 6
export const SUB_CONTEXT_MENU = 1 << 7
export const SUB_KEY_DOWN = 1 << 8
export const SUB_KEY_UP = 1 << 9
export const SUB_FOCUS = 1 << 10
export const SUB_BLUR = 1 << 11
export const SUB_WHEEL = 1 << 12
export const SUB_DRAG_OVER = 1 << 13
export const SUB_DROP = 1 << 14
export const SUB_GESTURE = 1 << 15
export const SUB_FOCUS_IN = 1 << 16
export const SUB_FOCUS_OUT = 1 << 17

export interface InteractAriaSpec {
  readonly role?: AccessibilityRole | string
  readonly label?: string
  readonly checked?: boolean | "mixed"
  readonly selected?: boolean
  readonly expanded?: boolean
  readonly current?: AccessibilityCurrent
  readonly orientation?: "horizontal" | "vertical"
  readonly level?: number
  readonly valuemin?: number
  readonly valuemax?: number
  readonly valuenow?: number
  readonly valuetext?: string
  readonly step?: number
  readonly disabled?: boolean
  readonly liveRegion?: LiveRegionPoliteness
  readonly onPress?: () => void
  /** Semantic accessibility sugar for `expand` / `collapse` actions (falls back to `onPress` when omitted). */
  readonly onExpand?: (expanded: boolean) => void
  readonly onSetValue?: (value: AccessibilityValue) => void
  readonly onAdjust?: (direction: -1 | 1) => void
}

export interface InteractGestureEvent extends InputModifiers {
  readonly kind: "pinch" | "rotate" | "smartMagnify"
  readonly phase: "start" | "change" | "end" | "cancel"
  readonly source: "trackpad" | "touch" | "wheel"
  readonly timestamp: number
  /** Cumulative scale multiplier starting at `1.0`. */
  readonly scale: number
  /** Incremental scale delta for this sample. */
  readonly deltaScale: number
  /** Cumulative clockwise rotation in radians starting at `0`. */
  readonly rotation: number
  /** Incremental clockwise rotation in radians for this sample. */
  readonly deltaRotation: number
  /** Scale or angular velocity in units per second. */
  readonly velocity: number
  /** Focal point in local view CSS pixels. */
  readonly position: Readonly<Point>
  /** Focal point in canvas CSS pixels. */
  readonly focalPoint: Readonly<Point>
  readonly size: Readonly<Size>
}

export interface InteractionEventMap {
  readonly pointerdown: PointerInputEvent
  readonly pointermove: PointerInputEvent
  readonly pointerup: PointerInputEvent
  readonly pointercancel: PointerInputEvent
  readonly pointerenter: HoverInputEvent
  readonly pointerleave: HoverInputEvent
  readonly click: ClickInputEvent
  readonly contextmenu: ContextMenuEvent
  readonly keydown: KeyInputEvent
  readonly keyup: KeyInputEvent
  readonly focus: FocusInputEvent
  readonly blur: FocusInputEvent
  readonly focusin: FocusInputEvent
  readonly focusout: FocusInputEvent
  readonly wheel: WheelInputEvent
  readonly dragover: DragOverEvent
  readonly drop: DropEvent
  readonly gesture: InteractGestureEvent
}

export type InteractionEventType = keyof InteractionEventMap

export const EVENT_SUB_BIT: Readonly<Record<InteractionEventType, number>> = {
  pointerdown: SUB_POINTER_DOWN,
  pointermove: SUB_POINTER_MOVE,
  pointerup: SUB_POINTER_UP,
  pointercancel: SUB_POINTER_CANCEL,
  pointerenter: SUB_POINTER_ENTER,
  pointerleave: SUB_POINTER_LEAVE,
  click: SUB_CLICK,
  contextmenu: SUB_CONTEXT_MENU,
  keydown: SUB_KEY_DOWN,
  keyup: SUB_KEY_UP,
  focus: SUB_FOCUS,
  blur: SUB_BLUR,
  focusin: SUB_FOCUS_IN,
  focusout: SUB_FOCUS_OUT,
  wheel: SUB_WHEEL,
  dragover: SUB_DRAG_OVER,
  drop: SUB_DROP,
  gesture: SUB_GESTURE,
}

export interface SubscribePointerOptions {
  /** Accepted pointer buttons for `pointerdown` capture (defaults to `[0]`). */
  readonly buttons?: readonly (PointerButton | 2)[]
}

export interface InteractionTarget {
  /** Subscribe strictly to a required input event channel; calling the returned cleanup unsubscribes immediately. */
  on<K extends InteractionEventType>(
    type: K,
    listener: (event: InteractionEventMap[K]) => void,
    options?: K extends "pointerdown" ? SubscribePointerOptions : undefined,
  ): () => void
  /** Request logical keyboard/pointer focus on this host view. */
  focus(origin?: "pointer" | "keyboard"): boolean
  /** Release logical focus if currently held by this host view. */
  blur(): void
  /** Read current world bounds in scene CSS pixels. */
  bounds(): Readonly<Bounds>
  /** Optional cursor sync hook when `props.cursor` is not explicitly specified. */
  setCursor?(cursor: PointerCursor | undefined): void
  /** Optional semantic accessibility sync hook when `props.accessibility` is not explicitly specified. */
  setAria?(spec: InteractAriaSpec | undefined): void
  readonly isNativeInteractive?: boolean
}

export type InteractCleanup = void | (() => void) | readonly (void | (() => void))[]
export type InteractSubscriber = (target: InteractionTarget) => InteractCleanup

export interface InteractController {
  connect(target: InteractionTarget): () => void
}

export type Interactable = InteractSubscriber | InteractController

export type InteractInput =
  | Interactable
  | false
  | null
  | undefined
  | readonly InteractInput[]

function runCleanup(cleanup: InteractCleanup): void {
  if (!cleanup) return
  if (typeof cleanup === "function") {
    cleanup()
    return
  }
  for (let i = cleanup.length - 1; i >= 0; i--) {
    const fn = cleanup[i]
    if (typeof fn === "function") fn()
  }
}

/** Identity helper for typing inline `interact((target) => ...)` subscribers on Sunglint host views. */
export function interact(subscriber: InteractSubscriber): InteractSubscriber {
  return subscriber
}

/** Compose multiple `Interactable` controllers/subscribers into a single deterministic `InteractController`. */
export function composeInteract(...inputs: readonly InteractInput[]): InteractController {
  return {
    connect(target: InteractionTarget): () => void {
      return connectInteract(target, inputs)
    },
  }
}

function flattenInteractInputs(input: InteractInput, out: Interactable[]): void {
  if (!input) return
  if (Array.isArray(input)) {
    for (const item of input) flattenInteractInputs(item, out)
    return
  }
  out.push(input as Interactable)
}

/** Attach one or more `Interactable` subscribers/controllers to an `InteractionTarget` in order. */
export function connectInteract(target: InteractionTarget, input: InteractInput): () => void {
  const items: Interactable[] = []
  flattenInteractInputs(input, items)
  if (items.length === 0) return () => {}

  const cleanups: Array<() => void> = []
  for (const item of items) {
    if (typeof item === "function") {
      const res = item(target)
      if (res) cleanups.push(() => runCleanup(res))
    } else if (item && typeof item.connect === "function") {
      cleanups.push(item.connect(target))
    }
  }

  let disposed = false
  return () => {
    if (disposed) return
    disposed = true
    for (let i = cleanups.length - 1; i >= 0; i--) {
      cleanups[i]()
    }
  }
}
