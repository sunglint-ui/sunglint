// Checks the portal and the parts of a window frame that Sunglint handles itself. The services are fake ones
// on a bus of its own, so nothing opens on the real desktop:
//
// packages/native/scripts/linux-dev.sh nested dbus-run-session bun packages/native/test/fixtures/linux-desktop.ts
import { Col, Paragraph, Rect, Row, WindowDragRegion, useSafeArea, type Accessor, type SafeAreaInsets, type Size } from "@sunglint/ui"
import { createComponent } from "@sunglint/ui/host"
import { runNativeApp, type NativeApp, type NativeWindow } from "../../src/app"
import {
  connectDesktop, eventually, expectEvents, hear, heard, hyprctl, left, screenSize, startDesktop, startInput, until, windows,
} from "./linux-driver"

let input: ReturnType<typeof startInput> | undefined

async function services(app: NativeApp): Promise<void> {
  let mode = ""
  const window = await app.createWindow({ title: "services", width: 400, height: 300 }, () => createComponent(Rect, {
    width: "100%", height: "100%", draw(canvas) { mode = canvas.theme.mode },
  }))
  const portal = await connectDesktop()
  await until("the first frame", () => mode !== "")
  expectEvents("the first frame follows the color scheme", [mode], ["dark"])
  portal("scheme 2")
  await until("the light theme", () => mode === "light")
  portal("scheme 1")
  await until("the dark theme", () => mode === "dark")
  console.log(JSON.stringify({ passed: "a change of the color scheme arrives" }))

  const ask = async <T>(request: Promise<T>, answer: string): Promise<string[]> => {
    heard.length = 0
    await Promise.race([request, until("the portal", () => heard.length > 0)])
    portal(answer)
    const result = await Promise.race([request.catch(error => String(error)), Bun.sleep(3000).then(() => "no answer")])
    return [...heard, JSON.stringify(result)]
  }
  expectEvents("a dialog opens several files",
    await ask(window.openFileDialog({ title: "Pick", multiple: true, extensions: ["png"] }), "answer 0 file:///tmp/a%20b.png file:///%E5%9C%96.PNG"),
    ['OpenFile parent=wayland:1 title=Pick directory=false filters=[("Supported files", [(uint32 0, "*.[pP][nN][gG]")])] multiple=true',
      '["/tmp/a b.png","/圖.PNG"]'])
  expectEvents("a dialog picks a place to save",
    await ask(window.saveFileDialog({ defaultName: "note.md", extensions: ["md", "txt"] }), "answer 0 file:///tmp/note.md"),
    ['SaveFile parent=wayland:1 title= current_name="note.md" filters=[("MD (*.md)", [(uint32 0, "*.[mM][dD]")]), ("TXT (*.txt)", [(0, "*.[tT][xX][tT]")])]',
      '"/tmp/note.md"'])
  const plain = "OpenFile parent=wayland:1 title= directory=true multiple=false"
  expectEvents("a cancelled dialog returns nothing", await ask(window.openFileDialog({ directories: true }), "answer 1"), [plain, "null"])
  expectEvents("a failed dialog is an error", await ask(window.openFileDialog({ directories: true }), "answer 2"),
    [plain, '"Error: The file dialog ended without an answer."'])

  // The compositor's name for the window ends when it is hidden.
  window.hide()
  await until("the window to hide", () => !window.visible.get())
  window.show()
  expectEvents("a window that returns has a new name", await ask(window.openFileDialog({ directories: true }), "answer 1"),
    [plain.replace(":1", ":2"), "null"])

  heard.length = 0
  const orphan = window.openFileDialog({})
  await until("the last dialog", () => heard.length > 0)
  await window.close()
  await until("the portal to close it", () => heard.includes("Close"))
  expectEvents("closing the window closes its dialog", [JSON.stringify(await orphan)], ["null"])

  for (const known of [false, true]) {
    const brief = await app.createWindow({ title: "brief", width: 100, height: 100 }, () => createComponent(Rect, {}))
    // By then the compositor has told the window's name, which a dialog waits for.
    if (known) await ask(brief.openFileDialog({}), "answer 1")
    heard.length = 0
    void brief.openFileDialog({})
    void brief.close()
    await Bun.sleep(150)
    if (heard.some(line => line.startsWith("OpenFile")) && heard.at(-1) !== "Close") throw new Error(`A dialog outlived its window: ${JSON.stringify(heard)}`)
  }
  console.log(JSON.stringify({ passed: "a dialog does not open for a window that is gone" }))

  await hyprctl("eval", "hl.window_rule({ match = { title = '^small$' }, float = true })")
  const small = await app.createWindow({ title: "small", width: 300, height: 200 }, () => createComponent(Rect, {}))
  await Bun.sleep(100)
  expectEvents("a small window is not maximized, whatever the compositor says", [String(small.maximized.get())], ["false"])
  await small.close()
}

const appName = "sunglint-linux-desktop"
let safeArea: Accessor<SafeAreaInsets> | undefined
let size: Readonly<Size> = { width: 0, height: 0 }
let pointer = false

