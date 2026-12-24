import { expect, test } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { gzipSync } from "node:zlib"
import { Image, Rect, Row, Svg, signal, type Bounds, type Color, type ImageFit } from "@sunglint/ui"
import { darkTheme } from "@sunglint/tailwind"
import {
  ImageCache, Observation, UrlResources, createScene, vectorVertexFloats, type DecodedImage, type FrameStats, type ImageSample, type PaintImage, type VectorMesh,
} from "@sunglint/ui/host"
import { loadWindowAddon, nativePlatform } from "../src/gpu/addon"
import { createNativeImages } from "../src/media/images"
import { Presenter, loadGpuAddon } from "./gpu-backend"

const box = { x: 0, y: 0, width: 8, height: 8 }
const narrowSvg = '<svg viewBox="0 0 8 4"><rect x="1.25" width=".5" height="4" fill="lime" fill-opacity=".5"/></svg>'
const gradient = `<svg viewBox="0 0 8 8"><defs><linearGradient id="g">
  <stop stop-color="red"/><stop offset="1" stop-color="blue"/>
</linearGradient></defs><rect width="8" height="8" fill="url(#g)" fill-opacity=".5"/></svg>`
const addon = loadWindowAddon(nativePlatform()!)
const { tessellateContours } = loadGpuAddon()

function sample(asset: PaintImage, bounds = box, fit: ImageFit = "contain", scale = 1): Promise<ImageSample> {
  return new Promise(resolve => {
    const observation = new Observation(read)
    function read() {
      const result = observation.run(() => asset.acquire(bounds, fit, scale))
      if (result === "loading") return
      observation.clear()
      resolve(result)
    }
    read()
  })
}

function ready(result: ImageSample): Exclude<ImageSample, string> {
  if (typeof result === "string") throw new Error(`Image sample is ${result}.`)
  return result
}

function pngFixture(): Uint8Array {
  return Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAEUlEQVR4nGP4z8DQwMDw/z8ADX4DfuoeFyEAAAAASUVORK5CYII="),
    char => char.charCodeAt(0))
}

function recordingImages(shared?: UrlResources) {
  const uploads: { width: number; height: number; pixels: Uint8Array }[] = []
  const meshes: { width: number; height: number; mesh: VectorMesh }[] = []
  const releases: number[] = []
  let nextId = 0
  const images = createNativeImages({
    maxTextureDimension2D: 16384,
    tessellateContours,
    uploadTexture(width, height, pixels) {
      uploads.push({ width, height, pixels: Uint8Array.from(pixels) })
      return ++nextId
    },
    renderVectorTexture(width, height, mesh) {
      meshes.push({ width, height, mesh })
      return ++nextId
    },
    releaseTexture(id) { releases.push(id) },
  }, addon, shared)
  return { images, uploads, meshes, releases }
}

function pixel(pixels: Uint8Array, width: number, x: number, y: number): number[] {
  const start = (y * width + x) * 4
  return [...pixels.subarray(start, start + 4)]
}

test("native scenes share HTTP bytes and retain their own remote textures across remounts", async () => {
  let downloads = 0
  const resources = new UrlResources(() => {
    downloads++
    return {
      response: Promise.resolve(new Response(pngFixture(), {
        headers: { "cache-control": "max-age=60", "content-type": "image/png" },
      })),
      cancel() {},
    }
  })
  const first = recordingImages(resources)
  const second = recordingImages(resources)
  try {
    const url = "https://assets.example/texture.png"
    const left = first.images.image(url)
    const right = second.images.image(url, { maxPixelSize: 1 })
    left.references++
    right.references++
    const [a, b] = await Promise.all([sample(left), sample(right)])
    expect(downloads).toBe(1)
    expect([first.uploads[0]?.width, second.uploads[0]?.width]).toEqual([2, 1])

    left.references--
    ready(a).texture.references--
    first.images.prune()
    expect(first.releases).toEqual([])
    const remounted = first.images.image(url)
    expect(remounted).toBe(left)
    remounted.references++
    expect(ready(remounted.acquire(box, "contain", 1)).texture).toBe(ready(a).texture)
    expect(first.uploads).toHaveLength(1)
    expect(downloads).toBe(1)

    first.images.dispose()
    expect(first.releases).toEqual([ready(a).texture.id])
    expect(right.acquire(box, "contain", 1)).toMatchObject({ texture: ready(b).texture })
    second.images.dispose()
    expect(second.releases).toEqual([ready(b).texture.id])
  } finally {
    first.images.dispose()
    second.images.dispose()
    resources.dispose()
  }
})

