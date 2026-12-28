import type { TextDirection } from "../../text/bidi"
import type { FragmentPaint, PackedGlyphBuffer } from "../resources"

type Snapshot = ReturnType<PackedGlyphBuffer["snapshotLastLine"]>

const maxCachedLength = 48
const maxLines = 1024
const maxSeen = 4096

export type LineFragment = Pick<FragmentPaint, "text" | "font" | "x" | "color"> & { readonly direction: TextDirection }

/**
 * Packed quads of short lines, by everything that their words depend on. A line enters when it is drawn for the second
 * time, so text that changes in every frame costs a key and no copy.
 *
 * A snapshot holds no texture references. The owner clears this cache whenever it releases a glyph.
 */
export class PackedLines {
  private readonly seen = new Set<string>()
  private readonly lines = new Map<string, Snapshot>()
  private revision = NaN
  private scale = NaN
  private baseline = NaN
  private font = ""
  private prefix = ""

  /** The key of a line, or undefined for a line that is not worth a copy. Each part has a length or a fixed alphabet. */
  key(fragments: readonly LineFragment[], x: number, baseline: number, scale: number, revision: number): string | undefined {
    let length = 0
    for (let i = 0; i < fragments.length; i++) length += fragments[i].text.length
    if (length === 0 || length > maxCachedLength) return
    if (this.revision !== revision) {
      this.clear()
      this.revision = revision
    }
    // Neighbouring lines mostly share everything but their text, so the rest of the key is rarely built again.
    const first = fragments[0]
    if (scale !== this.scale || baseline !== this.baseline || first.font !== this.font) {
      this.scale = scale
      this.baseline = baseline
      this.font = first.font
      this.prefix = `${scale}|${baseline}|${first.font.length}:${first.font}|`
    }
    let key = this.prefix + x, font = first.font
    for (let i = 0; i < fragments.length; i++) {
      const f = fragments[i]
      if (f.font !== font) key += "|" + f.font.length + ":" + (font = f.font)
      key += "|" + f.x + f.direction + f.color + "|" + f.text.length + ":" + f.text
    }
    return key
  }

  append(target: PackedGlyphBuffer, key: string): boolean {
    const line = this.lines.get(key)
    if (!line) return false
    target.appendCached(line.words, line.count, line.textures, line.counts, line.minX, line.minY, line.maxX, line.maxY, line.singleTexture)
    return true
  }

  /** Call after the line has been committed to `target`. */
  admit(target: PackedGlyphBuffer, key: string): void {
    if (target.lastLineCount === 0) return
    if (!this.seen.has(key)) {
      if (this.seen.size >= maxSeen) this.seen.clear()
      this.seen.add(key)
      return
    }
    if (this.lines.size >= maxLines) this.lines.clear()
    this.lines.set(key, target.snapshotLastLine())
  }

  clear(): void {
    this.seen.clear()
    this.lines.clear()
  }
}
