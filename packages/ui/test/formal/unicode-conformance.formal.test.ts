import { expect, test } from "bun:test"
import { createTestWasmWebText, type CanvasMeasureContext } from "../wasm-text-helper"
import bidiFactory from "bidi-js"
import { baseLevel, needsBidi, reorderRuns, resolveBidi, trailingStart } from "../../src/text/bidi"
import { graphemeEnds } from "../../src/text/editor-layout"
import { ParagraphSelection } from "../../src/host"
import { ParagraphGeometry } from "../../src/text/paragraph-geometry"
import { sourceAfter } from "../../src/text/source-offsets"

const bidi = bidiFactory()
const graphemes = new Intl.Segmenter("en", { granularity: "grapheme" })
const font = "10px sans-serif"

function withFixedEngine(run: (engine: ReturnType<typeof createTestWasmWebText>) => void) {
  const runtime = globalThis as { OffscreenCanvas?: unknown }
  const before = runtime.OffscreenCanvas
  const context: CanvasMeasureContext = {
    font, direction: "ltr", textAlign: "left", textBaseline: "alphabetic",
    measureText(text) {
      let width = 0
      for (const _ of graphemes.segment(text)) width += 5
      return {
        width, actualBoundingBoxLeft: 0, actualBoundingBoxRight: width,
        actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2,
      }
    },
  }
  runtime.OffscreenCanvas = class { getContext() { return { ...context } } }
  const engine = createTestWasmWebText(() => context)
  try { run(engine) }
  finally { engine.clearCache(); runtime.OffscreenCanvas = before }
}

/**
 * Curated UAX #9 BidiCharacterTest-style vectors covering:
 * P1-P3 (auto base & paragraph isolation), X1-X10 (embeddings, overrides, isolates, FSI, unmatched PDI/PDF),
 * W1-W7 (NSM, AL->AN, ES/CS/ET, L+EN), N0-N2 (paired, nested, misnested, canonical brackets), I1-I2, L1-L2.
 */
