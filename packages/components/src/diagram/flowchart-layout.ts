import type {
  FlowchartDirection,
  MermaidArrowHead,
  MermaidEdgeStyle,
  MermaidFlowchart,
  MermaidNode,
  MermaidNodeShape,
  MermaidStyleSpec,
  MermaidSubgraph,
} from "./mermaid-parser"

export interface LayoutPoint {
  readonly x: number
  readonly y: number
}

export interface LayoutNode {
  readonly id: string
  readonly label: string
  readonly lines: readonly string[]
  readonly shape: MermaidNodeShape
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly cx: number
  readonly cy: number
  readonly style?: MermaidStyleSpec
}

export interface LayoutSubgraph {
  readonly id: string
  readonly title: string
  readonly depth: number
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly style?: MermaidStyleSpec
}

export interface LayoutLabelBox {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly lines: readonly string[]
}

export interface LayoutEdge {
  readonly id: string
  readonly from: string
  readonly to: string
  readonly style: MermaidEdgeStyle
  readonly startHead: MermaidArrowHead
  readonly endHead: MermaidArrowHead
  readonly label?: string
  readonly points: readonly LayoutPoint[]
  readonly labelBox?: LayoutLabelBox
}

export interface MermaidFlowchartLayout {
  readonly direction: FlowchartDirection
  readonly width: number
  readonly height: number
  readonly nodes: readonly LayoutNode[]
  readonly subgraphs: readonly LayoutSubgraph[]
  readonly edges: readonly LayoutEdge[]
}

export interface MermaidLayoutOptions {
  readonly fontSize?: number
  readonly fontFamily?: string
  readonly rankGap?: number
  readonly nodeGap?: number
  readonly padding?: number
}

export type TextWidthMeasurer = (font: string, text: string) => number

interface SizedNode {
  readonly node: MermaidNode
  readonly index: number
  readonly lines: readonly string[]
  readonly width: number
  readonly height: number
  /** Size along the rank (flow) axis. */
  readonly mainSize: number
  /** Size perpendicular to the rank axis. */
  readonly crossSize: number
}

interface InternalEdge {
  readonly edgeIndex: number
  readonly origFrom: number
  readonly origTo: number
  /** Directed edge in the acyclic layering graph (may be reversed for back-edges). */
  from: number
  to: number
  reversed: boolean
  readonly selfLoop: boolean
  readonly parallelIndex: number
  readonly parallelCount: number
}

interface RankVertex {
  readonly id: number
  readonly nodeIndex: number // >= 0 for real node, -1 for dummy routing waypoint
  readonly edgeIndex: number // for dummy vertices
  rank: number
  order: number
  mainSize: number
  crossSize: number
  crossCenter: number
  mainCenter: number
}

function measureNodeDimensions(
  node: MermaidNode,
  font: string,
  fontSize: number,
  measureText: TextWidthMeasurer,
): { lines: readonly string[]; width: number; height: number } {
  const lines = node.label.length > 0 ? node.label.split("\n") : [node.id]
  const lineHeight = Math.ceil(fontSize * 1.35)
  let maxTextW = 0
  for (let i = 0; i < lines.length; i++) {
    const w = measureText(font, lines[i])
    if (Number.isFinite(w) && w > maxTextW) maxTextW = w
  }
  const textW = Math.max(fontSize * 1.4, maxTextW)
  const textH = Math.max(lineHeight, lines.length * lineHeight)

  const padX = Math.max(16, Math.round(fontSize * 1.25))
  const padY = Math.max(10, Math.round(fontSize * 0.72))

  let width = textW + padX * 2
  let height = textH + padY * 2

  switch (node.shape) {
    case "diamond": {
      // Inscribed rectangle in rhombus requires w = textW + h_inner, h = textH + w_inner * aspect.
      const innerW = textW + padX
      const innerH = textH + padY
      width = Math.max(innerW * 1.48, innerH * 1.35)
      height = Math.max(innerH * 1.55, Math.min(width * 0.78, innerW * 0.75 + innerH))
      break
    }
    case "hexagon":
      width = textW + padX * 2 + Math.max(20, height * 0.55)
      break
    case "circle":
    case "double-circle": {
      const diag = Math.hypot(textW + 12, textH + 10)
      const extra = node.shape === "double-circle" ? 10 : 0
      const diameter = Math.max(44, Math.ceil(diag) + extra)
      width = diameter
      height = diameter
      break
    }
    case "cylinder":
      width = textW + padX * 2
      height = textH + padY * 2 + 14
      break
    case "stadium":
      width = textW + padX * 2 + Math.round(height * 0.45)
      break
    case "subroutine":
      width = textW + padX * 2 + 16
      break
    case "parallelogram":
    case "parallelogram-alt":
    case "trapezoid":
    case "trapezoid-alt":
      width = textW + padX * 2 + 22
      break
    case "asymmetric":
      width = textW + padX * 2 + 16
      break
    case "state-start":
      return { lines: [], width: 18, height: 18 }
    case "state-end":
      return { lines: [], width: 24, height: 24 }
    case "state-fork":
      return { lines: [], width: 92, height: 10 }
  }

  return {
    lines,
    width: Math.ceil(Math.max(40, width)),
    height: Math.ceil(Math.max(32, height)),
  }
}

