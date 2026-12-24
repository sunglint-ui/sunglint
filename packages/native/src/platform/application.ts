import { createHash } from "node:crypto"
import { observe, signal, type Child, type Clipboard, type ReadonlySignal, type ShortcutSource } from "@sunglint/ui"
import { ClipboardContext, FineTree, StorageContext, createComponent } from "@sunglint/ui/host"
import type { ApplicationEvent, WindowAddon, WindowStateCommand, WindowVisibility } from "../gpu/addon"
import { createNativeClipboard } from "./clipboard"
import { bindCommandShortcuts, createCommands } from "./commands"
import { AppContext, type AppBindings, type AppMenuContext, type WindowDeclaration } from "./declarations"
import { deferred, observedDeferred } from "./deferred"
import { createMenuCommands, menuItems, type MenuSource, type NativeWindow, type WindowLifecycle } from "./desktop"
import { createNativeUrlResources } from "../media/images"
import { createNativeStorage } from "./storage"
import {
  prepareWindow, type CreatePresenter, type NativeShortcutContext, type NativeWindowOptions, type PreparedWindow,
  type WindowDefinition, type WindowView,
} from "./window"

export type QuitReason = "user" | "system" | "programmatic"

export interface QuitOptions {
  /** Skip onBeforeQuit and per-window onBeforeClose veto checks. */
  readonly force?: boolean
  readonly reason?: QuitReason
}

export interface ReopenContext {
  readonly app: NativeApp
  readonly hasVisibleWindows: boolean
  readonly argv?: readonly string[]
}

export interface QuitContext {
  readonly app: NativeApp
  readonly reason: QuitReason
}

export interface NativeApp {
  readonly clipboard: Clipboard
  /** Reactive foreground/background activation state of the native application. */
  readonly active: ReadonlySignal<boolean>
  createWindow(options: NativeWindowOptions, createView: WindowView): Promise<NativeWindow>
  openWindow(id: string): Promise<NativeWindow>
  openMainWindow(): Promise<NativeWindow>
  /** Submit a local notification. Resolves to false if macOS notification authorization is denied. */
  showNotification(options: NativeNotificationOptions): Promise<boolean>
  /** Run a command in the given window, with application subscribers as a fallback. */
  dispatchCommand(command: string, window?: NativeWindow): Promise<void>
  quit(options?: QuitOptions): Promise<void>
}

export interface NativeNotificationOptions {
  title: string
  body?: string
  silent?: boolean
}

export interface NativeAppOptions {
  name: string
  /** Stable namespace for saved settings. Defaults to the application name. */
  storageId?: string
  /**
   * Whether closing the last non-tray window quits the application.
   * Defaults to `"platform"` (keep running on macOS, quit on Windows).
   */
  quitOnLastWindowClosed?: boolean | "platform"
  /** Enforce a single running instance on Windows and forward second launches to `onReopen`. */
  singleInstance?: boolean
  /** Called once the application has completed initial setup and mounted its root tree. */
  onReady?(app: NativeApp): void | Promise<void>
  /** Called when the user reactivates the application (macOS Dock click or Windows second-instance launch). */
  onReopen?(context: ReopenContext): void | Promise<void>
  /** Called when the OS opens files with the application (macOS Finder/Apple Events or Windows second-instance args). */
  onOpenFiles?(paths: readonly string[], app: NativeApp): void | Promise<void>
  /** Called when the OS opens custom-scheme URLs with the application (macOS Apple Events or Windows second-instance args). */
  onOpenUrls?(urls: readonly string[], app: NativeApp): void | Promise<void>
  /** Called when the application moves between foreground (`true`) and background (`false`). */
  onActivate?(active: boolean, app: NativeApp): void
  /** Intercept quit requests (`Cmd+Q` or `app.quit()`). Return `false` (or `Promise<false>`) to cancel. */
  onBeforeQuit?(context: QuitContext): boolean | void | Promise<boolean | void>
  /**
   * Called once a quit has been committed and before windows are torn down.
   * The app waits for a returned promise. Work started elsewhere is cut off soon after the app has quit.
   */
  onWillQuit?(context: QuitContext): void | Promise<void>
}