test("native remote SVG honors the remote pixel limit without tripping the decoded bitmap budget", async () => {
  const bigSvg = '<svg viewBox="0 0 10000 5000"><rect width="10000" height="5000" fill="red"/></svg>'
  const resources = new UrlResources(() => ({
    response: Promise.resolve(new Response(bigSvg, {
      headers: { "cache-control": "max-age=60", "content-type": "image/svg+xml", vary: "Accept-Encoding" },
    })),
    cancel() {},
  }))
  const { images, meshes } = recordingImages(resources)
  try {
    const asset = images.image("https://assets.example/huge.svg")
    asset.references++
    const loaded = ready(await sample(asset))
    expect(meshes).toHaveLength(1)
    expect([meshes[0]!.width, meshes[0]!.height]).toEqual([4096, 2048])
    loaded.texture.references--
    asset.references--
    images.prune()
    // Vary: Accept-Encoding still retains the remote SVG texture across remounts.
    expect(images.image("https://assets.example/huge.svg")).toBe(asset)
  } finally {
    images.dispose()
    resources.dispose()
  }
})

test("system bitmap decoder produces top-down premultiplied RGBA", () => {
  const bytes = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFklEQVR4nGP4z8DQwMDwH0j9B0IgAAA44AV8D9ICggAAAABJRU5ErkJggg=="),
    char => char.charCodeAt(0))
  const { width, height, pixels } = addon.decodeBitmap(bytes, 16)
  expect([width, height]).toEqual([2, 2])
  expect([...pixels]).toEqual([128, 0, 0, 128, 0, 0, 255, 255, 0, 255, 0, 255, 0, 0, 0, 0])
})

test("system bitmap decoder applies orientation before limiting the texture size", () => {
  // A 4 × 2 uncompressed RGB TIFF with four colors and orientation 6 (90° clockwise).
  const bytes = Uint8Array.from(atob(
    "SUkqAAgAAAALAAABBAABAAAABAAAAAEBBAABAAAAAgAAAAIBAwADAAAAkgAAAAMBAwABAAAAAQAAAAYBAwABAAAAAgAAABEBBAABAAAAmAAAABIBAwABAAAABgAAABUBAwABAAAAAwAAABYBBAABAAAAAgAAABcBBAABAAAAGAAAABwBAwABAAAAAQAAAAAAAAAIAAgACAD/AAD/AAAAAP8AAP8A/wAA/wD//wD//wA=",
  ), char => char.charCodeAt(0))
  const oriented = addon.decodeBitmap(bytes, 16)
  expect([oriented.width, oriented.height]).toEqual([2, 4])
  expect(pixel(oriented.pixels, 2, 0, 0)).toEqual([0, 255, 0, 255])
  expect(pixel(oriented.pixels, 2, 1, 0)).toEqual([255, 0, 0, 255])
  expect(pixel(oriented.pixels, 2, 0, 3)).toEqual([255, 255, 0, 255])
  expect(pixel(oriented.pixels, 2, 1, 3)).toEqual([0, 0, 255, 255])
  const scaled = addon.decodeBitmap(bytes, 2)
  expect([scaled.width, scaled.height, scaled.pixels.length]).toEqual([1, 2, 8])
})

