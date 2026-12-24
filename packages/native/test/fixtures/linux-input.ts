// Drives a window with a virtual mouse and keyboard, and checks what its views hear. Run it in a compositor of its own:
//
// packages/native/scripts/linux-dev.sh nested bun packages/native/test/fixtures/linux-input.ts
import { Rect, Row, rawColor, useClipboard, type Clipboard, type PointerCursor } from "@sunglint/ui"
import { createComponent, type ViewHost } from "@sunglint/ui/host"
import { runNativeApp, type NativeApp, type NativeWindow } from "../../src/app"
import { chord, click, expectEvents, hear, heard, left, right, startInput, tap, until } from "./linux-driver"

const key = { backspace: 14, e: 18, ctrl: 29, a: 30, apostrophe: 40, shift: 42, z: 44, x: 45, c: 46, v: 47, arrowLeft: 105 }
let lastMove = ""
let clipboard: Clipboard | undefined

function pad() {
  return createComponent(Rect, {
    width: 400, height: "100%", cursor: "grab" as PointerCursor, tabIndex: 0, style: { fill: rawColor("#406080") },
    onPointerEnter: () => hear("enter"),
    onPointerLeave: () => hear("leave"),
    onClick: () => hear("click"),
    onContextMenu: () => hear("menu"),
    onWheel(event) {
      hear(`wheel ${event.deltaX},${event.deltaY} ${event.precise ? "precise" : "notch"} ${event.phase ?? "-"}`)
      return { x: event.deltaX, y: event.deltaY }
    },
    interact: target => (["pointerdown", "pointermove", "pointerup", "pointercancel"] as const).map(type =>
      target.on(type, event => {
        const text = `${event.type} ${event.canvasPosition.x},${event.canvasPosition.y} ${event.buttons}`
        if (event.type === "move") lastMove = text
        if (event.type !== "move" || event.buttons !== 0) hear(text)
      })),
  })
}

const focusField: Record<string, () => void> = {}

/** A control that takes text, as an editor or as a terminal does. */
function field(name: string, mode: "editor" | "stream") {
  const common = {
    label: name,
    setFocused: (focused: boolean) => hear(`${name} ${focused ? "focus" : "blur"}`),
    keyDown: (event: { key: string; ctrlKey: boolean; repeat?: boolean }) =>
      hear(`${name} key ${event.ctrlKey ? "ctrl+" : ""}${event.key}${event.repeat ? " again" : ""}`),
    command(command: string) {
      hear(`${name} ${command}`)
      return true
    },
    copy: () => "copied",
    cut: () => hear(`${name} cut`),
    paste: (text: string) => hear(`${name} paste ${text.length > 40 ? text.length : text}`),
  }
  let connection: { focus(): void } | undefined
  let composing = false
  focusField[name] = () => connection?.focus()
  return createComponent(Rect, {
    width: 300, height: "100%", cursor: "text" as PointerCursor, style: { fill: rawColor(mode === "editor" ? "#608040" : "#804060") },
    onClick: focusField[name],
    connect(host: ViewHost) {
      const input = host.textInput!
      return connection = mode === "stream"
        ? input.connect({
          ...common, mode, onCommit: text => hear(`${name} text ${text}`),
          onPreedit: preedit => hear(`${name} preedit ${preedit ? `${preedit.text} ${preedit.selectionStart}` : "none"}`),
        })
        : input.connect({
          ...common, mode, isComposing: () => composing, characterBounds() {}, reposition() {},
          compositionStart() { composing = true; hear(`${name} composes`) },
          compositionEnd(cancelled: boolean) { composing = false; hear(`${name} ${cancelled ? "cancels" : "composed"}`) },
          textUpdate: update => hear(`${name} text ${update.text}`),
        })!
    },
  })
}

let input: ReturnType<typeof startInput>
const drive = (...lines: string[]) => input.drive(...lines)

