import type { GlyphSample } from "./glyph-atlas"
import type { Color } from "@sunglint/ui"
import {
  DecimalRuns, isShortDecimal, packColorU32, WordRun, type FragmentPaint, type PackedGlyphBuffer,
  type ParagraphFragment, type TextLine, type WordRuns,
} from "@sunglint/ui/host"
import type { NativeGlyphAddon, NativeTextFont } from "./addon"
import { GlyphRuns } from "../text/shaping/glyph-runs"
import { GlyphResidency, phases, resident, type DrawableGlyph, type GlyphRasters } from "./glyph-residency"

/**
 * A glyph run describes positions in logical units, with no atlas or paint
 * data. Composition can stream it directly. Both sinks resolve the same
 * physical key and publish references only when the entire line succeeds.
 */
export class GlyphDrawCommand {
  private readonly layout: GlyphRuns
  private lastTintColor?: Color
  private lastTint = 0
  private packed?: PackedGlyphBuffer
  private samples?: GlyphSample[]
  private origin = 0
  private baseline = 0
  private pixelY = 0
  private scale = 1
  private revision = 0
  private fontId = -1
  private rasters?: GlyphRasters
  private color!: Color
  private tint = 0
  // Buffer just the suffix starting at the first unresolved key.
  private readonly keys: number[] = []
  private readonly pixels: number[] = []
  private pendingFont?: NativeTextFont
  private atlasFull = false
  // End offsets in the last packed line, after composition and no-ink filtering.
  readonly fragmentEnds: number[] = []

  constructor(
    source: NativeGlyphAddon,
    fontFor: (font: string) => NativeTextFont,
    private readonly residency: GlyphResidency,
    private readonly decimals?: DecimalRuns<NativeTextFont>,
    words?: WordRuns<NativeTextFont>,
  ) {
    this.layout = new GlyphRuns(source, fontFor, words)
  }

  clear(): void { this.layout.clear() }
  shrink(): void { this.layout.shrink() }

  tintFor(color: Color): number {
    if (color === this.lastTintColor) return this.lastTint
    this.lastTint = packColorU32(color)
    this.lastTintColor = color
    return this.lastTint
  }

  /** Commit all placements of one line together, including speculative cells. */
  record(
    target: PackedGlyphBuffer | GlyphSample[], content: readonly FragmentPaint[] | string, x: number, baseline: number,
    scale: number, revision: number, font?: string, color?: Color, owner?: TextLine,
  ): boolean {
    if (Array.isArray(target)) this.samples = target
    else {
      this.packed = target
      target.beginLine()
    }
    this.baseline = baseline
    this.pixelY = Math.round(baseline * scale)
    this.scale = scale
    this.revision = revision
    let complete = false
    try {
      if (typeof content === "string") {
        if (!this.append(font!, content, "ltr", x, color!, owner)) return false
      } else {
        const start = this.packed?.count ?? 0
        for (let i = 0; i < content.length; i++) {
          const f = content[i]
          if (!this.append(f.font, f.text, f.direction, x + f.x, f.color, f.fragment)) return false
          if (this.packed) this.fragmentEnds[i] = this.packed.count - start
        }
      }
      this.packed?.commitLine()
      this.residency.commit()
      complete = true
      return true
    } finally {
      if (!complete) {
        this.packed?.abortLine()
        this.residency.rollback()
      }
      this.resetPending()
      this.atlasFull = false
      this.samples = this.packed = this.rasters = undefined
    }
  }

  private append(
    font: string, text: string, direction: FragmentPaint["direction"],
    origin: number, color: Color, owner?: TextLine | ParagraphFragment,
  ): boolean {
    this.color = color
    this.tint = this.packed ? this.tintFor(color) : 0
    this.origin = origin
    this.rasters = undefined
    this.fontId = -1
    const decimal = direction === "ltr" && this.decimals && isShortDecimal(text) ? this.decimals : undefined
    let run = decimal ?? this.layout.resolve(owner, font, text, direction, this.revision)
    if (run instanceof WordRun || run instanceof DecimalRuns) {
      if (this.compose(run, font, text)) return true
      // Shaping can change an oversized glyph. It cannot create atlas space.
      if (this.atlasFull) return false
      run = this.layout.exact(owner, font, text, direction, this.revision)
    }
    if (!run.runs) return false
    this.fontId = this.residency.fontIdFor(run.font)
    for (const { face, glyphs } of run.runs) {
      this.rasters = this.residency.rastersFor(this.fontId, face, this.scale, this.revision)
      for (let i = 0; i < glyphs.length; i += 4) {
        if (!this.glyph(run.font, glyphs[i], glyphs[i + 1], glyphs[i + 2])) return false
      }
      if (!this.flushPending()) return false
    }
    return true
  }

