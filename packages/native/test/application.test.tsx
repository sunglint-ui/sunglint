/** @jsxImportSource @sunglint/ui */
import { afterEach, expect, jest, spyOn, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  Col, Rect, ScrollView, Show, createContext, createOverlayAnchor, createRenderEffect, createSignal, createStore, onCleanup, onMount, signal,
  useAnnouncer, useAppStorage, useClipboard, useContext, useSceneStorage, type Accessor, type LiveRegionPoliteness, type Shortcut, type Size,
} from "@sunglint/ui"
import type { AccessibilityNode } from "@sunglint/ui/host"
import type { WindowAddon, WindowVisibility } from "../src/gpu/addon"
import { desktopView } from "../src/app"
import { createApplication } from "../src/platform/application"
import { Application, TrayWindow, Window, useApp, useCommand, useWindow } from "../src/platform/declarations"
import type { MenuSnapshot, NativeMenu } from "../src/platform/desktop"
import type { AppMenuContext, WindowMenuContext } from "../src/platform/declarations"
import { NativePresenter } from "../src/gpu/native-presenter"
import type { NativeShortcutContext } from "../src/platform/window"

const noop = () => {}
const unused = (): never => { throw new Error("Unexpected native operation.") }
const runtime = globalThis as { OffscreenCanvas?: unknown }
const offscreen = runtime.OffscreenCanvas
afterEach(() => { runtime.OffscreenCanvas = offscreen })

function fixture(nativeAppMenu: boolean, autoQuit = true, options: {
  storageId?: string
  development?: boolean
  setWindowControlsPosition?: WindowAddon["setWindowControlsPosition"]
  setWindowTitleBarHeight?: WindowAddon["setWindowTitleBarHeight"]
  createSidebarMaterialWindow?: WindowAddon["createSidebarMaterialWindow"]
  supportsSidebarMaterial?: () => boolean
  failSidebarComposition?: boolean
  onClearColor?(id: number, color: number[]): void
} = {}) {
  const created: [number, string, number, number][] = []
  const frameless: [number, string, number, number][] = []
  const trays: [number, string, number, number, string][] = []
  const closing: number[] = []
  const disposed: number[] = []
  const presenters: number[] = []
  const sidebarPresenters: number[] = []
  const disabledMaterials: number[] = []
  const focused: [number, WindowVisibility][] = []
  const finished: number[] = []
  const appMenus: MenuSnapshot[] = []
  const windowMenus: [number, MenuSnapshot | null][] = []
  const windowDarkModes: [number, boolean][] = []
  const accessibility: [number, readonly AccessibilityNode[]][] = []
  const announcements: [number, string, LiveRegionPoliteness][] = []
  const notifications: Parameters<WindowAddon["showNotification"]>[] = []
  let stops = 0
  let clipboardText = ""
  const addon: WindowAddon = {
    initApp: unused, runApp: unused, subscribeApp: unused, unsubscribeApp: unused,
    showNotification: (...request) => { notifications.push(request) },
    stopApp: () => { stops++ },
    createWindow: (...spec) => { created.push(spec) },
    createFramelessWindow: (...spec) => { frameless.push(spec) },
    createSidebarMaterialWindow: options.createSidebarMaterialWindow,
    disableSidebarMaterial: id => { disabledMaterials.push(id) },
    createTrayWindow: (...spec) => { trays.push(spec) },
    closeWindow: id => { closing.push(id) },
    finishWindowClose: id => { finished.push(id) },
    setWindowVisibility: (...event) => { focused.push(event) },
    requestWindowFrame: noop,
    setWindowCursor: noop, openWindowURL: unused, writeWindowClipboard: unused,
    readClipboardText: () => clipboardText,
    writeClipboardText: text => { clipboardText = text; return true },
    readClipboardImage: () => null,
    writeClipboardImage: () => true,
    setWindowTextInput: noop,
    setWindowDragRegions: noop,
    setWindowAccessibility: (id, nodes) => { accessibility.push([id, nodes]) },
    announceWindowAccessibility: (id, message, politeness) => { announcements.push([id, message, politeness]) },
    setWindowDarkMode: (...change) => { windowDarkModes.push(change) },
    setWindowControlsPosition: options.setWindowControlsPosition,
    setWindowTitleBarHeight: options.setWindowTitleBarHeight,
    setWindowMenu: (id, menu) => { windowMenus.push([id, menu]) },
    setAppMenu: nativeAppMenu ? menu => { appMenus.push(menu) } : undefined,
    showFileDialog: unused, createTextFont: unused, measureText: unused, measureTextWidth: unused, decodeBitmap: unused,
  }
  const session = createApplication(addon, { name: "Test", quitOnLastWindowClosed: autoQuit, storageId: options.storageId }, (window, sidebarMaterial) => {
    presenters.push(window.id)
    if (sidebarMaterial) sidebarPresenters.push(window.id)
    const presenter = new NativePresenter({
      deviceName: "Test", maxTextureDimension2D: 4096,
      render(view) {
        options.onClearColor?.(window.id, Array.from(view.subarray(2, 6)))
        return true
      },
      uploadTexture: unused, renderVectorTexture: unused,
      releaseTexture: noop, readPixels: unused, dispose: () => { disposed.push(window.id) },
    }, unused)
    return options.failSidebarComposition ? Object.assign(presenter, { sidebarMaterial: false }) : presenter
  }, options.development, options.supportsSidebarMaterial)
  const metrics = (visible: boolean) => ({ scale: 1, visible, dark: false, focused: visible })
  return {
    ...session, created, frameless, trays, closing, disposed, presenters, focused, finished, appMenus, windowMenus, windowDarkModes, accessibility, announcements,
    sidebarPresenters, disabledMaterials, notifications,
    get stops() { return stops },
    opened(windowId: number, width: number, height: number, visible = true, sidebarMaterial?: true) {
      session.receive({ type: "opened", windowId, width, height, sidebarMaterial, ...metrics(visible) })
    },
    resize(windowId: number, width: number, height: number, visible = true) {
      session.receive({ type: "resize", windowId, width, height, ...metrics(visible) })
    },
    frame(windowId: number, now: number) { session.receive({ type: "frame", windowId, now }) },
    close(windowId: number) {
      session.receive({ type: "closing", windowId })
      session.receive({ type: "closed", windowId })
    },
  }
}

