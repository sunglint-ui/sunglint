// Executable specification for the finite test alphabet. No imports, layout cursors or caches.
// The fixture font has 5px graphemes except "1" (3px). The taller face changes only vertical metrics.
export interface TextCase {
  runs: readonly { text: string; font?: string; href?: string }[]
  width: number
  height: number
  maxLines: number
  lineHeight: number
  direction: "auto" | "ltr" | "rtl"
  align: "start" | "center" | "end"
  overflow: "clip" | "ellipsis"
  textTransform: "none" | "uppercase"
  letterSpacing: number
  tabularNums: boolean
}

interface Unit {
  text: string
  run: number
  rtl: boolean
  islandRTL: boolean
  source: number
  end: number
  advance: number
  bearing: number
}

type Cell = Unit & { x: number }
type Edge = { x: number; offset: number }

export interface ReferenceRow {
  top: number
  height: number
  baseline: number
  origin: number
  width: number
  rtl: boolean
  cells: Cell[]
  stops: Edge[]
  from: number
  to: number
}

const split = new Intl.Segmenter("en", { granularity: "grapheme" })
const hard = /^[\n\r\f]+$/
const hebrew = /^[א-ת]/
const sum = (cells: readonly Unit[]) => cells.reduce((n, c) => n + c.advance, 0)

// A Latin paragraph can contain Hebrew islands with nested decimal numbers. A Hebrew
// paragraph contains ordinary LTR islands. Reversing a Hebrew island preserves each number.
function visualOrder(word: readonly Unit[], rtl: boolean): Unit[] {
  const islands: Unit[][] = []
  for (const unit of word) {
    if (islands.at(-1)?.[0].islandRTL !== unit.islandRTL) islands.push([])
    islands.at(-1)!.push(unit)
  }
  if (rtl) islands.reverse()
  return islands.flatMap(group => {
    if (!group[0].islandRTL) return group
    const tokens: Unit[][] = []
    for (const unit of group) {
      if (!unit.rtl && tokens.at(-1)?.[0].rtl === false) tokens.at(-1)!.push(unit)
      else tokens.push([unit])
    }
    return tokens.reverse().flat()
  })
}

/** Read original clusters before applying styles. Each display cell keeps its original owner. */
export function typeset(input: TextCase) {
  const source = input.runs.map(run => run.text).join("")
  const owners = input.runs.flatMap((run, i) => Array<number>(run.text.length).fill(i))
  const paragraphs: { start: number; end: number; word: Unit[] }[] = []
  const spans: [number, number][] = []
  let start = 0, word: Unit[] = []
  for (const { segment, index } of split.segment(source)) {
    const end = index + segment.length
    if (hard.test(segment)) {
      paragraphs.push({ start, end, word })
      start = end
      word = []
      continue
    }
    if (!/^(?:[a-zא-ת12ßﬃ]|a\u0301|🙂)$/.test(segment)) throw new Error("Unsupported reference cluster " + segment)
    spans.push([index, end])
    const spelling = input.textTransform === "uppercase" ? segment.toUpperCase() : segment
    for (const part of split.segment(spelling)) {
      const text = part.segment
      const narrow = text === "1"
      const finish = part.index + text.length === spelling.length
      word.push({
        text, run: owners[index], source: index, end: finish ? end : index,
        rtl: hebrew.test(text) || (text === "🙂" && input.direction === "rtl"), islandRTL: false,
        advance: (narrow && !input.tabularNums ? 3 : 5) + input.letterSpacing,
        bearing: narrow && input.tabularNums ? 1 : 0 })
    }
  }
  if (word.length) paragraphs.push({ start, end: source.length, word })

  // Enumerate all fitting prefixes, including a forced single cell if no prefix fits.
  const full: { word: Unit[]; start: number; end: number; rtl: boolean }[] = []
  const ideal = Math.max(0, ...paragraphs.map(p => sum(p.word)))
  if (input.width > 0 || ideal === 0) for (const p of paragraphs) {
    const first = p.word.find(unit => /\p{L}/u.test(unit.text))
    const rtl = input.direction === "rtl" || (input.direction === "auto" && Boolean(first?.rtl))
    let precedingRTL = rtl
    for (const unit of p.word) {
      if (!/^\d$/.test(unit.text)) precedingRTL = unit.rtl
      unit.islandRTL = rtl ? unit.rtl : precedingRTL
    }
    if (!p.word.length) full.push({ ...p, rtl })
    for (let i = 0; i < p.word.length;) {
      let j = i + 1
      while (j < p.word.length && sum(p.word.slice(i, j + 1)) <= input.width) j++
      full.push({ word: p.word.slice(i, j), start: p.word[i].source, end: j === p.word.length ? p.end : p.word[j].source, rtl })
      i = j
    }
  }

  const rows: ReferenceRow[] = []
  let top = 0
  for (const [i, row] of full.slice(0, input.maxLines).entries()) {
    const { rtl } = row
    const mark = input.overflow === "ellipsis" && (sum(row.word) > input.width ||
      (i === input.maxLines - 1 && i + 1 < full.length))
    const visible = [...row.word]
    if (mark) while (visible.length && sum(visible) + 5 > input.width) visible.pop()
    const painted = visualOrder(visible, rtl)
    if (mark) painted.splice(rtl ? 0 : painted.length, 0,
      { text: "…", rtl, islandRTL: rtl, advance: 5, bearing: 0, run: -1, source: -1, end: -1 })
    const width = sum(painted)
    const extra = Math.max(0, input.width - width)
    const origin = input.align === "center" ? extra / 2 : (input.align === "end") !== rtl ? extra : 0
    const tall = visible.some(u => input.runs[u.run].font === "14px sans-serif")
    const height = Math.max(input.lineHeight, tall ? 14 : 10)
    const baseline = height / 2 + (tall ? 4 : 3)
    const cells: Cell[] = painted.map((unit, j) => ({ ...unit, x: sum(painted.slice(0, j)) }))
    const stops: Edge[] = []
    const seen = new Set<number>()
    for (const cell of cells) {
      if (cell.run < 0) continue
      if (!seen.has(cell.source)) stops.push({ x: cell.x + (cell.rtl ? cell.advance : 0), offset: cell.source })
      seen.add(cell.source)
      if (cell.end !== cell.source) stops.push({ x: cell.x + (cell.rtl ? 0 : cell.advance), offset: cell.end })
    }
    if (!row.word.length && (!mark || input.width >= 5)) stops.push({ x: rtl ? width : 0, offset: row.start })
    const to = mark ? visible.at(-1)?.end ?? row.start : row.end
    rows.push({ top, height, baseline, origin, width, rtl, cells, stops, from: row.start, to })
    top += height
  }
  return { source, ideal, height: top, rows, spans }
}

