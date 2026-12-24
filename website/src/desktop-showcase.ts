import type { SceneWasmSource } from "@sunglint/web"
import {
  createDesktopSimulator,
  type DesktopPlatform,
  type DesktopSimulatorHandle,
  type DesktopSimulatorTelemetry,
  type SimulatorThemeMode,
} from "./desktop-simulator"
import { createMarkdownDesktopApp } from "@sunglint/example-markdown/web"
import { createTimeSeriesDesktopApp } from "@sunglint/example-chart/web"
import { createGanttDesktopApp } from "@sunglint/example-gantt/web"
import { createPlayerDesktopApp } from "@sunglint/example-player/web"
import { createShaderStudioDesktopApp } from "@sunglint/example-shader-studio/web"
import { createSystemMonitorTrayApp } from "@sunglint/example-sysmon/web"

export type { DesktopPlatform, DesktopSimulatorHandle, DesktopSimulatorTelemetry, SimulatorThemeMode }

const DEFAULT_SCENE_WASM_URL: URL | undefined =
  typeof window !== "undefined" && typeof import.meta?.url === "string"
    ? new URL(/* @vite-ignore */ "./sunglint-scene-core.wasm", import.meta.url)
    : undefined

export interface MountDesktopShowcaseOptions {
  readonly platform?: DesktopPlatform
  readonly sceneWasm?: SceneWasmSource | false
  readonly onPlatformChange?: (platform: DesktopPlatform) => void
  readonly onFullscreenChange?: (fullscreen: boolean) => void
  readonly onTelemetry?: (telemetry: DesktopSimulatorTelemetry) => void
  readonly onError?: (error: unknown) => void
}

function readPageThemeMode(): SimulatorThemeMode {
  const mode = document.documentElement.dataset.theme
  if (mode === "light" || mode === "dark") return mode
  return window.matchMedia?.("(prefers-color-scheme: light)").matches ? "light" : "dark"
}

function detectInitialPlatform(): DesktopPlatform {
  if (typeof navigator === "undefined") return "macos"
  const ua = navigator.userAgent.toLowerCase()
  if (ua.includes("win")) return "windows"
  if (ua.includes("linux") && !ua.includes("android")) return "linux"
  return "macos"
}

/** Boot the multi-window desktop showcase hosting Sunglint's golden example apps. */
export function mountDesktopShowcase(
  container: HTMLElement,
  options: MountDesktopShowcaseOptions = {},
): DesktopSimulatorHandle {
  const simulator = createDesktopSimulator(container, {
    platform: options.platform ?? detectInitialPlatform(),
    theme: readPageThemeMode(),
    sceneWasm: options.sceneWasm ?? DEFAULT_SCENE_WASM_URL,
    apps: [
      createMarkdownDesktopApp(),
      createTimeSeriesDesktopApp(),
      createGanttDesktopApp(),
      createPlayerDesktopApp(),
      createShaderStudioDesktopApp(),
    ],
    trayApps: [createSystemMonitorTrayApp()],
    initialOpenApps: ["markdown"],
    onPlatformChange: options.onPlatformChange,
    onFullscreenChange: options.onFullscreenChange,
    onTelemetry: options.onTelemetry,
    onError: (_appId, error) => options.onError?.(error),
  })

  const observer = new MutationObserver(() => {
    simulator.setTheme(readPageThemeMode())
  })
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme"],
  })

  return {
    ...simulator,
    dispose() {
      observer.disconnect()
      simulator.dispose()
    },
  }
}
