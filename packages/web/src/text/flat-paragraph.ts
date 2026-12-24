import {
  baseLevel,
  dimension,
  graphemeEnds,
  needsBidi,
  reorderRuns,
  resolveBidi,
  trailingStart,
  type BidiCache,
  type BidiLayout,
  type GlyphMetrics,
  type ParagraphCache,
  type ParagraphFragment,
  type ParagraphLine,
  type ParagraphSpecProps,
  type ResolvedDirection,
  type TextDirection,
  type TextRun,
} from "@sunglint/ui/host"
import {
  boxFor,
  isAsciiWhitespaceCode,
  isHardBreakCode,
  segmentText,
  SegmentKind,
  type FontVerticalMetrics,
  type MeasureGlyph,
} from "./line-break"
import type { TwoGenLineCache } from "./two-gen-cache"

const EPS = 1e-6
const ELLIPSIS = "…"

// Block classification flags stored in `FlatParagraphDoc.blockFlags`
const BLOCK_UNCLASSIFIED = 0
const BLOCK_FAST_LTR = 1
const BLOCK_FAST_RTL = 2
const BLOCK_FAST_BIDI = 3
const BLOCK_SLOW = 4

export interface ParagraphEditReuse {
  readonly prev: FlatParagraphDoc
  readonly reusedPrefix: number
  readonly middleBlocks: number
  readonly reusedSuffix: number
  readonly prevTotalBlocks: number
  readonly nextTotalBlocks: number
  readonly docDelta: number
}

interface SlowUnit {
  readonly text: string
  readonly run: number
  readonly fontSlot: number
  readonly font: string
  readonly letterSpacing: number
  readonly docStart: number // UTF-16 offset in displayText
  readonly docEnd: number   // UTF-16 offset in displayText
  readonly advance: number
  readonly paintOffset: number
  readonly isSpace: boolean
  readonly isSoftHyphen: boolean
  readonly isTabDigit: boolean
  readonly bidiLevel: number
  readonly normStart: number // offset in block's normalized text
  readonly normEnd: number
}

interface SlowChunk {
  readonly kind: SegmentKind
  readonly unitStart: number
  readonly unitEnd: number
  readonly totalAdvance: number
  readonly hasSoftHyphen: boolean
}

interface SlowBlock {
  readonly blockIndex: number
  readonly docStart: number
  readonly docEnd: number
  readonly sepEnd: number
  readonly firstRun: number
  readonly normText: string
  readonly collapsedWs: boolean
  readonly baseLevel: number
  readonly bidi?: BidiLayout
  readonly units: readonly SlowUnit[]
  readonly chunks: readonly SlowChunk[]
  readonly naturalWidth: number
  readonly hasSoftHyphens: boolean
}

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

export function resolveLetterSpacing(value: ParagraphSpecProps["letterSpacing"], font: string): number {
  if (typeof value === "number") return value
  if (value === undefined) return 0
  const size = /(?:^|\s)(\d+(?:\.\d+)?)px\b/.exec(font)
  return Number.parseFloat(value) * (size ? Number(size[1]) : 16)
}

