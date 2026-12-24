/** @jsxImportSource @sunglint/ui */
import {
  Col, For, Layout, Match, Rect, Show, Switch, batch, defineLayoutProtocol, signal, untracked,
  type Bounds, type Child, type LayoutMeasurable, type ReadonlySignal, type SafeAreaInsets, type Size, type Theme,
} from "@sunglint/ui"
import { SafeAreaContext } from "@sunglint/ui/host"
import { darkTheme, lightTheme } from "@sunglint/tailwind"
import { mount, type MountOptions } from "@sunglint/web"
import { DesktopDock, type DockWindowState, type TrayButtonSummary } from "./dock"
import {
  ControlCenterPopover, DropdownMenuPopover, NotificationStack, TrayWindowPopover,
  measureDropdownMenuSize, type ActiveToast,
} from "./overlays"
import {
  DEFAULT_TITLE_BAR_HEIGHT, clampWindowBounds, computeWorkArea, initialWindowBounds,
  isPointInDragRegions, safeAreaForPlatform,
} from "./safe-area"
import { ensureShellStyles } from "./shell-styles"
import { DesktopTopBar } from "./topbar"
import type {
  DesktopPlatform, DesktopSimulatorHandle, DesktopSimulatorOptions, SimulatedAppDescriptor,
  SimulatedAppHost, SimulatedAppTray, SimulatedMenu, SimulatedMenuItem, SimulatedNotification,
  SimulatedTrayAppDescriptor, SimulatedTrayAppHost, SimulatorThemeMode,
} from "./types"
import { DesktopWallpaper } from "./wallpaper"

const MAC_CLOSE_SVG = `<svg width="6.5" height="6.5" viewBox="0 0 8 8" stroke="rgba(77,0,0,0.72)" stroke-width="1.35" stroke-linecap="round"><path d="M1.6 1.6l4.8 4.8M6.4 1.6l-4.8 4.8"/></svg>`
const MAC_MIN_SVG = `<svg width="7" height="7" viewBox="0 0 8 8" stroke="rgba(120,72,0,0.78)" stroke-width="1.4" stroke-linecap="round"><path d="M1.4 4h5.2"/></svg>`
const MAC_ZOOM_SVG = `<svg width="7" height="7" viewBox="0 0 8 8" fill="rgba(0,78,0,0.74)"><path d="M1.5 1.5h3.2L1.5 4.7V1.5Zm5 5H3.3l3.2-3.2v3.2Z"/></svg>`

interface WindowLayer {
  readonly app: SimulatedAppDescriptor
  readonly el: HTMLDivElement
  readonly canvas: HTMLCanvasElement
  readonly controlsEl: HTMLDivElement
  readonly titleBarHeight: number
  readonly safeArea: ReturnType<typeof signal<SafeAreaInsets>>
  readonly focusedSignal: ReturnType<typeof signal<boolean>>
  readonly visibleSignal: ReturnType<typeof signal<boolean>>
  readonly minimizedSignal: ReturnType<typeof signal<boolean>>
  readonly maximizedSignal: ReturnType<typeof signal<boolean>>
  bounds: Bounds
  restoreBounds?: Bounds
  maximized: boolean
  minimized: boolean
  closed: boolean
  hiddenByClose: boolean
  running: boolean
  controlsVisible: boolean
  controlsHovered: boolean
  zIndex: number
  title: string
  menus: readonly SimulatedMenu[]
  tray: SimulatedAppTray | null
  dragRegions: readonly Bounds[]
  telemetry: { backend: string; fps: number; updatedAt: number }
  mountedHandle?: { dispose(): void }
  mounting?: Promise<void>
}

interface TrayState {
  readonly app: SimulatedTrayAppDescriptor
  badge: string
  unsubscribeBadge?: () => void
}

type FullscreenDocument = Document & {
  webkitFullscreenElement?: Element | null
  webkitExitFullscreen?: () => Promise<void> | void
}

type FullscreenElement = HTMLDivElement & {
  webkitRequestFullscreen?: () => Promise<void> | void
}

export type PopoverState =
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

const TOAST_CLIP_PAD = { top: 10, right: 16, bottom: 24, left: 16 } as const

export function computeOverlayLayerState(options: {
  readonly hasPopover: boolean
  readonly hasToasts: boolean
  readonly platform: DesktopPlatform
  readonly stageSize: Readonly<Size>
  readonly toastBounds?: Readonly<Bounds>
}): {
  readonly hidden: boolean
  readonly pointerEvents: "auto" | "none"
  readonly clipPath: string
} {
  const { hasPopover, hasToasts, platform, stageSize, toastBounds } = options
  if (!hasPopover && !hasToasts) {
    return { hidden: true, pointerEvents: "none", clipPath: "" }
  }
  if (hasPopover) {
    // Exclude the OS chrome bar (Top Menu Bar on macOS/Linux, Taskbar on Windows) so menu scrubbing
    // and direct chrome-button clicks pass through to chromeWrap while desktop clicks hit the backdrop.
    const clipPath = platform === "windows"
      ? "inset(0px 0px 46px 0px)"
      : `inset(${platform === "linux" ? 30 : 28}px 0px 0px 0px)`
    return { hidden: false, pointerEvents: "auto", clipPath }
  }
  if (!toastBounds) {
    return { hidden: false, pointerEvents: "none", clipPath: "" }
  }
  const top = Math.max(0, Math.floor(toastBounds.y - TOAST_CLIP_PAD.top))
  const right = Math.max(0, Math.floor(stageSize.width - (toastBounds.x + toastBounds.width + TOAST_CLIP_PAD.right)))
  const bottom = Math.max(0, Math.floor(stageSize.height - (toastBounds.y + toastBounds.height + TOAST_CLIP_PAD.bottom)))
  const left = Math.max(0, Math.floor(toastBounds.x - TOAST_CLIP_PAD.left))
  return {
    hidden: false,
    pointerEvents: "auto",
    clipPath: `inset(${top}px ${right}px ${bottom}px ${left}px)`,
  }
}

type OverlaySlot =
  | { readonly kind: "backdrop" }
  | { readonly kind: "popover"; readonly state: PopoverState }
  | { readonly kind: "toasts"; readonly platform: DesktopPlatform }

export interface SimulatorOverlaySceneProps {
  readonly stageSize: () => Size
  readonly platform: () => DesktopPlatform
  readonly themeMode: () => SimulatorThemeMode
  readonly fullscreen: () => boolean
  readonly popover: () => PopoverState | undefined
  readonly toasts: () => readonly ActiveToast[]
  readonly trayApps: readonly SimulatedTrayAppDescriptor[]
  readonly renderTrayContent: (tray: SimulatedTrayAppDescriptor) => Child
  readonly onDismissPopover: () => void
  readonly onSelectPlatform: (next: DesktopPlatform) => void
  readonly onToggleTheme: () => void
  readonly onToggleFullscreen: () => void
  readonly onSendTestNotification: () => void
  readonly onPressToast: (toast: ActiveToast) => void
  readonly onToastBoundsChange?: (bounds: Bounds | undefined) => void
}

