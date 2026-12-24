/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Col, Rect, Text, createSignal, onCleanup } from "@sunglint/ui"
import type { WindowAddon, WindowStateCommand, WindowVisibility } from "../src/gpu/addon"
import { createApplication, type NativeAppOptions, type ReopenContext } from "../src/platform/application"
import { Application, Window, useWindow } from "../src/platform/declarations"
import type { NativeWindow } from "../src/platform/desktop"
import { NativePresenter } from "../src/gpu/native-presenter"
import { acquireSingleInstance } from "../src/platform/single-instance"

const noop = () => {}
const connection = { dispose: noop }
const unused = (): never => { throw new Error("Unexpected native operation.") }

function lifecycleFixture(options: Partial<NativeAppOptions> = {}, reportWindowError?: (error: unknown) => void) {
  const created: [number, string, number, number][] = []
  const closedRequested: number[] = []
  const finished: number[] = []
  const visibility: [number, WindowVisibility][] = []
  const windowStates: [number, WindowStateCommand][] = []
  const disposed: number[] = []
  let stops = 0

  const addon: WindowAddon = {
    initApp: unused, runApp: unused, subscribeApp: unused, unsubscribeApp: unused,
    showNotification: unused,
    stopApp: () => { stops++ },
    createWindow: (...spec) => { created.push(spec) },
    createFramelessWindow: (...spec) => { created.push(spec) },
    createTrayWindow: unused,
    closeWindow: id => { closedRequested.push(id) },
    finishWindowClose: id => { finished.push(id) },
    setWindowVisibility: (id, vis) => { visibility.push([id, vis]) },
    setWindowState: (id, state) => { windowStates.push([id, state]) },
    requestWindowFrame: noop,
    setWindowCursor: noop, openWindowURL: unused, writeWindowClipboard: unused,
    setWindowTextInput: noop, setWindowDragRegions: noop, setWindowMenu: noop,
    showFileDialog: unused, createTextFont: unused, measureText: unused, measureTextWidth: unused, decodeBitmap: unused,
    createAudioPlayer: unused, createAudioPlayerFromWave: unused, createAudioInput: unused,
  }

  const session = createApplication(
    addon,
    { name: "LifecycleApp", ...options },
    window => new NativePresenter({
      deviceName: "Test",
      maxTextureDimension2D: 4096,
      render: () => true,
      uploadTexture: unused,
      renderVectorTexture: unused,
      releaseTexture: noop,
      readPixels: unused,
      dispose: () => { disposed.push(window.id) },
    }, unused),
    false, undefined, reportWindowError,
  )

  return {
    ...session,
    created,
    closedRequested,
    finished,
    visibility,
    windowStates,
    disposed,
    get stops() { return stops },
    openWindowSurface(windowId: number, visible = true) {
      session.receive({
        type: "opened",
        windowId,
        width: 800,
        height: 600,
        scale: 1,
        visible,
        dark: false,
        focused: visible,
      })
    },
    completeNativeClose(windowId: number) {
      session.receive({ type: "closing", windowId })
      session.receive({ type: "closed", windowId })
    },
    /** Do what the OS does: close every window it was asked to, then stop the loop if it was asked to. */
    async settleNative() {
      await Bun.sleep(0)
      for (let next: number | undefined; (next = closedRequested.find(id => !finished.includes(id))) !== undefined;) {
        this.completeNativeClose(next)
        await Bun.sleep(0)
      }
      if (stops > 0) session.receive({ type: "stopped" })
      await Bun.sleep(0)
    },
  }
}

