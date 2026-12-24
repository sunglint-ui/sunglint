// bun packages/perf/bench/exit-settlement.ts [checkout] [rows] [samples] [tree|metal]
import { strict as assert } from "node:assert"
import { createHash } from "node:crypto"
import { resolve } from "node:path"
import { pathToFileURL } from "node:url"

const checkout = resolve(process.argv[2] ?? ".")
const rows = Number(process.argv[3] ?? 2048)
const samples = Number(process.argv[4] ?? 7)
const backend = process.argv[5] ?? "tree"
assert(Number.isSafeInteger(rows) && rows >= 2 && Number.isSafeInteger(samples) && samples > 0)
assert(backend === "tree" || backend === "metal")
const source = (path: string) => pathToFileURL(resolve(checkout, "packages", path)).href
const { FineTree, For, Index, createHost }: typeof import("../../ui/src/runtime/fine-tree") = await import(source("ui/src/runtime/fine-tree.ts"))
const { createSignal, onCleanup }: typeof import("../../ui/src/runtime/reactive") = await import(source("ui/src/runtime/reactive.ts"))
const native: typeof import("../src/harness") | undefined = backend === "metal" ? await import(source("perf/src/harness.ts")) : undefined
const initial = Array.from({ length: rows }, (_, i) => i)
const transition = { exit: { opacity: 0 }, animation: { durationMs: 20 } }
const size = { width: 64, height: 64, scale: 1 }

for (const kind of ["For", "Index"] as const) {
  const times: number[] = []
  let pixelHash: string | undefined
  for (let round = -2; round < samples; round++) {
    const [items, setItems] = createSignal(initial)
    let released = 0
    const row = (id: number) => {
      onCleanup(() => { released++ })
      return createHost("rect", { id, width: 32, height: 2, style: { fill: "#ffffff" }, transition })
    }
    const view = () => kind === "For"
      ? For({ get each() { return items() }, children: row })
      : Index({ get each() { return items() }, children: value => row(value()) })
    let elapsed: number
    if (native) {
      const harness = new native.Harness(size)
      try {
        harness.mount(view)
        harness.tick()
        setItems([initial[0]])
        harness.tick()
        harness.tick()
        harness.drainGpuTimes()
        assert.equal(released, 0)
        const start = performance.now()
        harness.tick()
        elapsed = performance.now() - start
        assert.equal(released, rows - 1)
        const pixels = harness.presenter.readPixels()
        assert.deepEqual([...pixels.subarray(0, 4)], [255, 255, 255, 255])
        assert.notDeepEqual([...pixels.subarray(3 * size.width * 4, 3 * size.width * 4 + 4)], [255, 255, 255, 255])
        const hash = createHash("sha256").update(pixels).digest("hex")
        pixelHash ??= hash
        assert.equal(hash, pixelHash)
      } finally { harness.dispose() }
    } else {
      const tree = new FineTree()
      try {
        tree.mount(view)
        const survivor = tree.root.children[0]
        setItems([initial[0]])
        tree.updateTransitions(0)
        assert.equal(tree.root.children.length, rows)
        const start = performance.now()
        tree.updateTransitions(21)
        const children = tree.root.children
        const layout = tree.root.layoutChildren
        elapsed = performance.now() - start
        assert.equal(children.length, 1)
        assert.equal(children[0], survivor)
        assert.equal(layout, children)
        assert.equal(released, rows - 1)
      } finally { tree.dispose() }
    }
    assert.equal(released, rows)
    if (round >= 0) times.push(elapsed)
  }
  times.sort((a, b) => a - b)
  console.log(JSON.stringify({ kind, backend, rows, medianMs: times[Math.floor(samples / 2)], samplesMs: times, pixelHash }))
}
