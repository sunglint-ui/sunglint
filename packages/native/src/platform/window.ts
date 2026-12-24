import {
  observe, signal, type Bounds, type Child, type Clipboard, type ReadonlySignal, type ShortcutContext, type ShortcutSource,
  type Size, type Theme, type ThemeMode,
} from "@sunglint/ui"
import { darkTheme, lightTheme } from "@sunglint/tailwind"
import {
  AnnouncerContext, ClipboardContext, FineTree, LocaleContext, runWithContext, SafeAreaContext, StorageContext, VideoContext, WindowControlsAlignmentContext,
  createComponent, createScene, detectSystemLocale, dispatchShortcuts, sameSafeArea,
  type Announcer, type FrameStats, type HostNode, type ImageTextures, type MountedScene, type StateStorage,
  type UrlResources, type WindowControlsAlignmentHost,
} from "@sunglint/ui/host"
import type { WindowAddon, WindowCaptionState, WindowCommands, WindowEvent, WindowMetrics } from "../gpu/addon"
import type { NativeApp } from "./application"
import { bindCommandShortcuts, type NativeShortcutSource } from "./commands"
import {
  AppContext, WindowContext, type AppContextValue, type AppMenuContext, type UseWindowOptions, type WindowDeclaration, type WindowMenuContext,
} from "./declarations"
import {
  createDesktop, emptyTitleBar, menuItems, safeAreaFromTitleBar, type MenuSnapshot, type MenuSource, type NativeMenu,
  type NativeWindow, type WindowBackgroundMaterial, type WindowLifecycle, type WindowTitleBarMetrics,
} from "./desktop"
import { createNativeImages } from "../media/images"
import { createMenuBar } from "./menu-bar"
import { NativeInput } from "./native-input"
import type { NativePresenter } from "../gpu/native-presenter"
import { tryCreateNativeSceneCore, type NativeSceneCore } from "./scene-core"
import { createNativeText } from "../text/text"
import { createNativeVideoHost } from "../video"
import { paintCaption, withTitleBar } from "./caption"

export type WindowCloseBehavior = "destroy" | "hide"

export interface NativeWindowOptions {
  /** Title displayed by the system window frame. */
  title: string
  width: number
  height: number
  frameless?: boolean
  /** System material behind transparent pixels on macOS and supported Windows 11 D3D12 windows. */
  backgroundMaterial?: WindowBackgroundMaterial
  /**
   * Render overlays (menus, popovers, tooltips) into an independent transparent native child surface so
   * they can extend beyond the window's content bounds.
   */
  overlayOutpaint?: boolean
  /** Minimum title-bar safe area in points for a frameless window. Centers the window buttons within it. */
  titleBarHeight?: number
  /**
   * Top-left position of the macOS traffic lights in a frameless window, in points. The title-bar band grows to
   * keep the buttons vertically centred, and useSafeArea() reports the new frame. Other platforms ignore it.
   */
  trafficLightPosition?: Readonly<{ x: number; y: number }>
  /** Show or hide the native window controls (traffic lights / caption buttons) in a frameless window. Defaults to true. */
  windowControlsVisible?: boolean
  /** What happens when the user closes this window. `"hide"` keeps the scene alive for instant reopen. Defaults to `"destroy"`. */
  closeBehavior?: WindowCloseBehavior
  /** Intercept user-initiated close requests. Return `false` (or `Promise<false>`) to cancel closing. */
  onBeforeClose?(window: NativeWindow): boolean | void | Promise<boolean | void>
  /** Called once the native window surface has opened and mounted. */
  onOpened?(window: NativeWindow): void
  /** Called after the native window has closed and its scene has been disposed. */
  onClosed?(): void
  /** Stable storage ID for a window opened with app.createWindow(). */
  sceneId?: string
  themes?: Readonly<{ light: Theme; dark: Theme }>
  themePreference?: ReadonlySignal<ThemeMode | "system">
  /** Active BCP 47 locale tag for this window (also forwarded to native CJK font shaping). */
  locale?: ReadonlySignal<string>
  menuBar?: readonly NativeMenu[]
  shortcuts?: NativeShortcutSource
  /** Receives the initial content size and subsequent size changes in points. */
  onResize?(size: Readonly<Size>): void
  /** Called when the window gains or loses keyboard focus. */
  onFocus?(focused: boolean): void
  /** Called when window visibility changes (shown, hidden, occluded, or minimized). */
  onVisibilityChange?(visible: boolean): void
  /** Called when the window is minimized or restored from minimized state. */
  onMinimize?(minimized: boolean): void
  /** Called when the window is maximized/zoomed or restored. */
  onMaximize?(maximized: boolean): void
  /** Called when the window enters or exits fullscreen mode. */
  onFullscreenChange?(fullscreen: boolean): void
  onFrame?(stats: FrameStats): void
}

