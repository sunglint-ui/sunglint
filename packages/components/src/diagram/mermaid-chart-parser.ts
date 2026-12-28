/**
 * Pure TypeScript parsers for quantitative Mermaid charts (`xychart-beta` and `pie`)
 * that project directly into `@sunglint/components` `chart/` components.
 *
 * Total & deterministic: never throws on malformed or streaming input.
 */

export interface MermaidXYChartSeries {
  readonly kind: "bar" | "line"
  readonly label?: string
  readonly values: readonly number[]
}

export interface MermaidXYChart {
  readonly kind: "xychart"
  readonly title?: string
  readonly horizontal: boolean
  readonly xLabel?: string
  readonly xCategories?: readonly string[]
  readonly xRange?: readonly [number, number]
  readonly yLabel?: string
  readonly yRange?: readonly [number, number]
  readonly series: readonly MermaidXYChartSeries[]
}

export interface MermaidPieSlice {
  readonly label: string
  readonly value: number
}

export interface MermaidPieChart {
  readonly kind: "pie"
  readonly title?: string
  readonly showData: boolean
  readonly slices: readonly MermaidPieSlice[]
}

export type MermaidXYChartParseResult =
  | { readonly ok: true; readonly diagram: MermaidXYChart }
  | {
    readonly ok: false
    readonly reason: "empty" | "unsupported" | "syntax"
    readonly diagramType?: string
    readonly error: string
    readonly line?: number
  }

export type MermaidPieParseResult =
  | { readonly ok: true; readonly diagram: MermaidPieChart }
  | {
    readonly ok: false
    readonly reason: "empty" | "unsupported" | "syntax"
    readonly diagramType?: string
    readonly error: string
    readonly line?: number
  }

export interface MermaidGanttTask {
  readonly id: string
  readonly label: string
  readonly section: string
  readonly startMs: number
  readonly endMs: number
  readonly status?: "done" | "active" | "crit" | "milestone"
}

export interface MermaidGanttChart {
  readonly kind: "gantt"
  readonly title?: string
  readonly tasks: readonly MermaidGanttTask[]
}

export type MermaidGanttParseResult =
  | { readonly ok: true; readonly diagram: MermaidGanttChart }
  | {
    readonly ok: false
    readonly reason: "empty" | "unsupported" | "syntax"
    readonly diagramType?: string
    readonly error: string
    readonly line?: number
  }

function stripComment(raw: string): string {
  const idx = raw.indexOf("%%")
  return idx >= 0 ? raw.slice(0, idx) : raw
}

function unquote(raw: string): string {
  const s = raw.trim()
  if ((s.startsWith("\"") && s.endsWith("\"") && s.length >= 2) || (s.startsWith("'") && s.endsWith("'") && s.length >= 2)) {
    return s.slice(1, -1)
  }
  return s
}

function skipFrontmatterAndBlanks(lines: readonly string[]): number {
  let i = 0
  while (i < lines.length && stripComment(lines[i]).trim() === "") i++
  if (i < lines.length && lines[i].trim() === "---") {
    let end = i + 1
    while (end < lines.length && lines[end].trim() !== "---") end++
    if (end < lines.length) i = end + 1
  }
  while (i < lines.length && stripComment(lines[i]).trim() === "") i++
  return i
}

function parseNumberArray(raw: string): number[] {
  const out: number[] = []
  for (const part of raw.split(",")) {
    const n = Number.parseFloat(part.trim())
    if (Number.isFinite(n)) out.push(n)
  }
  return out
}

function parseCategoryArray(raw: string): string[] {
  const out: string[] = []
  let buf = ""
  let inQuote = false
  let quoteCh = ""
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]
    if (!inQuote && (ch === "\"" || ch === "'")) {
      inQuote = true
      quoteCh = ch
      continue
    }
    if (inQuote) {
      if (ch === quoteCh) {
        inQuote = false
      } else {
        buf += ch
      }
      continue
    }
    if (ch === ",") {
      const trimmed = buf.trim()
      if (trimmed) out.push(trimmed)
      buf = ""
    } else {
      buf += ch
    }
  }
  const tail = buf.trim()
  if (tail) out.push(tail)
  return out
}

