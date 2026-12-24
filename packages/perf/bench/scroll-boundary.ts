import { Col, Rect, Row, ScrollView, createScrollController, signal } from "@sunglint/ui"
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

function measure(count: number, idStride: number, coldLayout: boolean, rounds = 9, framesPerRound = 32): number {
  const sidebarHeight = signal(20)
  const controller = createScrollController()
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
    Row({
      width: 800,
      height: 600,
      children: [
        Col({
          width: 160,
          height: 600,
          children: [
            Rect({ width: 120, height: sidebarHeight, style: { fill: "#333333" } }),
            Rect({ width: 120, height: 24, style: { fill: "#555555" } }),
          ],
        }),
        ScrollView({
          width: 640,
          height: 600,
          controller,
          children: Array.from({ length: count }, (_, i) =>
            Rect({ id: i % idStride === 0 ? `item-${i}` : undefined, width: 600, height: 20, style: { fill: "#111111" } }),
          ),
        }),
      ],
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
      sidebarHeight.set(i % 2 === 0 ? 48 : 20)
      if (coldLayout) {
        tree.layoutCache.invalidateAll()
        tree.layoutDirty = true
      }
      tick()
    }
    return (Bun.nanoseconds() - start) / 1000 / n
  }

  // Warmup
  runBatch(16)
  const samples: number[] = []
  for (let r = 0; r < rounds; r++) samples.push(runBatch(framesPerRound))
  scene.dispose()
  return median(samples)
}

for (const [count, stride, label] of [
  [1024, 64, "1,024 items (16 ids)"],
  [4096, 64, "4,096 items (64 ids)"],
  [4096, 1, "4,096 items (4,096 ids)"],
] as const) {
  const coldUs = measure(count, stride, true)
  const cachedUs = measure(count, stride, false)
  console.log(
    `ScrollView ${label}: cold=${coldUs.toFixed(2)} µs/frame, cached=${cachedUs.toFixed(2)} µs/frame, speedup=${(coldUs / cachedUs).toFixed(1)}×`,
  )
}
