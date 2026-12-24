/**
 * Real-desktop macOS native column-width reflow benchmark.
 *
 * Matches the 40-paragraph × 70-word reflow specification:
 * - 800 × 600 logical-point foreground window on real macOS desktop
 * - Full white ScrollView pinned at top-left (scroll offset fixed at 0)
 * - 40 plain-text paragraphs mounted via <Index> (Setup-once), 12pt padding, 8pt gap
 * - Black system font, 13pt (13px logical), 16pt lineHeight, wrapping to column width
 * - Column width = round(600 + 150 * sin(frame / 30)), advancing to the next distinct integer width after each commit
 * - Single run: 120 warmup frames + 600 sampled frames
 * - Reports process CPU ms/frame, peak physical memory, submission FPS & Metal presentedTime FPS,
 *   P50/P99/Max intervals for both, display mode, power state, layout/present counts, and phase breakdown.
 *
 * Run:
 *   bun packages/perf/bench/macos-reflow.ts
 *   SUNGLINT_CPU_PROFILE=/tmp/sunglint-reflow.cpuprofile bun packages/perf/bench/macos-reflow.ts
 */
import { execFileSync } from "node:child_process"
import { isMainThread } from "node:worker_threads"
import { createMemo, createSignal } from "@sunglint/ui"
import type { FrameStats } from "@sunglint/ui/host"
import { runNativeApp } from "@sunglint/native/app"
import { MetalPresenter } from "@sunglint/native/metal"

const PARAGRAPH_COUNT = 40
const WORDS_PER_PARAGRAPH = 70
const WARMUP_FRAMES = 120
const SAMPLE_FRAMES = 600

const VOCAB = [
  "window", "button", "layout", "render", "scroll", "update", "shadow", "cursor",
  "memory", "thread", "signal", "bitmap", "stroke", "column", "editor", "kernel",
  "packet", "vector", "syntax", "buffer", "format", "cipher", "socket", "module",
  "branch", "commit", "server", "client", "screen", "pointer", "display", "palette",
] as const

function generateParagraphs(): readonly string[] {
  const paragraphs: string[] = []
  for (let p = 1; p <= PARAGRAPH_COUNT; p++) {
    let seed = p >>> 0
    const words: string[] = []
    for (let w = 0; w < WORDS_PER_PARAGRAPH; w++) {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0
      words.push(VOCAB[(seed >>> 16) % 32]!)
    }
    paragraphs.push(words.join(" "))
  }
  return paragraphs
}

function widthForFrame(frame: number): number {
  return Math.round(600 + 150 * Math.sin(frame / 30))
}

function nextDistinctWidthFrame(frame: number, width: number): number {
  let next = frame + 1
  while (widthForFrame(next) === width) next++
  return next
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[idx]!
}

function intervalStats(timestampsMs: readonly number[]): {
  count: number
  fps: number
  p50Ms: number
  p99Ms: number
  maxMs: number
} {
  if (timestampsMs.length < 2) {
    return { count: timestampsMs.length, fps: 0, p50Ms: 0, p99Ms: 0, maxMs: 0 }
  }
  const deltas: number[] = []
  for (let i = 1; i < timestampsMs.length; i++) {
    deltas.push(timestampsMs[i]! - timestampsMs[i - 1]!)
  }
  const sorted = [...deltas].sort((a, b) => a - b)
  const spanMs = timestampsMs[timestampsMs.length - 1]! - timestampsMs[0]!
  const fps = spanMs > 0 ? ((timestampsMs.length - 1) * 1000) / spanMs : 0
  return {
    count: timestampsMs.length,
    fps,
    p50Ms: percentile(sorted, 50),
    p99Ms: percentile(sorted, 99),
    maxMs: sorted[sorted.length - 1]!,
  }
}

function readSystemEnvironment(): { displayMode: string; powerState: string } {
  let displayMode = "unknown"
  let powerState = "unknown"
  try {
    const out = execFileSync("system_profiler", ["SPDisplaysDataType"], { encoding: "utf8", timeout: 5000 })
    const lines = out.split("\n").map(l => l.trim())
    const resolution = lines.find(l => l.startsWith("Resolution:"))?.replace("Resolution:", "").trim()
    const uiLooksLike = lines.find(l => l.startsWith("UI Looks like:"))?.replace("UI Looks like:", "").trim()
    const displayType = lines.find(l => l.startsWith("Display Type:"))?.replace("Display Type:", "").trim()
    const parts = [displayType, resolution, uiLooksLike ? `UI Looks like ${uiLooksLike}` : undefined].filter(Boolean)
    if (parts.length > 0) displayMode = parts.join(" | ")
  } catch {}
  try {
    const batt = execFileSync("pmset", ["-g", "batt"], { encoding: "utf8", timeout: 3000 })
      .split("\n").map(l => l.trim()).filter(Boolean).join(" ; ")
    const lpm = execFileSync("pmset", ["-g"], { encoding: "utf8", timeout: 3000 })
      .split("\n").map(l => l.trim()).find(l => l.startsWith("lowpowermode"))
    powerState = lpm ? `${batt} | ${lpm}` : batt
  } catch {}
  return { displayMode, powerState }
}