/** Parse Mermaid `xychart-beta` / `xychart` source into a structured chart AST without throwing. */
export function parseMermaidXYChart(source: string): MermaidXYChartParseResult {
  const rawLines = source.replace(/\r\n?/g, "\n").split("\n")
  const headerIdx = skipFrontmatterAndBlanks(rawLines)
  if (headerIdx >= rawLines.length) {
    return { ok: false, reason: "empty", error: "Empty Mermaid diagram." }
  }

  const header = stripComment(rawLines[headerIdx]).trim()
  const headerMatch = /^xychart(?:-beta)?(?:\s+(horizontal|vertical))?$/i.exec(header)
  if (!headerMatch) {
    const firstWord = header.split(/\s+/)[0] || "unknown"
    return {
      ok: false,
      reason: "unsupported",
      diagramType: firstWord,
      error: `Expected xychart-beta header, found "${firstWord}".`,
      line: headerIdx + 1,
    }
  }

  const horizontal = headerMatch[1]?.toLowerCase() === "horizontal"
  let title: string | undefined
  let xLabel: string | undefined
  let xCategories: string[] | undefined
  let xRange: [number, number] | undefined
  let yLabel: string | undefined
  let yRange: [number, number] | undefined
  const series: MermaidXYChartSeries[] = []

  for (let i = headerIdx + 1; i < rawLines.length; i++) {
    const line = stripComment(rawLines[i]).trim()
    if (!line) continue

    const titleMatch = /^title\s+(.+)$/i.exec(line)
    if (titleMatch) {
      title = unquote(titleMatch[1])
      continue
    }

    const xAxisMatch = /^x-axis\s+(.+)$/i.exec(line)
    if (xAxisMatch) {
      let rest = xAxisMatch[1].trim()
      const labelPrefix = /^"([^"]+)"\s*(.*)$/.exec(rest)
      if (labelPrefix) {
        xLabel = labelPrefix[1]
        rest = labelPrefix[2].trim()
      }
      const catMatch = /^\[([^\]]*)\]$/.exec(rest)
      if (catMatch) {
        xCategories = parseCategoryArray(catMatch[1])
      } else {
        const rangeMatch = /^(-?\d+(?:\.\d+)?)\s*-->\s*(-?\d+(?:\.\d+)?)$/.exec(rest)
        if (rangeMatch) {
          const lo = Number.parseFloat(rangeMatch[1])
          const hi = Number.parseFloat(rangeMatch[2])
          if (Number.isFinite(lo) && Number.isFinite(hi)) xRange = [lo, hi]
        } else if (!xLabel && rest) {
          xLabel = unquote(rest)
        }
      }
      continue
    }

    const yAxisMatch = /^y-axis\s+(.+)$/i.exec(line)
    if (yAxisMatch) {
      let rest = yAxisMatch[1].trim()
      const labelPrefix = /^"([^"]+)"\s*(.*)$/.exec(rest)
      if (labelPrefix) {
        yLabel = labelPrefix[1]
        rest = labelPrefix[2].trim()
      }
      const rangeMatch = /^(-?\d+(?:\.\d+)?)\s*-->\s*(-?\d+(?:\.\d+)?)$/.exec(rest)
      if (rangeMatch) {
        const lo = Number.parseFloat(rangeMatch[1])
        const hi = Number.parseFloat(rangeMatch[2])
        if (Number.isFinite(lo) && Number.isFinite(hi)) yRange = [lo, hi]
      } else if (!yLabel && rest) {
        yLabel = unquote(rest)
      }
      continue
    }

    const seriesMatch = /^(bar|line)\s+(?:"([^"]+)"\s+)?\[([^\]]*)\]$/i.exec(line)
    if (seriesMatch) {
      const kind = seriesMatch[1].toLowerCase() as "bar" | "line"
      const label = seriesMatch[2]?.trim() || undefined
      const values = parseNumberArray(seriesMatch[3])
      if (values.length > 0) {
        series.push({ kind, label, values })
      }
    }
  }

  if (series.length === 0) {
    return {
      ok: false,
      reason: "syntax",
      diagramType: "xychart-beta",
      error: "XY chart contains no bar or line series.",
    }
  }

  return {
    ok: true,
    diagram: {
      kind: "xychart",
      title,
      horizontal,
      xLabel,
      xCategories,
      xRange,
      yLabel,
      yRange,
      series,
    },
  }
}