/**
 * Ray-shape boundary clipping: given a node's bounds and a ray from its center `(cx, cy)` toward `(tx, ty)`,
 * returns the exact point on the node's perimeter so edges/arrowheads touch cleanly without overlapping fills.
 */
export function clipPointToNodeBoundary(
  node: Pick<LayoutNode, "cx" | "cy" | "width" | "height" | "shape">,
  tx: number,
  ty: number,
): LayoutPoint {
  const dx = tx - node.cx
  const dy = ty - node.cy
  const len = Math.hypot(dx, dy)
  if (!(len > 1e-6)) return { x: node.cx, y: node.cy }

  const hw = node.width * 0.5
  const hh = node.height * 0.5

  if (
    node.shape === "circle" ||
    node.shape === "double-circle" ||
    node.shape === "state-start" ||
    node.shape === "state-end"
  ) {
    const r = Math.min(hw, hh)
    return { x: node.cx + (dx / len) * r, y: node.cy + (dy / len) * r }
  }

  if (node.shape === "diamond") {
    // Rhombus boundary: |x|/hw + |y|/hh = 1
    const denom = Math.abs(dx) / Math.max(1, hw) + Math.abs(dy) / Math.max(1, hh)
    const t = denom > 1e-6 ? 1 / denom : 1
    return { x: node.cx + dx * t, y: node.cy + dy * t }
  }

  if (node.shape === "hexagon") {
    // Intersect ray with 6-vertex hexagon polygon.
    const notch = Math.min(hw * 0.35, hh * 0.55)
    const verts: readonly [number, number][] = [
      [node.cx - hw + notch, node.cy - hh],
      [node.cx + hw - notch, node.cy - hh],
      [node.cx + hw, node.cy],
      [node.cx + hw - notch, node.cy + hh],
      [node.cx - hw + notch, node.cy + hh],
      [node.cx - hw, node.cy],
    ]
    const hit = rayPolygonHit(node.cx, node.cy, dx, dy, verts)
    if (hit) return hit
  }

  // Axis-aligned bounding box (exact for rect, rounded, stadium, subroutine, cylinder, etc.).
  const sx = Math.abs(dx) > 1e-6 ? hw / Math.abs(dx) : Infinity
  const sy = Math.abs(dy) > 1e-6 ? hh / Math.abs(dy) : Infinity
  const t = Math.min(sx, sy)
  return { x: node.cx + dx * t, y: node.cy + dy * t }
}

