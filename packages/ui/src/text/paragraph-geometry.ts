import type { Bounds, ParagraphProps, ParagraphSpecProps, Size } from "../runtime/views"
import { graphemeEnds, graphemeSegments } from "./editor-layout"
import { prefixAdvances, type MeasureText, type ParagraphCache, type ParagraphFragment, type ParagraphLine } from "./layout"
import { sourceAfter } from "./source-offsets"

type Layout = NonNullable<ParagraphCache["wrapped"]>

export interface ParagraphView {
  cache: ParagraphCache
  size: Readonly<Size>
  align: ParagraphProps["align"]
  insetLeft?: number
}

/** Horizontal ink origin of a fragment, including any tabular-digit centering offset. */
export function inkX(fragment: ParagraphFragment): number {
  return fragment.x + (fragment.paintOffset ?? 0)
}

/** Elide rows containing only controls, ASCII whitespace, NBSP or zero-width spaces. */
export function hasTextInk(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i)
    if (ch > 32 && ch !== 0x00a0 && ch !== 0x200b) return true
  }
  return false
}

/** True when `text` contains at least one non-whitespace code unit. */
export function hasNonWhitespace(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code > 32) return code < 127 || text.trim().length > 0
  }
  return false
}

/** Resolve the physical left origin of a paragraph line for alignment, bidi direction, and left inset. */
export function paragraphLineOffset(line: ParagraphLine, width: number, align: ParagraphSpecProps["align"], insetLeft = 0): number {
  const space = Math.max(0, width - insetLeft - line.width)
  if (align === "center") return insetLeft + space / 2
  const right = align === "right" || (align === "end" && line.direction === "ltr") ||
    ((align === undefined || align === "start") && line.direction === "rtl")
  return insetLeft + (right ? space : 0)
}

/** First true entry in a false* true* partition, or length. */
export function lowerBound(length: number, test: (index: number) => boolean): number {
  let low = 0, high = length
  while (low < high) {
    const mid = low + ((high - low) >>> 1)
    if (test(mid)) high = mid
    else low = mid + 1
  }
  return low
}

/** Search disjoint ordered intervals in view coordinates, including gaps and zero-width cells. */
export function occupiedAt<T>(
  items: readonly T[], point: number, origin: number, start: (item: T) => number, extent: (item: T) => number,
): T | undefined {
  let low = 0, high = items.length
  while (low < high) {
    const mid = low + ((high - low) >>> 1)
    const item = items[mid]
    const left = origin + start(item)
    if (point < left) high = mid
    else if (point >= left + extent(item)) low = mid + 1
    else return item
  }
}

/** Occupied intervals are half open. Ink overhang and centering never move their edges. */
export function visibleBox(
  line: ParagraphLine, left: number, right: number, width: number, height: number, insetLeft = 0,
): Bounds | undefined {
  const x = Math.max(insetLeft, left)
  const w = Math.min(width, right) - x
  const h = Math.min(line.height, height - line.y)
  if (w > 0 && h > 0) return { x, y: line.y, width: w, height: h }
}

export function cellBox(
  line: ParagraphLine, fragment: ParagraphFragment, origin: number, width: number, height: number, insetLeft = 0,
): Bounds | undefined {
  const left = origin + fragment.x
  return visibleBox(line, left, left + fragment.advance, width, height, insetLeft)
}

export interface Stop {
  offset: number
  x: number
}

export interface Row {
  readonly index: number
  readonly line: ParagraphLine
  readonly start: number
  /** Last displayed boundary and last copyable boundary differ only for a preserved break. */
  readonly paintEnd: number
  readonly copyEnd: number
  readonly whole: boolean
  stops?: { logical: Stop[]; visual: Stop[]; parts: Stop[][] }
}

export function atOffset(stops: readonly Stop[], offset: number): Stop {
  return stops[lowerBound(stops.length, i => stops[i].offset >= offset)] ?? stops[stops.length - 1]
}

export function nearest(stops: readonly Stop[], x: number): Stop {
  return stops[lowerBound(stops.length - 1, i => x < (stops[i].x + stops[i + 1].x) / 2)]
}

const shared = new WeakMap<Layout, ParagraphGeometry>()

/** Share only snapshots that own their measurement service. Custom callbacks stay local to their selection. */
export function geometryFor(cache: ParagraphCache, layout: Layout, measure: MeasureText): ParagraphGeometry {
  if (!cache.caretAdvances) return new ParagraphGeometry(cache, layout, prefixAdvances(measure))
  let geometry = shared.get(layout)
  if (geometry?.caretAdvances !== cache.caretAdvances) {
    shared.set(layout, geometry = new ParagraphGeometry(cache, layout, cache.caretAdvances))
  }
  return geometry
}

