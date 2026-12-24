import type { GlyphSample } from "./glyph-atlas"
import { quadKindBits, quadLayerMask, type AtlasRegion, type CachedTexture } from "@sunglint/ui/host"
import type { NativeGlyphAddon, NativeGlyphBitmap, NativeGlyphPlan, NativeTextFont } from "./addon"
import type { NativeAtlas } from "./texture-atlas"

export const phases = 4
const undrawnLimit = 1024

type UV = GlyphSample["uv"]

interface AtlasGlyph {
  page: GlyphPage
  uv: UV
  u0: number
  v0: number
  u1: number
  v1: number
  width: number
  height: number
  wScaled: number
  hScaled: number
  left: number
  top: number
  colored: boolean
  kindWord: number
}

export type DrawableGlyph = AtlasGlyph | "empty"
export type GlyphRaster = DrawableGlyph | "oversize"

const fastRasterLimit = 1024

/** Within one font face, scale and revision, only the glyph ID and horizontal pixel phase affect its bitmap. */
export interface GlyphRasters {
  readonly key: string
  readonly fontId: number
  readonly revision: number
  readonly face: number
  readonly scale: number
  readonly entries: Map<number, GlyphRaster>
  /** Dense direct-indexed mirror for `key < fastRasterLimit` (covers common ASCII/Latin glyphs without Map hashing). */
  readonly fast: (GlyphRaster | undefined)[]
}

export function resident(rasters: GlyphRasters, key: number): GlyphRaster | undefined {
  return key < fastRasterLimit ? rasters.fast[key] : rasters.entries.get(key)
}

interface RasterSlot {
  readonly rasters: GlyphRasters
  readonly key: number
}

/**
 * The glyphs that sit in one layer of the shared atlas. Their lifetime is that of the layer: once no line samples the
 * layer, the glyphs return their cells together. Other rasters on other layers (or icons on the same layer) stay put.
 */
class GlyphPage implements CachedTexture {
  references = 0
  readonly cells: (RasterSlot & { region: AtlasRegion })[] = []

  constructor(
    readonly id: number, readonly layer: number, readonly key: string, readonly pageId: number,
    readonly pixels: number,
  ) {}
}

/**
 * One owner for JS and prepared Rust draws. A lookup is either absent, a
 * bounded terminal answer, or a reservation owned by a live atlas page.
 * The page's dirty cells must be flushed before submitting any command.
 * A full atlas is a failed reservation and never becomes a cached answer.
 */
export class GlyphResidency {
  readonly owner = {}
  private readonly fontIds = new WeakMap<NativeTextFont, number>()
  private nextFontId = 0
  private readonly rasters = new Map<string, GlyphRasters>()
  /** A drawable slot belongs to its atlas page. A slot without a bitmap lives in this bounded FIFO. */
  private readonly undrawn: RasterSlot[] = []
  private nextUndrawn = 0
  /** The layers that hold glyphs, by `id:layer`, oldest first. */
  private readonly pages = new Map<string, GlyphPage>()
  private readonly pagesById = new Map<number, GlyphPage>()
  private nextPageId = 1
  // One layer of unused ink in any storage layout. Bound object count as
  // well, since each standalone texture also owns a binding on the device.
  private readonly sparePixels: number
  private last?: GlyphRasters
  // The suffix after a checkpoint is owned exclusively by the current draw.
  // Append one page per new cell, never per hit or per glyph occurrence.
  private readonly reservations: GlyphPage[] = []

  constructor(
    private readonly source: NativeGlyphAddon,
    private readonly atlas: Pick<NativeAtlas, "insert">,
    private readonly limit: number,
  ) {
    this.sparePixels = (limit + 2) ** 2
  }

  page(id: number) { return this.pagesById.get(id) }

  fontIdFor(font: NativeTextFont): number {
    let fontId = this.fontIds.get(font)
    if (fontId === undefined) {
      fontId = this.nextFontId++
      this.fontIds.set(font, fontId)
    }
    return fontId
  }

  rastersFor(fontId: number, face: number, scale: number, revision: number): GlyphRasters {
    const last = this.last
    if (last && last.fontId === fontId && last.face === face && last.scale === scale && last.revision === revision) return last
    const key = `${fontId}/${face}/${scale}/${revision}`
    return this.last = this.rasters.get(key) ?? { key, fontId, face, scale, revision, entries: new Map(), fast: [] }
  }

  /**
   * Cold suffix of a run. Keep answers local until all occurrences have
   * consumed them, even if the bounded no-ink FIFO wraps inside this batch.
   * The first occurrence of a physical key determines its allocation order.
   */
  resolveBatch(
    font: NativeTextFont, rasters: GlyphRasters, keys: readonly number[],
  ): ReadonlyMap<number, DrawableGlyph | undefined> | "full" | "oversize" {
    // An undefined entry is reserved exactly once, in first-occurrence order.
    // The local dictionary is published only after every reservation succeeds.
    const answers = new Map<number, DrawableGlyph | undefined>()
    const missing: number[] = []
    for (const key of keys) {
      if (answers.has(key)) continue
      const hit = resident(rasters, key)
      if (hit === "oversize") return hit
      answers.set(key, hit)
      if (!hit) missing.push(key)
    }
    if (!missing.length) return answers
    const { prepareGlyphs, prepareGlyph, rasterizeGlyphBatch } = this.source
    const plans = prepareGlyphs && rasterizeGlyphBatch
      ? prepareGlyphs(font, rasters.face, Uint32Array.from(missing), rasters.scale, this.limit)
      : undefined
    if (plans && plans.length !== missing.length) throw new Error("Incomplete native glyph plan batch")
    let index = 0
    for (const key of missing) {
      const id = Math.floor(key / phases), phase = (key % phases) / phases
      const plan = plans ? plans[index++] : prepareGlyph && rasterizeGlyphBatch
        ? prepareGlyph(font, rasters.face, id, rasters.scale, phase, this.limit)
        : this.source.rasterizeGlyph(font, rasters.face, id, rasters.scale, phase, this.limit)
      const glyph = this.reserve(rasters, key, plan)
      if (glyph === "full" || glyph === "oversize") return glyph
      answers.set(key, glyph)
    }
    return answers
  }

