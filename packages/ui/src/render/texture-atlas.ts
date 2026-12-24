import type { Bounds } from "../runtime/views"
import { unionBox } from "./box"

/** One raster inside a shared texture (or texture array). */
export interface AtlasRegion {
  /** The texture of the page or array that holds the raster. */
  readonly id: number
  /** Array layer inside a shared texture array (0 for single-layer surfaces). */
  readonly layer?: number
  /** Physical texels retained by this storage allocation, shared by all regions on a layer. */
  readonly allocationPixels?: number
  /** Normalized origin and extent of the raster in that layer. */
  readonly uv: readonly [number, number, number, number]
  release(): void
}

interface AtlasSurface<Source> {
  readonly id: number
  /** Store a raster with a one-pixel gutter in `layer`. Return false when no pixel upload is needed. */
  write(source: Source, cell: Bounds, layer: number): boolean
  /** Send a region of staged pixels in `layer` to the GPU. */
  upload(bounds: Bounds, layer: number, cells: readonly Bounds[]): void
  /** A sparse backend can own the complete set of dirty cells for this layer.
   * It must cover exactly those cells. A failed flush retains the set for retry. */
  uploadCells?(cells: ReadonlySet<Bounds>, layer: number): void
  /** Called with the padded cell of a released raster, for surfaces that track their cells themselves. */
  free?(cell: Bounds, layer: number): void
  /** Grow the backing texture array to `layers` slices via GPU-to-GPU copy while keeping `id` unchanged. */
  grow?(layers: number): void
}

interface AtlasTarget<Source> {
  readonly maxTextureDimension2D: number
  /** Maximum layers per texture array. Omit for single-layer page mode. */
  readonly maxTextureArrayLayers?: number
  create(width: number, height: number, layers?: number): AtlasSurface<Source>
  release(id: number): void
}

const gutter = 1
const pageSize = 2048
const maxAtlasLayers = 16
// Small gaps are cheaper to include than making another upload call.
const mergeSlackPixels = 16 * 1024

/**
 * Packs small and medium rasters (glyphs, icons, thumbnails) into a shared `texture_2d_array`
 * (or per-page textures when arrays are unavailable) so quads sampling any layer share one draw call.
 * A region keeps its UVs and layer until released.
 */
export class TextureAtlas<Source> {
  private readonly width: number
  private readonly height: number
  private readonly maxLayers: number
  private readonly pages: AtlasPage<Source>[] = []
  private arraySurface?: AtlasSurface<Source>
  private arrayLayers: AtlasPage<Source>[] = []
  private arrayUsed = 0

  constructor(private readonly target: AtlasTarget<Source>) {
    this.width = Math.min(pageSize, target.maxTextureDimension2D)
    this.height = Math.min(pageSize, target.maxTextureDimension2D)
    const cap = target.maxTextureArrayLayers ?? 1
    this.maxLayers = Math.max(1, Math.min(maxAtlasLayers, Math.floor(cap)))
  }

  insert(source: Source, width: number, height: number, bucket = "default"): AtlasRegion | undefined {
    if (!(width > 0 && height > 0 && Number.isFinite(width) && Number.isFinite(height))) return
    const paddedWidth = width + 2 * gutter
    const paddedHeight = height + 2 * gutter
    if (paddedWidth > this.width || paddedHeight > this.height) return
    if (this.maxLayers > 1) return this.insertArray(source, width, height, paddedWidth, paddedHeight, bucket)
    for (const page of this.pages) {
      if (page.bucket !== undefined && page.bucket !== bucket) continue
      const cell = page.allocate(paddedWidth, paddedHeight)
      if (cell) {
        page.bucket = bucket
        return this.writePage(page, cell, source, width, height)
      }
    }
    const page = new AtlasPage(this.target.create(this.width, this.height, 1), 0, this.width, this.height)
    page.bucket = bucket
    this.pages.push(page)
    return this.writePage(page, page.allocate(paddedWidth, paddedHeight)!, source, width, height)
  }

  flush(): void {
    for (const page of this.pages) page.flush()
    for (const layer of this.arrayLayers) layer.flush()
  }

  private insertArray(
    source: Source, width: number, height: number, paddedWidth: number, paddedHeight: number, bucket: string,
  ): AtlasRegion | undefined {
    // 1. Reuse an existing layer dedicated to the same bucket.
    for (const page of this.arrayLayers) {
      if (page.bucket !== bucket) continue
      const cell = page.allocate(paddedWidth, paddedHeight)
      if (cell) return this.writeArray(page, cell, source, width, height)
    }
    // 2. Claim an already-allocated empty layer.
    for (const page of this.arrayLayers) {
      if (page.bucket !== undefined) continue
      const cell = page.allocate(paddedWidth, paddedHeight)
      if (cell) {
        page.bucket = bucket
        return this.writeArray(page, cell, source, width, height)
      }
    }
    // 3. Allocate or grow the backing texture array via GPU-to-GPU blit.
    if (!this.arraySurface) {
      const surface = this.target.create(this.width, this.height, 1)
      this.arraySurface = surface
      const first = new AtlasPage(surface, 0, this.width, this.height)
      first.bucket = bucket
      this.arrayLayers.push(first)
      return this.writeArray(first, first.allocate(paddedWidth, paddedHeight)!, source, width, height)
    }
    const current = this.arrayLayers.length
    if (current >= this.maxLayers || !this.arraySurface.grow) return
    const nextCount = Math.min(this.maxLayers, current < 4 ? current * 2 : current + 2)
    this.arraySurface.grow(nextCount)
    for (let layer = current; layer < nextCount; layer++) {
      this.arrayLayers.push(new AtlasPage(this.arraySurface, layer, this.width, this.height))
    }
    const target = this.arrayLayers[current]!
    target.bucket = bucket
    return this.writeArray(target, target.allocate(paddedWidth, paddedHeight)!, source, width, height)
  }

