import {
  defaultFont, dimension, equalRunMetrics, graphemeEnds, maxCachedTextLength, PreparedEntries,
  type ClusterLayout, type DecimalRuns, type EditorLineBreak, type ParagraphCache, type ParagraphFragment, type ParagraphLine,
  type ParagraphSpecProps, type PlainTextProps, type ResolvedDirection, type TextCache, type TextDirection,
  type TextLayoutEngine, type TextLine, type TextRun,
} from "@sunglint/ui/host"
import type {
  NativeNonUniformWrapResult, NativePreparedParagraphHandle, NativePreparedTextHandle, NativeTextAddon,
  NativeTextFont,
} from "../gpu/addon"

const emptyWrapped = { height: 0, lines: [] as readonly TextLine[] }
const LINE_FLAG_HYPHEN = 1
const FRAG_FLAG_RTL = 1 << 0
const FRAG_FLAG_ELLIPSIS = 1 << 1
const FRAG_FLAG_HYPHEN = 1 << 2
const FRAG_FLAG_NORMALIZED_SLICE = 1 << 3
const ellipsis = "…"

let scratchWrapRanges = new Int32Array(256)

function wrapUniformScratch(
  addon: NativeTextAddon,
  handle: NativePreparedTextHandle,
  width: number,
  lineHeight: number,
  maxLines: number,
): { ranges: Int32Array; len: number; owned: boolean } {
  const into = addon.wrapNativeTextInto
  if (!into) {
    const arr = addon.wrapNativeText(handle, width, lineHeight, maxLines) as Int32Array
    return { ranges: arr, len: arr.length, owned: true }
  }
  let req = into(handle, width, lineHeight, maxLines, scratchWrapRanges)
  if (req < 0) {
    const arr = addon.wrapNativeText(handle, width, lineHeight, maxLines) as Int32Array
    return { ranges: arr, len: arr.length, owned: true }
  }
  if (req > scratchWrapRanges.length) {
    scratchWrapRanges = new Int32Array(Math.max(req, scratchWrapRanges.length * 2))
    req = into(handle, width, lineHeight, maxLines, scratchWrapRanges)
  }
  return { ranges: scratchWrapRanges, len: req, owned: false }
}

interface NativePreparedEntry {
  readonly text: string
  normalizedText: string
  readonly font: string
  readonly locale: string
  readonly revision: number
  handle?: NativePreparedTextHandle
  readonly idealWidth: number
  uniformVertical: boolean
  ascent: number
  descent: number
  single?: NonNullable<TextCache["wrapped"]> & { minimum: number }
}

