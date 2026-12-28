/** @jsxImportSource @sunglint/ui */
// Browser-side runner for `packages/perf` scenes on Chrome (WebGPU / WebGL2 + WasmSceneCore + WebTextEngine).
// Loaded inside headless Chrome by `chrome-runner.ts` via query params:
//   ?scene=<name>&warmup=<n>&rounds=<n>&frames=<n>&mode=<webgpu|webgl2>
import type { Child } from "@sunglint/ui"
import { createScene, SceneFocus, type FrameStats, type SceneInput } from "@sunglint/ui/host"
import { darkTheme } from "@sunglint/tailwind"
import { ImageRasterizer, Presenter, WebGlyphRenderer, createTextureAtlas } from "../../web/src/render"
import { WebGL2Presenter } from "../../web/src/render/webgl2"
import webgl2Shaders from "../../web/src/render/webgl2-shaders"
import { WasmSceneCore } from "../../web/src/scene-wasm"
import { createWebText } from "../../web/src/text"
import type { Harness, Viewport } from "./harness"
import type { MetricName, SceneResult } from "./run-scene"
import { defaultViewport, scenes } from "./scenes"
import { summarize } from "./stats"

const metricNames: readonly MetricName[] = [
  "cpuMs", "totalCpuMs", "prepareMs", "submitMs", "gpuMs", "drawCalls", "drawCallbacks", "layoutPasses",
]

const statFields: Record<Exclude<MetricName, "gpuMs" | "totalCpuMs">, keyof FrameStats> = {
  cpuMs: "frameTimeMs", prepareMs: "prepareTimeMs", submitMs: "submitTimeMs",
  drawCalls: "drawCalls", drawCallbacks: "drawCallbacks", layoutPasses: "layoutPasses",
}

const minimumWarmupMs = 1000
const unsupported = (): never => { throw new Error("This benchmark scene uses no native views or links.") }

type ChromeRenderMode = "webgpu" | "webgl2"

function formatDeviceLabel(mode: ChromeRenderMode, presenter: Presenter | WebGL2Presenter): string {
  if (presenter instanceof Presenter) {
    const info = presenter.adapter
    const desc = [info.vendor, info.architecture, info.description].filter(Boolean).join(" ")
    return desc ? `Chrome WebGPU (${desc})` : "Chrome WebGPU"
  }
  return "Chrome WebGL2"
}

async function createChromeHarness(viewport: Viewport, mode: ChromeRenderMode) {
  const canvas = document.getElementById("sunglint-perf-canvas") as HTMLCanvasElement
  const applySize = (vp: Viewport) => {
    canvas.style.width = `${vp.width}px`
    canvas.style.height = `${vp.height}px`
    canvas.width = Math.max(1, Math.round(vp.width * vp.scale))
    canvas.height = Math.max(1, Math.round(vp.height * vp.scale))
  }
  applySize(viewport)

  const [presenter, sharedBackend] = await Promise.all([
    mode === "webgl2"
      ? Promise.resolve(WebGL2Presenter.create(canvas, webgl2Shaders, []))
      : Presenter.create(canvas, []),
    WasmSceneCore.fromSource("/sunglint-scene-core.wasm"),
  ])

  const text = createWebText(document.fonts)
  const atlas = createTextureAtlas(presenter)
  const lineTextures = new WebGlyphRenderer(presenter, atlas, text.clusters)
  const imageTextures = new ImageRasterizer(presenter, atlas)

  let currentViewport = viewport
  let pending: ((now: number) => void) | undefined
  let now = 0
  const frames: FrameStats[] = []

  const scene = createScene({
    sharedBackend,
    presenter,
    text,
    lineTextures,
    imageTextures,
    viewport: () => currentViewport,
    requestFrame: callback => {
      pending = callback
      return () => { if (pending === callback) pending = undefined }
    },
    connectInput: (interaction): SceneInput => ({
      focus: new SceneFocus({ isFocused: () => true, focus() {}, blur() {}, wrapTab: true }, interaction),
      pointer: { reconcile() {}, dispose() {} },
      viewHost: unsupported,
      openLink: unsupported,
    }),
    theme: { get: () => darkTheme },
    onFrame: frame => { frames.push(frame) },
    onError: error => { throw error },
  })

  const harness = {
    presenter,
    sharedBackend,
    mount(view: () => Child): void {
      scene.update(view)
    },
    resize(next: Viewport): void {
      currentViewport = next
      applySize(next)
      scene.requestFrame()
    },
    tick(): FrameStats {
      const callback = pending
      if (!callback) throw new Error("The scene did not schedule a frame: the step changed nothing that renders.")
      pending = undefined
      now += 1000 / 60
      const before = frames.length
      callback(now)
      if (frames.length !== before + 1) {
        throw new Error("The scene skipped presenting a frame.")
      }
      return frames[before]!
    },
    async drainGpu(): Promise<void> {
      if (presenter instanceof Presenter) {
        await presenter.device.queue.onSubmittedWorkDone()
      } else {
        const gl = canvas.getContext("webgl2")
        gl?.finish()
      }
    },
    dispose(): void {
      try {
        scene.dispose()
      } finally {
        text.dispose()
        sharedBackend.dispose()
      }
    },
  }
  return harness
}

