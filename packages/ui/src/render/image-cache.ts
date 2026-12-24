import { CacheExpiry, wallClock, type CacheClock } from "../runtime/cache-expiry"
import type { ImageFit, ImageOptions, ImageSource } from "../runtime/image-view"
import { signal, untracked, type Signal } from "../runtime/reactive"
import type { Bounds, Size } from "../runtime/views"
import type { CachedTexture, ImagePlacement, ImageSample, PaintImage } from "./resources"
import type { AtlasRegion } from "./texture-atlas"

export interface DecodedImage extends Size {
  /** Optional deadline for retaining an unused remote image in its scene. */
  readonly reuseUntil?: number
  /** Optional CPU backing memory in bytes for decoded budget accounting. Defaults to `width * height * 4`. */
  readonly decodedBytes?: number
  /** Rasterize the image at this size into a texture of its own, or into a region of a shared atlas. */
  upload(width: number, height: number): number | AtlasRegion | "error"
  /** Release decoder-owned backing storage when no more uploads need it. */
  dispose?(): void
}

type ImageState = DecodedImage | "loading" | "error"
export type ImageLoader = (finish: (image: DecodedImage | "error") => void, maxPixelSize: number) => (() => void) | void

interface ImageAsset extends PaintImage {
  readonly source: ImageSource
  readonly key: string
  readonly limit: number
  readonly remote: boolean
  readonly load: ImageLoader
  readonly resolved: Signal<number>
  readonly textures: Map<string, ImageVariant>
  size?: Size
  state?: ImageState
  decodedUsed?: boolean
  reuseUntil?: number
  evicted?: boolean
  cancel?: () => void
}

interface ImageVariant extends CachedTexture {
  owner: ImageAsset
  key: string
  bytes: number
  /** Where the raster sits in its texture, when it shares an atlas. */
  region?: AtlasRegion
}

const idleSourceLimit = 64
const remoteImageLimit = 4096
const remoteIdleMs = 60_000
const maxRemoteLoads = 64
const textureBudget = 64 * 1024 * 1024
const remoteTextureLimit = 256 * 1024 * 1024
const decodedBudget = 64 * 1024 * 1024
const fullImage = [0, 0, 1, 1] as const

export function fitImage(box: Bounds, image: Size, fit: ImageFit): ImagePlacement {
  if (fit === "fill") return { box }
  const sx = box.width / image.width
  const sy = box.height / image.height
  if (fit === "contain") {
    const scale = Math.min(sx, sy)
    const width = image.width * scale
    const height = image.height * scale
    return { box: { x: box.x + (box.width - width) / 2, y: box.y + (box.height - height) / 2, width, height } }
  }
  const scale = Math.max(sx, sy)
  const width = sx / scale
  const height = sy / scale
  return { box, uv: [(1 - width) / 2, (1 - height) / 2, width, height] }
}

function imageInUse(asset: ImageAsset): boolean {
  if (asset.references !== 0) return true
  for (const texture of asset.textures.values()) if (texture.references > 0) return true
  return false
}

export class ImageCache {
  private readonly assets = new Map<ImageSource, Map<string, ImageAsset>>()
  /** Only entries with no resident texture take up the source count budget. */
  private readonly idleSources = new Set<ImageAsset>()
  private readonly remoteSources = new Set<ImageAsset>()
  /** Unreferenced remote rasters ordered by when they became idle. */
  private readonly idleRemote = new Map<ImageAsset, number>()
  private readonly pendingRemoteLoads = new Set<ImageAsset>()
  private readonly deferredDecoded = new Map<ImageAsset, number>()
  private readonly waitingTextures = new Map<ImageAsset, number>()
  private readonly expiry: CacheExpiry
  private readonly textures = new Set<ImageVariant>()
  private readonly decoded = new Map<ImageAsset, number>()
  private activeRemoteLoads = 0
  private textureBytes = 0
  private decodedBytes = 0
  private disposed = false

  constructor(
    private readonly limit: number,
    private readonly release: (id: number) => void,
    private readonly clock: CacheClock = wallClock,
  ) {
    this.expiry = new CacheExpiry(clock, () => this.prune())
  }

