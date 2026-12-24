import {
  graphemeEnds,
  type EditorLineBreak,
  type GlyphMetrics,
  type TextCache,
  type TextLine,
} from "@sunglint/ui/host"

export type MeasureGlyph = (font: string, text: string, direction?: "ltr" | "rtl") => GlyphMetrics

export interface FontVerticalMetrics {
  readonly ascent: number
  readonly descent: number
}

export const enum SegmentKind {
  Word = 0,
  Space = 1,
  HardBreak = 2,
  SoftHyphen = 3,
}

export interface TextSegment {
  readonly start: number
  readonly end: number
  readonly kind: SegmentKind
}

export const LINE_FLAG_HYPHEN = 1
const EPS = 1e-6

export const emptyWrapped = { height: 0, lines: [] as readonly TextLine[] }

export function boxFor(ascent: number, descent: number, minimum: number): { height: number; baseline: number } {
  const natural = ascent + descent
  const height = Math.max(minimum, natural)
  const baseline = ascent + (height - natural) / 2
  return { height, baseline }
}

export function isAsciiWhitespaceCode(c: number): boolean {
  return c === 32 || c === 9 || c === 10 || c === 13 || c === 12
}

export function isHardBreakCode(c: number): boolean {
  return c === 10 || c === 13 || c === 12 || c === 0x2028 || c === 0x2029
}

export function isAsciiPrintableOrWs(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    if ((c < 0x20 || c > 0x7e) && c !== 9 && c !== 10 && c !== 13 && c !== 12) return false
  }
  return true
}

/** Normalize CSS `white-space: normal` by collapsing ASCII whitespace runs to a single U+0020 and trimming ends. */
export function normalizeWhiteSpace(text: string): string {
  const len = text.length
  if (len === 0) return ""
  let i = 0
  while (i < len && isAsciiWhitespaceCode(text.charCodeAt(i))) i++
  if (i === len) return ""
  let end = len
  while (end > i && isAsciiWhitespaceCode(text.charCodeAt(end - 1))) end--
  // Fast check: no internal non-space whitespace or repeated spaces
  let prevSpace = false
  let clean = true
  for (let k = i; k < end; k++) {
    const c = text.charCodeAt(k)
    if (c === 32) {
      if (prevSpace) { clean = false; break }
      prevSpace = true
    } else if (c === 9 || c === 10 || c === 13 || c === 12) {
      clean = false
      break
    } else {
      prevSpace = false
    }
  }
  if (clean) return i === 0 && end === len ? text : text.slice(i, end)
  let out = ""
  let segStart = i
  let inWs = false
  for (let k = i; k < end; k++) {
    const c = text.charCodeAt(k)
    if (isAsciiWhitespaceCode(c)) {
      if (!inWs) {
        out += text.slice(segStart, k)
        inWs = true
      }
    } else if (inWs) {
      out += " "
      segStart = k
      inWs = false
    }
  }
  if (!inWs) out += text.slice(segStart, end)
  return out
}

function isCjkOrIdeograph(cp: number): boolean {
  return (
    (cp >= 0x3040 && cp <= 0x30ff) ||
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0xac00 && cp <= 0xd7af) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xff00 && cp <= 0xffef) ||
    (cp >= 0x20000 && cp <= 0x2fa1f)
  )
}

function isBreakAfterPunct(c: number): boolean {
  // Break opportunity after ASCII hyphen-minus or ZWSP
  return c === 0x2d || c === 0x200b
}

function isNoBreakBefore(c: number): boolean {
  return (
    c === 0x2e || c === 0x2c || c === 0x3b || c === 0x3a || c === 0x21 || c === 0x3f ||
    c === 0x29 || c === 0x5d || c === 0x7d || c === 0x2d ||
    c === 0x3001 || c === 0x3002 || c === 0xff0c || c === 0xff0e || c === 0xff1b ||
    c === 0xff1a || c === 0xff01 || c === 0xff1f || c === 0xff09 || c === 0x3011 ||
    c === 0x300b || c === 0x300d || c === 0x300f
  )
}

function isNoBreakAfter(c: number): boolean {
  return (
    c === 0x28 || c === 0x5b || c === 0x7b ||
    c === 0xff08 || c === 0x3010 || c === 0x300a || c === 0x300c || c === 0x300e
  )
}

