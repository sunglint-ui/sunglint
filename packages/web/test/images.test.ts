import { expect, test } from "bun:test"
import { Observation, UrlResources, type ImageSample, type PaintImage } from "@sunglint/ui/host"
import type { CanvasAtlas } from "../src/render/atlas"
import type { TexturePresenter } from "../src/render/texture-presenter"
import { ImageRasterizer } from "../src/render/images"

const box = { x: 0, y: 0, width: 32, height: 32 }

function waitSample(asset: PaintImage): Promise<ImageSample> {
  return new Promise(resolve => {
    const observation = new Observation(read)
    function read() {
      const result = observation.run(() => asset.acquire(box, "contain", 1))
      if (result === "loading") return
      observation.clear()
      resolve(result)
    }
    read()
  })
}

function mockWebDom(naturalWidth = 8000, naturalHeight = 4000) {
  const oldImage = globalThis.Image
  const oldOffscreenCanvas = globalThis.OffscreenCanvas
  const oldCreateObjectURL = URL.createObjectURL
  const oldRevokeObjectURL = URL.revokeObjectURL
  const sources: string[] = []
  const revoked: string[] = []
  const canvases: { width: number; height: number; drawn: number }[] = []
  let nextBlob = 0
  let pendingDecode: { resolve: () => void; reject: (error: unknown) => void } | undefined
  let onDecodeStart: (() => void) | undefined
  const decodeStarted = new Promise<void>(resolve => { onDecodeStart = resolve })
  let deferDecode = false

  class FakeImage {
    src = ""
    crossOrigin = ""
    naturalWidth = naturalWidth
    naturalHeight = naturalHeight
    removeAttribute(name: string) {
      if (name === "src") this.src = ""
    }
    decode(): Promise<void> {
      sources.push(this.src)
      onDecodeStart?.()
      onDecodeStart = undefined
      if (!deferDecode) return Promise.resolve()
      return new Promise((resolve, reject) => { pendingDecode = { resolve, reject } })
    }
  }

  class FakeOffscreenCanvas {
    readonly record: { width: number; height: number; drawn: number }
    constructor(public width: number, public height: number) {
      this.record = { width, height, drawn: 0 }
      canvases.push(this.record)
    }
    getContext() {
      return {
        drawImage: () => { this.record.drawn++ },
      }
    }
  }

  globalThis.Image = FakeImage as unknown as typeof Image
  globalThis.OffscreenCanvas = FakeOffscreenCanvas as unknown as typeof OffscreenCanvas
  URL.createObjectURL = () => `blob:test/${++nextBlob}`
  URL.revokeObjectURL = (url: string) => { revoked.push(url) }

  return {
    sources,
    revoked,
    canvases,
    decodeStarted,
    set deferDecode(value: boolean) { deferDecode = value },
    resolveDecode() {
      const current = pendingDecode
      pendingDecode = undefined
      current?.resolve()
    },
    restore() {
      globalThis.Image = oldImage
      globalThis.OffscreenCanvas = oldOffscreenCanvas
      URL.createObjectURL = oldCreateObjectURL
      URL.revokeObjectURL = oldRevokeObjectURL
    },
  }
}

function fakeRasterizer(shared?: UrlResources) {
  const uploads: { width: number; height: number }[] = []
  const releases: number[] = []
  let nextId = 0
  const presenter = {
    maxTextureDimension2D: 8192,
    uploadTexture(surface: { width: number; height: number }) {
      uploads.push({ width: surface.width, height: surface.height })
      return ++nextId
    },
    releaseTexture(id: number) { releases.push(id) },
  } as TexturePresenter
  const atlas = {
    insert: () => undefined,
    flush() {},
  } as unknown as CanvasAtlas
  return { rasterizer: new ImageRasterizer(presenter, atlas, shared), uploads, releases }
}

