/**
 * Pure TypeScript state-machine parser for Mermaid Flowchart / Graph diagrams.
 *
 * Supports:
 * - `flowchart` / `graph` headers with `TD`, `TB`, `BT`, `LR`, `RL` directions
 * - 14 node shapes (`[]`, `()`, `([])`, `[[]]`, `[()]`, `(())`, `((()))`, `{}`, `{{}}`, `[/ /]`, `[\ \]`, `[/ \]`, `[\ /]`, `> ]`)
 * - Solid, dotted, thick, invisible, open, and bidirectional edges with `-->`, `---`, `-.->`, `==>`, `--o`, `--x`, `<-->`
 * - Inline labels (`-->|text|`, `-- text -->`, `-. text .->`, `== text ==>`)
 * - Chained edges (`A --> B --> C`) and `&` multi-node fan-out/fan-in (`A & B --> C & D`)
 * - Nested `subgraph ... end` blocks with titles and optional inner `direction`
 * - `classDef`, `class`, inline `:::className`, and `style` directives
 *
 * Total & deterministic: never throws on malformed or partial streaming input.
 */

import {
  parseMermaidGantt,
  parseMermaidPie,
  parseMermaidQuadrant,
  parseMermaidXYChart,
  type MermaidGanttChart,
  type MermaidPieChart,
  type MermaidQuadrantChart,
  type MermaidXYChart,
} from "./mermaid-chart-parser"
import { parseMermaidSequence, type MermaidSequenceDiagram } from "./sequence-engine"
import { parseMermaidStateDiagram, type MermaidStateDiagram } from "./state-engine"

export type FlowchartDirection = "TD" | "TB" | "BT" | "LR" | "RL"

export type MermaidNodeShape =
  | "rect"
  | "rounded"
  | "stadium"
  | "subroutine"
  | "cylinder"
  | "circle"
  | "double-circle"
  | "diamond"
  | "hexagon"
  | "parallelogram"
  | "parallelogram-alt"
  | "trapezoid"
  | "trapezoid-alt"
  | "asymmetric"
  | "state-start"
  | "state-end"
  | "state-fork"

export type MermaidEdgeStyle = "solid" | "dotted" | "thick" | "invisible"
export type MermaidArrowHead = "none" | "arrow" | "circle" | "cross"

export interface MermaidStyleSpec {
  readonly fill?: string
  readonly stroke?: string
  readonly color?: string
  readonly strokeWidth?: number
  readonly strokeDasharray?: readonly number[]
}

export interface MermaidNode {
  readonly id: string
  readonly label: string
  readonly shape: MermaidNodeShape
  readonly subgraphId?: string
  readonly classes: readonly string[]
  readonly style?: MermaidStyleSpec
}

export interface MermaidEdge {
  readonly id: string
  readonly from: string
  readonly to: string
  readonly style: MermaidEdgeStyle
  readonly startHead: MermaidArrowHead
  readonly endHead: MermaidArrowHead
  readonly label?: string
}

export interface MermaidSubgraph {
  readonly id: string
  readonly title: string
  readonly parentId?: string
  readonly direction?: FlowchartDirection
  readonly style?: MermaidStyleSpec
}

export interface MermaidFlowchart {
  readonly kind: "flowchart"
  readonly direction: FlowchartDirection
  readonly nodes: readonly MermaidNode[]
  readonly edges: readonly MermaidEdge[]
  readonly subgraphs: readonly MermaidSubgraph[]
  readonly classDefs: Readonly<Record<string, MermaidStyleSpec>>
}

export type MermaidParseResult =
  | { readonly ok: true; readonly diagram: MermaidFlowchart }
  | {
    readonly ok: false
    readonly reason: "empty" | "unsupported" | "syntax"
    readonly diagramType?: string
    readonly error: string
    readonly line?: number
  }

interface MutableNode {
  id: string
  label: string
  hasExplicitLabel: boolean
  shape: MermaidNodeShape
  hasExplicitShape: boolean
  subgraphId?: string
  classes: string[]
  style?: MermaidStyleSpec
}

interface MutableSubgraph {
  id: string
  title: string
  parentId?: string
  direction?: FlowchartDirection
  style?: MermaidStyleSpec
}

