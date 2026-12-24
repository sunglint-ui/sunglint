import { reorderRuns, resolveBidi, type TextDirection } from "./bidi"
import { graphemeEnds } from "./editor-layout"
import type { ParagraphFragment, TextLine } from "./layout"
import { hasTextInk } from "./paragraph-geometry"
import type { GlyphMetrics } from "./metrics"
import { maxCachedTextLength } from "./prepared-cache"

type Measure = (font: string, text: string, rtl: boolean, kerning: boolean) => GlyphMetrics
type Carets = (font: string, text: string, rtl: boolean) => ArrayLike<number> | undefined

export interface PlacedCluster {
  readonly start: number
  readonly text: string
  readonly rtl: boolean
  readonly x: number
  readonly metrics: GlyphMetrics
}

/** Verified cross-space isolated word cluster decomposition for scalar hosts (Phase 42 + 43 / U3). */
export interface ScalarWordPlan {
  readonly word: string
  readonly advance: number
  readonly clusters: readonly PlacedCluster[]
}

export interface ComposedWordLine {
  readonly spaceAdvance: number
  readonly words: readonly ScalarWordPlan[]
  readonly wordCount: number
  readonly totalAdvance: number
}

interface WordFontCache {
  admitted: boolean | undefined
  spaceAdvance: number
  readonly seen: Set<string>
  readonly words: Map<string, ScalarWordPlan | null>
}

interface Span {
  readonly metrics: GlyphMetrics
  /** Scalar decomposition only. A null proof keeps the entire context. */
  split?: { count: number; left: Span; right: Span } | null
}

interface Placement {
  readonly text: string
  readonly font: string
  readonly direction: TextDirection
  // null records that this host supplies scalar metrics only.
  carets: ArrayLike<number> | null
  advance: number
  ink?: readonly PlacedCluster[]
}

const joining = /[\u0600-\u08ff\u1800-\u18af\ua840-\ua87f]/u
const close = (a: number, b: number) => Math.abs(a - b) <= 1e-4

const MAX_WORD_LEN = 64
const MAX_WORDS_PER_FONT = 1024
const MAX_SEEN_WORDS_PER_FONT = 2048
const FONT_PROBE_PAIRS: readonly (readonly [string, string])[] = [
  ["A", "V"], ["T", "W"], ["Y", "f"], ["i", "a"], ["a", "a"],
]

/** True for LTR printable ASCII space-delimited lines separated by single U+0020 spaces,
 *  matching `sunglint-text-core::atlas::is_word_composable_utf16` exactly. */
export function isWordComposableAscii(text: string): boolean {
  const len = text.length
  if (len < 3 || text.charCodeAt(0) === 0x20) return false
  const hasTrailingSpace = text.charCodeAt(len - 1) === 0x20
  const effectiveLen = hasTrailingSpace ? len - 1 : len
  if (effectiveLen === 0 || text.charCodeAt(effectiveLen - 1) === 0x20) return false
  let spaces = 0
  let wordLen = 0
  for (let i = 0; i < effectiveLen; i++) {
    const code = text.charCodeAt(i)
    if (code < 0x20 || code > 0x7e) return false
    if (code === 0x20) {
      if (wordLen === 0) return false
      spaces++
      wordLen = 0
    } else {
      wordLen++
      if (wordLen > MAX_WORD_LEN) return false
    }
  }
  return spaces > 0 || hasTrailingSpace
}

/** Layout owns the unrounded positions. A published line or fragment is the
 * lifetime of a placement, independent of whether any atlas cells are live. */
export class ClusterLayout {
  private readonly spans = new Map<string, Span>()
  private readonly wordFonts = new Map<string, WordFontCache>()
  private readonly scratchWords: ScalarWordPlan[] = []
  private face?: { font: string; rtl: boolean; key: string }
  private revision?: number
  private placements = new WeakMap<TextLine | ParagraphFragment, Placement>()

  constructor(private readonly read: Measure, private readonly readCarets?: Carets) {}

  useRevision(revision: number): void {
    if (this.revision !== undefined && this.revision !== revision) this.clear()
    this.revision = revision
  }

  clear(): void {
    this.revision = undefined
    this.spans.clear()
    this.wordFonts.clear()
    this.placements = new WeakMap()
  }

