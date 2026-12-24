import { join } from "node:path"
import { pathToFileURL } from "node:url"
import type { Applications } from "@sunglint/ui/application"
import type { DesktopApplication } from "./app"
import { packagePaths } from "./platform/package-paths"
import { APPLY_UPDATE_FLAG, applyStagedUpdate, cleanupUpdateArgv } from "./platform/update-apply"

/**
 * Boot a packaged desktop executable. `loadApp` gets the URL of `<app>/main.js`, next to which the resources of the
 * application are. Every thread of the application starts here again, from `workerEntry`.
 */
export async function startPackagedRuntime(
  loadApp: (appUrl: string) => Promise<{ default?: Applications<"desktop", DesktopApplication> }>,
  workerEntry: string,
): Promise<void> {
  const applyIndex = process.argv.indexOf(APPLY_UPDATE_FLAG)
  if (applyIndex !== -1 && process.argv[applyIndex + 1]) {
    await applyStagedUpdate(process.argv[applyIndex + 1])
    process.exit(0)
  }

  cleanupUpdateArgv(process.argv)

  const entry = join(packagePaths(process.execPath).app, "main.js")
  const appUrl = pathToFileURL(entry).href
  ;(globalThis as { __sunglintAppUrl?: string }).__sunglintAppUrl = appUrl
  process.argv.splice(0, 2, process.execPath, entry)
  const [{ runDesktopApplication }, { default: applications }] = await Promise.all([import("./app"), loadApp(appUrl)])
  if (applications?.desktop) await runDesktopApplication(applications, workerEntry)
}
