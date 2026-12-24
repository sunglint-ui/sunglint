import { describe, expect, test } from "bun:test"
import { ClipboardError } from "@sunglint/ui"
import { createWebClipboard } from "../src/host/clipboard"

function makePng(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(24)
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0)
  bytes.set([0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52], 8)
  const view = new DataView(bytes.buffer)
  view.setUint32(16, width, false)
  view.setUint32(20, height, false)
  return bytes
}

describe("@sunglint/web createWebClipboard", () => {
  test("reads and writes text and images via browser Async Clipboard API", async () => {
    let storedText = ""
    let storedItems: Array<{ types: string[]; blobs: Record<string, Blob> }> = []

    class MockClipboardItem {
      readonly types: string[]
      readonly blobs: Record<string, Blob>
      constructor(items: Record<string, Blob>) {
        this.types = Object.keys(items)
        this.blobs = items
      }
      async getType(type: string): Promise<Blob> {
        return this.blobs[type]!
      }
    }

    const clipboard = createWebClipboard({
      ClipboardItem: MockClipboardItem,
      navigator: {
        clipboard: {
          async readText() { return storedText },
          async writeText(text) { storedText = text; storedItems = [] },
          async read() { return storedItems as unknown as Array<{ types: readonly string[]; getType(t: string): Promise<Blob> }> },
          async write(items) { storedItems = items as unknown as typeof storedItems; storedText = "" },
        },
      },
    })

    await clipboard.writeText("web clip")
    expect(await clipboard.readText()).toBe("web clip")
    expect(await clipboard.readImage()).toBeNull()

    const png = makePng(64, 32)
    await clipboard.writeImage(png, "image/png")
    const img = await clipboard.readImage()
    expect(img).not.toBeNull()
    expect(img!.mimeType).toBe("image/png")
    expect(img!.width).toBe(64)
    expect(img!.height).toBe(32)
    expect(img!.bytes.byteLength).toBe(24)
  })

  test("translates browser permission, unsupported, and unavailable errors into ClipboardError codes", async () => {
    const blocked = createWebClipboard({
      navigator: {
        clipboard: {
          async readText() { throw new DOMException("Denied", "NotAllowedError") },
          async writeText() { throw new DOMException("Blocked", "SecurityError") },
          async read() { throw new DOMException("Denied", "NotAllowedError") },
          async write() { throw new DOMException("Unsupported", "NotSupportedError") },
        },
      },
      ClipboardItem: class { constructor(_: Record<string, Blob>) {} },
    })

    await expect(blocked.readText()).rejects.toMatchObject({ name: "ClipboardError", code: "permission-denied" })
    await expect(blocked.writeText("hi")).rejects.toMatchObject({ name: "ClipboardError", code: "permission-denied" })
    await expect(blocked.readImage()).rejects.toMatchObject({ name: "ClipboardError", code: "permission-denied" })
    await expect(blocked.writeImage(makePng(8, 8), "image/png")).rejects.toMatchObject({ name: "ClipboardError", code: "unsupported" })

    const unavailable = createWebClipboard({ navigator: {} })
    await expect(unavailable.readText()).rejects.toThrow(ClipboardError)
    await expect(unavailable.readText()).rejects.toMatchObject({ code: "unavailable" })
    await expect(unavailable.writeText("x")).rejects.toMatchObject({ code: "unavailable" })
    await expect(unavailable.readImage()).rejects.toMatchObject({ code: "unavailable" })
    await expect(unavailable.writeImage(makePng(8, 8))).rejects.toMatchObject({ code: "unavailable" })
  })
})