export function projection(input: TextCase, result: ReturnType<typeof typeset>) {
  const shown = result.rows.filter(row => row.top < input.height && input.width > 0 && row.stops.length)
  const start = shown[0]?.from, end = shown.at(-1)?.to
  const copy = end === undefined ? undefined : result.source.slice(start, end)
  const carets: number[][] = []
  const links: (string | undefined)[] = []
  const points: { x: number; y: number }[] = []
  const selections: number[][][] = []
  for (const row of shown) {
    for (let x = -1; x <= input.width + 1; x++) {
      const local = x - row.origin
      // Minimize distance by exhaustive comparison. At a visual seam choose the outward affinity.
      const stop = row.stops.reduce((best, candidate) => {
        const delta = Math.abs(candidate.x - local) - Math.abs(best.x - local)
        if (delta) return delta < 0 ? candidate : best
        if (candidate.x !== best.x) return candidate.x > best.x ? candidate : best
        return (local >= best.x) === (candidate.offset > best.offset) ? candidate : best
      })
      points.push({ x, y: row.top })
      carets.push([stop.offset, stop.x])
      const cell = row.cells.find(c => c.x <= local && local < c.x + c.advance)
      links.push(x < input.width && cell ? input.runs[cell.run]?.href : undefined)
    }
  }
  for (const [a, b] of result.spans) {
    const boxes: number[][] = []
    if (a >= start && end !== undefined && b <= end) for (const row of shown) {
      const cells = row.cells.filter(c => c.source === a)
      if (!cells.length) continue
      const x = row.origin + cells[0].x
      const w = Math.min(sum(cells), input.width - x)
      if (w > 0) boxes.push([x, row.top, w, Math.min(row.height, input.height - row.top)])
    }
    selections.push(boxes)
  }
  return { points, carets, links, selections, range: end === undefined ? undefined : [start, end, copy] }
}

/** For collapsed ASCII, prefer the longest fitting whole-word prefix. The separator
 * belongs to the previous line but contributes no advance at a soft wrap. */
export function normalRows(source: string, width: number, limit: number) {
  const text = source.replace(/[\t\r\n\f ]+/g, " ").trim()
  const measure = (s: string) => s.length * 5 - (s.match(/1/g)?.length ?? 0) * 2
  const rows: { text: string; width: number; y: number; height: number; baseline: number }[] = []
  for (let i = 0; width > 0 && i < text.length;) {
    let whole = 0, fit = i + 1
    for (let end = i + 1; end <= text.length; end++) {
      if (measure(text.slice(i, end)) > width) break
      fit = end
      if (end === text.length || text[end] === " ") whole = end
    }
    const end = whole || fit
    const next = end + Number(text[end] === " ")
    rows.push({ text: text.slice(i, end), width: measure(text.slice(i, end)), y: 10 * rows.length, height: 10, baseline: 8 })
    i = next
  }
  return { ideal: measure(text), rows: rows.slice(0, limit) }
}
