import type { Bounds, Point } from "../runtime/views"
import type { EditorLineBreak, EditorTextServices } from "./layout"

export interface TextCaret {
  offset: number
  line: number
  x: number
  y: number
}

export interface EditorTextEdit {
  readonly start: number
  readonly removedLength: number
  readonly insertedLength: number
  /** Optional inserted fragment so single-line edits avoid flattening a large JSC rope string. */
  readonly insertedText?: string
}

export interface EditorVisualLine {
  readonly start: number
  readonly end: number
  readonly text: string
  readonly source: string
  readonly hyphen: boolean
  stops?: number[]
  advances?: Map<number, number>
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

/** Fast O(L) grid-based line wrapper for huge documents (> 64 KB) to avoid tens of thousands of Canvas2D measureText calls. */
function fastGridBreaks(paragraph: string, maxCols: number): EditorLineBreak[] {
  const len = paragraph.length
  if (len <= maxCols) return []
  const breaks: EditorLineBreak[] = []
  let start = 0
  while (start < len) {
    const remaining = len - start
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

const LAZY_WRAP_THRESHOLD = 64 * 1024
const TARGET_BLOCK_SIZE = 256
const FLAG_NON_ASCII = 1
const FLAG_NEEDS_VISIBLE = 2
const LONG_CHAR_ESTIMATE_CUTOFF = 40

/**
 * Immutable block of logical paragraphs storing offsets relative to its block base offset.
 * Unchanged blocks are shared by reference across edits and resizes in O(1), avoiding
 * full-document rescans and preventing JS rope string flattening.
 */
interface LogicalBlock {
  readonly count: number
  /** UTF-16 length covered by this block, including the trailing `\n`/`\f` separator when not the final block. */
  readonly charLength: number
  readonly localStarts: Int32Array
  readonly localEnds: Int32Array
  readonly flags: Uint8Array
  readonly maxLen: number
  readonly nonAscii: boolean
  readonly longChars: number
  readonly longestLocal: number
}

interface LogicalParagraphIndex {
  readonly text: string
  readonly splitParagraphs: boolean
  readonly count: number
  readonly blocks: readonly LogicalBlock[]
  /** Starting global paragraph index for each block (length `blocks.length + 1`). */
  readonly blockParaPrefix: Int32Array
  /** Starting UTF-16 offset for each block (length `blocks.length + 1`). */
  readonly blockCharBase: Int32Array
  readonly topLongestParagraphs: readonly number[]
}

function summarizeBlock(
  localStarts: Int32Array,
  localEnds: Int32Array,
  flags: Uint8Array,
  charLength: number,
): LogicalBlock {
  const count = localStarts.length
  let maxLen = 0
  let nonAscii = false
  let longChars = 0
  let longestLocal = 0
  for (let i = 0; i < count; i++) {
    const len = localEnds[i] - localStarts[i]
    if (len > maxLen) {
      maxLen = len
      longestLocal = i
    }
    if ((flags[i] & FLAG_NON_ASCII) !== 0) nonAscii = true
    if (len > LONG_CHAR_ESTIMATE_CUTOFF) longChars += len
  }
  return { count, charLength, localStarts, localEnds, flags, maxLen, nonAscii, longChars, longestLocal }
}

function computeTopLongest(
  blocks: readonly LogicalBlock[],
  blockParaPrefix: Int32Array,
): readonly number[] {
  const topIdx = [-1, -1, -1, -1]
  const topLen = [-1, -1, -1, -1]
  for (let b = 0; b < blocks.length; b++) {
    const blk = blocks[b]
    const len = blk.maxLen
    if (len > topLen[3]) {
      const globalIdx = blockParaPrefix[b] + blk.longestLocal
      let pos = 3
      while (pos > 0 && len > topLen[pos - 1]) {
        topLen[pos] = topLen[pos - 1]
        topIdx[pos] = topIdx[pos - 1]
        pos--
      }
      topLen[pos] = len
      topIdx[pos] = globalIdx
    }
  }
  const out: number[] = []
  for (let k = 0; k < 4; k++) {
    if (topIdx[k] >= 0) out.push(topIdx[k])
  }
  return out
}

function buildIndexFromBlocks(
  text: string,
  splitParagraphs: boolean,
  blocks: readonly LogicalBlock[],
): LogicalParagraphIndex {
  const bCount = blocks.length
  const blockParaPrefix = new Int32Array(bCount + 1)
  const blockCharBase = new Int32Array(bCount + 1)
  let pAcc = 0
  let cAcc = 0
  for (let b = 0; b < bCount; b++) {
    blockParaPrefix[b] = pAcc
    blockCharBase[b] = cAcc
    pAcc += blocks[b].count
    cAcc += blocks[b].charLength
  }
  blockParaPrefix[bCount] = pAcc
  blockCharBase[bCount] = cAcc
  return {
    text,
    splitParagraphs,
    count: pAcc,
    blocks,
    blockParaPrefix,
    blockCharBase,
    topLongestParagraphs: computeTopLongest(blocks, blockParaPrefix),
  }
}

/**
 * Scan `text[rangeStart .. rangeEnd]` into chunked `LogicalBlock`s (`<= TARGET_BLOCK_SIZE` paragraphs each).
 * When `hasTrailingSeparator` is true, `text[rangeEnd - 1]` is the `\n`/`\f` separating this range from the next block
 * (so we do NOT emit an extra empty trailing paragraph for it).
 */
function scanRangeIntoBlocks(
  text: string,
  rangeStart: number,
  rangeEnd: number,
  hasTrailingSeparator: boolean,
): LogicalBlock[] {
  const blocks: LogicalBlock[] = []
  const chunk = rangeStart === 0 && rangeEnd === text.length ? text : text.slice(rangeStart, rangeEnd)
  const scanEnd = hasTrailingSeparator ? chunk.length - 1 : chunk.length
  let curBlockStart = 0
  let curStarts: number[] = []
  let curEnds: number[] = []
  let curFlags: number[] = []

  const flushBlock = (blockEnd: number) => {
    const n = curStarts.length
    const ls = new Int32Array(n)
    const le = new Int32Array(n)
    const fl = new Uint8Array(n)
    for (let i = 0; i < n; i++) {
      ls[i] = curStarts[i]
      le[i] = curEnds[i]
      fl[i] = curFlags[i]
    }
    blocks.push(summarizeBlock(ls, le, fl, blockEnd - curBlockStart))
    curStarts = []
    curEnds = []
    curFlags = []
    curBlockStart = blockEnd
  }

  let pStart = 0
  let pFlags = 0
  for (let i = 0; i < scanEnd; i++) {
    const c = chunk.charCodeAt(i)
    if (c === 10 || c === 12) {
      curStarts.push(pStart - curBlockStart)
      curEnds.push(i - curBlockStart)
      curFlags.push(pFlags)
      pStart = i + 1
      pFlags = 0
      if (curStarts.length >= TARGET_BLOCK_SIZE) {
        flushBlock(pStart)
      }
    } else {
      if (c >= 0x300 || c === 9) pFlags |= FLAG_NON_ASCII
      if (c === 9 || c === 0xad) pFlags |= FLAG_NEEDS_VISIBLE
    }
  }
  curStarts.push(pStart - curBlockStart)
  curEnds.push(scanEnd - curBlockStart)
  curFlags.push(pFlags)
  flushBlock(chunk.length)

  return blocks
}

function buildLogicalIndex(text: string, splitParagraphs: boolean): LogicalParagraphIndex {
  const len = text.length
  if (!splitParagraphs) {
    let flags = 0
    for (let i = 0; i < len; i++) {
      const c = text.charCodeAt(i)
      if (c >= 0x300 || c === 9) flags |= FLAG_NON_ASCII
      if (c === 9 || c === 0xad) flags |= FLAG_NEEDS_VISIBLE
      if (flags === (FLAG_NON_ASCII | FLAG_NEEDS_VISIBLE)) break
    }
    const blk = summarizeBlock(new Int32Array([0]), new Int32Array([len]), new Uint8Array([flags]), len)
    return buildIndexFromBlocks(text, false, [blk])
  }
  const blocks = scanRangeIntoBlocks(text, 0, len, false)
  return buildIndexFromBlocks(text, true, blocks)
}

function findBlockByOffset(blockCharBase: Int32Array, blockCount: number, offset: number): number {
  let lo = 0
  let hi = blockCount - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1
    if (blockCharBase[mid] <= offset) lo = mid
    else hi = mid - 1
  }
  return lo
}

function findLocalParagraphByOffset(blk: LogicalBlock, relOffset: number): number {
  const { localStarts, localEnds, count } = blk
  let lo = 0
  let hi = count - 1
  let best = hi
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1
    if (relOffset < localStarts[mid]) hi = mid - 1
    else if (relOffset > localEnds[mid]) lo = mid + 1
    else {
      best = mid
      break
    }
  }
  return best < 0 ? 0 : best
}

function scanParagraphFlags(text: string, start: number, end: number): number {
  // Slice first so JSC never flattens a large rope string on `.charCodeAt()`.
  const slice = text.slice(start, end)
  let f = 0
  for (let i = 0; i < slice.length; i++) {
    const c = slice.charCodeAt(i)
    if (c >= 0x300 || c === 9) f |= FLAG_NON_ASCII
    if (c === 9 || c === 0xad) f |= FLAG_NEEDS_VISIBLE
    if (f === (FLAG_NON_ASCII | FLAG_NEEDS_VISIBLE)) break
  }
  return f
}

interface SingleParagraphPatch {
  readonly blockIndex: number
  readonly localParagraph: number
  readonly prevAbsStart: number
  readonly prevAbsEnd: number
  readonly editStart: number
  readonly removedLength: number
  readonly insertedText?: string
  readonly delta: number
}

interface PatchIndexResult {
  readonly index: LogicalParagraphIndex
  readonly singlePatch?: SingleParagraphPatch
}

/**
 * Incrementally patch `prev` into a new `LogicalParagraphIndex` for `nextText` using `edit`.
 * - Single-line edits (99% of keystrokes): O(256 + B), touches ONLY 1 block, never flattens the rest of the rope.
 * - Multi-line / newline edits: O(edited blocks + B), shares all untouched prefix & suffix blocks by reference.
 */
function patchLogicalIndex(
  prev: LogicalParagraphIndex,
  nextText: string,
  edit: EditorTextEdit,
): PatchIndexResult | undefined {
  if (!prev.splitParagraphs) return undefined
  const { start, removedLength, insertedLength } = edit
  if (
    start < 0 ||
    removedLength < 0 ||
    insertedLength < 0 ||
    start + removedLength > prev.text.length ||
    prev.text.length - removedLength + insertedLength !== nextText.length
  ) {
    return undefined
  }

  const delta = insertedLength - removedLength
  const prevBlocks = prev.blocks
  const bCount = prevBlocks.length
  const firstB = findBlockByOffset(prev.blockCharBase, bCount, start)
  const prevBase = prev.blockCharBase[firstB]
  const blk = prevBlocks[firstB]

  // Fast path A: single-line edit strictly inside one logical paragraph with no `\n`/`\f` in inserted text.
  const relStart = start - prevBase
  const relEnd = relStart + removedLength
  if (relEnd <= blk.charLength) {
    const lp = findLocalParagraphByOffset(blk, relStart)
    if (relStart >= blk.localStarts[lp] && relEnd <= blk.localEnds[lp]) {
      let hasBreak = false
      let insFlags = 0
      // Prefer caller-supplied `insertedText` so we never touch/flatten a large JSC rope string.
      const insSlice = edit.insertedText !== undefined && edit.insertedText.length === insertedLength
        ? edit.insertedText
        : insertedLength > 0 ? nextText.slice(start, start + insertedLength) : ""
      for (let i = 0; i < insSlice.length; i++) {
        const c = insSlice.charCodeAt(i)
        if (c === 10 || c === 12) {
          hasBreak = true
          break
        }
        if (c >= 0x300 || c === 9) insFlags |= FLAG_NON_ASCII
        if (c === 9 || c === 0xad) insFlags |= FLAG_NEEDS_VISIBLE
      }
      if (!hasBreak) {
        const prevAbsStart = prevBase + blk.localStarts[lp]
        const prevAbsEnd = prevBase + blk.localEnds[lp]
        const n = blk.count
        const nextStarts = new Int32Array(blk.localStarts)
        const nextEnds = new Int32Array(blk.localEnds)
        const nextFlags = new Uint8Array(blk.flags)
        nextEnds[lp] += delta
        for (let k = lp + 1; k < n; k++) {
          nextStarts[k] += delta
          nextEnds[k] += delta
        }
        nextFlags[lp] = removedLength === 0
          ? blk.flags[lp] | insFlags
          : scanParagraphFlags(nextText, prevBase + nextStarts[lp], prevBase + nextEnds[lp])

        const updatedBlk = summarizeBlock(nextStarts, nextEnds, nextFlags, blk.charLength + delta)
        const nextBlocks = prevBlocks.slice()
        nextBlocks[firstB] = updatedBlk

        const nextCharBase = new Int32Array(prev.blockCharBase)
        for (let b = firstB + 1; b <= bCount; b++) nextCharBase[b] += delta

        return {
          index: {
            text: nextText,
            splitParagraphs: true,
            count: prev.count,
            blocks: nextBlocks,
            blockParaPrefix: prev.blockParaPrefix,
            blockCharBase: nextCharBase,
            topLongestParagraphs: computeTopLongest(nextBlocks, prev.blockParaPrefix),
          },
          singlePatch: {
            blockIndex: firstB,
            localParagraph: lp,
            prevAbsStart,
            prevAbsEnd,
            editStart: start,
            removedLength,
            insertedText: insSlice,
            delta,
          },
        }
      }
    }
  }

  // Fast path B: multi-line / newline edit — rescan ONLY the touched block range `[firstB .. lastB]`.
  let lastB = findBlockByOffset(prev.blockCharBase, bCount, Math.min(prev.text.length, start + removedLength))
  // If deletion touches the trailing separator at the boundary of `lastB`, include `lastB + 1` so merged lines stay together.
  if (lastB + 1 < bCount && start + removedLength >= prev.blockCharBase[lastB + 1]) {
    lastB++
  }

  const sliceStart = prev.blockCharBase[firstB]
  const sliceEnd = prev.blockCharBase[lastB + 1] + delta
  const hasTrailingSep = lastB + 1 < bCount
  const rebuilt = scanRangeIntoBlocks(nextText, sliceStart, sliceEnd, hasTrailingSep)

  const nextBlocks = [
    ...prevBlocks.slice(0, firstB),
    ...rebuilt,
    ...prevBlocks.slice(lastB + 1),
  ]
  return { index: buildIndexFromBlocks(nextText, true, nextBlocks) }
}

export class EditorTextLayout {
  private readonly index: LogicalParagraphIndex
  private readonly paragraphBreaks = new Map<string, readonly EditorLineBreak[]>()
  /** Eagerly materialized lines for normal documents (<= 64 KB) or after `.lines` is explicitly requested. */
  private flatLines?: EditorVisualLine[]
  /** Lazy block state for large documents (> 64 KB). */
  private readonly lazyMode: boolean
  private readonly finiteWrap: boolean
  private readonly asciiFastLimit: number
  private readonly fastGridCols: number
  /** Per-block visual line count (exact when materialized or provably 1:1 unwrapped, estimated otherwise). */
  private readonly blockVisualCounts: Int32Array
  /** Prefix sum of `blockVisualCounts` (length `blockCount + 1`). */
  private readonly blockPrefix: Int32Array
  private prefixDirty = false
  /** 0 = estimated/unmaterialized, 1 = provably 1:1 unwrapped (per-slot lazy), 2 = materialized wrapped array. */
  private readonly blockState: Uint8Array
  /** Cached visual lines for materialized blocks (state === 2) or sparse per-slot cache (state === 1). */
  private readonly blockLines: (EditorVisualLine[] | undefined)[]
  /** Paragraphs whose previous narrower wrap fit on a single visual line (reusable when widening). */
  private readonly prevUnwrappedParagraphs?: Uint8Array
  private _materializedBlockCount = 0