/**
 * Segment normalized or pre-wrap text into breakable segments (`Word`, `Space`, `SoftHyphen`, `HardBreak`).
 * Pure ASCII strings take a tight zero-allocation scan; Unicode strings honor UAX #29 graphemes,
 * CJK ideograph boundaries, soft hyphens, zero-width spaces, and atomic CRLF hard breaks.
 */
export function segmentText(text: string, preWrap: boolean): TextSegment[] {
  const len = text.length
  if (len === 0) return []
  const segments: TextSegment[] = []

  // Fast check for simple printable ASCII (no non-ASCII, no soft hyphen, no tab, no hard break)
  let simpleAscii = true
  for (let i = 0; i < len; i++) {
    const c = text.charCodeAt(i)
    if (c > 0x7e || c < 0x20) { simpleAscii = false; break }
  }

  if (simpleAscii) {
    let i = 0
    while (i < len) {
      const c = text.charCodeAt(i)
      if (c === 32) {
        const start = i
        while (i < len && text.charCodeAt(i) === 32) i++
        segments.push({ start, end: i, kind: SegmentKind.Space })
      } else {
        const start = i
        while (i < len) {
          const ch = text.charCodeAt(i)
          if (ch === 32) break
          i++
          if (ch === 0x2d && i < len) {
            const next = text.charCodeAt(i)
            if (next !== 32 && !isNoBreakBefore(next)) break
          }
        }
        segments.push({ start, end: i, kind: SegmentKind.Word })
      }
    }
    return segments
  }

  // General Unicode + pre-wrap segmentation
  const ends = graphemeEnds(text)
  let g = 1
  let wordStart = -1
  const flushWord = (endPos: number) => {
    if (wordStart >= 0 && endPos > wordStart) {
      segments.push({ start: wordStart, end: endPos, kind: SegmentKind.Word })
    }
    wordStart = -1
  }

  while (g < ends.length) {
    const start = ends[g - 1]
    const end = ends[g]
    const c = text.charCodeAt(start)

    if (preWrap && isHardBreakCode(c)) {
      flushWord(start)
      segments.push({ start, end, kind: SegmentKind.HardBreak })
      g++
      continue
    }

    if ((c === 32 || (preWrap && c === 9)) && end - start === 1) {
      flushWord(start)
      const wsStart = start
      let wsEnd = end
      g++
      while (g < ends.length) {
        const ns = ends[g - 1]
        const ne = ends[g]
        const nc = text.charCodeAt(ns)
        if ((nc === 32 || (preWrap && nc === 9)) && ne - ns === 1) {
          wsEnd = ne
          g++
        } else {
          break
        }
      }
      segments.push({ start: wsStart, end: wsEnd, kind: SegmentKind.Space })
      continue
    }

    if (c === 0x00ad) {
      flushWord(start)
      segments.push({ start, end, kind: SegmentKind.SoftHyphen })
      g++
      continue
    }

    if (wordStart < 0) wordStart = start
    const cp = text.codePointAt(start) ?? c
    const nextStart = g + 1 < ends.length ? ends[g] : -1
    const nextC = nextStart >= 0 ? text.charCodeAt(nextStart) : -1
    const nextCp = nextStart >= 0 ? (text.codePointAt(nextStart) ?? nextC) : -1

    let breakAfter = false
    if (nextStart >= 0 && nextC !== 32 && nextC !== 0x00ad && !(preWrap && (nextC === 9 || isHardBreakCode(nextC)))) {
      if (isBreakAfterPunct(c) && !isNoBreakBefore(nextC)) {
        breakAfter = true
      } else if (!isNoBreakAfter(c) && !isNoBreakBefore(nextC) && (isCjkOrIdeograph(cp) || isCjkOrIdeograph(nextCp))) {
        breakAfter = true
      }
    }

    g++
    if (breakAfter) {
      flushWord(end)
    }
  }
  flushWord(len)
  return segments
}

export function sliceLineText(source: string, start: number, end: number, flags: number): string {
  const raw = source.slice(start, end)
  const base = raw.indexOf("\u00ad") >= 0 ? raw.replaceAll("\u00ad", "") : raw
  return (flags & LINE_FLAG_HYPHEN) !== 0 ? base + "-" : base
}

export interface PreparedPlainTextEntry {
  readonly text: string
  readonly normalizedText: string
  readonly font: string
  readonly locale: string
  readonly revision: number
  readonly idealWidth: number
  readonly uniformVertical: boolean
  readonly ascent: number
  readonly descent: number
  readonly hasSoftHyphens: boolean
  readonly singleToken: boolean
  segments?: readonly TextSegment[]
  advances?: Float64Array
  hyphenAdvance?: number
  maxWordAdvance?: number
  single?: NonNullable<TextCache["wrapped"]> & { minimum: number }
}