export interface NativeShortcutContext extends ShortcutContext {
  readonly app: NativeApp
  readonly window: NativeWindow
}

export type WindowView = (window: NativeWindow) => Child
export type CreatePresenter = (
  window: Pick<NativeWindow, "id">,
  sidebarMaterial: boolean,
  overlayOutpaint?: boolean,
) => NativePresenter & { readonly sidebarMaterial?: boolean }

export interface PreparedWindow {
  readonly window: NativeWindow
  readonly focusedNode: HostNode | undefined
  readonly title: string
  readonly size: Readonly<Size>
  readonly frameless: boolean
  readonly requestsSidebarMaterial: boolean
  readonly visible: boolean
  readonly closeBehavior: WindowCloseBehavior
  readonly onBeforeClose: NativeWindowOptions["onBeforeClose"]
  readonly onOpened: NativeWindowOptions["onOpened"]
  readonly onClosed: NativeWindowOptions["onClosed"]
  update(props: WindowDeclaration, replacing?: boolean): void
  mount(metrics: WindowMetrics, sidebarMaterial: boolean): void
  receive(event: WindowEvent): void
  dispose(): void
}

const systemThemes = { light: lightTheme, dark: darkTheme }
const defaultSize = { width: 800, height: 600 }
const accessibilityUpdateIntervalMs = 1_000
const noop = () => {}
const primaryModifier = process.platform === "darwin" ? "meta" : "ctrl"
export type WindowDefinition = WindowDeclaration | { options: NativeWindowOptions; createView: WindowView }

const visibleWindowsByAddon = new WeakMap<object, Set<number>>()
const backgroundShrinkDelayMs = 200

function activeWindowsFor(addon: object): Set<number> {
  let set = visibleWindowsByAddon.get(addon)
  if (!set) {
    set = new Set()
    visibleWindowsByAddon.set(addon, set)
  }
  return set
}

