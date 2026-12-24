export type DiffLineKind = "context" | "added" | "removed"

export interface DiffInlineRange {
  readonly start: number
  readonly end: number
}

export interface DiffLine {
  readonly kind: DiffLineKind
  readonly oldLine?: number
  readonly newLine?: number
  readonly text: string
  readonly highlights?: readonly DiffInlineRange[]
}

export interface DiffStats {
  readonly additions: number
  readonly deletions: number
  readonly unchanged: number
}

export interface LineDiffResult {
  readonly lines: readonly DiffLine[]
  readonly stats: DiffStats
}

export interface SplitDiffRow {
  readonly left?: DiffLine
  readonly right?: DiffLine
}

export type CollapsedDiffEntry<T> =
  | { readonly kind: "row"; readonly row: T; readonly index: number }
  | {
    readonly kind: "fold"
    readonly id: number
    readonly hiddenCount: number
    readonly rows: readonly T[]
  }

function splitLines(source: string): string[] {
  if (source.length === 0) return []
  const normalized = source.replace(/\r\n/g, "\n").replace(/\r/g, "\n")
  const lines = normalized.split("\n")
  // Preserve meaningful trailing empty lines only when source is solely newlines or explicit blank lines
  if (lines.length > 1 && lines[lines.length - 1] === "") {
    lines.pop()
  }
  return lines
}

type RawOp = { readonly kind: DiffLineKind; readonly text: string }

const MAX_MYERS_D = 1200

/** Myers O((N+M)D) shortest edit script for arrays of strings, with a safe bounded fallback for huge inputs. */
function myersDiff(a: readonly string[], b: readonly string[]): RawOp[] {
  const n = a.length
  const m = b.length
  if (n === 0) return b.map(text => ({ kind: "added", text }))
  if (m === 0) return a.map(text => ({ kind: "removed", text }))

  // Trim identical prefix and suffix first for fast common-case edits
  let prefix = 0
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++
  let suffix = 0
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) suffix++

  const midA = a.slice(prefix, n - suffix)
  const midB = b.slice(prefix, m - suffix)
  const midOps = myersCore(midA, midB)

  const out: RawOp[] = []
  for (let i = 0; i < prefix; i++) out.push({ kind: "context", text: a[i] })
  for (let i = 0; i < midOps.length; i++) out.push(midOps[i])
  for (let i = n - suffix; i < n; i++) out.push({ kind: "context", text: a[i] })
  return out
}

function myersCore(a: readonly string[], b: readonly string[]): RawOp[] {
  const n = a.length
  const m = b.length
  if (n === 0) return b.map(text => ({ kind: "added", text }))
  if (m === 0) return a.map(text => ({ kind: "removed", text }))

  const maxD = Math.min(n + m, MAX_MYERS_D)
  const offset = maxD
  const v = new Int32Array(maxD * 2 + 1)
  const trace: Int32Array[] = []

  let foundD = -1
  for (let d = 0; d <= maxD; d++) {
    trace.push(v.slice())
    for (let k = -d; k <= d; k += 2) {
      const idx = k + offset
      let x: number
      if (k === -d || (k !== d && v[idx - 1] < v[idx + 1])) {
        x = v[idx + 1]
      } else {
        x = v[idx - 1] + 1
      }
      let y = x - k
      while (x < n && y < m && a[x] === b[y]) {
        x++
        y++
      }
      v[idx] = x
      if (x >= n && y >= m) {
        foundD = d
        break
      }
    }
    if (foundD >= 0) break
  }

  if (foundD < 0) {
    // Bounded fallback when diff distance exceeds MAX_MYERS_D: emit deletions then additions.
    const fallback: RawOp[] = []
    for (let i = 0; i < n; i++) fallback.push({ kind: "removed", text: a[i] })
    for (let j = 0; j < m; j++) fallback.push({ kind: "added", text: b[j] })
    return fallback
  }

  const ops: RawOp[] = []
  let x = n
  let y = m
  for (let d = foundD; d > 0; d--) {
    const prevV = trace[d]
    const k = x - y
    let prevK: number
    if (k === -d || (k !== d && prevV[k - 1 + offset] < prevV[k + 1 + offset])) {
      prevK = k + 1
    } else {
      prevK = k - 1
    }
    const prevX = prevV[prevK + offset]
    const prevY = prevX - prevK

    while (x > prevX && y > prevY) {
      x--
      y--
      ops.push({ kind: "context", text: a[x] })
    }
    if (x === prevX) {
      y--
      ops.push({ kind: "added", text: b[y] })
    } else {
      x--
      ops.push({ kind: "removed", text: a[x] })
    }
  }
  while (x > 0 && y > 0) {
    x--
    y--
    ops.push({ kind: "context", text: a[x] })
  }
  ops.reverse()
  return ops
}

function tokenizeWords(line: string): string[] {
  const tokens: string[] = []
  const pattern = /[\p{L}\p{N}_]+|\s+|[^\p{L}\p{N}_\s]/gu
  for (const match of line.matchAll(pattern)) {
    tokens.push(match[0])
  }
  return tokens
}

function pushRange(ranges: DiffInlineRange[], start: number, end: number): void {
  if (end <= start) return
  const prev = ranges[ranges.length - 1]
  if (prev && prev.end === start) {
    ranges[ranges.length - 1] = { start: prev.start, end }
  } else {
    ranges.push({ start, end })
  }
}