function sameWrappedLines(
  previous: TextCache["wrapped"],
  next: NonNullable<TextCache["wrapped"]>,
): boolean {
  if (!previous) return false
  if (previous === next) return true
  if (previous.height !== next.height || previous.lines.length !== next.lines.length) return false
  const prevLines = previous.lines
  const nextLines = next.lines
  for (let i = 0; i < prevLines.length; i++) {
    const a = prevLines[i]
    const b = nextLines[i]
    if (a.text !== b.text) return false
    const aBox = "baseline" in a ? a : undefined
    const bBox = "baseline" in b ? b : undefined
    if (Boolean(aBox) !== Boolean(bBox)) return false
    if (aBox && bBox) {
      if (aBox.y !== bBox.y || aBox.height !== bBox.height || aBox.baseline !== bBox.baseline) return false
      if (aBox.ink?.left !== bBox.ink?.left || aBox.ink?.right !== bBox.ink?.right) return false
    }
  }
  return true
}

function commonRangePrefix(a: Int32Array, aCount: number, b: Int32Array, bCount: number): number {
  const limit = aCount < bCount ? aCount : bCount
  for (let row = 0; row < limit; row++) {
    const base = row * 3
    if (a[base] !== b[base] || a[base + 1] !== b[base + 1] || a[base + 2] !== b[base + 2]) return row
  }
  return limit
}

function ensureSegmentsMeasured(
  entry: PreparedPlainTextEntry,
  measure: MeasureGlyph,
): { segments: readonly TextSegment[]; advances: Float64Array; hyphenAdvance: number } {
  if (entry.segments && entry.advances) {
    return { segments: entry.segments, advances: entry.advances, hyphenAdvance: entry.hyphenAdvance ?? 0 }
  }
  const src = entry.normalizedText
  const segments = segmentText(src, false)
  const advances = new Float64Array(segments.length)
  let spaceAdv = -1
  let maxWord = 0
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]
    if (seg.kind === SegmentKind.SoftHyphen || seg.kind === SegmentKind.HardBreak) {
      advances[i] = 0
    } else if (seg.kind === SegmentKind.Space && seg.end - seg.start === 1 && src.charCodeAt(seg.start) === 32) {
      if (spaceAdv < 0) spaceAdv = measure(entry.font, " ", "ltr").width
      advances[i] = spaceAdv
    } else {
      const w = measure(entry.font, src.slice(seg.start, seg.end), "ltr").width
      advances[i] = w
      if (seg.kind === SegmentKind.Word && w > maxWord) maxWord = w
    }
  }
  const hyphenAdvance = entry.hasSoftHyphens ? measure(entry.font, "-", "ltr").width : 0
  entry.segments = segments
  entry.advances = advances
  entry.hyphenAdvance = hyphenAdvance
  entry.maxWordAdvance = maxWord
  return { segments, advances, hyphenAdvance }
}

/**
 * Greedy line-wrapper over pre-measured segments. Returns packed `[start, end, flags]` triples
 * and stops immediately upon reaching `maxLines`.
 */
