// Opens overlays that reach beyond their window, and checks what the screen shows and what a virtual mouse meets.
// Run it in a compositor of its own:
//
// packages/native/scripts/linux-dev.sh nested bun packages/native/test/fixtures/linux-overlay.ts [SCREENSHOT.png]
import { Col, Overlay, Rect, createOverlayAnchor, rawColor, signal, type Child, type OverlayPlacement } from "@sunglint/ui"
import { createComponent, type ViewHost } from "@sunglint/ui/host"
import { runNativeApp, type NativeApp, type NativeWindow } from "../../src/app"
import {
  click, eventually, expectEvents, hear, heard, hyprctl, left, screenSize, startDragSource, startInput, tap, until, windows,
} from "./linux-driver"

const width = 300, height = 160, row = 40, rows = 6
const screenshot = process.argv[2]
const colors = { window: "#406080", menu: "#c04020", submenu: "#20a040" } as const
const open = signal(false), nested = signal(false), sliding = signal(false)
const slide = signal(0)
const drawn = { window: 0 }
let input: ReturnType<typeof startInput> | undefined
let source: ReturnType<typeof startDragSource> | undefined
const drive = (...lines: string[]) => input!.drive(...lines)
const passed = (what: string) => console.log(JSON.stringify({ passed: what }))

/** The color of one pixel, as `#rrggbb`. */
async function pixel(x: number, y: number): Promise<string> {
  const child = Bun.spawn(["grim", "-g", `${x},${y} 1x1`, "-t", "ppm", "-"], { stdout: "pipe", stderr: "inherit" })
  const bytes = await child.stdout.bytes()
  return `#${Buffer.from(bytes.subarray(-3)).toString("hex")}`
}

async function place(): Promise<{ x: number; y: number; top: number }> {
  const { at: [x, y], size } = (await windows()).find(window => window.title === "overlay")!
  // Our title bar is part of the window.
  return { x, y, top: y + size[1] - height }
}

async function moveTo(x: number, y: number): Promise<{ x: number; top: number }> {
  await hyprctl("eval", `hl.dispatch(hl.dsp.window.move({ x = ${x}, y = ${y} }))`)
  return eventually("the window to move", async () => {
    const at = await place()
    return at.x === x && at.y === y && at
  })
}

async function shows(what: string, x: number, y: number, color: string): Promise<void> {
  let seen = ""
  await eventually(`${what} at ${x},${y}`, async () => (seen = await pixel(x, y)) === color).catch(error => {
    throw new Error(`${error.message} The screen shows ${seen} instead of ${color}.`)
  })
}

async function script(window: NativeWindow): Promise<void> {
  const screen = await screenSize()
  if (!(await windows())[0]?.floating) throw new Error("The window does not float.")
  let at = await moveTo(500, 200)
  const desktop = await pixel(520, screen.height - 10)
  input = startInput()
  await Bun.sleep(100)
  await drive(`extent ${screen.width} ${screen.height}`, ...click(at.x + 20, at.top + 20))
  expectEvents("the field has the keyboard", await drive(...tap(30)), ["key a"])

  // The anchor is the last row of the window.
  open.set(true)
  await shows("the menu below the window", at.x + 60, at.top + height + row * 4.5, colors.menu)
  await shows("the window beside its menu", at.x + width - 20, at.top + 20, colors.window)
  const below = (index: number) => [at.x + 60, at.top + height + row * (index + 0.5)] as const
  expectEvents("the keyboard stays in the window", await drive(...tap(48)), ["key b"])
  expectEvents("a menu takes the mouse outside its window", await drive(...click(...below(5))), ["row 5 60,20"])

  nested.set(true)
  await shows("the submenu", at.x + 340, at.top + height + row, colors.submenu)
  await shows("the menu beside it", ...below(5), colors.menu)
  if (screenshot) await Bun.spawn(["grim", screenshot]).exited
  expectEvents("the first menu is still in its place", await drive(...click(...below(2))), ["row 2 60,20"])
  expectEvents("so is the submenu", await drive(...click(at.x + 340, at.top + height + row)), ["submenu"])
  // The surface of both is larger than either.
  await shows("nothing between them", at.x + 340, at.top + height + row * 5, desktop)
  expectEvents("the mouse passes beside them", await drive(...click(at.x + 340, at.top + height + row * 5)), [])
  nested.set(false)
  await shows("no submenu", at.x + 340, at.top + height + row, desktop)

  open.set(false)
  await shows("no menu", ...below(4), desktop)
  at = await moveTo(500, screen.height - height - 80)
  open.set(true)
  // There is no room below the window now, so the menu opens above its anchor.
  const anchor = at.top + height - row
  await shows("the menu above its anchor", at.x + 60, anchor - row * 5.5, colors.menu)
  expectEvents("a menu that turned around", await drive(...click(at.x + 60, anchor - row * 5.5)), ["row 0 60,20"])

  window.hide()
  await shows("no menu without its window", at.x + 60, anchor - row * 5.5, desktop)
  window.show()
  await eventually("the window to return", async () => (await windows()).length === 1)
  at = await moveTo(500, 200)
  // The user moved the window while its menu was open. It finds its place when it opens again.
  open.set(false)
  await until("the menu to close", () => !open.get())
  await Bun.sleep(100)
  open.set(true)
  await shows("the menu of a window that returned", at.x + 60, at.top + height + row * 4.5, colors.menu)

  // A panel that moves in every frame asks for a new place in every frame.
  sliding.set(true)
  await Bun.sleep(300)
  const before = drawn.window
  await Bun.sleep(500)
  const frames = drawn.window - before
  if (frames < 20) throw new Error(`The window drew ${frames} frames in half a second beside a moving menu.`)
  // Its color changes too, so the screen tells whether it keeps up.
  for (const color of [colors.menu, colors.submenu, colors.menu]) await shows("the moving menu", at.x + 200, at.top + height + row * 5, color)
  passed("a menu that moves in every frame")
  sliding.set(false)

  for (let round = 0; round < 40; round++) {
    open.set(round % 2 === 0)
    nested.set(round % 3 === 0)
    if (round % 7 === 0) window.hide()
    await Bun.sleep(round % 6)
    window.show()
    await Bun.sleep(round % 5)
  }
  open.set(true)
  nested.set(false)
  await eventually("the window to return", async () => (await windows()).length === 1)
  at = await moveTo(500, 200)
  open.set(false)
  await Bun.sleep(100)
  open.set(true)
  await shows("the menu after all that", at.x + 60, at.top + height + row * 4.5, colors.menu)
  passed("menus and windows that come and go")

  source = startDragSource()
  const { at: [x, y] } = await eventually("the drag source", async () => (await windows()).find(window => window.title === "drag source"))
  source.offer("text/uri-list", 0, "copy", "file:///tmp/a.txt")
  await Bun.sleep(50)
  await drive(`move ${x + 100} ${y + 100}`, `press ${left}`, `move ${x + 90} ${y + 90}`)
  // Positions travel as fractions of the screen, and this one is exact.
  const drop = screen.height * 3 / 4
  await drive(`move ${at.x + 50} ${drop - 5}`, `move ${at.x + 60} ${drop}`)
  await drive(`release ${left}`)
  await until("the file", () => heard.some(line => line.startsWith("drop")))
  expectEvents("a menu takes files outside its window", heard.filter(line => line.startsWith("drop")), [`drop 60,${drop - at.top} a.txt`])
  await window.close()
}