  get(source: ImageSource, vector: boolean, load: ImageLoader, options?: ImageOptions & { remote?: boolean }): PaintImage {
    if (this.disposed) throw new Error("The image cache has been disposed.")
    const { maxPixelSize, cacheVersion, remote = false } = options ?? {}
    const maxLimit = remote ? Math.min(this.limit, remoteImageLimit) : this.limit
    const limit = maxPixelSize !== undefined && Number.isFinite(maxPixelSize)
      ? Math.max(1, Math.min(maxLimit, Math.floor(maxPixelSize))) : maxLimit
    const key = !remote && limit === this.limit && cacheVersion === undefined ? "" : JSON.stringify([limit, cacheVersion, remote])
    let versions = this.assets.get(source)
    const existing = versions?.get(key)
    if (existing) {
      const deadline = this.idleRemote.get(existing)
      if (deadline !== undefined && deadline <= this.clock.now() && !imageInUse(existing)) {
        this.evict(existing)
        versions = this.assets.get(source)
      } else {
        this.idleRemote.delete(existing)
        if (this.idleSources.delete(existing)) this.idleSources.add(existing)
        return existing
      }
    }
    if (!versions) this.assets.set(source, versions = new Map())
    const asset: ImageAsset = {
      source, key, limit, remote, load, vector, resolved: signal(0), textures: new Map(), references: 0,
      acquire: (box, fit, scale) => this.acquire(asset, box, fit, scale),
    }
    versions.set(key, asset)
    this.idleSources.add(asset)
    if (remote) this.remoteSources.add(asset)
    this.scheduleLoad(asset)
    return asset
  }

  private scheduleLoad(asset: ImageAsset): void {
    if (!asset.remote) {
      this.load(asset)
      return
    }
    asset.state = "loading"
    if (this.activeRemoteLoads < maxRemoteLoads) this.load(asset)
    else this.pendingRemoteLoads.add(asset)
  }

  private pumpRemoteLoads(): void {
    if (this.disposed) return
    while (this.activeRemoteLoads < maxRemoteLoads) {
      const next = this.pendingRemoteLoads.values().next().value
      if (!next) break
      this.pendingRemoteLoads.delete(next)
      if (!next.evicted) this.load(next)
    }
  }

  private retryDeferredDecoded(): void {
    if (this.disposed || this.deferredDecoded.size === 0) return
    for (const [waiting, needed] of [...this.deferredDecoded]) {
      if (waiting.evicted) {
        this.deferredDecoded.delete(waiting)
        continue
      }
      if (this.decodedBytes + needed > decodedBudget) continue
      this.deferredDecoded.delete(waiting)
      this.scheduleLoad(waiting)
    }
  }

  private wakeWaitingTextures(): void {
    if (this.disposed || this.waitingTextures.size === 0) return
    for (const [waiting, needed] of [...this.waitingTextures]) {
      if (waiting.evicted) {
        this.waitingTextures.delete(waiting)
        continue
      }
      if (this.textureBytes + needed > remoteTextureLimit) continue
      this.waitingTextures.delete(waiting)
      waiting.resolved.set(untracked(waiting.resolved.get) + 1)
    }
  }

  private load(asset: ImageAsset): void {
    asset.state = "loading"
    let pending = true
    let active = asset.remote
    if (active) this.activeRemoteLoads++
    const releaseSlot = () => {
      if (!active) return
      active = false
      this.activeRemoteLoads--
    }
    const finish = (image: DecodedImage | "error") => {
      if (!pending) {
        if (image !== "error") image.dispose?.()
        return
      }
      pending = false
      const asynchronous = asset.cancel !== undefined
      asset.cancel = undefined
      releaseSlot()
      const bytes = image === "error" ? 0 : (image.decodedBytes ?? image.width * image.height * 4)
      if (image === "error" || !(image.width > 0 && image.height > 0) || !Number.isFinite(bytes) || bytes < 0 ||
          (asset.remote && bytes > decodedBudget)) {
        if (image !== "error") image.dispose?.()
        asset.reuseUntil = undefined
        asset.state = "error"
      } else if (asset.remote) {
        this.pruneDecoded(decodedBudget - bytes)
        if (this.decodedBytes + bytes > decodedBudget) {
          image.dispose?.()
          if (!asynchronous || asset.references > 0) {
            asset.state = "loading"
            this.deferredDecoded.set(asset, bytes)
          } else {
            asset.reuseUntil = undefined
            asset.state = undefined
            this.prune()
          }
          this.pumpRemoteLoads()
          return
        }
        const { width, height } = image
        asset.reuseUntil = image.reuseUntil
        asset.size = { width, height }
        asset.state = image
        asset.decodedUsed = false
        this.decoded.set(asset, bytes)
        this.decodedBytes += bytes
      } else {
        const { width, height } = image
        asset.reuseUntil = image.reuseUntil
        asset.size = { width, height }
        asset.state = image
        asset.decodedUsed = false
        this.decoded.set(asset, bytes)
        this.decodedBytes += bytes
      }
      asset.resolved.set(untracked(asset.resolved.get) + 1)
      // A load can finish after its last view was removed, with no frame left to prune the cache.
      if (asynchronous && asset.references === 0) {
        if (asset.remote) this.prune()
        else this.pruneDecoded()
      }
      this.pumpRemoteLoads()
    }
    try {
      const cancel = asset.load(finish, asset.limit)
      if (pending) asset.cancel = () => {
        pending = false
        asset.cancel = undefined
        releaseSlot()
        try { cancel?.() } finally { this.pumpRemoteLoads() }
      }
    } catch {
      finish("error")
    }
  }