function wrapPlainRanges(
  entry: PreparedPlainTextEntry,
  maxWidth: number,
  maxLines: number,
  measure: MeasureGlyph,
  countOnly = false,
): { ranges: Int32Array; count: number } {
  const src = entry.normalizedText
  if (maxLines <= 0 || src.length === 0 || (maxWidth <= 0 && entry.idealWidth > 0)) {
    return { ranges: new Int32Array(0), count: 0 }
  }
  const { segments, advances, hyphenAdvance } = ensureSegmentsMeasured(entry, measure)
  const out = countOnly ? null : [] as number[]
  let count = 0
  const n = segments.length
  let idx = 0

  const emitLine = (start: number, end: number, flags: number): boolean => {
    count++
    if (out) out.push(start, end, flags)
    return count >= maxLines
  }

  while (idx < n && count < maxLines) {
    // Skip leading spaces on a soft-wrapped line (normal mode)
    while (idx < n && segments[idx].kind === SegmentKind.Space) idx++
    if (idx >= n) break

    let lineStart = segments[idx].start
    let lineEnd = lineStart
    let lineW = 0
    let hasContent = false
    let pendingSpaceW = 0
    let pendingSpaceIdx = -1
    let lastSoftHyphenIdx = -1
    let lastSoftHyphenEnd = -1

    while (idx < n) {
      const seg = segments[idx]
      if (seg.kind === SegmentKind.Space) {
        pendingSpaceW += advances[idx]
        pendingSpaceIdx = idx
        idx++
        continue
      }

      if (seg.kind === SegmentKind.SoftHyphen) {
        if (hasContent && pendingSpaceIdx < 0 && lineW + hyphenAdvance <= maxWidth + EPS) {
          lastSoftHyphenIdx = idx
          lastSoftHyphenEnd = lineEnd
        }
        // Isolated leading soft hyphen at start of line
        if (!hasContent && idx + 1 >= n) {
          lineEnd = seg.end
          hasContent = true
        }
        idx++
        continue
      }

      // Word segment
      const wordW = advances[idx]
      const addedW = (hasContent ? pendingSpaceW : 0) + wordW
      if (!hasContent) {
        if (wordW <= maxWidth + EPS) {
          lineStart = seg.start
          lineEnd = seg.end
          lineW = wordW
          hasContent = true
          pendingSpaceW = 0
          pendingSpaceIdx = -1
          idx++
          continue
        }
        // Emergency break a single overlong word by grapheme clusters using the same proportional
        // advance decomposition as FlatParagraphDoc.explodeUnitToGraphemes so plain and rich agree.
        const wordText = src.slice(seg.start, seg.end)
        const ends = graphemeEnds(wordText)
        const gCount = ends.length - 1
        const gAdvs = new Float64Array(gCount)
        let sumRaw = 0
        for (let k = 0; k < gCount; k++) {
          const w = measure(entry.font, wordText.slice(ends[k], ends[k + 1]), "ltr").width
          gAdvs[k] = w
          sumRaw += w
        }
        let used = 0
        for (let k = 0; k < gCount; k++) {
          if (k === gCount - 1) {
            gAdvs[k] = Math.max(0, wordW - used)
          } else if (sumRaw > 0) {
            const scaled = (wordW * gAdvs[k]) / sumRaw
            gAdvs[k] = scaled
            used += scaled
          } else {
            gAdvs[k] = 0
          }
        }
        let gIdx = 0
        while (gIdx < gCount && count < maxLines) {
          const pieceStart = ends[gIdx]
          let pieceW = gAdvs[gIdx]
          let nextG = gIdx + 1
          while (nextG < gCount && pieceW + gAdvs[nextG] <= maxWidth + EPS) {
            pieceW += gAdvs[nextG]
            nextG++
          }
          const absStart = seg.start + pieceStart
          const absEnd = seg.start + ends[nextG]
          gIdx = nextG
          if (gIdx < gCount) {
            if (emitLine(absStart, absEnd, 0)) return { ranges: out ? Int32Array.from(out) : new Int32Array(0), count }
          } else {
            // Remainder starts the current active line so subsequent words can join it
            lineStart = absStart
            lineEnd = absEnd
            lineW = pieceW
            hasContent = true
            pendingSpaceW = 0
            pendingSpaceIdx = -1
            idx++
            break
          }
        }
        if (count >= maxLines) return { ranges: out ? Int32Array.from(out) : new Int32Array(0), count }
        if (!hasContent) {
          idx++
          break
        }
        continue
      }

      if (lineW + addedW <= maxWidth + EPS) {
        if (pendingSpaceIdx >= 0) lastSoftHyphenIdx = -1
        lineW += addedW
        lineEnd = seg.end
        pendingSpaceW = 0
        pendingSpaceIdx = -1
        idx++
        continue
      }

      // Doesn't fit on current line
      if (lastSoftHyphenIdx >= 0 && pendingSpaceIdx < 0) {
        // Break at the last fitting soft hyphen
        if (emitLine(lineStart, lastSoftHyphenEnd, LINE_FLAG_HYPHEN)) {
          return { ranges: out ? Int32Array.from(out) : new Int32Array(0), count }
        }
        idx = lastSoftHyphenIdx + 1
        hasContent = false
        break
      }

      // Break before this word
      if (emitLine(lineStart, lineEnd, 0)) {
        return { ranges: out ? Int32Array.from(out) : new Int32Array(0), count }
      }
      hasContent = false
      break
    }

    if (hasContent && count < maxLines) {
      if (emitLine(lineStart, lineEnd, 0)) break
    }
  }

  return { ranges: out ? Int32Array.from(out) : new Int32Array(0), count }
}

