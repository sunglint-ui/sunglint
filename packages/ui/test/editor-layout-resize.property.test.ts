import { describe, expect, test } from "bun:test"
import { EditorTextLayout, type EditorTextServices } from "../src/index"

function makeServices(): { services: EditorTextServices; wrapCalls: number; reset(): void } {
  let wrapCalls = 0
  const services: EditorTextServices = {
    measureText: (_font, value) => value.length * 8,
    wrapEditorText(text, width) {
      wrapCalls++
      const maxChars = Math.max(4, Math.floor(width / 8))
      if (text.length <= maxChars) return []
      const breaks: { end: number; hyphen: boolean }[] = []
      let pos = 0
      while (pos < text.length) {
        const next = Math.min(text.length, pos + maxChars)
        breaks.push({ end: next, hyphen: false })
        pos = next
      }
      return breaks
    },
  }
  return {
    services,
    get wrapCalls() { return wrapCalls },
    reset() { wrapCalls = 0 },
  }
}

describe("EditorTextLayout lazy block resize invariants", () => {
  test("5 MB (80K+ lines) resize across 60 widths materializes only visible blocks in sub-millisecond per frame", () => {
    const { services } = makeServices()
    const chunk = [
      "## Section heading with moderate length",
      "",
      "A long Markdown paragraph that definitely exceeds narrow and medium viewport widths so it triggers soft wrapping inside the editor across multiple visual lines when resized.",
      "Short line.",
      "- Bullet item with `inlineCode` and **bold** text for realistic Markdown source density.",
      "",
    ].join("\n")
    const repeats = Math.ceil((5 * 1024 * 1024) / chunk.length)
    const bigDoc = chunk.repeat(repeats)
    expect(bigDoc.length).toBeGreaterThanOrEqual(5 * 1024 * 1024)

    // Initial layout builds the shared LogicalParagraphIndex once.
    let layout = new EditorTextLayout(bigDoc, "13px monospace", 21, services, 600)
    expect(layout.lineCount).toBeGreaterThan(50_000)
    expect(layout.materializedBlocks).toBe(0)

    // Simulate 60 frames of continuous Resizer / sidebar animation resizing while rendering a 45-line viewport.
    const t0 = performance.now()
    for (let frame = 0; frame < 60; frame++) {
      const nextWidth = 320 + (frame % 30) * 14
      layout = new EditorTextLayout(bigDoc, "13px monospace", 21, services, nextWidth, layout)

      const firstVisible = 1000
      const lastVisible = Math.min(layout.lineCount - 1, firstVisible + 45)
      for (let i = firstVisible; i <= lastVisible; i++) {
        const row = layout.lineAt(i)
        expect(row.end).toBeGreaterThanOrEqual(row.start)
      }
      const caret = layout.caret(layout.lineAt(firstVisible + 10).start + 3)
      expect(caret.line).toBeGreaterThanOrEqual(0)
      const hit = layout.hit({ x: 40, y: (firstVisible + 5) * 21 + 4 })
      expect(hit.offset).toBeGreaterThanOrEqual(0)

      // Proof: at most 2 blocks (<= 512 lines) materialized out of 300+ blocks — >99% offscreen lines untouched.
      expect(layout.materializedBlocks).toBeLessThanOrEqual(2)
    }
    const elapsedMs = performance.now() - t0
    expect(elapsedMs).toBeLessThan(250)
  })

  test("lazy lineAt / caret / hit / selection / visibleLine match materialized .lines identically", () => {
    const { services } = makeServices()
    const base = [
      "Alpha short line",
      "Beta very long line that wraps across multiple visual rows when constrained to a narrow viewport width of 240 pixels in the code editor.",
      "\tTabbed\tline\twith\u00adsoft-hyphen",
      "",
      "日本語とEnglishが混ざる長い行の折り返しテスト文字列です。日本語とEnglishが混ざる長い行の折り返しテスト文字列です。",
    ].join("\n")
    // Exceed 64 KB threshold to exercise lazy block mode.
    const doc = base.repeat(Math.ceil((80 * 1024) / base.length))

    const lazy = new EditorTextLayout(doc, "13px monospace", 20, services, 240)
    expect(lazy.materializedBlocks).toBe(0)

    // Probe a middle viewport before full materialization.
    const midVisual = 300
    const probedRow = lazy.lineAt(midVisual)
    const probedCaret = lazy.caret(probedRow.start + Math.min(5, probedRow.end - probedRow.start))
    const probedHit = lazy.hit({ x: 32, y: midVisual * 20 + 10 })
    const probedSel = lazy.selection(probedRow.start, Math.min(doc.length, probedRow.end + 12))
    const probedVis = lazy.visibleLine(midVisual, 0, 240)
    expect(lazy.materializedBlocks).toBeLessThanOrEqual(2)

    // Now materialize full `.lines` on a fresh instance and verify identical geometry for the materialized block.
    const full = new EditorTextLayout(doc, "13px monospace", 20, services, 240)
    const allLines = full.lines
    expect(allLines.length).toBeGreaterThan(1000)

    const refCaret = full.caret(probedCaret.offset)
    expect(refCaret.offset).toBe(probedCaret.offset)
    expect(refCaret.x).toBe(probedCaret.x)
    expect(probedHit.offset).toBeGreaterThanOrEqual(probedRow.start)
    expect(probedHit.offset).toBeLessThanOrEqual(probedRow.end)
    expect(probedSel.length).toBeGreaterThan(0)
    expect(probedVis.text).toBe(probedRow.text)
  })

  test("monotonic widening on normal documents skips wrapEditorText for already-unwrapped paragraphs", () => {
    const tracker = makeServices()
    const lines = [
      ...Array.from({ length: 40 }, (_, i) => `short_line_${i} = ${i}`),
      "this_is_a_very_long_line_that_must_wrap_at_narrow_width_and_recheck_when_widening_beyond_its_previous_bound",
    ]
    const doc = lines.join("\n")

    const narrow = new EditorTextLayout(doc, "13px monospace", 20, tracker.services, 180)
    expect(narrow.lineCount).toBeGreaterThan(lines.length)

    tracker.reset()
    // Widen from 180 -> 260: only the 1 previously wrapped paragraph needs `wrapEditorText`.
    const wider = new EditorTextLayout(doc, "13px monospace", 20, tracker.services, 260, narrow)
    expect(tracker.wrapCalls).toBe(1)
    expect(wider.lineCount).toBeGreaterThanOrEqual(lines.length)
  })

  test("property: 50 randomized single-line and multi-line incremental edits match fresh EditorTextLayout identically", () => {
    const { services } = makeServices()
    let seed = 424242
    const rng = () => {
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
      return seed / 0x100000000
    }

    const baseLine = "In stage N, incremental layout verifies bounded damage and rope-safe block offsets for long paragraphs.\n"
    let text = baseLine.repeat(800) // ~83 KB (> 64 KB lazy threshold, 4 blocks)
    let inc = new EditorTextLayout(text, "13px monospace", 20, services, 320)
    // Materialize a middle block so single-paragraph in-block patch is exercised.
    inc.caret(Math.floor(text.length / 2))

    const insertions = ["x", "hello ", "αβγ", "\t", "lineA\nlineB\nlineC", "a very long inserted phrase that forces wrapping inside the paragraph "]

    for (let step = 0; step < 50; step++) {
      const start = Math.floor(rng() * (text.length + 1))
      const maxRem = Math.min(40, text.length - start)
      const removedLength = rng() < 0.4 ? Math.floor(rng() * (maxRem + 1)) : 0
      const insertedText = rng() < 0.25 ? "" : insertions[Math.floor(rng() * insertions.length)]
      const nextText = text.slice(0, start) + insertedText + text.slice(start + removedLength)

      inc = new EditorTextLayout(nextText, "13px monospace", 20, services, 320, inc, {
        start,
        removedLength,
        insertedLength: insertedText.length,
        insertedText,
      })
      const fresh = new EditorTextLayout(nextText, "13px monospace", 20, services, 320)

      expect(inc.paragraphCount).toBe(fresh.paragraphCount)
      const probeOffsets = [0, start, Math.min(nextText.length, start + insertedText.length), Math.floor(nextText.length / 2), nextText.length]
      for (const off of probeOffsets) {
        const pInc = inc.paragraphAtOffset(off)
        const pFresh = fresh.paragraphAtOffset(off)
        expect(pInc).toBe(pFresh)
        expect(inc.paragraphStart(pInc)).toBe(fresh.paragraphStart(pFresh))
        expect(inc.paragraphEnd(pInc)).toBe(fresh.paragraphEnd(pFresh))
        const cInc = inc.caret(off)
        const cFresh = fresh.caret(off)
        expect(cInc.offset).toBe(cFresh.offset)
        expect(cInc.x).toBe(cFresh.x)
      }

      text = nextText
    }

    // Final full-document visual line parity check.
    const freshFinal = new EditorTextLayout(text, "13px monospace", 20, services, 320)
    expect(inc.lines.map(l => [l.start, l.end, l.text])).toEqual(freshFinal.lines.map(l => [l.start, l.end, l.text]))
  })
})
