/** @jsxImportSource @sunglint/ui */
import {
  layout,
  layoutNextLine,
  layoutWithLines,
  prepareWithSegments,
  type LayoutCursor,
  type PreparedTextWithSegments,
} from "../../web/node_modules/@chenglou/pretext/dist/layout.js"
import { Col, Index, ScrollView, Text, createMemo, createSignal, rawColor } from "@sunglint/ui"
import { mount, type FrameStats } from "../../web/src/index"

const VIEWPORT_W = 800
const VIEWPORT_H = 600
const PADDING = 12
const GAP = 8
const LINE_HEIGHT = 16
const PARAGRAPH_COUNT = 40
const WORDS_PER_PARAGRAPH = 70
const WARMUP_FRAMES = 60
const SAMPLE_FRAMES_PER_PASS = 120
const REFLOW_FONT = '13px -apple-system, BlinkMacSystemFont, "Helvetica Neue", sans-serif'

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
    const tokens: string[] = []
    for (let w = 0; w < WORDS_PER_PARAGRAPH; w++) {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0
      tokens.push(VOCAB[(seed >>> 16) % 32]!)
    }
    paragraphs.push(tokens.join(" "))
  }
  return paragraphs
}

function widthForFrame(f: number): number {
  return Math.round(600 + 150 * Math.sin(f / 30))
}

function buildDistinctFrameSequence(count: number): Int32Array {
  const out = new Int32Array(count)
  let cursor = 0
  for (let i = 0; i < count; i++) {
    const curW = widthForFrame(cursor)
    let next = cursor + 1
    while (widthForFrame(next) === curW) next++
    cursor = next
    out[i] = cursor
  }
  return out
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[idx]!
}

function summarize(values: readonly number[]) {
  if (values.length === 0) return { median: 0, mean: 0, p95: 0, p99: 0, min: 0, max: 0 }
  const sorted = [...values].sort((a, b) => a - b)
  let sum = 0
  for (let i = 0; i < values.length; i++) sum += values[i]!
  return {
    median: Number(percentile(sorted, 50).toFixed(4)),
    mean: Number((sum / values.length).toFixed(4)),
    p95: Number(percentile(sorted, 95).toFixed(4)),
    p99: Number(percentile(sorted, 99).toFixed(4)),
    min: Number(sorted[0]!.toFixed(4)),
    max: Number(sorted[sorted.length - 1]!.toFixed(4)),
  }
}

function nextRaf(): Promise<number> {
  return new Promise(resolve => requestAnimationFrame(resolve))
}

async function postJson(path: string, payload: unknown): Promise<void> {
  await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  })
}

interface ModePassResult {
  readonly mode: string
  readonly coldInitMs: number
  readonly totalCpuSamples: number[]
  readonly layoutSamples: number[]
  readonly paintSamples: number[]
  readonly submitSamples: number[]
  readonly rafDeltaSamples: number[]
  readonly finalContentHeight: number
  readonly visibleLinesLastFrame: number
  readonly drawnTextCallsLastFrame: number
  readonly extra: Record<string, unknown>
}

function measureBaselineOffset(ctx: CanvasRenderingContext2D, font: string, lineHeight: number): number {
  ctx.font = font
  ctx.textAlign = "left"
  ctx.textBaseline = "alphabetic"
  const m = ctx.measureText("Hg")
  const ascent = Math.max(m.fontBoundingBoxAscent ?? 0, m.actualBoundingBoxAscent ?? 10)
  const descent = Math.max(m.fontBoundingBoxDescent ?? 0, m.actualBoundingBoxDescent ?? 3)
  const natural = ascent + descent
  const height = Math.max(lineHeight, natural)
  return ascent + (height - natural) / 2
}

