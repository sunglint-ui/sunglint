import { existsSync, readFileSync } from "node:fs"
import { basename, dirname, extname, join, resolve } from "node:path"
import { nativePlatform } from "../gpu/addon"
import { packagePaths } from "./package-paths"

declare const __SUNGLINT_PACKAGED__: boolean

export interface UpdaterConfig {
  readonly endpoints: readonly string[]
  readonly pubkey: string
  readonly channel?: string
}

export interface AppInfo {
  readonly name: string
  readonly executable: string
  readonly version: string
  readonly platform: "macos" | "windows" | "linux"
  readonly arch: "x64" | "arm64"
  readonly plugins: readonly string[]
  readonly updater?: UpdaterConfig
  /** Linux: the name of the application's desktop entry, without its extension. */
  readonly identifier?: string
  /** Linux: a PNG, relative to the executable. */
  readonly icon?: string
}

let developmentAppInfo: AppInfo | undefined
let cachedPackagedAppInfo: AppInfo | undefined

export function setDevelopmentAppInfo(info: AppInfo): void {
  developmentAppInfo = info
}

function currentPlatform(): AppInfo["platform"] {
  return nativePlatform() ?? "macos"
}

function currentArch(): "x64" | "arm64" {
  return process.arch === "arm64" ? "arm64" : "x64"
}

/** Return metadata about the running desktop application (version, target, plugins, updater config). */
export function getAppInfo(): AppInfo {
  if (typeof __SUNGLINT_PACKAGED__ !== "undefined" && __SUNGLINT_PACKAGED__) {
    if (!cachedPackagedAppInfo) {
      const infoPath = join(packagePaths(process.execPath).app, "app-info.json")
      if (existsSync(infoPath)) {
        cachedPackagedAppInfo = JSON.parse(readFileSync(infoPath, "utf8")) as AppInfo
      } else {
        cachedPackagedAppInfo = {
          name: basename(process.execPath, extname(process.execPath)),
          executable: basename(process.execPath),
          version: "0.0.0",
          platform: currentPlatform(),
          arch: currentArch(),
          plugins: [],
        }
      }
    }
    return cachedPackagedAppInfo
  }
  if (developmentAppInfo) return developmentAppInfo
  return {
    name: "sunglint",
    executable: basename(process.execPath),
    version: "0.0.0",
    platform: currentPlatform(),
    arch: currentArch(),
    plugins: [],
  }
}

/**
 * The id and icon by which a Linux desktop knows the application. Its dock finds the icon of a window, and its
 * notification settings those of an application, through a desktop entry of the same name.
 */
export function desktopIdentity(name: string): [id: string, icon: string] {
  const { identifier = name, icon } = getAppInfo()
  return [identifier, icon ? resolve(dirname(process.execPath), icon) : ""]
}