/** Some compositors look for the window under the pointer only when it moves. */
async function untilReturned(what: string, event: string, x: number): Promise<void> {
  let step = 0
  await until(`${what} to return`, () => {
    if (input.idle()) input.post(`move ${x + ++step % 2} 100`)
    return heard.includes(event)
  })
  await drive()
}

async function pointer(window: NativeWindow): Promise<void> {
  expectEvents("the pointer enters", await drive("move 100 100"), ["enter"])
  // One step at a time, since moves that arrive together are merged.
  const drag = []
  for (const step of [`press ${left}`, "move 150 120", "move 900 130", `release ${left}`, "move 120 120"]) drag.push(await drive(step))
  expectEvents("a drag keeps its target outside the view", drag.flat(),
    ["down 100,100 1", "move 150,120 1", "leave", "move 900,130 1", "up 900,130 0", "enter"])
  expectEvents("the right button opens a menu", await drive(`press ${right}`, `release ${right}`), ["menu"])
  expectEvents("the wheel scrolls by notches", await drive("notch 0 1", "notch 0 -2", "notch 1 1"),
    ["wheel 0,48 notch -", "wheel 0,-96 notch -", "wheel 48,0 notch -"])
  expectEvents("a touchpad scroll begins and ends", await drive("finger 0 10", "finger 0 5", "lift 0"),
    ["wheel 0,10 precise began", "wheel 0,5 precise changed", "wheel 0,0 precise ended"])

  await drive("move 100 100", `press ${left}`)
  heard.length = 0
  window.hide()
  // Some compositors release the button first. Others only take the pointer away.
  await until("the press to end", () => heard.some(event => /^(up|cancel)/.test(event)))
  if (heard.includes("click")) throw new Error("Hiding a window clicked what was pressed.")
  window.show()
  await untilReturned("the pointer", "enter", 100)
  expectEvents("a release after the window came back is not a click", await drive(`release ${left}`), [])

  // The queue must not grow with the mouse while the UI is busy.
  await drive(`press ${left}`)
  heard.length = 0
  input.post(...Array.from({ length: 300 }, (_, index) => `move ${50 + index} 200`))
  const resume = performance.now() + 500
  while (performance.now() < resume) { /* a slow frame */ }
  await until("the virtual mouse", input.idle)
  await Bun.sleep(60)
  const moves = heard.length
  if (moves === 0 || moves > 100 || lastMove !== "move 349,200 1") throw new Error(`${moves} moves, the last one ${lastMove}.`)
  console.log(JSON.stringify({ passed: "a busy UI gets merged moves", sent: 300, heard: moves }))
  await drive(`release ${left}`)
}

async function keyboard(window: NativeWindow): Promise<void> {
  expectEvents("a click focuses the editor", (await drive(...click(500, 100))).filter(event => event !== "leave"), ["editor focus"])
  expectEvents("letters are typed", await drive(...tap(key.a), ...chord([key.shift], key.a)),
    ["editor key a", "editor text a", "editor key A", "editor text A"])
  expectEvents("editing keys become commands", await drive(...tap(key.backspace), ...chord([key.ctrl], key.backspace), ...tap(key.arrowLeft)),
    ["editor deleteBackward", "editor deleteWordBackward", "editor key ArrowLeft"])

  heard.length = 0
  input.post(`down ${key.arrowLeft}`)
  await until("the key to repeat", () => heard.filter(event => event.endsWith("again")).length >= 5)
  const released = await drive(`up ${key.arrowLeft}`)
  if (released.length > 2 || (await drive()).length > 0) throw new Error("A released key kept repeating.")
  console.log(JSON.stringify({ passed: "a held key repeats until its release" }))

  await drive(`down ${key.arrowLeft}`)
  window.hide()
  await Bun.sleep(100)
  heard.length = 0
  await Bun.sleep(700)
  if (heard.some(event => event.includes("key"))) throw new Error("A hidden window kept repeating a key.")
  window.show()
  await untilReturned("the focus", "editor focus", 500)
  expectEvents("a key held since before the focus stays silent", await drive(`up ${key.arrowLeft}`), [])

  expectEvents("dead keys combine", await drive("keymap us intl", ...tap(key.apostrophe), ...tap(key.e)), ["editor text é"])
  expectEvents("shortcuts keep Latin names on a Russian layout",
    await drive("keymap us,ru ,", "layout 1", ...tap(key.a), ...chord([key.ctrl], key.z)),
    ["editor key a", "editor text ф", "editor key ctrl+z"])
  await drive("layout 0")

  await drive(...click(800, 100))
  expectEvents("a terminal gets the keys themselves", await drive(...tap(key.backspace), ...chord([key.ctrl], key.c), ...tap(key.a)),
    ["terminal key Backspace", "terminal key ctrl+c", "terminal key a", "terminal text a"])
  expectEvents("a terminal copies and pastes with Shift", await drive(
    ...chord([key.ctrl, key.shift], key.c), ...chord([key.ctrl, key.shift], key.v),
  ), ["terminal paste copied"])
  expectEvents("a terminal cannot cut", await drive(...chord([key.ctrl, key.shift], key.x)), ["terminal key ctrl+X"])
}