  constructor(
    text: string,
    readonly font: string,
    readonly lineHeight: number,
    private readonly services: EditorTextServices,
    private readonly wrapWidth?: number,
    previous?: EditorTextLayout,
    edit?: EditorTextEdit,
  ) {
    const splitParagraphs = wrapWidth !== undefined
    const finiteWrap = wrapWidth !== undefined && Number.isFinite(wrapWidth)
    this.finiteWrap = finiteWrap

    // 1. Reuse immutable logical index on resize (O(1)), or patch incrementally on edit (O(256 + B)).
    let singlePatch: SingleParagraphPatch | undefined
    if (previous && previous.index.text === text && previous.index.splitParagraphs === splitParagraphs) {
      this.index = previous.index
    } else if (previous && edit && previous.index.splitParagraphs === splitParagraphs) {
      const patched = patchLogicalIndex(previous.index, text, edit)
      if (patched) {
        this.index = patched.index
        singlePatch = patched.singlePatch
      } else {
        this.index = buildLogicalIndex(text, splitParagraphs)
      }
    } else {
      this.index = buildLogicalIndex(text, splitParagraphs)
    }

    const sameTextEnv = Boolean(
      previous &&
      previous.font === font &&
      previous.lineHeight === lineHeight &&
      previous.services === services,
    )
    const exactReusable = sameTextEnv && previous!.wrapWidth === wrapWidth ? previous!.paragraphBreaks : undefined

    // Precompute cheap ASCII fit bound & grid columns once (reused in O(1) when width & font unchanged).
    let asciiFastLimit = 0
    let fastGridCols = 0
    if (sameTextEnv && previous!.wrapWidth === wrapWidth && previous!.lazyMode === (text.length > LAZY_WRAP_THRESHOLD)) {
      asciiFastLimit = previous!.asciiFastLimit
      fastGridCols = previous!.fastGridCols
    } else if (finiteWrap && this.index.count > 1) {
      const sampleW = Math.max(1, services.measureText(font, "WWWWWWWWWW") / 10)
      asciiFastLimit = Math.max(0, Math.floor(wrapWidth! / (sampleW * 1.05)))
      if (text.length > LAZY_WRAP_THRESHOLD) {
        const monoW = Math.max(1, services.measureText(font, "MMMMMMMMMM") / 10)
        fastGridCols = Math.max(8, Math.floor(wrapWidth! / monoW))
      }
    }
    this.asciiFastLimit = asciiFastLimit
    this.fastGridCols = fastGridCols

    const blocks = this.index.blocks
    const blockCount = blocks.length
    this.blockVisualCounts = new Int32Array(blockCount)
    this.blockPrefix = new Int32Array(blockCount + 1)
    this.blockState = new Uint8Array(blockCount)
    this.blockLines = new Array(blockCount)

    // 2. Large documents (> 64 KB): O(B) initialization, zero offscreen reflows on resize or edit.
    if (text.length > LAZY_WRAP_THRESHOLD) {
      this.lazyMode = true
      const canReusePrefixBlocks = Boolean(
        sameTextEnv &&
        previous!.lazyMode &&
        previous!.wrapWidth === wrapWidth,
      )
      const prevBlocks = canReusePrefixBlocks ? previous!.index.blocks : undefined
      const prevCharBase = canReusePrefixBlocks ? previous!.index.blockCharBase : undefined
      const cols = Math.max(8, fastGridCols)

      let acc = 0
      for (let b = 0; b < blockCount; b++) {
        this.blockPrefix[b] = acc
        const blk = blocks[b]
        if (
          singlePatch &&
          b === singlePatch.blockIndex &&
          canReusePrefixBlocks &&
          previous!.blockState[b] === 2 &&
          previous!.blockLines[b] !== undefined
        ) {
          // Single-paragraph in-block patch: re-wrap ONLY the 1 edited paragraph instead of all 256 lines in the block!
          const patchedLines = this.patchMaterializedBlock(previous!.blockLines[b]!, blk, this.index.blockCharBase[b], singlePatch)
          this.blockState[b] = 2
          this.blockLines[b] = patchedLines
          this.blockVisualCounts[b] = patchedLines.length
          this._materializedBlockCount++
          acc += patchedLines.length
        } else if (
          prevBlocks &&
          prevCharBase &&
          b < prevBlocks.length &&
          prevBlocks[b] === blk &&
          prevCharBase[b] === this.index.blockCharBase[b] &&
          previous!.blockState[b] === 2 &&
          previous!.blockLines[b] !== undefined
        ) {
          this.blockState[b] = 2
          this.blockLines[b] = previous!.blockLines[b]
          const vc = previous!.blockVisualCounts[b]
          this.blockVisualCounts[b] = vc
          acc += vc
        } else if (!finiteWrap || (!blk.nonAscii && blk.maxLen <= asciiFastLimit)) {
          // Provably 1:1 unwrapped block: exact visual count, materialize only visible lines on demand.
          this.blockState[b] = 1
          this.blockVisualCounts[b] = blk.count
          acc += blk.count
        } else {
          // Offscreen wrapped block: O(1) initial estimate; exact wrapping defers until block enters viewport.
          this.blockState[b] = 0
          const est = blk.count + Math.floor(blk.longChars / cols)
          this.blockVisualCounts[b] = est
          acc += est
        }
      }
      this.blockPrefix[blockCount] = acc
      return
    }

    // 3. Normal documents (<= 64 KB): materialize eagerly while reusing index & monotonic widening fast paths.
    this.lazyMode = false
    const wideningFromSameText = Boolean(
      sameTextEnv &&
      finiteWrap &&
      previous!.index === this.index &&
      previous!.wrapWidth !== undefined &&
      Number.isFinite(previous!.wrapWidth) &&
      wrapWidth! >= previous!.wrapWidth &&
      previous!.prevUnwrappedParagraphs !== undefined,
    )
    const prevUnwrapped = wideningFromSameText ? previous!.prevUnwrappedParagraphs : undefined
    const nextUnwrapped = finiteWrap ? new Uint8Array(this.index.count) : undefined
    this.prevUnwrappedParagraphs = nextUnwrapped

    const lines: EditorVisualLine[] = []
    let pIdx = 0
    for (let b = 0; b < blockCount; b++) {
      const blk = blocks[b]
      const base = this.index.blockCharBase[b]
      for (let local = 0; local < blk.count; local++, pIdx++) {
        const pStart = base + blk.localStarts[local]
        const pEnd = base + blk.localEnds[local]
        const pLen = pEnd - pStart
        const pFlags = blk.flags[local]
        const paragraph = text.slice(pStart, pEnd)

        let breaks: readonly EditorLineBreak[] = []
        if (finiteWrap && pLen > 0) {
          if (
            (asciiFastLimit > 0 && pLen <= asciiFastLimit && (pFlags & FLAG_NON_ASCII) === 0) ||
            (prevUnwrapped !== undefined && prevUnwrapped[pIdx] === 1)
          ) {
            breaks = []
          } else {
            breaks = this.paragraphBreaks.get(paragraph) ?? exactReusable?.get(paragraph) ??
              services.wrapEditorText(paragraph, wrapWidth!, font, lineHeight)
            this.paragraphBreaks.set(paragraph, breaks)
          }
        }

        if (breaks.length === 0) {
          if (nextUnwrapped) nextUnwrapped[pIdx] = 1
          lines.push({
            start: pStart,
            end: pEnd,
            source: paragraph,
            hyphen: false,
            text: (pFlags & FLAG_NEEDS_VISIBLE) !== 0 ? visibleText(paragraph) : paragraph,
          })
        } else {
          let start = 0
          for (let k = 0; k < breaks.length; k++) {
            const { end, hyphen } = breaks[k]
            const source = paragraph.slice(start, end)
            const vis = (pFlags & FLAG_NEEDS_VISIBLE) !== 0 ? visibleText(source) : source
            lines.push({
              start: pStart + start,
              end: pStart + end,
              source,
              hyphen,
              text: hyphen ? vis + "-" : vis,
            })
            start = end
          }
        }
      }
    }

    this.flatLines = lines
    this.blockVisualCounts[0] = lines.length
    this.blockPrefix[blockCount] = lines.length
  }

