import { normalizePath, type Plugin } from "vite"
import { sunglintTailwindDefaults } from "@sunglint/tailwind/vite"
import { compileSolidTsx, type SolidCompileOptions } from "./solid-compiler.ts"

export interface SunglintSolidViteOptions extends SolidCompileOptions {
  /** Limit compilation to matching file paths. Defaults to all non-node_modules `.tsx` files (including workspace packages). */
  include?: RegExp
}

/**
 * First-class Vite plugin for Setup-once Sunglint TSX.
 * Runs in both dev (`serve`) and `build` (web + desktop), and compiles workspace `.tsx` libraries as well.
 */
export function sunglintSolidCompiler(options: SunglintSolidViteOptions = {}): Plugin[] {
  const filter = options.include && new RegExp(options.include)
  let duplicate = false
  const plugin: Plugin = {
    name: "sunglint-solid-compiler",
    enforce: "pre",
    config() {
      // Pre-bundling would move `@sunglint/ui` away from the WASM file it loads by relative URL.
      // Its CommonJS dependencies still need pre-bundling.
      return {
        optimizeDeps: {
          exclude: ["@sunglint/ui"],
          include: ["@sunglint/ui > bidi-js", "@sunglint/ui > saxes", "@sunglint/ui > svg-pathdata"],
        },
      }
    },
    configResolved(config) {
      // An application can list the plugin itself while its tooling appends another: only the first one compiles.
      duplicate = config.plugins.find(candidate => candidate.name === plugin.name) !== plugin
    },
    transform(source, id) {
      if (duplicate) return
      const filename = normalizePath(id.split("?", 1)[0])
      const isTsx = filename.endsWith(".tsx")
      const isTs = !isTsx && filename.endsWith(".ts") && !filename.endsWith(".d.ts")
      if ((!isTsx && !isTs) || filename.includes("/node_modules/")) return
      if (isTs && !source.includes("useStore")) return
      if (filter) {
        filter.lastIndex = 0
        if (!filter.test(filename)) return
      }
      const result = compileSolidTsx(source, filename, options)
      if (!result) return
      return { code: result.code, map: result.map }
    },
  }
  return [sunglintTailwindDefaults(), plugin]
}
