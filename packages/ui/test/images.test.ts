import { expect, test } from "bun:test"
import { Col, Image, LazyList, Rect, createSignal, type Child } from "../src"
import {
  createScene, ImageCache, ClusterLayout, ClusterRenderer, Observation, type AtlasRegion, type Batch, type DecodedImage, type ImageLoader,
  type ImageSample, type ImageTextures,
} from "../src/host"

const noop = () => {}
const unexpected = (): never => { throw new Error("unexpected") }
const box = { x: 0, y: 0, width: 8, height: 8 }

function ready(sample: ImageSample): Exclude<ImageSample, string> {
  if (typeof sample === "string") throw new Error(`Image sample is ${sample}.`)
  return sample
}

test("an image in an atlas samples its own region and returns it on release", () => {
  const released: number[] = []
  let regionReleases = 0
  const cache = new ImageCache(4096, id => released.push(id))
  const region: AtlasRegion = { id: 7, uv: [0.25, 0.5, 0.125, 0.25], release: () => { regionReleases++ } }
  const shared = cache.get("shared", false, finish => finish({ width: 16, height: 8, upload: () => region }))
  const single = cache.get("single", false, finish => finish({ width: 16, height: 8, upload: () => 9 }))

  const filled = ready(shared.acquire(box, "fill", 1))
  expect(filled.texture.id).toBe(7)
  expect(filled.uv).toEqual([0.25, 0.5, 0.125, 0.25])
  // Cover keeps the middle half of a 2:1 image, which is the middle half of the region.
  expect(ready(shared.acquire(box, "cover", 1)).uv).toEqual([0.25 + 0.125 / 4, 0.5, 0.125 / 2, 0.25])
  expect(ready(shared.acquire(box, "cover", 1)).texture).toBe(filled.texture)

  const alone = ready(single.acquire(box, "cover", 1))
  expect(alone.texture.id).toBe(9)
  expect(alone.uv).toEqual([0.25, 0, 0.5, 1])

  cache.dispose()
  expect(regionReleases).toBe(1)
  expect(released).toEqual([9])
})

test("decoded image pressure leaves resident textures reusable", () => {
  let loads = 0
  let uploads = 0
  const cache = new ImageCache(4096, noop)
  const load: ImageLoader = finish => {
    loads++
    finish({ width: 4096, height: 4096, upload: () => ++uploads })
  }
  try {
    const image = cache.get("vector", true, load)
    const small = ready(image.acquire(box, "fill", 1)).texture
    cache.get("pressure", false, load)
    cache.prune()

    expect(ready(image.acquire(box, "fill", 1)).texture).toBe(small)
    expect([loads, uploads]).toEqual([2, 1])
    const large = ready(image.acquire(box, "fill", 2)).texture
    expect(large).not.toBe(small)
    expect([loads, uploads]).toEqual([3, 2])
  } finally {
    cache.dispose()
  }
})

test("a bitmap version has one pending load and a late older load cannot replace it", () => {
  const finishes: ((image: DecodedImage | "error") => void)[] = []
  const uploadSizes: number[][] = []
  const cache = new ImageCache(4096, noop)
  const load: ImageLoader = finish => { finishes.push(finish) }
  const options = { cacheVersion: 2, maxPixelSize: 128 }
  let invalidations = 0
  const observation = new Observation(() => { invalidations++ })
  try {
    const previous = cache.get("product", false, load, { ...options, cacheVersion: 1 })
    const current = cache.get("product", false, load, options)
    expect(cache.get("product", false, load, { ...options })).toBe(current)
    expect(finishes).toHaveLength(2)
    expect(observation.run(() => current.acquire(box, "fill", 1))).toBe("loading")
    finishes[1]({ width: 1024, height: 512, upload(width, height) {
      uploadSizes.push([width, height])
      return 2
    } })
    const texture = ready(current.acquire(box, "fill", 1)).texture
    expect(texture.id).toBe(2)
    expect(uploadSizes).toEqual([[128, 64]])
    finishes[0]({ width: 256, height: 256, upload: () => 1 })
    expect(ready(previous.acquire(box, "fill", 1)).texture.id).toBe(1)
    expect(ready(current.acquire(box, "cover", 2)).texture).toBe(texture)
    expect(invalidations).toBe(1)
  } finally {
    observation.clear()
    cache.dispose()
  }
})

