import type { InlineBoxSize, ParagraphSpecProps, TextRun } from "../runtime/views"
import { defaultFont, equalRunMetrics, type ParagraphCache, type ParagraphLine, type TextLayoutEngine } from "./layout"

// A box holds its place with spaces that never break, collapse or paint, so both text engines lay it out as a word.
const filler = "\u00a0"
/** The filler is small, so that whole spaces come close to the width of the drawing. */
const fillerSize = "4px"
/** A place where a line may break, with no width. */
const seam = "\u200b"

export interface BoxText {
  readonly start: number
  readonly end: number
  /** What the box stands for when it is copied. */
  readonly text: string
}

type Engine = Pick<TextLayoutEngine, "prepareParagraph" | "measureText">
type Wrapped = NonNullable<ParagraphCache["wrapped"]>

/** Prepare a paragraph for the engine. Only runs with a drawing need more than the engine's own layout. */
export function prepareParagraph(
  engine: Engine, previous: ParagraphCache | undefined, props: ParagraphSpecProps, revision: number,
): ParagraphCache {
  const old = previous instanceof InlineBoxParagraph ? previous : undefined
  if (!hasInlineBox(props.runs)) return engine.prepareParagraph(old ? undefined : previous, props, revision)
  return old?.stillFits(engine, props, revision) ? old : new InlineBoxParagraph(engine, props, revision)
}

export function hasInlineBox(runs: readonly TextRun[] | undefined): boolean {
  if (runs) for (let i = 0; i < runs.length; i++) if (runs[i].box) return true
  return false
}

/**
 * The engine's layout of the text with room for the drawings: enough filler for their width, and taller lines for
 * their height. A drawing wider than the paragraph is laid out as its source text, which can wrap.
 */
class InlineBoxParagraph implements ParagraphCache {
  readonly runs: readonly TextRun[]
  readonly idealWidth: number
  wrapped?: Wrapped
  private readonly sizes: readonly (InlineBoxSize | undefined)[]
  private readonly fillers: readonly string[]
  /** Width of each filler. It is the drawing's width, rounded up to whole spaces. */
  private readonly widths: readonly number[]
  private readonly full: ParagraphCache
  private inner: ParagraphCache
  /** Drawings wider than this are text in `inner`. */
  private room = Infinity
  private loose?: ParagraphCache
  private source?: Wrapped

  constructor(private readonly engine: Engine, private readonly props: ParagraphSpecProps, readonly revision: number) {
    this.runs = props.runs
    const context = { text: engine as TextLayoutEngine, textRevision: revision }
    this.sizes = props.runs.map(run => run.box?.measure(context))
    const advances = props.runs.map((run, i) => this.sizes[i] ? engine.measureText(this.fillerFont(run), filler) : 0)
    const counts = this.sizes.map((size, i) => size && advances[i] > 0 ? Math.max(1, Math.min(4096, Math.ceil(size.width / advances[i]))) : 1)
    this.fillers = counts.map(count => filler.repeat(count))
    this.widths = counts.map((count, i) => count * advances[i])
    this.full = this.inner = this.prepare(false)
    this.idealWidth = this.full.idealWidth
  }

  get text(): string { return this.inner.text }
  get font(): string { return this.inner.font }
  get whiteSpace(): ParagraphCache["whiteSpace"] { return this.inner.whiteSpace }
  get direction(): ParagraphCache["direction"] { return this.inner.direction }
  get hasBidi(): boolean | undefined { return this.inner.hasBidi }
  get caretAdvances(): ParagraphCache["caretAdvances"] { return this.inner.caretAdvances }
  /** Another layout of the text can need another width, so only the usual one proves how little width is enough. */
  get fitWidth(): number | undefined { return this.inner === this.full ? this.full.fitWidth : undefined }

  get boxes(): readonly BoxText[] {
    const boxes: BoxText[] = []
    let start = 0
    this.runs.forEach((run, i) => {
      const end = start + this.place(i, this.inner === this.loose).length
      if (this.drawn(i)) boxes.push({ start, end, text: run.text })
      start = end
    })
    return boxes
  }