async function runPretextCanvasPass(
  mode: "pretext-canvas-full" | "pretext-canvas-culled" | "pretext-canvas-visible-only",
  paragraphs: readonly string[],
  frames: Int32Array,
  canvas: HTMLCanvasElement,
): Promise<ModePassResult> {
  const dpr = window.devicePixelRatio || 1
  canvas.width = Math.round(VIEWPORT_W * dpr)
  canvas.height = Math.round(VIEWPORT_H * dpr)
  const ctx = canvas.getContext("2d")
  if (!ctx) throw new Error("Canvas 2D context unavailable")

  const coldStart = performance.now()
  const prepared: PreparedTextWithSegments[] = new Array(paragraphs.length)
  for (let i = 0; i < paragraphs.length; i++) {
    prepared[i] = prepareWithSegments(paragraphs[i]!, REFLOW_FONT)
  }
  const baseline = measureBaselineOffset(ctx, REFLOW_FONT, LINE_HEIGHT)
  const coldInitMs = performance.now() - coldStart

  const totalCpuSamples: number[] = []
  const layoutSamples: number[] = []
  const paintSamples: number[] = []
  const submitSamples: number[] = []
  const rafDeltaSamples: number[] = []

  let finalContentHeight = 0
  let visibleLinesLastFrame = 0
  let drawnTextCallsLastFrame = 0
  let prevRafTs = 0

  for (let i = 0; i < frames.length; i++) {
    const rafTs = await nextRaf()
    const colW = widthForFrame(frames[i]!)
    const contentW = Math.max(0, colW - PADDING * 2)

    const t0 = performance.now()
    let layoutMs = 0
    let paintMs = 0
    let y = PADDING
    let visibleLines = 0
    let drawnCalls = 0

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.fillStyle = "#ffffff"
    ctx.fillRect(0, 0, VIEWPORT_W, VIEWPORT_H)
    ctx.fillStyle = "#000000"
    ctx.font = REFLOW_FONT
    ctx.textAlign = "left"
    ctx.textBaseline = "alphabetic"

    if (mode === "pretext-canvas-full") {
      const tl0 = performance.now()
      const visibleBatches: { y: number; lines: readonly { text: string }[] }[] = []
      for (let p = 0; p < prepared.length; p++) {
        const res = layoutWithLines(prepared[p]!, contentW, LINE_HEIGHT)
        if (y < VIEWPORT_H) visibleBatches.push({ y, lines: res.lines })
        y += res.height + (p + 1 < prepared.length ? GAP : 0)
      }
      y += PADDING
      layoutMs = performance.now() - tl0

      const tp0 = performance.now()
      for (let b = 0; b < visibleBatches.length; b++) {
        const batch = visibleBatches[b]!
        const lines = batch.lines
        for (let li = 0; li < lines.length; li++) {
          const ly = batch.y + li * LINE_HEIGHT
          if (ly >= VIEWPORT_H) break
          ctx.fillText(lines[li]!.text, PADDING, ly + baseline)
          visibleLines++
          drawnCalls++
        }
      }
      paintMs = performance.now() - tp0
    } else if (mode === "pretext-canvas-culled") {
      const tl0 = performance.now()
      const drawTexts: string[] = []
      const drawYs: number[] = []
      for (let p = 0; p < prepared.length; p++) {
        const item = prepared[p]!
        if (y < VIEWPORT_H) {
          let cursor: LayoutCursor | undefined
          let row = 0
          let paraDone = false
          while (y + row * LINE_HEIGHT < VIEWPORT_H) {
            const line = layoutNextLine(item, contentW, cursor)
            if (!line) {
              paraDone = true
              break
            }
            drawTexts.push(line.text)
            drawYs.push(y + row * LINE_HEIGHT + baseline)
            cursor = line.end
            row++
          }
          const paraHeight = paraDone ? row * LINE_HEIGHT : layout(item, contentW, LINE_HEIGHT).height
          y += paraHeight + (p + 1 < prepared.length ? GAP : 0)
        } else {
          y += layout(item, contentW, LINE_HEIGHT).height + (p + 1 < prepared.length ? GAP : 0)
        }
      }
      y += PADDING
      layoutMs = performance.now() - tl0

      const tp0 = performance.now()
      for (let k = 0; k < drawTexts.length; k++) {
        ctx.fillText(drawTexts[k]!, PADDING, drawYs[k]!)
      }
      visibleLines = drawTexts.length
      drawnCalls = drawTexts.length
      paintMs = performance.now() - tp0
    } else {
      // pretext-canvas-visible-only: stop as soon as viewport bottom is filled (no offscreen scroll height)
      const tl0 = performance.now()
      const drawTexts: string[] = []
      const drawYs: number[] = []
      for (let p = 0; p < prepared.length && y < VIEWPORT_H; p++) {
        const item = prepared[p]!
        let cursor: LayoutCursor | undefined
        let row = 0
        while (y + row * LINE_HEIGHT < VIEWPORT_H) {
          const line = layoutNextLine(item, contentW, cursor)
          if (!line) break
          drawTexts.push(line.text)
          drawYs.push(y + row * LINE_HEIGHT + baseline)
          cursor = line.end
          row++
        }
        y += row * LINE_HEIGHT + GAP
      }
      layoutMs = performance.now() - tl0

      const tp0 = performance.now()
      for (let k = 0; k < drawTexts.length; k++) {
        ctx.fillText(drawTexts[k]!, PADDING, drawYs[k]!)
      }
      visibleLines = drawTexts.length
      drawnCalls = drawTexts.length
      paintMs = performance.now() - tp0
    }

    const totalMs = performance.now() - t0
    finalContentHeight = y
    visibleLinesLastFrame = visibleLines
    drawnTextCallsLastFrame = drawnCalls

    if (i >= WARMUP_FRAMES) {
      totalCpuSamples.push(totalMs)
      layoutSamples.push(layoutMs)
      paintSamples.push(paintMs)
      submitSamples.push(Math.max(0, totalMs - layoutMs - paintMs))
      if (prevRafTs > 0) rafDeltaSamples.push(rafTs - prevRafTs)
    }
    prevRafTs = rafTs
  }

  return {
    mode,
    coldInitMs,
    totalCpuSamples,
    layoutSamples,
    paintSamples,
    submitSamples,
    rafDeltaSamples,
    finalContentHeight,
    visibleLinesLastFrame,
    drawnTextCallsLastFrame,
    extra: { dpr, backingWidth: canvas.width, backingHeight: canvas.height },
  }
}

