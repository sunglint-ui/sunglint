import { createReadStream, statSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { basename, extname } from "node:path"
import { Readable } from "node:stream"
import type { DragPayloadItem, DroppedByteStream, DroppedFile } from "@sunglint/ui"

const MIME_BY_EXT: Record<string, string> = {
  ".md": "text/markdown",
  ".markdown": "text/markdown",
  ".mdown": "text/markdown",
  ".mkd": "text/markdown",
  ".mdx": "text/markdown",
  ".txt": "text/plain",
  ".log": "text/plain",
  ".csv": "text/csv",
  ".json": "application/json",
  ".yaml": "application/yaml",
  ".yml": "application/yaml",
  ".xml": "application/xml",
  ".html": "text/html",
  ".htm": "text/html",
  ".css": "text/css",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".ts": "text/typescript",
  ".tsx": "text/typescript",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".svgz": "image/svg+xml",
  ".tga": "image/x-tga",
  ".qoi": "image/qoi",
  ".pbm": "image/x-portable-bitmap",
  ".pgm": "image/x-portable-graymap",
  ".ppm": "image/x-portable-pixmap",
  ".pnm": "image/x-portable-anymap",
  ".pam": "image/x-portable-arbitrarymap",
  ".bmp": "image/bmp",
  ".ico": "image/x-icon",
  ".pdf": "application/pdf",
  ".zip": "application/zip",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
}

/** Infer a best-effort IANA MIME type from a native filesystem path. */
export function inferMimeType(filePath: string): string {
  const ext = extname(filePath).toLowerCase()
  return MIME_BY_EXT[ext] ?? "application/octet-stream"
}

/** Convert dragged native file paths into `DragPayloadItem` hover metadata. */
export function dragItemsFromPaths(paths: readonly string[]): DragPayloadItem[] {
  return paths.map(filePath => ({ kind: "file", type: inferMimeType(filePath) }))
}

/** Wrap a native filesystem path in a platform-agnostic `DroppedFile` handle. */
export function droppedFileFromPath(filePath: string): DroppedFile {
  let size = 0
  try {
    const info = statSync(filePath)
    if (info.isFile()) size = info.size
  } catch {
    // Keep size 0 if the file cannot be stat'd synchronously; async read methods surface errors on demand.
  }
  return {
    name: basename(filePath),
    size,
    type: inferMimeType(filePath),
    path: filePath,
    text: () => readFile(filePath, "utf8"),
    arrayBuffer: async () => {
      const buf = await readFile(filePath)
      return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
    },
    stream: () => Readable.toWeb(createReadStream(filePath)) as unknown as DroppedByteStream,
  }
}
