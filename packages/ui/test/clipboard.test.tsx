/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import {
  ClipboardError, Col, Rect, Text, createSignal, useClipboard,
} from "@sunglint/ui"
import { createMemoryClipboard, readImageDimensions } from "@sunglint/ui/host"
import { render } from "../../testing/src/index"

/** Minimal valid PNG header with IHDR declaring `width x height`. */
function makePngHeader(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(24)
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0)
  bytes.set([0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52], 8)
  const view = new DataView(bytes.buffer)
  view.setUint32(16, width, false)
  view.setUint32(20, height, false)
  return bytes
}

describe("Cross-platform Clipboard API & headless testing integration", () => {
  test("createMemoryClipboard supports text and image round-trips with defensive cloning and permission toggles", async () => {
    const clip = createMemoryClipboard({ text: "initial" })
    expect(await clip.readText()).toBe("initial")
    expect(await clip.readImage()).toBeNull()

    await clip.writeText("hello sunglint")
    expect(clip.peekText()).toBe("hello sunglint")
    expect(await clip.readText()).toBe("hello sunglint")

    // Writing an image replaces text and clones bytes defensively.
    const png = makePngHeader(320, 180)
    await clip.writeImage(png, "IMAGE/PNG; charset=binary")
    png[16] = 0 // mutate caller buffer after write
    expect(await clip.readText()).toBe("")

    const image = await clip.readImage()
    expect(image).not.toBeNull()
    expect(image!.mimeType).toBe("image/png")
    expect(image!.width).toBe(320)
    expect(image!.height).toBe(180)
    expect(image!.bytes[16]).toBe(0)
    expect(image!.bytes[18]).toBe(1) // 320 = 0x0140

    // Mutating returned bytes does not corrupt stored clipboard data.
    image!.bytes[0] = 0
    const imageAgain = await clip.readImage()
    expect(imageAgain!.bytes[0]).toBe(0x89)

    // Writing text clears stored image.
    await clip.writeText("back to text")
    expect(await clip.readImage()).toBeNull()
    expect(await clip.readText()).toBe("back to text")

    // Permission denied throws ClipboardError("permission-denied").
    clip.setPermissionDenied(true)
    await expect(clip.readText()).rejects.toMatchObject({ name: "ClipboardError", code: "permission-denied" })
    await expect(clip.writeText("x")).rejects.toMatchObject({ name: "ClipboardError", code: "permission-denied" })
    await expect(clip.readImage()).rejects.toMatchObject({ name: "ClipboardError", code: "permission-denied" })
    await expect(clip.writeImage(makePngHeader(4, 4))).rejects.toMatchObject({ name: "ClipboardError", code: "permission-denied" })

    clip.setPermissionDenied(false)
    clip.clear()
    expect(await clip.readText()).toBe("")
    expect(await clip.readImage()).toBeNull()
  })

  test("readImageDimensions parses PNG, GIF, JPEG, and WebP headers", () => {
    expect(readImageDimensions(makePngHeader(640, 480))).toEqual({ width: 640, height: 480 })

    // GIF89a 128 x 64
    const gif = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x80, 0x00, 0x40, 0x00])
    expect(readImageDimensions(gif)).toEqual({ width: 128, height: 64 })

    // Minimal JPEG with SOF0 (width=200, height=100)
    const jpeg = new Uint8Array([
      0xff, 0xd8, // SOI
      0xff, 0xc0, 0x00, 0x0b, 0x08, // SOF0, len=11, precision=8
      0x00, 0x64, // height = 100
      0x00, 0xc8, // width = 200
      0x03, 0x01, 0x11, 0x00,
    ])
    expect(readImageDimensions(jpeg)).toEqual({ width: 200, height: 100 })

    // WebP VP8X (width = 500 -> 499, height = 300 -> 299)
    const webp = new Uint8Array(30)
    webp.set([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50], 0)
    webp.set([0x56, 0x50, 0x38, 0x58], 12)
    webp[24] = 499 & 0xff
    webp[25] = (499 >> 8) & 0xff
    webp[26] = (499 >> 16) & 0xff
    webp[27] = 299 & 0xff
    webp[28] = (299 >> 8) & 0xff
    webp[29] = (299 >> 16) & 0xff
    expect(readImageDimensions(webp)).toEqual({ width: 500, height: 300 })

    expect(readImageDimensions(new Uint8Array([1, 2, 3, 4]))).toBeUndefined()
  })

  test("writeImage validates bytes and MIME type", async () => {
    const clip = createMemoryClipboard()
    await expect(clip.writeImage(new Uint8Array())).rejects.toThrow(ClipboardError)
    await expect(clip.writeImage(new Uint8Array())).rejects.toMatchObject({ code: "invalid-data" })
    await expect(clip.writeImage(makePngHeader(1, 1), "text/plain")).rejects.toMatchObject({ code: "invalid-data" })
  })

  test("useClipboard works inside headless render() and round-trips through UI interactions", async () => {
    const custom = createMemoryClipboard({ text: "seed-from-host" })
    const [status, setStatus] = createSignal("idle")

    const view = render(() => {
      const clipboard = useClipboard()
      return (
        <Col width={300} gap={8}>
          <Rect
            width={120}
            height={32}
            accessibility={{ role: "button", label: "Copy Snippet" }}
            onClick={() => {
              void clipboard.writeText("const x = 42").then(() => setStatus("copied"))
            }}
          />
          <Rect
            width={120}
            height={32}
            accessibility={{ role: "button", label: "Paste Snippet" }}
            onClick={() => {
              void clipboard.readText().then(text => setStatus(`pasted:${text}`))
            }}
          />
          <Text text={status()} />
        </Col>
      )
    }, { clipboard: custom })

    try {
      expect(view.clipboard).toBe(custom)

      view.click(view.getByRole("button", { name: "Paste Snippet" }))
      await Promise.resolve()
      view.flush()
      expect(status()).toBe("pasted:seed-from-host")

      view.click(view.getByRole("button", { name: "Copy Snippet" }))
      await Promise.resolve()
      view.flush()
      expect(status()).toBe("copied")
      expect(await custom.readText()).toBe("const x = 42")
    } finally {
      view.unmount()
    }
  })

  test("useClipboard throws a helpful error outside a mounted scene", () => {
    expect(() => useClipboard()).toThrow("Use useClipboard() inside a Sunglint application or mounted canvas.")
  })
})
