/**
 * Pure TypeScript state-machine parser and flowchart projection for Mermaid
 * `stateDiagram` / `stateDiagram-v2`.
 *
 * Supports:
 * - `stateDiagram` / `stateDiagram-v2` headers (with optional YAML frontmatter & `%%` comments)
 * - `direction TD|TB|BT|LR|RL` (top-level and inside composite states)
 * - Start/End pseudostates `[*]` (scope-local start filled circle & end bullseye circle)
 * - State labels (`state "Human Label" as StateId`) and descriptions (`StateId : details`)
 * - Stereotypes (`<<choice>>`, `<<fork>>`, `<<join>>`)
 * - Nested composite states (`state Active { ... }`, `state "Active Mode" as Active { ... }`)
 * - Transitions (`A --> B`, `A --> B : trigger / guard`)
 * - Single-line and multi-line notes (`note right of A : text`, `note left of A ... end note`)
 * - `classDef`, `class`, and inline `:::className` styling
 *
 * Total & deterministic: never throws on malformed or partial streaming input.
 */

import type {
  FlowchartDirection,
  MermaidEdge,
  MermaidFlowchart,
  MermaidNode,
  MermaidNodeShape,
  MermaidStyleSpec,
  MermaidSubgraph,
} from "./mermaid-parser"

export type StateNodeKind = "state" | "start" | "end" | "choice" | "fork" | "join" | "note"

export interface MermaidStateNode {
  readonly id: string
  readonly label: string
  readonly descriptions: readonly string[]
  readonly kind: StateNodeKind
  readonly parentId?: string
  readonly classes: readonly string[]
}

export interface MermaidStateTransition {
  readonly id: string
  readonly from: string
  readonly to: string
  readonly label?: string
  readonly isNoteLink?: boolean
}

export interface MermaidCompositeState {
  readonly id: string
  readonly title: string
  readonly parentId?: string
  readonly direction?: FlowchartDirection
}

export interface MermaidStateDiagram {
  readonly kind: "state"
  readonly direction: FlowchartDirection
  readonly states: readonly MermaidStateNode[]
  readonly transitions: readonly MermaidStateTransition[]
  readonly composites: readonly MermaidCompositeState[]
  readonly classDefs: Readonly<Record<string, MermaidStyleSpec>>
}

export type MermaidStateParseResult =
  | { readonly ok: true; readonly diagram: MermaidStateDiagram }
  | {
    readonly ok: false
    readonly reason: "empty" | "unsupported" | "syntax"
    readonly diagramType?: string
    readonly error: string
    readonly line?: number
  }

interface MutableStateNode {
  readonly id: string
  label: string
  hasExplicitLabel: boolean
  readonly descriptions: string[]
  kind: StateNodeKind
  parentId?: string
  readonly classes: string[]
}

const VALID_DIRECTIONS = new Set<FlowchartDirection>(["TD", "TB", "BT", "LR", "RL"])

function stripComment(raw: string): string {
  const idx = raw.indexOf("%%")
  return idx >= 0 ? raw.slice(0, idx) : raw
}

function normalizeStateText(raw: string): string {
  let s = raw.trim()
  if ((s.startsWith("\"") && s.endsWith("\"") && s.length >= 2) || (s.startsWith("'") && s.endsWith("'") && s.length >= 2)) {
    s = s.slice(1, -1)
  }
  return s
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/\\n/g, "\n")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;|#quot;/g, "\"")
    .trim()
}

function parseInlineStyle(raw: string): MermaidStyleSpec {
  const out: { fill?: string; stroke?: string; color?: string; strokeWidth?: number } = {}
  for (const part of raw.split(",")) {
    const colon = part.indexOf(":")
    if (colon < 0) continue
    const k = part.slice(0, colon).trim().toLowerCase()
    const v = part.slice(colon + 1).trim()
    if (!v) continue
    if (k === "fill") out.fill = v
    else if (k === "stroke") out.stroke = v
    else if (k === "color") out.color = v
    else if (k === "stroke-width") {
      const n = Number.parseFloat(v)
      if (Number.isFinite(n) && n > 0) out.strokeWidth = n
    }
  }
  return out
}

function splitClassSuffix(token: string): { id: string; className?: string } {
  const idx = token.indexOf(":::")
  if (idx > 0) {
    return {
      id: token.slice(0, idx).trim(),
      className: token.slice(idx + 3).trim() || undefined,
    }
  }
  return { id: token.trim() }
}