function rayPolygonHit(
  ox: number,
  oy: number,
  dx: number,
  dy: number,
  verts: readonly (readonly [number, number])[],
): LayoutPoint | null {
  let bestT = Infinity
  for (let i = 0; i < verts.length; i++) {
    const [x1, y1] = verts[i]
    const [x2, y2] = verts[(i + 1) % verts.length]
    const ex = x2 - x1
    const ey = y2 - y1
    const denom = dx * ey - dy * ex
    if (Math.abs(denom) < 1e-9) continue
    const qx = x1 - ox
    const qy = y1 - oy
    const t = (qx * ey - qy * ex) / denom
    const u = (qx * dy - qy * dx) / denom
    if (t >= 0 && u >= -1e-6 && u <= 1 + 1e-6 && t < bestT) {
      bestT = t
    }
  }
  return Number.isFinite(bestT) ? { x: ox + dx * bestT, y: oy + dy * bestT } : null
}

/**
 * Deterministic Sugiyama-style layered layout for a parsed Mermaid flowchart.
 * Guarantees finite coordinates, acyclic termination on arbitrary graphs, shape-accurate sizing,
 * nested subgraph bounding boxes, and boundary-clipped edge routing.
 */
export function layoutMermaidFlowchart(
  diagram: MermaidFlowchart,
  measureText: TextWidthMeasurer,
  options: MermaidLayoutOptions = {},
): MermaidFlowchartLayout {
  const fontSize = options.fontSize ?? 13
  const fontFamily = options.fontFamily ?? "sans-serif"
  const nodeFont = `500 ${fontSize}px ${fontFamily}`
  const edgeFontSize = Math.max(10, Math.round(fontSize * 0.85))
  const edgeFont = `400 ${edgeFontSize}px ${fontFamily}`
  const rankGap = options.rankGap ?? 54
  const nodeGap = options.nodeGap ?? 36
  const padding = options.padding ?? 24

  const isHorizontal = diagram.direction === "LR" || diagram.direction === "RL"
  const isReversed = diagram.direction === "BT" || diagram.direction === "RL"

  const n = diagram.nodes.length
  if (n === 0) {
    return { direction: diagram.direction, width: padding * 2 + 80, height: padding * 2 + 40, nodes: [], subgraphs: [], edges: [] }
  }

  // 1. Measure all nodes and map IDs to indices.
  const idToIndex = new Map<string, number>()
  const sized: SizedNode[] = new Array(n)
  for (let i = 0; i < n; i++) {
    const node = diagram.nodes[i]
    idToIndex.set(node.id, i)
    const dims = measureNodeDimensions(node, nodeFont, fontSize, measureText)
    sized[i] = {
      node,
      index: i,
      lines: dims.lines,
      width: dims.width,
      height: dims.height,
      mainSize: isHorizontal ? dims.width : dims.height,
      crossSize: isHorizontal ? dims.height : dims.width,
    }
  }

  // 2. Build internal edges & detect parallel edges.
  const pairTotals = new Map<string, number>()
  const pairSeen = new Map<string, number>()
  const rawEdges: { edgeIndex: number; from: number; to: number }[] = []
  for (let i = 0; i < diagram.edges.length; i++) {
    const e = diagram.edges[i]
    const u = idToIndex.get(e.from)
    const v = idToIndex.get(e.to)
    if (u === undefined || v === undefined) continue
    rawEdges.push({ edgeIndex: i, from: u, to: v })
    const key = u < v ? `${u}:${v}` : `${v}:${u}`
    pairTotals.set(key, (pairTotals.get(key) ?? 0) + 1)
  }

  const internalEdges: InternalEdge[] = rawEdges.map(({ edgeIndex, from, to }) => {
    const key = from < to ? `${from}:${to}` : `${to}:${from}`
    const parallelIndex = pairSeen.get(key) ?? 0
    pairSeen.set(key, parallelIndex + 1)
    return {
      edgeIndex,
      origFrom: from,
      origTo: to,
      from,
      to,
      reversed: false,
      selfLoop: from === to,
      parallelIndex,
      parallelCount: pairTotals.get(key) ?? 1,
    }
  })

  // 3. Cycle removal via DFS back-edge reversal (guarantees DAG for layering).
  const adj: InternalEdge[][] = Array.from({ length: n }, () => [])
  for (const e of internalEdges) {
    if (!e.selfLoop) adj[e.from].push(e)
  }
  const color = new Uint8Array(n) // 0=unvisited, 1=visiting, 2=done
  function dfs(u: number): void {
    color[u] = 1
    const outs = adj[u]
    for (let i = 0; i < outs.length; i++) {
      const e = outs[i]
      if (color[e.to] === 1) {
        // Back-edge: reverse in layering graph.
        const tmp = e.from
        e.from = e.to
        e.to = tmp
        e.reversed = true
      } else if (color[e.to] === 0) {
        dfs(e.to)
      }
    }
    color[u] = 2
  }
  for (let i = 0; i < n; i++) {
    if (color[i] === 0) dfs(i)
  }

  // 4. Layer assignment (longest-path topological layering).
  const dagOut: number[][] = Array.from({ length: n }, () => [])
  const inDegree = new Int32Array(n)
  for (const e of internalEdges) {
    if (e.selfLoop) continue
    dagOut[e.from].push(e.to)
    inDegree[e.to]++
  }

  const rank = new Int32Array(n)
  const queue: number[] = []
  for (let i = 0; i < n; i++) {
    if (inDegree[i] === 0) queue.push(i)
  }
  let head = 0
  while (head < queue.length) {
    const u = queue[head++]
    const outs = dagOut[u]
    for (let i = 0; i < outs.length; i++) {
      const v = outs[i]
      if (rank[v] < rank[u] + 1) rank[v] = rank[u] + 1
      inDegree[v]--
      if (inDegree[v] === 0) queue.push(v)
    }
  }

  let maxRank = 0
  for (let i = 0; i < n; i++) {
    if (rank[i] > maxRank) maxRank = rank[i]
  }

  // 5. Insert dummy vertices for edges spanning > 1 rank.
  const vertices: RankVertex[] = []
  for (let i = 0; i < n; i++) {
    vertices.push({
      id: i,
      nodeIndex: i,
      edgeIndex: -1,
      rank: rank[i],
      order: 0,
      mainSize: sized[i].mainSize,
      crossSize: sized[i].crossSize,
      crossCenter: 0,
      mainCenter: 0,
    })
  }

  const edgeChains: number[][] = internalEdges.map(() => [])
  const vOut: number[][] = Array.from({ length: n }, () => [])
  const vIn: number[][] = Array.from({ length: n }, () => [])

  for (let ei = 0; ei < internalEdges.length; ei++) {
    const e = internalEdges[ei]
    if (e.selfLoop) continue
    const chain: number[] = [e.from]
    let prev = e.from
    for (let r = rank[e.from] + 1; r < rank[e.to]; r++) {
      const dummyId = vertices.length
      vertices.push({
        id: dummyId,
        nodeIndex: -1,
        edgeIndex: ei,
        rank: r,
        order: 0,
        mainSize: 8,
        crossSize: 16,
        crossCenter: 0,
        mainCenter: 0,
      })
      vOut.push([])
      vIn.push([])
      vOut[prev].push(dummyId)
      vIn[dummyId].push(prev)
      chain.push(dummyId)
      prev = dummyId
    }
    vOut[prev].push(e.to)
    vIn[e.to].push(prev)
    chain.push(e.to)
    edgeChains[ei] = chain
  }

  // Group vertices by rank, clustering same-subgraph nodes together initially.
  const layers: RankVertex[][] = Array.from({ length: maxRank + 1 }, () => [])
  for (const v of vertices) layers[v.rank].push(v)

  const subgraphOrder = new Map<string, number>()
  diagram.subgraphs.forEach((sg, idx) => subgraphOrder.set(sg.id, idx + 1))

  for (const layer of layers) {
    layer.sort((a, b) => {
      const sga = a.nodeIndex >= 0 ? (subgraphOrder.get(diagram.nodes[a.nodeIndex].subgraphId ?? "") ?? 0) : 0
      const sgb = b.nodeIndex >= 0 ? (subgraphOrder.get(diagram.nodes[b.nodeIndex].subgraphId ?? "") ?? 0) : 0
      if (sga !== sgb) return sga - sgb
      return a.id - b.id
    })
    for (let i = 0; i < layer.length; i++) layer[i].order = i
  }

  // 6. Crossing minimization (4 sweeps of barycenter heuristic).
  for (let sweep = 0; sweep < 4; sweep++) {
    // Forward pass (top-down)
    for (let r = 1; r <= maxRank; r++) {
      const layer = layers[r]
      const weights = new Map<number, number>()
      for (const v of layer) {
        const parents = vIn[v.id]
        if (parents.length === 0) {
          weights.set(v.id, v.order)
        } else {
          let sum = 0
          for (let i = 0; i < parents.length; i++) sum += vertices[parents[i]].order
          weights.set(v.id, sum / parents.length)
        }
      }
      layer.sort((a, b) => (weights.get(a.id)! - weights.get(b.id)!) || (a.id - b.id))
      for (let i = 0; i < layer.length; i++) layer[i].order = i
    }
    // Backward pass (bottom-up)
    for (let r = maxRank - 1; r >= 0; r--) {
      const layer = layers[r]
      const weights = new Map<number, number>()
      for (const v of layer) {
        const children = vOut[v.id]
        if (children.length === 0) {
          weights.set(v.id, v.order)
        } else {
          let sum = 0
          for (let i = 0; i < children.length; i++) sum += vertices[children[i]].order
          weights.set(v.id, sum / children.length)
        }
      }
      layer.sort((a, b) => (weights.get(a.id)! - weights.get(b.id)!) || (a.id - b.id))
      for (let i = 0; i < layer.length; i++) layer[i].order = i
    }
  }

  // 7. Coordinate assignment in canonical (cross, main) space.
  const rankDepth = new Float64Array(maxRank + 1)
  const layerSpan = new Float64Array(maxRank + 1)

  for (let r = 0; r <= maxRank; r++) {
    const layer = layers[r]
    let maxMain = 0
    let span = 0
    for (let i = 0; i < layer.length; i++) {
      if (layer[i].mainSize > maxMain) maxMain = layer[i].mainSize
      span += layer[i].crossSize
      if (i > 0) span += nodeGap
    }
    rankDepth[r] = maxMain
    layerSpan[r] = span
  }

  let maxCrossSpan = 0
  for (let r = 0; r <= maxRank; r++) {
    if (layerSpan[r] > maxCrossSpan) maxCrossSpan = layerSpan[r]
  }

  // Extra rank gap when edges between r and r+1 carry labels.
  const extraRankGap = new Float64Array(maxRank + 1)
  for (const e of internalEdges) {
    const orig = diagram.edges[e.edgeIndex]
    if (!orig.label || e.selfLoop) continue
    const r = rank[e.from]
    const lines = orig.label.split("\n")
    const extra = isHorizontal
      ? Math.min(80, Math.max(...lines.map(l => measureText(edgeFont, l))) + 20)
      : lines.length * Math.ceil(edgeFontSize * 1.3) + 12
    if (extra > extraRankGap[r]) extraRankGap[r] = extra
  }

  // Extra gap when a subgraph starts/ends between ranks (for subgraph title header).
  const subgraphDepth = computeSubgraphDepths(diagram.subgraphs)
  const hasSubgraphs = diagram.subgraphs.length > 0
  const sgHeaderAllowance = hasSubgraphs ? 14 : 0

  let mainCursor = 0
  for (let r = 0; r <= maxRank; r++) {
    const layer = layers[r]
    const mainCenter = mainCursor + rankDepth[r] * 0.5
    let crossCursor = (maxCrossSpan - layerSpan[r]) * 0.5
    for (let i = 0; i < layer.length; i++) {
      const v = layer[i]
      v.mainCenter = mainCenter
      v.crossCenter = crossCursor + v.crossSize * 0.5
      crossCursor += v.crossSize + nodeGap
    }
    mainCursor += rankDepth[r] + rankGap + extraRankGap[r] + sgHeaderAllowance
  }

  // Gentle barycenter alignment pass on cross coordinates (1 iteration) while preserving minimum gaps.
  for (let r = 1; r <= maxRank; r++) {
    const layer = layers[r]
    if (layer.length === 1) {
      const parents = vIn[layer[0].id]
      if (parents.length > 0) {
        let sum = 0
        for (let i = 0; i < parents.length; i++) sum += vertices[parents[i]].crossCenter
        layer[0].crossCenter = sum / parents.length
      }
    }
  }

  // 8. Map canonical (cross, main) coordinates to screen (x, y) based on direction.
  const toScreen = (cross: number, main: number): LayoutPoint => {
    const m = isReversed ? -main : main
    return isHorizontal ? { x: m, y: cross } : { x: cross, y: m }
  }

  const rawNodes: {
    cx: number
    cy: number
    width: number
    height: number
    sized: SizedNode
  }[] = new Array(n)

  for (let i = 0; i < n; i++) {
    const v = vertices[i]
    const p = toScreen(v.crossCenter, v.mainCenter)
    rawNodes[i] = {
      cx: p.x,
      cy: p.y,
      width: sized[i].width,
      height: sized[i].height,
      sized: sized[i],
    }
  }

  // 9. Compute nested subgraph bounding boxes bottom-up.
  interface RawBox {
    x: number
    y: number
    width: number
    height: number
    sg: MermaidSubgraph
    depth: number
  }
  const sgBoxes = new Map<string, RawBox>()
  const sgByDepthDesc = [...diagram.subgraphs].sort(
    (a, b) => (subgraphDepth.get(b.id) ?? 0) - (subgraphDepth.get(a.id) ?? 0),
  )

  const sgPadX = 18
  const sgPadBottom = 16
  const sgPadTopWithTitle = 32
  const sgPadTopNoTitle = 16

  for (const sg of sgByDepthDesc) {
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity

    for (let i = 0; i < n; i++) {
      if (diagram.nodes[i].subgraphId !== sg.id) continue
      const rn = rawNodes[i]
      minX = Math.min(minX, rn.cx - rn.width * 0.5)
      minY = Math.min(minY, rn.cy - rn.height * 0.5)
      maxX = Math.max(maxX, rn.cx + rn.width * 0.5)
      maxY = Math.max(maxY, rn.cy + rn.height * 0.5)
    }

    for (const child of diagram.subgraphs) {
      if (child.parentId !== sg.id) continue
      const box = sgBoxes.get(child.id)
      if (!box) continue
      minX = Math.min(minX, box.x)
      minY = Math.min(minY, box.y)
      maxX = Math.max(maxX, box.x + box.width)
      maxY = Math.max(maxY, box.y + box.height)
    }

    if (!Number.isFinite(minX)) continue

    const topPad = sg.title ? sgPadTopWithTitle : sgPadTopNoTitle
    const titleW = sg.title ? measureText(`600 ${Math.max(11, fontSize - 1)}px ${fontFamily}`, sg.title) + 28 : 0
    const boxW = Math.max(maxX - minX + sgPadX * 2, titleW)
    const cx = (minX + maxX) * 0.5

    sgBoxes.set(sg.id, {
      x: cx - boxW * 0.5,
      y: minY - topPad,
      width: boxW,
      height: maxY - minY + topPad + sgPadBottom,
      sg,
      depth: subgraphDepth.get(sg.id) ?? 0,
    })
  }

  // 10. Compute overall bounds (including self-loops & subgraphs) and translate into positive padding space.
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity

  for (let i = 0; i < n; i++) {
    const rn = rawNodes[i]
    minX = Math.min(minX, rn.cx - rn.width * 0.5)
    minY = Math.min(minY, rn.cy - rn.height * 0.5)
    maxX = Math.max(maxX, rn.cx + rn.width * 0.5)
    maxY = Math.max(maxY, rn.cy + rn.height * 0.5)
  }
  for (const box of sgBoxes.values()) {
    minX = Math.min(minX, box.x)
    minY = Math.min(minY, box.y)
    maxX = Math.max(maxX, box.x + box.width)
    maxY = Math.max(maxY, box.y + box.height)
  }
  // Account for dummy waypoints and self-loops.
  for (let vi = n; vi < vertices.length; vi++) {
    const p = toScreen(vertices[vi].crossCenter, vertices[vi].mainCenter)
    minX = Math.min(minX, p.x - 16)
    minY = Math.min(minY, p.y - 16)
    maxX = Math.max(maxX, p.x + 16)
    maxY = Math.max(maxY, p.y + 16)
  }
  for (const e of internalEdges) {
    if (!e.selfLoop) continue
    const rn = rawNodes[e.origFrom]
    maxX = Math.max(maxX, rn.cx + rn.width * 0.5 + 42)
    minY = Math.min(minY, rn.cy - rn.height * 0.5 - 20)
    maxY = Math.max(maxY, rn.cy + rn.height * 0.5 + 20)
  }

  if (!Number.isFinite(minX)) {
    minX = 0
    minY = 0
    maxX = 80
    maxY = 40
  }

  const shiftX = padding - minX
  const shiftY = padding - minY

  const layoutNodes: LayoutNode[] = rawNodes.map(rn => {
    const cx = rn.cx + shiftX
    const cy = rn.cy + shiftY
    return {
      id: rn.sized.node.id,
      label: rn.sized.node.label,
      lines: rn.sized.lines,
      shape: rn.sized.node.shape,
      x: cx - rn.width * 0.5,
      y: cy - rn.height * 0.5,
      width: rn.width,
      height: rn.height,
      cx,
      cy,
      style: rn.sized.node.style,
    }
  })

  // Order subgraphs shallowest-first so parents paint behind nested children.
  const layoutSubgraphs: LayoutSubgraph[] = diagram.subgraphs
    .map(sg => sgBoxes.get(sg.id))
    .filter((b): b is RawBox => b !== undefined)
    .sort((a, b) => a.depth - b.depth)
    .map(b => ({
      id: b.sg.id,
      title: b.sg.title,
      depth: b.depth,
      x: b.x + shiftX,
      y: b.y + shiftY,
      width: b.width,
      height: b.height,
      style: b.sg.style,
    }))

  // 11. Route edges with boundary clipping, parallel offsets, self-loop arcs, and label boxes.
  const layoutEdges: LayoutEdge[] = []
  let finalMaxX = maxX + shiftX + padding
  let finalMaxY = maxY + shiftY + padding

  for (let ei = 0; ei < internalEdges.length; ei++) {
    const e = internalEdges[ei]
    const orig = diagram.edges[e.edgeIndex]
    const fromNode = layoutNodes[e.origFrom]
    const toNode = layoutNodes[e.origTo]

    let points: LayoutPoint[]
    if (e.selfLoop) {
      const loopW = 34 + e.parallelIndex * 16
      const startPt = { x: fromNode.cx + fromNode.width * 0.5, y: fromNode.cy - fromNode.height * 0.22 }
      const endPt = { x: fromNode.cx + fromNode.width * 0.5, y: fromNode.cy + fromNode.height * 0.22 }
      const c1 = { x: startPt.x + loopW, y: startPt.y - 16 }
      const c2 = { x: endPt.x + loopW, y: endPt.y + 16 }
      points = [startPt, c1, c2, endPt]
    } else {
      const chain = edgeChains[ei]
      const ordered = e.reversed ? [...chain].reverse() : chain
      const rawPts: LayoutPoint[] = ordered.map(vid => {
        if (vid < n) return { x: layoutNodes[vid].cx, y: layoutNodes[vid].cy }
        const p = toScreen(vertices[vid].crossCenter, vertices[vid].mainCenter)
        return { x: p.x + shiftX, y: p.y + shiftY }
      })

      // Offset parallel edges perpendicularly so reciprocal/multi edges stay visually distinct.
      if (e.parallelCount > 1) {
        const offset = (e.parallelIndex - (e.parallelCount - 1) * 0.5) * 18
        if (rawPts.length === 2) {
          const mx = (rawPts[0].x + rawPts[1].x) * 0.5
          const my = (rawPts[0].y + rawPts[1].y) * 0.5
          const dx = rawPts[1].x - rawPts[0].x
          const dy = rawPts[1].y - rawPts[0].y
          const len = Math.max(1, Math.hypot(dx, dy))
          rawPts.splice(1, 0, { x: mx - (dy / len) * offset, y: my + (dx / len) * offset })
        } else {
          for (let k = 1; k < rawPts.length - 1; k++) {
            const dx = rawPts[k + 1].x - rawPts[k - 1].x
            const dy = rawPts[k + 1].y - rawPts[k - 1].y
            const len = Math.max(1, Math.hypot(dx, dy))
            rawPts[k] = {
              x: rawPts[k].x - (dy / len) * offset,
              y: rawPts[k].y + (dx / len) * offset,
            }
          }
        }
      }

      // Clip endpoints strictly to source & target shape boundaries.
      const startTarget = rawPts[1] ?? { x: toNode.cx, y: toNode.cy }
      const endTarget = rawPts[rawPts.length - 2] ?? { x: fromNode.cx, y: fromNode.cy }
      rawPts[0] = clipPointToNodeBoundary(fromNode, startTarget.x, startTarget.y)
      rawPts[rawPts.length - 1] = clipPointToNodeBoundary(toNode, endTarget.x, endTarget.y)
      points = rawPts
    }

    let labelBox: LayoutLabelBox | undefined
    if (orig.label) {
      const labelLines = orig.label.split("\n")
      const lh = Math.ceil(edgeFontSize * 1.3)
      let lw = 0
      for (const l of labelLines) {
        const w = measureText(edgeFont, l)
        if (Number.isFinite(w) && w > lw) lw = w
      }
      const boxW = Math.ceil(lw + 12)
      const boxH = Math.ceil(labelLines.length * lh + 6)
      const mid = polylineMidpoint(points)
      labelBox = {
        x: mid.x - boxW * 0.5,
        y: mid.y - boxH * 0.5,
        width: boxW,
        height: boxH,
        lines: labelLines,
      }
      finalMaxX = Math.max(finalMaxX, labelBox.x + labelBox.width + padding)
      finalMaxY = Math.max(finalMaxY, labelBox.y + labelBox.height + padding)
    }

    layoutEdges.push({
      id: orig.id,
      from: orig.from,
      to: orig.to,
      style: orig.style,
      startHead: orig.startHead,
      endHead: orig.endHead,
      label: orig.label,
      points,
      labelBox,
    })
  }

  return {
    direction: diagram.direction,
    width: Math.ceil(Math.max(120, finalMaxX)),
    height: Math.ceil(Math.max(60, finalMaxY)),
    nodes: layoutNodes,
    subgraphs: layoutSubgraphs,
    edges: layoutEdges,
  }
}

