/** @jsxImportSource @sunglint/ui */
import { createReadStream } from "node:fs"
import { readFile, rename, stat, writeFile } from "node:fs/promises"
import { basename, dirname, join } from "node:path"
import { Readable } from "node:stream"
import { Window, useWindow, type DesktopApplication } from "@sunglint/native/app"
import { onCleanup, type DroppedByteStream, type DroppedFile } from "@sunglint/ui"
import { darkTheme, lightTheme } from "@sunglint/tailwind"
import {
  MarkdownApp,
  type MarkdownAppController,
  type MarkdownRenameRequest,
  type MarkdownRenameResult,
  type MarkdownSaveRequest,
  type MarkdownSaveResult,
} from "./app"
import { createDesktopWorkerClient } from "./worker-desktop"

function DesktopMarkdownContent() {
  const window = useWindow()
  const parser = createDesktopWorkerClient()
  onCleanup(() => parser.dispose())

  let controller: MarkdownAppController | undefined

  function publishNativeMenus(): void {
    window.setMenuBar([
      {
        label: "File",
        items: [
          { label: "New", shortcut: { key: "n" }, onSelect: () => controller?.newDocument() },
          { label: "Open…", shortcut: { key: "o" }, onSelect: () => controller?.openFile() },
          { label: "Save", shortcut: { key: "s" }, onSelect: () => controller?.saveDocument(false) },
          { label: "Save As…", shortcut: { key: "s", shift: true }, onSelect: () => controller?.saveDocument(true) },
          { label: "Rename…", onSelect: () => controller?.startRename() },
        ],
      },
      {
        label: "View",
        items: [
          { label: "Toggle Sidebar", shortcut: { key: "l", shift: true }, onSelect: () => controller?.toggleSidebar() },
          { type: "separator" },
          { label: "Reader", shortcut: { key: "1" }, onSelect: () => controller?.setMode("reader") },
          { label: "Split", shortcut: { key: "2" }, onSelect: () => controller?.setMode("split") },
          { label: "Editor", shortcut: { key: "3" }, onSelect: () => controller?.setMode("source") },
        ],
      },
    ])
  }

  async function pickNativeFile(): Promise<DroppedFile | null> {
    const selected = await window.openFileDialog({
      title: "Open Markdown File",
      extensions: ["md", "markdown", "mdown", "mkd", "mdx", "txt"],
    })
    const path = selected?.[0]
    if (!path) return null
    const info = await stat(path)
    return {
      name: basename(path),
      size: info.size,
      type: "text/markdown",
      path,
      text: () => readFile(path, "utf8"),
      arrayBuffer: async () => {
        const buf = await readFile(path)
        return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
      },
      stream: () => Readable.toWeb(createReadStream(path)) as unknown as DroppedByteStream,
    }
  }

  async function saveNativeFile(request: MarkdownSaveRequest): Promise<MarkdownSaveResult | null> {
    let targetPath = !request.saveAs ? request.path : undefined
    if (!targetPath) {
      const selected = await window.saveFileDialog({
        title: "Save Markdown File",
        defaultName: request.filename,
        extensions: ["md", "markdown", "txt"],
      })
      if (!selected) return null
      targetPath = selected
    }
    await writeFile(targetPath, request.source, "utf8")
    return {
      filename: basename(targetPath),
      path: targetPath,
    }
  }

  async function renameNativeFile(request: MarkdownRenameRequest): Promise<MarkdownRenameResult | null> {
    const nextPath = join(dirname(request.oldPath), request.nextFilename)
    if (nextPath !== request.oldPath) {
      let exists = false
      try {
        await stat(nextPath)
        exists = true
      } catch {
        exists = false
      }
      if (exists) {
        throw new Error(`A file named "${request.nextFilename}" already exists.`)
      }
      await rename(request.oldPath, nextPath)
    }
    return {
      filename: request.nextFilename,
      path: nextPath,
    }
  }

  return (
    <MarkdownApp
      parser={parser}
      onPickFile={pickNativeFile}
      onSaveFile={saveNativeFile}
      onRenameFile={renameNativeFile}
      onController={next => {
        controller = next
        publishNativeMenus()
      }}
    />
  )
}

export default {
  name: "Sunglint Markdown",
  storageId: "sunglint-markdown-example",
  mainWindow: "main",
  createView() {
    return (
      <Window
        id="main"
        title="Sunglint Markdown"
        size={{ width: 1160, height: 740 }}
        frameless
        titleBarHeight={44}
        themes={{ light: lightTheme, dark: darkTheme }}
      >
        <DesktopMarkdownContent />
      </Window>
    )
  },
} satisfies DesktopApplication
