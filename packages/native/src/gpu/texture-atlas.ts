import type { Bounds } from "@sunglint/ui"
import { TextureAtlas, type VectorMesh } from "@sunglint/ui/host"
import type { NativeGlyphAddon, NativeGlyphPlan, NativeTextureRegions } from "./addon"

/**
 * What the shared atlas packs: premultiplied RGBA8 pixels, staged per dirty cell without retaining a full-page
 * CPU mirror, or a vector mesh, which the GPU rasterizes straight into the texture array layer.
 */
interface DeferredGlyph {
  readonly plan: NativeGlyphPlan
  readonly rasterize: NonNullable<NativeGlyphAddon["rasterizeGlyphBatch"]>
}

export type NativeAtlasSource = Uint8Array | VectorMesh | DeferredGlyph
export type NativeAtlas = TextureAtlas<NativeAtlasSource>

const gutter = 1

/** Copy `source` into a compact padded buffer with one-pixel repeated edge gutters on all four sides. */
function padCell(source: Uint8Array, width: number, height: number): Uint8Array {
  const paddedWidth = width + 2 * gutter
  const paddedHeight = height + 2 * gutter
  const stride = paddedWidth * 4
  const rowBytes = width * 4
  const padded = new Uint8Array(stride * paddedHeight)
  const first = stride + gutter * 4
  for (let row = 0; row < height; row++) {
    const from = row * rowBytes
    const to = first + row * stride
    padded.set(source.subarray(from, from + rowBytes), to)
    padded.copyWithin(to - 4, to, to + 4)
    padded.copyWithin(to + rowBytes, to + rowBytes - 4, to + rowBytes)
  }
  const last = first + (height - 1) * stride
  padded.copyWithin(first - stride - 4, first - 4, first + rowBytes + 4)
  padded.copyWithin(last + stride - 4, last - 4, last + rowBytes + 4)
  return padded
}

/**
 * Stages only dirty raster cells until `flush()` uploads them directly to the GPU texture array.
 * Keeps zero idle CPU mirror memory and never overwrites neighboring or GPU-rendered vector cells.
 */
class NativeAtlasSurface {
  private readonly staged = new Map<Bounds, Uint8Array | DeferredGlyph>()

  constructor(
    readonly id: number,
    private readonly regions: NativeTextureRegions,
  ) {}

  grow(layers: number): void {
    this.regions.growTextureArray?.(this.id, layers)
  }

  write(source: NativeAtlasSource, cell: Bounds, layer: number): boolean {
    const x = cell.x + gutter
    const y = cell.y + gutter
    const width = cell.width - 2 * gutter
    const height = cell.height - 2 * gutter
    if (ArrayBuffer.isView(source)) {
      this.staged.set(cell, padCell(source, width, height))
      return true
    }
    if ("plan" in source) {
      this.staged.set(cell, source)
      return true
    }
    const { renderVectorRegion } = this.regions
    if (!renderVectorRegion) throw new Error("This native backend cannot rasterize vectors into a texture region.")
    renderVectorRegion.call(this.regions, this.id, x, y, width, height, source.vertices, source.indices, layer)
    return false
  }

  free(cell: Bounds): void {
    this.staged.delete(cell)
  }

  upload(cell: Bounds, layer: number): void {
    const pixels = this.staged.get(cell)
    if (!(pixels instanceof Uint8Array)) throw new Error("Expected a staged raster.")
    this.regions.writeTexture(this.id, cell.x, cell.y, cell.width, cell.height, pixels, layer)
  }

  uploadCells(cells: ReadonlySet<Bounds>, layer: number): void {
    let rasterize: DeferredGlyph["rasterize"] | undefined
    let batch: Bounds[] = []
    for (const cell of cells) {
      const source = this.staged.get(cell)
      if (source && "plan" in source) {
        if (rasterize && rasterize !== source.rasterize) {
          this.uploadGlyphs(batch, layer, rasterize)
          batch = []
        }
        rasterize = source.rasterize
        batch.push(cell)
      } else this.upload(cell, layer)
    }
    if (rasterize) this.uploadGlyphs(batch, layer, rasterize)
    for (const cell of cells) this.staged.delete(cell)
  }

  private uploadGlyphs(cells: Bounds[], layer: number, rasterize: DeferredGlyph["rasterize"]): void {
    if (cells.length > 1) cells.sort((a, b) => a.y - b.y || a.x - b.x)
    const plans: NativeGlyphPlan[] = []
    const rows = new Uint32Array(cells.length * 4)
    let length = 0
    for (const cell of cells) {
      const job = this.staged.get(cell) as DeferredGlyph
      plans.push(job.plan)
      // Horizontal adjacency and equal vertical extent prove that the union
      // contains no unwritten texel, including pre-existing images and vectors.
      if (length && rows[length - 3] === cell.y && rows[length - 1] === cell.height &&
          rows[length - 4] + rows[length - 2] === cell.x) {
        rows[length - 2] += cell.width
      } else {
        rows[length++] = cell.x
        rows[length++] = cell.y
        rows[length++] = cell.width
        rows[length++] = cell.height
      }
    }
    const rectangles = length === rows.length ? rows : rows.subarray(0, length)
    const pixels = rasterize(plans, rectangles)
    if (this.regions.writeTextureRegions) {
      this.regions.writeTextureRegions(this.id, layer, rectangles, pixels)
      return
    }
    let offset = 0
    for (let i = 0; i < length; i += 4) {
      const end = offset + rows[i + 2] * rows[i + 3] * 4
      this.regions.writeTexture(this.id, rows[i], rows[i + 1], rows[i + 2], rows[i + 3], pixels.subarray(offset, end), layer)
      offset = end
    }
  }
}

/**
 * The texture-array atlas that glyphs, icons, and medium images share so quads sampling
 * any layer draw in one call. It needs a backend that can create and update texture regions.
 */
export function createNativeAtlas(
  presenter: {
    readonly maxTextureDimension2D: number
    readonly maxTextureArrayLayers?: number
    readonly textureRegions?: NativeTextureRegions
    releaseTexture(id: number): void
  },
): NativeAtlas | undefined {
  const { maxTextureDimension2D, maxTextureArrayLayers, textureRegions } = presenter
  if (!textureRegions) return
  const arrayLayers = textureRegions.growTextureArray ? (maxTextureArrayLayers ?? 1) : 1
  return new TextureAtlas<NativeAtlasSource>({
    maxTextureDimension2D,
    maxTextureArrayLayers: arrayLayers,
    release: id => presenter.releaseTexture(id),
    create: (width, height, layers = 1) => {
      const surface = new NativeAtlasSurface(textureRegions.createTexture(width, height, layers), textureRegions)
      return textureRegions.growTextureArray ? surface : {
        id: surface.id,
        write: (source, cell, layer) => surface.write(source, cell, layer),
        free: cell => surface.free(cell),
        uploadCells: (cells, layer) => surface.uploadCells(cells, layer),
        upload: (cell, layer) => surface.upload(cell, layer),
      }
    },
  })
}
