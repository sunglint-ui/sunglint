import type { HostNode } from "../runtime/tree-nodes"
import type { OverlayAnchor, Point, Size, ViewId } from "../runtime/views"
import type {
  DragPayloadItem, DropEffect, DroppedFile, InputModifiers, PointerButton, PointerCursor, PointerInputEvent,
  PointerState, ScrollUnit, ViewInteraction, WheelSampleMeta,
} from "./events"
import type { FocusInteraction } from "./focus"
import type { InteractGestureEvent } from "./interact"
import type { TrackpadGestureSample } from "./trackpad-gesture-session"

export interface PointerTarget {
  readonly id?: ViewId
  readonly anchor?: OverlayAnchor
  readonly interaction: ViewInteraction
  cursorAt?(point: Point): PointerCursor | undefined
  setPressed?(pressed: boolean): void
  acceptsButton(button: PointerButton): boolean
  pointerHandler(button: PointerButton): ((event: PointerInputEvent) => void) | undefined
  /** Focus the target on a primary press and report whether it handled the default focus action. */
  focusOnPress(): boolean
  /** Snapshot the click receivers before the original target receives the raw release. */
  prepareClick(point: Point): ((state: PointerState) => void) | undefined
  allowed(): boolean
  locate(point: Point): Pick<PointerInputEvent, "position" | "size" | "inside">
}

/** An entry along the hit-tested path from leaf to root for touch-scroll and gesture routing. */
export interface HitPathEntry {
  readonly node: HostNode
  readonly isSelection: boolean
  readonly scrollAxis?: "vertical" | "horizontal" | "both"
  readonly scrollBy?: (dx: number, dy: number) => boolean
  readonly dispatchGesture?: (event: InteractGestureEvent) => void
  readonly locate?: (point: Point) => { readonly position: Point; readonly size: Size; readonly inside: boolean }
  readonly allowed: () => boolean
}

export interface DragOverPayload {
  readonly types: readonly string[]
  readonly items: readonly DragPayloadItem[]
}

export interface DropPayload {
  readonly types: readonly string[]
  readonly files: readonly DroppedFile[]
  readonly text?: string
  getData(type: string): string
}

/** Scene queries and dispatch used by the platform input adapters. */
export interface SceneInteraction extends FocusInteraction {
  focusOrder(): HostNode[]
  hitTest(point: Point, mode?: "press" | "hover", button?: PointerButton): PointerTarget | undefined
  hitPath?(point: Point, button?: PointerButton): readonly HitPathEntry[]
  resolveHover?(point?: Point, state?: PointerState, captured?: PointerTarget, emitMove?: boolean): PointerTarget | undefined
  outsidePointerDown(point: Point): boolean
  contextMenuAt(point: Point): boolean
  scroll(point: Point, delta: number | Point, mode: ScrollUnit, state?: PointerState, meta?: WheelSampleMeta): boolean
  trackpadGesture?(sample: TrackpadGestureSample): boolean
  dragOver?(point: Point, payload: DragOverPayload, modifiers?: InputModifiers): DropEffect
  dragLeave?(): void
  dropAt?(point: Point, payload: DropPayload, modifiers?: InputModifiers): boolean
}
