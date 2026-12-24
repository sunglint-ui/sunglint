import bidiFactory, { type BidiCharTypeName, type EmbeddingLevels } from "bidi-js"

export type TextDirection = "auto" | "ltr" | "rtl"
export type ResolvedDirection = Exclude<TextDirection, "auto">

const bidi = bidiFactory()
const formatting = new Set<BidiCharTypeName>(["LRE", "RLE", "LRO", "RLO", "PDF", "LRI", "RLI", "FSI", "PDI"])
const trailing = new Set<BidiCharTypeName>(["WS", "S", "B", "BN", ...formatting])
const representatives: Partial<Record<BidiCharTypeName, string>> = {
  L: "A", R: "א", AL: "ا", AN: "٠", EN: "0", ET: "$", ES: "+", CS: ",", NSM: "\u0301", BN: "\u00ad", WS: " ",
}

export interface BidiLayout extends EmbeddingLevels {
  readonly text: string
}

export function needsBidi(text: string): boolean {
  if (!/[^\x00-\x7f]/.test(text)) return false
  for (const char of text) {
    const type = bidi.getBidiCharTypeName(char)
    if (type === "R" || type === "AL" || type === "AN" || formatting.has(type)) return true
  }
  return false
}

// Closed subset of UAX #9 with only strong letters, numbers and a final B.
// No isolates, neutrals or explicit levels. Other input needs the complete paragraph.
function strongLevels(text: string, start: number, end: number, direction: TextDirection, levels: Uint8Array): number | undefined {
  let base = direction === "auto" ? -1 : Number(direction === "rtl")
  let strong = base
  for (let i = start; i <= end; i++) {
    const type = bidi.getBidiCharTypeName(text[i])
    if (type === "L" || type === "R" || type === "AL") {
      strong = Number(type !== "L")
      if (base < 0) {
        base = strong
        // P2 just resolved the leading numbers. Under an RTL base all digits are at level 2.
        if (base) levels.fill(2, start, i)
      }
      levels[i] = strong || 2 * base
    } else if (type === "EN" || type === "AN") {
      // W2, W7 and I1/I2. Only EN following L in an LTR paragraph ends at level 0.
      levels[i] = type === "AN" || strong > 0 || base > 0 ? 2 : 0
    } else if (type === "B") {
      levels[i] = Math.max(0, base)
    } else return
  }
  return Math.max(0, base)
}

/** Class-equivalent paragraphs can share the resolver during one document walk. */
export type BidiCache = Map<string, EmbeddingLevels>

export function resolveBidi(source: string, direction: TextDirection, preserve: boolean, local?: BidiCache): BidiLayout | undefined {
  if (direction !== "rtl" && !needsBidi(source)) return
  const normalized = preserve ? source.replace(/\r\n/g, " \n").replace(/[\r\f]/g, "\n") :
    source.replace(/[\t\r\n\f]/g, " ")
  // bidi-js indexes UTF-16 units. Preserve both the class and offsets of supplementary code points.
  const text = normalized.replace(/[\u{10000}-\u{10ffff}]/gu, char =>
    (representatives[bidi.getBidiCharTypeName(char)] ?? "\ufffc").repeat(2))
  // P1. Resolve B-delimited paragraphs independently. In a multi-paragraph call
  // bidi-js can read a prior level at start of sequence and reset it at L1.
  const breaks = /[\n\r\x1c-\x1e\x85\u2029]/g
  const levels = new Uint8Array(text.length)
  const paragraphs: BidiLayout["paragraphs"] = []
  for (let start = 0; start < text.length;) {
    const end = breaks.exec(text)?.index ?? text.length - 1
    let level = strongLevels(text, start, end, direction, levels)
    if (level === undefined) {
      if (!local && !start && end === text.length - 1) return { ...bidi.getEmbeddingLevels(text, direction), text }
      // Identical class sequences have identical levels for this direction. Preserve
      // all ON characters verbatim because N0 also consults paired bracket identity.
      let key = direction + "\0"
      for (let i = start; i <= end; i++) key += representatives[bidi.getBidiCharTypeName(text[i])] ?? text[i]
      let layout = local?.get(key)
      if (!layout) {
        layout = bidi.getEmbeddingLevels(text.slice(start, end + 1), direction)
        local ??= new Map()
        local.set(key, layout)
      }
      // Discard every tentative level, including the part before the first unsupported class.
      levels.set(layout.levels, start)
      level = layout.paragraphs[0].level
    }
    paragraphs.push({ start, end, level })
    start = end + 1
  }
  return { text, levels, paragraphs }
}

export function baseLevel(layout: BidiLayout | undefined, offset: number, direction: TextDirection): number {
  if (direction !== "auto") return Number(direction === "rtl")
  if (!layout) return 0
  // Paragraphs are disjoint and ordered. A scan from the beginning for each row is quadratic.
  const { paragraphs } = layout
  let lo = 0, hi = paragraphs.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    const paragraph = paragraphs[mid]
    if (offset < paragraph.start) hi = mid
    else if (offset > paragraph.end) lo = mid + 1
    else return paragraph.level
  }
  return 0
}

export function trailingStart(layout: BidiLayout, start: number, end: number): number {
  end = Math.min(end, layout.text.length)
  while (end > start && trailing.has(bidi.getBidiCharTypeName(layout.text[end - 1]))) end--
  return end
}

/** UAX #9 L2, applied to runs of equal embedding level. Canvas shapes the characters within each run. */
export function reorderRuns<T extends { level: number }>(runs: T[]): void {
  let highest = 0
  let lowestOdd = Infinity
  for (const { level } of runs) {
    highest = Math.max(highest, level)
    if (level & 1) lowestOdd = Math.min(lowestOdd, level)
  }
  for (let level = highest; level >= lowestOdd; level--) {
    let start = 0
    while (start < runs.length) {
      if (runs[start].level < level) {
        start++
        continue
      }
      let end = start + 1
      while (end < runs.length && runs[end].level >= level) end++
      for (let a = start, b = end - 1; a < b; a++, b--) [runs[a], runs[b]] = [runs[b], runs[a]]
      start = end
    }
  }
}
