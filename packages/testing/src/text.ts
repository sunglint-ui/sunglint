import {
  defaultFont, dimension, equalRunMetrics, graphemeEnds, type GlyphMetrics, type LineBox, type ParagraphCache, type ParagraphLine, type SceneOptions,
} from "@sunglint/ui/host"

// Fixed advances keep component tests independent of the host's fonts and Canvas APIs.
const advance = 8
const ascent = 10, descent = 3

// Headless rows have the requested fixed stride. Both renderers center the same synthetic font.
function rowBox(index: number, height: number): LineBox {
  return { y: index * height, height, baseline: (height + ascent - descent) / 2 }
}

interface LineRange {
  start: number
  end: number
  columns: number
}

function wrap(text: string, width: number): LineRange[] {
  const ends = graphemeEnds(text)
  const limit = Math.max(1, Math.floor(width / advance))
  const lines: LineRange[] = []
  let start = 0
  let columns = 0
  for (let index = 1; index < ends.length; index++) {
    const previous = ends[index - 1]
    const end = ends[index]
    const newline = /[\r\n]/.test(text.slice(previous, end))
    if (newline || columns === limit) {
      lines.push({ start, end: previous, columns })
      start = newline ? end : previous
      columns = 0
    }
    if (!newline) columns++
  }
  lines.push({ start, end: text.length, columns })
  return lines
}

function idealWidth(text: string): number {
  return wrap(text, Infinity).reduce((max, line) => Math.max(max, line.columns * advance), 0)
}

function measureText(_font: string, text: string): number {
  return (graphemeEnds(text).length - 1) * advance
}

export function measureGlyphs(font: string, text: string): GlyphMetrics {
  const width = measureText(font, text)
  return { width, actualBoundingBoxLeft: 0, actualBoundingBoxRight: width, actualBoundingBoxAscent: ascent, actualBoundingBoxDescent: descent }
}

export const headlessText: SceneOptions["text"] = {
  measureText,
  clearCache() {},
  wrapEditorText(text, width) {
    return wrap(text, width).map(({ end }) => ({ end, hyphen: false }))
  },
  prepareText(previous, { text, style, font = style?.font ?? defaultFont }, revision) {
    if (previous?.text === text && previous.font === font && previous.revision === revision) return previous
    const ideal = idealWidth(text)
    let wrappedWidth: number | undefined
    let wrappedMaxLines: number | undefined
    let fitWidth: number | undefined
    return {
      text, font, revision, idealWidth: ideal,
      get fitWidth() { return fitWidth },
      wrap(width, lineHeight, maxLines = Infinity) {
        if (wrappedWidth === width && this.lineHeight === lineHeight && wrappedMaxLines === maxLines) return false
        wrappedWidth = width
        this.lineHeight = lineHeight
        wrappedMaxLines = maxLines
        const limit = maxLines === Infinity ? Infinity : Math.max(1, maxLines)
        const allLines = width > 0 && text ? wrap(text, width) : []
        const lines = allLines.slice(0, limit).map(({ start, end, columns }, i) => ({
          text: text.slice(start, end), ink: { left: 0, right: columns * advance }, ...rowBox(i, lineHeight),
        }))
        if (!text) fitWidth = 0
        else if (width > 0 && ideal > 0 && width >= ideal && allLines.length <= limit) fitWidth = ideal
        else fitWidth = undefined
        this.wrapped = { height: lines.length * lineHeight, lines }
        return true
      },
    }
  },
  prepareParagraph(previous, { runs, style, font = style?.font ?? defaultFont, whiteSpace = "normal", direction = "auto" }, revision) {
    if (previous?.revision === revision && previous.font === font && previous.whiteSpace === whiteSpace &&
        previous.direction === direction && equalRunMetrics(previous.runs, runs)) return previous
    const text = runs.map(run => run.text).join("")
    const ideal = idealWidth(text)
    let offset = 0
    const ranges = runs.map(run => {
      const range = { start: offset, end: offset + run.text.length }
      offset = range.end
      return range
    })
    const resolved = direction === "rtl" ? "rtl" : "ltr"
    let fitWidth: number | undefined
    const cache: ParagraphCache = {
      runs, text, font, whiteSpace, direction, revision, idealWidth: ideal,
      get fitWidth() { return fitWidth },
      wrap(width, { lineHeight: height = 20, maxLines = Infinity, overflow = "clip" }) {
        const lineHeight = dimension(height)
        const previous = cache.wrapped
        if (previous?.width === width && previous.lineHeight === lineHeight &&
            previous.maxLines === maxLines && previous.overflow === overflow) return false
        const lines: ParagraphLine[] = []
        let firstRun = 0
        let allLineCount = 0
        if (width > 0 && text && maxLines > 0) {
          const allLines = wrap(text, width)
          allLineCount = allLines.length
          for (const line of allLines.slice(0, maxLines)) {
            while (firstRun < ranges.length && ranges[firstRun].end <= line.start) firstRun++
            const fragments: ParagraphLine["fragments"][number][] = []
            let x = 0
            for (let run = firstRun; run < ranges.length && ranges[run].start < line.end; run++) {
              const start = Math.max(line.start, ranges[run].start)
              const end = Math.min(line.end, ranges[run].end)
              if (start >= end) continue
              const value = text.slice(start, end)
              const face = runs[run].font ?? font
              const width = measureText(face, value)
              fragments.push({ text: value, font: face, x, advance: width, direction: resolved, source: { run, start, end } })
              x += width
            }
            lines.push({ fragments, direction: resolved, ...rowBox(lines.length, lineHeight), width: x, left: 0, right: x })
          }
        }
        if (!text || maxLines <= 0) fitWidth = 0
        else if (width > 0 && ideal > 0 && width >= ideal && allLineCount <= maxLines) fitWidth = ideal
        else fitWidth = undefined
        cache.wrapped = { width, lineHeight, maxLines, overflow, lines, height: lines.length * lineHeight }
        return true
      },
    }
    return cache
  },
}
