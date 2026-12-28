import type { DroppedFile } from "@sunglint/ui"
import type { MarkdownDocument, MarkdownHeading } from "@sunglint/components"
import { parseMarkdownFast, parseMarkdownIncremental } from "./fast-markdown"
import type { ParsedPayload, WorkerRequest, WorkerResponse } from "./markdown-parser.worker"
import {
  countLines,
  createStreamingMarkdownSession,
  extractHeadingsFromBlocks,
  type MarkdownBlock,
} from "./streaming-parser"
import { countMarkdownWords } from "./word-count"

export type { ParsedPayload }
export { countMarkdownWords } from "./word-count"

export interface MarkdownStreamChunk extends ParsedPayload {
  readonly bytesRead: number
  readonly totalBytes: number
  readonly chunkCount: number
  readonly committedBlockCount: number
  readonly source?: string
}

export interface MarkdownOpenCallbacks {
  onPreview?(result: ParsedPayload & { readonly source: string; readonly bytesRead: number; readonly totalBytes: number }): void
  /** Called incrementally as new top-level Markdown blocks finish parsing during streaming. */
  onChunk?(result: MarkdownStreamChunk): void
  onProgress?(progress: { readonly bytesRead: number; readonly totalBytes: number }): void
  onComplete(
    result: ParsedPayload & {
      readonly source: string
      readonly bytesRead: number
      readonly totalBytes: number
      readonly chunkCount?: number
    },
  ): void
  onError(message: string): void
}

export interface StreamSourceOptions {
  /** UTF-16 characters per streamed chunk. Defaults to 192 KB for fast throughput. */
  readonly chunkSize?: number
  /** Milliseconds between emitted chunks (0 for full-speed background streaming). Defaults to 0. */
  readonly intervalMs?: number
}

export interface MarkdownParserClient {
  /** Parse a string off the main thread (coalesces overlapping edits so typing never builds a backlog). */
  parse(source: string): Promise<ParsedPayload>
  /** Open a local or dropped file using incremental streaming parsing in the Worker. Returns a cancel function. */
  openFile(file: DroppedFile, callbacks: MarkdownOpenCallbacks): () => void
  /** Stream-parse an in-memory Markdown string progressively block by block. Returns a cancel function. */
  streamSource?(source: string, callbacks: MarkdownOpenCallbacks, options?: StreamSourceOptions): () => void
  /** Terminate the background Worker and reject any in-flight requests. */
  dispose(): void
}

const ACCEPTED_EXTENSIONS = [".md", ".markdown", ".mdown", ".mkd", ".mdx", ".txt"]
const STREAM_THRESHOLD_BYTES = 24 * 1024
const FIRST_PREVIEW_TARGET_BYTES = 20 * 1024
const FALLBACK_CHUNK_INTERVAL_MS = 100

export function isMarkdownFile(file: Pick<DroppedFile, "name" | "type">): boolean {
  const name = file.name.toLowerCase()
  const mime = file.type.toLowerCase()
  if (ACCEPTED_EXTENSIONS.some(ext => name.endsWith(ext))) return true
  if (mime === "text/markdown" || mime === "text/x-markdown" || mime === "text/plain") return true
  return false
}

export function countMarkdownLines(text: string): number {
  return countLines(text)
}

let lastSyncSource: string | undefined
let lastSyncDoc: MarkdownDocument | undefined

export function parseMarkdownSync(source: string): ParsedPayload {
  const started = performance.now()
  const document: MarkdownDocument =
    lastSyncDoc && lastSyncSource !== undefined && Math.abs(source.length - lastSyncSource.length) <= 4096
      ? parseMarkdownIncremental(lastSyncDoc, lastSyncSource, source)
      : parseMarkdownFast(source)
  lastSyncSource = source
  lastSyncDoc = document
  const parseMs = performance.now() - started
  const headings: readonly MarkdownHeading[] = extractHeadingsFromBlocks(document.children)
  return {
    document,
    headings,
    wordCount: countMarkdownWords(source),
    lineCount: countLines(source),
    parseMs,
  }
}

export interface WorkerLike {
  onmessage: ((event: MessageEvent<WorkerResponse>) => void) | null
  onerror: ((event: ErrorEvent) => void) | null
  postMessage(message: WorkerRequest): void
  terminate(): void
}