test("system notifications resolve by request ID without an open window", async () => {
  const host = fixture(false, false)
  const first = host.app.showNotification({ title: "Exported", body: "The report is ready.", silent: true })
  const second = host.app.showNotification({ title: "Sync complete" })
  expect(host.notifications.map(request => request.slice(0, 4))).toEqual([
    [1, "Exported", "The report is ready.", true],
    [2, "Sync complete", "", false],
  ])
  const appId = host.notifications[0]?.[4]
  expect(appId).toMatch(/^dev\.sunglint\.[a-f0-9]{32}$/)
  expect(host.notifications[1]?.slice(4)).toEqual([appId, "Test"])
  host.receive({ type: "notificationresult", requestId: 2, accepted: false })
  host.receive({ type: "notificationresult", requestId: 1, accepted: true })
  expect(await second).toBe(false)
  expect(await first).toBe(true)

  const failed = host.app.showNotification({ title: "Download complete" })
  host.receive({ type: "notificationresult", requestId: 3, message: "The system refused the request." })
  await expect(failed).rejects.toThrow("The system refused the request.")
  await expect(host.app.showNotification({ title: "  " })).rejects.toThrow("requires a title")
  expect(host.notifications).toHaveLength(3)

  const stopped = host.app.quit()
  host.receive({ type: "stopped" })
  await stopped
})

test("application shutdown rejects a pending notification", async () => {
  const host = fixture(false, false)
  const pending = host.app.showNotification({ title: "Still pending" })
  const stopped = host.app.quit()
  host.receive({ type: "stopped" })
  await expect(pending).rejects.toThrow("The application stopped before the notification was submitted.")
  await expect(host.app.showNotification({ title: "Already stopped" })).rejects.toThrow("application is stopping")
  await stopped
})

for (const { label, hostAvailable, rendererAvailable, accepts, fails } of [
  { label: "host and renderer support", hostAvailable: true, rendererAvailable: true, accepts: true, fails: false },
  { label: "legacy host", hostAvailable: false, rendererAvailable: true, accepts: false, fails: false },
  { label: "unsupported OS", hostAvailable: true, rendererAvailable: true, accepts: false, fails: false },
  { label: "opaque renderer", hostAvailable: true, rendererAvailable: false, accepts: false, fails: false },
  { label: "compositor setup failure", hostAvailable: true, rendererAvailable: true, accepts: true, fails: true },
]) {
  test(`sidebar material and scene alpha agree with presentation (${label})`, async () => {
    const materialWindows: Parameters<NonNullable<WindowAddon["createSidebarMaterialWindow"]>>[] = []
    const clearColors = new Map<number, number[]>()
    const requests = hostAvailable && rendererAvailable
    let materialInView = false
    const host = fixture(false, false, {
      createSidebarMaterialWindow: hostAvailable ? (...spec) => { materialWindows.push(spec) } : undefined,
      supportsSidebarMaterial: () => rendererAvailable,
      failSidebarComposition: fails,
      onClearColor: (id, color) => { clearColors.set(id, color) },
    })
    function MaterialView() {
      const window = useWindow()
      createRenderEffect(() => { materialInView = window.backgroundMaterial === "sidebar" })
      return <Rect height={24} style={{ fill: "background" }} />
    }
    const mounted = host.mount(() => <Application mainWindow="main">
      <Window id="main" frameless backgroundMaterial="sidebar" size={{ width: 440, height: 300 }}>
        <MaterialView />
      </Window>
      <Window id="detail" />
    </Application>)
    host.opened(1, 440, 300, true, accepts ? true : undefined)
    await mounted
    host.finishSetup()
    const main = await host.app.openMainWindow()
    const opening = host.app.openWindow("detail")
    host.opened(2, 800, 600)
    const detail = await opening
    host.frame(1, 16)
    host.frame(2, 16)

    expect(materialWindows).toEqual(requests ? [[1, "Test", 440, 300, true]] : [])
    expect(host.frameless).toEqual(requests ? [] : [[1, "Test", 440, 300]])
    expect(host.sidebarPresenters).toEqual(accepts ? [1] : [])
    expect(host.disabledMaterials).toEqual(fails ? [1] : [])
    const active = accepts && !fails
    expect(main.backgroundMaterial).toBe(active ? "sidebar" : undefined)
    expect(materialInView).toBe(active)
    expect(detail.backgroundMaterial).toBeUndefined()
    expect(clearColors.get(1)?.[3]).toBe(active ? 0 : 1)
    expect(clearColors.get(2)?.[3]).toBe(1)

    host.close(1)
    host.close(2)
    const stopped = host.app.quit()
    host.receive({ type: "stopped" })
    await stopped
  })
}

test("caption buttons learn the title-bar height of a frameless Window and its changes", async () => {
  const heights: [number, number | null][] = []
  const host = fixture(false, false, { setWindowTitleBarHeight: (...args) => { heights.push(args) } })
  const [height, setHeight] = createSignal<number | undefined>(44)
  const mounted = host.mount(() => <Application mainWindow="main">
    <Window id="main" frameless titleBarHeight={height()}><Rect /></Window>
    <Window id="plain" frameless><Rect /></Window>
    <Window id="framed" titleBarHeight={44}><Rect /></Window>
  </Application>)
  expect(heights).toEqual([])
  for (const id of [1, 2, 3]) host.opened(id, 400, 300)
  await mounted
  host.finishSetup()
  expect(heights).toEqual([[1, 44]])
  setHeight(64)
  await Bun.sleep(0)
  setHeight(undefined)
  await Bun.sleep(0)
  expect(heights).toEqual([[1, 44], [1, 64], [1, null]])
  for (const id of [1, 2, 3]) host.close(id)
  const stopped = host.app.quit()
  host.receive({ type: "stopped" })
  await stopped
})

