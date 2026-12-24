import { expect, test } from "bun:test"
import { createTestWasmWebText, type CanvasMeasureContext } from "../wasm-text-helper"
import bidiFactory from "bidi-js"
import { HeadlessInput } from "../../../testing/src/input"
import { createSignal, Paragraph } from "../../src"
import { baseLevel, resolveBidi } from "../../src/text/bidi"
import { createScene, FineTree, ParagraphSelection, type ParagraphCache } from "../../src/host"
import { ParagraphLinks } from "../../src/text/paragraph-links"
import { manualFrames, noResources } from "../harness"
import { observePresenter } from "./engine-presenter"
import { normalRows, projection, typeset, type TextCase } from "./text-reference"
import { shrinkTrace } from "./laws"
import { modelCheck } from "./model-checker"

const font = "10px sans-serif"
const tall = "14px sans-serif"
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" })
type Engine = ReturnType<typeof createTestWasmWebText>

function withEngine(run: (engine: Engine) => void) {
  const runtime = globalThis as { OffscreenCanvas?: unknown }
  const before = runtime.OffscreenCanvas
  const context: CanvasMeasureContext = {
    font, direction: "ltr", textAlign: "left", textBaseline: "alphabetic",
    measureText(text) {
      let width = 0
      for (const { segment } of graphemes.segment(text)) width += segment === "1" ? 3 : 5
      return { width, actualBoundingBoxLeft: 0, actualBoundingBoxRight: width,
        actualBoundingBoxAscent: this.font === tall ? 11 : 8, actualBoundingBoxDescent: this.font === tall ? 3 : 2 }
    },
  }
  runtime.OffscreenCanvas = class { getContext() { return { ...context } } }
  const engine = createTestWasmWebText(() => context)
  try { run(engine) }
  finally { engine.clearCache(); runtime.OffscreenCanvas = before }
}

const initial: TextCase = {
  runs: [{ text: "aß1", href: "/a" }, { text: "b\r\nאבגד" }], width: 15, height: 50, maxLines: 3, lineHeight: 10,
  align: "start", direction: "auto", overflow: "clip", textTransform: "none", letterSpacing: 0, tabularNums: false,
}

function reference(input: TextCase) {
  const result = typeset(input)
  const { points, ...interaction } = projection(input, result)
  const rows = result.rows.map(r => [r.top, r.height, r.baseline, r.width, r.rtl, r.cells.map(c => c.text).join("")])
  const size = [result.ideal, Math.min(input.width, result.ideal), result.height]
  return { points, spans: result.spans, expected: { size, rows, ...interaction } }
}

function subject(engine: Engine) {
  let cache: ParagraphCache
  let input: TextCase
  const read = () => ({ cache, size: input, props: input, align: input.align })
  const links = new ParagraphLinks(read, () => {})
  const selection = new ParagraphSelection(read, engine.measureText)
  return (next: TextCase, probes: Pick<ReturnType<typeof reference>, "points" | "spans">, revision = 0, eager = false) => {
    input = next
    const props = { ...input, font, whiteSpace: "pre-wrap" } as const
    cache = engine.prepareParagraph(cache, props, revision)
    if (eager) void cache.idealWidth
    const cap = cache.widthAtMost!(input.width, input.maxLines)
    cache.wrap(input.width, props)
    const layout = cache.wrapped!
    const rows = layout.lines.map(line => [line.y, line.height, line.baseline, line.width, line.direction === "rtl",
      line.fragments.map(f => f.direction === "rtl"
        ? Array.from(graphemes.segment(f.text), g => g.segment).reverse().join("") : f.text).join("")])
    const extent = selection.textRange()
    if (extent) selection.setRange(extent.start, { offset: extent.end })
    return {
      size: [cache.idealWidth, cap, layout.height], rows,
      range: extent && [extent.start, extent.end, selection.copy() ?? ""],
      carets: probes.points.map(point => {
        const caret = selection.hitCaret(point)
        return [caret?.offset, caret?.x]
      }),
      links: probes.points.map(point => links.at(point)?.href),
      selections: probes.spans.map(([a, b]) => {
        selection.setRange(a, { offset: b })
        return selection.highlights().map(box => [box.x, box.y, box.width, box.height])
      }),
    }
  }
}