test("web remote images share fragment downloads, downscale to the remote limit, and reuse textures", async () => {
  const dom = mockWebDom(8000, 4000)
  const requested: string[] = []
  const resources = new UrlResources((href) => {
    requested.push(href)
    return {
      response: Promise.resolve(new Response(Uint8Array.of(1, 2, 3, 4), {
        headers: { "cache-control": "max-age=60", "content-type": "image/svg+xml", vary: "Accept-Encoding" },
      })),
      cancel() {},
    }
  })
  const first = fakeRasterizer(resources)
  const second = fakeRasterizer(resources)
  try {
    const a = first.rasterizer.image("https://assets.example/sprite.svg#one")
    const b = second.rasterizer.image("https://assets.example/sprite.svg#two", { maxPixelSize: 512 })
    a.references++
    b.references++
    const [sa, sb] = await Promise.all([waitSample(a), waitSample(b)])
    expect(typeof sa).not.toBe("string")
    expect(typeof sb).not.toBe("string")
    expect(requested).toEqual(["https://assets.example/sprite.svg"])
    expect(dom.sources).toEqual(["blob:test/1#one", "blob:test/2#two"])
    expect(dom.revoked).toEqual(["blob:test/1", "blob:test/2"])
    expect(first.uploads).toEqual([{ width: 4096, height: 2048 }])
    expect(second.uploads).toEqual([{ width: 512, height: 256 }])

    // Disposing one rasterizer does not dispose shared UrlResources.
    first.rasterizer.dispose()
    expect(first.releases).toEqual([1])
    const c = second.rasterizer.image("https://assets.example/sprite.svg#three")
    c.references++
    expect(typeof await waitSample(c)).not.toBe("string")
    expect(requested).toEqual(["https://assets.example/sprite.svg"])
  } finally {
    first.rasterizer.dispose()
    second.rasterizer.dispose()
    resources.dispose()
    dom.restore()
  }
})

test("rebuilding image textures reuses cached source bytes and releases each texture once", async () => {
  const dom = mockWebDom(64, 32)
  let requests = 0
  const resources = new UrlResources(() => {
    requests++
    return {
      response: Promise.resolve(new Response(Uint8Array.of(1, 2, 3), {
        headers: { "cache-control": "max-age=60", "content-type": "image/png" },
      })),
      cancel() {},
    }
  })
  const { rasterizer, releases, uploads } = fakeRasterizer(resources)
  try {
    const asset = rasterizer.image("https://assets.example/cached.png")
    asset.references++
    expect(await waitSample(asset)).toMatchObject({ texture: { id: 1 } })

    rasterizer.clearTextures()
    expect(releases).toEqual([1])
    expect(rasterizer.image("https://assets.example/cached.png")).toBe(asset)
    expect(await waitSample(asset)).toMatchObject({ texture: { id: 2 } })
    expect(uploads).toEqual([{ width: 64, height: 32 }, { width: 64, height: 32 }])
    expect(requests).toBe(1)

    asset.references--
    rasterizer.dispose()
    expect(releases).toEqual([1, 2])
  } finally {
    rasterizer.dispose()
    resources.dispose()
    dom.restore()
  }
})

test("cancelling an in-flight web remote decode revokes the blob and skips OffscreenCanvas snapshotting", async () => {
  const dom = mockWebDom(4096, 4096)
  dom.deferDecode = true
  const resources = new UrlResources(() => ({
    response: Promise.resolve(new Response(Uint8Array.of(1, 2, 3, 4), {
      headers: { "cache-control": "max-age=60", "content-type": "image/png" },
    })),
    cancel() {},
  }))
  const { rasterizer, uploads } = fakeRasterizer(resources)
  try {
    const asset = rasterizer.image("https://assets.example/cancelled.png")
    asset.references++
    expect(asset.acquire(box, "contain", 1)).toBe("loading")
    await dom.decodeStarted
    expect(dom.sources).toEqual(["blob:test/1"])

    // Unmount and prune while image.decode() is still pending.
    asset.references--
    rasterizer.prune()
    expect(dom.revoked).toEqual(["blob:test/1"])

    // Even if image.decode() resolves late after cancellation, no OffscreenCanvas should be created.
    dom.resolveDecode()
    await Promise.resolve()
    await Promise.resolve()
    expect(dom.canvases).toHaveLength(0)
    expect(uploads).toHaveLength(0)
  } finally {
    rasterizer.dispose()
    resources.dispose()
    dom.restore()
  }
})
