import { DrawList, type Quad } from "../../ui/src/render/draw-list"

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

const noop = () => {}
const box = { x: 0, y: 0, width: 100, height: 24 }
const solid: Quad = { kind: 0, box, color: "#1e293b" }
const border: Quad = { kind: 2, box, color: "#3b82f6" }

function measureToggle(count: number, headroom: boolean, rounds = 11, togglesPerRound = 64) {
  const draws = new DrawList(noop)
  if (headroom) draws.reserveOrderHeadroom()
  const items = Array.from({ length: count }, (_, i) => {
    const item = draws.createItem(i)
    draws.store(item, [solid])
    return item
  })
  const layer = draws.createLayer()
  draws.arrange(layer, add => { for (const item of items) add(item, undefined) })
  draws.stack([layer])
  draws.rebuild()
  draws.order.flush(noop)

  // Warmup
  for (let w = 0; w < 16; w++) {
    draws.store(items[0], (w & 1) === 0 ? [solid, border] : [solid])
    draws.rebuild()
    draws.order.flush(noop)
  }

  const samplesUs: number[] = []
  let writesPerToggle = 0
  for (let r = 0; r < rounds; r++) {
    let totalWrites = 0
    const t0 = Bun.nanoseconds()
    for (let i = 0; i < togglesPerRound; i++) {
      draws.store(items[0], (i & 1) === 0 ? [solid, border] : [solid])
      draws.rebuild()
      totalWrites += draws.order.flush(noop)
    }
    samplesUs.push((Bun.nanoseconds() - t0) / 1e3 / togglesPerRound)
    writesPerToggle = totalWrites / togglesPerRound
  }
  return { us: median(samplesUs), writes: Math.round(writesPerToggle) }
}

const noHeadroom = measureToggle(4096, false)
const withHeadroom = measureToggle(4096, true)

console.log(`DrawList item[0] hover border toggle (4,096 items):`)
console.log(`  Unaligned (no headroom):  ${noHeadroom.us.toFixed(2)} µs/frame  (${noHeadroom.writes} order writes/frame)`)
console.log(`  Headroom-aligned rebuild: ${withHeadroom.us.toFixed(2)} µs/frame  (${withHeadroom.writes} order writes/frame)`)
console.log(`  Speedup:                  ${(noHeadroom.us / withHeadroom.us).toFixed(1)}x  (${(noHeadroom.writes / withHeadroom.writes).toFixed(1)}x fewer GPU order writes)`)
