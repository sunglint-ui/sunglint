import { LineExtents, type GlyphMetrics } from "./metrics"

/** Platform-neutral shaped glyph run (face index + interleaved `[id, x, y, utf16Index]`). */
export interface ShapedGlyphRun {
  readonly face: number
  readonly glyphs: Float64Array
}

/** At most 29 whole bits leave 24 fractional bits in a safe integer. */
function fitsAdvanceGrid(value: number): boolean {
  return Number.isSafeInteger(value * 2 ** 24)
}

interface ComposedLine {
  readonly width: number
  readonly extents: LineExtents
}

// The order must match the comparisons in contextProbe.
const alphabet = ".0123456789"
const count = alphabet.length
const decimal = /^[0-9]+(?:\.[0-9]+)?$/

export function isShortDecimal(text: string): boolean {
  return text.length <= 24 && decimal.test(text)
}

// A linearized order-three de Bruijn cycle. One shape call observes all 11³ windows.
function contextProbe(): string {
  let result = ""
  for (const a of alphabet) {
    result += a
    for (const b of alphabet) if (b >= a) {
      for (const c of alphabet) if (c > a) result += a + b + c
    }
  }
  return result + result.slice(0, 2)
}

let probeText: string | undefined
const index = (text: string, i: number) => text.charCodeAt(i) === 46 ? 0 : text.charCodeAt(i) - 47

/** The host opts into adjacent advances and context-independent vertical bounds for decimal labels. */
export interface DecimalSource<Font> {
  fontFor(request: string): Font
  measure(font: Font, text: string): GlyphMetrics
  advance(font: Font, text: string): number
  shape?(font: Font, text: string): readonly ShapedGlyphRun[] | undefined
}

function validOrigin(g: Float64Array, i: number): boolean {
  return Number.isSafeInteger(g[4 * i]) && g[4 * i] > 0 && g[4 * i + 2] === 0 && g[4 * i + 3] === i
}

function near(a: number, b: number): boolean {
  return Math.abs(a - b) <= 1e-7
}

class DecimalFont<Font> {
  // A fit boundary requires exact arithmetic even if glyph drawing tolerates rounding.
  private exact = true
  private readonly base: LineExtents
  private readonly digits: (ComposedLine | null | undefined)[] = new Array(count)
  private readonly steps = new Float64Array(count * count).fill(-1)
  private readonly ids = new Float64Array(count)
  private readonly observed = new Float64Array(count * count).fill(-1)
  private readonly face: number | undefined

  constructor(readonly font: Font, private readonly source: DecimalSource<Font>) {
    this.base = LineExtents.font(source.measure(font, "Hg"))
    if (source.shape) {
      const probe = probeText ??= contextProbe()
      this.face = this.checkContexts(probe, source.shape(font, probe))
    }
  }

  private checkContexts(probe: string, runs: readonly ShapedGlyphRun[] | undefined): number | undefined {
    if (runs?.length !== 1) return
    const { glyphs: g, face } = runs[0]
    if (g.length !== 4 * probe.length || g[1] !== 0 || !Number.isSafeInteger(face) || face < 0) return
    for (let i = 0; i < probe.length; i++) {
      const k = index(probe, i)
      if (!validOrigin(g, i) || (this.ids[k] && this.ids[k] !== g[4 * i])) return
      this.ids[k] = g[4 * i]
      if (!i) continue
      const slot = index(probe, i - 1) * count + k
      const step = g[4 * i + 1] - g[4 * i - 3]
      if (!Number.isFinite(step) || step < 0 || (this.observed[slot] >= 0 && !near(this.observed[slot], step))) return
      if (!fitsAdvanceGrid(step) || (this.observed[slot] >= 0 && this.observed[slot] !== step)) this.exact = false
      this.observed[slot] = step
    }
    return face
  }

  private digit(k: number): ComposedLine | null {
    const char = alphabet[k]
    if (this.source.shape) {
      const runs = this.source.shape(this.font, char)
      if (runs?.length !== 1 || runs[0].face !== this.face) return null
      const g = runs[0].glyphs
      if (g.length !== 4 || !validOrigin(g, 0) || g[0] !== this.ids[k] || g[1] !== 0) return null
    }
    const metrics = this.source.measure(this.font, char)
    if (!Number.isFinite(metrics.width) || metrics.width < 0) return null
    if (!fitsAdvanceGrid(metrics.width)) this.exact = false
    const extents = this.base.withRun(metrics)
    if (!Number.isFinite(extents.ascent) || !Number.isFinite(extents.descent)) return null
    return { width: metrics.width, extents }
  }

