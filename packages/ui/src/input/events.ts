import type { ReadonlySignal } from "../runtime/reactive"
import type { OverlayAnchor, Point, Size, ViewId } from "../runtime/views"

export interface InputModifiers {
  readonly altKey: boolean
  readonly ctrlKey: boolean
  readonly metaKey: boolean
  readonly shiftKey: boolean
}

export interface PointerState extends InputModifiers {
  /** DOM buttons bitmask: primary 1, secondary 2, middle 4. */
  readonly buttons: number
}

export function readPointerState(
  { buttons, altKey = false, ctrlKey = false, metaKey = false, shiftKey = false }: Partial<PointerState>,
  fallbackButtons = 0,
): PointerState {
  return { buttons: buttons ?? fallbackButtons, altKey, ctrlKey, metaKey, shiftKey }
}

export interface KeyInputEvent extends InputModifiers {
  readonly key: string
  readonly repeat: boolean
  readonly defaultPrevented: boolean
  readonly isComposing?: boolean
  preventDefault(): void
  stopPropagation?(): void
}

export interface FocusInputEvent {
  readonly focused: boolean
  readonly focusVisible: boolean
}

export interface ViewInteraction {
  readonly hovered: ReadonlySignal<boolean>
  readonly pressed: ReadonlySignal<boolean>
  readonly focused: ReadonlySignal<boolean>
  readonly focusVisible: ReadonlySignal<boolean>
}

export interface HoverInputEvent extends PointerState {
  /** CSS pixels relative to the view, after accounting for its presentation transform. */
  readonly position: Readonly<Point>
  /** CSS pixels relative to the canvas viewport. */
  readonly canvasPosition: Readonly<Point>
  readonly size: Readonly<Size>
}

/** Input device category for a pointer event. */
export type PointerType = "mouse" | "touch" | "pen"

/** Buttons that can start a pointer capture session. Secondary clicks (2) use onContextMenu. */
export type PointerButton = 0 | 1 | 2 | 3 | 4

export type PointerCursor =
  | "default"
  | "pointer"
  | "text"
  | "grab"
  | "grabbing"
  | "ew-resize"
  | "ns-resize"
  | "nesw-resize"
  | "nwse-resize"
  | "move"
  | "not-allowed"

/** Lifecycle phase for continuous trackpad scroll or gesture streams. */
export type GestureStreamPhase = "mayBegin" | "began" | "changed" | "ended" | "cancelled"

export interface PointerCoalescedSample {
  readonly point: Readonly<Point>
  readonly timestamp: number
}

export interface PointerInputEvent extends HoverInputEvent {
  readonly type: "down" | "move" | "up" | "cancel"
  readonly pointerId: number
  readonly pointerType: PointerType
  readonly isPrimary: boolean
  /** The button that started capture, including on move and cancel. */
  readonly button: PointerButton
  /** Monotonic event timestamp in milliseconds. */
  readonly timestamp: number
  /** Normalized contact pressure in [0, 1]. */
  readonly pressure: number
  /** Pen tilt in degrees along X (-90..90), or 0 for non-pen devices. */
  readonly tiltX: number
  /** Pen tilt in degrees along Y (-90..90), or 0 for non-pen devices. */
  readonly tiltY: number
  readonly inside: boolean
  /** Stays true after the gesture moves past its drag threshold from its starting point. */
  readonly dragThresholdReached: boolean
  /** Cumulative displacement from the press origin in canvas CSS pixels. */
  readonly translation: Readonly<Point>
  /** Incremental displacement since the previous event in canvas CSS pixels. */
  readonly delta: Readonly<Point>
  /** Estimated instantaneous pointer velocity in canvas CSS pixels per second. */
  readonly velocity: Readonly<Point>
  preventDefault(): void
  stopPropagation?(): void
}

export interface ClickTarget {
  readonly id?: ViewId
  readonly anchor?: OverlayAnchor
}

/** A completed primary click, delivered from the press target through its ancestors. */
export interface ClickInputEvent extends InputModifiers {
  readonly target: ClickTarget
  readonly currentTarget: ClickTarget
  /** Local CSS pixels in the current receiver's space. */
  readonly position: Readonly<Point>
  readonly canvasPosition: Readonly<Point>
  readonly size: Readonly<Size>
  stopPropagation(): void
  preventDefault?(): void
}

