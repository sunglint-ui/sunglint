/** @jsxImportSource @sunglint/ui */
/**
 * Standalone GPU-rendered `<Flowchart>` component + `FlowchartCanvas` + `drawMermaidFlowchart`
 * powered by Sugiyama layered layout and `DiagramViewport`.
 */
import {
  Rect, ThemeContext, createMemo, rawColor, useContext,
  type Child, type ClassList, type ClassValue, type Color, type ContainerProps,
  type DrawCanvas, type PaintColor, type StyleVars, type VectorCanvas,
} from "@sunglint/ui"
import { defaultFontFamily, type DesignTheme } from "@sunglint/tailwind"
import {
  layoutMermaidFlowchart,
  type LayoutEdge,
  type LayoutNode,
  type LayoutPoint,
  type LayoutSubgraph,
  type MermaidFlowchartLayout,
} from "./flowchart-layout"
import type {
  FlowchartDirection,
  MermaidArrowHead,
  MermaidEdge,
  MermaidEdgeStyle,
  MermaidFlowchart,
  MermaidNode,
  MermaidNodeShape,
  MermaidStyleSpec,
  MermaidSubgraph,
} from "./mermaid-parser"
import { DiagramViewport, createScaledDrawCanvas } from "./viewport"

const CSS_NAMED_COLORS: Readonly<Record<string, Color>> = {
  transparent: "#00000000",
  none: "#00000000",
  black: "#000000",
  white: "#ffffff",
  red: "#ef4444",
  green: "#22c55e",
  blue: "#3b82f6",
  yellow: "#eab308",
  orange: "#f97316",
  purple: "#a855f7",
  pink: "#ec4899",
  cyan: "#06b6d4",
  teal: "#14b8a6",
  indigo: "#6366f1",
  violet: "#8b5cf6",
  amber: "#f59e0b",
  emerald: "#10b981",
  sky: "#0ea5e9",
  rose: "#f43f5e",
  gray: "#6b7280",
  grey: "#6b7280",
  lightgray: "#d1d5db",
  lightgrey: "#d1d5db",
  darkgray: "#374151",
  darkgrey: "#374151",
  lightblue: "#bfdbfe",
  lightgreen: "#bbf7d0",
  lightyellow: "#fef08a",
  lightcoral: "#fca5a5",
  salmon: "#fa8072",
  gold: "#fbbf24",
  navy: "#1e3a8a",
  maroon: "#7f1d1d",
  olive: "#65a30d",
  silver: "#cbd5e1",
}

const HEX_COLOR_RE = /^#(?:[\da-f]{3}|[\da-f]{4}|[\da-f]{6}|[\da-f]{8})$/i

function resolveDiagramColor(css: string | undefined, fallback: PaintColor): PaintColor {
  if (!css) return fallback
  const trimmed = css.trim().toLowerCase()
  if (HEX_COLOR_RE.test(trimmed)) return rawColor(trimmed as Color)
  const named = CSS_NAMED_COLORS[trimmed]
  if (named) return rawColor(named)
  return fallback
}

