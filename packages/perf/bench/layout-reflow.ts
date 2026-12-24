// bun packages/perf/bench/layout-reflow.ts [checkout] [samples] [side] [changes] [8|14]
// Supply side, changes and starting width for one cold mount and heap delta per process.
// Use the same driver on both checkouts. Includes frame scheduling, table flush and a CPU compositor plan.
import { strict as assert } from "node:assert"
import { resolve } from "node:path"
import { pathToFileURL } from "node:url"
import type { FrameStats, HostNode } from "../../ui/src/host"
import { median } from "../src/stats"

const checkout = resolve(process.argv[2] ?? ".")
const samples = Number(process.argv[3] ?? 9)
const isolated = process.argv[6] === undefined ? undefined : Number(process.argv[6])
assert(isolated === undefined || isolated === 8 || isolated === 14)
assert(Number.isSafeInteger(samples) && samples > 0)
const source = (path: string) => pathToFileURL(resolve(checkout, "packages/ui", path)).href
const { fallbackTheme, signal }: typeof import("../../ui/src") = await import(source("src/index.ts"))
const { createScene, Compositor, FineTree }: typeof import("../../ui/src/host") = await import(source("src/host.ts"))
const { append, bindProp, createHost }: typeof import("../../ui/src/compiler-runtime") = await import(source("src/compiler-runtime.ts"))
const { manualFrames, noInput, noResources, tablePresenter }: typeof import("../../ui/test/harness") = await import(source("test/harness.ts"))

function fixture(side: number, changes: number, from: number, to: number) {
  const size = side * 12
  const target = { width: size, height: size, pixelWidth: size, pixelHeight: size, scale: 1 }
  const clock = manualFrames()
  const tree = new FineTree()
  const compositor = new Compositor()
  const width = signal(from)
  let nodes!: HostNode[]
  let now = 0, frames = 0, roots = 0, rects = 0, scanned = 0
  function count(frame: FrameStats) {
    frames++
    roots += frame.layoutPasses
    rects += frame.rectWrites
    scanned += frame.batchItemsScanned
  }
  const scene = createScene({
    ...noResources, viewTree: tree, theme: signal(fallbackTheme), viewport: () => target,
    requestFrame: clock.requestFrame, connectInput: noInput,
    presenter: tablePresenter(frame => compositor.plan(frame.batches, target).commit(), true),
    onFrame: count, onError(error) { throw error },
  })
  Bun.gc(true)
  const before = process.memoryUsage().heapUsed
  const mounted = performance.now()
  scene.update(() => {
    const grid = createHost("grid", { columns: Array(side).fill(12), rows: Array(side).fill(12) })
    nodes = Array.from({ length: side * side }, (_, i) => {
      const node = createHost("rect", { width: i < changes ? from : 8, height: 8, style: { fill: i ? "text" : "accent" } })
      if (i < changes) bindProp(node, "width", width.get)
      return node
    })
    append(grid, nodes)
    return grid
  })
  clock.run(now)
  const mountMs = performance.now() - mounted
  Bun.gc(true)
  const heapBytes = process.memoryUsage().heapUsed - before
  assert.equal(frames, 1)
  const write = (value: number) => {
    width.set(value)
    clock.run(now += 16)
  }
  const versions = nodes.map(node => (node as { layoutVersion?: number }).layoutVersion)
  write(to)
  assert.equal(nodes[0].bounds.width, Math.min(12, to))
  const placements = nodes.filter((node, i) => (node as { layoutVersion?: number }).layoutVersion !== versions[i]).length
  write(from)
  const times: number[] = []
  const idle: number[] = []
  const countPerSample = changes === 1 ? 96 : 8
  return {
    measure(round: number) {
      frames = roots = rects = scanned = 0
      const unchanged = performance.now()
      for (let i = 0; i < 1024; i++) write(from)
      if (round >= 0) idle.push((performance.now() - unchanged) * 1000 / 1024)
      assert.equal(frames, 0)
      const start = performance.now()
      for (let i = 0; i < countPerSample; i++) write(i % 2 ? from : to)
      if (round >= 0) times.push((performance.now() - start) * 1000 / countPerSample)
      assert.equal(nodes[0].bounds.width, Math.min(12, from))
      if (from < 12) assert.equal(frames, countPerSample)
    },
    report() {
      console.log(JSON.stringify({
        cells: nodes.length, changes, from, to, us: +median(times).toFixed(3), idleUs: +median(idle).toFixed(3),
        mountMs: +mountMs.toFixed(2), heapMiB: isolated ? +(heapBytes / 2 ** 20).toFixed(2) : undefined, placements,
        frames: frames / countPerSample, roots: roots / countPerSample, rects: rects / countPerSample,
        scanned: scanned / countPerSample,
      }))
      scene.dispose()
    },
  }
}

for (const side of process.argv[4] ? [Number(process.argv[4])] : [32, 64]) {
  assert(Number.isSafeInteger(side) && side > 0)
  for (const changes of process.argv[5] ? [Number(process.argv[5])] : [1, side * side]) {
    assert(Number.isSafeInteger(changes) && changes > 0 && changes <= side * side)
    const cases = (isolated ? [isolated] : [14, 8]).map(from => fixture(side, changes, from, from === 14 ? 13 : 10))
    for (let round = -4; round < samples; round++) {
      for (const item of cases) item.measure(round)
      cases.reverse()
    }
    for (const item of cases) item.report()
  }
}
