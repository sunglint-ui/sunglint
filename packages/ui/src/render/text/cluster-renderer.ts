import type { FragmentPaint, PackedGlyphBuffer } from "../resources"
import type { Color } from "../theme"
import type { AtlasRegion } from "../texture-atlas"
import { packColorU32 } from "../color"
import type { ParagraphFragment, ParagraphLine, TextLine } from "../../text/layout"
import type { GlyphMetrics } from "../../text/metrics"
import type { ClusterLayout, ScalarWordPlan } from "../../text/cluster-layout"
import type { TextDirection } from "../../text/bidi"
import { GlyphRenderer } from "./glyph-renderer"
import { PackedLines, type LineFragment } from "./packed-lines"

/** A host with an opaque shaper exposes ink in baseline-relative physical pixels. */
export interface ClusterPaint {
  font: string
  text: string
  rtl: boolean
  scale: number
  left: number
  top: number
  width: number
  height: number
}

interface ClusterSource {
  readonly maxTextureDimension2D: number
  readonly layout: ClusterLayout
  upload(paint: ClusterPaint): AtlasRegion & { colored?: boolean }
}

interface InkCell {
  region: AtlasRegion & { colored?: boolean }
  id: number
  layer?: number
  references: number
  left: number
  top: number
  width: number
  height: number
}

interface ResolvedWordCells {
  readonly count: number
  readonly dxs: readonly number[]
  readonly cells: readonly InkCell[]
}

/** Device residency and quantization consume the positions published by layout. */
export class ClusterRenderer extends GlyphRenderer {
  private readonly ink = new Map<string, InkCell[]>()
  private readonly wordCells = new Map<string, WeakMap<ScalarWordPlan, ResolvedWordCells>>()
  private readonly packed = new PackedLines()
  private lastWordPrefix = ""
  private lastWordMap?: WeakMap<ScalarWordPlan, ResolvedWordCells>
  private cells = 0
  private pixels = 0

  constructor(private readonly source: ClusterSource) { super() }

  private wordCellMapFor(prefix: string): WeakMap<ScalarWordPlan, ResolvedWordCells> {
    if (this.lastWordPrefix === prefix && this.lastWordMap) return this.lastWordMap
    let map = this.wordCells.get(prefix)
    if (!map) {
      if (this.wordCells.size >= 64) this.wordCells.clear()
      map = new WeakMap()
      this.wordCells.set(prefix, map)
    }
    this.lastWordPrefix = prefix
    this.lastWordMap = map
    return map
  }

  private resolveWordCells(prefix: string, font: string, scale: number, plan: ScalarWordPlan): ResolvedWordCells {
    const dxs: number[] = []
    const cellsOut: InkCell[] = []
    const clusters = plan.clusters
    for (let i = 0; i < clusters.length; i++) {
      const part = clusters[i]
      const m = part.metrics
      if (!(m.actualBoundingBoxAscent + m.actualBoundingBoxDescent > 0 ||
          m.actualBoundingBoxLeft + m.actualBoundingBoxRight > 0)) continue
      const key = prefix + "0" + part.text
      const cells = this.ink.get(key) ?? this.reserve(key, font, part.text, false, scale, m)
      for (let j = 0; j < cells.length; j++) {
        dxs.push(part.x)
        cellsOut.push(cells[j])
      }
    }
    return { count: cellsOut.length, dxs, cells: cellsOut }
  }

  private reserve(key: string, font: string, text: string, rtl: boolean, scale: number, m: GlyphMetrics): InkCell[] {
    const left = Math.floor(-m.actualBoundingBoxLeft * scale) - 1
    const right = Math.ceil(m.actualBoundingBoxRight * scale) + 1
    const top = Math.floor(-m.actualBoundingBoxAscent * scale) - 1
    const bottom = Math.ceil(m.actualBoundingBoxDescent * scale) + 1
    const cells: InkCell[] = []
    const limit = this.source.maxTextureDimension2D
    if (!(limit > 0)) throw new RangeError("Invalid glyph texture limit")
    // Shaping context is indivisible. Only the device limit can require
    // multiple physical cells for the same cluster.
    try {
      for (let y = top; y < bottom; y += limit) {
        for (let x = left; x < right; x += limit) {
          const width = Math.min(right - x, limit), height = Math.min(bottom - y, limit)
          const region = this.source.upload({ font, text, rtl, scale, left: x, top: y, width, height })
          cells.push({ region, id: region.id, layer: region.layer, references: 0, left: x, top: y, width, height })
        }
      }
    } catch (error) {
      for (const cell of cells) cell.region.release()
      throw error
    }
    this.cells += cells.length
    this.pixels += (right - left) * (bottom - top)
    this.ink.set(key, cells)
    return cells
  }