function traceNodeShape(v: VectorCanvas, node: LayoutNode): void {
  const { x, y, width: w, height: h, cx, cy, shape } = node
  v.beginPath()
  switch (shape) {
    case "rect":
      v.roundedRect(x, y, w, h, 3)
      break
    case "rounded":
      v.roundedRect(x, y, w, h, 10)
      break
    case "stadium":
      v.roundedRect(x, y, w, h, h * 0.5)
      break
    case "subroutine":
      v.roundedRect(x, y, w, h, 3)
      break
    case "circle":
    case "double-circle":
    case "state-start":
    case "state-end":
      v.circle(cx, cy, Math.min(w, h) * 0.5)
      break
    case "state-fork":
      v.roundedRect(x, y, w, h, 3)
      break
    case "diamond":
      v.moveTo(cx, y)
      v.lineTo(x + w, cy)
      v.lineTo(cx, y + h)
      v.lineTo(x, cy)
      v.closePath()
      break
    case "hexagon": {
      const notch = Math.min(w * 0.17, h * 0.38)
      v.moveTo(x + notch, y)
      v.lineTo(x + w - notch, y)
      v.lineTo(x + w, cy)
      v.lineTo(x + w - notch, y + h)
      v.lineTo(x + notch, y + h)
      v.lineTo(x, cy)
      v.closePath()
      break
    }
    case "parallelogram": {
      const skew = Math.min(16, w * 0.18)
      v.moveTo(x + skew, y)
      v.lineTo(x + w, y)
      v.lineTo(x + w - skew, y + h)
      v.lineTo(x, y + h)
      v.closePath()
      break
    }
    case "parallelogram-alt": {
      const skew = Math.min(16, w * 0.18)
      v.moveTo(x, y)
      v.lineTo(x + w - skew, y)
      v.lineTo(x + w, y + h)
      v.lineTo(x + skew, y + h)
      v.closePath()
      break
    }
    case "trapezoid": {
      const inset = Math.min(16, w * 0.16)
      v.moveTo(x + inset, y)
      v.lineTo(x + w - inset, y)
      v.lineTo(x + w, y + h)
      v.lineTo(x, y + h)
      v.closePath()
      break
    }
    case "trapezoid-alt": {
      const inset = Math.min(16, w * 0.16)
      v.moveTo(x, y)
      v.lineTo(x + w, y)
      v.lineTo(x + w - inset, y + h)
      v.lineTo(x + inset, y + h)
      v.closePath()
      break
    }
    case "asymmetric": {
      const notch = Math.min(12, h * 0.35)
      v.moveTo(x, y)
      v.lineTo(x + w, y)
      v.lineTo(x + w, y + h)
      v.lineTo(x, y + h)
      v.lineTo(x + notch, cy)
      v.closePath()
      break
    }
    case "cylinder": {
      const ry = Math.min(9, h * 0.18)
      const topY = y + ry
      const botY = y + h - ry
      const kx = (w * 0.5) * 0.5523
      v.moveTo(x, topY)
      v.bezierTo(x, topY - ry, cx - kx, y, cx, y)
      v.bezierTo(cx + kx, y, x + w, topY - ry, x + w, topY)
      v.lineTo(x + w, botY)
      v.bezierTo(x + w, botY + ry, cx + kx, y + h, cx, y + h)
      v.bezierTo(cx - kx, y + h, x, botY + ry, x, botY)
      v.closePath()
      break
    }
  }
}

function drawNodeDecorations(v: VectorCanvas, node: LayoutNode, stroke: PaintColor, strokeWidth: number): void {
  const { x, y, width: w, height: h, cx, cy, shape } = node
  if (shape === "subroutine") {
    const inset = 8
    v.beginPath()
    v.moveTo(x + inset, y)
    v.lineTo(x + inset, y + h)
    v.moveTo(x + w - inset, y)
    v.lineTo(x + w - inset, y + h)
    v.stroke(stroke, { width: strokeWidth })
  } else if (shape === "double-circle") {
    const innerR = Math.max(4, Math.min(w, h) * 0.5 - 4.5)
    v.beginPath()
    v.circle(cx, cy, innerR)
    v.stroke(stroke, { width: strokeWidth })
  } else if (shape === "state-end") {
    const innerR = Math.max(3, Math.min(w, h) * 0.5 - 4.5)
    v.beginPath()
    v.circle(cx, cy, innerR)
    v.fill("text")
  } else if (shape === "cylinder") {
    const ry = Math.min(9, h * 0.18)
    const topY = y + ry
    const kx = (w * 0.5) * 0.5523
    v.beginPath()
    v.moveTo(x, topY)
    v.bezierTo(x, topY + ry, cx - kx, topY + ry, cx, topY + ry)
    v.bezierTo(cx + kx, topY + ry, x + w, topY + ry, x + w, topY)
    v.stroke(stroke, { width: strokeWidth })
  }
}

function traceSmoothPolyline(v: VectorCanvas, points: readonly LayoutPoint[]): void {
  if (points.length < 2) return
  v.beginPath()
  v.moveTo(points[0].x, points[0].y)
  if (points.length === 2) {
    v.lineTo(points[1].x, points[1].y)
    return
  }
  if (points.length === 3) {
    v.quadTo(points[1].x, points[1].y, points[2].x, points[2].y)
    return
  }
  for (let i = 1; i < points.length - 1; i++) {
    const cur = points[i]
    const next = points[i + 1]
    const mx = (cur.x + next.x) * 0.5
    const my = (cur.y + next.y) * 0.5
    v.quadTo(cur.x, cur.y, mx, my)
  }
  const last = points[points.length - 1]
  v.lineTo(last.x, last.y)
}

