import type { Bounds, Point } from "../runtime/views"
import type { EditorLineBreak, EditorTextServices } from "./layout"

export interface TextCaret {
  offset: number
  line: number
  x: number
  y: number
}

interface Line {
  start: number
  end: number
  text: string
  source: string
  hyphen: boolean
  stops?: number[]
  advances: Map<number, number>
}

let graphemes: Intl.Segmenter | undefined

// Above Latin, reject everything that can join two BMP units under UAX #29.
// C includes format controls, surrogates and host-specific private characters.
// The three letters are Malayalam dot reph (Prepend) and Thai/Lao AM (SpacingMark).
// A Hangul join requires Jamo. Supplementary characters always go to the host.
const complexGraphemes = /[\p{M}\p{C}\p{Grapheme_Extend}\u0d4e\u0e33\u0eb3\u1100-\u11ff\ua960-\ua97f\ud7b0-\ud7ff\u{10000}-\u{10ffff}]/u

/** Displayed grapheme ends, including the initial boundary. */
export function graphemeEnds(text: string): number[] {
  if (/[^\x00-\u02ff]/.test(text) && complexGraphemes.test(text)) return segmentGraphemeEnds(text)
  const ends = [0]
  for (let index = 0; index < text.length; index++) {
    if (text.charCodeAt(index) === 13 && text.charCodeAt(index + 1) === 10) continue
    ends.push(index + 1)
  }
  return ends
}

export function graphemeSegments(text: string): Intl.Segments {
  return (graphemes ??= new Intl.Segmenter(undefined, { granularity: "grapheme" })).segment(text)
}

function segmentGraphemeEnds(text: string): number[] {
  const ends = [0]
  for (const part of graphemeSegments(text)) ends.push(part.index + part.segment.length)
  return ends
}

function visibleText(source: string): string {
  return source.indexOf("\u00ad") === -1 && source.indexOf("\t") === -1
    ? source
    : source.replace(/\u00ad/g, "").replace(/\t/g, "        ")
}

function isSimpleAscii(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    if (c >= 0x300 || c === 9) return false
  }
  return true
}

/** Fast O(L) grid-based line wrapper for huge documents (> 96 KB) to avoid tens of thousands of Canvas2D measureText calls. */
function fastGridBreaks(paragraph: string, maxCols: number): EditorLineBreak[] {
  const len = paragraph.length
  if (len <= maxCols) return []
  const breaks: EditorLineBreak[] = []
  let start = 0
  while (start < len) {
    let remaining = len - start
    if (remaining <= maxCols) {
      breaks.push({ end: len, hyphen: false })
      break
    }
    // Count wide CJK/emoji chars as ~2 columns so wrapped lines stay within viewport width
    let cols = 0
    let idx = start
    let lastSpace = -1
    while (idx < len) {
      const c = paragraph.charCodeAt(idx)
      const w = c >= 0x1100 ? 2 : c === 9 ? 8 : 1
      if (cols + w > maxCols && idx > start) break
      cols += w
      if (c === 32) lastSpace = idx + 1
      idx++
    }
    if (idx >= len) {
      breaks.push({ end: len, hyphen: false })
      break
    }
    const splitAt = lastSpace > start + (idx - start) * 0.4 ? lastSpace : idx
    breaks.push({ end: splitAt, hyphen: false })
    start = splitAt
  }
  return breaks
}

const FAST_WRAP_THRESHOLD = 96 * 1024

export class EditorTextLayout {
  readonly lines: readonly Line[]
  private readonly paragraphBreaks = new Map<string, readonly EditorLineBreak[]>()

  constructor(
    text: string, readonly font: string, readonly lineHeight: number, private readonly services: EditorTextServices,
    private readonly wrapWidth?: number, previous?: EditorTextLayout,
  ) {
    // Breaks inside a hard paragraph are independent of its position in the document.
    const reusable = previous && previous.wrapWidth === wrapWidth && previous.font === font &&
      previous.lineHeight === lineHeight && previous.services === services ? previous.paragraphBreaks : undefined
    const lines: Line[] = []
    let paragraphStart = 0
    const finiteWrap = wrapWidth !== undefined && Number.isFinite(wrapWidth)
    const paragraphs = wrapWidth === undefined ? [text] : text.split(/[\n\f]/)

    // Precompute cheap ASCII fit bound once so short lines skip expensive wrapEditorText() calls.
    let asciiFastLimit = 0
    let fastGridCols = 0
    if (finiteWrap && paragraphs.length > 1) {
      const sampleW = Math.max(1, services.measureText(font, "WWWWWWWWWW") / 10)
      asciiFastLimit = Math.max(0, Math.floor(wrapWidth! / (sampleW * 1.05)))
      if (text.length > FAST_WRAP_THRESHOLD) {
        const monoW = Math.max(1, services.measureText(font, "MMMMMMMMMM") / 10)
        fastGridCols = Math.max(8, Math.floor(wrapWidth! / monoW))
      }
    }

    for (let pIdx = 0; pIdx < paragraphs.length; pIdx++) {
      const paragraph = paragraphs[pIdx]
      let breaks: readonly EditorLineBreak[] = []
      if (finiteWrap && paragraph.length > 0) {
        if (asciiFastLimit > 0 && paragraph.length <= asciiFastLimit && isSimpleAscii(paragraph)) {
          breaks = []
        } else if (fastGridCols > 0) {
          breaks = fastGridBreaks(paragraph, fastGridCols)
        } else {
          breaks = this.paragraphBreaks.get(paragraph) ?? reusable?.get(paragraph) ??
            services.wrapEditorText(paragraph, wrapWidth!, font, lineHeight)
          this.paragraphBreaks.set(paragraph, breaks)
        }
      }
      if (breaks.length === 0) {
        lines.push({
          start: paragraphStart,
          end: paragraphStart + paragraph.length,
          source: paragraph,
          hyphen: false,
          text: visibleText(paragraph),
          advances: new Map(),
        })
      } else {
        let start = 0
        for (let b = 0; b < breaks.length; b++) {
          const { end, hyphen } = breaks[b]
          const source = paragraph.slice(start, end)
          lines.push({
            start: paragraphStart + start,
            end: paragraphStart + end,
            source,
            hyphen,
            text: visibleText(source) + (hyphen ? "-" : ""),
            advances: new Map(),
          })
          start = end
        }
      }
      paragraphStart += paragraph.length + 1
    }
    this.lines = lines
  }