// Every order in which content sets its menu around the opening of its window, with and without an application menu.
for (const applicationMenu of [false, true]) {
  for (const before of [0, 1, 2]) {
    for (const after of [0, 1]) {
      test(`the window gets the last of ${before} menus set before and ${after} after it opens${applicationMenu ? ", not the application's" : ""}`, async () => {
        const host = fixture(false, false)
        const selected: string[] = []
        const [applicationLabel, setApplicationLabel] = createSignal("Application")
        const menu = (label: string): NativeMenu[] => [{ label, items: [{ label, onSelect() { selected.push(label) } }] }]
        let window!: ReturnType<typeof useWindow>
        const Content = () => {
          window = useWindow()
          for (let i = 1; i <= before; i++) window.setMenuBar(menu(`Before ${i}`))
          return <Rect />
        }
        const App = () => {
          if (applicationMenu) useApp({ get menu() { return [{ label: applicationLabel(), items: [] }] } })
          return <Application mainWindow="main"><Window id="main"><Content /></Window></Application>
        }
        const mounted = host.mount(() => <App />)
        expect(host.windowMenus).toEqual([])
        host.opened(1, 400, 300)
        await mounted
        host.finishSetup()
        for (let i = 1; i <= after; i++) window.setMenuBar(menu(`After ${i}`))
        await Bun.sleep(0)
        const expected = after ? `After ${after}` : before ? `Before ${before}` : undefined
        const last = () => host.windowMenus.at(-1)?.[1]
        expect(last()?.menus[0]?.label).toBe(expected ?? (applicationMenu ? "Application" : undefined))

        setApplicationLabel("Renamed")
        await Bun.sleep(0)
        expect(last()?.menus[0]?.label).toBe(expected ?? (applicationMenu ? "Renamed" : undefined))
        if (expected) {
          host.receive({ type: "menuselect", windowId: 1, revision: last()!.revision, command: 1 })
          expect(selected).toEqual([expected])
        }
        host.close(1)
        const stopped = host.app.quit()
        host.receive({ type: "stopped" })
        await stopped
      })
    }
  }
}

test("a reactive frameless Window height centers its controls and updates the safe area", async () => {
  const positions: Parameters<NonNullable<WindowAddon["setWindowControlsPosition"]>>[] = []
  const host = fixture(false, false, { setWindowControlsPosition: (...args) => { positions.push(args) } })
  const [height, setHeight] = createSignal<number | undefined>(48)
  const mounted = host.mount(() => <Application mainWindow="main">
    <Window id="main" frameless titleBarHeight={height()}><Rect /></Window>
  </Application>)
  const controls = { x: 18, y: 9, width: 60, height: 14 }
  const metrics = { windowId: 1, width: 400, height: 300, scale: 1, visible: true, dark: false, focused: true }
  host.receive({ ...metrics, type: "opened", titleBar: { left: 78, right: 0, height: 32, controls } })
  await mounted
  host.finishSetup()
  const window = await host.app.openMainWindow()
  expect(window.safeArea.get().top).toBe(48)
  expect(positions.at(-1)).toEqual([1, { centerY: 24 }])

  setHeight(64)
  await Bun.sleep(0)
  expect(window.safeArea.get().titleBar.height).toBe(64)
  expect(positions.at(-1)).toEqual([1, { centerY: 32 }])
  host.receive({ ...metrics, type: "resize", titleBar: { left: 78, right: 0, height: 64, controls: { ...controls, y: 25 } } })
  expect(window.safeArea.get().controls?.y).toBe(25)

  setHeight(36)
  await Bun.sleep(0)
  expect(positions.at(-1)).toEqual([1, { centerY: 18 }])
  host.receive({ ...metrics, type: "resize", titleBar: { left: 78, right: 0, height: 36, controls: { ...controls, y: 11 } } })
  expect(window.safeArea.get().top).toBe(36)
  setHeight(undefined)
  await Bun.sleep(0)
  expect(positions.at(-1)).toEqual([1, null])
  host.close(1)
  const stopped = host.app.quit()
  host.receive({ type: "stopped" })
  await stopped
})

test("native windows defer accessibility only when the host advertises requests", async () => {
  const host = fixture(false, false)
  const options = { title: "Test", width: 400, height: 300 }
  const content = () => <Rect height={24} accessibility={{ role: "button", label: "Action" }} />
  const lazy = host.app.createWindow(options, content)
  host.receive({ type: "opened", windowId: 1, width: 400, height: 300, scale: 1, visible: true, dark: false,
    focused: true, accessibilityOnDemand: true })
  await lazy
  const eager = host.app.createWindow(options, content)
  host.opened(2, 400, 300)
  await eager
  host.finishSetup()

  host.frame(1, 16)
  host.frame(2, 16)
  expect(host.accessibility.map(([id]) => id)).toEqual([2])
  host.receive({ type: "accessibilityrequest", windowId: 1 })
  host.frame(1, 32)
  expect(host.accessibility.map(([id, nodes]) => [id, nodes[0]?.label])).toEqual([[2, "Action"], [1, "Action"]])
  host.receive({ type: "accessibilityrequest", windowId: 1 })
  host.frame(1, 48)
  expect(host.accessibility).toHaveLength(2)

  host.close(1)
  host.close(2)
  const stopped = host.app.quit()
  host.receive({ type: "stopped" })
  await stopped
})

test("development windows publish accessibility without a query and wait one second between updates", async () => {
  const host = fixture(false, false, { development: true })
  const label = signal("Before")
  const opening = host.app.createWindow({ title: "Test", width: 400, height: 300 }, () =>
    <Rect height={24} accessibility={() => ({ role: "button", label: label.get() })} />)
  host.receive({ type: "opened", windowId: 1, width: 400, height: 300, scale: 1, visible: true, dark: false,
    focused: true, accessibilityOnDemand: true })
  await opening
  host.finishSetup()

  jest.useFakeTimers()
  let time = 0
  const now = spyOn(performance, "now").mockImplementation(() => time)
  try {
    host.frame(1, 16)
    expect(host.accessibility.map(([, nodes]) => nodes[0]?.label)).toEqual(["Before"])
    label.set("After")
    host.frame(1, 32)
    time = 999
    jest.advanceTimersByTime(999)
    host.frame(1, 48)
    expect(host.accessibility).toHaveLength(1)
    time = 1_000
    jest.advanceTimersByTime(1)
    host.frame(1, 64)
    expect(host.accessibility.map(([, nodes]) => nodes[0]?.label)).toEqual(["Before", "After"])
  } finally {
    now.mockRestore()
    jest.useRealTimers()
    host.close(1)
    const stopped = host.app.quit()
    host.receive({ type: "stopped" })
    await stopped
  }
})

