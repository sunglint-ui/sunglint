import { expect, test } from "bun:test"
import {
  FineTree, FrameSubmission, ParagraphSelection, createScene, quadRecordWords,
  type ParagraphCache, type ParagraphProps, type RenderFrame,
} from "@sunglint/ui/host"
import { Paragraph } from "@sunglint/ui"
import { ParagraphLinks } from "../../ui/src/text/paragraph-links"
import { cellBox, inkX, paragraphLineOffset } from "../../ui/src/text/paragraph-geometry"
import { manualFrames, noResources } from "../../ui/test/harness"
import { shrinkTrace } from "../../ui/test/formal/laws"
import { HeadlessInput } from "../../testing/src/input"
import { loadWindowAddon, nativePlatform } from "../src/gpu/addon"
import { createNativeText } from "../src/text/text"
import { createNativeAtlas } from "../src/gpu/texture-atlas"

const addon = loadWindowAddon(nativePlatform()!)
const basePresenter = { maxTextureDimension2D: 4096, uploadTexture: () => 1, releaseTexture() {} }

const multilingualSnippets = [
  "AV To fi ffi",
  "مرحبا بالعالم 123",
  "אבגד (1-2) הו",
  "\u2067abc\u2069 123",
  "\u2068אב\u2069 a",
  "नमस्ते क्ष",
  "ภาษาไทย",
  "中文 日本語 한국어",
  "👩🏽‍💻 👨‍👩‍👧‍👦 🇺🇸",
  "ΟΔΥΣΣΕΥΣ ß İ",
  "123.45 0.99",
  "AV\nאב\r\nمرحبا",
  "fi\fTo\n12.34",
  "a\u0301V",
  "",
]

const realFonts = [
  "14px system-ui, sans-serif",
  "16px Helvetica, sans-serif",
  "15px Georgia, serif",
  "13px Menlo, monospace",
] as const

interface NativeCase {
  runs: readonly { text: string; font?: string; href?: string; underline?: boolean; strikethrough?: boolean }[]
  width: number
  height: number
  maxLines: number
  lineHeight: number
  whiteSpace: "pre-wrap" | "normal"
  direction: "auto" | "ltr" | "rtl"
  align: "start" | "center" | "end"
  overflow: "clip" | "ellipsis"
  textTransform: "none" | "uppercase" | "lowercase"
  letterSpacing: number
  tabularNums: boolean
}

const round = (n: number) => Math.round(n * 1e4) / 1e4

function observeNative(
  engine: ReturnType<typeof createNativeText>["text"],
  cache: ParagraphCache | undefined,
  input: NativeCase,
  revision: number,
  cold: boolean,
) {
  if (cold) engine.clearCache()
  const props: ParagraphProps = { ...input, font: realFonts[0] }
  const next = engine.prepareParagraph(cold ? undefined : cache, props, revision)
  // Force all natural widths before the cold reference consumes its visible row budget.
  if (cold) void next.idealWidth
  next.wrap(input.width, props)
  const layout = next.wrapped!
  const view = () => ({ cache: next, size: input, props, align: input.align })
  const links = new ParagraphLinks(view, () => {})
  const selection = new ParagraphSelection(view, engine.measureText)
  const extent = selection.textRange()
  let copy: string | undefined
  if (extent) {
    selection.setRange(extent.start, { offset: extent.end })
    copy = selection.copy()
  }
  const carets: (readonly [number | undefined, number | undefined])[] = []
  const hitLinks: (string | undefined)[] = []
  for (const line of layout.lines) {
    if (line.y >= input.height) break
    const step = Math.max(4, Math.floor(input.width / 8))
    for (let x = -2; x <= input.width + 2; x += step) {
      const c = selection.hitCaret({ x, y: line.y + 1 })
      carets.push([c?.offset, c ? round(c.x) : undefined])
      hitLinks.push(links.at({ x, y: line.y + 1 })?.href)
    }
  }
  const highlights: number[][][] = []
  if (extent && extent.end > extent.start) {
    const mid = Math.floor((extent.start + extent.end) / 2)
    for (const [a, b] of [[extent.start, mid], [mid, extent.end], [extent.start, extent.end]] as const) {
      selection.setRange(a, { offset: b })
      highlights.push(selection.highlights().map(h => [round(h.x), round(h.y), round(h.width), round(h.height)]))
    }
  }
  return {
    cache: next,
    obs: {
      height: round(layout.height),
      rows: layout.lines.map(l => ({
        y: round(l.y), height: round(l.height), baseline: round(l.baseline),
        width: round(l.width), left: round(l.left), right: round(l.right), direction: l.direction,
        frags: l.fragments.map(f => [f.text, round(f.x), round(f.advance), f.direction, f.paintOffset ? round(f.paintOffset) : 0]),
      })),
      range: extent ? [extent.start, extent.end, copy] : undefined,
      carets,
      hitLinks,
      highlights,
    },
  }
}