  get height(): number {
    return this.lines.length * this.lineHeight
  }

  lineWidth(line: number): number {
    const row = this.lines[line]
    return this.advance(row, row.end - row.start)
  }

  caret(offset: number, preferredLine?: number): TextCaret {
    const preferred = preferredLine === undefined ? undefined : this.lines[preferredLine]
    let line: number
    if (preferred && offset >= preferred.start && offset <= preferred.end) {
      line = preferredLine!
    } else {
      // Binary search O(log L) instead of linear findIndex across tens of thousands of lines
      let lo = 0
      let hi = this.lines.length - 1
      line = hi
      while (lo <= hi) {
        const mid = (lo + hi) >>> 1
        const row = this.lines[mid]
        if (offset < row.start) {
          hi = mid - 1
        } else if (offset > row.end || (offset === row.end && this.lines[mid + 1]?.start === offset)) {
          lo = mid + 1
        } else {
          line = mid
          break
        }
      }
      if (line < 0) line = 0
    }
    const row = this.lines[line]
    const at = Math.max(row.start, Math.min(row.end, offset))
    return { offset: at, line, x: this.advance(row, at - row.start), y: line * this.lineHeight }
  }

  hit(point: Point): TextCaret {
    if (this.lines.length === 0) return { offset: 0, line: 0, x: 0, y: 0 }
    const px = Number.isFinite(point.x) ? point.x : 0
    const py = Number.isFinite(point.y) ? point.y : 0
    const line = Math.max(0, Math.min(this.lines.length - 1, Math.floor(py / this.lineHeight)))
    const row = this.lines[line]
    const stops = row.stops ??= graphemeEnds(row.source)
    let stop = this.firstStopAt(row, stops, px)
    if (stop > 0) {
      const middle = (this.advance(row, stops[stop - 1]) + this.advance(row, stops[stop])) / 2
      if (px < middle) stop--
    }
    return this.caret(row.start + stops[stop], line)
  }

  visibleLine(line: number, left: number, right: number): { text: string; x: number } {
    const row = this.lines[line]
    if (left <= 0 && right >= this.lineWidth(line)) return { text: row.text, x: 0 }
    const stops = row.stops ??= graphemeEnds(row.source)
    // Keep a margin so the visible edges retain neighboring glyphs for shaping.
    const start = stops[Math.max(0, this.firstStopAt(row, stops, left - 48) - 1)]
    const end = stops[this.firstStopAt(row, stops, right + 48)]
    const hyphen = end === row.source.length && row.hyphen ? "-" : ""
    return { text: visibleText(row.source.slice(start, end)) + hyphen, x: this.advance(row, start) }
  }

  private firstStopAt(row: Line, stops: readonly number[], x: number): number {
    let low = 0
    let high = stops.length - 1
    while (low < high) {
      const middle = (low + high) >>> 1
      if (this.advance(row, stops[middle]) >= x) high = middle
      else low = middle + 1
    }
    return low
  }

  selection(start: number, end: number): Bounds[] {
    const boxes: Bounds[] = []
    if (start >= end || this.lines.length === 0) return boxes
    // Binary search first line whose end >= start
    let lo = 0
    let hi = this.lines.length - 1
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (this.lines[mid].end < start) lo = mid + 1
      else hi = mid
    }
    for (let index = lo; index < this.lines.length; index++) {
      const row = this.lines[index]
      if (row.start >= end) break
      const from = Math.max(row.start, start)
      const to = Math.min(row.end, end)
      const next = this.lines[index + 1]
      const newline = next && next.start > row.end && start <= row.end && end > row.end
      if (from >= to && !newline) continue
      const x = this.advance(row, from - row.start)
      const right = this.advance(row, to - row.start) + (newline ? this.measure(" ") : 0)
      boxes.push({ x, y: index * this.lineHeight, width: Math.max(0, right - x), height: this.lineHeight })
    }
    return boxes
  }

  private advance(row: Line, offset: number): number {
    if (offset === 0) return 0
    const cached = row.advances.get(offset)
    if (cached !== undefined) return cached
    const width = this.measure(offset === row.source.length ? row.text : visibleText(row.source.slice(0, offset)))
    row.advances.set(offset, width)
    return width
  }

  private measure(text: string): number {
    return this.services.measureText(this.font, text)
  }
}