export function prepareWindow(
  addon: WindowAddon,
  lifecycle: WindowLifecycle,
  definition: WindowDefinition,
  createPresenter: CreatePresenter,
  fail: (error: unknown) => void,
  appContext: Pick<AppContextValue, "app" | "commands">,
  appName: string,
  storage: StateStorage,
  clipboard: Clipboard,
  fallbackMenu?: ReadonlySignal<MenuSource<AppMenuContext> | undefined>,
  appShortcuts?: () => Iterable<ShortcutSource<NativeShortcutContext>>,
  urlResources?: UrlResources,
  eagerAccessibility = false,
  supportsSidebarMaterial = () => true,
): PreparedWindow {
  const { app } = appContext
  const { id } = lifecycle
  /** The content exists before the native window, which would drop a menu it cannot attach. */
  let opened = false
  let menuBeforeOpening: MenuSnapshot | null = null
  const commands: WindowCommands = {
    requestWindowFrame: () => addon.requestWindowFrame(id),
    setWindowCursor: cursor => addon.setWindowCursor(id, cursor),
    openWindowURL: href => addon.openWindowURL(id, href),
    writeWindowClipboard: text => addon.writeWindowClipboard(id, text),
    setWindowTextInput: snapshot => addon.setWindowTextInput(id, snapshot),
    setWindowMenu: menu => {
      if (opened) addon.setWindowMenu(id, menu)
      else menuBeforeOpening = menu
      if (menuBar?.install(menu) && scene) resize()
    },
    showFileDialog: (requestId, request) => addon.showFileDialog(id, requestId, request),
  }
  const legacy = "createView" in definition ? definition : undefined
  const tray = "tray" in definition && definition.tray !== undefined
  const material = "createView" in definition ? definition.options.backgroundMaterial : definition.backgroundMaterial
  const requestsSidebarMaterial = !tray && material === "sidebar" && !!addon.createSidebarMaterialWindow && supportsSidebarMaterial()
  const frameless = "createView" in definition ? definition.options.frameless === true : !tray && definition.frameless === true
  const controlsVisibleOption = signal<boolean | undefined>(legacy?.options.windowControlsVisible)
  const controlsVisibleOverride = signal<boolean | undefined>(undefined)
  const controlsVisible = (): boolean => controlsVisibleOverride.get() ?? controlsVisibleOption.get() ?? true
  // Some Linux desktops draw no title bars, which a window learns only when it opens. None has menu bars.
  const drawsFrame = process.platform === "linux" && !tray && !frameless
  /** The bar we draw above the content, which knows nothing about it. */
  const ownTitleBar = signal<WindowTitleBarMetrics>(emptyTitleBar)
  const menuBar = drawsFrame ? createMenuBar(
    () => ownTitleBar.get().height, (revision, command) => receive({ type: "menuselect", revision, command }),
  ) : undefined
  const desktop = createDesktop(
    commands,
    lifecycle,
    (command, window) => app.dispatchCommand(command, window),
    visible => { if (frameless && !disposed) controlsVisibleOverride.set(visible) },
  )
  const tree = new FineTree(noop, noop)
  let shortcutOptions = legacy?.options.shortcuts
  let shortcuts = bindCommandShortcuts(shortcutOptions)
  const storageScope = { storage, sceneId: "id" in definition ? definition.id : definition.options.sceneId }
  const caption = drawsFrame || (frameless && process.platform !== "darwin")
    ? signal<WindowCaptionState>({ maximized: false }) : undefined
  let declaration: WindowDeclaration | undefined
  let configured: UseWindowOptions | undefined
  const configurations = new Map<object, UseWindowOptions>()
  const themes = signal(legacy?.options.themes ?? systemThemes)
  const preference = signal(legacy?.options.themePreference)
  const localeSource = signal<ReadonlySignal<string> | undefined>(legacy?.options.locale)
  const defaultLocale = detectSystemLocale()
  const activeLocale: ReadonlySignal<string> = {
    get() {
      return localeSource.get()?.get() ?? defaultLocale
    },
  }
  const windowMenu = signal<MenuSource<WindowMenuContext> | undefined>(undefined)
  const trafficLights = signal<Readonly<{ x: number; y: number }> | undefined>(legacy?.options.trafficLightPosition)
  const titleBarHeight = signal(preferredTitleBarHeight())
  const controlsCenters = new Map<object, number>()
  const controlsCenterY = signal<number | undefined>(undefined)
  const controlsAlignment: WindowControlsAlignmentHost | undefined =
    frameless && addon.setWindowControlsPosition
      ? {
        setControlsCenterY(owner, centerY) {
          if (centerY !== undefined && Number.isFinite(centerY) && centerY >= 0) {
            const snapped = Math.round(centerY * 2) / 2
            if (controlsCenters.get(owner) === snapped) return
            controlsCenters.set(owner, snapped)
          } else if (!controlsCenters.delete(owner)) {
            return
          }
          const next = controlsCenters.values().next().value
          if (controlsCenterY.get() !== next) controlsCenterY.set(next)
        },
      }
      : undefined
  const systemMode = signal<ThemeMode>("light")
  const theme = {
    get() {
      const mode = preference.get()?.get() ?? "system"
      return themes.get()[mode === "system" ? systemMode.get() : mode]
    },
  }
  const windowContext = { window: desktop.window, setOptions }
  let metrics: WindowMetrics = { ...defaultSize, scale: 1, visible: false, dark: false, focused: false }
  let scene: MountedScene | undefined
  let sharedBackend: NativeSceneCore | undefined
  let input: NativeInput | undefined
  let presenter: NativePresenter | undefined
  let layeredOverlay = false
  let overlayRegions: readonly Bounds[] = []
  let textServices: ReturnType<typeof createNativeText>["text"] | undefined
  let lineTextures: ReturnType<typeof createNativeText>["lineTextures"] | undefined
  let imageTextures: ImageTextures | undefined
  let shrinkTimer: ReturnType<typeof setTimeout> | undefined
  let pending: ((now: number) => void) | undefined
  let accessibilityRequested = false
  let startupFrame = false
  let unsubscribeMenu: (() => void) | undefined
  let unsubscribeAppearance: (() => void) | undefined
  let unsubscribeControls: (() => void) | undefined
  let unsubscribeTitleBarHeight: (() => void) | undefined
  let unsubscribeControlsVisible: (() => void) | undefined
  let unsubscribeLocale: (() => void) | undefined
  let disposed = false

  function option<Key extends keyof UseWindowOptions>(key: Key): UseWindowOptions[Key] {
    return configured?.[key] ?? declaration?.[key]
  }

  function preferredTitleBarHeight(): number | undefined {
    const height = option("titleBarHeight") ?? legacy?.options.titleBarHeight
    return frameless && height !== undefined && Number.isFinite(height) && height > 0 ? height : undefined
  }

  function refreshOptions(): void {
    if (disposed) return
    themes.set(option("themes") ?? legacy?.options.themes ?? systemThemes)
    preference.set(option("themePreference") ?? legacy?.options.themePreference)
    localeSource.set(option("locale") ?? legacy?.options.locale)
    windowMenu.set(option("menu"))
    const nextShortcuts = option("shortcuts") ?? legacy?.options.shortcuts
    if (nextShortcuts !== shortcutOptions) {
      shortcutOptions = nextShortcuts
      shortcuts = bindCommandShortcuts(nextShortcuts)
    }
    const position = option("trafficLightPosition") ?? legacy?.options.trafficLightPosition
    const previous = trafficLights.get()
    if (position?.x !== previous?.x || position?.y !== previous?.y) trafficLights.set(position)
    const height = preferredTitleBarHeight()
    if (height !== titleBarHeight.get()) {
      desktop.setTitleBar(metrics.titleBar, height)
      titleBarHeight.set(height)
    }
    const nextControlsVisible = option("windowControlsVisible") ?? legacy?.options.windowControlsVisible
    if (nextControlsVisible !== controlsVisibleOption.get()) controlsVisibleOption.set(nextControlsVisible)
  }

  function setOptions(owner: object, options?: UseWindowOptions): void {
    if (options) configurations.set(owner, options)
    else if (!configurations.delete(owner)) return
    configured = configurations.values().next().value
    refreshOptions()
  }

  const announce: Announcer = (message, politeness = "polite") => {
    const trimmed = message.trim()
    if (!trimmed || disposed) return
    addon.announceWindowAccessibility?.(id, trimmed, politeness)
  }
  const videoHost = createNativeVideoHost(addon, () => presenter)

  // Outermost first. Each layer provides one context to everything below it, and the window's content is created
  // inside the innermost one, in this window's own tree.
  const layers: ((children: () => Child) => Child)[] = [
    children => createComponent(StorageContext.Provider, { value: storageScope, get children() { return children() } }),
    children => createComponent(ClipboardContext.Provider, { value: clipboard, get children() { return children() } }),
    children => createComponent(AnnouncerContext.Provider, { value: announce, get children() { return children() } }),
    children => createComponent(VideoContext.Provider, { value: videoHost, get children() { return children() } }),
    children => createComponent(AppContext.Provider, { value: appContext, get children() { return children() } }),
    children => createComponent(WindowContext.Provider, { value: windowContext, get children() { return children() } }),
    children => createComponent(SafeAreaContext.Provider, { value: desktop.window.safeArea, get children() { return children() } }),
    children => createComponent(WindowControlsAlignmentContext.Provider, { value: controlsAlignment, get children() { return children() } }),
    children => createComponent(LocaleContext.Provider, { value: activeLocale, get children() { return children() } }),
  ]

  function updateView(content: () => Child, replacing = false): void {
    const withChrome = caption
      ? () => drawsFrame
        ? [
          withTitleBar(ownTitleBar.get, () => option("title") ?? legacy?.options.title ?? appName, menuBar?.view, content),
          paintCaption(ownTitleBar.get, caption.get),
        ]
        : [content(), paintCaption(desktop.window.titleBar.get, caption.get, controlsVisible)]
      : content
    const layered = layers.reduceRight<() => Child>((inner, layer) => () => layer(inner), withChrome)
    const inherited = declaration?.context
    const view = inherited ? () => runWithContext(inherited, layered) : layered
    if (replacing) tree.reload(view, theme)
    else tree.mount(view, theme)
  }

  function update(props: WindowDeclaration, replacing = false): void {
    const previous = declaration
    declaration = props
    refreshOptions()
    if (!previous || previous.view !== props.view || previous.context !== props.context) updateView(props.view, replacing)
    if (replacing && scene) resize()
  }

  const visibleWindows = activeWindowsFor(addon)

  function cancelBackgroundShrink(): void {
    if (shrinkTimer !== undefined) {
      clearTimeout(shrinkTimer)
      shrinkTimer = undefined
    }
  }

  function updateBackgroundResidency(next: WindowMetrics): void {
    const active = next.visible && !next.minimized && !disposed
    if (active) {
      visibleWindows.add(id)
      cancelBackgroundShrink()
      return
    }
    const wasActive = visibleWindows.delete(id)
    if (!wasActive || disposed || shrinkTimer !== undefined) return
    shrinkTimer = setTimeout(() => {
      shrinkTimer = undefined
      if (disposed || (metrics.visible && !metrics.minimized)) return
      const level: 1 | 2 = visibleWindows.size === 0 ? 2 : 1
      lineTextures?.shrink(level)
      imageTextures?.prune()
      textServices?.shrinkCache(level)
    }, backgroundShrinkDelayMs)
    if (typeof shrinkTimer === "object" && "unref" in shrinkTimer) shrinkTimer.unref()
  }

  function dispose(): void {
    if (disposed) return
    disposed = true
    cancelBackgroundShrink()
    visibleWindows.delete(id)
    pending = undefined
    unsubscribeMenu?.()
    unsubscribeAppearance?.()
    unsubscribeControls?.()
    unsubscribeTitleBarHeight?.()
    unsubscribeControlsVisible?.()
    unsubscribeLocale?.()
    desktop.dispose()
    if (layeredOverlay) {
      layeredOverlay = false
      try { addon.setWindowOverlaySurface?.(id, null) } catch {}
    }
    const errors: unknown[] = []
    for (const cleanup of [
      () => videoHost.dispose(),
      () => scene ? scene.dispose() : tree.dispose(),
      () => { sharedBackend?.dispose(); sharedBackend = undefined },
      () => { if (!scene) lineTextures?.dispose() },
      () => { if (!scene) imageTextures?.dispose() },
      () => { if (!scene) presenter?.dispose() },
    ]) {
      try { cleanup() } catch (error) { errors.push(error) }
    }
    if (errors.length === 1) throw errors[0]
    if (errors.length > 1) throw new AggregateError(errors, "The native window could not finish cleanup.")
  }

  function resize(): void {
    const callback = option("onResize") ?? legacy?.options.onResize
    callback?.({ width: metrics.width, height: Math.max(0, metrics.height - ownTitleBar.get().height - (menuBar?.height() ?? 0)) })
  }

  function syncDesktopState(next: WindowMetrics): void {
    if (!next.focused) menuBar?.close()
    desktop.setState({
      focused: next.focused,
      visible: next.visible,
      minimized: Boolean(next.minimized),
      maximized: Boolean(next.maximized),
      fullscreen: Boolean(next.fullscreen),
    })
  }

  function updateTitleBar(): void {
    if (!drawsFrame) {
      desktop.setTitleBar(metrics.titleBar, titleBarHeight.get())
      return
    }
    const next = metrics.titleBar ?? emptyTitleBar
    if (!sameSafeArea(safeAreaFromTitleBar(ownTitleBar.get()), safeAreaFromTitleBar(next))) ownTitleBar.set(next)
  }

  function receiveMetrics(next: WindowMetrics, repaint: boolean): void {
    const previous = metrics
    const barChanged = drawsFrame && previous.titleBar?.height !== next.titleBar?.height
    const resized = barChanged || previous.width !== next.width || previous.height !== next.height
    const prevMinimized = Boolean(previous.minimized)
    const nextMinimized = Boolean(next.minimized)
    const prevMaximized = Boolean(previous.maximized)
    const nextMaximized = Boolean(next.maximized)
    const prevFullscreen = Boolean(previous.fullscreen)
    const nextFullscreen = Boolean(next.fullscreen)
    metrics = next
    updateTitleBar()
    syncDesktopState(metrics)
    systemMode.set(metrics.dark ? "dark" : "light")
    if (resized) resize()
    if (previous.focused !== metrics.focused) {
      input?.focusChanged(metrics.focused)
      ;(option("onFocus") ?? legacy?.options.onFocus)?.(metrics.focused)
    }
    if (previous.visible !== metrics.visible) {
      ;(option("onVisibilityChange") ?? legacy?.options.onVisibilityChange)?.(metrics.visible)
    }
    if (prevMinimized !== nextMinimized) {
      ;(option("onMinimize") ?? legacy?.options.onMinimize)?.(nextMinimized)
    }
    updateBackgroundResidency(metrics)
    if (prevMaximized !== nextMaximized) {
      ;(option("onMaximize") ?? legacy?.options.onMaximize)?.(nextMaximized)
    }
    if (prevFullscreen !== nextFullscreen) {
      ;(option("onFullscreenChange") ?? legacy?.options.onFullscreenChange)?.(nextFullscreen)
    }
    if (repaint || resized || previous.scale !== metrics.scale || previous.visible !== metrics.visible) {
      scene?.requestPresent()
    }
  }

  function receive(event: WindowEvent): void {
    if (disposed) return
    if (tray && !scene && event.type === "resize") {
      if (!event.visible) return
      mount(event, false)
      // It opened hidden, so this is a change, unlike the first metrics of other windows.
      ;(option("onVisibilityChange") ?? legacy?.options.onVisibilityChange)?.(true)
      if (event.focused) (option("onFocus") ?? legacy?.options.onFocus)?.(true)
      return
    }
    switch (event.type) {
      case "error":
        fail(new Error(event.message))
        break
      case "resize":
        receiveMetrics(event, event.repaint !== false)
        break
      case "frame": {
        if (event.metrics) receiveMetrics(event.metrics, false)
        const callback = pending
        pending = undefined
        if (event.startup) {
          // A real visibility change still requests a present after this attempt.
          startupFrame = true
          try { callback?.(event.now) } finally { startupFrame = false }
        } else callback?.(event.now)
        break
      }
      case "focus":
        if (metrics.focused !== event.focused) {
          metrics = { ...metrics, focused: event.focused }
          syncDesktopState(metrics)
          input?.focusChanged(metrics.focused)
          ;(option("onFocus") ?? legacy?.options.onFocus)?.(metrics.focused)
        }
        break
      case "caption":
        caption?.set(event)
        break
      case "menuselect":
      case "filedialog":
        void desktop.receive(event)?.catch(fail)
        break
      case "accessibility":
        scene?.performAccessibility(event)
        break
      case "accessibilityrequest":
        accessibilityRequested = true
        scene?.requestAccessibility()
        break
      default:
        if (!menuBar?.receive(event)) input?.handle(event)
    }
  }

  function onShortcut(scope: ShortcutContext): void {
    if (!metrics.visible) return
    const context = { ...scope, app, window: desktop.window }
    if (dispatchShortcuts(shortcuts, context, primaryModifier, fail)) return
    for (const source of appShortcuts?.() ?? []) {
      if (dispatchShortcuts(source, context, primaryModifier, fail)) return
    }
    const { event } = scope
    if (event.key === "F10" && !scope.inModal && !(event.shiftKey || event.ctrlKey || event.altKey || event.metaKey)) menuBar?.activate()
  }

  function mount(initialMetrics: WindowMetrics, nativeSidebarMaterial: boolean): void {
    metrics = initialMetrics
    if (!opened) {
      opened = true
      if (menuBeforeOpening) addon.setWindowMenu(id, menuBeforeOpening)
      menuBeforeOpening = null
    }
    updateTitleBar()
    syncDesktopState(metrics)
    if (tray && !metrics.visible) return
    systemMode.set(metrics.dark ? "dark" : "light")
    const setWindowDarkMode = addon.setWindowDarkMode?.bind(addon, id)
    if (setWindowDarkMode) {
      let dark: boolean | undefined
      unsubscribeAppearance = observe(() => {
        const next = theme.get().mode === "dark"
        if (next === dark) return
        dark = next
        setWindowDarkMode(next)
      })
    }
    const setControlsPosition = addon.setWindowControlsPosition?.bind(addon, id)
    if (frameless && setControlsPosition) {
      let placed = false
      unsubscribeControls = observe(() => {
        const position = trafficLights.get()
        const height = titleBarHeight.get()
        const centerY = height === undefined ? controlsCenterY.get() : height / 2
        if (!position && centerY === undefined && !placed) return
        placed = position !== undefined || centerY !== undefined
        if (position) setControlsPosition({ x: position.x, y: position.y })
        else if (centerY !== undefined) setControlsPosition({ centerY })
        else setControlsPosition(null)
      })
    }
    const setNativeTitleBarHeight = addon.setWindowTitleBarHeight?.bind(addon, id)
    if (frameless && setNativeTitleBarHeight) {
      let applied: number | undefined
      unsubscribeTitleBarHeight = observe(() => {
        const next = titleBarHeight.get()
        if (next === applied) return
        applied = next
        setNativeTitleBarHeight(next ?? null)
      })
    }
    const setControlsVisible = addon.setWindowControlsVisible?.bind(addon, id)
    if (frameless && setControlsVisible) {
      let applied: boolean | undefined
      unsubscribeControlsVisible = observe(() => {
        const next = controlsVisible()
        if (next === applied) return
        if (applied === undefined && next) {
          applied = true
          return
        }
        applied = next
        setControlsVisible(next)
      })
    }
    let hasMenu = false
    if (!tray) unsubscribeMenu = observe(() => {
      const own = windowMenu.get()
      if (own) {
        desktop.setMenu(menuItems(own), window => ({ app, window }))
        hasMenu = true
      } else if (legacy?.options.menuBar) {
        desktop.window.setMenuBar(legacy.options.menuBar)
        hasMenu = true
      } else {
        const inherited = fallbackMenu?.get()
        // Keep a menu that the content set itself.
        if (desktop.hasOwnMenuBar) return
        if (inherited) {
          desktop.setMenu(menuItems(inherited), window => ({ app, window }))
          hasMenu = true
        } else if (hasMenu) {
          desktop.clearMenu()
          hasMenu = false
        }
      }
    })
    resize()
    const sidebarMaterial = requestsSidebarMaterial && nativeSidebarMaterial
    const wantsOverlayOutpaint = "createView" in definition
      ? definition.options.overlayOutpaint === true
      : definition.overlayOutpaint === true
    const canOutpaint = wantsOverlayOutpaint && !!addon.setWindowOverlaySurface
    const selected = createPresenter(lifecycle, sidebarMaterial, canOutpaint)
    presenter = selected
    if (canOutpaint) {
      try {
        selected.setOverlaySurface(
          addon.getOverlayMetalSurface?.(id) ?? addon.getOverlayWindowHandle?.(id) ?? addon.getOverlayWaylandSurface!(id))
        selected.setLayered(true)
        layeredOverlay = selected.layered
      } catch {
        layeredOverlay = false
      }
    }
    if (sidebarMaterial) {
      if (selected.sidebarMaterial === false) addon.disableSidebarMaterial?.(id)
      else desktop.setBackgroundMaterial("sidebar")
    }
    const services = createNativeText(addon, presenter, () => activeLocale.get())
    textServices = services.text
    lineTextures = services.lineTextures
    updateBackgroundResidency(metrics)
    imageTextures = createNativeImages(presenter, addon, urlResources)
    let lastLocale: string | undefined
    unsubscribeLocale = observe(() => {
      const next = activeLocale.get()
      if (lastLocale !== undefined && next !== lastLocale) scene?.invalidateText()
      lastLocale = next
    })
    sharedBackend = tryCreateNativeSceneCore(addon)
    scene = createScene({
      ...services,
      viewTree: tree,
      sharedBackend,
      viewport: () => metrics.visible || startupFrame ? metrics : { width: 0, height: 0, scale: metrics.scale },
      overlayViewport: layeredOverlay && addon.getWindowOverlayBounds
        ? () => addon.getWindowOverlayBounds!(id)
        : undefined,
      fitOverlaySurface: layeredOverlay,
      onOverlaySurface: layeredOverlay && addon.setWindowOverlaySurface
        ? state => {
          overlayRegions = state.active ? state.hitRegions : []
          addon.setWindowOverlaySurface!(id, state)
        }
        : undefined,
      requestFrame(callback) {
        pending = callback
        commands.requestWindowFrame()
        return () => { if (pending === callback) pending = undefined }
      },
      presenter,
      imageTextures,
      connectInput: interaction => input = new NativeInput(
        commands, interaction, () => metrics, services.text, fail, tray ? () => desktop.window.hide() : undefined, onShortcut,
        () => overlayRegions,
      ),
      theme,
      clearColor: desktop.window.backgroundMaterial ? "#00000000" : undefined,
      onAccessibility: addon.setWindowAccessibility?.bind(addon, id),
      onAnnounce: announce,
      accessibility: {
        deferUntilRequested: metrics.accessibilityOnDemand && !eagerAccessibility && !accessibilityRequested,
        updateIntervalMs: accessibilityUpdateIntervalMs,
      },
      onWindowDragRegions: frameless ? (regions, { width, height }, scale) => {
        addon.setWindowDragRegions(id, width, height, scale, regions)
      } : undefined,
      onFrame: stats => (option("onFrame") ?? legacy?.options.onFrame)?.(stats),
      onError: fail,
    })
    if (legacy) updateView(() => legacy.createView(desktop.window))
  }

  try {
    if (!("createView" in definition)) update(definition)
  } catch (error) {
    try { dispose() } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], "The native window could not be prepared.")
    }
    throw error
  }
  return {
    window: desktop.window, frameless, requestsSidebarMaterial,
    get focusedNode() { return input?.focus.focusedNode() },
    get title() { return frameless ? appName : option("title") ?? legacy?.options.title ?? appName },
    get size() { return option("size") ?? legacy?.options ?? defaultSize },
    get visible() { return metrics.visible },
    get closeBehavior() { return option("closeBehavior") ?? legacy?.options.closeBehavior ?? "destroy" },
    get onBeforeClose() { return option("onBeforeClose") ?? legacy?.options.onBeforeClose },
    get onOpened() { return option("onOpened") ?? legacy?.options.onOpened },
    get onClosed() { return option("onClosed") ?? legacy?.options.onClosed },
    update, mount, receive, dispose,
  }
}