  /** Read-only view of admitted cross-space words for `font` (used by `ClusterRenderer` to upload plans to WASM). */
  getAdmittedWordFont(font: string): { readonly spaceAdvance: number; readonly words: ReadonlyMap<string, ScalarWordPlan | null> } | undefined {
    const fc = this.wordFonts.get(font)
    return fc?.admitted ? fc : undefined
  }

  measure(font: string, text: string, rtl = false, kerning = true): GlyphMetrics {
    return this.span(font, text, rtl, kerning).metrics
  }

  private span(font: string, text: string, rtl: boolean, kerning = true): Span {
    if (text.length > maxCachedTextLength) return { metrics: this.read(font, text, rtl, kerning) }
    if (this.face?.font !== font || this.face.rtl !== rtl) {
      this.face = { font, rtl, key: font.length + "/" + font + Number(rtl) }
    }
    const key = kerning ? this.face.key + text : "-" + this.face.key + text
    let span = this.spans.get(key)
    if (!span) {
      span = { metrics: this.read(font, text, rtl, kerning) }
      // A split can reference its children. Retire the entire generation
      // together so old children cannot be retained through a newer parent.
      if (this.spans.size >= 8192) this.spans.clear()
      this.spans.set(key, span)
    }
    return span
  }

  private placement(owner: TextLine | ParagraphFragment | undefined, font: string, text: string, direction: TextDirection): Placement {
    const old = owner && this.placements.get(owner)
    if (old && old.font === font && old.text === text && old.direction === direction) return old
    const carets = text.length > 1 && this.readCarets?.(font, text, direction === "rtl")
    const entry = { font, text, direction, advance: 0, carets: carets ? Float64Array.from(carets) : null }
    if (owner) this.placements.set(owner, entry)
    return entry
  }

  readonly caretAdvances = (fragment: ParagraphFragment, ends: readonly number[]): ArrayLike<number> => {
    const { font, text, direction } = fragment
    const entry = this.placement(fragment, font, text, direction)
    if (entry.carets) return entry.carets
    const ink = entry.ink ??= this.position(entry)
    const offsets: number[] = []
    // On scalar hosts use actual placed edges where available. Only an
    // interior stop inside opaque ink or whitespace needs a prefix estimate.
    const rtl = direction === "rtl"
    const width = entry.advance
    let i = 0
    for (let j = 1; j + 1 < ends.length; j++) {
      const end = ends[j]
      while (i < ink.length && ink[rtl ? ink.length - 1 - i : i].start < end) i++
      const next = ink[rtl ? ink.length - 1 - i : i]
      offsets[end] = next?.start === end ? rtl ? width - next.x - next.metrics.width : next.x
        : this.measure(font, text.slice(0, end), rtl).width
    }
    return entry.carets = offsets
  }

  resolve(
    owner: TextLine | ParagraphFragment | undefined, font: string, text: string, direction: TextDirection,
    allowWordFastPath = true,
  ) {
    const entry = this.placement(owner, font, text, direction)
    return entry.ink ??= this.position(entry, allowWordFastPath)
  }

  /**
   * Zero-allocation word-plan fast path for scalar hosts (`ClusterRenderer`).
   * Returns a reusable `ComposedWordLine` iff every word in an eligible LTR ASCII line
   * has passed 2-hit cross-space boundary isolation proof; returns `undefined` otherwise.
   */
  resolveWordLine(font: string, text: string, direction: TextDirection): ComposedWordLine | undefined {
    if (direction === "rtl" || !isWordComposableAscii(text)) return undefined
    let fc = this.wordFonts.get(font)
    if (!fc) {
      if (this.wordFonts.size >= 64) this.wordFonts.clear()
      fc = { admitted: undefined, spaceAdvance: 0, seen: new Set(), words: new Map() }
      this.wordFonts.set(font, fc)
    }
    if (fc.admitted === false) return undefined

    const len = text.length
    const hasTrailingSpace = text.charCodeAt(len - 1) === 0x20
    const effectiveLen = hasTrailingSpace ? len - 1 : len
    const out = this.scratchWords
    let count = 0
    let missing = false
    let start = 0

    for (let i = 0; i <= effectiveLen; i++) {
      if (i < effectiveLen && text.charCodeAt(i) !== 0x20) continue
      const word = text.slice(start, i)
      start = i + 1
      let plan = fc.words.get(word)
      if (plan === null) return undefined
      if (plan === undefined) {
        if (!fc.seen.has(word)) {
          if (fc.seen.size >= MAX_SEEN_WORDS_PER_FONT) fc.seen.clear()
          fc.seen.add(word)
          missing = true
          continue
        }
        plan = this.proveAndCacheWord(font, fc, word)
        if (!plan) return undefined
      }
      if (!missing) out[count++] = plan
    }

    if (missing || count === 0) return undefined
    const spaceAdvance = fc.spaceAdvance
    let totalAdvance = 0
    for (let i = 0; i < count; i++) {
      if (i > 0) totalAdvance += spaceAdvance
      totalAdvance += out[i].advance
    }
    if (hasTrailingSpace) totalAdvance += spaceAdvance
    return { spaceAdvance, words: out, wordCount: count, totalAdvance }
  }