  // Only a rejected composition needs a fragment rewind. Atlas pressure aborts
  // the enclosing line, so leave its single rollback to record().
  private compose(source: DecimalRuns<NativeTextFont> | WordRun<NativeTextFont>, font: string, text: string): boolean {
    const checkpoint = this.residency.checkpoint
    const packed = this.packed
    const count = packed ? packed.count : this.samples!.length
    const rc = packed?.runCount ?? 0, last = rc ? packed!.runCounts[rc - 1] : 0
    const n = packed?.lastLineCount, texture = packed?.lastLineSingleTexture
    const x0 = packed?.lastLineMinX, y0 = packed?.lastLineMinY, x1 = packed?.lastLineMaxX, y1 = packed?.lastLineMaxY
    const drawn = source instanceof WordRun ? source.draw(this.visit) : source.draw(font, text, this.revision, this.visit)
    if (drawn && this.flushPending()) return true
    if (this.atlasFull) return false
    this.resetPending()
    if (this.residency.checkpoint !== checkpoint) this.residency.rollback(checkpoint)
    if (!packed) this.samples!.length = count
    else if (packed.count !== count) packed.rollbackTo(count, rc, last, n!, x0!, y0!, x1!, y1!, texture!)
    return false
  }

  private readonly visit = (handle: NativeTextFont, face: number, id: number, x: number, y = 0): boolean => {
    if (!this.rasters || this.rasters.face !== face) {
      if (!this.flushPending()) return false
      if (this.fontId < 0) this.fontId = this.residency.fontIdFor(handle)
      this.rasters = this.residency.rastersFor(this.fontId, face, this.scale, this.revision)
    }
    return this.glyph(handle, id, x, y)
  }

  private glyph(font: NativeTextFont, id: number, x: number, y: number): boolean {
    const bucket = this.rasters!
    const position = Math.round((this.origin + x) * this.scale * phases)
    const left = Math.floor(position / phases)
    const key = id * phases + (position - left * phases)
    const top = y === 0 ? this.pixelY : Math.round((this.baseline - y) * this.scale)
    const glyph = this.pendingFont ? undefined : resident(bucket, key)
    if (glyph === "oversize") return false
    if (glyph) {
      this.place(glyph, left, top)
      return true
    }
    this.pendingFont = font
    this.keys.push(key)
    this.pixels.push(left, top)
    return true
  }

  private resetPending(): void {
    if (!this.pendingFont) return
    this.pendingFont = undefined
    this.keys.length = this.pixels.length = 0
  }

  private flushPending(): boolean {
    if (!this.pendingFont) return true
    const answers = this.residency.resolveBatch(this.pendingFont, this.rasters!, this.keys)
    if (typeof answers === "string") {
      this.atlasFull = answers === "full"
      return false
    }
    for (let i = 0; i < this.keys.length; i++) {
      this.place(answers.get(this.keys[i])!, this.pixels[i * 2], this.pixels[i * 2 + 1])
    }
    this.resetPending()
    return true
  }

  private place(glyph: DrawableGlyph, left: number, top: number): void {
    if (glyph === "empty") return
    const gx = (left + glyph.left) / this.scale
    const gy = (top + glyph.top) / this.scale
    if (this.packed) {
      this.packed.pushPrepacked(gx, gy,
        glyph.wScaled, glyph.hScaled, glyph.u0, glyph.v0, glyph.u1, glyph.v1, this.tint, glyph.kindWord, glyph.page)
    } else {
      this.samples!.push({
        kind: "glyph", texture: glyph.page, uv: glyph.uv, color: this.color, colored: glyph.colored,
        box: { x: gx, y: gy, width: glyph.wScaled, height: glyph.hScaled },
      })
    }
  }
}