/** Logical spans are independent of placement, paint, focus and viewport clipping. */
export class ParagraphGeometry {
  readonly rows: Row[] = []
  readonly text: string
  private readonly collapse: boolean
  private source?: { iterator: Iterator<Intl.SegmentData>; ends: number[] }

  constructor(cache: ParagraphCache, readonly layout: Layout, readonly caretAdvances: NonNullable<ParagraphCache["caretAdvances"]>) {
    this.text = cache.text
    this.collapse = cache.whiteSpace === "normal"
    for (const line of layout.lines) {
      let start = Infinity, paintEnd = 0, end = 0, marker = false, partial = false
      for (const fragment of line.fragments) {
        const { source, text, sourceOffsets, advance } = fragment
        if (!source) { marker = true; continue }
        start = Math.min(start, source.start)
        end = Math.max(end, source.end)
        const visible = !text ? (advance > 0 ? source.end : source.start) :
          sourceOffsets?.[text.length] ?? (
            text.length === source.end - source.start ? source.end :
            !this.collapse && source.end - source.start > text.length && this.text.startsWith(text, source.start)
              ? source.start + text.length
              : this.offsets(fragment).at(-1)!
          )
        // A wrap can cut an expansion after the first S of ß. Its last occupied cell then
        // belongs to the next source interval even when all preceding offsets were selected.
        if (text && sourceOffsets?.[text.length - 1] === visible) partial = true
        paintEnd = Math.max(paintEnd, visible)
      }
      if (start === Infinity) continue
      const hardBreak = !marker && !this.collapse && end > paintEnd && /^[\r\n\f\u2028\u2029]+$/.test(this.text.slice(paintEnd, end))
      this.rows.push({ index: this.rows.length, line, start, paintEnd, copyEnd: hardBreak ? end : paintEnd, whole: !marker && !partial })
    }
  }

  /** Check seams in the concatenated source, even when a run splits an extended grapheme. */
  boundary(offset: number): number {
    if (!(offset > 0)) return 0
    if (offset >= this.text.length) return this.text.length
    offset = Math.floor(offset)
    const before = this.text.charCodeAt(offset - 1), after = this.text.charCodeAt(offset)
    if (before === 13 && after === 10) return offset - 1
    if (before < 32 || after < 32 || (before < 0x300 && after < 0x300)) return offset
    // Some hosts implement containing() by scanning from zero. Walk each source cluster at most once.
    const { iterator, ends } = this.source ??= { iterator: graphemeSegments(this.text)[Symbol.iterator](), ends: [0] }
    while (ends[ends.length - 1] < offset) {
      const next = iterator.next()
      if (next.done) throw new Error("Missing source grapheme boundary")
      ends.push(next.value.index + next.value.segment.length)
    }
    if (ends[ends.length - 1] === offset) return offset
    return ends[lowerBound(ends.length, i => ends[i] > offset) - 1]
  }

  /** Only custom engines without a boundary map need to reconstruct transformed offsets. */
  private offsets(fragment: ParagraphFragment, ends = graphemeEnds(fragment.text)): number[] {
    const { text, source } = fragment
    const offsets = [source!.start]
    for (let i = 1; i < ends.length; i++) {
      offsets.push(sourceAfter(this.text, offsets[i - 1], source!.end, text.slice(ends[i - 1], ends[i]), this.collapse))
    }
    return offsets
  }