const channels = ["size", "rows", "range", "carets", "links", "selections"] as const
const words = [
  "abcd", "aßa", "ﬃx", "abאבcd", "אבגד", "אבcdה", "ábc", "1a1", "12", "א1",
  "1א", "א12a", "abא12בa", "1a", "a1אב", "אa1ה", "אבa1", "🙂🙂", "a", "",
]

function generated(seed: number): TextCase {
  let state = seed
  const index = (n: number) => ((state = (Math.imul(1664525, state) + 1013904223) >>> 0) >>> 8) % n
  const pick = <T,>(values: readonly T[]) => values[index(values.length)]
  const text = Array.from({ length: 1 + index(3) }, (_, i) =>
    (i ? pick(["\r\n", "\f", "\n", "\r"]) : "") + pick(words)).join("")
  const cuts = Array.from(graphemes.segment(text), part => part.index)
  for (const match of text.matchAll(/\r\n/g)) cuts.push(match.index! + 1)
  const split = pick([...cuts, text.length])
  const runs = [text.slice(0, split), text.slice(split)].map((value, i) =>
    ({ text: value, href: index(2) ? "/" + i : undefined, font: index(3) ? undefined : tall }))
  return {
    runs, width: pick([0, 1, 3, 5, 6, 8, 10, 12, 15, 20, 35]), height: pick([0, 8, 11, 22, 80]), lineHeight: pick([10, 16]),
    maxLines: index(6), align: pick(["start", "center", "end"] as const),
    direction: pick(["auto", "ltr", "rtl"] as const), textTransform: index(2) ? "uppercase" : "none",
    overflow: index(2) ? "ellipsis" : "clip", letterSpacing: pick([-1, 0, 1]), tabularNums: Boolean(index(2)),
  }
}

test("the typesetter has no production, Pretext, measurement or harness dependencies", async () => {
  const source = await Bun.file(new URL("./text-reference.ts", import.meta.url)).text()
  expect(new Bun.Transpiler({ loader: "ts" }).scanImports(source)).toEqual([])
})

const documents = [["aß1", "b\r\nאבגד"], ["אב", "\n1a1"], ["אa1", "ה"], ["á", "ﬃx\n🙂"]] as const
const seed = { document: 0, narrow: false, truncate: false, uppercase: false, flipLinks: false }
type State = typeof seed
const actions = ["document", "narrow", "truncate", "uppercase", "flipLinks"] as const
type Action = typeof actions[number]

function change(state: State, event: Action): State {
  return event === "document" ? { ...state, document: (state.document + 1) % documents.length } :
    { ...state, [event]: !state[event] }
}

function declaration(s: State): TextCase {
  return {
    ...initial,
    runs: documents[s.document].map((text, i) => ({
      text, font: i ? tall : font, href: i === Number(s.flipLinks) ? "/" + i : undefined,
    })),
    width: s.narrow ? 10 : 24, maxLines: s.truncate ? 1 : 3, overflow: "ellipsis",
    textTransform: s.uppercase ? "uppercase" : "none", letterSpacing: s.document === 2 ? -1 : 0,
    direction: s.document === 1 ? "ltr" : "auto",
  }
}

test("exhaustive BFS compares retained text with an independent typesetter after each edit", () => withEngine(engine => {
  const observe = (from: State, trace: readonly Action[]) => {
    const render = subject(engine)
    let state = from
    const publish = () => {
      const input = declaration(state)
      const { expected, ...probes } = reference(input)
      return { expected, actual: render(input, probes) }
    }
    let result = publish()
    for (const event of trace) {
      state = change(state, event)
      result = publish()
    }
    return { state, ...result }
  }
  type Result = ReturnType<typeof observe>
  const report = modelCheck<State, Action, Result>({
    name: "TextReference", initial: seed, events: () => actions, step: (s, e) => observe(s, [e]),
    transitionInvariants: channels.map(channel => ({
      name: "current-" + channel,
      check: (_, __, r) => Bun.deepEquals(r.actual[channel], r.expected[channel]),
      fault(s, e, r) {
        // Lose exactly one invalidation, retaining the channel's previous observable value.
        if (channel === "links" && e !== "flipLinks") return
        const old = reference(declaration(s)).expected[channel]
        if (!Bun.deepEquals(old, r.expected[channel])) return { ...r, actual: { ...r.actual, [channel]: old } }
      },
    })),
  }, (trace, result) => expect(observe(seed, trace)).toEqual(result))
  expect([report.states, report.transitions]).toEqual([64, 320])
}))

