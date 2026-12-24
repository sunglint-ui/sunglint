import type { Bounds, Color } from "@sunglint/ui"
import {
  PreparedEntries, TextRunCache, type CachedTexture, type DecimalRuns, type FragmentPaint, type GlyphMetrics,
  type PackedGlyphBuffer, type ParagraphLine, type TextLine, type WordRuns,
} from "@sunglint/ui/host"
import type { NativeGlyphAddon, NativePreparedTextHandle, NativeTextFont } from "./addon"
import type { NativeAtlas } from "./texture-atlas"
import { GlyphResidency, phases } from "./glyph-residency"
import { GlyphDrawCommand } from "./glyph-draw-command"

export interface GlyphSample {
  readonly kind: "glyph"
  /** Position relative to the paragraph. */
  readonly box: Readonly<Bounds>
  readonly texture: CachedTexture
  readonly uv: readonly [number, number, number, number]
  readonly color: Color
  readonly colored: boolean
}

interface PageUse {
  readonly page: CachedTexture
  count: number
}

interface GlyphLine {
  readonly samples: readonly GlyphSample[]
  readonly pages: readonly PageUse[]
}

type PackedGlyphLine = ReturnType<PackedGlyphBuffer["snapshotLastLine"]> & {
  readonly paint: Color | readonly { readonly color: Color; readonly end: number }[]
}

const cacheEntries = 1024
const lineGlyphLimit = 64 * 1024

function paragraphGlyphKey(baseline: number, x: number, scale: number, revision: number, fragments: readonly FragmentPaint[], paint = true): string {
  let key = `p|${revision}|${scale}|${baseline}|${x}|${fragments.length}`
  for (let i = 0; i < fragments.length; i++) {
    const f = fragments[i]
    key += `|${f.x}|${f.direction}|${paint ? f.color : ""}|${f.font.length}|${f.font}|${f.text.length}|${f.text}`
  }
  return key
}

function textGlyphKey(baseline: number, x: number, scale: number, revision: number, color: Color | "", font: string, text: string): string {
  return `t|${revision}|${scale}|${baseline}|${x}|${color}|${font.length}|${font}\0${text}`
}

function addPageUse(pages: PageUse[], page: CachedTexture): void {
  for (let i = 0; i < pages.length; i++) {
    if (pages[i].page === page) {
      pages[i].count++
      return
    }
  }
  pages.push({ page, count: 1 })
}

function retainLine({ pages, samples }: GlyphLine): readonly GlyphSample[] {
  for (const use of pages) use.page.references += use.count
  return samples
}

export class GlyphAtlas {
  private readonly lines = new TextRunCache<GlyphLine>(cacheEntries, lineGlyphLimit, line => line.samples.length, true)
  // Memoize serialization only. The run cache still owns page validity,
  // admission and eviction. The text-only index belongs to exactly one style.
  private paragraphKeys = new WeakMap<ParagraphLine, {
    baseline: number; x: number; scale: number; revision: number; fragments: FragmentPaint[]; key: string
  }>()
  private readonly textKeys = new PreparedEntries<string>(cacheEntries)
  private lastTextKey?: {
    baseline: number; x: number; scale: number; revision: number; font: string; text: string; key: string
  }
  private readonly packedLines = new TextRunCache<PackedGlyphLine>(cacheEntries, lineGlyphLimit, line => line.count, true)
  private readonly overrides: number[] = []
  private readonly command: GlyphDrawCommand
  private readonly residency: GlyphResidency
  private readonly fontMetrics = new WeakMap<NativeTextFont, { ascent: number; descent: number }>()
  // Reusable zero-allocation scratch buffers for Rust `emitPreparedTextLines` / `registerAtlasGlyphs`.
  private readonly emitParams = new Float64Array(8)
  private readonly emitStatus = new Int32Array(3)
  private pageRunsScratch = new Uint32Array(64)
  private missingScratch = new Uint32Array(256 * 3)
  private regInts = new Uint32Array(256 * 7)
  private regFloats = new Float32Array(256 * 8)
  private readonly directRunPages: CachedTexture[] = []
  private readonly directRunCounts: number[] = []

  /** `limit` is the largest glyph bitmap, in pixels per side, that the atlas takes. */
  constructor(
    private readonly source: NativeGlyphAddon,
    private readonly fontFor: (font: string) => NativeTextFont,
    atlas: Pick<NativeAtlas, "insert">,
    limit: number,
    private readonly measureFont?: (font: NativeTextFont) => GlyphMetrics,
    decimals?: DecimalRuns<NativeTextFont>,
    words?: WordRuns<NativeTextFont>,
  ) {
    this.residency = new GlyphResidency(source, atlas, limit)
    this.command = new GlyphDrawCommand(source, fontFor, this.residency, decimals, words)
  }

