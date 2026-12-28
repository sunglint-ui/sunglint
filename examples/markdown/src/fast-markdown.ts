import type { MarkdownBlock, MarkdownDocument, MarkdownInline, MarkdownMathBlock } from "@sunglint/components/markdown/parser"
import { splitAutolinksInText } from "./autolinks"

/**
 * A line scanner for the large files this example opens. It covers the Markdown the example draws, not all of
 * CommonMark: `parseMarkdown` is the exact parser.
 */

type Block = MarkdownBlock
type ParagraphBlock = Extract<Block, { type: "paragraph" }>
type Inline = MarkdownInline
type HeadingBlock = Extract<Block, { type: "heading" }>
type CodeBlock = Extract<Block, { type: "code" }>
type BlockquoteBlock = Extract<Block, { type: "blockquote" }>
type ListBlock = Extract<Block, { type: "list" }>
type ListItemBlock = ListBlock["children"][number]
type TableBlock = Extract<Block, { type: "table" }>
type TableRowBlock = TableBlock["children"][number]
type TableCellBlock = TableRowBlock["children"][number]
type ThematicBreakBlock = Extract<Block, { type: "thematicBreak" }>
type DefinitionBlock = Extract<Block, { type: "definition" }>
type AlignType = TableBlock["align"] extends (infer T)[] | null | undefined ? T : never

interface LineInfo {
  readonly start: number
  readonly end: number // excludes \r?\n
  readonly next: number // start of next line
  readonly lineNum: number // 1-based
}

function makePos(startLine: number, startOffset: number, endLine: number, endOffset: number) {
  return {
    start: { line: startLine, column: 1, offset: startOffset },
    end: { line: endLine, column: Math.max(1, endOffset - startOffset + 1), offset: endOffset },
  }
}

function scanLines(source: string, baseLine: number): LineInfo[] {
  const lines: LineInfo[] = []
  const len = source.length
  let pos = 0
  let lineNum = baseLine
  while (pos < len) {
    const nl = source.indexOf("\n", pos)
    if (nl === -1) {
      const end = len > pos && source.charCodeAt(len - 1) === 13 ? len - 1 : len
      lines.push({ start: pos, end, next: len, lineNum: lineNum++ })
      break
    }
    const end = nl > pos && source.charCodeAt(nl - 1) === 13 ? nl - 1 : nl
    lines.push({ start: pos, end, next: nl + 1, lineNum: lineNum++ })
    pos = nl + 1
  }
  return lines
}

function skipSpaces(source: string, from: number, end: number, max = Infinity): number {
  let i = from
  let count = 0
  while (i < end && count < max && source.charCodeAt(i) === 32) {
    i++
    count++
  }
  return i
}

function indentOf(source: string, start: number, end: number): number {
  return skipSpaces(source, start, end) - start
}

function isBlankRange(source: string, start: number, end: number): boolean {
  for (let i = start; i < end; i++) {
    const c = source.charCodeAt(i)
    if (c !== 32 && c !== 9) return false
  }
  return true
}

function isThematicBreakRange(source: string, start: number, end: number): boolean {
  const p = skipSpaces(source, start, end, 3)
  if (p >= end) return false
  const marker = source.charCodeAt(p)
  if (marker !== 45 && marker !== 42 && marker !== 95) return false // - * _
  let count = 0
  for (let i = p; i < end; i++) {
    const c = source.charCodeAt(i)
    if (c === marker) count++
    else if (c !== 32 && c !== 9) return false
  }
  return count >= 3
}

function matchFenceOpen(
  source: string,
  start: number,
  end: number,
): { char: number; len: number; infoStart: number; indent: number } | null {
  const p = skipSpaces(source, start, end, 3)
  if (p + 2 >= end) return null
  const ch = source.charCodeAt(p)
  if (ch !== 96 && ch !== 126) return null // ` or ~
  let i = p
  while (i < end && source.charCodeAt(i) === ch) i++
  const len = i - p
  if (len < 3) return null
  if (ch === 96) {
    // Backtick fence info string must not contain backticks.
    for (let j = i; j < end; j++) {
      if (source.charCodeAt(j) === 96) return null
    }
  }
  return { char: ch, len, infoStart: i, indent: p - start }
}

function isFenceClose(source: string, start: number, end: number, char: number, minLen: number): boolean {
  const p = skipSpaces(source, start, end, 3)
  let i = p
  while (i < end && source.charCodeAt(i) === char) i++
  if (i - p < minLen) return false
  for (let j = i; j < end; j++) {
    const c = source.charCodeAt(j)
    if (c !== 32 && c !== 9) return false
  }
  return true
}

function matchMathFenceOpen(
  source: string,
  start: number,
  end: number,
): { len: number; contentStart: number; singleLineEnd: number; indent: number } | null {
  const p = skipSpaces(source, start, end, 3)
  if (p + 1 >= end || source.charCodeAt(p) !== 36) return null // $
  let i = p
  while (i < end && source.charCodeAt(i) === 36) i++
  const len = i - p
  if (len < 2) return null
  const contentStart = i
  // Check for single-line `$$ ... $$` (trailing spaces allowed).
  let trailEnd = end
  while (trailEnd > contentStart && (source.charCodeAt(trailEnd - 1) === 32 || source.charCodeAt(trailEnd - 1) === 9)) {
    trailEnd--
  }
  let closeStart = trailEnd
  while (closeStart > contentStart && source.charCodeAt(closeStart - 1) === 36) closeStart--
  const singleLineEnd = trailEnd - closeStart >= len && closeStart > contentStart ? closeStart : -1
  return { len, contentStart, singleLineEnd, indent: p - start }
}

function isMathFenceClose(source: string, start: number, end: number, minLen: number): boolean {
  const p = skipSpaces(source, start, end, 3)
  let i = p
  while (i < end && source.charCodeAt(i) === 36) i++
  if (i - p < minLen) return false
  for (let j = i; j < end; j++) {
    const c = source.charCodeAt(j)
    if (c !== 32 && c !== 9) return false
  }
  return true
}

