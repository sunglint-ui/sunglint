/**
 * 60 Hz Paced + Process-Wide Multi-Thread CPU Gate for Sunglint.
 *
 * Unlike tight-loop single-thread wall-clock benchmarks, this gate:
 * 1. Paces frames at real 60 Hz (16.667 ms deadline cadence) to expose idle-wakeup,
 *    E-core scheduling, timer jitter, and background thread wakeups.
 * 2. Measures process-wide multi-thread CPU (`process.cpuUsage()` = `getrusage(RUSAGE_SELF)` =
 *    user + system CPU summed across ALL threads: JS worker, JSC GC, AppKit main, CoreText,
 *    Metal, and GCD queues) so work offloaded to worker/native threads cannot evade detection.
 * 3. Enforces deterministic work-bound invariants alongside CPU budgets:
 *    - 0 cross-width `shapeTextGlyphs` calls after warmup
 *    - Partial-damage ratio and bounded GPU instance/rect writes
 *    - Bounded heap growth across the sampled 60 Hz window
 *
 * Usage:
 *   bun packages/perf/src/cpu-gate.ts [--mode offscreen|desktop] [--scene text-column-reflow]
 *                                     [--warmup 60] [--frames 180] [--max-cpu-ms <n>] [--no-fail]
 */
import { execFileSync, spawnSync } from "node:child_process"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"
import { darkTheme } from "@sunglint/tailwind"
import { createScene, SceneFocus, type FrameStats, type SceneInput } from "@sunglint/ui/host"
import { instrumentTextAddon } from "../../native/test/text-addon"
import { loadWindowAddon } from "../../native/src/gpu/addon"
import { createNativeImages } from "../../native/src/media/images"
import { MetalPresenter } from "../../native/src/metal"
import { tryCreateNativeSceneCore } from "../../native/src/platform/scene-core"
import { createNativeText } from "../../native/src/text/text"
import { defaultViewport, scenes } from "./scenes"

export interface IntervalSummary {
  readonly count: number
  readonly effectiveFps: number
  readonly p50Ms: number
  readonly p99Ms: number
  readonly maxMs: number
}

export interface CpuGateMeasurement {
  readonly mode: "offscreen" | "desktop"
  readonly scene: string
  readonly sampledFrames: number
  readonly wallElapsedMs: number
  /** Process-wide multi-thread CPU ms/frame from `process.cpuUsage()` (`user + system`). */
  readonly processCpuMsPerFrame: number
  readonly userCpuMsPerFrame: number
  readonly sysCpuMsPerFrame: number
  /** Single-thread JS frame wall time (informational; gate enforces processCpuMsPerFrame). */
  readonly jsFrameTimeMs: number
  readonly prepareTimeMs: number
  readonly submitTimeMs: number
  readonly pacingIntervalMs: IntervalSummary
  readonly peakPhysicalMemoryMiB: number
  readonly heapDeltaKiB: number
  readonly partialDamageRatio: number
  readonly meanInstanceWrites: number
  readonly meanRectWrites: number
  readonly meanTextLayouts: number
  readonly sharedLayoutRatio?: number
  readonly warmShapeCalls?: number
  readonly powerState: string
}

export interface CpuGateThresholds {
  /** Maximum allowed process-wide multi-thread CPU milliseconds per frame. */
  readonly maxProcessCpuMsPerFrame: number
  /** P50 inter-frame interval bounds verifying real 60 Hz pacing (rejects unpaced tight loops). */
  readonly minPacedP50Ms: number
  readonly maxPacedP50Ms: number
  /** P99 inter-frame interval upper bound (rejects multi-frame stalls). */
  readonly maxPacedP99Ms: number
  /** Maximum allowed CoreText/shaper calls after warmup when instrumented. */
  readonly maxWarmShapeCalls?: number
  /** Minimum fraction of sampled frames that must use partial damage. */
  readonly minPartialDamageRatio?: number
  /** Maximum mean GPU instance writes per frame. */
  readonly maxMeanInstanceWrites?: number
  /** Maximum mean GPU placement rect writes per frame. */
  readonly maxMeanRectWrites?: number
  /** Maximum allowed JS heap growth over the sampled window (KiB). */
  readonly maxHeapDeltaKiB?: number
}

export interface CpuGateViolation {
  readonly metric: string
  readonly actual: number
  readonly limit: string
  readonly message: string
}

