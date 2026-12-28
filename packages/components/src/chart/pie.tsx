/** @jsxImportSource @sunglint/ui */
/**
 * Standalone interactive GPU-rendered `<PieChart>` component in `@sunglint/components` `chart/`.
 * Supports donut/solid pie geometry, polar hover hit-testing with outward wedge explode,
 * click callbacks, and interactive legend slice toggling.
 */
import {
  Col, Index, Rect, Row, Show, Text, ThemeContext, createMemo, createSignal, interact, rawColor, useContext, withAlpha,
  type Child, type ClassList, type ClassValue, type Color, type ContainerProps,
  type PaintColor, type StyleVars,
} from "@sunglint/ui"
import { defaultFontFamily, type DesignTheme } from "@sunglint/tailwind"

export interface PieChartSlice {
  readonly label: string
  readonly value: number
  readonly color?: PaintColor
}

export interface PieChartSliceHit {
  /** Original index in `props.slices`. */
  readonly index: number
  readonly label: string
  readonly value: number
  readonly percent: number
}

export interface PieChartProps extends Pick<ContainerProps, "id" | "width" | "height" | "grow" | "style"> {
  readonly slices: readonly PieChartSlice[]
  readonly title?: string
  /** Optional inner cutout ratio in `[0, 0.75]` (`0` = solid pie, `0.42` = donut). Defaults to `0.42`. */
  readonly innerRadiusRatio?: number
  /** Diameter of the pie circle in CSS px. Defaults to `176`. */
  readonly size?: number
  /** Show raw numeric values alongside percentages in the legend. Defaults to `false`. */
  readonly showValues?: boolean
  /** Invoked when a slice is clicked (either on the pie canvas or via keyboard/pointer). */
  readonly onSliceClick?: (hit: PieChartSliceHit) => void
  /** Invoked when hovered slice changes (`undefined` on pointer leave). */
  readonly onSliceHover?: (hit: PieChartSliceHit | undefined) => void
  readonly class?: ClassValue
  readonly classList?: ClassList
  readonly vars?: StyleVars
}

export const CHART_SERIES_PALETTE: readonly Color[] = [
  "#3b82f6",
  "#10b981",
  "#f59e0b",
  "#8b5cf6",
  "#ec4899",
  "#06b6d4",
  "#f97316",
  "#6366f1",
  "#14b8a6",
  "#ef4444",
]

export interface ComputedPieSlice {
  readonly sourceIndex: number
  readonly label: string
  readonly value: number
  readonly percent: number
  readonly startAngle: number
  readonly endAngle: number
  readonly midAngle: number
  readonly color: PaintColor
}

function formatNumber(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(1).replace(/\.0$/, "")
}

/**
 * Polar hit-test `(dx, dy)` relative to pie center against laid-out slices (`startAngle` starts at `-π/2`).
 * Returns the matched slice's `sourceIndex`, or `-1` when outside the ring.
 */
export function hitTestPieSlice(
  dx: number,
  dy: number,
  innerR: number,
  outerR: number,
  slices: readonly Pick<ComputedPieSlice, "sourceIndex" | "startAngle" | "endAngle">[],
): number {
  if (slices.length === 0) return -1
  const dist = Math.hypot(dx, dy)
  if (dist < innerR || dist > outerR) return -1
  let angle = Math.atan2(dy, dx)
  // Normalize into [-π/2, 3π/2) to match slice angle range starting at top (-π/2).
  while (angle < -Math.PI * 0.5) angle += Math.PI * 2
  while (angle >= Math.PI * 1.5) angle -= Math.PI * 2
  for (let i = 0; i < slices.length; i++) {
    const sl = slices[i]!
    if (angle >= sl.startAngle && angle <= sl.endAngle) return sl.sourceIndex
  }
  return slices[slices.length - 1]!.sourceIndex
}

