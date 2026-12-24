// bun packages/perf/bench/submission.ts [checkout]
// Isolate steady-state CPU submission. The backend accepts every frame without transferring bytes.
import { strict as assert } from "node:assert"
import { resolve } from "node:path"
import { pathToFileURL } from "node:url"
import type { NativeBackend } from "../../native/src/gpu/addon"
import type { RenderFrame } from "../../ui/src/render/presenter"
import { median } from "../src/stats"

const source = (path: string) => pathToFileURL(resolve(process.argv[2] ?? ".", "packages", path)).href
const { NativePresenter }: typeof import("../../native/src/gpu/native-presenter") = await import(source("native/src/native-presenter.ts"))
const { publishBatches }: typeof import("../../ui/src/render/compositor") = await import(source("ui/src/render/compositor.ts"))
const unsupported = (): never => { throw new Error("unexpected backend call") }
const table = { byteLength: 64, flush: () => 0 }
const repetitions = 25_000

for (const layered of [true, false]) {
  let calls = 0
  const accept = () => { calls++; return true }
  const backend: NativeBackend = {
    deviceName: "cpu", maxTextureDimension2D: 8192, partialRedraw: true,
    renderLayered: accept, render: accept, dispose() {},
    uploadTexture: unsupported, renderVectorTexture: unsupported, readPixels: unsupported, releaseTexture: unsupported,
  }
  const frame: RenderFrame = {
    size: { width: 640, height: 400 }, scale: 2, clearColor: [0, 0, 0, 1],
    dirtyRect: { x: 20, y: 20, width: 24, height: 20 },
    batches: publishBatches([{ start: 0, count: 8 }]),
    tables: { order: table, instances: table, rects: table, anchors: table, uniforms: table },
    overlay: layered ? {
      active: true, dirty: false, bounds: { x: 0, y: 10, width: 280, height: 160 },
      batches: publishBatches([{ start: 8, count: 8 }]), clearColor: [0, 0, 0, 0],
      modal: false, hitRegions: [], dismissOnOutside: false,
    } : undefined,
  }
  const presenter = new NativePresenter(backend, unsupported, { layered })
  const times: number[] = []
  try {
    for (let round = -4; round < 9; round++) {
      const start = performance.now()
      for (let i = 0; i < repetitions; i++) presenter.render(frame)
      if (round >= 0) times.push((performance.now() - start) * 1e6 / repetitions)
    }
    assert.equal(calls, (4 + times.length) * repetitions)
    console.log(JSON.stringify({ layered, repetitions, samples: times.length, medianNs: median(times) }))
  } finally { presenter.dispose() }
}
