import type { ImageOptions, ImageSource } from "@sunglint/ui"
import {
  createVectorImages, ImageCache, UrlResources, type AtlasRegion, type DecodedImage, type ImageTextures, type PaintImage, type VectorDrawing,
} from "@sunglint/ui/host"
import type { CanvasAtlas } from "./atlas"
import type { TexturePresenter } from "./texture-presenter"
import { paintVector } from "./vector"

const svgNamespace = "http://www.w3.org/2000/svg"
/** Rasters up to this many pixels on each side join the shared texture array atlas. */
const atlasImageLimit = 512
/** Small rasters share the default glyph/icon layer; larger atlas rasters use dedicated image layers. */
const smallImageLimit = 128
const cacheClock = {
  now: Date.now,
  schedule(delayMs: number, callback: () => void) {
    const timer = setTimeout(callback, delayMs)
    return () => clearTimeout(timer)
  },
}

function svgBlob(markup: string): Blob {
  const document = new DOMParser().parseFromString(markup, "image/svg+xml")
  const root = document.documentElement
  if (root.localName !== "svg" || (root.namespaceURI && root.namespaceURI !== svgNamespace) ||
      document.querySelector("parsererror")) throw new Error("Invalid SVG markup.")
  if (!root.namespaceURI) root.setAttribute("xmlns", svgNamespace)
  return new Blob([new XMLSerializer().serializeToString(root)], { type: "image/svg+xml" })
}

function imageURL(source: string): string {
  if (!source.trim()) return source
  try {
    return (globalThis.document?.baseURI ? new URL(source, document.baseURI) : new URL(source)).href
  } catch {
    return source
  }
}

export class ImageRasterizer implements ImageTextures {
  private readonly cache: ImageCache
  private readonly resources: UrlResources
  private readonly ownsResources: boolean
  private readonly vectors: ReturnType<typeof createVectorImages>

