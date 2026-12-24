import { readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { isMainThread } from "node:worker_threads"
import { loadApplication, type Applications } from "@sunglint/ui/application"
import { setDevelopmentAddonDirectory } from "./gpu/addon"
import { desktopView, runNativeApp, type DesktopApplication } from "./app"
import type { createApplication } from "./platform/application"
import { setDevelopmentAppInfo, type AppInfo } from "./platform/app-info"

interface Launch {
  application: string
  native: string
  control: string
  appInfo?: AppInfo
}

type Request = { revision: number; action: "reload"; application: string } | { revision: number; action: "quit" }

async function loadDesktop(path: string): Promise<DesktopApplication> {
  const module = await import(pathToFileURL(path).href) as { default: Applications<"desktop", DesktopApplication> }
  return loadApplication(module.default, "desktop")
}

export async function runDevelopmentApplication(entry: string, launch: Launch): Promise<void> {
  setDevelopmentAddonDirectory(launch.native)
  if (launch.appInfo) setDevelopmentAppInfo(launch.appInfo)
  const application = await loadDesktop(launch.application)
  if (isMainThread && await application.beforeLaunch?.() === false) return
  await runNativeApp(entry, application, () => desktopView(application),
    session => watchApplication(session, launch.control, application), true)
}

function watchApplication(session: ReturnType<typeof createApplication>, directory: string, initial: DesktopApplication): () => void {
  const requestFile = join(directory, "request.json")
  const replyFile = join(directory, "reply.json")
  let revision = 0
  let busy = false
  let disposed = false

  function reply(status: "ready" | "updated" | "error", message?: string): void {
    if (disposed) return
    const temporary = replyFile + ".tmp"
    writeFileSync(temporary, JSON.stringify({ revision, status, message }))
    renameSync(temporary, replyFile)
  }

  async function receive(request: Request): Promise<void> {
    if (request.action === "quit") {
      await session.app.quit()
      return
    }
    const next = await loadDesktop(request.application)
    if (disposed) return
    if (next.name !== initial.name || next.mainWindow !== initial.mainWindow ||
        (next.storageId ?? next.name) !== (initial.storageId ?? initial.name) ||
        (next.quitOnLastWindowClosed ?? true) !== (initial.quitOnLastWindowClosed ?? true)) {
      throw new Error("Desktop host settings are fixed for the development session.")
    }
    await session.update(desktopView(next))
    reply("updated")
  }

  reply("ready")
  const timer = setInterval(() => {
    if (busy || disposed) return
    let request: Request
    try { request = JSON.parse(readFileSync(requestFile, "utf8")) } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.error(error)
      return
    }
    if (request.revision <= revision) return
    revision = request.revision
    busy = true
    void receive(request).catch(error => reply("error", error instanceof Error ? error.stack ?? error.message : String(error)))
      .finally(() => { busy = false })
  }, 75)
  return () => {
    disposed = true
    clearInterval(timer)
  }
}