export function PieChart(props: PieChartProps): Child {
  const theme = useContext(ThemeContext)
  const typography = () => (theme.get() as DesignTheme).typography
  const fontFamily = () => typography()?.family ?? defaultFontFamily
  const diameter = () => Math.max(88, Math.round(props.size ?? 176))
  const innerRatio = () => Math.max(0, Math.min(0.75, props.innerRadiusRatio ?? 0.42))

  const [hoveredSourceIdx, setHoveredSourceIdx] = createSignal<number>(-1)
  const [hiddenSet, setHiddenSet] = createSignal<ReadonlySet<number>>(new Set())

  const allEntries = createMemo(() =>
    props.slices.map((s, index) => ({
      sourceIndex: index,
      label: s.label,
      value: Number.isFinite(s.value) && s.value > 0 ? s.value : 0,
      color: s.color ?? rawColor(CHART_SERIES_PALETTE[index % CHART_SERIES_PALETTE.length]),
    })).filter(e => e.value > 0),
  )

  const computed = createMemo(() => {
    const hidden = hiddenSet()
    const visible = allEntries().filter(e => !hidden.has(e.sourceIndex))
    let total = 0
    for (let i = 0; i < visible.length; i++) total += visible[i]!.value
    if (!(total > 0)) return { total: 0, slices: [] as ComputedPieSlice[] }

    const out: ComputedPieSlice[] = []
    let cursor = -Math.PI * 0.5
    for (let i = 0; i < visible.length; i++) {
      const s = visible[i]!
      const frac = s.value / total
      const sweep = frac * Math.PI * 2
      out.push({
        sourceIndex: s.sourceIndex,
        label: s.label,
        value: s.value,
        percent: frac * 100,
        startAngle: cursor,
        endAngle: cursor + sweep,
        midAngle: cursor + sweep * 0.5,
        color: s.color,
      })
      cursor += sweep
    }
    return { total, slices: out }
  })

  const hoveredSlice = createMemo(() => {
    const idx = hoveredSourceIdx()
    if (idx < 0) return undefined
    return computed().slices.find(s => s.sourceIndex === idx)
  })

  const updateHover = (nextIdx: number) => {
    if (hoveredSourceIdx() === nextIdx) return
    setHoveredSourceIdx(nextIdx)
    const sl = nextIdx >= 0 ? computed().slices.find(s => s.sourceIndex === nextIdx) : undefined
    props.onSliceHover?.(
      sl
        ? { index: sl.sourceIndex, label: sl.label, value: sl.value, percent: sl.percent }
        : undefined,
    )
  }

  const toggleSlice = (sourceIndex: number) => {
    setHiddenSet(prev => {
      const next = new Set(prev)
      if (next.has(sourceIndex)) next.delete(sourceIndex)
      else next.add(sourceIndex)
      return next
    })
    if (hoveredSourceIdx() === sourceIndex) updateHover(-1)
  }

  const hitAtPoint = (px: number, py: number): number => {
    const d = diameter()
    const cx = d * 0.5
    const cy = d * 0.5
    const outerR = Math.max(8, d * 0.5 - 8)
    const innerR = outerR * innerRatio()
    return hitTestPieSlice(px - cx, py - cy, innerR, outerR + 6, computed().slices)
  }

  const pieInteract = interact(target => [
    target.on("pointerenter", event => {
      updateHover(hitAtPoint(event.position.x, event.position.y))
    }),
    target.on("pointermove", event => {
      updateHover(hitAtPoint(event.position.x, event.position.y))
    }),
    target.on("pointerleave", () => {
      updateHover(-1)
    }),
    target.on("click", event => {
      const hit = hitAtPoint(event.position.x, event.position.y)
      if (hit < 0) return
      const sl = computed().slices.find(s => s.sourceIndex === hit)
      if (sl) {
        props.onSliceClick?.({
          index: sl.sourceIndex,
          label: sl.label,
          value: sl.value,
          percent: sl.percent,
        })
      }
    }),
  ])

  return (
    <Col
      id={props.id}
      width={props.width}
      height={props.height}
      grow={props.grow}
      style={props.style}
      class={props.class}
      vars={props.vars}
      gap={10}
      padding={12}
      align="center"
    >
      <Show when={Boolean(props.title)}>
        <Text
          text={props.title ?? ""}
          class="text-sm font-semibold text-text"
        />
      </Show>
      <Row wrap gap={20} align="center" justify="center">
        <Rect
          width={diameter()}
          height={diameter()}
          cursor={hoveredSourceIdx() >= 0 ? "pointer" : "default"}
          interact={pieInteract}
          draw={(canvas, { width, height }) => {
            const { total, slices } = computed()
            const activeHover = hoveredSourceIdx()
            const cx = width * 0.5
            const cy = height * 0.5
            const r = Math.max(8, Math.min(width, height) * 0.5 - 8)
            const ir = r * innerRatio()

            canvas.drawVector(0, 0, width, height, v => {
              if (slices.length === 0) {
                v.beginPath()
                v.circle(cx, cy, r)
                v.stroke("border", { width: 1.5, dash: [4, 4] })
                return
              }
              if (slices.length === 1) {
                const sl = slices[0]!
                const fill = activeHover >= 0 && activeHover !== sl.sourceIndex
                  ? withAlpha(canvas.resolveColor(sl.color), 0.45)
                  : sl.color
                v.beginPath()
                v.circle(cx, cy, r)
                v.fill(fill)
              } else {
                for (let i = 0; i < slices.length; i++) {
                  const sl = slices[i]!
                  const isHovered = sl.sourceIndex === activeHover
                  const explode = isHovered ? 6 : 0
                  const ox = cx + Math.cos(sl.midAngle) * explode
                  const oy = cy + Math.sin(sl.midAngle) * explode
                  const fill = activeHover >= 0 && !isHovered
                    ? withAlpha(canvas.resolveColor(sl.color), 0.55)
                    : sl.color
                  v.beginPath()
                  v.moveTo(ox, oy)
                  v.arc(ox, oy, r, sl.startAngle, sl.endAngle)
                  v.closePath()
                  v.fill(fill)
                  v.stroke("surface", { width: 1.5 })
                }
              }
              if (ir > 1) {
                v.beginPath()
                v.circle(cx, cy, ir)
                v.fill("surface")
              }
            })

            if (ir > 24 && total > 0) {
              const hovered = hoveredSlice()
              if (hovered) {
                canvas.fillText(`${hovered.percent.toFixed(1)}%`, cx, cy - 13, {
                  font: `600 13px ${fontFamily()}`,
                  color: "text",
                  align: "center",
                  lineHeight: 16,
                })
                canvas.fillText(hovered.label, cx, cy + 3, {
                  font: `400 10.5px ${fontFamily()}`,
                  color: "mutedText",
                  align: "center",
                  lineHeight: 14,
                  maxWidth: ir * 1.7,
                  overflow: "ellipsis",
                })
              } else {
                const totalText = formatNumber(total)
                canvas.fillText(totalText, cx, cy - 10, {
                  font: `600 14px ${fontFamily()}`,
                  color: "text",
                  align: "center",
                  lineHeight: 20,
                })
              }
            }
          }}
          accessibility={{
            role: "img",
            label: props.title
              ? `Pie chart: ${props.title} (${computed().slices.length} slices)`
              : `Pie chart (${computed().slices.length} slices)`,
          }}
        />
        <Show when={allEntries().length > 0}>
          <Col gap={4} align="start">
            <Index each={allEntries()}>
              {entry => {
                const isHidden = () => hiddenSet().has(entry().sourceIndex)
                const activeSlice = () => computed().slices.find(s => s.sourceIndex === entry().sourceIndex)
                const isHovered = () => hoveredSourceIdx() === entry().sourceIndex
                return (
                  <Row
                    gap={8}
                    align="center"
                    padding={{ left: 6, right: 6, top: 2, bottom: 2 }}
                    cursor="pointer"
                    opacity={isHidden() ? 0.45 : 1}
                    style={{
                      fill: isHovered() ? "stateHover" : "transparent",
                      radius: 4,
                    }}
                    accessibility={{
                      role: "button",
                      label: `Toggle ${entry().label}`,
                      checked: !isHidden(),
                      onPress: () => toggleSlice(entry().sourceIndex),
                    }}
                    onClick={() => toggleSlice(entry().sourceIndex)}
                  >
                    <Rect
                      width={10}
                      height={10}
                      accessibility={false}
                      style={{ fill: entry().color, radius: 3 }}
                    />
                    <Text
                      text={entry().label}
                      strikethrough={isHidden()}
                      class="text-xs font-medium text-text"
                    />
                    <Text
                      text={
                        isHidden()
                          ? "hidden"
                          : props.showValues
                            ? `${formatNumber(entry().value)} (${(activeSlice()?.percent ?? 0).toFixed(1)}%)`
                            : `${(activeSlice()?.percent ?? 0).toFixed(1)}%`
                      }
                      class="text-xs font-mono text-muted-text"
                    />
                  </Row>
                )
              }}
            </Index>
          </Col>
        </Show>
      </Row>
    </Col>
  )
}
