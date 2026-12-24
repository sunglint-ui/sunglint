// bun packages/perf/bench/frame-scheduler.ts [checkout]
import { strict as assert } from "node:assert"
import { resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { median } from "../src/stats"

const source = resolve(process.argv[2] ?? ".", "packages/ui/src/runtime/frame-scheduler.ts")
const { FrameScheduler }: typeof import("../../ui/src/runtime/frame-scheduler") = await import(pathToFileURL(source).href)
const repetitions = 100_000
const noop = () => {}

for (const mode of ["coalesced", "deferred", "synchronous"] as const) {
  const times: number[] = []
  for (let round = -4; round < 9; round++) {
    let registrations = 0, frames = 0
    let deliver!: (now: number) => void
    const scheduler = new FrameScheduler({
      requestFrame(callback) {
        registrations++
        if (mode === "synchronous") callback(registrations)
        else deliver = callback
        return noop
      },
      onFrame() { return ++frames < repetitions && mode === "synchronous" },
      onCleanup: noop,
    })
    if (mode === "coalesced") scheduler.wake()
    const start = performance.now()
    if (mode === "synchronous") scheduler.wake()
    else if (mode === "coalesced") {
      for (let i = 0; i < repetitions; i++) scheduler.wake()
    } else {
      for (let i = 0; i < repetitions; i++) {
        scheduler.wake()
        deliver(i)
      }
    }
    const elapsed = performance.now() - start
    assert.equal(registrations, mode === "coalesced" ? 1 : repetitions)
    assert.equal(frames, mode === "coalesced" ? 0 : repetitions)
    scheduler.dispose()
    if (round >= 0) times.push(elapsed * 1e6 / repetitions)
  }
  console.log(JSON.stringify({ mode, repetitions, samples: times.length, medianNs: median(times) }))
}