async function runChromeScene(
  name: string, warmup: number, roundCount: number, frames: number, mode: ChromeRenderMode,
): Promise<SceneResult> {
  const scene = scenes.find(candidate => candidate.name === name)
  if (!scene) throw new Error(`Unknown scene "${name}".`)
  const viewport = scene.viewport ?? defaultViewport
  const harness = await createChromeHarness(viewport, mode)
  const warnings: string[] = []
  try {
    const { view, step } = scene.setup(harness as unknown as Harness)
    harness.mount(view)
    harness.tick()
    await harness.drainGpu()

    let frame = 0
    let totalCpuMs = 0
    const advance = (): FrameStats => {
      const startedAt = performance.now()
      step(frame++)
      const stats = harness.tick()
      totalCpuMs = performance.now() - startedAt
      if (!(stats.drawCalls > 0)) throw new Error(`Frame ${frame} drew nothing.`)
      return stats
    }

    const warmupUntil = performance.now() + minimumWarmupMs
    for (let index = 0; index < warmup || performance.now() < warmupUntil; index++) {
      advance()
      if (index % 40 === 39) await harness.drainGpu()
    }
    await harness.drainGpu()

    let totalLayoutPasses = 0
    let totalSharedLayoutPasses = 0
    const rounds: Record<MetricName, number[][]> = Object.fromEntries(metricNames.map(metric => [metric, []])) as never
    for (let round = 0; round < roundCount; round++) {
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
      await harness.drainGpu()
    }

    const metrics: SceneResult["metrics"] = {}
    for (const metric of metricNames) {
      const summary = summarize(rounds[metric])
      if (summary) metrics[metric] = summary
    }
    return {
      scene: scene.name,
      description: scene.description,
      dirtyRect: (harness.presenter as { partialRedraw?: boolean }).partialRedraw === true,
      sharedLayoutRatio: totalLayoutPasses > 0 ? Number((totalSharedLayoutPasses / totalLayoutPasses).toFixed(3)) : 0,
      viewport,
      rounds: roundCount,
      frames,
      device: formatDeviceLabel(mode, harness.presenter),
      metrics,
      warnings,
    }
  } finally {
    harness.dispose()
  }
}

async function postJson(path: string, payload: unknown): Promise<void> {
  await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  })
}

interface ProfilePhaseSummary {
  readonly avgMsPerFrame: number
  readonly frames: number
  readonly device: string
  readonly phasesMs: Record<string, number>
}

interface ProfileBridgeWindow extends Window {
  __sunglintPerfReady?: boolean
  __sunglintPerfSetup?: (name: string, warmup: number, mode: ChromeRenderMode) => Promise<string>
  __sunglintPerfRun?: (frames: number, emitMarks: boolean) => ProfilePhaseSummary
  __sunglintPerfCleanup?: () => Promise<void>
}

