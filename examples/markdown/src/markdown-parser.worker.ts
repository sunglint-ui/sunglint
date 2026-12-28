import type { MarkdownDocument } from "@sunglint/components/markdown/parser"
import type { MarkdownHeading } from "@sunglint/components/markdown/view"
import { parseMarkdownFast, parseMarkdownIncremental } from "./fast-markdown"
import {
  countLines,
  createStreamingMarkdownSession,
  extractHeadingsFromBlocks,
  type MarkdownBlock,
} from "./streaming-parser"
import { countMarkdownWords } from "./word-count"

export type WorkerRequest =
  | { readonly kind: "parse"; readonly id: number; readonly source: string }
  | { readonly kind: "open-blob"; readonly id: number; readonly blob: Blob }
  | {
      readonly kind: "stream-text"
      readonly id: number
      readonly source: string
      readonly chunkSize?: number
      readonly intervalMs?: number
    }
  | { readonly kind: "cancel"; readonly id: number }

export interface ParsedPayload {
  readonly document: MarkdownDocument
  readonly headings: readonly MarkdownHeading[]
  readonly wordCount: number
  readonly lineCount: number
  readonly parseMs: number
}

export interface StreamChunkDeltaPayload {
  readonly deltaBlocks: readonly MarkdownBlock[]
  readonly deltaHeadings: readonly MarkdownHeading[]
  readonly tailBlocks: readonly MarkdownBlock[]
  readonly tailHeadings: readonly MarkdownHeading[]
  readonly bytesRead: number
  readonly totalBytes: number
  readonly wordCount: number
  readonly lineCount: number
  readonly parseMs: number
  readonly chunkCount: number
  readonly committedBlockCount: number
  readonly sourceChunk?: string
}

export type WorkerResponse =
  | ({ readonly kind: "parsed"; readonly id: number } & ParsedPayload)
  | ({
      readonly kind: "preview"
      readonly id: number
      readonly bytesRead: number
      readonly totalBytes: number
      readonly source: string
    } & ParsedPayload)
  | ({ readonly kind: "chunk"; readonly id: number } & StreamChunkDeltaPayload)
  | {
      readonly kind: "progress"
      readonly id: number
      readonly bytesRead: number
      readonly totalBytes: number
    }
  | {
      readonly kind: "complete"
      readonly id: number
      readonly bytesRead: number
      readonly totalBytes: number
      readonly source: string
      /** Present for non-streamed small files; omitted when blocks were streamed as deltas to avoid double structuredClone. */
      readonly document?: MarkdownDocument
      readonly headings?: readonly MarkdownHeading[]
      /** Present when streamed incrementally: ONLY the final delta blocks appended after prior preview/chunks. */
      readonly finalDeltaBlocks?: readonly MarkdownBlock[]
      readonly finalDeltaHeadings?: readonly MarkdownHeading[]
      readonly wordCount: number
      readonly lineCount: number
      readonly parseMs: number
      readonly chunkCount?: number
    }
  | { readonly kind: "error"; readonly id: number; readonly message: string }

const STREAM_THRESHOLD_BYTES = 24 * 1024
const FIRST_PREVIEW_TARGET_BYTES = 20 * 1024
const CHUNK_EMIT_INTERVAL_MS = 140
const CHUNK_EMIT_MIN_BLOCKS = 2500

let lastParsedSource: string | undefined
let lastParsedDoc: MarkdownDocument | undefined

function buildParsedPayload(source: string): ParsedPayload {
  const started = performance.now()
  const document =
    lastParsedDoc && lastParsedSource !== undefined && Math.abs(source.length - lastParsedSource.length) <= 4096
      ? parseMarkdownIncremental(lastParsedDoc, lastParsedSource, source)
      : parseMarkdownFast(source)
  lastParsedSource = source
  lastParsedDoc = document
  const parseMs = performance.now() - started
  return {
    document,
    headings: extractHeadingsFromBlocks(document.children),
    wordCount: countMarkdownWords(source),
    lineCount: countLines(source),
    parseMs,
  }
}