describe("Native application & window lifecycles", () => {
  test("macOS-style keep-alive + Dock reopen recreates destroyed main window", async () => {
    const events: string[] = []
    const host = lifecycleFixture({
      quitOnLastWindowClosed: false,
      onReady: () => { events.push("ready") },
    })

    const mounting = host.mount(() => (
      <Application mainWindow="main">
        <Window
          id="main"
          title="Main"
          onOpened={() => events.push("opened")}
          onClosed={() => events.push("closed")}
        >
          <Col><Text text="Hello" /></Col>
        </Window>
      </Application>
    ))
    expect(host.created.length).toBe(1)
    host.openWindowSurface(1)
    await mounting
    host.finishSetup()

    expect(events).toEqual(["opened", "ready"])
    expect(host.hasVisibleWindows()).toBe(true)

    // User clicks close button -> closerequested -> closeWindow -> native close completes
    host.receive({ type: "closerequested", windowId: 1 })
    await Promise.resolve()
    expect(host.closedRequested).toEqual([1])
    host.completeNativeClose(1)

    expect(events).toEqual(["opened", "ready", "closed"])
    expect(host.stops).toBe(0)
    expect(host.hasVisibleWindows()).toBe(false)

    // User clicks macOS Dock icon -> reopen with hasVisibleWindows: false -> recreates main window!
    host.receive({ type: "reopen", hasVisibleWindows: false })
    await Promise.resolve()
    expect(host.created.length).toBe(2)
    expect(host.created[1]![0]).toBe(2)
    host.openWindowSurface(2)
    expect(events).toEqual(["opened", "ready", "closed", "opened"])

    // Quit tears down cleanly
    const quitPromise = host.app.quit()
    await Promise.resolve()
    expect(host.closedRequested).toEqual([1, 2])
    host.completeNativeClose(2)
    host.receive({ type: "stopped" })
    await quitPromise
    expect(host.stops).toBe(1)
  })

  test("closeBehavior='hide' preserves window scene across close and restores instantly on reopen", async () => {
    let setupRuns = 0
    const [open, setOpen] = createSignal(true)
    const host = lifecycleFixture({ quitOnLastWindowClosed: false })

    function CounterBody() {
      setupRuns++
      return <Col><Text text="Stateful" /></Col>
    }

    const mounting = host.mount(() => (
      <Application mainWindow="main">
        <Window id="main" title="Main" open={open()} onOpenChange={setOpen} closeBehavior="hide">
          <CounterBody />
        </Window>
      </Application>
    ))
    host.openWindowSurface(1)
    await mounting
    host.finishSetup()
    expect(setupRuns).toBe(1)

    // User clicks close -> hidden instead of destroyed, open signal updated to false
    host.receive({ type: "closerequested", windowId: 1 })
    await Promise.resolve()
    expect(host.closedRequested).toEqual([])
    expect(host.visibility).toEqual([[1, "hide"]])
    expect(open()).toBe(false)
    expect(host.disposed).toEqual([])
    expect(host.hasVisibleWindows()).toBe(false)

    // Dock click (reopen) -> focuses existing window without recreating it!
    host.receive({ type: "reopen", hasVisibleWindows: false })
    await Promise.resolve()
    await Promise.resolve()
    expect(host.created.length).toBe(1)
    expect(setupRuns).toBe(1)
    expect(open()).toBe(true)
    expect(host.visibility).toEqual([[1, "hide"], [1, "focus"]])

    // App quit destroys even hidden windows
    const quitting = host.app.quit()
    await Promise.resolve()
    expect(host.closedRequested).toEqual([1])
    host.completeNativeClose(1)
    host.receive({ type: "stopped" })
    await quitting
    expect(host.disposed).toEqual([1])
  })

  test("onBeforeClose and onBeforeQuit can asynchronously cancel close/quit, while system/force quit bypasses veto", async () => {
    let allowWindowClose = false
    let allowAppQuit = false
    const quitLog: string[] = []
    const host = lifecycleFixture({
      quitOnLastWindowClosed: false,
      async onBeforeQuit({ reason }) {
        quitLog.push(`beforeQuit:${reason}:${allowAppQuit}`)
        return allowAppQuit
      },
      async onWillQuit({ reason }) {
        quitLog.push(`willQuit:${reason}`)
      },
    })

    function EditorView() {
      useWindow({
        async onBeforeClose() {
          quitLog.push(`beforeClose:${allowWindowClose}`)
          return allowWindowClose
        },
      })
      return <Col><Text text="Unsaved" /></Col>
    }

    const mounting = host.mount(() => (
      <Application mainWindow="main">
        <Window id="main" title="Editor">
          <EditorView />
        </Window>
      </Application>
    ))
    host.openWindowSurface(1)
    await mounting
    host.finishSetup()

    // 1. User tries to close window -> vetoed by useWindow({ onBeforeClose })
    host.receive({ type: "closerequested", windowId: 1 })
    await Bun.sleep(5)
    expect(host.closedRequested).toEqual([])
    expect(quitLog).toEqual(["beforeClose:false"])

    // 2. User presses Cmd+Q -> vetoed by onBeforeQuit
    host.receive({ type: "quitrequested", reason: "user" })
    await Bun.sleep(5)
    expect(host.closedRequested).toEqual([])
    expect(quitLog).toEqual(["beforeClose:false", "beforeQuit:user:false"])

    // 3. onBeforeQuit allows, but window's onBeforeClose still vetoes
    allowAppQuit = true
    host.receive({ type: "quitrequested", reason: "user" })
    await Bun.sleep(5)
    expect(host.closedRequested).toEqual([])
    expect(quitLog).toEqual([
      "beforeClose:false",
      "beforeQuit:user:false",
      "beforeQuit:user:true",
      "beforeClose:false",
    ])

    // 4. System shutdown (e.g. Win32 WM_QUERYENDSESSION) bypasses veto and runs onWillQuit
    host.receive({ type: "quitrequested", reason: "system" })
    await Bun.sleep(5)
    expect(quitLog).toContain("willQuit:system")
    expect(host.closedRequested).toEqual([1])
    host.completeNativeClose(1)
    host.receive({ type: "stopped" })
    await host.stopped
  })

  test("nothing ends the session while onWillQuit still runs, in any order of events", async () => {
    // Checks every order: the hook settles, the user closes the last window, setup ends, and the OS stops the loop.
    const events = ["hook", "window", "setup", "loop"] as const
    const orders = (rest: readonly string[]): string[][] =>
      rest.length === 0 ? [[]] : rest.flatMap(event => orders(rest.filter(other => other !== event)).map(tail => [event, ...tail]))

    for (const order of orders(events)) for (const fails of [false, true]) {
      const hook = Promise.withResolvers<void>()
      const host = lifecycleFixture({ quitOnLastWindowClosed: false, onWillQuit: () => hook.promise })
      let outcome: "pending" | "resolved" | "rejected" = "pending"
      void host.stopped.then(() => { outcome = "resolved" }, () => { outcome = "rejected" })
      const opening = host.app.createWindow({ title: "Main" }, () => <Col />)
      host.openWindowSurface(1)
      await opening
      void host.app.quit({ force: true }).catch(noop)

      const steps: Record<string, () => void> = {
        hook: () => fails ? hook.reject(new Error("quit work failed")) : hook.resolve(),
        window: () => host.completeNativeClose(1),
        setup: () => host.finishSetup(),
        loop: () => host.receive({ type: "stopped" }),
      }
      const label = `${order.join(" > ")}${fails ? " (hook fails)" : ""}`
      let hookSettled = false
      for (const event of order) {
        steps[event]!()
        hookSettled ||= event === "hook"
        await Bun.sleep(0)
        if (!hookSettled) expect({ label, event, outcome, stops: host.stops }).toEqual({ label, event, outcome: "pending", stops: 0 })
      }
      expect({ label, ended: outcome !== "pending" }).toEqual({ label, ended: true })
      if (fails) expect({ label, outcome }).toEqual({ label, outcome: "rejected" })
    }
  })

  test("an error in an open window reaches exactly one receiver", async () => {
    // Every way for an open window to fail, and every way for the app to hold that window.
    const failures = ["connect", "handler", "cleanup"] as const
    const holds = {
      nobody: undefined,
      // Neither of these waits for the promise.
      reads: window => { void window.closed },
      closes: window => { void window.close() },
      catches: (window, caught) => { window.closed.catch(caught) },
      awaits: async (window, caught) => { try { await window.closed } catch (error) { caught(error) } },
      awaitsClose: async (window, caught) => { try { await window.close() } catch (error) { caught(error) } },
    } satisfies Record<string, ((window: NativeWindow, caught: (error: unknown) => void) => void) | undefined>
    const both = [true, false]

    for (const failure of failures) for (const [hold, use] of Object.entries(holds)) {
      // Closing the window leaves its content only the cleanup to fail in.
      if ((hold === "closes" || hold === "awaitsClose") && failure !== "cleanup") continue
      for (const last of both) for (const quits of both) for (const reloads of both) {
        const label = { failure, hold, last, quits, reloads }
        const error = new Error("boom")
        const caught: unknown[] = []
        const reported: unknown[] = []
        const ended: unknown[] = []
        let handle: NativeWindow | undefined
        let quitWork = 0
        const host = lifecycleFixture(
          { quitOnLastWindowClosed: quits, onWillQuit: () => { quitWork++ } },
          reloads ? error => { reported.push(error) } : undefined,
        )
        void host.stopped.then(() => { ended.push(undefined) }, error => { ended.push(error) })
        function Content() {
          handle = useWindow({ onFocus() { if (failure === "handler") throw error } })
          onCleanup(() => { if (failure === "cleanup") throw error })
          return <Rect width={10} height={10} connect={() => {
            if (failure === "connect") throw error
            return connection
          }} />
        }
        const mounting = host.mount(() => <Application mainWindow="main">
          <Window id="main"><Content /></Window>
          {last ? null : <Window id="other" open />}
        </Application>)
        host.openWindowSurface(1)
        if (!last) host.openWindowSurface(2)
        await mounting
        host.finishSetup()

        use?.(handle!, error => { caught.push(error) })
        if (failure === "connect") host.receive({ type: "frame", windowId: 1, now: 16 })
        else if (failure === "handler") host.receive({ type: "focus", windowId: 1, focused: false })
        else host.receive({ type: "closerequested", windowId: 1 })
        await host.settleNative()

        const handled = ["catches", "awaits", "awaitsClose"].includes(hold)
        const fails = !handled && !reloads
        expect({ label, caught, reported }).toEqual({
          label, caught: handled ? [error] : [], reported: !handled && reloads ? [error] : [],
        })
        // A handled error is an ordinary close. A reported one waits for the next reload.
        const quit = fails || handled && last && quits
        expect({ label, ended, quitWork }).toEqual({ label, ended: quit ? [fails ? error : undefined] : [], quitWork: quit ? 1 : 0 })
        if (!last) expect({ label, other: host.finished.includes(2) }).toEqual({ label, other: fails })

        if (!quit) {
          void host.app.quit({ force: true })
          await host.settleNative()
          expect({ label, ended }).toEqual({ label, ended: [undefined] })
        }
      }
    }
  })

  test("a reload opens a window again that an error closed, once a version of it works", async () => {
    for (const quits of [true, false]) {
      const reported: string[] = []
      const host = lifecycleFixture({ quitOnLastWindowClosed: quits }, error => { reported.push((error as Error).message) })
      const app = (connect: () => typeof connection, broken = false) => () => <Application mainWindow="main">
        <Window id="main">{() => {
          if (broken) throw new Error("setup")
          return <Rect width={10} height={10} connect={connect} />
        }}</Window>
      </Application>
      const fail = (message: string) => () => { throw new Error(message) }
      const update = async (view: () => ReturnType<ReturnType<typeof app>>, id: number) => {
        const updating = host.update(view)
        host.openWindowSurface(id)
        host.receive({ type: "frame", windowId: id, now: 16 })
        await updating
        await host.settleNative()
      }

      const mounting = host.mount(app(fail("first")))
      host.openWindowSurface(1)
      await mounting
      host.finishSetup()
      host.receive({ type: "frame", windowId: 1, now: 16 })
      await host.settleNative()
      expect(reported).toEqual(["first"])

      // One reload fails before its window opens, and one after.
      await expect(host.update(app(() => connection, true))).rejects.toThrow("setup")
      await host.settleNative()
      expect({ stops: host.stops, visible: host.hasVisibleWindows() }).toEqual({ stops: 0, visible: false })
      await update(app(fail("second")), host.created.at(-1)![0] + 2)
      expect(reported).toEqual(["first", "second"])
      expect(host.stops).toBe(0)
      await update(app(() => connection), host.created.at(-1)![0] + 1)
      expect(reported).toEqual(["first", "second"])
      expect(host.hasVisibleWindows()).toBe(true)

      // A window that the user closed stays closed, and the quit policy applies again.
      const main = host.created.at(-1)![0]
      host.receive({ type: "closerequested", windowId: main })
      await host.settleNative()
      expect(host.stops).toBe(quits ? 1 : 0)
      if (!quits) {
        await host.update(app(() => connection))
        expect(host.created.at(-1)![0]).toBe(main)
        void host.app.quit({ force: true })
        await host.settleNative()
      }
      await host.stopped
    }
  })

  test("app.active signal, onActivate, and custom onReopen forward native events accurately", async () => {
    const activeStates: boolean[] = []
    const reopens: ReopenContext[] = []
    const host = lifecycleFixture({
      quitOnLastWindowClosed: false,
      onActivate: active => activeStates.push(active),
      onReopen: ctx => { reopens.push(ctx) },
    })

    expect(host.app.active.get()).toBe(true)
    host.receive({ type: "appactive", active: true }) // duplicate ignored
    host.receive({ type: "appactive", active: false })
    host.receive({ type: "appactive", active: true })
    expect(activeStates).toEqual([false, true])
    expect(host.app.active.get()).toBe(true)

    host.receive({ type: "reopen", hasVisibleWindows: false, argv: ["--open", "doc.md"] })
    expect(reopens.length).toBe(1)
    expect(reopens[0]!.hasVisibleWindows).toBe(false)
    expect(reopens[0]!.argv).toEqual(["--open", "doc.md"])

    const quit = host.app.quit({ force: true })
    host.receive({ type: "stopped" })
    await quit
  })

  test("acquireSingleInstance forwards second-instance argv to primary onReopen", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sunglint-single-instance-"))
    const endpoint = join(dir, "app.sock")
    const received: (readonly string[])[] = []
    let primary: Awaited<ReturnType<typeof acquireSingleInstance>> | undefined
    try {
      primary = await acquireSingleInstance("demo-app", [], {
        endpoint,
        onReopen: argv => received.push(argv),
      })
      expect(primary.primary).toBe(true)

      const second = await acquireSingleInstance("demo-app", ["--file", "README.md"], { endpoint })
      expect(second.primary).toBe(false)
      second.close()

      // Give the IPC loop a tick to deliver the line.
      for (let i = 0; i < 20 && received.length === 0; i++) await Bun.sleep(10)
      expect(received).toEqual([["--file", "README.md"]])
    } finally {
      primary?.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("NativeWindow exposes reactive state signals, lifecycle callbacks, and window state controls", async () => {
    const log: string[] = []
    let handle: NativeWindow | undefined
    const host = lifecycleFixture({ quitOnLastWindowClosed: false })

    function StateView() {
      handle = useWindow({
        onFocus: focused => log.push(`focus:${focused}`),
        onVisibilityChange: visible => log.push(`visible:${visible}`),
        onMinimize: minimized => log.push(`minimize:${minimized}`),
        onMaximize: maximized => log.push(`maximize:${maximized}`),
        onFullscreenChange: fullscreen => log.push(`fullscreen:${fullscreen}`),
      })
      return <Col><Text text="State" /></Col>
    }

    const mounting = host.mount(() => (
      <Application mainWindow="main">
        <Window id="main" title="State">
          <StateView />
        </Window>
      </Application>
    ))
    host.openWindowSurface(1)
    await mounting
    host.finishSetup()

    expect(handle).toBeDefined()
    expect(handle!.focused.get()).toBe(true)
    expect(handle!.visible.get()).toBe(true)
    expect(handle!.minimized.get()).toBe(false)
    expect(handle!.maximized.get()).toBe(false)
    expect(handle!.fullscreen.get()).toBe(false)
    expect(log).toEqual([])

    // Programmatic state controls forward to setWindowState
    handle!.minimize()
    handle!.unminimize()
    handle!.maximize()
    handle!.unmaximize()
    handle!.setFullscreen(true)
    handle!.setFullscreen(false)
    expect(host.windowStates).toEqual([
      [1, "minimize"],
      [1, "unminimize"],
      [1, "maximize"],
      [1, "unmaximize"],
      [1, "fullscreen"],
      [1, "exitfullscreen"],
    ])

    // Native metrics updates drive signals and deduplicated callbacks
    host.receive({
      type: "resize",
      windowId: 1,
      width: 800,
      height: 600,
      scale: 1,
      visible: false,
      dark: false,
      focused: false,
      minimized: true,
      maximized: false,
      fullscreen: false,
    })
    expect(handle!.focused.get()).toBe(false)
    expect(handle!.visible.get()).toBe(false)
    expect(handle!.minimized.get()).toBe(true)
    expect(log).toEqual(["focus:false", "visible:false", "minimize:true"])

    host.receive({
      type: "resize",
      windowId: 1,
      width: 1440,
      height: 900,
      scale: 2,
      visible: true,
      dark: false,
      focused: true,
      minimized: false,
      maximized: true,
      fullscreen: true,
    })
    expect(handle!.visible.get()).toBe(true)
    expect(handle!.minimized.get()).toBe(false)
    expect(handle!.maximized.get()).toBe(true)
    expect(handle!.fullscreen.get()).toBe(true)
    expect(log).toEqual([
      "focus:false",
      "visible:false",
      "minimize:true",
      "focus:true",
      "visible:true",
      "minimize:false",
      "maximize:true",
      "fullscreen:true",
    ])

    // Standalone focus event updates focused signal and callback
    host.receive({ type: "focus", windowId: 1, focused: false })
    expect(handle!.focused.get()).toBe(false)
    expect(log[log.length - 1]).toBe("focus:false")

    const quit = host.app.quit({ force: true })
    host.completeNativeClose(1)
    host.receive({ type: "stopped" })
    await quit
  })

  test("onOpenFiles and onOpenUrls handle native OS open events and Windows second-instance argv", async () => {
    const openedFiles: (readonly string[])[] = []
    const openedUrls: (readonly string[])[] = []
    const host = lifecycleFixture({
      quitOnLastWindowClosed: false,
      onOpenFiles: paths => { openedFiles.push(paths) },
      onOpenUrls: urls => { openedUrls.push(urls) },
      onReopen: () => {},
    })

    // Direct macOS Apple Events
    host.receive({ type: "openfiles", paths: ["/Users/demo/notes.md"] })
    host.receive({ type: "openurls", urls: ["sunglint://open/doc/42"] })

    // Windows second-instance argv forwarding
    host.receive({
      type: "reopen",
      hasVisibleWindows: true,
      argv: ["--silent", "file:///C:/Users/demo/hello%20world.txt", "C:\\work\\plan.md", "sunglint://settings"],
    })

    expect(openedFiles).toEqual([
      ["/Users/demo/notes.md"],
      ["C:/Users/demo/hello world.txt", "C:\\work\\plan.md"],
    ])
    expect(openedUrls).toEqual([
      ["sunglint://open/doc/42"],
      ["sunglint://settings"],
    ])

    const quit = host.app.quit({ force: true })
    host.receive({ type: "stopped" })
    await quit
  })
})
