import type { ImageFit, ImageOptions, ImageSource } from "../runtime/image-view"
import type { Bounds } from "../runtime/views"
import type { ResolvedDirection } from "../text/bidi"
import type { ParagraphFragment, ParagraphLine, TextCache, TextLine } from "../text/layout"
import type { Color } from "./color"
import { quadKindBits, quadLayerMask, quadRecordWords } from "./quads"
import type { VectorDrawing } from "./vector/canvas"

const wordsPerGlyph = quadRecordWords.instances

export interface CachedTexture {
  readonly id: number
  /** Array layer inside a shared texture array. Undefined or 0 for standalone textures. */
  readonly layer?: number
  references: number
}

export interface FragmentPaint {
  /** The published layout fragment also owns lazy positioning and caret data. */
  readonly fragment?: ParagraphFragment
  text: string
  font: string
  x: number
  color: Color
  direction: ResolvedDirection
  underline: number
}

/**
 * Reusable flat buffer holding GPU-ready 12-word glyph quad records (zero per-glyph JS objects).
 *
 * Each glyph occupies 12 x 32-bit words matching `quadRecordWords.instances`:
 *   f32[0..3]: x, y, width, height
 *   f32[4..7]: u0, v0, u1, v1
 *   f32[8]:    0 for untransformed glyphs, rotation for Canvas glyphs
 *   u32[9]:    tint (packed RGBA u32)
 *   u32[10]:   0 (rect index injected on commit)
 *   u32[11]:   (colored ? 6 : 5) | ((layer & quadLayerMask) << quadKindBits)
 *
 * Texture ownership is tracked in compact runs `(runTextures[r], runCounts[r])` where
 * `sum(runCounts[0..runCount)) === count`. Every committed line owns exact references
 * for its glyphs; `abortLine()` rolls back an uncommitted line without mutating any refcount.
 */
export class PackedGlyphBuffer {
  words = new Uint32Array(64 * wordsPerGlyph)
  floats = new Float32Array(this.words.buffer)
  capacity = 64
  count = 0
  readonly runTextures: (CachedTexture | undefined)[] = []
  runCounts = new Int32Array(16)
  runCount = 0
  minX = Infinity
  minY = Infinity
  maxX = -Infinity
  maxY = -Infinity

  // Per-line summary populated by `beginLine()` / `commitLine()` / `appendCached()`.
  lastLineCount = 0
  lastLineMinX = Infinity
  lastLineMinY = Infinity
  lastLineMaxX = -Infinity
  lastLineMaxY = -Infinity
  /** Texture ID if all glyphs on the last line share one texture, -2 if empty, -1 if multiple. */
  lastLineSingleTexture = -2

  // In-place checkpoint scalars for zero-allocation line rollback.
  private cpCount = 0
  private cpRunCount = 0
  private cpLastRunCount = 0

  ensure(needed: number): void {
    if (needed <= this.capacity) return
    const nextCap = Math.max(needed, this.capacity * 2)
    const next = new Uint32Array(nextCap * wordsPerGlyph)
    if (this.count > 0) next.set(this.words.subarray(0, this.count * wordsPerGlyph))
    this.words = next
    this.floats = new Float32Array(next.buffer)
    this.capacity = nextCap
  }

  private ensureRuns(needed: number): void {
    if (needed <= this.runCounts.length) return
    const next = new Int32Array(Math.max(needed, this.runCounts.length * 2))
    next.set(this.runCounts.subarray(0, this.runCount))
    this.runCounts = next
  }

  beginLine(): void {
    this.cpCount = this.count
    this.cpRunCount = this.runCount
    this.cpLastRunCount = this.runCount > 0 ? this.runCounts[this.runCount - 1] : 0
    this.lastLineCount = 0
    this.lastLineMinX = Infinity
    this.lastLineMinY = Infinity
    this.lastLineMaxX = -Infinity
    this.lastLineMaxY = -Infinity
    this.lastLineSingleTexture = -2
  }

  push(
    x: number, y: number, w: number, h: number,
    u0: number, v0: number, u1: number, v1: number,
    tint: number, colored: boolean, texture: CachedTexture,
  ): void {
    const layer = (texture.layer ?? 0) & quadLayerMask
    this.pushPrepacked(x, y, w, h, u0, v0, u1, v1, tint, (colored ? 6 : 5) | (layer << quadKindBits), texture)
  }

