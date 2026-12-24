// Checks what a window shares with the rest of the desktop: notifications, the tray and files from other programs. The
// services are fake ones on a bus of their own, so nothing appears on the real desktop:
//
// packages/native/scripts/linux-dev.sh nested dbus-run-session bun packages/native/test/fixtures/linux-services.ts
import { rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Col, Overlay, Rect, rawColor, signal, type Child } from "@sunglint/ui"
import { createComponent } from "@sunglint/ui/host"
import { runNativeApp, type NativeApp } from "../../src/app"
import { getAppInfo, setDevelopmentAppInfo } from "../../src/platform/app-info"
import { Application, TrayWindow, Window } from "../../src/platform/declarations"
import {
  click, connectDesktop, eventually, expectEvents, hear, heard, hyprctl, left, screenSize, startDesktop, startDragSource, startInput,
  tap, until, windows,
} from "./linux-driver"

const appName = "Sunglint services"
const appId = "dev.sunglint.services"
const icon = join(tmpdir(), `sunglint services ${process.pid}.png`)
let input: ReturnType<typeof startInput> | undefined
let source: ReturnType<typeof startDragSource> | undefined

const iconHint = `icon=file://${icon.replaceAll(" ", "%20")}`

async function notifications(app: NativeApp, desktop: (command: string) => void): Promise<void> {
  const send = async (options: Parameters<NativeApp["showNotification"]>[0]) => {
    heard.length = 0
    const result = await app.showNotification(options).catch(error => String(error))
    await Bun.sleep(30)
    return [...heard, String(result)]
  }
  expectEvents("a notification keeps its text", await send({ title: "Done", body: "1 < 2 & \"3\"" }),
    [`Notify ${appName} | Done | 1 &lt; 2 &amp; "3" | desktop-entry="${appId}" ${iconHint}`, "true"])
  desktop("markup off")
  await Bun.sleep(50)
  expectEvents("a plain service gets plain text", await send({ title: "Done", body: "1 < 2 & 3", silent: true }),
    [`Notify ${appName} | Done | 1 < 2 & 3 | desktop-entry="${appId}" suppress-sound=true ${iconHint}`, "true"])
  const [error] = await send({ title: "refuse" })
  if (!error?.includes("did not show the notification")) throw new Error(`A refused notification said ${error}.`)
  heard.length = 0
  await Promise.all(["one", "two", "three", "four"].map(title => app.showNotification({ title })))
  await until("four notifications", () => heard.length === 4)
  expectEvents("notifications keep their order", heard.map(line => line.split(" | ")[1]!), ["one", "two", "three", "four"])
}

let trayVisible = false
let trayFrames = 0
const trayMenu = signal(false)

