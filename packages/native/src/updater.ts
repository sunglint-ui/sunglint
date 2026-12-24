import { execFile, spawn } from "node:child_process"
import { createHash, createPublicKey, verify } from "node:crypto"
import { accessSync, constants, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { basename, dirname, extname, join } from "node:path"
import { promisify } from "node:util"
import { getAppInfo, type AppInfo } from "./platform/app-info"
import { appDataDirectory } from "./platform/storage"
import { APPLY_UPDATE_FLAG, type ApplyUpdatePlan } from "./platform/update-apply"

declare const __SUNGLINT_PACKAGED__: boolean

export { getAppInfo, type AppInfo, type UpdaterConfig } from "./platform/app-info"

const execFileAsync = promisify(execFile)

export interface UpdatePlatformAsset {
  readonly url: string
  readonly sha256: string
  readonly signature: string
}

export interface UpdateManifest {
  readonly version: string
  readonly pubDate?: string
  readonly notes?: string
  readonly platforms: Readonly<Record<string, UpdatePlatformAsset | undefined>>
}

export interface UpdateDownloadProgress {
  readonly downloaded: number
  readonly total?: number
}

export interface StagedUpdate {
  readonly archivePath: string
  readonly stagingPath: string
  readonly stagingRoot: string
  readonly executable: string
}

export interface InstallUpdateOptions {
  /** Graceful application quit hook invoked immediately after spawning the detached updater helper. */
  readonly quit?: () => void | Promise<void>
  /** Whether to relaunch the updated application after replacement (defaults to true). */
  readonly relaunch?: boolean
  /** Spawn the updated executable directly on macOS instead of via `open -n` (useful in automated tests). */
  readonly directRelaunch?: boolean
  /** Arguments forwarded to the relaunched application. */
  readonly args?: readonly string[]
}

export interface AvailableUpdate {
  readonly version: string
  readonly currentVersion: string
  readonly notes: string
  readonly pubDate?: string
  readonly url: string
  readonly sha256: string
  readonly signature: string
  download(onProgress?: (progress: UpdateDownloadProgress) => void, signal?: AbortSignal): Promise<StagedUpdate>
  installAndRestart(options?: InstallUpdateOptions): Promise<void>
  /** Return a callback that spawns the staged replacement helper without quitting immediately. */
  prepareInstallOnQuit(options?: Omit<InstallUpdateOptions, "quit">): Promise<() => void>
}

export interface CreateUpdaterOptions {
  readonly endpoints?: readonly string[]
  readonly pubkey?: string
  readonly channel?: string
  readonly currentVersion?: string
  readonly platform?: AppInfo["platform"]
  readonly arch?: "x64" | "arm64"
  /** Directory for downloaded archives and staging (defaults to app data updates directory). */
  readonly stagingRoot?: string
  /** Override the installed bundle/directory path to replace (defaults to running packaged app). */
  readonly targetPath?: string
  /** Relative executable path inside targetPath (defaults to Contents/MacOS/<exe> on macOS or <exe>.exe on Windows). */
  readonly executable?: string
  /** Default graceful quit callback for installAndRestart(). */
  readonly quit?: () => void | Promise<void>
  /** Allow check() outside packaged builds (for testing or dev UI previews). */
  readonly allowDev?: boolean
  readonly fetch?: typeof globalThis.fetch
}

export interface Updater {
  readonly app: AppInfo
  check(signal?: AbortSignal): Promise<AvailableUpdate | null>
}

interface ParsedSemver {
  readonly core: [number, number, number]
  readonly prerelease: readonly (number | string)[]
}

function parseSemver(raw: string): ParsedSemver {
  const cleaned = raw.trim().replace(/^v/i, "").split("+")[0]
  const dash = cleaned.indexOf("-")
  const corePart = dash === -1 ? cleaned : cleaned.slice(0, dash)
  const prePart = dash === -1 ? "" : cleaned.slice(dash + 1)
  const parts = corePart.split(".").map(part => {
    if (!/^\d+$/.test(part)) throw new Error(`Invalid SemVer version "${raw}".`)
    return Number(part)
  })
  if (parts.length < 1 || parts.length > 3) throw new Error(`Invalid SemVer version "${raw}".`)
  const core: [number, number, number] = [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0]
  const prerelease = prePart
    ? prePart.split(".").map(id => (/^\d+$/.test(id) ? Number(id) : id))
    : []
  return { core, prerelease }
}

/** Compare two SemVer strings; returns > 0 when `a > b`, < 0 when `a < b`, 0 when equal. */
export function compareSemver(a: string, b: string): number {
  const left = parseSemver(a)
  const right = parseSemver(b)
  for (let i = 0; i < 3; i++) {
    if (left.core[i] !== right.core[i]) return left.core[i] - right.core[i]
  }
  if (left.prerelease.length === 0 && right.prerelease.length === 0) return 0
  if (left.prerelease.length === 0) return 1
  if (right.prerelease.length === 0) return -1
  const len = Math.max(left.prerelease.length, right.prerelease.length)
  for (let i = 0; i < len; i++) {
    const l = left.prerelease[i]
    const r = right.prerelease[i]
    if (l === undefined) return -1
    if (r === undefined) return 1
    if (l === r) continue
    if (typeof l === "number" && typeof r === "number") return l - r
    if (typeof l === "number") return -1
    if (typeof r === "number") return 1
    return l < r ? -1 : 1
  }
  return 0
}

function defaultUpdatesDirectory(appName: string): string {
  const slug = appName.toLowerCase().replace(/[^a-z0-9-]+/g, "-").slice(0, 48)
  const hash = createHash("sha256").update(appName).digest("hex").slice(0, 16)
  return join(appDataDirectory(), "sunglint", `${slug}-${hash}`, "updates")
}

function defaultInstallTarget(platform: AppInfo["platform"], executableName: string): {
  targetPath: string
  executable: string
} {
  const execDir = dirname(process.execPath)
  if (platform === "macos") {
    const contents = dirname(execDir)
    const bundle = dirname(contents)
    if (basename(execDir) === "MacOS" && basename(contents) === "Contents" && extname(bundle).toLowerCase() === ".app") {
      return {
        targetPath: bundle,
        executable: join("Contents", "MacOS", basename(process.execPath)),
      }
    }
    return { targetPath: execDir, executable: basename(process.execPath) }
  }
  const exe = platform === "linux" || executableName.endsWith(".exe") ? executableName : `${executableName}.exe`
  return { targetPath: execDir, executable: exe }
}

function expandEndpoint(template: string, vars: Record<string, string>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_, key: string) => encodeURIComponent(vars[key] ?? ""))
}