/** Parse Mermaid `pie` / `pie showData` source into a structured chart AST without throwing. */
export function parseMermaidPie(source: string): MermaidPieParseResult {
  const rawLines = source.replace(/\r\n?/g, "\n").split("\n")
  const headerIdx = skipFrontmatterAndBlanks(rawLines)
  if (headerIdx >= rawLines.length) {
    return { ok: false, reason: "empty", error: "Empty Mermaid diagram." }
  }

  const header = stripComment(rawLines[headerIdx]).trim()
  const headerMatch = /^pie(?:\s+(showData))?(?:\s+title\s+(.+))?$/i.exec(header)
  if (!headerMatch) {
    const firstWord = header.split(/\s+/)[0] || "unknown"
    return {
      ok: false,
      reason: "unsupported",
      diagramType: firstWord,
      error: `Expected pie header, found "${firstWord}".`,
      line: headerIdx + 1,
    }
  }

  const showData = Boolean(headerMatch[1])
  let title = headerMatch[2] ? unquote(headerMatch[2]) : undefined
  const slices: MermaidPieSlice[] = []

  for (let i = headerIdx + 1; i < rawLines.length; i++) {
    const line = stripComment(rawLines[i]).trim()
    if (!line) continue

    const titleMatch = /^title\s+(.+)$/i.exec(line)
    if (titleMatch) {
      title = unquote(titleMatch[1])
      continue
    }

    const sliceMatch = /^"([^"]+)"\s*:\s*(-?\d+(?:\.\d+)?)$/.exec(line)
    if (sliceMatch) {
      const value = Number.parseFloat(sliceMatch[2])
      if (Number.isFinite(value) && value > 0) {
        slices.push({ label: sliceMatch[1].trim(), value })
      }
    }
  }

  if (slices.length === 0) {
    return {
      ok: false,
      reason: "syntax",
      diagramType: "pie",
      error: "Pie chart contains no positive slices.",
    }
  }

  return {
    ok: true,
    diagram: {
      kind: "pie",
      title,
      showData,
      slices,
    },
  }
}

const DAY_MS = 86_400_000

function parseIsoDateMs(raw: string): number | undefined {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s](\d{1,2}):(\d{2}))?$/.exec(raw.trim())
  if (!m) return undefined
  const year = Number.parseInt(m[1]!, 10)
  const month = Number.parseInt(m[2]!, 10) - 1
  const day = Number.parseInt(m[3]!, 10)
  const hour = m[4] ? Number.parseInt(m[4], 10) : 0
  const min = m[5] ? Number.parseInt(m[5], 10) : 0
  const ms = Date.UTC(year, month, day, hour, min)
  return Number.isFinite(ms) ? ms : undefined
}

function parseDurationMs(raw: string): number | undefined {
  const m = /^(\d+(?:\.\d+)?)\s*(ms|s|m|h|d|w)$/i.exec(raw.trim())
  if (!m) return undefined
  const val = Number.parseFloat(m[1]!)
  if (!Number.isFinite(val) || val < 0) return undefined
  switch (m[2]!.toLowerCase()) {
    case "ms": return val
    case "s": return val * 1000
    case "m": return val * 60_000
    case "h": return val * 3_600_000
    case "d": return val * DAY_MS
    case "w": return val * 7 * DAY_MS
  }
  return undefined
}

const GANTT_TAGS = new Set(["done", "active", "crit", "milestone"])

