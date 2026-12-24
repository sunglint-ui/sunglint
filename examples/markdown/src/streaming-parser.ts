import type { MarkdownDocument } from "@sunglint/components/markdown/parser"
import type { MarkdownHeading } from "@sunglint/components/markdown/view"
import { parseMarkdownFast } from "./fast-markdown"
import { countMarkdownWords } from "./word-count"

export type MarkdownBlock = MarkdownDocument["children"][number]
type Inline = Extract<MarkdownBlock, { type: "paragraph" }>["children"][number]

export interface StreamParsedSnapshot {
  readonly document: MarkdownDocument
  readonly headings: readonly MarkdownHeading[]
  readonly wordCount: number
  readonly lineCount: number
  readonly parseMs: number
  readonly chunkCount: number
  readonly committedBlockCount: number
}

export interface StreamPushDelta {
  readonly deltaBlocks: readonly MarkdownBlock[]
  readonly deltaHeadings: readonly MarkdownHeading[]
  readonly tailBlocks: readonly MarkdownBlock[]
  readonly tailHeadings: readonly MarkdownHeading[]
  readonly wordCount: number
  readonly lineCount: number
  readonly parseMs: number
  readonly chunkCount: number
  readonly committedBlockCount: number
  readonly hasChanges: boolean
}

/** Upper bound on unfinalized pending buffer so even adversarial inputs (no blank lines / unclosed fence) stay strictly O(N). */
const MAX_PENDING_BYTES = 128 * 1024

function countNewlines(text: string): number {
  let count = 0
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) count++
  }
  return count
}

export function countLines(text: string): number {
  if (!text) return 0
  return countNewlines(text) + 1
}

function inlinePlainText(nodes: readonly Inline[]): string {
  let out = ""
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i]
    switch (node.type) {
      case "text":
      case "inlineCode":
      case "html":
        out += node.value
        break
      case "break":
        out += " "
        break
      case "strong":
      case "emphasis":
      case "link":
      case "linkReference":
        out += inlinePlainText(node.children)
        break
      case "image":
      case "imageReference":
        out += node.alt ?? ""
        break
    }
  }
  return out
}

export function extractHeadingsFromBlocks(
  blocks: readonly MarkdownBlock[],
  baseIndex = 0,
): MarkdownHeading[] {
  const headings: MarkdownHeading[] = []
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i]
    if (block.type !== "heading") continue
    const text = inlinePlainText(block.children).trim()
    if (!text) continue
    const offset = block.position?.start.offset
    headings.push({
      key: offset === undefined ? `heading:index:${baseIndex + i}` : `heading:${offset}`,
      depth: block.depth,
      text,
    })
  }
  return headings
}

/**
 * Split a Markdown buffer into a safely parseable top-level `stable` prefix and an unfinalized `remainder`.
 * Never splits inside an open fenced code block (``` or ~~~) unless `buffer` exceeds `maxPendingBytes`
 * (safety valve guaranteeing O(N) time even on adversarial inputs with unclosed fences or zero blank lines).
 */