function view(): Child {
  const anchor = createOverlayAnchor()
  let field: { focus(): void } | undefined
  const placement = (): OverlayPlacement => sliding.get()
    ? { kind: "point", x: 1 + slide.get() % 40, y: height + slide.get() % 20 }
    : { kind: "anchor", anchor, side: "bottom", align: "start", gap: 0 }
  return createComponent(Rect, {
    width: "100%", height: "100%", style: { fill: rawColor(colors.window) },
    onClick: () => field?.focus(),
    connect(host: ViewHost) {
      return field = host.textInput!.connect({
        label: "field", mode: "editor", setFocused() {}, isComposing: () => false, characterBounds() {}, reposition() {},
        compositionStart() {}, compositionEnd() {}, command: () => true, copy: () => "", cut() {}, paste() {}, textUpdate() {},
        keyDown: (event: { key: string }) => hear(`key ${event.key}`),
      })!
    },
    children: [
      createComponent(Col, { children: [
        createComponent(Rect, { width: 200, height: height - row }),
        createComponent(Rect, { width: 200, height: row, anchorRef: anchor, style: { fill: rawColor("#e0e0e0") } }),
      ] }),
      createComponent(Overlay, {
        get open() { return open.get() },
        placement, width: 240, margin: 0,
        get style() { return { fill: rawColor(sliding.get() && slide.get() % 60 >= 30 ? colors.submenu : colors.menu) } },
        get children() {
          return createComponent(Col, {
            onDragOver() {},
            onDrop: event => hear(`drop ${event.canvasPosition.x},${event.canvasPosition.y} ${event.files.map(file => file.name).join(" ")}`),
            children: Array.from({ length: rows }, (_, index) => createComponent(Rect, {
            width: 240, height: row,
            onClick: event => hear(`row ${index} ${Math.round(event.position.x)},${Math.round(event.position.y)}`),
          })),
          })
        },
      }),
      createComponent(Overlay, {
        get open() { return nested.get() && open.get() },
        placement: { kind: "point", x: 260, y: height }, width: 160, margin: 0, style: { fill: rawColor(colors.submenu) },
        get children() { return createComponent(Rect, { width: 160, height: row * 2, onClick: () => hear("submenu") }) },
      }),
    ],
  })
}

async function start(app: NativeApp): Promise<void> {
  const window = await app.createWindow({
    title: "overlay", width, height, overlayOutpaint: true,
    onFrame() {
      drawn.window++
      if (sliding.get()) slide.set(slide.get() + 1)
    },
  }, view)
  await eventually("the window", async () => (await windows()).length === 1)
  await script(window)
  console.log(JSON.stringify({ event: "done" }))
  await app.quit()
}

// An application that waits before its first window has none, and ends.
await hyprctl("eval", "hl.window_rule({ match = { title = '^overlay$' }, float = true })")
await hyprctl("eval", "hl.window_rule({ match = { title = '^drag source$' }, float = true, move = { 900, 400 } })")
await runNativeApp(import.meta.url, { name: "sunglint-linux-overlay" }, app => {
  start(app).catch(async error => {
    // What it looked like then.
    if (screenshot) await Bun.spawn(["grim", screenshot]).exited
    console.log(JSON.stringify({ event: "failed", message: String(error) }))
    return app.quit({ force: true })
  }).finally(() => {
    input?.stop()
    source?.stop()
  })
})
