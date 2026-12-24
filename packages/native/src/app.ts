import { writeFileSync, writeSync } from "node:fs"
import type { Session } from "node:inspector/promises"
import { inspect } from "node:util"
import { Worker, isMainThread, parentPort } from "node:worker_threads"
import type { Child } from "@sunglint/ui"
import { loadApplication, type Applications } from "@sunglint/ui/application"
import { loadWindowAddon, nativePlatform, type NativePlatform } from "./gpu/addon"
import { desktopIdentity } from "./platform/app-info"
import { createApplication, type NativeApp, type NativeAppOptions } from "./platform/application"
import { D3D12Presenter } from "./d3d12"
import { desktopView } from "./platform/declarations"
export { desktopView } from "./platform/declarations"
import { MetalPresenter } from "./metal"
import { acquireSingleInstance, type SingleInstanceLock } from "./platform/single-instance"
import { VulkanPresenter } from "./vulkan"

export type {
  NativeApp, NativeAppOptions, NativeNotificationOptions, QuitContext, QuitOptions, QuitReason, ReopenContext,
} from "./platform/application"
export {
  Application, TrayWindow, Window, useApp, useCommand, useWindow, type ApplicationProps, type AppMenuContext,
  type TrayWindowProps, type UseAppOptions, type UseWindowOptions, type WindowMenuContext, type WindowProps,
} from "./platform/declarations"
export type { CommandHandler, CommandOptions, NativeShortcut, NativeShortcutSource } from "./platform/commands"
export type {
  MenuSource, MenuStore, NativeMenu, NativeMenuItem, NativeWindow, OpenFileDialogOptions, SaveFileDialogOptions,
  WindowBackgroundMaterial, WindowTitleBarMetrics,
} from "./platform/desktop"
export {
  WindowControlsSpace, WindowDragRegion, WindowTitleBar,
  type WindowControlsSpaceProps, type WindowDragRegionProps, type WindowTitleBarProps,
} from "./platform/chrome"
export type { NativeShortcutContext, NativeWindowOptions, WindowCloseBehavior } from "./platform/window"

/** Prepares the application. Returns the root view factory, which runs once in the application's own scene. */
type Setup = (app: NativeApp) => void | (() => Child) | Promise<void | (() => Child)>
type ConnectSession = (session: ReturnType<typeof createApplication>) => () => void

export interface DesktopApplication extends NativeAppOptions {
  mainWindow: string
  createView(): Child
  /** Handle launch arguments on the main thread. Return false to exit before creating windows. */
  beforeLaunch?(): boolean | void | Promise<boolean | void>
}

export async function runDesktopApplication(applications: Applications<"desktop", DesktopApplication>, entry: string): Promise<void> {
  const application = await loadApplication(applications, "desktop")
  if (isMainThread && await application.beforeLaunch?.() === false) return
  await runNativeApp(entry, application, () => desktopView(application))
}

export async function runNativeApp(entry: string, options: NativeAppOptions, setup: Setup, connect?: ConnectSession, development = false): Promise<void> {
  const platform = nativePlatform()
  if (platform === undefined) throw new Error("The native application requires macOS, Windows or Linux.")
  await runApplication(platform, entry, options, setup, connect, development)
}