test("a native wheel batch contains wheel movement at nested scroll edges and keeps per-sample pointer data", async () => {
  const host = fixture(false, false)
  const [outer, setOuter] = createSignal(0)
  const [inner, setInner] = createSignal(0)
  const calls: number[][] = []
  const opening = host.app.createWindow({ title: "Wheel batch", width: 200, height: 140 }, () => <Col>
    <ScrollView height={100} offset={outer()} onScroll={setOuter}>
      <ScrollView height={30} offset={inner()} onScroll={setInner}><Rect height={40} /></ScrollView>
      <Rect height={200} />
    </ScrollView>
    <Rect height={40} onWheel={event => {
      calls.push([event.position.x, event.position.y, event.deltaX, event.deltaY])
      return { x: event.deltaX, y: event.deltaY }
    }} />
  </Col>)
  host.opened(1, 200, 140)
  await opening
  host.finishSetup()
  host.frame(1, 16)

  const state = { buttons: 0, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false }
  host.receive({ type: "wheelbatch", windowId: 1, ...state, samples: Float64Array.of(
    10, 5, 0, 12,
    10, 5, 0, 7,
  ) })
  expect(inner()).toBe(10)
  expect(outer()).toBe(0)

  host.receive({ type: "wheelbatch", windowId: 1, ...state, shiftKey: true, samples: Float64Array.of(
    12, 105, 0, 6,
    205, 105, 0, 9,
    17, 110, -3, 2,
  ) })
  expect(calls).toEqual([[12, 5, 6, 0], [17, 10, -3, 2]])

  host.close(1)
  const stopped = host.app.quit()
  host.receive({ type: "stopped" })
  await stopped
})

test("native window chrome follows its resolved theme until the window closes", async () => {
  const host = fixture(false, false)
  const themePreference = signal<"system" | "dark" | "light">("system")
  const opening = host.app.createWindow({ title: "Appearance", width: 400, height: 300, themePreference }, () => null)
  host.opened(1, 400, 300)
  await opening
  host.finishSetup()

  themePreference.set("dark")
  host.receive({ type: "resize", windowId: 1, width: 400, height: 300, scale: 1, visible: true, dark: true, focused: true })
  themePreference.set("light")
  themePreference.set("system")
  expect(host.windowDarkModes).toEqual([[1, false], [1, true], [1, false], [1, true]])

  host.close(1)
  themePreference.set("light")
  expect(host.windowDarkModes).toHaveLength(4)
  const stopped = host.app.quit()
  host.receive({ type: "stopped" })
  await stopped
})

test("a native frame lays out the latest viewport before a queued resize is delivered", async () => {
  const host = fixture(false, false)
  const sizes: Readonly<Size>[] = []
  const frames: Readonly<Size>[] = []
  const opening = host.app.createWindow({
    title: "Resize", width: 400, height: 300,
    onResize: size => { sizes.push(size) },
    onFrame: stats => { frames.push(stats.size) },
  }, () => null)
  host.opened(1, 400, 300)
  await opening
  host.finishSetup()
  host.frame(1, 0)

  const metrics = { width: 540, height: 380, scale: 1, visible: true, dark: false, focused: true }
  host.receive({ type: "frame", windowId: 1, now: 16, metrics })
  host.receive({ type: "resize", windowId: 1, repaint: false, ...metrics })
  host.frame(1, 32)

  const expected = [{ width: 400, height: 300 }, { width: 540, height: 380 }]
  expect(sizes).toEqual(expected)
  expect(frames).toEqual(expected)
  host.close(1)
  const stopped = host.app.quit()
  host.receive({ type: "stopped" })
  await stopped
})

test("a startup frame can draw before the window becomes visible", async () => {
  const host = fixture(false, false)
  const frames: Readonly<Size>[] = []
  const size = { width: 400, height: 300 }
  const opening = host.app.createWindow({
    title: "Startup", ...size, onFrame: stats => { frames.push(stats.size) },
  }, () => null)
  host.opened(1, size.width, size.height, false)
  await opening
  host.finishSetup()

  host.receive({ type: "frame", windowId: 1, now: 0, startup: true })
  expect(frames).toEqual([size])

  // The next ordinary frame still follows the native visibility state.
  host.resize(1, size.width, size.height, false)
  host.frame(1, 16)
  expect(frames).toEqual([size])

  // Visibility must request a fresh submission even if the startup frame was submitted.
  host.resize(1, size.width, size.height)
  host.frame(1, 32)
  expect(frames).toEqual([size, size])

  host.close(1)
  const stopped = host.app.quit()
  host.receive({ type: "stopped" })
  await stopped
})

test("application settings are shared and each declared window restores its own state after quit", async () => {
  const directory = mkdtempSync(join(tmpdir(), "sunglint-storage-"))
  const previous = process.env.SUNGLINT_STORAGE_DIR
  process.env.SUNGLINT_STORAGE_DIR = directory
  const testSize = { width: 800, height: 600 }

  async function launch(storageId: string) {
    const host = fixture(true, false, { storageId })
    const scenes = new Map<string, { zoom: Accessor<number>; setZoom(value: number): void; tab: Accessor<string>; setTab(value: string): void }>()
    let appZoom!: Accessor<number>
    let setAppZoom!: (value: number) => void
    let mainTab!: Accessor<string>
    function Pane(props: { name: string }) {
      const [zoom, setZoom] = useAppStorage("zoom", 100)
      const [tab, setTab] = useSceneStorage("tab", "home")
      scenes.set(props.name, { zoom, setZoom, tab, setTab })
      return null
    }
    function App() {
      ;[appZoom, setAppZoom] = useAppStorage("zoom", 100)
      ;[mainTab] = useSceneStorage("tab", "home", { sceneId: "main" })
      return <Application mainWindow="main">
        <Window id="main"><Pane name="main" /></Window>
        <Window id="settings"><Pane name="settings" /></Window>
      </Application>
    }

    const started = host.mount(() => <App />)
    host.opened(1, testSize.width, testSize.height)
    await started
    host.finishSetup()
    const opening = host.app.openWindow("settings")
    host.opened(2, testSize.width, testSize.height)
    await opening
    return { host, scenes, appZoom, setAppZoom, mainTab }
  }

  async function quit(host: ReturnType<typeof fixture>, mainId: number) {
    const stopped = host.app.quit()
    host.close(2)
    host.close(mainId)
    host.receive({ type: "stopped" })
    await stopped
  }

  try {
    const first = await launch("storage-test")
    const main = first.scenes.get("main")!
    const settings = first.scenes.get("settings")!
    first.setAppZoom(125)
    main.setTab("files")
    expect(main.zoom()).toBe(125)
    expect(settings.zoom()).toBe(125)
    expect(first.mainTab()).toBe("files")
    expect(settings.tab()).toBe("home")

    first.host.close(1)
    const reopened = first.host.app.openMainWindow()
    first.host.opened(3, testSize.width, testSize.height)
    await reopened
    expect(first.scenes.get("main")!.tab()).toBe("files")
    await quit(first.host, 3)

    const second = await launch("storage-test")
    expect(second.appZoom()).toBe(125)
    expect(second.scenes.get("main")!.tab()).toBe("files")
    expect(second.scenes.get("settings")!.tab()).toBe("home")
    await quit(second.host, 1)

    const other = await launch("another-app")
    expect(other.appZoom()).toBe(100)
    expect(other.mainTab()).toBe("home")
    await quit(other.host, 1)
  } finally {
    if (previous === undefined) delete process.env.SUNGLINT_STORAGE_DIR
    else process.env.SUNGLINT_STORAGE_DIR = previous
    rmSync(directory, { recursive: true, force: true })
  }
})

