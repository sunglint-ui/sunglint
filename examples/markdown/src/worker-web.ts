import MarkdownParserWorker from "./markdown-parser.worker?worker&inline"
import { createMarkdownParserClient, type MarkdownParserClient, type WorkerLike } from "./parser-client"

/** Create a browser Markdown parser client backed by an inline Vite Web Worker. */
export function createWebMarkdownParserClient(): MarkdownParserClient {
  if (typeof Worker === "undefined") return createMarkdownParserClient()
  return createMarkdownParserClient(() => new MarkdownParserWorker() as unknown as WorkerLike)
}
