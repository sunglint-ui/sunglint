import { expect, test } from "bun:test"
import {
  evaluateCpuGate,
  intervalSummary,
  runPaced60HzLoop,
  selectPowerAwareCpuBudget,
  type CpuGateMeasurement,
  type CpuGateThresholds,
} from "../src/cpu-gate"

const passingMeasurement: CpuGateMeasurement = {
  mode: "offscreen",
  scene: "text-column-reflow",
  sampledFrames: 180,
  wallElapsedMs: 3000,
  processCpuMsPerFrame: 1.45,
  userCpuMsPerFrame: 1.1,
  sysCpuMsPerFrame: 0.35,
  jsFrameTimeMs: 0.8,
  prepareTimeMs: 0.5,
  submitTimeMs: 0.3,
  pacingIntervalMs: { count: 180, effectiveFps: 59.95, p50Ms: 16.67, p99Ms: 18.2, maxMs: 21.0 },
  peakPhysicalMemoryMiB: 180,
  heapDeltaKiB: 128,
  partialDamageRatio: 0.78,
  meanInstanceWrites: 280,
  meanRectWrites: 6.2,
  meanTextLayouts: 35.5,
  warmShapeCalls: 0,
  powerState: "Now drawing from 'AC Power' | lowpowermode 0",
}

const defaultThresholds: CpuGateThresholds = {
  maxProcessCpuMsPerFrame: 2.0,
  minPacedP50Ms: 14.0,
  maxPacedP50Ms: 20.5,
  maxPacedP99Ms: 35.0,
  maxWarmShapeCalls: 0,
  minPartialDamageRatio: 0.65,
  maxMeanInstanceWrites: 450,
  maxMeanRectWrites: 8,
  maxHeapDeltaKiB: 4096,
}

test("evaluateCpuGate passes healthy 60 Hz measurement and catches every regression class", () => {
  expect(evaluateCpuGate(passingMeasurement, defaultThresholds)).toEqual({ passed: true, violations: [] })

  // 1. Multi-thread process CPU regression even while single-thread jsFrameTimeMs stays low!
  const cpuFail = evaluateCpuGate({ ...passingMeasurement, jsFrameTimeMs: 0.4, processCpuMsPerFrame: 2.35 }, defaultThresholds)
  expect(cpuFail.passed).toBe(false)
  expect(cpuFail.violations.map(v => v.metric)).toEqual(["processCpuMsPerFrame"])

  // 2. Unpaced tight-loop cheat (P50 = 0.4ms << 14ms) MUST fail 60 Hz pacing gate!
  const tightLoopFail = evaluateCpuGate(
    { ...passingMeasurement, pacingIntervalMs: { count: 180, effectiveFps: 2500, p50Ms: 0.4, p99Ms: 0.8, maxMs: 1.2 } },
    defaultThresholds,
  )
  expect(tightLoopFail.passed).toBe(false)
  expect(tightLoopFail.violations.map(v => v.metric)).toEqual(["pacingIntervalMs.p50Ms"])

  // 3. Multi-frame stall (P99 = 48ms > 35ms) MUST fail pacing gate!
  const stallFail = evaluateCpuGate(
    { ...passingMeasurement, pacingIntervalMs: { count: 180, effectiveFps: 58, p50Ms: 16.7, p99Ms: 48.0, maxMs: 50.0 } },
    defaultThresholds,
  )
  expect(stallFail.passed).toBe(false)
  expect(stallFail.violations.map(v => v.metric)).toEqual(["pacingIntervalMs.p99Ms"])

  // 4. Cross-width shaping reuse regression (warmShapeCalls > 0) MUST fail!
  const shapeFail = evaluateCpuGate({ ...passingMeasurement, warmShapeCalls: 3 }, defaultThresholds)
  expect(shapeFail.passed).toBe(false)
  expect(shapeFail.violations.map(v => v.metric)).toEqual(["warmShapeCalls"])

  // 5. Partial damage collapse + GPU write explosion + heap leak MUST all be reported!
  const workFail = evaluateCpuGate(
    { ...passingMeasurement, partialDamageRatio: 0.1, meanInstanceWrites: 2400, meanRectWrites: 40, heapDeltaKiB: 9000 },
    defaultThresholds,
  )
  expect(workFail.passed).toBe(false)
  expect(workFail.violations.map(v => v.metric)).toEqual([
    "partialDamageRatio",
    "meanInstanceWrites",
    "meanRectWrites",
    "heapDeltaKiB",
  ])
})