function loadEd25519PublicKey(raw: string) {
  const trimmed = raw.trim()
  if (trimmed.startsWith("-----BEGIN")) return createPublicKey(trimmed)
  return createPublicKey({ key: Buffer.from(trimmed, "base64"), format: "der", type: "spki" })
}

export function verifyUpdateSignature(bytes: Uint8Array, expectedSha256: string, signatureBase64: string, pubkey: string): boolean {
  const actual = createHash("sha256").update(bytes).digest("hex")
  if (actual !== expectedSha256.toLowerCase()) return false
  const key = loadEd25519PublicKey(pubkey)
  return verify(null, Buffer.from(actual, "utf8"), key, Buffer.from(signatureBase64, "base64"))
}

async function extractArchive(archivePath: string, destination: string, archiveName: string): Promise<void> {
  mkdirSync(destination, { recursive: true })
  const lower = archiveName.toLowerCase()
  if (lower.endsWith(".tar.gz") || lower.endsWith(".tgz")) {
    await execFileAsync("tar", ["-xzf", archivePath, "-C", destination])
    return
  }
  if (lower.endsWith(".zip")) {
    if (process.platform === "win32") {
      await execFileAsync("tar", ["-xf", archivePath, "-C", destination])
    } else {
      await execFileAsync("unzip", ["-q", archivePath, "-d", destination])
    }
    return
  }
  throw new Error(`Unsupported update archive format: ${archiveName}`)
}