async function run(command: string[], stdin: string | Uint8Array = ""): Promise<Uint8Array> {
  // wl-copy leaves a process behind that serves what it copied. It must not hold our pipe open.
  const child = Bun.spawn(command, { stdin: new Blob([stdin]), stdout: command[0] === "wl-copy" ? "ignore" : "pipe", stderr: "ignore" })
  const output = child.stdout ? await new Response(child.stdout).bytes() : new Uint8Array()
  await child.exited
  return output
}
const pasted = async (...options: string[]) => new TextDecoder().decode(await run(["wl-paste", "-n", ...options]))

async function clipboards(): Promise<void> {
  const paste = chord([key.ctrl], key.v)
  await drive(...click(500, 100))
  expectEvents("a control copies and cuts", [
    ...await drive(...chord([key.ctrl], key.c)), await pasted(),
    ...(await run(["wl-copy", "-c"]), await drive(...chord([key.ctrl], key.x))), await pasted(),
  ], ["copied", "editor cut", "copied"])
  expectEvents("a paste of our own text", await drive(...paste), ["editor paste copied"])

  await run(["wl-copy", "--"], "from another program ✂")
  await Bun.sleep(100)
  expectEvents("a paste from another program", await drive(...paste), ["editor paste from another program ✂"])
  expectEvents("the clipboard API reads the same", [await clipboard!.readText()], ["from another program ✂"])

  await clipboard!.writeText("ours again")
  expectEvents("a copy can be read at once", [await clipboard!.readText()], ["ours again"])

  // More than a pipe holds, in both directions.
  const long = "0123456789".repeat(500_000)
  await run(["wl-copy", "--"], long)
  await Bun.sleep(100)
  heard.length = 0
  input.post(...paste)
  await until("the long paste", () => heard.length > 0)
  expectEvents("a long paste", heard, [`editor paste ${long.length}`])
  await clipboard!.writeText(long + "!")
  expectEvents("a long copy", [String((await pasted()) === long + "!")], ["true"])

  const stuck = Bun.spawn(["sh", "-c", "wl-paste -n | sleep 1"], { stdout: "ignore", stderr: "ignore" })
  await Bun.sleep(200)
  expectEvents("a program that stops reading does not stop us", (await drive(...click(100, 100))).slice(-1), ["click"])
  if (stuck.exitCode !== null) throw new Error("Nothing was stuck.")
  await stuck.exited
  await drive(...click(500, 100))

  const png = Uint8Array.fromBase64("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==")
  await clipboard!.writeImage(png, "image/png")
  expectEvents("a copied image", [(await pasted("-l")).trim(), (await run(["wl-paste", "-t", "image/png"])).toHex()],
    ["image/png", png.toHex()])
  await run(["wl-copy", "-t", "image/png"], png)
  await Bun.sleep(100)
  const image = await clipboard!.readImage()
  expectEvents("an image from another program", [image!.mimeType, image!.bytes.toHex()], ["image/png", png.toHex()])
  expectEvents("an image is not text", [await clipboard!.readText()], [""])
  expectEvents("pasting it types nothing", await drive(...paste), [])

  // A program that hangs may cost a moment, but not the application.
  const hung = Bun.spawn(["wl-copy", "--foreground", "--", "never"], { stdout: "ignore", stderr: "ignore" })
  await Bun.sleep(100)
  hung.kill("SIGSTOP")
  const start = performance.now()
  const error = await clipboard!.readText().then(() => "none", (error: Error) => String(error.cause ?? error))
  hung.kill("SIGKILL")
  if (!error.includes("does not answer") || performance.now() - start > 4000) throw new Error(`A hung clipboard: ${error}`)
  console.log(JSON.stringify({ passed: "a program that hangs is given up" }))
}