  pushPrepacked(
    x: number, y: number, w: number, h: number,
    u0: number, v0: number, u1: number, v1: number,
    tint: number, kindWord: number, texture: CachedTexture,
  ): void {
    const idx = this.count
    if (idx + 1 > this.capacity) this.ensure(idx + 1)
    this.count = idx + 1
    this.lastLineCount++
    const base = idx * wordsPerGlyph
    const f = this.floats
    const wr = this.words
    f[base] = x
    f[base + 1] = y
    f[base + 2] = w
    f[base + 3] = h
    f[base + 4] = u0
    f[base + 5] = v0
    f[base + 6] = u1
    f[base + 7] = v1
    wr[base + 8] = 0
    wr[base + 9] = tint
    wr[base + 10] = 0
    wr[base + 11] = kindWord
    if (w > 0 && h > 0) {
      if (x < this.lastLineMinX) this.lastLineMinX = x
      if (y < this.lastLineMinY) this.lastLineMinY = y
      if (x + w > this.lastLineMaxX) this.lastLineMaxX = x + w
      if (y + h > this.lastLineMaxY) this.lastLineMaxY = y + h
    }
    const tid = texture.id
    if (this.lastLineSingleTexture === -2) this.lastLineSingleTexture = tid
    else if (this.lastLineSingleTexture !== tid) this.lastLineSingleTexture = -1

    const rc = this.runCount
    if (rc > 0 && this.runTextures[rc - 1] === texture) {
      this.runCounts[rc - 1]++
    } else {
      this.ensureRuns(rc + 1)
      this.runTextures[rc] = texture
      this.runCounts[rc] = 1
      this.runCount = rc + 1
    }
  }

  /** Append one untextured solid quad (e.g. underline/strikethrough decoration) into this packed buffer. */
  pushSolid(x: number, y: number, w: number, h: number, r: number, g: number, b: number, a: number): void {
    const idx = this.count
    if (idx + 1 > this.capacity) this.ensure(idx + 1)
    this.count = idx + 1
    const base = idx * wordsPerGlyph
    const f = this.floats
    const wr = this.words
    f[base] = x
    f[base + 1] = y
    f[base + 2] = w
    f[base + 3] = h
    f[base + 4] = r
    f[base + 5] = g
    f[base + 6] = b
    f[base + 7] = a
    wr[base + 8] = 0
    wr[base + 9] = 0
    wr[base + 10] = 0
    wr[base + 11] = 0
    if (w > 0 && h > 0) {
      if (x < this.minX) this.minX = x
      if (y < this.minY) this.minY = y
      if (x + w > this.maxX) this.maxX = x + w
      if (y + h > this.maxY) this.maxY = y + h
    }
    const rc = this.runCount
    if (rc > 0 && this.runTextures[rc - 1] === undefined) {
      this.runCounts[rc - 1]++
    } else {
      this.ensureRuns(rc + 1)
      this.runTextures[rc] = undefined
      this.runCounts[rc] = 1
      this.runCount = rc + 1
    }
  }

  /** Roll back glyphs appended since a stack-saved fragment mark without mutating any texture refcount. */
  rollbackTo(
    count: number, runCount: number, lastRunCount: number, lineCount: number,
    minX: number, minY: number, maxX: number, maxY: number, singleTexture: number,
  ): void {
    const prevRc = this.runCount
    for (let r = runCount; r < prevRc; r++) this.runTextures[r] = undefined
    if (runCount > 0) this.runCounts[runCount - 1] = lastRunCount
    this.runCount = runCount
    this.count = count
    this.lastLineCount = lineCount
    this.lastLineMinX = minX
    this.lastLineMinY = minY
    this.lastLineMaxX = maxX
    this.lastLineMaxY = maxY
    this.lastLineSingleTexture = singleTexture
  }

  /** Roll back glyphs appended since `beginLine()` without modifying any texture refcount. */
  abortLine(): void {
    this.rollbackTo(this.cpCount, this.cpRunCount, this.cpLastRunCount, 0, Infinity, Infinity, -Infinity, -Infinity, -2)
  }