function locateExtractedRoot(extractDir: string, platform: AppInfo["platform"], relativeExecutable: string): string {
  if (existsSync(join(extractDir, relativeExecutable))) return extractDir
  const entries = readdirSync(extractDir, { withFileTypes: true }).filter(entry => entry.isDirectory())
  if (platform === "macos") {
    const appBundle = entries.find(entry => entry.name.toLowerCase().endsWith(".app"))
    if (appBundle) {
      const candidate = join(extractDir, appBundle.name)
      if (existsSync(join(candidate, relativeExecutable))) return candidate
    }
  }
  for (const entry of entries) {
    const candidate = join(extractDir, entry.name)
    if (existsSync(join(candidate, relativeExecutable))) return candidate
  }
  throw new Error(`Extracted update archive does not contain expected executable "${relativeExecutable}".`)
}

function validateTargetWritable(targetPath: string, platform: AppInfo["platform"]): void {
  if (platform === "macos" && targetPath.includes("/AppTranslocation/")) {
    throw new Error(
      "Cannot auto-update while running from macOS App Translocation. Move the application to /Applications first.",
    )
  }
  const checkDir = platform === "macos" ? dirname(targetPath) : targetPath
  try {
    accessSync(checkDir, constants.W_OK)
  } catch (cause) {
    throw new Error(`Installation directory is not writable: ${checkDir}`, { cause })
  }
}