async function runApplication(platform: NativePlatform, entry: string, options: NativeAppOptions, setup: Setup, connect?: ConnectSession, development = false): Promise<void> {
  const addon = loadWindowAddon(platform)
  if (!isMainThread) {
    const profileFile = process.env.SUNGLINT_CPU_PROFILE
    const saveProfile = profileFile ? await startWorkerCpuProfile(profileFile) : undefined
    try {
      const useVulkan = platform === "linux"
        || process.env.SUNGLINT_GPU_BACKEND === "vulkan"
        || process.argv.includes("--vulkan")
        || process.argv.includes("--gpu=vulkan")
      const createPresenter = useVulkan
        ? (window: Pick<import("./platform/desktop").NativeWindow, "id">) => VulkanPresenter.createOnscreen(window)
        : platform === "windows"
          ? (window: Pick<import("./platform/desktop").NativeWindow, "id">, sidebarMaterial: boolean, overlayOutpaint?: boolean) =>
            D3D12Presenter.createOnscreen(window, sidebarMaterial, overlayOutpaint ? { layered: true } : undefined)
          : (window: Pick<import("./platform/desktop").NativeWindow, "id">) => MetalPresenter.createOnscreen(window)
      const session = createApplication(addon, options, createPresenter, development,
        () => !useVulkan && (platform === "macos" || D3D12Presenter.supportsSidebarMaterial()),
        development ? reportWindowError : undefined,
      )
      let subscribed = false
      let disconnect: (() => void) | undefined
      const onParentMessage = (message: unknown) => {
        if (message && typeof message === "object" && (message as { type?: string }).type === "reopen") {
          const argv = (message as { argv?: readonly string[] }).argv
          session.receive({ type: "reopen", hasVisibleWindows: session.hasVisibleWindows(), argv })
        }
      }
      try {
        addon.subscribeApp(session.receive)
        subscribed = true
        parentPort?.on("message", onParentMessage)
        parentPort?.postMessage("ready")
        const view = await setup(session.app)
        if (view) await session.mount(view)
        session.finishSetup()
        disconnect = connect?.(session)
        await session.stopped
      } catch (error) {
        if (subscribed) await session.app.quit({ force: true, reason: "programmatic" }).catch(() => {})
        throw error
      } finally {
        parentPort?.off("message", onParentMessage)
        disconnect?.()
        if (subscribed) addon.unsubscribeApp()
        addon.stopApp()
      }
    } finally {
      if (saveProfile) await saveProfile()
      exitAfterGrace()
    }
    return
  }

  const useSingleInstance = options.singleInstance === true
    || (platform === "windows" && options.singleInstance !== false && options.quitOnLastWindowClosed === false)
  let worker: Worker | undefined
  let instanceLock: SingleInstanceLock | undefined
  if (useSingleInstance) {
    const lockId = options.storageId ?? options.name
    instanceLock = await acquireSingleInstance(lockId, process.argv.slice(2), {
      onReopen(argv) {
        worker?.postMessage({ type: "reopen", argv })
      },
    })
    if (!instanceLock.primary) {
      exitAfterGrace()
      return
    }
  }

  if (platform === "linux") addon.initApp(options.name, ...desktopIdentity(options.name))
  else addon.initApp(options.name)
  try {
    const ui = worker = new Worker(new URL(import.meta.resolve(entry)), { argv: process.argv.slice(2) })
    const ready = new Promise<void>((resolve, reject) => {
      ui.once("message", message => {
        if (message === "ready") resolve()
        else reject(new Error("The native UI worker did not initialize."))
      })
      ui.once("error", reject)
      ui.once("exit", () => reject(new Error("The native UI worker exited during startup.")))
    })
    const finished = new Promise<void>((resolve, reject) => {
      ui.once("error", reject)
      ui.once("exit", code => code === 0 ? resolve() : reject(new Error(`The native UI worker exited with status ${code}.`)))
    })
    void finished.catch(() => {})
    await ready
    addon.runApp()
    await finished
  } catch (error) {
    addon.stopApp()
    if (worker && worker.threadId !== -1) await worker.terminate()
    throw error
  } finally {
    instanceLock?.close()
    exitAfterGrace()
  }
}

/** The worker's console goes through the main thread, which shows nothing until the native loop ends. */
function reportWindowError(error: unknown): void {
  writeSync(2, `${inspect(error)}\n[sunglint] This error closed a window. The next reload opens it again.\n`)
}

/** Below the 3 seconds `sunglint dev` waits before it kills the app. */
const EXIT_GRACE_MS = 1000

/**
 * End the calling thread once the app has quit, even if app code left a timer or socket open.
 *
 * Both threads need this: the main thread imports the app's modules too, to read its options. A thread
 * with nothing left to do ends before the deadline. The grace lets work nobody awaited, such as a file
 * write, finish.
 */
function exitAfterGrace(): void {
  // In a Worker, process.exit() ends only that Worker. Without an argument it keeps process.exitCode.
  setTimeout(() => process.exit(), EXIT_GRACE_MS).unref()
}

async function startWorkerCpuProfile(file: string): Promise<(() => Promise<void>) | undefined> {
  let session: Session | undefined
  try {
    const { Session } = await import("node:inspector/promises")
    const profiler = session = new Session()
    profiler.connect()
    await profiler.post("Profiler.enable")
    await profiler.post("Profiler.start")
    return async () => {
      try {
        const { profile } = await profiler.post("Profiler.stop")
        writeFileSync(file, JSON.stringify(profile), { flag: "wx", mode: 0o600 })
      } catch (error) {
        console.warn(`[sunglint] Could not save the Bun CPU profile to "${file}".`, error)
      } finally {
        profiler.disconnect()
      }
    }
  } catch (error) {
    session?.disconnect()
    console.warn("[sunglint] Could not start the Bun CPU profiler.", error)
  }
}