/** A 2 × 2 image in formats that some or all system decoders reject. */
const stillImages: Record<string, readonly number[] | string> = {
  // An RGBA pixel, a repeat of it as an index, then RGB pixels.
  qoi: [
    ...Buffer.from("qoif"), 0, 0, 0, 2, 0, 0, 0, 2, 4, 0,
    0xff, 255, 0, 0, 255, 0xfe, 0, 255, 0, 0xfe, 0, 0, 255, 0xfe, 128, 128, 128, 0, 0, 0, 0, 0, 0, 0, 1,
  ],
  // Bottom row first, blue before green before red.
  tga: [
    0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 0, 2, 0, 24, 0,
    255, 0, 0, 128, 128, 128, 0, 0, 255, 0, 255, 0,
  ],
  "run-length tga": [
    0, 0, 10, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 0, 2, 0, 24, 0x20,
    0x01, 0, 0, 255, 0, 255, 0, 0x80, 255, 0, 0, 0x80, 128, 128, 128,
  ],
  "binary ppm": [...Buffer.from("P6\n# note\n2 2\n255\n"), 255, 0, 0, 0, 255, 0, 0, 0, 255, 128, 128, 128],
  "plain ppm": "P3 2 2 255\n255 0 0  0 255 0\n0 0 255  128 128 128\n",
  pam: [
    ...Buffer.from("P7\nWIDTH 2\nHEIGHT 2\nDEPTH 3\nMAXVAL 255\nTUPLTYPE RGB\nENDHDR\n"),
    255, 0, 0, 0, 255, 0, 0, 0, 255, 128, 128, 128,
  ],
}

for (const [name, file] of Object.entries(stillImages)) {
  test(`every native host decodes ${name} to the same pixels`, () => {
    const { width, height, pixels } = addon.decodeBitmap(Uint8Array.from(Buffer.from(file as string)), 16)
    expect([width, height]).toEqual([2, 2])
    expect([...pixels]).toEqual([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 128, 128, 128, 255])
  })
}

test("fallback decoders premultiply, honor the size limit, and reject damaged files", () => {
  const header = [...Buffer.from("qoif"), 0, 0, 0, 2, 0, 0, 0, 1, 4, 0]
  const translucent = Uint8Array.of(...header, 0xff, 255, 0, 0, 128, 0xc0, 0, 0, 0, 0, 0, 0, 0, 1)
  expect([...addon.decodeBitmap(translucent, 16).pixels]).toEqual([128, 0, 0, 128, 128, 0, 0, 128])
  const scaled = addon.decodeBitmap(translucent, 1)
  expect([scaled.width, scaled.height, ...scaled.pixels]).toEqual([1, 1, 128, 0, 0, 128])
  expect(() => addon.decodeBitmap(translucent.subarray(0, 18), 16)).toThrow("QOI data ends early")
  expect(() => addon.decodeBitmap(Uint8Array.of(42), 16)).toThrow()
})

test("a compressed SVG draws like its markup, and a gzip file of anything else is an error", async () => {
  const { images, meshes } = recordingImages()
  try {
    ready(await sample(images.image(Buffer.from(narrowSvg))))
    ready(await sample(images.image(gzipSync(narrowSvg))))
    expect(meshes).toHaveLength(2)
    expect(meshes[1]).toEqual(meshes[0]!)
    expect(await sample(images.image(gzipSync("not markup")))).toBe("error")
    expect(await sample(images.image(gzipSync(narrowSvg).subarray(0, 40)))).toBe("error")
    // Small when compressed, far past the limit when expanded.
    expect(await sample(images.image(gzipSync(Buffer.alloc(65 * 1024 * 1024, " "))))).toBe("error")
  } finally {
    images.dispose()
  }
})

test("native PNG accepts file URLs and byte views and shares the bitmap across fits and scales", async () => {
  const { images, uploads, releases } = recordingImages()
  const directory = await mkdtemp(join(tmpdir(), "rect-images-"))
  try {
    const path = join(directory, "fixture #.png")
    const png = pngFixture()
    await writeFile(path, png)
    const url = pathToFileURL(path)
    const file = images.image(url)
    expect(images.image(url.href)).toBe(file)
    expect(images.image(path)).toBe(file)
    expect(file.acquire(box, "contain", 1)).toBe("loading")

    const contained = ready(await sample(file))
    expect(contained.box).toEqual({ x: 0, y: 2, width: 8, height: 4 })
    const covered = ready(file.acquire(box, "cover", 2))
    expect(covered.uv).toEqual([.25, 0, .5, 1])
    expect(covered.texture).toBe(contained.texture)
    expect(uploads[0]).toEqual({ width: 2, height: 1, pixels: Uint8Array.of(128, 0, 0, 128, 0, 0, 255, 255) })

    const padded = new Uint8Array(png.length + 4)
    padded.set(png, 2)
    const bytes = padded.subarray(2, png.length + 2)
    expect(ready(await sample(images.image(bytes))).texture.id).toBe(2)
    expect(uploads[1]).toEqual(uploads[0])
    expect(await sample(images.image(Uint8Array.of(42)))).toBe("error")
  } finally {
    images.dispose()
    await rm(directory, { recursive: true, force: true })
  }
  expect(releases).toEqual([1, 2])
})