test("a tray panel renders on first show, retains state when hidden, and can reopen the main window", async () => {
  const host = fixture(false, false)
  let mountedPanels = 0
  let cleanedPanels = 0
  function Panel() {
    onMount(() => { mountedPanels++ })
    onCleanup(() => { cleanedPanels++ })
    return null
  }
  const mounted = host.mount(() => <Application mainWindow="main">
    <Window id="main" />
    <TrayWindow id="tray" tooltip="Test Tray" size={{ width: 200, height: 100 }}><Panel /></TrayWindow>
  </Application>)
  expect(host.created).toEqual([[1, "Test", 800, 600]])
  expect(host.trays).toEqual([[2, "Test", 200, 100, "Test Tray"]])
  host.opened(1, 800, 600)
  host.opened(2, 200, 100, false)
  await mounted
  host.finishSetup()
  expect(host.presenters).toEqual([1])
  expect(mountedPanels).toBe(0)

  await host.app.openWindow("tray")
  expect(host.focused).toEqual([[2, "focus"]])
  host.resize(2, 200, 100)
  host.frame(2, 0)
  expect(host.presenters).toEqual([1, 2])
  expect(mountedPanels).toBe(1)
  host.receive({
    type: "keydown", windowId: 2, key: "Escape", repeat: false,
    shiftKey: false, ctrlKey: false, altKey: false, metaKey: false,
  })
  expect(host.focused.at(-1)).toEqual([2, "hide"])
  host.resize(2, 200, 100, false)
  await host.app.openWindow("tray")
  host.resize(2, 200, 100)
  host.frame(2, 16)
  expect(host.presenters).toEqual([1, 2])
  expect(mountedPanels).toBe(1)
  expect(cleanedPanels).toBe(0)

  host.close(1)
  expect(host.stops).toBe(0)
  const reopened = host.app.openMainWindow()
  host.opened(3, 800, 600)
  expect((await reopened).id).toBe(3)
  const stopped = host.app.quit()
  expect(host.closing).toEqual([2, 3])
  host.close(2)
  host.close(3)
  expect(cleanedPanels).toBe(1)
  expect(host.stops).toBe(1)
  host.receive({ type: "stopped" })
  await stopped
})

test("the default last-window policy closes the tray with the last ordinary window", async () => {
  const host = fixture(false)
  const mounted = host.mount(() => <Application mainWindow="main">
    <Window id="main" />
    <TrayWindow id="tray" />
  </Application>)
  host.opened(1, 800, 600)
  host.opened(2, 800, 600, false)
  await mounted
  host.finishSetup()

  host.close(1)
  expect(host.closing).toEqual([2])
  expect(host.stops).toBe(0)
  host.close(2)
  expect(host.stops).toBe(1)
  host.receive({ type: "stopped" })
  await host.stopped
})

test("replacing an Application keeps the native windows and reports their current sizes", async () => {
  const host = fixture(false, false)
  const sizes: Readonly<Size>[] = []
  let replaced = 0
  let updated = 0
  function OriginalWindow() {
    useWindow({})
    onCleanup(() => { replaced++ })
    return null
  }
  function UpdatedWindow() {
    useWindow({ onResize: size => { sizes.push(size) } })
    onMount(() => { updated++ })
    return null
  }
  function UpdatedTray() {
    useWindow({ onResize: size => { sizes.push(size) } })
    return null
  }
  const mounted = host.mount(() => <Application mainWindow="main">
    <Window id="main"><OriginalWindow /></Window>
    <TrayWindow id="tray" />
  </Application>)
  host.opened(1, 800, 600)
  host.opened(2, 288, 164, false)
  await mounted
  host.finishSetup()
  host.resize(1, 1024, 768)
  await host.update(() => <Application mainWindow="main">
    <Window id="main"><UpdatedWindow /></Window>
    <TrayWindow id="tray"><UpdatedTray /></TrayWindow>
  </Application>)
  expect(sizes).toEqual([{ width: 1024, height: 768 }])
  expect(host.created).toHaveLength(1)
  expect(host.trays).toHaveLength(1)
  expect(host.closing).toEqual([])
  expect(host.presenters).toEqual([1])
  expect(replaced).toBe(1)

  let failedCleanups = 0
  await expect(host.update(desktopView({
    name: "Test", mainWindow: "main",
    createView() {
      onCleanup(() => { failedCleanups++ })
      throw new Error("Application setup failed")
    },
  }))).rejects.toThrow("Application setup failed")
  expect(failedCleanups).toBe(1)
  expect((await host.app.openMainWindow()).id).toBe(1)

  await expect(host.update(() => <Application mainWindow="main">
    <Window id="main" />
    <Window id="main" />
  </Application>)).rejects.toThrow('Duplicate window ID "main".')
  expect((await host.app.openWindow("tray")).id).toBe(2)
  expect(host.closing).toEqual([])
  const stopped = host.app.quit()
  host.close(1)
  host.close(2)
  host.receive({ type: "stopped" })
  await stopped
})

test("a reload that throws while building a window restores the previous view and windows", async () => {
  const host = fixture(false)
  const commands: string[] = []
  function Content() {
    useCommand("report", () => { commands.push("original") })
    return <Rect height={24} accessibility={{ role: "text", label: "Original" }} />
  }
  function Original() {
    return <Application mainWindow="main">
      <Window id="detail" open />
      <Window id="main"><Content /></Window>
    </Application>
  }
  function Broken() {
    useCommand("report", () => { commands.push("candidate") })
    throw new Error("Window setup failed")
  }
  const mounted = host.mount(() => <Original />)
  host.opened(1, 400, 300)
  host.opened(2, 800, 600)
  await mounted
  host.finishSetup()

  const update = host.update(() => <Application mainWindow="main">
    <Window id="main"><Broken /></Window>
  </Application>)
  await expect(update).rejects.toThrow("Window setup failed")
  expect(host.closing).toEqual([])
  expect(host.stops).toBe(0)
  expect((await host.app.openWindow("detail")).id).toBe(1)
  const window = await host.app.openMainWindow()
  expect(window.id).toBe(2)
  await host.app.dispatchCommand("report", window)
  expect(commands).toEqual(["original"])
  host.frame(2, 16)
  expect(host.accessibility.at(-1)?.[1][0]?.label).toBe("Original")

  const stopped = host.app.quit()
  host.close(1)
  host.close(2)
  host.receive({ type: "stopped" })
  await stopped
})

