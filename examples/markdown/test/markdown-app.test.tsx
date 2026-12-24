/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import { createSignal, type DroppedByteStream, type DroppedFile } from "@sunglint/ui"
import { SafeAreaContext, StateStorage } from "@sunglint/ui/host"
import { safeAreaForPlatform } from "../../../website/src/desktop-simulator/safe-area"
import type { DesktopPlatform } from "../../../website/src/desktop-simulator/types"
import { render } from "@sunglint/testing"
import { MarkdownApp, type MarkdownAppNotification, type MarkdownSaveRequest } from "../src/app"
import { createMarkdownParserClient, parseMarkdownSync, type MarkdownOpenCallbacks, type MarkdownParserClient } from "../src/parser-client"

function makeDroppedFile(name: string, content: string, type = "text/markdown"): DroppedFile {
  const bytes = new TextEncoder().encode(content)
  return {
    name,
    size: bytes.byteLength,
    type,
    async text() { return content },
    async arrayBuffer() { return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) },
  }
}

function makeChunkedFile(name: string, chunks: readonly string[]): DroppedFile {
  const encoder = new TextEncoder()
  const encoded = chunks.map(c => encoder.encode(c))
  const totalSize = encoded.reduce((sum, item) => sum + item.byteLength, 0)
  const stream = (): DroppedByteStream => {
    let idx = 0
    return {
      getReader() {
        return {
          async read() {
            if (idx >= encoded.length) return { done: true }
            return { value: encoded[idx++], done: false }
          },
          async cancel() {},
          releaseLock() {},
        }
      },
    }
  }
  return {
    name,
    size: totalSize,
    type: "text/markdown",
    async text() { return chunks.join("") },
    async arrayBuffer() { return new Uint8Array(totalSize).buffer },
    stream,
  }
}

function createMemoryStateStorage(): StateStorage {
  const values = new Map<string, string>()
  return new StateStorage({
    read: key => values.get(key) ?? null,
    write: (key, value) => { values.set(key, value) },
  })
}

