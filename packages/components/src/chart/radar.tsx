/** @jsxImportSource @sunglint/ui */
/**
 * Polar `<RadarChart>` — multi-axis spider/polygon comparison chart with
 * interactive vertex hover, click hit-testing, and legend series toggling.
 */
import {
  Col, Rect, Row, Show, Text,
  createMemo, createSignal, interact, rawColor, withAlpha,
  type Child, type ClassValue, type PaintColor, type StyleVars,
} from "@sunglint/ui"
import { CHART_SERIES_PALETTE } from "./pie"

export interface RadarChartAxis {
  readonly label: string
  /** Optional explicit axis maximum (defaults to global max across visible series). */
  readonly max?: number
}

export interface RadarChartSeries {
  readonly id?: string
  readonly label: string
  readonly values: readonly number[]
  readonly color?: PaintColor
  /** Polygon interior fill opacity in `[0, 1]` (default `0.22`). */
  readonly fillOpacity?: number
}

export interface RadarChartVertexHit {
  readonly seriesIndex: number
  readonly seriesId: string
  readonly seriesLabel: string
  readonly axisIndex: number
  readonly axisLabel: string
  readonly value: number
  readonly normalized: number
}

export interface RadarChartProps {
  readonly axes: readonly (string | RadarChartAxis)[]
  readonly series: readonly RadarChartSeries[]
  readonly title?: string
  /** Outer square plot size in CSS px (default `240`). */
  readonly size?: number
  /** Number of concentric grid polygon rings (default `4`). */
  readonly levels?: number
  /** Show interactive legend pills (default `true`). */
  readonly showLegend?: boolean
  readonly onPointHover?: (hit: RadarChartVertexHit | undefined) => void
  readonly onPointClick?: (hit: RadarChartVertexHit) => void
  readonly class?: ClassValue
  readonly vars?: StyleVars
}

export interface NormalizedRadarSeries {
  readonly sourceIndex: number
  readonly id: string
  readonly label: string
  readonly values: readonly number[]
  readonly color: PaintColor
  readonly fillOpacity: number
}

/** Polar angle in radians for axis `i` out of `count`, starting at 12 o'clock (`-PI/2`) clockwise. */
function radarAxisAngle(axisIndex: number, axisCount: number): number {
  return -Math.PI * 0.5 + (axisIndex / Math.max(1, axisCount)) * Math.PI * 2
}

/**
 * Pure geometry hit-test against all visible radar vertices within `hitRadius` CSS px.
 * Returns the closest vertex hit or `undefined` when pointer is outside all vertices.
 */
export function hitTestRadarVertex(
  px: number,
  py: number,
  cx: number,
  cy: number,
  radius: number,
  axes: readonly { readonly label: string; readonly max: number }[],
  series: readonly NormalizedRadarSeries[],
  hitRadius = 14,
): RadarChartVertexHit | undefined {
  const axisCount = axes.length
  if (axisCount < 3 || radius <= 0 || series.length === 0) return undefined
  let best: RadarChartVertexHit | undefined
  let bestDistSq = hitRadius * hitRadius

  for (let s = 0; s < series.length; s++) {
    const ser = series[s]!
    for (let a = 0; a < axisCount; a++) {
      const axis = axes[a]!
      const rawVal = ser.values[a] ?? 0
      const val = Number.isFinite(rawVal) ? rawVal : 0
      const norm = axis.max > 0 ? Math.max(0, Math.min(1, val / axis.max)) : 0
      const angle = radarAxisAngle(a, axisCount)
      const vx = cx + Math.cos(angle) * radius * norm
      const vy = cy + Math.sin(angle) * radius * norm
      const dx = px - vx
      const dy = py - vy
      const d2 = dx * dx + dy * dy
      if (d2 <= bestDistSq) {
        bestDistSq = d2
        best = {
          seriesIndex: ser.sourceIndex,
          seriesId: ser.id,
          seriesLabel: ser.label,
          axisIndex: a,
          axisLabel: axis.label,
          value: val,
          normalized: norm,
        }
      }
    }
  }
  return best
}