type Edit = Partial<TextCase> & { invalidate?: boolean; eager?: boolean }
function replay(engine: Engine, edits: readonly Edit[]) {
  engine.clearCache()
  const render = subject(engine)
  let input = initial, revision = 0
  for (const [step, { invalidate, eager, ...patch }] of edits.entries()) {
    input = { ...input, ...patch }
    if (invalidate) { revision++; engine.clearCache() }
    const { expected, ...probes } = reference(input)
    const actual = render(input, probes, revision, eager)
    for (const channel of channels) if (!Bun.deepEquals(actual[channel], expected[channel])) {
      return { channel, step, expected: expected[channel], actual: actual[channel] }
    }
  }
}

function verify(engine: Engine, edits: readonly Edit[], label: string) {
  const failure = replay(engine, edits)
  if (!failure) return
  const reduced = shrinkTrace(edits.slice(0, failure.step + 1), trace => replay(engine, trace)?.channel === failure.channel)
  throw new Error(label + " " + JSON.stringify(replay(engine, reduced)) + "\nReduced history " + JSON.stringify(reduced))
}

test("seeded text histories preserve the measured, visible and interactive projections", () => withEngine(engine => {
  const stress = process.env.SUNGLINT_ORACLE_STRESS === "1"
  for (let i = 1; i <= (stress ? 512 : 64); i++) {
    const edits: Edit[] = []
    for (let j = 0; j < (stress ? 64 : 32); j++) {
      const input = generated((i * 64 + j) * 912783)
      switch (j % 8) {
        case 1: edits.push({ width: input.width, height: input.height }); break
        case 2: edits.push({ overflow: input.overflow, maxLines: input.maxLines, eager: true }); break
        case 3: edits.push({ runs: input.runs }); break
        case 4: edits.push({ letterSpacing: input.letterSpacing, tabularNums: input.tabularNums }); break
        case 5: edits.push({ direction: input.direction, align: input.align, lineHeight: input.lineHeight }); break
        case 6: edits.push({ invalidate: true, textTransform: input.textTransform }); break
        default: edits.push(input)
      }
    }
    verify(engine, edits, "seed " + i)
  }
}))

test("consumption, direction and tracking survive run boundaries inside a hard break or directional island", () => withEngine(engine => {
  for (const br of ["\r", "\n", "\r\n", "\f"]) for (const direction of ["ltr", "rtl", "auto"] as const) {
    for (const value of ["אב", "ab", "1a1", "אa1ה", "a1אב", "א12a"]) {
      const source = value + br + "1a1"
      for (const letterSpacing of [-1, 0, 1]) {
        const edits = Array.from({ length: source.length + 1 }, (_, i) => ({
          ...initial, width: 28, direction, letterSpacing, runs: [{ text: source.slice(0, i) }, { text: source.slice(i), href: "/tail" }],
        }))
        verify(engine, edits, JSON.stringify({ source, letterSpacing, direction }))
      }
    }
  }
}))

test("resolved levels and base direction are independent of preceding hard paragraphs", () => {
  for (const direction of ["ltr", "rtl", "auto"] as const) {
    const resolve = (source: string, start: number) => {
      const layout = resolveBidi(source, direction, true)
      return [baseLevel(layout, start, direction), layout?.levels.slice(start) ?? new Uint8Array(source.length - start)]
    }
    for (const prefix of ["אבגד", "a", "ب", "א\nf\nא", "\u202b1"]) for (const br of ["\n", "\r", "\f", "\r\n", "\u2029"]) {
      for (const suffix of ["1a1", "-1a", "\u00ad1b", "1 אב", "1(2)a", "\u2066a\u2069א", "🙂א"]) {
        expect(resolve(prefix + br + suffix, prefix.length + br.length)).toEqual(resolve(suffix, 0))
      }
    }
  }
})

