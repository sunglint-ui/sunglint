import { expect } from "bun:test"
import type { TextLayoutEngine } from "../src/text/layout"
import { random } from "./harness"

/** The reference prepares all rows first. The subject sees a line budget before any width query. */
export function checkVisibleRows(engine: TextLayoutEngine, font: string, count: number) {
  const rand = random(8734)
  const pick = <T>(xs: readonly T[]) => xs[Math.floor(rand() * xs.length)]
  const pieces = ["-", "a-", "\u00ad", "\u00ad-", "\u200b", "\r", "\n", "\r\n", "\f", "\t", "  ", "אב", "abc אב", "ب 12",
    "42", "aß", "İ", "é", "🙂", "\u2066", "\u2069", "\u200f", "\u200e", "中", "\u2028", "\u2029"]
  for (let i = 1; i <= count; i++) {
    const runs = Array.from({ length: 1 + i % 7 }, () => ({ text: pick(pieces) + pick(pieces) + pick(pieces) }))
    const options = {
      font, runs, whiteSpace: pick(["normal", "pre-wrap"] as const), direction: pick(["auto", "ltr", "rtl"] as const),
      textTransform: pick(["none", "uppercase", "lowercase", "capitalize"] as const),
      letterSpacing: pick([0, 1, -0.5]), tabularNums: i % 2 === 0,
    }
    const width = pick([1, 5, 12, 25, 100])
    const maxLines = pick([1, 2, 3])
    const bounded = engine.prepareParagraph(undefined, options, 2 * i)
    const full = engine.prepareParagraph(undefined, options, 2 * i + 1)
    full.wrap(width, options)
    const all = full.wrapped!.lines
    for (const overflow of ["clip", "ellipsis"] as const) {
      const limited = { ...options, maxLines, overflow }
      bounded.wrap(width, limited)
      const lines = bounded.wrapped!.lines
      if (overflow === "clip") expect(lines, String(i)).toEqual(all.slice(0, maxLines))
      full.wrap(width, limited)
      expect(lines, String(i)).toEqual(full.wrapped!.lines)
      let consumed = 0
      for (const line of lines) {
        let edge = 0
        for (const f of line.fragments) {
          expect(f.x, String(i)).toBeCloseTo(edge, 6)
          expect(f.advance).toBeGreaterThanOrEqual(0)
          edge += f.advance
        }
        expect(edge).toBeCloseTo(line.width, 6)
        const logical = line.fragments.flatMap(f => f.source ? [f.source] : [])
        logical.sort((a, b) => a.start - b.start || a.end - b.end)
        for (const { start, end } of logical) {
          expect(start >= consumed && end >= start && end <= bounded.text.length, String(i)).toBe(true)
          consumed = end
        }
      }
    }
  }
}