test("real native CoreText/DirectWrite hot incremental engine matches cold full-text reference across multilingual histories", () => {
  const hot = createNativeText(addon, basePresenter)
  const cold = createNativeText(addon, basePresenter)

  function gen(seed: number): NativeCase {
    let s = seed
    const next = (n: number) => ((s = (Math.imul(1664525, s) + 1013904223) >>> 0) >>> 8) % n
    const pick = <T,>(arr: readonly T[]) => arr[next(arr.length)]
    const runs = Array.from({ length: 1 + next(3) }, (_, i) => ({
      text: pick(multilingualSnippets),
      font: next(2) ? undefined : pick(realFonts),
      href: next(2) ? `/n${i}` : undefined,
      underline: next(3) === 0,
      strikethrough: next(4) === 0,
    }))
    return {
      runs,
      width: pick([0, 24, 60, 120, 260]),
      height: pick([0, 24, 64, 180]),
      maxLines: pick([0, 1, 2, 4, Infinity]),
      lineHeight: pick([16, 22, 32]),
      whiteSpace: pick(["pre-wrap", "normal"] as const),
      direction: pick(["auto", "ltr", "rtl"] as const),
      align: pick(["start", "center", "end"] as const),
      overflow: pick(["clip", "ellipsis"] as const),
      textTransform: pick(["none", "uppercase", "lowercase"] as const),
      letterSpacing: pick([0, -0.5, 1]),
      tabularNums: Boolean(next(2)),
    }
  }

  type Step = { input: NativeCase; revision: number }
  function replay(steps: readonly Step[]) {
    hot.text.clearCache()
    let hotCache: ParagraphCache | undefined
    for (let i = 0; i < steps.length; i++) {
      const { input, revision } = steps[i]
      const h = observeNative(hot.text, hotCache, input, revision, false)
      hotCache = h.cache
      const c = observeNative(cold.text, undefined, input, revision, true)
      if (!Bun.deepEquals(h.obs, c.obs)) return { step: i, expected: c.obs, actual: h.obs }
    }
  }

  try {
    for (let seed = 1; seed <= 24; seed++) {
      const steps: Step[] = []
      let revision = 0
      let current = gen(seed * 7919)
      for (let j = 0; j < 14; j++) {
        const next = gen((seed * 37 + j) * 104729)
        if (j % 5 === 4) revision++
        current = j % 3 === 0 ? next : { ...current, width: next.width, maxLines: next.maxLines, overflow: next.overflow, align: next.align }
        steps.push({ input: current, revision })
      }
      // Hold typography fixed while whole hard paragraphs move between run owners.
      const body = multilingualSnippets[seed % multilingualSnippets.length]
      const common = { ...current, whiteSpace: "pre-wrap" as const, width: 120, height: 160, letterSpacing: 0, maxLines: 5 }
      for (const prefix of ["", "אב\r", "abc\n", "a\r", ""]) {
        const runs = [
          ...(prefix ? [{ text: prefix, href: "/head" }] : []),
          { text: "\n" + body + "\n", font: realFonts[1] },
          { text: "ß İ\fمرحبا", href: "/body" },
        ]
        steps.push({ input: { ...common, runs }, revision })
      }
      const failure = replay(steps)
      if (failure) {
        const reduced = shrinkTrace(steps.slice(0, failure.step + 1), trace => Boolean(replay(trace)))
        throw new Error(`Native differential mismatch on seed ${seed}: ${JSON.stringify(replay(reduced))}\nReduced: ${JSON.stringify(reduced)}`)
      }
    }
  } finally {
    hot.lineTextures.dispose()
    hot.text.clearCache()
    cold.lineTextures.dispose()
    cold.text.clearCache()
  }
})

test("native batched natural widths and narrow rows match independent rich preparations", () => {
  const host = createNativeText(addon, basePresenter)
  try {
    let revision = 0
    for (const font of ["14px serif", ...realFonts]) for (const br of ["\n", "\r", "\f", "\r\n"]) {
      const rows = ["א", "AV T", "אב 12", "VA", "AV T", "é e\u0301", "W ", "aW ", "中，文", "مرحبا 1", "👩🏽‍💻", "", "tail"]
      const options = { font, whiteSpace: "pre-wrap" as const, runs: [{ text: rows.join(br) }] }
      const batch = host.text.prepareParagraph(undefined, options, ++revision)
      const scalar = host.text.prepareParagraph(undefined, options, ++revision)
      const natural = scalar.widthAtMost!(Number.MAX_VALUE)
      expect(batch.idealWidth).toBe(natural)
      scalar.wrap(256, options)
      const edge = scalar.wrapped!.lines[7].width
      for (const width of [1, 17, edge - 0.001, edge, natural - 0.001, natural, 256]) {
        for (const maxLines of [3, Infinity]) {
          const input = { ...options, maxLines, overflow: "ellipsis" as const }
          batch.wrap(width, input)
          scalar.wrap(width, input)
          expect(batch.wrapped).toEqual(scalar.wrapped)
        }
      }
    }
  } finally {
    host.lineTextures.dispose()
    host.text.clearCache()
  }
})