  boxSize(run: number): InlineBoxSize | undefined {
    return this.drawn(run) ? this.sizes[run] : undefined
  }

  widthAtMost(limit: number, maxLines?: number): number {
    return this.full.widthAtMost?.(limit, maxLines) ?? Math.min(this.idealWidth, limit)
  }

  stillFits(engine: Engine, props: ParagraphSpecProps, revision: number): boolean {
    if (engine !== this.engine || revision !== this.revision || !equalRunMetrics(props.runs, this.runs)) return false
    return this.engine.prepareParagraph(this.full, { ...props, runs: this.full.runs }, revision) === this.full
  }

  wrap(width: number, props: ParagraphSpecProps): boolean {
    if (this.sizes.some((size, i) => size && (this.widths[i] > width) === this.drawn(i))) {
      this.room = width
      this.loose = undefined
    }
    const tight = this.widths.some(filled => filled > this.room) ? this.prepare(false) : this.full
    tight.wrap(width, props)
    this.inner = tight
    // Text without a space around a drawing can be longer than a line. Then the line breaks next to the drawing.
    if (tight.wrapped?.lines.some(line => line.fragments.some(({ source, text }) =>
      source && this.boxSize(source.run) && text.length < this.fillers[source.run].length))) {
      this.inner = this.loose ??= this.prepare(true)
      this.inner.wrap(width, props)
    }
    const source = this.inner.wrapped
    if (source === this.source && this.wrapped?.width === source?.width) return false
    this.source = source
    this.wrapped = source && this.raise(source)
    return true
  }

  private fillerFont(run: TextRun): string {
    return (run.font ?? this.props.font ?? this.props.style?.font ?? defaultFont).replace(/[\d.]+px/, fillerSize)
  }

  private drawn(run: number): boolean {
    return this.sizes[run] !== undefined && this.widths[run] <= this.room
  }

  /** The text that holds this run's place in the layout. */
  private place(i: number, loose: boolean): string {
    if (!this.drawn(i)) return this.runs[i].text
    return loose ? seam + this.fillers[i] + seam : this.fillers[i]
  }

  private prepare(loose: boolean): ParagraphCache {
    const runs = this.runs.map((run, i) => run.box ? { text: this.place(i, loose), font: this.drawn(i) ? this.fillerFont(run) : run.font } : run)
    return this.engine.prepareParagraph(undefined, { ...this.props, runs }, this.revision)
  }

  /** Give every line the height of its tallest drawing and move the lines below it down. */
  private raise(source: Wrapped): Wrapped {
    const lines: ParagraphLine[] = []
    let moved = 0
    for (const line of source.lines) {
      let above = line.baseline, below = line.height - line.baseline
      for (const fragment of line.fragments) {
        const size = fragment.source && fragment.text.includes(filler) ? this.boxSize(fragment.source.run) : undefined
        if (!size) continue
        above = Math.max(above, Math.ceil(size.ascent))
        below = Math.max(below, Math.ceil(size.descent))
      }
      const { fragments, width, direction, left, right } = line
      lines.push({ fragments, width, direction, left, right, y: line.y + moved, baseline: above, height: above + below })
      moved += above + below - line.height
    }
    const { width, lineHeight, maxLines, overflow } = source
    return { width, lineHeight, maxLines, overflow, lines, height: source.height + moved }
  }
}

/** The drawings on the lines of a laid-out paragraph, each once. */
export function placedBoxes(cache: ParagraphCache | undefined): { run: number; line: ParagraphLine; x: number }[] {
  const placed: { run: number; line: ParagraphLine; x: number }[] = []
  if (!(cache instanceof InlineBoxParagraph) || !cache.wrapped) return placed
  const seen = new Set<number>()
  for (const line of cache.wrapped.lines) {
    for (const fragment of line.fragments) {
      const run = fragment.source?.run
      const size = run === undefined || seen.has(run) || !fragment.text.includes(filler) ? undefined : cache.boxSize(run)
      if (!size) continue
      seen.add(run!)
      placed.push({ run: run!, line, x: fragment.x + Math.max(0, (fragment.advance - size.width) / 2) })
    }
  }
  return placed
}
