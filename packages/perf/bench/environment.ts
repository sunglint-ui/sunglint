// bun packages/perf/bench/environment.ts [checkout] [samples] [side] [paint|variants]
// Run this same driver against each checkout. Isolate one size and fixture for cold mount and heap comparisons.
import { strict as assert } from "node:assert"
import { resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { variantGrid } from "../../tailwind/test/variant-grid"
import type { Theme } from "../../ui/src"
import { median } from "../src/stats"

const checkout = resolve(process.argv[2] ?? ".")
const samples = Number(process.argv[3] ?? 17)
const fixture = process.argv[5]
assert(Number.isSafeInteger(samples) && samples > 0)
assert(!fixture || fixture === "paint" || fixture === "variants")
const source = (path: string) => pathToFileURL(resolve(checkout, "packages", path)).href
const ui: typeof import("../../ui/src") = await import(source("ui/src/index.ts"))
const host: typeof import("../../ui/src/host") = await import(source("ui/src/host.ts"))
const runtime: typeof import("../../ui/src/compiler-runtime") = await import(source("ui/src/compiler-runtime.ts"))
const { manualFrames, noInput, noResources, tablePresenter }: typeof import("../../ui/test/harness") =
  await import(source("ui/test/harness.ts"))

function mount(run: () => void) {
  Bun.gc(true)
  const heap = process.memoryUsage().heapUsed
  const start = performance.now()
  run()
  const mountMs = +(performance.now() - start).toFixed(3)
  Bun.gc(true)
  const heapMiB = +((process.memoryUsage().heapUsed - heap) / 2 ** 20).toFixed(3)
  return { mountMs, heapMiB }
}

function measure(name: string, update: (flag: boolean) => void, count: () => Record<string, number>, repeats = 32) {
  update(true)
  const work = count()
  update(false)
  const timings: number[] = []
  for (let round = -6; round < samples; round++) {
    const start = performance.now()
    for (let i = 0; i < repeats; i++) update(i % 2 === 0)
    if (round >= 0) timings.push((performance.now() - start) * 1000 / repeats)
  }
  return { name, us: +median(timings).toFixed(3), ...work }
}

function paint(side: number) {
  const clock = manualFrames()
  const tree = new host.FineTree()
  const compositor = new host.Compositor()
  const size = side * 12
  const target = { width: size, height: size, pixelWidth: size, pixelHeight: size, scale: 1 }
  const base = ui.fallbackTheme
  const theme = ui.signal(base)
  let frames = 0, instances = 0, dirty = 0, now = 0
  const scene = host.createScene({
    ...noResources, viewTree: tree, theme, viewport: () => target,
    requestFrame: clock.requestFrame, connectInput: noInput,
    presenter: tablePresenter(frame => compositor.plan(frame.batches, target).commit(), true),
    onFrame(stats) { frames++; instances = stats.instanceWrites },
    onError(error) { throw error },
  })
  try {
    const cold = mount(() => {
      scene.update(() => {
        const grid = runtime.createHost("grid", { columns: Array(side).fill(12), rows: Array(side).fill(12) })
        runtime.append(grid, Array.from({ length: side * side }, (_, i) =>
          runtime.createHost("rect", { width: 8, height: 8, style: { fill: i ? "text" : "accent" } })))
        return grid
      })
      clock.run(now)
    })
    assert.equal(frames, 1)
    function write(value: Theme) {
      frames = instances = 0
      theme.set(value)
      dirty = tree.dirtyPaint.size
      clock.run(now += 16)
    }
    const work = () => ({ dirty, frames, instances })
    const results = [measure("same", () => write(base), work, 1024)]
    for (const [name, patch] of [
      ["unused", { highlight: "#ffeedd" }], ["one", { accent: "#ffeedd" }],
      ["all", { accent: "#ffeedd", text: "#ffeecc" }],
    ] as const) {
      results.push(measure(name, flag => write({ ...base, colors: { ...base.colors, ...(flag ? patch : {}) } }), work))
    }
    return { cells: side * side, fixture: "paint", ...cold, results }
  } finally { scene.dispose() }
}

async function variants(side: number) {
  const view = await variantGrid(ui, runtime, await import(source("tailwind/src/runtime.ts")))
  const tree = new host.FineTree()
  const theme = ui.signal<Theme>({ ...ui.fallbackTheme, mode: "light" })
  const items = Array.from({ length: side * side }, (_, i) => i)
  tree.setViewportWidth(800)
  try {
    const cold = mount(() => tree.mount(() => host.createComponent(view.component, { items }), theme))
    assert.equal(view.takeReads(), items.length)
    const work = () => ({ reads: view.takeReads() })
    const same = measure("800-801", flag => tree.setViewportWidth(flag ? 801 : 800), work)
    tree.setViewportWidth(640)
    view.takeReads()
    const cross = measure("640-639", flag => tree.setViewportWidth(flag ? 639 : 640), work)
    view.takeReads()
    const mode = measure("mode", flag => theme.set({ ...ui.fallbackTheme, mode: flag ? "dark" : "light" }), work)
    return { cells: items.length, fixture: "variants", ...cold, results: [same, cross, mode] }
  } finally { tree.dispose() }
}

for (const side of process.argv[4] ? [Number(process.argv[4])] : [32, 64]) {
  assert(Number.isSafeInteger(side) && side > 0)
  if (!fixture || fixture === "paint") console.log(JSON.stringify(paint(side)))
  if (!fixture || fixture === "variants") console.log(JSON.stringify(await variants(side)))
}