interface ActiveStreamAccumulator {
  readonly callbacks: MarkdownOpenCallbacks
  committedBlocks: MarkdownBlock[]
  committedHeadings: MarkdownHeading[]
  sourceBuffer: string
}

function appendImmutable<T>(base: readonly T[], tail: readonly T[]): T[] {
  if (tail.length === 0) return base.slice()
  const next = base.slice()
  for (let i = 0; i < tail.length; i++) next.push(tail[i])
  return next
}

/**
 * Create a Markdown parser client backed by a dedicated Worker when `createWorker` is provided,
 * with a clean async incremental-streaming fallback for headless tests or environments without Web Workers.
 */
export function createMarkdownParserClient(createWorker?: () => WorkerLike): MarkdownParserClient {
  let worker: WorkerLike | undefined
  let nextId = 1
  let disposed = false

  const pendingParse = new Map<number, { resolve: (value: ParsedPayload) => void; reject: (err: Error) => void }>()
  const activeStreams = new Map<number, ActiveStreamAccumulator>()

  function ensureWorker(): WorkerLike | undefined {
    if (disposed || !createWorker) return undefined
    if (worker) return worker
    const instance = createWorker()
    instance.onmessage = ({ data }: MessageEvent<WorkerResponse>) => {
      if (disposed) return
      if (data.kind === "parsed") {
        const entry = pendingParse.get(data.id)
        if (!entry) return
        pendingParse.delete(data.id)
        entry.resolve({
          document: data.document,
          headings: data.headings,
          wordCount: data.wordCount,
          lineCount: data.lineCount,
          parseMs: data.parseMs,
        })
        return
      }
      if (data.kind === "preview") {
        const stream = activeStreams.get(data.id)
        if (!stream) return
        stream.committedBlocks = data.document.children.slice()
        stream.committedHeadings = data.headings.slice()
        stream.sourceBuffer = data.source
        stream.callbacks.onPreview?.(data)
        return
      }
      if (data.kind === "chunk") {
        const stream = activeStreams.get(data.id)
        if (!stream) return
        for (let i = 0; i < data.deltaBlocks.length; i++) stream.committedBlocks.push(data.deltaBlocks[i])
        for (let i = 0; i < data.deltaHeadings.length; i++) stream.committedHeadings.push(data.deltaHeadings[i])
        if (data.sourceChunk) stream.sourceBuffer += data.sourceChunk

        const document: MarkdownDocument = {
          type: "root",
          children: appendImmutable(stream.committedBlocks, data.tailBlocks),
        }
        const headings = appendImmutable(stream.committedHeadings, data.tailHeadings)
        stream.callbacks.onChunk?.({
          document,
          headings,
          wordCount: data.wordCount,
          lineCount: data.lineCount,
          parseMs: data.parseMs,
          bytesRead: data.bytesRead,
          totalBytes: data.totalBytes,
          chunkCount: data.chunkCount,
          committedBlockCount: data.committedBlockCount,
          source: data.sourceChunk ? stream.sourceBuffer : undefined,
        })
        stream.callbacks.onProgress?.({ bytesRead: data.bytesRead, totalBytes: data.totalBytes })
        return
      }
      if (data.kind === "progress") {
        activeStreams.get(data.id)?.callbacks.onProgress?.({ bytesRead: data.bytesRead, totalBytes: data.totalBytes })
        return
      }
      if (data.kind === "complete") {
        const stream = activeStreams.get(data.id)
        if (!stream) return
        activeStreams.delete(data.id)

        let document: MarkdownDocument
        let headings: readonly MarkdownHeading[]
        if (data.finalDeltaBlocks) {
          for (let i = 0; i < data.finalDeltaBlocks.length; i++) stream.committedBlocks.push(data.finalDeltaBlocks[i])
          if (data.finalDeltaHeadings) {
            for (let i = 0; i < data.finalDeltaHeadings.length; i++) stream.committedHeadings.push(data.finalDeltaHeadings[i])
          }
          document = { type: "root", children: stream.committedBlocks.slice() }
          headings = stream.committedHeadings.slice()
        } else {
          document = data.document ?? { type: "root", children: [] }
          headings = data.headings ?? []
        }

        stream.callbacks.onComplete({
          document,
          headings,
          wordCount: data.wordCount,
          lineCount: data.lineCount,
          parseMs: data.parseMs,
          source: data.source,
          bytesRead: data.bytesRead,
          totalBytes: data.totalBytes,
          chunkCount: data.chunkCount,
        })
        return
      }
      if (data.kind === "error") {
        const parseEntry = pendingParse.get(data.id)
        if (parseEntry) {
          pendingParse.delete(data.id)
          parseEntry.reject(new Error(data.message))
        }
        const stream = activeStreams.get(data.id)
        if (stream) {
          activeStreams.delete(data.id)
          stream.callbacks.onError(data.message)
        }
      }
    }
    instance.onerror = event => {
      const message = event.message || "Markdown parser worker failed."
      for (const entry of pendingParse.values()) entry.reject(new Error(message))
      pendingParse.clear()
      for (const stream of activeStreams.values()) stream.callbacks.onError(message)
      activeStreams.clear()
      instance.terminate()
      if (worker === instance) worker = undefined
    }
    worker = instance
    return instance
  }

  function parse(source: string): Promise<ParsedPayload> {
    const instance = ensureWorker()
    if (!instance) {
      return Promise.resolve().then(() => parseMarkdownSync(source))
    }
    const id = nextId++
    return new Promise((resolve, reject) => {
      pendingParse.set(id, { resolve, reject })
      instance.postMessage({ kind: "parse", id, source })
    })
  }

  function openFile(file: DroppedFile, callbacks: MarkdownOpenCallbacks): () => void {
    const id = nextId++
    let cancelled = false

    // Fast path: real browser File/Blob transfers straight into the Worker for incremental streaming.
    const instance = ensureWorker()
    if (instance && typeof Blob !== "undefined" && file instanceof Blob) {
      activeStreams.set(id, {
        callbacks,
        committedBlocks: [],
        committedHeadings: [],
        sourceBuffer: "",
      })
      instance.postMessage({ kind: "open-blob", id, blob: file })
      return () => {
        if (cancelled) return
        cancelled = true
        activeStreams.delete(id)
        worker?.postMessage({ kind: "cancel", id })
      }
    }

    // Fallback for structural DroppedFile (desktop fs / headless mock):
    // uses the exact same linear O(N) incremental streaming block parser with throttled emits.
    void (async () => {
      try {
        const byteStream = file.stream?.()
        if (!byteStream || file.size <= STREAM_THRESHOLD_BYTES) {
          const source = await file.text()
          if (cancelled || disposed) return
          const payload = await parse(source)
          if (cancelled || disposed) return
          const bytes = file.size || source.length
          callbacks.onComplete({ ...payload, source, bytesRead: bytes, totalBytes: bytes, chunkCount: 1 })
          return
        }

        const reader = byteStream.getReader()
        const decoder = new TextDecoder()
        const session = createStreamingMarkdownSession()
        let bytesRead = 0
        let previewSent = false
        let lastEmitAt = performance.now()
        let pendingBlocks = 0
        const totalBytes = file.size

        try {
          while (!cancelled && !disposed) {
            const { value, done } = await reader.read()
            if (done || cancelled || disposed) break
            if (!value || value.byteLength === 0) continue
            bytesRead += value.byteLength
            const decoded = decoder.decode(value, { stream: true })
            if (!decoded) continue

            const delta = session.push(decoded, false)
            pendingBlocks += delta.deltaBlocks.length
            if (cancelled || disposed) break

            if (!previewSent && bytesRead >= FIRST_PREVIEW_TARGET_BYTES && pendingBlocks > 0) {
              previewSent = true
              lastEmitAt = performance.now()
              pendingBlocks = 0
              const snap = session.snapshot(false)
              callbacks.onPreview?.({
                document: snap.document,
                headings: snap.headings,
                wordCount: snap.wordCount,
                lineCount: snap.lineCount,
                parseMs: snap.parseMs,
                source: session.source(),
                bytesRead,
                totalBytes,
              })
            } else if (previewSent) {
              const now = performance.now()
              if (now - lastEmitAt >= FALLBACK_CHUNK_INTERVAL_MS && pendingBlocks > 0) {
                lastEmitAt = now
                pendingBlocks = 0
                if (callbacks.onChunk) {
                  const snap = session.snapshot(false)
                  callbacks.onChunk({
                    document: snap.document,
                    headings: snap.headings,
                    wordCount: snap.wordCount,
                    lineCount: snap.lineCount,
                    parseMs: snap.parseMs,
                    bytesRead,
                    totalBytes,
                    chunkCount: snap.chunkCount,
                    committedBlockCount: snap.committedBlockCount,
                  })
                }
                callbacks.onProgress?.({ bytesRead, totalBytes })
              }
            }
          }
          if (cancelled || disposed) {
            void reader.cancel?.().catch(() => {})
            return
          }
          const tail = decoder.decode()
          if (tail) session.push(tail, false)
          const finalDelta = session.finish()
          if (cancelled || disposed) return
          const snap = session.snapshot(false)
          callbacks.onComplete({
            document: snap.document,
            headings: snap.headings,
            wordCount: snap.wordCount,
            lineCount: snap.lineCount,
            parseMs: snap.parseMs,
            source: session.source(),
            bytesRead: Math.max(bytesRead, totalBytes),
            totalBytes: Math.max(bytesRead, totalBytes),
            chunkCount: finalDelta.chunkCount,
          })
        } finally {
          reader.releaseLock?.()
        }
      } catch (cause) {
        if (!cancelled && !disposed) {
          callbacks.onError(cause instanceof Error ? cause.message : "Could not read Markdown file.")
        }
      }
    })()

    return () => {
      cancelled = true
    }
  }

  function streamSource(
    source: string,
    callbacks: MarkdownOpenCallbacks,
    options: StreamSourceOptions = {},
  ): () => void {
    const id = nextId++
    let cancelled = false
    const chunkSize = options.chunkSize ?? 192 * 1024
    const intervalMs = options.intervalMs ?? 0

    const instance = ensureWorker()
    if (instance) {
      activeStreams.set(id, {
        callbacks,
        committedBlocks: [],
        committedHeadings: [],
        sourceBuffer: "",
      })
      instance.postMessage({ kind: "stream-text", id, source, chunkSize, intervalMs })
      return () => {
        if (cancelled) return
        cancelled = true
        activeStreams.delete(id)
        worker?.postMessage({ kind: "cancel", id })
      }
    }

    // Headless / inline async incremental streaming fallback
    void (async () => {
      try {
        const session = createStreamingMarkdownSession()
        const totalBytes = source.length
        const step = Math.max(1024, chunkSize)
        const includeTail = intervalMs > 0
        let offset = 0

        while (offset < totalBytes && !cancelled && !disposed) {
          const nextOffset = Math.min(totalBytes, offset + step)
          const slice = source.slice(offset, nextOffset)
          offset = nextOffset

          const delta = session.push(slice, includeTail)
          if (cancelled || disposed) return
          if (delta.hasChanges) {
            const snap = session.snapshot(includeTail)
            callbacks.onChunk?.({
              document: snap.document,
              headings: snap.headings,
              wordCount: snap.wordCount,
              lineCount: snap.lineCount,
              parseMs: snap.parseMs,
              bytesRead: offset,
              totalBytes,
              chunkCount: snap.chunkCount,
              committedBlockCount: snap.committedBlockCount,
            })
            callbacks.onProgress?.({ bytesRead: offset, totalBytes })
          }

          if (offset < totalBytes && intervalMs > 0) {
            await new Promise<void>(resolve => setTimeout(resolve, intervalMs))
          }
        }

        if (cancelled || disposed) return
        const finalDelta = session.finish()
        const snap = session.snapshot(false)
        callbacks.onComplete({
          document: snap.document,
          headings: snap.headings,
          wordCount: snap.wordCount,
          lineCount: snap.lineCount,
          parseMs: snap.parseMs,
          source,
          bytesRead: totalBytes,
          totalBytes,
          chunkCount: finalDelta.chunkCount,
        })
      } catch (cause) {
        if (!cancelled && !disposed) {
          callbacks.onError(cause instanceof Error ? cause.message : "Could not stream Markdown.")
        }
      }
    })()

    return () => {
      cancelled = true
    }
  }

  function dispose(): void {
    disposed = true
    for (const entry of pendingParse.values()) entry.reject(new Error("Parser disposed."))
    pendingParse.clear()
    activeStreams.clear()
    worker?.terminate()
    worker = undefined
  }

  return { parse, openFile, streamSource, dispose }
}