  /** Number of wrapped blocks newly materialized on this instance (diagnostic for O(visible) invariants). */
  get materializedBlocks(): number {
    return this._materializedBlockCount
  }

  /** Rows outside the blocks read so far are counted by an estimate. Reading a new block may move every row below it. */
  get estimated(): boolean {
    return this.lazyMode && this.finiteWrap && !this.flatLines
  }

  /** Total number of logical paragraphs (lines separated by `\n` or `\f`). */
  get paragraphCount(): number {
    return this.index.count
  }

  /** Logical paragraph indices of up to 4 longest unwrapped paragraphs (enables O(1) max line width sampling). */
  get longestParagraphLines(): readonly number[] {
    return this.index.topLongestParagraphs
  }

  /** 0-based logical paragraph index containing `offset`, in O(log P). */
  paragraphAtOffset(offset: number): number {
    const { blocks, blockCharBase, blockParaPrefix } = this.index
    const clamped = offset < 0 ? 0 : offset > this.index.text.length ? this.index.text.length : offset
    const b = findBlockByOffset(blockCharBase, blocks.length, clamped)
    const lp = findLocalParagraphByOffset(blocks[b], clamped - blockCharBase[b])
    return blockParaPrefix[b] + lp
  }

  /** UTF-16 start offset of logical paragraph `pIdx`, in O(log B). */
  paragraphStart(pIdx: number): number {
    const clamped = pIdx < 0 ? 0 : pIdx >= this.index.count ? this.index.count - 1 : pIdx
    const b = this.blockAtParagraph(clamped)
    const lp = clamped - this.index.blockParaPrefix[b]
    return this.index.blockCharBase[b] + this.index.blocks[b].localStarts[lp]
  }