async function runSunglintWebPass(
  paragraphs: readonly string[],
  frames: Int32Array,
  canvas: HTMLCanvasElement,
): Promise<ModePassResult> {
  const [frameNumber, setFrameNumber] = createSignal(0)
  const columnWidth = createMemo(() => widthForFrame(frameNumber()))
  const white = rawColor("#ffffff")
  const black = rawColor("#000000")

  let frameResolver: ((stats: FrameStats) => void) | undefined
  let lastContentHeight = 0

  const coldStart = performance.now()
  let firstFrameResolve!: (stats: FrameStats) => void
  const firstFramePromise = new Promise<FrameStats>(resolve => { firstFrameResolve = resolve })
  frameResolver = firstFrameResolve

  const mounted = await mount(
    canvas,
    () => (
      <ScrollView grow={1} width="100%" align="start" offset={0} style={{ fill: white }}>
        <Col width={columnWidth()} padding={PADDING} gap={GAP} align="stretch">
          <Index each={paragraphs}>
            {text => <Text text={text()} font={REFLOW_FONT} lineHeight={LINE_HEIGHT} color={black} />}
          </Index>
        </Col>
      </ScrollView>
    ),
    {
      backend: "webgpu",
      sceneWasm: "/sunglint-scene-core.wasm",
      disableSafeArea: true,
      clearColor: "#ffffff",
      onContentSize: size => { lastContentHeight = size.height },
      onFrame: stats => {
        const resolve = frameResolver
        frameResolver = undefined
        resolve?.(stats)
      },
      onError: err => {
        throw err
      },
    },
  )

  const firstStats = await firstFramePromise
  const coldInitMs = performance.now() - coldStart

  const totalCpuSamples: number[] = []
  const layoutSamples: number[] = []
  const paintSamples: number[] = []
  const submitSamples: number[] = []
  const rafDeltaSamples: number[] = []
  let totalDrawCalls = 0
  let totalUploadBytes = 0
  let totalTextLayouts = 0
  let directDrawFrames = 0
  let prevTimestampMs = firstStats.timestampMs

  for (let i = 0; i < frames.length; i++) {
    const nextFramePromise = new Promise<FrameStats>(resolve => { frameResolver = resolve })
    const stepT0 = performance.now()
    setFrameNumber(frames[i]!)
    const stepMs = performance.now() - stepT0
    const stats = await nextFramePromise

    if (i >= WARMUP_FRAMES) {
      totalCpuSamples.push(stepMs + stats.frameTimeMs)
      layoutSamples.push(stats.prepareTimeMs)
      paintSamples.push(stepMs)
      submitSamples.push(stats.submitTimeMs)
      if (prevTimestampMs > 0) rafDeltaSamples.push(stats.timestampMs - prevTimestampMs)
      totalDrawCalls += stats.drawCalls
      totalUploadBytes += stats.textureUploadBytes
      totalTextLayouts += stats.textLayouts
      if (stats.directDraw) directDrawFrames++
    }
    prevTimestampMs = stats.timestampMs
  }

  const extra = {
    backend: mounted.backend,
    sceneBackend: mounted.sceneBackend,
    adapter: mounted.adapter,
    dpr: window.devicePixelRatio || 1,
    backingWidth: canvas.width,
    backingHeight: canvas.height,
    avgDrawCalls: Number((totalDrawCalls / Math.max(1, totalCpuSamples.length)).toFixed(2)),
    avgUploadBytes: Math.round(totalUploadBytes / Math.max(1, totalCpuSamples.length)),
    avgTextLayouts: Number((totalTextLayouts / Math.max(1, totalCpuSamples.length)).toFixed(2)),
    directDrawFrames,
  }

  mounted.dispose()

  return {
    mode: "sunglint-web",
    coldInitMs,
    totalCpuSamples,
    layoutSamples,
    paintSamples,
    submitSamples,
    rafDeltaSamples,
    finalContentHeight: lastContentHeight,
    visibleLinesLastFrame: -1,
    drawnTextCallsLastFrame: -1,
    extra,
  }
}