test("a previous bidi paragraph cannot disable the next paragraph's space kerning", () => {
  const host = createNativeText(addon, basePresenter)
  try {
    for (const font of ["14px serif", ...realFonts]) for (const text of ["AV ", "VA ", "AV T"]) {
      const options = { font, whiteSpace: "pre-wrap" as const, runs: [{ text }] }
      const isolated = host.text.prepareParagraph(undefined, options, 0)
      isolated.wrap(256, options)
      const width = isolated.wrapped!.lines[0].width
      let cache: ParagraphCache | undefined
      for (const head of ["א", "a", "\u2066", "مرحبا", "ב"]) for (const br of ["\n", "\r\n", "\f", "\r"]) {
        const combined = { ...options, runs: [{ text: head + br + text }] }
        cache = host.text.prepareParagraph(cache, combined, 0)
        cache.wrap(256, combined)
        const line = cache.wrapped!.lines[1]
        expect(line.width).toBe(width)
        expect(line.fragments[0].source?.start).toBe(head.length + br.length)
      }
    }
  } finally {
    host.lineTextures.dispose()
    host.text.clearCache()
  }
})

test.skipIf(!addon.shapeTextGlyphs || !addon.rasterizeGlyph)("native GlyphAtlas placement, tabular paintOffset and decorations agree with standalone glyphs and occupied cells", () => {
  let nextTex = 1
  const atlas = createNativeAtlas({
    maxTextureDimension2D: 2048,
    releaseTexture() {},
    textureRegions: { createTexture: () => ++nextTex, writeTexture() {} },
  })!
  const glyphServices = createNativeText(addon, { ...basePresenter, atlas })
  const standaloneServices = createNativeText(addon, basePresenter)
  const viewport = () => ({ width: 220, height: 120, scale: 2 })

  function renderDecorations(services: ReturnType<typeof createNativeText>, props: ParagraphProps) {
    const buffers = new Map<object, Uint32Array>()
    const upload = (table: RenderFrame["tables"]["order"], full: boolean) => {
      let words = buffers.get(table)
      if (!words || words.byteLength < table.byteLength) {
        words = new Uint32Array(table.byteLength / 4)
        buffers.set(table, words)
        full = true
      }
      const target = words
      table.flush((buf, offset, length) => target.set(new Uint32Array(buf, offset, length / 4), offset / 4), full)
    }
    let rules: number[][] = []
    let texturedDraws = 0
    const submission = new FrameSubmission((frame, plan) => {
      for (const table of [frame.tables.order, frame.tables.instances, frame.tables.rects, frame.tables.anchors]) {
        upload(table, plan.uploadAll)
      }
      const order = buffers.get(frame.tables.order)!
      const instances = buffers.get(frame.tables.instances)!
      const rects = buffers.get(frame.tables.rects)!
      const anchors = new Float32Array(buffers.get(frame.tables.anchors)!.buffer)
      const placement = new Float32Array(rects.buffer)
      const data = new Float32Array(instances.buffer)
      rules = []
      texturedDraws = 0
      for (const batch of frame.batches) {
        for (let i = batch.start; i < batch.start + batch.count; i++) {
          const q = order[i] * quadRecordWords.instances
          const r = instances[q + 10] * quadRecordWords.rects
          const a = rects[r + 6] * quadRecordWords.anchors
          const kind = instances[q + 11]
          if (kind === 0) {
            const x = placement[r] + anchors[a + 4] + data[q]
            const y = placement[r + 1] + anchors[a + 5] + data[q + 1]
            rules.push([round(x), round(y), round(data[q + 2]), round(data[q + 3])])
          } else if (batch.texture !== undefined) {
            texturedDraws++
          }
        }
      }
      return true
    })
    const presenter = {
      render: (frame: RenderFrame) => submission.render(frame),
      renderText: () => true,
      dispose() { buffers.clear() },
    }
    const clock = manualFrames()
    const scene = createScene({
      ...noResources, viewTree: new FineTree(), text: services.text, presenter, lineTextures: services.lineTextures,
      viewport, requestFrame: clock.requestFrame, connectInput: host => new HeadlessInput(host, viewport, services.text, () => {}),
      onError(error) { throw error },
    })
    try {
      scene.update(() => Paragraph(props))
      clock.run(0)
      return { rules, texturedDraws }
    } finally {
      scene.dispose()
    }
  }

  const cases: readonly { name: string; props: ParagraphProps }[] = [
    {
      name: "tabular digits + link underline + strikethrough",
      props: {
        font: realFonts[0], width: 200, height: 80, lineHeight: 20, whiteSpace: "pre-wrap", tabularNums: true,
        runs: [{ text: "1189", href: "/num", underline: true }, { text: " AV", strikethrough: true }],
      },
    },
    {
      name: "mixed RTL Hebrew + Arabic + LTR link centered",
      props: {
        font: realFonts[0], width: 200, height: 80, lineHeight: 20, whiteSpace: "pre-wrap", align: "center",
        runs: [{ text: "אבגד ", href: "/he" }, { text: "Hello ", underline: true }, { text: "مرحبا", strikethrough: true }],
      },
    },
    {
      name: "Devanagari + CJK + tracked Latin",
      props: {
        font: realFonts[0], width: 200, height: 80, lineHeight: 20, whiteSpace: "pre-wrap", letterSpacing: 1,
        runs: [{ text: "नमस्ते ", href: "/hi" }, { text: "中文 ", underline: true }, { text: "AVfi", strikethrough: true }],
      },
    },
  ]

  try {
    for (const { name, props } of cases) {
      // 1. Atlas and standalone glyph commands must produce identical decoration rectangles.
      const glyphOut = renderDecorations(glyphServices, props)
      const standaloneOut = renderDecorations(standaloneServices, props)
      expect(glyphOut.texturedDraws, name).toBeGreaterThan(0)
      expect(glyphOut.texturedDraws, name).toBe(standaloneOut.texturedDraws)
      expect(glyphOut.rules.length, name).toBeGreaterThan(0)
      expect(glyphOut.rules, name).toEqual(standaloneOut.rules)

      // 2. Verify every GlyphAtlas sample maps to a finite non-empty box and aligns with inkX(fragment).
      const cache = glyphServices.text.prepareParagraph(undefined, props, 0)
      cache.wrap(props.width as number, props)
      const links = new ParagraphLinks(() => ({
        cache, size: { width: props.width as number, height: props.height as number }, props, align: props.align,
      }), () => {})
      for (const line of cache.wrapped!.lines) {
        const offset = paragraphLineOffset(line, props.width as number, props.align)
        const fragments = line.fragments.filter(f => f.text.trim().length > 0).map(f => ({
          text: f.text, font: f.font, x: inkX(f), direction: f.direction, underline: 0, color: "#ffffff" as const,
        }))
        const samples = glyphServices.lineTextures.glyphs!.acquire(line, fragments, offset, 2, 0)
        expect(samples, name).toBeDefined()
        expect(samples!.length, name).toBeGreaterThan(0)
        for (const s of samples!) {
          expect(Number.isFinite(s.box.x) && Number.isFinite(s.box.y), name).toBe(true)
          expect(s.box.width > 0 && s.box.height > 0, name).toBe(true)
          s.texture.references--
        }
        // Every link fragment's occupied cell midpoint must resolve its href cleanly.
        for (const f of line.fragments) {
          const run = f.source && props.runs[f.source.run]
          if (!run?.href || !f.text.trim()) continue
          const box = cellBox(line, f, offset, props.width as number, props.height as number)
          expect(box, name).toBeDefined()
          expect(links.at({ x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 })?.href, name).toBe(run.href)
        }
      }
    }
  } finally {
    glyphServices.lineTextures.dispose()
    glyphServices.text.clearCache()
    standaloneServices.lineTextures.dispose()
    standaloneServices.text.clearCache()
  }
})

test("real native DecimalRuns agrees with raw addon measurement across system fonts and mixed inputs", () => {
  const { text, lineTextures } = createNativeText(addon, basePresenter)
  const samples = [
    "0", "1", "12", "123.45", "9876543210.0123456", "0.0001", "741.74",
    "12:34", "1,234.56", "-42.5", "1.2.3", "99.9%", "AV123",
  ]
  try {
    for (const font of realFonts) {
      const parsed = font.split(" ")
      const size = Number.parseFloat(parsed[0])
      const families = parsed.slice(1).join(" ").split(",").map(s => s.trim())
      const face = addon.createTextFont({ families, size, style: "normal", weight: 400, stretch: 5, smallCaps: false, locale: "" })
      for (const value of samples) {
        const expected = addon.measureTextWidth(face, value, false, true)
        const cache = text.prepareText(undefined, { font, text: value }, 0)
        expect(cache.idealWidth, `${font}:${value}`).toBeCloseTo(expected, 5)
        expect(text.measureText(font, value), `${font}:${value}`).toBeCloseTo(expected, 5)
      }
    }
  } finally {
    lineTextures.dispose()
    text.clearCache()
  }
})
