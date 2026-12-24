import { existsSync } from "node:fs"
import { join } from "node:path"
import { isMainThread } from "node:worker_threads"
import { getDevelopmentAddonDirectory } from "./gpu/addon"
import { loadNodeAddon } from "./platform/load-addon"
import { packagePaths } from "./platform/package-paths"

declare const __SUNGLINT_PACKAGED__: boolean

const pluginNamePattern = /^[a-z0-9][a-z0-9_-]*$/i

/** Current Sunglint native plugin protocol ABI version expected on `__sunglintPluginAbi`. */
export const SUNGLINT_PLUGIN_ABI_VERSION = 1

export type PluginThreadAffinity = "any" | "worker-only" | "main-only"

export interface PluginBudgetViolation {
  readonly plugin: string
  readonly method: string
  readonly durationMs: number
  readonly budgetMs: number
}

export interface NativePluginOptions {
  /** Override the directory containing compiled `plugin-<name>.node` binaries (useful in tests). */
  readonly directory?: string
  /** Expected plugin ABI protocol version (defaults to `SUNGLINT_PLUGIN_ABI_VERSION`). */
  readonly expectedAbi?: number
  /** Allow loading legacy plugins built without `__sunglintPluginAbi` metadata. Defaults to `false`. */
  readonly allowLegacyUnversioned?: boolean
  /** Override detected runtime thread (`"main"` or `"worker"`), primarily for deterministic tests. */
  readonly threadContext?: "main" | "worker"
  /** Optional per-call synchronous FFI duration budget in milliseconds (e.g. `4`). */
  readonly syncBudgetMs?: number
  /** Handler invoked whenever a synchronous plugin method call exceeds `syncBudgetMs`. */
  readonly onBudgetExceeded?: (violation: PluginBudgetViolation) => void
}

/** Return the canonical addon filename for a declared Sunglint native plugin. */
export function pluginFilename(name: string): string {
  if (!pluginNamePattern.test(name)) {
    throw new Error(`Invalid Sunglint native plugin name "${name}".`)
  }
  return `plugin-${name}.node`
}

/** Resolve the full path to a compiled native plugin binary, or undefined if unavailable. */
export function resolveNativePlugin(name: string, options?: NativePluginOptions): string | undefined {
  const file = pluginFilename(name)
  const candidates: string[] = []
  if (options?.directory) candidates.push(join(options.directory, file))
  if (typeof process !== "undefined" && process.env?.SUNGLINT_PLUGIN_DIR) {
    candidates.push(join(process.env.SUNGLINT_PLUGIN_DIR, file))
  }
  if (typeof __SUNGLINT_PACKAGED__ !== "undefined" && __SUNGLINT_PACKAGED__) {
    candidates.push(join(packagePaths(process.execPath).native, file))
  } else {
    const devDir = getDevelopmentAddonDirectory()
    if (devDir) candidates.push(join(devDir, file))
  }
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  return undefined
}

/** Report whether a declared native plugin binary is available in the current runtime. */
export function hasNativePlugin(name: string, options?: NativePluginOptions): boolean {
  return resolveNativePlugin(name, options) !== undefined
}

