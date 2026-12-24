// bun packages/perf/bench/presentation.ts [checkout] [samples] [side] [changes]
// Supply a single grid size and change count for heap measurements in a fresh process.
import { strict as assert } from "node:assert"
import { resolve } from "node:path"
import { pathToFileURL } from "node:url"
import type { CompositeFrame, FrameStats } from "../../ui/src/host"
import { median } from "../src/stats"

const checkout = resolve(process.argv[2] ?? ".")
const samples = Number(process.argv[3] ?? 7)
assert(Number.isSafeInteger(samples) && samples > 0)
const source = (path: string) => pathToFileURL(resolve(checkout, "packages/ui", path)).href
const { fallbackTheme, signal }: typeof import("../../ui/src") = await import(source("src/index.ts"))
const { createScene, Compositor, FineTree, isComposite }: typeof import("../../ui/src/host") = await import(source("src/host.ts"))
const { append, bindProp, createHost }: typeof import("../../ui/src/compiler-runtime") = await import(source("src/compiler-runtime.ts"))
const { manualFrames, noInput, noResources, tablePresenter }: typeof import("../../ui/test/harness") = await import(source("test/harness.ts"))

function fixture(side: number, changes: number, input: "binding" | "source") {
  const size = side * 12
  const target = { width: size, height: size, pixelWidth: size, pixelHeight: size, scale: 1 }
  const clock = manualFrames()
  const tree = new FineTree()
  const compositor = new Compositor()
  const alpha = signal(0.8)
  let plan!: CompositeFrame, stats!: FrameStats
  let now = 0, frames = 0
  const scene = createScene({
    ...noResources, viewTree: tree, theme: signal(fallbackTheme), viewport: () => target,
    requestFrame: clock.requestFrame, connectInput: noInput,
    presenter: tablePresenter(frame => {
      plan = compositor.plan(frame.batches, target)
      plan.commit()
      frames++
    }, true),
    onFrame: frame => { stats = frame }, onError(error) { throw error },
  })
  function write(value: number) {
    alpha.set(value)
    clock.run(now += 16)
  }
  Bun.gc(true)
  const before = process.memoryUsage().heapUsed
  const start = performance.now()
  scene.update(() => {
    const grid = createHost("grid", { columns: Array(side).fill(12), rows: Array(side).fill(12) })
    append(grid, Array.from({ length: side * side }, (_, i) => {
      const props = { width: 8, height: 8, style: { fill: i ? "text" : "accent" } }
      const node = createHost("rect", i >= changes ? props : { ...props, opacity: input === "binding" ? 0.8 : alpha })
      if (i < changes && input === "binding") bindProp(node, "opacity", alpha.get)
      return node
    }))
    return grid
  })
  clock.run(now)
  const mountMs = performance.now() - start
  Bun.gc(true)
  const heapBytes = process.memoryUsage().heapUsed - before
  assert.equal(frames, 1)
  write(0.6)
  const passes = plan.commands.filter(isComposite)
  assert.equal(passes.length, changes)
  for (const pass of passes) {
    assert.equal(pass.scope.opacity, 0.6)
    assert.equal(pass.capture, false)
    const bounds = pass.scope.measure!()!
    assert.equal(bounds.width, 8)
    assert.equal(bounds.height, 8)
  }
  const { layoutPasses, drawCallbacks, orderWrites, instanceWrites, rectWrites, anchorWrites, batchItemsArranged, batchItemsScanned } = stats
  assert.equal(layoutPasses + drawCallbacks + orderWrites + instanceWrites + rectWrites + anchorWrites, 0)
  write(0.8)
  return {
    input, mountMs, heapBytes, batchItemsArranged, batchItemsScanned,
    measure(count: number, idle: boolean) {
      const before = frames
      const start = performance.now()
      for (let i = 0; i < count; i++) write(idle || i % 2 ? 0.8 : 0.6)
      const us = (performance.now() - start) * 1000 / count
      assert.equal(frames - before, idle ? 0 : count)
      assert.equal(plan.commands.find(isComposite)?.scope.opacity, 0.8)
      return us
    },
    dispose: () => scene.dispose(),
  }
}

function compare(side: number, changes: number) {
  const cells = side * side
  const count = changes === 1 ? 128 : 4
  const runs = (["binding", "source"] as const).map(input => ({
    ...fixture(side, changes, input), idle: [] as number[], times: [] as number[],
  }))
  try {
    for (let round = -4; round < samples; round++) {
      runs.reverse()
      for (const run of runs) {
        const idle = run.measure(1024, true)
        const time = run.measure(count, false)
        if (round >= 0) { run.idle.push(idle); run.times.push(time) }
      }
    }
    for (const { input, mountMs, heapBytes, idle, times, batchItemsArranged, batchItemsScanned } of runs) {
      console.log(JSON.stringify({ cells, changes, input, samples, mountMs, heapBytes, idleUs: median(idle), frameUs: median(times),
        batchItemsArranged, batchItemsScanned }))
    }
  } finally { for (const run of runs) run.dispose() }
}

for (const side of process.argv[4] ? [Number(process.argv[4])] : [32, 64]) {
  assert(Number.isSafeInteger(side) && side > 0)
  for (const changes of process.argv[5] ? [Number(process.argv[5])] : [1, side * side]) {
    assert(Number.isSafeInteger(changes) && changes > 0 && changes <= side * side)
    compare(side, changes)
  }
}
