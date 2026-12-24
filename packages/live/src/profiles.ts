import * as sunglintComponents from "@sunglint/components"
import * as lucideModule from "lucide"
import * as sunglintTailwind from "@sunglint/tailwind"
import * as sunglintTailwindRuntime from "@sunglint/tailwind/runtime"
import type { TailwindCompiler } from "@sunglint/tailwind/browser"
import { loadTailwindBrowser, transformTailwindTsxLoaded } from "./tailwind-loader.ts"
import * as sunglint from "@sunglint/ui"
import * as sunglintCompilerRuntime from "@sunglint/ui/compiler-runtime"
import { componentTable } from "./component-table.ts"
import {
  compileLiveTsx,
  createSnippetGuard,
  type CompileLiveOptions,
  type LiveDiagnostic,
  type LiveModuleResolver,
  type SnippetGuard,
} from "@sunglint/compiler/browser"

export type LiveProfile = "generative" | "docs"

/**
 * Application-shell and desktop-grade exports stripped from `@sunglint/ui` in the `generative` profile.
 * These remain available to full standalone applications via `@sunglint/ui` (and its `App` namespace).
 */
export const APP_ONLY_UI_EXPORTS: ReadonlySet<string> = new Set([
  "App",
  "RouteView",
  "createRouter",
  "TitleBar",
  "WindowControlsSpace",
  "WindowDragRegion",
  "useSafeArea",
  "useAppStorage",
  "useSceneStorage",
  "useClipboard",
  "defineShaderPaint",
  "defineBackdropShader",
  "registerEffect",
  "defineCustomPass",
  "CustomPassContext",
  "useCustomPassHost",
  "useGpuDevice",
  // These reach the host's own players and scopes, past the policies a live view sets on its content.
  "useVideoHost",
  "getOwner",
  "runWithOwner",
])

function isNamespace(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && (value as { [Symbol.toStringTag]?: unknown })[Symbol.toStringTag] === "Module"
}

/** A frozen copy without `omitted`, at every level a namespace repeats an export. */
function filterModule(source: Record<string, unknown>, omitted: ReadonlySet<string>): Record<string, unknown> {
  const out: Record<string, unknown> = Object.create(null)
  for (const key of Object.keys(source)) {
    if (omitted.has(key)) continue
    const value = source[key]
    out[key] = isNamespace(value) ? filterModule(value, omitted) : value
  }
  return Object.freeze(out)
}

const generativeUiModule = filterModule(sunglint as unknown as Record<string, unknown>, APP_ONLY_UI_EXPORTS)
const fullUiModule = sunglint as unknown as Record<string, unknown>
const compilerRuntimeModule = sunglintCompilerRuntime as unknown as Record<string, unknown>
const componentsModule = sunglintComponents as unknown as Record<string, unknown>
const tailwindModule = sunglintTailwind as unknown as Record<string, unknown>
const tailwindRuntimeModule = sunglintTailwindRuntime as unknown as Record<string, unknown>

export interface LiveRegistryOptions {
  /** Capability profile: `"generative"` strips app/desktop APIs and enables strict sandboxing; `"docs"` exposes full web UI APIs. Defaults to `"generative"`. */
  readonly profile?: LiveProfile
  /** Additional host-provided virtual modules (for example `{ "@sunglint/host": { data, emitAction } }`). */
  readonly hostModules?: Readonly<Record<string, Record<string, unknown>>>
  /** Override sandbox mode (defaults to `"strict"` for `"generative"`, `"none"` for `"docs"`). */
  readonly sandbox?: "none" | "strict"
  /** Origins that images and videos may load from (for example `https://images.example.com`). Defaults to none. */
  readonly resourceOrigins?: readonly string[]
  /** Longest uninterrupted run of strict code in milliseconds before it is stopped. Defaults to `1000`. */
  readonly budgetMs?: number
  /** Enable synchronous Tailwind compilation (`class`, `classList`, `cn`, `cva`). Defaults to `true`. */
  readonly tailwind?: boolean
  /** A compiler prepared with the app's Tailwind stylesheet via `prepareTailwindCompiler()`. */
  readonly tailwindCompiler?: TailwindCompiler
  /** Root font size in px for rem conversion. Defaults to the compiler's root font size, or `16`. */
  readonly rootFontSize?: number
}