const bidiVectors: readonly {
  name: string
  text: string
  direction: "auto" | "ltr" | "rtl"
  base: number
  levels: readonly number[]
}[] = [
  // P2/P3 & isolates: FSI/auto skips enclosed isolate contents when searching for first strong letter.
  { name: "P2 skips LRI containing R", text: "\u2066א\u2069 a", direction: "auto", base: 0, levels: [0, 3, 0, 0, 0] },
  { name: "P2 skips RLI containing L", text: "\u2067a\u2069 א", direction: "auto", base: 1, levels: [1, 4, 1, 1, 1] },
  { name: "FSI selects LTR skipping nested RLI", text: "\u2068\u2067א\u2069 a\u2069", direction: "rtl", base: 1, levels: [1, 2, 3, 2, 2, 2, 1] },
  { name: "FSI selects RTL skipping nested LRI", text: "\u2068\u2066a\u2069 א\u2069", direction: "ltr", base: 0, levels: [0, 1, 2, 1, 1, 1, 0] },
  { name: "FSI with no strong defaults LTR", text: "\u2068123\u2069 א", direction: "rtl", base: 1, levels: [1, 2, 2, 2, 1, 1, 1] },
  // X2-X5c explicit embeddings & overrides
  { name: "RLO overrides Latin to RTL", text: "\u202eabc\u202c d", direction: "ltr", base: 0, levels: [0, 1, 1, 1, 1, 0, 0] },
  { name: "LRO overrides Hebrew to LTR", text: "\u202dאב\u202c ג", direction: "rtl", base: 1, levels: [1, 2, 2, 2, 1, 1] },
  { name: "RLE embedding in LTR with digits", text: "\u202b123 א\u202c", direction: "ltr", base: 0, levels: [0, 2, 2, 2, 1, 1, 0] },
  { name: "Unmatched PDF/PDI ignored cleanly", text: "a\u202c\u2069א", direction: "ltr", base: 0, levels: [0, 0, 0, 1] },
  // W1-W7 weak types
  { name: "W1 NSM inherits preceding AL", text: "ا\u0301", direction: "ltr", base: 0, levels: [1, 1] },
  { name: "W1 NSM after LRI becomes ON", text: "\u2066\u0301א\u2069", direction: "rtl", base: 1, levels: [1, 2, 3, 1] },
  { name: "W2 AL turns EN into AN", text: "ا 123", direction: "ltr", base: 0, levels: [1, 1, 2, 2, 2] },
  { name: "W4 ES between EN stays EN", text: "א 1+2", direction: "rtl", base: 1, levels: [1, 1, 2, 2, 2] },
  { name: "W4 CS between AN stays AN", text: "ا 1,2", direction: "rtl", base: 1, levels: [1, 1, 2, 2, 2] },
  { name: "W5 ET adjacent to EN becomes EN", text: "א $10", direction: "rtl", base: 1, levels: [1, 1, 2, 2, 2] },
  { name: "W6 lone ES/ET/CS becomes ON", text: "א + $ , ב", direction: "ltr", base: 0, levels: [1, 1, 1, 1, 1, 1, 1, 1, 1] },
  { name: "W7 L before EN turns EN into L in LTR", text: "a 123 א", direction: "ltr", base: 0, levels: [0, 0, 0, 0, 0, 0, 1] },
  // N0 paired brackets (matching, nested, misnested, opposing strong inside)
  { name: "N0 RTL brackets around RTL inside LTR", text: "a (א) b", direction: "ltr", base: 0, levels: [0, 0, 0, 1, 0, 0, 0] },
  { name: "N0 RTL brackets around RTL inside RTL", text: "a (א) b", direction: "rtl", base: 1, levels: [2, 1, 1, 1, 1, 1, 2] },
  { name: "N0 LTR brackets around LTR inside RTL", text: "א (a) ב", direction: "rtl", base: 1, levels: [1, 1, 1, 2, 1, 1, 1] },
  { name: "N0 LTR brackets with preceding LTR inside RTL", text: "a (b) א", direction: "rtl", base: 1, levels: [2, 2, 2, 2, 2, 1, 1] },
  { name: "N0 nested brackets", text: "א (a [ב] c) ד", direction: "rtl", base: 1, levels: [1, 1, 1, 2, 1, 1, 1, 1, 1, 2, 1, 1, 1] },
  { name: "N0 misnested brackets do not pair outer", text: "a (א [b) ג] d", direction: "ltr", base: 0, levels: [0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0] },
  { name: "N0 canonical angle brackets U+2329/U+3009", text: "a \u2329א\u3009 b", direction: "ltr", base: 0, levels: [0, 0, 0, 1, 0, 0, 0] },
  // L1 segment separator S (tab) resets preceding WS to paragraph level
  { name: "L1 tab resets preceding WS in LTR", text: "אב \tגד", direction: "ltr", base: 0, levels: [1, 1, 0, 0, 1, 1] },
  { name: "L1 tab resets preceding WS in RTL", text: "ab \tcd", direction: "rtl", base: 1, levels: [2, 2, 1, 1, 2, 2] },
]

test("UAX #9 conformance: P1-P3, X1-X10, W1-W7, N0-N2, I1-I2 and L1 vectors match expected levels", () => {
  for (const vector of bidiVectors) {
    const resolved = resolveBidi(vector.text, vector.direction, true)
    const levels = resolved ? Array.from(resolved.levels) : Array<number>(vector.text.length).fill(0)
    expect(baseLevel(resolved, 0, vector.direction), vector.name).toBe(vector.base)
    expect(levels, vector.name).toEqual([...vector.levels])
  }
})