/** Compute word-level inline diff highlight ranges for a paired removed/added line. */
export function computeInlineDiff(
  oldLine: string,
  newLine: string,
): { readonly oldHighlights: readonly DiffInlineRange[]; readonly newHighlights: readonly DiffInlineRange[] } {
  if (!oldLine || !newLine || oldLine === newLine) {
    return { oldHighlights: [], newHighlights: [] }
  }
  // Skip expensive word diff on extremely long minified lines
  if (oldLine.length > 1000 || newLine.length > 1000) {
    return { oldHighlights: [], newHighlights: [] }
  }
  const a = tokenizeWords(oldLine)
  const b = tokenizeWords(newLine)
  const ops = myersDiff(a, b)
  const oldHighlights: DiffInlineRange[] = []
  const newHighlights: DiffInlineRange[] = []
  let oldPos = 0
  let newPos = 0
  let changedChars = 0
  for (const op of ops) {
    const len = op.text.length
    if (op.kind === "context") {
      oldPos += len
      newPos += len
    } else if (op.kind === "removed") {
      pushRange(oldHighlights, oldPos, oldPos + len)
      oldPos += len
      changedChars += len
    } else {
      pushRange(newHighlights, newPos, newPos + len)
      newPos += len
      changedChars += len
    }
  }
  // If almost the entire line changed (>85%), skip noisy full-line inline highlights.
  const total = oldLine.length + newLine.length
  if (total > 0 && changedChars / total > 0.85) {
    return { oldHighlights: [], newHighlights: [] }
  }
  return { oldHighlights, newHighlights }
}

/** Compute a line-by-line diff with 1-based line numbers, summary stats, and optional inline word highlights. */
export function computeLineDiff(original: string, modified: string, inlineDiff = true): LineDiffResult {
  const a = splitLines(original)
  const b = splitLines(modified)
  const raw = myersDiff(a, b)

  const lines: DiffLine[] = []
  let oldNo = 1
  let newNo = 1
  let additions = 0
  let deletions = 0
  let unchanged = 0

  for (const op of raw) {
    if (op.kind === "context") {
      lines.push({ kind: "context", oldLine: oldNo++, newLine: newNo++, text: op.text })
      unchanged++
    } else if (op.kind === "removed") {
      lines.push({ kind: "removed", oldLine: oldNo++, text: op.text })
      deletions++
    } else {
      lines.push({ kind: "added", newLine: newNo++, text: op.text })
      additions++
    }
  }

  if (inlineDiff) {
    let i = 0
    while (i < lines.length) {
      if (lines[i].kind !== "removed") {
        i++
        continue
      }
      const remStart = i
      while (i < lines.length && lines[i].kind === "removed") i++
      const remEnd = i
      const addStart = i
      while (i < lines.length && lines[i].kind === "added") i++
      const addEnd = i
      const pairCount = Math.min(remEnd - remStart, addEnd - addStart)
      for (let p = 0; p < pairCount; p++) {
        const rem = lines[remStart + p]
        const add = lines[addStart + p]
        const { oldHighlights, newHighlights } = computeInlineDiff(rem.text, add.text)
        if (oldHighlights.length > 0) lines[remStart + p] = { ...rem, highlights: oldHighlights }
        if (newHighlights.length > 0) lines[addStart + p] = { ...add, highlights: newHighlights }
      }
    }
  }

  return { lines, stats: { additions, deletions, unchanged } }
}

/** Pair unified diff lines into aligned left/right rows for split diff view. */
export function buildSplitDiffRows(lines: readonly DiffLine[]): readonly SplitDiffRow[] {
  const rows: SplitDiffRow[] = []
  let i = 0
  while (i < lines.length) {
    const current = lines[i]
    if (current.kind === "context") {
      rows.push({ left: current, right: current })
      i++
      continue
    }
    const removed: DiffLine[] = []
    const added: DiffLine[] = []
    while (i < lines.length && lines[i].kind === "removed") {
      removed.push(lines[i])
      i++
    }
    while (i < lines.length && lines[i].kind === "added") {
      added.push(lines[i])
      i++
    }
    const count = Math.max(removed.length, added.length)
    for (let k = 0; k < count; k++) {
      rows.push({ left: removed[k], right: added[k] })
    }
  }
  return rows
}

/** Collapse long unchanged context runs into expandable fold entries. */
export function collapseDiffRows<T>(
  rows: readonly T[],
  isChanged: (row: T) => boolean,
  contextLines: number,
  expandedFolds: ReadonlySet<number>,
): readonly CollapsedDiffEntry<T>[] {
  if (!Number.isFinite(contextLines) || contextLines < 0 || rows.length === 0) {
    return rows.map((row, index) => ({ kind: "row", row, index }))
  }
  const visible = new Uint8Array(rows.length)
  let anyChanged = false
  for (let i = 0; i < rows.length; i++) {
    if (!isChanged(rows[i])) continue
    anyChanged = true
    const from = Math.max(0, i - contextLines)
    const to = Math.min(rows.length - 1, i + contextLines)
    for (let j = from; j <= to; j++) visible[j] = 1
  }
  if (!anyChanged) {
    // When both documents are identical, show all lines (up to full list) without hiding everything.
    return rows.map((row, index) => ({ kind: "row", row, index }))
  }

  const out: CollapsedDiffEntry<T>[] = []
  let foldId = 0
  let i = 0
  while (i < rows.length) {
    if (visible[i]) {
      out.push({ kind: "row", row: rows[i], index: i })
      i++
      continue
    }
    const start = i
    while (i < rows.length && !visible[i]) i++
    const hidden = rows.slice(start, i)
    const id = ++foldId
    if (hidden.length <= 2 || expandedFolds.has(id)) {
      for (let j = start; j < i; j++) out.push({ kind: "row", row: rows[j], index: j })
    } else {
      out.push({ kind: "fold", id, hiddenCount: hidden.length, rows: hidden })
    }
  }
  return out
}