export interface WheelSampleMeta {
  readonly timestamp?: number
  /** True for pixel-precise trackpad streams; false for notched mouse wheels. */
  readonly precise?: boolean
  /** True when the OS inverts scroll direction (e.g. macOS Natural Scrolling). */
  readonly inverted?: boolean
  /** Direct finger contact phase on continuous trackpads. */
  readonly phase?: GestureStreamPhase
  /** OS inertia phase after fingers lift from a trackpad. */
  readonly momentumPhase?: GestureStreamPhase
}

export interface WheelInputEvent extends HoverInputEvent {
  /** Scroll distance in canvas CSS pixels. */
  readonly deltaX: number
  readonly deltaY: number
  /** Monotonic event timestamp in milliseconds. */
  readonly timestamp: number
  /** True for pixel-precise trackpad streams; false for notched mouse wheels. */
  readonly precise: boolean
  /** True when the OS inverts scroll direction (e.g. macOS Natural Scrolling). */
  readonly inverted: boolean
  /** Direct finger contact phase on continuous trackpads. */
  readonly phase?: GestureStreamPhase
  /** OS inertia phase after fingers lift from a trackpad. */
  readonly momentumPhase?: GestureStreamPhase
  /** Consume distance in CSS px along Y (`number`) or X/Y (`Point`), preventing outer scroll chaining. */
  consume?(used: number | Point): void
  preventDefault?(): void
  stopPropagation?(): void
}

export interface ContextMenuEvent {
  readonly source: "pointer" | "keyboard"
  /** Position in the view's local CSS pixels. */
  readonly position: Readonly<Point>
  /** Position in the canvas viewport's CSS pixels. */
  readonly canvasPosition: Readonly<Point>
  readonly size: Readonly<Size>
  preventDefault?(): void
  stopPropagation?(): void
}

export type ScrollUnit = "pixel" | "line" | "page"

/** Minimal structural byte stream matching browser `ReadableStream<Uint8Array>`. */
export interface DroppedByteStream {
  getReader(): {
    read(): Promise<{ value?: Uint8Array; done: boolean }>
    cancel?(reason?: unknown): Promise<unknown>
    releaseLock?(): void
  }
}

/** Platform-agnostic file handle delivered by Drag & Drop (matches browser `File` and native file bridges). */
export interface DroppedFile {
  readonly name: string
  readonly size: number
  readonly type: string
  /** Native filesystem path on desktop hosts when available. */
  readonly path?: string
  text(): Promise<string>
  arrayBuffer(): Promise<ArrayBuffer>
  stream?(): DroppedByteStream
}

/** Lightweight metadata for dragged items during hover (before drop reveals file contents). */
export interface DragPayloadItem {
  readonly kind: "file" | "string"
  readonly type: string
}

export type DropEffect = "none" | "copy" | "move" | "link"

/** External drag payload entering, moving over, or leaving a view. */
export interface DragOverEvent extends InputModifiers {
  readonly phase: "enter" | "over" | "leave"
  /** Position in the view's local CSS pixels. */
  readonly position: Readonly<Point>
  /** Position in the canvas viewport's CSS pixels. */
  readonly canvasPosition: Readonly<Point>
  readonly size: Readonly<Size>
  /** MIME types advertised by the drag source (e.g. `"Files"`, `"text/plain"`). */
  readonly types: readonly string[]
  /** Item metadata available during dragover. */
  readonly items: readonly DragPayloadItem[]
  /** Accept the drop with the given visual effect (defaults to `"copy"`). */
  accept(effect?: DropEffect): void
  /** Explicitly reject the drop on this view (sets dropEffect to `"none"`). */
  reject(): void
}

/** External drag payload dropped onto a view. */
export interface DropEvent extends InputModifiers {
  /** Position in the view's local CSS pixels. */
  readonly position: Readonly<Point>
  /** Position in the canvas viewport's CSS pixels. */
  readonly canvasPosition: Readonly<Point>
  readonly size: Readonly<Size>
  /** MIME types advertised by the drag source. */
  readonly types: readonly string[]
  /** Dropped files (empty when only text or custom MIME data was dropped). */
  readonly files: readonly DroppedFile[]
  /** Plain text payload when present (`text/plain`). */
  readonly text?: string
  /** Read arbitrary MIME string data (`""` if absent). */
  getData(type: string): string
  preventDefault(): void
}