function drawArrowHead(
  v: VectorCanvas,
  tip: LayoutPoint,
  from: LayoutPoint,
  head: MermaidArrowHead,
  color: PaintColor,
  strokeWidth: number,
): void {
  if (head === "none") return
  const dx = tip.x - from.x
  const dy = tip.y - from.y
  const len = Math.hypot(dx, dy)
  if (!(len > 1e-4)) return
  const ux = dx / len
  const uy = dy / len
  const px = -uy
  const py = ux

  if (head === "arrow") {
    const arrowLen = 8.5 + strokeWidth * 0.8
    const arrowHalfW = 4.2 + strokeWidth * 0.45
    const baseX = tip.x - ux * arrowLen
    const baseY = tip.y - uy * arrowLen
    v.beginPath()
    v.moveTo(tip.x, tip.y)
    v.lineTo(baseX + px * arrowHalfW, baseY + py * arrowHalfW)
    v.lineTo(baseX + ux * 1.8, baseY + uy * 1.8)
    v.lineTo(baseX - px * arrowHalfW, baseY - py * arrowHalfW)
    v.closePath()
    v.fill(color)
  } else if (head === "circle") {
    const r = 4
    v.beginPath()
    v.circle(tip.x - ux * r, tip.y - uy * r, r)
    v.fill(color)
  } else if (head === "cross") {
    const r = 4.5
    const cx = tip.x - ux * (r + 1)
    const cy = tip.y - uy * (r + 1)
    v.beginPath()
    v.moveTo(cx - r * 0.7, cy - r * 0.7)
    v.lineTo(cx + r * 0.7, cy + r * 0.7)
    v.moveTo(cx + r * 0.7, cy - r * 0.7)
    v.lineTo(cx - r * 0.7, cy + r * 0.7)
    v.stroke(color, { width: Math.max(1.5, strokeWidth), cap: "round" })
  }
}