  acquire(line: ParagraphLine, fragments: readonly FragmentPaint[], x: number, scale: number, revision: number): readonly GlyphSample[] | undefined {
    const baseline = line.y + line.baseline
    const key = paragraphGlyphKey(baseline, x, scale, revision, fragments)
    const cached = this.lines.get(key)
    if (cached) return retainLine(cached)
    const samples: GlyphSample[] = []
    if (!this.command.record(samples, fragments, x, baseline, scale, revision)) return undefined
    return this.storeLine(key, samples)
  }

  acquireText(
    text: string, font: string, color: Color, y: number, lineHeight: number, scale: number, revision: number, x = 0, lineBaseline?: number,
  ): readonly GlyphSample[] | undefined {
    if (lineBaseline === undefined && !this.measureFont) return undefined
    const baseline = y + (lineBaseline ?? this.baselineOffset(font, lineHeight))
    const key = textGlyphKey(baseline, x, scale, revision, color, font, text)
    const cached = this.lines.get(key)
    if (cached) return retainLine(cached)
    const samples: GlyphSample[] = []
    if (!this.command.record(samples, text, x, baseline, scale, revision, font, color)) return undefined
    return this.storeLine(key, samples)
  }

  /**
   * Append GPU-ready packed glyph quads for a paragraph line directly into `target`
   * without allocating per-glyph `GlyphSample` or `Bounds` JS objects.
   */
  emitGlyphs(
    target: PackedGlyphBuffer,
    line: ParagraphLine,
    fragments: readonly FragmentPaint[],
    x: number,
    scale: number,
    revision: number,
  ): boolean {
    const baseline = line.y + line.baseline
    // A fragment array may be mutable scratch. Compare geometry by value.
    // Tint is applied to the owned copy, never to cached geometry.
    const last = this.paragraphKeys.get(line)
    let same = last !== undefined && last.baseline === baseline && last.x === x && last.scale === scale &&
      last.revision === revision && last.fragments.length === fragments.length
    for (let i = 0; same && i < fragments.length; i++) {
      const a = last!.fragments[i]
      const b = fragments[i]
      same = a.x === b.x && a.direction === b.direction && a.font === b.font && a.text === b.text
    }
    const key = same ? last!.key : paragraphGlyphKey(baseline, x, scale, revision, fragments, false)
    const cached = this.packedLines.get(key)
    if (cached) {
      if (!same) this.paragraphKeys.set(line, { baseline, x, scale, revision, fragments: fragments.map(f => ({ ...f })), key })
      return this.replay(target, cached, fragments)
    }
    if (!this.command.record(target, fragments, x, baseline, scale, revision)) return false
    return this.cachePacked(target, key, fragments)
  }

  /**
   * Append GPU-ready packed glyph quads for a plain text line directly into `target`
   * without allocating per-glyph `GlyphSample` or `Bounds` JS objects.
   */
  emitTextGlyphs(
    target: PackedGlyphBuffer,
    text: string,
    font: string,
    color: Color,
    y: number,
    lineHeight: number,
    scale: number,
    revision: number,
    x = 0,
    lineBaseline?: number,
    owner?: TextLine,
  ): boolean {
    if (lineBaseline === undefined && !this.measureFont) return false
    const baseline = y + (lineBaseline ?? this.baselineOffset(font, lineHeight))
    let last = this.lastTextKey
    if (!last || last.baseline !== baseline || last.x !== x || last.scale !== scale || last.revision !== revision ||
        last.font !== font) {
      this.textKeys.clear()
      this.lastTextKey = last = { baseline, x, scale, revision, font, text: "", key: "" }
    }
    let key = last.text === text && last.key ? last.key : this.textKeys.get(text)
    if (!key) {
      key = textGlyphKey(baseline, x, scale, revision, "", font, text)
      if (key.length <= 256) this.textKeys.set(text, key)
    }
    if (key.length <= lineGlyphLimit / 4) {
      last.key = key
      last.text = text
    }
    const cached = this.packedLines.get(key)
    if (cached) return this.replay(target, cached, color)
    if (!this.command.record(target, text, x, baseline, scale, revision, font, color, owner)) return false
    return this.cachePacked(target, key, color)
  }