export function splitStableMarkdownPrefix(
  buffer: string,
  maxPendingBytes = MAX_PENDING_BYTES,
): { readonly stable: string; readonly remainder: string } {
  const len = buffer.length
  if (len === 0) return { stable: "", remainder: "" }

  let inFence = false
  let fenceChar = 0
  let fenceLen = 0
  let splitIndex = 0

  let lineStart = 0
  while (lineStart < len) {
    let nl = buffer.indexOf("\n", lineStart)
    const hasNewline = nl !== -1
    if (!hasNewline) nl = len
    const lineEnd = nl > lineStart && buffer.charCodeAt(nl - 1) === 13 ? nl - 1 : nl
    const nextLineStart = hasNewline ? nl + 1 : len

    // Skip up to 3 leading spaces
    let p = lineStart
    let sp = 0
    while (p < lineEnd && sp < 3 && buffer.charCodeAt(p) === 32) {
      p++
      sp++
    }

    if (inFence) {
      if (p < lineEnd && buffer.charCodeAt(p) === fenceChar) {
        let j = p
        while (j < lineEnd && buffer.charCodeAt(j) === fenceChar) j++
        if (j - p >= fenceLen) {
          let trailingOnlySpace = true
          for (let k = j; k < lineEnd; k++) {
            const c = buffer.charCodeAt(k)
            if (c !== 32 && c !== 9) {
              trailingOnlySpace = false
              break
            }
          }
          if (trailingOnlySpace) {
            inFence = false
            fenceChar = 0
            fenceLen = 0
          }
        }
      }
    } else {
      // Check blank line
      let blank = true
      for (let k = p; k < lineEnd; k++) {
        const c = buffer.charCodeAt(k)
        if (c !== 32 && c !== 9) {
          blank = false
          break
        }
      }

      if (blank) {
        if (hasNewline && nextLineStart < len) {
          const nextChar = buffer.charCodeAt(nextLineStart)
          const nextIsIndented = nextChar === 9 || (nextChar === 32 && nextLineStart + 1 < len && buffer.charCodeAt(nextLineStart + 1) === 32)
          if (!nextIsIndented) {
            splitIndex = nextLineStart
          }
        }
      } else if (p + 2 < lineEnd) {
        const ch = buffer.charCodeAt(p)
        if (ch === 96 || ch === 126) {
          let j = p
          while (j < lineEnd && buffer.charCodeAt(j) === ch) j++
          if (j - p >= 3) {
            let validFence = true
            if (ch === 96) {
              for (let k = j; k < lineEnd; k++) {
                if (buffer.charCodeAt(k) === 96) {
                  validFence = false
                  break
                }
              }
            }
            if (validFence) {
              inFence = true
              fenceChar = ch
              fenceLen = j - p
            }
          }
        }
      }
    }

    if (!hasNewline) break
    lineStart = nextLineStart
  }

  // O(1) bounded pending buffer safety valve for adversarial inputs
  if (splitIndex <= 0 && len >= maxPendingBytes) {
    const lastNl = buffer.lastIndexOf("\n")
    if (lastNl > 0) splitIndex = lastNl + 1
  }

  if (splitIndex <= 0) return { stable: "", remainder: buffer }
  return {
    stable: buffer.slice(0, splitIndex),
    remainder: buffer.slice(splitIndex),
  }
}

export interface StreamingMarkdownSession {
  /** Append a decoded text chunk, parsing only newly stabilized blocks incrementally in O(chunk). */
  push(chunk: string, includeTailPreview?: boolean): StreamPushDelta
  /** Finalize the stream, committing any buffered tail blocks. */
  finish(): StreamPushDelta
  /** Build a full document snapshot reusing exact committed block references. */
  snapshot(includeTailPreview?: boolean): StreamParsedSnapshot
  /** Total source text accumulated so far. */
  source(): string
}

/**
 * Incremental O(N) streaming Markdown parser session.
 * Parses each completed top-level block slice ONCE using `parseMarkdownFast` with exact
 * `(baseOffset, baseLine)` coordinates so `LazyMarkdownView` preserves keys, object identity,
 * scroll anchor, and text selection across streamed chunks.
 */