function mergePasses(a: ModePassResult, b: ModePassResult) {
  return {
    mode: a.mode,
    samples: a.totalCpuSamples.length + b.totalCpuSamples.length,
    coldInitMs: Number(((a.coldInitMs + b.coldInitMs) / 2).toFixed(3)),
    totalCpuMs: summarize([...a.totalCpuSamples, ...b.totalCpuSamples]),
    prepareOrLayoutMs: summarize([...a.layoutSamples, ...b.layoutSamples]),
    paintOrStepMs: summarize([...a.paintSamples, ...b.paintSamples]),
    submitOrOverheadMs: summarize([...a.submitSamples, ...b.submitSamples]),
    rafIntervalMs: summarize([...a.rafDeltaSamples, ...b.rafDeltaSamples]),
    finalContentHeight: b.finalContentHeight,
    visibleLinesLastFrame: b.visibleLinesLastFrame,
    drawnTextCallsLastFrame: b.drawnTextCallsLastFrame,
    extra: b.extra,
  }
}

async function main() {
  const paragraphs = generateParagraphs()
  const frames = buildDistinctFrameSequence(WARMUP_FRAMES + SAMPLE_FRAMES_PER_PASS)
  const canvas2d = document.getElementById("canvas2d") as HTMLCanvasElement
  const canvasSunglint = document.getElementById("canvasSunglint") as HTMLCanvasElement
  const showCanvas = (active: HTMLCanvasElement, inactive: HTMLCanvasElement) => {
    active.style.visibility = "visible"
    inactive.style.visibility = "hidden"
  }

  await postJson("/log", { step: "starting", dpr: window.devicePixelRatio, crossOriginIsolated: window.crossOriginIsolated, userAgent: navigator.userAgent })

  // Pass 1: Pretext+Canvas2D variants -> Sunglint Web
  showCanvas(canvas2d, canvasSunglint)
  const full1 = await runPretextCanvasPass("pretext-canvas-full", paragraphs, frames, canvas2d)
  await postJson("/log", { pass: 1, done: full1.mode, medianMs: summarize(full1.totalCpuSamples).median })
  const culled1 = await runPretextCanvasPass("pretext-canvas-culled", paragraphs, frames, canvas2d)
  await postJson("/log", { pass: 1, done: culled1.mode, medianMs: summarize(culled1.totalCpuSamples).median })
  const vis1 = await runPretextCanvasPass("pretext-canvas-visible-only", paragraphs, frames, canvas2d)
  await postJson("/log", { pass: 1, done: vis1.mode, medianMs: summarize(vis1.totalCpuSamples).median })
  showCanvas(canvasSunglint, canvas2d)
  const sunglint1 = await runSunglintWebPass(paragraphs, frames, canvasSunglint)
  await postJson("/log", { pass: 1, done: sunglint1.mode, medianMs: summarize(sunglint1.totalCpuSamples).median })

  // Pass 2 (reversed order to cancel thermal/JIT bias): Sunglint Web -> Pretext+Canvas2D variants
  showCanvas(canvasSunglint, canvas2d)
  const sunglint2 = await runSunglintWebPass(paragraphs, frames, canvasSunglint)
  await postJson("/log", { pass: 2, done: sunglint2.mode, medianMs: summarize(sunglint2.totalCpuSamples).median })
  showCanvas(canvas2d, canvasSunglint)
  const vis2 = await runPretextCanvasPass("pretext-canvas-visible-only", paragraphs, frames, canvas2d)
  await postJson("/log", { pass: 2, done: vis2.mode, medianMs: summarize(vis2.totalCpuSamples).median })
  const culled2 = await runPretextCanvasPass("pretext-canvas-culled", paragraphs, frames, canvas2d)
  await postJson("/log", { pass: 2, done: culled2.mode, medianMs: summarize(culled2.totalCpuSamples).median })
  const full2 = await runPretextCanvasPass("pretext-canvas-full", paragraphs, frames, canvas2d)
  await postJson("/log", { pass: 2, done: full2.mode, medianMs: summarize(full2.totalCpuSamples).median })

  await postJson("/result", {
    scene: "text-column-reflow",
    crossOriginIsolated: window.crossOriginIsolated,
    viewport: { width: VIEWPORT_W, height: VIEWPORT_H, dpr: window.devicePixelRatio || 1 },
    warmupFramesPerPass: WARMUP_FRAMES,
    sampleFramesPerPass: SAMPLE_FRAMES_PER_PASS,
    passes: 2,
    userAgent: navigator.userAgent,
    modes: [
      mergePasses(full1, full2),
      mergePasses(culled1, culled2),
      mergePasses(vis1, vis2),
      mergePasses(sunglint1, sunglint2),
    ],
  })
}

main().catch(err => {
  void postJson("/error", {
    message: err instanceof Error ? err.message : String(err),
    stack: err instanceof Error ? err.stack : undefined,
  })
})