test("strong and numeric runs plus a late fallback match a full per-paragraph bidi analysis", () => {
  const bidi = bidiFactory()
  const words = [""]
  // Every class word through length four, including every first-strong and preceding-strong context.
  for (let i = 0; words[i].length < 4; i++) for (const c of "aאا1١") words.push(words[i] + c)
  for (const direction of ["ltr", "rtl", "auto"] as const) {
    for (const suffix of ["\n", " (א) a\n"]) {
      const parts = words.map(word => word + suffix)
      const { levels, paragraphs } = resolveBidi(parts.join(""), direction, true)!
      let start = 0
      expect(paragraphs).toHaveLength(parts.length)
      for (const [i, part] of parts.entries()) {
        const full = bidi.getEmbeddingLevels(part, direction)
        expect([paragraphs[i].level, ...levels.subarray(start, start + part.length)])
          .toEqual([full.paragraphs[0].level, ...full.levels])
        start += part.length
      }
    }
  }
})

test("equivalent bidi classes may share levels while N0 preserves bracket identity", () => {
  const parts = [
    "(א)א", "(א]א", "(a)a", "(a]a", "(aא)א", "(aא]א", "א-a.2", "ב+c,9", "אב١", "גד٣", "🙂a", "a\u0301", "", "", "אב", "\t", "z",
  ]
  for (const direction of ["ltr", "rtl", "auto"] as const) {
    for (const br of ["\n", "\x1c", "\x1d", "\x1e", "\x85", "\u2029"]) {
      const inputs = parts.map(text => text + br)
      const { levels, paragraphs } = resolveBidi(inputs.join(""), direction, true)!
      expect(paragraphs).toHaveLength(inputs.length)
      let start = 0
      for (const [i, input] of inputs.entries()) {
        const alone = resolveBidi(input, direction, true)
        const end = start + input.length
        expect(paragraphs[i]).toEqual({ start, end: end - 1, level: baseLevel(alone, 0, direction) })
        expect(Array.from(levels.subarray(start, end))).toEqual(Array.from(alone?.levels ?? new Uint8Array(input.length)))
        start = end
      }
    }
  }
})

test("plain and single-run normal text independently agree with collapsed word boundaries", () => withEngine(engine => {
  for (const gap of [" ", "  \t ", "\r\n", "\n", "\f"]) for (const a of ["", "1", "ab", "abcd1a"]) {
    for (const b of ["", "1", "a1", "ab cdef"]) {
      const text = gap + a + gap + b + gap
      const plain = engine.prepareText(undefined, { text, font }, 0)
      const props = { font, whiteSpace: "normal", lineHeight: 10, runs: [{ text }], overflow: "clip" } as const
      const rich = engine.prepareParagraph(undefined, props, 0)
      for (const maxLines of [1, 9, 2]) for (const width of [0, 3, 5, 8, 10, 15, 19, 25, 50, 8]) {
        const { rows, ideal } = normalRows(text, width, maxLines)
        plain.wrap(width, 10, maxLines)
        rich.wrap(width, { ...props, maxLines })
        expect([plain.idealWidth, rich.idealWidth, plain.wrapped!.height, rich.wrapped!.height])
          .toEqual([ideal, ideal, 10 * rows.length, 10 * rows.length])
        expect(plain.wrapped!.lines.map(line => {
          if (!("y" in line)) throw new Error("Missing line box")
          const { text, y, height, baseline } = line
          return { text, y, height, baseline }
        })).toEqual(rows.map(({ width, ...line }) => line))
        expect(rich.wrapped!.lines.map(({ fragments, width, y, height, baseline }) =>
          ({ text: fragments.map(f => f.text).join(""), width, y, height, baseline }))).toEqual(rows)
      }
    }
  }
}))

