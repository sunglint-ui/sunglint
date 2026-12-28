/**
 * Pure TypeScript state-machine parser, layout engine, and GPU DirectDraw renderer
 * for Mermaid `sequenceDiagram`.
 *
 * Supports:
 * - `participant` and `actor` declarations (with `as` aliases and implicit auto-registration)
 * - `autonumber` and `title` directives
 * - All standard Mermaid arrow styles (`->`, `-->`, `->>`, `-->>`, `-x`, `--x`, `-)`, `--)`, `<<->>`, `<<-->>`)
 * - Activation shorthand (`+` / `-`) and explicit `activate` / `deactivate` blocks (nested depth)
 * - Self-messages rendered as right-hand loops
 * - `Note left of`, `Note right of`, `Note over A`, `Note over A,B`
 * - Nested combined fragments: `loop`, `alt`/`else`, `opt`, `par`/`and`, `critical`/`option`, `break`, `rect`
 *
 * Total & deterministic: never throws on malformed or partial streaming input.
 */

import type { DrawCanvas, PaintColor } from "@sunglint/ui"
import type { TextWidthMeasurer } from "./flowchart-layout"

export type SequenceParticipantKind = "participant" | "actor"
export type SequenceLineStyle = "solid" | "dotted"
export type SequenceArrowKind = "filled" | "open" | "cross" | "async"

export interface SequenceParticipant {
  readonly id: string
  readonly label: string
  readonly kind: SequenceParticipantKind
}

export type SequenceBlockKind = "loop" | "alt" | "opt" | "par" | "critical" | "break" | "rect"

export interface SequenceBlockSection {
  readonly kind: string // "else" | "and" | "option"
  readonly label: string
  readonly statements: readonly SequenceStatement[]
}

export type SequenceStatement =
  | {
    readonly kind: "message"
    readonly from: string
    readonly to: string
    readonly lineStyle: SequenceLineStyle
    readonly arrowKind: SequenceArrowKind
    readonly bidirectional: boolean
    readonly text: string
    readonly number?: number
    readonly activateTarget?: boolean
    readonly deactivateSource?: boolean
  }
  | {
    readonly kind: "activate"
    readonly participant: string
  }
  | {
    readonly kind: "deactivate"
    readonly participant: string
  }
  | {
    readonly kind: "note"
    readonly placement: "left" | "right" | "over"
    readonly participants: readonly string[]
    readonly text: string
  }
  | {
    readonly kind: "block"
    readonly blockKind: SequenceBlockKind
    readonly label: string
    readonly statements: readonly SequenceStatement[]
    readonly sections: readonly SequenceBlockSection[]
  }

export interface MermaidSequenceDiagram {
  readonly kind: "sequence"
  readonly title?: string
  readonly autonumber: boolean
  readonly participants: readonly SequenceParticipant[]
  readonly statements: readonly SequenceStatement[]
}

export type MermaidSequenceParseResult =
  | { readonly ok: true; readonly diagram: MermaidSequenceDiagram }
  | {
    readonly ok: false
    readonly reason: "empty" | "unsupported" | "syntax"
    readonly diagramType?: string
    readonly error: string
    readonly line?: number
  }

function normalizeSeqLabel(raw: string): string {
  return raw
    .trim()
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/\\n/g, "\n")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;|#quot;/g, "\"")
    .replace(/&#39;|&apos;/g, "'")
    .trim()
}

function stripLineComment(rawLine: string): string {
  const idx = rawLine.indexOf("%%")
  return idx >= 0 ? rawLine.slice(0, idx) : rawLine
}

interface ArrowSpec {
  readonly token: string
  readonly lineStyle: SequenceLineStyle
  readonly arrowKind: SequenceArrowKind
  readonly bidirectional: boolean
}

// Ordered longest-first so `-->>` matches before `-->`, etc.
const ARROW_SPECS: readonly ArrowSpec[] = [
  { token: "<<-->>", lineStyle: "dotted", arrowKind: "filled", bidirectional: true },
  { token: "<<->>", lineStyle: "solid", arrowKind: "filled", bidirectional: true },
  { token: "-->>", lineStyle: "dotted", arrowKind: "filled", bidirectional: false },
  { token: "->>", lineStyle: "solid", arrowKind: "filled", bidirectional: false },
  { token: "-->", lineStyle: "dotted", arrowKind: "open", bidirectional: false },
  { token: "->", lineStyle: "solid", arrowKind: "open", bidirectional: false },
  { token: "--x", lineStyle: "dotted", arrowKind: "cross", bidirectional: false },
  { token: "-x", lineStyle: "solid", arrowKind: "cross", bidirectional: false },
  { token: "--)", lineStyle: "dotted", arrowKind: "async", bidirectional: false },
  { token: "-)", lineStyle: "solid", arrowKind: "async", bidirectional: false },
]

interface MutableBlock {
  readonly blockKind: SequenceBlockKind
  readonly label: string
  readonly statements: SequenceStatement[]
  readonly sections: { kind: string; label: string; statements: SequenceStatement[] }[]
  activeList: SequenceStatement[]
}