test("selectPowerAwareCpuBudget chooses low-power, AC-normal, and override profiles accurately", () => {
  const budgets = { acMaxCpuMs: 2.0, lowPowerMaxCpuMs: 4.5 }
  expect(selectPowerAwareCpuBudget("Battery Power | lowpowermode 1", budgets)).toEqual({
    budgetMs: 4.5,
    profile: "low-power",
  })
  expect(selectPowerAwareCpuBudget("AC Power | lowpowermode 0", budgets)).toEqual({
    budgetMs: 2.0,
    profile: "ac-normal",
  })
  expect(selectPowerAwareCpuBudget("Battery Power | lowpowermode 1", budgets, 1.5)).toEqual({
    budgetMs: 1.5,
    profile: "override",
  })
})

test("negative control: process-wide CPU gate catches offloaded background Worker CPU while main thread stays idle", async () => {
  // Spawn a real background Worker thread burning CPU continuously while the main thread runs
  // an almost-zero-cost 60 Hz paced frame callback (~0.02 ms main-thread wall time per frame).
  const workerSource = `
    let stop = false
    self.onmessage = () => { stop = true }
    let acc = 0
    while (!stop) {
      for (let i = 0; i < 200000; i++) acc = (acc + Math.imul(i, 2654435761)) | 0
      if (acc === -1) postMessage(acc)
    }
  `
  const workerUrl = URL.createObjectURL(new Blob([workerSource], { type: "application/javascript" }))
  const worker = new Worker(workerUrl)
  try {
    // Let the background worker thread start burning CPU.
    await new Promise(resolve => setTimeout(resolve, 30))

    let sumJsWallMs = 0
    const frames = 12 // ~200 ms at 60 Hz
    const loop = await runPaced60HzLoop(frames, () => {
      const t0 = performance.now()
      // Main thread does virtually nothing (< 0.1 ms).
      sumJsWallMs += performance.now() - t0
    })

    const processCpuMsPerFrame = (loop.cpuDelta.user + loop.cpuDelta.system) / 1000 / frames
    const jsFrameTimeMs = sumJsWallMs / frames
    const pacing = intervalSummary(loop.timestampsMs)

    // Main-thread JS wall time is tiny (< 1 ms), yet RUSAGE_SELF process-wide CPU captures the Worker (~10-16 ms/frame)!
    expect(jsFrameTimeMs).toBeLessThan(1.0)
    expect(processCpuMsPerFrame).toBeGreaterThan(5.0)
    expect(pacing.p50Ms).toBeGreaterThanOrEqual(12.0)

    const verdict = evaluateCpuGate(
      {
        ...passingMeasurement,
        sampledFrames: frames,
        wallElapsedMs: loop.wallElapsedMs,
        processCpuMsPerFrame,
        userCpuMsPerFrame: loop.cpuDelta.user / 1000 / frames,
        sysCpuMsPerFrame: loop.cpuDelta.system / 1000 / frames,
        jsFrameTimeMs,
        pacingIntervalMs: pacing,
      },
      { ...defaultThresholds, maxProcessCpuMsPerFrame: 2.0 },
    )
    expect(verdict.passed).toBe(false)
    expect(verdict.violations.some(v => v.metric === "processCpuMsPerFrame")).toBe(true)
  } finally {
    worker.terminate()
    URL.revokeObjectURL(workerUrl)
  }
})
