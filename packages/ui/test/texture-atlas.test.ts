import { expect, test } from "bun:test"
import { TextureAtlas } from "../src/render/texture-atlas"
import type { Bounds } from "../src/runtime/views"

function recordingAtlas() {
  const uploads: Bounds[] = []
  const atlas = new TextureAtlas<undefined>({
    maxTextureDimension2D: 2048,
    create: () => ({ id: 1, write: () => true, upload: bounds => { uploads.push(bounds) } }),
    release() {},
  })
  return { atlas, uploads }
}

test("distant icon and line changes upload only their two atlas regions", () => {
  const { atlas, uploads } = recordingAtlas()
  const icon = atlas.insert(undefined, 16, 16)!
  // Fill the gap with cached full-width lines, leaving room for one more at the bottom.
  for (let i = 0; i < 82; i++) expect(atlas.insert(undefined, 2046, 22)).toBeDefined()
  atlas.flush()
  uploads.length = 0

  icon.release()
  expect(atlas.insert(undefined, 16, 16)!.uv).toEqual(icon.uv)
  expect(atlas.insert(undefined, 1500, 22)).toBeDefined()
  atlas.flush()

  expect(uploads).toEqual([
    { x: 0, y: 0, width: 18, height: 18 },
    { x: 0, y: 1986, width: 1502, height: 24 },
  ])
  expect(uploads.reduce((bytes, region) => bytes + region.width * region.height * 4, 0)).toBe(145488)
})

test("nearby dirty atlas cells share one upload and a released cell needs none", () => {
  const { atlas, uploads } = recordingAtlas()
  atlas.insert(undefined, 8, 8)
  atlas.insert(undefined, 8, 8)
  atlas.insert(undefined, 8, 8)!.release()

  atlas.flush()
  atlas.flush()
  expect(uploads).toEqual([{ x: 0, y: 0, width: 20, height: 10 }])
})

test("multi-layer texture array atlas separates buckets, grows in place, and recycles empty layers", () => {
  const grows: number[] = []
  const uploads: { layer: number; bounds: Bounds }[] = []
  const released: number[] = []
  let created = 0
  const atlas = new TextureAtlas<undefined>({
    maxTextureDimension2D: 2048,
    maxTextureArrayLayers: 4,
    create: () => {
      const id = ++created
      return {
        id,
        grow: layers => { grows.push(layers) },
        write: () => true,
        upload: (bounds, layer) => { uploads.push({ layer, bounds }) },
      }
    },
    release: id => { released.push(id) },
  })

  const small = atlas.insert(undefined, 32, 32, "default")!
  const thumb = atlas.insert(undefined, 256, 256, "image")!
  expect(created).toBe(1)
  expect(grows).toEqual([2])
  expect(small.id).toBe(thumb.id)
  expect([small.layer, thumb.layer]).toEqual([0, 1])

  atlas.flush()
  expect(uploads.map(u => u.layer)).toEqual([0, 1])

  // Releasing layer 1 makes it reusable by another bucket without growing again.
  thumb.release()
  const reused = atlas.insert(undefined, 128, 128, "other")!
  expect(reused.id).toBe(small.id)
  expect(reused.layer).toBe(1)
  expect(grows).toEqual([2])

  // Releasing every active cell across all layers releases the backing texture array.
  small.release()
  expect(released).toEqual([])
  reused.release()
  expect(released).toEqual([1])
})

test("scratch uploads cover all pending cells and never touch a live neighbor, including after retry", () => {
  for (let seed = 1; seed <= 32; seed++) {
    let state = seed
    const rand = (n: number) => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) % n)
    const regions: { cell: Bounds; live: boolean; release(): void }[] = []
    const observed = new Set<Bounds>()
    let allocated!: Bounds, fail = false
    const atlas = new TextureAtlas<boolean>({
      maxTextureDimension2D: 64, maxTextureArrayLayers: 2,
      create: () => ({
        id: 1,
        write(dirty, cell) { allocated = cell; return dirty },
        upload(r, _, cells) {
          if (fail) throw Error("injected")
          for (const { cell: c, live } of regions) {
            const overlaps = c.x < r.x + r.width && r.x < c.x + c.width && c.y < r.y + r.height && r.y < c.y + c.height
            if (live && overlaps) throw Error("overwrote resident texels")
          }
          for (const c of cells) {
            expect(c.x >= r.x && c.y >= r.y && c.x + c.width <= r.x + r.width && c.y + c.height <= r.y + r.height).toBe(true)
            expect(observed.has(c)).toBe(false)
            observed.add(c)
          }
        },
      }),
      release() {},
    })
    for (let frame = 0; frame < 30; frame++) {
      for (let i = 0; i < 8; i++) {
        const dirty = rand(5) !== 0
        const region = atlas.insert(dirty, 1 + rand(14), 1 + rand(14))
        if (region) regions.push({ cell: allocated, live: !dirty, release: region.release })
        if (regions.length && rand(3)) regions.splice(rand(regions.length), 1)[0].release()
      }
      observed.clear()
      if (frame % 7 === 0 && regions.some(r => !r.live)) {
        fail = true
        expect(() => atlas.flush()).toThrow("injected")
        fail = false
      }
      atlas.flush()
      for (const r of regions) {
        expect(observed.has(r.cell)).toBe(!r.live)
        r.live = true
      }
    }
    for (const r of regions) r.release()
  }
})
