import {
  createHeadingSlugger,
  type MarkdownDocument,
  type MarkdownInline,
} from "@sunglint/components/markdown/parser"
import type { MarkdownHeading } from "@sunglint/components/markdown/view"
import { parseMarkdownFast } from "./fast-markdown"
import { countMarkdownWords } from "./word-count"

export type MarkdownBlock = MarkdownDocument["children"][number]
type Inline = MarkdownInline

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
      case "inlineMath":
      case "html":
        out += node.value
        break
      case "break":
        out += " "
        break
      case "strong":
      case "emphasis":
      case "delete":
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
  const slugger = createHeadingSlugger()
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i]
    if (block.type !== "heading") continue
    const text = inlinePlainText(block.children as readonly Inline[]).trim()
    if (!text) continue
    const offset = block.position?.start.offset
    headings.push({
      key: offset === undefined ? `heading:index:${baseIndex + i}` : `heading:${offset}`,
      slug: slugger(text),
      depth: block.depth,
      text,
    })
  }
  return headings
}

export interface StableMarkdownPrefix {
  /** Text whose blocks no later text can change. */
  readonly stable: string
  readonly blocks: readonly MarkdownBlock[]
  readonly remainder: string
}

/**
 * Take the finished blocks off the front of a buffer that is still growing. A block is finished when the scanner has
 * gone on to the next one and has read as much of that as it can look at: its first line, or two lines when no blank
 * line separates them, since the second one can turn the first into a table.
 * A buffer over `maxPendingBytes` is cut at its last line break, so one endless block cannot make parsing quadratic.
 */
export function splitStableMarkdownPrefix(
  buffer: string, maxPendingBytes = MAX_PENDING_BYTES, baseOffset = 0, baseLine = 1,
): StableMarkdownPrefix {
  const blocks = parseMarkdownFast(buffer, baseOffset, baseLine).children
  const mayBecomeFrontMatter = baseOffset === 0 && /^[ \t]*---[ \t\r]*(?:\n|$)/.test(buffer) && blocks[0]?.type !== "yaml"
  for (let i = mayBecomeFrontMatter ? 0 : blocks.length - 1; i > 0; i--) {
    const next = blocks[i].position!.start, start = next.offset! - baseOffset
    let read = buffer.indexOf("\n", start)
    if (read >= 0 && blocks[i - 1].position!.end.line + 1 === next.line) read = buffer.indexOf("\n", read + 1)
    if (read >= 0) return { stable: buffer.slice(0, start), blocks: blocks.slice(0, i), remainder: buffer.slice(start) }
  }
  const end = buffer.length >= maxPendingBytes ? buffer.lastIndexOf("\n") + 1 : 0
  const stable = buffer.slice(0, end)
  return { stable, blocks: end > 0 ? parseMarkdownFast(stable, baseOffset, baseLine).children : [], remainder: buffer.slice(end) }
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

    const started = performance.now()
    // Without a new line break nothing more can be finished.
    const { stable, blocks, remainder } = chunk.includes("\n")
      ? splitStableMarkdownPrefix(pendingBuffer, MAX_PENDING_BYTES, committedOffset, committedNewlines + 1)
      : { stable: "", blocks: [], remainder: pendingBuffer }
    totalParseMs += performance.now() - started
    let deltaBlocks: MarkdownBlock[] = []
    let deltaHeadings: MarkdownHeading[] = []

    if (stable.length > 0) {
      deltaBlocks = blocks.slice()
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