async function inputMethod(app: NativeApp, window: NativeWindow): Promise<void> {
  await drive("field", ...click(500, 100))
  expectEvents("an editor wants text", await drive("field"), ["field 0"])
  expectEvents("text is composed, changed and committed",
    await drive("compose ni 2 -", "compose 你好吗 6 -", "compose - 0 你好", "compose 😀 4 啊", "compose - 0 -"), [
      "editor composes", "editor text ni", "editor text 你好吗", "editor text 你好", "editor composed",
      "editor text 啊", "editor composes", "editor text 😀", "editor cancels",
    ])
  await drive(...click(800, 100))
  expectEvents("a terminal says what it is", await drive("field"), ["field 13"])
  expectEvents("a terminal shows what is composed", await drive("compose 中文 3 -", "compose - 0 中文"),
    ["terminal preedit 中文 1", "terminal preedit none", "terminal text 中文"])

  await drive("compose ni 2 -")
  expectEvents("a click elsewhere ends the composition", (await drive(...click(500, 100))).slice(-1), ["editor focus"])
  expectEvents("and leaves nothing behind", await drive("compose - 0 好"), ["editor text 好"])
  await drive("compose ni 2 -")
  heard.length = 0
  window.hide()
  await until("the composition to end", () => heard.includes("editor cancels"))
  focusField.terminal!()
  await Bun.sleep(50)
  expectEvents("a hidden window wants no text", (await drive("field")).filter(event => event.startsWith("field")), ["field none"])
  focusField.editor!()
  // Hyprland leaves the focus on the last window even after it is gone, unless another one takes it.
  const other = await app.createWindow({ title: "other", width: 100, height: 100 }, () => createComponent(Rect, {}))
  await until("the other window's focus", () => other.focused.get())
  await other.close()
  window.show()
  await untilReturned("the focus", "editor focus", 500)
  expectEvents("a window that returns composes again", await drive("field", "compose - 0 好"), ["field 0", "editor text 好"])
}

async function script(app: NativeApp): Promise<void> {
  input = startInput()
  let width = 0
  let height = 0
  const window = await app.createWindow({
    title: "input", width: 1000, height: 400,
    onResize: size => ({ width, height } = size),
  }, () => {
    clipboard = useClipboard()
    return createComponent(Row, {
      width: "100%", height: "100%",
      get children() { return [pad(), field("editor", "editor"), field("terminal", "stream")] },
    })
  })
  // Now positions on the screen are positions in the window.
  window.setFullscreen(true)
  await until("fullscreen", () => width >= 1000 && height > 400)
  await Bun.sleep(200)
  await drive(`extent ${width} ${height}`, `move ${width - 1} 10`)
  await inputMethod(app, window)
  await drive(...click(100, 100), `move ${width - 1} 10`)
  await pointer(window)
  await keyboard(window)
  await clipboards()
  console.log(JSON.stringify({ event: "done" }))
}

await runNativeApp(import.meta.url, { name: "sunglint-linux-input" }, app => {
  script(app).catch(error => console.log(JSON.stringify({ event: "failed", message: String(error) })))
    .finally(() => {
      input?.stop()
      return app.quit({ force: true })
    })
})