  /** A producer either transfers already acquired references or asks the buffer to acquire them. */
  commitLine(ownership: "acquire" | "transfer" = "acquire"): void {
    if (this.lastLineMaxX > this.lastLineMinX && this.lastLineMaxY > this.lastLineMinY) {
      if (this.lastLineMinX < this.minX) this.minX = this.lastLineMinX
      if (this.lastLineMinY < this.minY) this.minY = this.lastLineMinY
      if (this.lastLineMaxX > this.maxX) this.maxX = this.lastLineMaxX
      if (this.lastLineMaxY > this.maxY) this.maxY = this.lastLineMaxY
    }
    if (ownership === "transfer") return
    const cpRc = this.cpRunCount
    const rc = this.runCount
    if (cpRc > 0 && rc >= cpRc) {
      const delta = this.runCounts[cpRc - 1] - this.cpLastRunCount
      const tex = this.runTextures[cpRc - 1]
      if (delta > 0 && tex) tex.references += delta
    }
    for (let r = cpRc; r < rc; r++) {
      const tex = this.runTextures[r]
      if (tex) tex.references += this.runCounts[r]
    }
  }

  /** Append a cached line's flat words and runs, acquiring texture references in one step. */
  appendCached(
    words: Uint32Array,
    glyphCount: number,
    textures: readonly CachedTexture[],
    counts: readonly number[],
    lMinX: number, lMinY: number, lMaxX: number, lMaxY: number,
    singleTexture: number,
    /** Optional [first, end, tint] triples in visible glyph ordinals relative to this line. */
    overrides?: readonly number[],
  ): void {
    this.beginLine()
    this.lastLineCount = glyphCount
    this.lastLineMinX = lMinX
    this.lastLineMinY = lMinY
    this.lastLineMaxX = lMaxX
    this.lastLineMaxY = lMaxY
    this.lastLineSingleTexture = singleTexture
    if (glyphCount === 0) return
    const start = this.count
    this.ensure(start + glyphCount)
    const wLen = words.length
    const dstOff = start * wordsPerGlyph
    if (wLen <= 96) {
      const dst = this.words
      for (let k = 0; k < wLen; k++) dst[dstOff + k] = words[k]
    } else {
      this.words.set(words, dstOff)
    }
    if (overrides) for (let i = 0; i < overrides.length; i += 3) {
      const end = start + overrides[i + 1]
      for (let g = start + overrides[i]; g < end; g++) this.words[g * wordsPerGlyph + 9] = overrides[i + 2]
    }
    this.count = start + glyphCount
    if (lMaxX > lMinX && lMaxY > lMinY) {
      if (lMinX < this.minX) this.minX = lMinX
      if (lMinY < this.minY) this.minY = lMinY
      if (lMaxX > this.maxX) this.maxX = lMaxX
      if (lMaxY > this.maxY) this.maxY = lMaxY
    }
    for (let i = 0; i < textures.length; i++) {
      const tex = textures[i]
      const cnt = counts[i]
      tex.references += cnt
      const rc = this.runCount
      if (rc > 0 && this.runTextures[rc - 1] === tex) {
        this.runCounts[rc - 1] += cnt
      } else {
        this.ensureRuns(rc + 1)
        this.runTextures[rc] = tex
        this.runCounts[rc] = cnt
        this.runCount = rc + 1
      }
    }
  }

  /** Extract a standalone copy of the last line's packed words and texture runs (for 2-Hit cache admission). */
  snapshotLastLine(): {
    readonly words: Uint32Array
    readonly count: number
    readonly textures: readonly CachedTexture[]
    readonly counts: readonly number[]
    readonly minX: number
    readonly minY: number
    readonly maxX: number
    readonly maxY: number
    readonly singleTexture: number
  } {
    const start = this.cpCount
    const glyphCount = this.count - start
    const words = this.words.slice(start * wordsPerGlyph, this.count * wordsPerGlyph)
    const textures: CachedTexture[] = []
    const counts: number[] = []
    const cpRc = this.cpRunCount
    const rc = this.runCount
    if (cpRc > 0 && rc >= cpRc) {
      const delta = this.runCounts[cpRc - 1] - this.cpLastRunCount
      if (delta > 0) {
        textures.push(this.runTextures[cpRc - 1]!)
        counts.push(delta)
      }
    }
    for (let r = cpRc; r < rc; r++) {
      textures.push(this.runTextures[r]!)
      counts.push(this.runCounts[r])
    }
    return {
      words,
      count: glyphCount,
      textures,
      counts,
      minX: this.lastLineMinX,
      minY: this.lastLineMinY,
      maxX: this.lastLineMaxX,
      maxY: this.lastLineMaxY,
      singleTexture: this.lastLineSingleTexture,
    }
  }

