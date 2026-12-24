import { expect, test } from "bun:test"
import { observe } from "@sunglint/ui"
import { createDesktop, type FileDialogRequest, type MenuSnapshot } from "../src/platform/desktop"

function desktopFixture() {
  const menus: MenuSnapshot[] = []
  const requests: { id: number; options: FileDialogRequest }[] = []
  const desktop = createDesktop({
    setWindowMenu: menu => { if (menu) menus.push(menu) },
    showFileDialog: (id, options) => { requests.push({ id, options }) },
  }, {
    id: 1, closed: Promise.resolve(),
    show() {}, hide() {}, focus() {},
    minimize() {}, unminimize() {}, maximize() {}, unmaximize() {}, setFullscreen() {},
    async close() {},
  })
  return { ...desktop, menus, requests }
}

test("menu snapshots route nested commands and discard replaced or disabled commands", async () => {
  const desktop = desktopFixture()
  const calls: string[] = []
  desktop.window.setMenuBar([{
    label: "File",
    items: [
      { type: "separator" },
      { label: "Unavailable", disabled: true, onSelect() { calls.push("disabled") } },
      { label: "Recent", items: [{
        label: "Notes", checked: true, shortcut: { key: "O", shift: true },
        async onSelect(window) {
          expect(window).toBe(desktop.window)
          calls.push("notes")
        },
      }] },
    ],
  }])
  expect(desktop.menus[0].menus[0].items[2]).toEqual({
    kind: "submenu", label: "Recent",
    items: [{
      kind: "command", label: "Notes", command: 2, enabled: true, checked: true, key: "o", shift: true,
    }],
  })
  desktop.receive({ type: "menuselect", revision: 1, command: 1 })
  await desktop.receive({ type: "menuselect", revision: 1, command: 2 })
  desktop.window.setMenuBar([{ label: "File", items: [{ label: "New", onSelect() { calls.push("new") } }] }])
  desktop.receive({ type: "menuselect", revision: 1, command: 1 })
  desktop.receive({ type: "menuselect", revision: 2, command: 1 })
  expect(calls).toEqual(["notes", "new"])
})

test("dialog requests handle success, cancellation, errors and closing the window", async () => {
  const desktop = desktopFixture()
  const open = desktop.window.openFileDialog({ multiple: true, extensions: ["txt"] })
  expect(desktop.requests[0]).toEqual({ id: 1, options: { mode: "open", multiple: true, extensions: ["txt"] } })
  await expect(desktop.window.saveFileDialog()).rejects.toThrow("already open")
  desktop.receive({ type: "filedialog", id: 2, paths: null })
  desktop.receive({ type: "filedialog", id: 1, paths: ["/文档/备注.txt", "/文档/记录.txt"] })
  expect(await open).toEqual(["/文档/备注.txt", "/文档/记录.txt"])

  const save = desktop.window.saveFileDialog({ defaultName: "Notes.txt" })
  desktop.receive({ type: "filedialog", id: 2, paths: ["C:\\notes\\Notes.txt"] })
  expect(await save).toBe("C:\\notes\\Notes.txt")
  const cancelled = desktop.window.openFileDialog()
  desktop.receive({ type: "filedialog", id: 3, paths: null })
  expect(await cancelled).toBeNull()
  const failed = desktop.window.openFileDialog()
  desktop.receive({ type: "filedialog", id: 4, paths: null, error: "Could not open the panel." })
  await expect(failed).rejects.toThrow("Could not open the panel.")
  const pending = desktop.window.saveFileDialog()
  desktop.dispose()
  expect(await pending).toBeNull()
  expect(await desktop.window.openFileDialog()).toBeNull()
})

test("title-bar metrics become the window's safe area and only notify on change", () => {
  const desktop = desktopFixture()
  const seen: unknown[] = []
  const stop = observe(() => { seen.push(desktop.window.safeArea.get()) })
  expect(desktop.window.safeArea.get()).toEqual({ top: 0, right: 0, bottom: 0, left: 0, titleBar: { height: 0, left: 0, right: 0 } })

  const controls = { x: 20, y: 9, width: 58, height: 14 }
  desktop.setTitleBar({ left: 78, right: 0, height: 32, controls })
  expect(desktop.window.safeArea.get()).toEqual({
    top: 32, right: 0, bottom: 0, left: 0, titleBar: { height: 32, left: 78, right: 0 }, controls,
  })
  expect(desktop.window.titleBar.get()).toEqual({ left: 78, right: 0, height: 32, controls })

  desktop.setTitleBar({ left: 78, right: 0, height: 32, controls: { ...controls } })
  expect(seen).toHaveLength(2)

  // A full-screen window reports no title bar.
  desktop.setTitleBar(undefined)
  expect(desktop.window.safeArea.get().top).toBe(0)
  expect(desktop.window.safeArea.get().controls).toBeUndefined()
  expect(seen).toHaveLength(3)
  stop()
})

test("a configured title-bar height reserves space independently of the native button bounds", () => {
  const desktop = desktopFixture()
  const controls = { x: 662, y: 0, width: 138, height: 32 }
  const system = { left: 0, right: 138, height: 32, controls }
  desktop.setTitleBar(system, 56)
  expect(desktop.window.titleBar.get()).toEqual(system)
  expect(desktop.window.safeArea.get()).toEqual({
    top: 56, left: 0, right: 0, bottom: 0, titleBar: { left: 0, right: 138, height: 56 }, controls,
  })
  desktop.setTitleBar({ ...system, height: 36 }, 56)
  expect(desktop.window.titleBar.get().height).toBe(36)
  expect(desktop.window.safeArea.get().titleBar.height).toBe(56)
  desktop.setTitleBar({ ...system, height: 36 }, 24)
  expect(desktop.window.safeArea.get().top).toBe(36)
  desktop.setTitleBar(undefined, 56)
  expect(desktop.window.safeArea.get()).toEqual({
    top: 56, left: 0, right: 0, bottom: 0, titleBar: { left: 0, right: 0, height: 56 },
  })
  desktop.setTitleBar()
  expect(desktop.window.safeArea.get().top).toBe(0)
})
