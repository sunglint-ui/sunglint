import {
  ClipboardError, readImageDimensions, validateClipboardImageInput,
  type Clipboard, type ClipboardImage,
} from "@sunglint/ui/host"

interface BrowserClipboardItem {
  readonly types: readonly string[]
  getType(type: string): Promise<Blob>
}

interface BrowserClipboard {
  readText?(): Promise<string>
  writeText?(text: string): Promise<void>
  read?(): Promise<readonly BrowserClipboardItem[]>
  write?(items: readonly unknown[]): Promise<void>
}

interface BrowserClipboardWindow {
  readonly navigator?: { readonly clipboard?: BrowserClipboard }
  readonly ClipboardItem?: new (items: Record<string, Blob>) => unknown
}

function classifyError(operation: string, error: unknown): ClipboardError {
  if (error instanceof ClipboardError) return error
  const name = typeof error === "object" && error !== null && "name" in error
    ? String((error as { name?: unknown }).name)
    : ""
  const detail = error instanceof Error ? error.message : String(error)
  if (name === "NotAllowedError" || name === "SecurityError") {
    return new ClipboardError(
      "permission-denied",
      `Clipboard ${operation} was blocked by browser permissions (requires user gesture or clipboard permission).`,
      { cause: error },
    )
  }
  if (name === "NotSupportedError" || name === "TypeError") {
    return new ClipboardError(
      "unsupported",
      `Clipboard ${operation} format is not supported by this browser: ${detail}`,
      { cause: error },
    )
  }
  return new ClipboardError("unavailable", `Clipboard ${operation} failed: ${detail}`, { cause: error })
}

function isNotFoundOrEmptyError(error: unknown): boolean {
  const name = typeof error === "object" && error !== null && "name" in error
    ? String((error as { name?: unknown }).name)
    : ""
  return name === "NotFoundError" || name === "DataError"
}

/** Create a browser Async Clipboard API backend with graceful permission and capability errors. */
export function createWebClipboard(view?: BrowserClipboardWindow | null): Clipboard {
  const host = (): BrowserClipboardWindow | undefined =>
    view ?? (typeof globalThis !== "undefined" ? (globalThis as unknown as BrowserClipboardWindow) : undefined)

  const api = (): BrowserClipboard | undefined => host()?.navigator?.clipboard

  return {
    async readText(): Promise<string> {
      const clipboard = api()
      if (typeof clipboard?.readText !== "function") {
        throw new ClipboardError(
          "unavailable",
          "Browser clipboard text reading is unavailable (requires a secure context and Clipboard API support).",
        )
      }
      try {
        return await clipboard.readText()
      } catch (error) {
        if (isNotFoundOrEmptyError(error)) return ""
        throw classifyError("readText", error)
      }
    },

    async writeText(text: string): Promise<void> {
      if (typeof text !== "string") {
        throw new ClipboardError("invalid-data", "Clipboard text must be a string.")
      }
      const clipboard = api()
      if (typeof clipboard?.writeText !== "function") {
        throw new ClipboardError(
          "unavailable",
          "Browser clipboard text writing is unavailable (requires a secure context and Clipboard API support).",
        )
      }
      try {
        await clipboard.writeText(text)
      } catch (error) {
        throw classifyError("writeText", error)
      }
    },

    async readImage(): Promise<ClipboardImage | null> {
      const clipboard = api()
      if (typeof clipboard?.read !== "function") {
        throw new ClipboardError(
          "unavailable",
          "Browser clipboard image reading is unavailable (requires a secure context and Async Clipboard API support).",
        )
      }
      try {
        const items = await clipboard.read()
        for (const item of items) {
          const types = item.types ?? []
          const preferred = types.find(t => t.toLowerCase() === "image/png") ??
            types.find(t => t.toLowerCase().startsWith("image/"))
          if (!preferred) continue
          const blob = await item.getType(preferred)
          const bytes = new Uint8Array(await blob.arrayBuffer())
          if (bytes.byteLength === 0) continue
          const mimeType = preferred.split(";")[0]!.trim().toLowerCase()
          const dims = readImageDimensions(bytes)
          return {
            bytes,
            mimeType,
            ...(dims ? { width: dims.width, height: dims.height } : undefined),
          }
        }
        return null
      } catch (error) {
        if (isNotFoundOrEmptyError(error)) return null
        throw classifyError("readImage", error)
      }
    },

    async writeImage(bytes: Uint8Array, mimeType = "image/png"): Promise<void> {
      const normalized = validateClipboardImageInput(bytes, mimeType)
      const clipboard = api()
      const ClipboardItemCtor = host()?.ClipboardItem ?? (globalThis as unknown as BrowserClipboardWindow).ClipboardItem
      if (typeof clipboard?.write !== "function" || typeof ClipboardItemCtor !== "function") {
        throw new ClipboardError(
          "unavailable",
          "Browser clipboard image writing is unavailable (requires a secure context and ClipboardItem support).",
        )
      }
      const copy = new Uint8Array(bytes)
      const blob = new Blob([copy], { type: normalized })
      let item: unknown
      try {
        item = new ClipboardItemCtor({ [normalized]: blob })
      } catch (error) {
        throw classifyError("writeImage", error)
      }
      try {
        await clipboard.write([item])
      } catch (error) {
        throw classifyError("writeImage", error)
      }
    },
  }
}