test("submitted line textures and link decorations follow the independently positioned cells", () => withEngine(engine => {
  const gpu = observePresenter(false, [])
  const clock = manualFrames()
  const viewport = () => ({ width: 120, height: 120, scale: 1 })
  const scene = createScene({
    ...noResources, viewTree: new FineTree(), text: engine, presenter: gpu.presenter, lineTextures: gpu.lineTextures,
    viewport, requestFrame: clock.requestFrame, connectInput: host => new HeadlessInput(host, viewport, engine, () => {}),
    onError(error) { throw error },
  })
  const [data, update] = createSignal<TextCase>({
    ...initial, height: 60, maxLines: 2, tabularNums: true, textTransform: "uppercase", overflow: "ellipsis",
  })
  try {
    scene.update(() => Paragraph({
      font, height: 60, lineHeight: 10, whiteSpace: "pre-wrap", maxLines: 2, overflow: "ellipsis",
      tabularNums: true, textTransform: "uppercase",
      get width() { return data().width }, get align() { return data().align }, get runs() { return data().runs },
    }))
    let now = 0
    for (const width of [20, 10, 30, 15, 25]) for (const align of ["center", "start", "end"] as const) {
      for (const [a, b, link] of [["a", "b", true], ["c", "d", true], ["c", "d", false]] as const) {
        update({ ...data(), width, align, runs: [
          { text: a + "ß1", href: link ? "/a" : undefined }, { text: b + "\n12", font: tall },
        ] })
        clock.run(now += 16)
        const { rows } = typeset(data())
        const { paint, ink } = gpu.observe()
        // Decode submitted quads and raster commands. The texture has a 1px guard on each side.
        const images = paint.filter(([kind]) => kind === 6)
        expect(images.map(([, box]) => box)).toEqual(rows.map(r => [r.origin - 1, r.top, r.width + 2, r.height]))
        expect(ink.map(([w, h, baseline]) => [w, h, baseline])).toEqual(rows.map(r => [r.width + 2, r.height, r.baseline]))
        const glyphs = ink.flatMap(([, , baseline, fragments], i) => {
          const [x, y] = images[i][1]
          return fragments.flatMap(([text, dx]) => Array.from(text, (ch, j) => [ch, x + 1 + dx + 5 * j, y + baseline]))
        })
        expect(glyphs).toEqual(rows.flatMap(r => r.cells.map(c => [c.text, r.origin + c.x + c.bearing, r.top + r.baseline])))
        const rules = paint.filter(([kind]) => kind === 0).flatMap(([, [x, y, w, h]]) =>
          Array.from({ length: w / 5 }, (_, i) => [x + 5 * i, y, h]))
        expect(rules).toEqual(rows.flatMap(r => r.cells.filter(c => data().runs[c.run]?.href)
          .map(c => [r.origin + c.x, r.top + r.baseline + 1, 1])))
      }
    }
  } finally { scene.dispose() }
}))

test("retained paragraphs match the independent typesetter through edits on both sides of each seam", () => withEngine(engine => {
  for (const separator of ["\n", "\r", "\r\n", "\f"]) for (const maxLines of [2, 4, 9]) {
    const edits: Edit[] = []
    for (const lead of ["", "a", "🙂", "abאבcd", "ß1", ""]) {
      const runs = [
        ...(lead ? [{ text: lead + separator, href: "/head" }] : []),
        { text: "א12a" + separator[0], href: "/island" },
        { text: separator.slice(1) + "ﬃx" + separator, font: tall, href: "/tail" },
        { text: "abc" },
      ]
      edits.push({ ...initial, runs, maxLines, overflow: "ellipsis", textTransform: "uppercase", width: 17, height: 100 })
      edits.push({ runs: [...runs.slice(0, -1), { text: "ab" + separator + "א" }] })
      edits.push({ runs: [...runs.slice(0, -1), { text: "" }] })
      edits.push({ runs: [{ text: "á" + separator }, ...runs], overflow: "clip", width: 25 })
    }
    verify(engine, edits, "moved paragraphs " + JSON.stringify({ separator, maxLines }))
  }
}))
