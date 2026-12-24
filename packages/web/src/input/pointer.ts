import type { DragPayloadItem, DroppedFile, InputModifiers, Point, PointerButton, PointerCursor, PointerType } from "@sunglint/ui"
import {
  PointerSession, readPointerState, type PointerCoalescedSample, type PointerSample, type PointerTarget, type SceneInteraction,
} from "@sunglint/ui/host"
import type { WebOverlaySurface } from "../host/overlay-surface"

const pointerEvents = ["pointerdown", "pointermove", "pointerup", "pointercancel", "pointerleave", "lostpointercapture"] as const
export const cursorProperty = "--sunglint-cursor"

function normalizePointerType(value: string): PointerType {
  return value === "touch" || value === "pen" ? value : "mouse"
}

function toPointerButton(button: number): PointerButton | undefined {
  return button === 0 || button === 1 || button === 3 || button === 4 ? button : undefined
}

function buttonMask(button: PointerButton): number {
  return button === 0 ? 1 : button === 1 ? 4 : button === 3 ? 8 : 16
}

export class PointerInput {
  private readonly listeners = new AbortController()
  private readonly session: PointerSession
  private hoverClient?: Point
  private previousCursor?: { value: string; priority: string }
  private cursor?: PointerCursor
  private wheelOwnedUntil = -Infinity

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly scene: Pick<
      SceneInteraction,
      "hitTest" | "hitPath" | "outsidePointerDown" | "contextMenuAt" | "scroll" | "resolveHover" | "dragOver" | "dragLeave" | "dropAt"
    >,
    private readonly fail: (error: unknown) => void,
    private readonly accessibilityRoot?: HTMLElement,
    clearFocus?: () => void,
    private readonly overlay?: WebOverlaySurface,
  ) {
    this.session = new PointerSession(scene, {
      contains: point => this.inside(point),
      clearFocus,
      setCursor: cursor => this.setCursor(cursor),
      capturePointer: pointerId => this.capturePointer(pointerId),
      releasePointer: pointerId => {
        if (canvas.hasPointerCapture(pointerId)) canvas.releasePointerCapture(pointerId)
      },
    })
    this.accessibilityRoot?.style?.setProperty?.(cursorProperty, "default")
    this.overlay?.root.style?.setProperty?.(cursorProperty, "default")
    for (const element of [canvas, accessibilityRoot, overlay?.root]) {
      if (!element) continue
      for (const type of pointerEvents) element.addEventListener(type, this.onPointer, { signal: this.listeners.signal })
      element.addEventListener("wheel", this.onWheel, { passive: false, signal: this.listeners.signal })
      element.addEventListener("contextmenu", this.onContextMenu, { signal: this.listeners.signal })
      element.addEventListener("dragenter", this.onDragOver, { signal: this.listeners.signal })
      element.addEventListener("dragover", this.onDragOver, { signal: this.listeners.signal })
      element.addEventListener("dragleave", this.onDragLeave, { signal: this.listeners.signal })
      element.addEventListener("drop", this.onDrop, { signal: this.listeners.signal })
    }
    if (overlay) canvas.ownerDocument.addEventListener("pointerdown", this.onOutsidePointer, {
      capture: true, signal: this.listeners.signal,
    })
  }

  reconcile(hitTestChanged: boolean): void {
    const point = hitTestChanged && this.hoverClient ? this.toCanvas(this.hoverClient) : undefined
    this.session.reconcile(hitTestChanged, point)
  }

  removeTarget(target: PointerTarget): void { this.session.removeTarget(target) }

  dispose(): void {
    this.listeners.abort()
    this.session.dispose()
    this.accessibilityRoot?.style?.removeProperty?.(cursorProperty)
    this.overlay?.root.style?.removeProperty?.(cursorProperty)
  }

  private readonly onPointer = (event: PointerEvent): void => {
    try {
      this.handle(event)
    } catch (error) {
      this.fail(error)
    }
  }

  private readonly onOutsidePointer = (event: PointerEvent): void => {
    if (!this.overlay?.dismissOnOutside || event.defaultPrevented || !event.isPrimary ||
        this.isSurface(event.target) || toPointerButton(event.button) === undefined) return
    try {
      this.scene.outsidePointerDown(this.toCanvas({ x: event.clientX, y: event.clientY }))
    } catch (error) {
      this.fail(error)
    }
  }

  private readonly onWheel = (event: WheelEvent): void => {
    if (event.defaultPrevented) return
    if (!event.cancelable && event.timeStamp > this.wheelOwnedUntil) return
    try {
      const point = this.toCanvas({ x: event.clientX, y: event.clientY })
      const deltaMode = event.deltaMode
      const mode = deltaMode === WheelEvent.DOM_DELTA_LINE ? "line" : deltaMode === WheelEvent.DOM_DELTA_PAGE ? "page" : "pixel"
      const { deltaX, deltaY, shiftKey } = event
      const delta = shiftKey && deltaX === 0 ? { x: deltaY, y: 0 } : { x: deltaX, y: deltaY }
      const precise = mode === "pixel" && (!Number.isInteger(deltaX) || !Number.isInteger(deltaY) ||
        Math.max(Math.abs(deltaX), Math.abs(deltaY)) < 48)
      if (this.inside(point) && this.scene.scroll(point, delta, mode, readPointerState(event), {
        timestamp: event.timeStamp, precise, inverted: false,
      })) {
        if (event.cancelable) {
          event.preventDefault()
          this.wheelOwnedUntil = event.timeStamp + 400
        } else {
          this.wheelOwnedUntil = event.timeStamp + 200
        }
      }
    } catch (error) {
      this.fail(error)
    }
  }

  private readonly onContextMenu = (event: MouseEvent): void => {
    if (event.defaultPrevented) return
    try {
      const point = this.toCanvas({ x: event.clientX, y: event.clientY })
      if (!this.inside(point) || !this.scene.contextMenuAt(point)) return
      event.preventDefault()
      this.session.cancel()
    } catch (error) {
      this.fail(error)
    }
  }

  private readonly onDragOver = (event: DragEvent): void => {
    if (!this.scene.dragOver) return
    try {
      const point = this.toCanvas({ x: event.clientX, y: event.clientY })
      if (!this.inside(point)) {
        this.scene.dragLeave?.()
        return
      }
      const dt = event.dataTransfer
      const types = dt ? Array.from(dt.types) : []
      const items: DragPayloadItem[] = dt?.items
        ? Array.from(dt.items, item => ({ kind: item.kind === "file" ? "file" : "string", type: item.type }))
        : []
      const modifiers: InputModifiers = {
        altKey: event.altKey,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        shiftKey: event.shiftKey,
      }
      const effect = this.scene.dragOver(point, { types, items }, modifiers)
      if (effect !== "none") {
        event.preventDefault()
        if (dt) dt.dropEffect = effect
      }
    } catch (error) {
      this.fail(error)
    }
  }

  private readonly onDragLeave = (event: DragEvent): void => {
    if (!this.scene.dragLeave) return
    try {
      if (this.isSurface(event.relatedTarget)) return
      this.scene.dragLeave()
    } catch (error) {
      this.fail(error)
    }
  }

  private readonly onDrop = (event: DragEvent): void => {
    if (!this.scene.dropAt) return
    try {
      const point = this.toCanvas({ x: event.clientX, y: event.clientY })
      if (!this.inside(point)) {
        this.scene.dragLeave?.()
        return
      }
      const dt = event.dataTransfer
      const types = dt ? Array.from(dt.types) : []
      const files: DroppedFile[] = dt?.files ? Array.from(dt.files) : []
      const rawText = dt?.getData("text/plain") ?? ""
      const text = rawText.length > 0 ? rawText : undefined
      const modifiers: InputModifiers = {
        altKey: event.altKey,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        shiftKey: event.shiftKey,
      }
      const handled = this.scene.dropAt(point, {
        types,
        files,
        text,
        getData: type => dt?.getData(type) ?? "",
      }, modifiers)
      if (handled) event.preventDefault()
    } catch (error) {
      this.fail(error)
    }
  }

  private handle(event: PointerEvent): void {
    const { pointerId, button } = event
    const captured = this.session.hasCapture(pointerId)
    if (event.type === "pointercancel" || event.type === "lostpointercapture") {
      if (captured) {
        this.session.cancel(pointerId)
        if (event.isPrimary) {
          this.hoverClient = undefined
          this.session.leave()
        }
      }
      return
    }
    const pointerType = normalizePointerType(event.pointerType)
    if (!event.isPrimary && !captured && pointerType !== "touch") return
    if (event.type === "pointerleave") {
      if (!event.isPrimary) return
      if (this.isSurface(event.relatedTarget)) return
      this.hoverClient = undefined
      this.session.leave()
      return
    }

    const client = { x: event.clientX, y: event.clientY }
    if (event.isPrimary) this.hoverClient = pointerType === "touch" ? undefined : client
    const bounds = this.canvas.getBoundingClientRect()
    let coalesced: PointerCoalescedSample[] | undefined
    if (event.type === "pointermove" && captured) {
      const earlier = event.getCoalescedEvents?.()
      if (earlier && earlier.length > 0) {
        coalesced = earlier.map(item => ({
          point: this.toCanvas({ x: item.clientX, y: item.clientY }, bounds),
          timestamp: item.timeStamp,
        }))
      }
    }
    const sample: PointerSample = {
      pointerId,
      pointerType,
      isPrimary: event.isPrimary,
      timestamp: event.timeStamp,
      pressure: event.pressure,
      tiltX: event.tiltX,
      tiltY: event.tiltY,
      coalesced,
      point: this.toCanvas(client, bounds),
      state: readPointerState(event),
      hover: event.isPrimary && this.hoverClient !== undefined,
      preventDefault: captured || event.type === "pointerdown" ? () => event.preventDefault() : undefined,
    }
    if (event.type === "pointerdown") {
      const normalized = toPointerButton(button)
      if (normalized !== undefined && !event.defaultPrevented) {
        if (this.session.down(sample, normalized) && normalized !== 0) event.preventDefault()
      }
      return
    }

    const capturedButton = this.session.capturedButtonFor(pointerId)
    // A chorded release can arrive as pointermove while another button stays down.
    const chordReleased = capturedButton !== undefined && button === capturedButton &&
      (sample.state.buttons & buttonMask(capturedButton)) === 0
    if (event.type === "pointerup" || chordReleased) this.session.up(sample, capturedButton ?? 0)
    else this.session.move(sample)
  }

  private capturePointer(pointerId: number): boolean {
    try {
      this.canvas.setPointerCapture(pointerId)
      return true
    } catch (error) {
      if (error instanceof DOMException && error.name === "NotFoundError") return false
      throw error
    }
  }

  private setCursor(cursor?: PointerCursor): void {
    const mirrorCursor = cursor ?? "default"
    this.accessibilityRoot?.style?.setProperty?.(cursorProperty, mirrorCursor)
    this.overlay?.root.style?.setProperty?.(cursorProperty, mirrorCursor)
    const style = this.canvas.style
    if (cursor) {
      this.previousCursor ??= { value: style.cursor, priority: style.getPropertyPriority("cursor") }
      style.cursor = cursor
    } else if (this.previousCursor !== undefined) {
      const { value, priority } = this.previousCursor
      if (style.cursor === this.cursor) style.setProperty("cursor", value, priority)
      this.previousCursor = undefined
    }
    this.cursor = cursor
  }

  private isSurface(target: EventTarget | null): boolean {
    if (!target) return false
    return target === this.canvas || target === this.accessibilityRoot || target === this.overlay?.root ||
      (typeof Node !== "undefined" && target instanceof Node &&
        (this.accessibilityRoot?.contains(target) === true || this.overlay?.root.contains(target) === true))
  }

  private inside(point: Point): boolean {
    return (point.x >= 0 && point.y >= 0 && point.x < this.canvas.clientWidth && point.y < this.canvas.clientHeight) ||
      this.overlay?.contains(point) === true
  }

  private toCanvas(point: Point, bounds = this.canvas.getBoundingClientRect()): Point {
    return {
      x: bounds.width ? (point.x - bounds.left) * this.canvas.clientWidth / bounds.width : -1,
      y: bounds.height ? (point.y - bounds.top) * this.canvas.clientHeight / bounds.height : -1,
    }
  }
}
