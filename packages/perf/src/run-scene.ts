// Runs one scene in this process and prints its result as a single JSON line.
// Usage: bun src/run-scene.ts <scene> <warmup frames> <rounds> <frames per round>
import type { FrameStats } from "@sunglint/ui/host"
import { defaultViewport, scenes } from "./scenes"
import { Harness } from "./harness"
import { summarize, type MetricSummary } from "./stats"

export interface SceneResult {
  scene: string
  description: string
  /** Whether the Metal presenter enables damage tracking. */
  dirtyRect: boolean
  /** Fraction of sampled layout passes executed via `SharedSceneBackend` (`NativeSceneCore`). */
  sharedLayoutRatio?: number
  viewport: { width: number; height: number; scale: number }
  rounds: number
  frames: number
  device?: string
  metrics: Partial<Record<MetricName, MetricSummary>>
  /** Problems that did not stop the run, such as missing GPU times. */
  warnings: string[]
}

/** Time metrics in milliseconds, then per-frame counts. */
export const metricNames = ["cpuMs", "totalCpuMs", "prepareMs", "submitMs", "gpuMs", "drawCalls", "drawCallbacks", "layoutPasses"] as const
export type MetricName = typeof metricNames[number]

const statFields: Record<Exclude<MetricName, "gpuMs" | "totalCpuMs">, keyof FrameStats> = {
  cpuMs: "frameTimeMs", prepareMs: "prepareTimeMs", submitMs: "submitTimeMs",
  drawCalls: "drawCalls", drawCallbacks: "drawCallbacks", layoutPasses: "layoutPasses",
}

const minimumWarmupMs = 1000

const collectGarbage = (globalThis as { Bun?: { gc(force: boolean): void } }).Bun?.gc

function run(name: string, warmup: number, roundCount: number, frames: number): SceneResult {
  const scene = scenes.find(candidate => candidate.name === name)
  if (!scene) throw new Error(`Unknown scene "${name}".`)
  const viewport = scene.viewport ?? defaultViewport
  const harness = new Harness(viewport)
  const warnings: string[] = []
  try {
    const { view, step } = scene.setup(harness)
    harness.mount(view)
    harness.tick()
    let frame = 0
    /** Wall time of `step()` plus `tick()`: the Setup-once runtime updates nodes inside step, a reconciler inside the frame. */
    let totalCpuMs = 0
    const advance = (): FrameStats => {
      const startedAt = performance.now()
      step(frame++)
      const stats = harness.tick()
      totalCpuMs = performance.now() - startedAt
      if (!(stats.drawCalls > 0)) throw new Error(`Frame ${frame} drew nothing.`)
      return stats
    }
    // Apple GPUs take a while to raise their clocks. Warm up for a minimum time as well as a minimum frame
    // count, or whichever process runs second inherits a faster GPU.
    const warmupUntil = performance.now() + minimumWarmupMs
    for (let index = 0; index < warmup || performance.now() < warmupUntil; index++) {
      advance()
      if (index % 40 === 39) harness.drainGpuTimes()
    }
    harness.drainGpuTimes()

    let totalLayoutPasses = 0
    let totalSharedLayoutPasses = 0
    const rounds: Record<MetricName, number[][]> = Object.fromEntries(metricNames.map(metric => [metric, []])) as never
    for (let round = 0; round < roundCount; round++) {
      collectGarbage?.(true)
      const samples: FrameStats[] = []
      const totals: number[] = []
      for (let index = 0; index < frames; index++) {
        const s = advance()
        totalLayoutPasses += s.layoutPasses
        totalSharedLayoutPasses += s.sharedLayoutPasses ?? 0
        samples.push(s)
        totals.push(totalCpuMs)
      }
      for (const [metric, field] of Object.entries(statFields) as [MetricName, keyof FrameStats][]) {
        rounds[metric].push(samples.map(stats => Number(stats[field])))
      }
      rounds.totalCpuMs.push(totals)
      const gpu = harness.drainGpuTimes()
      if (!gpu) {
        if (round === 0) warnings.push("This commit's Metal backend does not report GPU times.")
      } else if (gpu.length !== frames) {
        warnings.push(`Round ${round + 1}: expected ${frames} GPU times, received ${gpu.length}.`)
      } else {
        rounds.gpuMs.push([...gpu])
      }
    }
    const metrics: SceneResult["metrics"] = {}
    for (const metric of metricNames) {
      const summary = summarize(rounds[metric])
      if (summary) metrics[metric] = summary
    }
    const device = (harness.presenter as { deviceName?: string }).deviceName
    return {
      scene: scene.name, description: scene.description, dirtyRect: harness.presenter.partialRedraw === true,
      sharedLayoutRatio: totalLayoutPasses > 0 ? Number((totalSharedLayoutPasses / totalLayoutPasses).toFixed(3)) : 0,
      viewport, rounds: roundCount, frames, device, metrics, warnings,
    }
  } finally {
    harness.dispose()
  }
}

if (import.meta.main) {
  const [name, warmup, rounds, frames] = process.argv.slice(2)
  try {
    console.log(JSON.stringify(run(name, Number(warmup), Number(rounds), Number(frames))))
  } catch (error) {
    console.log(JSON.stringify({ scene: name, error: error instanceof Error ? error.message : String(error) }))
    process.exitCode = 1
  }
}
