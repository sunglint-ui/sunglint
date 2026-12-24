// bun packages/perf/bench/store-selectors.ts [checkout] [fields] [samples]
// Measure compiled Store selectors through synchronous bindings. Compilation and mount happen before timing.
import { strict as assert } from "node:assert"
import { resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { median, quantile } from "../src/stats"

const checkout = resolve(process.argv[2] ?? ".")
const count = Number(process.argv[3] ?? 2048)
const samples = Number(process.argv[4] ?? 280)
assert(Number.isSafeInteger(count) && count > 0 && Number.isSafeInteger(samples) && samples > 0)
const moduleUrl = (path: string) => pathToFileURL(resolve(checkout, "packages", path)).href
const ui: typeof import("../../ui/src") = await import(moduleUrl("ui/src/index.ts"))
const runtime: typeof import("../../ui/src/compiler-runtime") = await import(moduleUrl("ui/src/compiler-runtime.ts"))
const { FineTree, createComponent }: typeof import("../../ui/src/host") = await import(moduleUrl("ui/src/host.ts"))
const { compileLiveTsx }: typeof import("../../compiler/src/browser") = await import(moduleUrl("compiler/src/browser.ts"))

const keys = Array.from({ length: count }, (_, i) => `row${i}`)
const projections = keys.map(key => `store => useStore(store, s => s[${JSON.stringify(key)}])`)
const compiled = compileLiveTsx(`
  import { Rect, useStore, createRenderEffect } from "@sunglint/ui"
  const projects = [${projections.join(",")}]
  export default function Bench(props) {
    for (const project of projects) {
      const field = (props.shared ? projects[0] : project)(props.store)
      createRenderEffect(() => props.record(field()))
    }
    return <Rect />
  }
`, { filename: "store-benchmark.tsx" })
if (!compiled.ok) throw new Error(compiled.diagnostics.map(d => d.message).join("\n"))
const loaded = compiled.evaluate(id => id === "@sunglint/ui" ? ui : id === "@sunglint/ui/compiler-runtime" ? runtime : undefined)
if (!loaded.ok) throw new Error(loaded.diagnostic.message)
assert(loaded.component)
const View = loaded.component as (props: Record<string, unknown>) => import("../../ui/src").Child

const warmup = 120
for (const mode of ["single", "fanout", "all"] as const) {
  const tree = new FineTree()
  const store = ui.createStore<Record<string, number>>(Object.fromEntries(keys.map(key => [key, 0])))
  const build: number[] = [], write: number[] = [], flush: number[] = [], total: number[] = []
  let calls = 0, sum = 0
  try {
    tree.mount(() => createComponent(View, { store, shared: mode === "fanout", record(value: number) { calls++; sum += value } }))
    for (let tick = 1; tick <= warmup + samples; tick++) {
      calls = sum = 0
      const start = performance.now()
      const patch: Record<string, number> = {}
      if (mode === "single") patch[keys[tick % count]] = tick
      else if (mode === "fanout") patch[keys[0]] = tick
      else for (const key of keys) patch[key] = tick
      const built = performance.now()
      const marked = ui.batch(() => { store.setState(patch); return performance.now() })
      const end = performance.now()
      assert.equal(calls, mode === "single" ? 1 : count)
      assert.equal(sum, tick * calls)
      if (tick > warmup) {
        build.push(built - start)
        write.push(marked - built)
        flush.push(end - marked)
        total.push(end - start)
      }
    }
  } finally { tree.dispose() }
  console.log(JSON.stringify({ mode, fields: count, samples, callbacksPerWrite: calls,
    patchMs: median(build), writeAndNotifyMs: median(write), bindingsMs: median(flush),
    totalMs: median(total), p90Ms: quantile(total, 0.9) }))
}