  constructor(private readonly presenter: TexturePresenter, private readonly atlas: CanvasAtlas, sharedResources?: UrlResources) {
    this.ownsResources = !sharedResources
    this.resources = sharedResources ?? new UrlResources((href, reload, timeoutMs) => {
      const controller = new AbortController()
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(timeoutMs)])
      return {
        response: fetch(href, { signal, cache: reload ? "reload" : "default" }),
        cancel: () => controller.abort(),
      }
    }, undefined, cacheClock)
    this.cache = new ImageCache(presenter.maxTextureDimension2D, id => presenter.releaseTexture(id), cacheClock)
    this.vectors = createVectorImages(this.cache, (width, height, drawing) =>
      this.rasterize(width, height, context => paintVector(context, drawing)))
  }

  image(source: ImageSource, options?: ImageOptions): PaintImage {
    const href = typeof source !== "string" && "href" in source && typeof source.href === "string" ? source.href : source
    const input = typeof href === "string" ? imageURL(href) : href
    const key = typeof input === "string" ? "url:" + input : input
    if (typeof input === "string" && /^https?:\/\//i.test(input)) {
      return this.cache.get(key, false, (finish, limit) => this.loadRemote(input, limit, finish, options),
        { ...options, remote: true })
    }
    return this.cache.get(key, false, finish => {
      if (typeof input !== "string" && "width" in input && typeof input.width === "number" &&
          "height" in input && typeof input.height === "number") {
        finish(this.decoded(input as ImageBitmap, input.width, input.height))
      } else {
        return this.decode(input as string | Blob, finish)
      }
    }, options)
  }

  svg(markup: string): PaintImage {
    return this.vectors.svg(markup, finish => this.decode(svgBlob(markup), finish))
  }

  vector(drawing: VectorDrawing): PaintImage {
    return this.vectors.vector(drawing)
  }

  flush(): void {
    this.atlas.flush()
  }

  prune(): void {
    this.cache.prune()
  }

  clearTextures(): void {
    this.cache.clearTextures()
  }

  dispose(): void {
    try { this.cache.dispose() } finally {
      if (this.ownsResources) this.resources.dispose()
    }
  }

  private decoded(image: HTMLImageElement | ImageBitmap, width: number, height: number): DecodedImage {
    return {
      width, height,
      upload: (targetWidth, targetHeight) => this.rasterize(targetWidth, targetHeight, context =>
        context.drawImage(image, 0, 0, targetWidth, targetHeight)),
    }
  }

  private rasterize(
    width: number, height: number, draw: (context: OffscreenCanvasRenderingContext2D) => void,
  ): number | AtlasRegion | "error" {
    const surface = new OffscreenCanvas(width, height)
    const context = surface.getContext("2d")
    if (!context) throw new Error("Canvas 2D unavailable for image rasterization.")
    try {
      draw(context)
    } catch {
      return "error"
    }
    return this.upload(surface)
  }

  private upload(surface: OffscreenCanvas): number | AtlasRegion | "error" {
    const { width, height } = surface
    const bucket = width <= smallImageLimit && height <= smallImageLimit ? "default" : "image"
    const shared = width <= atlasImageLimit && height <= atlasImageLimit ? this.atlas.insert(surface, width, height, bucket) : undefined
    return shared ?? this.presenter.uploadTexture(surface)
  }

  private snapshotRemoteImage(image: HTMLImageElement, limit: number): DecodedImage | "error" {
    const { naturalWidth, naturalHeight } = image
    if (!(naturalWidth > 0 && naturalHeight > 0)) return "error"
    const scale = Math.min(1, limit / Math.max(naturalWidth, naturalHeight))
    const width = Math.max(1, Math.round(naturalWidth * scale))
    const height = Math.max(1, Math.round(naturalHeight * scale))
    const surface = new OffscreenCanvas(width, height)
    const context = surface.getContext("2d")
    if (!context) return "error"
    context.drawImage(image, 0, 0, width, height)
    return {
      width, height,
      upload: (w, h) => w === width && h === height
        ? this.upload(surface)
        : this.rasterize(w, h, draw => draw.drawImage(surface, 0, 0, w, h)),
      dispose() { surface.width = surface.height = 0 },
    }
  }

  private decode(
    source: string | Blob,
    finish: (image: DecodedImage | "error") => void,
    remote?: { limit: number; fragment: string },
  ): () => void {
    const image = new globalThis.Image()
    const external = typeof source === "string"
    const url = external ? source : URL.createObjectURL(source)
    if (external) image.crossOrigin = "anonymous"
    let cancelled = false
    let revoke = external ? undefined : () => URL.revokeObjectURL(url)
    const release = () => {
      revoke?.()
      revoke = undefined
    }
    try {
      image.src = url + (remote?.fragment ?? "")
      void image.decode().then(() => {
        release()
        if (cancelled) {
          image.removeAttribute("src")
          return
        }
        if (remote) {
          let result: DecodedImage | "error" = "error"
          try { result = this.snapshotRemoteImage(image, remote.limit) } catch {} finally { image.removeAttribute("src") }
          finish(result)
        } else {
          finish(this.decoded(image, image.naturalWidth, image.naturalHeight))
        }
      }, () => {
        release()
        if (!cancelled) finish("error")
      })
    } catch (error) {
      release()
      throw error
    }
    return () => {
      cancelled = true
      image.removeAttribute("src")
      release()
    }
  }

  private loadRemote(
    href: string, limit: number, finish: (image: DecodedImage | "error") => void, options?: ImageOptions,
  ): () => void {
    const lease = this.resources.acquire(href, options?.cacheVersion)
    let cancelled = false
    let cancelDecode: (() => void) | undefined
    void lease.ready.then(({ bytes, contentType, reuseUntil }) => {
      if (cancelled) return
      lease.reserve(bytes.byteLength)
      cancelDecode = this.decode(new Blob([bytes], { type: contentType }), image => {
        lease.release()
        finish(image === "error" ? image : { ...image, reuseUntil })
      }, { limit, fragment: new URL(href).hash })
    }).catch(() => {
      lease.release()
      if (!cancelled) finish("error")
    })
    return () => {
      cancelled = true
      try { cancelDecode?.() } finally { lease.release() }
    }
  }
}
