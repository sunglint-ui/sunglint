// This executable specification depends only on the input vocabulary and fixture colors.
// No JSX, host tree, rendering tables, layout helpers, clocks or production state machines.
import { themes, type Caption, type EngineEvent, type LogicalAppState } from "./engine-fixture"

export type Box = readonly [x: number, y: number, width: number, height: number]
export type Point = { x: number; y: number }
export type Draw = readonly [
  kind: number, world: Box, rgbaOrUV: readonly number[], radius: number, border: number,
  opacity: number, clip: Box | null, localRadius: number, parameter: number,
]
export type Semantic = readonly [
  role: string, label: string, bounds: Box, focusable: boolean, pressable: boolean, focused: boolean,
]
export type FrameMark = "frame" | "reject" | "submit" | "commit"

/** Only protocol events constrain the exact schedule. Other changes may coalesce freely. */
export function expectedFrames(event: EngineEvent): readonly FrameMark[] | undefined {
  switch (event.kind) {
    case "reject-frame":
    case "interrupt": {
      const marks: FrameMark[] = []
      const failures = event.kind === "interrupt" ? event.failures : 1
      for (let i = 0; i < failures; i++) marks.push("frame", "reject")
      return [...marks, "frame", "submit", "commit"]
    }
    case "reentrant-request": return ["frame", "submit", "commit", "frame", "submit", "commit"]
    case "dispose": return []
  }
}

type Fragment = [text: string, x: number, color: string, underline: number]
export type Ink = [width: number, height: number, baseline: number, fragments: Fragment[]]
export type Resources = [allocated: number, released: number, references: number[]]

export type Surface = [active: boolean, modal: boolean, bounds: Box, hitRegions: Box[]]

export interface Snapshot {
  readonly surface: Surface | undefined
  readonly layout: readonly (readonly [string, Box])[]
  readonly rows: readonly (readonly [string, number, number, boolean, string, boolean, boolean])[]
  readonly scroll: readonly [width: number, content: number, viewport: number, max: number, offset: number]
  readonly overlay: readonly boolean[]
  readonly ink: readonly Ink[]
  readonly paint: readonly Draw[]
  readonly overlayPaint: readonly Draw[]
  readonly resources: Resources
  readonly accessibility: readonly Semantic[]
  readonly order: readonly string[]
  readonly focus: string | undefined
  readonly hover: string | undefined
  readonly clicks: readonly string[]
  readonly hits: readonly (readonly [string | undefined, string | undefined])[]
}

interface Target {
  readonly id: string
  readonly box: Box
  readonly radius: number
  readonly clip?: Box
}

function inside([x, y, w, h]: Box, p: Point, r = 0): boolean {
  if (p.x < x || p.x >= x + w || p.y < y || p.y >= y + h) return false
  if (r === 0) return true
  const cx = Math.min(x + w - r, Math.max(x + r, p.x))
  const cy = Math.min(y + h - r, Math.max(y + r, p.y))
  return Math.hypot(cx - p.x, cy - p.y) <= r
}

function enclosing(a: Box, b: Box): Box {
  const x = Math.min(a[0], b[0]), y = Math.min(a[1], b[1])
  return [x, y, Math.max(a[0] + a[2], b[0] + b[2]) - x, Math.max(a[1] + a[3], b[1] + b[3]) - y]
}

function rgba(color: string): number[] {
  return [1, 3, 5].map(i => Math.fround(parseInt(color.slice(i, i + 2), 16) / 255)).concat(1)
}

const graphemes = new Intl.Segmenter("en", { granularity: "grapheme" })

/** Fixed 8px cells. Split hard lines first, then partition cells and project the two style spans. */
function typeset(caption: Caption, width: number, colors: typeof themes[number], scale: number) {
  const { text, accent, lines } = caption
  const label = text + (accent ?? "")
  const columns = Math.max(1, Math.floor(width / 8))
  const rows: { y: number; ink: Ink; underline?: Box }[] = []
  let start = 0, height = 0
  if (!label) return { label, height, rows }
  for (const hard of label.split(/\r\n|[\r\n]/)) {
    const cells = Array.from(graphemes.segment(hard))
    const boundary = cells.findIndex(cell => start + cell.index >= text.length)
    for (let i = 0; i < Math.max(1, cells.length) && height < lines * 20; i += columns) {
      const row = cells.slice(i, i + columns).map(cell => cell.segment)
      const edge = boundary < 0 ? row.length : Math.max(0, Math.min(row.length, boundary - i))
      const fragments: Fragment[] = []
      const base = row.slice(0, edge).join(""), tail = row.slice(edge).join("")
      if (base.trim()) fragments.push([base, 0, colors.text, 0])
      if (tail.trim()) fragments.push([tail, edge * 8, colors.accent, 0])
      if (fragments.length) rows.push({ y: height, ink: [
        row.length * 8 * scale + 2, 20 * scale, 13.5, fragments,
      ], underline: tail.trim() ? [6 + edge * 8, 40 + height + 14.5, (row.length - edge) * 8, 1] : undefined })
      height += 20
    }
    if (height >= lines * 20) break
    start += hard.length
    start += label.startsWith("\r\n", start) ? 2 : 1
  }
  return { label, height, rows }
}

