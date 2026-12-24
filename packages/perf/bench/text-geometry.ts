// bun packages/perf/bench/text-geometry.ts [checkout]
import { strict as assert } from "node:assert"
import { resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { median } from "../src/stats"

const base = resolve(process.argv[2] ?? ".", "packages")
const path = (file: string) => pathToFileURL(resolve(base, file + ".ts")).href
const { createPureWebText }: typeof import("../../web/src/text/web-text-engine") = await import(path("web/src/text/web-text-engine"))
const { ParagraphSelection }: typeof import("../../ui/src/text/paragraph-selection") = await import(path("ui/src/text/paragraph-selection"))
const { ParagraphLinks }: typeof import("../../ui/src/text/paragraph-links") = await import(path("ui/src/text/paragraph-links"))
const font = "12px sans-serif"
const context = {
  font, direction: "ltr" as const, textAlign: "left" as const, textBaseline: "alphabetic" as const,
  measureText(text: string) {
    const width = text.length * 5
    return { width, actualBoundingBoxLeft: 0, actualBoundingBoxRight: width, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 }
  },
}
const engine = createPureWebText(() => context)
function sample(name: string, repetitions: number, run: (i: number) => boolean) {
  const times: number[] = []
  for (let round = 0; round < 16; round++) {
    let checksum = 0
    const start = performance.now()
    for (let i = 0; i < repetitions; i++) checksum += Number(run(round * repetitions + i))
    const elapsed = performance.now() - start
    assert.equal(checksum, repetitions, name)
    if (round >= 5) times.push(elapsed * 1000 / repetitions)
  }
  console.log(JSON.stringify({ name, medianUs: median(times), samples: times.length }))
}

for (const rows of [1, 4096]) {
  const props = { font, whiteSpace: "pre-wrap", lineHeight: 10, runs: [{ text: "abcd\n".repeat(rows), href: "/a" }] } as const
  const cache = engine.prepareParagraph(undefined, props, 0)
  cache.wrap(100, props)
  assert.equal(cache.wrapped!.lines.length, rows)
  const size = { width: 100, height: 10 * rows }
  const view = { cache, props, size, align: undefined }
  const selection = new ParagraphSelection(() => view, engine.measureText)
  const links = new ParagraphLinks(() => view, () => {})
  const row = (i: number) => rows - 1 - i % Math.min(32, rows)
  const count = rows === 1 ? 8192 : 48
  sample("first-caret-" + rows, rows === 1 ? 512 : 2, i => {
    // Force a new snapshot without including line breaking or allocating new fragment records.
    const local = Object.create(cache) as typeof cache
    local.wrapped = { ...cache.wrapped! }
    const fresh = new ParagraphSelection(() => ({ ...view, cache: local }), engine.measureText)
    return fresh.hitCaret({ x: 6, y: row(i) * 10 + 1 })?.offset === row(i) * 5 + 1
  })
  sample("hit-caret-" + rows, count, i => {
    const index = row(i)
    return selection.hitCaret({ x: i % 4 * 5 + 1, y: index * 10 + 1 })?.offset === index * 5 + i % 4
  })
  sample("hit-link-" + rows, count, i => {
    const index = row(i)
    const hit = links.at({ x: i % 4 * 5 + 1, y: index * 10 + 1 })
    return hit?.href === "/a" && hit.box.y === index * 10
  })
  sample("highlight-one-cell-" + rows, count, i => {
    const index = row(i), start = index * 5 + i % 4
    selection.setRange(start, { offset: start + 1 })
    const boxes = selection.highlights()
    return boxes.length === 1 && boxes[0].x === i % 4 * 5 && boxes[0].width === 5 && boxes[0].y === index * 10
  })
}

const props = { font, lineHeight: 10, runs: [{ text: "abcd\n" + "β".repeat(32768) }], maxLines: 1, whiteSpace: "pre-wrap" } as const
const cache = engine.prepareParagraph(undefined, props, 0)
cache.wrap(100, props)
sample("first-range-hidden-suffix", 2, () => {
  const local = Object.create(cache) as typeof cache
  local.wrapped = { ...cache.wrapped! }
  const selection = new ParagraphSelection(() => ({ cache: local, size: { width: 100, height: 10 }, align: undefined }), engine.measureText)
  return selection.textRange()?.end === 5
})