export interface CpuGateVerdict {
  readonly passed: boolean
  readonly violations: readonly CpuGateViolation[]
}

export function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[idx]!
}

export function intervalSummary(timestampsMs: readonly number[]): IntervalSummary {
  if (timestampsMs.length < 2) {
    return { count: timestampsMs.length, effectiveFps: 0, p50Ms: 0, p99Ms: 0, maxMs: 0 }
  }
  const deltas: number[] = []
  for (let i = 1; i < timestampsMs.length; i++) {
    deltas.push(timestampsMs[i]! - timestampsMs[i - 1]!)
  }
  const sorted = [...deltas].sort((a, b) => a - b)
  const spanMs = timestampsMs[timestampsMs.length - 1]! - timestampsMs[0]!
  return {
    count: timestampsMs.length,
    effectiveFps: spanMs > 0 ? ((timestampsMs.length - 1) * 1000) / spanMs : 0,
    p50Ms: percentile(sorted, 50),
    p99Ms: percentile(sorted, 99),
    maxMs: sorted[sorted.length - 1]!,
  }
}

export function isLowPowerState(powerState: string): boolean {
  return /\blowpowermode\s+1\b/i.test(powerState)
}

export function selectPowerAwareCpuBudget(
  powerState: string,
  budgets: { readonly acMaxCpuMs: number; readonly lowPowerMaxCpuMs: number },
  overrideMaxCpuMs?: number,
): { readonly budgetMs: number; readonly profile: "override" | "low-power" | "ac-normal" } {
  if (overrideMaxCpuMs !== undefined && Number.isFinite(overrideMaxCpuMs) && overrideMaxCpuMs > 0) {
    return { budgetMs: overrideMaxCpuMs, profile: "override" }
  }
  if (isLowPowerState(powerState)) {
    return { budgetMs: budgets.lowPowerMaxCpuMs, profile: "low-power" }
  }
  return { budgetMs: budgets.acMaxCpuMs, profile: "ac-normal" }
}

export function evaluateCpuGate(
  m: CpuGateMeasurement,
  t: CpuGateThresholds,
): CpuGateVerdict {
  const violations: CpuGateViolation[] = []

  if (!(m.sampledFrames > 0)) {
    violations.push({
      metric: "sampledFrames",
      actual: m.sampledFrames,
      limit: "> 0",
      message: "Gate must sample at least 1 frame.",
    })
  }

  if (m.processCpuMsPerFrame > t.maxProcessCpuMsPerFrame) {
    violations.push({
      metric: "processCpuMsPerFrame",
      actual: m.processCpuMsPerFrame,
      limit: `<= ${t.maxProcessCpuMsPerFrame.toFixed(3)} ms`,
      message: `Process-wide multi-thread CPU (${m.processCpuMsPerFrame.toFixed(3)} ms/frame; user=${m.userCpuMsPerFrame.toFixed(3)}, sys=${m.sysCpuMsPerFrame.toFixed(3)}, jsWall=${m.jsFrameTimeMs.toFixed(3)}) exceeded budget ${t.maxProcessCpuMsPerFrame.toFixed(3)} ms/frame.`,
    })
  }

  if (m.pacingIntervalMs.p50Ms < t.minPacedP50Ms || m.pacingIntervalMs.p50Ms > t.maxPacedP50Ms) {
    violations.push({
      metric: "pacingIntervalMs.p50Ms",
      actual: m.pacingIntervalMs.p50Ms,
      limit: `[${t.minPacedP50Ms.toFixed(2)}, ${t.maxPacedP50Ms.toFixed(2)}] ms`,
      message: `60 Hz pacing P50 interval (${m.pacingIntervalMs.p50Ms.toFixed(3)} ms) fell outside [${t.minPacedP50Ms}, ${t.maxPacedP50Ms}] ms.`,
    })
  }

  if (m.pacingIntervalMs.p99Ms > t.maxPacedP99Ms) {
    violations.push({
      metric: "pacingIntervalMs.p99Ms",
      actual: m.pacingIntervalMs.p99Ms,
      limit: `<= ${t.maxPacedP99Ms.toFixed(2)} ms`,
      message: `60 Hz pacing P99 interval (${m.pacingIntervalMs.p99Ms.toFixed(3)} ms) exceeded ${t.maxPacedP99Ms.toFixed(2)} ms.`,
    })
  }

  if (t.maxWarmShapeCalls !== undefined && m.warmShapeCalls !== undefined && m.warmShapeCalls > t.maxWarmShapeCalls) {
    violations.push({
      metric: "warmShapeCalls",
      actual: m.warmShapeCalls,
      limit: `<= ${t.maxWarmShapeCalls}`,
      message: `Warm cross-width shaping calls (${m.warmShapeCalls}) exceeded ${t.maxWarmShapeCalls} (WordRuns reuse regression).`,
    })
  }

  if (t.minPartialDamageRatio !== undefined && m.partialDamageRatio < t.minPartialDamageRatio) {
    violations.push({
      metric: "partialDamageRatio",
      actual: m.partialDamageRatio,
      limit: `>= ${t.minPartialDamageRatio.toFixed(2)}`,
      message: `Partial-damage frame ratio (${m.partialDamageRatio.toFixed(3)}) fell below ${t.minPartialDamageRatio.toFixed(2)}.`,
    })
  }

  if (t.maxMeanInstanceWrites !== undefined && m.meanInstanceWrites > t.maxMeanInstanceWrites) {
    violations.push({
      metric: "meanInstanceWrites",
      actual: m.meanInstanceWrites,
      limit: `<= ${t.maxMeanInstanceWrites}`,
      message: `Mean GPU instanceWrites (${m.meanInstanceWrites.toFixed(1)}) exceeded ${t.maxMeanInstanceWrites}.`,
    })
  }

  if (t.maxMeanRectWrites !== undefined && m.meanRectWrites > t.maxMeanRectWrites) {
    violations.push({
      metric: "meanRectWrites",
      actual: m.meanRectWrites,
      limit: `<= ${t.maxMeanRectWrites}`,
      message: `Mean GPU rectWrites (${m.meanRectWrites.toFixed(1)}) exceeded ${t.maxMeanRectWrites}.`,
    })
  }

  if (t.maxHeapDeltaKiB !== undefined && m.heapDeltaKiB > t.maxHeapDeltaKiB) {
    violations.push({
      metric: "heapDeltaKiB",
      actual: m.heapDeltaKiB,
      limit: `<= ${t.maxHeapDeltaKiB} KiB`,
      message: `JS heap growth (${m.heapDeltaKiB.toFixed(1)} KiB) exceeded ${t.maxHeapDeltaKiB} KiB.`,
    })
  }

  return { passed: violations.length === 0, violations }
}