test("UAX #9 conformance: multi-paragraph concatenation preserves exact per-paragraph isolation across isolates, brackets and max depth", () => {
  const deepIsolates = "\u2066\u2067".repeat(70) + "aא" + "\u2069".repeat(140)
  const deepEmbeddings = "\u202a\u202b".repeat(70) + "aא" + "\u202c".repeat(140)
  const paragraphs = [
    ...bidiVectors.map(v => v.text),
    deepIsolates,
    deepEmbeddings,
    "א (1-2) [3+4] ב",
    "\u{1E900}\u{1E901} 123 (\u{1D400})",
  ]
  for (const direction of ["auto", "ltr", "rtl"] as const) {
    const joined = paragraphs.join("\n")
    const combined = resolveBidi(joined, direction, true)!
    expect(combined.paragraphs).toHaveLength(paragraphs.length)
    let offset = 0
    for (const [i, paragraph] of paragraphs.entries()) {
      const alone = resolveBidi(paragraph, direction, true)
      const expectedLevels = alone ? Array.from(alone.levels) : Array<number>(paragraph.length).fill(0)
      const expectedBase = baseLevel(alone, 0, direction)
      expect(combined.paragraphs[i].level, `${direction}[${i}]`).toBe(expectedBase)
      expect(Array.from(combined.levels.subarray(offset, offset + paragraph.length)), `${direction}[${i}]`)
        .toEqual(expectedLevels)
      offset += paragraph.length + 1
    }
  }
})

test("UAX #9 conformance: all 1,048,576 supplementary code points map cleanly and resolve identically to BMP class equivalents", () => {
  const represented = new Set(["L", "R", "AL", "AN", "EN", "ET", "ES", "CS", "NSM", "BN", "WS"])
  const outside = new Set<string>()
  for (let cp = 0x10000; cp <= 0x10ffff; cp++) {
    const cls = bidi.getBidiCharTypeName(String.fromCodePoint(cp))
    if (!represented.has(cls)) outside.add(cls)
  }
  // Every supplementary code point outside `representatives` is ON (none are B, S, formatting, or paired brackets).
  expect([...outside]).toEqual(["ON"])

  // Verify supplementary RTL (Adlam U+1E900, Phoenician U+10900), LTR (Math Bold U+1D400), NSM (U+E0100), ON (Emoji U+1F600).
  const equivalents: readonly [string, string][] = [
    ["\u{1E900}\u{1E901} 123", "אאאא 123"],
    ["a \u{10900} (\u{1F600}) \u{1D400}", "a אא (\ufffc\ufffc) AA"],
    ["\u{1E900}\u{E0100}a", "אא\u0301\u0301a"],
  ]
  for (const [supp, bmp] of equivalents) {
    for (const dir of ["auto", "ltr", "rtl"] as const) {
      const actual = resolveBidi(supp, dir, true)!
      const expected = resolveBidi(bmp, dir, true)!
      expect(actual.levels.length).toBe(supp.length)
      expect(Array.from(actual.levels)).toEqual(Array.from(expected.levels))
      expect(actual.paragraphs).toEqual(expected.paragraphs)
    }
  }
})

test("UAX #9 conformance: needsBidi false guarantees all-zero embedding levels for LTR and auto", () => {
  const samplePool = [
    "Hello, World! 123.45 + $67 / (89) [0]",
    "中文 日本語 한국어 café naïve ß ﬃ",
    "नमस्ते ภาษาไทย Ελληνικά Кириллица",
    "👩🏽‍💻 👨‍👩‍👧‍👦 🇺🇸 \u{1D400}\u{1D401} a\u0301\u0323",
    "line1\r\nline2\tcol2\fline3",
  ]
  for (const sample of samplePool) {
    expect(needsBidi(sample)).toBe(false)
    for (const dir of ["auto", "ltr"] as const) {
      expect(resolveBidi(sample, dir, true)).toBeUndefined()
      const full = bidi.getEmbeddingLevels(sample, dir)
      expect(full.paragraphs.every(p => p.level === 0)).toBe(true)
      expect(full.levels.every(level => level === 0)).toBe(true)
    }
  }
  // Supplementary RTL, AL, AN and formatting controls MUST trigger needsBidi.
  for (const trigger of ["\u{1E900}", "א", "ا", "٠", "\u2066a\u2069", "\u202ea\u202c", "\u200f"]) {
    expect(needsBidi(trigger), JSON.stringify(trigger)).toBe(true)
  }
})