function matchAtxHeading(
  source: string,
  start: number,
  end: number,
): { depth: 1 | 2 | 3 | 4 | 5 | 6; textStart: number; textEnd: number } | null {
  const p = skipSpaces(source, start, end, 3)
  if (p >= end || source.charCodeAt(p) !== 35) return null // #
  let i = p
  while (i < end && source.charCodeAt(i) === 35) i++
  const depth = i - p
  if (depth < 1 || depth > 6) return null
  if (i < end && source.charCodeAt(i) !== 32 && source.charCodeAt(i) !== 9) return null
  let textStart = i
  while (textStart < end && (source.charCodeAt(textStart) === 32 || source.charCodeAt(textStart) === 9)) textStart++
  let textEnd = end
  while (textEnd > textStart && (source.charCodeAt(textEnd - 1) === 32 || source.charCodeAt(textEnd - 1) === 9)) textEnd--
  // Strip optional closing ### sequence preceded by whitespace
  let hashEnd = textEnd
  while (hashEnd > textStart && source.charCodeAt(hashEnd - 1) === 35) hashEnd--
  if (hashEnd < textEnd && (hashEnd === textStart || source.charCodeAt(hashEnd - 1) === 32 || source.charCodeAt(hashEnd - 1) === 9)) {
    textEnd = hashEnd
    while (textEnd > textStart && (source.charCodeAt(textEnd - 1) === 32 || source.charCodeAt(textEnd - 1) === 9)) textEnd--
  }
  return { depth: depth as 1 | 2 | 3 | 4 | 5 | 6, textStart, textEnd }
}

function matchListMarker(
  source: string,
  start: number,
  end: number,
): { ordered: boolean; startNum: number; markerChar: number; contentStart: number; indent: number } | null {
  let indent = 0
  let p = start
  while (p < end && source.charCodeAt(p) === 32) {
    indent++
    p++
  }
  if (p >= end) return null
  const ch = source.charCodeAt(p)
  if (ch === 45 || ch === 42 || ch === 43) {
    // - * +
    const next = p + 1
    if (next < end && source.charCodeAt(next) !== 32 && source.charCodeAt(next) !== 9) return null
    let contentStart = next
    if (contentStart < end && (source.charCodeAt(contentStart) === 32 || source.charCodeAt(contentStart) === 9)) {
      contentStart++
    }
    return { ordered: false, startNum: 1, markerChar: ch, contentStart, indent }
  }
  if (ch >= 48 && ch <= 57) {
    let i = p
    let digits = 0
    while (i < end && digits < 9) {
      const d = source.charCodeAt(i)
      if (d < 48 || d > 57) break
      i++
      digits++
    }
    if (i < end && (source.charCodeAt(i) === 46 || source.charCodeAt(i) === 41)) {
      const delim = source.charCodeAt(i)
      const next = i + 1
      if (next < end && source.charCodeAt(next) !== 32 && source.charCodeAt(next) !== 9) return null
      let contentStart = next
      if (contentStart < end && (source.charCodeAt(contentStart) === 32 || source.charCodeAt(contentStart) === 9)) {
        contentStart++
      }
      return {
        ordered: true,
        startNum: Number(source.slice(p, i)),
        markerChar: delim,
        contentStart,
        indent,
      }
    }
  }
  return null
}

function parseTableAlignRow(line: string): AlignType[] | null {
  const trimmed = line.trim()
  if (!trimmed.includes("-") || !trimmed.includes("|")) return null
  let inner = trimmed
  if (inner.startsWith("|")) inner = inner.slice(1)
  if (inner.endsWith("|")) inner = inner.slice(0, -1)
  const parts = inner.split("|")
  if (parts.length === 0) return null
  const aligns: AlignType[] = []
  for (let i = 0; i < parts.length; i++) {
    const cell = parts[i].trim()
    if (cell.length === 0) return null
    const left = cell.charCodeAt(0) === 58 // :
    const right = cell.charCodeAt(cell.length - 1) === 58
    const dashStart = left ? 1 : 0
    const dashEnd = right ? cell.length - 1 : cell.length
    if (dashEnd <= dashStart) return null
    for (let j = dashStart; j < dashEnd; j++) {
      if (cell.charCodeAt(j) !== 45) return null
    }
    aligns.push(left && right ? "center" : left ? "left" : right ? "right" : null)
  }
  return aligns
}

function splitTableCells(line: string): string[] {
  let trimmed = line.trim()
  if (trimmed.startsWith("|")) trimmed = trimmed.slice(1)
  if (trimmed.endsWith("|") && !trimmed.endsWith("\\|")) trimmed = trimmed.slice(0, -1)
  const cells: string[] = []
  let start = 0
  let inCode = false
  for (let i = 0; i < trimmed.length; i++) {
    const c = trimmed.charCodeAt(i)
    if (c === 92 && i + 1 < trimmed.length) {
      i++
      continue
    }
    if (c === 96) {
      inCode = !inCode
      continue
    }
    if (c === 124 && !inCode) {
      cells.push(trimmed.slice(start, i).trim())
      start = i + 1
    }
  }
  cells.push(trimmed.slice(start).trim())
  return cells
}

function matchDefinitionLine(line: string): { identifier: string; url: string; title?: string } | null {
  const m = /^[ ]{0,3}\[([^\]]+)\]:[ \t]*(\S+)(?:[ \t]+(?:"([^"]*)"|'([^']*)'|\(([^)]*)\)))?[ \t]*$/.exec(line)
  if (!m) return null
  const identifier = m[1].trim().toLowerCase().replace(/\s+/g, " ")
  if (!identifier) return null
  let url = m[2]
  if (url.startsWith("<") && url.endsWith(">")) url = url.slice(1, -1)
  const title = m[3] ?? m[4] ?? m[5]
  return { identifier, url, title }
}

/** Index of the closing character of every open one, in one pass. Escaped characters do not count. */
function matchPairs(text: string, open: number, close: number): Map<number, number> {
  const pairs = new Map<number, number>(), stack: number[] = []
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    if (c === 92) i++
    else if (c === open) stack.push(i)
    else if (c === close && stack.length > 0) pairs.set(stack.pop()!, i)
  }
  return pairs
}

/**
 * Fast O(N) inline parser supporting CommonMark/GFM syntax rendered by `LazyMarkdownView`:
 * inlineCode, strong, emphasis, link, linkReference, image, imageReference, escapes, hard breaks.
 */
