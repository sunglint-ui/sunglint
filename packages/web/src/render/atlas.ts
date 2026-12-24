import type { Bounds } from "@sunglint/ui"
import { TextureAtlas, type ClusterPaint } from "@sunglint/ui/host"
import type { TexturePresenter } from "./texture-presenter"

type CanvasCell = OffscreenCanvas | { glyph: ClusterPaint }
export type CanvasAtlas = TextureAtlas<CanvasCell>

export function drawGlyph(ctx: OffscreenCanvasRenderingContext2D, p: ClusterPaint, x: number, y: number) {
  ctx.save()
  try {
    ctx.beginPath()
    ctx.rect(x, y, p.width, p.height)
    ctx.clip()
    ctx.setTransform(p.scale, 0, 0, p.scale, x - p.left, y - p.top)
    ctx.direction = p.rtl ? "rtl" : "ltr"
    ctx.textAlign = "left"
    ctx.textBaseline = "alphabetic"
    ctx.font = p.font
    ctx.fontKerning = "auto"
    ctx.fillStyle = "#fff"
    ctx.fillText(p.text, 0, 0)
  } finally {
    ctx.restore()
  }
}

/** The texture-array atlas that glyphs, icons, and medium images share so they draw in one call. */
export function createTextureAtlas(presenter: TexturePresenter): CanvasAtlas {
  // One compact scratch canvas stages padded cells before copying directly into the GPU texture array.
  const scratch = new OffscreenCanvas(1, 1)
  const context = scratch.getContext("2d")
  if (!context) throw new Error("Canvas 2D unavailable for the texture atlas.")

  const pending = new WeakMap<Bounds, ClusterPaint>()
  return new TextureAtlas<CanvasCell>({
    maxTextureDimension2D: presenter.maxTextureDimension2D,
    maxTextureArrayLayers: presenter.maxTextureArrayLayers,
    release: id => presenter.releaseTexture(id),
    create(width, height, layers = 1) {
      const id = presenter.createTexture(width, height, layers)
      return {
        id,
        grow: nextLayers => presenter.growTextureArray(id, nextLayers),
        write(source, cell, layer) {
          if ("glyph" in source) {
            pending.set(cell, source.glyph)
            return true
          }
          if (scratch.width < cell.width) scratch.width = cell.width
          if (scratch.height < cell.height) scratch.height = cell.height
          const w = cell.width - 2
          const h = cell.height - 2
          context.clearRect(0, 0, cell.width, cell.height)
          const columns = [[0, 1, 0], [0, w, 1], [w - 1, 1, w + 1]]
          const rows = [[0, 1, 0], [0, h, 1], [h - 1, 1, h + 1]]
          for (const [sy, sh, dy] of rows) {
            for (const [sx, sw, dx] of columns) context.drawImage(source, sx, sy, sw, sh, dx, dy, sw, sh)
          }
          presenter.writeTexture(id, scratch, cell, layer, { x: 0, y: 0 })
          return false
        },
        upload(bounds, layer, cells) {
          if (scratch.width < bounds.width) scratch.width = bounds.width
          if (scratch.height < bounds.height) scratch.height = bounds.height
          context.clearRect(0, 0, bounds.width, bounds.height)
          for (const cell of cells) {
            drawGlyph(context, pending.get(cell)!, cell.x - bounds.x + 1, cell.y - bounds.y + 1)
          }
          presenter.writeTexture(id, scratch, bounds, layer, { x: 0, y: 0 })
        },
      }
    },
  })
}