function readPowerState(): string {
  try {
    const batt = execFileSync("pmset", ["-g", "batt"], { encoding: "utf8", timeout: 3000 })
      .split("\n").map(l => l.trim()).filter(Boolean).join(" ; ")
    const lpm = execFileSync("pmset", ["-g"], { encoding: "utf8", timeout: 3000 })
      .split("\n").map(l => l.trim()).find(l => l.startsWith("lowpowermode"))
    return lpm ? `${batt} | ${lpm}` : batt
  } catch {
    return "unknown"
  }
}

function sleepMs(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, Math.max(0, Math.round(ms))))
}

/**
 * Execute `frames` callbacks paced to an absolute 60 Hz deadline schedule without busy-spinning,
 * returning frame timestamps, wall time, and process-wide multi-thread CPU usage (`RUSAGE_SELF`).
 */
export async function runPaced60HzLoop(
  frames: number,
  onFrame: (index: number) => void,
  periodMs = 1000 / 60,
): Promise<{
  readonly timestampsMs: readonly number[]
  readonly wallElapsedMs: number
  readonly cpuDelta: NodeJS.CpuUsage
}> {
  const timestamps: number[] = []
  const startWall = performance.now()
  const startCpu = process.cpuUsage()
  for (let i = 0; i < frames; i++) {
    const now = performance.now()
    timestamps.push(now)
    onFrame(i)
    if (i + 1 < frames) {
      const target = startWall + (i + 1) * periodMs
      const remaining = target - performance.now()
      if (remaining > 0.5) await sleepMs(remaining)
    }
  }
  const cpuDelta = process.cpuUsage(startCpu)
  const wallElapsedMs = performance.now() - startWall
  return { timestampsMs: timestamps, wallElapsedMs, cpuDelta }
}

const collectGarbage = (globalThis as { Bun?: { gc(force: boolean): void } }).Bun?.gc