/** Parse Mermaid `stateDiagram` / `stateDiagram-v2` source without throwing. */
export function parseMermaidStateDiagram(source: string): MermaidStateParseResult {
  const rawLines = source.replace(/\r\n?/g, "\n").split("\n")

  // Skip leading blanks and optional YAML frontmatter.
  let lineIdx = 0
  while (lineIdx < rawLines.length && stripComment(rawLines[lineIdx]).trim() === "") lineIdx++
  if (lineIdx < rawLines.length && rawLines[lineIdx].trim() === "---") {
    let endIdx = lineIdx + 1
    while (endIdx < rawLines.length && rawLines[endIdx].trim() !== "---") endIdx++
    if (endIdx < rawLines.length) lineIdx = endIdx + 1
  }
  while (lineIdx < rawLines.length && stripComment(rawLines[lineIdx]).trim() === "") lineIdx++

  if (lineIdx >= rawLines.length) {
    return { ok: false, reason: "empty", error: "Empty Mermaid diagram." }
  }

  const header = stripComment(rawLines[lineIdx]).trim()
  if (!/^stateDiagram(?:-v2)?(?:\s|$)/i.test(header)) {
    const firstWord = header.split(/\s+/)[0] || "unknown"
    return {
      ok: false,
      reason: "unsupported",
      diagramType: firstWord,
      error: `Expected stateDiagram header, found "${firstWord}".`,
      line: lineIdx + 1,
    }
  }

  let direction: FlowchartDirection = "TD"
  const stateMap = new Map<string, MutableStateNode>()
  const stateOrder: MutableStateNode[] = []
  const transitions: MermaidStateTransition[] = []
  const composites: { id: string; title: string; parentId?: string; direction?: FlowchartDirection }[] = []
  const compositeMap = new Map<string, (typeof composites)[number]>()
  const compositeStack: string[] = []
  const classDefs: Record<string, MermaidStyleSpec> = {}
  const pendingClasses: { ids: string[]; className: string }[] = []
  let edgeSeq = 0
  let noteSeq = 0

  const currentScope = (): string | undefined => compositeStack[compositeStack.length - 1]

  const ensureState = (
    rawToken: string,
    role: "from" | "to" | "decl",
    explicitLabel?: string,
    explicitKind?: StateNodeKind,
  ): string => {
    const { id: rawId, className } = splitClassSuffix(rawToken)
    const scope = currentScope()
    const scopeKey = scope ?? "root"
    let id = rawId
    let kind: StateNodeKind = explicitKind ?? "state"

    if (rawId === "[*]") {
      kind = role === "to" ? "end" : "start"
      id = kind === "start" ? `__start_${scopeKey}` : `__end_${scopeKey}`
    }

    let node = stateMap.get(id)
    if (!node) {
      node = {
        id,
        label: explicitLabel ?? (rawId === "[*]" ? "" : id),
        hasExplicitLabel: explicitLabel !== undefined,
        descriptions: [],
        kind,
        parentId: scope,
        classes: className ? [className] : [],
      }
      stateMap.set(id, node)
      stateOrder.push(node)
    } else {
      if (explicitLabel !== undefined && !node.hasExplicitLabel) {
        node.label = explicitLabel
        node.hasExplicitLabel = true
      }
      if (explicitKind !== undefined) node.kind = explicitKind
      if (scope && !node.parentId) node.parentId = scope
      if (className && !node.classes.includes(className)) node.classes.push(className)
    }
    return id
  }

  // Multi-line note collection state
  let activeNote: { targetId: string; lines: string[] } | undefined

  for (let i = lineIdx + 1; i < rawLines.length; i++) {
    const line = stripComment(rawLines[i]).trim()

    if (activeNote) {
      if (/^end\s+note$/i.test(line)) {
        const noteText = normalizeStateText(activeNote.lines.join("\n"))
        const noteId = `__note_${noteSeq++}`
        ensureState(noteId, "decl", noteText || "Note", "note")
        transitions.push({
          id: `st${edgeSeq++}`,
          from: activeNote.targetId,
          to: noteId,
          isNoteLink: true,
        })
        activeNote = undefined
      } else {
        activeNote.lines.push(rawLines[i].trim())
      }
      continue
    }

    if (!line || line === "--") continue

    // Closing composite state `}`
    if (line === "}") {
      compositeStack.pop()
      continue
    }

    // `direction LR|TD|RL|BT|TB`
    const dirMatch = /^direction\s+(TD|TB|BT|LR|RL)$/i.exec(line)
    if (dirMatch) {
      const dir = dirMatch[1].toUpperCase() as FlowchartDirection
      if (VALID_DIRECTIONS.has(dir)) {
        const scope = currentScope()
        if (scope) {
          const comp = compositeMap.get(scope)
          if (comp) comp.direction = dir
        } else {
          direction = dir
        }
      }
      continue
    }

    // `classDef name props`
    const classDefMatch = /^classDef\s+([A-Za-z0-9_-]+)\s+(.+)$/i.exec(line)
    if (classDefMatch) {
      classDefs[classDefMatch[1]] = parseInlineStyle(classDefMatch[2])
      continue
    }

    // `class A,B className`
    const classMatch = /^class\s+([^\s]+)\s+([A-Za-z0-9_-]+)$/i.exec(line)
    if (classMatch) {
      pendingClasses.push({
        ids: classMatch[1].split(",").map(s => s.trim()).filter(Boolean),
        className: classMatch[2],
      })
      continue
    }

    // Single-line note: `note right of State : text`
    const noteSingle = /^note\s+(?:left|right)\s+of\s+([^\s:]+)\s*:\s*(.+)$/i.exec(line)
    if (noteSingle) {
      const targetId = ensureState(noteSingle[1], "decl")
      const noteId = `__note_${noteSeq++}`
      ensureState(noteId, "decl", normalizeStateText(noteSingle[2]), "note")
      transitions.push({
        id: `st${edgeSeq++}`,
        from: targetId,
        to: noteId,
        isNoteLink: true,
      })
      continue
    }

    // Multi-line note opener: `note right of State`
    const noteMulti = /^note\s+(?:left|right)\s+of\s+([^\s:]+)$/i.exec(line)
    if (noteMulti) {
      const targetId = ensureState(noteMulti[1], "decl")
      activeNote = { targetId, lines: [] }
      continue
    }

    // Composite state opener: `state "Title" as Id {` or `state Id {`
    const compAliasMatch = /^state\s+"([^"]+)"\s+as\s+([A-Za-z0-9_.-]+)\s*\{$/i.exec(line)
    if (compAliasMatch) {
      const title = normalizeStateText(compAliasMatch[1])
      const id = compAliasMatch[2]
      const entry = { id, title, parentId: currentScope() }
      composites.push(entry)
      compositeMap.set(id, entry)
      compositeStack.push(id)
      continue
    }
    const compSimpleMatch = /^state\s+([A-Za-z0-9_.-]+)\s*\{$/i.exec(line)
    if (compSimpleMatch) {
      const id = compSimpleMatch[1]
      const entry = { id, title: id, parentId: currentScope() }
      composites.push(entry)
      compositeMap.set(id, entry)
      compositeStack.push(id)
      continue
    }

    // Stereotype state: `state Id <<choice|fork|join>>`
    const stereoMatch = /^state\s+([A-Za-z0-9_.-]+)\s+<<(choice|fork|join)>>$/i.exec(line)
    if (stereoMatch) {
      const id = stereoMatch[1]
      const stereo = stereoMatch[2].toLowerCase() as "choice" | "fork" | "join"
      ensureState(id, "decl", stereo === "choice" ? "" : "", stereo)
      continue
    }

    // Alias state declaration: `state "Display Label" as Id`
    const aliasMatch = /^state\s+"([^"]+)"\s+as\s+([A-Za-z0-9_.-]+)$/i.exec(line)
    if (aliasMatch) {
      ensureState(aliasMatch[2], "decl", normalizeStateText(aliasMatch[1]))
      continue
    }

    // Transition: `From --> To` or `From --> To : label` (also handles `->`)
    const transMatch = /^(.+?)\s*--?>\s*([^:]+?)(?:\s*:\s*(.*))?$/.exec(line)
    if (transMatch) {
      const fromRaw = transMatch[1].trim()
      const toRaw = transMatch[2].trim()
      const label = transMatch[3] ? normalizeStateText(transMatch[3]) : undefined
      if (fromRaw && toRaw) {
        const fromId = ensureState(fromRaw, "from")
        const toId = ensureState(toRaw, "to")
        transitions.push({
          id: `st${edgeSeq++}`,
          from: fromId,
          to: toId,
          label: label || undefined,
        })
      }
      continue
    }

    // State description: `StateId : description text`
    const descMatch = /^([A-Za-z0-9_.-]+(?::::[A-Za-z0-9_-]+)?)\s*:\s*(.+)$/.exec(line)
    if (descMatch) {
      const id = ensureState(descMatch[1], "decl")
      const node = stateMap.get(id)
      const text = normalizeStateText(descMatch[2])
      if (node && text) node.descriptions.push(text)
      continue
    }
  }

  // Flush an unclosed multi-line note during streaming.
  if (activeNote && activeNote.lines.length > 0) {
    const noteId = `__note_${noteSeq++}`
    ensureState(noteId, "decl", normalizeStateText(activeNote.lines.join("\n")), "note")
    transitions.push({
      id: `st${edgeSeq++}`,
      from: activeNote.targetId,
      to: noteId,
      isNoteLink: true,
    })
  }

  // Apply deferred `class` declarations.
  for (const { ids, className } of pendingClasses) {
    for (const id of ids) {
      const node = stateMap.get(id)
      if (node && !node.classes.includes(className)) node.classes.push(className)
    }
  }

  // Filter out any state IDs that were promoted into composite subgraphs (unless referenced as edges,
  // in which case re-bind transitions to a representative child if present).
  const compositeIds = new Set(composites.map(c => c.id))
  const firstChildByComposite = new Map<string, string>()
  for (const node of stateOrder) {
    if (node.parentId && !firstChildByComposite.has(node.parentId)) {
      firstChildByComposite.set(node.parentId, node.id)
    }
  }
  const remappedTransitions: MermaidStateTransition[] = transitions.map(t => ({
    ...t,
    from: compositeIds.has(t.from) ? (firstChildByComposite.get(t.from) ?? t.from) : t.from,
    to: compositeIds.has(t.to) ? (firstChildByComposite.get(t.to) ?? t.to) : t.to,
  }))
  const referencedIds = new Set<string>()
  for (const t of remappedTransitions) {
    referencedIds.add(t.from)
    referencedIds.add(t.to)
  }

  const finalStates: MermaidStateNode[] = stateOrder
    .filter(s => !compositeIds.has(s.id) || referencedIds.has(s.id))
    .map(s => ({
      id: s.id,
      label: s.label,
      descriptions: s.descriptions,
      kind: s.kind,
      parentId: s.parentId,
      classes: s.classes,
    }))

  if (finalStates.length === 0 && composites.length === 0) {
    return {
      ok: false,
      reason: "syntax",
      diagramType: "stateDiagram-v2",
      error: "State diagram contains no states or transitions.",
    }
  }

  return {
    ok: true,
    diagram: {
      kind: "state",
      direction,
      states: finalStates,
      transitions: remappedTransitions,
      composites,
      classDefs,
    },
  }
}

