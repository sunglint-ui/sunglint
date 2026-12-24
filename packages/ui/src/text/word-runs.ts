/** Device-independent word shaping plan produced by a shaper matching layout metrics. */
export interface ShapedWordPlan {
  readonly spaceFace: number
  readonly spaceId: number
  readonly afterSpace: number
  readonly advance: number
  readonly deltaR: number
  /** Interleaved face, glyph ID, baseline x, and baseline y in logical units. */
  readonly glyphs: Float64Array
}

const maxWordLength = 64
const maxWordsPerFont = 1024

/**
 * True for LTR printable ASCII space-delimited lines separated by single U+0020 spaces,
 * with no leading space, at most one hanging trailing space (as produced by soft-wrapping),
 * and bounded word length.
 */
export function isWordComposable(text: string): boolean {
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
    } else if (++wordLen > maxWordLength) {
      return false
    }
  }
  return spaces > 0 || hasTrailingSpace
}

export interface WordSource<Font> {
  fontFor(request: string): Font
  prepare(font: Font, words: readonly string[]): readonly (ShapedWordPlan | null)[] | undefined
}

type Emit<Font> = (font: Font, face: number, id: number, x: number, y: number) => boolean

/** A placement retains only immutable word plans, never atlas references. */
export class WordRun<Font> {
  readonly direction = "ltr"
  constructor(
    readonly request: string, readonly text: string, readonly revision: number, readonly font: Font,
    private readonly plans: readonly ShapedWordPlan[], private readonly trailing: boolean,
  ) {}

  draw(emit: Emit<Font>): boolean {
    let x = 0
    for (let i = 0; i < this.plans.length; i++) {
      const plan = this.plans[i]
      if (i) {
        if (!emit(this.font, plan.spaceFace, plan.spaceId, x, 0)) return false
        x += plan.afterSpace
      }
      const glyphs = plan.glyphs
      for (let k = 0; k < glyphs.length; k += 4) {
        if (!emit(this.font, glyphs[k], glyphs[k + 1], x + glyphs[k + 2], glyphs[k + 3])) return false
      }
      // Keep the operation order of the native encoder through phase selection.
      x += plan.advance
      if (i + 1 < this.plans.length || this.trailing) x += plan.deltaR
    }
    const last = this.plans[this.plans.length - 1]
    return !this.trailing || emit(this.font, last.spaceFace, last.spaceId, x, 0)
  }
}

// Absent → observed → verified or rejected. One-off labels do not pay for
// speculative probes. No partial plan can acquire a device resource.
type Words = Map<string, ShapedWordPlan | null | undefined>

export class WordRuns<Font extends object> {
  private tables = new WeakMap<Font, Words | null>()
  private revision?: number

  constructor(private readonly source: WordSource<Font>) {}

  resolve(request: string, text: string, revision: number): WordRun<Font> | undefined {
    if (this.revision !== revision) {
      this.clear()
      this.revision = revision
    }
    const font = this.source.fontFor(request)
    let table = this.tables.get(font)
    if (table === null) return
    if (!isWordComposable(text)) {
      const single = table?.get(text)
      return single ? new WordRun(request, text, revision, font, [single], false) : undefined
    }
    if (!table) this.tables.set(font, table = new Map())
    const trailing = text.charCodeAt(text.length - 1) === 32
    const parts = text.split(" ")
    if (trailing) parts.pop()
    let cold = false
    let missing: Set<string> | undefined
    const plans: ShapedWordPlan[] = []
    for (const part of parts) {
      const known = table.get(part)
      if (known) {
        plans.push(known)
      } else if (known === null) {
        return
      } else if (!table.has(part)) {
        if (table.size >= maxWordsPerFont) table.delete(table.keys().next().value!)
        table.set(part, undefined)
        cold = true
      } else if (!cold) {
        (missing ??= new Set()).add(part)
      }
    }
    if (cold) return
    if (missing) {
      const words = Array.from(missing)
      const batch = this.source.prepare(font, words)
      if (!batch) {
        this.tables.set(font, null)
        return
      }
      if (batch.length !== words.length) throw new Error("Incomplete native word plans")
      for (let i = 0; i < words.length; i++) table.set(words[i], batch[i])
      plans.length = 0
      for (const part of parts) {
        const plan = table.get(part)
        if (!plan) return
        plans.push(plan)
      }
    }
    return new WordRun(request, text, revision, font, plans, trailing)
  }

  clear(): void {
    this.tables = new WeakMap()
  }
}