/** Rebuild geometry every step. Only user-visible history crosses the boundary. */
export class ReferenceEngine {
  private readonly clicks: string[] = []
  private offset = 0
  private focus?: string
  // Each depth remembers its own focus while covered. Closing several levels resumes the exposed one.
  private readonly saved: (string | undefined)[] = []
  private revision = 0
  private released = 0
  private readonly cache = new Set<string>()

  constructor(private readonly layered = false) {}

  disposedResources(): Resources {
    const total = this.released + this.cache.size
    return [total, total, []]
  }

  step(app: LogicalAppState, probes: readonly Point[], event?: EngineEvent): Snapshot {
    const { viewportWidth: width, viewportHeight: height, sidebarWidth: side, cards } = app
    const colors = themes[Number(app.dark)]
    const window: Box = [0, 0, width, height]
    const sidebar: Box = [6, 6, side, 28]
    const { label, height: textHeight, rows } = typeset(app.caption, side, colors, app.scale)
    const panel: Box = [6, 40, side, textHeight]
    const scroll: Box = [side + 12, 6, width - side - 18, height - 12]
    const popup: Box = [8, 40, 120, 80]
    const open = app.overlay !== "closed"
    const depth = app.overlay === "nested" ? 2 : app.overlay === "modal" ? 1 : 0
    const modal = depth > 0
    const nested: Box = [72, 62, 96, 38]
    const activePanel = depth === 2 ? nested : popup
    const fitted: Box = open ? enclosing(popup, activePanel) : [0, 0, 0, 0]
    // Padding is part of the scrollable extent. Hidden cards still occupy their slots.
    const content = 8 + cards.reduce((sum, c) => sum + c.height, 0) + 4 * Math.max(0, cards.length - 1)
    const max = Math.max(0, content - scroll[3])
    this.offset = Math.max(0, Math.min(max, event?.kind === "scroll" ? event.offset : this.offset))
    const column: Box = [scroll[0] + 4, 10, scroll[2] - 8, content - 8]
    const layout: [string, Box][] = [
      ["row", window], ["col", [6, 6, side, 34 + textHeight]], ["rect", sidebar],
      [app.caption.accent === undefined ? "text" : "paragraph", panel], ["scroll", scroll], ["col", column],
    ]
    const targets: Target[] = []
    const nodes: [string | undefined, string, Box][] = []
    const paint: Draw[] = []
    const fill = (box: Box, color: string, radius: number, border = false, opacity = 1, clip: Box | null = null) => {
      if (clip && (box[0] + box[2] <= clip[0] || box[0] >= clip[0] + clip[2] || box[1] + box[3] <= clip[1] || box[1] >= clip[1] + clip[3])) {
        return
      }
      const b = Number(border)
      paint.push([border ? 11 : 0, box, rgba(color), radius, b, opacity, clip, 0, b])
      if (border) paint.push([2, box, rgba(colors.border), radius, 1, opacity, clip, 0, 0])
    }
    fill(window, colors.background, 0)
    fill(sidebar, colors.accent, 4)
    if (event?.kind === "invalidate-text") this.revision++
    if (event?.kind === "reset-textures") {
      this.released += this.cache.size
      this.cache.clear()
    }
    const counts = new Map<string, number>()
    const ink: Ink[] = []
    const line = (x: number, y: number, raster: Ink, clip: Box | null) => {
      ink.push(raster)
      paint.push([6, [x - 1 / app.scale, y, raster[0] / app.scale, 20], [0, 0, 1, 1], 0, 0, 1, clip, 0, 0])
      // Histories fit inside the line cache. A repeated raster has one owner per drawn occurrence.
      const key = JSON.stringify([this.revision, raster])
      this.cache.add(key)
      if (this.cache.size > 512) throw new Error("history outside the no-eviction domain")
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    for (const row of rows) {
      line(6, 40 + row.y, row.ink, null)
      if (row.underline) fill(row.underline, colors.accent, 0)
    }
    if (!modal) {
      targets.push({ id: "sidebar-btn", box: sidebar, radius: 4 })
      nodes.push(["sidebar-btn", "Sidebar Action", sidebar])
      if (label.trim()) nodes.push([undefined, label, panel])
    }
    let y = column[1]
    for (const c of cards) {
      layout.push(["rect", [column[0], y, column[2], c.height]])
      const top = y - this.offset
      y += c.height + 4
      if (c.hidden) continue
      const box: Box = [column[0], top, column[2], c.height]
      fill(box, c.fill, 4, c.border, c.opacity, scroll)
      if (modal) continue
      const id = c.clickable ? "card-" + c.key : undefined
      if (id) targets.push({ id, box, radius: 4, clip: scroll })
      const start = Math.max(scroll[1], top)
      const end = Math.min(scroll[1] + scroll[3], top + c.height)
      if (end > start) nodes.push([id, (id ? "Card " : "Static ") + c.key, [box[0], start, box[2], end - start]])
    }
    const contentTargets = targets.length
    const cut = paint.length
    if (open) {
      const first: Box = [8, 40, 120, 36], second: Box = [8, 76, 120, 24]
      fill(first, app.highlighted ? colors.text : colors.accent, 6, true, 1, popup)
      fill(second, colors.border, 0, false, 1, popup)
      line(8, 100, typeset({ text: "Panel", lines: 1 }, 120, colors, app.scale).rows[0].ink, popup)
      if (depth === 2) {
        fill(nested, colors.text, 0, false, 1, nested)
        targets.push({ id: "dialog-btn", box: nested, radius: 0 })
        nodes.push(["dialog-btn", "Confirm", nested])
      } else {
        targets.push({ id: "overlay-btn", box: first, radius: 6 }, { id: "more-btn", box: second, radius: 0 })
        nodes.push(["overlay-btn", "Overlay Action", first], ["more-btn", "More", second])
      }
    }

    const order = targets.map(t => t.id)
    function hit(p: Point): string | undefined {
      const inPanel = open && inside(activePanel, p)
      if (modal && !inPanel) return
      const end = inPanel ? targets.length : contentTargets
      for (let i = inPanel ? contentTargets : 0; i < end; i++) {
        const target = targets[i]
        if ((!target.clip || inside(target.clip, p)) && inside(target.box, p, target.radius)) return target.id
      }
    }
    // Removing a host ends its lifetime even if a later list item has the same application key.
    if (this.saved[0]?.startsWith("card-") &&
        !cards.some(card => "card-" + card.key === this.saved[0])) {
      this.saved[0] = undefined
    }
    if (depth > this.saved.length) {
      this.saved.push(this.focus)
      this.saved.length = depth
      this.focus = order[0]
    } else if (depth < this.saved.length) {
      const previous = this.saved[depth]
      this.focus = previous && order.includes(previous) ? previous : depth ? order[0] : undefined
      this.saved.length = depth
    }
    if (this.focus && !order.includes(this.focus)) this.focus = undefined
    if (event?.kind === "click" && inside(window, event) && (!modal || inside(activePanel, event))) {
      this.focus = hit(event)
      if (this.focus) this.clicks.push(this.focus)
    }
    if (event?.kind === "tab") {
      const current = this.focus ? order.indexOf(this.focus) : -1
      const start = current >= 0 ? current : event.reverse ? 0 : -1
      this.focus = order[(start + (event.reverse ? -1 : 1) + order.length) % order.length]
    }
    return {
      layout,
      rows: cards.map(c => ["card-" + c.key, c.height, c.opacity, c.hidden, c.fill, c.border, c.clickable]),
      scroll: [scroll[2], content, scroll[3], max, this.offset],
      overlay: depth === 2 ? [true, true] : open ? [modal] : [],
      // The outer panel remains painted while a modal child exclusively handles input.
      surface: this.layered ? [open, modal, fitted, open ? [activePanel] : []] : undefined,
      paint: this.layered ? paint.slice(0, cut) : paint,
      overlayPaint: this.layered ? paint.slice(cut) : [],
      ink,
      resources: [this.released + this.cache.size, this.released, [...counts.values()].sort()],
      accessibility: nodes.map(([id, label, box]) =>
        [id ? "button" : "text", label, box, Boolean(id), false, Boolean(id && this.focus === id)]),
      order,
      focus: this.focus,
      hover: event?.kind === "hover" ? hit(event) : undefined,
      clicks: [...this.clicks],
      hits: probes.map(p => { const id = hit(p); return [id, id] }),
    }
  }
}