function parseMessageLine(
  line: string,
): {
  from: string
  to: string
  spec: ArrowSpec
  text: string
  activateTarget: boolean
  deactivateSource: boolean
} | null {
  // Split optional `: message text` (only first colon outside quotes/arrows).
  const colonIdx = line.indexOf(":")
  const head = (colonIdx >= 0 ? line.slice(0, colonIdx) : line).trim()
  const text = colonIdx >= 0 ? normalizeSeqLabel(line.slice(colonIdx + 1)) : ""

  let bestSpec: ArrowSpec | undefined
  let bestPos = -1
  for (let i = 0; i < ARROW_SPECS.length; i++) {
    const spec = ARROW_SPECS[i]
    const idx = head.indexOf(spec.token)
    if (idx > 0 && (bestPos === -1 || idx < bestPos || (idx === bestPos && spec.token.length > bestSpec!.token.length))) {
      bestPos = idx
      bestSpec = spec
    }
  }
  if (!bestSpec || bestPos <= 0) return null

  const from = head.slice(0, bestPos).trim()
  let after = head.slice(bestPos + bestSpec.token.length).trim()
  if (!from || !after) return null

  let activateTarget = false
  let deactivateSource = false
  if (after.startsWith("+")) {
    activateTarget = true
    after = after.slice(1).trim()
  } else if (after.startsWith("-")) {
    deactivateSource = true
    after = after.slice(1).trim()
  }
  if (!after) return null

  return {
    from,
    to: after,
    spec: bestSpec,
    text,
    activateTarget,
    deactivateSource,
  }
}

/** Parse Mermaid `sequenceDiagram` source into a structured AST without throwing. */
export function parseMermaidSequence(source: string): MermaidSequenceParseResult {
  const rawLines = source.replace(/\r\n?/g, "\n").split("\n")

  // Skip leading blanks and optional YAML frontmatter.
  let lineIdx = 0
  while (lineIdx < rawLines.length && stripLineComment(rawLines[lineIdx]).trim() === "") lineIdx++
  if (lineIdx < rawLines.length && rawLines[lineIdx].trim() === "---") {
    let endIdx = lineIdx + 1
    while (endIdx < rawLines.length && rawLines[endIdx].trim() !== "---") endIdx++
    if (endIdx < rawLines.length) lineIdx = endIdx + 1
  }
  while (lineIdx < rawLines.length && stripLineComment(rawLines[lineIdx]).trim() === "") lineIdx++

  if (lineIdx >= rawLines.length) {
    return { ok: false, reason: "empty", error: "Empty Mermaid diagram." }
  }

  const header = stripLineComment(rawLines[lineIdx]).trim()
  if (!/^sequenceDiagram(?:\s|$)/i.test(header)) {
    const firstWord = header.split(/\s+/)[0] || "unknown"
    return {
      ok: false,
      reason: "unsupported",
      diagramType: firstWord,
      error: `Expected sequenceDiagram header, found "${firstWord}".`,
      line: lineIdx + 1,
    }
  }

  let title: string | undefined
  let autonumber = false
  let msgNumber = 0
  const participants: SequenceParticipant[] = []
  const participantIndex = new Map<string, number>()

  const ensureParticipant = (id: string, kind: SequenceParticipantKind = "participant", explicitLabel?: string) => {
    const cleanId = id.trim()
    if (!cleanId) return
    const existingIdx = participantIndex.get(cleanId)
    if (existingIdx !== undefined) {
      if (explicitLabel !== undefined || kind === "actor") {
        const prev = participants[existingIdx]
        participants[existingIdx] = {
          id: prev.id,
          label: explicitLabel !== undefined ? normalizeSeqLabel(explicitLabel) : prev.label,
          kind: kind === "actor" ? "actor" : prev.kind,
        }
      }
      return
    }
    participantIndex.set(cleanId, participants.length)
    participants.push({
      id: cleanId,
      label: explicitLabel !== undefined ? normalizeSeqLabel(explicitLabel) : cleanId,
      kind,
    })
  }

  const rootStatements: SequenceStatement[] = []
  const blockStack: MutableBlock[] = []
  const pushStmt = (stmt: SequenceStatement) => {
    const top = blockStack[blockStack.length - 1]
    if (top) top.activeList.push(stmt)
    else rootStatements.push(stmt)
  }

  for (let i = lineIdx + 1; i < rawLines.length; i++) {
    const line = stripLineComment(rawLines[i]).trim()
    if (!line) continue

    // `autonumber`
    if (/^autonumber$/i.test(line)) {
      autonumber = true
      continue
    }

    // `title ...`
    const titleMatch = /^title(?:\s*:\s*|\s+)(.+)$/i.exec(line)
    if (titleMatch) {
      title = normalizeSeqLabel(titleMatch[1])
      continue
    }

    // `participant` / `actor` (including optional `create`)
    const partMatch = /^(?:create\s+)?(participant|actor)\s+(.+)$/i.exec(line)
    if (partMatch) {
      const kind = partMatch[1].toLowerCase() as SequenceParticipantKind
      const rest = partMatch[2].trim()
      const asMatch = /^(.+?)\s+as\s+(.+)$/i.exec(rest)
      if (asMatch) {
        ensureParticipant(asMatch[1], kind, asMatch[2])
      } else {
        ensureParticipant(rest, kind)
      }
      continue
    }

    // `activate` / `deactivate`
    const actMatch = /^(activate|deactivate)\s+(.+)$/i.exec(line)
    if (actMatch) {
      const target = actMatch[2].trim()
      ensureParticipant(target)
      pushStmt({
        kind: actMatch[1].toLowerCase() as "activate" | "deactivate",
        participant: target,
      })
      continue
    }

    // `Note left of / right of / over ... : text`
    const noteMatch = /^note\s+(left\s+of|right\s+of|over)\s+([^:]+)(?::\s*(.*))?$/i.exec(line)
    if (noteMatch) {
      const placementRaw = noteMatch[1].toLowerCase()
      const placement: "left" | "right" | "over" =
        placementRaw.startsWith("left") ? "left" : placementRaw.startsWith("right") ? "right" : "over"
      const targets = noteMatch[2]
        .split(",")
        .map(s => s.trim())
        .filter(Boolean)
      for (const t of targets) ensureParticipant(t)
      if (targets.length > 0) {
        pushStmt({
          kind: "note",
          placement,
          participants: targets,
          text: normalizeSeqLabel(noteMatch[3] ?? ""),
        })
      }
      continue
    }

    // Combined fragment openers: `loop`, `alt`, `opt`, `par`, `critical`, `break`, `rect`
    const blockOpen = /^(loop|alt|opt|par|critical|break|rect)(?:\s+(.*))?$/i.exec(line)
    if (blockOpen) {
      const blockKind = blockOpen[1].toLowerCase() as SequenceBlockKind
      const label = normalizeSeqLabel(blockOpen[2] ?? "")
      const statements: SequenceStatement[] = []
      blockStack.push({
        blockKind,
        label,
        statements,
        sections: [],
        activeList: statements,
      })
      continue
    }

    // Combined fragment branch dividers: `else`, `and`, `option`
    const branchMatch = /^(else|and|option)(?:\s+(.*))?$/i.exec(line)
    if (branchMatch && blockStack.length > 0) {
      const top = blockStack[blockStack.length - 1]
      const statements: SequenceStatement[] = []
      top.sections.push({
        kind: branchMatch[1].toLowerCase(),
        label: normalizeSeqLabel(branchMatch[2] ?? ""),
        statements,
      })
      top.activeList = statements
      continue
    }

    // `end`
    if (/^end$/i.test(line)) {
      const closed = blockStack.pop()
      if (closed) {
        pushStmt({
          kind: "block",
          blockKind: closed.blockKind,
          label: closed.label,
          statements: closed.statements,
          sections: closed.sections,
        })
      }
      continue
    }

    // Ignore box / destroy / link directives cleanly
    if (/^(?:box|destroy|link|links|properties|details)\b/i.test(line)) {
      continue
    }

    // Message statement
    const msg = parseMessageLine(line)
    if (msg) {
      ensureParticipant(msg.from)
      ensureParticipant(msg.to)
      msgNumber++
      pushStmt({
        kind: "message",
        from: msg.from,
        to: msg.to,
        lineStyle: msg.spec.lineStyle,
        arrowKind: msg.spec.arrowKind,
        bidirectional: msg.spec.bidirectional,
        text: msg.text,
        number: autonumber ? msgNumber : undefined,
        activateTarget: msg.activateTarget || undefined,
        deactivateSource: msg.deactivateSource || undefined,
      })
    }
  }

  // Gracefully flush any unclosed blocks (streaming safety).
  while (blockStack.length > 0) {
    const closed = blockStack.pop()!
    pushStmt({
      kind: "block",
      blockKind: closed.blockKind,
      label: closed.label,
      statements: closed.statements,
      sections: closed.sections,
    })
  }

  if (participants.length === 0 && rootStatements.length === 0) {
    return {
      ok: false,
      reason: "syntax",
      diagramType: "sequenceDiagram",
      error: "Sequence diagram has no participants or messages.",
    }
  }

  return {
    ok: true,
    diagram: {
      kind: "sequence",
      title,
      autonumber,
      participants,
      statements: rootStatements,
    },
  }
}

