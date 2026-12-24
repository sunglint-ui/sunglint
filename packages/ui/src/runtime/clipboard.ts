import { createContext, useContext } from "./context"

export interface ClipboardImage {
  /** Encoded image bytes (for example PNG). */
  readonly bytes: Uint8Array
  /** Normalized image MIME type (for example `"image/png"`). */
  readonly mimeType: string
  /** Pixel width when known. */
  readonly width?: number
  /** Pixel height when known. */
  readonly height?: number
}

export type ClipboardErrorCode = "permission-denied" | "unsupported" | "unavailable" | "invalid-data"

export class ClipboardError extends Error {
  readonly code: ClipboardErrorCode

  constructor(code: ClipboardErrorCode, message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = "ClipboardError"
    this.code = code
  }
}

export interface Clipboard {
  /** Read plain UTF-8 text from the clipboard, returning `""` when empty or non-text. */
  readText(): Promise<string>
  /** Replace clipboard contents with plain UTF-8 text. */
  writeText(text: string): Promise<void>
  /** Read an encoded image from the clipboard, or `null` when no image is present. */
  readImage(): Promise<ClipboardImage | null>
  /** Replace clipboard contents with an encoded image (defaults to `"image/png"`). */
  writeImage(bytes: Uint8Array, mimeType?: string): Promise<void>
}

export interface MemoryClipboardOptions {
  text?: string
  image?: ClipboardImage | null
  /** Reject reads/writes with `ClipboardError("permission-denied")` while true. */
  permissionDenied?: boolean
}

export interface MemoryClipboard extends Clipboard {
  peekText(): string
  peekImage(): ClipboardImage | null
  clear(): void
  setPermissionDenied(denied: boolean): void
}

function readUint16BE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] << 8) | bytes[offset + 1]
}

function readUint16LE(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8)
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0
}

/** Parse pixel dimensions from common encoded image headers (PNG, GIF, WebP, JPEG) without full decoding. */
export function readImageDimensions(bytes: Uint8Array): { width: number; height: number } | undefined {
  // PNG: 8-byte signature + IHDR chunk (width at 16..20, height at 20..24)
  if (bytes.byteLength >= 24 &&
      bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
      bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a &&
      bytes[12] === 0x49 && bytes[13] === 0x48 && bytes[14] === 0x44 && bytes[15] === 0x52) {
    const width = readUint32BE(bytes, 16)
    const height = readUint32BE(bytes, 20)
    if (width > 0 && height > 0) return { width, height }
  }
  // GIF87a / GIF89a
  if (bytes.byteLength >= 10 &&
      bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38 &&
      (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61) {
    const width = readUint16LE(bytes, 6)
    const height = readUint16LE(bytes, 8)
    if (width > 0 && height > 0) return { width, height }
  }
  // WebP (RIFF....WEBP)
  if (bytes.byteLength >= 30 &&
      bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
      bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
    const chunk = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15])
    if (chunk === "VP8X") {
      const width = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16))
      const height = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16))
      if (width > 0 && height > 0) return { width, height }
    } else if (chunk === "VP8 " && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
      const width = readUint16LE(bytes, 26) & 0x3fff
      const height = readUint16LE(bytes, 28) & 0x3fff
      if (width > 0 && height > 0) return { width, height }
    } else if (chunk === "VP8L" && bytes[20] === 0x2f) {
      const bits = bytes[21] | (bytes[22] << 8) | (bytes[23] << 16) | (bytes[24] << 24)
      const width = (bits & 0x3fff) + 1
      const height = ((bits >> 14) & 0x3fff) + 1
      if (width > 0 && height > 0) return { width, height }
    }
  }
  // JPEG: walk markers until SOF0..SOF3
  if (bytes.byteLength >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2
    while (offset + 4 <= bytes.byteLength) {
      if (bytes[offset] !== 0xff) break
      while (offset < bytes.byteLength && bytes[offset] === 0xff) offset++
      if (offset >= bytes.byteLength) break
      const marker = bytes[offset++]
      if (marker === 0xd9 || marker === 0xda) break
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue
      if (offset + 2 > bytes.byteLength) break
      const length = readUint16BE(bytes, offset)
      if (length < 2 || offset + length > bytes.byteLength) break
      if (marker >= 0xc0 && marker <= 0xc3 && length >= 7) {
        const height = readUint16BE(bytes, offset + 3)
        const width = readUint16BE(bytes, offset + 5)
        if (width > 0 && height > 0) return { width, height }
      }
      offset += length
    }
  }
  return undefined
}

/** Validate `writeImage` inputs and return the normalized MIME type. */
export function validateClipboardImageInput(bytes: Uint8Array, mimeType = "image/png"): string {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
    throw new ClipboardError("invalid-data", "Clipboard image requires a non-empty Uint8Array.")
  }
  const normalized = typeof mimeType === "string" ? mimeType.split(";")[0]!.trim().toLowerCase() : ""
  if (!normalized.startsWith("image/") || normalized.length <= "image/".length) {
    throw new ClipboardError("invalid-data", `Invalid clipboard image MIME type "${mimeType}".`)
  }
  return normalized
}

function cloneImage(image: ClipboardImage): ClipboardImage {
  const bytes = new Uint8Array(image.bytes)
  const dims = image.width !== undefined && image.height !== undefined
    ? { width: image.width, height: image.height }
    : readImageDimensions(bytes)
  return {
    bytes,
    mimeType: image.mimeType,
    ...(dims ? { width: dims.width, height: dims.height } : undefined),
  }
}

/** Deterministic in-memory clipboard backend for headless testing and custom hosts. */
export function createMemoryClipboard(initial: MemoryClipboardOptions = {}): MemoryClipboard {
  let text = initial.text ?? ""
  let image: ClipboardImage | null = initial.image
    ? cloneImage({
        ...initial.image,
        mimeType: validateClipboardImageInput(initial.image.bytes, initial.image.mimeType),
      })
    : null
  let permissionDenied = initial.permissionDenied === true

  function checkPermission(operation: string): void {
    if (permissionDenied) {
      throw new ClipboardError("permission-denied", `Clipboard ${operation} was denied by host permissions.`)
    }
  }

  return {
    async readText(): Promise<string> {
      checkPermission("readText")
      return text
    },
    async writeText(next: string): Promise<void> {
      if (typeof next !== "string") {
        throw new ClipboardError("invalid-data", "Clipboard text must be a string.")
      }
      checkPermission("writeText")
      text = next
      image = null
    },
    async readImage(): Promise<ClipboardImage | null> {
      checkPermission("readImage")
      return image ? cloneImage(image) : null
    },
    async writeImage(bytes: Uint8Array, mimeType = "image/png"): Promise<void> {
      const normalized = validateClipboardImageInput(bytes, mimeType)
      checkPermission("writeImage")
      image = cloneImage({ bytes, mimeType: normalized })
      text = ""
    },
    peekText(): string {
      return text
    },
    peekImage(): ClipboardImage | null {
      return image ? cloneImage(image) : null
    },
    clear(): void {
      text = ""
      image = null
    },
    setPermissionDenied(denied: boolean): void {
      permissionDenied = denied
    },
  }
}

export const ClipboardContext = createContext<Clipboard | undefined>(undefined)

/** Access the cross-platform async clipboard service for the current scene or application. */
export function useClipboard(): Clipboard {
  const clipboard = useContext(ClipboardContext)
  if (!clipboard) throw new Error("Use useClipboard() inside a Sunglint application or mounted canvas.")
  return clipboard
}
