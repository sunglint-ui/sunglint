// bun packages/perf/bench/text-flow.ts [checkout]
import { strict as assert } from "node:assert"
import { resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { median } from "../src/stats"

const base = resolve(process.argv[2] ?? ".", "packages")
const { createPureWebText }: typeof import("../../web/src/text/web-text-engine") = await import(pathToFileURL(resolve(base, "web/src/text/web-text-engine.ts")).href)
const font = "12px sans-serif"
const context = {
  font, direction: "ltr" as const, textAlign: "left" as const, textBaseline: "alphabetic" as const,
  measureText(text: string) {
    const width = text.length * 5
    return { width, actualBoundingBoxLeft: 0, actualBoundingBoxRight: width, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 }
  },
}
const engine = createPureWebText(() => context)
const warmup = 5
const rounds = 16
function sample(name: string, repetitions: number, run: (i: number) => number, expected: number) {
  const times: number[] = []
  for (let round = 0; round < rounds; round++) {
    let checksum = 0
    const start = performance.now()
    for (let i = 0; i < repetitions; i++) checksum += run(round * repetitions + i)
    const elapsed = performance.now() - start
    assert.equal(checksum, expected * repetitions)
    if (round >= warmup) times.push(elapsed * 1000 / repetitions)
  }
  console.log(JSON.stringify({ name, medianUs: median(times), samples: times.length }))
}

for (const [name, separator] of [["lf", "\n"], ["cr", "\r"], ["ff", "\f"]] as const) {
  const props = { font, whiteSpace: "pre-wrap", maxLines: 1, overflow: "ellipsis", lineHeight: 10,
    runs: [{ text: ["אבגד", "abc", "אבגד".padEnd(20, "a")].join(separator) + separator + ("abc אב" + separator).repeat(4096) }] } as const
  sample("one-visible-" + name, 2, revision => {
    const cache = engine.prepareParagraph(undefined, props, revision)
    cache.wrap(20, props)
    const line = cache.wrapped!.lines[0]
    return Number(line.direction === "rtl" && line.fragments[0].text === "…" && line.fragments[1].text === "אבג" &&
      line.fragments[1].source?.end === 3 && cache.wrapped!.lines.length === 1)
  }, 1)
}

const rows = 4096
const full = { font, whiteSpace: "pre-wrap", lineHeight: 10, runs: [{ text: "abcd\nאבגד\n".repeat(rows / 2) }] } as const
const cache = engine.prepareParagraph(undefined, full, 0)
sample("all-alternating-rows", 1, i => {
  cache.wrap(100 + i % 2, full)
  let count = 0
  for (const [index, row] of cache.wrapped!.lines.entries()) {
    count += Number(row.direction === (index % 2 ? "rtl" : "ltr") && row.fragments[0].source?.start === index * 5)
  }
  return count
}, rows)

// Resolve fresh embedding levels. Rewrapping a prepared paragraph reuses its previous analysis.
const { resolveBidi }: typeof import("../../ui/src/text/bidi") = await import(pathToFileURL(resolve(process.argv[2] ?? ".", "packages/ui/src/text/bidi.ts")).href)
const unique = Array.from({ length: rows }, (_, i) => (i % 2 ? "אבגד" : "abcd") + i + "\n").join("")
const punctuated = unique.replace(/(\d+)\n/g, ": ($1)\n")
const differentLevels = Array.from({ length: rows }, (_, i) =>
  Array.from(i.toString(2).padStart(12, "0"), bit => bit === "1" ? "א" : "a").join("") + "\n").join("")
for (const [name, text, count, base] of [
  ["single", "אבגדabcd".repeat(2560), 1, () => 1],
  ["repeated", full.runs[0].text, rows, (i: number) => i % 2],
  ["unique", unique, rows, (i: number) => i % 2],
  ["punctuated", punctuated, rows, (i: number) => i % 2],
  ["distinct-levels", differentLevels, rows, (i: number) => i >>> 11],
  ["distinct-brackets", differentLevels.replaceAll("\n", "(1)\n"), rows, (i: number) => i >>> 11],
  ["blank", "א\n" + "\n".repeat(rows - 1), rows, (i: number) => Number(!i)],
] as const) {
  sample("bidi-" + name, 1, () => {
    const { levels, paragraphs } = resolveBidi(text, "auto", true)!
    let correct = 0
    for (const [i, p] of paragraphs.entries()) {
      correct += Number(p.level === base(i) && levels[p.start] === p.level)
    }
    return correct
  }, count)
}

// Distinct paragraphs exceed the short-document pool. Supply the same immutable
// strings to each checkout and include natural width, wrapping and publication.
const sections = Array.from({ length: 1024 }, (_, i) => (i % 2 ? "אבגד " : "hello ") + "word ".repeat(5) + i + "\n")
const article = sections.join("")
const midpoint = article.indexOf(sections[512])
const phases = { prepare: [] as number[], natural: [] as number[], wrap: [] as number[] }
for (const [scenario, repetitions, suffix = ""] of [
  ["append", 3], ["middle", 3], ["head", 3], ["cold", 1], ["clip", 3],
  ["middle", 16, "-series"], ["clip", 512, "-series"],
] as const) {
  let previous: ReturnType<typeof engine.prepareParagraph> | undefined
  const variants = Array.from({ length: 24 }, (_, i) => {
    const token = String(i).padStart(2, "0")
    const content = scenario === "append" ? article + "a".repeat(i + 1) :
      scenario === "middle" ? article.replace("512\n", "x" + token + "\n") :
      scenario === "head" && i % 2 ? "head\n" + article : article
    return { font, whiteSpace: "pre-wrap", lineHeight: 10, runs: [{ text: content }],
      maxLines: scenario === "clip" ? 1 : undefined } as const
  })
  sample("paragraph-" + scenario + suffix, repetitions, i => {
    const props = variants[i % variants.length]
    const hot = scenario !== "cold" && scenario !== "clip"
    // Time the original cold workload in place. A separate loop changes the
    // optimization and measurement-cache history inherited from the edit scenes.
    const trace = scenario === "cold" && i >= warmup
    const start = trace ? performance.now() : 0
    const next = engine.prepareParagraph(hot ? previous : undefined, props, 0)
    const prepared = trace ? performance.now() : 0
    const width = scenario === "clip" ? next.widthAtMost!(50, 1) : next.idealWidth
    const measured = trace ? performance.now() : 0
    next.wrap(300, props)
    if (trace) {
      phases.wrap.push((performance.now() - measured) * 1000)
      phases.natural.push((measured - prepared) * 1000)
      phases.prepare.push((prepared - start) * 1000)
    }
    previous = next
    const { height, lines } = next.wrapped!
    if (scenario === "clip") return Number(width === 50 && height === 10 && lines.length === 1)
    const shifted = scenario === "head" && i % 2 === 1
    const count = sections.length + Number(shifted || scenario === "append")
    const middle = lines[512 + Number(shifted)].fragments[0]
    const end = Math.max(...lines[count - 1].fragments.map(f => f.source!.end))
    return Number(width === 175 && height === count * 10 && lines.length === count &&
      middle.source!.start === midpoint + (shifted ? 5 : 0) &&
      end === props.runs[0].text.length && (scenario !== "middle" || middle.text.endsWith("x" + String(i % variants.length).padStart(2, "0"))))
  }, 1)
}

for (const [phase, times] of Object.entries(phases)) {
  console.log(JSON.stringify({ name: "paragraph-cold-" + phase, medianUs: median(times), samples: times.length }))
}

// Exercise full-item projection, nontrivial grapheme boundaries and narrow partial ranges separately.
for (const [name, content, width] of [
  ["latin", article.replaceAll("אבגד", "word"), 300],
  ["marks", article.replaceAll("אבגד", "א\u05b7בגד").replaceAll("hello", "he\u0301llo"), 300],
  ["narrow", article, 80],
] as const) {
  const props = { font, whiteSpace: "pre-wrap", lineHeight: 10, runs: [{ text: content }] } as const
  sample("full-" + name, 1, () => {
    const next = engine.prepareParagraph(undefined, props, 0)
    const natural = next.idealWidth
    next.wrap(width, props)
    const { lines, height } = next.wrapped!
    const end = Math.max(...lines.at(-1)!.fragments.map(f => f.source!.end))
    return Number(natural === (name === "marks" ? 180 : 175) && height === lines.length * 10 &&
      (name === "narrow" ? lines.length > sections.length : lines.length === sections.length) && end === content.length)
  }, 1)
}

// Each round presents new final words to Pretext. The repeated case instead
// measures a bounded dictionary of identical inputs in a new document.
const fresh = Array.from({ length: rounds }, (_, round) => ({
  font, whiteSpace: "pre-wrap", runs: [{ text: sections.map((s, i) =>
    s.replace(/\d+\n$/, String(round * sections.length + i).padStart(5, "0") + "\n")).join("") }],
} as const))
const repeated = { font, whiteSpace: "pre-wrap", runs: [{ text: sections.slice(0, 16).join("").repeat(64) }] } as const
sample("natural-fresh", 1, i => engine.prepareParagraph(undefined, fresh[i], 0).idealWidth, 180)
sample("natural-repeated", 1, () => engine.prepareParagraph(undefined, repeated, 0).idealWidth, 165)

// A late witness proves all lower caps without visiting the rest of the text.
// Exercise increasing limits as well as repeated queries on a retained document.
const capped = engine.prepareParagraph(undefined, { font, whiteSpace: "pre-wrap", runs: [{ text: article }] }, 0)
assert.equal(capped.widthAtMost!(175), 175)
sample("natural-saturated", 128, i => {
  const limit = 171 + i % 5
  return Number(capped.widthAtMost!(limit) === limit)
}, 1)
const staircase = { font, whiteSpace: "pre-wrap", runs: [{
  text: Array.from({ length: 256 }, (_, i) => "x".repeat(1 + Math.floor(i / 4)) + "\n").join(""),
}] } as const
sample("natural-increasing", 1, () => {
  const next = engine.prepareParagraph(undefined, staircase, 0)
  let sum = 0
  for (let limit = 5; limit <= 320; limit += 5) sum += next.widthAtMost!(limit)
  return sum
}, 10400)

// Re-run short operations in larger samples so a single timer tick or collection
// doesn't decide the comparison. Each revision starts outside the document pool.
for (const count of [2, 3, 8, 16, 128]) {
  const props = { font, whiteSpace: "pre-wrap", runs: [{ text: sections.slice(0, count).join("") }] } as const
  const expected = Math.max(...sections.slice(0, count).map(row => (row.length - 1) * 5))
  sample("full-rows-" + count, Math.ceil(512 / count), i => {
    const next = engine.prepareParagraph(undefined, props, i)
    const width = next.idealWidth
    next.wrap(300, props)
    return Number(next.wrapped!.lines.length === count && width === expected)
  }, 1)
}