/** Parse Mermaid `gantt` source into structured tasks with resolved epoch-ms intervals without throwing. */
export function parseMermaidGantt(source: string): MermaidGanttParseResult {
  const rawLines = source.replace(/\r\n?/g, "\n").split("\n")
  const headerIdx = skipFrontmatterAndBlanks(rawLines)
  if (headerIdx >= rawLines.length) {
    return { ok: false, reason: "empty", error: "Empty Mermaid diagram." }
  }

  const header = stripComment(rawLines[headerIdx]).trim()
  if (!/^gantt(?:\s|$)/i.test(header)) {
    const firstWord = header.split(/\s+/)[0] || "unknown"
    return {
      ok: false,
      reason: "unsupported",
      diagramType: firstWord,
      error: `Expected gantt header, found "${firstWord}".`,
      line: headerIdx + 1,
    }
  }

  let title: string | undefined
  let currentSection = "Tasks"
  const tasks: MermaidGanttTask[] = []
  const endById = new Map<string, number>()
  let cursorMs = Date.UTC(2026, 0, 1)
  let seq = 0

  for (let i = headerIdx + 1; i < rawLines.length; i++) {
    const line = stripComment(rawLines[i]).trim()
    if (!line) continue

    const titleMatch = /^title\s+(.+)$/i.exec(line)
    if (titleMatch) {
      title = unquote(titleMatch[1])
      continue
    }
    const sectionMatch = /^section\s+(.+)$/i.exec(line)
    if (sectionMatch) {
      currentSection = unquote(sectionMatch[1])
      continue
    }
    if (/^(?:dateFormat|axisFormat|excludes|includes|todayMarker|tickInterval|weekday)\b/i.test(line)) {
      continue
    }

    const colon = line.indexOf(":")
    if (colon <= 0) continue
    const label = line.slice(0, colon).trim()
    if (!label) continue
    const tokens = line
      .slice(colon + 1)
      .split(",")
      .map(s => s.trim())
      .filter(Boolean)

    let status: MermaidGanttTask["status"]
    let explicitId: string | undefined
    let startMs: number | undefined
    let endMs: number | undefined
    let durationMs: number | undefined

    for (let t = 0; t < tokens.length; t++) {
      const tok = tokens[t]!
      const lower = tok.toLowerCase()
      if (GANTT_TAGS.has(lower)) {
        if (!status || lower === "crit" || lower === "milestone") {
          status = lower as MermaidGanttTask["status"]
        }
        continue
      }
      const afterMatch = /^after\s+(.+)$/i.exec(tok)
      if (afterMatch) {
        const refs = afterMatch[1]!.split(/\s+/).filter(Boolean)
        let latest = cursorMs
        for (const r of refs) {
          const refEnd = endById.get(r)
          if (refEnd !== undefined && refEnd > latest) latest = refEnd
        }
        startMs = latest
        continue
      }
      const dur = parseDurationMs(tok)
      if (dur !== undefined) {
        durationMs = dur
        continue
      }
      const dateMs = parseIsoDateMs(tok)
      if (dateMs !== undefined) {
        if (startMs === undefined) startMs = dateMs
        else endMs = dateMs
        continue
      }
      if (!explicitId) explicitId = tok
    }

    const resolvedStart = startMs ?? cursorMs
    const resolvedEnd =
      endMs !== undefined && endMs > resolvedStart
        ? endMs
        : resolvedStart + Math.max(DAY_MS * 0.25, durationMs ?? DAY_MS)
    const id = explicitId ?? `task-${seq++}`
    endById.set(id, resolvedEnd)
    cursorMs = resolvedEnd
    tasks.push({
      id,
      label,
      section: currentSection,
      startMs: resolvedStart,
      endMs: resolvedEnd,
      status,
    })
  }

  if (tasks.length === 0) {
    return {
      ok: false,
      reason: "syntax",
      diagramType: "gantt",
      error: "Gantt chart contains no tasks.",
    }
  }

  return {
    ok: true,
    diagram: {
      kind: "gantt",
      title,
      tasks,
    },
  }
}

// ---------------------------------------------------------------------------
// Mermaid `quadrantChart` Parser
// ---------------------------------------------------------------------------

export interface MermaidQuadrantPoint {
  readonly label: string
  /** Normalized X coordinate in `[0, 1]`. */
  readonly x: number
  /** Normalized Y coordinate in `[0, 1]`. */
  readonly y: number
}

export interface MermaidQuadrantChart {
  readonly kind: "quadrant"
  readonly title?: string
  readonly xAxisLow?: string
  readonly xAxisHigh?: string
  readonly yAxisLow?: string
  readonly yAxisHigh?: string
  /** Top-right `[0.5..1, 0.5..1]`. */
  readonly quadrant1?: string
  /** Top-left `[0..0.5, 0.5..1]`. */
  readonly quadrant2?: string
  /** Bottom-left `[0..0.5, 0..0.5]`. */
  readonly quadrant3?: string
  /** Bottom-right `[0.5..1, 0..0.5]`. */
  readonly quadrant4?: string
  readonly points: readonly MermaidQuadrantPoint[]
}

