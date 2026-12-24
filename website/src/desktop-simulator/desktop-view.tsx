/** @jsxImportSource @sunglint/ui */
import {
  Col, For, Layers, Layout, Match, Rect, Show, Switch,
  batch, createEffect, createGeometry, createMemo, createOverlayAnchor, createSignal,
  defineLayoutProtocol, onCleanup, signal, untracked,
  type Bounds, type Child, type LayoutMeasurable, type ReadonlySignal, type SafeAreaInsets, type Size,
} from "@sunglint/ui"
import { DesktopDock, type DockWindowState, type TrayButtonSummary } from "./dock"
import {
  ControlCenterPopover, DropdownMenuPopover, NotificationStack, TrayWindowPopover,
  measureDropdownMenuSize, type ActiveToast,
} from "./overlays"
import {
  DEFAULT_TITLE_BAR_HEIGHT, clampWindowBounds, computeWorkArea, initialWindowBounds, safeAreaForPlatform,
} from "./safe-area"
import { DesktopTopBar } from "./topbar"
import type {
  DesktopPlatform, DesktopSimulatorHandle, DesktopSimulatorTelemetry, SimulatedAppDescriptor, SimulatedAppHost,
  SimulatedAppTray, SimulatedMenu, SimulatedMenuItem, SimulatedNotification, SimulatedTrayAppDescriptor,
  SimulatedTrayAppHost, SimulatorThemeMode,
} from "./types"
import { DesktopWallpaper } from "./wallpaper"
import { FloatingWindowFrame, type ResizeEdge } from "./window-frame"

export interface DesktopSimulatorViewProps {
  readonly apps: readonly SimulatedAppDescriptor[]
  readonly trayApps?: readonly SimulatedTrayAppDescriptor[]
  readonly initialOpenApps?: readonly string[]
  readonly platform?: ReadonlySignal<DesktopPlatform>
  readonly themeMode?: ReadonlySignal<SimulatorThemeMode>
  readonly initialPlatform?: DesktopPlatform
  readonly initialTheme?: SimulatorThemeMode
  readonly stageSizeHint?: ReadonlySignal<Size>
  readonly telemetry?: ReadonlySignal<DesktopSimulatorTelemetry>
  readonly onPlatformChange?: (platform: DesktopPlatform) => void
  readonly onThemeChange?: (mode: SimulatorThemeMode) => void
  readonly onHandle?: (handle: DesktopSimulatorHandle) => void
}

interface WindowRecord {
  readonly app: SimulatedAppDescriptor
  readonly titleBarHeight: number
  readonly safeArea: ReturnType<typeof signal<SafeAreaInsets>>
  readonly bounds: ReturnType<typeof createSignal<Bounds>>
  readonly maximized: ReturnType<typeof createSignal<boolean>>
  readonly minimized: ReturnType<typeof createSignal<boolean>>
  readonly closed: ReturnType<typeof createSignal<boolean>>
  readonly hiddenByClose: ReturnType<typeof createSignal<boolean>>
  readonly running: ReturnType<typeof createSignal<boolean>>
  readonly controlsVisible: ReturnType<typeof createSignal<boolean>>
  readonly zIndex: ReturnType<typeof createSignal<number>>
  readonly title: ReturnType<typeof createSignal<string>>
  readonly menus: ReturnType<typeof createSignal<readonly SimulatedMenu[]>>
  readonly tray: ReturnType<typeof createSignal<SimulatedAppTray | null>>
  readonly host: SimulatedAppHost
  content?: Child
  restoreBounds?: Bounds
}

interface TrayAppRecord {
  readonly app: SimulatedTrayAppDescriptor
  readonly badge: ReturnType<typeof createSignal<string>>
  readonly host: SimulatedTrayAppHost
  unsubscribeBadge?: () => void
}

type ActivePopover =
  | {
      readonly kind: "menu"
      readonly key: string
      readonly anchorX: number
      readonly alignRight: boolean
      readonly above: boolean
      readonly headerTitle?: string
      readonly items: readonly SimulatedMenuItem[]
    }
  | {
      readonly kind: "control-center"
      readonly key: "control-center"
      readonly anchorX: number
      readonly above: boolean
    }
  | {
      readonly kind: "tray-app"
      readonly key: string
      readonly trayId: string
      readonly anchorX: number
      readonly above: boolean
    }