export function parseInlinesFast(text: string): Inline[] {
  const len = text.length
  if (len === 0) return []

  // Fast path: scan for any special inline trigger characters before allocating anything.
  let hasSpecial = false
  for (let i = 0; i < len; i++) {
    const c = text.charCodeAt(i)
    if (c === 96 || c === 42 || c === 95 || c === 91 || c === 33 || c === 92 || c === 10 || c === 60 || c === 36 || c === 126) {
      hasSpecial = true
      break
    }
  }
  if (!hasSpecial) {
    const auto = splitAutolinksInText(text)
    return auto ?? [{ type: "text", value: text } as Inline]
  }

  const out: Inline[] = []
  let plainStart = 0
  let i = 0
  // A delimiter without an end further on has none for later openers either, so each kind is searched for once.
  const unclosed = new Set<string>()
  let brackets: Map<number, number> | undefined
  let parens: Map<number, number> | undefined

  const flushPlain = (end: number) => {
    if (end <= plainStart) return
    const slice = text.slice(plainStart, end)
    const auto = splitAutolinksInText(slice)
    if (auto) {
      for (let k = 0; k < auto.length; k++) {
        const part = auto[k]
        const last = out.length > 0 ? out[out.length - 1] : undefined
        if (part.type === "text" && last && last.type === "text") {
          ;(last as { value: string }).value += part.value
        } else {
          out.push(part)
        }
      }
      plainStart = end
      return
    }
    const last = out.length > 0 ? out[out.length - 1] : undefined
    if (last && last.type === "text") {
      ;(last as { value: string }).value += slice
    } else {
      out.push({ type: "text", value: slice } as Inline)
    }
    plainStart = end
  }

  const pushText = (val: string) => {
    if (!val) return
    const last = out.length > 0 ? out[out.length - 1] : undefined
    if (last && last.type === "text") {
      ;(last as { value: string }).value += val
    } else {
      out.push({ type: "text", value: val } as Inline)
    }
  }

  while (i < len) {
    const c = text.charCodeAt(i)

    // Backslash escape or hard line break `\\\n`
    if (c === 92 && i + 1 < len) {
      const next = text.charCodeAt(i + 1)
      if (next === 10) {
        flushPlain(i)
        out.push({ type: "break" } as Inline)
        i += 2
        plainStart = i
        continue
      }
      if ((next >= 33 && next <= 47) || (next >= 58 && next <= 64) || (next >= 91 && next <= 96) || (next >= 123 && next <= 126)) {
        flushPlain(i)
        pushText(text[i + 1])
        i += 2
        plainStart = i
        continue
      }
      i++
      continue
    }

    // Hard break via two trailing spaces before \n
    if (c === 10 && i >= 2 && text.charCodeAt(i - 1) === 32 && text.charCodeAt(i - 2) === 32) {
      let trimEnd = i - 2
      while (trimEnd > plainStart && text.charCodeAt(trimEnd - 1) === 32) trimEnd--
      flushPlain(trimEnd)
      out.push({ type: "break" } as Inline)
      i++
      plainStart = i
      continue
    }

    // Inline code (`...`)
    if (c === 96) {
      let ticks = 1
      while (i + ticks < len && text.charCodeAt(i + ticks) === 96) ticks++
      const opener = text.slice(i, i + ticks)
      let search = i + ticks
      let closeIdx = -1
      while (search < len) {
        const idx = text.indexOf(opener, search)
        if (idx === -1) break
        const beforeOk = idx === 0 || text.charCodeAt(idx - 1) !== 96
        const afterOk = idx + ticks >= len || text.charCodeAt(idx + ticks) !== 96
        if (beforeOk && afterOk) {
          closeIdx = idx
          break
        }
        search = idx + 1
      }
      if (closeIdx !== -1) {
        flushPlain(i)
        let codeVal = text.slice(i + ticks, closeIdx).replace(/\r?\n/g, " ")
        if (codeVal.length >= 2 && codeVal.startsWith(" ") && codeVal.endsWith(" ") && codeVal.trim().length > 0) {
          codeVal = codeVal.slice(1, -1)
        }
        out.push({ type: "inlineCode", value: codeVal } as Inline)
        i = closeIdx + ticks
        plainStart = i
        continue
      }
      i += ticks
      continue
    }

    // Inline math ($...$ or $$...$$)
    if (c === 36) {
      let openLen = 1
      while (i + openLen < len && text.charCodeAt(i + openLen) === 36) openLen++
      if (openLen <= 2) {
        const startContent = i + openLen
        const firstCh = startContent < len ? text.charCodeAt(startContent) : -1
        const validOpen = firstCh !== -1 && (openLen === 2 || (firstCh !== 32 && firstCh !== 9 && firstCh !== 10 && firstCh !== 13))
        if (validOpen) {
          let j = startContent
          let closeIdx = -1
          while (j < len) {
            const ch = text.charCodeAt(j)
            if (ch === 92 && j + 1 < len) {
              j += 2
              continue
            }
            if (ch === 36) {
              let run = 0
              while (j + run < len && text.charCodeAt(j + run) === 36) run++
              if (run === openLen) {
                const prevCh = text.charCodeAt(j - 1)
                const afterCh = j + run < len ? text.charCodeAt(j + run) : -1
                if (openLen === 1 && (prevCh === 32 || prevCh === 9 || prevCh === 10 || prevCh === 13)) {
                  // Unescaped `$` preceded by whitespace aborts candidate single-dollar math span.
                  break
                }
                const validClose = openLen === 2 || !(afterCh >= 48 && afterCh <= 57)
                if (validClose && j > startContent) {
                  closeIdx = j
                  break
                }
              }
              j += run
              continue
            }
            j++
          }
          if (closeIdx !== -1) {
            flushPlain(i)
            const val = text.slice(startContent, closeIdx).replace(/\r?\n/g, " ").trim()
            out.push({ type: "inlineMath", value: val } as Inline)
            i = closeIdx + openLen
            plainStart = i
            continue
          }
        }
      }
      i += openLen
      continue
    }

    // GFM Strikethrough (~~...~~)
    if (c === 126 && i + 1 < len && text.charCodeAt(i + 1) === 126 && (i + 2 >= len || text.charCodeAt(i + 2) !== 126)) {
      if (!unclosed.has("~~") && i + 2 < len && text.charCodeAt(i + 2) !== 32 && text.charCodeAt(i + 2) !== 9) {
        let search = i + 2
        let close = -1
        while (search < len) {
          const idx = text.indexOf("~~", search)
          if (idx === -1) break
          const nextIsTilde = idx + 2 < len && text.charCodeAt(idx + 2) === 126
          const prevCh = text.charCodeAt(idx - 1)
          if (!nextIsTilde && prevCh !== 32 && prevCh !== 9 && prevCh !== 126 && idx > i + 2) {
            close = idx
            break
          }
          search = idx + 2
        }
        if (close !== -1) {
          flushPlain(i)
          out.push({ type: "delete", children: parseInlinesFast(text.slice(i + 2, close)) } as Inline)
          i = close + 2
          plainStart = i
          continue
        }
        unclosed.add("~~")
      }
      i += 2
      continue
    }

    // Strong (** or __) / Emphasis (* or _)
    if (c === 42 || c === 95) {
      const isDouble = i + 1 < len && text.charCodeAt(i + 1) === c
      if (isDouble) {
        const delim = c === 42 ? "**" : "__"
        let close = unclosed.has(delim) ? -1 : text.indexOf(delim, i + 2)
        if (close < 0) unclosed.add(delim)
        // The outer pair of `***` ends the strong text, the inner one ends an emphasis inside it.
        while (close > i + 2 && text.charCodeAt(close + 2) === c) close++
        if (close > i + 2 && text.charCodeAt(i + 2) !== 32 && text.charCodeAt(close - 1) !== 32) {
          flushPlain(i)
          const inner = text.slice(i + 2, close)
          out.push((inner.length > 2 && inner.charCodeAt(0) === c && inner.charCodeAt(inner.length - 1) === c
            ? { type: "emphasis", children: [{ type: "strong", children: parseInlinesFast(inner.slice(1, -1)) }] }
            : { type: "strong", children: parseInlinesFast(inner) }) as Inline)
          i = close + 2
          plainStart = i
          continue
        }
      } else {
        // Avoid triggering `_` inside snake_case identifiers
        const prevIsWord = c === 95 && i > 0 && /[A-Za-z0-9]/.test(text[i - 1])
        if (!prevIsWord && !unclosed.has(text[i]) && i + 1 < len && text.charCodeAt(i + 1) !== 32 && text.charCodeAt(i + 1) !== c) {
          const chStr = c === 42 ? "*" : "_"
          let search = i + 1
          let close = -1
          while (search < len) {
            const idx = text.indexOf(chStr, search)
            if (idx === -1) break
            const doubled = (idx + 1 < len && text.charCodeAt(idx + 1) === c) || (idx > i + 1 && text.charCodeAt(idx - 1) === c)
            const nextIsWord = c === 95 && idx + 1 < len && /[A-Za-z0-9]/.test(text[idx + 1])
            if (!doubled && !nextIsWord && text.charCodeAt(idx - 1) !== 32 && text.charCodeAt(idx - 1) !== 92) {
              close = idx
              break
            }
            search = idx + 1
          }
          if (close > i + 1) {
            flushPlain(i)
            out.push({ type: "emphasis", children: parseInlinesFast(text.slice(i + 1, close)) } as Inline)
            i = close + 1
            plainStart = i
            continue
          }
          unclosed.add(chStr)
        }
      }
      i++
      continue
    }

    // GFM Footnote reference `[^id]` (not followed by `:` or `(`)
    if (c === 91 && i + 2 < len && text.charCodeAt(i + 1) === 94) {
      let j = i + 2
      while (j < len) {
        const ch = text.charCodeAt(j)
        if (ch === 93 || ch === 32 || ch === 9 || ch === 10 || ch === 13 || ch === 91) break
        j++
      }
      if (j > i + 2 && j < len && text.charCodeAt(j) === 93) {
        const nextAfter = j + 1 < len ? text.charCodeAt(j + 1) : -1
        if (nextAfter !== 58 && nextAfter !== 40) {
          const label = text.slice(i + 2, j)
          flushPlain(i)
          out.push({
            type: "footnoteReference",
            identifier: label.toLowerCase(),
            label,
          } as Inline)
          i = j + 1
          plainStart = i
          continue
        }
      }
    }

    // Image ![alt](url) or Link [text](url) / [text][ref]
    if (c === 91 || (c === 33 && i + 1 < len && text.charCodeAt(i + 1) === 91)) {
      const isImage = c === 33
      const bracketStart = isImage ? i + 1 : i
      const j = (brackets ??= matchPairs(text, 91, 93)).get(bracketStart) ?? -1
      if (j !== -1) {
        const label = text.slice(bracketStart + 1, j)
        const afterBracket = j + 1
        if (afterBracket < len && text.charCodeAt(afterBracket) === 40) {
          // Inline destination (...)
          const k = (parens ??= matchPairs(text, 40, 41)).get(afterBracket) ?? -1
          if (k !== -1) {
            const rawDest = text.slice(afterBracket + 1, k).trim()
            let url = rawDest
            let title: string | undefined
            const spaceIdx = rawDest.search(/[ \t]/)
            if (spaceIdx > 0) {
              url = rawDest.slice(0, spaceIdx)
              const maybeTitle = rawDest.slice(spaceIdx + 1).trim()
              if (
                (maybeTitle.startsWith("\"") && maybeTitle.endsWith("\"")) ||
                (maybeTitle.startsWith("'") && maybeTitle.endsWith("'"))
              ) {
                title = maybeTitle.slice(1, -1)
              }
            }
            if (url.startsWith("<") && url.endsWith(">")) url = url.slice(1, -1)
            flushPlain(i)
            if (isImage) {
              out.push({ type: "image", url, alt: label, ...(title !== undefined ? { title } : {}) } as Inline)
            } else {
              out.push({
                type: "link",
                url,
                ...(title !== undefined ? { title } : {}),
                children: parseInlinesFast(label),
              } as Inline)
            }
            i = k + 1
            plainStart = i
            continue
          }
        } else if (afterBracket < len && text.charCodeAt(afterBracket) === 91) {
          // Reference link/image [label][ref]
          const refEnd = text.indexOf("]", afterBracket + 1)
          if (refEnd !== -1) {
            const rawRef = text.slice(afterBracket + 1, refEnd).trim()
            const identifier = (rawRef || label).trim().toLowerCase().replace(/\s+/g, " ")
            if (identifier) {
              flushPlain(i)
              if (isImage) {
                out.push({ type: "imageReference", identifier, alt: label } as Inline)
              } else {
                out.push({ type: "linkReference", identifier, children: parseInlinesFast(label) } as Inline)
              }
              i = refEnd + 1
              plainStart = i
              continue
            }
          }
        }
      }
      i++
      continue
    }

    // Autolink <https://...> or <mailto:...> or whitelisted inline HTML tag (<br>, <kbd>, <sub>, <sup>, <mark>)
    if (c === 60) {
      const close = text.indexOf(">", i + 1)
      if (close > i + 1 && close - i < 256) {
        const inner = text.slice(i + 1, close)
        if (close > i + 4 && /^(?:https?|mailto):[^\s<>]+$/i.test(inner)) {
          flushPlain(i)
          out.push({
            type: "link",
            url: inner,
            children: [{ type: "text", value: inner } as Inline],
          } as Inline)
          i = close + 1
          plainStart = i
          continue
        }
        if (/^(?:br\s*\/?|\/?(?:kbd|sub|sup|mark))$/i.test(inner.trim())) {
          flushPlain(i)
          out.push({ type: "html", value: text.slice(i, close + 1) } as Inline)
          i = close + 1
          plainStart = i
          continue
        }
      }
      i++
      continue
    }

    i++
  }

  flushPlain(len)
  return out
}

