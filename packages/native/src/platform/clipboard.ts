import {
  ClipboardError, readImageDimensions, validateClipboardImageInput,
  type Clipboard, type ClipboardImage,
} from "@sunglint/ui/host"
import type { WindowAddon } from "../gpu/addon"

/** Create a desktop clipboard backend backed by the native AppKit/Win32 addon. */
export function createNativeClipboard(addon: Pick<
  WindowAddon,
  "readClipboardText" | "writeClipboardText" | "readClipboardImage" | "writeClipboardImage"
>): Clipboard {
  return {
    async readText(): Promise<string> {
      if (typeof addon.readClipboardText !== "function") {
        throw new ClipboardError("unavailable", "Native clipboard text reading is unavailable in this addon build.")
      }
      try {
        const value = addon.readClipboardText()
        return typeof value === "string" ? value : ""
      } catch (error) {
        throw new ClipboardError(
          "unavailable",
          `Native clipboard readText failed: ${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        )
      }
    },

    async writeText(text: string): Promise<void> {
      if (typeof text !== "string") {
        throw new ClipboardError("invalid-data", "Clipboard text must be a string.")
      }
      if (typeof addon.writeClipboardText !== "function") {
        throw new ClipboardError("unavailable", "Native clipboard text writing is unavailable in this addon build.")
      }
      let ok: boolean
      try {
        ok = addon.writeClipboardText(text)
      } catch (error) {
        throw new ClipboardError(
          "unavailable",
          `Native clipboard writeText failed: ${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        )
      }
      if (!ok) {
        throw new ClipboardError("unavailable", "Could not write text to the native system clipboard.")
      }
    },

    async readImage(): Promise<ClipboardImage | null> {
      if (typeof addon.readClipboardImage !== "function") {
        throw new ClipboardError("unavailable", "Native clipboard image reading is unavailable in this addon build.")
      }
      let raw: { bytes: Uint8Array; mimeType: string; width?: number; height?: number } | null
      try {
        raw = addon.readClipboardImage()
      } catch (error) {
        throw new ClipboardError(
          "unavailable",
          `Native clipboard readImage failed: ${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        )
      }
      if (!raw || !(raw.bytes instanceof Uint8Array) || raw.bytes.byteLength === 0) return null
      const bytes = new Uint8Array(raw.bytes)
      const mimeType = typeof raw.mimeType === "string" && raw.mimeType.startsWith("image/")
        ? raw.mimeType.toLowerCase()
        : "image/png"
      const dims = raw.width !== undefined && raw.height !== undefined
        ? { width: raw.width, height: raw.height }
        : readImageDimensions(bytes)
      return {
        bytes,
        mimeType,
        ...(dims ? { width: dims.width, height: dims.height } : undefined),
      }
    },

    async writeImage(bytes: Uint8Array, mimeType = "image/png"): Promise<void> {
      const normalized = validateClipboardImageInput(bytes, mimeType)
      if (typeof addon.writeClipboardImage !== "function") {
        throw new ClipboardError("unavailable", "Native clipboard image writing is unavailable in this addon build.")
      }
      let ok: boolean
      try {
        ok = addon.writeClipboardImage(bytes, normalized)
      } catch (error) {
        throw new ClipboardError(
          "unavailable",
          `Native clipboard writeImage failed: ${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        )
      }
      if (!ok) {
        throw new ClipboardError("unavailable", `Could not write ${normalized} image to the native system clipboard.`)
      }
    },
  }
}