test("native thumbnails honor the pixel limit and load new bytes for a changed cache version", async () => {
  const { images, uploads } = recordingImages()
  const directory = await mkdtemp(join(tmpdir(), "sunglint-thumbnails-"))
  try {
    const path = join(directory, "product.png")
    const options = { cacheVersion: 1, maxPixelSize: 1 }
    await writeFile(path, pngFixture())
    const original = images.image(path, options)
    const originalTexture = ready(await sample(original)).texture

    const replacement = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFklEQVR4nGP4z8DQwMDwH0j9B0IgAAA44AV8D9ICggAAAABJRU5ErkJggg=="),
      char => char.charCodeAt(0))
    await writeFile(path, replacement)
    expect(images.image(pathToFileURL(path), { ...options })).toBe(original)
    expect(ready(await sample(original)).texture).toBe(originalTexture)
    expect(uploads).toHaveLength(1)

    const edited = images.image(path, { ...options, cacheVersion: 2 })
    expect(ready(await sample(edited)).texture.id).not.toBe(originalTexture.id)
    expect(uploads.map(({ width, height }) => [width, height])).toEqual([[1, 1], [1, 1]])
    expect(uploads[1].pixels).not.toEqual(uploads[0].pixels)
  } finally {
    images.dispose()
    await rm(directory, { recursive: true, force: true })
  }
})

test("viewBox SVG is redrawn at Retina and resized pixel extents", () => {
  const { images, meshes, releases } = recordingImages()
  try {
    const asset = images.svg(narrowSvg)
    const regular = ready(asset.acquire(box, "contain", 1))
    expect(regular.box).toEqual({ x: 0, y: 2, width: 8, height: 4 })
    const retina = ready(asset.acquire(box, "contain", 2))
    expect(ready(asset.acquire(box, "contain", 2)).texture).toBe(retina.texture)
    const resized = ready(asset.acquire({ ...box, width: 16 }, "contain", 2))
    expect(resized.texture.id).toBe(3)
    expect(meshes.map(({ width, height }) => [width, height])).toEqual([[8, 4], [16, 8], [32, 16]])
    const { mesh } = meshes[2]
    const x = mesh.vertices.filter((_value, index) => index % vectorVertexFloats === 0)
    expect(Math.min(...x)).toBe(-0.6875)
    expect(Math.max(...x)).toBe(-0.5625)
  } finally {
    images.dispose()
  }
  expect(releases).toEqual([1, 2, 3])
})

test("SVG bytes with a linear gradient are loaded as a mesh", async () => {
  const { images, uploads, meshes } = recordingImages()
  try {
    const asset = images.image(new TextEncoder().encode(gradient))
    expect(asset.acquire(box, "contain", 1)).toBe("loading")
    ready(await sample(asset)).texture.references--
    expect(uploads).toHaveLength(0)
    expect(meshes).toHaveLength(1)
    expect(meshes[0].mesh.indices.length).toBeGreaterThan(0)
  } finally {
    images.dispose()
  }
})

