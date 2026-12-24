// bun packages/perf/bench/text-layout.ts [checkout]
import { strict as assert } from "node:assert"
import { resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { median } from "../src/stats"

const base = resolve(process.argv[2] ?? ".", "packages")
const { createPureWebText }: typeof import("../../web/src/text/web-text-engine") = await import(pathToFileURL(resolve(base, "web/src/text/web-text-engine.ts")).href)
const font = "11px system-ui"
let measurements = 0
const context = {
  font, direction: "ltr" as const, textAlign: "left" as const, textBaseline: "alphabetic" as const,
  measureText(value: string) {
    measurements++
    const width = value.length * 6
    return { width, actualBoundingBoxLeft: 0, actualBoundingBoxRight: width, actualBoundingBoxAscent: 10, actualBoundingBoxDescent: 4 }
  },
}
const engine = createPureWebText(() => context)

function sample(name: string, repetitions: number, run: (index: number) => number, expected: number, maxMeasuresPerRun = 0) {
  const times: number[] = []
  for (let round = -20; round < 51; round++) {
    measurements = 0
    let checksum = 0
    const start = performance.now()
    for (let i = 0; i < repetitions; i++) checksum += run(i)
    const elapsed = performance.now() - start
    assert.equal(checksum, expected * repetitions)
    if (round >= 0) {
      assert(measurements <= maxMeasuresPerRun * repetitions, name + " exceeded its Canvas measurement budget")
      times.push(elapsed * 1000 / repetitions)
    }
  }
  console.log(JSON.stringify({ name, measurementsPerRun: measurements / repetitions, medianUs: median(times), samples: times.length }))
}

// A width change invalidates wrapping. Input analysis and natural width are already paid for.
for (const words of [200, 2000, 10000]) {
  const cache = engine.prepareText(undefined, { text: "hello world ".repeat(words / 2), font }, 0)
  sample(`first-line-of-${words}-words`, 40, i => {
    cache.wrap(i % 2 ? 40 : 43, 14, 1)
    return Number(cache.wrapped!.lines.length === 1 && cache.wrapped!.lines[0].text === "hello")
  }, 1)
}

// Web measures new labels through Canvas. Bound the warm pass by one read per label.
// The separate native text-runs benchmark requires zero calls for changing decimals.
const labels = Array.from({ length: 12000 }, (_, i) => ({ text: (i / 100).toFixed(2), font }))
sample("web-600-changing-labels", 20, frame => {
  let height = 0
  for (let i = 0; i < 600; i++) {
    const cache = engine.prepareText(undefined, labels[frame * 600 + i], 0)
    cache.wrap(80, 14, 1)
    height += cache.wrapped!.height
  }
  return height
}, 600 * 14, 600)
