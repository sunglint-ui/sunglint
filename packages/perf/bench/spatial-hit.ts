import { Grid, Rect } from "@sunglint/ui"
import { createScene, FineTree } from "@sunglint/ui/host"
import { darkTheme } from "@sunglint/tailwind"
import { hitHoverInGroup } from "../../ui/src/render/hit-test"
import { containsClip, isChunkHitBlocked, isInert, locatePointer, type Group } from "../../ui/src/render/spatial"
import { HeadlessInput } from "../../testing/src/input"
import { headlessResources } from "../../testing/src/resources"
import { headlessText } from "../../testing/src/text"

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

function linearHoverScan(group: Group, point: { x: number; y: number }): unknown {
  if (!group.space.inverse || isInert(group) || !containsClip(group, point)) return undefined
  for (let i = group.items.length - 1; i >= 0; i--) {
    const item = group.items[i]
    if (item.kind === "group") {
      const hit = linearHoverScan(item, point)
      if (hit !== undefined) return hit
    } else if (!isChunkHitBlocked(item) && item.pointer?.locate(point).inside) {
      return item.pointer
    }
  }
  return undefined
}

function benchHitTest(count: number, rounds = 11, queriesPerRound = 256) {
  let pending: ((now: number) => void) | undefined
  let capturedInteraction: any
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
    viewport: () => ({ width: 1024, height: 1024, scale: 1 }),
    requestFrame(cb) {
      pending = cb
      return () => { if (pending === cb) pending = undefined }
    },
    connectInput(interaction) {
      capturedInteraction = interaction
      return new HeadlessInput(interaction, () => ({ width: 1024, height: 1024, scale: 1 }), headlessText, () => {})
    },
    onError(error) { throw error },
  })

  const cols = 64
  scene.update(() =>
    Grid({
      columns: Array.from({ length: cols }, () => 16),
      width: 1024,
      height: 1024,
      children: Array.from({ length: count }, (_, i) =>
        Rect({
          width: 14,
          height: 14,
          style: { fill: "#223344" },
          onClick: i % 4 === 0 ? () => {} : undefined,
        }),
      ),
    }),
  )
  while (pending) { const cb = pending; pending = undefined; cb(16) }

  const rootGroup: Group = capturedInteraction.root
  const points = Array.from({ length: queriesPerRound }, (_, i) => ({
    x: ((i * 97) % 1020) + 2,
    y: ((i * 53) % 1020) + 2,
  }))
  const scratch = {}

  // Warmup (builds HitIndex once)
  for (let i = 0; i < 64; i++) {
    hitHoverInGroup(rootGroup, points[i % points.length], scratch)
    linearHoverScan(rootGroup, points[i % points.length])
  }

  const bvhUs: number[] = []
  const linUs: number[] = []
  for (let r = 0; r < rounds; r++) {
    const t0 = Bun.nanoseconds()
    for (let i = 0; i < queriesPerRound; i++) hitHoverInGroup(rootGroup, points[i], scratch)
    bvhUs.push((Bun.nanoseconds() - t0) / 1e3 / queriesPerRound)

    const t1 = Bun.nanoseconds()
    for (let i = 0; i < queriesPerRound; i++) linearHoverScan(rootGroup, points[i])
    linUs.push((Bun.nanoseconds() - t1) / 1e3 / queriesPerRound)
  }

  scene.dispose()
  return { bvhUs: median(bvhUs), linUs: median(linUs) }
}

const r1024 = benchHitTest(1024)
const r4096 = benchHitTest(4096)
console.log(`SpatialSummary HitIndex BVH vs linear scan:`)
console.log(`  1,024 nodes: linear ${r1024.linUs.toFixed(2)} µs/query -> BVH ${r1024.bvhUs.toFixed(2)} µs/query (${(r1024.linUs / r1024.bvhUs).toFixed(1)}x)`)
console.log(`  4,096 nodes: linear ${r4096.linUs.toFixed(2)} µs/query -> BVH ${r4096.bvhUs.toFixed(2)} µs/query (${(r4096.linUs / r4096.bvhUs).toFixed(1)}x)`)