/** Paint a laid-out flowchart onto a Sunglint GPU `DrawCanvas`. */
export function drawMermaidFlowchart(
  canvas: DrawCanvas,
  layout: MermaidFlowchartLayout,
  fontSize: number,
  fontFamily: string,
): void {
  const nodeFont = `500 ${fontSize}px ${fontFamily}`
  const nodeLineH = Math.ceil(fontSize * 1.35)
  const edgeFontSize = Math.max(10, Math.round(fontSize * 0.85))
  const edgeFont = `400 ${edgeFontSize}px ${fontFamily}`
  const edgeLineH = Math.ceil(edgeFontSize * 1.3)
  const sgFontSize = Math.max(11, fontSize - 1)
  const sgFont = `600 ${sgFontSize}px ${fontFamily}`

  const defaultEdgeColor: PaintColor = "mutedText"
  const defaultNodeFill: PaintColor = "s1"
  const defaultNodeStroke: PaintColor = "controlBorder"
  const defaultSubgraphFill: PaintColor = "accent/6"
  const defaultSubgraphStroke: PaintColor = "border"

  // Pass 1: Subgraph containers.
  if (layout.subgraphs.length > 0) {
    canvas.drawVector(0, 0, layout.width, layout.height, v => {
      for (let i = 0; i < layout.subgraphs.length; i++) {
        const sg: LayoutSubgraph = layout.subgraphs[i]
        const fill = resolveDiagramColor(sg.style?.fill, defaultSubgraphFill)
        const stroke = resolveDiagramColor(sg.style?.stroke, defaultSubgraphStroke)
        v.beginPath()
        v.roundedRect(sg.x, sg.y, sg.width, sg.height, 8)
        v.fill(fill)
        v.stroke(stroke, {
          width: sg.style?.strokeWidth ?? 1.25,
          dash: sg.style?.strokeDasharray ?? [5, 4],
        })
      }
    })
    for (let i = 0; i < layout.subgraphs.length; i++) {
      const sg = layout.subgraphs[i]
      if (!sg.title) continue
      const titleColor = resolveDiagramColor(sg.style?.color, "mutedText")
      canvas.fillText(sg.title, sg.x + 12, sg.y + 8, {
        font: sgFont,
        color: titleColor,
        align: "start",
        lineHeight: Math.ceil(sgFontSize * 1.3),
      })
    }
  }

  // Pass 2: Edges & arrowheads.
  if (layout.edges.length > 0) {
    canvas.drawVector(0, 0, layout.width, layout.height, v => {
      for (let i = 0; i < layout.edges.length; i++) {
        const edge: LayoutEdge = layout.edges[i]
        if (edge.style === "invisible" || edge.points.length < 2) continue
        const strokeWidth = edge.style === "thick" ? 2.6 : 1.5
        const dash = edge.style === "dotted" ? [5, 4] : undefined
        traceSmoothPolyline(v, edge.points)
        v.stroke(defaultEdgeColor, { width: strokeWidth, cap: "round", join: "round", dash })

        if (edge.endHead !== "none") {
          const tip = edge.points[edge.points.length - 1]
          const prev = edge.points[edge.points.length - 2]
          drawArrowHead(v, tip, prev, edge.endHead, defaultEdgeColor, strokeWidth)
        }
        if (edge.startHead !== "none") {
          const tip = edge.points[0]
          const next = edge.points[1]
          drawArrowHead(v, tip, next, edge.startHead, defaultEdgeColor, strokeWidth)
        }
      }
    })

    for (let i = 0; i < layout.edges.length; i++) {
      const lb = layout.edges[i].labelBox
      if (!lb) continue
      canvas.fillRect(lb.x, lb.y, lb.width, lb.height, "surface", 4)
      canvas.drawVector(0, 0, layout.width, layout.height, v => {
        v.beginPath()
        v.roundedRect(lb.x, lb.y, lb.width, lb.height, 4)
        v.stroke("border", { width: 1 })
      })
      const startY = lb.y + (lb.height - lb.lines.length * edgeLineH) * 0.5
      for (let l = 0; l < lb.lines.length; l++) {
        canvas.fillText(lb.lines[l], lb.x + lb.width * 0.5, startY + l * edgeLineH, {
          font: edgeFont,
          color: "mutedText",
          align: "center",
          lineHeight: edgeLineH,
        })
      }
    }
  }

  // Pass 3: Nodes (vector fills + strokes).
  canvas.drawVector(0, 0, layout.width, layout.height, v => {
    for (let i = 0; i < layout.nodes.length; i++) {
      const node = layout.nodes[i]
      const isSolidMarker = node.shape === "state-start" || node.shape === "state-fork"
      const fill = resolveDiagramColor(node.style?.fill, isSolidMarker ? "text" : defaultNodeFill)
      const stroke = resolveDiagramColor(node.style?.stroke, isSolidMarker || node.shape === "state-end" ? "text" : defaultNodeStroke)
      const strokeWidth = node.style?.strokeWidth ?? 1.5
      traceNodeShape(v, node)
      v.fill(fill)
      v.stroke(stroke, {
        width: strokeWidth,
        join: "round",
        dash: node.style?.strokeDasharray,
      })
      drawNodeDecorations(v, node, stroke, strokeWidth)
    }
  })

  // Pass 4: Node labels.
  for (let i = 0; i < layout.nodes.length; i++) {
    const node = layout.nodes[i]
    const textColor = resolveDiagramColor(node.style?.color, "text")
    const totalTextH = node.lines.length * nodeLineH
    const cylinderShift = node.shape === "cylinder" ? 4 : 0
    const startY = node.cy - totalTextH * 0.5 + cylinderShift
    for (let l = 0; l < node.lines.length; l++) {
      canvas.fillText(node.lines[l], node.cx, startY + l * nodeLineH, {
        font: nodeFont,
        color: textColor,
        align: "center",
        lineHeight: nodeLineH,
      })
    }
  }
}