async function setupProfileBridge(): Promise<void> {
  const win = window as ProfileBridgeWindow
  let active: {
    readonly harness: Awaited<ReturnType<typeof createChromeHarness>>
    readonly step: (frame: number) => void
    frame: number
    readonly ts: { wt0: number; wt1: number; wc0: number; wc1: number; wd0: number; wd1: number; r0: number; r1: number }
  } | undefined

  win.__sunglintPerfSetup = async (name: string, warmup: number, mode: ChromeRenderMode) => {
    const scene = scenes.find(candidate => candidate.name === name)
    if (!scene) throw new Error(`Unknown scene "${name}".`)
    const viewport = scene.viewport ?? defaultViewport
    const harness = await createChromeHarness(viewport, mode)
    const ts = { wt0: 0, wt1: 0, wc0: 0, wc1: 0, wd0: 0, wd1: 0, r0: 0, r1: 0 }
    const sb = harness.sharedBackend
    const oCT = sb.commitAndTick.bind(sb)
    sb.commitAndTick = (...a) => { ts.wt0 = performance.now(); const r = oCT(...a); ts.wt1 = performance.now(); return r }
    const oCC = sb.commitCommands.bind(sb)
    sb.commitCommands = (...a) => { ts.wc0 = performance.now(); const r = oCC(...a); ts.wc1 = performance.now(); return r }
    const oED = sb.emitDrawTables.bind(sb)
    sb.emitDrawTables = (...a) => { ts.wd0 = performance.now(); const r = oED(...a); ts.wd1 = performance.now(); return r }
    const pr = harness.presenter
    const oRd = pr.render.bind(pr)
    pr.render = (f) => { ts.r0 = performance.now(); const r = oRd(f); ts.r1 = performance.now(); return r }

    const { view, step } = scene.setup(harness as unknown as Harness)
    harness.mount(view)
    harness.tick()
    await harness.drainGpu()

    let frame = 0
    const warmupUntil = performance.now() + minimumWarmupMs
    for (let i = 0; i < warmup || performance.now() < warmupUntil; i++) {
      step(frame++)
      harness.tick()
      if (i % 40 === 39) await harness.drainGpu()
    }
    await harness.drainGpu()
    active = { harness, step, frame, ts }
    return formatDeviceLabel(mode, harness.presenter)
  }

  win.__sunglintPerfRun = (frames: number, emitMarks: boolean): ProfilePhaseSummary => {
    if (!active) throw new Error("Profile bridge not initialized.")
    const { harness, step, ts } = active
    const sum = {
      step: 0, beforeTick: 0, wasmTick: 0, betweenTickAndCmd: 0,
      wasmCmd: 0, wasmDraw: 0, render: 0, totalTick: 0,
    }
    const wallStart = performance.now()
    for (let i = 0; i < frames; i++) {
      ts.wt0 = ts.wt1 = ts.wc0 = ts.wc1 = ts.wd0 = ts.wd1 = ts.r0 = ts.r1 = 0
      const s0 = performance.now()
      step(active.frame++)
      const t0 = performance.now()
      harness.tick()
      const t1 = performance.now()
      if (emitMarks) {
        performance.measure("sunglint:frame", { start: s0, end: t1 })
      }
      sum.step += t0 - s0
      sum.totalTick += t1 - t0
      if (ts.wt0 > 0) {
        sum.beforeTick += ts.wt0 - t0
        sum.wasmTick += ts.wt1 - ts.wt0
        if (ts.wc0 > 0) {
          sum.betweenTickAndCmd += ts.wc0 - ts.wt1
          sum.wasmCmd += ts.wc1 - ts.wc0
        }
      }
      if (ts.wd0 > 0) sum.wasmDraw += ts.wd1 - ts.wd0
      if (ts.r0 > 0) sum.render += ts.r1 - ts.r0
    }
    const avgMsPerFrame = (performance.now() - wallStart) / Math.max(1, frames)
    const phasesMs: Record<string, number> = {}
    for (const [k, v] of Object.entries(sum)) phasesMs[k] = Number((v / Math.max(1, frames)).toFixed(3))
    return {
      avgMsPerFrame: Number(avgMsPerFrame.toFixed(3)),
      frames,
      device: formatDeviceLabel(harness.presenter instanceof Presenter ? "webgpu" : "webgl2", harness.presenter),
      phasesMs,
    }
  }

  win.__sunglintPerfCleanup = async () => {
    if (!active) return
    const cur = active
    active = undefined
    await cur.harness.drainGpu()
    cur.harness.dispose()
  }

  win.__sunglintPerfReady = true
}

async function main(): Promise<void> {
  const params = new URLSearchParams(location.search)
  if (params.get("profile") === "1") {
    await setupProfileBridge()
    return
  }
  const scene = params.get("scene") ?? ""
  const warmup = Number(params.get("warmup") ?? "60")
  const rounds = Number(params.get("rounds") ?? "8")
  const frames = Number(params.get("frames") ?? "40")
  const mode: ChromeRenderMode = params.get("mode") === "webgl2" ? "webgl2" : "webgpu"
  try {
    const result = await runChromeScene(scene, warmup, rounds, frames, mode)
    await postJson("/result", result)
  } catch (error) {
    const message = error instanceof Error ? (error.stack ?? error.message) : String(error)
    await postJson("/error", { scene, error: message })
  }
}

void main()