class PureLazyUniformWrapped {
  private materializedLines?: readonly TextLine[]
  private reusedLines?: readonly TextLine[]
  private reusedPrefixCount: number
  ranges?: Int32Array

  constructor(
    private readonly entry: PreparedPlainTextEntry,
    private readonly measure: MeasureGlyph,
    public width: number,
    public rowHeight: number,
    public baseline: number,
    public limit: number,
    public lineCount: number,
    public height: number,
    ranges?: Int32Array,
    reusedLines?: readonly TextLine[],
    reusedPrefixCount = 0,
  ) {
    this.ranges = ranges
    this.reusedLines = reusedLines
    this.reusedPrefixCount = reusedPrefixCount
  }

  updateUnmaterialized(width: number, rowHeight: number, baseline: number, limit: number, lineCount: number, height: number): void {
    this.width = width
    this.rowHeight = rowHeight
    this.baseline = baseline
    this.limit = limit
    this.lineCount = lineCount
    this.height = height
    this.ranges = undefined
  }

  get materialized(): boolean {
    return this.materializedLines !== undefined
  }

  get lines(): readonly TextLine[] {
    if (this.materializedLines) return this.materializedLines
    if (this.lineCount === 0) {
      this.reusedLines = undefined
      this.reusedPrefixCount = 0
      this.materializedLines = emptyWrapped.lines
      return this.materializedLines
    }
    let ranges = this.ranges
    if (!ranges) {
      ranges = wrapPlainRanges(this.entry, this.width, this.limit, this.measure, false).ranges
      this.ranges = ranges
    }
    const count = Math.floor(ranges.length / 3)
    const out = new Array<TextLine>(count)
    const { rowHeight, baseline, reusedLines } = this
    const sourceText = this.entry.normalizedText
    const prefix = reusedLines ? Math.min(this.reusedPrefixCount, count, reusedLines.length) : 0
    for (let i = 0; i < prefix; i++) out[i] = reusedLines![i]
    let y = prefix * rowHeight
    for (let i = prefix; i < count; i++) {
      const base = i * 3
      out[i] = {
        text: sliceLineText(sourceText, ranges[base], ranges[base + 1], ranges[base + 2]),
        y,
        height: rowHeight,
        baseline,
      }
      y += rowHeight
    }
    this.reusedLines = undefined
    this.reusedPrefixCount = 0
    this.materializedLines = out
    return out
  }
}

export class PureTextCache implements TextCache {
  readonly idealWidth: number
  fitWidth?: number
  lineHeight?: number
  maxLines?: number
  wrapped?: TextCache["wrapped"]
  private wrappedWidth?: number
  private wrappedMaxLines?: number

  constructor(
    readonly text: string,
    readonly font: string,
    readonly revision: number,
    private readonly entry: PreparedPlainTextEntry,
    private readonly measure: MeasureGlyph,
  ) {
    this.idealWidth = entry.idealWidth
  }

