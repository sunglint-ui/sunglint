import { existsSync } from "node:fs"
import { createMarkdownParserClient, type WorkerLike } from "./parser-client"

export function createDesktopWorkerClient() {
  if (typeof Worker === "undefined") return createMarkdownParserClient()
  try {
    const workerUrl = new URL("./markdown-parser.worker.ts", import.meta.url)
    if (workerUrl.protocol === "file:" && existsSync(workerUrl)) {
      return createMarkdownParserClient(() => new Worker(workerUrl.href) as unknown as WorkerLike)
    }
  } catch {
    // The embedded Bun desktop host has no separate worker source file.
  }
  return createMarkdownParserClient()
}
