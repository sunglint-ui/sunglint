// bun packages/perf/bench/compositor-segments.ts [checkout]
import { strict as assert } from "node:assert"
import { resolve } from "node:path"
import { pathToFileURL } from "node:url"
import type { Batch } from "@sunglint/ui/host"
import { median } from "../src/stats"

const source = (path: string) => pathToFileURL(resolve(process.argv[2] ?? ".", "packages", path)).href
const { publishBatches }: typeof import("../../ui/src/host") = await import(source("ui/src/host.ts"))
const { NativeDrawStream }: typeof import("../../native/src/gpu/draw-stream") = await import(source("native/src/draw-stream.ts"))
const viewport = { width: 1280, height: 800, pixelWidth: 2560, pixelHeight: 1600 }
const bounds = { x: 120, y: 180, width: 64, height: 40 }

for (const size of [25, 500, 4000]) {
  const backdrop = { sigma: 5, maxDisplacement: 40, measure: () => bounds }
  const make = (shift: number): Batch[] => Array.from({ length: size }, (_, start) => (
    { start, count: 1, texture: 1 + (start + shift) % 2 }
  ))
  const plain = publishBatches(make(0))
  const versions = [0, 1].map(shift => {
    const items = make(shift)
    items.push({ start: size, count: 1, shader: 7 + shift, backdrop })
    return publishBatches(items)
  })
  for (const change of ["plain", "static", "sigma", "republish"] as const) {
    const stream = new NativeDrawStream()
    const iterations = Math.min(4096, Math.max(128, Math.ceil(240000 / size / 2) * 2))
    const frame = (i: number) => {
      backdrop.sigma = change === "sigma" && i % 2 ? 1 : 5
      const input = change === "plain" ? plain : change === "republish" ? publishBatches(versions[i % 2]) : versions[0]
      const packet = stream.prepare(input, viewport)
      packet.commit()
      return packet
    }
    const first = frame(0)
    const words = (size + (change === "plain" ? 0 : 2)) * 8
    assert.equal(first.draws.length, words)
    const expected = first.draws.slice()
    const times: number[] = []
    for (let sample = -3; sample < 9; sample++) {
      const start = performance.now()
      for (let i = 0; i < iterations; i++) frame(i)
      if (sample >= 0) times.push((performance.now() - start) * 1000 / iterations)
      const packet = frame(0)
      assert.deepEqual(packet.draws, expected)
    }
    frame(1)
    // Before segmentation every mixed packet was encoded in full.
    const encoded = stream.encodedWords ?? (change === "plain" ? 0 : words)
    const copied = stream.copiedWords ?? 0
    console.log(JSON.stringify({ size, change, medianUs: median(times), words, encoded, copied }))
  }
}