  /** UTF-16 end offset of logical paragraph `pIdx`, in O(log B). */
  paragraphEnd(pIdx: number): number {
    const clamped = pIdx < 0 ? 0 : pIdx >= this.index.count ? this.index.count - 1 : pIdx
    const b = this.blockAtParagraph(clamped)
    const lp = clamped - this.index.blockParaPrefix[b]
    return this.index.blockCharBase[b] + this.index.blocks[b].localEnds[lp]
  }

  get lineCount(): number {
    if (this.flatLines) return this.flatLines.length
    if (this.prefixDirty) this.rebuildPrefix()
    return this.blockPrefix[this.index.blocks.length]
  }

  /** Backward-compatible array view; callers on hot paths should prefer `lineCount` + `lineAt(i)`. */
  get lines(): readonly EditorVisualLine[] {
    if (this.flatLines) return this.flatLines
    const all: EditorVisualLine[] = []
    const blocks = this.index.blocks
    for (let b = 0; b < blocks.length; b++) {
      const pCount = blocks[b].count
      if (this.blockState[b] === 1) {
        for (let k = 0; k < pCount; k++) all.push(this.getUnwrappedLine(b, k))
      } else {
        const block = this.ensureWrappedBlock(b)
        for (let k = 0; k < block.length; k++) all.push(block[k])
      }
    }
    this.flatLines = all
    return all
  }