function parseBlocksRange(
  source: string,
  baseOffset: number,
  baseLine: number,
  documentStart = false,
): Block[] {
  const lines = scanLines(source, baseLine)
  const blocks: Block[] = []
  const count = lines.length
  let i = 0

  // 0. Leading YAML frontmatter (`---\n...\n---` strictly at the start of the document)
  if (documentStart && count >= 3) {
    const first = lines[0]
    const firstTrim = source.slice(first.start, first.end).trim()
    if (firstTrim === "---") {
      let closeIdx = -1
      let hasColon = false
      for (let k = 1; k < count; k++) {
        const s = source.slice(lines[k].start, lines[k].end).trim()
        if (s === "---") {
          closeIdx = k
          break
        }
        if (s.includes(":")) hasColon = true
      }
      if (closeIdx > 1 && hasColon) {
        const bodyLines: string[] = []
        for (let k = 1; k < closeIdx; k++) bodyLines.push(source.slice(lines[k].start, lines[k].end))
        blocks.push({
          type: "yaml",
          value: bodyLines.join("\n"),
          position: makePos(first.lineNum, baseOffset + first.start, lines[closeIdx].lineNum, baseOffset + lines[closeIdx].end),
        } as Block)
        i = closeIdx + 1
      }
    }
  }

  while (i < count) {
    const ln = lines[i]
    if (isBlankRange(source, ln.start, ln.end)) {
      i++
      continue
    }

    // 1. Fenced code block
    const fence = matchFenceOpen(source, ln.start, ln.end)
    if (fence) {
      const infoRaw = source.slice(fence.infoStart, ln.end).trim()
      let lang: string | null = null
      let meta: string | null = null
      if (infoRaw.length > 0) {
        const sp = infoRaw.search(/[ \t]/)
        if (sp === -1) lang = infoRaw
        else {
          lang = infoRaw.slice(0, sp)
          meta = infoRaw.slice(sp + 1).trim() || null
        }
      }
      const startLine = ln.lineNum
      const startOffset = baseOffset + ln.start
      i++
      const bodyLines: string[] = []
      let endLine = startLine
      let endOffset = baseOffset + ln.end
      while (i < count) {
        const cur = lines[i]
        endLine = cur.lineNum
        endOffset = baseOffset + cur.end
        if (isFenceClose(source, cur.start, cur.end, fence.char, fence.len)) {
          i++
          break
        }
        const strip = fence.indent > 0 ? skipSpaces(source, cur.start, cur.end, fence.indent) : cur.start
        bodyLines.push(source.slice(strip, cur.end))
        i++
      }
      blocks.push({
        type: "code",
        lang,
        meta,
        value: bodyLines.join("\n"),
        position: makePos(startLine, startOffset, endLine, endOffset),
      } as CodeBlock)
      continue
    }

    // 1b. Display Math block ($$...$$)
    const mathFence = matchMathFenceOpen(source, ln.start, ln.end)
    if (mathFence) {
      const startLine = ln.lineNum
      const startOffset = baseOffset + ln.start
      if (mathFence.singleLineEnd !== -1) {
        const val = source.slice(mathFence.contentStart, mathFence.singleLineEnd).trim()
        blocks.push({
          type: "math",
          value: val,
          position: makePos(startLine, startOffset, startLine, baseOffset + ln.end),
        } as MarkdownMathBlock)
        i++
        continue
      }
      const bodyLines: string[] = []
      const openRest = source.slice(mathFence.contentStart, ln.end).trim()
      if (openRest.length > 0) bodyLines.push(openRest)
      i++
      let endLine = startLine
      let endOffset = baseOffset + ln.end
      while (i < count) {
        const cur = lines[i]
        endLine = cur.lineNum
        endOffset = baseOffset + cur.end
        if (isMathFenceClose(source, cur.start, cur.end, mathFence.len)) {
          i++
          break
        }
        const strip = mathFence.indent > 0 ? skipSpaces(source, cur.start, cur.end, mathFence.indent) : cur.start
        bodyLines.push(source.slice(strip, cur.end))
        i++
      }
      blocks.push({
        type: "math",
        value: bodyLines.join("\n").trim(),
        position: makePos(startLine, startOffset, endLine, endOffset),
      } as MarkdownMathBlock)
      continue
    }

    // 2. ATX Heading
    const heading = matchAtxHeading(source, ln.start, ln.end)
    if (heading) {
      blocks.push({
        type: "heading",
        depth: heading.depth,
        children: parseInlinesFast(source.slice(heading.textStart, heading.textEnd)),
        position: makePos(ln.lineNum, baseOffset + ln.start, ln.lineNum, baseOffset + ln.end),
      } as HeadingBlock)
      i++
      continue
    }

    // 3. Thematic break
    if (isThematicBreakRange(source, ln.start, ln.end)) {
      blocks.push({
        type: "thematicBreak",
        position: makePos(ln.lineNum, baseOffset + ln.start, ln.lineNum, baseOffset + ln.end),
      } as ThematicBreakBlock)
      i++
      continue
    }

    // 4. Blockquote
    const bqLead = skipSpaces(source, ln.start, ln.end, 3)
    if (bqLead < ln.end && source.charCodeAt(bqLead) === 62) {
      const startLine = ln.lineNum
      const startOffset = baseOffset + ln.start
      let endLine = startLine
      let endOffset = baseOffset + ln.end
      const innerLines: string[] = []
      while (i < count) {
        const cur = lines[i]
        if (isBlankRange(source, cur.start, cur.end)) break
        const qPos = skipSpaces(source, cur.start, cur.end, 3)
        if (qPos < cur.end && source.charCodeAt(qPos) === 62) {
          let contentStart = qPos + 1
          if (contentStart < cur.end && source.charCodeAt(contentStart) === 32) contentStart++
          innerLines.push(source.slice(contentStart, cur.end))
          endLine = cur.lineNum
          endOffset = baseOffset + cur.end
          i++
        } else {
          break
        }
      }
      blocks.push({
        type: "blockquote",
        children: parseBlocksRange(innerLines.join("\n"), startOffset, startLine),
        position: makePos(startLine, startOffset, endLine, endOffset),
      } as BlockquoteBlock)
      continue
    }

    // 5. GFM Table (header row + delimiter row)
    if (i + 1 < count) {
      const headerStr = source.slice(ln.start, ln.end)
      if (headerStr.includes("|")) {
        const delimLn = lines[i + 1]
        const align = parseTableAlignRow(source.slice(delimLn.start, delimLn.end))
        if (align) {
          const headerCells = splitTableCells(headerStr)
          if (headerCells.length === align.length) {
            const startLine = ln.lineNum
            const startOffset = baseOffset + ln.start
            const rows: TableRowBlock[] = []
            rows.push({
              type: "tableRow",
              children: headerCells.map(c => ({
                type: "tableCell",
                children: parseInlinesFast(c),
              } as TableCellBlock)),
              position: makePos(ln.lineNum, baseOffset + ln.start, ln.lineNum, baseOffset + ln.end),
            } as TableRowBlock)
            let endLine = delimLn.lineNum
            let endOffset = baseOffset + delimLn.end
            i += 2
            while (i < count) {
              const rowLn = lines[i]
              if (isBlankRange(source, rowLn.start, rowLn.end)) break
              const rowStr = source.slice(rowLn.start, rowLn.end)
              if (!rowStr.includes("|")) break
              const cells = splitTableCells(rowStr)
              const padded: TableCellBlock[] = []
              for (let col = 0; col < align.length; col++) {
                padded.push({
                  type: "tableCell",
                  children: parseInlinesFast(cells[col] ?? ""),
                } as TableCellBlock)
              }
              rows.push({
                type: "tableRow",
                children: padded,
                position: makePos(rowLn.lineNum, baseOffset + rowLn.start, rowLn.lineNum, baseOffset + rowLn.end),
              } as TableRowBlock)
              endLine = rowLn.lineNum
              endOffset = baseOffset + rowLn.end
              i++
            }
            blocks.push({
              type: "table",
              align,
              children: rows,
              position: makePos(startLine, startOffset, endLine, endOffset),
            } as TableBlock)
            continue
          }
        }
      }
    }

    // 6. List (ordered / unordered / GFM task list)
    const firstList = matchListMarker(source, ln.start, ln.end)
    if (firstList && firstList.indent <= 3) {
      const startLine = ln.lineNum
      const startOffset = baseOffset + ln.start
      let endLine = startLine
      let endOffset = baseOffset + ln.end
      const ordered = firstList.ordered
      const startNum = ordered ? firstList.startNum : null
      const listMarkerChar = firstList.markerChar
      const items: ListItemBlock[] = []
      let spread = false

      while (i < count) {
        const cur = lines[i]
        if (isBlankRange(source, cur.start, cur.end)) {
          // Check if another matching list item follows after blank line(s)
          let peek = i + 1
          while (peek < count && isBlankRange(source, lines[peek].start, lines[peek].end)) peek++
          if (peek < count) {
            const nextM = matchListMarker(source, lines[peek].start, lines[peek].end)
            if (nextM && nextM.indent <= 3 && nextM.ordered === ordered && nextM.markerChar === listMarkerChar) {
              spread = true
              i = peek
              continue
            }
          }
          break
        }
        const m = matchListMarker(source, cur.start, cur.end)
        if (!m || m.indent > 3 || m.ordered !== ordered || m.markerChar !== listMarkerChar) break

        const itemStartLine = cur.lineNum
        const itemStartOffset = baseOffset + cur.start
        let itemEndLine = itemStartLine
        let itemEndOffset = baseOffset + cur.end

        let firstText = source.slice(m.contentStart, cur.end)
        let checked: boolean | null = null
        if (firstText.length >= 3 && firstText.charCodeAt(0) === 91 && firstText.charCodeAt(2) === 93) {
          const mark = firstText.charCodeAt(1)
          if (mark === 120 || mark === 88 || mark === 32) {
            if (firstText.length === 3 || firstText.charCodeAt(3) === 32 || firstText.charCodeAt(3) === 9) {
              checked = mark !== 32
              firstText = firstText.slice(4)
            }
          }
        }

        const itemLines: string[] = [firstText]
        const contentIndent = Math.max(2, m.contentStart - cur.start)
        let itemSpread = false
        i++

        while (i < count) {
          const cont = lines[i]
          if (isBlankRange(source, cont.start, cont.end)) {
            // Text after blank lines stays in the item while it is indented to the item's own text.
            let next = i + 1
            while (next < count && isBlankRange(source, lines[next].start, lines[next].end)) next++
            if (next === count || indentOf(source, lines[next].start, lines[next].end) < contentIndent) break
            for (; i < next; i++) itemLines.push("")
            itemSpread = true
            continue
          }
          if (indentOf(source, cont.start, cont.end) < contentIndent && (
            itemSpread || matchListMarker(source, cont.start, cont.end) || matchAtxHeading(source, cont.start, cont.end) ||
            matchFenceOpen(source, cont.start, cont.end) || isThematicBreakRange(source, cont.start, cont.end)
          )) break
          const strip = skipSpaces(source, cont.start, cont.end, contentIndent)
          itemLines.push(source.slice(strip, cont.end))
          itemEndLine = cont.lineNum
          itemEndOffset = baseOffset + cont.end
          i++
        }

        const itemChildren: Block[] = itemLines.length === 1 && !matchListMarker(itemLines[0], 0, itemLines[0].length)
          ? [{
              type: "paragraph",
              children: parseInlinesFast(itemLines[0]),
              position: makePos(itemStartLine, itemStartOffset, itemEndLine, itemEndOffset),
            } as ParagraphBlock]
          : parseBlocksRange(itemLines.join("\n"), itemStartOffset, itemStartLine)

        items.push({
          type: "listItem",
          spread: itemSpread,
          ...(checked !== null ? { checked } : {}),
          children: itemChildren,
          position: makePos(itemStartLine, itemStartOffset, itemEndLine, itemEndOffset),
        } as ListItemBlock)

        endLine = itemEndLine
        endOffset = itemEndOffset
      }

      blocks.push({
        type: "list",
        ordered,
        start: startNum,
        spread,
        children: items,
        position: makePos(startLine, startOffset, endLine, endOffset),
      } as ListBlock)
      continue
    }

    // 7. Footnote Definition `[^id]: ...` or Reference Link Definition `[id]: url`
    const lineStr = source.slice(ln.start, ln.end)
    if (lineStr.indexOf("]:") !== -1) {
      const fnMatch = /^[ ]{0,3}\[\^([^\s\]]+)\]:[ \t]*(.*)$/.exec(lineStr)
      if (fnMatch) {
        const startLine = ln.lineNum
        const startOffset = baseOffset + ln.start
        let endLine = startLine
        let endOffset = baseOffset + ln.end
        const fnLines: string[] = [fnMatch[2]]
        i++
        while (i < count) {
          const cont = lines[i]
          if (isBlankRange(source, cont.start, cont.end)) {
            if (i + 1 < count) {
              const nextLead = source.charCodeAt(lines[i + 1].start)
              if (nextLead === 32 || nextLead === 9) {
                fnLines.push("")
                i++
                continue
              }
            }
            break
          }
          const lead = source.charCodeAt(cont.start)
          if (lead !== 32 && lead !== 9) break
          const strip = skipSpaces(source, cont.start, cont.end, 4)
          fnLines.push(source.slice(strip, cont.end))
          endLine = cont.lineNum
          endOffset = baseOffset + cont.end
          i++
        }
        const label = fnMatch[1]
        blocks.push({
          type: "footnoteDefinition",
          identifier: label.toLowerCase(),
          label,
          children: parseBlocksRange(fnLines.join("\n").trim(), startOffset, startLine),
          position: makePos(startLine, startOffset, endLine, endOffset),
        } as unknown as Block)
        continue
      }
      const def = matchDefinitionLine(lineStr)
      if (def) {
        blocks.push({
          type: "definition",
          identifier: def.identifier,
          label: def.identifier,
          url: def.url,
          title: def.title ?? null,
          position: makePos(ln.lineNum, baseOffset + ln.start, ln.lineNum, baseOffset + ln.end),
        } as DefinitionBlock)
        i++
        continue
      }
    }

    // 7b. HTML block lines for `<details>` / `<summary>` / `</details>`
    const trimmedLine = lineStr.trim()
    if (/^<\/?(?:details|summary)(?:\s[^>]*)?>/i.test(trimmedLine)) {
      const startLine = ln.lineNum
      const startOffset = baseOffset + ln.start
      const htmlLines: string[] = [lineStr]
      let endLine = ln.lineNum
      let endOffset = baseOffset + ln.end
      i++
      while (i < count && !isBlankRange(source, lines[i].start, lines[i].end)) {
        const curStr = source.slice(lines[i].start, lines[i].end)
        htmlLines.push(curStr)
        endLine = lines[i].lineNum
        endOffset = baseOffset + lines[i].end
        i++
        if (/<\/details>\s*$/i.test(curStr.trim())) break
      }
      blocks.push({
        type: "html",
        value: htmlLines.join("\n"),
        position: makePos(startLine, startOffset, endLine, endOffset),
      } as Block)
      continue
    }

    // 8. Paragraph (or Setext heading if next line is === / ---)
    const startLine = ln.lineNum
    const startOffset = baseOffset + ln.start
    const paraLines: string[] = [lineStr]
    let endLine = ln.lineNum
    let endOffset = baseOffset + ln.end
    i++

    let setextDepth: 1 | 2 | null = null
    while (i < count) {
      const cur = lines[i]
      if (isBlankRange(source, cur.start, cur.end)) break
      // Setext underline check (single-line or multi-line paragraph)
      const p = skipSpaces(source, cur.start, cur.end, 3)
      if (p < cur.end) {
        const ch = source.charCodeAt(p)
        if (ch === 61 || ch === 45) {
          let j = p
          while (j < cur.end && source.charCodeAt(j) === ch) j++
          let trail = j
          while (trail < cur.end && (source.charCodeAt(trail) === 32 || source.charCodeAt(trail) === 9)) trail++
          if (trail === cur.end && j - p >= 2) {
            setextDepth = ch === 61 ? 1 : 2
            endLine = cur.lineNum
            endOffset = baseOffset + cur.end
            i++
            break
          }
        }
      }
      if (
        matchAtxHeading(source, cur.start, cur.end) ||
        matchFenceOpen(source, cur.start, cur.end) ||
        matchMathFenceOpen(source, cur.start, cur.end) ||
        isThematicBreakRange(source, cur.start, cur.end) ||
        /^<\/?details(?:\s[^>]*)?>/i.test(source.slice(cur.start, cur.end).trim()) ||
        (skipSpaces(source, cur.start, cur.end, 3) < cur.end && source.charCodeAt(skipSpaces(source, cur.start, cur.end, 3)) === 62) ||
        matchListMarker(source, cur.start, cur.end)
      ) {
        break
      }
      // Stop if next line starts a GFM table
      if (i + 1 < count) {
        const curText = source.slice(cur.start, cur.end)
        if (curText.includes("|") && parseTableAlignRow(source.slice(lines[i + 1].start, lines[i + 1].end))) {
          break
        }
      }
      paraLines.push(source.slice(cur.start, cur.end))
      endLine = cur.lineNum
      endOffset = baseOffset + cur.end
      i++
    }

    const joined = paraLines.length === 1 ? paraLines[0] : paraLines.join("\n")
    if (setextDepth !== null) {
      blocks.push({
        type: "heading",
        depth: setextDepth,
        children: parseInlinesFast(joined.trim()),
        position: makePos(startLine, startOffset, endLine, endOffset),
      } as HeadingBlock)
    } else {
      blocks.push({
        type: "paragraph",
        children: parseInlinesFast(joined),
        position: makePos(startLine, startOffset, endLine, endOffset),
      } as ParagraphBlock)
    }
  }

  return blocks
}