  wrap(width: number, lineHeight: number, maxLines = Infinity): boolean {
    if (
      this.wrapped &&
      this.wrappedWidth === width &&
      this.lineHeight === lineHeight &&
      this.wrappedMaxLines === maxLines
    ) {
      return false
    }
    const previous = this.wrapped
    const entry = this.entry
    this.wrappedWidth = width
    this.lineHeight = lineHeight
    this.maxLines = maxLines
    this.wrappedMaxLines = maxLines

    if (maxLines <= 0 || !entry.normalizedText) {
      this.fitWidth = 0
      if (sameWrappedLines(previous, emptyWrapped)) return false
      this.wrapped = emptyWrapped
      return true
    }
    if (width <= 0 && entry.idealWidth > 0) {
      this.fitWidth = undefined
      if (sameWrappedLines(previous, emptyWrapped)) return false
      this.wrapped = emptyWrapped
      return true
    }

    const fits = !entry.hasSoftHyphens && (width >= entry.idealWidth || width >= Math.fround(entry.idealWidth))
    if (fits && entry.single?.minimum === lineHeight) {
      this.fitWidth = entry.idealWidth
      if (sameWrappedLines(previous, entry.single)) return false
      this.wrapped = entry.single
      return true
    }

    if (entry.uniformVertical) {
      const { height: rowHeight, baseline } = boxFor(entry.ascent, entry.descent, lineHeight)
      if (fits) {
        const single = {
          minimum: lineHeight,
          height: rowHeight,
          lines: [{ text: entry.normalizedText, y: 0, height: rowHeight, baseline }],
        }
        entry.single = single
        this.fitWidth = entry.idealWidth
        if (sameWrappedLines(previous, single)) return false
        this.wrapped = single
        return true
      }
      this.fitWidth = undefined

      if (previous instanceof PureLazyUniformWrapped && (previous.materialized || previous.ranges !== undefined)) {
        let prevRanges = previous.ranges
        if (!prevRanges) {
          prevRanges = wrapPlainRanges(entry, previous.width, previous.limit, this.measure, false).ranges
          previous.ranges = prevRanges
        }
        const prevCount = Math.floor(prevRanges.length / 3)
        const nextWrap = wrapPlainRanges(entry, width, maxLines, this.measure, false)
        const nextCount = nextWrap.count
        const sameMetrics = previous.rowHeight === rowHeight && previous.baseline === baseline
        const prefix = sameMetrics ? commonRangePrefix(prevRanges, prevCount, nextWrap.ranges, nextCount) : 0
        if (sameMetrics && prefix === prevCount && prevCount === nextCount) return false
        this.wrapped = new PureLazyUniformWrapped(
          entry,
          this.measure,
          width,
          rowHeight,
          baseline,
          maxLines,
          nextCount,
          nextCount * rowHeight,
          nextWrap.ranges,
          prefix > 0 && previous.materialized ? previous.lines : undefined,
          prefix > 0 && previous.materialized ? prefix : 0,
        )
        return true
      }

      const nextCount = wrapPlainRanges(entry, width, maxLines, this.measure, true).count
      if (previous instanceof PureLazyUniformWrapped && !previous.materialized) {
        previous.updateUnmaterialized(width, rowHeight, baseline, maxLines, nextCount, nextCount * rowHeight)
      } else {
        this.wrapped = new PureLazyUniformWrapped(
          entry,
          this.measure,
          width,
          rowHeight,
          baseline,
          maxLines,
          nextCount,
          nextCount * rowHeight,
        )
      }
      return true
    }

    // Non-uniform vertical metrics (Unicode, tall combining marks, emoji, etc.)
    if (fits) {
      const lineText = entry.normalizedText
      const m = this.measure(entry.font, lineText, "ltr")
      const ascent = Math.max(entry.ascent, m.fontBoundingBoxAscent ?? 0, m.actualBoundingBoxAscent)
      const descent = Math.max(entry.descent, m.fontBoundingBoxDescent ?? 0, m.actualBoundingBoxDescent)
      const box = boxFor(ascent, descent, lineHeight)
      const lines: TextLine[] = [{
        text: lineText,
        y: 0,
        height: box.height,
        baseline: box.baseline,
        ink: {
          left: -(m.actualBoundingBoxLeft ?? 0),
          right: m.actualBoundingBoxRight ?? m.width,
        },
      }]
      const single = { minimum: lineHeight, height: box.height, lines }
      entry.single = single
      this.fitWidth = entry.idealWidth
      if (sameWrappedLines(previous, single)) return false
      this.wrapped = single
      return true
    }

    const wrappedRanges = wrapPlainRanges(entry, width, maxLines, this.measure, false)
    const { ranges, count } = wrappedRanges
    const lines = new Array<TextLine>(count)
    let y = 0
    for (let i = 0; i < count; i++) {
      const r = i * 3
      const lineText = sliceLineText(entry.normalizedText, ranges[r], ranges[r + 1], ranges[r + 2])
      const m = this.measure(entry.font, lineText, "ltr")
      const ascent = Math.max(entry.ascent, m.fontBoundingBoxAscent ?? 0, m.actualBoundingBoxAscent)
      const descent = Math.max(entry.descent, m.fontBoundingBoxDescent ?? 0, m.actualBoundingBoxDescent)
      const box = boxFor(ascent, descent, lineHeight)
      lines[i] = {
        text: lineText,
        y,
        height: box.height,
        baseline: box.baseline,
        ink: {
          left: -(m.actualBoundingBoxLeft ?? 0),
          right: m.actualBoundingBoxRight ?? m.width,
        },
      }
      y += box.height
    }
    const next = { height: y, lines }
    if (fits) entry.single = { minimum: lineHeight, height: y, lines }
    this.fitWidth = fits ? entry.idealWidth : undefined
    if (sameWrappedLines(previous, next)) return false
    this.wrapped = next
    return true
  }
}