let activePresenter: MetalPresenter | undefined
let damageObserver: ((dirtyRect: { width: number; height: number } | undefined, dirtyRects: readonly { width: number; height: number }[] | undefined, size: { width: number; height: number }) => void) | undefined
if (!isMainThread) {
  await import("../../compiler/src/bun-preload.ts")
  const originalCreateOnscreen = MetalPresenter.createOnscreen.bind(MetalPresenter)
  MetalPresenter.createOnscreen = ((window, options) => {
    const presenter = originalCreateOnscreen(window, options)
    const originalRender = presenter.render.bind(presenter)
    presenter.render = (frame => {
      damageObserver?.(frame.dirtyRect, frame.dirtyRects, frame.size)
      return originalRender(frame)
    }) as typeof presenter.render
    activePresenter = presenter
    return presenter
  }) as typeof MetalPresenter.createOnscreen
}

await runNativeApp(
  import.meta.url,
  { name: "Sunglint macOS Reflow Benchmark", quitOnLastWindowClosed: true },
  async app => {
    const { ReflowDocumentView, REFLOW_FONT } = await import("./macos-reflow-view.tsx")
    const paragraphs = generateParagraphs()
    const [frameNumber, setFrameNumber] = createSignal(0)
    const columnWidth = createMemo(() => widthForFrame(frameNumber()))

    let phase: "waiting" | "warmup" | "settling" | "sample" | "draining" | "done" = "waiting"
    let warmupCompleted = 0
    let sampledCompleted = 0
    let layoutFrames = 0

    let cpuStart: NodeJS.CpuUsage | undefined
    let cpuDeltaSnapshot: NodeJS.CpuUsage | undefined
    let wallStartMs = 0
    let wallElapsedSnapshotMs = 0
    let peakRssBytes = 0
    let heapStartBytes = 0
    let heapDeltaBytes = 0
    let partialDamageFrames = 0
    let fullDamageFrames = 0
    let sumPartialAreaRatio = 0

    damageObserver = (dirtyRect, dirtyRects, size) => {
      if (phase !== "sample") return
      if (dirtyRect === undefined && dirtyRects === undefined) {
        fullDamageFrames++
      } else {
        partialDamageFrames++
        const rects = dirtyRects ?? (dirtyRect ? [dirtyRect] : [])
        const viewportArea = Math.max(1, size.width * size.height)
        let area = 0
        for (const r of rects) area += r.width * r.height
        sumPartialAreaRatio += area / viewportArea
      }
    }

    const submitTimesMs: number[] = []
    const presentedTimesMs: number[] = []
    const gpuTimesMs: number[] = []

    let sumFrameMs = 0
    let sumPrepareMs = 0
    let sumSubmitMs = 0
    let sumBatchArrangeMs = 0
    let sumBatchRebuildMs = 0
    let sumTextLayouts = 0
    let sumDrawCalls = 0
    let sumOrderWrites = 0
    let sumInstanceWrites = 0
    let sumRectWrites = 0
    let sumAnchorWrites = 0
    let sumTextureUploadBytes = 0
    let sumBatchItemsScanned = 0

    function drainMetalTimes(collect: boolean): void {
      const presented = activePresenter?.takePresentedTimes()
      if (presented && presented.length > 0 && collect) {
        for (let i = 0; i < presented.length; i++) presentedTimesMs.push(presented[i]!)
      }
      const gpu = activePresenter?.takeGpuFrameTimes()
      if (gpu && gpu.length > 0 && collect) {
        for (let i = 0; i < gpu.length; i++) gpuTimesMs.push(gpu[i]!)
      }
    }

    function updatePeakMemory(): void {
      const ruMaxBytes = process.resourceUsage().maxRSS * 1024
      const curRssBytes = process.memoryUsage().rss
      if (ruMaxBytes > peakRssBytes) peakRssBytes = ruMaxBytes
      if (curRssBytes > peakRssBytes) peakRssBytes = curRssBytes
    }

    function advanceWidth(): void {
      const cur = frameNumber()
      const next = nextDistinctWidthFrame(cur, widthForFrame(cur))
      setFrameNumber(next)
    }

    function finishBenchmark(): void {
      if (phase === "done") return
      phase = "done"
      drainMetalTimes(true)
      updatePeakMemory()

      const cpuDelta = cpuDeltaSnapshot ?? process.cpuUsage(cpuStart)
      const wallElapsedMs = wallElapsedSnapshotMs || (performance.now() - wallStartMs)
      const totalCpuMs = (cpuDelta.user + cpuDelta.system) / 1000
      const cpuMsPerFrame = totalCpuMs / sampledCompleted
      const userCpuMsPerFrame = cpuDelta.user / 1000 / sampledCompleted
      const sysCpuMsPerFrame = cpuDelta.system / 1000 / sampledCompleted

      const submitStats = intervalStats(submitTimesMs)
      const presentStats = intervalStats(presentedTimesMs)
      const sortedGpu = [...gpuTimesMs].sort((a, b) => a - b)

      const env = readSystemEnvironment()

      const report = {
        config: {
          windowLogicalPt: `${actualViewport.width}x${actualViewport.height}`,
          paragraphs: PARAGRAPH_COUNT,
          wordsPerParagraph: WORDS_PER_PARAGRAPH,
          paddingPt: 12,
          gapPt: 8,
          font: REFLOW_FONT,
          lineHeightPt: 16,
          warmupFrames: WARMUP_FRAMES,
          sampleFrames: SAMPLE_FRAMES,
        },
        environment: env,
        summary: {
          sampledFrames: sampledCompleted,
          layoutFrames,
          presentedFrames: presentedTimesMs.length,
          wallElapsedMs: Number(wallElapsedMs.toFixed(2)),
          processCpuMsPerFrame: Number(cpuMsPerFrame.toFixed(3)),
          userCpuMsPerFrame: Number(userCpuMsPerFrame.toFixed(3)),
          sysCpuMsPerFrame: Number(sysCpuMsPerFrame.toFixed(3)),
          peakPhysicalMemoryMiB: Number((peakRssBytes / (1024 * 1024)).toFixed(2)),
          heapDeltaMiB: Number((heapDeltaBytes / (1024 * 1024)).toFixed(2)),
          partialDamageFrames,
          fullDamageFrames,
          avgPartialDirtyAreaRatio: partialDamageFrames > 0
            ? Number((sumPartialAreaRatio / partialDamageFrames).toFixed(3))
            : 0,
          submitFps: Number(submitStats.fps.toFixed(2)),
          submitIntervalMs: {
            p50: Number(submitStats.p50Ms.toFixed(3)),
            p99: Number(submitStats.p99Ms.toFixed(3)),
            max: Number(submitStats.maxMs.toFixed(3)),
          },
          presentedFps: Number(presentStats.fps.toFixed(2)),
          presentedIntervalMs: {
            p50: Number(presentStats.p50Ms.toFixed(3)),
            p99: Number(presentStats.p99Ms.toFixed(3)),
            max: Number(presentStats.maxMs.toFixed(3)),
          },
        },
        phaseBreakdownMeanPerFrame: {
          frameTimeMs: Number((sumFrameMs / sampledCompleted).toFixed(3)),
          prepareTimeMs: Number((sumPrepareMs / sampledCompleted).toFixed(3)),
          submitTimeMs: Number((sumSubmitMs / sampledCompleted).toFixed(3)),
          batchArrangeMs: Number((sumBatchArrangeMs / sampledCompleted).toFixed(3)),
          batchRebuildMs: Number((sumBatchRebuildMs / sampledCompleted).toFixed(3)),
          gpuTimeP50Ms: Number(percentile(sortedGpu, 50).toFixed(3)),
          gpuTimeP99Ms: Number(percentile(sortedGpu, 99).toFixed(3)),
          textLayouts: Number((sumTextLayouts / sampledCompleted).toFixed(2)),
          drawCalls: Number((sumDrawCalls / sampledCompleted).toFixed(2)),
          orderWrites: Number((sumOrderWrites / sampledCompleted).toFixed(1)),
          instanceWrites: Number((sumInstanceWrites / sampledCompleted).toFixed(1)),
          rectWrites: Number((sumRectWrites / sampledCompleted).toFixed(1)),
          anchorWrites: Number((sumAnchorWrites / sampledCompleted).toFixed(1)),
          textureUploadKiB: Number((sumTextureUploadBytes / sampledCompleted / 1024).toFixed(2)),
          batchItemsScanned: Number((sumBatchItemsScanned / sampledCompleted).toFixed(1)),
        },
      }

      console.log("\n=== SUNGLINT MACOS REFLOW BENCHMARK ===")
      console.log(JSON.stringify(report, null, 2))
      void app.quit({ force: true, reason: "programmatic" })
    }

    let actualViewport = { width: 0, height: 0 }
    let firstLogged = false
    const t0 = performance.now()
    const log = (msg: string) => {
      process.stderr.write(`[bench +${((performance.now() - t0) / 1000).toFixed(2)}s] ${msg}\n`)
    }
    const onFrame = (stats: FrameStats): void => {
      if (!firstLogged) {
        firstLogged = true
        log(`first frame: size=${stats.size.width}x${stats.size.height} layoutPasses=${stats.layoutPasses} textLayouts=${stats.textLayouts} frameTimeMs=${stats.frameTimeMs.toFixed(2)}`)
      }
      if (phase === "settling" || phase === "draining" || phase === "done") return
      if (stats.size.width <= 0 || stats.size.height <= 0) return
      actualViewport = { width: stats.size.width, height: stats.size.height }

      if (phase === "waiting") {
        // Initial frame rendered at widthForFrame(0) = 600. Begin warmup transitions.
        phase = "warmup"
        warmupCompleted = 0
        drainMetalTimes(false)
        advanceWidth()
        return
      }

      if (phase === "warmup") {
        warmupCompleted++
        drainMetalTimes(false)
        if (warmupCompleted >= WARMUP_FRAMES) {
          log(`warmup ${WARMUP_FRAMES} done`)
          phase = "settling"
          // Let the last 1-3 warmup drawables finish Metal presentedTime callbacks before sampling begins.
          setTimeout(() => {
            if (phase !== "settling") return
            drainMetalTimes(false)
            phase = "sample"
            sampledCompleted = 0
            layoutFrames = 0
            partialDamageFrames = 0
            fullDamageFrames = 0
            sumPartialAreaRatio = 0
            heapStartBytes = process.memoryUsage().heapUsed
            updatePeakMemory()
            cpuStart = process.cpuUsage()
            wallStartMs = performance.now()
            advanceWidth()
          }, 80)
          return
        }
        advanceWidth()
        return
      }

      if (phase === "sample") {
        sampledCompleted++
        if (stats.layoutPasses > 0) layoutFrames++
        submitTimesMs.push(stats.timestampMs)
        drainMetalTimes(true)
        updatePeakMemory()

        sumFrameMs += stats.frameTimeMs
        sumPrepareMs += stats.prepareTimeMs
        sumSubmitMs += stats.submitTimeMs
        sumBatchArrangeMs += stats.batchArrangeMs
        sumBatchRebuildMs += stats.batchRebuildMs
        sumTextLayouts += stats.textLayouts
        sumDrawCalls += stats.drawCalls
        sumOrderWrites += stats.orderWrites
        sumInstanceWrites += stats.instanceWrites
        sumRectWrites += stats.rectWrites
        sumAnchorWrites += stats.anchorWrites
        sumTextureUploadBytes += stats.textureUploadBytes
        sumBatchItemsScanned += stats.batchItemsScanned

        if (sampledCompleted >= SAMPLE_FRAMES) {
          log(`sample ${SAMPLE_FRAMES} done`)
          cpuDeltaSnapshot = process.cpuUsage(cpuStart)
          wallElapsedSnapshotMs = performance.now() - wallStartMs
          heapDeltaBytes = process.memoryUsage().heapUsed - heapStartBytes
          phase = "draining"
          // Allow the last in-flight Metal drawables (~1-3 frames) to invoke addPresentedHandler.
          setTimeout(finishBenchmark, 120)
          return
        }
        advanceWidth()
      }
    }

    log("creating window...")
    const win = await app.createWindow(
      {
        title: "Sunglint macOS Reflow Benchmark",
        width: 800,
        height: 600,
        onVisibilityChange: visible => {
          if (!visible) log("window occluded (bring benchmark window to foreground to continue)")
        },
        onFrame,
      },
      () => ReflowDocumentView({ paragraphs, columnWidth }),
    )
    log("window opened, showing & focusing...")
    win.show()
    win.focus()
  },
)