describe("examples/markdown golden app", () => {
  test("NavigationSplitView sidebar animates smoothly and reserves SafeArea across macOS, Windows, and Linux", async () => {
    const [platform, setPlatform] = createSignal<DesktopPlatform>("macos")
    const safeArea = { get: () => safeAreaForPlatform(platform(), 44) }
    const view = render(
      () => (
        <SafeAreaContext.Provider value={safeArea}>
          <MarkdownApp />
        </SafeAreaContext.Provider>
      ),
      { size: { width: 1120, height: 660 } },
    )
    try {
      // With sidebar open, detail toolbar starts right after the 248px sidebar
      const openFilename = view.snapshot().find(n => n.label === "sunglint-markdown.md")
      expect(openFilename).toBeDefined()
      expect(openFilename!.bounds.x).toBeGreaterThanOrEqual(250)

      // Collapse sidebar and step through spring animation
      expect(view.click(view.getByRole("button", { name: "Hide Sidebar" }))).toBe(true)
      view.advanceTime(64)
      const midFilename = view.snapshot().find(n => n.label === "sunglint-markdown.md")
      expect(midFilename!.bounds.x).toBeLessThan(openFilename!.bounds.x)

      // Finish spring animation and allow playback.finished microtask to unmount inner sidebar
      for (let i = 0; i < 40; i++) view.advanceTime(16)
      await Promise.resolve()
      view.advanceTime(16)
      expect(view.queryByRole("tab", { name: "Outline" })).toBeNull()
      expect(view.getByRole("button", { name: "Show Sidebar" })).toBeDefined()

      // Collapsed on macOS: detail toolbar keeps clear of 74px traffic lights + 10px spacing
      const macFilename = view.snapshot().find(n => n.label === "sunglint-markdown.md")
      const macSourceBtn = view.getByRole("tab", { name: "Source Mode" }).bounds
      expect(macFilename!.bounds.x).toBeGreaterThanOrEqual(84)

      // Switch to Windows: left traffic lights vanish, right caption buttons push toolbar left
      setPlatform("windows")
      view.advanceTime(16)
      const winFilename = view.snapshot().find(n => n.label === "sunglint-markdown.md")
      const winSourceBtn = view.getByRole("tab", { name: "Source Mode" }).bounds
      expect(winFilename!.bounds.x).toBeLessThan(macFilename!.bounds.x - 50)
      expect(winSourceBtn.x).toBeLessThan(macSourceBtn.x - 100)

      // Switch to Linux: right window controls narrower than Windows
      setPlatform("linux")
      view.advanceTime(16)
      const linuxSourceBtn = view.getByRole("tab", { name: "Source Mode" }).bounds
      expect(linuxSourceBtn.x).toBeGreaterThan(winSourceBtn.x)
      expect(linuxSourceBtn.x).toBeLessThan(macSourceBtn.x)

      // Reopen sidebar smoothly
      expect(view.click(view.getByRole("button", { name: "Show Sidebar" }))).toBe(true)
      for (let i = 0; i < 40; i++) view.advanceTime(16)
      expect(view.getByRole("tab", { name: "Outline" })).toBeDefined()
    } finally {
      view.unmount()
    }
  })

  test("streaming background parsing renders preview and incremental chunks, emits OS notification, and saves to store", () => {
    let activeCallbacks: MarkdownOpenCallbacks | undefined
    const notifications: MarkdownAppNotification[] = []
    const manualParser: MarkdownParserClient = {
      parse: source => Promise.resolve(parseMarkdownSync(source)),
      openFile(_file, callbacks) {
        activeCallbacks = callbacks
        return () => { activeCallbacks = undefined }
      },
      dispose() {},
    }

    const view = render(
      () => (
        <SafeAreaContext.Provider value={{ get: () => safeAreaForPlatform("macos", 44) }}>
          <MarkdownApp
            parser={manualParser}
            onNotify={n => notifications.push(n)}
          />
        </SafeAreaContext.Provider>
      ),
      { size: { width: 1120, height: 660 } },
    )
    try {
      const huge = makeDroppedFile("giant-spec.md", "# Preview Head\n\nBody\n")
      expect(view.drop({ x: 520, y: 320 }, { files: [huge] })).toBe(true)
      expect(activeCallbacks).toBeDefined()

      const previewSource = "# Instant Preview\n\nFirst screen content."
      const previewPayload = parseMarkdownSync(previewSource)
      activeCallbacks!.onPreview?.({
        ...previewPayload,
        source: previewSource,
        bytesRead: 24_576,
        totalBytes: 2_000_000,
      })
      view.advanceTime(16)
      expect(view.getByRole("heading", { name: "Instant Preview" })).toBeDefined()
      expect(view.snapshot().some(n => n.label === "Worker 1%")).toBe(true)

      const chunkSource = "# Instant Preview\n\nFirst screen content.\n\n## Streamed Middle\n\nIncremental block."
      const chunkPayload = parseMarkdownSync(chunkSource)
      activeCallbacks!.onChunk?.({
        ...chunkPayload,
        bytesRead: 1_200_000,
        totalBytes: 2_000_000,
        chunkCount: 4,
        committedBlockCount: 3,
      })
      view.advanceTime(16)
      expect(view.snapshot().some(n => n.label === "Worker 60%")).toBe(true)
      expect(view.getByRole("button", { name: "Streamed Middle" })).toBeDefined()
      expect(notifications).toHaveLength(0)

      const fullSource = chunkSource + "\n\n## Final Appendix\n\nAll done."
      const fullPayload = parseMarkdownSync(fullSource)
      activeCallbacks!.onComplete({
        ...fullPayload,
        source: fullSource,
        bytesRead: 2_000_000,
        totalBytes: 2_000_000,
        chunkCount: 6,
      })
      view.advanceTime(16)
      expect(view.getByRole("button", { name: "Final Appendix" })).toBeDefined()
      expect(notifications).toHaveLength(1)
      expect(notifications[0].title).toBe("Opened giant-spec.md")

      // Verify dropped file was saved in the store's Files library
      expect(view.click(view.getByRole("tab", { name: "Files" }))).toBe(true)
      expect(view.getByRole("button", { name: "giant-spec.md" })).toBeDefined()
    } finally {
      view.unmount()
    }
  })

  test("streams chunked large files, edits/renames/saves Markdown, persists store records across reloads, and rejects non-markdown drops", async () => {
    const storage = createMemoryStateStorage()
    const parser = createMarkdownParserClient()
    const savedCalls: MarkdownSaveRequest[] = []
    let cancelNextSave = true
    const view = render(
      () => (
        <SafeAreaContext.Provider value={{ get: () => safeAreaForPlatform("macos", 44) }}>
          <MarkdownApp
            parser={parser}
            storage={storage}
            onSaveFile={async req => {
              savedCalls.push(req)
              if (cancelNextSave) {
                cancelNextSave = false
                return null
              }
              return { filename: req.filename, path: `/docs/${req.filename}` }
            }}
          />
        </SafeAreaContext.Provider>
      ),
      { size: { width: 1120, height: 660 } },
    )
    try {
      expect(view.getByRole("heading", { name: "Sunglint Markdown Studio" })).toBeDefined()

      // Switch sidebar to Files tab and open Architecture sample
      expect(view.click(view.getByRole("tab", { name: "Files" }))).toBe(true)
      expect(view.click(view.getByRole("button", { name: "architecture-spec.md" }))).toBe(true)
      await new Promise(resolve => setTimeout(resolve, 25))
      view.advanceTime(16)
      expect(view.getByRole("heading", { name: "Scene Graph, SafeArea & Worker Architecture" })).toBeDefined()

      // Create a new document in the store -> automatically opens Split View with CodeEditor
      expect(view.click(view.getByRole("button", { name: "New Document" }))).toBe(true)
      view.advanceTime(16)
      const editor = view.getByRole("textbox", { name: "Markdown source editor" })
      expect(editor).toBeDefined()
      // Editor toolbar has no non-interactive MARKDOWN label and no redundant Save button
      expect(view.snapshot().some(n => n.label === "MARKDOWN")).toBe(false)
      expect(view.queryByRole("button", { name: "Save Document" })).toBeNull()

      // Sidebar row inline rename -> auto-focused, Escape cancels immediately, Enter commits
      expect(view.click(view.getByRole("button", { name: "Rename untitled-1.md" }))).toBe(true)
      view.advanceTime(16)
      expect(view.getByRole("textbox", { name: "Rename untitled-1.md input" })).toBeDefined()
      expect(view.pressKey("Escape")).toBe(true)
      view.advanceTime(16)
      expect(view.queryByRole("textbox", { name: "Rename untitled-1.md input" })).toBeNull()

      expect(view.click(view.getByRole("button", { name: "Rename untitled-1.md" }))).toBe(true)
      view.advanceTime(16)
      expect(view.typeText("sprint-notes")).toBe(true)
      expect(view.pressKey("Enter")).toBe(true)
      await Promise.resolve()
      view.advanceTime(16)
      expect(view.getByRole("button", { name: "sprint-notes.md" })).toBeDefined()

      // Duplicate filename collision is rejected with a quiet notice
      expect(view.click(view.getByRole("button", { name: "Rename sprint-notes.md" }))).toBe(true)
      view.advanceTime(16)
      expect(view.typeText("sunglint-markdown")).toBe(true)
      expect(view.pressKey("Enter")).toBe(true)
      await Promise.resolve()
      view.advanceTime(16)
      expect(view.getByRole("button", { name: "sprint-notes.md" })).toBeDefined()
      expect(view.click(view.getByRole("button", { name: "Dismiss" }))).toBe(true)

      // Edit via CodeEditor + Cmd+S directly inside CodeEditor saves through onSaveFile (first cancelled, second committed)
      expect(view.click(view.getByRole("button", { name: "Insert Heading" }))).toBe(true)
      await new Promise(resolve => setTimeout(resolve, 35))
      view.advanceTime(16)
      expect(view.getByRole("img", { name: "Unsaved changes" })).toBeDefined()

      expect(view.click(view.getByRole("textbox", { name: "Markdown source editor" }))).toBe(true)
      expect(view.pressKey("s", { metaKey: true })).toBe(true)
      await new Promise(resolve => setTimeout(resolve, 15))
      view.advanceTime(16)
      expect(savedCalls).toHaveLength(1)
      expect(view.getByRole("img", { name: "Unsaved changes" })).toBeDefined()

      expect(view.pressKey("s", { metaKey: true })).toBe(true)
      await new Promise(resolve => setTimeout(resolve, 15))
      view.advanceTime(16)
      expect(savedCalls).toHaveLength(2)
      expect(savedCalls[1].filename).toBe("sprint-notes.md")
      expect(view.queryByRole("img", { name: "Unsaved changes" })).toBeNull()

      // Undo history is isolated per document (editing another doc and pressing Cmd+Z never pulls previous doc's text)
      expect(view.click(view.getByRole("button", { name: "New Document" }))).toBe(true)
      view.advanceTime(16)
      const secondEditor = view.getByRole("textbox", { name: "Markdown source editor" })
      expect(view.click(secondEditor)).toBe(true)
      expect(view.pressKey("z", { metaKey: true })).toBe(true)
      view.advanceTime(16)
      expect(view.getByRole("textbox", { name: "Markdown source editor" }).value).toContain("# Untitled 2")
      expect(view.click(view.getByRole("button", { name: "Delete untitled-2.md" }))).toBe(true)
      view.advanceTime(16)

      // Switch back to Outline tab and stream a chunked large file
      expect(view.click(view.getByRole("tab", { name: "Outline" }))).toBe(true)
      expect(view.dragOver({ x: 520, y: 320 }, { types: ["Files"] })).toBe("copy")
      expect(view.snapshot().some(n => n.label === "Drop Markdown file to open")).toBe(true)

      const chunk1 = "# Chunked Large Doc\n\n" + "Paragraph line for streaming test.\n\n".repeat(800)
      const chunk2 = "## Tail Section\n\n" + "More content at the end.\n\n".repeat(400)
      const largeFile = makeChunkedFile("large-notes.md", [chunk1, chunk2])
      expect(view.drop({ x: 520, y: 320 }, { files: [largeFile] })).toBe(true)
      await new Promise(resolve => setTimeout(resolve, 50))
      view.advanceTime(16)
      expect(view.getByRole("heading", { name: "Chunked Large Doc" })).toBeDefined()
      expect(view.getByRole("button", { name: "Tail Section" })).toBeDefined()

      // Non-markdown drop shows dismissible notice
      expect(view.drop({ x: 520, y: 320 }, { files: [makeDroppedFile("photo.png", "bin", "image/png")] })).toBe(true)
      const dismiss = view.getByRole("button", { name: "Dismiss" })
      expect(view.click(dismiss)).toBe(true)
      expect(view.queryByRole("button", { name: "Dismiss" })).toBeNull()

      // Toggle Source Code Mode via built-in Tabs (only 3 clean modes: Reader, Split, Source)
      expect(view.click(view.getByRole("tab", { name: "Source Mode" }))).toBe(true)
      expect(view.getByRole("textbox", { name: "Markdown source editor" })).toBeDefined()
      expect(view.queryByRole("tab", { name: "Diff View" })).toBeNull()
      expect(view.queryByRole("button", { name: "Diff View" })).toBeNull()
      expect(view.queryByRole("button", { name: "Stream Parse" })).toBeNull()
    } finally {
      view.unmount()
      parser.dispose()
    }

    // Remount with the same StateStorage -> created document & mode persisted cleanly!
    const parser2 = createMarkdownParserClient()
    const reloaded = render(
      () => (
        <SafeAreaContext.Provider value={{ get: () => safeAreaForPlatform("macos", 44) }}>
          <MarkdownApp parser={parser2} storage={storage} />
        </SafeAreaContext.Provider>
      ),
      { size: { width: 1120, height: 660 } },
    )
    try {
      expect(reloaded.click(reloaded.getByRole("tab", { name: "Files" }))).toBe(true)
      const sprintRow = reloaded.getByRole("button", { name: "sprint-notes.md" })
      expect(sprintRow).toBeDefined()

      // Hovering an unselected sidebar row reveals its Rename & Delete buttons
      reloaded.hover(sprintRow)
      reloaded.advanceTime(16)
      expect(reloaded.getByRole("button", { name: "Rename sprint-notes.md" })).toBeDefined()

      // Built-in sample can be hovered and deleted from history too
      const welcomeRow = reloaded.getByRole("button", { name: "sunglint-markdown.md" })
      reloaded.hover(welcomeRow)
      reloaded.advanceTime(16)
      expect(reloaded.click(reloaded.getByRole("button", { name: "Delete sunglint-markdown.md" }))).toBe(true)
      reloaded.advanceTime(16)
      expect(reloaded.queryByRole("button", { name: "sunglint-markdown.md" })).toBeNull()

      // Delete renamed user record from store library
      reloaded.hover(reloaded.getByRole("button", { name: "sprint-notes.md" }))
      reloaded.advanceTime(16)
      expect(reloaded.click(reloaded.getByRole("button", { name: "Delete sprint-notes.md" }))).toBe(true)
      reloaded.advanceTime(16)
      expect(reloaded.queryByRole("button", { name: "sprint-notes.md" })).toBeNull()
    } finally {
      reloaded.unmount()
      parser2.dispose()
    }
  })

  test("end-to-end 5MB file drop streams, renders, and switches to CodeEditor edit mode smoothly", async () => {
    const section = (i: number) =>
      `## Section ${i} — E2E Heading\n\n` +
      `Paragraph ${i} with **bold**, *italic*, \`inlineCode\`, and [a link](https://example.com/${i}). `.repeat(6) +
      "\n\n" +
      (i % 3 === 0
        ? "| A | B | C | D |\n| :--- | ---: | ---: | :---: |\n" + "| val | 123 | 456 | OK |\n".repeat(6) + "\n"
        : i % 3 === 1
          ? `\`\`\`ts\nexport function fn${i}(x: number) {\n  return x * 2 + ${i}\n}\n\`\`\`\n\n`
          : `- [x] Item one for section ${i}\n- [ ] Item two for section ${i}\n- Bullet three\n\n`)

    const parts: string[] = ["# E2E 5MB Document\n\n"]
    let len = parts[0].length
    let idx = 1
    while (len < 5 * 1024 * 1024) {
      const s = section(idx++)
      parts.push(s)
      len += s.length
    }
    const md5mb = parts.join("")
    const bytes = new TextEncoder().encode(md5mb)
    const file5mb: DroppedFile = {
      name: "huge-5mb.md",
      size: bytes.byteLength,
      type: "text/markdown",
      async text() { return md5mb },
      async arrayBuffer() { return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) },
      stream(): DroppedByteStream {
        let off = 0
        return {
          getReader() {
            return {
              async read() {
                if (off >= bytes.byteLength) return { done: true }
                const end = Math.min(bytes.byteLength, off + 65536)
                const slice = bytes.subarray(off, end)
                off = end
                return { value: slice, done: false }
              },
              async cancel() {},
              releaseLock() {},
            }
          },
        }
      },
    }

    const parser = createMarkdownParserClient()
    let doneResolve!: () => void
    const donePromise = new Promise<void>(resolve => { doneResolve = resolve })
    const view = render(
      () => (
        <SafeAreaContext.Provider value={{ get: () => safeAreaForPlatform("macos", 44) }}>
          <MarkdownApp parser={parser} onNotify={() => doneResolve()} />
        </SafeAreaContext.Provider>
      ),
      { size: { width: 1120, height: 660 } },
    )
    try {
      const started = performance.now()
      expect(view.drop({ x: 520, y: 320 }, { files: [file5mb] })).toBe(true)
      await donePromise
      view.advanceTime(16)
      const streamMs = performance.now() - started
      expect(view.getByRole("heading", { name: "E2E 5MB Document" })).toBeDefined()
      expect(streamMs).toBeLessThan(2000)

      // Switching to Edit (Source) mode on a 5MB document must also be fast (< 500ms)
      const editStart = performance.now()
      expect(view.click(view.getByRole("tab", { name: "Source Mode" }))).toBe(true)
      view.advanceTime(16)
      const editMs = performance.now() - editStart
      expect(view.getByRole("textbox", { name: "Markdown source editor" })).toBeDefined()
      expect(editMs).toBeLessThan(500)
    } finally {
      view.unmount()
      parser.dispose()
    }
  })
})