  private ensureWordFontAdmitted(font: string, fc: WordFontCache): boolean {
    if (fc.admitted !== undefined) return fc.admitted
    if (this.readCarets?.(font, "a b", false)) {
      fc.admitted = false
      return false
    }
    const spaceW = this.read(font, " ", false, true).width
    if (!Number.isFinite(spaceW) || spaceW <= 0) {
      fc.admitted = false
      return false
    }
    for (let i = 0; i < FONT_PROBE_PAIRS.length; i++) {
      const [a, b] = FONT_PROBE_PAIRS[i]
      const wA = this.read(font, a, false, true).width
      const wB = this.read(font, b, false, true).width
      const wAB = this.read(font, a + " " + b, false, true).width
      const wAS = this.read(font, a + " ", false, true).width
      const wSB = this.read(font, " " + b, false, true).width
      const wASNoKern = this.read(font, a + " ", false, false).width
      const wSBNoKern = this.read(font, " " + b, false, false).width
      if (
        !close(wAB, wA + spaceW + wB) ||
        !close(wAS, wA + spaceW) ||
        !close(wSB, spaceW + wB) ||
        !close(wASNoKern, wA + spaceW) ||
        !close(wSBNoKern, spaceW + wB)
      ) {
        fc.admitted = false
        return false
      }
    }
    fc.spaceAdvance = spaceW
    fc.admitted = true
    return true
  }

  private proveAndCacheWord(font: string, fc: WordFontCache, word: string): ScalarWordPlan | null {
    if (!this.ensureWordFontAdmitted(font, fc)) return null
    const spaceW = fc.spaceAdvance
    const w = this.read(font, word, false, true).width
    const wRight = this.read(font, word + " ", false, true).width
    const wLeft = this.read(font, " " + word, false, true).width
    const wBoth = this.read(font, " " + word + " ", false, true).width
    const wNoKern = this.read(font, word, false, false).width
    const wRightNoKern = this.read(font, word + " ", false, false).width
    const wLeftNoKern = this.read(font, " " + word, false, false).width
    let plan: ScalarWordPlan | null = null
    if (
      close(wRight, w + spaceW) &&
      close(wLeft, spaceW + w) &&
      close(wBoth, spaceW + w + spaceW) &&
      close(wRightNoKern, wNoKern + spaceW) &&
      close(wLeftNoKern, spaceW + wNoKern)
    ) {
      const clusters: PlacedCluster[] = []
      const advance = this.placeRun(clusters, font, word, false, 0, 0, null)
      if (close(advance, w)) {
        plan = { word, advance, clusters }
      }
    }
    if (fc.words.size >= MAX_WORDS_PER_FONT) {
      const oldest = fc.words.keys().next().value
      if (oldest !== undefined) fc.words.delete(oldest)
    }
    fc.words.set(word, plan)
    return plan
  }