  private replay(target: PackedGlyphBuffer, cached: PackedGlyphLine, paint: Color | readonly FragmentPaint[]): true {
    // Resolve every changed color before publishing any records or page references.
    const overrides = this.overrides
    if (overrides.length) overrides.length = 0
    if (typeof paint === "string") {
      if (paint !== cached.paint) overrides.push(0, cached.count, this.command.tintFor(paint))
    } else if (typeof cached.paint !== "string") {
      let start = 0
      for (let i = 0; i < paint.length; i++) {
        const { color, end } = cached.paint[i]
        if (paint[i].color !== color) overrides.push(start, end, this.command.tintFor(paint[i].color))
        start = end
      }
    }
    target.appendCached(
      cached.words, cached.count, cached.textures, cached.counts,
      cached.minX, cached.minY, cached.maxX, cached.maxY, cached.singleTexture, overrides.length ? overrides : undefined,
    )
    return true
  }

  private cachePacked(target: PackedGlyphBuffer, key: string, paint: Color | readonly FragmentPaint[]): true {
    if (this.packedLines.shouldAdmit(key, target.lastLineCount)) {
      this.packedLines.addAdmitted(key, {
        ...target.snapshotLastLine(),
        paint: typeof paint === "string" ? paint : paint.map((f, i) => ({ color: f.color, end: this.command.fragmentEnds[i] })),
      })
    }
    return true
  }

  /**
   * Zero-string, zero-callback Rust direct quad emission for uniform-vertical `PreparedText` lines `[startLine, endLine)`.
   * Writes 12-word GPU records straight into `target.words` in one N-API call on warm frames.
   */
  emitPreparedTextLines(
    target: PackedGlyphBuffer,
    handle: unknown,
    ranges: Int32Array,
    font: string,
    color: Color,
    startLine: number,
    endLine: number,
    rowHeight: number,
    baseline: number,
    scale: number,
    revision: number,
    outLineMeta: Float64Array,
  ): boolean {
    const emitNative = this.source.emitPreparedTextLines
    const registerNative = this.source.registerAtlasGlyphs
    if (!emitNative || !registerNative || target.count !== 0) return false
    const lineSpan = endLine - startLine
    if (lineSpan <= 0) return true

    const tint = this.command.tintFor(color)
    const params = this.emitParams
    params[0] = startLine
    params[1] = endLine
    params[2] = rowHeight
    params[3] = baseline
    params[4] = 0
    params[5] = scale
    params[6] = tint
    params[7] = revision

    const estGlyphs = lineSpan * 80
    if (target.capacity < estGlyphs) target.ensure(estGlyphs)
    const status = this.emitStatus
    // Every retry closes one finite deficit: missing-key storage, the one
    // complete registration, or output capacity (at most one page run per glyph).
    let registered = false, complete = false
    try {
      for (;;) {
        const missing = this.missingScratch
        const code = emitNative(
          handle as NativePreparedTextHandle,
          ranges,
          params,
          target.words,
          outLineMeta,
          this.pageRunsScratch,
          missing,
          status,
          this.residency.owner,
        )
        if (code === 0) {
          const glyphCount = status[1]
          const pageRunCount = status[2]
          const runPages = this.directRunPages
          const runCounts = this.directRunCounts
          for (let r = 0; r < pageRunCount; r++) {
            const page = this.residency.page(this.pageRunsScratch[r * 2])
            if (!page) return false
            runPages[r] = page
            runCounts[r] = this.pageRunsScratch[r * 2 + 1]
          }
          let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
          for (let i = 0; i < lineSpan; i++) {
            const off = i * 6
            const lx0 = outLineMeta[off + 1]
            const ly0 = outLineMeta[off + 2]
            const lx1 = outLineMeta[off + 3]
            const ly1 = outLineMeta[off + 4]
            if (lx1 > lx0 && ly1 > ly0) {
              if (lx0 < minX) minX = lx0
              if (ly0 < minY) minY = ly0
              if (lx1 > maxX) maxX = lx1
              if (ly1 > maxY) maxY = ly1
            }
          }
          target.commitDirectBatch(glyphCount, runPages, runCounts, pageRunCount, minX, minY, maxX, maxY)
          this.residency.commit()
          complete = true
          return true
        }
        if (code === 1) {
          const missingCount = status[1]
          if (registered || missingCount <= 0) return false
          if (missingCount * 3 > missing.length) {
            this.missingScratch = new Uint32Array(missingCount * 3)
            continue
          }
          const fontHandle = this.fontFor(font)
          const fontId = this.residency.fontIdFor(fontHandle)
          if (this.regInts.length < missingCount * 7) this.regInts = new Uint32Array(missingCount * 7)
          if (this.regFloats.length < missingCount * 8) this.regFloats = new Float32Array(missingCount * 8)
          // Contiguous face groups preserve the same cell order as the scalar walk.
          for (let start = 0; start < missingCount;) {
            const face = missing[start * 3]
            const keys: number[] = []
            let end = start
            while (end < missingCount && missing[end * 3] === face) {
              keys.push(missing[end * 3 + 1] * phases + missing[end * 3 + 2])
              end++
            }
            const rasters = this.residency.rastersFor(fontId, face, scale, revision)
            const answers = this.residency.resolveBatch(fontHandle, rasters, keys)
            if (typeof answers === "string") return false
            for (let m = start; m < end; m++) {
              const gid = missing[m * 3 + 1], phase = missing[m * 3 + 2]
              const glyph = answers.get(keys[m - start])!
              const ib = m * 7
              const fb = m * 8
              this.regInts[ib] = face
              this.regInts[ib + 1] = gid
              this.regInts[ib + 2] = phase
              if (glyph === "empty") {
                this.regInts[ib + 3] = 0
              } else {
                this.regInts[ib + 3] = 2
                this.regInts[ib + 4] = glyph.page.pageId
                this.regInts[ib + 5] = glyph.page.id
                this.regInts[ib + 6] = glyph.kindWord
                this.regFloats[fb] = glyph.u0
                this.regFloats[fb + 1] = glyph.v0
                this.regFloats[fb + 2] = glyph.u1
                this.regFloats[fb + 3] = glyph.v1
                this.regFloats[fb + 4] = glyph.left
                this.regFloats[fb + 5] = glyph.top
                this.regFloats[fb + 6] = glyph.width
                this.regFloats[fb + 7] = glyph.height
              }
            }
            start = end
          }
          registered = true
          registerNative(fontHandle, scale, revision, this.regInts, this.regFloats, missingCount, this.residency.owner)
          continue
        }
        if (code !== 2) return false
        const needed = status[1]
        if (needed <= target.capacity && needed * 2 <= this.pageRunsScratch.length) return false
        target.ensure(needed)
        if (this.pageRunsScratch.length < needed * 2) this.pageRunsScratch = new Uint32Array(needed * 2)
      }
    } finally {
      if (!complete) this.residency.rollback(0, registered)
    }
  }

