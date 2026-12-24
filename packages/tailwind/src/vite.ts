import { readFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { dirname, resolve } from "node:path"
import { normalizePath, type Plugin } from "vite"
import { createCompiler, type TailwindCompiler } from "./compiler.ts"
import { hasTailwindSyntax, tailwindPackage, TailwindTransformError, transformTailwind } from "./transform.ts"

export interface SunglintTailwindOptions {
  theme?: string
  rootFontSize?: number
}

const defaultPluginName = "sunglint-tailwind-default"

export function sunglintTailwind(options: SunglintTailwindOptions = {}): Plugin {
  return tailwindPlugin(tailwindPackage, options)
}

/** Used by the Setup-once Vite plugin when the application has no explicit Tailwind configuration. */
export function sunglintTailwindDefaults(): Plugin {
  return tailwindPlugin(defaultPluginName, {})
}

function tailwindPlugin(name: string, { theme, rootFontSize = 16 }: SunglintTailwindOptions): Plugin {
  if (!Number.isFinite(rootFontSize) || rootFontSize <= 0) throw new Error("rootFontSize must be a positive number.")
  const req = createRequire(import.meta.url)
  const defaults = req.resolve("tailwindcss/theme.css")
  const builtinThemePath = new URL("../theme.css", import.meta.url)
  const modulesWithStyles = new Set<string>()
  const watchedThemeFiles = new Set<string>()
  let inactive = false
  let themePath: string | undefined
  let compiler: Promise<TailwindCompiler> | undefined

  const plugin: Plugin = {
    name,
    enforce: "pre",
    configResolved(config) {
      const configured = config.plugins.find(candidate => candidate.name === tailwindPackage)
        ?? config.plugins.find(candidate => candidate.name === defaultPluginName)
      inactive = configured !== plugin
      themePath = !inactive && theme ? normalizePath(resolve(config.root, theme)) : undefined
      watchedThemeFiles.clear()
      if (themePath) watchedThemeFiles.add(themePath)
      compiler = undefined
      modulesWithStyles.clear()
    },
    buildStart() {
      for (const file of watchedThemeFiles) this.addWatchFile(file)
    },
    watchChange(id) {
      if (watchedThemeFiles.has(normalizePath(id))) compiler = undefined
    },
    hotUpdate({ file, timestamp }) {
      if (!watchedThemeFiles.has(normalizePath(file))) return
      compiler = undefined
      const graph = this.environment.moduleGraph
      return [...modulesWithStyles].flatMap(id => {
        const module = graph.getModuleById(id)
        if (!module) return []
        graph.invalidateModule(module, undefined, timestamp, true)
        return [module]
      })
    },
    transform: {
      order: "pre",
      async handler(code, id) {
        if (inactive) return
        const extension = /\.([cm]?[jt]sx?)$/.exec(id.split("?", 1)[0])?.[1]
        if (!extension || !hasTailwindSyntax(code)) {
          modulesWithStyles.delete(id)
          return
        }
        // Watch failures too so adding a missing theme variable can repair a failed transform.
        modulesWithStyles.add(id)
        for (const file of watchedThemeFiles) this.addWatchFile(file)
        compiler ??= Promise.all([
          readFile(defaults, "utf8"),
          readFile(builtinThemePath, "utf8"),
          themePath ? readFile(themePath, "utf8") : "",
        ]).then(([defaultCss, baseThemeCss, themeCss]) => createCompiler(defaultCss, themeCss, rootFontSize, {
          themeFile: themePath,
          baseThemeCss,
          resolveImport: async (specifier, fromFile) => {
            const targetPath = specifier.startsWith(".") || specifier.startsWith("/")
              ? normalizePath(resolve(fromFile ? dirname(fromFile) : process.cwd(), specifier))
              : normalizePath(createRequire(fromFile ?? import.meta.url).resolve(specifier))
            watchedThemeFiles.add(targetPath)
            this.addWatchFile(targetPath)
            return { css: await readFile(targetPath, "utf8"), file: targetPath }
          },
        }))
        try {
          const result = transformTailwind(code, await compiler, { extension, warn: (message, pos) => this.warn(message, pos) })
          if (!result?.usesStyles) modulesWithStyles.delete(id)
          if (result) {
            return {
              code: result.source.toString(),
              map: result.source.generateMap({ source: id, includeContent: true, hires: true }),
            }
          }
        } catch (error) {
          if (error instanceof TailwindTransformError) this.error(error.message, error.pos)
          throw error
        }
      },
    },
  }
  return plugin
}
