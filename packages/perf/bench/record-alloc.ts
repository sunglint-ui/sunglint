import { DrawList, type Quad } from "../../ui/src/render/draw-list"
import { insetShadowKind, ringKind, shadowKind } from "../../ui/src/render/quads"
import { Col, Rect, signal } from "@sunglint/ui"
import { createScene, FineTree } from "@sunglint/ui/host"
import { darkTheme } from "@sunglint/tailwind"
import { HeadlessInput } from "../../testing/src/input"
import { headlessResources } from "../../testing/src/resources"
import { headlessText } from "../../testing/src/text"

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

const noop = () => {}

/** Benchmark 1: 4,096 styled cards (shadow + ring + fill + insetShadow + border = 20,480 quads/frame). */
function benchDrawEncoding(cards: number, rounds = 11, framesPerRound = 16) {
  const legacyDraws = new DrawList(noop)
  const sinkDraws = new DrawList(noop)
  const legacyItems = Array.from({ length: cards }, (_, i) => legacyDraws.createItem(i))
  const sinkItems = Array.from({ length: cards }, (_, i) => sinkDraws.createItem(i))
  const fills = ["#1e293b", "#334155"] as const
  const borders = ["#475569", "#64748b"] as const

  const runLegacy = (frame: number) => {
    const fill = fills[frame & 1]
    const border = borders[frame & 1]
    const quads: Quad[] = []
    for (let i = 0; i < cards; i++) {
      quads.length = 0
      const box = { x: 0, y: 0, width: 240, height: 64 }
      quads.push({ kind: shadowKind, box: { x: -12, y: -10, width: 264, height: 84 }, color: "#00000040", sigma: 4 })
      quads.push({ kind: ringKind, box: { x: -3, y: -3, width: 246, height: 70 }, color: "#3b82f6", offsetColor: "#ffffff", offsetWidth: 1, spread: 2 })
      quads.push({ kind: 0, box, color: fill, borderOpacity: 1 })
      quads.push({ kind: insetShadowKind, box, color: "#00000020", sigma: 1, offsetX: 0, offsetY: 1, spread: 0 })
      quads.push({ kind: 2, box, color: border })
      legacyDraws.store(legacyItems[i], quads)
    }
  }

  const runSink = (frame: number) => {
    const fill = fills[frame & 1]
    const border = borders[frame & 1]
    const sink = sinkDraws.sink
    for (let i = 0; i < cards; i++) {
      sink.begin(sinkItems[i])
      sink.emitShadow(-12, -10, 264, 84, "#00000040", 4)
      sink.emitRing(-3, -3, 246, 70, "#3b82f6", "#ffffff", 1, 2)
      const fillIdx = sink.instanceCount
      sink.emitSolid(0, 0, 240, 64, fill)
      sink.emitInsetShadow(0, 0, 240, 64, "#00000020", 1, 0, 1, 0)
      sink.patchBorderOpacity(fillIdx, 240, 64, 1)
      sink.emitBorder(0, 0, 240, 64, border)
      sink.commit()
    }
  }

  // Warmup
  for (let w = 0; w < 6; w++) {
    runLegacy(w)
    runSink(w)
  }

  const legacySamples: number[] = []
  const sinkSamples: number[] = []
  for (let r = 0; r < rounds; r++) {
    const t0 = Bun.nanoseconds()
    for (let f = 0; f < framesPerRound; f++) runLegacy(f)
    legacySamples.push((Bun.nanoseconds() - t0) / 1e6 / framesPerRound)

    const t1 = Bun.nanoseconds()
    for (let f = 0; f < framesPerRound; f++) runSink(f)
    sinkSamples.push((Bun.nanoseconds() - t1) / 1e6 / framesPerRound)
  }

  // Heap pressure comparison over 64 frames (no GC during window)
  Bun.gc(true)
  const legacyHeap0 = process.memoryUsage().heapUsed
  for (let f = 0; f < 64; f++) runLegacy(f)
  const legacyAllocKB = (process.memoryUsage().heapUsed - legacyHeap0) / 1024

  Bun.gc(true)
  const sinkHeap0 = process.memoryUsage().heapUsed
  for (let f = 0; f < 64; f++) runSink(f)
  const sinkAllocKB = (process.memoryUsage().heapUsed - sinkHeap0) / 1024

  return {
    legacyMs: median(legacySamples),
    sinkMs: median(sinkSamples),
    legacyAllocKB,
    sinkAllocKB,
  }
}

/** Benchmark 2: End-to-end Scene repaint of 4,096 styled Rect cards (shadow + fill + border + radius). */
function benchSceneCards(cards: number, rounds = 9, framesPerRound = 8) {
  const accent = signal("#1e293b")
  let pending: ((now: number) => void) | undefined
  const tree = new FineTree()
  const resources = headlessResources()
  const scene = createScene({
    ...resources,
    presenter: {
      ...resources.presenter,
      render(frame) {
        return {
          orderWrites: 0, instanceWrites: 0, rectWrites: 0, anchorWrites: 0, textureUploads: 0,
          drawCalls: frame.batches.length,
        }
      },
    },
    text: headlessText,
    theme: { get: () => darkTheme },
    viewTree: tree,
    viewport: () => ({ width: 800, height: 600, scale: 1 }),
    requestFrame(cb) {
      pending = cb
      return () => { if (pending === cb) pending = undefined }
    },
    connectInput(interaction) {
      return new HeadlessInput(interaction, () => ({ width: 800, height: 600, scale: 1 }), headlessText, () => {})
    },
    onError(error) { throw error },
  })

  scene.update(() =>
    Col({
      width: 800,
      children: Array.from({ length: cards }, () =>
        Rect({
          width: 240,
          height: 48,
          style: {
            fill: accent,
            radius: 8,
            border: { width: 1, color: "#475569" },
            shadow: { color: "#00000040", blur: 8, offsetY: 2 },
          },
        }),
      ),
    }),
  )

  let t = 0
  const tick = () => {
    t += 16
    const cb = pending
    pending = undefined
    cb?.(t)
  }
  tick()

  const runBatch = (n: number): number => {
    const start = Bun.nanoseconds()
    for (let i = 0; i < n; i++) {
      accent.set(i % 2 === 0 ? "#334155" : "#1e293b")
      tick()
    }
    return (Bun.nanoseconds() - start) / 1e6 / n
  }

  runBatch(4)
  const samples: number[] = []
  for (let r = 0; r < rounds; r++) samples.push(runBatch(framesPerRound))
  scene.dispose()
  return median(samples)
}

const enc = benchDrawEncoding(4096)
const sceneMs = benchSceneCards(4096)

console.log(`DrawSink vs Quad[] (4,096 cards x 5 quads = 20,480 quads/frame):`)
console.log(`  Quad[] + store():  ${enc.legacyMs.toFixed(3)} ms/frame  (64-frame heap delta: ${enc.legacyAllocKB.toFixed(0)} KB)`)
console.log(`  DrawSink stream:   ${enc.sinkMs.toFixed(3)} ms/frame  (64-frame heap delta: ${enc.sinkAllocKB.toFixed(0)} KB)`)
console.log(`  Speedup:           ${(enc.legacyMs / enc.sinkMs).toFixed(2)}x`)
console.log(`End-to-end Scene repaint (4,096 styled cards: fill+radius+border+shadow): ${sceneMs.toFixed(3)} ms/frame`)