interface ParsedEdgeOp {
  readonly style: MermaidEdgeStyle
  readonly startHead: MermaidArrowHead
  readonly endHead: MermaidArrowHead
  readonly label?: string
  readonly nextIndex: number
}

const KNOWN_OTHER_DIAGRAMS = new Set([
  "sequencediagram",
  "classdiagram",
  "statediagram",
  "statediagram-v2",
  "erdiagram",
  "journey",
  "gantt",
  "pie",
  "quadrantchart",
  "requirementdiagram",
  "gitgraph",
  "c4context",
  "c4container",
  "c4component",
  "mindmap",
  "timeline",
  "sankey-beta",
  "xychart-beta",
  "block-beta",
])

const DIRECTIONS = new Set<FlowchartDirection>(["TD", "TB", "BT", "LR", "RL"])

function normalizeLabel(raw: string): string {
  let text = raw.trim()
  if (
    (text.startsWith("\"") && text.endsWith("\"") && text.length >= 2) ||
    (text.startsWith("'") && text.endsWith("'") && text.length >= 2)
  ) {
    text = text.slice(1, -1)
  }
  return text
    .replace(/\\"/g, "\"")
    .replace(/\\n/g, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;|#quot;/g, "\"")
    .replace(/&#39;|&apos;/g, "'")
    .trim()
}

function parseStyleProps(raw: string): MermaidStyleSpec {
  const result: {
    fill?: string
    stroke?: string
    color?: string
    strokeWidth?: number
    strokeDasharray?: number[]
  } = {}
  for (const part of raw.split(",")) {
    const colon = part.indexOf(":")
    if (colon < 0) continue
    const key = part.slice(0, colon).trim().toLowerCase()
    const val = part.slice(colon + 1).trim()
    if (!val) continue
    switch (key) {
      case "fill":
        result.fill = val
        break
      case "stroke":
        result.stroke = val
        break
      case "color":
        result.color = val
        break
      case "stroke-width": {
        const n = Number.parseFloat(val)
        if (Number.isFinite(n) && n > 0) result.strokeWidth = n
        break
      }
      case "stroke-dasharray": {
        const nums = val
          .split(/[\s,]+/)
          .map(Number)
          .filter(n => Number.isFinite(n) && n > 0)
        if (nums.length > 0) result.strokeDasharray = nums
        break
      }
    }
  }
  return result
}

function mergeStyleSpecs(base?: MermaidStyleSpec, override?: MermaidStyleSpec): MermaidStyleSpec | undefined {
  if (!base) return override
  if (!override) return base
  return {
    fill: override.fill ?? base.fill,
    stroke: override.stroke ?? base.stroke,
    color: override.color ?? base.color,
    strokeWidth: override.strokeWidth ?? base.strokeWidth,
    strokeDasharray: override.strokeDasharray ?? base.strokeDasharray,
  }
}

/** Split raw Mermaid text into logical statements while ignoring comments and respecting quotes/brackets. */
function splitStatements(source: string): { text: string; line: number }[] {
  const lines = source.replace(/\r\n?/g, "\n").split("\n")
  const statements: { text: string; line: number }[] = []

  // Skip optional YAML frontmatter (`--- ... ---`).
  let startIdx = 0
  while (startIdx < lines.length && lines[startIdx].trim() === "") startIdx++
  if (startIdx < lines.length && lines[startIdx].trim() === "---") {
    let endIdx = startIdx + 1
    while (endIdx < lines.length && lines[endIdx].trim() !== "---") endIdx++
    if (endIdx < lines.length) startIdx = endIdx + 1
  }

  for (let i = startIdx; i < lines.length; i++) {
    const rawLine = lines[i]
    // Strip `%%` comments outside quotes.
    let stripped = ""
    let inQuote = false
    for (let c = 0; c < rawLine.length; c++) {
      const ch = rawLine[c]
      if (ch === "\"" && (c === 0 || rawLine[c - 1] !== "\\")) {
        inQuote = !inQuote
        stripped += ch
      } else if (!inQuote && ch === "%" && rawLine[c + 1] === "%") {
        break
      } else {
        stripped += ch
      }
    }

    // Split on top-level `;` outside quotes and shape delimiters.
    let buf = ""
    let depthBracket = 0
    let depthParen = 0
    let depthBrace = 0
    inQuote = false
    for (let c = 0; c < stripped.length; c++) {
      const ch = stripped[c]
      if (ch === "\"" && (c === 0 || stripped[c - 1] !== "\\")) {
        inQuote = !inQuote
        buf += ch
        continue
      }
      if (!inQuote) {
        if (ch === "[") depthBracket++
        else if (ch === "]") depthBracket = Math.max(0, depthBracket - 1)
        else if (ch === "(") depthParen++
        else if (ch === ")") depthParen = Math.max(0, depthParen - 1)
        else if (ch === "{") depthBrace++
        else if (ch === "}") depthBrace = Math.max(0, depthBrace - 1)
        else if (ch === ";" && depthBracket === 0 && depthParen === 0 && depthBrace === 0) {
          const trimmed = buf.trim()
          if (trimmed) statements.push({ text: trimmed, line: i + 1 })
          buf = ""
          continue
        }
      }
      buf += ch
    }
    const trimmed = buf.trim()
    if (trimmed) statements.push({ text: trimmed, line: i + 1 })
  }

  return statements
}

interface ShapeDelimiter {
  readonly open: string
  readonly close: string
  readonly shape: MermaidNodeShape
}

// Ordered longest-first so compound delimiters match before single-char ones.
const SHAPE_DELIMITERS: readonly ShapeDelimiter[] = [
  { open: "(((", close: ")))", shape: "double-circle" },
  { open: "([", close: "])", shape: "stadium" },
  { open: "[[", close: "]]", shape: "subroutine" },
  { open: "[(", close: ")]", shape: "cylinder" },
  { open: "((", close: "))", shape: "circle" },
  { open: "{{", close: "}}", shape: "hexagon" },
  { open: "[/", close: "/]", shape: "parallelogram" },
  { open: "[\\", close: "\\]", shape: "parallelogram-alt" },
  { open: "[/", close: "\\]", shape: "trapezoid" },
  { open: "[\\", close: "/]", shape: "trapezoid-alt" },
  { open: "[", close: "]", shape: "rect" },
  { open: "(", close: ")", shape: "rounded" },
  { open: "{", close: "}", shape: "diamond" },
  { open: ">", close: "]", shape: "asymmetric" },
]

function skipWs(text: string, pos: number): number {
  while (pos < text.length && (text[pos] === " " || text[pos] === "\t")) pos++
  return pos
}

function isIdChar(ch: string): boolean {
  const c = ch.charCodeAt(0)
  return (
    (c >= 65 && c <= 90) ||
    (c >= 97 && c <= 122) ||
    (c >= 48 && c <= 57) ||
    ch === "_" ||
    ch === "-" ||
    ch === "." ||
    c > 127
  )
}

function findClosingDelimiter(text: string, start: number, close: string): number {
  let inQuote = false
  for (let i = start; i <= text.length - close.length; i++) {
    const ch = text[i]
    if (ch === "\"" && (i === start || text[i - 1] !== "\\")) {
      inQuote = !inQuote
      continue
    }
    if (!inQuote && text.startsWith(close, i)) {
      return i
    }
  }
  return -1
}

interface ParsedNodeToken {
  readonly id: string
  readonly label?: string
  readonly shape?: MermaidNodeShape
  readonly className?: string
  readonly nextIndex: number
}

function parseNodeToken(text: string, start: number): ParsedNodeToken | null {
  let pos = skipWs(text, start)
  if (pos >= text.length) return null

  const idStart = pos
  // Stop ID before edge-like sequences `--`, `-.`, `==`, `~~`, `<--`, `o--`, `x--`.
  while (pos < text.length && isIdChar(text[pos])) {
    if (
      text[pos] === "-" &&
      (text[pos + 1] === "-" || text[pos + 1] === "." || text[pos + 1] === ">")
    ) {
      break
    }
    pos++
  }
  if (pos === idStart) return null
  const id = text.slice(idStart, pos)

  let label: string | undefined
  let shape: MermaidNodeShape | undefined

  // Check optional shape delimiter right after ID (no whitespace, matching Mermaid grammar).
  // When multiple shapes share an opening token (`[/` -> `/]` vs `\]`, `[\` -> `\]` vs `/]`), pick the earliest match.
  let matchedOpenLen = 0
  let bestCloseIdx = Infinity
  let bestSpec: ShapeDelimiter | undefined
  for (const spec of SHAPE_DELIMITERS) {
    if (!text.startsWith(spec.open, pos)) continue
    if (matchedOpenLen > 0 && spec.open.length < matchedOpenLen) break
    const contentStart = pos + spec.open.length
    const closeIdx = findClosingDelimiter(text, contentStart, spec.close)
    if (closeIdx !== -1 && (spec.open.length > matchedOpenLen || closeIdx < bestCloseIdx)) {
      matchedOpenLen = spec.open.length
      bestCloseIdx = closeIdx
      bestSpec = spec
    }
  }
  if (bestSpec) {
    label = normalizeLabel(text.slice(pos + bestSpec.open.length, bestCloseIdx))
    shape = bestSpec.shape
    pos = bestCloseIdx + bestSpec.close.length
  }

  // Optional inline class shorthand `:::className`.
  let className: string | undefined
  if (text.startsWith(":::", pos)) {
    pos += 3
    const clsStart = pos
    while (pos < text.length && isIdChar(text[pos])) pos++
    if (pos > clsStart) className = text.slice(clsStart, pos)
  }

  return { id, label, shape, className, nextIndex: pos }
}

function parseHeadChar(ch: string, isStart: boolean): MermaidArrowHead | null {
  if (isStart) {
    if (ch === "<") return "arrow"
    if (ch === "o") return "circle"
    if (ch === "x") return "cross"
  } else {
    if (ch === ">") return "arrow"
    if (ch === "o") return "circle"
    if (ch === "x") return "cross"
  }
  return null
}

/**
 * Parse a Mermaid edge operator starting at `start`, including optional inline text
 * (`-- text -->`, `-. text .->`, `== text ==>`) and pipe text (`-->|text|`).
 */
function parseEdgeOp(text: string, start: number): ParsedEdgeOp | null {
  let pos = skipWs(text, start)
  if (pos >= text.length) return null

  let startHead: MermaidArrowHead = "none"
  const maybeStart = parseHeadChar(text[pos], true)
  if (
    maybeStart !== null &&
    pos + 2 < text.length &&
    (text[pos + 1] === "-" || text[pos + 1] === "=")
  ) {
    startHead = maybeStart
    pos++
  }

  const ch = text[pos]
  let style: MermaidEdgeStyle | null = null
  let endHead: MermaidArrowHead = "none"
  let label: string | undefined

  if (ch === "~") {
    // Invisible link `~~~`
    let count = 0
    while (pos < text.length && text[pos] === "~") {
      pos++
      count++
    }
    if (count < 3) return null
    style = "invisible"
  } else if (ch === "=" && text[pos + 1] === "=") {
    style = "thick"
    let eqCount = 0
    while (pos < text.length && text[pos] === "=") {
      pos++
      eqCount++
    }
    // Check inline label `== label ==>` or `== label ===`
    const ahead = text.slice(pos)
    const inlineMatch = /^\s+([^=|]+?)\s*(==+)(>|o|x)?/.exec(ahead)
    if (eqCount === 2 && inlineMatch && !ahead.startsWith(">") && !ahead.startsWith("o") && !ahead.startsWith("x")) {
      label = normalizeLabel(inlineMatch[1])
      endHead = inlineMatch[3] ? (parseHeadChar(inlineMatch[3], false) ?? "none") : "none"
      pos += inlineMatch[0].length
    } else {
      const endChar = pos < text.length ? parseHeadChar(text[pos], false) : null
      if (endChar !== null) {
        endHead = endChar
        pos++
      } else if (eqCount < 3) {
        return null
      }
    }
  } else if (ch === "-" && text[pos + 1] === ".") {
    // Dotted edge: `-.->`, `-.-`, `-. label .->`, `-. label .-`
    style = "dotted"
    pos += 2 // consume `-.`
    if (text[pos] === "-" || text[pos] === ".") {
      while (pos < text.length && (text[pos] === "." || text[pos] === "-")) pos++
      const endChar = pos < text.length ? parseHeadChar(text[pos], false) : null
      if (endChar !== null) {
        endHead = endChar
        pos++
      }
    } else {
      // Inline dotted label `-. text .->` or `-. text .-`
      const closeDot = text.indexOf(".-", pos)
      if (closeDot === -1) return null
      label = normalizeLabel(text.slice(pos, closeDot))
      pos = closeDot + 2
      while (pos < text.length && text[pos] === "-") pos++
      const endChar = pos < text.length ? parseHeadChar(text[pos], false) : null
      if (endChar !== null) {
        endHead = endChar
        pos++
      }
    }
  } else if (ch === "-" && text[pos + 1] === "-") {
    // Solid edge: `-->`, `---`, `--o`, `--x`, `-- text -->`, `-- text ---`
    style = "solid"
    let dashCount = 0
    while (pos < text.length && text[pos] === "-") {
      pos++
      dashCount++
    }
    const endChar = pos < text.length ? parseHeadChar(text[pos], false) : null
    if (endChar !== null) {
      endHead = endChar
      pos++
    } else if (dashCount === 2 && pos < text.length && (text[pos] === " " || text[pos] === "\t")) {
      // Inline text: `-- label -->` or `-- label ---`
      const ahead = text.slice(pos)
      const inlineMatch = /^\s+(.+?)\s*(--+)(>|o|x)?/.exec(ahead)
      if (!inlineMatch) return null
      label = normalizeLabel(inlineMatch[1])
      endHead = inlineMatch[3] ? (parseHeadChar(inlineMatch[3], false) ?? "none") : "none"
      pos += inlineMatch[0].length
    } else if (dashCount < 3) {
      return null
    }
  } else {
    return null
  }

  // Optional pipe label `|text|` immediately after operator.
  const afterOp = skipWs(text, pos)
  if (afterOp < text.length && text[afterOp] === "|") {
    const closePipe = findClosingDelimiter(text, afterOp + 1, "|")
    if (closePipe !== -1) {
      label = normalizeLabel(text.slice(afterOp + 1, closePipe))
      pos = closePipe + 1
    }
  }

  return { style, startHead, endHead, label, nextIndex: pos }
}

/** Parse a Mermaid flowchart/graph definition into a typed AST without throwing. */
export function parseMermaidFlowchart(source: string): MermaidParseResult {
  const statements = splitStatements(source)
  if (statements.length === 0) {
    return { ok: false, reason: "empty", error: "Empty Mermaid diagram." }
  }

  const first = statements[0]
  const headerTokens = first.text.split(/\s+/)
  const keyword = headerTokens[0]?.toLowerCase() ?? ""

  if (keyword !== "flowchart" && keyword !== "graph") {
    if (KNOWN_OTHER_DIAGRAMS.has(keyword)) {
      return {
        ok: false,
        reason: "unsupported",
        diagramType: headerTokens[0],
        error: `Mermaid diagram type "${headerTokens[0]}" is not yet supported (currently supports flowchart / graph).`,
        line: first.line,
      }
    }
    return {
      ok: false,
      reason: "syntax",
      error: `Expected "flowchart" or "graph" header, found "${headerTokens[0] ?? ""}".`,
      line: first.line,
    }
  }

  const rawDir = (headerTokens[1] ?? "TD").toUpperCase() as FlowchartDirection
  const direction: FlowchartDirection = DIRECTIONS.has(rawDir) ? rawDir : "TD"

  const nodeMap = new Map<string, MutableNode>()
  const nodeOrder: MutableNode[] = []
  const edges: MermaidEdge[] = []
  const subgraphs: MutableSubgraph[] = []
  const subgraphMap = new Map<string, MutableSubgraph>()
  const subgraphStack: MutableSubgraph[] = []
  const classDefs: Record<string, MermaidStyleSpec> = {}
  const pendingClasses: { ids: string[]; className: string }[] = []
  const pendingStyles: { id: string; spec: MermaidStyleSpec }[] = []

  let autoSubgraphIdx = 0
  let edgeIdx = 0

  function ensureNode(tok: ParsedNodeToken): MutableNode {
    const activeSubgraph = subgraphStack[subgraphStack.length - 1]
    let node = nodeMap.get(tok.id)
    if (!node) {
      node = {
        id: tok.id,
        label: tok.label ?? tok.id,
        hasExplicitLabel: tok.label !== undefined,
        shape: tok.shape ?? "rect",
        hasExplicitShape: tok.shape !== undefined,
        subgraphId: activeSubgraph?.id,
        classes: [],
      }
      nodeMap.set(tok.id, node)
      nodeOrder.push(node)
    } else {
      if (tok.label !== undefined && !node.hasExplicitLabel) {
        node.label = tok.label
        node.hasExplicitLabel = true
      }
      if (tok.shape !== undefined && !node.hasExplicitShape) {
        node.shape = tok.shape
        node.hasExplicitShape = true
      }
      if (activeSubgraph && !node.subgraphId) {
        node.subgraphId = activeSubgraph.id
      }
    }
    if (tok.className && !node.classes.includes(tok.className)) {
      node.classes.push(tok.className)
    }
    return node
  }

  for (let s = 1; s < statements.length; s++) {
    const { text } = statements[s]
    const lower = text.toLowerCase()

    // Subgraph open: `subgraph id [Title]` | `subgraph id["Title"]` | `subgraph "Title"` | `subgraph Title`
    if (lower === "subgraph" || lower.startsWith("subgraph ") || lower.startsWith("subgraph\t")) {
      const rest = text.slice(8).trim()
      const parentId = subgraphStack[subgraphStack.length - 1]?.id
      let id: string
      let title: string
      const bracketMatch = /^([^\s[\]]+)\s*\[([\s\S]+)\]$/.exec(rest)
      if (bracketMatch) {
        id = bracketMatch[1]
        title = normalizeLabel(bracketMatch[2])
      } else if (rest.startsWith("\"") && rest.endsWith("\"") && rest.length >= 2) {
        id = `subgraph_${++autoSubgraphIdx}`
        title = normalizeLabel(rest)
      } else if (rest) {
        id = rest.replace(/\s+/g, "_")
        title = normalizeLabel(rest)
      } else {
        id = `subgraph_${++autoSubgraphIdx}`
        title = ""
      }
      const sg: MutableSubgraph = { id, title, parentId }
      subgraphs.push(sg)
      subgraphMap.set(id, sg)
      subgraphStack.push(sg)
      continue
    }

    if (lower === "end") {
      if (subgraphStack.length > 0) subgraphStack.pop()
      continue
    }

    // Inner direction directive: `direction LR`
    if (lower.startsWith("direction ")) {
      const dir = text.slice(10).trim().toUpperCase() as FlowchartDirection
      if (DIRECTIONS.has(dir) && subgraphStack.length > 0) {
        subgraphStack[subgraphStack.length - 1].direction = dir
      }
      continue
    }

    // `classDef name fill:#...,stroke:#...`
    if (lower.startsWith("classdef ")) {
      const m = /^classdef\s+([^\s]+)\s+(.+)$/i.exec(text)
      if (m) {
        classDefs[m[1]] = parseStyleProps(m[2])
      }
      continue
    }

    // `class id1,id2 className`
    if (lower.startsWith("class ")) {
      const m = /^class\s+([^\s]+)\s+([^\s]+)$/i.exec(text)
      if (m) {
        pendingClasses.push({
          ids: m[1].split(",").map(id => id.trim()).filter(Boolean),
          className: m[2].trim(),
        })
      }
      continue
    }

    // `style id fill:#...,stroke:#...`
    if (lower.startsWith("style ")) {
      const m = /^style\s+([^\s]+)\s+(.+)$/i.exec(text)
      if (m) {
        pendingStyles.push({ id: m[1].trim(), spec: parseStyleProps(m[2]) })
      }
      continue
    }

    // Gracefully skip `linkStyle`, `click`, `accTitle`, `accDescr`.
    if (
      lower.startsWith("linkstyle ") ||
      lower.startsWith("click ") ||
      lower.startsWith("acctitle") ||
      lower.startsWith("accdescr")
    ) {
      continue
    }

    // Parse chained node groups connected by edges: `A & B -->|yes| C --> D`.
    let pos = 0
    const parseGroup = (): MutableNode[] | null => {
      const group: MutableNode[] = []
      while (true) {
        const tok = parseNodeToken(text, pos)
        if (!tok) break
        group.push(ensureNode(tok))
        pos = skipWs(text, tok.nextIndex)
        if (pos < text.length && text[pos] === "&") {
          pos++
          continue
        }
        break
      }
      return group.length > 0 ? group : null
    }

    let leftGroup = parseGroup()
    if (!leftGroup) continue

    while (pos < text.length) {
      const op = parseEdgeOp(text, pos)
      if (!op) break
      pos = op.nextIndex
      const rightGroup = parseGroup()
      if (!rightGroup) break
      for (let i = 0; i < leftGroup.length; i++) {
        for (let j = 0; j < rightGroup.length; j++) {
          edges.push({
            id: `e${edgeIdx++}`,
            from: leftGroup[i].id,
            to: rightGroup[j].id,
            style: op.style,
            startHead: op.startHead,
            endHead: op.endHead,
            label: op.label,
          })
        }
      }
      leftGroup = rightGroup
    }
  }

  // Apply deferred `class` and `style` assignments.
  for (const { ids, className } of pendingClasses) {
    for (const id of ids) {
      const node = nodeMap.get(id)
      if (node && !node.classes.includes(className)) node.classes.push(className)
    }
  }
  for (const { id, spec } of pendingStyles) {
    const node = nodeMap.get(id)
    if (node) {
      node.style = mergeStyleSpecs(node.style, spec)
    } else {
      const sg = subgraphMap.get(id)
      if (sg) sg.style = mergeStyleSpecs(sg.style, spec)
    }
  }

  // Resolve final merged style on each node (classDefs in order, then inline style).
  const finalNodes: MermaidNode[] = nodeOrder.map(node => {
    let resolved: MermaidStyleSpec | undefined
    for (const cls of node.classes) {
      resolved = mergeStyleSpecs(resolved, classDefs[cls])
    }
    resolved = mergeStyleSpecs(resolved, node.style)
    return {
      id: node.id,
      label: node.label,
      shape: node.shape,
      subgraphId: node.subgraphId,
      classes: node.classes,
      style: resolved,
    }
  })

  if (finalNodes.length === 0 && subgraphs.length === 0) {
    return {
      ok: false,
      reason: "empty",
      error: "Flowchart contains no nodes.",
      line: first.line,
    }
  }

  return {
    ok: true,
    diagram: {
      kind: "flowchart",
      direction,
      nodes: finalNodes,
      edges,
      subgraphs,
      classDefs,
    },
  }
}

export type MermaidDiagramAst =
  | MermaidFlowchart
  | MermaidSequenceDiagram
  | MermaidStateDiagram
  | MermaidXYChart
  | MermaidPieChart
  | MermaidGanttChart
  | MermaidQuadrantChart

export type MermaidAnyParseResult =
  | { readonly ok: true; readonly diagram: MermaidDiagramAst }
  | {
    readonly ok: false
    readonly reason: "empty" | "unsupported" | "syntax"
    readonly diagramType?: string
    readonly error: string
    readonly line?: number
  }

/** Detect the first non-empty, non-comment, non-frontmatter header word of a Mermaid diagram. */
function detectMermaidHeader(source: string): string | undefined {
  const lines = source.replace(/\r\n?/g, "\n").split("\n")
  let i = 0
  while (i < lines.length && lines[i].trim() === "") i++
  if (i < lines.length && lines[i].trim() === "---") {
    let end = i + 1
    while (end < lines.length && lines[end].trim() !== "---") end++
    if (end < lines.length) i = end + 1
  }
  while (i < lines.length) {
    const trimmed = lines[i].replace(/%%.*$/, "").trim()
    if (trimmed) return trimmed.split(/\s+/)[0]?.toLowerCase()
    i++
  }
  return undefined
}

/**
 * Unified Mermaid parser dispatching `flowchart`/`graph`, `sequenceDiagram`,
 * `stateDiagram`/`stateDiagram-v2`, `xychart-beta`, `pie`, `gantt`, and `quadrantChart` without throwing.
 */
export function parseMermaid(source: string): MermaidAnyParseResult {
  const header = detectMermaidHeader(source)
  if (!header) {
    return { ok: false, reason: "empty", error: "Empty Mermaid diagram." }
  }
  if (header === "sequencediagram") {
    return parseMermaidSequence(source)
  }
  if (header === "statediagram" || header === "statediagram-v2") {
    return parseMermaidStateDiagram(source)
  }
  if (header === "xychart-beta" || header === "xychart") {
    return parseMermaidXYChart(source)
  }
  if (header === "pie") {
    return parseMermaidPie(source)
  }
  if (header === "gantt") {
    return parseMermaidGantt(source)
  }
  if (header === "quadrantchart") {
    return parseMermaidQuadrant(source)
  }
  return parseMermaidFlowchart(source)
}
