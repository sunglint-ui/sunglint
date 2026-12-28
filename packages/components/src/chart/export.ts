/**
 * Pure, zero-DOM chart data & vector export utilities:
 * - `exportChartCsv`: RFC 4180 CSV serialization for columnar chart datasets
 * - `exportSeriesSvg`: standalone SVG 1.1 vector snapshot generator for XY line/area/bar/scatter charts
 */
import type { ChartColumn, ChartDomain } from "./data"
import { CHART_SERIES_PALETTE } from "./pie"
import { createChartScale, type ChartScaleOptions } from "./scale"

// ---------------------------------------------------------------------------
// 1. RFC 4180 CSV Export
// ---------------------------------------------------------------------------

export interface ChartCsvColumn {
  readonly header: string
  readonly values: readonly (string | number | boolean | null | undefined)[] | ChartColumn
}

export interface ChartCsvExportOptions {
  readonly delimiter?: string
  readonly includeHeader?: boolean
  readonly nullValue?: string
  readonly lineEnding?: "\n" | "\r\n"
}

function escapeCsvCell(raw: string, delimiter: string): string {
  if (
    raw.includes(delimiter) ||
    raw.includes("\"") ||
    raw.includes("\n") ||
    raw.includes("\r")
  ) {
    return `"${raw.replace(/"/g, "\"\"")}"`
  }
  return raw
}

/** Serialize columnar chart data into an RFC 4180-compliant CSV string. */
export function exportChartCsv(
  columns: readonly ChartCsvColumn[],
  options: ChartCsvExportOptions = {},
): string {
  if (columns.length === 0) return ""
  const delimiter = options.delimiter ?? ","
  const includeHeader = options.includeHeader !== false
  const nullValue = options.nullValue ?? ""
  const eol = options.lineEnding ?? "\n"

  let rowCount = 0
  for (let c = 0; c < columns.length; c++) {
    const len = columns[c]!.values.length
    if (len > rowCount) rowCount = len
  }

  const lines: string[] = []
  if (includeHeader) {
    lines.push(columns.map(col => escapeCsvCell(col.header, delimiter)).join(delimiter))
  }

  for (let r = 0; r < rowCount; r++) {
    const cells: string[] = []
    for (let c = 0; c < columns.length; c++) {
      const val = columns[c]!.values[r]
      if (val === null || val === undefined) {
        cells.push(escapeCsvCell(nullValue, delimiter))
      } else if (typeof val === "number") {
        cells.push(Number.isFinite(val) ? String(val) : escapeCsvCell(nullValue, delimiter))
      } else {
        cells.push(escapeCsvCell(String(val), delimiter))
      }
    }
    lines.push(cells.join(delimiter))
  }

  return lines.join(eol)
}

// ---------------------------------------------------------------------------
// 2. Standalone SVG 1.1 Vector Snapshot Export
// ---------------------------------------------------------------------------

export interface ChartSvgSeriesSpec {
  readonly kind: "line" | "area" | "bar" | "scatter"
  readonly label?: string
  readonly values: readonly number[] | ChartColumn
  /** CSS hex or named color (defaults to chart palette). */
  readonly color?: string
  readonly width?: number
  readonly dash?: readonly number[]
}

export interface ChartSvgExportSpec {
  readonly title?: string
  readonly width?: number
  readonly height?: number
  readonly background?: string
  readonly textColor?: string
  readonly mutedColor?: string
  readonly gridColor?: string
  readonly x?: readonly number[] | ChartColumn
  readonly categories?: readonly string[]
  readonly xScale?: ChartScaleOptions
  readonly yScale?: ChartScaleOptions
  readonly xDomain?: ChartDomain
  readonly yDomain?: ChartDomain
  readonly xLabel?: string
  readonly yLabel?: string
  readonly series: readonly ChartSvgSeriesSpec[]
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;")
}

function fmtNum(n: number): string {
  return Number.isFinite(n) ? (Math.round(n * 100) / 100).toString() : "0"
}