interface Failure {
  error: unknown
}

class WindowOpeningCancelled extends Error {
  constructor() { super("The window closed while it was opening.") }
}

interface WindowRecord {
  lifecycle: WindowLifecycle
  opened: ReturnType<typeof deferred<NativeWindow>>
  closed: ReturnType<typeof observedDeferred<void>>
  closing: boolean
  closePending: boolean
  hiddenByClose: boolean
  requested: boolean
  ready: boolean
  props?: WindowDeclaration
  reopen?: ReturnType<typeof deferred<NativeWindow>>
  prepared?: PreparedWindow
  onClosed?: () => void
  failure?: Failure
}

export function createApplication(
  addon: WindowAddon,
  options: NativeAppOptions,
  createPresenter: CreatePresenter,
  eagerAccessibility = false,
  supportsSidebarMaterial?: () => boolean,
  /**
   * For a host that reloads the application. It receives the errors of windows that failed, and the application
   * keeps running so that the next update can open those windows again. Without it such an error ends the application.
   */
  reportWindowError?: (error: unknown) => void,
) {
  const { storage, flush: flushStorage } = createNativeStorage(options.storageId ?? options.name)
  const clipboard = createNativeClipboard(addon)
  const storageScope = { storage }
  const urlResources = createNativeUrlResources()
  const windows = new Map<number, WindowRecord>()
  const namedWindows = new Map<string, WindowRecord>()
  /** Declared windows whose error went to reportWindowError. The next update opens them again. */
  const failedWindows = new Set<string>()
  const windowBindings = new Map<object, WindowDeclaration>()
  const mainBindings = new Map<object, string>()
  const menuBindings = new Map<object, MenuSource<AppMenuContext>>()
  const shortcutBindings = new Map<object, ShortcutSource<NativeShortcutContext>>()
  const commands = createCommands()
  const defaultMenu = signal<MenuSource<AppMenuContext> | undefined>(undefined)
  const installAppMenu = addon.setAppMenu?.bind(addon)
  const appMenu = installAppMenu && createMenuCommands<NativeWindow | undefined>(
    installAppMenu, (command, window) => app.dispatchCommand(command, window),
  )
  const notifications = new Map<number, ReturnType<typeof deferred<boolean>>>()
  const stopped = deferred<void>()
  void stopped.promise.catch(() => {})
  let nextId = 0
  let nextNotificationId = 0
  let notificationAppId: string | undefined
  let quitting = false
  let pendingQuit: Promise<void> | undefined
  /** Set while an async onWillQuit runs. Until it settles, windows stay and the session does not end. */
  let quitWork: Promise<void> | undefined
  let stopRequested = false
  let finished = false
  let setupFinished = false
  let failure: Failure | undefined
  let mainWindow: string | undefined
  let tree: FineTree | undefined
  let rootView: () => Child
  let scheduled = false
  let flushing = false
  let reloading = false
  let dirty = false
  let unsubscribeMenu: (() => void) | undefined
  const active = signal(true)
  const autoQuit = options.quitOnLastWindowClosed === undefined || options.quitOnLastWindowClosed === "platform"
    ? process.platform !== "darwin"
    : options.quitOnLastWindowClosed

  /** The latest declaration for a window ID. Bindings update as signals change, a flush ahead of the next sync. */
  function declared(id: string): WindowDeclaration | undefined {
    for (const props of windowBindings.values()) if (props.id === id) return props
    return undefined
  }

  function dispose(record: WindowRecord): void {
    const prepared = record.prepared
    record.onClosed ??= prepared?.onClosed
    record.prepared = undefined
    try { prepared?.dispose() } catch (error) { record.failure ??= { error } }
  }

  function retire(record: WindowRecord, unexpected?: Failure): void {
    record.closing = true
    record.closePending = false
    const wasReady = record.ready
    dispose(record)
    windows.delete(record.lifecycle.id)
    const reason = record.failure ?? unexpected
    record.opened.reject(reason ? reason.error : new WindowOpeningCancelled())
    if (reason) record.closed.reject(reason.error)
    else record.closed.resolve()
    if (wasReady && record.onClosed) {
      const notifyClosed = record.onClosed
      record.onClosed = undefined
      try { notifyClosed() } catch (error) { failure ??= { error } }
    }
    const id = record.props?.id
    if (id !== undefined) {
      namedWindows.delete(id)
      const declaration = declared(id)
      if (record.reopen) {
        if (reason) record.reopen.reject(reason.error)
        else if (!declaration || declaration.open === false) record.reopen.reject(new Error(`Window "${id}" is no longer open.`))
        else record.reopen.resolve(app.openWindow(id))
      } else if (!reason && !quitting && !stopRequested && !finished &&
        (declaration?.open || declaration?.tray && declaration !== record.props)) {
        void openDeclaredWindow(declaration).catch(failApp)
      }
    }
    // Before the window was ready, `opened` gave the error to whoever opened it. A pending reopen did the same.
    if (reason && wasReady && !record.reopen && !record.closed.promise.observed) failUnobserved(id, reason.error)
  }

  /** A window failed and nobody waits for its `closed`. */
  function failUnobserved(id: string | undefined, error: unknown): void {
    if (!reportWindowError || quitting || stopRequested || finished) return failApp(error)
    if (id !== undefined) failedWindows.add(id)
    reportWindowError(error)
  }

  function finish(unexpected?: Failure): void {
    if (finished) return
    finished = true
    unsubscribeMenu?.()
    appMenu?.clear()
    failure ??= unexpected
    for (const request of notifications.values()) {
      request.reject(failure ? failure.error : new Error("The application stopped before the notification was submitted."))
    }
    notifications.clear()
    try { tree?.dispose() } catch (error) { failure ??= { error } }
    for (const record of windows.values()) retire(record, failure)
    urlResources.dispose()
    flushStorage()
    if (!quitWork) return settle()
    // The OS can stop the loop while onWillQuit still runs, and it may write more storage.
    void quitWork.then(() => {
      flushStorage()
      settle()
    })
  }

  function settle(): void {
    if (failure) stopped.reject(failure.error)
    else stopped.resolve()
  }

  function stop(): void {
    if (stopRequested || finished) return
    stopRequested = true
    try { addon.stopApp() } catch (error) { finish({ error }) }
  }

  function stopIfEmpty(): void {
    if (quitting) {
      if (!quitWork && windows.size === 0) stop()
    } else if (autoQuit && setupFinished && !flushing && !reloading && !dirty && failedWindows.size === 0) {
      for (const window of windows.values()) if (!window.props?.tray) return
      void app.quit({ force: true, reason: "programmatic" }).catch(() => {})
    }
  }

  function resetOpen(record: WindowRecord): void {
    try { record.props?.onOpenChange?.(false) } catch (error) { record.failure ??= { error } }
  }

  function requestClose(record: WindowRecord, reset = true): void {
    if (record.closing || finished) return
    record.closing = true
    if (reset) resetOpen(record)
    if (!record.requested) return
    try {
      addon.closeWindow(record.lifecycle.id)
    } catch (error) {
      failure ??= { error }
      stop()
    }
  }

  function failWindow(record: WindowRecord, error: unknown): void {
    if (!windows.has(record.lifecycle.id)) return
    record.failure ??= { error }
    record.opened.reject(error)
    requestClose(record)
  }

  function createWindow(definition: WindowDefinition): Promise<NativeWindow> {
    if (quitting || stopRequested || finished) return Promise.reject(new Error("The native application is stopping."))
    const id = ++nextId
    const opened = deferred<NativeWindow>()
    const closed = observedDeferred<void>()
    const props = "id" in definition ? definition : undefined
    const record: WindowRecord = {
      props, opened, closed, closing: false, closePending: false, hiddenByClose: false, requested: false, ready: false,
      lifecycle: {
        id, closed: closed.promise,
        show: () => { record.hiddenByClose = false; setVisibility("show") },
        hide: () => setVisibility("hide"),
        focus: () => { record.hiddenByClose = false; setVisibility("focus") },
        minimize: () => setState("minimize"),
        unminimize: () => { record.hiddenByClose = false; setState("unminimize") },
        maximize: () => setState("maximize"),
        unmaximize: () => setState("unmaximize"),
        setFullscreen: enabled => setState(enabled ? "fullscreen" : "exitfullscreen"),
        close() {
          requestClose(record)
          return closed.promise
        },
      },
    }
    function setVisibility(visibility: WindowVisibility): void {
      if (!record.closing && record.requested) addon.setWindowVisibility(id, visibility)
    }
    function setState(state: WindowStateCommand): void {
      if (!record.closing && record.requested) addon.setWindowState?.(id, state)
    }
    windows.set(id, record)
    if (props) namedWindows.set(props.id, record)
    try {
      const window = record.prepared = prepareWindow(
        addon, record.lifecycle, definition, createPresenter, error => failWindow(record, error),
        { app, commands }, options.name, storage, clipboard, installAppMenu ? undefined : defaultMenu, () => shortcutBindings.values(), urlResources,
        eagerAccessibility, supportsSidebarMaterial,
      )
      if (record.closing) {
        retire(record)
        stopIfEmpty()
      } else {
        record.requested = true
        const { title, size: { width, height } } = window
        if (props?.tray) addon.createTrayWindow(id, title, width, height, props.tray.tooltip ?? options.name)
        else if (window.requestsSidebarMaterial && addon.createSidebarMaterialWindow) {
          addon.createSidebarMaterialWindow(id, title, width, height, window.frameless)
        } else if (window.frameless) addon.createFramelessWindow(id, title, width, height)
        else addon.createWindow(id, title, width, height)
      }
    } catch (error) {
      retire(record, { error })
      stopIfEmpty()
    }
    return opened.promise
  }

  async function openDeclaredWindow(definition: WindowDeclaration): Promise<void> {
    try { await createWindow(definition) } catch (error) {
      if (!(error instanceof WindowOpeningCancelled)) throw error
    }
  }

  function isThenable<T>(value: T | Promise<T>): value is Promise<T> {
    return value !== null && (typeof value === "object" || typeof value === "function") && typeof (value as PromiseLike<T>).then === "function"
  }

  function finishCommitQuit(): Promise<void> {
    for (const record of windows.values()) requestClose(record, false)
    stopIfEmpty()
    return stopped.promise
  }

  function commitQuit(reason: QuitReason): Promise<void> {
    if (!quitting && !stopRequested && !finished) {
      quitting = true
      if (options.onWillQuit) {
        try {
          const result = options.onWillQuit({ app, reason })
          if (isThenable(result)) {
            quitWork = result.then(() => {}, error => { failure ??= { error } })
            return quitWork.then(() => {
              quitWork = undefined
              return finishCommitQuit()
            })
          }
        } catch (error) {
          failure ??= { error }
        }
      }
      return finishCommitQuit()
    }
    return stopped.promise
  }

  function requestQuit({ force = false, reason = "programmatic" }: QuitOptions = {}): Promise<void> {
    if (quitting || stopRequested || finished) return stopped.promise
    if (force || reason === "system") return commitQuit(reason)
    if (pendingQuit) return pendingQuit
    const vetoableWindows = [...windows.values()].filter(
      record => !record.closing && record.ready && record.prepared?.onBeforeClose && !record.props?.tray,
    )
    if (!options.onBeforeQuit && vetoableWindows.length === 0) return commitQuit(reason)

    const checkWindows = (index: number): Promise<void> => {
      for (let i = index; i < vetoableWindows.length; i++) {
        const record = vetoableWindows[i]!
        if (record.closing || !record.ready || !record.prepared?.onBeforeClose) continue
        const decision = record.prepared.onBeforeClose(record.prepared.window)
        if (isThenable(decision)) {
          return decision.then(result => result === false ? undefined : checkWindows(i + 1))
        }
        if (decision === false) return Promise.resolve()
      }
      return commitQuit(reason)
    }

    let flow: Promise<void>
    try {
      if (options.onBeforeQuit) {
        const decision = options.onBeforeQuit({ app, reason })
        if (isThenable(decision)) {
          flow = decision.then(result => result === false ? undefined : checkWindows(0))
        } else if (decision === false) {
          return Promise.resolve()
        } else {
          flow = checkWindows(0)
        }
      } else {
        flow = checkWindows(0)
      }
    } catch (error) {
      failure ??= { error }
      return commitQuit(reason)
    }
    if (flow === stopped.promise) return flow
    const tracked = flow.catch(error => {
      failure ??= { error }
      return commitQuit(reason)
    })
    pendingQuit = tracked
    void tracked.finally(() => { if (pendingQuit === tracked) pendingQuit = undefined })
    return tracked
  }

  function handleCloseRequest(record: WindowRecord): void {
    if (record.closing || record.closePending || finished || !record.ready || !record.prepared) return
    if (quitting) {
      requestClose(record, false)
      return
    }
    record.closePending = true
    void (async () => {
      try {
        const beforeClose = record.prepared?.onBeforeClose
        if (beforeClose && record.prepared && await beforeClose(record.prepared.window) === false) {
          record.closePending = false
          return
        }
        if (record.closing || finished) return
        record.closePending = false
        if (!quitting && record.prepared?.closeBehavior === "hide") {
          record.hiddenByClose = true
          if (record.requested) addon.setWindowVisibility(record.lifecycle.id, "hide")
          resetOpen(record)
          return
        }
        requestClose(record)
      } catch (error) {
        record.closePending = false
        failWindow(record, error)
      }
    })()
  }

  function dispatchOpenArguments(argv?: readonly string[]): void {
    if (!argv || argv.length === 0 || (!options.onOpenFiles && !options.onOpenUrls)) return
    const files: string[] = []
    const urls: string[] = []
    for (const arg of argv) {
      if (!arg || arg.startsWith("-")) continue
      const match = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//.exec(arg)
      if (match) {
        if (match[1]!.toLowerCase() === "file") {
          try {
            const parsed = new URL(arg)
            let pathname = decodeURIComponent(parsed.pathname)
            if (/^\/[a-zA-Z]:\//.test(pathname)) pathname = pathname.slice(1)
            if (pathname) files.push(pathname)
          } catch {
            files.push(arg)
          }
        } else {
          urls.push(arg)
        }
      } else {
        files.push(arg)
      }
    }
    if (files.length > 0 && options.onOpenFiles) {
      void Promise.resolve(options.onOpenFiles(files, app)).catch(failApp)
    }
    if (urls.length > 0 && options.onOpenUrls) {
      void Promise.resolve(options.onOpenUrls(urls, app)).catch(failApp)
    }
  }

  function handleReopen(hasVisibleWindows: boolean, argv?: readonly string[]): void {
    if (quitting || stopRequested || finished) return
    dispatchOpenArguments(argv)
    if (options.onReopen) {
      void Promise.resolve(options.onReopen({ app, hasVisibleWindows, argv })).catch(failApp)
      return
    }
    if (hasVisibleWindows) return
    if (mainWindow && declared(mainWindow)) {
      void app.openMainWindow().catch(failApp)
      return
    }
    for (const record of windows.values()) {
      if (!record.closing && !record.props?.tray) {
        record.lifecycle.focus()
        return
      }
    }
  }

  const app: NativeApp = {
    clipboard,
    active,
    createWindow: (options, createView) => createWindow({ options, createView }),
    async openWindow(name) {
      if (quitting || stopRequested || finished) return Promise.reject(new Error("The native application is stopping."))
      const declaration = declared(name)
      if (!declaration) return Promise.reject(new Error(`Unknown window "${name}".`))
      const existing = namedWindows.get(name)
      if (existing && !existing.closing) existing.hiddenByClose = false
      declaration.onOpenChange?.(true)
      if (!existing) {
        const window = await createWindow(declaration)
        if (declaration.tray) window.focus()
        return window
      }
      if (existing.closing) return (existing.reopen ??= deferred<NativeWindow>()).promise
      return existing.opened.promise.then(window => {
        if (existing.closing) return app.openWindow(name)
        window.focus()
        return window
      })
    },
    openMainWindow() {
      if (!mainWindow) return Promise.reject(new Error("Declare a main window with <Application>."))
      return app.openWindow(mainWindow)
    },
    async showNotification({ title, body = "", silent = false }) {
      if (quitting || stopRequested || finished) throw new Error("The native application is stopping.")
      if (!title.trim() || title.includes("\0") || body.includes("\0")) {
        throw new Error("A notification requires a title and text without null characters.")
      }
      notificationAppId ??= "dev.sunglint." + createHash("sha256")
        .update(options.storageId ?? options.name).digest("hex").slice(0, 32)
      const id = ++nextNotificationId
      const request = deferred<boolean>()
      notifications.set(id, request)
      try {
        addon.showNotification(id, title, body, silent, notificationAppId, options.name)
      } catch (error) {
        notifications.delete(id)
        throw error
      }
      return request.promise
    },
    async dispatchCommand(command, window) {
      if (quitting || stopRequested || finished || reloading) return
      const record = window && windows.get(window.id)
      if (window && (!record?.ready || record.closing || record.prepared?.window !== window)) return
      await commands.dispatch(command, { app, window }, record?.prepared?.focusedNode)
    },
    quit: quitOptions => requestQuit(quitOptions),
  }

  function failApp(error: unknown): void {
    failure ??= { error }
    void app.quit({ force: true, reason: "programmatic" }).catch(() => {})
  }

  function receive(event: ApplicationEvent): void {
    if (finished) return
    if (event.type === "stopped") {
      finish(stopRequested ? undefined : { error: new Error("The native application loop stopped unexpectedly.") })
      return
    }
    if (event.type === "quitrequested") {
      void app.quit({ reason: event.reason ?? "user" }).catch(() => {})
      return
    }
    if (event.type === "reopen") {
      handleReopen(event.hasVisibleWindows, event.argv)
      return
    }
    if (event.type === "openfiles") {
      if (!quitting && !stopRequested && event.paths.length > 0 && options.onOpenFiles) {
        void Promise.resolve(options.onOpenFiles(event.paths, app)).catch(failApp)
      }
      return
    }
    if (event.type === "openurls") {
      if (!quitting && !stopRequested && event.urls.length > 0 && options.onOpenUrls) {
        void Promise.resolve(options.onOpenUrls(event.urls, app)).catch(failApp)
      }
      return
    }
    if (event.type === "appactive") {
      if (active.get() !== event.active) {
        active.set(event.active)
        try { options.onActivate?.(event.active, app) } catch (error) { failApp(error) }
      }
      return
    }
    if (event.type === "notificationresult") {
      const request = notifications.get(event.requestId)
      if (request) {
        notifications.delete(event.requestId)
        if ("message" in event) request.reject(new Error(event.message))
        else request.resolve(event.accepted)
      }
      return
    }
    if (event.type === "appmenuselect") {
      if (quitting || stopRequested) return
      const owner = event.windowId === undefined ? undefined : windows.get(event.windowId)
      try {
        void appMenu?.select(event, owner?.ready && !owner.closing ? owner.prepared?.window : undefined)?.catch(failApp)
      } catch (error) {
        failApp(error)
      }
      return
    }
    const record = windows.get(event.windowId)
    if (!record) return
    try {
      switch (event.type) {
        case "opened":
          if (!record.closing && record.prepared) {
            record.prepared.mount(event, event.sidebarMaterial === true)
            record.ready = true
            if (record.props) failedWindows.delete(record.props.id)
            record.opened.resolve(record.prepared.window)
            record.prepared.onOpened?.(record.prepared.window)
          }
          break
        case "openfailed":
          retire(record, { error: new Error(event.message) })
          stopIfEmpty()
          break
        case "closerequested":
          handleCloseRequest(record)
          break
        case "closing": {
          const nativeClose = !record.closing
          record.closing = true
          if (nativeClose) resetOpen(record)
          dispose(record)
          try {
            addon.finishWindowClose(event.windowId)
          } catch (error) {
            failure ??= { error }
            stop()
          }
          break
        }
        case "closed":
          retire(record)
          stopIfEmpty()
          break
        default:
          if (record.ready && !record.closing) record.prepared?.receive(event)
      }
    } catch (error) {
      failWindow(record, error)
    }
  }

  function bind<Value>(bindings: Map<object, Value>, owner: object, value?: Value): void {
    if (value === undefined) {
      if (bindings.delete(owner)) wake()
    } else if (bindings.get(owner) !== value) {
      bindings.set(owner, value)
      wake()
    }
  }

  const bindings: AppBindings = {
    setMenu: (owner, value) => bind(menuBindings, owner, value),
    setShortcuts: (owner, value) => {
      const shortcuts = bindCommandShortcuts(value)
      if (shortcuts) shortcutBindings.set(owner, shortcuts)
      else shortcutBindings.delete(owner)
    },
    setMainWindow: (owner, value) => bind(mainBindings, owner, value),
    setWindow: (owner, value) => bind(windowBindings, owner, value),
  }

  function wake(): void {
    if (!tree || quitting || stopRequested || finished) return
    dirty = true
    if (scheduled || flushing || reloading) return
    scheduled = true
    queueMicrotask(() => {
      scheduled = false
      if (!dirty || reloading || quitting || stopRequested || finished) return
      try {
        flush()
        stopIfEmpty()
      } catch (error) {
        failApp(error)
      }
    })
  }

  function syncWindows(initial: boolean, replacing = false, deferClose = false, retry?: ReadonlySet<string>): Promise<void>[] {
    const next = new Map<string, WindowDeclaration>()
    for (const props of windowBindings.values()) {
      if (next.has(props.id)) throw new Error(`Duplicate window ID "${props.id}".`)
      next.set(props.id, props)
    }
    if (mainBindings.size > 1) throw new Error("Declare one <Application> per native app.")
    if (menuBindings.size > 1) throw new Error("Configure useApp() once per application.")
    mainWindow = mainBindings.values().next().value
    const main = mainWindow === undefined ? undefined : next.get(mainWindow)
    if (((initial || replacing) && !main) || main?.tray) {
      throw new Error("The Application mainWindow must identify a declared <Window>.")
    }
    defaultMenu.set(menuBindings.values().next().value)
    for (const [id, record] of namedWindows) {
      const props = next.get(id)
      if (!props || Boolean(props.tray) !== Boolean(record.props?.tray)) {
        if (!deferClose) requestClose(record, false)
      } else if (props.open === false) {
        const behavior = props.closeBehavior ?? record.prepared?.closeBehavior ?? "destroy"
        if (behavior === "hide") {
          if (!record.hiddenByClose && !record.closing) {
            record.hiddenByClose = true
            if (record.requested) addon.setWindowVisibility(record.lifecycle.id, "hide")
          }
          if (record.props !== props && !record.closing) {
            record.props = props
            try {
              record.prepared?.update(props, replacing)
            } catch (error) {
              if (replacing) throw error
              failWindow(record, error)
            }
          }
        } else if (!deferClose) {
          requestClose(record, false)
        }
      } else {
        if (record.props !== props && !record.closing) {
          record.props = props
          try {
            record.prepared?.update(props, replacing)
          } catch (error) {
            if (replacing) throw error
            failWindow(record, error)
          }
        }
        if (record.hiddenByClose && props.open === true && !record.closing) {
          record.hiddenByClose = false
          if (record.requested) addon.setWindowVisibility(record.lifecycle.id, "focus")
        }
      }
    }
    const pending: Promise<void>[] = []
    for (const [id, props] of next) {
      const desired = props.open ?? (initial && id === mainWindow || retry?.has(id))
      if ((props.tray || desired) && !namedWindows.has(id)) {
        const opening = openDeclaredWindow(props)
        if (initial || replacing) {
          // A later synchronous effect can abort this flush before its caller awaits the opening.
          void opening.catch(() => {})
          pending.push(opening)
        } else void opening.catch(failApp)
      }
    }
    return pending
  }

  function flush(update?: { view: () => Child; initial: boolean; deferClose?: boolean; retry?: ReadonlySet<string> }): Promise<void>[] {
    flushing = true
    try {
      if (update) {
        const { view: content } = update
        const view = () => createComponent(StorageContext.Provider, {
          value: storageScope,
          get children() {
            return createComponent(ClipboardContext.Provider, {
              value: clipboard,
              get children() {
                return createComponent(AppContext.Provider, { value: { app, bindings, commands }, get children() { return content() } })
              },
            })
          },
        })
        if (update.initial) tree!.mount(view)
        else tree!.reload(view)
      }
      dirty = false
      const pending = syncWindows(update?.initial ?? false, update?.initial === false, update?.deferClose, update?.retry)
      tree!.flushEffects()
      return pending
    } finally {
      flushing = false
      if (dirty || tree!.hasReactiveWork) wake()
    }
  }

  return {
    app, receive, stopped: stopped.promise,
    async mount(view: () => Child) {
      if (appMenu) {
        let installed = false
        unsubscribeMenu = observe(() => {
          const source = defaultMenu.get()
          if (source || installed) appMenu.update(source ? menuItems(source) : [], window => ({ app, window }))
          installed = source !== undefined
        })
      }
      tree = new FineTree(wake, () => {})
      rootView = view
      await Promise.all(flush({ view, initial: true }))
    },
    async update(view: () => Child) {
      if (!tree || quitting || stopRequested || finished || reloading) {
        throw new Error(reloading ? "An Application update is already in progress." : "There is no running Application to update.")
      }
      reloading = true
      const lastWindowId = nextId
      const retry = new Set(failedWindows)
      failedWindows.clear()
      try {
        await Promise.all(flush({ view, initial: false, deferClose: true, retry }))
        rootView = view
        // Apply removals only after the candidate views and any newly opened windows succeeded.
        wake()
      } catch (error) {
        for (const id of retry) failedWindows.add(id)
        try {
          if (!quitting && !stopRequested && !finished) {
            for (const [id, record] of windows) if (id > lastWindowId) requestClose(record, false)
            await Promise.all(flush({ view: rootView, initial: false }))
          }
        } catch (restoreError) {
          const failure = new AggregateError([error, restoreError], "The native Application reload could not be rolled back.")
          failApp(failure)
          throw failure
        }
        throw error
      } finally {
        reloading = false
        if (dirty || tree.hasReactiveWork) wake()
        stopIfEmpty()
      }
    },
    finishSetup() {
      setupFinished = true
      if (options.onReady) {
        try {
          const result = options.onReady(app)
          if (result && typeof (result as Promise<void>).then === "function") {
            void (result as Promise<void>).catch(failApp)
          }
        } catch (error) {
          failApp(error)
        }
      }
      stopIfEmpty()
    },
    hasVisibleWindows() {
      for (const record of windows.values()) {
        if (!record.closing && !record.hiddenByClose && !record.props?.tray && record.prepared?.visible) {
          return true
        }
      }
      return false
    },
  }
}