async function tray(app: NativeApp, desktop: (command: string) => void): Promise<void> {
  const { width, height } = await screenSize()
  desktop("panel on")
  await until("the icon", () => heard.some(line => line.startsWith("Icon")))
  expectEvents("the icon appears with the panel", heard.filter(line => line.startsWith("Icon")), [`Icon ${appId} | Status | 16x8 [ff, 0a, 80, f0]`])
  expectEvents("the window waits for a click", [String(trayVisible)], ["false"])

  const layer = async () => {
    const levels = Object.values(JSON.parse(await hyprctl("-j", "layers")) as
      Record<string, { levels: Record<string, { x: number; y: number; w: number; h: number; namespace: string }[]> }>)
    return levels.flatMap(({ levels }) => Object.values(levels).flat()).find(layer => layer.namespace === appId)
  }
  const place = async () => {
    const { x, y, w, h } = await eventually("the tray window", layer)
    return [x, y, w, h].join(" ")
  }
  for (const [what, x, y, expected] of [
    ["below an icon at the top", 600, 10, "450 6 300 200"],
    ["above an icon at the bottom", 600, height - 10, `450 ${height - 206} 300 200`],
    ["inside the screen", width - 5, 10, `${width - 306} 6 300 200`],
    ["in the corner without a place", 0, 0, `${width - 306} 6 300 200`],
  ] as const) {
    trayFrames = 0
    desktop(`click ${x} ${y}`)
    await until("the tray window", () => trayVisible && trayFrames > 0)
    expectEvents(`the tray window opens ${what}`, [await place()], [expected])
    desktop(`click ${x} ${y}`)
    await until("the tray window to go", () => !trayVisible)
    await eventually("the surface to go", async () => await layer() === undefined)
  }

  desktop("click 600 10")
  await until("the tray window", () => trayVisible)
  await input!.drive(`extent ${width} ${height}`)
  expectEvents("the tray window is clicked", await input!.drive(...click(600, 100)), ["tray click"])
  expectEvents("the tray window has the keyboard", await input!.drive(...tap(30)), ["tray key a"])
  trayMenu.set(true)
  await Bun.sleep(100)
  expectEvents("a menu reaches beyond the tray window", await input!.drive(...click(850, 126)), ["tray menu 400,120"])
  trayMenu.set(false)
  await input!.drive(...click(100, height - 100))
  await until("the tray window to go", () => !trayVisible)
  // As if that click had been on the icon, in a panel that takes the focus.
  desktop("click 600 10")
  await Bun.sleep(60)
  expectEvents("a click elsewhere closes the tray window, and the same click does not reopen it", [String(trayVisible)], ["false"])
  expectEvents("the main window has the keyboard back", await input!.drive(...tap(48)), ["main key b"])

  const status = await app.openWindow("status")
  await until("the tray window", () => trayVisible)
  const answer = status.openFileDialog()
  await until("the dialog", () => heard.some(line => line.startsWith("OpenFile")))
  await input!.drive(...click(200, height - 200))
  expectEvents("the tray window waits for its dialog", [String(trayVisible)], ["true"])
  desktop("answer 1")
  if (await answer !== null) throw new Error("The cancelled dialog returned files.")
  await input!.drive(...click(600, 100), ...tap(1))
  await until("the tray window to go", () => !trayVisible)
  console.log(JSON.stringify({ passed: "Escape closes the tray window" }))

  heard.length = 0
  desktop("panel off")
  await Bun.sleep(100)
  desktop("panel on")
  await until("the icon again", () => heard.some(line => line.startsWith("Icon")))
  console.log(JSON.stringify({ passed: "the icon returns with the panel" }))
}

async function files(app: NativeApp): Promise<void> {
  const screen = await screenSize()
  await hyprctl("eval", "hl.window_rule({ match = { title = '^drag source$' }, float = true, move = { 700, 400 } })")
  source = startDragSource()
  const { at: [x, y] } = await eventually("the drag source", async () => (await windows()).find(window => window.title === "drag source"))
  const grab = [`move ${x + 100} ${y + 100}`, `press ${left}`, `move ${x + 90} ${y + 90}`]
  await input!.drive(`extent ${screen.width} ${screen.height}`)

  const uris = ["file:///tmp/a%20b.png", "https://example.com/", "file:///tmp/c.txt"]
  const drag = async (delay: number, action: "copy" | "move", kind: string, ...steps: string[]) => {
    source!.offer(kind, delay, action, ...uris)
    await Bun.sleep(50)
    await input!.drive(...grab)
    return input!.drive(...steps)
  }
  const inside = ["move 300 150", "move 310 160"], release = `release ${left}`
  const names = "a b.png:/tmp/a b.png c.txt:/tmp/c.txt"
  // The source speaks for itself, in no order with the window.
  const both = (events: readonly string[]) => [...events.filter(event => !event.startsWith("source")), ...events.filter(event => event.startsWith("source"))]
  const heardOnce = (events: readonly string[]) => events.filter((event, index) => event !== events[index - 1])
  expectEvents("files hover before they drop", heardOnce(await drag(0, "copy", "text/uri-list", ...inside)), ["over image/png text/plain"])
  expectEvents("dropped files arrive once", both(await input!.drive(release)),
    ["leave", `drop 310 160 ${names}`, "source dropped", "source finished"])
  expectEvents("files that leave are not dropped", heardOnce([
    ...await drag(0, "copy", "text/uri-list", ...inside), ...both(await input!.drive(`move ${x + 50} ${y + 50}`, release)),
  ]), ["over image/png text/plain", "leave", "source cancelled"])

  await drag(300, "copy", "text/uri-list", ...inside)
  const early = await input!.drive(release)
  expectEvents("a slow source is not finished early", early.filter(event => event !== "source dropped"), [])
  await until("the slow files", () => heard.length >= 3)
  expectEvents("slow files arrive after the drop", both(heard), [`drop 310 160 ${names}`, "source dropped", "source finished"])
  await drag(0, "copy", "text/plain", ...inside)
  expectEvents("text is not accepted", [...heard, ...await input!.drive(release)], ["source cancelled"])
  await drag(0, "move", "text/uri-list", ...inside)
  if ((await input!.drive(release)).includes("source finished")) throw new Error("The source of a move was told to delete its files.")
  console.log(JSON.stringify({ passed: "files are never moved" }))

  const main = await app.openWindow("main")
  await drag(0, "copy", "text/uri-list", ...inside)
  heard.length = 0
  main.hide()
  await Bun.sleep(100)
  expectEvents("a hidden window has no files over it", heard, ["leave"])
  await input!.drive(release)
  source!.stop()

  // Nothing else can take the focus now, and the compositor does not say that the tray window lost it.
  const status = await app.openWindow("status")
  await until("the tray window to have the focus", () => status.focused.get())
  status.hide()
  await until("the tray window to go", () => !trayVisible)
  await Bun.sleep(50)
  expectEvents("a hidden tray window has no focus", [String(status.focused.get())], ["false"])
}