export function FlowchartCanvas(props: {
  readonly diagram: MermaidFlowchart
  readonly fontSize: number
  readonly fontFamily: string
  readonly zoom: number
  readonly ariaLabel?: string
}): Child {
  let cachedDiagram: MermaidFlowchart | undefined
  let cachedFontSize = -1
  let cachedFontFamily = ""
  let cachedRevision = -1
  let cachedLayout: MermaidFlowchartLayout | undefined

  const resolveLayout = (context: Pick<DrawCanvas, "text" | "textRevision">): MermaidFlowchartLayout => {
    const d = props.diagram
    const fs = props.fontSize
    const ff = props.fontFamily
    if (
      cachedLayout &&
      cachedDiagram === d &&
      cachedFontSize === fs &&
      cachedFontFamily === ff &&
      cachedRevision === context.textRevision
    ) {
      return cachedLayout
    }
    cachedDiagram = d
    cachedFontSize = fs
    cachedFontFamily = ff
    cachedRevision = context.textRevision
    cachedLayout = layoutMermaidFlowchart(d, (f, t) => context.text.measureText(f, t), {
      fontSize: fs,
      fontFamily: ff,
    })
    return cachedLayout
  }

  return (
    <Rect
      measureWidth={ctx => Math.ceil(resolveLayout(ctx).width * props.zoom)}
      measureHeight={(_w, ctx) => Math.ceil(resolveLayout(ctx).height * props.zoom)}
      draw={canvas => {
        const layout = resolveLayout(canvas)
        const target = createScaledDrawCanvas(canvas, props.zoom)
        drawMermaidFlowchart(target, layout, props.fontSize, props.fontFamily)
      }}
      accessibility={{
        role: "img",
        label: props.ariaLabel ?? `Mermaid flowchart (${props.diagram.nodes.length} nodes, ${props.diagram.edges.length} edges)`,
      }}
    />
  )
}

export interface FlowchartNodeInput {
  readonly id: string
  readonly label?: string
  readonly shape?: MermaidNodeShape
  readonly subgraphId?: string
  readonly style?: MermaidStyleSpec
}

export interface FlowchartEdgeInput {
  readonly from: string
  readonly to: string
  readonly label?: string
  readonly style?: MermaidEdgeStyle
  readonly startHead?: MermaidArrowHead
  readonly endHead?: MermaidArrowHead
}

export interface FlowchartProps extends Pick<ContainerProps, "id" | "width" | "height" | "grow" | "style"> {
  readonly nodes: readonly FlowchartNodeInput[]
  readonly edges: readonly FlowchartEdgeInput[]
  readonly subgraphs?: readonly MermaidSubgraph[]
  readonly direction?: FlowchartDirection
  readonly title?: string
  readonly fontFamily?: string
  readonly fontSize?: number
  readonly showHeader?: boolean
  readonly zoomable?: boolean
  readonly class?: ClassValue
  readonly classList?: ClassList
  readonly vars?: StyleVars
}

/**
 * Standalone structured GPU `<Flowchart>` component driven directly by TypeScript
 * `nodes` / `edges` / `subgraphs` data without requiring Mermaid DSL text.
 */
export function Flowchart(props: FlowchartProps): Child {
  const theme = useContext(ThemeContext)
  const typography = () => (theme.get() as DesignTheme).typography
  const fontFamily = () => props.fontFamily ?? typography()?.family ?? defaultFontFamily
  const fontSize = () => Math.max(11, Math.round((props.fontSize ?? 13) * (typography()?.scale ?? 1)))
  const direction = (): FlowchartDirection => props.direction ?? "LR"

  const diagram = createMemo<MermaidFlowchart>(() => ({
    kind: "flowchart",
    direction: direction(),
    nodes: props.nodes.map(n => ({
      id: n.id,
      label: n.label ?? n.id,
      shape: n.shape ?? "rounded",
      subgraphId: n.subgraphId,
      classes: [],
      style: n.style,
    })),
    edges: props.edges.map((e, i) => ({
      id: `e${i}`,
      from: e.from,
      to: e.to,
      style: e.style ?? "solid",
      startHead: e.startHead ?? "none",
      endHead: e.endHead ?? "arrow",
      label: e.label,
    })),
    subgraphs: props.subgraphs ?? [],
    classDefs: {},
  }))

  return (
    <DiagramViewport
      id={props.id}
      width={props.width}
      height={props.height}
      grow={props.grow}
      style={props.style}
      class={props.class}
      vars={props.vars}
      badge={props.title ? `${props.title} (${direction()})` : `flowchart (${direction()})`}
      ariaSubject="flowchart"
      showHeader={props.showHeader}
      zoomable={props.zoomable}
    >
      {zoom => (
        <FlowchartCanvas
          diagram={diagram()}
          fontSize={fontSize()}
          fontFamily={fontFamily()}
          zoom={zoom}
          ariaLabel={`Flowchart (${props.nodes.length} nodes, ${props.edges.length} edges)`}
        />
      )}
    </DiagramViewport>
  )
}
