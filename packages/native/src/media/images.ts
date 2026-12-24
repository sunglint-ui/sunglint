import { readFile } from "node:fs/promises"
import { isAbsolute } from "node:path"
import { pathToFileURL } from "node:url"
import { gunzipSync } from "node:zlib"
import type { ImageSource } from "@sunglint/ui"
import { createVectorImages, ImageCache, UrlResources, type DecodedImage, type ImageTextures } from "@sunglint/ui/host"
import { parseVectorSvg, triangulateVector } from "@sunglint/ui/host/vector-mesh"
import type { WindowAddon } from "../gpu/addon"
import type { NativePresenter } from "../gpu/native-presenter"

const textDecoder = new TextDecoder()
/** Bounds what a small compressed SVG can expand to. */
const maxSvgBytes = 64 * 1024 * 1024
const cacheClock = {
  now: Date.now,
  schedule(delayMs: number, callback: () => void) {
    const timer = setTimeout(callback, delayMs)
    timer.unref()
    return () => clearTimeout(timer)
  },
}

function imageUrl(source: string): URL {
  if (isAbsolute(source)) return pathToFileURL(source)
  try {
    return new URL(source)
  } catch {
    return pathToFileURL(source)
  }
}

async function readImage(source: object, signal: AbortSignal, reload: boolean): Promise<ArrayBufferLike | Uint8Array> {
  if (source instanceof URL) {
    if (source.protocol === "file:") return readFile(source, { signal })
    const response = await fetch(source, { signal, cache: reload ? "reload" : undefined })
    if (!response.ok) throw new Error(`Image request failed with status ${response.status}.`)
    return response.arrayBuffer()
  }
  if (source instanceof Blob) return source.arrayBuffer()
  if (source instanceof ArrayBuffer || source instanceof SharedArrayBuffer) return source
  if (ArrayBuffer.isView(source)) return new Uint8Array(source.buffer, source.byteOffset, source.byteLength)
  throw new TypeError("Unsupported native image source.")
}

export function createNativeUrlResources(): UrlResources {
  return new UrlResources((href, reload, timeoutMs) => {
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(timeoutMs)])
    return {
      response: fetch(href, { signal, cache: reload ? "reload" : undefined }),
      cancel: () => controller.abort(),
    }
  }, undefined, cacheClock)
}

export function createNativeImages(
  presenter: Pick<NativePresenter, "maxTextureDimension2D" | "uploadTexture" | "renderVectorTexture" | "releaseTexture" | "tessellateContours"> &
    Partial<Pick<NativePresenter, "atlas" | "textureRegions">>,
  addon: Pick<WindowAddon, "decodeBitmap">,
  sharedResources?: UrlResources,
): ImageTextures {
  const resources = sharedResources ?? createNativeUrlResources()
  const cache = new ImageCache(presenter.maxTextureDimension2D, id => presenter.releaseTexture(id), cacheClock)
  // Rasters up to 512px per side join the shared texture array atlas. Small rasters share the default layer;
  // larger thumbnails use dedicated image layers so they never crowd or fragment glyphs.
  const atlasLimit = 512
  const smallLimit = 128
  const { atlas } = presenter
  const vectorAtlas = presenter.textureRegions?.renderVectorRegion ? atlas : undefined
  const fits = (width: number, height: number) => width <= atlasLimit && height <= atlasLimit
  const bucket = (width: number, height: number) => width <= smallLimit && height <= smallLimit ? "default" : "image"
  const vectors = createVectorImages(cache, (width, height, drawing) => {
    const mesh = triangulateVector(drawing, width, height, presenter.tessellateContours)
    return (fits(width, height) ? vectorAtlas?.insert(mesh, width, height, bucket(width, height)) : undefined) ??
      presenter.renderVectorTexture(width, height, mesh)
  })

  function decodeSvg(markup: string, limit?: number): DecodedImage | "error" {
    const drawing = parseVectorSvg(markup)
    if (!drawing) return "error"
    const base = vectors.decoded(drawing)
    if (limit === undefined) return base
    const maxSide = Math.max(base.width, base.height)
    const scale = maxSide > limit ? limit / maxSide : 1
    const width = Math.max(1, Math.round(base.width * scale))
    const height = Math.max(1, Math.round(base.height * scale))
    return { ...base, width, height, decodedBytes: markup.length * 2 }
  }

  function decode(input: ArrayBufferLike | Uint8Array, limit: number): DecodedImage | "error" {
    let bytes = input instanceof Uint8Array ? input : new Uint8Array(input)
    if (bytes.buffer instanceof SharedArrayBuffer) bytes = bytes.slice()
    // No bitmap format starts with the gzip signature, so this is a compressed SVG (.svgz) or an error.
    if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
      return decodeSvg(textDecoder.decode(gunzipSync(bytes, { maxOutputLength: maxSvgBytes })), limit)
    }
    const prefix = textDecoder.decode(bytes.subarray(0, 256)).trimStart()
    if (prefix.startsWith("<")) return decodeSvg(textDecoder.decode(bytes), limit)
    const { width, height, pixels } = addon.decodeBitmap(bytes, limit)
    return {
      width, height,
      upload: () => (fits(width, height) ? atlas?.insert(pixels, width, height, bucket(width, height)) : undefined) ??
        presenter.uploadTexture(width, height, pixels),
    }
  }

  return {
    vector: vectors.vector,
    image(source, options) {
      const input = typeof source === "string" ? imageUrl(source) : source
      if (input instanceof URL && (input.protocol === "https:" || input.protocol === "http:")) {
        return cache.get("url:" + input.href, false, (finish, limit) => {
          const lease = resources.acquire(input.href, options?.cacheVersion)
          let cancelled = false
          void lease.ready.then(({ bytes, reuseUntil }) => {
            if (cancelled) return
            const image = decode(bytes, limit)
            finish(image === "error" ? image : { ...image, reuseUntil })
          }).catch(() => {
            if (!cancelled) finish("error")
          }).finally(lease.release)
          return () => {
            cancelled = true
            lease.release()
          }
        }, { ...options, remote: true })
      }
      let reload = options?.cacheVersion !== undefined
      return cache.get(input instanceof URL ? "url:" + input.href : input, false, (finish, limit) => {
        const controller = new AbortController()
        const { signal } = controller
        void readImage(input, signal, reload).then(bytes => {
          signal.throwIfAborted()
          finish(decode(bytes, limit))
        }).catch(() => finish("error"))
        reload = false
        return () => controller.abort()
      }, options)
    },
    svg(markup) {
      return vectors.svg(markup, finish => finish(decodeSvg(markup)))
    },
    flush: () => atlas?.flush(),
    prune: () => cache.prune(),
    dispose() {
      try { cache.dispose() } finally {
        if (!sharedResources) resources.dispose()
      }
    },
  }
}