export function transformRuns(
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

/** O(log N) exact common UTF-16 prefix with 64-char fast probe (SIMD memcmp via slice). */
export function findCommonPrefix(a: string, b: string, maxLen: number): number {
  if (maxLen <= 0) return 0
  if (a.length <= b.length && b.startsWith(a)) return a.length
  if (b.length < a.length && a.startsWith(b)) return b.length
  const probe = maxLen < 64 ? maxLen : 64
  if (a.slice(0, probe) !== b.slice(0, probe)) {
    let lo = 0
    while (lo < probe && a.charCodeAt(lo) === b.charCodeAt(lo)) lo++
    return lo
  }
  let lo = probe
  let hi = maxLen
  while (hi - lo > 32) {
    const mid = (lo + hi + 1) >>> 1
    if (a.slice(lo, mid) === b.slice(lo, mid)) lo = mid
    else hi = mid - 1
  }
  while (lo < hi && a.charCodeAt(lo) === b.charCodeAt(lo)) lo++
  return lo
}

/** O(log N) exact common UTF-16 suffix with 64-char fast probe. */
export function findCommonSuffix(a: string, b: string, maxLen: number): number {
  if (maxLen <= 0) return 0
  const al = a.length
  const bl = b.length
  if (a.slice(al - maxLen) === b.slice(bl - maxLen)) return maxLen
  const probe = maxLen < 64 ? maxLen : 64
  if (a.slice(al - probe, al) !== b.slice(bl - probe, bl)) {
    let lo = 0
    while (lo < probe && a.charCodeAt(al - 1 - lo) === b.charCodeAt(bl - 1 - lo)) lo++
    return lo
  }
  let lo = probe
  let hi = maxLen
  while (hi - lo > 32) {
    const mid = (lo + hi + 1) >>> 1
    if (a.slice(al - mid, al - lo) === b.slice(bl - mid, bl - lo)) lo = mid
    else hi = mid - 1
  }
  while (lo < hi && a.charCodeAt(al - 1 - lo) === b.charCodeAt(bl - 1 - lo)) lo++
  return lo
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

function rebaseSuffixLine(line: ParagraphLine, yDelta: number, docDelta: number): ParagraphLine {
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

function mapSourceOffset(sourceOffsets: readonly number[] | undefined, displayOffset: number): number {
  return sourceOffsets ? (sourceOffsets[displayOffset] ?? displayOffset) : displayOffset
}

export interface FastBidiSubRun {
  readonly start: number
  readonly end: number
  readonly level: number
  readonly dir: ResolvedDirection
  readonly advance: number
}

export interface FastLineEntry {
  readonly width: number
  readonly uniform: boolean
  readonly flag: number // BLOCK_FAST_LTR | BLOCK_FAST_RTL | BLOCK_FAST_BIDI | BLOCK_SLOW
  readonly baseLevel: number
  readonly runs?: readonly FastBidiSubRun[]
}

export interface ParagraphMeasurementHost {
  readonly measure: (font: string, text: string, direction: ResolvedDirection, revision: number) => GlyphMetrics
  readonly lineCache: TwoGenLineCache<GlyphMetrics>
  readonly fastLineCache: TwoGenLineCache<FastLineEntry>
  readonly fontMetricsFor: (font: string, revision: number) => FontVerticalMetrics
  readonly digitCellFor: (font: string, revision: number) => number
  readonly ellipsisWidthFor: (font: string, dir: ResolvedDirection, revision: number) => number
  readonly bucketKeyFor: (font: string, dir: ResolvedDirection, revision: number) => string
}

/** Fast O(n) UTF-16 code-unit check for any RTL / Bidi control character (zero bidi-js overhead on ASCII/Latin/CJK). */
function hasBidiCodeUnit(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const u = text.charCodeAt(i)
    if (u < 0x0590) continue
    if (
      (u >= 0x0590 && u <= 0x08ff) ||
      u === 0x200f ||
      (u >= 0x202a && u <= 0x202e) ||
      (u >= 0x2066 && u <= 0x2069) ||
      (u >= 0xfb1d && u <= 0xfdff) ||
      (u >= 0xfe70 && u <= 0xfeff) ||
      u === 0xd802 || u === 0xd803 || u === 0xd83a || u === 0xd83b
    ) {
      return true
    }
  }
  return false
}

/** True when every UTF-16 code unit in `text` is a standalone grapheme (no combining marks, surrogates, controls, or CRLF). */
function isSimpleGraphemeUnits(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    if (c < 0x20 || (c >= 0x0300 && c < 0x05d0) || (c > 0x05ea && c >= 0x0300)) return false
  }
  return true
}

/**
 * Tier-2 Lazy-Segmentation Flat Paragraph Document (`FlatParagraphDoc`).
 *
 * - Stores hard-break blocks in flat contiguous TypedArrays:
 *   `lineBounds` (`Int32Array`, stride 3: `[bodyStart, bodyEnd, sepEnd]`),
 *   `lineWidths` (`Float64Array`, `-1` = unmeasured),
 *   `blockFlags` (`Uint8Array`).
 * - Discovers blocks lazily on demand (`ensureBlock`), so `maxLines = 1` clipping on huge
 *   documents scans only block 0 (+ 1 char lookahead for `ellipsis`).
 * - Phase 1 fast path measures whole lines directly via `TwoGenLineCache` with zero tokenization
 *   when `lineWidth <= maxWidth`; Phase 2 lazily upgrades individual blocks on overflow or rich features.
 * - Supports O(log N) prefix/suffix diff reuse across edits with strict hard-break + CRLF seam guard.
 */
export class FlatParagraphDoc {
  readonly cacheEpoch: number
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
  readonly sourceOffsets?: readonly number[]
  readonly fontNames: readonly string[]
  readonly runStarts: Int32Array
  readonly runEnds: Int32Array
  readonly runFontSlots: Int32Array
  readonly runLetterSpacings: Float64Array
  readonly soleRunIndex: number
  readonly singleRun: boolean
  readonly hasLetterSpacing: boolean
  readonly hasMixedFonts: boolean
  readonly canUseFastPath: boolean
  readonly baseMetrics: FontVerticalMetrics
  readonly ltrBucketKey: string
  readonly rtlBucketKey: string
  readonly fastLineBucketKey: string

  // Flat block TypedArrays (grown dynamically on lazy discovery)
  lineBounds!: Int32Array
  lineWidths!: Float64Array
  blockFlags!: Uint8Array
  blockCount = 0
  scannedPos = 0
  allDiscovered = false

  // Lazy per-block slow state & document-wide bidi cache
  private _hasBidi?: boolean
  private bidiCache?: BidiCache
  private slowBlocks?: Map<number, SlowBlock>

  // Lazy `widthAtMost` witness state (Axiom A1 / §4.3)
  scannedWidthUpTo = 0
  witnessedMaxWidth = 0
  idealWidth?: number

  // Cached wrap snapshot & edit reuse
  lastWrap?: ParagraphCache["wrapped"]
  lastFitWidth?: number
  editReuse?: ParagraphEditReuse

  constructor(
    readonly host: ParagraphMeasurementHost,
    params: {
      cacheEpoch: number
      revision: number
      locale: string
      font: string
      whiteSpace: NonNullable<ParagraphSpecProps["whiteSpace"]>
      direction: TextDirection
      letterSpacingProp: NonNullable<ParagraphSpecProps["letterSpacing"]>
      tabularNums: boolean
      textTransform: NonNullable<ParagraphSpecProps["textTransform"]>
      text: string
      displayText: string
      sourceOffsets?: readonly number[]
      fontNames: readonly string[]
      runStarts: Int32Array
      runEnds: Int32Array
      runFontSlots: Int32Array
      runLetterSpacings: Float64Array
    },
    previous?: FlatParagraphDoc,
  ) {
    this.cacheEpoch = params.cacheEpoch
    this.revision = params.revision
    this.locale = params.locale
    this.font = params.font
    this.whiteSpace = params.whiteSpace
    this.direction = params.direction
    this.letterSpacingProp = params.letterSpacingProp
    this.tabularNums = params.tabularNums
    this.textTransform = params.textTransform
    this.text = params.text
    this.displayText = params.displayText
    this.sourceOffsets = params.sourceOffsets
    this.fontNames = params.fontNames
    this.runStarts = params.runStarts
    this.runEnds = params.runEnds
    this.runFontSlots = params.runFontSlots
    this.runLetterSpacings = params.runLetterSpacings
    let nonEmptyRuns = 0
    let soleRunIndex = 0
    for (let i = 0; i < params.runStarts.length; i++) {
      if (params.runEnds[i] > params.runStarts[i]) {
        nonEmptyRuns++
        soleRunIndex = i
      }
    }
    this.soleRunIndex = nonEmptyRuns <= 1 ? soleRunIndex : -1
    this.singleRun = nonEmptyRuns <= 1
    let hasSpacing = false
    for (let i = 0; i < params.runLetterSpacings.length; i++) {
      if (params.runLetterSpacings[i] !== 0) { hasSpacing = true; break }
    }
    this.hasLetterSpacing = hasSpacing
    this.hasMixedFonts = params.fontNames.length > 1
    this.canUseFastPath =
      params.whiteSpace === "pre-wrap" &&
      this.singleRun &&
      !this.hasMixedFonts &&
      !hasSpacing &&
      !params.tabularNums &&
      !params.sourceOffsets
    this.baseMetrics = host.fontMetricsFor(params.font, params.revision)
    this.ltrBucketKey = host.bucketKeyFor(params.font, "ltr", params.revision)
    this.rtlBucketKey = host.bucketKeyFor(params.font, "rtl", params.revision)
    this.fastLineBucketKey = `${this.ltrBucketKey}|${params.direction}`

    if (params.displayText.length === 0) {
      this.lineBounds = new Int32Array(0)
      this.lineWidths = new Float64Array(0)
      this.blockFlags = new Uint8Array(0)
      this.allDiscovered = true
      this.idealWidth = 0
      return
    }

    if (params.whiteSpace === "normal") {
      this.lineBounds = new Int32Array([0, params.displayText.length, params.displayText.length])
      this.lineWidths = new Float64Array([-1])
      this.blockFlags = new Uint8Array([BLOCK_SLOW])
      this.blockCount = 1
      this.scannedPos = params.displayText.length
      this.allDiscovered = true
      this._hasBidi = params.direction === "rtl" || needsBidi(params.displayText)
      return
    }

    // Attempt O(log N) prefix/suffix block reuse from `previous` on single-run pre-wrap edits
    if (
      previous &&
      previous.allDiscovered &&
      previous.blockCount > 0 &&
      this.canUseFastPath &&
      previous.canUseFastPath &&
      previous.font === params.font &&
      previous.direction === params.direction &&
      previous.cacheEpoch === params.cacheEpoch &&
      previous.revision === params.revision &&
      previous.locale === params.locale
    ) {
      const built = this.tryBuildFromEdit(previous)
      if (built) return
    }

    // Fresh lazy pre-wrap document: allocate small initial capacity (grows lazily)
    const initCap = 8
    this.lineBounds = new Int32Array(initCap * 3)
    this.lineWidths = new Float64Array(initCap)
    this.lineWidths.fill(-1)
    this.blockFlags = new Uint8Array(initCap)
    if (params.direction === "rtl") this._hasBidi = true
  }

  getHasBidi(): boolean {
    if (this._hasBidi !== undefined) return this._hasBidi
    return this._hasBidi = this.direction === "rtl" || needsBidi(this.displayText)
  }

  private tryBuildFromEdit(prev: FlatParagraphDoc): boolean {
    const prevText = prev.displayText
    const nextText = this.displayText
    const minLen = prevText.length < nextText.length ? prevText.length : nextText.length
    const prefixCut = findCommonPrefix(prevText, nextText, minLen)
    const maxSuffix = minLen - prefixCut
    const suffixLen = findCommonSuffix(prevText, nextText, maxSuffix)
    if (prefixCut === 0 && suffixLen === 0) return false

    const prevSuffixCut = prevText.length - suffixLen
    const nextSuffixCut = nextText.length - suffixLen
    const prevTotal = prev.blockCount
    const prevBounds = prev.lineBounds

    // 1. Binary search largest closed prefix block count P whose sepEnd <= prefixCut
    //    AND whose terminating break does not form a split/merged CRLF seam.
    let lo = 0
    let hi = prevTotal
    while (lo < hi) {
      const mid = (lo + hi + 1) >>> 1
      if (prevBounds[(mid - 1) * 3 + 2] <= prefixCut) lo = mid
      else hi = mid - 1
    }
    let P = lo
    while (P > 0) {
      const bodyEnd = prevBounds[(P - 1) * 3 + 1]
      const sepEnd = prevBounds[(P - 1) * 3 + 2]
      // Guard CRLF seam: if block P-1 ended with a lone '\r' (sepEnd === bodyEnd + 1)
      // and the very next char in `nextText` is '\n', the edit merged '\r' + '\n'!
      if (
        sepEnd === bodyEnd + 1 &&
        prevText.charCodeAt(bodyEnd) === 13 &&
        sepEnd < nextText.length &&
        nextText.charCodeAt(sepEnd) === 10
      ) {
        P--
        continue
      }
      // Also guard: if block P-1 had no terminating break (it was the last block without trailing \n)
      // and nextText appends right after it without a break, it's NOT a closed hard-break block!
      if (sepEnd === bodyEnd && sepEnd < nextText.length) {
        P--
        continue
      }
      break
    }

    const prefixEndPos = P > 0 ? prevBounds[(P - 1) * 3 + 2] : 0

    // 2. Binary search earliest closed suffix block index `suffixStartIdx >= P` whose
    //    docStart >= prevSuffixCut AND whose preceding char is not a CRLF seam conflict.
    lo = P
    hi = prevTotal
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (prevBounds[mid * 3] >= prevSuffixCut) hi = mid
      else lo = mid + 1
    }
    let suffixStartIdx = lo
    const docDelta = nextText.length - prevText.length
    while (suffixStartIdx < prevTotal) {
      const prevStart = prevBounds[suffixStartIdx * 3]
      const nextStart = prevStart + docDelta
      if (nextStart < prefixEndPos) {
        suffixStartIdx++
        continue
      }
      // Guard CRLF seam at suffix start: if `nextStart > 0` and char before `nextStart` is '\r'
      // while char at `nextStart` is '\n', or if `nextStart > prefixEndPos` and char before `nextStart`
      // is NOT a hard break, block `suffixStartIdx` is not aligned to a hard-break boundary!
      if (nextStart > prefixEndPos) {
        const prevCh = nextText.charCodeAt(nextStart - 1)
        if (!isHardBreakCode(prevCh)) {
          suffixStartIdx++
          continue
        }
        if (prevCh === 13 && nextText.charCodeAt(nextStart) === 10) {
          suffixStartIdx++
          continue
        }
      }
      break
    }

    const S = prevTotal - suffixStartIdx
    if (P === 0 && S === 0) return false

    const nextSuffixStartPos = S > 0 ? prevBounds[suffixStartIdx * 3] + docDelta : nextText.length

    // 3. Scan ONLY the edited middle range [prefixEndPos, nextSuffixStartPos)
    const midStarts: number[] = []
    const midEnds: number[] = []
    const midSeps: number[] = []
    let pos = prefixEndPos
    let lineStart = pos
    while (pos < nextSuffixStartPos) {
      const c = nextText.charCodeAt(pos)
      if (isHardBreakCode(c)) {
        const sepEnd = c === 13 && pos + 1 < nextSuffixStartPos && nextText.charCodeAt(pos + 1) === 10 ? pos + 2 : pos + 1
        midStarts.push(lineStart)
        midEnds.push(pos)
        midSeps.push(sepEnd)
        pos = sepEnd
        lineStart = sepEnd
      } else {
        pos++
      }
    }
    if (lineStart < nextSuffixStartPos) {
      midStarts.push(lineStart)
      midEnds.push(nextSuffixStartPos)
      midSeps.push(nextSuffixStartPos)
    }

    const M = midStarts.length
    const total = P + M + S
    const bounds = new Int32Array(total * 3)
    const widths = new Float64Array(total)
    const flags = new Uint8Array(total)

    // Copy prefix [0..P)
    if (P > 0) {
      bounds.set(prevBounds.subarray(0, P * 3), 0)
      widths.set(prev.lineWidths.subarray(0, P), 0)
      flags.set(prev.blockFlags.subarray(0, P), 0)
    }
    // Fill middle [P..P+M)
    for (let i = 0; i < M; i++) {
      const dst = (P + i) * 3
      bounds[dst] = midStarts[i]
      bounds[dst + 1] = midEnds[i]
      bounds[dst + 2] = midSeps[i]
      widths[P + i] = -1
      flags[P + i] = BLOCK_UNCLASSIFIED
    }
    // Copy & rebase suffix [P+M..total)
    if (S > 0) {
      const dstBlock = P + M
      if (docDelta === 0) {
        bounds.set(prevBounds.subarray(suffixStartIdx * 3, prevTotal * 3), dstBlock * 3)
      } else {
        for (let i = 0; i < S; i++) {
          const src = (suffixStartIdx + i) * 3
          const dst = (dstBlock + i) * 3
          bounds[dst] = prevBounds[src] + docDelta
          bounds[dst + 1] = prevBounds[src + 1] + docDelta
          bounds[dst + 2] = prevBounds[src + 2] + docDelta
        }
      }
      widths.set(prev.lineWidths.subarray(suffixStartIdx, prevTotal), dstBlock)
      flags.set(prev.blockFlags.subarray(suffixStartIdx, prevTotal), dstBlock)
    }

    this.lineBounds = bounds
    this.lineWidths = widths
    this.blockFlags = flags
    this.blockCount = total
    this.scannedPos = nextText.length
    this.allDiscovered = true
    this.bidiCache = prev.bidiCache
    if (this.direction === "rtl") this._hasBidi = true
    // Break ancestor chain to cap retained memory at 1 generation
    prev.editReuse = undefined
    this.editReuse = {
      prev,
      reusedPrefix: P,
      middleBlocks: M,
      reusedSuffix: S,
      prevTotalBlocks: prevTotal,
      nextTotalBlocks: total,
      docDelta,
    }
    return true
  }

  private growBlockCapacity(needed: number): void {
    let cap = this.lineWidths.length || 8
    while (cap < needed) cap *= 2
    const nextBounds = new Int32Array(cap * 3)
    nextBounds.set(this.lineBounds)
    this.lineBounds = nextBounds

    const nextWidths = new Float64Array(cap)
    nextWidths.fill(-1)
    nextWidths.set(this.lineWidths)
    this.lineWidths = nextWidths

    const nextFlags = new Uint8Array(cap)
    nextFlags.set(this.blockFlags)
    this.blockFlags = nextFlags
  }

  /** Lazily discover blocks up to `targetIndex` (inclusive). Returns true if block `targetIndex` exists. */
  ensureBlock(targetIndex: number): boolean {
    if (targetIndex < this.blockCount) return true
    if (this.allDiscovered) return false
    const text = this.displayText
    const len = text.length
    let pos = this.scannedPos

    while (this.blockCount <= targetIndex) {
      if (pos >= len) {
        this.allDiscovered = true
        this.scannedPos = len
        return false
      }
      const lineStart = pos
      let bodyEnd = len
      let sepEnd = len
      while (pos < len) {
        const c = text.charCodeAt(pos)
        if (isHardBreakCode(c)) {
          bodyEnd = pos
          sepEnd = c === 13 && pos + 1 < len && text.charCodeAt(pos + 1) === 10 ? pos + 2 : pos + 1
          pos = sepEnd
          break
        }
        pos++
      }
      const idx = this.blockCount
      if (idx >= this.lineWidths.length) this.growBlockCapacity(idx + 1)
      const base = idx * 3
      this.lineBounds[base] = lineStart
      this.lineBounds[base + 1] = bodyEnd
      this.lineBounds[base + 2] = sepEnd
      this.lineWidths[idx] = -1
      this.blockFlags[idx] = this.canUseFastPath ? BLOCK_UNCLASSIFIED : BLOCK_SLOW
      this.blockCount = idx + 1
      if (pos >= len) {
        this.allDiscovered = true
        this.scannedPos = len
      }
    }
    this.scannedPos = pos
    return true
  }

  /** True if a block exists strictly after `blockIndex` without scanning further than 1 char! */
  hasBlockAfter(blockIndex: number): boolean {
    if (blockIndex + 1 < this.blockCount) return true
    if (this.allDiscovered) return false
    return this.scannedPos < this.displayText.length
  }

  /** Discover all remaining blocks in one tight loop (used only when wrapping full doc or measuring full idealWidth). */
  discoverAllBlocks(): void {
    if (this.allDiscovered) return
    const text = this.displayText
    const len = text.length
    let pos = this.scannedPos
    while (pos < len) {
      const lineStart = pos
      let bodyEnd = len
      let sepEnd = len
      while (pos < len) {
        const c = text.charCodeAt(pos)
        if (isHardBreakCode(c)) {
          bodyEnd = pos
          sepEnd = c === 13 && pos + 1 < len && text.charCodeAt(pos + 1) === 10 ? pos + 2 : pos + 1
          pos = sepEnd
          break
        }
        pos++
      }
      const idx = this.blockCount
      if (idx >= this.lineWidths.length) this.growBlockCapacity(idx + 1)
      const base = idx * 3
      this.lineBounds[base] = lineStart
      this.lineBounds[base + 1] = bodyEnd
      this.lineBounds[base + 2] = sepEnd
      this.lineWidths[idx] = -1
      this.blockFlags[idx] = this.canUseFastPath ? BLOCK_UNCLASSIFIED : BLOCK_SLOW
      this.blockCount = idx + 1
    }
    this.scannedPos = len
    this.allDiscovered = true
  }

  private measureCached(font: string, text: string, dir: ResolvedDirection, bucketKey?: string): GlyphMetrics {
    if (text.length === 0) {
      return { width: 0, actualBoundingBoxLeft: 0, actualBoundingBoxRight: 0, actualBoundingBoxAscent: 0, actualBoundingBoxDescent: 0 }
    }
    const bk = bucketKey ?? (
      font === this.font
        ? (dir === "rtl" ? this.rtlBucketKey : this.ltrBucketKey)
        : this.host.bucketKeyFor(font, dir, this.revision)
    )
    const cached = this.host.lineCache.get(bk, text)
    if (cached !== undefined) return cached
    const measured = this.host.measure(font, text, dir, this.revision)
    this.host.lineCache.set(bk, text, measured)
    return measured
  }

  private isUniformVertical(m: GlyphMetrics): boolean {
    return (
      (m.fontBoundingBoxAscent ?? 0) <= this.baseMetrics.ascent &&
      m.actualBoundingBoxAscent <= this.baseMetrics.ascent &&
      (m.fontBoundingBoxDescent ?? 0) <= this.baseMetrics.descent &&
      m.actualBoundingBoxDescent <= this.baseMetrics.descent &&
      (m.actualBoundingBoxLeft ?? 0) <= 0 &&
      (m.actualBoundingBoxRight ?? m.width) <= m.width
    )
  }

  private resolveFastLine(lineText: string): FastLineEntry {
    const cached = this.host.fastLineCache.get(this.fastLineBucketKey, lineText)
    if (cached !== undefined) {
      if (cached.flag === BLOCK_FAST_BIDI || cached.flag === BLOCK_FAST_RTL) this._hasBidi = true
      return cached
    }

    const hasBidiChars = this.direction === "rtl" || hasBidiCodeUnit(lineText)
    if (!hasBidiChars) {
      const m = this.measureCached(this.font, lineText, "ltr", this.ltrBucketKey)
      const uniform = this.isUniformVertical(m)
      const entry: FastLineEntry = {
        width: m.width,
        uniform,
        flag: uniform ? BLOCK_FAST_LTR : BLOCK_SLOW,
        baseLevel: 0,
      }
      this.host.fastLineCache.set(this.fastLineBucketKey, lineText, entry)
      return entry
    }

    this._hasBidi = true
    const bidiCache = this.bidiCache ??= new Map()
    const layout = resolveBidi(lineText, this.direction, true, bidiCache)
    const baseLvl = baseLevel(layout, 0, this.direction)

    if (!layout) {
      const dir: ResolvedDirection = (baseLvl & 1) !== 0 ? "rtl" : "ltr"
      const bk = dir === "rtl" ? this.rtlBucketKey : this.ltrBucketKey
      const m = this.measureCached(this.font, lineText, dir, bk)
      const uniform = this.isUniformVertical(m)
      const entry: FastLineEntry = {
        width: m.width,
        uniform,
        flag: uniform ? (dir === "rtl" ? BLOCK_FAST_RTL : BLOCK_FAST_LTR) : BLOCK_SLOW,
        baseLevel: baseLvl,
      }
      this.host.fastLineCache.set(this.fastLineBucketKey, lineText, entry)
      return entry
    }

    const tail = trailingStart(layout, 0, lineText.length)
    const levels = layout.levels
    let uniform = true
    let totalW = 0
    let runStart = 0
    const subRuns: FastBidiSubRun[] = []
    let curLvl = 0 < tail ? levels[0] : baseLvl
    for (let i = 1; i <= lineText.length; i++) {
      const lvl = i < lineText.length ? (i < tail ? levels[i] : baseLvl) : -1
      if (lvl !== curLvl) {
        const sub = lineText.slice(runStart, i)
        const dir: ResolvedDirection = (curLvl & 1) !== 0 ? "rtl" : "ltr"
        const bk = dir === "rtl" ? this.rtlBucketKey : this.ltrBucketKey
        const m = this.measureCached(this.font, sub, dir, bk)
        if (uniform && !this.isUniformVertical(m)) uniform = false
        totalW += m.width
        subRuns.push({ start: runStart, end: i, level: curLvl, dir, advance: m.width })
        runStart = i
        curLvl = lvl
      }
    }
    const lineDir: ResolvedDirection = (baseLvl & 1) !== 0 ? "rtl" : "ltr"
    const sameSingleDir = subRuns.length === 1 && subRuns[0].dir === lineDir
    const flag = uniform
      ? (sameSingleDir ? (lineDir === "rtl" ? BLOCK_FAST_RTL : BLOCK_FAST_LTR) : BLOCK_FAST_BIDI)
      : BLOCK_SLOW
    const entry: FastLineEntry = {
      width: totalW,
      uniform,
      flag,
      baseLevel: baseLvl,
      runs: !sameSingleDir && subRuns.length >= 1 ? subRuns : undefined,
    }
    this.host.fastLineCache.set(this.fastLineBucketKey, lineText, entry)
    return entry
  }

  /** Classify and measure a block's natural width using Phase 1 fast path whenever legal. */
  private measureBlockNaturalWidth(blockIndex: number): number {
    const cached = this.lineWidths[blockIndex]
    if (cached >= 0) return cached

    const base = blockIndex * 3
    const bodyStart = this.lineBounds[base]
    const bodyEnd = this.lineBounds[base + 1]
    if (bodyEnd === bodyStart) {
      this.lineWidths[blockIndex] = 0
      if (this.blockFlags[blockIndex] === BLOCK_UNCLASSIFIED) {
        this.blockFlags[blockIndex] = this.direction === "rtl" ? BLOCK_FAST_RTL : BLOCK_FAST_LTR
      }
      return 0
    }

    if (this.canUseFastPath && this.blockFlags[blockIndex] !== BLOCK_SLOW) {
      const lineText = this.displayText.slice(bodyStart, bodyEnd)
      if (lineText.indexOf("\u00ad") < 0 && lineText.indexOf("\t") < 0) {
        const entry = this.resolveFastLine(lineText)
        this.blockFlags[blockIndex] = entry.flag
        this.lineWidths[blockIndex] = entry.width
        return entry.width
      }
      this.blockFlags[blockIndex] = BLOCK_SLOW
    }

    // Phase 2 slow block preparation
    const slow = this.ensureSlowBlock(blockIndex)
    this.lineWidths[blockIndex] = slow.naturalWidth
    return slow.naturalWidth
  }

  /** Lazy `widthAtMost(limit)` with `(scannedWidthUpTo, witnessedMaxWidth)` early-stop (Axiom A1 / §4.3). */
  widthAtMost(limit: number): number {
    if (limit <= 0) return 0
    if (this.idealWidth !== undefined) {
      return Math.min(limit, this.idealWidth)
    }
    if (this.witnessedMaxWidth >= limit) return limit

    let idx = this.scannedWidthUpTo
    let witnessed = this.witnessedMaxWidth
    while (witnessed < limit) {
      if (!this.ensureBlock(idx)) {
        this.scannedWidthUpTo = idx
        this.witnessedMaxWidth = witnessed
        this.idealWidth = witnessed
        return witnessed
      }
      const w = this.measureBlockNaturalWidth(idx)
      if (w > witnessed) witnessed = w
      idx++
    }
    this.scannedWidthUpTo = idx
    this.witnessedMaxWidth = witnessed
    if (this.allDiscovered && idx >= this.blockCount) {
      this.idealWidth = witnessed
    }
    return limit
  }

  getIdealWidth(): number {
    if (this.idealWidth !== undefined) return this.idealWidth
    this.discoverAllBlocks()
    let maxW = this.witnessedMaxWidth
    for (let i = this.scannedWidthUpTo; i < this.blockCount; i++) {
      const w = this.measureBlockNaturalWidth(i)
      if (w > maxW) maxW = w
    }
    this.scannedWidthUpTo = this.blockCount
    this.witnessedMaxWidth = maxW
    this.idealWidth = maxW
    return maxW
  }

  /** Find run index containing display UTF-16 offset `pos`. */
  private runIndexAt(pos: number, hint = 0): number {
    const starts = this.runStarts
    const ends = this.runEnds
    const n = starts.length
    if (n <= 1) return 0
    if (hint >= 0 && hint < n && pos >= starts[hint] && pos < ends[hint]) return hint
    if (hint + 1 < n && pos >= starts[hint + 1] && pos < ends[hint + 1]) return hint + 1
    let lo = 0
    let hi = n - 1
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (ends[mid] <= pos) lo = mid + 1
      else hi = mid
    }
    return lo
  }

  /** Phase 2: Lazily build full segmented, Bidi-resolved, multi-run block state on demand. */
  private ensureSlowBlock(blockIndex: number): SlowBlock {
    let map = this.slowBlocks
    if (!map) this.slowBlocks = map = new Map()
    const existing = map.get(blockIndex)
    if (existing) return existing

    const base = blockIndex * 3
    const docStart = this.lineBounds[base]
    const docEnd = this.lineBounds[base + 1]
    const sepEnd = this.lineBounds[base + 2]
    const firstRun = this.runIndexAt(docStart)
    const preWrap = this.whiteSpace === "pre-wrap"
    const rawSlice = this.displayText.slice(docStart, docEnd)

    // 1. Normalize whitespace in `normal` mode while maintaining exact UTF-16 display offset map
    let normText: string
    let normDocStarts: Int32Array | undefined
    let normDocEnds: Int32Array | undefined
    let collapsedWs = false

    if (preWrap) {
      normText = rawSlice
    } else {
      const len = rawSlice.length
      let start = 0
      while (start < len && isAsciiWhitespaceCode(rawSlice.charCodeAt(start))) start++
      let end = len
      while (end > start && isAsciiWhitespaceCode(rawSlice.charCodeAt(end - 1))) end--
      if (start >= end) {
        normText = ""
        collapsedWs = len > 0
      } else {
        const outChars: string[] = []
        const dStarts: number[] = []
        const dEnds: number[] = []
        let k = start
        while (k < end) {
          const c = rawSlice.charCodeAt(k)
          if (isAsciiWhitespaceCode(c)) {
            const wsStart = k
            while (k < end && isAsciiWhitespaceCode(rawSlice.charCodeAt(k))) k++
            if (k - wsStart > 1 || c !== 32) collapsedWs = true
            outChars.push(" ")
            dStarts.push(docStart + wsStart)
            dEnds.push(docStart + k)
          } else {
            outChars.push(rawSlice[k])
            dStarts.push(docStart + k)
            dEnds.push(docStart + k + 1)
            k++
          }
        }
        if (start > 0 || end < len) collapsedWs = true
        normText = outChars.join("")
        normDocStarts = Int32Array.from(dStarts)
        normDocEnds = Int32Array.from(dEnds)
      }
    }

    if (normText.length === 0) {
      const baseLvl = this.direction === "rtl" ? 1 : 0
      const empty: SlowBlock = {
        blockIndex,
        docStart,
        docEnd,
        sepEnd,
        firstRun,
        normText: "",
        collapsedWs,
        baseLevel: baseLvl,
        units: [],
        chunks: [],
        naturalWidth: 0,
        hasSoftHyphens: false,
      }
      map.set(blockIndex, empty)
      return empty
    }

    // 2. Resolve UAX #9 Bidi levels on this block
    let bidiLayout: BidiLayout | undefined
    let baseLvl: number
    if (this.direction === "rtl" || hasBidiCodeUnit(normText)) {
      const bidiCache = this.bidiCache ??= new Map()
      bidiLayout = resolveBidi(normText, this.direction, preWrap, bidiCache)
      baseLvl = baseLevel(bidiLayout, 0, this.direction)
      if (bidiLayout || baseLvl !== 0) this._hasBidi = true
    } else {
      baseLvl = 0
    }

    // 3. Segment into breakable chunks & atomic run-homogeneous grapheme units
    const segments = segmentText(normText, preWrap)
    const simpleUnits = isSimpleGraphemeUnits(normText)
    const gEnds = simpleUnits ? undefined : graphemeEnds(normText)
    const units: SlowUnit[] = []
    const chunks: SlowChunk[] = []
    let naturalWidth = 0
    let hasSoftHyphens = false
    let runHint = firstRun
    let gCursor = 1 // index into gEnds (gEnds[gCursor - 1] .. gEnds[gCursor])

    // Tight fast path for single-run, non-tabular, zero-spacing, simple-grapheme segments!
    const canFastChunk = this.singleRun && !this.hasMixedFonts && !this.tabularNums && !this.hasLetterSpacing && simpleUnits && !normDocStarts
    for (let s = 0; s < segments.length; s++) {
      const seg = segments[s]
      if (seg.kind === SegmentKind.HardBreak) continue

      const chunkUnitStart = units.length
      let chunkAdvance = 0
      let chunkHasSoftHyphen = false

      if (seg.kind === SegmentKind.SoftHyphen) {
        hasSoftHyphens = true
        chunkHasSoftHyphen = true
        const dStart = normDocStarts ? normDocStarts[seg.start] : docStart + seg.start
        const dEnd = normDocEnds ? normDocEnds[seg.end - 1] : docStart + seg.end
        runHint = this.runIndexAt(dStart, runHint)
        const fontSlot = this.runFontSlots[runHint]
        const lvl = bidiLayout ? bidiLayout.levels[seg.start] : baseLvl
        units.push({
          text: "",
          run: runHint,
          fontSlot,
          font: this.fontNames[fontSlot],
          letterSpacing: this.runLetterSpacings[runHint],
          docStart: dStart,
          docEnd: dEnd,
          advance: 0,
          paintOffset: 0,
          isSpace: false,
          isSoftHyphen: true,
          isTabDigit: false,
          bidiLevel: lvl,
          normStart: seg.start,
          normEnd: seg.end,
        })
        chunks.push({
          kind: SegmentKind.SoftHyphen,
          unitStart: chunkUnitStart,
          unitEnd: units.length,
          totalAdvance: 0,
          hasSoftHyphen: true,
        })
        continue
      }

      if (canFastChunk) {
        const levels = bidiLayout?.levels
        let pos = seg.start
        while (pos < seg.end) {
          const lvl = levels ? levels[pos] : baseLvl
          let pieceEnd = pos + 1
          if (levels) {
            while (pieceEnd < seg.end && levels[pieceEnd] === lvl) pieceEnd++
          } else {
            pieceEnd = seg.end
          }
          const pieceText = normText.slice(pos, pieceEnd)
          const dir: ResolvedDirection = (lvl & 1) !== 0 ? "rtl" : "ltr"
          const bk = dir === "rtl" ? this.rtlBucketKey : this.ltrBucketKey
          const adv = this.measureCached(this.font, pieceText, dir, bk).width
          units.push({
            text: pieceText,
            run: this.soleRunIndex,
            fontSlot: 0,
            font: this.font,
            letterSpacing: 0,
            docStart: docStart + pos,
            docEnd: docStart + pieceEnd,
            advance: adv,
            paintOffset: 0,
            isSpace: seg.kind === SegmentKind.Space,
            isSoftHyphen: false,
            isTabDigit: false,
            bidiLevel: lvl,
            normStart: pos,
            normEnd: pieceEnd,
          })
          chunkAdvance += adv
          pos = pieceEnd
        }
        naturalWidth += chunkAdvance
        chunks.push({
          kind: seg.kind,
          unitStart: chunkUnitStart,
          unitEnd: units.length,
          totalAdvance: chunkAdvance,
          hasSoftHyphen: false,
        })
        continue
      }

      // Advance grapheme cursor to segment start
      if (gEnds) {
        while (gCursor < gEnds.length && gEnds[gCursor] <= seg.start) gCursor++
      }

      // Split segment into homogeneous runs of (run, bidiLevel, isTabDigit) when tabularNums/letterSpacing/multi-run/bidi
      let pos = seg.start
      while (pos < seg.end) {
        const dStart = normDocStarts ? normDocStarts[pos] : docStart + pos
        runHint = this.runIndexAt(dStart, runHint)
        const fontSlot = this.runFontSlots[runHint]
        const font = this.fontNames[fontSlot]
        const spacing = this.runLetterSpacings[runHint]
        const lvl = bidiLayout ? bidiLayout.levels[pos] : baseLvl
        const dir: ResolvedDirection = (lvl & 1) !== 0 ? "rtl" : "ltr"
        const ch = normText.charCodeAt(pos)
        const isTabDigit = this.tabularNums && ch >= 48 && ch <= 57

        // Determine run-homogeneous extent inside this segment.
        // Tabular digits and non-zero letterSpacing emit one unit per grapheme cluster so
        // each cell carries its exact occupied width and caret boundary.
        let pieceEnd = pos
        let clusterCount = 0
        if (isTabDigit) {
          pieceEnd = pos + 1
          if (gEnds) {
            while (gCursor < gEnds.length && gEnds[gCursor] < pieceEnd) gCursor++
            if (gCursor < gEnds.length && gEnds[gCursor] === pieceEnd) gCursor++
          }
          clusterCount = 1
        } else if (spacing !== 0) {
          if (gEnds && gCursor < gEnds.length) {
            pieceEnd = Math.min(seg.end, gEnds[gCursor])
            if (gEnds[gCursor] <= seg.end) gCursor++
          } else {
            pieceEnd = Math.min(seg.end, pos + 1)
          }
          if (pieceEnd <= pos) pieceEnd = Math.min(seg.end, pos + 1)
          clusterCount = 1
        } else if (!gEnds) {
          // Simple code units (no complex graphemes): advance code-unit by code-unit
          pieceEnd = pos + 1
          clusterCount = 1
          while (pieceEnd < seg.end) {
            const gDocStart = normDocStarts ? normDocStarts[pieceEnd] : docStart + pieceEnd
            const gRun = this.runIndexAt(gDocStart, runHint)
            const gLvl = bidiLayout ? bidiLayout.levels[pieceEnd] : baseLvl
            const gCh = normText.charCodeAt(pieceEnd)
            const gTabDigit = this.tabularNums && gCh >= 48 && gCh <= 57
            if (gRun !== runHint || gLvl !== lvl || gTabDigit) break
            pieceEnd++
            clusterCount++
          }
        } else {
          // Grow through contiguous graphemes sharing (run, bidiLevel, non-tabDigit)
          while (gCursor < gEnds.length && gEnds[gCursor - 1] < seg.end) {
            const gStart = Math.max(pos, gEnds[gCursor - 1])
            const gEnd = Math.min(seg.end, gEnds[gCursor])
            if (gStart > pos) {
              const gDocStart = normDocStarts ? normDocStarts[gStart] : docStart + gStart
              const gRun = this.runIndexAt(gDocStart, runHint)
              const gLvl = bidiLayout ? bidiLayout.levels[gStart] : baseLvl
              const gCh = normText.charCodeAt(gStart)
              const gTabDigit = this.tabularNums && gCh >= 48 && gCh <= 57
              if (gRun !== runHint || gLvl !== lvl || gTabDigit) break
            }
            pieceEnd = gEnd
            clusterCount++
            if (gEnds[gCursor] <= seg.end) gCursor++
            else break
          }
          if (pieceEnd <= pos) {
            pieceEnd = Math.min(seg.end, pos + 1)
            clusterCount = 1
          }
        }

        const pieceText = normText.slice(pos, pieceEnd)
        const pieceDocStart = dStart
        const pieceDocEnd = normDocEnds ? normDocEnds[pieceEnd - 1] : docStart + pieceEnd
        let advance: number
        let paintOffset = 0
        if (isTabDigit) {
          const cellW = this.host.digitCellFor(font, this.revision)
          const rawW = this.measureCached(font, pieceText, dir).width
          advance = Math.max(0, cellW + spacing)
          paintOffset = (cellW - rawW) / 2
        } else {
          const rawW = this.measureCached(font, pieceText, dir).width
          advance = spacing === 0 ? rawW : Math.max(0, rawW + clusterCount * spacing)
        }

        units.push({
          text: pieceText,
          run: runHint,
          fontSlot,
          font,
          letterSpacing: spacing,
          docStart: pieceDocStart,
          docEnd: pieceDocEnd,
          advance,
          paintOffset,
          isSpace: seg.kind === SegmentKind.Space,
          isSoftHyphen: false,
          isTabDigit,
          bidiLevel: lvl,
          normStart: pos,
          normEnd: pieceEnd,
        })
        chunkAdvance += advance
        pos = pieceEnd
      }

      naturalWidth += chunkAdvance
      chunks.push({
        kind: seg.kind,
        unitStart: chunkUnitStart,
        unitEnd: units.length,
        totalAdvance: chunkAdvance,
        hasSoftHyphen: chunkHasSoftHyphen,
      })
    }

    const slow: SlowBlock = {
      blockIndex,
      docStart,
      docEnd,
      sepEnd,
      firstRun,
      normText,
      collapsedWs,
      baseLevel: baseLvl,
      bidi: bidiLayout,
      units,
      chunks,
      naturalWidth,
      hasSoftHyphens,
    }
    map.set(blockIndex, slow)
    return slow
  }

  /** Emit a Phase 1 single-line block directly (zero segmentation, 1–2 fragments). */
  private emitFastBlockLine(
    blockIndex: number,
    y: number,
    lineHeight: number,
  ): ParagraphLine {
    const base = blockIndex * 3
    const bodyStart = this.lineBounds[base]
    const bodyEnd = this.lineBounds[base + 1]
    const sepEnd = this.lineBounds[base + 2]
    const flag = this.blockFlags[blockIndex]
    const box = boxFor(this.baseMetrics.ascent, this.baseMetrics.descent, lineHeight)
    const width = this.lineWidths[blockIndex]
    const runIdx = this.soleRunIndex >= 0 ? this.soleRunIndex : 0

    if (bodyEnd === bodyStart) {
      const dir: ResolvedDirection = flag === BLOCK_FAST_RTL ? "rtl" : "ltr"
      return {
        y,
        height: box.height,
        baseline: box.baseline,
        width: 0,
        left: 0,
        right: 0,
        direction: dir,
        fragments: [{
          text: "",
          font: this.font,
          x: 0,
          advance: 0,
          direction: dir,
          source: { run: runIdx, start: bodyStart, end: sepEnd },
        }],
      }
    }

    if (flag === BLOCK_FAST_LTR || flag === BLOCK_FAST_RTL) {
      const dir: ResolvedDirection = flag === BLOCK_FAST_RTL ? "rtl" : "ltr"
      return {
        y,
        height: box.height,
        baseline: box.baseline,
        width,
        left: 0,
        right: width,
        direction: dir,
        fragments: [{
          text: this.displayText.slice(bodyStart, bodyEnd),
          font: this.font,
          x: 0,
          advance: width,
          direction: dir,
          source: { run: runIdx, start: bodyStart, end: sepEnd },
        }],
      }
    }

    // BLOCK_FAST_BIDI: reuse cached Bidi sub-runs directly from TwoGenLineCache!
    const lineText = this.displayText.slice(bodyStart, bodyEnd)
    const entry = this.resolveFastLine(lineText)
    const lineDir: ResolvedDirection = (entry.baseLevel & 1) !== 0 ? "rtl" : "ltr"
    const subRuns = entry.runs

    if (!subRuns || subRuns.length === 0) {
      return {
        y,
        height: box.height,
        baseline: box.baseline,
        width,
        left: 0,
        right: width,
        direction: lineDir,
        fragments: [{
          text: lineText,
          font: this.font,
          x: 0,
          advance: width,
          direction: lineDir,
          source: { run: runIdx, start: bodyStart, end: sepEnd },
        }],
      }
    }

    const lastLogicalIdx = subRuns.length - 1
    const ordered = subRuns.map((r, idx) => ({ ...r, isLastLogical: idx === lastLogicalIdx }))
    reorderRuns(ordered)
    const fragments = new Array<ParagraphFragment>(ordered.length)
    let x = 0
    for (let i = 0; i < ordered.length; i++) {
      const r = ordered[i]
      fragments[i] = {
        text: lineText.slice(r.start, r.end),
        font: this.font,
        x,
        advance: r.advance,
        direction: r.dir,
        source: {
          run: runIdx,
          start: bodyStart + r.start,
          end: r.isLastLogical ? sepEnd : bodyStart + r.end,
        },
      }
      x += r.advance
    }
    return {
      y,
      height: box.height,
      baseline: box.baseline,
      width: x,
      left: 0,
      right: x,
      direction: lineDir,
      fragments,
    }
  }

  private isOnlySoftHyphens(start: number, end: number): boolean {
    for (let i = start; i < end; i++) {
      if (this.displayText.charCodeAt(i) !== 0x00ad) return false
    }
    return true
  }

  /** Split a single SlowUnit into individual grapheme-cluster SlowUnits (for emergency break or ellipsis trim). */
  private explodeUnitToGraphemes(unit: SlowUnit, slow: SlowBlock): SlowUnit[] {
    if (unit.text.length <= 1) return [unit]
    const ends = graphemeEnds(unit.text)
    if (ends.length <= 2) return [unit]
    const dir: ResolvedDirection = (unit.bidiLevel & 1) !== 0 ? "rtl" : "ltr"
    const count = ends.length - 1
    const out = new Array<SlowUnit>(count)
    const rawWidths = new Float64Array(count)
    let sumRaw = 0
    for (let i = 0; i < count; i++) {
      const gText = unit.text.slice(ends[i], ends[i + 1])
      const w = this.measureCached(unit.font, gText, dir).width
      rawWidths[i] = w
      sumRaw += w
    }
    // Preserve exact total advance with letterSpacing isolated from ink scaling
    const totalSpacing = count * unit.letterSpacing
    const targetInk = Math.max(0, unit.advance - totalSpacing)
    let usedInk = 0
    for (let i = 0; i < count; i++) {
      const gStart = ends[i]
      const gEnd = ends[i + 1]
      const gText = unit.text.slice(gStart, gEnd)
      let inkAdv: number
      if (i === count - 1) {
        inkAdv = Math.max(0, targetInk - usedInk)
      } else if (sumRaw > 0) {
        inkAdv = (targetInk * rawWidths[i]) / sumRaw
        usedInk += inkAdv
      } else {
        inkAdv = 0
      }
      const adv = Math.max(0, inkAdv + unit.letterSpacing)
      const nStart = unit.normStart + gStart
      const nEnd = unit.normStart + gEnd
      const dStart = slow.collapsedWs ? unit.docStart + gStart : slow.docStart + nStart
      const dEnd = i === count - 1 ? unit.docEnd : (slow.collapsedWs ? unit.docStart + gEnd : slow.docStart + nEnd)
      out[i] = {
        text: gText,
        run: unit.run,
        fontSlot: unit.fontSlot,
        font: unit.font,
        letterSpacing: unit.letterSpacing,
        docStart: dStart,
        docEnd: dEnd,
        advance: adv,
        paintOffset: 0,
        isSpace: unit.isSpace,
        isSoftHyphen: false,
        isTabDigit: unit.isTabDigit,
        bidiLevel: unit.bidiLevel,
        normStart: nStart,
        normEnd: nEnd,
      }
    }
    return out
  }

  /** Build a `ParagraphLine` from logical line units with UAX #9 L1/L2 reordering, ellipsis, and LineExtents. */
  private buildSlowLine(
    slow: SlowBlock,
    lineUnits: SlowUnit[],
    trailingSourceEnd: number | undefined,
    hasHyphen: boolean,
    truncatedWithEllipsis: boolean,
    maxWidth: number,
    y: number,
    lineHeight: number,
  ): ParagraphLine {
    const lineDir: ResolvedDirection = (slow.baseLevel & 1) !== 0 ? "rtl" : "ltr"
    const rtl = lineDir === "rtl"
    const originallyEmpty = lineUnits.length === 0

    // Apply ellipsis trimming if required
    let visibleUnits = lineUnits
    let ellipsisW = 0
    let keepHyphen = hasHyphen
    let trimmedAny = false
    if (truncatedWithEllipsis) {
      ellipsisW = this.host.ellipsisWidthFor(this.font, lineDir, this.revision)
      const expanded: SlowUnit[] = []
      for (let i = 0; i < visibleUnits.length; i++) {
        const u = visibleUnits[i]
        if (u.isSoftHyphen) continue
        if (u.text.length > 1) {
          const parts = this.explodeUnitToGraphemes(u, slow)
          for (let j = 0; j < parts.length; j++) expanded.push(parts[j])
        } else {
          expanded.push(u)
        }
      }
      // Trim trailing units until sum + ellipsisW <= maxWidth + EPS
      let sum = 0
      for (let i = 0; i < expanded.length; i++) sum += expanded[i].advance
      while (expanded.length > 0 && sum + ellipsisW > maxWidth + EPS) {
        const popped = expanded.pop()!
        sum -= popped.advance
        keepHyphen = false
        trimmedAny = true
      }
      visibleUnits = expanded
    } else {
      visibleUnits = visibleUnits.filter(u => !u.isSoftHyphen)
    }

    // Empty line handling (e.g., blank "\n" or ellipsis-only line)
    if (visibleUnits.length === 0) {
      const box = boxFor(this.baseMetrics.ascent, this.baseMetrics.descent, lineHeight)
      if (truncatedWithEllipsis) {
        const frags: ParagraphFragment[] = []
        const srcOffset = mapSourceOffset(this.sourceOffsets, slow.docStart)
        if (originallyEmpty && !rtl && ellipsisW <= maxWidth + EPS) {
          frags.push({
            text: "",
            font: this.font,
            x: 0,
            advance: 0,
            direction: lineDir,
            source: { run: slow.firstRun, start: srcOffset, end: srcOffset },
          })
        }
        frags.push({
          text: ELLIPSIS,
          font: this.font,
          x: 0,
          advance: ellipsisW,
          direction: lineDir,
        })
        if (originallyEmpty && rtl && ellipsisW <= maxWidth + EPS) {
          frags.push({
            text: "",
            font: this.font,
            x: ellipsisW,
            advance: 0,
            direction: lineDir,
            source: { run: slow.firstRun, start: srcOffset, end: srcOffset },
          })
        }
        return {
          y,
          height: box.height,
          baseline: box.baseline,
          width: ellipsisW,
          left: 0,
          right: ellipsisW,
          direction: lineDir,
          fragments: frags,
        }
      }
      const startOff = mapSourceOffset(this.sourceOffsets, slow.docStart)
      const endOff = mapSourceOffset(this.sourceOffsets, trailingSourceEnd ?? slow.sepEnd)
      return {
        y,
        height: box.height,
        baseline: box.baseline,
        width: 0,
        left: 0,
        right: 0,
        direction: lineDir,
        fragments: [{
          text: "",
          font: this.font,
          x: 0,
          advance: 0,
          direction: lineDir,
          source: { run: slow.firstRun, start: startOff, end: endOff },
        }],
      }
    }

    // UAX #9 L1: reset trailing whitespace / bidi formatting at end of line to paragraph base level
    const lineNormStart = visibleUnits[0].normStart
    const lineNormEnd = visibleUnits[visibleUnits.length - 1].normEnd
    const tailOffset = slow.bidi ? trailingStart(slow.bidi, lineNormStart, lineNormEnd) : lineNormEnd

    // Merge contiguous logical units sharing (effectiveLevel, run, fontSlot, letterSpacing, !isTabDigit)
    interface LogicalGroup {
      level: number
      run: number
      font: string
      letterSpacing: number
      isTabDigit: boolean
      text: string
      docStart: number
      docEnd: number
      advance: number
      paintOffset: number
      units: SlowUnit[]
      hasTrailingHyphen: boolean
      hasGap: boolean
      isLastLogical: boolean
    }
    const groups: LogicalGroup[] = []
    for (let i = 0; i < visibleUnits.length; i++) {
      const u = visibleUnits[i]
      const effLvl = u.normStart >= tailOffset ? slow.baseLevel : u.bidiLevel
      const prev = groups.length > 0 ? groups[groups.length - 1] : undefined
      const softHyphenGap = prev !== undefined && prev.docEnd < u.docStart && this.isOnlySoftHyphens(prev.docEnd, u.docStart)
      const contiguousOrSoftHyphen = prev !== undefined && (prev.docEnd === u.docStart || softHyphenGap)
      if (
        prev &&
        !u.isTabDigit &&
        !prev.isTabDigit &&
        u.letterSpacing === 0 &&
        prev.letterSpacing === 0 &&
        prev.level === effLvl &&
        prev.run === u.run &&
        prev.font === u.font &&
        contiguousOrSoftHyphen
      ) {
        prev.text += u.text
        prev.docEnd = u.docEnd
        prev.advance += u.advance
        prev.units.push(u)
        if (softHyphenGap) prev.hasGap = true
      } else {
        groups.push({
          level: effLvl,
          run: u.run,
          font: u.font,
          letterSpacing: u.letterSpacing,
          isTabDigit: u.isTabDigit,
          text: u.text,
          docStart: u.docStart,
          docEnd: u.docEnd,
          advance: u.advance,
          paintOffset: u.paintOffset,
          units: [u],
          hasTrailingHyphen: false,
          hasGap: false,
          isLastLogical: false,
        })
      }
    }

    if (groups.length > 0) {
      const last = groups[groups.length - 1]
      last.isLastLogical = true
      if (keepHyphen && !truncatedWithEllipsis) {
        const dir: ResolvedDirection = (last.level & 1) !== 0 ? "rtl" : "ltr"
        const hyphenW = this.measureCached(last.font, "-", dir).width
        last.text += "-"
        last.advance += hyphenW
        last.hasTrailingHyphen = true
      }
      if (!trimmedAny && trailingSourceEnd !== undefined && trailingSourceEnd > last.docEnd) {
        last.docEnd = trailingSourceEnd
      }
    }

    // UAX #9 L2: reorder logical groups to visual order
    const ordered = [...groups]
    reorderRuns(ordered)

    // Emit ParagraphFragments & compute LineExtents
    const fragments: ParagraphFragment[] = []
    let x = 0
    let maxAscent = this.baseMetrics.ascent
    let maxDescent = this.baseMetrics.descent
    let inkLeft = 0
    let inkRight = 0

    const pushEllipsis = () => {
      fragments.push({
        text: ELLIPSIS,
        font: this.font,
        x,
        advance: ellipsisW,
        direction: lineDir,
      })
      x += ellipsisW
      if (x > inkRight) inkRight = x
    }

    if (truncatedWithEllipsis && rtl) pushEllipsis()

    for (let i = 0; i < ordered.length; i++) {
      const g = ordered[i]
      const dir: ResolvedDirection = (g.level & 1) !== 0 ? "rtl" : "ltr"
      const m = this.measureCached(g.font, g.text, dir)
      const fMetrics = g.font === this.font ? this.baseMetrics : this.host.fontMetricsFor(g.font, this.revision)
      const asc = Math.max(fMetrics.ascent, m.fontBoundingBoxAscent ?? 0, m.actualBoundingBoxAscent)
      const desc = Math.max(fMetrics.descent, m.fontBoundingBoxDescent ?? 0, m.actualBoundingBoxDescent)
      if (asc > maxAscent) maxAscent = asc
      if (desc > maxDescent) maxDescent = desc

      // Use exact whole-fragment shaped advance (`m.width`) for non-tabular zero-spacing multi-unit
      // groups so Phase 2 kerning across hyphen/punctuation matches Phase 1 and ClusterLayout paint.
      let adv = g.advance
      if (
        !g.isTabDigit &&
        g.letterSpacing === 0 &&
        g.units.length > 1 &&
        (!truncatedWithEllipsis || x + m.width + (rtl ? 0 : ellipsisW) <= maxWidth + EPS)
      ) {
        adv = m.width
      }

      const fragLeft = Math.min(x, x + g.paintOffset - (m.actualBoundingBoxLeft ?? 0))
      const fragRight = Math.max(x + adv, x + g.paintOffset + (m.actualBoundingBoxRight ?? m.width))
      if (fragLeft < inkLeft) inkLeft = fragLeft
      if (fragRight > inkRight) inkRight = fragRight

      const srcStart = mapSourceOffset(this.sourceOffsets, g.docStart)
      const srcEnd = mapSourceOffset(this.sourceOffsets, g.docEnd)
      const frag: ParagraphFragment = {
        text: g.text,
        font: g.font,
        x,
        advance: adv,
        direction: dir,
        source: { run: g.run, start: srcStart, end: srcEnd },
      }
      if (g.paintOffset !== 0) frag.paintOffset = g.paintOffset

      // Attach exact `sourceOffsets` whenever `textTransform`, whitespace collapse, or suppressed soft hyphens changed spelling length
      if (this.sourceOffsets) {
        const baseTextLen = g.hasTrailingHyphen ? g.text.length - 1 : g.text.length
        const offsets = new Array<number>(g.text.length + 1)
        const needsUnitWalk = slow.collapsedWs || g.hasGap
        if (!needsUnitWalk) {
          for (let k = 0; k <= baseTextLen; k++) {
            offsets[k] = mapSourceOffset(this.sourceOffsets, g.docStart + k)
          }
        } else {
          let cursor = 0
          for (let ui = 0; ui < g.units.length; ui++) {
            const u = g.units[ui]
            const uStart = mapSourceOffset(this.sourceOffsets, u.docStart)
            for (let k = 0; k < u.text.length; k++) {
              offsets[cursor++] = u.text.length === u.docEnd - u.docStart
                ? mapSourceOffset(this.sourceOffsets, u.docStart + k)
                : uStart
            }
          }
          const visibleDocEnd = g.units[g.units.length - 1].docEnd
          offsets[cursor] = mapSourceOffset(this.sourceOffsets, visibleDocEnd)
        }
        if (g.hasTrailingHyphen) offsets[g.text.length] = offsets[baseTextLen]
        frag.sourceOffsets = offsets
      } else if (slow.collapsedWs || g.hasGap) {
        const baseTextLen = g.hasTrailingHyphen ? g.text.length - 1 : g.text.length
        const offsets = new Array<number>(g.text.length + 1)
        let cursor = 0
        for (let ui = 0; ui < g.units.length; ui++) {
          const u = g.units[ui]
          for (let k = 0; k < u.text.length; k++) {
            offsets[cursor++] = u.text.length === u.docEnd - u.docStart ? u.docStart + k : u.docStart
          }
        }
        const visibleDocEnd = g.units[g.units.length - 1].docEnd
        offsets[cursor] = visibleDocEnd
        if (g.hasTrailingHyphen) offsets[g.text.length] = offsets[baseTextLen]
        frag.sourceOffsets = offsets
      }

      fragments.push(frag)
      x += adv
    }

    if (truncatedWithEllipsis && !rtl) pushEllipsis()
    if (x > inkRight) inkRight = x

    const box = boxFor(maxAscent, maxDescent, lineHeight)
    return {
      y,
      height: box.height,
      baseline: box.baseline,
      width: x,
      left: inkLeft,
      right: inkRight,
      direction: lineDir,
      fragments,
    }
  }

  /** Wrap a single Phase 2 slow block, pushing lines into `outLines` up to `remainingLines`. */
  private wrapSlowBlock(
    blockIndex: number,
    maxWidth: number,
    lineHeight: number,
    remainingLines: number,
    ellipsis: boolean,
    hasFollowingBlock: boolean,
    yRef: { y: number },
    outLines: ParagraphLine[],
  ): { singleNaturalLine: boolean; truncated: boolean; blockFitWidth: number } {
    const slow = this.ensureSlowBlock(blockIndex)
    const preWrap = this.whiteSpace === "pre-wrap"
    const chunks = slow.chunks

    // Empty block
    if (chunks.length === 0) {
      if (preWrap && slow.sepEnd > slow.docEnd && remainingLines > 0) {
        const truncHere = remainingLines === 1 && hasFollowingBlock
        const markEllipsis = truncHere && ellipsis
        const line = this.buildSlowLine(
          slow,
          [],
          markEllipsis ? slow.docStart : slow.sepEnd,
          false,
          markEllipsis,
          maxWidth,
          yRef.y,
          lineHeight,
        )
        outLines.push(line)
        yRef.y += line.height
        return { singleNaturalLine: !truncHere, truncated: truncHere, blockFitWidth: 0 }
      }
      return { singleNaturalLine: true, truncated: false, blockFitWidth: 0 }
    }

    // Fast single-line inside slow block when entire block fits within maxWidth and has no soft hyphens
    if (!slow.hasSoftHyphens && slow.naturalWidth <= maxWidth + EPS && remainingLines >= 1) {
      const truncHere = remainingLines === 1 && hasFollowingBlock
      const markEllipsis = truncHere && ellipsis
      const line = this.buildSlowLine(
        slow,
        [...slow.units],
        slow.sepEnd,
        false,
        markEllipsis,
        maxWidth,
        yRef.y,
        lineHeight,
      )
      outLines.push(line)
      yRef.y += line.height
      return {
        singleNaturalLine: !truncHere,
        truncated: truncHere,
        blockFitWidth: slow.naturalWidth,
      }
    }

    // Greedy multi-line wrap over chunks
    const n = chunks.length
    let idx = 0
    let emittedInBlock = 0
    let truncated = false

    const emitRow = (
      units: SlowUnit[],
      trailingEnd: number | undefined,
      hyphen: boolean,
      moreContentAfter: boolean,
    ): boolean => {
      emittedInBlock++
      const isBudgetLast = emittedInBlock >= remainingLines
      const rowOverflows = units.reduce((s, u) => s + u.advance, 0) > maxWidth + EPS
      const truncHere = isBudgetLast && (moreContentAfter || hasFollowingBlock)
      const markEllipsis = ellipsis && (truncHere || rowOverflows)
      if (truncHere) truncated = true
      const line = this.buildSlowLine(
        slow,
        units,
        trailingEnd,
        hyphen && !markEllipsis,
        markEllipsis,
        maxWidth,
        yRef.y,
        lineHeight,
      )
      outLines.push(line)
      yRef.y += line.height
      return isBudgetLast
    }

    while (idx < n && emittedInBlock < remainingLines) {
      // In normal mode, drop leading spaces on a soft-wrapped continuation line
      if (!preWrap && emittedInBlock > 0) {
        while (idx < n && chunks[idx].kind === SegmentKind.Space) idx++
        if (idx >= n) break
      }

      const lineUnits: SlowUnit[] = []
      let lineW = 0
      const pendingSpaces: SlowUnit[] = []
      let pendingSpaceW = 0
      let pendingSpaceEnd: number | undefined
      let lastShChunkIdx = -1
      let lastShUnitCount = 0
      let lastShEnd = 0

      while (idx < n) {
        const ch = chunks[idx]

        if (ch.kind === SegmentKind.Space) {
          if (preWrap) {
            // In pre-wrap, preserve space if it fits; if it overflows after content, break before/after
            if (lineUnits.length === 0 && lineW + ch.totalAdvance <= maxWidth + EPS) {
              for (let u = ch.unitStart; u < ch.unitEnd; u++) lineUnits.push(slow.units[u])
              lineW += ch.totalAdvance
              idx++
              continue
            }
          }
          for (let u = ch.unitStart; u < ch.unitEnd; u++) pendingSpaces.push(slow.units[u])
          pendingSpaceW += ch.totalAdvance
          pendingSpaceEnd = slow.units[ch.unitEnd - 1].docEnd
          idx++
          continue
        }

        if (ch.kind === SegmentKind.SoftHyphen) {
          const shUnit = slow.units[ch.unitStart]
          const hyphenW = this.measureCached(shUnit.font, "-", "ltr").width
          if (lineUnits.length > 0 && pendingSpaces.length === 0 && lineW + hyphenW <= maxWidth + EPS) {
            lastShChunkIdx = idx
            lastShUnitCount = lineUnits.length
            lastShEnd = shUnit.docEnd
          }
          if (lineUnits.length === 0 && pendingSpaces.length === 0 && idx + 1 >= n) {
            // Isolated soft hyphen at end of block
            lineUnits.push(shUnit)
          }
          idx++
          continue
        }

        // Word chunk
        const addedW = (lineUnits.length > 0 || preWrap ? pendingSpaceW : 0) + ch.totalAdvance
        if (lineUnits.length === 0) {
          if (addedW <= maxWidth + EPS) {
            if (preWrap && pendingSpaces.length > 0) {
              for (let i = 0; i < pendingSpaces.length; i++) lineUnits.push(pendingSpaces[i])
              lineW += pendingSpaceW
              pendingSpaces.length = 0
              pendingSpaceW = 0
              pendingSpaceEnd = undefined
            }
            for (let u = ch.unitStart; u < ch.unitEnd; u++) lineUnits.push(slow.units[u])
            lineW += ch.totalAdvance
            idx++
            continue
          }
          // Emergency break overlong word by grapheme clusters!
          if (preWrap && pendingSpaces.length > 0) {
            // Flush pending leading spaces first if word doesn't fit with them
            if (emitRow([...pendingSpaces], pendingSpaceEnd, false, true)) {
              return { singleNaturalLine: false, truncated: true, blockFitWidth: 0 }
            }
            pendingSpaces.length = 0
            pendingSpaceW = 0
            pendingSpaceEnd = undefined
            continue
          }

          const expanded: SlowUnit[] = []
          for (let u = ch.unitStart; u < ch.unitEnd; u++) {
            const parts = this.explodeUnitToGraphemes(slow.units[u], slow)
            for (let p = 0; p < parts.length; p++) expanded.push(parts[p])
          }
          let eIdx = 0
          while (eIdx < expanded.length && emittedInBlock < remainingLines) {
            const piece: SlowUnit[] = [expanded[eIdx]]
            let pieceW = expanded[eIdx].advance
            eIdx++
            while (eIdx < expanded.length && pieceW + expanded[eIdx].advance <= maxWidth + EPS) {
              piece.push(expanded[eIdx])
              pieceW += expanded[eIdx].advance
              eIdx++
            }
            if (eIdx < expanded.length) {
              if (emitRow(piece, undefined, false, true)) {
                return { singleNaturalLine: false, truncated: true, blockFitWidth: 0 }
              }
            } else {
              // Remainder becomes current active line so subsequent chunks can join
              for (let p = 0; p < piece.length; p++) lineUnits.push(piece[p])
              lineW = pieceW
              idx++
              break
            }
          }
          if (emittedInBlock >= remainingLines) {
            return { singleNaturalLine: false, truncated: true, blockFitWidth: 0 }
          }
          if (lineUnits.length === 0) {
            idx++
            break
          }
          continue
        }

        if (lineW + addedW <= maxWidth + EPS) {
          if (pendingSpaces.length > 0) {
            lastShChunkIdx = -1
            for (let i = 0; i < pendingSpaces.length; i++) lineUnits.push(pendingSpaces[i])
            lineW += pendingSpaceW
            pendingSpaces.length = 0
            pendingSpaceW = 0
            pendingSpaceEnd = undefined
          }
          for (let u = ch.unitStart; u < ch.unitEnd; u++) lineUnits.push(slow.units[u])
          lineW += ch.totalAdvance
          idx++
          continue
        }

        // Doesn't fit on current line
        if (lastShChunkIdx >= 0 && pendingSpaces.length === 0) {
          lineUnits.length = lastShUnitCount
          const stopped = emitRow(lineUnits, lastShEnd, true, true)
          idx = lastShChunkIdx + 1
          lineUnits.length = 0
          pendingSpaces.length = 0
          pendingSpaceW = 0
          pendingSpaceEnd = undefined
          if (stopped) return { singleNaturalLine: false, truncated: true, blockFitWidth: 0 }
          break
        }

        const stopped = emitRow(lineUnits, pendingSpaceEnd, false, true)
        lineUnits.length = 0
        pendingSpaces.length = 0
        pendingSpaceW = 0
        pendingSpaceEnd = undefined
        if (stopped) return { singleNaturalLine: false, truncated: true, blockFitWidth: 0 }
        break
      }

      // End of block: flush remaining lineUnits or trailing spaces
      if (emittedInBlock < remainingLines && (lineUnits.length > 0 || pendingSpaces.length > 0)) {
        if (preWrap && pendingSpaces.length > 0) {
          // In pre-wrap, check if trailing spaces fit; if not, keep them attached or wrap cleanly
          if (lineUnits.length === 0 || lineW + pendingSpaceW <= maxWidth + EPS) {
            for (let i = 0; i < pendingSpaces.length; i++) lineUnits.push(pendingSpaces[i])
            pendingSpaces.length = 0
          }
        }
        const moreAfter = idx < n
        const stopped = emitRow(lineUnits, moreAfter ? pendingSpaceEnd : slow.sepEnd, false, moreAfter)
        if (stopped && (moreAfter || hasFollowingBlock)) {
          return { singleNaturalLine: false, truncated: true, blockFitWidth: 0 }
        }
      }
    }

    const singleNaturalLine =
      emittedInBlock === 1 && !truncated && !slow.hasSoftHyphens && slow.naturalWidth <= maxWidth + EPS
    return { singleNaturalLine, truncated, blockFitWidth: slow.naturalWidth }
  }

  private beginPlacement(): void {
    this.host.lineCache.beginPlacement()
    this.host.fastLineCache.beginPlacement()
  }

  private commitPlacement(): void {
    this.host.lineCache.commitPlacement()
    this.host.fastLineCache.commitPlacement()
  }

  private abortPlacement(): void {
    this.host.lineCache.abortPlacement()
    this.host.fastLineCache.abortPlacement()
  }

  /**
   * Wrap the paragraph document for `(maxWidth, lineHeight, maxLines, overflow)`.
   * Uses deferred placement admission on `TwoGenLineCache` (Axiom A4) and Phase 1/2 lazy upgrades.
   */
  wrap(
    maxWidth: number,
    lineHeight: number,
    maxLines: number,
    overflow: NonNullable<ParagraphSpecProps["overflow"]>,
  ): { wrapped: NonNullable<ParagraphCache["wrapped"]>; fitWidth?: number } {
    if (maxLines <= 0 || this.displayText.length === 0) {
      const wrapped = { width: maxWidth, lineHeight, maxLines, overflow, height: 0, lines: [] as ParagraphLine[] }
      return { wrapped, fitWidth: 0 }
    }

    // Zero or negative width with positive idealWidth yields 0 lines (matches TextReference line 103)
    if (maxWidth <= 0) {
      const firstW = this.widthAtMost(1)
      if (firstW > 0) {
        const wrapped = { width: maxWidth, lineHeight, maxLines, overflow, height: 0, lines: [] as ParagraphLine[] }
        return { wrapped, fitWidth: undefined }
      }
    }

    // Fast incremental edit reuse: reuse untouched prefix & suffix ParagraphLine arrays directly!
    const reuse = this.editReuse
    const prevWrap = reuse?.prev.lastWrap
    const prevFit = reuse?.prev.lastFitWidth
    if (
      reuse &&
      maxLines === Infinity &&
      overflow === "clip" &&
      prevWrap &&
      prevFit !== undefined &&
      maxWidth >= prevFit &&
      reuse.prevTotalBlocks > 0 &&
      prevWrap.lines.length === reuse.prevTotalBlocks &&
      sameParagraphWrap(prevWrap, prevWrap.width, lineHeight, maxLines, overflow)
    ) {
      const P = reuse.reusedPrefix
      const M = reuse.middleBlocks
      const S = reuse.reusedSuffix
      const prevLines = prevWrap.lines
      const startY = P === 0 ? 0 : (prevLines[P - 1].y + prevLines[P - 1].height)
      const yRef = { y: startY }
      const middleLines: ParagraphLine[] = []
      let allMiddleSingle = true
      let maxMiddleW = 0

      this.beginPlacement()
      try {
        for (let i = 0; i < M; i++) {
          const bIdx = P + i
          const w = this.measureBlockNaturalWidth(bIdx)
          if (w > maxMiddleW) maxMiddleW = w
          const flag = this.blockFlags[bIdx]
          if (flag !== BLOCK_SLOW && w <= maxWidth + EPS) {
            const line = this.emitFastBlockLine(bIdx, yRef.y, lineHeight)
            middleLines.push(line)
            yRef.y += line.height
          } else {
            const res = this.wrapSlowBlock(bIdx, maxWidth, lineHeight, Infinity, false, bIdx + 1 < this.blockCount, yRef, middleLines)
            if (!res.singleNaturalLine) allMiddleSingle = false
          }
        }
        this.commitPlacement()
      } catch (err) {
        this.abortPlacement()
        throw err
      }

      const totalLines = P + middleLines.length + S
      const lines = new Array<ParagraphLine>(totalLines)
      for (let i = 0; i < P; i++) lines[i] = prevLines[i]
      for (let i = 0; i < middleLines.length; i++) lines[P + i] = middleLines[i]
      const suffixOffset = P + middleLines.length
      const prevSuffixStart = prevLines.length - S
      const newSuffixStartY = yRef.y
      let height = newSuffixStartY
      if (S > 0) {
        const oldSuffixStartY = prevLines[prevSuffixStart].y
        const yDelta = newSuffixStartY - oldSuffixStartY
        const docDelta = reuse.docDelta
        if (yDelta === 0 && docDelta === 0) {
          for (let i = 0; i < S; i++) lines[suffixOffset + i] = prevLines[prevSuffixStart + i]
        } else {
          for (let i = 0; i < S; i++) {
            lines[suffixOffset + i] = rebaseSuffixLine(prevLines[prevSuffixStart + i], yDelta, docDelta)
          }
        }
        const last = lines[totalLines - 1]
        height = last.y + last.height
      }
      let fitWidth: number | undefined
      if (allMiddleSingle) {
        // Pure append or prepend (P + S === prevTotal): previous blocks are intact so max is O(1)!
        if (P + S === reuse.prevTotalBlocks) {
          const exactIdeal = Math.max(prevFit, maxMiddleW)
          this.idealWidth = exactIdeal
          this.scannedWidthUpTo = this.blockCount
          this.witnessedMaxWidth = exactIdeal
          if (exactIdeal <= maxWidth + EPS) fitWidth = exactIdeal
        } else {
          const maxW = Math.max(prevFit, maxMiddleW)
          if (maxW <= maxWidth + EPS) {
            fitWidth = maxMiddleW <= prevFit ? this.getIdealWidth() : maxW
          }
        }
      }
      const wrapped = { width: maxWidth, lineHeight, maxLines, overflow, height, lines }
      return { wrapped, fitWidth }
    }

    // Standard lazy block-by-block wrap (Phase 1 whole-line fast path + Phase 2 lazy upgrade)
    const ellipsis = overflow === "ellipsis"
    const lines: ParagraphLine[] = []
    const yRef = { y: 0 }
    let allSingle = true
    let truncated = false
    let maxNaturalW = 0
    let bIdx = 0

    this.beginPlacement()
    try {
      while (lines.length < maxLines) {
        if (!this.ensureBlock(bIdx)) break
        const hasNext = this.hasBlockAfter(bIdx)
        const remaining = maxLines - lines.length
        const natW = this.measureBlockNaturalWidth(bIdx)
        if (natW > maxNaturalW) maxNaturalW = natW
        const flag = this.blockFlags[bIdx]

        // Phase 1 fast path: block fits on one line, uniform vertical, no truncation ellipsis needed on this line
        const needEllipsisOnThisLine = ellipsis && remaining === 1 && hasNext
        if (flag !== BLOCK_SLOW && natW <= maxWidth + EPS && !needEllipsisOnThisLine) {
          const line = this.emitFastBlockLine(bIdx, yRef.y, lineHeight)
          lines.push(line)
          yRef.y += line.height
          if (remaining === 1 && hasNext) {
            truncated = true
          }
        } else {
          const res = this.wrapSlowBlock(bIdx, maxWidth, lineHeight, remaining, ellipsis, hasNext, yRef, lines)
          if (!res.singleNaturalLine) allSingle = false
          if (res.truncated) truncated = true
        }
        bIdx++
      }
      if (!truncated && this.hasBlockAfter(bIdx - 1)) {
        truncated = true
      }
      this.commitPlacement()
    } catch (err) {
      this.abortPlacement()
      throw err
    }

    const fitWidth = !truncated && allSingle && maxNaturalW <= maxWidth + EPS ? maxNaturalW : undefined
    const wrapped = { width: maxWidth, lineHeight, maxLines, overflow, height: yRef.y, lines }
    return { wrapped, fitWidth }
  }
}

