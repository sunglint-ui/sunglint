/** @jsxImportSource @sunglint/ui */
import { Show, createEffect, createSignal, onMount, useAppStorage } from "@sunglint/ui"
import { Window, useWindow, type DesktopApplication } from "@sunglint/native/app"
import { darkTheme, lightTheme } from "@sunglint/tailwind"
import { EditorApp, type EditorController } from "./app"
import { openRepository } from "./git"
import type { Repository } from "./repository"
import { createSampleRepository } from "./sample"

function Content() {
  let controller: EditorController | undefined
  const window = useWindow({ onBeforeClose: () => controller?.leave() ?? true })
  const [repository, setRepository] = createSignal<Repository | undefined>()
  const [lastFolder, setLastFolder] = useAppStorage("folder", "")

  async function show(folder: string): Promise<void> {
    setRepository(await openRepository(folder))
    setLastFolder(folder)
  }

  async function chooseFolder(): Promise<void> {
    const folder = (await window.openFileDialog({ title: "Open Folder", directories: true }))?.[0]
    if (folder && (await controller?.leave() ?? true)) await show(folder)
  }

  onMount(() => {
    // The first start, and one after the folder was removed, shows the sample.
    const folder = lastFolder()
    void (folder ? show(folder) : Promise.reject()).catch(() => setRepository(createSampleRepository()))
  })

  createEffect(() => {
    if (window.focused.get()) controller?.refresh()
  })

  window.setMenuBar([
    {
      label: "File",
      items: [
        { label: "Open Folder…", shortcut: { key: "o" }, onSelect: () => { void chooseFolder() } },
        { label: "Save", shortcut: { key: "s" }, onSelect: () => controller?.save() },
        { type: "separator" },
        { label: "Find", shortcut: { key: "f" }, onSelect: () => controller?.find() },
        { type: "separator" },
        { label: "Close Tab", shortcut: { key: "w" }, onSelect: () => { if (!controller?.closeTab()) window.close() } },
      ],
    },
    {
      label: "View",
      items: [
        { label: "Files", shortcut: { key: "1" }, onSelect: () => controller?.show("files") },
        { label: "Changes", shortcut: { key: "2" }, onSelect: () => controller?.show("changes") },
        { label: "History", shortcut: { key: "3" }, onSelect: () => controller?.show("history") },
        { type: "separator" },
        { label: "Show or Hide Sidebar", shortcut: { key: "b" }, onSelect: () => controller?.toggleSidebar() },
      ],
    },
  ])

  return (
    <Show when={repository()} keyed>
      {current => (
        <EditorApp repository={current()} onOpenFolder={() => { void chooseFolder() }} onController={next => { controller = next }} />
      )}
    </Show>
  )
}

export default {
  name: "Sunglint Editor",
  storageId: "sunglint-editor-example",
  mainWindow: "main",
  createView() {
    return (
      <Window
        id="main" title="Sunglint Editor" size={{ width: 1160, height: 740 }}
        frameless backgroundMaterial="sidebar" titleBarHeight={44} themes={{ light: lightTheme, dark: darkTheme }}
      >
        <Content />
      </Window>
    )
  },
} satisfies DesktopApplication