test("a reload with a failed window open removes windows created by the candidate", async () => {
  const host = fixture(false)
  const original = () => <Application mainWindow="main">
    <Window id="main" /><Window id="extra" />
  </Application>
  const mounted = host.mount(original)
  host.opened(1, 800, 600)
  await mounted
  host.finishSetup()

  const update = host.update(() => <Application mainWindow="main">
    <Window id="main" /><Window id="extra" open /><Window id="failing" open />
  </Application>)
  host.opened(2, 400, 300)
  host.receive({ type: "openfailed", windowId: 3, message: "Window open failed" })
  await expect(update).rejects.toThrow("Window open failed")
  expect(host.closing).toEqual([2])
  expect((await host.app.openMainWindow()).id).toBe(1)
  expect(host.stops).toBe(0)

  host.close(2)
  const stopped = host.app.quit()
  host.close(1)
  host.receive({ type: "stopped" })
  await stopped
})

test("declarative windows inherit context and configure size, resize events and their own menu", async () => {
  const host = fixture(true, false)
  const appState = createStore({ checked: false })
  const sizes: Readonly<Size>[] = []
  const selected: (number | undefined)[] = []
  const [settingsOpen, setSettingsOpen] = createSignal(false)
  const [locale, setLocale] = createSignal("en")
  const Locale = createContext("outside")
  const locales: string[] = []
  let setups = 0
  let mountedEffect = 0
  const local = signal<readonly NativeMenu<WindowMenuContext>[]>([{
    label: "Window", items: [{ label: "Command", onSelect: ({ window }) => { selected.push(window.id) } }],
  }])
  function Content() {
    expect(useApp()).toBe(host.app)
    setups++
    onMount(() => { mountedEffect++ })
    createRenderEffect(() => { locales.push(useContext(Locale)) })
    const window = useWindow({
      title: "Gallery", size: { width: 500, height: 300 },
      onResize: size => { sizes.push(size) },
    })
    expect(window.id).toBe(1)
    return null
  }
  function Settings() {
    useWindow({ title: "Settings", size: { width: 320, height: 200 }, menu: local })
    return null
  }
  const menu = {
    get: (): readonly NativeMenu<AppMenuContext>[] => [{
      label: "View",
      items: [{ label: "Show HUD", checked: appState.getState().checked, onSelect: ({ window }) => { selected.push(window?.id) } }],
    }],
  }
  function App() {
    useApp({ menu })
    return <Locale.Provider value={locale()}>
      <Application mainWindow="gallery">
        <Window id="gallery"><Content /></Window>
        <Window id="settings" open={settingsOpen()} onOpenChange={setSettingsOpen}><Settings /></Window>
      </Application>
    </Locale.Provider>
  }
  const mounted = host.mount(() => <App />)
  expect(host.created).toEqual([[1, "Gallery", 500, 300]])
  expect(setups).toBe(1)
  expect(mountedEffect).toBe(0)
  host.opened(1, 500, 300)
  await mounted
  host.finishSetup()
  host.frame(1, 0)
  expect(mountedEffect).toBe(1)
  setLocale("zh")
  await Promise.resolve()
  host.frame(1, 16)
  expect(locales).toEqual(["en", "zh"])
  expect(setups).toBe(1)
  host.resize(1, 500, 300)
  host.resize(1, 540, 310)
  expect(sizes).toEqual([{ width: 500, height: 300 }, { width: 540, height: 310 }])

  const first = host.app.openWindow("settings")
  const second = host.app.openWindow("settings")
  host.opened(2, 320, 200)
  expect(await first).toBe(await second)
  expect(host.created).toHaveLength(2)
  expect(host.windowMenus.map(([id]) => id)).toEqual([2])
  expect(host.focused).toEqual([[2, "focus"]])
  expect(settingsOpen()).toBe(true)
  appState.setState({ checked: true })
  expect(host.appMenus.at(-1)?.menus[0].items[0]).toMatchObject({ checked: true })
  host.receive({ type: "appmenuselect", windowId: 1, revision: 1, command: 1 })
  host.receive({ type: "appmenuselect", windowId: 1, revision: 2, command: 1 })
  host.receive({ type: "menuselect", windowId: 2, revision: 1, command: 1 })
  expect(selected).toEqual([1, 2])

  host.close(2)
  expect(settingsOpen()).toBe(false)
  local.set([])
  expect(host.windowMenus).toHaveLength(1)
  host.close(1)
  expect(host.disposed).toEqual([2, 1])
  expect(host.stops).toBe(0)
  host.receive({ type: "appmenuselect", revision: 2, command: 1 })
  expect(selected).toEqual([1, 2, undefined])
  const quit = host.app.quit()
  host.receive({ type: "stopped" })
  await quit
  appState.setState({ checked: false })
  expect(host.appMenus).toHaveLength(2)
})

test("window menu fallback and reopening the last declared window while closing", async () => {
  const host = fixture(false)
  const selected: number[] = []
  const [open, setOpen] = createSignal(true)
  function App() {
    useApp({ menu: [{ label: "File", items: [{ label: "Save", onSelect: ({ window }) => { selected.push(window!.id) } }] }] })
    return <Application mainWindow="main">
      <Window id="main" title="Main" size={{ width: 480, height: 320 }} open={open()} onOpenChange={setOpen} />
    </Application>
  }
  const mounted = host.mount(() => <App />)
  host.opened(1, 480, 320)
  await mounted
  host.finishSetup()
  host.receive({ type: "menuselect", windowId: 1, revision: 1, command: 1 })
  expect(selected).toEqual([1])

  const window = await host.app.openMainWindow()
  const closed = window.close()
  expect(open()).toBe(false)
  const reopened = host.app.openMainWindow()
  expect(host.closing).toEqual([1])
  expect(host.created).toHaveLength(1)
  host.close(1)
  await closed
  expect(host.finished).toEqual([1])
  expect(host.stops).toBe(0)
  host.opened(2, 480, 320)
  expect((await reopened).id).toBe(2)
  expect(host.windowMenus.map(([id]) => id)).toEqual([1, 2])
  host.close(2)
  await Promise.resolve()
  expect(host.stops).toBe(1)
  host.receive({ type: "stopped" })
  await host.stopped
})