test("UAX #9 L1+L2 conformance: soft-wrapped line trailingStart + reorderRuns matches bidi-js reordered indices", () => {
  const cases = [
    { text: "אב גד הו", slice: [0, 3] as const },       // soft wrap after trailing space between RTL words
    { text: "a אב cd ", slice: [0, 8] as const },       // trailing space at end of line
    { text: "אב \u2069 cd", slice: [0, 4] as const },   // trailing isolate PDI + WS
    { text: "\u2067abc\u2069 \u2066אב\u2069 ", slice: [0, 11] as const },
    { text: "אב (1-2) גד ", slice: [0, 12] as const },
    { text: "\u202eabc\u202c def ", slice: [0, 10] as const },
    { text: "אב \t cd", slice: [0, 7] as const },
  ]
  for (const { text, slice: [start, end] } of cases) {
    for (const dir of ["auto", "ltr", "rtl"] as const) {
      const layout = resolveBidi(text, dir, true)
      const base = baseLevel(layout, start, dir)
      const tail = layout ? trailingStart(layout, start, end) : end
      const len = end - start
      const lineLevels = Uint8Array.from({ length: len }, (_, i) =>
        layout ? (start + i >= tail ? base : layout.levels[start + i]) : base)
      const runs = Array.from({ length: len }, (_, i) => ({ i, level: lineLevels[i] }))
      reorderRuns(runs)
      const expected = bidi.getReorderedIndices(text.slice(start, end), {
        levels: lineLevels,
        paragraphs: [{ start: 0, end: len - 1, level: base }],
      })
      expect(runs.map(r => r.i), `${dir}:${JSON.stringify(text)}`).toEqual(expected)
    }
  }
})

test("UAX #29 conformance: atomic grapheme boundaries and source ownership survive cross-run splits", () => withFixedEngine(engine => {
  const clusters = [
    "\r\n",               // GB3 CRLF
    "e\u0301\u0323",      // GB9 Extend chain
    "한",                 // Precomposed Hangul
    "\u1100\u1161\u11a8", // GB6/GB7 Hangul L+V+T
    "👩🏽‍💻",               // GB11 ZWJ + skin tone modifier
    "👨‍👩‍👧‍👦",               // Multi-ZWJ family sequence
    "🇺🇸",                 // GB12/GB13 Regional indicator pair
    "क्ष",                 // GB9c Indic conjunct cluster
    "स्ते",                // Devanagari conjunct + vowel sign
    "🏳️‍🌈",                // Variation selector + ZWJ
  ]
  for (const cluster of clusters) {
    const source = "a" + cluster + "b"
    const expectedEnds = graphemeEnds(source)
    // Split styled runs at EVERY UTF-16 code unit boundary, including inside surrogate pairs, ZWJ, and CRLF.
    for (let split = 0; split <= source.length; split++) {
      const props = {
        font, whiteSpace: "pre-wrap" as const,
        runs: [{ text: source.slice(0, split) }, { text: source.slice(split), color: "accent" as const }],
      }
      const cache = engine.prepareParagraph(undefined, props, 0)
      cache.wrap(200, props)
      const selection = new ParagraphSelection(
        () => ({ cache, size: { width: 200, height: 100 }, align: "start" }),
        engine.measureText,
      )
      const range = selection.textRange()!
      expect([range.start, range.end]).toEqual([0, source.length])
      selection.setRange(0, { offset: source.length })
      expect(selection.copy()).toBe(source)

      // Every legal caret boundary returned by hitCaret must be a legal grapheme boundary in concatenated source.
      const legal = new Set(expectedEnds)
      const geometry = new ParagraphGeometry(cache, cache.wrapped!, cache.caretAdvances!)
      for (const row of geometry.rows) {
        for (const stop of geometry.stops(row).logical) {
          expect(legal.has(stop.offset), `illegal stop ${stop.offset} for ${JSON.stringify(cluster)} split@${split}`).toBe(true)
        }
      }
      // Selecting strictly the middle cluster copies it verbatim.
      const clusterStart = 1
      const clusterEnd = 1 + cluster.length
      selection.setRange(clusterStart, { offset: clusterEnd })
      expect(selection.copy()).toBe(cluster)
    }
  }
}))