/** Generate a self-contained SVG 1.1 string for XY line, area, bar, or scatter charts (zero DOM dependencies). */
export function exportSeriesSvg(spec: ChartSvgExportSpec): string {
  const width = Math.max(160, Math.round(spec.width ?? 640))
  const height = Math.max(120, Math.round(spec.height ?? 360))
  const bg = spec.background ?? "#ffffff"
  const textColor = spec.textColor ?? "#0f172a"
  const mutedColor = spec.mutedColor ?? "#64748b"
  const gridColor = spec.gridColor ?? "#e2e8f0"

  const maxLen = Math.max(
    spec.categories?.length ?? 0,
    spec.x?.length ?? 0,
    ...spec.series.map(s => s.values.length),
    1,
  )
  const xVals: number[] = []
  for (let i = 0; i < maxLen; i++) {
    xVals.push(spec.x ? (spec.x[i] ?? i) : i)
  }

  const hasBar = spec.series.some(s => s.kind === "bar")
  const useBand = Boolean(spec.categories && spec.categories.length > 0) || (hasBar && !spec.x && !spec.xScale)
  const xScaleOpts: ChartScaleOptions = spec.xScale ?? (
    useBand ? { kind: "band", categories: spec.categories } : { kind: "linear" }
  )
  const xDomain: ChartDomain = spec.xDomain ?? (
    useBand
      ? [0, maxLen]
      : (xVals.length >= 2 ? [xVals[0]!, xVals[xVals.length - 1]!] : [0, 1])
  )

  let yLo = Infinity
  let yHi = -Infinity
  for (let s = 0; s < spec.series.length; s++) {
    const vals = spec.series[s]!.values
    for (let i = 0; i < vals.length; i++) {
      const v = vals[i]!
      if (!Number.isFinite(v)) continue
      if (v < yLo) yLo = v
      if (v > yHi) yHi = v
    }
  }
  if (hasBar && yLo > 0) yLo = 0
  const yDomain: ChartDomain = spec.yDomain ?? (
    Number.isFinite(yLo) && Number.isFinite(yHi)
      ? (yHi > yLo ? [yLo, yHi + (yHi - yLo) * 0.08] : [yLo - 1, yHi + 1])
      : [0, 1]
  )

  const hasLegend = spec.series.some(s => Boolean(s.label))
  const padTop = (spec.title ? 30 : 12) + (hasLegend ? 22 : 0)
  const padLeft = spec.yLabel ? 64 : 48
  const padRight = 20
  const padBottom = spec.xLabel ? 46 : 30
  const plotW = Math.max(40, width - padLeft - padRight)
  const plotH = Math.max(40, height - padTop - padBottom)

  const xs = createChartScale(xDomain, [padLeft, padLeft + plotW], xScaleOpts)
  const ys = createChartScale(yDomain, [padTop + plotH, padTop], spec.yScale ?? { kind: "linear" })

  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="-apple-system, BlinkMacSystemFont, sans-serif">`,
    `  <rect width="${width}" height="${height}" fill="${escapeXml(bg)}" />`,
  ]

  if (spec.title) {
    parts.push(
      `  <text x="${fmtNum(width * 0.5)}" y="22" text-anchor="middle" font-size="14" font-weight="600" fill="${escapeXml(textColor)}">${escapeXml(spec.title)}</text>`,
    )
  }

  if (hasLegend) {
    const legendY = spec.title ? 40 : 18
    let cursorX = padLeft
    spec.series.forEach((s, idx) => {
      if (!s.label) return
      const col = s.color ?? CHART_SERIES_PALETTE[idx % CHART_SERIES_PALETTE.length]
      parts.push(`  <rect x="${fmtNum(cursorX)}" y="${fmtNum(legendY - 8)}" width="10" height="10" rx="2" fill="${escapeXml(col)}" />`)
      parts.push(`  <text x="${fmtNum(cursorX + 14)}" y="${fmtNum(legendY)}" font-size="11" fill="${escapeXml(textColor)}">${escapeXml(s.label)}</text>`)
      cursorX += 24 + s.label.length * 6.8
    })
  }

  // Horizontal grid + Y ticks
  const yTicks = ys.ticks(5)
  for (const t of yTicks) {
    const py = ys.toRange(t)
    if (py < padTop - 1 || py > padTop + plotH + 1) continue
    parts.push(`  <line x1="${padLeft}" y1="${fmtNum(py)}" x2="${padLeft + plotW}" y2="${fmtNum(py)}" stroke="${escapeXml(gridColor)}" stroke-width="1" />`)
    parts.push(`  <text x="${padLeft - 8}" y="${fmtNum(py + 3.5)}" text-anchor="end" font-size="10.5" fill="${escapeXml(mutedColor)}">${escapeXml(ys.formatTick(t))}</text>`)
  }

  // X ticks
  const xTicks = xs.ticks(6)
  for (const t of xTicks) {
    const px = xs.toRange(t)
    if (px < padLeft - 1 || px > padLeft + plotW + 1) continue
    parts.push(`  <line x1="${fmtNum(px)}" y1="${padTop + plotH}" x2="${fmtNum(px)}" y2="${padTop + plotH + 4}" stroke="${escapeXml(gridColor)}" stroke-width="1" />`)
    parts.push(`  <text x="${fmtNum(px)}" y="${padTop + plotH + 16}" text-anchor="middle" font-size="10.5" fill="${escapeXml(mutedColor)}">${escapeXml(xs.formatTick(t))}</text>`)
  }

  // Plot frame border
  parts.push(`  <rect x="${padLeft}" y="${padTop}" width="${plotW}" height="${plotH}" fill="none" stroke="${escapeXml(gridColor)}" stroke-width="1" />`)

  // Axis labels
  if (spec.xLabel) {
    parts.push(`  <text x="${fmtNum(padLeft + plotW * 0.5)}" y="${height - 8}" text-anchor="middle" font-size="11" font-weight="500" fill="${escapeXml(mutedColor)}">${escapeXml(spec.xLabel)}</text>`)
  }
  if (spec.yLabel) {
    const ym = padTop + plotH * 0.5
    parts.push(`  <text x="14" y="${fmtNum(ym)}" text-anchor="middle" font-size="11" font-weight="500" fill="${escapeXml(mutedColor)}" transform="rotate(-90 14 ${fmtNum(ym)})">${escapeXml(spec.yLabel)}</text>`)
  }

  // Bar series layout helpers
  const barSeriesIndices = spec.series.map((s, idx) => (s.kind === "bar" ? idx : -1)).filter(i => i >= 0)
  const barCount = Math.max(1, barSeriesIndices.length)
  const slotW = xs.bandwidth ?? (plotW / maxLen) * 0.72
  const eachBarW = Math.max(2, (slotW - (barCount - 1) * 2) / barCount)
  const baseY = Math.max(padTop, Math.min(padTop + plotH, ys.toRange(0)))

  // Render series
  spec.series.forEach((s, idx) => {
    const col = s.color ?? CHART_SERIES_PALETTE[idx % CHART_SERIES_PALETTE.length]
    const sw = s.width ?? 2
    const dashAttr = s.dash && s.dash.length > 0 ? ` stroke-dasharray="${s.dash.join(" ")}"` : ""

    if (s.kind === "bar") {
      const slotPos = barSeriesIndices.indexOf(idx)
      const offset = -slotW * 0.5 + slotPos * (eachBarW + 2)
      for (let i = 0; i < s.values.length; i++) {
        const v = s.values[i]!
        if (!Number.isFinite(v)) continue
        const cx = xs.toRange(xVals[i]!)
        const vy = ys.toRange(v)
        const top = Math.min(vy, baseY)
        const bh = Math.max(1, Math.abs(baseY - vy))
        parts.push(`  <rect x="${fmtNum(cx + offset)}" y="${fmtNum(top)}" width="${fmtNum(eachBarW)}" height="${fmtNum(bh)}" rx="2" fill="${escapeXml(col)}" />`)
      }
      return
    }

    if (s.kind === "scatter") {
      for (let i = 0; i < s.values.length; i++) {
        const v = s.values[i]!
        if (!Number.isFinite(v)) continue
        const px = xs.toRange(xVals[i]!)
        const py = ys.toRange(v)
        parts.push(`  <circle cx="${fmtNum(px)}" cy="${fmtNum(py)}" r="3.5" fill="${escapeXml(col)}" fill-opacity="0.82" />`)
      }
      return
    }

    // Line / Area
    let dLine = ""
    let dArea = ""
    let inRun = false
    let runStartX = 0
    let lastX = 0
    for (let i = 0; i < s.values.length; i++) {
      const v = s.values[i]!
      if (!Number.isFinite(v)) {
        if (inRun && s.kind === "area") {
          dArea += ` L ${fmtNum(lastX)} ${fmtNum(baseY)} L ${fmtNum(runStartX)} ${fmtNum(baseY)} Z`
        }
        inRun = false
        continue
      }
      const px = xs.toRange(xVals[i]!)
      const py = ys.toRange(v)
      if (!inRun) {
        dLine += `${dLine ? " " : ""}M ${fmtNum(px)} ${fmtNum(py)}`
        if (s.kind === "area") {
          dArea += `${dArea ? " " : ""}M ${fmtNum(px)} ${fmtNum(py)}`
          runStartX = px
        }
        inRun = true
      } else {
        dLine += ` L ${fmtNum(px)} ${fmtNum(py)}`
        if (s.kind === "area") dArea += ` L ${fmtNum(px)} ${fmtNum(py)}`
      }
      lastX = px
    }
    if (inRun && s.kind === "area") {
      dArea += ` L ${fmtNum(lastX)} ${fmtNum(baseY)} L ${fmtNum(runStartX)} ${fmtNum(baseY)} Z`
    }
    if (dArea) {
      parts.push(`  <path d="${dArea}" fill="${escapeXml(col)}" fill-opacity="0.2" stroke="none" />`)
    }
    if (dLine) {
      parts.push(`  <path d="${dLine}" fill="none" stroke="${escapeXml(col)}" stroke-width="${fmtNum(sw)}" stroke-linecap="round" stroke-linejoin="round"${dashAttr} />`)
    }
  })

  parts.push("</svg>")
  return parts.join("\n")
}