  get height(): number {
    return this.lineCount * this.lineHeight
  }

  /** Return visual line `index` in O(1) (normal) or O(log B) (lazy large doc, materializing only its block). */
  lineAt(index: number): EditorVisualLine {
    if (this.flatLines) return this.flatLines[index]
    const bCount = this.index.blocks.length
    for (let attempt = 0; attempt < 3; attempt++) {
      if (this.prefixDirty) this.rebuildPrefix()
      const total = this.blockPrefix[bCount]
      const clamped = index < 0 ? 0 : index >= total ? total - 1 : index
      const b = this.blockAtVisualLine(clamped)
      const local = clamped - this.blockPrefix[b]
      if (this.blockState[b] === 1) {
        return this.getUnwrappedLine(b, local)
      }
      const block = this.ensureWrappedBlock(b)
      if (local < block.length) return block[local]
      index = clamped
    }
    if (this.prefixDirty) this.rebuildPrefix()
    const lastB = bCount - 1
    if (this.blockState[lastB] === 1) {
      return this.getUnwrappedLine(lastB, this.index.blocks[lastB].count - 1)
    }
    const lastBlock = this.ensureWrappedBlock(lastB)
    return lastBlock[lastBlock.length - 1]
  }

  lineWidth(line: number): number {
    const row = this.lineAt(line)
    return this.advance(row, row.end - row.start)
  }