export type MermaidQuadrantParseResult =
  | { readonly ok: true; readonly diagram: MermaidQuadrantChart }
  | {
    readonly ok: false
    readonly reason: "empty" | "unsupported" | "syntax"
    readonly diagramType?: string
    readonly error: string
    readonly line?: number
  }

/** Parse Mermaid `quadrantChart` source into a structured 2D quadrant AST without throwing. */
export function parseMermaidQuadrant(source: string): MermaidQuadrantParseResult {
  const rawLines = source.replace(/\r\n?/g, "\n").split("\n")
  const headerIdx = skipFrontmatterAndBlanks(rawLines)
  if (headerIdx >= rawLines.length) {
    return { ok: false, reason: "empty", error: "Empty Mermaid diagram." }
  }

  const header = stripComment(rawLines[headerIdx]).trim()
  if (!/^quadrantChart$/i.test(header)) {
    const firstWord = header.split(/\s+/)[0] || "unknown"
    return {
      ok: false,
      reason: "unsupported",
      diagramType: firstWord,
      error: `Expected quadrantChart header, found "${firstWord}".`,
      line: headerIdx + 1,
    }
  }

  let title: string | undefined
  let xAxisLow: string | undefined
  let xAxisHigh: string | undefined
  let yAxisLow: string | undefined
  let yAxisHigh: string | undefined
  let quadrant1: string | undefined
  let quadrant2: string | undefined
  let quadrant3: string | undefined
  let quadrant4: string | undefined
  const points: MermaidQuadrantPoint[] = []

  for (let i = headerIdx + 1; i < rawLines.length; i++) {
    const line = stripComment(rawLines[i]).trim()
    if (!line) continue

    const titleMatch = /^title\s+(.+)$/i.exec(line)
    if (titleMatch) {
      title = unquote(titleMatch[1])
      continue
    }

    const xAxisMatch = /^x-axis\s+(.+?)(?:\s*-->\s*(.+))?$/i.exec(line)
    if (xAxisMatch) {
      xAxisLow = unquote(xAxisMatch[1])
      xAxisHigh = xAxisMatch[2] ? unquote(xAxisMatch[2]) : undefined
      continue
    }

    const yAxisMatch = /^y-axis\s+(.+?)(?:\s*-->\s*(.+))?$/i.exec(line)
    if (yAxisMatch) {
      yAxisLow = unquote(yAxisMatch[1])
      yAxisHigh = yAxisMatch[2] ? unquote(yAxisMatch[2]) : undefined
      continue
    }

    const quadMatch = /^quadrant-([1-4])\s+(.+)$/i.exec(line)
    if (quadMatch) {
      const label = unquote(quadMatch[2])
      if (quadMatch[1] === "1") quadrant1 = label
      else if (quadMatch[1] === "2") quadrant2 = label
      else if (quadMatch[1] === "3") quadrant3 = label
      else quadrant4 = label
      continue
    }

    const pointMatch = /^(.+?):\s*\[\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\]/.exec(line)
    if (pointMatch) {
      const label = unquote(pointMatch[1])
      const x = Number.parseFloat(pointMatch[2])
      const y = Number.parseFloat(pointMatch[3])
      if (label && Number.isFinite(x) && Number.isFinite(y)) {
        points.push({
          label,
          x: Math.max(0, Math.min(1, x)),
          y: Math.max(0, Math.min(1, y)),
        })
      }
    }
  }

  if (points.length === 0 && !quadrant1 && !quadrant2 && !quadrant3 && !quadrant4) {
    return {
      ok: false,
      reason: "syntax",
      diagramType: "quadrantChart",
      error: "Quadrant chart contains no points or quadrant labels.",
    }
  }

  return {
    ok: true,
    diagram: {
      kind: "quadrant",
      title,
      xAxisLow,
      xAxisHigh,
      yAxisLow,
      yAxisHigh,
      quadrant1,
      quadrant2,
      quadrant3,
      quadrant4,
      points,
    },
  }
}