let activeStreamJob: { id: number; cancelled: boolean } | undefined

function beginStreamJob(id: number): { id: number; cancelled: boolean } {
  if (activeStreamJob) activeStreamJob.cancelled = true
  const job = { id, cancelled: false }
  activeStreamJob = job
  return job
}

async function handleOpenBlob(id: number, blob: Blob): Promise<void> {
  const job = beginStreamJob(id)
  const totalBytes = blob.size

  // Small files: single linear parse with zero intermediate flash.
  if (totalBytes <= STREAM_THRESHOLD_BYTES) {
    const source = await blob.text()
    if (job.cancelled) return
    const payload = buildParsedPayload(source)
    postMessage({
      kind: "complete",
      id,
      bytesRead: totalBytes || source.length,
      totalBytes: totalBytes || source.length,
      source,
      chunkCount: 1,
      ...payload,
    } satisfies WorkerResponse)
    return
  }

  // Large files: true linear O(N) streaming block parser inside the Worker.
  // 1) Read ONLY the first ~20 KB via `blob.slice()` first so the first screen paints in < 5 ms
  //    even when the browser's `blob.stream()` yields multi-megabyte chunks.
  // 2) Stream the remaining bytes continuously with zero sleep, emitting coalesced AST deltas
  //    and NEVER re-cloning the full document on `complete`.
  const session = createStreamingMarkdownSession()
  const previewSliceLen = Math.min(totalBytes, FIRST_PREVIEW_TARGET_BYTES)
  let bytesRead = 0
  let previewSent = false
  let pendingDeltaBlocks: MarkdownBlock[] = []
  let pendingDeltaHeadings: MarkdownHeading[] = []
  let lastEmitAt = performance.now()

  // Phase 1: Instant first-screen preview from bounded 20 KB slice
  const firstBytes = new Uint8Array(await blob.slice(0, previewSliceLen).arrayBuffer())
  if (job.cancelled) return
  const decoder = new TextDecoder()
  bytesRead = firstBytes.byteLength
  const firstDecoded = decoder.decode(firstBytes, { stream: bytesRead < totalBytes })
  if (firstDecoded) {
    const firstDelta = session.push(firstDecoded, false)
    if (firstDelta.deltaBlocks.length > 0) {
      previewSent = true
      lastEmitAt = performance.now()
      postMessage({
        kind: "preview",
        id,
        bytesRead,
        totalBytes,
        source: session.source(),
        document: { type: "root", children: firstDelta.deltaBlocks.slice() },
        headings: firstDelta.deltaHeadings,
        wordCount: firstDelta.wordCount,
        lineCount: firstDelta.lineCount,
        parseMs: firstDelta.parseMs,
      } satisfies WorkerResponse)
    }
  }

  // Phase 2: Stream remaining bytes at full speed
  const reader = blob.slice(previewSliceLen).stream().getReader()

  try {
    while (!job.cancelled) {
      const { value, done } = await reader.read()
      if (done || job.cancelled) break
      if (!value || value.byteLength === 0) continue

      bytesRead += value.byteLength
      const decoded = decoder.decode(value, { stream: true })
      if (!decoded) continue

      const delta = session.push(decoded, false)
      for (let i = 0; i < delta.deltaBlocks.length; i++) pendingDeltaBlocks.push(delta.deltaBlocks[i])
      for (let i = 0; i < delta.deltaHeadings.length; i++) pendingDeltaHeadings.push(delta.deltaHeadings[i])

      if (!previewSent && bytesRead >= FIRST_PREVIEW_TARGET_BYTES && pendingDeltaBlocks.length > 0) {
        previewSent = true
        lastEmitAt = performance.now()
        const previewBlocks = pendingDeltaBlocks
        const previewHeadings = pendingDeltaHeadings
        pendingDeltaBlocks = []
        pendingDeltaHeadings = []
        postMessage({
          kind: "preview",
          id,
          bytesRead,
          totalBytes,
          source: session.source(),
          document: { type: "root", children: previewBlocks },
          headings: previewHeadings,
          wordCount: delta.wordCount,
          lineCount: delta.lineCount,
          parseMs: delta.parseMs,
        } satisfies WorkerResponse)
      } else if (previewSent) {
        const now = performance.now()
        if (now - lastEmitAt >= CHUNK_EMIT_INTERVAL_MS || pendingDeltaBlocks.length >= CHUNK_EMIT_MIN_BLOCKS) {
          lastEmitAt = now
          if (pendingDeltaBlocks.length > 0) {
            postMessage({
              kind: "chunk",
              id,
              deltaBlocks: pendingDeltaBlocks,
              deltaHeadings: pendingDeltaHeadings,
              tailBlocks: [],
              tailHeadings: [],
              bytesRead,
              totalBytes,
              wordCount: delta.wordCount,
              lineCount: delta.lineCount,
              parseMs: delta.parseMs,
              chunkCount: delta.chunkCount,
              committedBlockCount: delta.committedBlockCount,
            } satisfies WorkerResponse)
            pendingDeltaBlocks = []
            pendingDeltaHeadings = []
          } else {
            postMessage({
              kind: "progress",
              id,
              bytesRead,
              totalBytes,
            } satisfies WorkerResponse)
          }
        }
      }
    }

    if (job.cancelled) {
      void reader.cancel().catch(() => {})
      return
    }

    const tailText = decoder.decode()
    if (tailText) {
      const tailDelta = session.push(tailText, false)
      for (let i = 0; i < tailDelta.deltaBlocks.length; i++) pendingDeltaBlocks.push(tailDelta.deltaBlocks[i])
      for (let i = 0; i < tailDelta.deltaHeadings.length; i++) pendingDeltaHeadings.push(tailDelta.deltaHeadings[i])
    }

    const finalDelta = session.finish()
    for (let i = 0; i < finalDelta.deltaBlocks.length; i++) pendingDeltaBlocks.push(finalDelta.deltaBlocks[i])
    for (let i = 0; i < finalDelta.deltaHeadings.length; i++) pendingDeltaHeadings.push(finalDelta.deltaHeadings[i])
    if (job.cancelled) return

    if (previewSent) {
      // Zero duplicate AST structuredClone: ship ONLY remaining delta blocks!
      postMessage({
        kind: "complete",
        id,
        bytesRead: Math.max(bytesRead, totalBytes),
        totalBytes: Math.max(bytesRead, totalBytes),
        source: session.source(),
        finalDeltaBlocks: pendingDeltaBlocks,
        finalDeltaHeadings: pendingDeltaHeadings,
        wordCount: finalDelta.wordCount,
        lineCount: finalDelta.lineCount,
        parseMs: finalDelta.parseMs,
        chunkCount: finalDelta.chunkCount,
      } satisfies WorkerResponse)
    } else {
      const snap = session.snapshot(false)
      postMessage({
        kind: "complete",
        id,
        bytesRead: Math.max(bytesRead, totalBytes),
        totalBytes: Math.max(bytesRead, totalBytes),
        source: session.source(),
        document: snap.document,
        headings: snap.headings,
        wordCount: snap.wordCount,
        lineCount: snap.lineCount,
        parseMs: snap.parseMs,
        chunkCount: finalDelta.chunkCount,
      } satisfies WorkerResponse)
    }
  } finally {
    if (activeStreamJob === job) activeStreamJob = undefined
    reader.releaseLock()
  }
}