  caret(offset: number, preferredLine?: number): TextCaret {
    const totalLines = this.lineCount
    if (totalLines === 0) return { offset: 0, line: 0, x: 0, y: 0 }

    if (preferredLine !== undefined && preferredLine >= 0 && preferredLine < totalLines) {
      const preferred = this.lineAt(preferredLine)
      if (offset >= preferred.start && offset <= preferred.end) {
        const at = Math.max(preferred.start, Math.min(preferred.end, offset))
        return { offset: at, line: preferredLine, x: this.advance(preferred, at - preferred.start), y: preferredLine * this.lineHeight }
      }
    }

    if (!this.lazyMode || this.flatLines) {
      const lines = this.flatLines!
      let lo = 0
      let hi = lines.length - 1
      let line = hi
      while (lo <= hi) {
        const mid = (lo + hi) >>> 1
        const row = lines[mid]
        if (offset < row.start) {
          hi = mid - 1
        } else if (offset > row.end || (offset === row.end && lines[mid + 1]?.start === offset)) {
          lo = mid + 1
        } else {
          line = mid
          break
        }
      }
      if (line < 0) line = 0
      const row = lines[line]
      const at = Math.max(row.start, Math.min(row.end, offset))
      return { offset: at, line, x: this.advance(row, at - row.start), y: line * this.lineHeight }
    }

    // Lazy large-doc mode: O(log P) search on block-relative logical paragraphs, materialize ONLY the 1 target block.
    const { blocks, blockCharBase } = this.index
    const clamped = offset < 0 ? 0 : offset > this.index.text.length ? this.index.text.length : offset
    const b = findBlockByOffset(blockCharBase, blocks.length, clamped)
    if (this.blockState[b] === 1) {
      if (this.prefixDirty) this.rebuildPrefix()
      const local = findLocalParagraphByOffset(blocks[b], clamped - blockCharBase[b])
      const line = this.blockPrefix[b] + local
      const row = this.getUnwrappedLine(b, local)
      const at = Math.max(row.start, Math.min(row.end, offset))
      return { offset: at, line, x: this.advance(row, at - row.start), y: line * this.lineHeight }
    }

    const block = this.ensureWrappedBlock(b)
    if (this.prefixDirty) this.rebuildPrefix()
    let lo = 0
    let hi = block.length - 1
    let local = hi
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1
      const row = block[mid]
      if (offset < row.start) {
        hi = mid - 1
      } else if (offset > row.end || (offset === row.end && block[mid + 1]?.start === offset)) {
        lo = mid + 1
      } else {
        local = mid
        break
      }
    }
    if (local < 0) local = 0
    const row = block[local]
    const line = this.blockPrefix[b] + local
    const at = Math.max(row.start, Math.min(row.end, offset))
    return { offset: at, line, x: this.advance(row, at - row.start), y: line * this.lineHeight }
  }

