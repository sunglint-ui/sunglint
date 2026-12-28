import type { KeyInputEvent, PointerInputEvent } from "../input/events"
import { signal } from "../runtime/reactive"
import type { Bounds, Point } from "../runtime/views"
import type { MeasureText, ParagraphCache, ParagraphLine } from "./layout"
import {
  atOffset, geometryFor, lowerBound, nearest, SelectionScene, type ParagraphGeometry, type ParagraphView, type Row, type Stop,
} from "./paragraph-geometry"

interface Selection {
  text: string
  anchor: number
  head: number
  line: ParagraphLine
  x?: number
}

export interface ParagraphCaret {
  readonly offset: number
  readonly line?: ParagraphLine
  readonly x?: number
}

export function selectsAllText(event: KeyInputEvent): boolean {
  return (event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "a"
}

export class ParagraphSelection {
  private readonly range = signal<Selection | undefined>(undefined)
  private dragging = false
  private geometry?: ParagraphGeometry

  constructor(private readonly read: () => ParagraphView | undefined, private readonly measureText: MeasureText) {}

  get hasRange(): boolean {
    const range = this.range.get()
    if (!range || range.anchor === range.head) return false
    const scene = this.scene()
    const clamped = scene && this.current(scene)
    return Boolean(clamped && clamped.anchor !== clamped.head)
  }

  clear(): void {
    this.dragging = false
    this.range.set(undefined)
  }

  hitCaret(point: Readonly<Point>): ParagraphCaret | undefined {
    const scene = this.scene()
    if (!scene) return
    const { row, stop } = scene.hit(point.x, point.y)
    return { offset: stop.offset, line: row.line, x: stop.x }
  }

  textRange(): { text: string; start: number; end: number; boxes?: ParagraphCache["boxes"] } | undefined {
    const scene = this.scene()
    if (scene) return { text: scene.geometry.text, start: scene.start, end: scene.end, boxes: this.read()?.cache.boxes }
  }

  isBoundary(offset: number): boolean {
    return this.scene()?.geometry.boundary(offset) === offset
  }

  setRange(anchor: number, head: ParagraphCaret): void {
    const scene = this.scene()
    if (!scene) return this.clear()
    const offset = scene.geometry.boundary(head.offset)
    const row = scene.rowFor(offset, head.line)
    this.set(scene, scene.geometry.boundary(anchor), offset, row, head.line === row.line && head.offset === offset ? head.x : undefined)
  }

  carets(): { anchor: number; head: ParagraphCaret } | undefined {
    const scene = this.scene()
    const range = scene && this.current(scene)
    if (!scene || !range) return
    const { line } = scene.rowFor(range.head, range.line)
    return { anchor: range.anchor, head: { offset: range.head, line, x: range.line === line ? range.x : undefined } }
  }

  pointer(event: PointerInputEvent): void {
    if (event.type === "cancel") {
      this.dragging = false
      return
    }
    const down = event.type === "down"
    if (!down && !this.dragging) return
    this.dragging = event.type !== "up"
    const scene = this.scene()
    if (!scene) return
    const { row, stop } = scene.hit(event.position.x, event.position.y)
    const previous = this.current(scene)
    const anchor = (!down || event.shiftKey) ? previous?.anchor ?? stop.offset : stop.offset
    this.set(scene, anchor, stop.offset, row, stop.x)
  }

  keyDown(event: KeyInputEvent): void {
    const { key, shiftKey } = event
    const primary = event.metaKey || event.ctrlKey
    const selectAll = selectsAllText(event)
    if (!selectAll && !["Escape", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(key)) return
    const scene = this.scene()
    if (!scene) return
    const range = this.current(scene)
    if (key === "Escape") {
      if (range && range.anchor !== range.head) {
        this.clear()
        event.preventDefault()
      }
      return
    }
    event.preventDefault()
    const { first, last, start, geometry } = scene
    if (selectAll) {
      this.set(scene, start, scene.end, last)
      return
    }

    const head = range?.head ?? start
    const anchor = range?.anchor ?? head
    let row = scene.rowFor(head, range?.line)
    const { logical: stops, visual } = geometry.stops(row)
    const index = lowerBound(stops.length, i => stops[i].offset >= head)
    let caret = stops[index] ?? stops[stops.length - 1]
    if (range?.line === row.line && range.x !== undefined) {
      for (let i = index; i < stops.length && stops[i].offset === head; i++) {
        if (stops[i].x === range.x) { caret = stops[i]; break }
      }
    }
    let next: Stop
    if (key === "Home" || key === "End") {
      if (primary) row = key === "Home" ? first : last
      const stops = geometry.stops(row).logical
      next = key === "Home" ? stops[0] : stops[stops.length - 1]
    } else if (primary && (key === "ArrowLeft" || key === "ArrowRight")) {
      next = key === "ArrowLeft" ? visual[0] : visual[visual.length - 1]
    } else if (key === "ArrowUp" || key === "ArrowDown") {
      const direction = key === "ArrowUp" ? -1 : 1
      const target = scene.rows[row.index + direction]
      if (target && target.index < scene.count) {
        const x = caret.x + scene.origin(row) - scene.origin(target)
        row = target
        next = nearest(geometry.stops(row).visual, x)
      } else {
        next = direction < 0 ? stops[0] : stops[stops.length - 1]
      }
    } else {
      const direction = key === "ArrowLeft" ? -1 : 1
      if (!shiftKey && anchor !== head) {
        const towardStart = (direction < 0) === (row.line.direction === "ltr")
        const offset = towardStart ? Math.min(anchor, head) : Math.max(anchor, head)
        row = scene.rowFor(offset)
        next = { offset, x: atOffset(geometry.stops(row).logical, offset).x }
      } else {
        const moved = this.step(scene, row, caret, direction)
        row = moved.row
        next = moved.stop
      }
    }
    this.set(scene, shiftKey ? anchor : next.offset, next.offset, row, next.x)
  }

  copy(): string | undefined {
    const scene = this.scene()
    const range = scene && this.current(scene)
    if (!range || range.anchor === range.head) return
    const start = Math.min(range.anchor, range.head)
    const end = Math.max(range.anchor, range.head)
    return range.text.slice(start, end)
  }

  highlights(): Bounds[] {
    const value = this.range.get()
    if (!value || value.anchor === value.head) return []
    const scene = this.scene()
    const range = scene && this.current(scene)
    if (!scene || !range || range.anchor === range.head) return []
    return scene.highlights(Math.min(range.anchor, range.head), Math.max(range.anchor, range.head))
  }

  private scene(): SelectionScene | undefined {
    const view = this.read()
    const layout = view?.cache.wrapped
    if (!view || !layout || view.size.width <= 0 || view.size.height <= 0) return
    if (this.geometry?.layout !== layout) this.geometry = geometryFor(view.cache, layout, this.measureText)
    const scene = new SelectionScene(view, this.geometry)
    if (scene.count) return scene
  }

  private step(scene: SelectionScene, row: Row, caret: Stop, direction: -1 | 1): { row: Row; stop: Stop } {
    const visual = scene.geometry.stops(row).visual
    const index = lowerBound(visual.length, i => visual[i].x > caret.x ||
      (visual[i].x === caret.x && visual[i].offset >= caret.offset))
    for (let i = index + direction; i >= 0 && i < visual.length; i += direction) {
      if (visual[i].offset !== caret.offset) return { row, stop: visual[i] }
    }
    const target = scene.rows[row.index + direction * (row.line.direction === "rtl" ? -1 : 1)]
    if (target && target.index < scene.count) {
      const stops = scene.geometry.stops(target).visual
      for (let i = direction > 0 ? 0 : stops.length - 1; i >= 0 && i < stops.length; i += direction) {
        if (stops[i].offset !== caret.offset) return { row: target, stop: stops[i] }
      }
    }
    return { row, stop: caret }
  }

  private current(scene: SelectionScene): Selection | undefined {
    const value = this.range.get()
    const text = scene.geometry.text
    if (!value || (value.text !== text && (!text.startsWith(value.text) ||
        scene.geometry.boundary(value.anchor) !== value.anchor || scene.geometry.boundary(value.head) !== value.head))) return
    const { start, end } = scene
    const clamp = (offset: number) => Math.max(start, Math.min(end, offset))
    return { ...value, text, anchor: clamp(value.anchor), head: clamp(value.head) }
  }

  private set(scene: SelectionScene, anchor: number, head: number, row: Row, x?: number): void {
    const previous = this.range.get()
    const text = scene.geometry.text
    if (previous?.text === text && previous.anchor === anchor && previous.head === head && previous.line === row.line && previous.x === x) return
    this.range.set({ text, anchor, head, line: row.line, x })
  }
}
