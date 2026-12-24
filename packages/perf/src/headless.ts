// Headless CPU benchmark: runs every perf scene through the real scene pipeline (reactivity, layout, paint, batching,
// table writes) with the headless text and presenter from @sunglint/testing, so it runs on any OS without Metal.
// It measures the framework's own CPU time per frame, not GPU or native text costs.
//
//   bun src/headless.ts                 # every scene
//   bun src/headless.ts list-scroll     # some scenes
//   bun src/headless.ts --json out.json # also save the results
//   bun src/headless.ts --hash          # print a digest of every scene's drawn frames, to check output is unchanged
import { createHash } from "node:crypto"
import { writeFileSync } from "node:fs"
import type { Child } from "@sunglint/ui"
import { createScene, type RenderFrame, type ScenePresenter } from "@sunglint/ui/host"
import { darkTheme } from "@sunglint/tailwind"
import { HeadlessInput } from "../../testing/src/input"
import { headlessResources } from "../../testing/src/resources"
import { headlessText } from "../../testing/src/text"
import type { Harness, Viewport } from "./harness"
import { defaultViewport, scenes, type Scene } from "./scenes"

const noopWrite = () => {}
const warmupFrames = 60
const rounds = Number(process.env.ROUNDS ?? 8)
const framesPerRound = 40
const mountRepeats = Number(process.env.MOUNTS ?? 7)

function tableBytes(table: RenderFrame["tables"]["order"], hash: ReturnType<typeof createHash>) {
  table.flush((data, byteOffset, byteLength) => { hash.update(new Uint8Array(data, byteOffset, byteLength)) }, true)
}

function digest(frame: RenderFrame, hash: ReturnType<typeof createHash>) {
  const { order, instances, rects, anchors, uniforms } = frame.tables
  hash.update(JSON.stringify({
    size: frame.size, scale: frame.scale, clear: [...frame.clearColor],
    batches: frame.batches.map(b => [b.start, b.count, b.texture, b.shader, b.clip?.bounds, Boolean(b.composition),
      b.backdrop?.sigma, b.custom?.passKind]),
  }))
  for (const table of [order, instances, rects, anchors, uniforms]) if (table) tableBytes(table, hash)
}

function mountScene(scene: Scene, onRender?: (frame: RenderFrame) => void) {
  let viewport: Viewport = scene.viewport ?? defaultViewport
  let pending: ((now: number) => void) | undefined
  let now = 0
  const resources = headlessResources()
  const presenter: ScenePresenter = {
    render(frame) {
      if (onRender) onRender(frame)
      else for (const table of Object.values(frame.tables)) table?.flush(noopWrite)
      return resources.presenter.render(frame)
    },
    dispose() {},
  }
  const mounted = createScene({
    ...resources, presenter, text: headlessText, theme: { get: () => darkTheme },
    viewport: () => viewport,
    requestFrame(callback) {
      pending = callback
      return () => { if (pending === callback) pending = undefined }
    },
    connectInput: interaction => new HeadlessInput(interaction, () => viewport, headlessText, () => {}),
    onError(error) { throw error },
  })
  const harness = {
    resize(next: Viewport) {
      viewport = next
      mounted.requestFrame()
    },
  } as unknown as Harness
  const tick = () => {
    const callback = pending
    if (!callback) throw new Error(`${scene.name}: the step scheduled no frame.`)
    pending = undefined
    now += 1000 / 60
    callback(now)
  }
  const run: { view: () => Child; step(frame: number): void } = scene.setup(harness)
  return { mounted, run, tick }
}

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[sorted.length >> 1]
}

/** Mount the scene and render its first frame several times; the median is the mount cost. */
function mountCost(scene: Scene): number {
  const times: number[] = []
  for (let i = 0; i < mountRepeats; i++) {
    const start = performance.now()
    const { mounted, run, tick } = mountScene(scene)
    mounted.update(run.view)
    tick()
    times.push(performance.now() - start)
    mounted.dispose()
  }
  return median(times)
}

function bench(scene: Scene) {
  const mountMs = mountCost(scene)
  const { mounted, run, tick } = mountScene(scene)
  mounted.update(run.view)
  tick()
  let frame = 0
  for (let i = 0; i < warmupFrames; i++) { run.step(frame++); tick() }
  const roundMedians: number[] = []
  for (let round = 0; round < rounds; round++) {
    const times: number[] = []
    for (let i = 0; i < framesPerRound; i++) {
      const start = performance.now()
      run.step(frame++)
      tick()
      times.push(performance.now() - start)
    }
    roundMedians.push(median(times))
  }
  mounted.dispose()
  return { mountMs, frameMs: median(roundMedians), min: Math.min(...roundMedians), max: Math.max(...roundMedians) }
}

function hashScene(scene: Scene): string {
  const hash = createHash("sha256")
  const { mounted, run, tick } = mountScene(scene, frame => digest(frame, hash))
  try {
    mounted.update(run.view)
    tick()
    for (let frame = 0; frame < 30; frame++) { run.step(frame); tick() }
  } finally {
    mounted.dispose()
  }
  return hash.digest("hex").slice(0, 16)
}

const args = process.argv.slice(2)
const jsonAt = args.indexOf("--json")
const jsonPath = jsonAt >= 0 ? args[jsonAt + 1] : undefined
const wantHash = args.includes("--hash")
const names = args.filter((arg, index) => !arg.startsWith("--") && (jsonAt < 0 || index !== jsonAt + 1))
const selected = names.length ? scenes.filter(scene => names.includes(scene.name)) : scenes

const results: Record<string, unknown> = {}
for (const scene of selected) {
  if (wantHash) {
    const digest = hashScene(scene)
    results[scene.name] = digest
    console.log(`${scene.name.padEnd(24)} ${digest}`)
    continue
  }
  const result = bench(scene)
  results[scene.name] = result
  console.log(`${scene.name.padEnd(24)} frame ${result.frameMs.toFixed(3).padStart(8)} ms  ` +
    `[${result.min.toFixed(3)}–${result.max.toFixed(3)}]  mount ${result.mountMs.toFixed(1).padStart(7)} ms`)
}
if (jsonPath) writeFileSync(jsonPath, JSON.stringify(results, null, 2))
