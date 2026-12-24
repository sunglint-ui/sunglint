import type { FileContent } from "./repository"

/**
 * A file that is open in the editor.
 *
 *   loading ──▶ unreadable
 *      └──────▶ open: saved ⇄ edited ──the file changed on disk──▶ conflict ──keep or reload──▶ edited or saved
 *
 * Only `reload` drops an edit, and only the user asks for that.
 */
export type Document =
  | { readonly phase: "loading" }
  | { readonly phase: "unreadable"; readonly reason: string }
  | OpenDocument

export interface OpenDocument {
  readonly phase: "open"
  /** The file as last read or written, or `undefined` when there is none. */
  readonly disk: string | undefined
  /** What the editor shows, with `\n` between lines. */
  readonly text: string
  /** Text that something else wrote while this document had edits. `null` means that it deleted the file. */
  readonly conflict?: string | null
}

export type DocumentEvent =
  | { readonly type: "read"; readonly content: FileContent | undefined }
  | { readonly type: "edited"; readonly text: string }
  | { readonly type: "written"; readonly disk: string }
  | { readonly type: "keep" }
  | { readonly type: "reload" }

const toEditor = (disk: string) => disk.replaceAll("\r\n", "\n")

/** Files that end every line with `\r\n` keep doing so. In a mixed file, only `\n` is written. */
const usesCrLf = (disk: string) => disk.includes("\r\n") && !/(?:^|[^\r])\n/.test(disk)

/** The text to write to disk. */
export function serialize({ disk, text }: OpenDocument): string {
  if (disk === undefined) return text
  if (text === toEditor(disk)) return disk
  return usesCrLf(disk) ? text.replaceAll("\n", "\r\n") : text
}

export function isEdited(document: Document | undefined): boolean {
  return document?.phase === "open" && (document.disk === undefined || document.text !== toEditor(document.disk))
}

function opened(disk: string): OpenDocument {
  return { phase: "open", disk, text: toEditor(disk) }
}

export function reduceDocument(document: Document, event: DocumentEvent): Document {
  if (event.type === "read") return read(document, event.content)
  if (document.phase !== "open") return document
  switch (event.type) {
    case "edited":
      return { ...document, text: event.text }
    // The user may have typed while the file was being written, so the text stays as it is.
    case "written":
      return { phase: "open", disk: event.disk, text: document.text }
    case "keep":
      return document.conflict === undefined ? document : { phase: "open", disk: document.conflict ?? undefined, text: document.text }
    case "reload":
      return typeof document.conflict === "string" ? opened(document.conflict) : document
  }
}

function read(document: Document, content: FileContent | undefined): Document {
  const disk = content && "text" in content ? content.text : undefined
  if (document.phase !== "open" || !isEdited(document)) {
    if (disk !== undefined) return document.phase === "open" && document.disk === disk ? document : opened(disk)
    return { phase: "unreadable", reason: content && "reason" in content ? content.reason : "This file is no longer there." }
  }
  if (disk === document.disk) return { phase: "open", disk, text: document.text }
  if (disk !== undefined && toEditor(disk) === document.text) return opened(disk)
  return { ...document, conflict: disk ?? null }
}