export interface LiveRegistry {
  readonly profile: LiveProfile
  readonly sandbox: "none" | "strict"
  readonly tailwind: boolean
  readonly tailwindCompiler?: TailwindCompiler
  readonly rootFontSize: number
  readonly resourceOrigins: readonly string[]
  readonly budgetMs?: number
  readonly allowedImports: ReadonlySet<string>
  readonly resolve: LiveModuleResolver
}

/** Prepare an optional Tailwind compiler before the registry is used for synchronous compilation. */
export async function createLiveRegistry(options: LiveRegistryOptions = {}): Promise<LiveRegistry> {
  if (options.tailwind === false) return makeLiveRegistry({ ...options, tailwindCompiler: undefined })
  const mod = await loadTailwindBrowser()
  const tailwindCompiler = options.tailwindCompiler ?? await mod.getDefaultTailwindCompiler()
  return makeLiveRegistry({ ...options, tailwindCompiler })
}

/** @internal Build the virtual modules independently of compiler preparation. */
export function makeLiveRegistry(options: LiveRegistryOptions): LiveRegistry {
  const profile = options.profile ?? "generative"
  const sandbox = options.sandbox ?? (profile === "generative" ? "strict" : "none")
  const tailwind = options.tailwind ?? true
  const { tailwindCompiler } = options
  const rootFontSize = options.rootFontSize ?? tailwindCompiler?.rootFontSize ?? 16

  const modules: Record<string, Record<string, unknown>> = Object.create(null)
  modules["@sunglint/ui"] = profile === "generative" ? generativeUiModule : fullUiModule
  modules["@sunglint/ui/compiler-runtime"] = compilerRuntimeModule
  modules["@sunglint/components"] = componentsModule
  modules["@sunglint/tailwind"] = tailwindModule
  modules["lucide"] = lucideModule as unknown as Record<string, unknown>
  if (tailwind) {
    modules["@sunglint/tailwind/runtime"] = tailwindRuntimeModule
  }
  if (options.hostModules) {
    for (const [specifier, mod] of Object.entries(options.hostModules)) {
      modules[specifier] = mod
    }
  }

  const allowedImports = new Set<string>(Object.keys(modules))
  return {
    profile,
    sandbox,
    tailwind,
    tailwindCompiler,
    rootFontSize,
    resourceOrigins: options.resourceOrigins ?? [],
    budgetMs: options.budgetMs,
    allowedImports,
    resolve: specifier => modules[specifier],
  }
}

export interface CompileSnippetOptions extends LiveRegistryOptions {
  readonly filename?: string
  readonly allowBareJsx?: boolean
  readonly registry?: LiveRegistry
  /** Runs strict code. Defaults to a guard that passes every error on to its caller. */
  readonly guard?: SnippetGuard
}

export type CompiledSnippet =
  | {
      readonly ok: true
      readonly code: string
      readonly imports: readonly string[]
      readonly exportNames: readonly string[]
      readonly exports: Readonly<Record<string, unknown>>
      readonly component: (props: Record<string, unknown>) => unknown
      readonly componentName?: string
      /** Parts of the snippet that are ignored. The rest still renders. */
      readonly warnings: readonly LiveDiagnostic[]
      /** Owns the snippet's timers. Dispose it when the component is gone. */
      readonly guard: SnippetGuard
    }
  | {
      readonly ok: false
      readonly diagnostics: readonly LiveDiagnostic[]
    }

/**
 * Synchronously compile and evaluate a Sunglint TSX snippet (with optional Tailwind classes) under a capability profile.
 */