  private position(entry: Placement, allowWordFastPath = true): PlacedCluster[] {
    const { font, text, direction, carets } = entry
    if (allowWordFastPath && !carets) {
      const composed = this.resolveWordLine(font, text, direction)
      if (composed) {
        const out: PlacedCluster[] = []
        let cursor = 0
        let offset = 0
        const { spaceAdvance, words, wordCount } = composed
        for (let wi = 0; wi < wordCount; wi++) {
          if (wi > 0) {
            cursor += spaceAdvance
            offset += 1
          }
          const plan = words[wi]
          const cls = plan.clusters
          for (let ci = 0; ci < cls.length; ci++) {
            const c = cls[ci]
            out.push({ start: offset + c.start, text: c.text, rtl: false, x: cursor + c.x, metrics: c.metrics })
          }
          cursor += plan.advance
          offset += plan.word.length
        }
        entry.advance = composed.totalAdvance
        return out
      }
    }
    const out: PlacedCluster[] = []
    // Paragraph fragments already have a resolved visual direction. Only
    // unprojected strings (e.g. Canvas) still need bidi resolution.
    const levels = direction === "auto" && resolveBidi(text, "auto", false)?.levels
    if (!levels) {
      entry.advance = this.placeRun(out, font, text, direction === "rtl", 0, 0, carets)
    } else {
      const runs: { level: number; start: number; end: number }[] = []
      const ends = graphemeEnds(text)
      for (let i = 1; i < ends.length; i++) {
        const start = ends[i - 1], end = ends[i]
        const last = runs[runs.length - 1]
        if (last?.level === levels[start]) last.end = end
        else runs.push({ level: levels[start], start, end })
      }
      reorderRuns(runs)
      let x = 0
      for (const { level, start, end } of runs) {
        const part = text.slice(start, end)
        const rtl = (level & 1) !== 0
        x += this.placeRun(out, font, part, rtl, x, start, null)
      }
    }
    return out
  }

  private placeRun(
    out: PlacedCluster[], font: string, text: string, rtl: boolean, x: number, base: number, carets: ArrayLike<number> | null,
  ): number {
    const ends = graphemeEnds(text)
    // Remove seams inside joining sequences before searching for splits.
    if (joining.test(text)) {
      let size = 1, joined = false
      for (let i = 1; i < ends.length; i++) {
        const next = joining.test(text.slice(ends[i - 1], ends[i]))
        if (joined && next) size--
        ends[size++] = ends[i]
        joined = next
      }
      ends.length = size
    }
    // The layout measurement cache owns complete labels. Keep the bounded
    // split table for reusable subspans, even when the full label changes.
    const whole = this.read(font, text, rtl, true)
    const origin = rtl ? x + whole.width : x
    const first = out.length
    const place = (from: number, to: number, at: number, span: Span) => {
      const start = ends[from], end = ends[to]
      const count = to - from, width = span.metrics.width
      let split = carets ? undefined : span.split
      // Search from the middle. Both children must shrink geometrically,
      // even for a long word where only an outer seam could be verified.
      const min = Math.max(1, count >> 2)
      for (let k = 0; split === undefined && k <= count - 2 * min; k++) {
        const n = Math.floor(count / 2) + (k % 2 ? (k + 1) / 2 : -k / 2)
        const mid = from + n, cut = ends[mid]
        const right = this.span(font, text.slice(cut, end), rtl)
        const offset = width - right.metrics.width
        if (offset < 0 || offset > width || (carets && !close(carets[cut], at + offset))) continue
        const left = this.span(font, text.slice(start, cut), rtl)
        if (!close(offset, left.metrics.width)) {
          // Only a local kerning delta can move a seam. Check it against
          // the complete parent and again with kerning disabled.
          const a = ends[mid - 1], b = ends[mid + 1]
          const pair = text.slice(a, b)
          const independent = this.measure(font, text.slice(a, cut), rtl).width + this.measure(font, text.slice(cut, b), rtl).width
          if (!close(offset - left.metrics.width, this.measure(font, pair, rtl).width - independent) ||
              !close(this.measure(font, pair, rtl, false).width, independent)) continue
        }
        split = { count: n, left, right }
      }
      if (!carets && span.split === undefined) span.split = split ?? null
      if (split) {
        const mid = from + split.count
        place(from, mid, at, split.left)
        place(mid, to, at + (width - split.right.metrics.width), split.right)
        return
      }
      const part = text.slice(start, end)
      if (hasTextInk(part)) {
        out.push({ text: part, start: base + start, rtl, x: rtl ? origin - at - width : origin + at, metrics: span.metrics })
      }
    }
    if (text) place(0, ends.length - 1, 0, { metrics: whole })
    if (rtl) {
      for (let i = first, j = out.length - 1; i < j; i++, j--) [out[i], out[j]] = [out[j], out[i]]
    }
    return whole.width
  }
}