test("image eviction cancels pending sources and releases only unused texture variants", () => {
  let nextId = 0
  let cancelled = 0
  let invalidations = 0
  let late: ((image: DecodedImage) => void) | undefined
  const released: number[] = []
  const cache = new ImageCache(16384, id => released.push(id))
  const image = { width: 1, height: 1, upload: () => ++nextId }
  const retained = cache.get("kept", true, finish => finish(image))
  retained.references++
  const pending = cache.get("pending", false, finish => {
    late = finish
    return () => { cancelled++ }
  })
  const observation = new Observation(() => { invalidations++ })
  expect(observation.run(() => pending.acquire(box, "fill", 1))).toBe("loading")
  try {
    for (let index = 0; index < 64; index++) cache.get(`unused:${index}`, false, finish => finish(image))
    const square = (size: number): Bounds => ({ x: 0, y: 0, width: size, height: size })
    const old = ready(retained.acquire(square(4096), "fill", 1)).texture
    const active = ready(retained.acquire(square(2048), "fill", 1)).texture
    old.references--
    cache.prune()
    expect(cancelled).toBe(1)
    expect(released).toEqual([old.id])
    expect(ready(retained.acquire(square(2048), "fill", 1)).texture).toBe(active)
    late?.(image)
    expect(invalidations).toBe(0)
  } finally {
    observation.clear()
    cache.dispose()
  }
  expect(released).toEqual([1, 2])
})

test("PNG, SVG and reactive Rect vector paths blend through the offscreen native presenter", async () => {
  const presenter = Presenter.createOffscreen()
  const images = createNativeImages(presenter, addon)
  const png = pngFixture()
  const unused = () => { throw new Error("Unexpected text or input operation.") }
  const noop = () => {}
  const color = signal<Color>("#ff000080")
  const frames: FrameStats[] = []
  let frame: ((now: number) => void) | undefined
  const scene = createScene({
    viewport: () => ({ width: 24, height: 8, scale: 2 }),
    requestFrame(callback) {
      frame = callback
      return () => { frame = undefined }
    },
    presenter,
    text: { measureText: unused, wrapEditorText: unused, prepareText: unused, prepareParagraph: unused, clearCache: noop },
    lineTextures: { emitText: unused, emitTextLine: unused, emitParagraph: unused, prune: noop, dispose: noop },
    imageTextures: images,
    connectInput: () => ({
      focus: { register: unused, hasTarget: () => false, remove: noop, reconcile: noop, dispose: noop },
      pointer: { reconcile: noop, dispose: noop }, viewHost: unused, openLink: unused,
    }),
    theme: { get: () => ({ ...darkTheme, colors: { ...darkTheme.colors, background: "#000000" } }) },
    onFrame: stats => frames.push(stats),
    onError: error => { throw error },
  })
  const tick = (time: number) => {
    const callback = frame
    frame = undefined
    if (!callback) throw new Error("Expected a scheduled frame.")
    callback(time)
  }
  try {
    for (const asset of [images.image(png), images.svg(gradient)]) ready(await sample(asset, box, "contain", 2)).texture.references--
    scene.update(() => Row({ children: [
      Image({ src: png, width: 8, height: 8 }),
      Svg({ markup: gradient, width: 8, height: 8 }),
      Rect({ width: 8, height: 8, draw(canvas, { width, height }) {
        canvas.drawVector(0, 0, width, height, vector => {
          vector.circle(4, 4, 3)
          vector.fill(color.get())
        })
      } }),
    ] }))
    tick(0)
    const pixels = presenter.readPixels()
    expect(pixel(pixels, 48, 2, 0)).toEqual([0, 0, 0, 255])
    expect(pixel(pixels, 48, 2, 7)).toEqual([128, 0, 0, 255])
    expect(pixel(pixels, 48, 14, 7)).toEqual([0, 0, 255, 255])
    expect(pixel(pixels, 48, 24, 7)).toEqual([60, 0, 68, 255])
    expect(pixel(pixels, 48, 40, 7)).toEqual([128, 0, 0, 255])
    expect(frame).toBeUndefined()

    color.set("#0000ff")
    tick(16)
    expect(frames[1]).toMatchObject({ drawCallbacks: 1, textureUploads: 1, layoutPasses: 0 })
    expect(pixel(presenter.readPixels(), 48, 40, 7)).toEqual([0, 0, 255, 255])

    color.set("#ff000080")
    tick(32)
    expect(frames[2]).toMatchObject({ drawCallbacks: 1, textureUploads: 0 })
    expect(pixel(presenter.readPixels(), 48, 40, 7)).toEqual([128, 0, 0, 255])
  } finally {
    scene.dispose()
  }
})