async function handleStreamText(
  id: number,
  source: string,
  chunkSize = 192 * 1024,
  intervalMs = 0,
): Promise<void> {
  const job = beginStreamJob(id)
  const totalBytes = source.length
  const step = Math.max(1024, chunkSize)
  const session = createStreamingMarkdownSession()
  const includeTail = intervalMs > 0

  let pendingDeltaBlocks: MarkdownBlock[] = []
  let pendingDeltaHeadings: MarkdownHeading[] = []
  let emittedAny = false

  try {
    let offset = 0
    while (offset < totalBytes && !job.cancelled) {
      const nextOffset = Math.min(totalBytes, offset + step)
      const slice = source.slice(offset, nextOffset)
      offset = nextOffset

      const delta = session.push(slice, includeTail)
      if (job.cancelled) return

      for (let i = 0; i < delta.deltaBlocks.length; i++) pendingDeltaBlocks.push(delta.deltaBlocks[i])
      for (let i = 0; i < delta.deltaHeadings.length; i++) pendingDeltaHeadings.push(delta.deltaHeadings[i])

      if (pendingDeltaBlocks.length > 0 || (includeTail && delta.tailBlocks.length > 0)) {
        emittedAny = true
        postMessage({
          kind: "chunk",
          id,
          deltaBlocks: pendingDeltaBlocks,
          deltaHeadings: pendingDeltaHeadings,
          tailBlocks: includeTail ? delta.tailBlocks : [],
          tailHeadings: includeTail ? delta.tailHeadings : [],
          bytesRead: offset,
          totalBytes,
          wordCount: delta.wordCount,
          lineCount: delta.lineCount,
          parseMs: delta.parseMs,
          chunkCount: delta.chunkCount,
          committedBlockCount: delta.committedBlockCount,
        } satisfies WorkerResponse)
        pendingDeltaBlocks = []
        pendingDeltaHeadings = []
      }

      if (offset < totalBytes && intervalMs > 0) {
        await new Promise<void>(resolve => setTimeout(resolve, intervalMs))
      }
    }

    if (job.cancelled) return
    const finalDelta = session.finish()
    for (let i = 0; i < finalDelta.deltaBlocks.length; i++) pendingDeltaBlocks.push(finalDelta.deltaBlocks[i])
    for (let i = 0; i < finalDelta.deltaHeadings.length; i++) pendingDeltaHeadings.push(finalDelta.deltaHeadings[i])

    if (emittedAny) {
      postMessage({
        kind: "complete",
        id,
        bytesRead: totalBytes,
        totalBytes,
        source,
        finalDeltaBlocks: pendingDeltaBlocks,
        finalDeltaHeadings: pendingDeltaHeadings,
        wordCount: finalDelta.wordCount,
        lineCount: finalDelta.lineCount,
        parseMs: finalDelta.parseMs,
        chunkCount: finalDelta.chunkCount,
      } satisfies WorkerResponse)
    } else {
      const snap = session.snapshot(false)
      postMessage({
        kind: "complete",
        id,
        bytesRead: totalBytes,
        totalBytes,
        source,
        document: snap.document,
        headings: snap.headings,
        wordCount: snap.wordCount,
        lineCount: snap.lineCount,
        parseMs: snap.parseMs,
        chunkCount: finalDelta.chunkCount,
      } satisfies WorkerResponse)
    }
  } finally {
    if (activeStreamJob === job) activeStreamJob = undefined
  }
}

