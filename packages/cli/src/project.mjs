import { createHash } from "node:crypto"
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join, posix, relative, resolve, sep } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { resolve as resolveImport } from "import-meta-resolve"
import { build } from "vite"
import { normalizeIconConfig } from "./icon.mjs"
import { normalizePluginSpec } from "./plugins.mjs"

function discoverDependencyPlugins(root, manifest) {
  const deps = Object.keys({ ...manifest.dependencies, ...manifest.optionalDependencies })
  if (deps.length === 0) return []
  const require = createRequire(join(root, "package.json"))
  const found = []
  for (const dep of deps) {
    let pkgJsonPath
    try {
      pkgJsonPath = require.resolve(`${dep}/package.json`)
    } catch {
      continue
    }
    if (!existsSync(pkgJsonPath)) continue
    let depManifest
    try {
      depManifest = JSON.parse(readFileSync(pkgJsonPath, "utf8"))
    } catch {
      continue
    }
    const depConfig = depManifest.sunglint
    if (!depConfig) continue
    const entries = [
      ...(depConfig.plugin ? [depConfig.plugin] : []),
      ...(Array.isArray(depConfig.plugins) ? depConfig.plugins : []),
    ]
    const depDir = dirname(pkgJsonPath)
    for (const entry of entries) found.push(normalizePluginSpec(entry, depDir))
  }
  return found
}

function collectPlugins(root, manifest, config) {
  const byName = new Map()
  const add = (plugin) => {
    const existing = byName.get(plugin.name)
    if (existing && existing.manifest !== plugin.manifest) {
      throw new Error(`Duplicate Sunglint plugin name "${plugin.name}" (${existing.manifest} vs ${plugin.manifest}).`)
    }
    byName.set(plugin.name, plugin)
  }
  for (const plugin of discoverDependencyPlugins(root, manifest)) add(plugin)
  for (const raw of config.plugins ?? []) add(normalizePluginSpec(raw, root))
  return [...byName.values()]
}

export function projectAt(root) {
  root = resolve(root)
  const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
  const config = manifest.sunglint ?? {}
  const name = config.name ?? manifest.name?.split("/").at(-1) ?? "sunglint"
  const executable = config.executable ?? name
  const version = typeof manifest.version === "string" && manifest.version.trim() ? manifest.version.trim() : "0.0.0"
  for (const value of [name, executable]) {
    if (!/^[a-z0-9][a-z0-9._-]*$/i.test(value)) throw new Error(`Invalid sunglint product name "${value}".`)
  }
  const outDir = resolve(root, config.outDir ?? "dist")
  const shaders = config.shaders && Object.fromEntries(
    ["source", "bindings", "manifest"].map(key => [key, resolve(root, config.shaders[key])]),
  )
  const plugins = collectPlugins(root, manifest, config)
  const icon = normalizeIconConfig(config.icon, root)
  const microphoneUsageDescription = config.microphoneUsageDescription
  if (microphoneUsageDescription !== undefined &&
      (typeof microphoneUsageDescription !== "string" || !microphoneUsageDescription.trim())) {
    throw new Error('"sunglint.microphoneUsageDescription" must describe why the app uses the microphone.')
  }
  const updater = config.updater ? {
    endpoints: Array.isArray(config.updater.endpoints) ? config.updater.endpoints : [],
    pubkey: typeof config.updater.pubkey === "string" ? config.updater.pubkey : "",
    channel: typeof config.updater.channel === "string" ? config.updater.channel : "stable",
  } : undefined
  return {
    root, name, executable, version, outDir, buildDir: join(outDir, ".native-build"),
    shaders, plugins, icon, updater, microphoneUsageDescription,
  }
}

/** The name that desktops know the application by. */
export function applicationIdentifier(project, development = false) {
  return `dev.sunglint.${project.name.toLowerCase().replaceAll("_", "-")}${development ? ".dev" : ""}`
}

export function resolveProjectImport(specifier, root) {
  return fileURLToPath(resolveImport(specifier, pathToFileURL(join(root, "package.json")).href))
}

export function withNative(project) {
  return {
    ...project,
    native: dirname(dirname(resolveProjectImport("@sunglint/native/app", project.root))),
    ui: dirname(dirname(resolveProjectImport("@sunglint/ui", project.root))),
  }
}

export function filesIn(dir, include) {
  return readdirSync(dir, { withFileTypes: true }).flatMap(file => {
    const path = join(dir, file.name)
    if (file.isDirectory() && file.name !== "target" && file.name !== "node_modules") return filesIn(path, include)
    return file.isFile() && include(file.name) ? [path] : []
  }).sort()
}

export function fingerprint(root, files) {
  const hash = createHash("sha256")
  for (const file of files) {
    const path = relative(root, file).split(sep).join("/")
    const content = readFileSync(file, "utf8").replace(/\r\n/g, "\n")
    hash.update(JSON.stringify([path, content]))
  }
  return hash.digest("hex")
}