export function RadarChart(props: RadarChartProps): Child {
  const [hiddenIds, setHiddenIds] = createSignal<ReadonlySet<string>>(new Set())
  const [hoveredHit, setHoveredHit] = createSignal<RadarChartVertexHit | undefined>(undefined)

  const plotSize = () => Math.max(140, Math.round(props.size ?? 240))
  const levels = () => Math.max(2, Math.min(8, Math.round(props.levels ?? 4)))

  const normalizedAxes = createMemo(() => {
    const rawAxes = props.axes.map(a => (typeof a === "string" ? { label: a, max: undefined } : a))
    let globalMax = 0
    for (let s = 0; s < props.series.length; s++) {
      const vals = props.series[s]!.values
      for (let i = 0; i < vals.length; i++) {
        const v = vals[i]!
        if (Number.isFinite(v) && v > globalMax) globalMax = v
      }
    }
    const fallbackMax = globalMax > 0 ? globalMax : 100
    return rawAxes.map(a => ({
      label: a.label,
      max: a.max !== undefined && Number.isFinite(a.max) && a.max > 0 ? a.max : fallbackMax,
    }))
  })

  const allSeries = createMemo<readonly NormalizedRadarSeries[]>(() =>
    props.series.map((s, idx) => ({
      sourceIndex: idx,
      id: s.id ?? `radar-${idx}`,
      label: s.label,
      values: s.values,
      color: s.color ?? rawColor(CHART_SERIES_PALETTE[idx % CHART_SERIES_PALETTE.length]),
      fillOpacity: s.fillOpacity ?? 0.22,
    })),
  )

  const visibleSeries = createMemo(() => {
    const hidden = hiddenIds()
    return allSeries().filter(s => !hidden.has(s.id))
  })

  const toggleSeries = (id: string) => {
    setHiddenIds(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
    if (hoveredHit()?.seriesId === id) {
      setHoveredHit(undefined)
      props.onPointHover?.(undefined)
    }
  }

  const geometry = () => {
    const d = plotSize()
    const cx = d * 0.5
    const cy = d * 0.5
    const radius = Math.max(28, d * 0.5 - 38)
    return { d, cx, cy, radius }
  }

  const updateHover = (hit: RadarChartVertexHit | undefined) => {
    const prev = hoveredHit()
    if (
      prev?.seriesId === hit?.seriesId &&
      prev?.axisIndex === hit?.axisIndex
    ) {
      return
    }
    setHoveredHit(hit)
    props.onPointHover?.(hit)
  }

  const radarInteract = interact(target => [
    target.on("pointerenter", evt => {
      const { cx, cy, radius } = geometry()
      updateHover(hitTestRadarVertex(evt.position.x, evt.position.y, cx, cy, radius, normalizedAxes(), visibleSeries()))
    }),
    target.on("pointermove", evt => {
      const { cx, cy, radius } = geometry()
      updateHover(hitTestRadarVertex(evt.position.x, evt.position.y, cx, cy, radius, normalizedAxes(), visibleSeries()))
    }),
    target.on("pointerleave", () => {
      updateHover(undefined)
    }),
    target.on("click", evt => {
      const { cx, cy, radius } = geometry()
      const hit = hitTestRadarVertex(evt.position.x, evt.position.y, cx, cy, radius, normalizedAxes(), visibleSeries())
      if (hit) props.onPointClick?.(hit)
    }),
  ])

  return (
    <Col class={props.class} vars={props.vars} gap={8} align="center">
      <Show when={Boolean(props.title)}>
        <Text text={props.title ?? ""} class="text-sm font-semibold text-text" />
      </Show>

      <Rect
        width={plotSize()}
        height={plotSize()}
        cursor={hoveredHit() ? "pointer" : "default"}
        interact={radarInteract}
        accessibility={{
          role: "img",
          label: props.title
            ? `Radar chart: ${props.title} (${visibleSeries().length} series)`
            : `Radar chart (${visibleSeries().length} series)`,
        }}
        draw={(canvas, size) => {
          const axes = normalizedAxes()
          const axisCount = axes.length
          if (axisCount < 3 || size.width <= 0 || size.height <= 0) return

          const cx = size.width * 0.5
          const cy = size.height * 0.5
          const radius = Math.max(24, Math.min(size.width, size.height) * 0.5 - 38)
          const ringCount = levels()
          const gridColor = canvas.resolveColor("border")
          const vis = visibleSeries()
          const hov = hoveredHit()

          canvas.drawVector(0, 0, size.width, size.height, vec => {
            // Concentric polygon grid rings
            for (let lv = 1; lv <= ringCount; lv++) {
              const r = (radius * lv) / ringCount
              vec.beginPath()
              for (let a = 0; a < axisCount; a++) {
                const ang = radarAxisAngle(a, axisCount)
                const x = cx + Math.cos(ang) * r
                const y = cy + Math.sin(ang) * r
                if (a === 0) vec.moveTo(x, y)
                else vec.lineTo(x, y)
              }
              vec.closePath()
              vec.stroke(withAlpha(gridColor, lv === ringCount ? 0.85 : 0.45), { width: 1 })
            }

            // Radial spokes
            for (let a = 0; a < axisCount; a++) {
              const ang = radarAxisAngle(a, axisCount)
              vec.beginPath()
              vec.moveTo(cx, cy)
              vec.lineTo(cx + Math.cos(ang) * radius, cy + Math.sin(ang) * radius)
              vec.stroke(withAlpha(gridColor, 0.5), { width: 1 })
            }

            // Series polygons & vertices
            for (let s = 0; s < vis.length; s++) {
              const ser = vis[s]!
              const color = canvas.resolveColor(ser.color)
              const isSeriesHov = hov?.seriesId === ser.id
              const pts: { x: number; y: number }[] = []

              vec.beginPath()
              for (let a = 0; a < axisCount; a++) {
                const axis = axes[a]!
                const rawVal = ser.values[a] ?? 0
                const val = Number.isFinite(rawVal) ? rawVal : 0
                const norm = axis.max > 0 ? Math.max(0, Math.min(1, val / axis.max)) : 0
                const ang = radarAxisAngle(a, axisCount)
                const x = cx + Math.cos(ang) * radius * norm
                const y = cy + Math.sin(ang) * radius * norm
                pts.push({ x, y })
                if (a === 0) vec.moveTo(x, y)
                else vec.lineTo(x, y)
              }
              vec.closePath()
              vec.fill(withAlpha(color, isSeriesHov ? Math.min(0.42, ser.fillOpacity + 0.14) : ser.fillOpacity))
              vec.stroke(color, { width: isSeriesHov ? 2.4 : 1.75, join: "round" })

              for (let a = 0; a < pts.length; a++) {
                const p = pts[a]!
                const isVertexHov = isSeriesHov && hov?.axisIndex === a
                vec.beginPath()
                vec.circle(p.x, p.y, isVertexHov ? 4.8 : 3)
                vec.fill(color)
                if (isVertexHov) {
                  vec.stroke("surface", { width: 1.5 })
                }
              }
            }
          })

          // Axis labels around outer perimeter
          const labelFont = "500 10.5px -apple-system, BlinkMacSystemFont, sans-serif"
          for (let a = 0; a < axisCount; a++) {
            const ang = radarAxisAngle(a, axisCount)
            const cos = Math.cos(ang)
            const sin = Math.sin(ang)
            const lx = cx + cos * (radius + 14)
            const ly = cy + sin * (radius + 14) - 6
            const align = cos > 0.25 ? "start" : cos < -0.25 ? "end" : "center"
            canvas.fillText(axes[a]!.label, lx, ly, {
              font: labelFont,
              color: "mutedText",
              align,
              lineHeight: 12,
            })
          }
        }}
      />

      <Show when={hoveredHit() !== undefined}>
        <Text
          text={(() => {
            const h = hoveredHit()
            if (!h) return ""
            return `${h.seriesLabel} · ${h.axisLabel}: ${Number.isInteger(h.value) ? h.value : h.value.toFixed(1)}`
          })()}
          class="text-[11px] font-mono text-muted-text"
        />
      </Show>

      <Show when={props.showLegend !== false && allSeries().length > 0}>
        <Row gap={6} wrap justify="center">
          {allSeries().map(ser => {
            const hidden = () => hiddenIds().has(ser.id)
            return (
              <Row
                gap={6}
                align="center"
                padding={{ left: 8, right: 8, top: 3, bottom: 3 }}
                cursor="pointer"
                opacity={hidden() ? 0.45 : 1}
                class="rounded-full bg-panel border border-border"
                accessibility={{ role: "button", label: `Toggle ${ser.label}` }}
                interact={interact(t => [t.on("click", () => toggleSeries(ser.id))])}
              >
                <Rect width={8} height={8} style={{ fill: ser.color, radius: 4 }} />
                <Text text={ser.label} class="text-[11px] font-medium text-text" />
              </Row>
            )
          })}
        </Row>
      </Show>
    </Col>
  )
}
