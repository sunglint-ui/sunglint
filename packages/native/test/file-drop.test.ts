import { describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { DragOverPayload, DropPayload, Point, SceneInteraction } from "@sunglint/ui/host"
import { dragItemsFromPaths, droppedFileFromPath, inferMimeType } from "../src/platform/file-drop"
import { NativeInput } from "../src/platform/native-input"
import { headlessText } from "../../testing/src/text"

describe("@sunglint/native OS external file drop", () => {
  test("droppedFileFromPath wraps native filesystem paths into DroppedFile with text, arrayBuffer, and stream", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sunglint-file-drop-"))
    try {
      const mdPath = join(dir, "notes.md")
      writeFileSync(mdPath, "# Hello Native Drop\n", "utf8")

      expect(inferMimeType(mdPath)).toBe("text/markdown")
      expect(inferMimeType("photo.PNG")).toBe("image/png")
      expect(inferMimeType("sprite.tga")).toBe("image/x-tga")
      expect(inferMimeType("logo.svgz")).toBe("image/svg+xml")
      expect(inferMimeType("unknown.xyz")).toBe("application/octet-stream")
      expect(dragItemsFromPaths([mdPath, "diagram.svg"])).toEqual([
        { kind: "file", type: "text/markdown" },
        { kind: "file", type: "image/svg+xml" },
      ])

      const file = droppedFileFromPath(mdPath)
      expect(file.name).toBe("notes.md")
      expect(file.path).toBe(mdPath)
      expect(file.type).toBe("text/markdown")
      expect(file.size).toBe(Buffer.byteLength("# Hello Native Drop\n", "utf8"))
      expect(await file.text()).toBe("# Hello Native Drop\n")

      const buffer = await file.arrayBuffer()
      expect(new TextDecoder().decode(buffer)).toBe("# Hello Native Drop\n")

      const reader = file.stream!().getReader()
      const chunks: Uint8Array[] = []
      for (;;) {
        const next = await reader.read()
        if (next.done) break
        if (next.value) chunks.push(next.value)
      }
      expect(Buffer.concat(chunks).toString("utf8")).toBe("# Hello Native Drop\n")
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("NativeInput routes filedrag, filedragleave, and filedrop events into SceneInteraction", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sunglint-native-drop-"))
    try {
      const mdPath = join(dir, "readme.md")
      writeFileSync(mdPath, "Dropped content", "utf8")

      const log: string[] = []
      let droppedPayload: DropPayload | undefined
      const interaction: SceneInteraction = {
        hitTest: () => undefined,
        containsHitAt: () => false,
        resolveHover: () => undefined,
        outsidePointerDown: () => false,
        overlayKeyDown() {},
        overlayBlur() {},
        focusAllowed: () => true,
        focusOrder: () => [],
        scroll: () => false,
        contextMenuAt: () => false,
        contextMenuFor: () => false,
        dragOver(point: Point, payload: DragOverPayload) {
          log.push(`over:${point.x},${point.y}:${payload.types.join(",")}:${payload.items.map(i => i.type).join(",")}`)
          return "copy"
        },
        dragLeave() {
          log.push("leave")
        },
        dropAt(point: Point, payload: DropPayload) {
          droppedPayload = payload
          log.push(`drop:${point.x},${point.y}:${payload.files.map(f => f.name).join(",")}`)
          return true
        },
      }

      const input = new NativeInput(
        { setWindowTextInput() {}, writeWindowClipboard() {}, setWindowCursor() {}, openWindowURL() {} },
        interaction,
        () => ({ width: 800, height: 600, scale: 2, visible: true, dark: true, focused: true }),
        headlessText,
        error => { throw error },
      )

      input.handle({ type: "filedrag", x: 120, y: 80, paths: [mdPath] })
      input.handle({ type: "filedragleave" })
      input.handle({ type: "filedrop", x: 140, y: 90, paths: [mdPath] })

      expect(log).toEqual([
        "over:120,80:Files:text/markdown",
        "leave",
        "drop:140,90:readme.md",
      ])
      expect(droppedPayload?.files).toHaveLength(1)
      expect(await droppedPayload!.files[0]!.text()).toBe("Dropped content")
      expect(droppedPayload!.files[0]!.path).toBe(mdPath)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