addEventListener("message", ({ data }: MessageEvent<WorkerRequest>) => {
  if (data.kind === "cancel") {
    if (activeStreamJob && activeStreamJob.id === data.id) activeStreamJob.cancelled = true
    return
  }

  if (data.kind === "parse") {
    try {
      const payload = buildParsedPayload(data.source)
      postMessage({ kind: "parsed", id: data.id, ...payload } satisfies WorkerResponse)
    } catch (cause) {
      postMessage({
        kind: "error",
        id: data.id,
        message: cause instanceof Error ? cause.message : "Could not parse Markdown.",
      } satisfies WorkerResponse)
    }
    return
  }

  if (data.kind === "open-blob") {
    void handleOpenBlob(data.id, data.blob).catch(cause => {
      postMessage({
        kind: "error",
        id: data.id,
        message: cause instanceof Error ? cause.message : "Could not read Markdown file.",
      } satisfies WorkerResponse)
    })
    return
  }

  if (data.kind === "stream-text") {
    void handleStreamText(data.id, data.source, data.chunkSize, data.intervalMs).catch(cause => {
      postMessage({
        kind: "error",
        id: data.id,
        message: cause instanceof Error ? cause.message : "Could not stream Markdown.",
      } satisfies WorkerResponse)
    })
  }
})
