import type { Bounds, CanvasContext, Child, PaintColor, PaintShader, ReadonlySignal, SafeAreaInsets, Size } from "@sunglint/ui"
import type { SceneWasmSource, WebGL2Shaders } from "@sunglint/web"

export type DesktopPlatform = "macos" | "windows" | "linux"
export type SimulatorThemeMode = "light" | "dark"

export interface SimulatedMenuItem {
  readonly type?: "item" | "separator"
  readonly label?: string
  readonly shortcut?: string
  readonly checked?: boolean
  readonly disabled?: boolean
  readonly onSelect?: () => void
}

export interface SimulatedMenu {
  readonly label: string
  readonly items: readonly SimulatedMenuItem[]
}

export interface SimulatedNotification {
  readonly title: string
  readonly body: string
  readonly subtitle?: string
  readonly durationMs?: number
  readonly onClick?: () => void
}

export interface SimulatedAppTray {
  /** Optional custom vector painter for this app's tray glyph (crisp at any DPI). */
  readonly drawIcon?: (canvas: CanvasContext, size: Readonly<Size>, color: PaintColor) => void
  /** Optional inline SVG fallback for this app's tray icon. */
  readonly iconSvg?: string
  readonly tooltip?: string
  /** Optional compact status text displayed next to the tray icon (e.g. `"LIVE"`). */
  readonly badge?: string
  /** Menu items displayed when clicking this app's tray icon. */
  readonly items: readonly SimulatedMenuItem[]
}

export interface SimulatedAppHost {
  /** Active simulated OS platform (`"macos" | "windows" | "linux"`). */
  readonly platform: ReadonlySignal<DesktopPlatform>
  /** Live OS SafeArea insets matching the active platform's window controls. */
  readonly safeArea: ReadonlySignal<SafeAreaInsets>
  /** Active light/dark theme mode. */
  readonly themeMode: ReadonlySignal<SimulatorThemeMode>
  /** Reactive window focus state. */
  readonly focused: ReadonlySignal<boolean>
  /** Reactive window visibility state (open and not minimized/hidden). */
  readonly visible: ReadonlySignal<boolean>
  /** Reactive minimized state. */
  readonly minimized: ReadonlySignal<boolean>
  /** Reactive maximized/zoomed state. */
  readonly maximized: ReadonlySignal<boolean>
  /** Publish top-level application menus to the simulated OS menu bar. */
  setMenus(menus: readonly SimulatedMenu[]): void
  /** Register or update this app's own OS tray icon on demand; pass `null` to unregister. */
  setTray(tray: SimulatedAppTray | null): void
  /** Update the window's OS title (shown in taskbar / app menu). */
  setTitle(title: string): void
  /** Show or hide the simulated OS window controls (traffic lights / caption buttons) for frameless auto-hide chrome. */
  setWindowControlsVisible(visible: boolean): void
  /** Show an OS-styled native notification banner. */
  notify(notification: SimulatedNotification): void
  focusWindow(): void
  minimizeWindow(): void
  toggleMaximizeWindow(): void
  closeWindow(): void
  quitApp(): void
}

export interface SimulatedAppDescriptor {
  readonly id: string
  readonly name: string
  /** Inline SVG string used as fallback icon. */
  readonly iconSvg: string
  /** Optional native GPU vector icon painter for razor-sharp Dock & notification rendering. */
  readonly drawIcon?: (canvas: CanvasContext, rect: Readonly<Bounds>) => void
  readonly defaultSize: Readonly<Size>
  readonly minSize?: Readonly<Size>
  /** Reserved title-bar band height in CSS pixels. Defaults to 44. */
  readonly titleBarHeight?: number
  /** Enable transparent WebGPU surface + frosted OS vibrancy backdrop blur behind translucent regions. */
  readonly translucent?: boolean
  /** What happens when the user closes the window. `"hide"` keeps the mounted scene alive for instant reopen. Defaults to `"destroy"`. */
  readonly closeBehavior?: "destroy" | "hide"
  /** Whether closing the window quits the app. Defaults to `"platform"` (keep running on macOS, quit on Windows/Linux). */
  readonly quitOnLastWindowClosed?: boolean | "platform"
  /** Optional `defineShaderPaint()` shaders registered with the window's GPU renderer. */
  readonly shaders?: readonly PaintShader[]
  /** WebGL2 programs covering `shaders`. Defaults to the built-in programs, which have no custom paints. */
  readonly webgl2?: () => Promise<WebGL2Shaders>
  /** Render the Sunglint application view inside its floating compositor window. */
  render(host: SimulatedAppHost): Child
}

export interface SimulatedTrayAppHost {
  /** Active simulated OS platform (`"macos" | "windows" | "linux"`). */
  readonly platform: ReadonlySignal<DesktopPlatform>
  /** Active light/dark theme mode. */
  readonly themeMode: ReadonlySignal<SimulatorThemeMode>
  /** Update compact live status text next to the tray icon (e.g. `"32%"`). */
  setStatusText(text: string): void
  /** Show an OS-styled native notification banner. */
  notify(notification: SimulatedNotification): void
  /** Dismiss the tray popover window. */
  closePopover(): void
}

export interface SimulatedTrayAppDescriptor {
  readonly id: string
  readonly name: string
  readonly tooltip?: string
  /** Inline SVG string fallback for the tray icon. */
  readonly iconSvg: string
  /** Optional native GPU vector icon painter for the tray icon. */
  readonly drawIcon?: (canvas: CanvasContext, size: Readonly<Size>, color: PaintColor) => void
  /** Dimensions of the floating Sunglint tray popover. */
  readonly popoverSize: Readonly<Size>
  /** Enable transparent WebGPU surface + frosted OS vibrancy backdrop blur behind the tray popover. */
  readonly translucent?: boolean
  /** Optional lightweight badge subscription active even before the tray popover is opened. */
  subscribeBadge?(onChange: (text: string) => void): () => void
  /** Render the Sunglint tray popover application inside the desktop compositor. */
  render(host: SimulatedTrayAppHost): Child
}

export interface DesktopSimulatorTelemetry {
  readonly backend: string
  readonly fps: number
}

export interface DesktopSimulatorOptions {
  readonly platform?: DesktopPlatform
  readonly theme?: SimulatorThemeMode
  /** Single-threaded `sunglint-scene-core.wasm` asset URL/bytes shared across simulator surfaces. */
  readonly sceneWasm?: SceneWasmSource | false
  readonly apps: readonly SimulatedAppDescriptor[]
  /** Standalone Sunglint tray popover apps shown in the OS menu bar / taskbar tray. */
  readonly trayApps?: readonly SimulatedTrayAppDescriptor[]
  /** App IDs to launch immediately on boot. Defaults to the first app. */
  readonly initialOpenApps?: readonly string[]
  readonly onPlatformChange?: (platform: DesktopPlatform) => void
  readonly onFullscreenChange?: (fullscreen: boolean) => void
  readonly onTelemetry?: (telemetry: DesktopSimulatorTelemetry) => void
  readonly onError?: (appId: string, error: unknown) => void
}

export interface DesktopSimulatorHandle {
  getPlatform(): DesktopPlatform
  setPlatform(platform: DesktopPlatform): void
  setTheme(mode: SimulatorThemeMode): void
  isFullscreen(): boolean
  setFullscreen(enabled: boolean): Promise<void>
  toggleFullscreen(): Promise<void>
  openApp(appId: string): void
  openTrayApp(trayAppId: string): void
  notify(notification: SimulatedNotification, appName?: string): void
  dispose(): void
}
