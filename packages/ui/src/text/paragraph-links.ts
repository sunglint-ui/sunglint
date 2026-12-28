import type { KeyInputEvent, PointerInputEvent } from "../input/events"
import { signal } from "../runtime/reactive"
import type { Bounds, ParagraphSpecProps, Point, Size } from "../runtime/views"
import type { ParagraphCache, ParagraphFragment, ParagraphLine } from "./layout"
import { cellBox, hasNonWhitespace, occupiedAt, paragraphLineOffset } from "./paragraph-geometry"

interface LinkView {
  cache: ParagraphCache
  props: ParagraphSpecProps
  size: Readonly<Size>
  insetLeft?: number
}

interface LinkRegion {
  index: number
  href: string
  box: Bounds
}

function regionFor(view: LinkView, line: ParagraphLine, fragment: ParagraphFragment, origin: number): LinkRegion | undefined {
  if (!fragment.source) return
  const index = fragment.source.run
  const run = view.props.runs[index], href = run?.href
  if (!href || !(run.box || hasNonWhitespace(fragment.text))) return
  const box = cellBox(line, fragment, origin, view.size.width, view.size.height, view.insetLeft)
  if (box) return { index, href, box }
}

export class ParagraphLinks {
  private readonly focused = signal<number | undefined>(undefined)
  private pressed?: { region: LinkRegion; point: Readonly<Point> }

  constructor(private readonly read: () => LinkView | undefined, private readonly open: (href: string) => void) {}

  get visible(): boolean {
    return !this.regions().next().done
  }

  focus(focused: boolean, reverse = false): void {
    const indices = focused ? this.indices() : []
    this.focused.set(reverse ? indices.at(-1) : indices[0])
    if (!focused) this.pressed = undefined
  }

  tab(reverse: boolean): boolean {
    const indices = this.indices()
    const active = this.focused.get()
    const current = active === undefined ? -1 : indices.indexOf(active)
    const next = current < 0 ? (reverse ? indices.length - 1 : 0) : current + (reverse ? -1 : 1)
    if (indices[next] === undefined) return false
    this.focused.set(indices[next])
    return true
  }

  highlights(): Bounds[] {
    const focused = this.focused.get()
    const boxes: Bounds[] = []
    if (focused !== undefined) for (const region of this.regions(focused)) boxes.push(region.box)
    return boxes
  }

  at(point: Readonly<Point>): LinkRegion | undefined {
    const view = this.read()
    const lines = view?.cache.wrapped?.lines
    if (!view || !lines || !(point.x >= (view.insetLeft ?? 0) && point.x < view.size.width &&
        point.y >= 0 && point.y < view.size.height)) return
    const line = occupiedAt(lines, point.y, 0, l => l.y, l => l.height)
    if (!line) return
    const origin = paragraphLineOffset(line, view.size.width, view.props.align, view.insetLeft)
    const cell = occupiedAt(line.fragments, point.x, origin, f => f.x, f => f.advance)
    if (cell) return regionFor(view, line, cell, origin)
  }

  pointer(event: PointerInputEvent, selected = false): void {
    if (event.type === "down") {
      const region = this.at(event.position)
      this.focused.set(region?.index)
      this.pressed = region && !event.shiftKey ? { region, point: event.position } : undefined
      return
    }
    const pressed = this.pressed
    if (!pressed) return
    const moved = Math.hypot(event.position.x - pressed.point.x, event.position.y - pressed.point.y) > 4
    if (moved || event.type === "cancel") {
      this.pressed = undefined
      this.focused.set(undefined)
    } else if (event.type === "up") {
      this.pressed = undefined
      const region = event.inside && this.at(event.position)
      if (!selected && region && region.index === pressed.region.index && region.href === pressed.region.href) this.activate(region.href)
    }
  }

  keyDown(event: KeyInputEvent): void {
    if (event.key !== "Enter" && event.key !== " ") return
    const active = this.focused.get()
    if (active === undefined) return
    const region = this.regions(active).next().value
    if (!region) return
    event.preventDefault()
    if (!event.repeat) this.activate(region.href)
  }

  private activate(href: string): void {
    const onLink = this.read()?.props.onLink
    if (onLink) onLink(href)
    else this.open(href)
  }

  private indices(): number[] {
    const indices = new Set<number>()
    for (const region of this.regions()) indices.add(region.index)
    return [...indices].sort((a, b) => a - b)
  }

  private *regions(index?: number): Generator<LinkRegion, void> {
    const view = this.read()
    if (!view) return
    for (const line of view.cache.wrapped?.lines ?? []) {
      if (line.y >= view.size.height) break
      const origin = paragraphLineOffset(line, view.size.width, view.props.align, view.insetLeft)
      for (const fragment of line.fragments) {
        if (index !== undefined && fragment.source?.run !== index) continue
        const region = regionFor(view, line, fragment, origin)
        if (region) yield region
      }
    }
  }
}