  hit(point: Point): TextCaret {
    const total = this.lineCount
    if (total === 0) return { offset: 0, line: 0, x: 0, y: 0 }
    const px = Number.isFinite(point.x) ? point.x : 0
    const py = Number.isFinite(point.y) ? point.y : 0
    const line = Math.max(0, Math.min(total - 1, Math.floor(py / this.lineHeight)))
    const row = this.lineAt(line)
    const stops = row.stops ??= graphemeEnds(row.source)
    let stop = this.firstStopAt(row, stops, px)
    if (stop > 0) {
      const middle = (this.advance(row, stops[stop - 1]) + this.advance(row, stops[stop])) / 2
      if (px < middle) stop--
    }
    return this.caret(row.start + stops[stop], line)
  }

  visibleLine(line: number, left: number, right: number): { text: string; x: number } {
    const row = this.lineAt(line)
    if (left <= 0 && right >= this.lineWidth(line)) return { text: row.text, x: 0 }
    const stops = row.stops ??= graphemeEnds(row.source)
    // Keep a margin so the visible edges retain neighboring glyphs for shaping.
    const start = stops[Math.max(0, this.firstStopAt(row, stops, left - 48) - 1)]
    const end = stops[this.firstStopAt(row, stops, right + 48)]
    const hyphen = end === row.source.length && row.hyphen ? "-" : ""
    return { text: visibleText(row.source.slice(start, end)) + hyphen, x: this.advance(row, start) }
  }

  private firstStopAt(row: EditorVisualLine, stops: readonly number[], x: number): number {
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
    const total = this.lineCount
    if (start >= end || total === 0) return boxes

    const startLine = this.caret(start).line
    const countNow = this.lineCount
    for (let index = startLine; index < countNow; index++) {
      const row = this.lineAt(index)
      if (row.start >= end) break
      const from = Math.max(row.start, start)
      const to = Math.min(row.end, end)
      const next = index + 1 < this.lineCount ? this.lineAt(index + 1) : undefined
      const newline = next && next.start > row.end && start <= row.end && end > row.end
      if (from >= to && !newline) continue
      const x = this.advance(row, from - row.start)
      const right = this.advance(row, to - row.start) + (newline ? this.measure(" ") : 0)
      boxes.push({ x, y: index * this.lineHeight, width: Math.max(0, right - x), height: this.lineHeight })
    }
    return boxes
  }

  private rebuildPrefix(): void {
    const bCount = this.index.blocks.length
    let acc = 0
    for (let b = 0; b < bCount; b++) {
      this.blockPrefix[b] = acc
      acc += this.blockVisualCounts[b]
    }
    this.blockPrefix[bCount] = acc
    this.prefixDirty = false
  }