/** A window without a system frame. The compositor knows it by the application's name. */
function openFrame(app: NativeApp): Promise<NativeWindow> {
  return app.createWindow({
    title: "frame", width: 500, height: 300, frameless: true,
    onResize: next => { size = next },
    onBeforeClose() {
      hear("close")
      return false
    },
  }, () => {
    safeArea = useSafeArea()
    return createComponent(Col, {
      width: "100%", height: "100%",
      get children() {
        return [
          createComponent(Row, { height: 36, align: "stretch", get children() { return createComponent(WindowDragRegion, {}) } }),
          createComponent(Rect, {
            grow: 1, onPointerEnter: () => { pointer = true }, onPointerLeave: () => { pointer = false },
            onClick: () => hear("click"),
          }),
          createComponent(Paragraph, { fontSize: 20, runs: [{ text: "Link", href: "https://example.com/a?b=c" }] }),
        ]
      },
    })
  })
}

async function frame(window: NativeWindow): Promise<void> {
  const place = async () => (await windows()).find(window => window.title === appName)!
  if (!(await place()).floating) await hyprctl("eval", "hl.dispatch(hl.dsp.window.float({ action = 'set' }))")
  await eventually("a floating window", async () => (await place()).floating)
  await hyprctl("eval", "hl.dispatch(hl.dsp.window.resize({ x = 500, y = 300 }))")
  await hyprctl("eval", "hl.dispatch(hl.dsp.window.move({ x = 200, y = 200 }))")
  await until("the floating size", () => size.width === 500 && size.height === 300)
  await eventually("the window to settle", async () => (await place()).at[0] === 200)
  await Bun.sleep(100)
  const screen = await screenSize()
  const at = async (x: number, y: number) => {
    const { at: [left, top] } = await place()
    return `move ${Math.round(left + x)} ${Math.round(top + y)}`
  }
  const go = async (...lines: string[]) => input!.drive(...lines)
  const press = `press ${left}`, release = `release ${left}`

  await go(`extent ${screen.width} ${screen.height}`, await at(200, 200))
  const { titleBar } = safeArea!()
  // Hyprland cannot minimize, and says so. That leaves two buttons.
  expectEvents("the safe area leaves room for the buttons", [`${titleBar.height} ${titleBar.left} ${titleBar.right}`, String(pointer)], ["36 0 92", "true"])
  expectEvents("the content is clicked", await go(press, release), ["click"])
  await go(await at(10, 290), press, release)
  await until("the portal", () => heard.length > 0)
  expectEvents("a link opens in the browser", heard, ["OpenURI https://example.com/a?b=c"])
  await go(await at(200, 18))
  expectEvents("the title bar takes the pointer from the content", [String(pointer)], ["false"])

  const before = await place()
  await go(press, await at(210, 18))
  await go(await at(260, 68), await at(300, 98))
  await go(release)
  const after = await place()
  const moved = [0, 1].map(axis => after.at[axis]! - before.at[axis]!)
  if (Math.hypot(...moved) < 40 || String(after.size) !== String(before.size)) throw new Error(`The drag moved the window by ${moved}.`)
  console.log(JSON.stringify({ passed: "a drag moves the window", moved }))
  await go(await at(200, 200))
  await until("the pointer to return", () => pointer)
  expectEvents("the content hears the pointer again", await go(press, release), ["click"])

  await go(await at(499, 150), press)
  await go(await at(530, 150), await at(560, 150))
  await go(release)
  await until("the wider window", () => size.width > 520)
  if ((await place()).at[0] !== after.at[0] || size.height !== 300) throw new Error("Resizing the right edge moved another one.")
  console.log(JSON.stringify({ passed: "an edge resizes the window", width: size.width }))

  const normal = size.width
  const doubleClick = async () => go(await at(200, 18), press, release, press, release)
  await doubleClick()
  await until("the maximized window", () => window.maximized.get() && size.width > normal)
  await doubleClick()
  await until("the restored window", () => !window.maximized.get() && size.width === normal)
  console.log(JSON.stringify({ passed: "a double click maximizes and restores" }))
  const button = async (index: number) => at(size.width - 92 + 46 * index + 23, 18)
  await go(await button(0), press, release)
  await until("the maximize button", () => window.maximized.get())
  await go(await button(0), press, release)
  await until("the restore button", () => !window.maximized.get())
  console.log(JSON.stringify({ passed: "its button maximizes and restores" }))
  expectEvents("a press that leaves the button does nothing", await go(await button(1), press, await at(200, 200), release), [])
  expectEvents("the close button asks", await go(await button(1), press, release), ["close"])

  window.setWindowControlsVisible(false)
  await until("the buttons to go", () => safeArea!().titleBar.right === 0)
  expectEvents("a hidden button cannot be clicked", await go(await button(1), press, release), [])
  window.setFullscreen(true)
  await until("the title bar to go", () => safeArea!().top === 0)
  console.log(JSON.stringify({ passed: "fullscreen has no title bar" }))
}

async function script(app: NativeApp): Promise<void> {
  const window = await openFrame(app)
  await services(app)
  input = startInput()
  await frame(window)
  console.log(JSON.stringify({ event: "done" }))
}

if (Bun.isMainThread) await startDesktop()
await runNativeApp(import.meta.url, { name: appName }, app => {
  script(app).catch(error => console.log(JSON.stringify({ event: "failed", message: String(error) })))
    .finally(() => {
      input?.stop()
      return app.quit({ force: true })
    })
})