function fixture(iconRegion: boolean, imageSize = 16) {
  let pending: ((now: number) => void) | undefined
  let batches: readonly Batch[] = []
  let flushes = 0
  let nextTexture = 2
  let imageUploads = 0
  const cache = new ImageCache(4096, noop)
  const imageTextures: ImageTextures = {
    image: (source, options) => cache.get(source, false, finish => finish({
      width: imageSize, height: imageSize,
      upload: () => {
        imageUploads++
        return iconRegion ? { id: 1, uv: [0.5, 0, 0.1, 0.1], release: noop } : nextTexture++
      },
    }), options),
    svg: unexpected,
    flush: () => { flushes++ },
    prune: () => cache.prune(),
    dispose: () => cache.dispose(),
  }
  const scene = createScene({
    viewport: () => ({ width: 200, height: 200, scale: 1 }),
    requestFrame(callback) {
      pending = callback
      return () => { if (pending === callback) pending = undefined }
    },
    text: {
      clearCache: noop, prepareText: unexpected, prepareParagraph: unexpected, wrapEditorText: unexpected,
      measureText: (_, text) => text.length * 8,
    },
    lineTextures: new ClusterRenderer({
      maxTextureDimension2D: 4096,
      layout: new ClusterLayout((_, text) => {
        const width = text.length * 8
        return { width, actualBoundingBoxLeft: 0, actualBoundingBoxRight: width, actualBoundingBoxAscent: 12, actualBoundingBoxDescent: 4 }
      }),
      // Every glyph lands on atlas page 1.
      upload: () => ({ id: 1, uv: [0, 0, 0.1, 0.1], release: noop }),
    }),
    imageTextures,
    presenter: {
      render(frame) {
        batches = frame.batches
        for (const table of [frame.tables.instances, frame.tables.order, frame.tables.rects, frame.tables.anchors]) table.flush(noop)
        return { instanceWrites: 0, orderWrites: 0, rectWrites: 0, anchorWrites: 0, textureUploads: 0, drawCalls: batches.length }
      },
      dispose: noop,
    },
    connectInput: () => ({
      focus: { register: unexpected, hasTarget: () => false, remove: noop, reconcile: noop, dispose: noop },
      pointer: { reconcile: noop, dispose: noop }, openLink: noop, viewHost: unexpected,
    }),
    onError(error) { throw error },
  })
  return {
    scene,
    get batches() { return batches },
    get flushes() { return flushes },
    get imageUploads() { return imageUploads },
    tick() {
      const callback = pending
      if (!callback) throw new Error("Expected a scheduled frame.")
      pending = undefined
      callback(16)
    },
  }
}

test("backtracking through a LazyList reuses all thumbnail textures within the GPU budget", () => {
  const app = fixture(false, 256)
  const [offset, setOffset] = createSignal(0)
  const items = Array.from({ length: 240 }, (_, index) => index)
  const height = 20
  const pageSize = 10
  try {
    app.scene.update(() => LazyList({ items, itemKey: id => id, get offset() { return offset() }, overscan: 0, estimatedItemHeight: height,
      renderItem: id => Image({ src: `image-${id}`, width: 32, height }),
    }))
    app.tick()
    const firstPage = app.batches.map(batch => batch.texture)
    expect(firstPage.length).toBeGreaterThan(0)
    expect(firstPage.length).toBeLessThan(items.length)

    for (let first = pageSize; first < items.length; first += pageSize) {
      setOffset(first * height)
      app.tick()
    }
    expect(app.imageUploads).toBe(items.length)
    for (let first = items.length - 2 * pageSize; first >= 0; first -= pageSize) {
      setOffset(first * height)
      app.tick()
    }
    expect(app.imageUploads).toBe(items.length)
    expect(app.batches.map(batch => batch.texture)).toEqual(firstPage)
  } finally {
    app.scene.dispose()
  }
})

function rows(count: number): Child {
  return Col({
    children: Array.from({ length: count }, (_, index) => Rect({
      height: 20,
      draw(canvas) {
        canvas.fillText(`row ${index}`, 24, 2)
        canvas.drawImage(`icon-${index % 2}`, 0, 0, 16, 16)
      },
    })),
  })
}

test("labels and icons that share an atlas page draw in one call", () => {
  const shared = fixture(true)
  shared.scene.update(() => rows(6))
  shared.tick()
  // Four visible glyphs and one icon per row.
  expect(shared.batches).toMatchObject([{ start: 0, count: 30, texture: 1 }])
  expect(shared.flushes).toBe(1)
  shared.scene.dispose()

  // Icons with textures of their own split the batch at every row.
  const separate = fixture(false)
  separate.scene.update(() => rows(6))
  separate.tick()
  expect(separate.batches.map(batch => batch.texture)).toEqual([1, 2, 1, 3, 1, 2, 1, 3, 1, 2, 1, 3])
  separate.scene.dispose()
})