  private storeLine(key: string, samples: GlyphSample[]): readonly GlyphSample[] {
    if (this.lines.shouldAdmit(key, samples.length)) {
      const pages: PageUse[] = []
      for (const sample of samples) addPageUse(pages, sample.texture)
      const entry = { samples, pages }
      this.lines.addAdmitted(key, entry)
      return retainLine(entry)
    }
    for (let i = 0; i < samples.length; i++) samples[i].texture.references++
    return samples
  }

  private baselineOffset(font: string, lineHeight: number): number {
    const face = this.fontFor(font)
    let metrics = this.fontMetrics.get(face)
    if (!metrics) {
      const measured = this.measureFont!(face)
      metrics = {
        ascent: measured.fontBoundingBoxAscent ?? measured.actualBoundingBoxAscent,
        descent: measured.fontBoundingBoxDescent ?? measured.actualBoundingBoxDescent,
      }
      this.fontMetrics.set(face, metrics)
    }
    return (lineHeight + metrics.ascent - metrics.descent) / 2
  }

  prune(releaseSpare = false): void {
    const released = this.residency.prune(releaseSpare)
    if (released) {
      this.lines.deleteIf(line => line.pages.some(entry => released.has(entry.page)))
      this.packedLines.deleteIf(line => line.textures.some(page => released.has(page)))
    }
  }

  /**
   * Release transient glyph line objects and shrink retained shape tables under background residency.
   * Level 1 (soft): clear line objects and prune spare-preserving atlas pages.
   * Level 2 (aggressive): additionally shrink shaping cache to 25% and release all unreferenced atlas pages.
   */
  shrink(level: 1 | 2): void {
    this.clearCommands()
    if (level >= 2) this.command.shrink()
    this.prune(level >= 2)
  }

  /** Stale runs lose lookup visibility. Live samples keep their page references until release. */
  clearCache(): void {
    this.clearCommands()
    this.command.clear()
  }

  private clearCommands(): void {
    this.source.clearAtlasGlyphs?.(this.residency.owner)
    this.lines.clear()
    this.packedLines.clear()
    this.textKeys.clear()
    this.lastTextKey = undefined
    this.paragraphKeys = new WeakMap()
  }

  dispose(): void {
    this.clearCache()
    this.residency.dispose()
  }
}