export class PureParagraphLayout implements ParagraphCache {
  wrapped?: ParagraphCache["wrapped"]
  fitWidth?: number

  constructor(
    readonly runs: readonly TextRun[],
    readonly doc: FlatParagraphDoc,
    readonly caretAdvances: ParagraphCache["caretAdvances"],
  ) {}

  get text() { return this.doc.text }
  get font() { return this.doc.font }
  get whiteSpace() { return this.doc.whiteSpace }
  get direction() { return this.doc.direction }
  get revision() { return this.doc.revision }
  get hasBidi() { return this.doc.getHasBidi() }

  get idealWidth(): number {
    return this.doc.getIdealWidth()
  }

  widthAtMost(limit: number): number {
    return this.doc.widthAtMost(limit)
  }

  readonly wrap = (width: number, props: ParagraphSpecProps): boolean => {
    const { maxLines = Infinity, overflow = "clip" } = props
    const lineHeight = dimension(props.lineHeight ?? 20)
    if (sameParagraphWrap(this.wrapped, width, lineHeight, maxLines, overflow)) return false

    const doc = this.doc
    if (
      doc.lastWrap &&
      doc.lastFitWidth !== undefined &&
      width >= doc.lastFitWidth &&
      sameParagraphWrap(doc.lastWrap, doc.lastWrap.width, lineHeight, maxLines, overflow)
    ) {
      this.wrapped = doc.lastWrap.width === width ? doc.lastWrap : { ...doc.lastWrap, width }
      this.fitWidth = doc.lastFitWidth
      return true
    }

    if (!sameParagraphWrap(doc.lastWrap, width, lineHeight, maxLines, overflow)) {
      const res = doc.wrap(width, lineHeight, maxLines, overflow)
      doc.lastWrap = res.wrapped
      doc.lastFitWidth = res.fitWidth
    }
    this.wrapped = doc.lastWrap
    this.fitWidth = doc.lastFitWidth
    return true
  }
}