export function preparePlainTextEntry(
  rawText: string,
  font: string,
  locale: string,
  revision: number,
  fontMetrics: FontVerticalMetrics,
  measure: MeasureGlyph,
): PreparedPlainTextEntry {
  const normalizedText = normalizeWhiteSpace(rawText)
  if (!normalizedText) {
    return {
      text: rawText,
      normalizedText: "",
      font,
      locale,
      revision,
      idealWidth: 0,
      uniformVertical: true,
      ascent: fontMetrics.ascent,
      descent: fontMetrics.descent,
      hasSoftHyphens: false,
      singleToken: true,
    }
  }

  const hasSoftHyphens = normalizedText.indexOf("\u00ad") >= 0
  // Fast single-token path (e.g. changing numeric labels "12.34"): 1 Canvas measurement, 0 segmentation!
  let singleToken = !hasSoftHyphens
  let asciiPrintable = true
  for (let i = 0; i < normalizedText.length; i++) {
    const c = normalizedText.charCodeAt(i)
    if (c === 32 || c === 0x2d) singleToken = false
    if (c < 0x20 || c > 0x7e) {
      asciiPrintable = false
      singleToken = false
    }
  }

  if (singleToken) {
    const m = measure(font, normalizedText, "ltr")
    const uniformVertical =
      (m.fontBoundingBoxAscent ?? 0) <= fontMetrics.ascent &&
      m.actualBoundingBoxAscent <= fontMetrics.ascent &&
      (m.fontBoundingBoxDescent ?? 0) <= fontMetrics.descent &&
      m.actualBoundingBoxDescent <= fontMetrics.descent
    return {
      text: rawText,
      normalizedText,
      font,
      locale,
      revision,
      idealWidth: m.width,
      uniformVertical,
      ascent: fontMetrics.ascent,
      descent: fontMetrics.descent,
      hasSoftHyphens: false,
      singleToken: true,
    }
  }

  // Multi-token path: segment & pre-measure with word-level deduplication through `measure`.
  const segments = segmentText(normalizedText, false)
  const advances = new Float64Array(segments.length)
  let uniformVertical = asciiPrintable
  let spaceAdv = -1
  let idealWidth = 0
  let maxWord = 0
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]
    if (seg.kind === SegmentKind.SoftHyphen || seg.kind === SegmentKind.HardBreak) {
      advances[i] = 0
    } else if (seg.kind === SegmentKind.Space && seg.end - seg.start === 1 && normalizedText.charCodeAt(seg.start) === 32) {
      if (spaceAdv < 0) spaceAdv = measure(font, " ", "ltr").width
      advances[i] = spaceAdv
      idealWidth += spaceAdv
    } else {
      const m = measure(font, normalizedText.slice(seg.start, seg.end), "ltr")
      if (uniformVertical) {
        if (
          (m.fontBoundingBoxAscent ?? 0) > fontMetrics.ascent ||
          m.actualBoundingBoxAscent > fontMetrics.ascent ||
          (m.fontBoundingBoxDescent ?? 0) > fontMetrics.descent ||
          m.actualBoundingBoxDescent > fontMetrics.descent
        ) {
          uniformVertical = false
        }
      }
      advances[i] = m.width
      idealWidth += m.width
      if (seg.kind === SegmentKind.Word && m.width > maxWord) maxWord = m.width
    }
  }

  const hyphenAdvance = hasSoftHyphens ? measure(font, "-", "ltr").width : 0
  return {
    text: rawText,
    normalizedText,
    font,
    locale,
    revision,
    idealWidth,
    uniformVertical,
    ascent: fontMetrics.ascent,
    descent: fontMetrics.descent,
    hasSoftHyphens,
    singleToken: false,
    segments,
    advances,
    hyphenAdvance,
    maxWordAdvance: maxWord,
  }
}

/**
 * Pure JS editor paragraph line breaker (`wrapEditorText`) preserving UTF-16 source offsets
 * and discretionary soft hyphens (`U+00AD`).
 */