export function createStreamingMarkdownSession(): StreamingMarkdownSession {
  const sourceParts: string[] = []
  const committedBlocks: MarkdownBlock[] = []
  const committedHeadings: MarkdownHeading[] = []

  let pendingBuffer = ""
  let committedOffset = 0
  let committedNewlines = 0
  let committedWords = 0
  let totalParseMs = 0
  let chunkCount = 0

  let cachedTailSource = ""
  let cachedTailBlocks: readonly MarkdownBlock[] = []
  let cachedTailHeadings: readonly MarkdownHeading[] = []

  function parseTail(): { blocks: readonly MarkdownBlock[]; headings: readonly MarkdownHeading[] } {
    if (!pendingBuffer) {
      cachedTailSource = ""
      cachedTailBlocks = []
      cachedTailHeadings = []
      return { blocks: cachedTailBlocks, headings: cachedTailHeadings }
    }
    if (pendingBuffer === cachedTailSource) {
      return { blocks: cachedTailBlocks, headings: cachedTailHeadings }
    }
    const started = performance.now()
    const doc = parseMarkdownFast(pendingBuffer, committedOffset, committedNewlines + 1)
    totalParseMs += performance.now() - started
    cachedTailSource = pendingBuffer
    cachedTailBlocks = doc.children
    cachedTailHeadings = extractHeadingsFromBlocks(doc.children, committedBlocks.length)
    return { blocks: cachedTailBlocks, headings: cachedTailHeadings }
  }

  function currentLineCount(): number {
    const totalNewlines = committedNewlines + countNewlines(pendingBuffer)
    if (committedOffset === 0 && pendingBuffer.length === 0) return 0
    return totalNewlines + 1
  }

  function currentWordCount(): number {
    return committedWords + (pendingBuffer ? countMarkdownWords(pendingBuffer) : 0)
  }

  function push(chunk: string, includeTailPreview = false): StreamPushDelta {
    if (chunk.length === 0) {
      return {
        deltaBlocks: [],
        deltaHeadings: [],
        tailBlocks: includeTailPreview ? cachedTailBlocks : [],
        tailHeadings: includeTailPreview ? cachedTailHeadings : [],
        wordCount: currentWordCount(),
        lineCount: currentLineCount(),
        parseMs: totalParseMs,
        chunkCount,
        committedBlockCount: committedBlocks.length,
        hasChanges: false,
      }
    }

    sourceParts.push(chunk)
    chunkCount++
    pendingBuffer += chunk

    const { stable, remainder } = splitStableMarkdownPrefix(pendingBuffer)
    let deltaBlocks: MarkdownBlock[] = []
    let deltaHeadings: MarkdownHeading[] = []

    if (stable.length > 0) {
      const started = performance.now()
      const parsed = parseMarkdownFast(stable, committedOffset, committedNewlines + 1)
      totalParseMs += performance.now() - started

      deltaBlocks = parsed.children
      deltaHeadings = extractHeadingsFromBlocks(deltaBlocks, committedBlocks.length)

      for (let i = 0; i < deltaBlocks.length; i++) committedBlocks.push(deltaBlocks[i])
      for (let i = 0; i < deltaHeadings.length; i++) committedHeadings.push(deltaHeadings[i])

      committedOffset += stable.length
      committedNewlines += countNewlines(stable)
      committedWords += countMarkdownWords(stable)
      pendingBuffer = remainder
      cachedTailSource = ""
      cachedTailBlocks = []
      cachedTailHeadings = []
    }

    const tail = includeTailPreview
      ? parseTail()
      : { blocks: [] as readonly MarkdownBlock[], headings: [] as readonly MarkdownHeading[] }

    return {
      deltaBlocks,
      deltaHeadings,
      tailBlocks: tail.blocks,
      tailHeadings: tail.headings,
      wordCount: currentWordCount(),
      lineCount: currentLineCount(),
      parseMs: totalParseMs,
      chunkCount,
      committedBlockCount: committedBlocks.length,
      hasChanges: deltaBlocks.length > 0 || (includeTailPreview && pendingBuffer.length > 0),
    }
  }

  function finish(): StreamPushDelta {
    let deltaBlocks: MarkdownBlock[] = []
    let deltaHeadings: MarkdownHeading[] = []

    if (pendingBuffer.length > 0) {
      const started = performance.now()
      const parsed = parseMarkdownFast(pendingBuffer, committedOffset, committedNewlines + 1)
      totalParseMs += performance.now() - started

      deltaBlocks = parsed.children
      deltaHeadings = extractHeadingsFromBlocks(deltaBlocks, committedBlocks.length)

      for (let i = 0; i < deltaBlocks.length; i++) committedBlocks.push(deltaBlocks[i])
      for (let i = 0; i < deltaHeadings.length; i++) committedHeadings.push(deltaHeadings[i])

      committedOffset += pendingBuffer.length
      committedNewlines += countNewlines(pendingBuffer)
      committedWords += countMarkdownWords(pendingBuffer)
      pendingBuffer = ""
      cachedTailSource = ""
      cachedTailBlocks = []
      cachedTailHeadings = []
    }

    return {
      deltaBlocks,
      deltaHeadings,
      tailBlocks: [],
      tailHeadings: [],
      wordCount: committedWords,
      lineCount: currentLineCount(),
      parseMs: totalParseMs,
      chunkCount: Math.max(1, chunkCount),
      committedBlockCount: committedBlocks.length,
      hasChanges: deltaBlocks.length > 0,
    }
  }

  function snapshot(includeTailPreview = false): StreamParsedSnapshot {
    const tail = includeTailPreview
      ? parseTail()
      : { blocks: [] as readonly MarkdownBlock[], headings: [] as readonly MarkdownHeading[] }
    const children = tail.blocks.length > 0 ? committedBlocks.concat(tail.blocks) : committedBlocks.slice()
    const headings = tail.headings.length > 0 ? committedHeadings.concat(tail.headings) : committedHeadings.slice()
    const document: MarkdownDocument = { type: "root", children }
    return {
      document,
      headings,
      wordCount: currentWordCount(),
      lineCount: currentLineCount(),
      parseMs: totalParseMs,
      chunkCount,
      committedBlockCount: committedBlocks.length,
    }
  }

  return {
    push,
    finish,
    snapshot,
    source: () => sourceParts.join(""),
  }
}
