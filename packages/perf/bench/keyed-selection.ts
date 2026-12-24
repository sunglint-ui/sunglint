// Run the same dashboard through both compiler paths. Only the reference uses a
// custom helper module, resolved here to the exact same implementation.
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import * as ui from "@sunglint/ui"
import * as runtime from "@sunglint/ui/compiler-runtime"
import { createComponent, isBackdrop, type RecordTable, type RenderFrame } from "@sunglint/ui/host"
import { getDefaultTailwindCompiler, transformTailwindTsx } from "@sunglint/tailwind/browser"
import { compileLiveTsx } from "../../compiler/src/browser"
import * as tw from "../../tailwind/src/runtime"
import { createHeadlessRunner } from "./headless-scene"
import { median } from "../src/stats"

const compiler = await getDefaultTailwindCompiler()
const input = readFileSync(new URL("./selection-grid.tsx", import.meta.url), "utf8")
const source = transformTailwindTsx(input, { compiler })!
const variants = ["reference", "inferred"] as const
type Variant = typeof variants[number]
function compile(kind: Variant) {
  const compiled = compileLiveTsx(source, { helperModule: kind === "reference" ? "reference/runtime" : undefined })
  if (!compiled.ok) throw new Error(compiled.diagnostics.map(d => d.message).join("\n"))
  assert.equal(compiled.code.includes("selectKey"), kind === "inferred")
  return compiled
}
const views = { reference: compile("reference"), inferred: compile("inferred") }
const glassCards = Array.from({ length: 12 }, (_, i) => i)

function mount(kind: Variant, items: number[], audit = false) {
  let reads = 0
  const host = audit ? { ...tw, mergeTwHostProps(...args: Parameters<typeof tw.mergeTwHostProps>) {
    reads++
    return tw.mergeTwHostProps(...args)
  } } : tw
  const loaded = views[kind].evaluate(id => id === "@sunglint/ui" ? ui : id === "@sunglint/tailwind/runtime" ? host : runtime)
  if (!loaded.ok) throw new Error(loaded.diagnostic.message)
  const view = loaded.component as (props: Record<string, unknown>) => ui.Child
  let select!: (index: number) => void
  const start = performance.now()
  const app = createHeadlessRunner(() => createComponent(view, {
    items, glassCards, connect(set: typeof select) { select = set },
  }))
  const commit = (plan: typeof app.initialPlan) => {
    plan.commit()
    if (audit) assert.equal(plan.commands.filter(isBackdrop).length, glassCards.length)
    return app.frame
  }
  const initial = commit(app.initialPlan)
  const mountMs = performance.now() - start
  return {
    initial, mountMs, dispose: app.dispose,
    get reads() { return reads },
    change(index: number) {
      reads = 0
      const before = app.frames
      select(index)
      const frame = commit(app.flush())
      if (app.frames !== before + 1) throw new Error("Expected one frame per selection change")
      if (audit) assert.equal(reads, kind === "reference" ? items.length : 2)
      return frame
    },
  }
}

function bytes(table?: RecordTable) {
  let data = Buffer.alloc(0)
  table?.flush((buffer, offset, length) => { data = Buffer.from(buffer, offset, length) }, true)
  return data
}

function compare(a: RenderFrame, b: RenderFrame) {
  const batches = (frame: RenderFrame) => frame.batches.map(({ start, count, shader, texture, backdrop, clip }) =>
    [start, count, shader, texture, !!backdrop, clip?.bounds])
  assert.deepEqual(batches(a), batches(b))
  for (const name of ["order", "instances", "rects", "anchors", "uniforms"] as const) {
    assert(bytes(a.tables[name]).equals(bytes(b.tables[name])), "Different " + name + " tables")
  }
}

for (const count of [1000, 4000]) {
  const items = Array.from({ length: count }, (_, i) => i)
  const [a, b] = variants.map(kind => mount(kind, items, true))
  try {
    compare(a.initial, b.initial)
    for (let i = 1; i <= 64; i++) compare(a.change(i * 37 % count), b.change(i * 37 % count))
  } finally { a.dispose(); b.dispose() }

  const reads = { reference: a.reads, inferred: b.reads }
  const samples = () => ({ mount: [] as number[], update: [] as number[] })
  const times = { reference: samples(), inferred: samples() }
  for (let round = 0; round < 7; round++) {
    for (const kind of round % 2 ? variants : [...variants].reverse()) {
      const scene = mount(kind, items)
      try {
        times[kind].mount.push(scene.mountMs)
        for (let i = 1; i <= 40; i++) scene.change(i)
        const start = performance.now()
        for (let i = 41; i <= 200; i++) scene.change(i)
        times[kind].update.push((performance.now() - start) / 160)
      } finally { scene.dispose() }
    }
  }
  const report = (kind: Variant) => ({
    mountMs: median(times[kind].mount), frameMs: median(times[kind].update), reads: reads[kind],
  })
  const reference = report("reference"), inferred = report("inferred")
  console.log({ count, reference, inferred, speedup: reference.frameMs / inferred.frameMs })
}