function computeSubgraphDepths(subgraphs: readonly MermaidSubgraph[]): Map<string, number> {
  const byId = new Map<string, MermaidSubgraph>()
  for (const sg of subgraphs) byId.set(sg.id, sg)
  const depths = new Map<string, number>()
  for (const sg of subgraphs) {
    let d = 0
    let cur = sg.parentId
    const seen = new Set<string>([sg.id])
    while (cur && !seen.has(cur)) {
      seen.add(cur)
      d++
      cur = byId.get(cur)?.parentId
    }
    depths.set(sg.id, d)
  }
  return depths
}

function polylineMidpoint(points: readonly LayoutPoint[]): LayoutPoint {
  if (points.length === 0) return { x: 0, y: 0 }
  if (points.length === 1) return points[0]
  if (points.length === 2) {
    return { x: (points[0].x + points[1].x) * 0.5, y: (points[0].y + points[1].y) * 0.5 }
  }
  let total = 0
  for (let i = 1; i < points.length; i++) {
    total += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y)
  }
  const target = total * 0.5
  let acc = 0
  for (let i = 1; i < points.length; i++) {
    const seg = Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y)
    if (acc + seg >= target && seg > 1e-6) {
      const t = (target - acc) / seg
      return {
        x: points[i - 1].x + (points[i].x - points[i - 1].x) * t,
        y: points[i - 1].y + (points[i].y - points[i - 1].y) * t,
      }
    }
    acc += seg
  }
  return points[Math.floor(points.length / 2)]
}