async function script(app: NativeApp): Promise<void> {
  const desktop = await connectDesktop()
  await eventually("the main window", async () => (await windows()).find(window => window.title === "main"))
  input = startInput()
  await Bun.sleep(100)
  const [main] = await windows()
  expectEvents("the window belongs to the desktop entry", [String(main?.class)], [appId])
  await notifications(app, desktop)
  await tray(app, desktop)
  await files(app)
  console.log(JSON.stringify({ event: "done" }))
}

/** A click gives it the keyboard. */
const keys = (name: string) => ({ tabIndex: 0 as const, onKeyDown: (event: { key: string }) => hear(`${name} key ${event.key}`) })

function view(): Child {
  return createComponent(Application, {
    mainWindow: "main",
    get children() {
      return [
        createComponent(Window, {
          id: "main", title: "main", size: { width: 500, height: 300 },
          get children() {
            return createComponent(Col, {
              width: "100%", height: "100%", ...keys("main"), onClick: () => {},
              onDragOver: event => hear(event.phase === "leave" ? "leave" : `over ${event.items.map(item => item.type).join(" ")}`),
              onDrop: event => hear(`drop ${event.canvasPosition.x} ${event.canvasPosition.y} ${event.files.map(file => `${file.name}:${file.path}`).join(" ")}`),
            })
          },
        }),
        createComponent(TrayWindow, {
          id: "status", tooltip: "Status", size: { width: 300, height: 200 },
          onVisibilityChange: visible => { trayVisible = visible },
          onFrame: () => { trayFrames++ },
          overlayOutpaint: true,
          get children() {
            return createComponent(Rect, {
              width: "100%", height: "100%", ...keys("tray"), onClick: () => hear("tray click"),
              children: createComponent(Overlay, {
                get open() { return trayMenu.get() },
                placement: { kind: "point", x: 250, y: 100 }, width: 200, margin: 0,
                get children() {
                  return createComponent(Rect, {
                    width: 200, height: 40, style: { fill: rawColor("#c04020") },
                    onClick: event => hear(`tray menu ${event.canvasPosition.x},${event.canvasPosition.y}`),
                  })
                },
              }),
            })
          },
        }),
      ]
    },
  })
}

if (Bun.isMainThread) {
  // Wider than high, in one colour.
  writeFileSync(icon, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAEAAAAAgCAYAAACinX6EAAAAQElEQVR42u3QMQEAAAQAMLfUImtAD3aswCKr57MQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAEC7lsCfskeb0IASAAAAABJRU5ErkJggg==", "base64"))
  setDevelopmentAppInfo({ ...getAppInfo(), identifier: appId, icon })
  await startDesktop()
}
await runNativeApp(import.meta.url, { name: appName }, app => {
  script(app).catch(error => console.log(JSON.stringify({ event: "failed", message: String(error) })))
    .finally(() => {
      input?.stop()
      source?.stop()
      rmSync(icon, { force: true })
      return app.quit({ force: true })
    })
  return view
})