export function wrapEditorParagraph(
  paragraph: string,
  width: number,
  font: string,
  measure: MeasureGlyph,
): EditorLineBreak[] {
  if (!paragraph) return []
  let hasHardBreak = false
  for (let i = 0; i < paragraph.length; i++) {
    if (isHardBreakCode(paragraph.charCodeAt(i))) { hasHardBreak = true; break }
  }
  const effWidth = Number.isFinite(width) ? Math.max(1, width) : Infinity
  if (!hasHardBreak) {
    if (!Number.isFinite(effWidth)) return [{ end: paragraph.length, hyphen: false }]
    const full = paragraph.indexOf("\u00ad") >= 0 ? paragraph.replaceAll("\u00ad", "") : paragraph
    if (measure(font, full, "ltr").width <= effWidth + EPS) {
      return [{ end: paragraph.length, hyphen: false }]
    }
  }

  const segments = segmentText(paragraph, true)
  const n = segments.length
  const hyphenW = paragraph.indexOf("\u00ad") >= 0 ? measure(font, "-", "ltr").width : 0
  const breaks: EditorLineBreak[] = []
  let idx = 0

  while (idx < n) {
    let lineW = 0
    let lineEnd = segments[idx].start
    let hasContent = false
    let pendingSpaceW = 0
    let pendingSpaceEnd = -1
    let lastSoftHyphenIdx = -1
    let lastSoftHyphenEnd = -1

    while (idx < n) {
      const seg = segments[idx]
      if (seg.kind === SegmentKind.HardBreak) {
        breaks.push({ end: seg.end, hyphen: false })
        idx++
        hasContent = false
        pendingSpaceEnd = -1
        break
      }
      if (seg.kind === SegmentKind.Space) {
        const w = measure(font, paragraph.slice(seg.start, seg.end), "ltr").width
        pendingSpaceW += w
        pendingSpaceEnd = seg.end
        idx++
        continue
      }
      if (seg.kind === SegmentKind.SoftHyphen) {
        if (hasContent && lineW + hyphenW <= effWidth + EPS) {
          lastSoftHyphenIdx = idx
          lastSoftHyphenEnd = seg.end
        }
        lineEnd = seg.end
        idx++
        continue
      }

      const wordText = paragraph.slice(seg.start, seg.end)
      const wordW = measure(font, wordText, "ltr").width
      if (!hasContent) {
        if (pendingSpaceW + wordW <= effWidth + EPS) {
          lineW = pendingSpaceW + wordW
          lineEnd = seg.end
          hasContent = true
          pendingSpaceW = 0
          pendingSpaceEnd = -1
          idx++
          continue
        }
        // Emergency break overlong word by grapheme clusters
        const ends = graphemeEnds(wordText)
        let g = 0
        while (g + 1 < ends.length) {
          const pieceStart = ends[g]
          let bestEnd = ends[g + 1]
          let nextG = g + 1
          const prefixW = g === 0 ? pendingSpaceW : 0
          for (let k = g + 2; k < ends.length; k++) {
            const w = measure(font, wordText.slice(pieceStart, ends[k]), "ltr").width
            if (prefixW + w <= effWidth + EPS) {
              bestEnd = ends[k]
              nextG = k
            } else {
              break
            }
          }
          g = nextG
          if (g + 1 < ends.length) {
            breaks.push({ end: seg.start + bestEnd, hyphen: false })
          } else {
            lineW = prefixW + measure(font, wordText.slice(pieceStart, bestEnd), "ltr").width
            lineEnd = seg.start + bestEnd
            hasContent = true
            pendingSpaceW = 0
            pendingSpaceEnd = -1
            idx++
            break
          }
        }
        if (!hasContent) {
          idx++
          break
        }
        continue
      }

      if (lineW + pendingSpaceW + wordW <= effWidth + EPS) {
        lineW += pendingSpaceW + wordW
        lineEnd = seg.end
        pendingSpaceW = 0
        pendingSpaceEnd = -1
        idx++
        continue
      }

      if (lastSoftHyphenIdx >= 0 && pendingSpaceEnd < 0) {
        breaks.push({ end: lastSoftHyphenEnd, hyphen: true })
        idx = lastSoftHyphenIdx + 1
        hasContent = false
        break
      }

      breaks.push({ end: pendingSpaceEnd >= 0 ? pendingSpaceEnd : lineEnd, hyphen: false })
      hasContent = false
      pendingSpaceEnd = -1
      break
    }

    if (hasContent || pendingSpaceEnd >= 0) {
      breaks.push({ end: pendingSpaceEnd >= 0 ? pendingSpaceEnd : lineEnd, hyphen: false })
    }
  }

  return breaks
}