  private blockAtVisualLine(vIndex: number): number {
    let lo = 0
    let hi = this.index.blocks.length - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >>> 1
      if (this.blockPrefix[mid] <= vIndex) lo = mid
      else hi = mid - 1
    }
    return lo
  }

  private blockAtParagraph(pIdx: number): number {
    let lo = 0
    let hi = this.index.blocks.length - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >>> 1
      if (this.index.blockParaPrefix[mid] <= pIdx) lo = mid
      else hi = mid - 1
    }
    return lo
  }

  private getUnwrappedLine(b: number, local: number): EditorVisualLine {
    const blk = this.index.blocks[b]
    let slots = this.blockLines[b]
    if (!slots) {
      slots = new Array<EditorVisualLine>(blk.count)
      this.blockLines[b] = slots
    }
    let line = slots[local]
    if (!line) {
      const base = this.index.blockCharBase[b]
      const start = base + blk.localStarts[local]
      const end = base + blk.localEnds[local]
      const source = this.index.text.slice(start, end)
      const needsVis = (blk.flags[local] & FLAG_NEEDS_VISIBLE) !== 0
      line = {
        start,
        end,
        source,
        hyphen: false,
        text: needsVis ? visibleText(source) : source,
      }
      slots[local] = line
    }
    return line
  }

  private patchMaterializedBlock(
    prevLines: readonly EditorVisualLine[],
    blk: LogicalBlock,
    base: number,
    patch: SingleParagraphPatch,
  ): EditorVisualLine[] {
    const { localParagraph: lp, prevAbsStart, prevAbsEnd, delta } = patch
    // Binary search first visual line belonging to `[prevAbsStart, prevAbsEnd]`.
    let lo = 0
    let hi = prevLines.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (prevLines[mid].end < prevAbsStart || (prevLines[mid].end === prevAbsStart && prevLines[mid].start < prevAbsStart)) {
        lo = mid + 1
      } else {
        hi = mid
      }
    }
    const replaceStart = lo
    let replaceEnd = replaceStart
    while (
      replaceEnd < prevLines.length &&
      prevLines[replaceEnd].start <= prevAbsEnd &&
      prevLines[replaceEnd].end <= prevAbsEnd
    ) {
      replaceEnd++
      if (prevLines[replaceEnd - 1].end === prevAbsEnd) {
        // Consume only lines belonging to this paragraph (next paragraph starts at prevAbsEnd + 1).
        if (replaceEnd < prevLines.length && prevLines[replaceEnd].start > prevAbsEnd) break
      }
    }

    // Re-wrap ONLY the single edited paragraph — reconstruct from previous visual line sources + insertedText
    // so we NEVER call `.slice()` across the edited boundary of a large JSC rope string!
    const start = base + blk.localStarts[lp]
    const end = base + blk.localEnds[lp]
    const pLen = end - start
    const pFlags = blk.flags[lp]
    let paragraph: string
    if (patch.insertedText !== undefined && replaceEnd > replaceStart) {
      let prevPara = prevLines[replaceStart].source
      for (let i = replaceStart + 1; i < replaceEnd; i++) prevPara += prevLines[i].source
      const rel = patch.editStart - prevAbsStart
      paragraph = prevPara.slice(0, rel) + patch.insertedText + prevPara.slice(rel + patch.removedLength)
    } else {
      paragraph = this.index.text.slice(start, end)
    }
    let breaks: readonly EditorLineBreak[] = []
    if (this.finiteWrap && pLen > 0) {
      if (this.asciiFastLimit > 0 && pLen <= this.asciiFastLimit && (pFlags & FLAG_NON_ASCII) === 0) {
        breaks = []
      } else if (this.fastGridCols > 0) {
        breaks = fastGridBreaks(paragraph, this.fastGridCols)
      } else {
        breaks = this.services.wrapEditorText(paragraph, this.wrapWidth!, this.font, this.lineHeight)
      }
    }

    const repLines: EditorVisualLine[] = []
    if (breaks.length === 0) {
      repLines.push({
        start,
        end,
        source: paragraph,
        hyphen: false,
        text: (pFlags & FLAG_NEEDS_VISIBLE) !== 0 ? visibleText(paragraph) : paragraph,
      })
    } else {
      let segStart = 0
      for (let k = 0; k < breaks.length; k++) {
        const { end: segEnd, hyphen } = breaks[k]
        const source = paragraph.slice(segStart, segEnd)
        const vis = (pFlags & FLAG_NEEDS_VISIBLE) !== 0 ? visibleText(source) : source
        repLines.push({
          start: start + segStart,
          end: start + segEnd,
          source,
          hyphen,
          text: hyphen ? vis + "-" : vis,
        })
        segStart = segEnd
      }
    }

    const suffixCount = prevLines.length - replaceEnd
    const out = new Array<EditorVisualLine>(replaceStart + repLines.length + suffixCount)
    for (let i = 0; i < replaceStart; i++) out[i] = prevLines[i]
    for (let i = 0; i < repLines.length; i++) out[replaceStart + i] = repLines[i]
    const writeBase = replaceStart + repLines.length
    if (delta === 0) {
      for (let i = 0; i < suffixCount; i++) out[writeBase + i] = prevLines[replaceEnd + i]
    } else {
      for (let i = 0; i < suffixCount; i++) {
        const src = prevLines[replaceEnd + i]
        out[writeBase + i] = {
          start: src.start + delta,
          end: src.end + delta,
          text: src.text,
          source: src.source,
          hyphen: src.hyphen,
          stops: src.stops,
          advances: src.advances,
        }
      }
    }
    return out
  }

  private ensureWrappedBlock(b: number): EditorVisualLine[] {
    if (this.blockState[b] === 2) return this.blockLines[b]!
    const blk = this.index.blocks[b]
    const base = this.index.blockCharBase[b]
    const text = this.index.text
    const out: EditorVisualLine[] = []

    for (let local = 0; local < blk.count; local++) {
      const start = base + blk.localStarts[local]
      const end = base + blk.localEnds[local]
      const pLen = end - start
      const pFlags = blk.flags[local]
      const paragraph = text.slice(start, end)

      let breaks: readonly EditorLineBreak[] = []
      if (this.finiteWrap && pLen > 0) {
        if (this.asciiFastLimit > 0 && pLen <= this.asciiFastLimit && (pFlags & FLAG_NON_ASCII) === 0) {
          breaks = []
        } else if (this.fastGridCols > 0) {
          breaks = fastGridBreaks(paragraph, this.fastGridCols)
        } else {
          breaks = this.services.wrapEditorText(paragraph, this.wrapWidth!, this.font, this.lineHeight)
        }
      }

      if (breaks.length === 0) {
        out.push({
          start,
          end,
          source: paragraph,
          hyphen: false,
          text: (pFlags & FLAG_NEEDS_VISIBLE) !== 0 ? visibleText(paragraph) : paragraph,
        })
      } else {
        let segStart = 0
        for (let k = 0; k < breaks.length; k++) {
          const { end: segEnd, hyphen } = breaks[k]
          const source = paragraph.slice(segStart, segEnd)
          const vis = (pFlags & FLAG_NEEDS_VISIBLE) !== 0 ? visibleText(source) : source
          out.push({
            start: start + segStart,
            end: start + segEnd,
            source,
            hyphen,
            text: hyphen ? vis + "-" : vis,
          })
          segStart = segEnd
        }
      }
    }

    this.blockLines[b] = out
    this.blockState[b] = 2
    this._materializedBlockCount++
    if (this.blockVisualCounts[b] !== out.length) {
      this.blockVisualCounts[b] = out.length
      this.prefixDirty = true
    }
    return out
  }

  private advance(row: EditorVisualLine, offset: number): number {
    if (offset === 0) return 0
    const map = row.advances
    if (map) {
      const cached = map.get(offset)
      if (cached !== undefined) return cached
    }
    const width = this.measure(offset === row.source.length ? row.text : visibleText(row.source.slice(0, offset)))
    ;(row.advances ??= new Map()).set(offset, width)
    return width
  }

  private measure(text: string): number {
    return this.services.measureText(this.font, text)
  }
}