  stops(row: Row): NonNullable<Row["stops"]> {
    if (row.stops) return row.stops
    const logical: Stop[] = [], parts: Stop[][] = []
    let previousEdge = 0
    for (const fragment of row.line.fragments) {
      const { source, text, advance, x, direction, sourceOffsets } = fragment
      // A consumed separator still contributes to copyEnd. It has no independent visual edge.
      if (!source || (!text && !advance)) continue
      const rtl = direction === "rtl"
      const start = { offset: source.start, x: rtl ? x + advance : x }
      const previous = parts.at(-1)?.at(-1)
      if (!rtl && previous && previous.offset < start.offset && previous.x === previousEdge && previousEdge < x) {
        parts.push([previous, start])
      }
      previousEdge = x + advance
      const part = [start]
      // A repeated boundary inside an expansion is a paint edge only, including at a tracking seam.
      if ((!previous || previous.x !== start.x || previous.offset !== start.offset) &&
          this.boundary(start.offset) === start.offset) logical.push(start)
      if (!text && advance > 0) {
        const gap = { offset: source.end, x: rtl ? x : x + advance }
        part.push(gap)
        if (this.boundary(gap.offset) === gap.offset) logical.push(gap)
      } else if (text) {
        const ends = graphemeEnds(text)
        const mapped = !sourceOffsets && text.length !== source.end - source.start ? this.offsets(fragment, ends) : undefined
        const widths = ends.length > 2 ? this.caretAdvances(fragment, ends) : undefined
        let consumed = 0
        for (let i = 1; i < ends.length; i++) {
          const end = ends[i]
          const offset = sourceOffsets?.[end] ?? mapped?.[i] ?? source.start + end
          const width = end === text.length ? advance : widths![end]
          consumed = Math.max(consumed, Math.min(advance, width))
          const stop = { offset, x: rtl ? start.x - consumed : x + consumed }
          if (offset !== part[i - 1].offset && this.boundary(offset) === offset) logical.push(stop)
          part.push(stop)
        }
      }
      parts.push(part)
    }
    if (!logical.length) logical.push({ offset: this.boundary(row.start), x: row.line.direction === "rtl" ? row.line.width : 0 })
    logical.sort((a, b) => a.offset - b.offset)
    const visual = [...logical].sort((a, b) => a.x - b.x || a.offset - b.offset).filter((stop, i, all) =>
      !i || stop.x !== all[i - 1].x || stop.offset !== all[i - 1].offset)
    return row.stops = { logical, visual, parts }
  }
}

export class SelectionScene {
  readonly rows: readonly Row[]
  readonly count: number
  constructor(readonly view: ParagraphView, readonly geometry: ParagraphGeometry) {
    this.rows = geometry.rows
    const n = this.rows.length
    this.count = !n || this.rows[n - 1].line.y < view.size.height ? n :
      lowerBound(n, i => this.rows[i].line.y >= view.size.height)
  }

  get first() { return this.rows[0] }
  get last() { return this.rows[this.count - 1] }
  get start() { return this.geometry.boundary(this.first.start) }
  get end() { return this.geometry.boundary(this.last.copyEnd) }

  origin(row: Row): number {
    return paragraphLineOffset(row.line, this.view.size.width, this.view.align, this.view.insetLeft)
  }

  rowFor(offset: number, preferred?: ParagraphLine): Row {
    if (preferred) {
      const row = this.rows[lowerBound(this.count, i => this.rows[i].line.y >= preferred.y)]
      if (row?.line === preferred && row.index < this.count && offset >= row.start && offset <= row.copyEnd) return row
    }
    return this.rows[Math.max(0, lowerBound(this.count, i => this.rows[i].start > offset) - 1)]
  }

  hit(x: number, y: number): { row: Row; stop: Stop } {
    const index = lowerBound(this.count, i => y < this.rows[i].line.y + this.rows[i].line.height)
    const row = this.rows[index < this.count ? index : this.count - 1]
    const { logical, visual } = this.geometry.stops(row)
    if (y < row.line.y) return { row, stop: logical[0] }
    if (index === this.count) return { row, stop: { offset: this.end, x: logical[logical.length - 1].x } }
    return { row, stop: nearest(visual, x - this.origin(row)) }
  }

  highlights(start: number, end: number): Bounds[] {
    const { size, insetLeft } = this.view
    const boxes: Bounds[] = []
    for (let i = lowerBound(this.count, i => this.rows[i].copyEnd >= start); i < this.count; i++) {
      const row = this.rows[i]
      if (row.start >= end) break
      if (row.whole && row.copyEnd === start) continue
      const { line, paintEnd, copyEnd } = row
      const origin = this.origin(row)
      const append = (left: number, right: number) => {
        const box = visibleBox(line, left, right, size.width, size.height, insetLeft)
        if (!box) return
        const previous = boxes.at(-1)
        if (previous?.y === box.y && box.x <= previous.x + previous.width + 1e-6) {
          previous.width = Math.max(previous.width, box.x + box.width - previous.x)
        } else boxes.push(box)
      }
      const breakSelected = start < copyEnd && end > paintEnd && copyEnd > paintEnd
      if (breakSelected && line.direction === "rtl") append(origin - 4, origin)
      if (start <= row.start && end >= paintEnd && row.whole) {
        append(origin, origin + line.width)
      } else {
        for (const part of this.geometry.stops(row).parts) {
          if (end <= part[0].offset || start > part[part.length - 1].offset) continue
          const a = atOffset(part, start).x, b = atOffset(part, end).x
          append(origin + Math.min(a, b), origin + Math.max(a, b))
        }
      }
      if (breakSelected && line.direction === "ltr") {
        const x = line.width ? origin + line.width : Math.min(origin, Math.max(0, size.width - 4))
        append(x, x + 4)
      }
    }
    return boxes
  }
}