  prune(): void {
    if (this.disposed) return
    const now = this.clock.now()
    // Evict expired or empty idle remote entries before LRU texture pruning so they free GPU budget first.
    for (const asset of this.remoteSources) {
      if (imageInUse(asset)) {
        this.idleRemote.delete(asset)
        continue
      }
      const reuseUntil = asset.reuseUntil ?? 0
      const idleUntil = this.idleRemote.get(asset)
      if (reuseUntil <= now || (idleUntil !== undefined && idleUntil <= now) ||
          (asset.textures.size === 0 && !this.decoded.has(asset))) {
        this.evict(asset)
      }
    }
    this.pruneTextures(textureBudget)
    // Re-check idle remote entries so any whose last texture was just evicted don't linger as empty shells.
    for (const asset of this.remoteSources) {
      if (imageInUse(asset)) continue
      if (asset.textures.size === 0 && !this.decoded.has(asset)) {
        this.evict(asset)
      } else if (!this.idleRemote.has(asset)) {
        this.idleRemote.set(asset, Math.min(asset.reuseUntil ?? 0, now + remoteIdleMs))
      }
    }
    while (this.idleRemote.size > idleSourceLimit) this.evict(this.idleRemote.keys().next().value!)
    if (this.idleSources.size > idleSourceLimit) {
      for (const asset of this.idleSources) {
        if (this.idleSources.size <= idleSourceLimit) break
        if (asset.references === 0) this.evict(asset)
      }
    }
    this.pruneDecoded()
    this.retryDeferredDecoded()
    this.wakeWaitingTextures()
    let deadline = Infinity
    for (const idleUntil of this.idleRemote.values()) deadline = Math.min(deadline, idleUntil)
    this.expiry.update(deadline)
  }

  private pruneTextures(limit: number): void {
    if (this.textureBytes <= limit) return
    for (const texture of this.textures) {
      if (this.textureBytes <= limit) break
      if (texture.references === 0) this.releaseTexture(texture)
    }
  }

  private pruneDecoded(limit = decodedBudget): void {
    if (this.decodedBytes <= limit) return
    for (const asset of this.decoded.keys()) {
      if (this.decodedBytes <= limit) break
      // Let a mounted view use the result of its latest decode before reclaiming those pixels.
      if (asset.references === 0 || asset.decodedUsed) this.releaseDecoded(asset)
    }
  }

  /** Drop GPU variants while retaining sources, decoded images, and pending loads. */
  clearTextures(): void {
    for (const texture of this.textures) this.releaseTexture(texture)
    this.wakeWaitingTextures()
  }

  dispose(): void {
    this.disposed = true
    this.expiry.clear()
    this.pendingRemoteLoads.clear()
    this.deferredDecoded.clear()
    this.waitingTextures.clear()
    this.clearTextures()
    for (const asset of this.idleSources) this.evict(asset)
  }

