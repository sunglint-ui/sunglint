import { describe, expect, test } from "bun:test"
import { createNativeClipboard } from "../src/platform/clipboard"

function makePng(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(24)
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0)
  bytes.set([0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52], 8)
  const view = new DataView(bytes.buffer)
  view.setUint32(16, width, false)
  view.setUint32(20, height, false)
  return bytes
}

describe("@sunglint/native createNativeClipboard", () => {
  test("delegates text and image operations to the native addon and populates dimensions", async () => {
    let text = ""
    let image: { bytes: Uint8Array; mimeType: string } | null = null

    const clipboard = createNativeClipboard({
      readClipboardText: () => text,
      writeClipboardText: next => {
        text = next
        image = null
        return true
      },
      readClipboardImage: () => image,
      writeClipboardImage: (bytes, mimeType) => {
        image = { bytes: new Uint8Array(bytes), mimeType }
        text = ""
        return true
      },
    })

    await clipboard.writeText("native text")
    expect(await clipboard.readText()).toBe("native text")
    expect(await clipboard.readImage()).toBeNull()

    await clipboard.writeImage(makePng(120, 80), "image/png")
    const read = await clipboard.readImage()
    expect(read).not.toBeNull()
    expect(read!.mimeType).toBe("image/png")
    expect(read!.width).toBe(120)
    expect(read!.height).toBe(80)
  })

  test("reports ClipboardError('unavailable') when addon methods are absent or return false", async () => {
    const missing = createNativeClipboard({})
    await expect(missing.readText()).rejects.toMatchObject({ code: "unavailable" })
    await expect(missing.writeText("x")).rejects.toMatchObject({ code: "unavailable" })
    await expect(missing.readImage()).rejects.toMatchObject({ code: "unavailable" })
    await expect(missing.writeImage(makePng(2, 2))).rejects.toMatchObject({ code: "unavailable" })

    const failing = createNativeClipboard({
      writeClipboardText: () => false,
      writeClipboardImage: () => false,
    })
    await expect(failing.writeText("x")).rejects.toMatchObject({ code: "unavailable" })
    await expect(failing.writeImage(makePng(2, 2))).rejects.toMatchObject({ code: "unavailable" })
  })
})