  private commitRegion(
    page: AtlasPage<Source>, cell: Bounds, source: Source, width: number, height: number, layer: number,
    onRelease: () => void,
  ): AtlasRegion {
    const x = cell.x + gutter
    const y = cell.y + gutter
    const { id } = page.surface
    let released = false
    const release = () => {
      if (released) return
      released = true
      page.release(cell)
      onRelease()
    }
    try {
      page.write(cell, source)
    } catch (error) {
      release()
      throw error
    }
    return { id, layer, allocationPixels: this.width * this.height, uv: [x / this.width, y / this.height, width / this.width, height / this.height], release }
  }

  private writePage(page: AtlasPage<Source>, cell: Bounds, source: Source, width: number, height: number): AtlasRegion {
    return this.commitRegion(page, cell, source, width, height, 0, () => {
      if (page.used === 0) {
        page.bucket = undefined
        const index = this.pages.indexOf(page)
        if (index >= 0) this.pages.splice(index, 1)
        this.target.release(page.surface.id)
      }
    })
  }

  private writeArray(page: AtlasPage<Source>, cell: Bounds, source: Source, width: number, height: number): AtlasRegion {
    this.arrayUsed++
    return this.commitRegion(page, cell, source, width, height, page.layer, () => {
      if (page.used === 0) page.bucket = undefined
      if (--this.arrayUsed === 0 && this.arraySurface) {
        this.arraySurface = undefined
        this.arrayLayers.length = 0
        this.target.release(page.surface.id)
      }
    })
  }
}

class AtlasPage<Source> {
  used = 0
  bucket?: string
  private readonly free: Bounds[]
  private readonly dirty = new Set<Bounds>()

  constructor(readonly surface: AtlasSurface<Source>, readonly layer: number, width: number, height: number) {
    this.free = [{ x: 0, y: 0, width, height }]
  }

  allocate(width: number, height: number): Bounds | undefined {
    let best = -1
    let area = Infinity
    for (let i = 0; i < this.free.length; i++) {
      const slot = this.free[i]
      const slotArea = slot.width * slot.height
      if (slot.width >= width && slot.height >= height && slotArea < area) {
        best = i
        area = slotArea
      }
    }
    if (best < 0) return
    const [{ x, y, width: availableWidth, height: availableHeight }] = this.free.splice(best, 1)
    // Exact row uploads benefit from matching heights. A rectangular scratch
    // upload benefits from keeping the long side of each shelf intact.
    const horizontal = !this.surface.uploadCells && availableWidth > availableHeight
    if (availableWidth > width) this.free.push({
      x: x + width, y, width: availableWidth - width, height: horizontal ? availableHeight : height,
    })
    if (availableHeight > height) this.free.push({
      x, y: y + height, width: horizontal ? width : availableWidth, height: availableHeight - height,
    })
    this.used++
    return { x, y, width, height }
  }

  release(cell: Bounds): void {
    this.used--
    this.dirty.delete(cell)
    this.surface.free?.(cell, this.layer)
    for (let i = 0; i < this.free.length;) {
      const joined = join(cell, this.free[i])
      if (joined) {
        cell = joined
        this.free.splice(i, 1)
        i = 0
      } else i++
    }
    this.free.push(cell)
  }

  write(cell: Bounds, source: Source): void {
    if (this.surface.write(source, cell, this.layer)) this.dirty.add(cell)
  }

  flush(): void {
    if (this.dirty.size === 0) return
    if (this.surface.uploadCells) {
      this.surface.uploadCells(this.dirty, this.layer)
      this.dirty.clear()
      return
    }
    const cells = [...this.dirty].sort((a, b) => a.y - b.y || a.x - b.x)
    this.upload(cells, 0, cells.length)
    this.dirty.clear()
  }

  /** Dirty cells and free slots form a disjoint partition of writable pixels.
   * A gap is safe iff its entire area belongs to free slots. In particular, a
   * cached icon between two new glyphs cannot be erased by a scratch upload. */
  private upload(cells: Bounds[], start: number, end: number): void {
    let region = cells[start]
    let area = region.width * region.height
    for (let i = start + 1; i < end; i++) {
      const cell = cells[i]
      region = unionBox(region, cell)!
      area += cell.width * cell.height
    }
    const gap = region.width * region.height - area
    if (gap === 0 || (gap <= area || gap <= mergeSlackPixels) && this.freeArea(region) === gap) {
      this.surface.upload(region, this.layer, start === 0 && end === cells.length ? cells : cells.slice(start, end))
      return
    }
    const mid = (start + end) >>> 1
    this.upload(cells, start, mid)
    this.upload(cells, mid, end)
  }

  private freeArea(r: Bounds): number {
    let area = 0
    for (const f of this.free) {
      const w = Math.min(r.x + r.width, f.x + f.width) - Math.max(r.x, f.x)
      if (w <= 0) continue
      const h = Math.min(r.y + r.height, f.y + f.height) - Math.max(r.y, f.y)
      if (h > 0) area += w * h
    }
    return area
  }
}

function join(a: Bounds, b: Bounds): Bounds | undefined {
  if (a.y === b.y && a.height === b.height && (a.x + a.width === b.x || b.x + b.width === a.x)) {
    return { x: Math.min(a.x, b.x), y: a.y, width: a.width + b.width, height: a.height }
  }
  if (a.x === b.x && a.width === b.width && (a.y + a.height === b.y || b.y + b.height === a.y)) {
    return { x: a.x, y: Math.min(a.y, b.y), width: a.width, height: a.height + b.height }
  }
}