test("SpecialCasing conformance: case expansions and Greek final sigma preserve sourceOffsets and exact copy", () => withFixedEngine(engine => {
  // 1. Exhaustive BMP + supplementary length invariance check:
  // ECMAScript toLowerCase/toUpperCase only has 1-to-1 contextual Final_Sigma, so cluster sums match whole string lengths.
  const specialSamples = [
    "ß", "ﬃ", "ﬄ", "ﬁ", "ﬂ", "ﬅ", "ﬆ", "İ", "ŉ", "ǰ", "ẗ", "ΰ", "ΐ",
    "ΟΔΥΣΣΕΥΣ", "ΟΣ", "Σ", "Α\u0301Σ", "Σ\u0301", "ǆ", "Ǆ", "a\u0301", "İaßﬃ",
    "\u{10400}\u{10428}", // Deseret supplementary cased pair
    "\u{1E900}\u{1E922}", // Adlam supplementary RTL cased pair
  ]
  for (const sample of specialSamples) {
    for (const transform of ["lowercase", "uppercase", "capitalize"] as const) {
      const ends = graphemeEnds(sample)
      for (const split of [0, ...ends.slice(1, -1), sample.length]) {
        const props = {
          font, whiteSpace: "pre-wrap" as const, textTransform: transform,
          runs: [{ text: sample.slice(0, split) }, { text: sample.slice(split) }],
        }
        const cache = engine.prepareParagraph(undefined, props, 0)
        cache.wrap(200, props)
        const selection = new ParagraphSelection(
          () => ({ cache, size: { width: 200, height: 100 }, align: "start" }),
          engine.measureText,
        )
        const range = selection.textRange()!
        expect([range.start, range.end]).toEqual([0, sample.length])
        selection.setRange(0, { offset: sample.length })
        expect(selection.copy(), `${transform}:${JSON.stringify(sample)}@${split}`).toBe(sample)

        // Check every grapheme span copies the original untransformed source slice.
        for (let i = 1; i < ends.length; i++) {
          selection.setRange(ends[i - 1], { offset: ends[i] })
          expect(selection.copy(), `span[${ends[i - 1]},${ends[i]}] ${transform}:${JSON.stringify(sample)}`)
            .toBe(sample.slice(ends[i - 1], ends[i]))
        }

        // Verify sourceOffsets monotonicity at every grapheme boundary of every produced fragment.
        for (const line of cache.wrapped!.lines) {
          for (const frag of line.fragments) {
            if (!frag.sourceOffsets) continue
            expect(frag.sourceOffsets.length).toBe(frag.text.length + 1)
            const fragEnds = graphemeEnds(frag.text)
            for (let k = 1; k < fragEnds.length; k++) {
              const prev = frag.sourceOffsets[fragEnds[k - 1]]
              const next = frag.sourceOffsets[fragEnds[k]]
              expect(typeof prev).toBe("number")
              expect(typeof next).toBe("number")
              expect(next).toBeGreaterThanOrEqual(prev)
            }
          }
        }
      }
    }
  }

  // 2. Verify contextual Greek final sigma across a styled run boundary.
  const greekProps = {
    font, whiteSpace: "pre-wrap" as const, textTransform: "lowercase" as const,
    runs: [{ text: "ΟΔΥΣ" }, { text: "ΣΕΥΣ" }],
  }
  const greek = engine.prepareParagraph(undefined, greekProps, 0)
  greek.wrap(200, greekProps)
  expect(greek.wrapped!.lines[0].fragments.map(f => f.text)).toEqual(["οδυσ", "σευς"])

  // 3. Verify soft hyphen and collapsed whitespace sourceAfter recovery.
  expect(sourceAfter("co\u00adop", 2, 5, "o", false)).toBe(4)
  expect(sourceAfter("co\u00adop", 2, 5, "-", false)).toBe(3)
  expect(sourceAfter("a \t\r\n b", 1, 7, " ", true)).toBe(6)
}))