  private draw(
    target: PackedGlyphBuffer, text: string, font: string, color: Color, x: number, baseline: number,
    scale: number, revision: number, direction: TextDirection, owner?: TextLine | ParagraphFragment,
  ): void {
    const tint = packColorU32(color)
    const prefix = `${scale}/${revision}/${font.length}/${font}/`
    const y = Math.round(baseline * scale)
    const composed = this.source.layout.resolveWordLine(font, text, direction)
    if (composed) {
      const wordMap = this.wordCellMapFor(prefix)
      const { spaceAdvance, words, wordCount } = composed
      let cursor = x
      for (let wi = 0; wi < wordCount; wi++) {
        if (wi > 0) cursor += spaceAdvance
        const plan = words[wi]
        let resolved = wordMap.get(plan)
        if (!resolved) {
          resolved = this.resolveWordCells(prefix, font, scale, plan)
          wordMap.set(plan, resolved)
        }
        const len = resolved.count
        const dxs = resolved.dxs
        const cells = resolved.cells
        for (let ci = 0; ci < len; ci++) {
          const cell = cells[ci]
          const origin = Math.round((cursor + dxs[ci]) * scale)
          const uv = cell.region.uv
          target.push((origin + cell.left) / scale, (y + cell.top) / scale, cell.width / scale, cell.height / scale,
            uv[0], uv[1], uv[2], uv[3], tint, !!cell.region.colored, cell)
        }
        cursor += plan.advance
      }
      return
    }
    const positions = this.source.layout.resolve(owner, font, text, direction, false)
    for (const part of positions) {
      const m = part.metrics
      if (!(m.actualBoundingBoxAscent + m.actualBoundingBoxDescent > 0 ||
          m.actualBoundingBoxLeft + m.actualBoundingBoxRight > 0)) continue
      const key = prefix + Number(part.rtl) + part.text
      const cells = this.ink.get(key) ?? this.reserve(key, font, part.text, part.rtl, scale, m)
      const origin = Math.round((x + part.x) * scale)
      for (const cell of cells) {
        const uv = cell.region.uv
        target.push((origin + cell.left) / scale, (y + cell.top) / scale, cell.width / scale, cell.height / scale,
          uv[0], uv[1], uv[2], uv[3], tint, !!cell.region.colored, cell)
      }
    }
  }

  emitTextLine(
    target: PackedGlyphBuffer, text: string, font: string, color: Color, x: number, y: number, height: number,
    scale: number, revision: number, box?: TextLine,
  ): void {
    this.source.layout.useRevision(revision)
    let baseline = box?.baseline
    if (baseline === undefined) {
      const m = this.source.layout.measure(font, "Hg")
      const ascent = m.fontBoundingBoxAscent ?? m.actualBoundingBoxAscent
      const descent = m.fontBoundingBoxDescent ?? m.actualBoundingBoxDescent
      baseline = (height + ascent - descent) / 2
    }
    this.emitLine(target, [{ text, font, x: 0, color, direction: "auto", fragment: box }], x, y + baseline, scale, revision)
  }

  emitParagraph(
    target: PackedGlyphBuffer, line: ParagraphLine, fragments: readonly FragmentPaint[], x: number,
    scale: number, revision: number,
  ): void {
    this.source.layout.useRevision(revision)
    this.emitLine(target, fragments, x, line.y + line.baseline, scale, revision)
  }

  private emitLine(
    target: PackedGlyphBuffer, fragments: readonly (LineFragment & { readonly fragment?: TextLine | ParagraphFragment })[],
    x: number, baseline: number, scale: number, revision: number,
  ): void {
    const key = this.packed.key(fragments, x, baseline, scale, revision)
    if (key !== undefined && this.packed.append(target, key)) return
    target.beginLine()
    try {
      for (const f of fragments) this.draw(target, f.text, f.font, f.color, x + f.x, baseline, scale, revision, f.direction, f.fragment)
      target.commitLine()
    } catch (error) {
      target.abortLine()
      throw error
    }
    if (key !== undefined) this.packed.admit(target, key)
  }

  prune(limit = 4096): void {
    const budget = Math.min(this.source.maxTextureDimension2D, 2048) ** 2
    if (this.cells <= limit && this.pixels <= budget) return
    let removed = false
    for (const [key, cells] of this.ink) {
      if (cells.some(cell => cell.references !== 0)) continue
      for (const cell of cells) {
        cell.region.release()
        this.pixels -= cell.width * cell.height
      }
      this.ink.delete(key)
      this.cells -= cells.length
      removed = true
      if (this.cells <= limit && this.pixels <= budget) break
    }
    if (removed) {
      this.packed.clear()
      this.wordCells.clear()
      this.lastWordPrefix = ""
      this.lastWordMap = undefined
    }
  }

  clearTextures(): void {
    for (const cells of this.ink.values()) for (const cell of cells) cell.region.release()
    this.ink.clear()
    this.packed.clear()
    this.wordCells.clear()
    this.lastWordPrefix = ""
    this.lastWordMap = undefined
    this.cells = this.pixels = 0
  }

  dispose(): void { this.clearTextures() }
}