  private acquire(asset: ImageAsset, box: Bounds, fit: ImageFit, scale: number): ImageSample {
    if (asset.evicted) return "error"
    const previousSize = asset.size
    const placement = previousSize && fitImage(box, previousSize, fit)
    const sizedVector = previousSize && placement && asset.vector && this.raster(asset, previousSize, placement, scale)
    if (placement) {
      const cached = asset.textures.get(sizedVector ? sizedVector.key : "bitmap")
      if (cached) return this.sample(cached, placement)
    }

    const waitingBytes = this.waitingTextures.get(asset)
    if (waitingBytes !== undefined) {
      if (this.textureBytes + waitingBytes > remoteTextureLimit) {
        asset.resolved.get()
        return "loading"
      }
      this.waitingTextures.delete(asset)
    }

    if (asset.state === undefined) this.scheduleLoad(asset)
    const image = asset.state ?? "error"
    if (image === "loading") asset.resolved.get()
    if (typeof image === "string") return image
    const sameSize = previousSize === asset.size
    const fitted = sameSize && placement ? placement : fitImage(box, image, fit)
    const { key, width, height } = sameSize && sizedVector ? sizedVector : this.raster(asset, image, fitted, scale)
    asset.decodedUsed = true
    const decodedBytes = this.decoded.get(asset)!
    this.decoded.delete(asset)
    this.decoded.set(asset, decodedBytes)

    const bytes = width * height * 4
    if (asset.remote) {
      if (bytes > textureBudget) return "error"
      this.pruneTextures(Math.max(0, textureBudget - bytes))
      if (this.textureBytes + bytes > remoteTextureLimit) {
        this.releaseDecoded(asset)
        this.retryDeferredDecoded()
        this.waitingTextures.set(asset, bytes)
        asset.resolved.get()
        return "loading"
      }
    }
    const uploaded = image.upload(width, height)
    if (uploaded === "error") return uploaded
    const region = typeof uploaded === "number" ? undefined : uploaded
    const id = typeof uploaded === "number" ? uploaded : uploaded.id
    const texture: ImageVariant = { id, layer: region?.layer, region, owner: asset, key, bytes, references: 0 }
    asset.textures.set(key, texture)
    this.idleSources.delete(asset)
    this.textureBytes += texture.bytes
    if (asset.remote && !asset.vector) {
      this.releaseDecoded(asset)
      this.retryDeferredDecoded()
    }
    return this.sample(texture, fitted)
  }

  private raster(asset: ImageAsset, image: Size, placement: ImagePlacement, scale: number) {
    const { limit } = asset
    const requestedScale = asset.vector ? Math.max(
      placement.box.width / image.width / (placement.uv?.[2] ?? 1),
      placement.box.height / image.height / (placement.uv?.[3] ?? 1),
    ) * scale : 1
    const areaScale = Math.sqrt(textureBudget / 4 / image.width / image.height)
    const limitScale = Math.min(requestedScale, limit / image.width, limit / image.height)
    const rasterScale = Math.min(limitScale, areaScale)
    const round = areaScale < limitScale ? Math.floor : Math.ceil
    const width = Math.max(1, Math.min(limit, round(image.width * rasterScale)))
    const height = Math.max(1, Math.min(limit, round(image.height * rasterScale)))
    return { key: asset.vector ? `${width}x${height}` : "bitmap", width, height }
  }

  private sample(texture: ImageVariant, placement: ImagePlacement): ImageSample {
    this.textures.delete(texture)
    this.textures.add(texture)
    texture.references++
    const { region } = texture
    if (!region) return { ...placement, texture }
    // Sample the fitted part of the image inside its atlas region.
    const [u, v, du, dv] = region.uv
    const [x, y, w, h] = placement.uv ?? fullImage
    return { box: placement.box, uv: [u + x * du, v + y * dv, w * du, h * dv], texture }
  }

  private releaseTexture(texture: ImageVariant): void {
    this.textures.delete(texture)
    const { owner } = texture
    owner.textures.delete(texture.key)
    if (owner.textures.size === 0) this.idleSources.add(owner)
    this.textureBytes -= texture.bytes
    if (texture.region) texture.region.release()
    else this.release(texture.id)
  }

  private releaseDecoded(asset: ImageAsset): void {
    const bytes = this.decoded.get(asset)
    if (bytes === undefined) return
    this.decoded.delete(asset)
    this.decodedBytes -= bytes
    const image = asset.state
    asset.state = undefined
    if (image && typeof image !== "string") image.dispose?.()
  }

  private evict(asset: ImageAsset): void {
    for (const texture of asset.textures.values()) this.releaseTexture(texture)
    const versions = this.assets.get(asset.source)!
    versions.delete(asset.key)
    if (versions.size === 0) this.assets.delete(asset.source)
    this.idleSources.delete(asset)
    this.remoteSources.delete(asset)
    this.idleRemote.delete(asset)
    this.pendingRemoteLoads.delete(asset)
    this.deferredDecoded.delete(asset)
    this.waitingTextures.delete(asset)
    asset.evicted = true
    this.releaseDecoded(asset)
    asset.cancel?.()
  }
}