const positionedLayout = defineLayoutProtocol({
  measure(width, children: readonly LayoutMeasurable[]) {
    let maxH = 0
    const placed: { measured: ReturnType<LayoutMeasurable["measure"]>; box: Bounds }[] = []
    for (const child of children) {
      const box = child.layoutData as Bounds | undefined
      if (!box) continue
      const measured = child.measure(Math.max(1, box.width))
      const h = box.height > 0 ? box.height : measured.height
      if (box.y + h > maxH) maxH = box.y + h
      placed.push({ measured, box: { ...box, height: h } })
    }
    return {
      width,
      height: maxH,
      place(_, placeChild) {
        for (const { measured, box } of placed) {
          placeChild(measured, { x: box.x, y: box.y, height: box.height })
        }
      },
    }
  },
})

export function DesktopSimulatorView(props: DesktopSimulatorViewProps): Child {
  const internalPlatform = signal<DesktopPlatform>(props.platform?.get() ?? props.initialPlatform ?? "macos")
  const internalTheme = signal<SimulatorThemeMode>(props.themeMode?.get() ?? props.initialTheme ?? "dark")

  const platform: ReadonlySignal<DesktopPlatform> = {
    get: () => props.platform?.get() ?? internalPlatform.get(),
  }
  const themeMode: ReadonlySignal<SimulatorThemeMode> = {
    get: () => props.themeMode?.get() ?? internalTheme.get(),
  }

  const stageAnchor = createOverlayAnchor()
  const stageGeometry = createGeometry(stageAnchor, { mode: "layout" })
  const stageSize = createMemo<Size>(() => {
    const geom = stageGeometry()?.size
    if (geom && geom.width > 0 && geom.height > 0) return geom
    const hint = props.stageSizeHint?.get()
    if (hint && hint.width > 0 && hint.height > 0) return hint
    return { width: 1120, height: 660 }
  })

  const [windowList, setWindowList] = createSignal<readonly WindowRecord[]>([])
  const windowMap = new Map<string, WindowRecord>()
  const [focusedAppId, setFocusedAppId] = createSignal<string | undefined>(undefined)
  const [popover, setPopover] = createSignal<ActivePopover | undefined>(undefined)
  const [toasts, setToasts] = createSignal<readonly ActiveToast[]>([])
  const [clockTick, setClockTick] = createSignal(0)

  let nextZ = 20
  let nextToastId = 1
  const toastTimers = new Map<number, ReturnType<typeof setTimeout>>()

  // Standalone tray apps (e.g. System Monitor)
  const trayRecords: TrayAppRecord[] = (props.trayApps ?? []).map(app => {
    const badge = createSignal("")
    const host: SimulatedTrayAppHost = {
      platform,
      themeMode,
      setStatusText(text) { badge[1](text) },
      notify(n) { notify(n, app.name) },
      closePopover() { closePopover() },
    }
    const record: TrayAppRecord = { app, badge, host }
    record.unsubscribeBadge = app.subscribeBadge?.(text => badge[1](text))
    return record
  })
  const trayMap = new Map(trayRecords.map(r => [r.app.id, r]))

  function currentWorkArea(): Bounds {
    return computeWorkArea(stageSize(), platform.get())
  }

  function closePopover(): void {
    setPopover(undefined)
  }

  function notify(notification: SimulatedNotification, appName = "Sunglint"): void {
    const id = nextToastId++
    const matchedApp = props.apps.find(a => a.name === appName) ?? props.apps[0]
    const toast: ActiveToast = { id, appName, app: matchedApp, notification }
    setToasts(prev => [...prev.slice(-2), toast])
    const timer = setTimeout(() => {
      toastTimers.delete(id)
      setToasts(prev => prev.filter(item => item.id !== id))
    }, notification.durationMs ?? 4500)
    toastTimers.set(id, timer)
  }

  function dismissToast(toast: ActiveToast): void {
    const timer = toastTimers.get(toast.id)
    if (timer !== undefined) {
      clearTimeout(timer)
      toastTimers.delete(toast.id)
    }
    setToasts(prev => prev.filter(item => item.id !== toast.id))
    toast.notification.onClick?.()
  }

  function isWindowVisible(win: WindowRecord): boolean {
    return !win.closed[0]() && !win.hiddenByClose[0]() && !win.minimized[0]()
  }

  function topVisibleWindow(): WindowRecord | undefined {
    let best: WindowRecord | undefined
    for (const win of windowList()) {
      if (!isWindowVisible(win)) continue
      if (!best || win.zIndex[0]() > best.zIndex[0]()) best = win
    }
    return best
  }

  function focusWindow(win: WindowRecord): void {
    if (win.closed[0]() || win.hiddenByClose[0]()) return
    batch(() => {
      win.minimized[1](false)
      win.zIndex[1](++nextZ)
      setFocusedAppId(win.app.id)
    })
  }

  function minimizeWindow(win: WindowRecord): void {
    batch(() => {
      win.minimized[1](true)
      if (focusedAppId() === win.app.id) {
        setFocusedAppId(topVisibleWindow()?.app.id)
      }
    })
  }

  function toggleMaximizeWindow(win: WindowRecord): void {
    const work = currentWorkArea()
    batch(() => {
      if (win.maximized[0]()) {
        win.maximized[1](false)
        win.bounds[1](clampWindowBounds(win.restoreBounds ?? win.bounds[0](), work, win.app.minSize))
      } else {
        win.restoreBounds = { ...win.bounds[0]() }
        win.maximized[1](true)
        win.bounds[1]({ ...work })
      }
    })
  }

  function shouldQuitOnClose(win: WindowRecord): boolean {
    const policy = win.app.quitOnLastWindowClosed
    if (policy === undefined || policy === "platform") return platform.get() !== "macos"
    return policy
  }

  function quitApp(win: WindowRecord): void {
    batch(() => {
      win.running[1](false)
      win.closed[1](true)
      win.hiddenByClose[1](false)
      win.minimized[1](false)
      win.tray[1](null)
      windowMap.delete(win.app.id)
      setWindowList(prev => prev.filter(item => item !== win))
      const open = popover()
      if (open && open.key === `win-tray:${win.app.id}`) {
        setPopover(undefined)
      }
      if (focusedAppId() === win.app.id) {
        setFocusedAppId(topVisibleWindow()?.app.id)
      }
    })
  }

  function closeWindow(win: WindowRecord): void {
    const quits = shouldQuitOnClose(win)
    if (!quits && win.app.closeBehavior === "hide") {
      batch(() => {
        win.hiddenByClose[1](true)
        win.minimized[1](false)
        if (focusedAppId() === win.app.id) {
          setFocusedAppId(topVisibleWindow()?.app.id)
        }
      })
      return
    }
    batch(() => {
      win.closed[1](true)
      win.hiddenByClose[1](false)
      win.minimized[1](false)
      win.running[1](!quits)
      win.tray[1](null)
      win.content = undefined
      if (quits) {
        windowMap.delete(win.app.id)
        setWindowList(prev => prev.filter(item => item !== win))
      }
      const open = popover()
      if (open && open.key === `win-tray:${win.app.id}`) {
        setPopover(undefined)
      }
      if (focusedAppId() === win.app.id) {
        setFocusedAppId(topVisibleWindow()?.app.id)
      }
    })
  }

  function openOrFocusApp(appId: string): void {
    const app = props.apps.find(item => item.id === appId)
    if (!app) return
    closePopover()
    let win = windowMap.get(appId)
    if (win && win.hiddenByClose[0]()) {
      batch(() => {
        win!.hiddenByClose[1](false)
        win!.minimized[1](false)
        win!.running[1](true)
      })
      focusWindow(win)
      return
    }
    if (win && win.closed[0]()) {
      windowMap.delete(appId)
      setWindowList(prev => prev.filter(item => item !== win))
      win = undefined
    }
    if (!win) {
      const openCount = windowList().filter(w => !w.closed[0]() && !w.hiddenByClose[0]()).length
      const titleBarHeight = app.titleBarHeight ?? DEFAULT_TITLE_BAR_HEIGHT
      const safeArea = signal(safeAreaForPlatform(platform.get(), titleBarHeight))
      const bounds = createSignal(initialWindowBounds(app.defaultSize, currentWorkArea(), openCount, app.minSize))
      const maximized = createSignal(false)
      const minimized = createSignal(false)
      const closed = createSignal(false)
      const hiddenByClose = createSignal(false)
      const running = createSignal(true)
      const controlsVisible = createSignal(true)
      const zIndex = createSignal(++nextZ)
      const title = createSignal(app.name)
      const menus = createSignal<readonly SimulatedMenu[]>([])
      const tray = createSignal<SimulatedAppTray | null>(null)
      const visible: ReadonlySignal<boolean> = {
        get: () => !closed[0]() && !hiddenByClose[0]() && !minimized[0](),
      }
      const focused: ReadonlySignal<boolean> = {
        get: () => visible.get() && focusedAppId() === app.id,
      }
      const created: WindowRecord = {
        app,
        titleBarHeight,
        safeArea,
        bounds,
        maximized,
        minimized,
        closed,
        hiddenByClose,
        running,
        controlsVisible,
        zIndex,
        title,
        menus,
        tray,
        host: {
          platform,
          safeArea,
          themeMode,
          focused,
          visible,
          minimized: { get: minimized[0] },
          maximized: { get: maximized[0] },
          setMenus(nextMenus) { menus[1](nextMenus) },
          setTray(nextTray) { if (running[0]()) tray[1](nextTray) },
          setTitle(nextTitle) { title[1](nextTitle) },
          setWindowControlsVisible(visible) { controlsVisible[1](visible) },
          notify(n) { notify(n, app.name) },
          focusWindow() { focusWindow(created) },
          minimizeWindow() { minimizeWindow(created) },
          toggleMaximizeWindow() { toggleMaximizeWindow(created) },
          closeWindow() { closeWindow(created) },
          quitApp() { quitApp(created) },
        },
      }
      win = created
      windowMap.set(appId, win)
      setWindowList(prev => [...prev, win!])
    }
    focusWindow(win)
  }

  function toggleTrayApp(trayId: string, anchorX?: number): void {
    const record = trayMap.get(trayId)
    if (!record) return
    const key = `tray-app:${trayId}`
    if (popover()?.key === key) {
      closePopover()
      return
    }
    setPopover({
      kind: "tray-app",
      key,
      trayId,
      anchorX: anchorX ?? stageSize().width - 12,
      above: platform.get() === "windows",
    })
  }

  function setPlatform(next: DesktopPlatform): void {
    if (platform.get() === next) return
    closePopover()
    internalPlatform.set(next)
    const work = computeWorkArea(stageSize(), next)
    batch(() => {
      for (const win of windowList()) {
        if ((win.closed[0]() || win.hiddenByClose[0]()) && shouldQuitOnClose(win)) {
          quitApp(win)
          continue
        }
        win.safeArea.set(safeAreaForPlatform(next, win.titleBarHeight))
        win.bounds[1](win.maximized[0]()
          ? { ...work }
          : clampWindowBounds(win.bounds[0](), work, win.app.minSize))
      }
    })
    props.onPlatformChange?.(next)
  }

  function setTheme(mode: SimulatorThemeMode): void {
    if (themeMode.get() === mode) return
    internalTheme.set(mode)
    props.onThemeChange?.(mode)
  }

  // Keep SafeArea & window bounds synced whenever external platform signal or stage size changes
  createEffect(() => {
    const os = platform.get()
    const size = stageSize()
    const work = computeWorkArea(size, os)
    const wins = untracked(windowList)
    for (const win of wins) {
      win.safeArea.set(safeAreaForPlatform(os, win.titleBarHeight))
      if (!untracked(win.closed[0])) {
        const cur = untracked(win.bounds[0])
        const next = untracked(win.maximized[0])
          ? { ...work }
          : clampWindowBounds(cur, work, win.app.minSize)
        if (next.x !== cur.x || next.y !== cur.y || next.width !== cur.width || next.height !== cur.height) {
          win.bounds[1](next)
        }
      }
    }
  })

  // Periodic clock updater
  const clockTimer = setInterval(() => setClockTick(v => v + 1), 30_000)

  onCleanup(() => {
    clearInterval(clockTimer)
    for (const timer of toastTimers.values()) clearTimeout(timer)
    toastTimers.clear()
    for (const tray of trayRecords) {
      tray.unsubscribeBadge?.()
    }
  })

  // Open initial apps synchronously so frame 1 already shows the default window
  const initialIds = props.initialOpenApps ?? (props.apps[0] ? [props.apps[0].id] : [])
  for (const id of initialIds) openOrFocusApp(id)

  props.onHandle?.({
    getPlatform: () => platform.get(),
    setPlatform,
    setTheme,
    isFullscreen: () => false,
    async setFullscreen() {},
    async toggleFullscreen() {},
    openApp: openOrFocusApp,
    openTrayApp: id => toggleTrayApp(id),
    notify,
    dispose() {
      // Root unmount handles all reactive cleanups via onCleanup.
    },
  })

  // Derived view models
  const focusedWin = createMemo(() => {
    const id = focusedAppId()
    const match = id ? windowMap.get(id) : undefined
    if (match && isWindowVisible(match)) return match
    return topVisibleWindow()
  })

  const visibleWindowsOrdered = createMemo(() =>
    windowList()
      .filter(win => isWindowVisible(win))
      .sort((a, b) => a.zIndex[0]() - b.zIndex[0]()),
  )

  const dockItems = createMemo<readonly DockWindowState[]>(() =>
    props.apps.map(app => {
      const win = windowMap.get(app.id)
      const running = Boolean(win && win.running[0]())
      const minimized = Boolean(win && win.minimized[0]())
      const active = Boolean(win && isWindowVisible(win) && focusedAppId() === app.id)
      return { app, running, active, minimized }
    }),
  )

  const trayButtons = createMemo<readonly TrayButtonSummary[]>(() => {
    const openKey = popover()?.key
    const list: TrayButtonSummary[] = []
    for (const record of trayRecords) {
      const key = `tray-app:${record.app.id}`
      list.push({
        key,
        id: record.app.id,
        label: record.app.name,
        badge: record.badge[0](),
        open: openKey === key,
        drawIcon: record.app.drawIcon,
        iconSvg: record.app.iconSvg,
        onPress: anchorX => toggleTrayApp(record.app.id, anchorX),
      })
    }
    for (const win of windowList()) {
      const tray = win.tray[0]()
      if (!win.running[0]() || !tray) continue
      const key = `win-tray:${win.app.id}`
      list.push({
        key,
        id: win.app.id,
        label: tray.tooltip ?? win.app.name,
        badge: tray.badge ?? "",
        open: openKey === key,
        drawIcon: tray.drawIcon,
        iconSvg: tray.iconSvg ?? win.app.iconSvg,
        onPress: anchorX => {
          if (popover()?.key === key) {
            closePopover()
            return
          }
          setPopover({
            kind: "menu",
            key,
            anchorX,
            alignRight: true,
            above: platform.get() === "windows",
            headerTitle: win.app.name,
            items: tray.items,
          })
        },
      })
    }
    return list
  })

  // Drag & resize sessions (canvas coordinates)
  let dragState: { win: WindowRecord; startX: number; startY: number; origin: Bounds; wasMax: boolean } | undefined
  let resizeState: { win: WindowRecord; edge: ResizeEdge; startX: number; startY: number; origin: Bounds } | undefined

  function openMenu(
    key: string,
    anchorX: number,
    items: readonly SimulatedMenuItem[],
    opts: { headerTitle?: string; alignRight?: boolean; above?: boolean; hoverOnly?: boolean } = {},
  ): void {
    if (!opts.hoverOnly && popover()?.key === key) {
      closePopover()
      return
    }
    setPopover({
      kind: "menu",
      key,
      anchorX,
      alignRight: opts.alignRight ?? false,
      above: opts.above ?? false,
      headerTitle: opts.headerTitle,
      items,
    })
  }

  function appleMenuItems(): SimulatedMenuItem[] {
    return [
      {
        label: "About This Mac",
        onSelect: () => notify({
          title: "macOS Sequoia · Sunglint",
          subtitle: "Single-Canvas WebGPU Compositor",
          body: "Wallpaper, Menu Bar, Dock, Windows, SafeArea, and Tray all rendered natively by Sunglint.",
        }),
      },
      { type: "separator" },
      {
        label: themeMode.get() === "dark" ? "Switch to Light Appearance" : "Switch to Dark Appearance",
        onSelect: () => setTheme(themeMode.get() === "dark" ? "light" : "dark"),
      },
      { type: "separator" },
      { label: "Switch to Windows 11", onSelect: () => setPlatform("windows") },
      { label: "Switch to Linux (GNOME)", onSelect: () => setPlatform("linux") },
    ]
  }

  function activeAppMenuItems(): SimulatedMenuItem[] {
    const active = focusedWin()
    if (!active) {
      return [
        {
          label: "About Finder",
          onSelect: () => notify({ title: "Finder", body: "Click any app in the Dock to launch a Sunglint window." }),
        },
      ]
    }
    return [
      {
        label: `About ${active.app.name}`,
        onSelect: () => notify({
          title: active.app.name,
          subtitle: "Sunglint Desktop App",
          body: "Running inside Sunglint's WebGPU compositor with native SafeArea and OS menu integration.",
        }, active.app.name),
      },
      { type: "separator" },
      { label: `Minimize ${active.app.name}`, shortcut: "⌘M", onSelect: () => minimizeWindow(active) },
      { label: active.maximized[0]() ? "Restore Window" : "Zoom Window", onSelect: () => toggleMaximizeWindow(active) },
      { type: "separator" },
      { label: `Quit ${active.app.name}`, shortcut: "⌘Q", onSelect: () => quitApp(active) },
    ]
  }

  function popoverPlacement(current: ActivePopover): Bounds {
    const size = stageSize()
    if (current.kind === "tray-app") {
      const rec = trayMap.get(current.trayId)
      const w = Math.min(rec?.app.popoverSize.width ?? 344, Math.max(240, size.width - 16))
      const h = Math.min(rec?.app.popoverSize.height ?? 484, Math.max(220, size.height - 92))
      const x = Math.max(8, Math.min(size.width - w - 8, current.anchorX - w))
      const y = current.above ? Math.max(8, size.height - 54 - h) : 34
      return { x, y, width: w, height: h }
    }
    if (current.kind === "control-center") {
      const w = 276
      const h = 114
      const x = Math.max(8, Math.min(size.width - w - 8, current.anchorX - w))
      const y = current.above ? Math.max(8, size.height - 54 - h) : 34
      return { x, y, width: w, height: h }
    }
    // Dropdown menu
    const { width: w, height: estH } = measureDropdownMenuSize(current.items, current.headerTitle)
    const x = current.alignRight
      ? Math.max(8, Math.min(size.width - w - 8, current.anchorX - w))
      : Math.max(6, Math.min(size.width - w - 8, current.anchorX))
    const y = current.above ? Math.max(8, size.height - 54 - estH) : 31
    return { x, y, width: w, height: estH }
  }

  return (
    <Layers
      grow={1}
      width="100%"
      alignment="topStart"
      anchorRef={stageAnchor}
      clip
    >
      {/* Layer 1: GPU-Rendered OS Wallpaper */}
      <DesktopWallpaper platform={() => platform.get()} themeMode={() => themeMode.get()} fill="layer" />

      {/* Layer 2: Z-Ordered Floating Compositor Windows */}
      <Layout width="100%" height="100%" layout={positionedLayout} pointerEvents="box-none">
        <For each={visibleWindowsOrdered()}>
          {win => (
            <FloatingWindowFrame
              id={win.app.id}
              title={win.title[0]()}
              platform={() => platform.get()}
              themeMode={() => themeMode.get()}
              focused={() => focusedAppId() === win.app.id}
              maximized={() => win.maximized[0]()}
              controlsVisible={() => win.controlsVisible[0]()}
              titleBarHeight={win.titleBarHeight}
              safeArea={win.safeArea}
              bounds={() => win.bounds[0]()}
              content={win.content ?? (win.content = untracked(() => win.app.render(win.host)))}
              onFocus={() => {
                closePopover()
                focusWindow(win)
              }}
              onClose={() => closeWindow(win)}
              onMinimize={() => minimizeWindow(win)}
              onToggleMaximize={() => toggleMaximizeWindow(win)}
              onDragStart={(x, y) => {
                dragState = {
                  win,
                  startX: x,
                  startY: y,
                  origin: { ...win.bounds[0]() },
                  wasMax: win.maximized[0](),
                }
              }}
              onDragMove={(x, y) => {
                if (!dragState || dragState.win !== win) return
                const dx = x - dragState.startX
                const dy = y - dragState.startY
                const work = currentWorkArea()
                if (dragState.wasMax && (Math.abs(dx) > 6 || Math.abs(dy) > 6)) {
                  const restored = win.restoreBounds ?? initialWindowBounds(win.app.defaultSize, work, 0, win.app.minSize)
                  win.maximized[1](false)
                  dragState.wasMax = false
                  dragState.origin = {
                    x: Math.round(x - restored.width / 2),
                    y: Math.max(work.y, Math.round(y - 18)),
                    width: restored.width,
                    height: restored.height,
                  }
                  dragState.startX = x
                  dragState.startY = y
                  win.bounds[1](clampWindowBounds(dragState.origin, work, win.app.minSize))
                  return
                }
                if (!dragState.wasMax) {
                  win.bounds[1](clampWindowBounds(
                    {
                      ...dragState.origin,
                      x: dragState.origin.x + dx,
                      y: dragState.origin.y + dy,
                    },
                    work,
                    win.app.minSize,
                  ))
                }
              }}
              onDragEnd={() => { dragState = undefined }}
              onResizeStart={(edge, x, y) => {
                resizeState = { win, edge, startX: x, startY: y, origin: { ...win.bounds[0]() } }
              }}
              onResizeMove={(edge, x, y) => {
                if (!resizeState || resizeState.win !== win) return
                const work = currentWorkArea()
                const minW = win.app.minSize?.width ?? 560
                const minH = win.app.minSize?.height ?? 380
                const dx = x - resizeState.startX
                const dy = y - resizeState.startY
                let { x: nx, y: ny, width: nw, height: nh } = resizeState.origin
                if (edge.includes("e")) nw = Math.max(minW, resizeState.origin.width + dx)
                if (edge.includes("s")) nh = Math.max(minH, resizeState.origin.height + dy)
                if (edge.includes("w")) {
                  const nextW = Math.max(minW, resizeState.origin.width - dx)
                  nx = resizeState.origin.x + (resizeState.origin.width - nextW)
                  nw = nextW
                }
                if (edge.includes("n")) {
                  const nextH = Math.max(minH, resizeState.origin.height - dy)
                  const nextY = Math.max(work.y, resizeState.origin.y + (resizeState.origin.height - nextH))
                  nh = resizeState.origin.y + resizeState.origin.height - nextY
                  ny = nextY
                }
                win.bounds[1](clampWindowBounds({ x: nx, y: ny, width: nw, height: nh }, work, win.app.minSize))
              }}
              onResizeEnd={() => { resizeState = undefined }}
            />
          )}
        </For>
      </Layout>

      {/* Layer 4: Scene-Graph Click-Outside Dismiss Backdrop (sits BEHIND Dock, TopBar & Popovers/Tray Windows!) */}
      <Show when={popover() !== undefined}>
        <Rect
          width="100%"
          height="100%"
          accessibility={false}
          interact={t => t.on("pointerdown", () => closePopover())}
        />
      </Show>

      {/* Layer 5: Bottom Dock (macOS Gaussian Spring / GNOME Dash) or Windows 11 Taskbar */}
      <Col width="100%" height="100%" justify="end" align="stretch" pointerEvents="box-none">
        <DesktopDock
          platform={() => platform.get()}
          themeMode={() => themeMode.get()}
          stageWidth={() => stageSize().width}
          items={dockItems}
          trayButtons={trayButtons}
          controlCenterOpen={() => popover()?.key === "control-center"}
          clockTick={clockTick}
          onAppPress={appId => {
            closePopover()
            const win = windowMap.get(appId)
            if (win && isWindowVisible(win) && focusedAppId() === appId) {
              minimizeWindow(win)
            } else {
              openOrFocusApp(appId)
            }
          }}
          onTrashPress={() => {
            closePopover()
            notify({ title: "Trash", body: "Trash is empty." })
          }}
          onWindowsStartPress={anchorX => {
            const active = focusedWin()
            const flat: SimulatedMenuItem[] = []
            ;(active?.menus[0]() ?? []).forEach((m, idx) => {
              if (idx > 0) flat.push({ type: "separator" })
              flat.push(...m.items)
            })
            openMenu("win-start", anchorX, flat, {
              headerTitle: `${active?.app.name ?? "Sunglint"} — Commands`,
              above: true,
            })
          }}
          onControlCenterPress={anchorX => {
            if (popover()?.key === "control-center") {
              closePopover()
              return
            }
            setPopover({ kind: "control-center", key: "control-center", anchorX, above: true })
          }}
        />
      </Col>

      {/* Layer 6: Top Menu Bar (macOS Vibrancy Menu Bar / GNOME Panel) */}
      <DesktopTopBar
        platform={() => platform.get()}
        themeMode={() => themeMode.get()}
        activeAppName={() => focusedWin()?.app.name ?? "Finder"}
        menus={() => focusedWin()?.menus[0]() ?? []}
        trayButtons={trayButtons}
        openPopoverKey={() => popover()?.key}
        clockTick={clockTick}
        onAppleMenuPress={(anchorX, hoverOnly) => openMenu("sys", anchorX, appleMenuItems(), { hoverOnly })}
        onAppMenuPress={(anchorX, hoverOnly) => openMenu("app-menu", anchorX, activeAppMenuItems(), { hoverOnly })}
        onMenuPress={(menu, anchorX, hoverOnly) => openMenu(`menu:${menu.label}`, anchorX, menu.items, { hoverOnly })}
        onLinuxActivitiesPress={() => {
          const active = focusedWin()
          if (active) toggleMaximizeWindow(active)
        }}
        onLinuxAppMenuPress={anchorX => {
          const active = focusedWin()
          if (!active) return
          const flat: SimulatedMenuItem[] = []
          active.menus[0]().forEach((m, idx) => {
            if (idx > 0) flat.push({ type: "separator" })
            flat.push(...m.items)
          })
          openMenu("linux-app", anchorX, flat, { headerTitle: `${active.app.name} Menu` })
        }}
        onControlCenterPress={anchorX => {
          if (popover()?.key === "control-center") {
            closePopover()
            return
          }
          setPopover({ kind: "control-center", key: "control-center", anchorX, above: false })
        }}
      />

      {/* Layer 7: Active Dropdown Menu, Control Center, or Canvas Tray Popover Window */}
      <Show when={popover()}>
        <Layout width="100%" height="100%" layout={positionedLayout} pointerEvents="box-none">
          <Col
            layoutData={popover() ? popoverPlacement(popover()!) : { x: 0, y: 0, width: 1, height: 1 }}
            width={popover() ? popoverPlacement(popover()!).width : 1}
            pointerEvents="auto"
          >
            <Switch>
              <Match when={popover()?.kind === "menu"}>
                <DropdownMenuPopover
                  platform={() => platform.get()}
                  themeMode={() => themeMode.get()}
                  headerTitle={popover()?.kind === "menu" ? (popover() as Extract<ActivePopover, { kind: "menu" }>).headerTitle : undefined}
                  items={popover()?.kind === "menu" ? (popover() as Extract<ActivePopover, { kind: "menu" }>).items : []}
                  onSelectItem={item => {
                    closePopover()
                    item.onSelect?.()
                  }}
                />
              </Match>
              <Match when={popover()?.kind === "control-center"}>
                <ControlCenterPopover
                  platform={() => platform.get()}
                  themeMode={() => themeMode.get()}
                  onToggleTheme={() => {
                    setTheme(themeMode.get() === "dark" ? "light" : "dark")
                    closePopover()
                  }}
                  onSendTestNotification={() => {
                    const active = focusedWin()
                    closePopover()
                    notify({
                      title: active?.app.name ?? "Sunglint",
                      subtitle: platform.get() === "macos" ? "macOS Notification" : "System Notification",
                      body: "Live notification rendered natively by Sunglint's WebGPU compositor.",
                      onClick: () => { if (active) openOrFocusApp(active.app.id) },
                    }, active?.app.name)
                  }}
                  onClose={closePopover}
                />
              </Match>
              <Match when={popover()?.kind === "tray-app"}>
                <For each={trayRecords.filter(r => popover()?.kind === "tray-app" && (popover() as Extract<ActivePopover, { kind: "tray-app" }>).trayId === r.app.id)}>
                  {rec => (
                    <TrayWindowPopover
                      platform={() => platform.get()}
                      themeMode={() => themeMode.get()}
                      width={popover() ? popoverPlacement(popover()!).width : 344}
                      height={popover() ? popoverPlacement(popover()!).height : 484}
                      content={untracked(() => rec.app.render(rec.host))}
                    />
                  )}
                </For>
              </Match>
            </Switch>
          </Col>
        </Layout>
      </Show>

      {/* Layer 8: OS Notification Banners */}
      <Show when={toasts().length > 0}>
        <Col
          width="100%"
          height="100%"
          justify={platform.get() === "windows" ? "end" : "start"}
          align={platform.get() === "linux" ? "center" : "end"}
          padding={
            platform.get() === "windows"
              ? { bottom: 58, right: 12 }
              : platform.get() === "linux"
                ? { top: 38 }
                : { top: 38, right: 12 }
          }
          pointerEvents="box-none"
        >
          <NotificationStack
            platform={() => platform.get()}
            themeMode={() => themeMode.get()}
            toasts={toasts}
            onPressToast={dismissToast}
          />
        </Col>
      </Show>
    </Layers>
  )
}
