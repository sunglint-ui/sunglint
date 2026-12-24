// bun packages/perf/bench/finetree.ts [checkout] [rows] [samples]
// Time the synchronous public For update, including disposal and host projection.
import { strict as assert } from "node:assert"
import { resolve } from "node:path"
import { pathToFileURL } from "node:url"

const checkout = resolve(process.argv[2] ?? ".")
const count = Number(process.argv[3] ?? 8192)
const samples = Number(process.argv[4] ?? 7)
assert(Number.isSafeInteger(count) && count >= 2 && Number.isSafeInteger(samples) && samples > 0)
const source = (file: string) => pathToFileURL(resolve(checkout, "packages/ui/src/runtime", file)).href
const { FineTree, For, createHost }: typeof import("../../ui/src/runtime/fine-tree") = await import(source("fine-tree.ts"))
const { createSignal, onCleanup }: typeof import("../../ui/src/runtime/reactive") = await import(source("reactive.ts"))
const initial = Array.from({ length: count }, (_, index) => index)
const updates = {
  "retain-last": initial.slice(-1),
  "append-one": [...initial, count],
  "same-keys": initial.slice(),
  reverse: initial.slice().reverse(),
}

for (const [operation, next] of Object.entries(updates)) {
  const times: number[] = []
  for (let round = -2; round < samples; round++) {
    const tree = new FineTree()
    const [rows, setRows] = createSignal(initial)
    let mounted = 0
    let cleaned = 0
    tree.mount(() => For({
      get each() { return rows() },
      children(id) {
        mounted++
        onCleanup(() => { cleaned++ })
        return createHost("rect", { id: String(id) })
      },
    }))
    const originalLast = tree.root.children[count - 1]
    const start = performance.now()
    setRows(next)
    const elapsed = performance.now() - start
    assert.deepEqual(tree.root.children.map(node => Number(node.spec.props.id)), next)
    assert.equal(tree.root.children[next.indexOf(count - 1)], originalLast)
    assert.equal(mounted, Math.max(count, next.length))
    assert.equal(cleaned, mounted - next.length)
    tree.dispose()
    assert.equal(cleaned, mounted)
    if (round >= 0) times.push(elapsed)
  }
  times.sort((a, b) => a - b)
  console.log(JSON.stringify({ operation, rows: count, medianMs: times[Math.floor(samples / 2)], samplesMs: times }))
}