test("window shortcuts take priority over live app shortcuts in the focused window", async () => {
  const host = fixture(false, false)
  const calls: string[] = []
  const [includeAppShortcuts, setIncludeAppShortcuts] = createSignal(true)
  const windowEnabled = signal(true)
  const binding = (label: string): Shortcut<NativeShortcutContext> => ({
    key: "k", primary: true, onTrigger({ app, window }) {
      expect(app).toBe(host.app)
      calls.push(`${label}:${window.id}`)
    },
  })
  const appShortcuts = signal<readonly Shortcut<NativeShortcutContext>[]>([binding("app")])
  function AppShortcuts() {
    useApp({ shortcuts: appShortcuts })
    return null
  }
  function Settings() {
    useWindow({ shortcuts: [{ ...binding("settings"), when: () => windowEnabled.get() }] })
    return null
  }
  function App() {
    return <Application mainWindow="main">
      <Show when={includeAppShortcuts()}><AppShortcuts /></Show>
      <Window id="main" shortcuts={[binding("main")]} />
      <Window id="settings"><Settings /></Window>
    </Application>
  }
  const press = (windowId: number, repeat = false) => host.receive({
    type: "keydown", windowId, key: "k", repeat, shiftKey: false, altKey: false,
    metaKey: process.platform === "darwin", ctrlKey: process.platform !== "darwin",
  })

  const mounted = host.mount(() => <App />)
  host.opened(1, 480, 320)
  await mounted
  host.finishSetup()
  press(1)
  press(1, true)

  const settings = host.app.openWindow("settings")
  host.receive({ type: "focus", windowId: 1, focused: false })
  host.opened(2, 480, 320)
  await settings
  press(1)
  press(2)
  windowEnabled.set(false)
  press(2)
  appShortcuts.set([binding("updated")])
  press(2)
  setIncludeAppShortcuts(false)
  await Promise.resolve()
  press(2)
  expect(calls).toEqual(["main:1", "settings:2", "app:2", "updated:2"])

  host.close(2)
  press(2)
  expect(calls).toHaveLength(4)
  host.close(1)
  const quit = host.app.quit()
  host.receive({ type: "stopped" })
  await quit
})

for (const nativeAppMenu of [true, false]) {
  test(`menu and shortcut commands resolve window subscribers (${nativeAppMenu ? "app menu" : "window menu"})`, async () => {
    const host = fixture(nativeAppMenu, false)
    const calls: string[] = []
    const [showEditor, setShowEditor] = createSignal(true)
    function Editor() {
      const anchor = createOverlayAnchor()
      useCommand("notes.save", () => { calls.push("editor") }, { focusWithin: anchor })
      return <Col anchorRef={anchor}><Rect height={40} onClick={noop} onKeyDown={noop} /></Col>
    }
    function Main() {
      useCommand("notes.save", () => { calls.push("main") })
      return <Col>
        <Show when={showEditor()}><Editor /></Show>
      </Col>
    }
    function Detail() {
      useCommand("notes.save", () => { calls.push("detail") })
      return null
    }
    function App() {
      useCommand("notes.save", () => { calls.push("app") })
      useApp({
        menu: [{ label: "File", items: [{ label: "Save", command: "notes.save" }] }],
        shortcuts: [{ key: "F8", command: "notes.save" }],
      })
      return <Application mainWindow="main">
        {/* Only this window draws. With a frame it would have a menu bar on Linux, whose text this host cannot measure. */}
        <Window id="main" title="Custom Header" frameless><Main /></Window>
        <Window id="detail" title="Document"><Detail /></Window>
      </Application>
    }
    const key = (windowId: number) => host.receive({
      type: "keydown", windowId, key: "F8", repeat: false,
      shiftKey: false, altKey: false, metaKey: false, ctrlKey: false,
    })
    function selectMenu(windowId: number) {
      if (nativeAppMenu) {
        host.receive({ type: "appmenuselect", windowId, revision: host.appMenus.at(-1)!.revision, command: 1 })
      } else {
        const snapshot = host.windowMenus.findLast(([id]) => id === windowId)![1]!
        host.receive({ type: "menuselect", windowId, revision: snapshot.revision, command: 1 })
      }
    }

    const mounted = host.mount(() => <App />)
    host.opened(1, 480, 320)
    await mounted
    host.finishSetup()
    const main = await host.app.openMainWindow()
    host.frame(1, 16)
    host.receive({ type: "pointerdown", windowId: 1, x: 5, y: 5, button: 0 })
    host.receive({ type: "pointerup", windowId: 1, x: 5, y: 5, button: 0 })
    selectMenu(1)
    key(1)
    expect(calls).toEqual(["editor", "editor"])

    setShowEditor(false)
    host.frame(1, 32)
    await host.app.dispatchCommand("notes.save", main)
    const opening = host.app.openWindow("detail")
    host.receive({ type: "focus", windowId: 1, focused: false })
    host.opened(2, 480, 320)
    const detail = await opening
    selectMenu(2)
    key(1)
    key(2)
    await host.app.dispatchCommand("notes.save")
    expect(calls).toEqual(["editor", "editor", "main", "detail", "detail", "app"])
    expect(host.created[0]?.[1]).toBe("Document")
    expect(host.frameless[0]?.[1]).toBe("Test")

    host.close(2)
    await host.app.dispatchCommand("notes.save", detail)
    expect(calls).toHaveLength(6)
    host.close(1)
    const stopped = host.app.quit()
    host.receive({ type: "stopped" })
    await stopped
  })
}