function commonUniformRangePrefix(a: Int32Array, aCount: number, b: Int32Array, bCount: number): number {
  const limit = Math.min(aCount, bCount)
  for (let row = 0; row < limit; row++) {
    const base = 1 + row * 3
    if (a[base] !== b[base] || a[base + 1] !== b[base + 1] || a[base + 2] !== b[base + 2]) {
      return row
    }
  }
  return limit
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

function boxFor(ascent: number, descent: number, minimum: number): { height: number; baseline: number } {
  const natural = ascent + descent
  const height = Math.max(minimum, natural)
  const baseline = ascent + (height - natural) / 2
  return { height, baseline }
}

function sliceLineText(source: string, start: number, end: number, flags: number): string {
  const raw = source.slice(start, end)
  const base = raw.indexOf("\u00ad") >= 0 ? raw.replaceAll("\u00ad", "") : raw
  return (flags & LINE_FLAG_HYPHEN) !== 0 ? base + "-" : base
}

/**
 * Lazy line snapshot backed by `sunglint-text-core` packed `Int32Array` line ranges.
 * - Offscreen clip-deferred paragraphs only pay `countNativeTextLines()` (zero string/array allocation).
 * - Visible reflow paragraphs compare packed `[start, end, flags]` triples and reuse unchanged
 *   prefix `TextLine` references directly for `ViewRecorder` prefix reuse and suffix-only damage.
 */
export class NativeLazyUniformWrapped {
  private materializedLines?: readonly TextLine[]
  private reusedLines?: readonly TextLine[]
  private reusedPrefixCount: number
  ranges?: Int32Array

  constructor(
    private readonly addon: NativeTextAddon,
    readonly handle: NativePreparedTextHandle,
    private readonly sourceText: string,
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

  getRanges(): Int32Array {
    if (this.ranges) return this.ranges
    if (this.lineCount === 0) return this.ranges = new Int32Array(1)
    return this.ranges = this.addon.wrapNativeText(this.handle, this.width, this.rowHeight, this.limit) as Int32Array
  }

  /** Reuse an unmaterialized lazy wrapper in place for offscreen paragraphs (zero object allocation). */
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
      ranges = this.addon.wrapNativeText(this.handle, this.width, this.rowHeight, this.limit) as Int32Array
      this.ranges = ranges
    }
    const count = ranges[0] ?? 0
    const out = new Array<TextLine>(count)
    const { rowHeight, baseline, sourceText, reusedLines } = this
    const prefix = reusedLines ? Math.min(this.reusedPrefixCount, count, reusedLines.length) : 0
    for (let i = 0; i < prefix; i++) out[i] = reusedLines![i]
    let y = prefix * rowHeight
    for (let i = prefix; i < count; i++) {
      const base = 1 + i * 3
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

class NativeTextCache implements TextCache {
  readonly idealWidth: number
  fitWidth?: number
  lineHeight?: number
  wrapped?: TextCache["wrapped"]
  private wrappedWidth?: number
  private wrappedMaxLines?: number

  constructor(
    readonly text: string,
    readonly font: string,
    readonly revision: number,
    private readonly entry: NativePreparedEntry,
    private readonly addon: NativeTextAddon,
    private readonly fontFor: (font: string, locale: string) => NativeTextFont,
  ) {
    this.idealWidth = entry.idealWidth
  }

  private ensureHandle(): NativePreparedTextHandle {
    const entry = this.entry
    if (entry.handle) return entry.handle
    const prepared = this.addon.prepareNativeText(this.fontFor(entry.font, entry.locale), entry.text, 0)
    entry.handle = prepared.handle
    entry.normalizedText = prepared.normalizedText ?? entry.text
    entry.uniformVertical = prepared.uniformVertical
    entry.ascent = prepared.ascent
    entry.descent = prepared.descent
    return prepared.handle
  }

  wrap(width: number, lineHeight: number, maxLines = Infinity): boolean {
    if (this.wrapped && this.wrappedWidth === width && this.lineHeight === lineHeight &&
        this.wrappedMaxLines === maxLines) return false
    const previous = this.wrapped
    const entry = this.entry
    this.wrappedWidth = width
    this.lineHeight = lineHeight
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

    // Rust SoA stores layout proposals in f32; treat exact f32 quantization of idealWidth as fitting on one line.
    const hasSoftHyphen = entry.normalizedText.indexOf("\u00ad") >= 0
    const fits = !hasSoftHyphen && (width >= entry.idealWidth || width >= Math.fround(entry.idealWidth))
    if (fits && entry.single?.minimum === lineHeight) {
      this.fitWidth = entry.idealWidth
      if (sameWrappedLines(previous, entry.single)) return false
      this.wrapped = entry.single
      return true
    }

    if (!entry.handle && fits) {
      const { height, baseline } = boxFor(entry.ascent, entry.descent, lineHeight)
      const single = {
        minimum: lineHeight,
        height,
        lines: [{ text: entry.normalizedText, y: 0, height, baseline }],
      }
      entry.single = single
      this.fitWidth = entry.idealWidth
      if (sameWrappedLines(previous, single)) return false
      this.wrapped = single
      return true
    }

    const handle = this.ensureHandle()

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

      if (previous instanceof NativeLazyUniformWrapped && (previous.materialized || previous.ranges !== undefined)) {
        let prevRanges = previous.ranges
        if (!prevRanges) {
          prevRanges = this.addon.wrapNativeText(
            handle,
            previous.width,
            previous.rowHeight,
            previous.limit,
          ) as Int32Array
          previous.ranges = prevRanges
        }
        const prevCount = prevRanges[0] ?? 0
        const wrappedScratch = wrapUniformScratch(this.addon, handle, width, lineHeight, maxLines)
        const nextCount = wrappedScratch.ranges[0] ?? 0
        const sameMetrics = previous.rowHeight === rowHeight && previous.baseline === baseline
        const prefix = sameMetrics ? commonUniformRangePrefix(prevRanges, prevCount, wrappedScratch.ranges, nextCount) : 0
        if (sameMetrics && prefix === prevCount && prevCount === nextCount) {
          return false
        }
        const nextRanges = wrappedScratch.owned
          ? wrappedScratch.ranges
          : wrappedScratch.ranges.slice(0, wrappedScratch.len)
        this.wrapped = new NativeLazyUniformWrapped(
          this.addon,
          handle,
          entry.normalizedText,
          width,
          rowHeight,
          baseline,
          maxLines,
          nextCount,
          nextCount * rowHeight,
          nextRanges,
          prefix > 0 && previous.materialized ? previous.lines : undefined,
          prefix > 0 && previous.materialized ? prefix : 0,
        )
        return true
      }

      const nextCount = this.addon.countNativeTextLines(handle, width, maxLines)
      if (previous instanceof NativeLazyUniformWrapped && !previous.materialized) {
        previous.updateUnmaterialized(width, rowHeight, baseline, maxLines, nextCount, nextCount * rowHeight)
      } else {
        this.wrapped = new NativeLazyUniformWrapped(
          this.addon,
          handle,
          entry.normalizedText,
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

    const wrapped = this.addon.wrapNativeText(
      handle,
      fits ? Infinity : width,
      lineHeight,
      fits ? 1 : maxLines,
    ) as NativeNonUniformWrapResult
    const { ranges, metrics, height } = wrapped
    const lineCount = Math.floor(ranges.length / 3)
    const lines = new Array<TextLine>(lineCount)
    for (let i = 0; i < lineCount; i++) {
      const r = i * 3
      const m = i * 5
      lines[i] = {
        text: sliceLineText(entry.normalizedText, ranges[r], ranges[r + 1], ranges[r + 2]),
        y: metrics[m],
        height: metrics[m + 1],
        baseline: metrics[m + 2],
        ink: { left: metrics[m + 3], right: metrics[m + 4] },
      }
    }
    const next = { height, lines }
    if (fits) entry.single = { minimum: lineHeight, height, lines }
    this.fitWidth = fits ? entry.idealWidth : undefined
    if (sameWrappedLines(previous, next)) return false
    this.wrapped = next
    return true
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Native Paragraph (Rich Multi-Run + Bidi + PreWrap + Ellipsis + Tabular Nums)
// ─────────────────────────────────────────────────────────────────────────────

let wordSegmenter: Intl.Segmenter | undefined

function capitalStarts(text: string): Set<number> {
  const seg = wordSegmenter ??= new Intl.Segmenter(undefined, { granularity: "word" })
  const starts = new Set<number>()
  for (const { isWordLike, segment, index } of seg.segment(text)) {
    if (!isWordLike) continue
    const firstLetter = segment.search(/\p{L}/u)
    if (firstLetter >= 0) starts.add(index + firstLetter)
  }
  return starts
}

function titleCase(cluster: string): string {
  if (!/^\p{Lowercase}/u.test(cluster)) return cluster
  const [first, ...rest] = cluster.toUpperCase()
  return first + rest.join("").toLowerCase()
}

function resolveLetterSpacing(value: ParagraphSpecProps["letterSpacing"], font: string): number {
  if (typeof value === "number") return value
  if (value === undefined) return 0
  const size = /(?:^|\s)(\d+(?:\.\d+)?)px\b/.exec(font)
  return Number.parseFloat(value) * (size ? Number(size[1]) : 16)
}

function transformRuns(
  runs: readonly TextRun[],
  source: string,
  transform: NonNullable<ParagraphSpecProps["textTransform"]>,
): { texts: string[]; displayText: string; sourceOffsets: number[] } {
  const cased = transform === "lowercase" ? source.toLowerCase() :
    transform === "uppercase" ? source.toUpperCase() : undefined
  const starts = transform === "capitalize" ? capitalStarts(source) : undefined
  const sourceOffsets = [0]
  const texts: string[] = []
  let displayOffset = 0
  let sourceOffset = 0
  let displayText = ""
  for (let r = 0; r < runs.length; r++) {
    const raw = runs[r].text
    const ends = graphemeEnds(raw)
    let at = displayOffset
    let displayed = starts ? "" : raw
    for (let i = 1; i < ends.length; i++) {
      const start = ends[i - 1]
      const cluster = raw.slice(start, ends[i])
      const converted = starts ? (starts.has(sourceOffset + start) ? titleCase(cluster) : cluster) :
        transform === "lowercase" ? cluster.toLowerCase() : cluster.toUpperCase()
      if (starts) displayed += converted
      const len = converted.length
      for (let j = 0; j < len; j++) {
        sourceOffsets[at++] = sourceOffset + start + (cluster.length === len ? j : 0)
      }
    }
    sourceOffsets[at] = sourceOffset + raw.length
    if (cased !== undefined) displayed = cased.slice(displayOffset, at)
    texts.push(displayed)
    displayText += displayed
    displayOffset = at
    sourceOffset += raw.length
  }
  return { texts, displayText, sourceOffsets }
}

interface NativeParagraphEditReuse {
  readonly prev: NativeParagraphContent
  readonly reusedPrefix: number
  readonly middleBlocks: number
  readonly reusedSuffix: number
  readonly prevTotalBlocks: number
  readonly nextTotalBlocks: number
  readonly docDelta: number
  readonly singleRun: boolean
}

interface NativeParagraphContent {
  handle?: NativePreparedParagraphHandle
  readonly revision: number
  readonly locale: string
  readonly font: string
  readonly whiteSpace: NonNullable<ParagraphSpecProps["whiteSpace"]>
  readonly direction: TextDirection
  readonly letterSpacingProp: NonNullable<ParagraphSpecProps["letterSpacing"]>
  readonly tabularNums: boolean
  readonly textTransform: NonNullable<ParagraphSpecProps["textTransform"]>
  readonly text: string
  readonly displayText: string
  readonly normalizedText?: string
  readonly sourceOffsets?: readonly number[]
  readonly fontNames: readonly string[]
  readonly hasBidi: boolean
  readonly ascent?: number
  readonly descent?: number
  idealWidth?: number
  lowerBound?: number
  lastWrap?: ParagraphCache["wrapped"]
  lastFitWidth?: number
  editReuse?: NativeParagraphEditReuse
}

function sameFontNames(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

function diffStrings(prev: string, next: string): { prefixCut: number; prevSuffixCut: number; nextSuffixCut: number } {
  const pLen = prev.length
  const nLen = next.length
  const minLen = pLen < nLen ? pLen : nLen
  let prefix = 0
  if (minLen > 0) {
    if (pLen <= nLen && next.startsWith(prev)) {
      prefix = pLen
    } else if (nLen < pLen && prev.startsWith(next)) {
      prefix = nLen
    } else if (prev.charCodeAt(0) === next.charCodeAt(0)) {
      let lo = 1
      let hi = minLen
      while (lo < hi) {
        const mid = (lo + hi + 1) >>> 1
        if (prev.slice(lo, mid) === next.slice(lo, mid)) lo = mid
        else hi = mid - 1
      }
      prefix = lo
    }
  }
  const maxSuffix = minLen - prefix
  let suffix = 0
  if (maxSuffix > 0 && prev.charCodeAt(pLen - 1) === next.charCodeAt(nLen - 1)) {
    if (prev.slice(pLen - maxSuffix) === next.slice(nLen - maxSuffix)) {
      suffix = maxSuffix
    } else {
      let lo = 1
      let hi = maxSuffix
      while (lo < hi) {
        const mid = (lo + hi + 1) >>> 1
        if (prev.slice(pLen - mid, pLen - lo) === next.slice(nLen - mid, nLen - lo)) lo = mid
        else hi = mid - 1
      }
      suffix = lo
    }
  }
  return { prefixCut: prefix, prevSuffixCut: pLen - suffix, nextSuffixCut: nLen - suffix }
}

interface ParagraphWrapScratch {
  lineFloats: Float64Array
  lineInts: Int32Array
  fragInts: Int32Array
  fragFloats: Float64Array
  readonly meta: Float64Array
}

function createParagraphWrapScratch(): ParagraphWrapScratch {
  return {
    lineFloats: new Float64Array(64 * 6),
    lineInts: new Int32Array(64 * 3),
    fragInts: new Int32Array(128 * 7),
    fragFloats: new Float64Array(128 * 3),
    meta: new Float64Array(4),
  }
}

function decodeNativeParagraphLines(
  out: {
    readonly lineFloats: Float64Array
    readonly lineInts: Int32Array
    readonly fragInts: Int32Array
    readonly fragFloats: Float64Array
  },
  content: NativeParagraphContent,
  explicitLineCount?: number,
): ParagraphLine[] {
  const { lineFloats, lineInts, fragInts, fragFloats } = out
  const lineCount = explicitLineCount ?? Math.floor(lineInts.length / 3)
  const lines = new Array<ParagraphLine>(lineCount)
  const { displayText, normalizedText, sourceOffsets, fontNames } = content
  for (let l = 0; l < lineCount; l++) {
    const lf = l * 6
    const li = l * 3
    const lineDir: ResolvedDirection = lineInts[li] ? "rtl" : "ltr"
    const fragStart = lineInts[li + 1]
    const fragCount = lineInts[li + 2]
    const fragments = new Array<ParagraphFragment>(fragCount)
    for (let k = 0; k < fragCount; k++) {
      const fi = (fragStart + k) * 7
      const ff = (fragStart + k) * 3
      const fontSlot = fragInts[fi]
      const run = fragInts[fi + 1]
      const rawSrcStart = fragInts[fi + 2]
      const rawSrcEnd = fragInts[fi + 3]
      const sliceStart = fragInts[fi + 4]
      const sliceEnd = fragInts[fi + 5]
      const flags = fragInts[fi + 6]
      const dir: ResolvedDirection = (flags & FRAG_FLAG_RTL) !== 0 ? "rtl" : "ltr"
      const isEllipsis = (flags & FRAG_FLAG_ELLIPSIS) !== 0
      const hasHyphen = (flags & FRAG_FLAG_HYPHEN) !== 0
      const useNorm = (flags & FRAG_FLAG_NORMALIZED_SLICE) !== 0
      const x = fragFloats[ff]
      const advance = fragFloats[ff + 1]
      const paintOffset = fragFloats[ff + 2]

      let fragText: string
      if (isEllipsis) {
        fragText = ellipsis
      } else {
        const base = (useNorm && normalizedText !== undefined ? normalizedText : displayText).slice(sliceStart, sliceEnd)
        fragText = hasHyphen ? base + "-" : base
      }

      const fragment: ParagraphFragment = {
        text: fragText,
        font: fontNames[fontSlot] ?? content.font,
        x,
        advance,
        direction: dir,
      }
      if (paintOffset !== 0) fragment.paintOffset = paintOffset
      if (!isEllipsis) {
        const start = sourceOffsets ? (sourceOffsets[rawSrcStart] ?? rawSrcStart) : rawSrcStart
        const end = sourceOffsets ? (sourceOffsets[rawSrcEnd] ?? rawSrcEnd) : rawSrcEnd
        fragment.source = { run, start, end }
        if (sourceOffsets) {
          fragment.sourceOffsets = sourceOffsets.slice(rawSrcStart, rawSrcEnd + 1)
        }
      }
      fragments[k] = fragment
    }
    lines[l] = {
      y: lineFloats[lf],
      height: lineFloats[lf + 1],
      baseline: lineFloats[lf + 2],
      width: lineFloats[lf + 3],
      left: lineFloats[lf + 4],
      right: lineFloats[lf + 5],
      direction: lineDir,
      fragments,
    }
  }
  return lines
}

function rebaseNativeSuffixLine(line: ParagraphLine, yDelta: number, docDelta: number): ParagraphLine {
  if (yDelta === 0 && docDelta === 0) return line
  let fragments = line.fragments
  if (docDelta !== 0) {
    const nextFrags = new Array<ParagraphFragment>(fragments.length)
    for (let i = 0; i < fragments.length; i++) {
      const f = fragments[i]
      if (f.source) {
        nextFrags[i] = {
          ...f,
          source: { run: f.source.run, start: f.source.start + docDelta, end: f.source.end + docDelta },
        }
      } else {
        nextFrags[i] = f
      }
    }
    fragments = nextFrags
  }
  return {
    y: line.y + yDelta,
    height: line.height,
    baseline: line.baseline,
    width: line.width,
    left: line.left,
    right: line.right,
    direction: line.direction,
    fragments,
  }
}

function sameParagraphWrap(
  previous: ParagraphCache["wrapped"],
  width: number,
  lineHeight: number,
  maxLines: number,
  overflow: ParagraphSpecProps["overflow"],
): boolean {
  return previous?.width === width && previous.lineHeight === lineHeight &&
    previous.maxLines === maxLines && previous.overflow === overflow
}

/**
 * Lazy single-line paragraph wrap for zero-handle ASCII paragraphs that fit on one line.
 * Off-screen rows pay zero `ParagraphLine`/`ParagraphFragment` or native `PreparedParagraph` allocation.
 */
class LazySingleLineParagraphWrap {
  private materialized?: readonly ParagraphLine[]

  constructor(
    readonly width: number,
    readonly lineHeight: number,
    readonly maxLines: number,
    readonly overflow: NonNullable<ParagraphSpecProps["overflow"]>,
    readonly height: number,
    private readonly baseline: number,
    private readonly content: NativeParagraphContent,
    private readonly materializeTabular: () => readonly ParagraphLine[],
  ) {}

  get lines(): readonly ParagraphLine[] {
    if (this.materialized) return this.materialized
    const c = this.content
    if (c.displayText.length === 0) return this.materialized = []
    if (c.tabularNums) return this.materialized = this.materializeTabular()
    const ideal = c.idealWidth ?? 0
    return this.materialized = [{
      y: 0,
      height: this.height,
      baseline: this.baseline,
      width: ideal,
      left: 0,
      right: ideal,
      direction: "ltr",
      fragments: [{
        text: c.displayText,
        font: c.font,
        x: 0,
        advance: ideal,
        direction: "ltr",
        source: { run: 0, start: 0, end: c.displayText.length },
      }],
    }]
  }

  withWidth(width: number): LazySingleLineParagraphWrap {
    if (width === this.width) return this
    const clone = new LazySingleLineParagraphWrap(
      width, this.lineHeight, this.maxLines, this.overflow, this.height, this.baseline, this.content, this.materializeTabular,
    )
    clone.materialized = this.materialized
    return clone
  }
}

class NativeParagraphLayout implements ParagraphCache {
  wrapped?: ParagraphCache["wrapped"]
  fitWidth?: number
  private cachedCaretAdvances?: ParagraphCache["caretAdvances"]

  constructor(
    readonly runs: readonly TextRun[],
    readonly content: NativeParagraphContent,
    private readonly addon: NativeTextAddon,
    private readonly fontFor: (font: string, locale: string) => NativeTextFont,
    private readonly wrapScratch: ParagraphWrapScratch,
    private readonly clusters?: ClusterLayout,
  ) {}

  get text() { return this.content.text }
  get font() { return this.content.font }
  get whiteSpace() { return this.content.whiteSpace }
  get direction() { return this.content.direction }
  get revision() { return this.content.revision }
  get hasBidi() { return this.content.hasBidi }

  private ensureHandle(): NativePreparedParagraphHandle {
    const c = this.content
    if (c.handle) return c.handle
    const face = this.fontFor(c.font, c.locale)
    const wsCode: 0 | 1 = c.whiteSpace === "pre-wrap" ? 1 : 0
    const dirCode: 0 | 1 | 2 = c.direction === "ltr" ? 1 : c.direction === "rtl" ? 2 : 0
    const prepared = this.addon.prepareNativeParagraph(
      [face],
      [c.displayText],
      singleZeroSlot,
      singleZeroSpacing,
      wsCode,
      dirCode,
      c.tabularNums,
    )
    c.handle = prepared.handle
    if (prepared.idealWidth !== undefined && c.idealWidth === undefined) c.idealWidth = prepared.idealWidth
    return prepared.handle
  }

  get idealWidth(): number {
    return this.content.idealWidth ??= this.addon.paragraphWidthAtMost(this.ensureHandle(), Infinity)
  }

  widthAtMost(limit: number): number {
    const c = this.content
    if (limit <= 0) return 0
    if (c.idealWidth !== undefined) return Math.min(limit, c.idealWidth)
    if (limit <= (c.lowerBound ?? 0)) return limit
    // A strictly smaller answer proves the exact width. Equality proves only
    // a lower bound, reusable by any narrower query on this immutable content.
    const width = this.addon.paragraphWidthAtMost(this.ensureHandle(), limit)
    if (width < limit) c.idealWidth = width
    else if (width === limit) c.lowerBound = limit
    return width
  }

  get caretAdvances(): ParagraphCache["caretAdvances"] {
    if (this.cachedCaretAdvances !== undefined) return this.cachedCaretAdvances
    if (this.clusters?.caretAdvances) return this.cachedCaretAdvances = this.clusters.caretAdvances
    const read = this.addon.measureTextCarets
    if (!read) return undefined
    const fontFor = this.fontFor
    const locale = this.content.locale
    return this.cachedCaretAdvances = fragment =>
      read(fontFor(fragment.font, locale), fragment.text, fragment.direction === "rtl")
  }

  private runNativeWrap(
    handle: NativePreparedParagraphHandle,
    width: number,
    lineHeight: number,
    maxLines: number,
    overflow: NonNullable<ParagraphSpecProps["overflow"]>,
  ): { height: number; fitWidth: number | undefined; lines: ParagraphLine[] } {
    const content = this.content
    const wrapInto = this.addon.wrapNativeParagraphInto
    const overflowCode: 0 | 1 = overflow === "ellipsis" ? 1 : 0
    let height: number
    let rawFitWidth: number | undefined
    let lines: ParagraphLine[]
    if (wrapInto) {
      const scratch = this.wrapScratch
      const fallback = wrapInto(
        handle,
        width,
        lineHeight,
        maxLines,
        overflowCode,
        scratch.lineFloats,
        scratch.lineInts,
        scratch.fragInts,
        scratch.fragFloats,
        scratch.meta,
      )
      if (fallback === undefined) {
        height = scratch.meta[0]
        rawFitWidth = scratch.meta[1]
        lines = decodeNativeParagraphLines(scratch, content, scratch.meta[2] | 0)
      } else {
        height = fallback.height
        rawFitWidth = fallback.fitWidth
        lines = decodeNativeParagraphLines(fallback, content)
        const reqLines = scratch.meta[2] | 0
        const reqFrags = scratch.meta[3] | 0
        if (reqLines * 6 > scratch.lineFloats.length) {
          const cap = Math.max(reqLines * 2, 64)
          scratch.lineFloats = new Float64Array(cap * 6)
          scratch.lineInts = new Int32Array(cap * 3)
        }
        if (reqFrags * 7 > scratch.fragInts.length) {
          const cap = Math.max(reqFrags * 2, 128)
          scratch.fragInts = new Int32Array(cap * 7)
          scratch.fragFloats = new Float64Array(cap * 3)
        }
      }
    } else {
      const out = this.addon.wrapNativeParagraph(handle, width, lineHeight, maxLines, overflowCode)
      height = out.height
      rawFitWidth = out.fitWidth
      lines = decodeNativeParagraphLines(out, content)
    }
    const fitWidth = rawFitWidth !== undefined && Number.isFinite(rawFitWidth) ? rawFitWidth : undefined
    return { height, fitWidth, lines }
  }

  wrap(width: number, props: ParagraphSpecProps): boolean {
    const { maxLines = Infinity, overflow = "clip" } = props
    const lineHeight = dimension(props.lineHeight ?? 20)
    if (sameParagraphWrap(this.wrapped, width, lineHeight, maxLines, overflow)) return false
    const content = this.content
    if (content.lastWrap && content.lastFitWidth !== undefined && width >= content.lastFitWidth &&
        sameParagraphWrap(content.lastWrap, content.lastWrap.width, lineHeight, maxLines, overflow)) {
      this.wrapped = content.lastWrap.width === width
        ? content.lastWrap
        : (content.lastWrap.withWidth ? content.lastWrap.withWidth(width) : { ...content.lastWrap, width })
      this.fitWidth = content.lastFitWidth
      return true
    }

    // Zero-handle single-line fast path for proven ASCII paragraphs that fit on one line.
    if (
      !content.handle &&
      content.ascent !== undefined &&
      content.descent !== undefined &&
      content.idealWidth !== undefined &&
      maxLines >= 1 &&
      (width >= content.idealWidth || width >= Math.fround(content.idealWidth))
    ) {
      if (content.displayText.length === 0) {
        const empty = { width, lineHeight, maxLines, overflow, height: 0, lines: [] as ParagraphLine[] }
        content.lastWrap = empty
        content.lastFitWidth = 0
        this.wrapped = empty
        this.fitWidth = 0
        return true
      }
      const { height: rowHeight, baseline } = boxFor(content.ascent, content.descent, lineHeight)
      const lazy = new LazySingleLineParagraphWrap(
        width,
        lineHeight,
        maxLines,
        overflow,
        rowHeight,
        baseline,
        content,
        () => this.runNativeWrap(this.ensureHandle(), Infinity, lineHeight, maxLines, overflow).lines,
      )
      content.lastWrap = lazy
      content.lastFitWidth = content.idealWidth
      this.wrapped = lazy
      this.fitWidth = content.idealWidth
      return true
    }

    if (!sameParagraphWrap(content.lastWrap, width, lineHeight, maxLines, overflow)) {
      const handle = this.ensureHandle()
      const reuse = content.editReuse
      const prevWrap = reuse?.prev.lastWrap
      const prevFit = reuse?.prev.lastFitWidth
      const wrapRange = this.addon.wrapNativeParagraphRange
      if (
        wrapRange &&
        reuse &&
        reuse.singleRun &&
        !content.sourceOffsets &&
        maxLines === Infinity &&
        overflow === "clip" &&
        prevWrap &&
        prevFit !== undefined &&
        width >= prevFit &&
        reuse.prevTotalBlocks > 0 &&
        prevWrap.lines.length === reuse.prevTotalBlocks &&
        sameParagraphWrap(prevWrap, prevWrap.width, lineHeight, maxLines, overflow)
      ) {
        const P = reuse.reusedPrefix
        const M = reuse.middleBlocks
        const S = reuse.reusedSuffix
        const prevLines = prevWrap.lines
        const startY = P === 0 ? 0 : (prevLines[P - 1].y + prevLines[P - 1].height)
        const middleOut = M > 0
          ? wrapRange(handle, P, P + M, startY, width, lineHeight)
          : {
              height: 0,
              fitWidth: 0,
              lineFloats: new Float64Array(0),
              lineInts: new Int32Array(0),
              fragInts: new Int32Array(0),
              fragFloats: new Float64Array(0),
            }
        const middleLines = M > 0 ? decodeNativeParagraphLines(middleOut, content) : []
        const totalLines = P + middleLines.length + S
        const lines = new Array<ParagraphLine>(totalLines)
        for (let i = 0; i < P; i++) lines[i] = prevLines[i]
        for (let i = 0; i < middleLines.length; i++) lines[P + i] = middleLines[i]
        const suffixOffset = P + middleLines.length
        const prevSuffixStart = prevLines.length - S
        const newSuffixStartY = startY + middleOut.height
        let height = newSuffixStartY
        if (S > 0) {
          const oldSuffixStartY = prevLines[prevSuffixStart].y
          const yDelta = newSuffixStartY - oldSuffixStartY
          const docDelta = reuse.docDelta
          if (yDelta === 0 && docDelta === 0) {
            for (let i = 0; i < S; i++) lines[suffixOffset + i] = prevLines[prevSuffixStart + i]
          } else {
            for (let i = 0; i < S; i++) {
              lines[suffixOffset + i] = rebaseNativeSuffixLine(prevLines[prevSuffixStart + i], yDelta, docDelta)
            }
          }
          const last = lines[totalLines - 1]
          height = last.y + last.height
        }
        const middleFit = middleOut.fitWidth !== undefined && Number.isFinite(middleOut.fitWidth)
          ? middleOut.fitWidth
          : undefined
        let fitWidth: number | undefined
        if (middleFit !== undefined) {
          const ideal = this.idealWidth
          if (ideal <= width) fitWidth = ideal
        }
        content.lastWrap = { width, lineHeight, maxLines, overflow, height, lines }
        content.lastFitWidth = fitWidth
        this.wrapped = content.lastWrap
        this.fitWidth = content.lastFitWidth
        return true
      }

      const { height, fitWidth, lines } = this.runNativeWrap(handle, width, lineHeight, maxLines, overflow)
      content.lastWrap = { width, lineHeight, maxLines, overflow, height, lines }
      content.lastFitWidth = fitWidth
    }
    this.wrapped = content.lastWrap
    this.fitWidth = content.lastFitWidth
    return true
  }
}

const singleZeroSlot = new Int32Array(1)
const singleZeroSpacing = new Float64Array(1)

function paragraphKeyPart(value: string): string {
  return value.length + ":" + value
}

export class NativeTextCore implements TextLayoutEngine {
  private readonly entries = new PreparedEntries<NativePreparedEntry>(1024)
  private readonly simpleEntries = new PreparedEntries<NativePreparedEntry>(16384)
  private readonly paragraphs = new PreparedEntries<NativeParagraphContent>(1024)
  private readonly simpleParagraphs = new PreparedEntries<NativeParagraphContent>(16384)
  private readonly wrapScratch = createParagraphWrapScratch()
  private readonly prepTextMeta = new Float64Array(4)
  private prepFontSlots = new Int32Array(16)
  private prepLetterSpacings = new Float64Array(16)
  private last?: { revision: number; locale: string; font: string; prefix: string; entry?: NativePreparedEntry }
  private lastParagraph?: { content: NativeParagraphContent; prefix: string }

  constructor(
    private readonly addon: NativeTextAddon,
    private readonly fontFor: (font: string, locale: string) => NativeTextFont,
    private readonly getLocale: () => string,
    private readonly decimals: DecimalRuns<NativeTextFont>,
    private readonly clusters?: ClusterLayout,
  ) {}

  measureText(font: string, text: string, direction?: ResolvedDirection): number {
    if (direction !== "rtl") {
      const composed = this.decimals.measure(font, text)
      if (composed) return composed.width
    }
    return this.addon.measureTextWidth(this.fontFor(font, this.getLocale()), text, direction === "rtl", true)
  }

  prepareText(previous: TextCache | undefined, props: PlainTextProps, revision: number): TextCache {
    const font = props.font ?? props.style?.font ?? defaultFont
    if (previous && previous.text === props.text && previous.font === font && previous.revision === revision) return previous
    const locale = this.getLocale()
    let last = this.last
    if (last?.revision !== revision || last.font !== font || last.locale !== locale) {
      last = this.last = {
        revision,
        locale,
        font,
        prefix: `${revision}|${locale.length}:${locale}|${font.length}|${font}\0`,
      }
    }
    if (last.entry && last.entry.text === props.text) {
      return new NativeTextCache(props.text, font, revision, last.entry, this.addon, this.fontFor)
    }
    const cacheKey = props.text.length <= maxCachedTextLength ? last.prefix + props.text : undefined
    let entry = cacheKey === undefined ? undefined : (this.simpleEntries.get(cacheKey) ?? this.entries.get(cacheKey))
    if (!entry) {
      const composed = this.decimals.measure(font, props.text, revision)
      if (composed) {
        entry = {
          text: props.text,
          normalizedText: props.text,
          font,
          locale,
          revision,
          idealWidth: composed.width,
          uniformVertical: true,
          ascent: composed.extents.ascent,
          descent: composed.extents.descent,
        }
      } else {
        const face = this.fontFor(font, locale)
        const prepInto = this.addon.prepareNativeTextInto
        if (prepInto) {
          const fallback = prepInto(face, props.text, 0, this.prepTextMeta)
          if (fallback === undefined) {
            entry = {
              text: props.text,
              normalizedText: props.text,
              font,
              locale,
              revision,
              idealWidth: this.prepTextMeta[0],
              uniformVertical: true,
              ascent: this.prepTextMeta[1],
              descent: this.prepTextMeta[2],
            }
          } else if (fallback !== null) {
            entry = {
              text: props.text,
              normalizedText: fallback.normalizedText ?? props.text,
              font,
              locale,
              revision,
              handle: fallback.handle,
              idealWidth: fallback.idealWidth,
              uniformVertical: fallback.uniformVertical,
              ascent: fallback.ascent,
              descent: fallback.descent,
            }
          }
        }
        if (!entry) {
          const prepared = this.addon.prepareNativeText(face, props.text, 0)
          entry = {
            text: props.text,
            normalizedText: prepared.normalizedText ?? props.text,
            font,
            locale,
            revision,
            handle: prepared.handle,
            idealWidth: prepared.idealWidth,
            uniformVertical: prepared.uniformVertical,
            ascent: prepared.ascent,
            descent: prepared.descent,
          }
        }
      }
      if (cacheKey !== undefined) {
        if (entry.handle) this.entries.set(cacheKey, entry)
        else this.simpleEntries.set(cacheKey, entry)
      }
    }
    if (cacheKey !== undefined) last.entry = entry
    return new NativeTextCache(props.text, font, revision, entry, this.addon, this.fontFor)
  }

  prepareParagraph(
    previous: ParagraphCache | undefined,
    props: ParagraphSpecProps,
    revision: number,
  ): ParagraphCache {
    this.clusters?.useRevision(revision)
    const {
      runs,
      whiteSpace = "normal",
      direction = "auto",
      letterSpacing: letterSpacingProp = 0,
      textTransform = "none",
    } = props
    const font = props.font ?? props.style?.font ?? defaultFont
    const tabularNums = props.tabularNums === true
    const locale = this.getLocale()

    const sameStyle = (c: NativeParagraphContent) =>
      c.revision === revision && c.locale === locale && c.font === font && c.whiteSpace === whiteSpace &&
      c.direction === direction && c.letterSpacingProp === letterSpacingProp &&
      c.tabularNums === tabularNums && c.textTransform === textTransform
    if (previous instanceof NativeParagraphLayout && sameStyle(previous.content) && equalRunMetrics(previous.runs, runs)) {
      return previous
    }

    let keyLen = font.length + runs.length
    for (let i = 0; i < runs.length && keyLen <= maxCachedTextLength; i++) {
      const rf = runs[i].font
      keyLen += runs[i].text.length + (rf && rf !== font ? rf.length : 0)
    }

    let cacheKey: string | undefined
    let prefix = ""
    if (keyLen <= maxCachedTextLength) {
      const last = this.lastParagraph
      prefix = last && sameStyle(last.content) ? last.prefix :
        `${revision}|${tabularNums ? 1 : 0}|${paragraphKeyPart(whiteSpace)}${paragraphKeyPart(locale)}${paragraphKeyPart(direction)}${paragraphKeyPart(textTransform)}${paragraphKeyPart(String(letterSpacingProp))}${paragraphKeyPart(font)}`
      let key = prefix
      for (let i = 0; i < runs.length; i++) {
        const rf = runs[i].font === font ? undefined : runs[i].font
        key += paragraphKeyPart(runs[i].text) + (rf === undefined ? "-" : paragraphKeyPart(rf))
      }
      cacheKey = key
    }

    let content = cacheKey !== undefined ? (this.simpleParagraphs.get(cacheKey) ?? this.paragraphs.get(cacheKey)) : undefined
    if (!content) {
      const runCount = runs.length
      // Fast zero-handle probe for simple single-run Normal LTR paragraphs (e.g. `<Text overflow="ellipsis">`,
      // `<Text align="end">`, `<Text tabularNums>`): avoids Rust `PreparedParagraph` + `napi_wrap` + `napi_ref`.
      const prepInto = this.addon.prepareNativeTextInto
      if (
        prepInto &&
        runCount === 1 &&
        whiteSpace === "normal" &&
        direction !== "rtl" &&
        letterSpacingProp === 0 &&
        textTransform === "none" &&
        (runs[0].font === undefined || runs[0].font === font)
      ) {
        const text = runs[0].text
        const face = this.fontFor(font, locale)
        const probe = prepInto(face, text, tabularNums ? 6 : 4, this.prepTextMeta)
        if (probe === undefined) {
          content = {
            revision,
            locale,
            font,
            whiteSpace,
            direction,
            letterSpacingProp,
            tabularNums,
            textTransform,
            text,
            displayText: text,
            fontNames: [font],
            hasBidi: false,
            ascent: this.prepTextMeta[1],
            descent: this.prepTextMeta[2],
            idealWidth: this.prepTextMeta[0],
          }
          if (cacheKey !== undefined) this.simpleParagraphs.set(cacheKey, content)
        }
      }
    }
    if (!content) {
      const runCount = runs.length
      let source = ""
      for (let i = 0; i < runCount; i++) source += runs[i].text
      const fontNames: string[] = [font]
      const fontHandles: NativeTextFont[] = [this.fontFor(font, locale)]
      let fontMap: Map<string, number> | undefined
      if (runCount > this.prepFontSlots.length) {
        let cap = this.prepFontSlots.length * 2
        while (cap < runCount) cap *= 2
        this.prepFontSlots = new Int32Array(cap)
        this.prepLetterSpacings = new Float64Array(cap)
      }
      const fontSlots = this.prepFontSlots
      const letterSpacings = this.prepLetterSpacings

      let texts: string[]
      let displayText: string
      let sourceOffsets: readonly number[] | undefined
      if (textTransform === "none") {
        texts = new Array<string>(runCount)
        displayText = source
        for (let i = 0; i < runCount; i++) texts[i] = runs[i].text
      } else {
        const tr = transformRuns(runs, source, textTransform)
        texts = tr.texts
        displayText = tr.displayText
        sourceOffsets = tr.sourceOffsets
      }

      const zeroSpacing = letterSpacingProp === 0
      const baseSpacing = zeroSpacing ? 0 : resolveLetterSpacing(letterSpacingProp, font)
      for (let i = 0; i < runCount; i++) {
        const rf = runs[i].font
        if (rf === undefined || rf === font) {
          fontSlots[i] = 0
          letterSpacings[i] = baseSpacing
        } else {
          if (!fontMap) fontMap = new Map<string, number>([[font, 0]])
          let slot = fontMap.get(rf)
          if (slot === undefined) {
            slot = fontNames.length
            fontMap.set(rf, slot)
            fontNames.push(rf)
            fontHandles.push(this.fontFor(rf, locale))
          }
          fontSlots[i] = slot
          letterSpacings[i] = zeroSpacing ? 0 : resolveLetterSpacing(letterSpacingProp, rf)
        }
      }

      const wsCode: 0 | 1 = whiteSpace === "pre-wrap" ? 1 : 0
      const dirCode: 0 | 1 | 2 = direction === "ltr" ? 1 : direction === "rtl" ? 2 : 0
      let prepared: ReturnType<NativeTextAddon["prepareNativeParagraph"]> | undefined
      let editReuse: NativeParagraphEditReuse | undefined

      const prepareEdit = this.addon.prepareNativeParagraphFromEdit
      if (
        prepareEdit &&
        previous instanceof NativeParagraphLayout &&
        previous.content.handle !== undefined &&
        sameStyle(previous.content) &&
        whiteSpace === "pre-wrap" &&
        textTransform === "none" &&
        displayText.length > 0 &&
        previous.content.displayText.length > 0 &&
        sameFontNames(previous.content.fontNames, fontNames)
      ) {
        const { prefixCut, prevSuffixCut, nextSuffixCut } = diffStrings(previous.content.displayText, displayText)
        if (prefixCut > 0 || prevSuffixCut < previous.content.displayText.length) {
          const runDocStarts = new Int32Array(runCount)
          const runDocEnds = new Int32Array(runCount)
          let docPos = 0
          for (let i = 0; i < runCount; i++) {
            runDocStarts[i] = docPos
            docPos += texts[i].length
            runDocEnds[i] = docPos
          }
          const edited = prepareEdit(
            previous.content.handle,
            prefixCut,
            prevSuffixCut,
            fontHandles,
            displayText.slice(prefixCut, nextSuffixCut),
            fontSlots.subarray(0, runCount),
            runDocStarts,
            runDocEnds,
            letterSpacings.subarray(0, runCount),
            wsCode,
            dirCode,
            tabularNums,
          )
          prepared = edited
          previous.content.editReuse = undefined
          if (edited.reusedPrefixBlocks > 0 || edited.reusedSuffixBlocks > 0) {
            editReuse = {
              prev: previous.content,
              reusedPrefix: edited.reusedPrefixBlocks,
              middleBlocks: edited.middleBlocks,
              reusedSuffix: edited.reusedSuffixBlocks,
              prevTotalBlocks: edited.prevTotalBlocks,
              nextTotalBlocks: edited.nextTotalBlocks,
              docDelta: displayText.length - previous.content.displayText.length,
              singleRun: runCount === 1 && previous.runs.length === 1,
            }
          }
        }
      }

      if (!prepared) {
        prepared = this.addon.prepareNativeParagraph(
          fontHandles,
          texts,
          fontSlots,
          letterSpacings,
          wsCode,
          dirCode,
          tabularNums,
        )
      }
      content = {
        handle: prepared.handle,
        revision,
        locale,
        font,
        whiteSpace,
        direction,
        letterSpacingProp,
        tabularNums,
        textTransform,
        text: source,
        displayText,
        normalizedText: prepared.normalizedText,
        sourceOffsets,
        fontNames,
        hasBidi: prepared.hasBidi,
        idealWidth: prepared.idealWidth,
        editReuse,
      }
      if (cacheKey !== undefined) this.paragraphs.set(cacheKey, content)
    }

    if (cacheKey !== undefined && this.lastParagraph?.prefix !== prefix) this.lastParagraph = { content, prefix }
    return new NativeParagraphLayout(runs, content, this.addon, this.fontFor, this.wrapScratch, this.clusters)
  }

  wrapEditorText(paragraph: string, width: number, font: string): EditorLineBreak[] {
    if (!paragraph) return []
    const face = this.fontFor(font, this.getLocale())
    const packed = this.addon.wrapNativeEditorText(face, paragraph, width)
    const count = packed.length >>> 1
    const result = new Array<EditorLineBreak>(count)
    for (let i = 0; i < count; i++) {
      result[i] = { end: packed[i * 2], hyphen: packed[i * 2 + 1] !== 0 }
    }
    return result
  }

  clear(): void {
    this.clusters?.clear()
    this.decimals.clear()
    this.entries.clear()
    this.simpleEntries.clear()
    this.paragraphs.clear()
    this.simpleParagraphs.clear()
    this.last = undefined
    this.lastParagraph = undefined
  }
}