export async function runOffscreenCpuGate(options: {
  readonly sceneName: string
  readonly warmupFrames: number
  readonly sampleFrames: number
  readonly maxCpuMsOverride?: number
}): Promise<{ readonly measurement: CpuGateMeasurement; readonly thresholds: CpuGateThresholds; readonly verdict: CpuGateVerdict; readonly budgetProfile: string }> {
  const sceneDef = scenes.find(s => s.name === options.sceneName)
  if (!sceneDef) throw new Error(`Unknown scene "${options.sceneName}".`)
  const viewport = sceneDef.viewport ?? defaultViewport
  const rawAddon = loadWindowAddon("macos")

  let shapeCalls = 0
  let countingShapes = false
  const instrumentedAddon = rawAddon.shapeTextGlyphs
    ? instrumentTextAddon(rawAddon, {
        shapeTextGlyphs(...args) {
          if (countingShapes) shapeCalls++
          return rawAddon.shapeTextGlyphs!(...args)
        },
      })
    : rawAddon

  const presenter = MetalPresenter.createOffscreen()
  let partialDamageFrames = 0
  let fullDamageFrames = 0
  let countingDamage = false
  const originalRender = presenter.render.bind(presenter)
  presenter.render = (frame => {
    if (countingDamage) {
      if (frame.dirtyRect === undefined && frame.dirtyRects === undefined) fullDamageFrames++
      else partialDamageFrames++
    }
    return originalRender(frame)
  }) as typeof presenter.render

  const services = createNativeText(instrumentedAddon, presenter)
  const sharedBackend = tryCreateNativeSceneCore(rawAddon)
  let pending: ((now: number) => void) | undefined
  let logicalNow = 0
  let lastStats: FrameStats | undefined
  const scene = createScene({
    ...services,
    sharedBackend,
    presenter,
    imageTextures: createNativeImages(presenter, rawAddon),
    viewport: () => viewport,
    requestFrame: callback => {
      pending = callback
      return () => { if (pending === callback) pending = undefined }
    },
    connectInput: (interaction): SceneInput => ({
      focus: new SceneFocus({ isFocused: () => true, focus() {}, blur() {}, wrapTab: true }, interaction),
      pointer: { reconcile() {}, dispose() {} },
      viewHost: () => { throw new Error("unused") },
      openLink: () => { throw new Error("unused") },
    }),
    theme: { get: () => darkTheme },
    onFrame: stats => { lastStats = stats },
    onError: error => { throw error },
  })

  try {
    const run = sceneDef.setup({
      presenter,
      resize() {},
    } as never)
    scene.update(run.view)
    const tick = (): FrameStats => {
      const cb = pending
      if (!cb) throw new Error(`${sceneDef.name}: scene did not schedule a frame.`)
      pending = undefined
      logicalNow += 1000 / 60
      lastStats = undefined
      cb(logicalNow)
      if (!lastStats) throw new Error(`${sceneDef.name}: scene skipped presenting a frame.`)
      return lastStats
    }
    tick()

    // Warmup frames (drain GPU periodically so Metal's in-flight ring never stalls).
    for (let i = 0; i < options.warmupFrames; i++) {
      run.step(i)
      tick()
      if (i % 40 === 39) presenter.readPixels()
    }
    presenter.readPixels()
    collectGarbage?.(true)

    let sumFrameMs = 0
    let sumPrepareMs = 0
    let sumSubmitMs = 0
    let sumInstanceWrites = 0
    let sumRectWrites = 0
    let sumTextLayouts = 0
    let sumLayoutPasses = 0
    let sumSharedLayoutPasses = 0
    let peakRssBytes = 0

    const updatePeak = () => {
      const ru = process.resourceUsage().maxRSS * 1024
      const cur = process.memoryUsage().rss
      if (ru > peakRssBytes) peakRssBytes = ru
      if (cur > peakRssBytes) peakRssBytes = cur
    }

    const heapBefore = process.memoryUsage().heapUsed
    updatePeak()
    shapeCalls = 0
    partialDamageFrames = 0
    fullDamageFrames = 0
    countingShapes = true
    countingDamage = true

    const loop = await runPaced60HzLoop(options.sampleFrames, i => {
      run.step(options.warmupFrames + i)
      const stats = tick()
      sumFrameMs += stats.frameTimeMs
      sumPrepareMs += stats.prepareTimeMs
      sumSubmitMs += stats.submitTimeMs
      sumInstanceWrites += stats.instanceWrites
      sumRectWrites += stats.rectWrites
      sumTextLayouts += stats.textLayouts
      sumLayoutPasses += stats.layoutPasses
      sumSharedLayoutPasses += stats.sharedLayoutPasses ?? 0
      if (i % 30 === 29) {
        presenter.readPixels()
        updatePeak()
      }
    })

    countingShapes = false
    countingDamage = false
    presenter.readPixels()
    collectGarbage?.(true)
    updatePeak()
    const heapDeltaKiB = Math.max(0, (process.memoryUsage().heapUsed - heapBefore) / 1024)

    const totalCpuMs = (loop.cpuDelta.user + loop.cpuDelta.system) / 1000
    const powerState = readPowerState()
    const measurement: CpuGateMeasurement = {
      mode: "offscreen",
      scene: sceneDef.name,
      sampledFrames: options.sampleFrames,
      wallElapsedMs: Number(loop.wallElapsedMs.toFixed(2)),
      processCpuMsPerFrame: Number((totalCpuMs / options.sampleFrames).toFixed(3)),
      userCpuMsPerFrame: Number((loop.cpuDelta.user / 1000 / options.sampleFrames).toFixed(3)),
      sysCpuMsPerFrame: Number((loop.cpuDelta.system / 1000 / options.sampleFrames).toFixed(3)),
      jsFrameTimeMs: Number((sumFrameMs / options.sampleFrames).toFixed(3)),
      prepareTimeMs: Number((sumPrepareMs / options.sampleFrames).toFixed(3)),
      submitTimeMs: Number((sumSubmitMs / options.sampleFrames).toFixed(3)),
      pacingIntervalMs: intervalSummary(loop.timestampsMs),
      peakPhysicalMemoryMiB: Number((peakRssBytes / (1024 * 1024)).toFixed(2)),
      heapDeltaKiB: Number(heapDeltaKiB.toFixed(1)),
      partialDamageRatio: Number((partialDamageFrames / Math.max(1, partialDamageFrames + fullDamageFrames)).toFixed(3)),
      meanInstanceWrites: Number((sumInstanceWrites / options.sampleFrames).toFixed(1)),
      meanRectWrites: Number((sumRectWrites / options.sampleFrames).toFixed(1)),
      meanTextLayouts: Number((sumTextLayouts / options.sampleFrames).toFixed(2)),
      sharedLayoutRatio: sumLayoutPasses > 0 ? Number((sumSharedLayoutPasses / sumLayoutPasses).toFixed(3)) : 0,
      warmShapeCalls: shapeCalls,
      powerState,
    }

    const { budgetMs, profile } = selectPowerAwareCpuBudget(
      powerState,
      { acMaxCpuMs: 3.8, lowPowerMaxCpuMs: 5.0 },
      options.maxCpuMsOverride,
    )
    const isReflow = sceneDef.name === "text-column-reflow"
    const thresholds: CpuGateThresholds = {
      maxProcessCpuMsPerFrame: budgetMs,
      minPacedP50Ms: 14.0,
      maxPacedP50Ms: 20.5,
      maxPacedP99Ms: 35.0,
      maxWarmShapeCalls: isReflow ? 0 : undefined,
      minPartialDamageRatio: isReflow ? 0.65 : undefined,
      maxMeanInstanceWrites: isReflow ? 460 : undefined,
      maxMeanRectWrites: isReflow ? 8 : undefined,
      maxHeapDeltaKiB: 4096,
    }
    const verdict = evaluateCpuGate(measurement, thresholds)
    return { measurement, thresholds, verdict, budgetProfile: profile }
  } finally {
    scene.dispose()
    sharedBackend?.dispose()
    presenter.dispose()
  }
}