test("a conditional Window can close before opening without stopping the app", async () => {
  const host = fixture(false)
  const [include, setInclude] = createSignal(true)
  const [open, setOpen] = createSignal(false)
  function App() {
    return <Application mainWindow="main">
      <Window id="main" title="Main" />
      <Show when={include()}><Window id="detail" title="Detail" open={open()} onOpenChange={setOpen} /></Show>
    </Application>
  }
  const mounted = host.mount(() => <App />)
  host.opened(1, 800, 600)
  await mounted
  host.finishSetup()
  setOpen(true)
  await Promise.resolve()
  expect(host.created.map(([id]) => id)).toEqual([1, 2])

  setInclude(false)
  await Promise.resolve()
  expect(host.closing).toEqual([2])
  host.opened(2, 800, 600)
  host.close(2)
  await Promise.resolve()
  await Promise.resolve()
  expect(host.closing).toEqual([2])
  expect(host.stops).toBe(0)
  await expect(host.app.openWindow("detail")).rejects.toThrow("Unknown window")

  host.close(1)
  host.receive({ type: "stopped" })
  await host.stopped
})

test("inline dynamic expressions inside Application and Window retain context and update reactively", async () => {
  const host = fixture(false)
  const [showExtra, setShowExtra] = createSignal(false)
  const [page, setPage] = createSignal<"a" | "b">("a")
  const pages: string[] = []
  function Page(props: { name: string }) {
    expect(useWindow().id).toBe(1)
    pages.push(props.name)
    return null
  }
  function App() {
    return <Application mainWindow="main">
      <Window id="main" title="Main">
        {page() === "a" ? <Page name="A" /> : <Page name="B" />}
      </Window>
      {showExtra() && <Window id="extra" title="Extra" open />}
    </Application>
  }
  const mounted = host.mount(() => <App />)
  host.opened(1, 800, 600)
  await mounted
  host.finishSetup()
  expect(pages).toEqual(["A"])
  expect(host.created.map(([id]) => id)).toEqual([1])

  // Inline dynamic expression directly inside <Window> switches cleanly while retaining WindowContext.
  setPage("b")
  expect(pages).toEqual(["A", "B"])

  // Inline dynamic expression directly inside <Application> retains AppContext and opens/closes the window.
  setShowExtra(true)
  await Promise.resolve()
  expect(host.created.map(([id]) => id)).toEqual([1, 2])
  host.opened(2, 800, 600)

  setShowExtra(false)
  await Promise.resolve()
  expect(host.closing).toEqual([2])
  host.close(2)
  host.close(1)
  host.receive({ type: "stopped" })
  await host.stopped
})

test("native application exposes app.clipboard and provides useClipboard() to root and windows", async () => {
  const host = fixture(false)
  let rootClip: ReturnType<typeof useClipboard> | undefined
  let winClip: ReturnType<typeof useClipboard> | undefined
  function App() {
    rootClip = useClipboard()
    return <Application mainWindow="main">
      <Window id="main" title="Main">
        {(() => {
          winClip = useClipboard()
          return null
        })()}
      </Window>
    </Application>
  }
  const mounted = host.mount(() => <App />)
  host.opened(1, 800, 600)
  await mounted
  host.finishSetup()

  expect(rootClip).toBe(host.app.clipboard)
  expect(winClip).toBe(host.app.clipboard)
  await winClip!.writeText("shared desktop text")
  expect(await host.app.clipboard.readText()).toBe("shared desktop text")
  expect(await rootClip!.readImage()).toBeNull()

  host.close(1)
  host.receive({ type: "stopped" })
  await host.stopped
})

test("native window routes useAnnouncer() and declarative liveRegion updates to announceWindowAccessibility", async () => {
  const host = fixture(false)
  const [status, setStatus] = createSignal("Idle")
  let announce!: ReturnType<typeof useAnnouncer>
  function App() {
    return <Application mainWindow="main">
      <Window id="main" title="Main">
        {(() => {
          announce = useAnnouncer()
          return <Rect width={200} height={40} accessibility={() => ({ role: "text", label: status(), liveRegion: "polite" })} />
        })()}
      </Window>
    </Application>
  }
  const mounted = host.mount(() => <App />)
  host.opened(1, 800, 600)
  await mounted
  host.finishSetup()

  jest.useFakeTimers()
  let time = 0
  const now = spyOn(performance, "now").mockImplementation(() => time)
  try {
    host.frame(1, 16)

    // Initial mount does not announce static liveRegion text
    expect(host.announcements).toEqual([])

    // Imperative useAnnouncer() dispatches immediately to native host
    announce("Document saved")
    announce("Sync failed", "assertive")
    expect(host.announcements).toEqual([
      [1, "Document saved", "polite"],
      [1, "Sync failed", "assertive"],
    ])

    // Declarative liveRegion update announces when the next accessibility snapshot flushes
    setStatus("Indexing complete")
    host.frame(1, 32)
    time = 1_000
    jest.advanceTimersByTime(1_000)
    host.frame(1, 1032)
    expect(host.announcements.at(-1)).toEqual([1, "Indexing complete", "polite"])
  } finally {
    now.mockRestore()
    jest.useRealTimers()
    host.close(1)
    host.receive({ type: "stopped" })
    await host.stopped
  }
})

test("native window activation does not auto-focus the first tabbable control on startup or Cmd+Tab", async () => {
  const host = fixture(false)
  const focusEvents: boolean[] = []
  let focusedNow = false
  let focusTarget: (() => void) | undefined
  function App() {
    return <Application mainWindow="main">
      <Window id="main" title="Main">
        <Rect
          width={200}
          height={40}
          connect={viewHost => {
            const handle = viewHost.registerFocus({
              isFocusable: () => true,
              setFocused(next) {
                if (focusedNow === next) return
                focusedNow = next
                focusEvents.push(next)
              },
            })
            focusTarget = () => handle.focus()
            return handle
          }}
        />
      </Window>
    </Application>
  }
  const mounted = host.mount(() => <App />)
  host.opened(1, 800, 600)
  await mounted
  host.finishSetup()
  try {
    host.frame(1, 16)
    // Startup window focus event (windowDidBecomeKey / WM_SETFOCUS) must NOT auto-focus the first control.
    host.receive({ type: "focus", windowId: 1, focused: false })
    host.receive({ type: "focus", windowId: 1, focused: true })
    expect(focusEvents).toEqual([])

    // Explicit focus works, and blur + re-focus (Cmd+Tab) restores it.
    focusTarget!()
    expect(focusEvents).toEqual([true])
    host.receive({ type: "focus", windowId: 1, focused: false })
    expect(focusEvents).toEqual([true, false])
    host.receive({ type: "focus", windowId: 1, focused: true })
    expect(focusEvents).toEqual([true, false, true])
  } finally {
    host.close(1)
    host.receive({ type: "stopped" })
    await host.stopped
  }
})
