// A window without text: an animated bar over thin lines, which blur if the compositor resamples them.
//
// bun packages/native/test/fixtures/linux-window.ts           open it and print what happens
// bun packages/native/test/fixtures/linux-window.ts --script  drive one window through its lifecycle, then quit
import { Overlay, Rect, rawColor, signal, type DrawCanvas, type Size } from "@sunglint/ui"
import { createComponent } from "@sunglint/ui/host"
import { runNativeApp, type NativeApp, type NativeWindow, type NativeWindowOptions } from "../../src/app"

const scripted = process.argv.includes("--script")
const report = (event: string, detail: object = {}) => console.log(JSON.stringify({ event, ...detail }))

interface Probe {
  window: NativeWindow
  frames: number
  size: Readonly<Size>
  /** Without the title bar, where we draw one. */
  content: Readonly<Size>
  drawn: Readonly<Size>
  visible: boolean
  /** Opens a menu that reaches beyond the window. */
  menu(open: boolean): void
}

async function open(app: NativeApp, title: string, options: Partial<NativeWindowOptions> = {}): Promise<Probe> {
  const tick = signal(0)
  const menu = signal(false)
  const probe: Probe = { menu: open => menu.set(open), window: undefined!, frames: 0, size: { width: 0, height: 0 }, content: { width: 0, height: 0 },
    drawn: { width: 0, height: 0 }, visible: true }
  let second = performance.now()
  let shown = 0
  probe.window = await app.createWindow({
    title, width: 640, height: 400, overlayOutpaint: true, ...options,
    onFrame(stats) {
      probe.frames++
      probe.size = stats.size
      tick.set(probe.frames)
      shown++
      const elapsed = performance.now() - second
      if (elapsed < 1000) return
      report("fps", { title, fps: Math.round(shown * 1000 / elapsed), frameMs: Number(stats.frameTimeMs.toFixed(2)) })
      second = performance.now()
      shown = 0
    },
    onResize(size) {
      probe.content = size
      report("resize", { title, ...size })
    },
    onFocus: focused => report("focus", { title, focused }),
    onVisibilityChange(visible) {
      probe.visible = visible
      report("visible", { title, visible })
    },
    onClosed: () => report("closed", { title }),
  }, () => createComponent(Rect, {
    width: "100%", height: "100%",
    children: createComponent(Overlay, {
      get open() { return menu.get() },
      placement: { kind: "point", x: 500, y: 390 }, width: 200, margin: 0,
      get children() { return createComponent(Rect, { width: 200, height: 100, style: { fill: rawColor("#c04020") } }) },
    }),
    draw(canvas: DrawCanvas, { width, height }: Readonly<Size>) {
      probe.drawn = { width, height }
      canvas.fillRect(0, 0, width, height, rawColor("#202830"))
      for (let x = 0; x < width; x += 16) canvas.fillRect(x, 0, 1, height, rawColor("#ffffff"))
      const travel = Math.max(1, width - 80)
      canvas.fillRect((tick.get() * 4) % travel, height / 2 - 20, 80, 40, rawColor("#ff8040"))
      canvas.fillRect(0, 0, 24, 24, rawColor("#ff0000"))
      canvas.fillRect(width - 24, height - 24, 24, 24, rawColor("#00ff00"))
    },
  }))
  report("opened", { title })
  return probe
}

async function until(what: string, done: () => boolean, timeout = 5000): Promise<void> {
  const deadline = performance.now() + timeout
  while (!done()) {
    if (performance.now() > deadline) throw new Error(`Timed out: ${what}.`)
    await Bun.sleep(5)
  }
}

async function frames(probe: Probe, count: number): Promise<void> {
  const target = probe.frames + count
  await until(`${count} more frames`, () => probe.frames >= target)
}

async function script(app: NativeApp): Promise<void> {
  const probe = await open(app, "script")
  await frames(probe, 60)
  const { width } = probe.size
  const contentIs = async (what: string, width: number, height: number) => {
    await frames(probe, 2)
    for (const size of [probe.content, probe.drawn]) {
      if (size.width !== width || size.height !== height) throw new Error(`${what} has ${size.width}×${size.height} content.`)
    }
  }
  // Weston draws no title bars, so ours comes on top of the size we asked for.
  await contentIs("The window", 640, 400)
  probe.window.setMenuBar([{ label: "File", items: [{ label: "Close", onSelect() {} }] }])
  await contentIs("A window with a menu bar below our title bar", 640, 400 - 28)
  probe.window.setMenuBar([])
  await contentIs("A window whose menus are gone", 640, 400)
  if (probe.size.height !== 436) throw new Error(`The title bar is ${probe.size.height - 400} high.`)

  // Some desktops ignore a request to maximize, but not this one.
  probe.window.setFullscreen(true)
  await until("the fullscreen size", () => probe.size.width > width)
  await contentIs("Fullscreen", probe.size.width, probe.size.height)
  probe.window.setFullscreen(false)
  await until("the restored size", () => probe.size.width === width)
  await contentIs("The restored window", 640, 400)
  report("restored", probe.size)

  probe.window.hide()
  await until("the window to hide", () => !probe.visible)
  await Bun.sleep(100)
  const hidden = probe.frames
  await Bun.sleep(300)
  if (probe.frames !== hidden) throw new Error("A hidden window kept presenting.")
  probe.window.show()
  await frames(probe, 30)
  report("shown again")

  // Its own surface has frames of its own, which must not hold up the window.
  probe.menu(true)
  await frames(probe, 60)
  report("drew beside a menu")

  for (let round = 0; round < 40; round++) {
    probe.menu(round % 3 !== 0)
    probe.window.hide()
    await Bun.sleep(round % 8)
    probe.window.show()
    await Bun.sleep(round % 5)
  }
  await frames(probe, 30)
  report("survived toggling")

  const second = await open(app, "second", { frameless: true })
  await frames(second, 10)
  if (second.size.height !== 400) throw new Error("A frameless window grew.")
  await second.window.close()
  await frames(probe, 10)
  report("done")
  await app.quit()
}

await runNativeApp(import.meta.url, { name: "sunglint-linux-window" }, app => {
  if (!scripted) {
    void open(app, "Sunglint")
    return
  }
  script(app).catch(error => {
    report("failed", { message: String(error) })
    return app.quit({ force: true })
  })
})