/**
 * Project a parsed `MermaidStateDiagram` into a `MermaidFlowchart` so it reuses
 * the Sugiyama layered layout engine, composite subgraph nesting, and smooth routing.
 */
export function stateDiagramToFlowchart(diagram: MermaidStateDiagram): MermaidFlowchart {
  const nodes: MermaidNode[] = diagram.states.map(state => {
    let shape: MermaidNodeShape = "rounded"
    let style: MermaidStyleSpec | undefined

    for (const cls of state.classes) {
      const def = diagram.classDefs[cls]
      if (def) style = { ...style, ...def }
    }

    switch (state.kind) {
      case "start":
        shape = "state-start"
        break
      case "end":
        shape = "state-end"
        break
      case "choice":
        shape = "diamond"
        break
      case "fork":
      case "join":
        shape = "state-fork"
        break
      case "note":
        shape = "rect"
        style = {
          strokeDasharray: [4, 3],
          ...style,
        }
        break
    }

    const label = state.descriptions.length > 0
      ? [state.label, ...state.descriptions].join("\n")
      : state.label

    return {
      id: state.id,
      label,
      shape,
      subgraphId: state.parentId,
      classes: state.classes,
      style,
    }
  })

  const edges: MermaidEdge[] = diagram.transitions.map(t => ({
    id: t.id,
    from: t.from,
    to: t.to,
    style: t.isNoteLink ? "dotted" : "solid",
    startHead: "none",
    endHead: t.isNoteLink ? "none" : "arrow",
    label: t.label,
  }))

  const subgraphs: MermaidSubgraph[] = diagram.composites.map(c => ({
    id: c.id,
    title: c.title,
    parentId: c.parentId,
    direction: c.direction,
  }))

  return {
    kind: "flowchart",
    direction: diagram.direction,
    nodes,
    edges,
    subgraphs,
    classDefs: diagram.classDefs,
  }
}