/**
 * Linear-time O(N) Markdown parser producing standard `MarkdownDocument` AST blocks
 * with exact source offsets and line numbers (5 MB parses in ~100–250 ms).
 */
export function parseMarkdownFast(source: string, baseOffset = 0, baseLine = 1): MarkdownDocument {
  return {
    type: "root",
    children: parseBlocksRange(source, baseOffset, baseLine, baseOffset === 0),
  } as MarkdownDocument
}

export interface MarkdownTextEdit {
  readonly start: number
  readonly removedLength: number
  readonly insertedLength: number
}

function countNewlinesInSlice(source: string, start: number, end: number): number {
  let n = 0
  for (let i = start; i < end; i++) {
    if (source.charCodeAt(i) === 10) n++
  }
  return n
}

function shiftPosition(
  pos: MarkdownBlock["position"],
  deltaBytes: number,
  deltaLines: number,
): MarkdownBlock["position"] {
  if (!pos) return pos
  return {
    start: {
      line: pos.start.line + deltaLines,
      column: pos.start.column,
      ...(pos.start.offset !== undefined ? { offset: pos.start.offset + deltaBytes } : undefined),
    },
    end: {
      line: pos.end.line + deltaLines,
      column: pos.end.column,
      ...(pos.end.offset !== undefined ? { offset: pos.end.offset + deltaBytes } : undefined),
    },
  }
}