export function desktopBundleFiles(root, output, publicAssets = []) {
  const chunks = Object.values(output).filter(file => file.type === "chunk")
  const codeFiles = chunks.map(chunk => chunk.fileName).sort()
  const scripts = new Set(codeFiles)
  const references = new Set(publicAssets)
  for (const chunk of chunks) {
    if (chunk.sourcemapFileName) scripts.add(chunk.sourcemapFileName)
    for (const file of chunk.viteMetadata?.importedAssets ?? []) references.add(file)
    for (const file of chunk.viteMetadata?.importedCss ?? []) references.add(file)
  }
  const assets = readdirSync(root, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => relative(root, join(entry.parentPath, entry.name)).split(sep).join("/"))
    .filter(file => !scripts.has(file))
    .sort()
  const requiredAssets = assets.filter(file => references.has(file))
  return { root, scripts: [...scripts], assets, requiredAssets }
}

export function desktopBundle(root, output, publicAssets = []) {
  const files = desktopBundleFiles(root, output, publicAssets)
  const chunks = Object.values(output).filter(file => file.type === "chunk").map(file => join(root, file.fileName)).sort()
  return { ...files, content: fingerprint(root, chunks) }
}

export function copyDesktopBundle(bundle, destination, initialBundle = bundle) {
  const initialAssets = new Set(initialBundle.assets)
  const missing = bundle.requiredAssets.find(name => !initialAssets.has(name))
  if (missing) throw new Error(`New desktop asset "${missing}" requires a new development session.`)
  const collision = bundle.scripts.find(name => initialAssets.has(name))
  if (collision) throw new Error(`Desktop script "${collision}" conflicts with a session asset. Start a new development session.`)
  for (const [root, files] of [[bundle.root, bundle.scripts], [initialBundle.root, initialBundle.assets]]) {
    for (const file of files) {
      const target = join(destination, file)
      mkdirSync(dirname(target), { recursive: true })
      copyFileSync(join(root, file), target)
    }
  }
}

export function shaderInputs(project) {
  const shaders = project.shaders
  if (!shaders) return []
  return [...filesIn(shaders.source, name => name.endsWith(".wgsl")), shaders.manifest]
}

export async function buildApplication(options) {
  const { sunglintSolidCompiler } = await import("@sunglint/compiler/vite")
  return build({
    ...options,
    // Vite appends inline plugins after the application's configured plugins, so a configured sunglintTailwind()
    // lowers class names first. An application that lists sunglintSolidCompiler() itself keeps its own instance.
    plugins: [...(options.plugins ?? []), sunglintSolidCompiler()],
  })
}

export const embeddedDesktopPackages = ["@sunglint/ui", "@sunglint/native", "@sunglint/tailwind"]
export const embeddedDesktopImports = [
  ...embeddedDesktopPackages, "@sunglint/ui/*", "@sunglint/native/*",
  "@sunglint/tailwind/colors", "@sunglint/tailwind/roles", "@sunglint/tailwind/runtime",
]

export function desktopViteOptions(project, mode, outDir, onPublicAsset) {
  const packaged = mode === "native-package"
  return {
    root: project.root,
    mode,
    ...(packaged ? { define: { __SUNGLINT_PACKAGED__: "true" }, ssr: { noExternal: true } } : {}),
    build: {
      outDir, emptyOutDir: true, emitAssets: true, minify: false,
      rolldownOptions: packaged ? {
        external: id => embeddedDesktopImports.some(name => name.endsWith("/*") ? id.startsWith(name.slice(0, -1)) : id === name),
        output: { chunkFileNames: "[name]-[hash].js" },
      } : {
        // The Worker and each application generation share the same UI runtime.
        external: [/^@sunglint\/(?:native|ui)(\/|$)/],
        output: { codeSplitting: false },
      },
    },
    experimental: {
      renderBuiltUrl(filename, { hostId, hostType, type }) {
        if (hostType !== "js") return
        if (type === "public") {
          onPublicAsset?.(filename.split(/[?#]/, 1)[0])
          if (!packaged) return
        }
        const relative = posix.relative(posix.dirname(hostId), filename)
        const encodeUrlPath = value => {
          if (type === "public") {
            const [, path, suffix] = value.match(/^([^?#]*)(.*)$/)
            return path.split("/").map(encodeURIComponent).join("/") + suffix
          }
          return value.split("/").map(encodeURIComponent).join("/")
        }
        return {
          runtime: packaged
            ? `new URL(${JSON.stringify(encodeUrlPath(filename))}, globalThis.__sunglintAppUrl ?? import.meta.url).href`
            : `new URL(${JSON.stringify(encodeUrlPath(relative))}, import.meta.url).href`,
        }
      },
    },
  }
}