export function SimulatorOverlayScene(props: SimulatorOverlaySceneProps): Child {
  const trayById = new Map(props.trayApps.map(app => [app.id, app]))

  const overlayLayout = defineLayoutProtocol<Bounds | undefined>({
    measure(width, children: readonly LayoutMeasurable[], viewport) {
      const stageW = width
      const stageH = viewport?.height ?? props.stageSize().height
      const os = props.platform()
      const placed: { measured: ReturnType<LayoutMeasurable["measure"]>; x: number; y: number; h?: number }[] = []
      let toastBounds: Bounds | undefined

      for (const child of children) {
        const slot = child.layoutData as OverlaySlot | undefined
        if (!slot) continue
        if (slot.kind === "backdrop") {
          const measured = child.measure(stageW)
          placed.push({ measured, x: 0, y: 0, h: stageH })
          continue
        }
        if (slot.kind === "toasts") {
          const toastOs = slot.platform
          const targetW = Math.min(324, Math.max(200, stageW - 24), Math.max(200, child.idealWidth || 324))
          const measured = child.measure(targetW)
          const w = measured.width
          const h = measured.height
          const x = toastOs === "linux" ? Math.round((stageW - w) / 2) : Math.max(8, stageW - w - 12)
          const y = toastOs === "windows" ? Math.max(8, stageH - 56 - h) : 38
          toastBounds = { x, y, width: w, height: h }
          placed.push({ measured, x, y, h })
          continue
        }
        const state = slot.state
        if (state.kind === "tray-app") {
          const tray = trayById.get(state.trayId)
          const maxW = Math.min(tray?.popoverSize.width ?? 344, Math.max(240, stageW - 16))
          const maxH = Math.min(tray?.popoverSize.height ?? 484, Math.max(220, stageH - 92))
          const measured = child.measure(maxW)
          const w = Math.min(maxW, Math.max(240, measured.width))
          const h = Math.min(maxH, measured.height)
          const x = Math.max(8, Math.min(stageW - w - 8, state.anchorX - w))
          const y = state.above ? Math.max(8, stageH - 54 - h) : (os === "linux" ? 36 : 34)
          placed.push({ measured, x: Math.round(x), y, h })
          continue
        }
        const targetW = Math.min(Math.max(1, stageW - 16), Math.max(1, child.idealWidth || stageW - 16))
        const measured = child.measure(targetW)
        const w = measured.width
        const h = measured.height
        const x = state.kind === "control-center" || state.alignRight
          ? Math.max(8, Math.min(stageW - w - 8, state.anchorX - w))
          : Math.max(6, Math.min(stageW - w - 8, state.anchorX))
        const y = state.above ? Math.max(8, stageH - 54 - h) : (os === "linux" ? 34 : 31)
        placed.push({ measured, x: Math.round(x), y, h })
      }

      return {
        width: stageW,
        height: stageH,
        place(_, placeChild) {
          for (const item of placed) {
            placeChild(item.measured, { x: item.x, y: item.y, height: item.h })
          }
          return toastBounds
        },
      }
    },
    publish(bounds) {
      props.onToastBoundsChange?.(bounds)
    },
  })

  return (
    <Layout
      width={props.stageSize().width}
      height={props.stageSize().height}
      layout={overlayLayout}
      pointerEvents="box-none"
    >
      <Show when={props.popover() !== undefined}>
        <Rect
          layoutData={{ kind: "backdrop" } satisfies OverlaySlot}
          width="100%"
          height="100%"
          accessibility={false}
          interact={t => t.on("pointerdown", () => props.onDismissPopover())}
        />
      </Show>
      <Switch>
        <Match
          when={props.popover()?.kind === "menu"
            ? (props.popover() as Extract<PopoverState, { kind: "menu" }>)
            : undefined}
        >
          {menuState => {
            const menuWidth = () => measureDropdownMenuSize(menuState().items, menuState().headerTitle).width
            return (
              <Col layoutData={{ kind: "popover", state: menuState() } satisfies OverlaySlot} width={menuWidth()}>
                <DropdownMenuPopover
                  platform={props.platform}
                  themeMode={props.themeMode}
                  headerTitle={menuState().headerTitle}
                  items={menuState().items}
                  width={menuWidth()}
                  onSelectItem={item => {
                    props.onDismissPopover()
                    item.onSelect?.()
                  }}
                />
              </Col>
            )
          }}
        </Match>
        <Match
          when={props.popover()?.kind === "control-center"
            ? (props.popover() as Extract<PopoverState, { kind: "control-center" }>)
            : undefined}
        >
          {ccState => (
            <Col layoutData={{ kind: "popover", state: ccState() } satisfies OverlaySlot} width={276}>
              <ControlCenterPopover
                platform={props.platform}
                themeMode={props.themeMode}
                fullscreen={props.fullscreen}
                onSelectPlatform={props.onSelectPlatform}
                onToggleTheme={props.onToggleTheme}
                onToggleFullscreen={props.onToggleFullscreen}
                onSendTestNotification={props.onSendTestNotification}
                onClose={props.onDismissPopover}
              />
            </Col>
          )}
        </Match>
        <Match
          when={props.popover()?.kind === "tray-app"
            ? (props.popover() as Extract<PopoverState, { kind: "tray-app" }>)
            : undefined}
        >
          {trayState => (
            <For each={props.trayApps.filter(app => app.id === trayState().trayId)}>
              {trayApp => (
                <Col layoutData={{ kind: "popover", state: trayState() } satisfies OverlaySlot}>
                  <TrayWindowPopover
                    platform={props.platform}
                    themeMode={props.themeMode}
                    width={Math.min(trayApp.popoverSize.width, Math.max(240, props.stageSize().width - 16))}
                    height={Math.min(trayApp.popoverSize.height, Math.max(220, props.stageSize().height - 92))}
                    content={props.renderTrayContent(trayApp)}
                  />
                </Col>
              )}
            </For>
          )}
        </Match>
      </Switch>
      <Show when={props.toasts().length > 0}>
        <Col
          layoutData={{ kind: "toasts", platform: props.platform() } satisfies OverlaySlot}
          pointerEvents="box-none"
        >
          <NotificationStack
            platform={props.platform}
            themeMode={props.themeMode}
            toasts={props.toasts}
            onPressToast={props.onPressToast}
          />
        </Col>
      </Show>
    </Layout>
  )
}

/**
 * Mount the role-aggregated 4-layer Sunglint WebGPU desktop simulator:
 * 1. Background (Wallpaper + Widget)
 * 2. Floating App Windows (each on its own WebGPU canvas with `overlayOutpaint`)
 * 3. System Chrome (Top Menu Bar + Dock/Taskbar on one shared canvas)
 * 4. System Overlay (Dropdown Menus, Control Center, Tray Popovers, Notifications on one shared canvas)
 */