// ---------------------------------------------------------------------------
// Layout Engine
// ---------------------------------------------------------------------------

export interface LayoutSequenceParticipant {
  readonly id: string
  readonly kind: SequenceParticipantKind
  readonly lines: readonly string[]
  readonly cx: number
  readonly topY: number
  readonly bottomY: number
  readonly width: number
  readonly height: number
  readonly lifelineTop: number
  readonly lifelineBottom: number
}

export interface LayoutSequenceMessage {
  readonly fromIndex: number
  readonly toIndex: number
  readonly fromX: number
  readonly toX: number
  readonly y: number
  readonly loopHeight: number
  readonly selfLoop: boolean
  readonly lineStyle: SequenceLineStyle
  readonly arrowKind: SequenceArrowKind
  readonly bidirectional: boolean
  readonly lines: readonly string[]
  readonly number?: number
  readonly labelX: number
  readonly labelY: number
}

export interface LayoutSequenceActivation {
  readonly participantIndex: number
  readonly depth: number
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface LayoutSequenceNote {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly lines: readonly string[]
}

export interface LayoutSequenceBlock {
  readonly blockKind: SequenceBlockKind
  readonly label: string
  readonly depth: number
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly dividers: readonly { readonly y: number; readonly label: string }[]
}

export interface MermaidSequenceLayout {
  readonly width: number
  readonly height: number
  readonly title?: { readonly text: string; readonly x: number; readonly y: number }
  readonly participants: readonly LayoutSequenceParticipant[]
  readonly messages: readonly LayoutSequenceMessage[]
  readonly activations: readonly LayoutSequenceActivation[]
  readonly notes: readonly LayoutSequenceNote[]
  readonly blocks: readonly LayoutSequenceBlock[]
}

export interface SequenceLayoutOptions {
  readonly fontSize?: number
  readonly fontFamily?: string
  readonly padding?: number
}

function measureLines(
  text: string,
  font: string,
  measureText: TextWidthMeasurer,
): { lines: string[]; maxWidth: number } {
  const lines = text.length > 0 ? text.split("\n") : []
  let maxWidth = 0
  for (let i = 0; i < lines.length; i++) {
    const w = measureText(font, lines[i])
    if (w > maxWidth) maxWidth = w
  }
  return { lines, maxWidth }
}

export function layoutMermaidSequence(
  diagram: MermaidSequenceDiagram,
  measureText: TextWidthMeasurer,
  options: SequenceLayoutOptions = {},
): MermaidSequenceLayout {
  const fontSize = Math.max(10, options.fontSize ?? 13)
  const fontFamily = options.fontFamily ?? "sans-serif"
  const padding = options.padding ?? 24
  const partFont = `600 ${fontSize}px ${fontFamily}`
  const msgFontSize = Math.max(10, fontSize - 1)
  const msgFont = `400 ${msgFontSize}px ${fontFamily}`
  const msgLineH = Math.ceil(msgFontSize * 1.35)
  const partLineH = Math.ceil(fontSize * 1.35)
  const titleFont = `600 ${fontSize + 2}px ${fontFamily}`

  const pCount = diagram.participants.length
  const pIndex = new Map<string, number>()
  const pWidths: number[] = []
  const pLines: string[][] = []
  let headerHeight = 40

  for (let i = 0; i < pCount; i++) {
    const p = diagram.participants[i]
    pIndex.set(p.id, i)
    const measured = measureLines(p.label || p.id, partFont, measureText)
    const lines = measured.lines.length > 0 ? measured.lines : [p.id]
    pLines.push(lines)
    const boxW = Math.max(92, Math.ceil(measured.maxWidth + 28))
    const boxH = p.kind === "actor"
      ? Math.max(54, 34 + lines.length * partLineH + 6)
      : Math.max(38, lines.length * partLineH + 16)
    pWidths.push(boxW)
    if (boxH > headerHeight) headerHeight = boxH
  }

  // Compute minimum center-to-center spacing between adjacent participants.
  const gaps: number[] = Array.from({ length: Math.max(0, pCount - 1) }, (_, i) =>
    Math.max(150, (pWidths[i] + pWidths[i + 1]) * 0.5 + 36),
  )

  let leftOverflow = 0
  let rightOverflow = 0

  const inspectGapRequirements = (stmts: readonly SequenceStatement[]) => {
    for (let i = 0; i < stmts.length; i++) {
      const s = stmts[i]
      if (s.kind === "message") {
        const fi = pIndex.get(s.from) ?? 0
        const ti = pIndex.get(s.to) ?? 0
        const label = s.number !== undefined ? `${s.number}. ${s.text}` : s.text
        const { maxWidth } = measureLines(label, msgFont, measureText)
        if (fi === ti) {
          const needed = Math.max(72, Math.ceil(maxWidth + 68))
          if (fi < gaps.length) {
            if (needed > gaps[fi]) gaps[fi] = needed
          } else {
            rightOverflow = Math.max(rightOverflow, needed)
          }
        } else {
          const lo = Math.min(fi, ti)
          const hi = Math.max(fi, ti)
          const needed = Math.ceil(maxWidth + 52)
          let current = 0
          for (let g = lo; g < hi; g++) current += gaps[g]
          if (needed > current) {
            const extra = Math.ceil((needed - current) / (hi - lo))
            for (let g = lo; g < hi; g++) gaps[g] += extra
          }
        }
      } else if (s.kind === "note") {
        const { maxWidth } = measureLines(s.text, msgFont, measureText)
        const noteW = Math.max(88, Math.ceil(maxWidth + 24))
        const firstIdx = pIndex.get(s.participants[0]) ?? 0
        if (s.placement === "left") {
          if (firstIdx === 0) {
            leftOverflow = Math.max(leftOverflow, noteW + 18)
          } else {
            gaps[firstIdx - 1] = Math.max(gaps[firstIdx - 1], noteW + 44)
          }
        } else if (s.placement === "right") {
          if (firstIdx >= pCount - 1) {
            rightOverflow = Math.max(rightOverflow, noteW + 18)
          } else {
            gaps[firstIdx] = Math.max(gaps[firstIdx], noteW + 44)
          }
        } else if (s.participants.length === 1) {
          const half = Math.ceil(noteW * 0.5)
          if (firstIdx === 0) leftOverflow = Math.max(leftOverflow, Math.max(0, half - pWidths[0] * 0.5 + 8))
          if (firstIdx === pCount - 1) rightOverflow = Math.max(rightOverflow, Math.max(0, half - pWidths[firstIdx] * 0.5 + 8))
        }
      } else if (s.kind === "block") {
        inspectGapRequirements(s.statements)
        for (let k = 0; k < s.sections.length; k++) {
          inspectGapRequirements(s.sections[k].statements)
        }
      }
    }
  }
  inspectGapRequirements(diagram.statements)

  // Compute participant center X coordinates.
  const firstHalf = pCount > 0 ? pWidths[0] * 0.5 : 46
  const centers: number[] = []
  let cursorX = padding + Math.max(firstHalf, leftOverflow) + 12
  for (let i = 0; i < pCount; i++) {
    if (i > 0) cursorX += gaps[i - 1]
    centers.push(Math.round(cursorX))
  }

  const titleHeight = diagram.title ? Math.ceil((fontSize + 2) * 1.6) + 8 : 0
  const headerTopY = padding + titleHeight
  const lifelineTop = headerTopY + headerHeight

  const messages: LayoutSequenceMessage[] = []
  const activations: LayoutSequenceActivation[] = []
  const notes: LayoutSequenceNote[] = []
  const blocks: LayoutSequenceBlock[] = []

  // Per-participant stack of active bar start Y coordinates.
  const activeStacks: number[][] = Array.from({ length: pCount }, () => [])
  const actWidth = 10

  const openActivation = (pi: number, y: number) => {
    if (pi < 0 || pi >= pCount) return
    activeStacks[pi].push(y)
  }

  const closeActivation = (pi: number, y: number) => {
    if (pi < 0 || pi >= pCount) return
    const stack = activeStacks[pi]
    if (stack.length === 0) return
    const depth = stack.length - 1
    const startY = stack.pop()!
    const h = Math.max(18, y - startY)
    activations.push({
      participantIndex: pi,
      depth,
      x: centers[pi] - actWidth * 0.5 + depth * 4,
      y: startY,
      width: actWidth,
      height: h,
    })
  }

  const activeOffsetX = (pi: number, side: -1 | 1): number => {
    const depth = activeStacks[pi]?.length ?? 0
    if (depth === 0) return centers[pi]
    const barX = centers[pi] - actWidth * 0.5 + (depth - 1) * 4
    return side > 0 ? barX + actWidth : barX
  }

  let curY = lifelineTop + 26

  const layoutStmts = (stmts: readonly SequenceStatement[], depth: number): { minX: number; maxX: number } => {
    let minX = pCount > 0 ? centers[0] - pWidths[0] * 0.5 : padding
    let maxX = pCount > 0 ? centers[pCount - 1] + pWidths[pCount - 1] * 0.5 : padding + 120
    let touched = false
    const trackX = (lo: number, hi: number) => {
      if (!touched) {
        minX = lo
        maxX = hi
        touched = true
      } else {
        if (lo < minX) minX = lo
        if (hi > maxX) maxX = hi
      }
    }

    for (let i = 0; i < stmts.length; i++) {
      const s = stmts[i]
      if (s.kind === "activate") {
        openActivation(pIndex.get(s.participant) ?? -1, curY - 6)
      } else if (s.kind === "deactivate") {
        closeActivation(pIndex.get(s.participant) ?? -1, curY - 4)
      } else if (s.kind === "message") {
        const fi = pIndex.get(s.from) ?? 0
        const ti = pIndex.get(s.to) ?? 0
        const display = s.number !== undefined ? `${s.number}. ${s.text}` : s.text
        const { lines, maxWidth } = measureLines(display, msgFont, measureText)
        const textH = Math.max(1, lines.length) * msgLineH

        if (fi === ti) {
          const loopH = Math.max(30, textH + 10)
          const y = curY + 8
          const fromX = activeOffsetX(fi, 1)
          const loopW = 36
          messages.push({
            fromIndex: fi,
            toIndex: ti,
            fromX,
            toX: fromX,
            y,
            loopHeight: loopH,
            selfLoop: true,
            lineStyle: s.lineStyle,
            arrowKind: s.arrowKind,
            bidirectional: s.bidirectional,
            lines,
            number: s.number,
            labelX: fromX + loopW + 8,
            labelY: y + (loopH - textH) * 0.5,
          })
          trackX(centers[fi] - 32, fromX + loopW + 12 + maxWidth)
          if (s.activateTarget) openActivation(ti, y + loopH)
          if (s.deactivateSource) closeActivation(fi, y + loopH)
          curY = y + loopH + 22
        } else {
          const dir: -1 | 1 = ti > fi ? 1 : -1
          const labelTop = curY
          const arrowY = labelTop + (lines.length > 0 ? textH + 6 : 12)
          const fromX = activeOffsetX(fi, dir)
          const toX = activeOffsetX(ti, (dir * -1) as -1 | 1)
          messages.push({
            fromIndex: fi,
            toIndex: ti,
            fromX,
            toX,
            y: arrowY,
            loopHeight: 0,
            selfLoop: false,
            lineStyle: s.lineStyle,
            arrowKind: s.arrowKind,
            bidirectional: s.bidirectional,
            lines,
            number: s.number,
            labelX: (fromX + toX) * 0.5,
            labelY: labelTop,
          })
          trackX(Math.min(centers[fi], centers[ti]) - 28, Math.max(centers[fi], centers[ti]) + 28)
          if (s.activateTarget) openActivation(ti, arrowY)
          if (s.deactivateSource) closeActivation(fi, arrowY)
          curY = arrowY + 24
        }
      } else if (s.kind === "note") {
        const { lines, maxWidth } = measureLines(s.text, msgFont, measureText)
        const noteLines = lines.length > 0 ? lines : [""]
        const noteW = Math.max(84, Math.ceil(maxWidth + 24))
        const noteH = Math.max(28, noteLines.length * msgLineH + 14)
        const firstIdx = pIndex.get(s.participants[0]) ?? 0
        let x: number
        let finalW = noteW
        if (s.placement === "left") {
          x = centers[firstIdx] - 14 - noteW
        } else if (s.placement === "right") {
          x = centers[firstIdx] + 14
        } else if (s.participants.length >= 2) {
          const secondIdx = pIndex.get(s.participants[1]) ?? firstIdx
          const lo = Math.min(centers[firstIdx], centers[secondIdx])
          const hi = Math.max(centers[firstIdx], centers[secondIdx])
          finalW = Math.max(noteW, hi - lo + 56)
          x = (lo + hi) * 0.5 - finalW * 0.5
        } else {
          x = centers[firstIdx] - noteW * 0.5
        }
        notes.push({ x, y: curY, width: finalW, height: noteH, lines: noteLines })
        trackX(x, x + finalW)
        curY += noteH + 18
      } else if (s.kind === "block") {
        const blockTop = curY
        const headerBandH = 26
        curY += headerBandH + 10
        const innerBounds = layoutStmts(s.statements, depth + 1)
        const dividers: { y: number; label: string }[] = []
        let bMinX = innerBounds.minX
        let bMaxX = innerBounds.maxX
        for (let k = 0; k < s.sections.length; k++) {
          const sec = s.sections[k]
          const divY = curY
          dividers.push({ y: divY, label: sec.label ? `[${sec.label}]` : `[${sec.kind}]` })
          curY += 24
          const secBounds = layoutStmts(sec.statements, depth + 1)
          if (secBounds.minX < bMinX) bMinX = secBounds.minX
          if (secBounds.maxX > bMaxX) bMaxX = secBounds.maxX
        }
        curY += 8
        const padX = 14 + Math.max(0, 2 - depth) * 4
        const bx = Math.max(8, bMinX - padX)
        const bw = Math.max(120, bMaxX - bx + padX)
        blocks.push({
          blockKind: s.blockKind,
          label: s.label,
          depth,
          x: bx,
          y: blockTop,
          width: bw,
          height: Math.max(headerBandH + 16, curY - blockTop),
          dividers,
        })
        trackX(bx, bx + bw)
        curY += 16
      }
    }

    return { minX, maxX }
  }

  layoutStmts(diagram.statements, 0)

  const lifelineBottom = Math.max(lifelineTop + 60, curY + 10)

  // Close any activations left open at the end of the diagram.
  for (let pi = 0; pi < pCount; pi++) {
    while (activeStacks[pi].length > 0) {
      closeActivation(pi, lifelineBottom - 8)
    }
  }

  const bottomHeaderY = lifelineBottom
  const layoutParticipants: LayoutSequenceParticipant[] = diagram.participants.map((p, i) => ({
    id: p.id,
    kind: p.kind,
    lines: pLines[i],
    cx: centers[i],
    topY: headerTopY,
    bottomY: bottomHeaderY,
    width: pWidths[i],
    height: headerHeight,
    lifelineTop,
    lifelineBottom,
  }))

  // Compute tight positive bounding width & height.
  let maxRight = padding + 160
  for (let i = 0; i < layoutParticipants.length; i++) {
    const p = layoutParticipants[i]
    maxRight = Math.max(maxRight, p.cx + p.width * 0.5)
  }
  for (let i = 0; i < notes.length; i++) {
    maxRight = Math.max(maxRight, notes[i].x + notes[i].width)
  }
  for (let i = 0; i < blocks.length; i++) {
    maxRight = Math.max(maxRight, blocks[i].x + blocks[i].width)
  }
  if (rightOverflow > 0 && layoutParticipants.length > 0) {
    const last = layoutParticipants[layoutParticipants.length - 1]
    maxRight = Math.max(maxRight, last.cx + rightOverflow)
  }

  const totalWidth = Math.max(200, Math.ceil(maxRight + padding))
  const totalHeight = Math.max(120, Math.ceil(bottomHeaderY + headerHeight + padding))
  const titleObj = diagram.title
    ? {
      text: diagram.title,
      x: totalWidth * 0.5,
      y: padding * 0.5 + 2,
    }
    : undefined

  // Sort blocks outer-first so nested fragments paint over outer frames cleanly.
  blocks.sort((a, b) => a.depth - b.depth)

  return {
    width: totalWidth,
    height: totalHeight,
    title: titleObj,
    participants: layoutParticipants,
    messages,
    activations,
    notes,
    blocks,
  }
}

// ---------------------------------------------------------------------------
// GPU DirectDraw Renderer
// ---------------------------------------------------------------------------

function drawActorIcon(canvas: DrawCanvas, cx: number, topY: number, color: PaintColor): void {
  canvas.drawVector(cx - 14, topY, 28, 30, v => {
    v.beginPath()
    v.circle(14, 7, 5.5)
    v.stroke(color, { width: 1.6 })
    v.beginPath()
    v.moveTo(14, 12.5)
    v.lineTo(14, 21.5)
    v.moveTo(5, 16)
    v.lineTo(23, 16)
    v.moveTo(14, 21.5)
    v.lineTo(7, 29)
    v.moveTo(14, 21.5)
    v.lineTo(21, 29)
    v.stroke(color, { width: 1.6, cap: "round", join: "round" })
  })
}

function drawParticipantBox(
  canvas: DrawCanvas,
  p: LayoutSequenceParticipant,
  y: number,
  font: string,
  lineH: number,
): void {
  if (p.kind === "actor") {
    drawActorIcon(canvas, p.cx, y + 2, "accent")
    const textStartY = y + 34
    for (let l = 0; l < p.lines.length; l++) {
      canvas.fillText(p.lines[l], p.cx, textStartY + l * lineH, {
        font,
        color: "text",
        align: "center",
        lineHeight: lineH,
      })
    }
    return
  }

  const x = p.cx - p.width * 0.5
  canvas.fillRect(x, y, p.width, p.height, "s1", 6)
  canvas.drawVector(x, y, p.width, p.height, v => {
    v.beginPath()
    v.roundedRect(0.75, 0.75, p.width - 1.5, p.height - 1.5, 6)
    v.stroke("controlBorder", { width: 1.5 })
  })
  const startY = y + (p.height - p.lines.length * lineH) * 0.5
  for (let l = 0; l < p.lines.length; l++) {
    canvas.fillText(p.lines[l], p.cx, startY + l * lineH, {
      font,
      color: "text",
      align: "center",
      lineHeight: lineH,
    })
  }
}

function drawSeqArrowHead(
  v: Parameters<Parameters<DrawCanvas["drawVector"]>[4]>[0],
  tipX: number,
  tipY: number,
  dir: -1 | 1,
  kind: SequenceArrowKind,
  color: PaintColor,
): void {
  const len = 9
  const half = 4.5
  const baseX = tipX - dir * len
  if (kind === "filled") {
    v.beginPath()
    v.moveTo(tipX, tipY)
    v.lineTo(baseX, tipY - half)
    v.lineTo(baseX + dir * 2, tipY)
    v.lineTo(baseX, tipY + half)
    v.closePath()
    v.fill(color)
  } else if (kind === "open") {
    v.beginPath()
    v.moveTo(baseX, tipY - half)
    v.lineTo(tipX, tipY)
    v.lineTo(baseX, tipY + half)
    v.stroke(color, { width: 1.5, cap: "round", join: "round" })
  } else if (kind === "async") {
    v.beginPath()
    v.moveTo(baseX, tipY - half)
    v.lineTo(tipX, tipY)
    v.stroke(color, { width: 1.6, cap: "round" })
  } else if (kind === "cross") {
    const r = 4.5
    const cx = tipX - dir * 5
    v.beginPath()
    v.moveTo(cx - r, tipY - r)
    v.lineTo(cx + r, tipY + r)
    v.moveTo(cx + r, tipY - r)
    v.lineTo(cx - r, tipY + r)
    v.stroke(color, { width: 1.6, cap: "round" })
  }
}

/** Paint a laid-out Mermaid `sequenceDiagram` onto a Sunglint GPU `DrawCanvas`. */
export function drawMermaidSequence(
  canvas: DrawCanvas,
  layout: MermaidSequenceLayout,
  fontSize: number,
  fontFamily: string,
): void {
  const partFont = `600 ${fontSize}px ${fontFamily}`
  const partLineH = Math.ceil(fontSize * 1.35)
  const msgFontSize = Math.max(10, fontSize - 1)
  const msgFont = `400 ${msgFontSize}px ${fontFamily}`
  const msgLineH = Math.ceil(msgFontSize * 1.35)
  const badgeFontSize = Math.max(10, fontSize - 2)
  const badgeFont = `700 ${badgeFontSize}px ${fontFamily}`
  const titleFont = `600 ${fontSize + 2}px ${fontFamily}`

  // Pass 0: Optional title.
  if (layout.title) {
    canvas.fillText(layout.title.text, layout.title.x, layout.title.y, {
      font: titleFont,
      color: "text",
      align: "center",
      lineHeight: Math.ceil((fontSize + 2) * 1.4),
    })
  }

  // Pass 1: Combined fragment background frames.
  if (layout.blocks.length > 0) {
    canvas.drawVector(0, 0, layout.width, layout.height, v => {
      for (let i = 0; i < layout.blocks.length; i++) {
        const b = layout.blocks[i]
        const fill: PaintColor = b.blockKind === "rect" ? "accent/8" : "s1/40"
        v.beginPath()
        v.roundedRect(b.x, b.y, b.width, b.height, 6)
        v.fill(fill)
        if (b.blockKind !== "rect") {
          v.stroke("border", { width: 1.25 })
          // Corner pentagon badge for block kind (`loop`, `alt`, `opt`, `par`).
          const tagW = Math.max(46, b.blockKind.length * 8 + 18)
          const tagH = 22
          v.beginPath()
          v.moveTo(b.x, b.y)
          v.lineTo(b.x + tagW, b.y)
          v.lineTo(b.x + tagW, b.y + tagH - 6)
          v.lineTo(b.x + tagW - 7, b.y + tagH)
          v.lineTo(b.x, b.y + tagH)
          v.closePath()
          v.fill("accent/18")
          v.stroke("accent/40", { width: 1 })
        }
        for (let d = 0; d < b.dividers.length; d++) {
          const div = b.dividers[d]
          v.beginPath()
          v.moveTo(b.x, div.y)
          v.lineTo(b.x + b.width, div.y)
          v.stroke("border", { width: 1, dash: [5, 4] })
        }
      }
    })

    for (let i = 0; i < layout.blocks.length; i++) {
      const b = layout.blocks[i]
      if (b.blockKind !== "rect") {
        const tagW = Math.max(46, b.blockKind.length * 8 + 18)
        canvas.fillText(b.blockKind, b.x + 8, b.y + 4, {
          font: badgeFont,
          color: "accent",
          align: "start",
          lineHeight: 16,
        })
        if (b.label) {
          canvas.fillText(`[${b.label}]`, b.x + tagW + 8, b.y + 4, {
            font: msgFont,
            color: "mutedText",
            align: "start",
            lineHeight: 16,
          })
        }
      }
      for (let d = 0; d < b.dividers.length; d++) {
        const div = b.dividers[d]
        canvas.fillText(div.label, b.x + 10, div.y + 4, {
          font: msgFont,
          color: "mutedText",
          align: "start",
          lineHeight: 16,
        })
      }
    }
  }

  // Pass 2: Lifelines (vertical dashed lines).
  if (layout.participants.length > 0) {
    canvas.drawVector(0, 0, layout.width, layout.height, v => {
      for (let i = 0; i < layout.participants.length; i++) {
        const p = layout.participants[i]
        v.beginPath()
        v.moveTo(p.cx, p.lifelineTop)
        v.lineTo(p.cx, p.lifelineBottom)
        v.stroke("border", { width: 1.25, dash: [5, 5] })
      }
    })
  }

  // Pass 3: Activation bars.
  for (let i = 0; i < layout.activations.length; i++) {
    const a = layout.activations[i]
    canvas.fillRect(a.x, a.y, a.width, a.height, "accent/20", 2)
    canvas.drawVector(a.x, a.y, a.width, a.height, v => {
      v.beginPath()
      v.roundedRect(0.5, 0.5, a.width - 1, a.height - 1, 2)
      v.stroke("accent", { width: 1.25 })
    })
  }

  // Pass 4: Messages & arrows.
  if (layout.messages.length > 0) {
    canvas.drawVector(0, 0, layout.width, layout.height, v => {
      for (let i = 0; i < layout.messages.length; i++) {
        const m = layout.messages[i]
        const dash = m.lineStyle === "dotted" ? [5, 4] : undefined
        const color: PaintColor = "text"
        if (m.selfLoop) {
          const loopW = 36
          v.beginPath()
          v.moveTo(m.fromX, m.y)
          v.lineTo(m.fromX + loopW, m.y)
          v.lineTo(m.fromX + loopW, m.y + m.loopHeight)
          v.lineTo(m.toX, m.y + m.loopHeight)
          v.stroke(color, { width: 1.5, cap: "round", join: "round", dash })
          drawSeqArrowHead(v, m.toX, m.y + m.loopHeight, -1, m.arrowKind, color)
        } else {
          const dir: -1 | 1 = m.toX >= m.fromX ? 1 : -1
          v.beginPath()
          v.moveTo(m.fromX, m.y)
          v.lineTo(m.toX, m.y)
          v.stroke(color, { width: 1.5, cap: "round", dash })
          drawSeqArrowHead(v, m.toX, m.y, dir, m.arrowKind, color)
          if (m.bidirectional) {
            drawSeqArrowHead(v, m.fromX, m.y, (dir * -1) as -1 | 1, m.arrowKind, color)
          }
        }
      }
    })

    for (let i = 0; i < layout.messages.length; i++) {
      const m = layout.messages[i]
      for (let l = 0; l < m.lines.length; l++) {
        canvas.fillText(m.lines[l], m.labelX, m.labelY + l * msgLineH, {
          font: msgFont,
          color: "text",
          align: m.selfLoop ? "start" : "center",
          lineHeight: msgLineH,
        })
      }
    }
  }

  // Pass 5: Notes (sticky-note card with subtle corner fold).
  for (let i = 0; i < layout.notes.length; i++) {
    const n = layout.notes[i]
    canvas.fillRect(n.x, n.y, n.width, n.height, "warning/12", 4)
    canvas.drawVector(n.x, n.y, n.width, n.height, v => {
      const fold = 8
      v.beginPath()
      v.moveTo(0.5, 0.5)
      v.lineTo(n.width - fold, 0.5)
      v.lineTo(n.width - 0.5, fold)
      v.lineTo(n.width - 0.5, n.height - 0.5)
      v.lineTo(0.5, n.height - 0.5)
      v.closePath()
      v.stroke("warning/55", { width: 1.25 })
      v.beginPath()
      v.moveTo(n.width - fold, 0.5)
      v.lineTo(n.width - fold, fold)
      v.lineTo(n.width - 0.5, fold)
      v.stroke("warning/55", { width: 1 })
    })
    const startY = n.y + (n.height - n.lines.length * msgLineH) * 0.5
    for (let l = 0; l < n.lines.length; l++) {
      canvas.fillText(n.lines[l], n.x + n.width * 0.5, startY + l * msgLineH, {
        font: msgFont,
        color: "text",
        align: "center",
        lineHeight: msgLineH,
      })
    }
  }

  // Pass 6: Top & bottom participant boxes (painted last so they cap lifelines cleanly).
  for (let i = 0; i < layout.participants.length; i++) {
    const p = layout.participants[i]
    drawParticipantBox(canvas, p, p.topY, partFont, partLineH)
    drawParticipantBox(canvas, p, p.bottomY, partFont, partLineH)
  }
}
