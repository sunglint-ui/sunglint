// Drives the menu bar of a window with a virtual mouse and keyboard. Run it in a compositor of its own:
//
// packages/native/scripts/linux-dev.sh nested bun packages/native/test/fixtures/linux-menu.ts [SCREENSHOT.png]
import { Rect, createOverlayAnchor, rawColor, signal, type Child, type PointerCursor } from "@sunglint/ui"
import { createComponent, type ViewHost } from "@sunglint/ui/host"
import { runNativeApp, type NativeMenu } from "../../src/app"
import { Application, Window, useCommand, type WindowMenuContext } from "../../src/platform/declarations"
import { chord, click, eventually, expectEvents, hear, heard, startInput, tap, until, windows } from "./linux-driver"

const key = { escape: 1, backspace: 14, e: 18, enter: 28, ctrl: 29, a: 30, s: 31, shift: 42, c: 46, alt: 56, meta: 125, f10: 68, up: 103, left: 105, right: 106, down: 108 }
const bar = 28, row = 28
let input: ReturnType<typeof startInput> | undefined
const drive = (...lines: string[]) => input!.drive(...lines)
const screenshot = process.argv[2]
const select = (name: string) => ({ onSelect: () => hear(name) })

const full: readonly NativeMenu<WindowMenuContext>[] = [
  { label: "File", items: [
    { label: "Save", shortcut: { key: "s" }, ...select("save") },
    { label: "Save As…", shortcut: { key: "s", shift: true }, ...select("save as") },
    { type: "separator" },
    { label: "Revert", disabled: true, shortcut: { key: "e" }, ...select("revert") },
    { label: "Recent", items: [{ label: "First", ...select("first") }, { label: "Second", checked: true, ...select("second") }] },
  ] },
  { label: "Edit", items: [{ label: "Copy", shortcut: { key: "c" }, command: "copy" }] },
]
const menus = signal(full)
let contentHeight = 0
let top = 0

