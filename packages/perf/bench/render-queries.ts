// bun packages/perf/bench/render-queries.ts [checkout] [rows] [samples]
import { strict as assert } from "node:assert"
import { resolve } from "node:path"
import { pathToFileURL } from "node:url"
import type { Batch, RenderFrame } from "../../ui/src/render/presenter"
import { median } from "../src/stats"

const checkout = resolve(process.argv[2] ?? ".")
const count = Number(process.argv[3] ?? 4096)
const samples = Number(process.argv[4] ?? 9)
assert(Number.isSafeInteger(count) && count >= 2 && Number.isSafeInteger(samples) && samples > 0)
const source = (path: string) => pathToFileURL(resolve(checkout, "packages/ui", path)).href
const { Col, Rect, signal }: typeof import("../../ui/src") = await import(source("src/index.ts"))
const { createPointerScene, manualFrames, noInput, noResources, tablePresenter }: typeof import("../../ui/test/harness") = await import(source("test/harness.ts"))
const { createScene }: typeof import("../../ui/src/host") = await import(source("src/host.ts"))
const { DamageTracker }: typeof import("../../ui/src/render/damage") = await import(source("src/render/damage.ts"))
const { publishBatches }: typeof import("../../ui/src/render/compositor") = await import(source("src/render/compositor.ts"))

function measure(name: string, repetitions: number, run: (i: number) => void) {
  const times: number[] = []
  for (let round = -2; round < samples; round++) {
    const start = performance.now()
    for (let i = 0; i < repetitions; i++) run(i)
    if (round >= 0) times.push((performance.now() - start) * 1000 / repetitions)
  }
  console.log(JSON.stringify({ name, rows: count, samples, medianUs: median(times) }))
}

const app = createPointerScene(32, count)
let selected = -1
try {
  app.scene.update(() => Col({ width: 32, children: Array.from({ length: count }, (_, id) =>
    Rect({ id, width: 32, height: 1, onClick() {}, onContextMenu() { selected = id } })) }))
  app.tick(0)
  const points = Array.from({ length: 512 }, (_, i) => ({ x: 4, y: (i * 1543) % count + 0.5 }))
  measure("context-menu", points.length, i => {
    assert(app.interaction.contextMenuAt(points[i]))
    assert.equal(selected, Math.floor(points[i].y))
  })
  measure("pointer", points.length, i => {
    assert.equal(app.interaction.hitTest(points[i])?.id, Math.floor(points[i].y))
  })
} finally { app.dispose() }

const tracker = new DamageTracker()
const viewport = { width: 100, height: 100 }
const batches = publishBatches(Array.from({ length: count }, (_, start) => ({ start, count: 1, shader: start % 2 })))
tracker.take(viewport, batches)
const rect = { x: 1, y: 2, width: 3, height: 4 }
measure("partial-damage", 8192, () => {
  tracker.markRect(rect)
  assert.equal(tracker.take(viewport, batches)?.width, rect.width)
})

const clock = manualFrames()
const fill = signal<"#cc3344" | "#77dd99">("#cc3344")
let submitted = 0
const scene = createScene({
  ...noResources, viewport: () => ({ width: 32, height: count, scale: 1 }),
  requestFrame: clock.requestFrame, connectInput: noInput, onError(error) { throw error },
  presenter: tablePresenter(frame => {
    assert.equal(frame.batches.length, count)
    if (submitted++) assert.equal(frame.dirtyRect?.height, 1)
  }, true),
})
try {
  scene.update(() => Col({ width: 32, children: Array.from({ length: count }, (_, row) =>
    Col({ width: 32, height: 1, clip: true, children: Rect({
      width: 32, height: 1, style: { fill: row === 0 ? fill : "#cc3344" },
    }) })) }))
  clock.run(0)
  let time = 0
  measure("one-row-frame", 256, i => {
    fill.set(i % 2 ? "#cc3344" : "#77dd99")
    assert(clock.pending)
    clock.run(time += 16)
  })
  assert.equal(submitted, 1 + 256 * (samples + 2))
} finally { scene.dispose() }

const { NativePresenter }: typeof import("../../native/src/gpu/native-presenter") =
  await import(pathToFileURL(resolve(checkout, "packages/native/src/gpu/native-presenter.ts")).href)
const unused = (): never => { throw new Error("Unexpected host operation") }
const table = { byteLength: count * 32, flush: () => 0 }
const frame: Omit<RenderFrame, "batches"> = { size: { width: 16, height: count }, scale: 1, clearColor: [0, 0, 0, 1],
  tables: { order: table, instances: table, rects: table, anchors: table, uniforms: table } }
let sharedWords: Uint32Array | undefined
for (const shape of ["shared", "distinct-equal", "rows"] as const) {
  let words: Uint32Array = new Uint32Array(0)
  const presenter = new NativePresenter({
    deviceName: "CPU command benchmark", maxTextureDimension2D: count + 16,
    render(_view, _buffers, _ranges, _bytes, draws) { words = draws; return true },
    readPixels: unused, uploadTexture: unused, renderVectorTexture: unused, releaseTexture: unused, dispose() {},
  }, unused)
  try {
    const clip = { bounds: { x: 0, y: 0, width: 16, height: count } }
    const batches = Array.from({ length: count }, (_, i) => ({
      start: count - i - 1, count: 1,
      clip: shape === "shared" ? clip : { bounds: shape === "rows" ? { x: 0, y: i, width: 16, height: 1 } : { ...clip.bounds } },
    }))
    const versions = [publishBatches(batches), publishBatches(batches.slice())]
    const submit = (batches: readonly Batch[]) => assert.equal(presenter.render({ ...frame, batches })?.drawCalls, count)
    measure(`native-warm-${shape}`, 128, () => submit(versions[0]))
    measure(`native-repack-${shape}`, 10, i => submit(versions[i % 2]))
    measure(`native-new-publication-${shape}`, 10, () => submit(publishBatches(batches.slice())))
    assert.equal(words.length, count * 8)
    if (shape === "shared") sharedWords = words.slice()
    if (shape === "distinct-equal") assert.deepEqual(words, sharedWords)
  } finally { presenter.dispose() }
}