/** Validate plugin ABI version and thread-affinity metadata before exposing methods to application code. */
export function validatePluginExports(
  name: string,
  exports: Record<string, unknown>,
  options?: Pick<NativePluginOptions, "expectedAbi" | "allowLegacyUnversioned" | "threadContext">,
): { readonly abi: number | undefined; readonly affinity: PluginThreadAffinity } {
  const expectedAbi = options?.expectedAbi ?? SUNGLINT_PLUGIN_ABI_VERSION
  const rawAbi = exports.__sunglintPluginAbi
  if (rawAbi === undefined) {
    if (!options?.allowLegacyUnversioned) {
      throw new Error(
        `Native plugin "${name}" is missing required __sunglintPluginAbi metadata (expected ABI v${expectedAbi}). ` +
        `Rebuild it against sunglint-plugin-sdk.`,
      )
    }
  } else if (typeof rawAbi !== "number" || !Number.isInteger(rawAbi) || rawAbi !== expectedAbi) {
    throw new Error(
      `Native plugin "${name}" ABI mismatch: got ${String(rawAbi)}, expected ${expectedAbi}.`,
    )
  }

  const rawAffinity = exports.__sunglintPluginAffinity
  const affinity: PluginThreadAffinity = rawAffinity === undefined ? "any" : rawAffinity as PluginThreadAffinity
  if (affinity !== "any" && affinity !== "worker-only" && affinity !== "main-only") {
    throw new Error(`Native plugin "${name}" declared invalid thread affinity "${String(rawAffinity)}".`)
  }

  const thread = options?.threadContext ?? (isMainThread ? "main" : "worker")
  if (affinity === "worker-only" && thread === "main") {
    throw new Error(`Native plugin "${name}" is worker-only and cannot be loaded on the main thread.`)
  }
  if (affinity === "main-only" && thread === "worker") {
    throw new Error(`Native plugin "${name}" is main-only and cannot be loaded on the UI worker thread.`)
  }
  return { abi: typeof rawAbi === "number" ? rawAbi : undefined, affinity }
}

/** Wrap exported functions with a lightweight synchronous FFI budget monitor when enabled. */
export function wrapPluginSyncBudget<T extends Record<string, unknown>>(
  name: string,
  exports: T,
  budgetMs: number,
  onBudgetExceeded?: (violation: PluginBudgetViolation) => void,
): T {
  const report = onBudgetExceeded ?? (v => {
    console.warn(`[sunglint:plugin] Synchronous call ${v.plugin}.${v.method}() took ${v.durationMs.toFixed(2)}ms (budget ${v.budgetMs}ms).`)
  })
  // Native Node-API methods defined via `napi_define_properties` are non-enumerable and non-configurable;
  // iterate `Object.getOwnPropertyNames` into a fresh wrapper object so every native export is preserved.
  const wrapped: Record<string, unknown> = {}
  for (const key of Object.getOwnPropertyNames(exports)) {
    const value = exports[key]
    if (typeof value !== "function" || key.startsWith("__sunglintPlugin")) {
      wrapped[key] = value
      continue
    }
    wrapped[key] = function (this: unknown, ...args: unknown[]) {
      const start = performance.now()
      try {
        return (value as (...a: unknown[]) => unknown).apply(exports, args)
      } finally {
        const durationMs = performance.now() - start
        if (durationMs > budgetMs) {
          report({ plugin: name, method: key, durationMs, budgetMs })
        }
      }
    }
  }
  return wrapped as T
}

function resolveSyncBudgetMs(options?: NativePluginOptions): number | undefined {
  if (options?.syncBudgetMs !== undefined) {
    return Number.isFinite(options.syncBudgetMs) && options.syncBudgetMs >= 0 ? options.syncBudgetMs : undefined
  }
  const envVal = typeof process !== "undefined" ? process.env?.SUNGLINT_PLUGIN_SYNC_BUDGET_MS : undefined
  if (!envVal) return undefined
  const parsed = Number(envVal)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined
}

/** Load a custom Rust Node-API plugin packaged alongside the Sunglint desktop application. */
export function loadNativePlugin<T extends Record<string, unknown> = Record<string, unknown>>(
  name: string,
  options?: NativePluginOptions,
): T {
  const path = resolveNativePlugin(name, options)
  if (!path) {
    throw new Error(
      `Native plugin "${name}" (${pluginFilename(name)}) was not found. ` +
      `Declare it under "sunglint.plugins" in package.json and build with sunglint dev/build, ` +
      `or set SUNGLINT_PLUGIN_DIR for unit tests.`,
    )
  }
  let loaded: T
  try {
    loaded = loadNodeAddon<T>(path)
  } catch (cause) {
    throw new Error(`Failed to load native plugin "${name}" from ${path}.`, { cause })
  }
  validatePluginExports(name, loaded, options)
  const budgetMs = resolveSyncBudgetMs(options)
  if (budgetMs !== undefined) {
    return wrapPluginSyncBudget(name, loaded, budgetMs, options?.onBudgetExceeded)
  }
  return loaded
}