export function runDesktopCpuGate(options: {
  readonly maxCpuMsOverride?: number
}): { readonly measurement: CpuGateMeasurement; readonly thresholds: CpuGateThresholds; readonly verdict: CpuGateVerdict; readonly budgetProfile: string } {
  const perfDir = resolve(dirname(fileURLToPath(import.meta.url)), "..")
  const benchPath = resolve(perfDir, "bench/macos-reflow.ts")
  const res = spawnSync("bun", [benchPath], { cwd: resolve(perfDir, "../.."), encoding: "utf8", maxBuffer: 16 << 20 })
  if (res.status !== 0) {
    throw new Error(`Desktop reflow benchmark failed (exit ${res.status}):\n${res.stderr || res.stdout}`)
  }
  const marker = "=== SUNGLINT MACOS REFLOW BENCHMARK ==="
  const idx = res.stdout.indexOf(marker)
  if (idx < 0) throw new Error(`Desktop benchmark did not emit JSON report.\n${res.stdout}`)
  const report = JSON.parse(res.stdout.slice(idx + marker.length).trim()) as {
    environment: { powerState: string }
    summary: {
      sampledFrames: number
      wallElapsedMs: number
      processCpuMsPerFrame: number
      userCpuMsPerFrame: number
      sysCpuMsPerFrame: number
      peakPhysicalMemoryMiB: number
      heapDeltaMiB: number
      partialDamageFrames: number
      fullDamageFrames: number
      presentedFps: number
      presentedIntervalMs: { p50: number; p99: number; max: number }
    }
    phaseBreakdownMeanPerFrame: {
      frameTimeMs: number
      prepareTimeMs: number
      submitTimeMs: number
      instanceWrites: number
      rectWrites: number
      textLayouts: number
    }
  }
  const s = report.summary
  const p = report.phaseBreakdownMeanPerFrame
  const measurement: CpuGateMeasurement = {
    mode: "desktop",
    scene: "text-column-reflow",
    sampledFrames: s.sampledFrames,
    wallElapsedMs: s.wallElapsedMs,
    processCpuMsPerFrame: s.processCpuMsPerFrame,
    userCpuMsPerFrame: s.userCpuMsPerFrame,
    sysCpuMsPerFrame: s.sysCpuMsPerFrame,
    jsFrameTimeMs: p.frameTimeMs,
    prepareTimeMs: p.prepareTimeMs,
    submitTimeMs: p.submitTimeMs,
    pacingIntervalMs: {
      count: s.sampledFrames,
      effectiveFps: s.presentedFps,
      p50Ms: s.presentedIntervalMs.p50,
      p99Ms: s.presentedIntervalMs.p99,
      maxMs: s.presentedIntervalMs.max,
    },
    peakPhysicalMemoryMiB: s.peakPhysicalMemoryMiB,
    heapDeltaKiB: Number((Math.max(0, s.heapDeltaMiB) * 1024).toFixed(1)),
    partialDamageRatio: Number((s.partialDamageFrames / Math.max(1, s.partialDamageFrames + s.fullDamageFrames)).toFixed(3)),
    meanInstanceWrites: p.instanceWrites,
    meanRectWrites: p.rectWrites,
    meanTextLayouts: p.textLayouts,
    powerState: report.environment.powerState,
  }
  const { budgetMs, profile } = selectPowerAwareCpuBudget(
    measurement.powerState,
    { acMaxCpuMs: 3.8, lowPowerMaxCpuMs: 5.5 },
    options.maxCpuMsOverride,
  )
  const thresholds: CpuGateThresholds = {
    maxProcessCpuMsPerFrame: budgetMs,
    minPacedP50Ms: 14.0,
    maxPacedP50Ms: 19.5,
    maxPacedP99Ms: 34.0,
    minPartialDamageRatio: 0.65,
    maxMeanInstanceWrites: 460,
    maxMeanRectWrites: 8,
    maxHeapDeltaKiB: 8192,
  }
  const verdict = evaluateCpuGate(measurement, thresholds)
  return { measurement, thresholds, verdict, budgetProfile: profile }
}

if (import.meta.main) {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      mode: { type: "string", default: "offscreen" },
      scene: { type: "string", default: "text-column-reflow" },
      warmup: { type: "string", default: "240" },
      frames: { type: "string", default: "180" },
      "max-cpu-ms": { type: "string" },
      "no-fail": { type: "boolean", default: false },
    },
  })
  const mode = values.mode === "desktop" ? "desktop" : "offscreen"
  const maxCpuMsOverride = values["max-cpu-ms"] !== undefined ? Number(values["max-cpu-ms"]) : undefined
  const result = mode === "desktop"
    ? runDesktopCpuGate({ maxCpuMsOverride })
    : await runOffscreenCpuGate({
        sceneName: values.scene!,
        warmupFrames: Number(values.warmup),
        sampleFrames: Number(values.frames),
        maxCpuMsOverride,
      })

  console.log("\n=== SUNGLINT 60 HZ MULTI-THREAD CPU GATE ===")
  console.log(JSON.stringify(result, null, 2))
  if (!result.verdict.passed && !values["no-fail"]) {
    process.exitCode = 1
  }
}
