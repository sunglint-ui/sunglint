// bun packages/perf/bench/geometry.ts [checkout] [samples] [side] [counts]
// The same driver loads each checkout's runtime, presenter and compositor. A single side isolates cold mount.
import { strict as assert } from "node:assert"
import { resolve } from "node:path"
import { pathToFileURL } from "node:url"
import type { Bounds, ViewHost } from "../../ui/src"
import type { AccessibilityNode } from "../../ui/src/host"
import { median } from "../src/stats"

const checkout = resolve(process.argv[2] ?? ".")
const samples = Number(process.argv[3] ?? 11)
assert(Number.isSafeInteger(samples) && samples > 0)
const source = (path: string) => pathToFileURL(resolve(checkout, "packages/ui", path)).href
const { signal, Grid, Rect }: typeof import("../../ui/src") = await import(source("src/index.ts"))
const { createScene, Compositor, FineTree }: typeof import("../../ui/src/host") = await import(source("src/host.ts"))
const { manualFrames, noInput, noResources, noop, unexpected, tablePresenter }: typeof import("../../ui/test/harness") =
  await import(source("test/harness.ts"))

// Keep instrumentation out of the timed processes, including JIT warmup.
const counts = process.argv[5] === "counts"
let projected = 0
if (counts) {
  const { AccessibilityTree } = await import(source("src/runtime/accessibility.ts"))
  const proto = AccessibilityTree.prototype
  const project = proto.project
  proto.project = function (...args: unknown[]) { projected++; return project.apply(this, args) }
}

function measure(side: number) {
  const cells = side * side
  const tree = new FineTree()
  const compositor = new Compositor()
  const clock = manualFrames()
  const target = { width: side * 12, height: side * 12, pixelWidth: side * 12, pixelHeight: side * 12, scale: 1 }
  const shift = signal(0), all = signal(0), width = signal(14)
  let now = 0, repositioned = 0, descriptions = 0, publications = 0, frames = 0
  let latest: readonly AccessibilityNode[] = []
  const boxes: Bounds[] = []
  const scene = createScene({
    ...noResources, viewTree: tree, viewport: () => target, requestFrame: clock.requestFrame,
    connectInput: () => ({ ...noInput(), viewHost: (_, bounds, transform) => ({
      text: noResources.text, clientBounds: bounds, toClientBounds: transform, isFocused: () => true, registerFocus: unexpected,
    }) }),
    presenter: tablePresenter(frame => compositor.plan(frame.batches, target).commit(), true),
    onAccessibility(nodes) { latest = nodes; publications++ },
    onFrame() { frames++ }, onError(error) { throw error },
  })
  try {
    Bun.gc(true)
    const heap = process.memoryUsage().heapUsed
    const mount = performance.now()
    scene.update(() => Grid({
      columns: Array(side).fill(12), rows: Array(side).fill(12), transform: { translateY: all },
      children: Array.from({ length: cells }, (_, i) => Rect({
        width: i === 1 ? width : 8, height: 8, style: { fill: "accent" },
        transform: i ? undefined : { translateX: shift },
        connect: (host: ViewHost) => ({
          reposition() { boxes[i] = host.clientBounds(); repositioned++ }, dispose: noop,
        }),
        accessibility() { descriptions++; return { role: "text", label: String(i) } },
      })),
    }))
    clock.run(now)
    const mountMs = +(performance.now() - mount).toFixed(3)
    Bun.gc(true)
    const heapMiB = +((process.memoryUsage().heapUsed - heap) / 2 ** 20).toFixed(3)
    assert.equal(latest.length, cells)
    assert.equal(repositioned, cells)
    function run(name: string, input: typeof shift, from: number, to: number, repeats: number) {
      function write(value: number) {
        input.set(value)
        clock.run(now += 16)
      }
      write(from)
      projected = repositioned = descriptions = publications = frames = 0
      write(to)
      const work = { repositioned, descriptions, publications, frames }
      assert.deepEqual(boxes[0], latest[0].bounds)
      assert.deepEqual(boxes[1], latest[1].bounds)
      assert.deepEqual(boxes.at(-1), latest.at(-1)!.bounds)
      if (counts) return { name, projected, ...work }
      write(from)
      const timings: number[] = []
      for (let round = -5; round < samples; round++) {
        const start = performance.now()
        for (let i = 0; i < repeats; i++) write(i % 2 ? from : to)
        if (round >= 0) timings.push((performance.now() - start) * 1000 / repeats)
      }
      return { name, us: +median(timings).toFixed(3), ...work }
    }
    const results = [
      run("same", width, 14, 14, 1024), run("clamped", width, 14, 13, 128),
      run("resize", width, 8, 10, 64), run("translate", shift, 0, 2, 32), run("all", all, 0, 2, 12),
    ]
    console.log(JSON.stringify({ cells, mountMs, heapMiB, results }))
  } finally { scene.dispose() }
}

for (const side of process.argv[4] ? [Number(process.argv[4])] : [32, 64]) {
  assert(Number.isSafeInteger(side) && side > 1)
  measure(side)
}