function shiftBlockPosition(block: MarkdownBlock, deltaBytes: number, deltaLines: number): MarkdownBlock {
  const position = shiftPosition(block.position, deltaBytes, deltaLines)
  if (block.type === "list" || block.type === "blockquote" || block.type === "listItem" || block.type === "footnoteDefinition") {
    return {
      ...block,
      position,
      children: (block.children as readonly MarkdownBlock[]).map(child => shiftBlockPosition(child, deltaBytes, deltaLines)),
    } as MarkdownBlock
  }
  if (block.type === "table") {
    return {
      ...block,
      position,
      children: block.children.map(row => ({
        ...row,
        position: shiftPosition(row.position, deltaBytes, deltaLines),
      })),
    } as MarkdownBlock
  }
  return { ...block, position } as MarkdownBlock
}

function findBlockIndexAtOffset(blocks: readonly MarkdownBlock[], offset: number): number {
  let lo = 0
  let hi = blocks.length - 1
  let best = 0
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1
    const start = blocks[mid].position?.start.offset ?? 0
    if (start <= offset) {
      best = mid
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  return best
}

function firstLineIs(source: string, text: string): boolean {
  const end = source.indexOf("\n")
  return (end < 0 ? source : source.slice(0, end)).trim() === text
}

/** The shortest replacement that turns one text into the other. */
function editBetween(prev: string, next: string): MarkdownTextEdit {
  const shorter = Math.min(prev.length, next.length)
  let start = 0
  while (start < shorter && prev.charCodeAt(start) === next.charCodeAt(start)) start++
  let prevEnd = prev.length, nextEnd = next.length
  while (prevEnd > start && nextEnd > start && prev.charCodeAt(prevEnd - 1) === next.charCodeAt(nextEnd - 1)) {
    prevEnd--
    nextEnd--
  }
  return { start, removedLength: prevEnd - start, insertedLength: nextEnd - start }
}

/**
 * Parse again after an edit, keeping every block the edit cannot have changed: `prevDoc` must be this parser's result
 * for `prevSource`, and the result always equals `parseMarkdownFast(nextSource)`.
 *
 * Between two top-level blocks the scanner remembers nothing, except that front matter exists only at the start. So:
 * - A block looks at most at the first lines of the block after it. Two blocks before the edit, nothing changes.
 * - Once the scanner starts a block exactly where an old block past the edit started, the rest is the same too.
 */
export function parseMarkdownIncremental(
  prevDoc: MarkdownDocument,
  prevSource: string,
  nextSource: string,
  edit: MarkdownTextEdit = editBetween(prevSource, nextSource),
): MarkdownDocument {
  if (prevSource === nextSource) return prevDoc
  const prev = prevDoc.children, { start, removedLength, insertedLength } = edit
  const deltaBytes = insertedLength - removedLength, editEnd = start + removedLength
  if (prev.length === 0 || start < 0 || removedLength < 0 || insertedLength < 0 || editEnd > prevSource.length ||
      prevSource.length + deltaBytes !== nextSource.length) return parseMarkdownFast(nextSource)

  // 1. Where to start: after the front matter if the edit is, else at the document's start or two blocks back.
  let keep = Math.max(0, findBlockIndexAtOffset(prev, start) - 2)
  let from = keep === 0 ? 0 : prev[keep].position!.start.offset!
  let line = keep === 0 ? 1 : prev[keep].position!.start.line
  // An edit anywhere can turn an opening `---` into front matter, unless that already has its end.
  if (firstLineIs(nextSource, "---") && prev[0].type !== "yaml") return parseMarkdownFast(nextSource)
  if (keep === 0 && prev[0].type === "yaml") {
    const matter = prev[0].position!.end
    const after = prevSource.indexOf("\n", matter.offset!) + 1
    if (after === 0 || start < after) return parseMarkdownFast(nextSource)
    keep = 1
    from = after
    line = matter.line + 1
  }

  // 2. Where to stop: at the first old block past the edit that the scanner starts again, with the block after it read.
  const deltaLines = countNewlinesInSlice(nextSource, start, start + insertedLength) - countNewlinesInSlice(prevSource, start, editEnd)
  let firstAfter = findBlockIndexAtOffset(prev, editEnd)
  while (firstAfter < prev.length && prev[firstAfter].position!.start.offset! < editEnd) firstAfter++
  for (let window = 2; ; window *= 2) {
    const last = firstAfter + window
    const to = last < prev.length ? prev[last].position!.start.offset! + deltaBytes : nextSource.length
    const parsed = parseBlocksRange(nextSource.slice(from, to), from, line, from === 0)
    let old = firstAfter, joined = -1
    for (let i = 0; i < parsed.length && joined < 0; i++) {
      const at = parsed[i].position!.start.offset! - deltaBytes
      while (old < prev.length && prev[old].position!.start.offset! < at) old++
      if (old < prev.length && (old + 1 < last || last >= prev.length) && prev[old].position!.start.offset! === at) joined = i
    }
    if (joined < 0 && last < prev.length) continue
    const out = prev.slice(0, keep).concat(joined < 0 ? parsed : parsed.slice(0, joined))
    if (joined >= 0) {
      const moved = deltaBytes !== 0 || deltaLines !== 0
      for (let i = old; i < prev.length; i++) out.push(moved ? shiftBlockPosition(prev[i], deltaBytes, deltaLines) : prev[i])
    }
    return { type: "root", children: out } as MarkdownDocument
  }
}