export function compileLiveSnippet(source: string, options: CompileSnippetOptions = {}): CompiledSnippet {
  const registry = options.registry ?? makeLiveRegistry(options)
  const compileOptions: CompileLiveOptions = {
    filename: options.filename ?? "snippet.tsx",
    sandbox: registry.sandbox,
    allowedImports: registry.allowedImports,
    modules: registry.resolve,
    withheld: registry.profile === "generative" ? APP_ONLY_UI_EXPORTS : undefined,
    components: componentTable,
    allowBareJsx: options.allowBareJsx ?? true,
    preTransform: registry.tailwind && (source.includes("@sunglint/tailwind") || /\bclass(?:List)?\s*=/.test(source))
      ? code => transformTailwindTsxLoaded(code, { compiler: registry.tailwindCompiler, rootFontSize: registry.rootFontSize })
      : undefined,
  }

  const compiled = compileLiveTsx(source, compileOptions)
  if (!compiled.ok) return compiled

  const guard = options.guard ?? createSnippetGuard({ budgetMs: registry.budgetMs })
  const evaluated = compiled.evaluate(registry.resolve, guard)
  if (!evaluated.ok) {
    guard.dispose()
    return { ok: false, diagnostics: [evaluated.diagnostic] }
  }
  if (!evaluated.component) {
    guard.dispose()
    return {
      ok: false,
      diagnostics: [{
        stage: "compile",
        message: "Snippet did not export a renderable Sunglint component (export default or export function ComponentName).",
      }],
    }
  }

  return {
    ok: true,
    code: compiled.code,
    imports: compiled.imports,
    exportNames: compiled.exportNames,
    exports: evaluated.exports,
    component: evaluated.component,
    componentName: evaluated.componentName,
    warnings: compiled.warnings,
    guard,
  }
}

export interface LiveFenceConfig {
  readonly live: boolean
  readonly lang?: string
  readonly mode?: "preview" | "split" | "code"
  readonly profile?: LiveProfile
  readonly height?: number
  readonly minHeight?: number
  readonly maxHeight?: number
  readonly title?: string
  readonly padding?: number
}

const liveLanguages = new Set(["sunglint", "sunglint-tsx"])
const liveCapableLanguages = new Set(["tsx", "jsx", "typescript", "ts", ...liveLanguages])

/** Parse Markdown fenced code header (`lang` + `meta`, e.g. `tsx live height=220 mode=split title="Demo"`). */
export function parseLiveFenceMeta(lang?: string, meta?: string): LiveFenceConfig {
  const normalizedLang = lang?.trim().toLowerCase() || undefined
  const tokens: string[] = []
  if (meta) {
    const pattern = /([A-Za-z_][\w-]*)(?:=(?:"([^"]*)"|'([^']*)'|(\S+)))?/g
    let match: RegExpExecArray | null
    while ((match = pattern.exec(meta))) {
      tokens.push(match[0])
    }
  }

  let live = normalizedLang !== undefined && liveLanguages.has(normalizedLang)
  let mode: LiveFenceConfig["mode"]
  let profile: LiveProfile | undefined
  let height: number | undefined
  let minHeight: number | undefined
  let maxHeight: number | undefined
  let title: string | undefined
  let padding: number | undefined

  if (meta) {
    const pattern = /([A-Za-z_][\w-]*)(?:=(?:"([^"]*)"|'([^']*)'|(\S+)))?/g
    let match: RegExpExecArray | null
    while ((match = pattern.exec(meta))) {
      const key = match[1].toLowerCase()
      const value = match[2] ?? match[3] ?? match[4]
      if (key === "live" || key === "preview" || key === "runnable") {
        if (!normalizedLang || liveCapableLanguages.has(normalizedLang)) live = true
      } else if (key === "mode" && (value === "preview" || value === "split" || value === "code")) {
        mode = value
      } else if (key === "profile" && (value === "generative" || value === "docs")) {
        profile = value
      } else if (key === "height" && value !== undefined) {
        const n = Number(value)
        if (Number.isFinite(n) && n > 0) height = n
      } else if ((key === "minheight" || key === "min-height") && value !== undefined) {
        const n = Number(value)
        if (Number.isFinite(n) && n > 0) minHeight = n
      } else if ((key === "maxheight" || key === "max-height") && value !== undefined) {
        const n = Number(value)
        if (Number.isFinite(n) && n > 0) maxHeight = n
      } else if (key === "padding" && value !== undefined) {
        const n = Number(value)
        if (Number.isFinite(n) && n >= 0) padding = n
      } else if (key === "title" && value !== undefined) {
        title = value
      }
    }
  }

  return { live, lang: normalizedLang, mode, profile, height, minHeight, maxHeight, title, padding }
}
