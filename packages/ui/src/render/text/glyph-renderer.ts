import type { FragmentPaint, LineTextures, PackedGlyphBuffer, TextLineCommand } from "../resources"
import type { Color } from "../theme"
import type { ParagraphLine, TextCache, TextLine } from "../../text/layout"
import { hasTextInk } from "../../text/paragraph-geometry"

export abstract class GlyphRenderer implements LineTextures {
  abstract emitTextLine(
    target: PackedGlyphBuffer, text: string, font: string, color: Color, x: number, y: number, height: number,
    scale: number, revision: number, box?: TextLine,
  ): void
  abstract emitParagraph(
    target: PackedGlyphBuffer, line: ParagraphLine, fragments: readonly FragmentPaint[], x: number,
    scale: number, revision: number,
  ): void
  abstract prune(): void
  abstract dispose(): void

  /** Generic command emission shares complete rows, including their borrowed
   * texture runs. A native block emitter may consume the same layout lazily. */
  emitText(
    target: PackedGlyphBuffer, wrapped: NonNullable<TextCache["wrapped"]>, font: string, color: Color,
    height: number, lineHeight: number, scale: number, revision: number, previous?: readonly TextLineCommand[],
  ): readonly TextLineCommand[] | undefined {
    const { lines } = wrapped
    const prefix: TextLineCommand[] | undefined = lines.length > 1 ? [] : undefined
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]
      const box = "baseline" in line ? line : undefined
      const h = box?.height ?? lineHeight
      const y = box?.y ?? i * h
      if (y >= height) break
      const text = line.text
      if (h <= 0 || !hasTextInk(text)) continue
      const cached = prefix && previous?.[prefix.length]
      if (cached && cached.text === text && cached.y === y && cached.height === h && cached.baseline === box?.baseline &&
          cached.left === box?.ink?.left && cached.right === box?.ink?.right) {
        const c = cached.commands
        target.appendCached(c.words, c.count, c.textures, c.counts, c.minX, c.minY, c.maxX, c.maxY, c.singleTexture)
        prefix.push(cached)
        continue
      }
      previous = undefined
      this.emitTextLine(target, text, font, color, 0, y, h, scale, revision, box)
      prefix?.push({ text, y, height: h, baseline: box?.baseline, left: box?.ink?.left, right: box?.ink?.right,
        commands: target.snapshotLastLine() })
    }
    return prefix
  }
}
