// SUNGLINT_NATIVE_DIR=<matching build> bun packages/perf/bench/damage.ts [checkout] [frames] [layers]
import { strict as assert } from "node:assert"
import { resolve } from "node:path"
import { pathToFileURL } from "node:url"
import type { FrameStats } from "../../ui/src/host"
import { median } from "../src/stats"

const root = resolve(process.argv[2] ?? ".")
const frames = Number(process.argv[3] ?? 160)
const layers = Number(process.argv[4] ?? 1)
assert(Number.isSafeInteger(frames) && frames > 0 && Number.isSafeInteger(layers) && layers > 0)
const source = (path: string) => pathToFileURL(resolve(root, "packages", path)).href
const { Layers, Rect, signal, rawColor }: typeof import("../../ui/src") = await import(source("ui/src/index.ts"))
const { createScene }: typeof import("../../ui/src/host") = await import(source("ui/src/host.ts"))
const { noInput, noResources, manualFrames }: typeof import("../../ui/test/harness") = await import(source("ui/test/harness.ts"))
const { MetalPresenter }: typeof import("../../native/src/metal") = await import(source("native/src/metal.ts"))

const side = 768
const cases = {
  single: [[0, 0]],
  adjacent: [[0, 0], [8, 0]],
  overlap: [[0, 0], [4, 4]],
  diagonal: [[0, 0], [760, 760]],
  corners: [[0, 0], [760, 760], [0, 760], [760, 0]],
  grid: [[0, 0], [760, 760]],
  dense: Array.from({ length: 256 }, (_, i) => [(i % 16) * 48, Math.floor(i / 16) * 48]),
}

for (const [name, points] of Object.entries(cases)) {
  const clock = manualFrames()
  const presenter = MetalPresenter.createOffscreen()
  const first = rawColor("#ff2400"), second = rawColor("#00c8ff")
  const color = signal(first)
  let latest!: FrameStats
  let submissions = 0
  const scene = createScene({
    ...noResources, presenter, viewport: () => ({ width: side, height: side, scale: 1 }),
    connectInput: noInput, requestFrame: clock.requestFrame, onError(error) { throw error },
    onFrame(frame) { latest = frame; submissions++ },
  })
  try {
    scene.update(() => Layers({ width: side, height: side, alignment: "topStart", children: [
      Rect({ width: side, height: side, draw(canvas) {
        for (let i = 0; i < layers; i++) canvas.fillRect(0, 0, side, side, rawColor("#31498680"))
        if (name === "grid") {
          for (let i = 0; i < 4096; i++) canvas.fillRect(i % 64 * 12, Math.floor(i / 64) * 12, 8, 8, rawColor("#223344"))
        }
      } }),
      ...points.map(([translateX, translateY]) => Rect({ width: 8, height: 8, transform: { translateX, translateY }, style: { fill: color } })),
    ] }))
    let now = 0
    clock.run(now)
    function tick() {
      color.set(color.get() === first ? second : first)
      clock.run(now += 16)
    }
    tick()
    const alternate = presenter.readPixels()
    for (const [x, y] of points) assert.equal(alternate[(x + side * y) * 4 + 2], 255)
    for (let i = 1; i < 40; i++) tick()
    const pixels = presenter.readPixels()
    for (const [x, y] of points) assert.equal(pixels[(x + side * y) * 4], 255)
    presenter.takeGpuFrameTimes()
    submissions = 0
    const cpu = [], prepare = []
    for (let i = 0; i < frames; i++) {
      tick()
      cpu.push(latest.frameTimeMs)
      prepare.push(latest.prepareTimeMs)
    }
    presenter.readPixels()
    const gpu = Array.from(presenter.takeGpuFrameTimes() ?? [])
    assert.equal(submissions, frames)
    const rects = latest.dirtyRects ?? [latest.dirtyRect ?? { width: side, height: side }]
    const us = (values: number[]) => values.length ? +(median(values) * 1000).toFixed(3) : null
    console.log(JSON.stringify({ name, layers, frames, submissions, regions: rects.length,
      area: rects.reduce((n, r) => n + r.width * r.height, 0), full: !latest.dirtyRect,
      prepareUs: us(prepare), cpuUs: us(cpu), gpuUs: us(gpu), gpuSamples: gpu.length }))
  } finally { scene.dispose() }
}