export function createDesktopSimulator(
  container: HTMLElement,
  options: DesktopSimulatorOptions,
): DesktopSimulatorHandle {
  const doc = container.ownerDocument
  ensureShellStyles(doc)

  const platformSignal = signal<DesktopPlatform>(options.platform ?? "macos")
  const themeModeSignal = signal<SimulatorThemeMode>(options.theme ?? "dark")
  const fullscreenSignal = signal(false)
  const clockTickSignal = signal(0)
  const chromeVersion = signal(0)
  const popoverSignal = signal<PopoverState | undefined>(undefined)
  const toastsSignal = signal<readonly ActiveToast[]>([])
  let pseudoFullscreen = false
  let activeBackend = "webgpu"
  let lastReportedBackend = ""
  let lastReportedFps = -1

  const theme: ReadonlySignal<Theme> = {
    get: () => (themeModeSignal.get() === "light" ? lightTheme : darkTheme),
  }
  // Every simulator canvas mounts with these. Browsers without WebGPU, and any page opened over plain
  // http from another device, need the WebGL2 programs.
  const canvasOptions = {
    backend: "auto",
    webgl2: () => import("@sunglint/web/webgl2-shaders").then(module => module.default),
    sharedDevice: true,
    disableSafeArea: true,
    sceneWasm: options.sceneWasm,
    theme,
  } satisfies MountOptions

  const root = doc.createElement("div")
  root.className = "bs-sim-root"
  root.dataset.os = platformSignal.get()
  root.dataset.theme = themeModeSignal.get()
  root.dataset.fullscreen = "false"

  const readSize = (): Size => {
    const rect = root.getBoundingClientRect()
    return {
      width: Math.max(320, Math.round(rect.width || root.clientWidth || 1120)),
      height: Math.max(240, Math.round(rect.height || root.clientHeight || 660)),
    }
  }
  const stageSizeSignal = signal<Size>({ width: 1120, height: 660 })

  // Layer 0: Independent Background Canvas (Wallpaper + Sonoma GPU Widget)
  const bgWrap = doc.createElement("div")
  bgWrap.className = "bs-sim-bg-layer"
  const bgCanvas = doc.createElement("canvas")
  bgCanvas.className = "bs-sim-canvas"
  bgWrap.append(bgCanvas)

  // Layer 1: Independent Floating Window Canvases host
  const desktopLayer = doc.createElement("div")
  desktopLayer.className = "bs-sim-desktop-layer"

  // Layer 2: Non-overlapping System Chrome Canvases (Top Menu Bar + Bottom Dock / Windows Taskbar)
  // Keeping these sized to their actual chrome strips avoids covering window canvases with clip-path,
  // which Safari/WebKit ignores during wheel hit-testing.
  const topBarBlurEl = doc.createElement("div")
  topBarBlurEl.className = "bs-sim-topbar-blur"
  const dockBlurEl = doc.createElement("div")
  dockBlurEl.className = "bs-sim-dock-blur"
  const topBarWrap = doc.createElement("div")
  topBarWrap.className = "bs-sim-topbar-layer"
  const topBarCanvas = doc.createElement("canvas")
  topBarCanvas.className = "bs-sim-canvas"
  topBarWrap.append(topBarCanvas)
  const dockWrap = doc.createElement("div")
  dockWrap.className = "bs-sim-dock-layer"
  const dockCanvas = doc.createElement("canvas")
  dockCanvas.className = "bs-sim-canvas"
  dockWrap.append(dockCanvas)

  // Layer 3: Aggregated Overlay Canvas (Dropdown Menus, Control Center, Tray Popovers, Notifications)
  const overlayWrap = doc.createElement("div")
  overlayWrap.className = "bs-sim-overlay-layer"
  overlayWrap.hidden = true
  overlayWrap.style.pointerEvents = "none"
  const overlayCanvas = doc.createElement("canvas")
  overlayCanvas.className = "bs-sim-canvas"
  overlayWrap.append(overlayCanvas)

  root.append(bgWrap, desktopLayer, topBarBlurEl, dockBlurEl, topBarWrap, dockWrap, overlayWrap)
  container.replaceChildren(root)
  stageSizeSignal.set(readSize())

  const windows = new Map<string, WindowLayer>()
  const trayStates = new Map<string, TrayState>()
  const toastTimers = new Map<number, ReturnType<typeof setTimeout>>()
  const chromeHandles: { dispose(): void }[] = []

  let focusedAppId: string | undefined
  let nextZ = 20
  let nextToastId = 1
  let disposed = false
  let dockHitWidth = 320
  let lastToastBounds: Bounds | undefined
  let overlayHandle: { dispose(): void } | undefined
  let overlayMounting: Promise<void> | undefined
  let overlayTelemetry = { backend: "webgpu", fps: 0, updatedAt: 0 }

  function bumpChrome(): void {
    if (!disposed) chromeVersion.set(untracked(chromeVersion.get) + 1)
  }

  function ownedA11yRoots(canvas: HTMLCanvasElement): HTMLElement[] {
    const owns = canvas.getAttribute("aria-owns")
    if (!owns) return []
    const out: HTMLElement[] = []
    for (const id of owns.split(/\s+/)) {
      if (!id) continue
      const el = doc.getElementById(id)
      if (el) out.push(el)
    }
    return out
  }

  function syncCanvasA11y(canvas: HTMLCanvasElement, visible: boolean, zIndex: number): void {
    for (const mirror of ownedA11yRoots(canvas)) {
      mirror.hidden = !visible
      mirror.style.display = visible ? "" : "none"
      // When mounted inside the canvas's own positioned layer, inherit that layer's stacking context
      // so the mirror stays beneath window controls/resize handles and behind higher windows.
      mirror.style.zIndex = mirror.parentElement === canvas.parentElement ? "" : String(zIndex)
    }
  }

  function isEventInsideLayer(wrap: HTMLElement, canvas: HTMLCanvasElement, event: PointerEvent): boolean {
    if (wrap.hidden) return false
    const target = event.target as Node | null
    if (target) {
      if (wrap.contains(target)) return true
      for (const mirror of ownedA11yRoots(canvas)) {
        if (mirror.contains(target)) return true
      }
      if (target instanceof Element && target.closest("[data-sunglint-overlay]")) return true
    }
    const rect = wrap.getBoundingClientRect()
    return (
      rect.width > 0
      && rect.height > 0
      && event.clientX >= rect.left
      && event.clientX <= rect.right
      && event.clientY >= rect.top
      && event.clientY <= rect.bottom
    )
  }

  function currentWorkArea(): Bounds {
    return computeWorkArea(stageSizeSignal.get(), platformSignal.get())
  }

  function isWindowVisible(win: WindowLayer): boolean {
    return !win.closed && !win.hiddenByClose && !win.minimized
  }

  function focusedWindow(): WindowLayer | undefined {
    if (focusedAppId) {
      const match = windows.get(focusedAppId)
      if (match && isWindowVisible(match)) return match
    }
    let best: WindowLayer | undefined
    for (const win of windows.values()) {
      if (!isWindowVisible(win)) continue
      if (!best || win.zIndex > best.zIndex) best = win
    }
    return best
  }

  function syncChromeLayout(): void {
    const os = platformSignal.get()
    const { width: stageW } = stageSizeSignal.get()
    const showTopBar = os !== "windows"
    topBarWrap.hidden = !showTopBar
    topBarWrap.style.pointerEvents = showTopBar ? "auto" : "none"
    syncCanvasA11y(topBarCanvas, showTopBar, 61)
    if (os === "windows") {
      dockBlurEl.style.width = "100%"
      dockWrap.style.width = "100%"
      return
    }
    const count = options.apps.length + (os === "macos" ? 1 : 0)
    const fallbackW = Math.min(Math.max(260, count * 68 + 90), Math.max(260, stageW - 24))
    const dockW = Math.min(stageW, Math.max(dockHitWidth, fallbackW))
    if (!dockBlurEl.style.width || dockBlurEl.style.width === "100%") {
      dockBlurEl.style.width = `${Math.max(160, count * 48 + 38)}px`
    }
    dockWrap.style.width = `${dockW}px`
  }

  function publishTelemetry(): void {
    if (disposed || !options.onTelemetry) return
    const now = performance.now()
    const active = focusedWindow()
    let maxFps = 0
    let backend = activeBackend

    for (const win of windows.values()) {
      if (!isWindowVisible(win)) continue
      if (win.telemetry.backend) backend = win.telemetry.backend
      if (now - win.telemetry.updatedAt <= 900) {
        const fps = Math.round(win.telemetry.fps)
        if (fps > maxFps) maxFps = fps
      }
    }
    if (popoverSignal.get()?.kind === "tray-app") {
      if (overlayTelemetry.backend) backend = overlayTelemetry.backend
      if (now - overlayTelemetry.updatedAt <= 900) {
        const fps = Math.round(overlayTelemetry.fps)
        if (fps > maxFps) maxFps = fps
      }
    }

    const reportedFps = active && now - active.telemetry.updatedAt <= 900
      ? Math.round(active.telemetry.fps)
      : maxFps

    if (backend !== lastReportedBackend || reportedFps !== lastReportedFps) {
      lastReportedBackend = backend
      lastReportedFps = reportedFps
      options.onTelemetry({ backend, fps: reportedFps })
    }
  }

  function makeFpsTracker(onFps: (fps: number) => void): () => void {
    let lastAt = 0
    let smooth = 0
    let lastPub = 0
    return () => {
      const now = performance.now()
      if (lastAt > 0) {
        const dt = now - lastAt
        if (dt > 0 && dt < 250) {
          const inst = 1000 / dt
          smooth = smooth > 0 ? smooth * 0.82 + inst * 0.18 : inst
          if (now - lastPub >= 200) {
            lastPub = now
            onFps(smooth)
          }
        }
      }
      lastAt = now
    }
  }

  // Tray App States (rendered inside the shared System Overlay Canvas when opened)
  for (const trayDesc of options.trayApps ?? []) {
    const state: TrayState = {
      app: trayDesc,
      badge: "",
    }
    state.unsubscribeBadge = trayDesc.subscribeBadge?.(text => {
      if (disposed || state.badge === text) return
      state.badge = text
      bumpChrome()
    })
    trayStates.set(trayDesc.id, state)
  }

  function syncOverlayLayer(): void {
    const hasPopover = popoverSignal.get() !== undefined
    const state = computeOverlayLayerState({
      hasPopover,
      hasToasts: toastsSignal.get().length > 0,
      platform: platformSignal.get(),
      stageSize: stageSizeSignal.get(),
      toastBounds: lastToastBounds,
    })
    overlayWrap.hidden = state.hidden
    // When only toasts are visible (no modal popover), keep the full-stage overlay canvas
    // pointer-events:none so Safari wheel events over windows are never intercepted by clip-path;
    // toast buttons in the accessibility mirror still receive pointer-events:auto clicks.
    const canvasInteractive = hasPopover && state.pointerEvents === "auto"
    overlayWrap.style.pointerEvents = canvasInteractive ? "auto" : "none"
    overlayCanvas.style.pointerEvents = canvasInteractive ? "auto" : "none"
    overlayWrap.style.clipPath = state.clipPath
    syncCanvasA11y(overlayCanvas, !state.hidden, 91)
  }

  function closeAllPopovers(): void {
    if (popoverSignal.get() === undefined) return
    popoverSignal.set(undefined)
    syncOverlayLayer()
    bumpChrome()
    publishTelemetry()
  }

  function ensureOverlayMounted(): void {
    if (overlayHandle || overlayMounting || disposed) return
    const trackFps = makeFpsTracker(fps => {
      overlayTelemetry.fps = fps
      overlayTelemetry.updatedAt = performance.now()
      publishTelemetry()
    })
    overlayMounting = mount(
      overlayCanvas,
      () => (
        <SimulatorOverlayScene
          stageSize={() => stageSizeSignal.get()}
          platform={() => platformSignal.get()}
          themeMode={() => themeModeSignal.get()}
          fullscreen={() => fullscreenSignal.get()}
          popover={() => popoverSignal.get()}
          toasts={() => toastsSignal.get()}
          trayApps={options.trayApps ?? []}
          renderTrayContent={trayApp => {
            const tray = trayStates.get(trayApp.id)
            const host: SimulatedTrayAppHost = {
              platform: platformSignal,
              themeMode: themeModeSignal,
              setStatusText(text) {
                if (disposed || !tray || tray.badge === text) return
                tray.badge = text
                bumpChrome()
              },
              notify(n) { notify(n, trayApp.name) },
              closePopover: closeAllPopovers,
            }
            return untracked(() => trayApp.render(host))
          }}
          onDismissPopover={closeAllPopovers}
          onSelectPlatform={next => {
            setPlatform(next)
            closeAllPopovers()
          }}
          onToggleTheme={() => {
            setTheme(themeModeSignal.get() === "dark" ? "light" : "dark")
            closeAllPopovers()
          }}
          onToggleFullscreen={() => {
            closeAllPopovers()
            void toggleFullscreen()
          }}
          onSendTestNotification={() => {
            const active = focusedWindow()
            closeAllPopovers()
            notify({
              title: active?.app.name ?? "Sunglint",
              subtitle: platformSignal.get() === "macos" ? "macOS Notification" : "System Notification",
              body: "Live notification rendered by Sunglint's multi-layer WebGPU compositor.",
              onClick: () => { if (active) openOrFocusApp(active.app.id) },
            }, active?.app.name)
          }}
          onPressToast={toast => {
            const timer = toastTimers.get(toast.id)
            if (timer !== undefined) {
              clearTimeout(timer)
              toastTimers.delete(toast.id)
            }
            const next = toastsSignal.get().filter(t => t.id !== toast.id)
            if (next.length === 0) lastToastBounds = undefined
            toastsSignal.set(next)
            syncOverlayLayer()
            toast.notification.onClick?.()
          }}
          onToastBoundsChange={bounds => {
            lastToastBounds = bounds
            syncOverlayLayer()
          }}
        />
      ),
      {
        ...canvasOptions,
        transparent: true,
        onFrame: trackFps,
      },
    ).then(handle => {
      overlayMounting = undefined
      if (disposed) {
        handle.dispose()
        return
      }
      overlayHandle = handle
      overlayTelemetry.backend = handle.backend
      syncOverlayLayer()
      publishTelemetry()
    }).catch(error => {
      overlayMounting = undefined
      options.onError?.("overlay", error)
    })
  }

  function openPopover(next: PopoverState, hoverOnly = false): void {
    const current = popoverSignal.get()
    if (!hoverOnly && current?.key === next.key) {
      closeAllPopovers()
      return
    }
    popoverSignal.set(next)
    syncOverlayLayer()
    ensureOverlayMounted()
    bumpChrome()
    publishTelemetry()
  }

  function toggleTrayApp(trayId: string, anchorX?: number): void {
    if (!trayStates.has(trayId)) return
    const key = `tray-app:${trayId}`
    if (popoverSignal.get()?.key === key) {
      closeAllPopovers()
      return
    }
    const size = stageSizeSignal.get()
    openPopover({
      kind: "tray-app",
      key,
      trayId,
      anchorX: anchorX ?? size.width - 12,
      above: platformSignal.get() === "windows",
    })
  }

  function notify(notification: SimulatedNotification, appName = "Sunglint"): void {
    if (disposed) return
    const id = nextToastId++
    const matchedApp = options.apps.find(a => a.name === appName) ?? options.apps[0]
    const toast: ActiveToast = { id, appName, app: matchedApp, notification }
    toastsSignal.set([...toastsSignal.get().slice(-2), toast])
    syncOverlayLayer()
    ensureOverlayMounted()
    const timer = setTimeout(() => {
      toastTimers.delete(id)
      const next = toastsSignal.get().filter(t => t.id !== id)
      if (next.length === 0) lastToastBounds = undefined
      toastsSignal.set(next)
      syncOverlayLayer()
    }, notification.durationMs ?? 4500)
    toastTimers.set(id, timer)
  }

  // Floating Window Controls & Management
  function syncWindowSignals(win: WindowLayer): void {
    const visible = isWindowVisible(win)
    const focused = visible && win.app.id === focusedAppId
    batch(() => {
      if (win.focusedSignal.get() !== focused) win.focusedSignal.set(focused)
      if (win.visibleSignal.get() !== visible) win.visibleSignal.set(visible)
      if (win.minimizedSignal.get() !== win.minimized) win.minimizedSignal.set(win.minimized)
      if (win.maximizedSignal.get() !== win.maximized) win.maximizedSignal.set(win.maximized)
    })
  }

  function applyWindowBounds(win: WindowLayer): void {
    const visible = isWindowVisible(win)
    win.el.style.left = `${win.bounds.x}px`
    win.el.style.top = `${win.bounds.y}px`
    win.el.style.width = `${win.bounds.width}px`
    win.el.style.height = `${win.bounds.height}px`
    win.el.style.zIndex = String(win.zIndex)
    win.el.dataset.maximized = String(win.maximized)
    win.el.dataset.minimized = String(win.minimized)
    win.el.dataset.focused = String(visible && win.app.id === focusedAppId)
    syncCanvasA11y(win.canvas, visible, win.zIndex)
    syncWindowSignals(win)
  }

  function syncWindowControlsVisibility(win: WindowLayer): void {
    win.controlsEl.dataset.hidden = String(!win.controlsVisible && !win.controlsHovered)
  }

  function renderWindowControls(win: WindowLayer): void {
    const os = platformSignal.get()
    win.controlsEl.replaceChildren()
    win.controlsEl.style.height = `${win.titleBarHeight}px`

    if (os === "macos") {
      const specs = [
        { kind: "close", svg: MAC_CLOSE_SVG, label: "Close window", act: () => closeWindow(win) },
        { kind: "minimize", svg: MAC_MIN_SVG, label: "Minimize window", act: () => minimizeWindow(win) },
        { kind: "maximize", svg: MAC_ZOOM_SVG, label: "Zoom window", act: () => toggleMaximizeWindow(win) },
      ]
      for (const spec of specs) {
        const btn = doc.createElement("button")
        btn.type = "button"
        btn.className = "bs-sim-mac-dot"
        btn.dataset.kind = spec.kind
        btn.title = spec.label
        btn.setAttribute("aria-label", spec.label)
        btn.innerHTML = spec.svg
        btn.addEventListener("pointerdown", e => e.stopPropagation())
        btn.addEventListener("click", e => { e.stopPropagation(); spec.act() })
        win.controlsEl.append(btn)
      }
      return
    }

    if (os === "windows") {
      const specs = [
        {
          kind: "minimize",
          label: "Minimize",
          svg: `<svg width="10" height="10" viewBox="0 0 10 10"><path d="M1 5h8" stroke="currentColor" stroke-width="1"/></svg>`,
          act: () => minimizeWindow(win),
        },
        {
          kind: "maximize",
          label: win.maximized ? "Restore" : "Maximize",
          svg: win.maximized
            ? `<svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1"><rect x="1.5" y="3" width="5.5" height="5.5"/><path d="M3 3V1.5h5.5V7H7"/></svg>`
            : `<svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1"><rect x="1.5" y="1.5" width="7" height="7"/></svg>`,
          act: () => toggleMaximizeWindow(win),
        },
        {
          kind: "close",
          label: "Close",
          svg: `<svg width="10" height="10" viewBox="0 0 10 10" stroke="currentColor" stroke-width="1.15"><path d="M1.5 1.5l7 7M8.5 1.5l-7 7"/></svg>`,
          act: () => closeWindow(win),
        },
      ]
      for (const spec of specs) {
        const btn = doc.createElement("button")
        btn.type = "button"
        btn.className = "bs-sim-win-btn"
        btn.dataset.kind = spec.kind
        btn.title = spec.label
        btn.setAttribute("aria-label", spec.label)
        btn.innerHTML = spec.svg
        btn.addEventListener("pointerdown", e => e.stopPropagation())
        btn.addEventListener("click", e => { e.stopPropagation(); spec.act() })
        win.controlsEl.append(btn)
      }
      return
    }

    const specs = [
      {
        kind: "minimize",
        label: "Minimize",
        svg: `<svg width="10" height="10" viewBox="0 0 10 10"><path d="M2 6.5h6" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>`,
        act: () => minimizeWindow(win),
      },
      {
        kind: "maximize",
        label: win.maximized ? "Unmaximize" : "Maximize",
        svg: `<svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.25"><rect x="2" y="2" width="6" height="6" rx="1"/></svg>`,
        act: () => toggleMaximizeWindow(win),
      },
      {
        kind: "close",
        label: "Close",
        svg: `<svg width="10" height="10" viewBox="0 0 10 10" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"><path d="M2.4 2.4l5.2 5.2M7.6 2.4l-5.2 5.2"/></svg>`,
        act: () => closeWindow(win),
      },
    ]
    for (const spec of specs) {
      const btn = doc.createElement("button")
      btn.type = "button"
      btn.className = "bs-sim-linux-btn"
      btn.dataset.kind = spec.kind
      btn.title = spec.label
      btn.setAttribute("aria-label", spec.label)
      btn.innerHTML = spec.svg
      btn.addEventListener("pointerdown", e => e.stopPropagation())
      btn.addEventListener("click", e => { e.stopPropagation(); spec.act() })
      win.controlsEl.append(btn)
    }
  }

  function focusWindow(win: WindowLayer): void {
    if (win.closed) return
    win.minimized = false
    if (nextZ >= 46) {
      const ordered = Array.from(windows.values()).sort((a, b) => a.zIndex - b.zIndex)
      let base = 20
      for (const item of ordered) item.zIndex = base++
      nextZ = base
    }
    win.zIndex = ++nextZ
    focusedAppId = win.app.id
    for (const other of windows.values()) applyWindowBounds(other)
    bumpChrome()
    publishTelemetry()
  }

  function minimizeWindow(win: WindowLayer): void {
    win.minimized = true
    if (focusedAppId === win.app.id) focusedAppId = focusedWindow()?.app.id
    for (const other of windows.values()) applyWindowBounds(other)
    bumpChrome()
    publishTelemetry()
  }

  function toggleMaximizeWindow(win: WindowLayer): void {
    const work = currentWorkArea()
    if (win.maximized) {
      win.maximized = false
      win.bounds = clampWindowBounds(win.restoreBounds ?? win.bounds, work, win.app.minSize)
    } else {
      win.restoreBounds = { ...win.bounds }
      win.maximized = true
      win.bounds = { ...work }
    }
    applyWindowBounds(win)
    renderWindowControls(win)
  }

  function shouldQuitOnClose(win: WindowLayer): boolean {
    const policy = win.app.quitOnLastWindowClosed
    if (policy === undefined || policy === "platform") return platformSignal.get() !== "macos"
    return policy
  }

  function quitApp(win: WindowLayer): void {
    win.running = false
    win.closed = true
    win.hiddenByClose = false
    win.minimized = false
    win.tray = null
    win.el.hidden = true
    syncCanvasA11y(win.canvas, false, win.zIndex)
    win.mountedHandle?.dispose()
    win.mountedHandle = undefined
    if (popoverSignal.get()?.key === `win-tray:${win.app.id}`) closeAllPopovers()
    if (focusedAppId === win.app.id) focusedAppId = focusedWindow()?.app.id
    for (const other of windows.values()) applyWindowBounds(other)
    bumpChrome()
    publishTelemetry()
  }

  function closeWindow(win: WindowLayer): void {
    const quits = shouldQuitOnClose(win)
    if (!quits && win.app.closeBehavior === "hide") {
      win.hiddenByClose = true
      win.minimized = false
      win.el.hidden = true
      syncCanvasA11y(win.canvas, false, win.zIndex)
      if (focusedAppId === win.app.id) focusedAppId = focusedWindow()?.app.id
      for (const other of windows.values()) applyWindowBounds(other)
      bumpChrome()
      publishTelemetry()
      return
    }
    win.closed = true
    win.hiddenByClose = false
    win.minimized = false
    win.running = !quits
    win.tray = null
    win.el.hidden = true
    syncCanvasA11y(win.canvas, false, win.zIndex)
    win.mountedHandle?.dispose()
    win.mountedHandle = undefined
    if (popoverSignal.get()?.key === `win-tray:${win.app.id}`) closeAllPopovers()
    if (focusedAppId === win.app.id) focusedAppId = focusedWindow()?.app.id
    for (const other of windows.values()) applyWindowBounds(other)
    bumpChrome()
    publishTelemetry()
  }

  function attachWindowInteractions(win: WindowLayer): void {
    let lastDragClickAt = 0

    win.el.addEventListener("pointerdown", event => {
      closeAllPopovers()
      focusWindow(win)
      if (event.button !== 0 || event.target !== win.canvas) return
      const rect = win.canvas.getBoundingClientRect()
      const local = { x: event.clientX - rect.left, y: event.clientY - rect.top }
      if (!isPointInDragRegions(local, win.dragRegions)) return

      const now = performance.now()
      if (now - lastDragClickAt < 320) {
        lastDragClickAt = 0
        event.preventDefault()
        event.stopPropagation()
        toggleMaximizeWindow(win)
        return
      }
      lastDragClickAt = now

      event.preventDefault()
      event.stopPropagation()
      const startX = event.clientX
      const startY = event.clientY
      let originX = win.bounds.x
      let originY = win.bounds.y
      let wasMax = win.maximized

      const onMove = (move: PointerEvent) => {
        const dx = move.clientX - startX
        const dy = move.clientY - startY
        const work = currentWorkArea()
        if (wasMax && (Math.abs(dx) > 6 || Math.abs(dy) > 6)) {
          const restored = win.restoreBounds ?? initialWindowBounds(win.app.defaultSize, work, 0, win.app.minSize)
          win.maximized = false
          wasMax = false
          const rootRect = root.getBoundingClientRect()
          originX = Math.round(move.clientX - rootRect.left - restored.width / 2)
          originY = Math.max(work.y, Math.round(move.clientY - rootRect.top - 18))
          win.bounds = clampWindowBounds({ x: originX, y: originY, width: restored.width, height: restored.height }, work, win.app.minSize)
          renderWindowControls(win)
          applyWindowBounds(win)
          return
        }
        if (!wasMax) {
          win.bounds = clampWindowBounds({ ...win.bounds, x: originX + dx, y: originY + dy }, work, win.app.minSize)
          applyWindowBounds(win)
        }
      }

      const onUp = () => {
        doc.removeEventListener("pointermove", onMove)
        doc.removeEventListener("pointerup", onUp)
        doc.removeEventListener("pointercancel", onUp)
      }
      doc.addEventListener("pointermove", onMove)
      doc.addEventListener("pointerup", onUp)
      doc.addEventListener("pointercancel", onUp)
    }, { capture: true })

    const edges = ["n", "s", "w", "e", "nw", "ne", "sw", "se"] as const
    for (const edge of edges) {
      const handle = doc.createElement("div")
      handle.className = "bs-sim-resize"
      handle.dataset.edge = edge
      handle.addEventListener("pointerdown", event => {
        if (event.button !== 0 || win.maximized) return
        event.preventDefault()
        event.stopPropagation()
        closeAllPopovers()
        focusWindow(win)

        const startX = event.clientX
        const startY = event.clientY
        const start = { ...win.bounds }
        const minW = win.app.minSize?.width ?? 560
        const minH = win.app.minSize?.height ?? 380

        const onMove = (move: PointerEvent) => {
          const work = currentWorkArea()
          const dx = move.clientX - startX
          const dy = move.clientY - startY
          let { x, y, width, height } = start
          if (edge.includes("e")) width = Math.max(minW, start.width + dx)
          if (edge.includes("s")) height = Math.max(minH, start.height + dy)
          if (edge.includes("w")) {
            const nw = Math.max(minW, start.width - dx)
            x = start.x + (start.width - nw)
            width = nw
          }
          if (edge.includes("n")) {
            const nh = Math.max(minH, start.height - dy)
            const ny = Math.max(work.y, start.y + (start.height - nh))
            height = start.y + start.height - ny
            y = ny
          }
          win.bounds = clampWindowBounds({ x, y, width, height }, work, win.app.minSize)
          applyWindowBounds(win)
        }

        const onUp = () => {
          doc.removeEventListener("pointermove", onMove)
          doc.removeEventListener("pointerup", onUp)
          doc.removeEventListener("pointercancel", onUp)
        }
        doc.addEventListener("pointermove", onMove)
        doc.addEventListener("pointerup", onUp)
        doc.addEventListener("pointercancel", onUp)
      })
      win.el.append(handle)
    }
  }

  function createWindowLayer(app: SimulatedAppDescriptor, index: number): WindowLayer {
    const titleBarHeight = app.titleBarHeight ?? DEFAULT_TITLE_BAR_HEIGHT
    const el = doc.createElement("div")
    el.className = "bs-sim-window"
    el.dataset.translucent = String(Boolean(app.translucent))
    const canvas = doc.createElement("canvas")
    canvas.className = "bs-sim-canvas"
    canvas.tabIndex = 0
    const controlsEl = doc.createElement("div")
    controlsEl.className = "bs-sim-controls"
    el.append(canvas, controlsEl)
    desktopLayer.append(el)

    const win: WindowLayer = {
      app,
      el,
      canvas,
      controlsEl,
      titleBarHeight,
      safeArea: signal(safeAreaForPlatform(platformSignal.get(), titleBarHeight)),
      focusedSignal: signal(false),
      visibleSignal: signal(true),
      minimizedSignal: signal(false),
      maximizedSignal: signal(false),
      bounds: initialWindowBounds(app.defaultSize, currentWorkArea(), index, app.minSize),
      maximized: false,
      minimized: false,
      closed: false,
      hiddenByClose: false,
      running: true,
      controlsVisible: true,
      controlsHovered: false,
      zIndex: ++nextZ,
      title: app.name,
      menus: [],
      tray: null,
      dragRegions: [],
      telemetry: { backend: "webgpu", fps: 0, updatedAt: 0 },
    }
    controlsEl.addEventListener("pointerenter", () => {
      win.controlsHovered = true
      syncWindowControlsVisibility(win)
    })
    controlsEl.addEventListener("pointerleave", () => {
      win.controlsHovered = false
      syncWindowControlsVisibility(win)
    })
    renderWindowControls(win)
    syncWindowControlsVisibility(win)
    applyWindowBounds(win)
    attachWindowInteractions(win)
    windows.set(app.id, win)
    return win
  }

  function mountWindowLayer(win: WindowLayer): void {
    if (win.mountedHandle || win.mounting || disposed) return
    const host: SimulatedAppHost = {
      platform: platformSignal,
      safeArea: win.safeArea,
      themeMode: themeModeSignal,
      focused: win.focusedSignal,
      visible: win.visibleSignal,
      minimized: win.minimizedSignal,
      maximized: win.maximizedSignal,
      setMenus(menus) {
        win.menus = menus
        if (focusedAppId === win.app.id) bumpChrome()
      },
      setTray(tray) {
        if (disposed || !win.running) return
        win.tray = tray
        bumpChrome()
      },
      setTitle(title) { win.title = title },
      setWindowControlsVisible(visible) {
        if (win.controlsVisible === visible) return
        win.controlsVisible = visible
        syncWindowControlsVisibility(win)
      },
      notify(n) { notify(n, win.app.name) },
      focusWindow() { focusWindow(win) },
      minimizeWindow() { minimizeWindow(win) },
      toggleMaximizeWindow() { toggleMaximizeWindow(win) },
      closeWindow() { closeWindow(win) },
      quitApp() { quitApp(win) },
    }
    const trackFps = makeFpsTracker(fps => {
      win.telemetry.fps = fps
      win.telemetry.updatedAt = performance.now()
      publishTelemetry()
    })

    win.mounting = mount(
      win.canvas,
      () => (
        <SafeAreaContext.Provider value={win.safeArea}>
          {untracked(() => win.app.render(host))}
        </SafeAreaContext.Provider>
      ),
      {
        ...canvasOptions,
        webgl2: win.app.webgl2 ?? canvasOptions.webgl2,
        transparent: Boolean(win.app.translucent),
        overlayOutpaint: true,
        shaders: win.app.shaders,
        onWindowDragRegions(regions) { win.dragRegions = regions },
        onFrame: trackFps,
      },
    ).then(handle => {
      win.mounting = undefined
      if (disposed || win.closed) {
        handle.dispose()
        return
      }
      win.mountedHandle = handle
      win.telemetry.backend = handle.backend
      syncCanvasA11y(win.canvas, isWindowVisible(win), win.zIndex)
      publishTelemetry()
    }).catch(error => {
      win.mounting = undefined
      const fallbackEl = doc.createElement("div")
      fallbackEl.style.cssText =
        "position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;" +
        "gap:8px;padding:24px;text-align:center;font:13px/1.5 -apple-system,BlinkMacSystemFont,system-ui,sans-serif;" +
        "color:#a1a1aa;background:rgba(12,12,16,0.94);z-index:15"
      const strong = doc.createElement("strong")
      strong.style.color = "#f4f4f5"
      strong.textContent = `Unable to start ${win.app.name}`
      const detail = doc.createElement("span")
      detail.textContent = error instanceof Error ? error.message : String(error)
      fallbackEl.append(strong, detail)
      win.el.append(fallbackEl)
      options.onError?.(win.app.id, error)
    })
  }

  function openOrFocusApp(appId: string): void {
    const app = options.apps.find(item => item.id === appId)
    if (!app) return
    closeAllPopovers()
    let win = windows.get(appId)
    if (!win) {
      const openCount = Array.from(windows.values()).filter(w => !w.closed && !w.hiddenByClose).length
      win = createWindowLayer(app, openCount)
    } else if (win.hiddenByClose) {
      win.hiddenByClose = false
      win.minimized = false
      win.running = true
      win.el.hidden = false
      renderWindowControls(win)
      applyWindowBounds(win)
    } else if (win.closed) {
      const openCount = Array.from(windows.values()).filter(w => !w.closed && !w.hiddenByClose).length
      win.closed = false
      win.hiddenByClose = false
      win.minimized = false
      win.maximized = false
      win.running = true
      win.bounds = initialWindowBounds(app.defaultSize, currentWorkArea(), openCount, app.minSize)
      win.el.hidden = false
      renderWindowControls(win)
      applyWindowBounds(win)
    }
    focusWindow(win)
    mountWindowLayer(win)
  }

  function setPlatform(next: DesktopPlatform): void {
    if (platformSignal.get() === next) return
    closeAllPopovers()
    platformSignal.set(next)
    root.dataset.os = next
    const work = currentWorkArea()
    for (const win of windows.values()) {
      if ((win.closed || win.hiddenByClose) && shouldQuitOnClose(win)) {
        quitApp(win)
        continue
      }
      win.safeArea.set(safeAreaForPlatform(next, win.titleBarHeight))
      win.bounds = win.maximized
        ? { ...work }
        : clampWindowBounds(win.bounds, work, win.app.minSize)
      renderWindowControls(win)
      applyWindowBounds(win)
    }
    syncChromeLayout()
    syncOverlayLayer()
    bumpChrome()
    publishTelemetry()
    options.onPlatformChange?.(next)
  }

  function syncStageLayout(): void {
    if (disposed) return
    const nextSize = readSize()
    stageSizeSignal.set(nextSize)
    const work = computeWorkArea(nextSize, platformSignal.get())
    for (const win of windows.values()) {
      if (win.closed) continue
      win.bounds = win.maximized
        ? { ...work }
        : clampWindowBounds(win.bounds, work, win.app.minSize)
      applyWindowBounds(win)
    }
    syncChromeLayout()
    syncOverlayLayer()
  }

  function isNativeFullscreen(): boolean {
    const fsDoc = doc as FullscreenDocument
    return fsDoc.fullscreenElement === root || fsDoc.webkitFullscreenElement === root
  }

  function isFullscreen(): boolean {
    return isNativeFullscreen() || pseudoFullscreen
  }

  function syncFullscreenState(): void {
    const active = isFullscreen()
    const changed = fullscreenSignal.get() !== active
    fullscreenSignal.set(active)
    root.dataset.fullscreen = active ? "true" : "false"
    root.dataset.pseudoFullscreen = pseudoFullscreen ? "true" : "false"
    closeAllPopovers()
    syncStageLayout()
    doc.defaultView?.dispatchEvent(new Event("resize"))
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => {
        if (disposed) return
        syncStageLayout()
        doc.defaultView?.dispatchEvent(new Event("resize"))
      })
    }
    if (changed) {
      bumpChrome()
      options.onFullscreenChange?.(active)
    }
  }

  async function setFullscreen(enabled: boolean): Promise<void> {
    if (disposed) return
    closeAllPopovers()
    if (enabled) {
      if (isFullscreen()) return
      const fsRoot = root as FullscreenElement
      try {
        if (typeof fsRoot.requestFullscreen === "function") {
          await fsRoot.requestFullscreen()
          if (isNativeFullscreen()) {
            pseudoFullscreen = false
            syncFullscreenState()
            return
          }
        } else if (typeof fsRoot.webkitRequestFullscreen === "function") {
          await fsRoot.webkitRequestFullscreen()
          if (isNativeFullscreen()) {
            pseudoFullscreen = false
            syncFullscreenState()
            return
          }
        }
      } catch {
        // Fallback to viewport-filling pseudo-fullscreen when native fullscreen is blocked.
      }
      pseudoFullscreen = true
      syncFullscreenState()
      return
    }
    if (!isFullscreen()) return
    if (pseudoFullscreen) {
      pseudoFullscreen = false
      syncFullscreenState()
      return
    }
    const fsDoc = doc as FullscreenDocument
    try {
      if (typeof fsDoc.exitFullscreen === "function") await fsDoc.exitFullscreen()
      else if (typeof fsDoc.webkitExitFullscreen === "function") await fsDoc.webkitExitFullscreen()
    } catch {
      // Ignore if browser already exited fullscreen.
    }
    syncFullscreenState()
  }

  async function toggleFullscreen(): Promise<void> {
    await setFullscreen(!isFullscreen())
  }

  function setTheme(mode: SimulatorThemeMode): void {
    if (themeModeSignal.get() === mode) return
    themeModeSignal.set(mode)
    root.dataset.theme = mode
  }

  // Reactive view-model builders shared across the Sunglint Chrome Canvases
  const getDockItems = (): readonly DockWindowState[] => {
    void chromeVersion.get()
    return options.apps.map(app => {
      const win = windows.get(app.id)
      const running = Boolean(win && win.running)
      const minimized = Boolean(win && win.minimized)
      const active = Boolean(win && isWindowVisible(win) && focusedAppId === app.id)
      return { app, running, active, minimized }
    })
  }

  const getTrayButtons = (): readonly TrayButtonSummary[] => {
    void chromeVersion.get()
    const openKey = popoverSignal.get()?.key
    const list: TrayButtonSummary[] = []
    for (const tray of trayStates.values()) {
      const key = `tray-app:${tray.app.id}`
      list.push({
        key,
        id: tray.app.id,
        label: tray.app.name,
        badge: tray.badge,
        open: openKey === key,
        drawIcon: tray.app.drawIcon,
        iconSvg: tray.app.iconSvg,
        onPress: anchorX => toggleTrayApp(tray.app.id, anchorX),
      })
    }
    for (const win of windows.values()) {
      if (!win.running || !win.tray) continue
      const tray = win.tray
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
          openPopover({
            kind: "menu",
            key,
            anchorX,
            alignRight: true,
            above: platformSignal.get() === "windows",
            headerTitle: win.app.name,
            items: tray.items,
          })
        },
      })
    }
    return list
  }

  const appleMenuItems = (): SimulatedMenuItem[] => [
    {
      label: "About This Mac",
      onSelect: () => notify({
        title: "macOS Sequoia · Sunglint",
        subtitle: "Multi-Layer WebGPU Compositor",
        body: "Independent WebGPU canvases sharing one GPUDevice with full overlayOutpaint support.",
      }),
    },
    { type: "separator" },
    {
      label: fullscreenSignal.get() ? "Exit Fullscreen" : "Enter Fullscreen",
      shortcut: fullscreenSignal.get() ? "ESC" : "⌃⌘F",
      onSelect: () => { void toggleFullscreen() },
    },
    {
      label: themeModeSignal.get() === "dark" ? "Switch to Light Appearance" : "Switch to Dark Appearance",
      onSelect: () => setTheme(themeModeSignal.get() === "dark" ? "light" : "dark"),
    },
    { type: "separator" },
    { label: "Switch to Windows 11", onSelect: () => setPlatform("windows") },
    { label: "Switch to Linux (GNOME)", onSelect: () => setPlatform("linux") },
  ]

  const activeAppMenuItems = (): SimulatedMenuItem[] => {
    const active = focusedWindow()
    if (!active) {
      return [{ label: "About Finder", onSelect: () => notify({ title: "Finder", body: "Click any app in the Dock to launch a window." }) }]
    }
    return [
      {
        label: `About ${active.app.name}`,
        onSelect: () => notify({
          title: active.app.name,
          subtitle: "Sunglint Desktop App",
          body: "Running on its own WebGPU canvas with overlayOutpaint and SafeArea integration.",
        }, active.app.name),
      },
      { type: "separator" },
      { label: `Minimize ${active.app.name}`, shortcut: "⌘M", onSelect: () => minimizeWindow(active) },
      { label: active.maximized ? "Restore Window" : "Zoom Window", onSelect: () => toggleMaximizeWindow(active) },
      { type: "separator" },
      { label: `Quit ${active.app.name}`, shortcut: "⌘Q", onSelect: () => quitApp(active) },
    ]
  }

  // Mount Layer 0: Pure Wallpaper Canvas (zero periodic redraws!)
  void mount(
    bgCanvas,
    () => (
      <DesktopWallpaper platform={() => platformSignal.get()} themeMode={() => themeModeSignal.get()} />
    ),
    canvasOptions,
  ).then(handle => {
    if (disposed) { handle.dispose(); return }
    chromeHandles.push(handle)
    activeBackend = handle.backend
    publishTelemetry()
    syncCanvasA11y(bgCanvas, false, 1)
  }).catch(err => options.onError?.("wallpaper", err))

  // Mount Layer 2a & 2b: Dedicated Top Menu Bar + Bottom Dock / Windows Taskbar Canvases
  syncChromeLayout()
  void mount(
    topBarCanvas,
    () => (
      <DesktopTopBar
        platform={() => platformSignal.get()}
        themeMode={() => themeModeSignal.get()}
        activeAppName={() => { void chromeVersion.get(); return focusedWindow()?.app.name ?? "Finder" }}
        menus={() => { void chromeVersion.get(); return focusedWindow()?.menus ?? [] }}
        trayButtons={getTrayButtons}
        openPopoverKey={() => { void chromeVersion.get(); return popoverSignal.get()?.key }}
        clockTick={() => clockTickSignal.get()}
        onAppleMenuPress={(x, hoverOnly) => openPopover({ kind: "menu", key: "sys", anchorX: x, alignRight: false, above: false, items: appleMenuItems() }, hoverOnly)}
        onAppMenuPress={(x, hoverOnly) => openPopover({ kind: "menu", key: "app-menu", anchorX: x, alignRight: false, above: false, items: activeAppMenuItems() }, hoverOnly)}
        onMenuPress={(menu, x, hoverOnly) => openPopover({ kind: "menu", key: `menu:${menu.label}`, anchorX: x, alignRight: false, above: false, items: menu.items }, hoverOnly)}
        onLinuxActivitiesPress={() => { const a = focusedWindow(); if (a) toggleMaximizeWindow(a) }}
        onLinuxAppMenuPress={x => {
          const a = focusedWindow()
          if (!a) return
          const flat: SimulatedMenuItem[] = []
          a.menus.forEach((m, i) => { if (i > 0) flat.push({ type: "separator" }); flat.push(...m.items) })
          openPopover({ kind: "menu", key: "linux-app", anchorX: x, alignRight: false, above: false, headerTitle: `${a.app.name} Menu`, items: flat })
        }}
        onControlCenterPress={x => openPopover({ kind: "control-center", key: "control-center", anchorX: x, above: false })}
      />
    ),
    { ...canvasOptions, transparent: true },
  ).then(handle => {
    if (disposed) { handle.dispose(); return }
    chromeHandles.push(handle)
    syncCanvasA11y(topBarCanvas, platformSignal.get() !== "windows", 61)
  }).catch(err => options.onError?.("topbar", err))

  void mount(
    dockCanvas,
    () => (
      <Col
        width="100%"
        height="100%"
        justify="end"
        align="stretch"
        pointerEvents="box-none"
      >
        <DesktopDock
          platform={() => platformSignal.get()}
          themeMode={() => themeModeSignal.get()}
          stageWidth={() => stageSizeSignal.get().width}
          items={getDockItems}
          trayButtons={getTrayButtons}
          controlCenterOpen={() => popoverSignal.get()?.key === "control-center"}
          clockTick={() => clockTickSignal.get()}
          onShelfWidthChange={width => {
            dockHitWidth = Math.max(260, width + 48)
            if (platformSignal.get() !== "windows") {
              dockBlurEl.style.width = `${width}px`
            }
            syncChromeLayout()
          }}
          onAppPress={appId => {
            const win = windows.get(appId)
            if (win && isWindowVisible(win) && focusedAppId === appId) {
              minimizeWindow(win)
            } else {
              openOrFocusApp(appId)
            }
          }}
          onTrashPress={() => {
            closeAllPopovers()
            notify({ title: "Trash", body: "Trash is empty." })
          }}
          onWindowsStartPress={x => {
            const a = focusedWindow()
            const flat: SimulatedMenuItem[] = []
            ;(a?.menus ?? []).forEach((m, i) => { if (i > 0) flat.push({ type: "separator" }); flat.push(...m.items) })
            if (flat.length > 0) flat.push({ type: "separator" })
            flat.push({
              label: fullscreenSignal.get() ? "Exit Fullscreen" : "Enter Fullscreen",
              shortcut: fullscreenSignal.get() ? "ESC" : "F11",
              onSelect: () => { void toggleFullscreen() },
            })
            openPopover({ kind: "menu", key: "win-start", anchorX: x, alignRight: false, above: true, headerTitle: `${a?.app.name ?? "Sunglint"} — Commands`, items: flat })
          }}
          onControlCenterPress={x => openPopover({ kind: "control-center", key: "control-center", anchorX: x, above: true })}
        />
      </Col>
    ),
    { ...canvasOptions, transparent: true },
  ).then(handle => {
    if (disposed) { handle.dispose(); return }
    chromeHandles.push(handle)
    syncCanvasA11y(dockCanvas, true, 61)
  }).catch(err => options.onError?.("dock", err))

  // Outside click dismissal across multi-layer canvases (ignores Chrome & Overlay canvases)
  const onDocumentPointerDown = (event: PointerEvent) => {
    if (!popoverSignal.get()) return
    if (isEventInsideLayer(topBarWrap, topBarCanvas, event)) return
    if (isEventInsideLayer(dockWrap, dockCanvas, event)) return
    if (isEventInsideLayer(overlayWrap, overlayCanvas, event)) return
    closeAllPopovers()
  }
  doc.addEventListener("pointerdown", onDocumentPointerDown)

  const onFullscreenChange = () => {
    if (disposed) return
    if (isNativeFullscreen()) pseudoFullscreen = false
    syncFullscreenState()
  }
  doc.addEventListener("fullscreenchange", onFullscreenChange)
  doc.addEventListener("webkitfullscreenchange", onFullscreenChange)

  const onDocumentKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape" && pseudoFullscreen) {
      event.preventDefault()
      void setFullscreen(false)
    }
  }
  doc.addEventListener("keydown", onDocumentKeyDown)

  const resizeObserver = typeof ResizeObserver === "function"
    ? new ResizeObserver(syncStageLayout)
    : undefined
  resizeObserver?.observe(root)

  const clockInterval = setInterval(() => {
    if (!disposed) clockTickSignal.set(clockTickSignal.get() + 1)
  }, 30_000)

  const telemetryInterval = setInterval(() => {
    if (!disposed) publishTelemetry()
  }, 450)

  const initialIds = options.initialOpenApps ?? (options.apps[0] ? [options.apps[0].id] : [])
  for (const id of initialIds) openOrFocusApp(id)
  publishTelemetry()

  return {
    getPlatform: () => platformSignal.get(),
    setPlatform,
    setTheme,
    isFullscreen,
    setFullscreen,
    toggleFullscreen,
    openApp: openOrFocusApp,
    openTrayApp: id => toggleTrayApp(id),
    notify,
    dispose() {
      if (disposed) return
      disposed = true
      if (isNativeFullscreen()) {
        const fsDoc = doc as FullscreenDocument
        try {
          if (typeof fsDoc.exitFullscreen === "function") void fsDoc.exitFullscreen()
          else if (typeof fsDoc.webkitExitFullscreen === "function") void fsDoc.webkitExitFullscreen()
        } catch {
          // Ignore exit errors during teardown.
        }
      }
      clearInterval(clockInterval)
      clearInterval(telemetryInterval)
      resizeObserver?.disconnect()
      doc.removeEventListener("pointerdown", onDocumentPointerDown)
      doc.removeEventListener("fullscreenchange", onFullscreenChange)
      doc.removeEventListener("webkitfullscreenchange", onFullscreenChange)
      doc.removeEventListener("keydown", onDocumentKeyDown)
      for (const timer of toastTimers.values()) clearTimeout(timer)
      toastTimers.clear()
      for (const handle of chromeHandles) handle.dispose()
      chromeHandles.length = 0
      overlayHandle?.dispose()
      for (const win of windows.values()) win.mountedHandle?.dispose()
      windows.clear()
      for (const tray of trayStates.values()) {
        tray.unsubscribeBadge?.()
      }
      trayStates.clear()
      root.remove()
    },
  }
}