  private reserve(
    rasters: GlyphRasters, key: number, bitmap: NativeGlyphPlan | NativeGlyphBitmap | null | undefined,
  ): GlyphRaster | "full" {
    if (!bitmap) {
      // Only intrinsic glyph outcomes (no ink / exceeds limit) belong in the undrawn cache.
      if (!rasters.entries.size) this.rasters.set(rasters.key, rasters)
      const result = bitmap === null ? "empty" : "oversize"
      rasters.entries.set(key, result)
      if (key < fastRasterLimit) rasters.fast[key] = result
      const oldest = this.undrawn[this.nextUndrawn]
      if (oldest) this.removeRaster(oldest)
      this.undrawn[this.nextUndrawn] = { rasters, key }
      this.nextUndrawn = (this.nextUndrawn + 1) % undrawnLimit
      return result
    }
    const source = "pixels" in bitmap ? bitmap.pixels as Uint8Array : { plan: bitmap, rasterize: this.source.rasterizeGlyphBatch! }
    const region = this.atlas.insert(source, bitmap.width, bitmap.height)
    if (!region) return "full"
    if (!rasters.entries.size) this.rasters.set(rasters.key, rasters)
    const layer = region.layer ?? 0
    const pageKey = `${region.id}:${layer}`
    let page = this.pages.get(pageKey)
    if (!page) {
      const pageId = this.nextPageId++
      page = new GlyphPage(region.id, layer, pageKey, pageId, region.allocationPixels ?? this.sparePixels)
      this.pages.set(pageKey, page)
      this.pagesById.set(pageId, page)
    }
    page.cells.push({ rasters, key, region })
    this.reservations.push(page)
    const { width, height, left, top, colored } = bitmap
    const uv = region.uv
    const kindWord = (colored ? 6 : 5) | ((layer & quadLayerMask) << quadKindBits)
    const glyph: AtlasGlyph = {
      page, uv, u0: uv[0], v0: uv[1], u1: uv[2], v1: uv[3],
      width, height, wScaled: width / rasters.scale, hScaled: height / rasters.scale,
      left, top, colored, kindWord,
    }
    rasters.entries.set(key, glyph)
    if (key < fastRasterLimit) rasters.fast[key] = glyph
    return glyph
  }

  get checkpoint(): number { return this.reservations.length }

  commit(): void {
    if (this.reservations.length) this.reservations.length = 0
  }

  rollback(checkpoint = 0, registered = false): void {
    const invalidated = registered ? new Set<number>() : undefined
    while (this.reservations.length > checkpoint) {
      const page = this.reservations.pop()!
      const cell = page.cells.pop()!
      this.removeRaster(cell)
      cell.region.release()
      // A failed native retry may have mirrored cells on a previously live
      // page. Invalidate its lookup, preserving all committed page references.
      invalidated?.add(page.pageId)
      if (!page.cells.length) {
        this.pages.delete(page.key)
        this.pagesById.delete(page.pageId)
      }
    }
    if (invalidated) for (const id of invalidated) this.source.unregisterAtlasPage?.(id, this.owner)
  }

  private removeRaster({ rasters, key }: RasterSlot): void {
    rasters.entries.delete(key)
    if (key < fastRasterLimit) rasters.fast[key] = undefined
    if (!rasters.entries.size) this.rasters.delete(rasters.key)
  }

  prune(releaseSpare: boolean): Set<CachedTexture> | undefined {
    let budget = releaseSpare ? 0 : this.sparePixels
    let slots = 256
    let released: Set<CachedTexture> | undefined
    const pages = [...this.pages.values()]
    for (let i = pages.length - 1; i >= 0; i--) {
      const page = pages[i]
      if (page.references > 0) continue
      if (slots > 0 && page.pixels <= budget) {
        budget -= page.pixels
        slots--
        continue
      }
      this.pages.delete(page.key)
      released ??= new Set()
      released.add(page)
      this.release(page)
    }
    return released
  }

  dispose(): void {
    for (const page of this.pages.values()) this.release(page)
    this.pages.clear()
    this.pagesById.clear()
    this.rasters.clear()
    this.last = undefined
    this.reservations.length = 0
    this.undrawn.length = 0
    this.nextUndrawn = 0
  }

  /** Return the glyph cells. The texture goes away once no other raster uses it. */
  private release(page: GlyphPage): void {
    this.pagesById.delete(page.pageId)
    this.source.unregisterAtlasPage?.(page.pageId, this.owner)
    for (const cell of page.cells) {
      this.removeRaster(cell)
      cell.region.release()
    }
    page.cells.length = 0
  }
}