/** Create an application updater backed by static JSON manifests and Ed25519 archive verification. */
export function createUpdater(options: CreateUpdaterOptions = {}): Updater {
  const app = getAppInfo()
  const platform = options.platform ?? app.platform
  const arch = options.arch ?? app.arch
  const currentVersion = options.currentVersion ?? app.version
  const endpoints = options.endpoints ?? app.updater?.endpoints ?? []
  const pubkey = options.pubkey ?? app.updater?.pubkey ?? ""
  const channel = options.channel ?? app.updater?.channel ?? "stable"
  const fetchFn = options.fetch ?? globalThis.fetch
  const packaged = typeof __SUNGLINT_PACKAGED__ !== "undefined" && __SUNGLINT_PACKAGED__
  const defaults = defaultInstallTarget(platform, app.executable)
  const targetPath = options.targetPath ?? defaults.targetPath
  const executable = options.executable ?? defaults.executable
  const updatesBaseDir = options.stagingRoot ?? defaultUpdatesDirectory(app.name)

  return {
    app,
    async check(signal?: AbortSignal): Promise<AvailableUpdate | null> {
      if (!packaged && !options.allowDev) return null
      if (endpoints.length === 0) return null
      if (!pubkey) throw new Error("Updater public key (sunglint.updater.pubkey) is not configured.")

      const vars = { target: platform, arch, current_version: currentVersion, channel }
      let manifest: UpdateManifest | undefined
      let lastError: unknown
      for (const template of endpoints) {
        const endpoint = expandEndpoint(template, vars)
        try {
          const response = await fetchFn(endpoint, { signal })
          if (!response.ok) throw new Error(`Update manifest request failed (${response.status}): ${endpoint}`)
          manifest = await response.json() as UpdateManifest
          break
        } catch (error) {
          lastError = error
          if (signal?.aborted) throw error
        }
      }
      if (!manifest) throw lastError instanceof Error ? lastError : new Error("Failed to fetch update manifest.")
      if (compareSemver(manifest.version, currentVersion) <= 0) return null

      const platformKey = `${platform}-${arch}`
      const asset = manifest.platforms?.[platformKey]
      if (!asset?.url || !asset.sha256 || !asset.signature) return null

      let stagedPromise: Promise<StagedUpdate> | undefined

      const download = (onProgress?: (progress: UpdateDownloadProgress) => void, downloadSignal?: AbortSignal): Promise<StagedUpdate> => {
        if (stagedPromise) return stagedPromise
        stagedPromise = (async () => {
          const versionSlug = manifest.version.replace(/[^a-z0-9._-]+/gi, "_")
          const stagingRoot = join(updatesBaseDir, `${versionSlug}-${Date.now()}`)
          mkdirSync(stagingRoot, { recursive: true })
          try {
            const response = await fetchFn(asset.url, { signal: downloadSignal })
            if (!response.ok) throw new Error(`Update download failed (${response.status}): ${asset.url}`)
            const totalHeader = response.headers.get("content-length")
            const total = totalHeader && /^\d+$/.test(totalHeader) ? Number(totalHeader) : undefined
            let bytes: Uint8Array
            if (response.body) {
              const reader = response.body.getReader()
              const chunks: Uint8Array[] = []
              let downloaded = 0
              while (true) {
                const { done, value } = await reader.read()
                if (done) break
                chunks.push(value)
                downloaded += value.byteLength
                onProgress?.({ downloaded, total })
              }
              bytes = new Uint8Array(downloaded)
              let offset = 0
              for (const chunk of chunks) {
                bytes.set(chunk, offset)
                offset += chunk.byteLength
              }
            } else {
              bytes = new Uint8Array(await response.arrayBuffer())
              onProgress?.({ downloaded: bytes.byteLength, total: bytes.byteLength })
            }

            if (!verifyUpdateSignature(bytes, asset.sha256, asset.signature, pubkey)) {
              throw new Error(`Update signature or SHA-256 verification failed for version ${manifest.version}.`)
            }

            const urlPath = new URL(asset.url).pathname
            const archiveName = basename(urlPath) || (platform === "windows" ? "update.zip" : "update.tar.gz")
            const archivePath = join(stagingRoot, archiveName)
            writeFileSync(archivePath, bytes)

            const extractDir = join(stagingRoot, "extracted")
            await extractArchive(archivePath, extractDir, archiveName)
            const stagingPath = locateExtractedRoot(extractDir, platform, executable)
            const appDir = platform === "macos"
              ? join(stagingPath, "Contents", "Resources", "app")
              : join(stagingPath, "app")
            if (!existsSync(join(appDir, "app-info.json")) && !existsSync(join(appDir, "main.js"))) {
              throw new Error(`Extracted update is missing application bundle metadata: ${join(appDir, "app-info.json")}`)
            }
            return { archivePath, stagingPath, stagingRoot, executable }
          } catch (error) {
            stagedPromise = undefined
            try { rmSync(stagingRoot, { recursive: true, force: true }) } catch {}
            throw error
          }
        })()
        return stagedPromise
      }

      const prepareInstallOnQuit = async (installOptions: Omit<InstallUpdateOptions, "quit"> = {}): Promise<() => void> => {
        validateTargetWritable(targetPath, platform)
        const staged = await download()
        const planPath = join(staged.stagingRoot, "apply-plan.json")
        const plan: ApplyUpdatePlan = {
          pid: process.pid,
          platform,
          targetPath,
          stagingPath: staged.stagingPath,
          stagingRoot: staged.stagingRoot,
          executable: staged.executable,
          relaunch: installOptions.relaunch ?? true,
          directRelaunch: installOptions.directRelaunch,
          args: installOptions.args,
        }
        writeFileSync(planPath, JSON.stringify(plan, null, 2))
        const helperExecutable = join(staged.stagingPath, staged.executable)
        let launched = false
        return () => {
          if (launched) return
          launched = true
          const child = spawn(helperExecutable, [APPLY_UPDATE_FLAG, planPath], {
            detached: true,
            stdio: "ignore",
          })
          child.unref()
        }
      }

      const installAndRestart = async (installOptions: InstallUpdateOptions = {}): Promise<void> => {
        const trigger = await prepareInstallOnQuit(installOptions)
        trigger()
        const quit = installOptions.quit ?? options.quit
        if (quit) {
          await quit()
        } else {
          process.exit(0)
        }
      }

      return {
        version: manifest.version,
        currentVersion,
        notes: manifest.notes ?? "",
        pubDate: manifest.pubDate,
        url: asset.url,
        sha256: asset.sha256,
        signature: asset.signature,
        download,
        installAndRestart,
        prepareInstallOnQuit,
      }
    },
  }
}
