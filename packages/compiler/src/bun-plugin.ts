import { readFileSync } from "node:fs"
import { compileSolidTsx, type SolidCompileOptions } from "./solid-compiler.ts"

export interface BunSolidPluginOptions extends SolidCompileOptions {
  filter?: RegExp
  /** Rewrite a module's source before the Setup-once compile, for example to lower Tailwind classes. Return undefined to leave it. */
  preTransform?(source: string, path: string): string | undefined
}

/**
 * Create a Bun runtime/test plugin that compiles Setup-once Sunglint `.tsx` modules on load.
 * Files that name another `@jsxImportSource` (or match `requireRuntimeImport` without importing `runtimeModule`) pass through untouched.
 */
export function createSunglintSolidPlugin(options: BunSolidPluginOptions = {}) {
  const filter = options.filter ?? /\.tsx$/
  return {
    name: "sunglint-solid-jsx",
    setup(build: {
      onLoad(
        opts: { filter: RegExp },
        cb: (args: { path: string }) => { contents: string; loader: "ts" | "tsx" } | undefined,
      ): void
    }) {
      build.onLoad({ filter }, args => {
        const original = readFileSync(args.path, "utf8")
        const loader = args.path.endsWith("x") ? "tsx" : "ts"
        if (/[\\/]node_modules[\\/]/.test(args.path)) return { contents: original, loader }
        const source = options.preTransform?.(original, args.path) ?? original
        if (loader === "ts" && !source.includes("useStore")) return { contents: source, loader }
        const compiled = compileSolidTsx(source, args.path, options)
        if (!compiled) return { contents: source, loader }
        return { contents: compiled.code, loader: "ts" }
      })
    },
  }
}

const registeredSymbol = Symbol.for("sunglint.solid.bunPluginRegistered")

interface BunPluginGlobal {
  Bun?: { plugin(p: unknown): void }
  [registeredSymbol]?: boolean
}

/** Report whether the Setup-once Sunglint Bun plugin is already registered in this isolate. */
export function isSunglintSolidPluginRegistered(): boolean {
  return Boolean((globalThis as BunPluginGlobal)[registeredSymbol])
}

/**
 * Register the Setup-once Sunglint JSX plugin on the active Bun isolate (idempotent).
 * Returns `true` when registered on this call, or `false` if already registered or outside Bun.
 */
export function registerSunglintSolidPlugin(options: BunSolidPluginOptions = {}): boolean {
  const runtime = globalThis as BunPluginGlobal
  if (!runtime.Bun?.plugin || runtime[registeredSymbol]) return false
  runtime[registeredSymbol] = true
  runtime.Bun.plugin(createSunglintSolidPlugin(options))
  return true
}

/** Stock Tailwind lowering followed by the Setup-once compiler, shared by builds and the Bun preload. */
export async function createSunglintBuildPlugin(prepare?: (source: string, path: string) => string) {
  const { getDefaultTailwindCompiler, transformTailwindTsx } = await import("@sunglint/tailwind/browser")
  const compiler = await getDefaultTailwindCompiler()
  return createSunglintSolidPlugin({
    filter: /\.[cm]?tsx?$/,
    preTransform(source, path) {
      const input = prepare?.(source, path) ?? source
      return transformTailwindTsx(input, { compiler, extension: path.endsWith("x") ? "tsx" : "ts" }) ?? input
    },
  })
}

/** Idempotently register the full Tailwind + Setup-once build plugin on the active Bun isolate. */
export async function registerSunglintBuildPlugin(prepare?: (source: string, path: string) => string): Promise<boolean> {
  const runtime = globalThis as BunPluginGlobal
  if (!runtime.Bun?.plugin || runtime[registeredSymbol]) return false
  const plugin = await createSunglintBuildPlugin(prepare)
  if (runtime[registeredSymbol]) return false
  runtime[registeredSymbol] = true
  runtime.Bun.plugin(plugin)
  return true
}