  /**
   * Finalize a direct Rust-written batch into this buffer (`words[0..glyphCount*12)` already written in place).
   * Records compact `(page, count)` runs, updates aggregate bounds, and acquires texture references atomically.
   */
  commitDirectBatch(
    glyphCount: number,
    pages: readonly CachedTexture[],
    counts: readonly number[],
    runCount: number,
    minX: number, minY: number, maxX: number, maxY: number,
  ): void {
    this.count = glyphCount
    this.minX = minX
    this.minY = minY
    this.maxX = maxX
    this.maxY = maxY
    this.ensureRuns(runCount)
    for (let r = 0; r < runCount; r++) {
      const tex = pages[r]
      const cnt = counts[r]
      this.runTextures[r] = tex
      this.runCounts[r] = cnt
      tex.references += cnt
    }
    for (let r = runCount; r < this.runCount; r++) this.runTextures[r] = undefined
    this.runCount = runCount
  }

  /** Release all texture references currently owned by this buffer and reset. Returns true if any texture reached 0. */
  releaseAll(): boolean {
    if (this.count === 0 && this.runCount === 0) return false
    let released = false
    for (let r = 0; r < this.runCount; r++) {
      const tex = this.runTextures[r]
      this.runTextures[r] = undefined
      if (tex) {
        tex.references -= this.runCounts[r]
        if (tex.references === 0) released = true
      }
    }
    this.count = 0
    this.runCount = 0
    this.minX = Infinity
    this.minY = Infinity
    this.maxX = -Infinity
    this.maxY = -Infinity
    this.lastLineCount = 0
    this.lastLineSingleTexture = -2
    return released
  }

  /** Reset after ownership of all acquired texture references has been transferred to `DrawList` / `DrawSink`. */
  resetTransferred(): void {
    for (let r = 0; r < this.runCount; r++) this.runTextures[r] = undefined
    this.count = 0
    this.runCount = 0
    this.minX = Infinity
    this.minY = Infinity
    this.maxX = -Infinity
    this.maxY = -Infinity
    this.lastLineCount = 0
    this.lastLineSingleTexture = -2
  }
}

/** A retained prefix borrows references from the currently published draw. */
export interface TextLineCommand {
  readonly text: string
  readonly y: number
  readonly height: number
  readonly baseline?: number
  readonly left?: number
  readonly right?: number
  readonly commands: ReturnType<PackedGlyphBuffer["snapshotLastLine"]>
}

/** All hosts commit complete commands into the same buffer. The scene never
 * negotiates encodings, retries a line or accesses native layout handles. */
export interface LineTextures {
  emitText(
    target: PackedGlyphBuffer, wrapped: NonNullable<TextCache["wrapped"]>, font: string, color: Color,
    height: number, lineHeight: number, scale: number, revision: number, previous?: readonly TextLineCommand[],
  ): readonly TextLineCommand[] | undefined
  emitTextLine(
    target: PackedGlyphBuffer, text: string, font: string, color: Color, x: number, y: number, height: number,
    scale: number, revision: number, box?: TextLine,
  ): void
  emitParagraph(
    target: PackedGlyphBuffer, line: ParagraphLine, fragments: readonly FragmentPaint[], x: number, scale: number,
    revision: number,
  ): void
  flush?(): void
  /** Called after a frame in which a texture lost its last reference. */
  prune(): void
  dispose(): void
}

export interface ImagePlacement {
  box: Bounds
  uv?: readonly [number, number, number, number]
}

export type ImageSample = (ImagePlacement & { texture: CachedTexture }) | "loading" | "error"

export interface PaintImage {
  readonly vector: boolean
  references: number
  acquire(box: Bounds, fit: ImageFit, scale: number): ImageSample
}

export interface ImageTextures {
  image(source: ImageSource, options?: ImageOptions): PaintImage
  svg(markup: string): PaintImage
  vector?(drawing: VectorDrawing): PaintImage
  /** Upload the rasters added while painting. Called before each frame is drawn. */
  flush?(): void
  /** Called after a frame in which a view changed its images or a texture lost its last reference. */
  prune(): void
  dispose(): void
}