async function script(): Promise<void> {
  const { size } = await eventually("the window", async () => (await windows()).find(window => window.title === "menus"))
  input = startInput()
  await Bun.sleep(100)
  // The title bar, if this desktop leaves it to us.
  top = size[1] - bar - contentHeight
  if (top < 0 || top > 60) throw new Error(`The content is ${contentHeight} high in a window of ${size[1]}.`)
  // Where the pointer meets each menu, and the rows of the one below File.
  const file = [20, top + 14] as const, edit = [62, top + 14] as const
  const inFile = (index: number, below = 0) => [60, top + bar + 5 + index * row + below + 14] as const
  const recent = inFile(3, 9)
  const inRecent = (index: number) => [270, recent[1] + index * row] as const
  await drive(`extent ${size[0]} ${size[1]}`, ...click(400, 400))

  expectEvents("a shortcut goes to the menu alone", await drive(...chord([key.ctrl], key.s)), ["save"])
  expectEvents("Shift tells shortcuts apart", await drive(...chord([key.ctrl, key.shift], key.s)), ["save as"])
  expectEvents("a menu copies before the text field does", await drive(...chord([key.ctrl], key.c)), ["copy in the field"])
  expectEvents("the content gets the shortcut of a disabled item", await drive(...chord([key.ctrl], key.e)), ["field key ctrl+e"])

  // The content may want F10 for itself, so it hears that key first.
  for (const more of [key.alt, key.meta]) {
    expectEvents("another modifier makes another shortcut", await drive(...chord([key.ctrl, more], key.s)), ["field key ctrl+s"])
  }

  expectEvents("the keyboard walks to a submenu", await drive(...[key.f10, key.up, key.right, key.down, key.enter].flatMap(tap)),
    ["field key F10", "second"])
  expectEvents("F10 is a key again", await drive(...tap(key.a)), ["field key a", "field text a"])
  expectEvents("open menus take every key", await drive(...[key.f10, key.a, key.backspace, key.escape].flatMap(tap)), ["field key F10"])
  expectEvents("arrows change the menu", await drive(...[key.f10, key.right, key.enter].flatMap(tap)), ["field key F10", "copy in the field"])

  // A menu appears with the next frame, so whoever clicks in it comes later.
  const openFile = () => drive(...click(...file))
  await openFile()
  expectEvents("a click chooses an item", await drive(...click(...inFile(0))), ["save"])
  await openFile()
  await drive(`move ${edit.join(" ")}`)
  expectEvents("the pointer changes the open menu", await drive(...click(60, inFile(0)[1])), ["copy in the field"])
  await openFile()
  await drive(`move ${recent.join(" ")}`)
  if (screenshot) {
    await drive(`move ${inRecent(0).join(" ")}`)
    await Bun.sleep(200)
    await Bun.spawn(["grim", screenshot]).exited
  }
  expectEvents("a click chooses from a submenu", await drive(...click(...inRecent(0))), ["first"])
  await openFile()
  await drive(`move ${recent.join(" ")}`)
  expectEvents("a click beside an open submenu counts", await drive(...click(...inFile(0))), ["save"])
  await openFile()
  expectEvents("a disabled item keeps the menu open", await drive(...click(...inFile(2, 9)), ...click(...inFile(0))), ["save"])
  await openFile()
  expectEvents("a second click closes the menu", await drive(...click(...file), ...tap(key.a)), ["field key a", "field text a"])
  await openFile()
  expectEvents("a click elsewhere only closes the menu", await drive(...click(400, 400)), [])
  expectEvents("the field kept the focus all along", await drive(...tap(key.a)), ["field key a", "field text a"])

  const before = contentHeight
  menus.set([])
  await until("the bar to go", () => contentHeight === before + bar)
  expectEvents("a removed menu has no shortcuts", await drive(...chord([key.ctrl], key.s)), ["field key ctrl+s"])
  expectEvents("F10 without menus does nothing", await drive(...tap(key.f10), ...tap(key.a)), ["field key F10", "field key a", "field text a"])
  menus.set(full)
  await until("the bar to return", () => contentHeight === before)
  console.log(JSON.stringify({ event: "done" }))
}

function Field(): Child {
  const anchor = createOverlayAnchor()
  useCommand("copy", () => { hear("copy in the field") }, { focusWithin: anchor })
  let connection: { focus(): void } | undefined
  return createComponent(Rect, {
    width: "100%", height: "100%", cursor: "text" as PointerCursor, style: { fill: rawColor("#406080") }, anchorRef: anchor,
    onClick: () => { hear("field click"); connection?.focus() },
    connect(host: ViewHost) {
      return connection = host.textInput!.connect({
        label: "field", mode: "editor", setFocused() {}, isComposing: () => false, characterBounds() {}, reposition() {},
        compositionStart() {}, compositionEnd() {},
        keyDown: (event: { key: string; ctrlKey: boolean }) => hear(`field key ${event.ctrlKey ? "ctrl+" : ""}${event.key}`),
        command(command: string) { hear(`field ${command}`); return true },
        copy: () => { hear("field copy"); return "copied" },
        textUpdate: (update: { text: string }) => hear(`field text ${update.text}`),
      })!
    },
  })
}

await runNativeApp(import.meta.url, { name: "sunglint-linux-menu" }, app => {
  script().catch(error => console.log(JSON.stringify({ event: "failed", message: String(error), heard })))
    .finally(() => {
      input?.stop()
      return app.quit({ force: true })
    })
  return () => createComponent(Application, {
    mainWindow: "main",
    get children() {
      return createComponent(Window, {
        id: "main", title: "menus", size: { width: 800, height: 600 }, menu: menus,
        onResize: ({ height }) => { contentHeight = height },
        get children() { return createComponent(Field, {}) },
      })
    },
  })
})