  private step(a: number, b: number, lastWidth: number): number {
    const pair = alphabet[a] + alphabet[b]
    const dx = this.source.advance(this.font, pair) - lastWidth
    if (!Number.isFinite(dx) || dx < 0) return NaN
    if (this.source.shape) {
      const runs = this.source.shape(this.font, pair)
      if (runs?.length !== 1 || runs[0].face !== this.face) return NaN
      const g = runs[0].glyphs
      if (g.length !== 8 || !validOrigin(g, 0) || !validOrigin(g, 1) || g[0] !== this.ids[a] || g[4] !== this.ids[b] ||
          g[1] !== 0 || g[5] < 0 || !near(g[5], dx) || !near(g[5], this.observed[a * count + b])) return NaN
      if (g[5] !== dx || g[5] !== this.observed[a * count + b]) this.exact = false
      return g[5]
    }
    return dx
  }

  // -1 / undefined: unseen. NaN / null: rejected for this font generation. Never publish a partial run.
  resolve(text: string): ComposedLine | undefined {
    if (this.source.shape && this.face === undefined) return
    let prev = -1, x = 0, last: ComposedLine | null | undefined
    let extents = this.base
    for (let i = 0; i < text.length; i++) {
      const k = index(text, i)
      last = this.digits[k]
      if (last === undefined) last = this.digits[k] = this.digit(k)
      if (!last) return
      extents = extents.union(last.extents)
      if (i) {
        const slot = prev * count + k
        let dx = this.steps[slot]
        if (dx === -1) dx = this.steps[slot] = this.step(prev, k, last.width)
        x += dx
      }
      prev = k
    }
    const width = x + last!.width
    if (Number.isFinite(width)) return { width, extents }
  }

  readonly exactAdvance = (text: string): number | undefined => {
    if (!this.exact || this.face === undefined || !isShortDecimal(text)) return
    const line = this.resolve(text)
    if (this.exact && line && fitsAdvanceGrid(line.width)) return line.width
  }

  draw(text: string, emit: (font: Font, face: number, id: number, x: number) => boolean): boolean {
    if (this.face === undefined || !this.resolve(text)) return false
    let x = 0
    for (let i = 0; i < text.length; i++) {
      const k = index(text, i)
      if (!emit(this.font, this.face, this.ids[k], x)) return false
      if (i + 1 < text.length) x += this.steps[k * count + index(text, i + 1)]
    }
    return true
  }
}

/** Resolved font identity includes locale and fallback generation. A revision starts a fresh table. */
export class DecimalRuns<Font extends object> {
  private tables = new WeakMap<Font, DecimalFont<Font>>()
  private revision?: number

  constructor(private readonly source: DecimalSource<Font>) {}

  private table(request: string, text: string, revision: number): DecimalFont<Font> | undefined {
    if (!isShortDecimal(text)) return
    if (this.revision !== revision) {
      this.clear()
      this.revision = revision
    }
    return this.forFace(this.source.fontFor(request), text.length)
  }

  private forFace(font: Font, length: number) {
    let table = this.tables.get(font)
    if (!table) {
      // A single or pair already fits the whole-run caches. Defer the context scan until
      // the first label that actually needs composition across multiple boundaries.
      if (this.source.shape && length < 3) return
      this.tables.set(font, table = new DecimalFont(font, this.source))
    }
    return table
  }

  /** Amortize a cold context scan and at most one probe per pair over a
   * comparable number of distinct words. A warm face needs no such minimum. */
  readonly projector = (font: Font, words: ReadonlySet<string>) => {
    if (!this.source.shape) return
    const known = this.tables.get(font)
    if (known) return known.exactAdvance
    if (words.size < count * count) return
    let candidates = 0
    for (const word of words) {
      if (word.length >= 3 && isShortDecimal(word) && ++candidates === count * count) {
        this.revision ??= 0
        return this.forFace(font, word.length)?.exactAdvance
      }
    }
  }

  measure(request: string, text: string, revision = this.revision ?? 0): ComposedLine | undefined {
    return this.table(request, text, revision)?.resolve(text)
  }

  draw(request: string, text: string, revision: number, emit: (font: Font, face: number, id: number, x: number) => boolean): boolean {
    return this.table(request, text, revision)?.draw(text, emit) ?? false
  }

  clear(): void {
    this.tables = new WeakMap()
  }
}
