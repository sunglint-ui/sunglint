import { createHash } from "node:crypto"
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs"
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path"
import { sunglintApplications, selectApplicationTarget } from "@sunglint/ui/vite"
import { buildApplication, desktopBundleFiles, desktopViteOptions, embeddedDesktopImports } from "./project.mjs"

export function desktopBuildOptions({ bundler, fromBundle, aot = false }) {
  if (bundler && !["vite", "bun"].includes(bundler)) throw new Error(`Unknown desktop bundler "${bundler}".`)
  if (bundler && fromBundle) throw new Error("Choose either --bundler for source or --from-bundle for compiled JavaScript.")
  return { bundler: fromBundle ? undefined : bundler ?? "bun", fromBundle, aot }
}

function directoryFiles(root, skip = new Set()) {
  const files = []
  function visit(directory) {
    for (const item of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, item.name)
      if (skip.has(path)) continue
      if (item.isDirectory()) visit(path)
      else if (item.isFile()) files.push(relative(root, path))
      else throw new Error(`Expected a regular file or directory in the desktop bundle: ${path}`)
    }
  }
  visit(root)
  return files.sort()
}

export function copyBundleFiles(root, files, destination) {
  for (const name of files) {
    const target = join(destination, name)
    if (existsSync(target)) throw new Error(`Desktop bundle file "${name}" collides with another packaged file.`)
    mkdirSync(dirname(target), { recursive: true })
    copyFileSync(join(root, name), target)
  }
}

function containsPath(directory, file) {
  const path = relative(directory, file)
  return !isAbsolute(path) && path !== ".." && !path.startsWith(".." + sep)
}

function prebuiltBundle(project, input, destination) {
  const path = realpathSync(resolve(project.root, input))
  if (destination && existsSync(destination) && containsPath(realpathSync(destination), path)) {
    throw new Error(`The input ${path} is inside the native product that this build would replace.`)
  }
  const stat = statSync(path)
  if (!stat.isDirectory()) {
    if (!stat.isFile() || !/\.[cm]?js$/i.test(path)) throw new Error("--from-bundle expects compiled .js, .mjs or .cjs.")
    return { root: dirname(path), entry: path, files: [] }
  }
  const entries = ["main.js", "main.mjs", "main.cjs"].filter(name => existsSync(join(path, name)))
  if (entries.length !== 1) throw new Error(`Expected one main.js, main.mjs or main.cjs in ${path}.`)
  if (containsPath(path, realpathSync(project.root))) {
    throw new Error("Pass a dedicated bundle directory, or pass the JavaScript entry file.")
  }
  const skip = new Set()
  if (existsSync(project.buildDir)) skip.add(realpathSync(project.buildDir))
  const outDir = existsSync(project.outDir) ? realpathSync(project.outDir) : undefined
  // The conventional JS output (dist) can also be the destination of a previous native build.
  if (outDir && containsPath(path, outDir)) {
    for (const os of ["macos", "windows", "linux"]) for (const arch of ["arm64", "x64"]) {
      const stem = join(outDir, `${project.name}-${os}-${arch}`)
      for (const suffix of [".app", "", ".tar.gz", ".zip", ".update.json"]) skip.add(stem + suffix)
    }
  }
  return { root: path, entry: join(path, entries[0]), files: directoryFiles(path, skip) }
}

async function viteBundle(project, root) {
  // A configured application plugin or explicit Vite input keeps control of the entry.
  const defaults = sunglintApplications("desktop")
  const fallback = { ...defaults, name: "sunglint-default-desktop-entry", apply(config) {
    return !config.plugins?.flat(Infinity).some(plugin => plugin?.name === defaults.name) &&
      !config.build?.rolldownOptions?.input && !config.build?.rollupOptions?.input && !config.build?.ssr
  } }
  const result = await buildApplication({ ...desktopViteOptions(project, "native-package", root), plugins: [fallback] })
  const output = (Array.isArray(result) ? result : [result]).flatMap(build => build.output)
  const entries = output.filter(item => item.type === "chunk" && item.isEntry)
  const main = entries.find(item => item.name === "main") ?? (entries.length === 1 && entries[0])
  if (!main) throw new Error("The Vite desktop build must produce an application entry.")
  const { assets, scripts } = desktopBundleFiles(root, output)
  // Additional entries (for example workers) can share any of the emitted chunks.
  const files = entries.length > 1 ? [...assets, ...scripts.filter(name => name !== main.fileName)] : assets
  return { root, entry: join(root, main.fileName), files }
}

async function bunBundle(project, root) {
  const found = ["main.tsx", "main.ts"].map(file => join(project.root, "src", file)).find(existsSync)
  if (!found) {
    throw new Error(`Expected src/main.tsx (or src/main.ts) in ${project.root}. Add an application registry or pass --bundler vite.`)
  }
  const entry = realpathSync(found)
  const { createSunglintBuildPlugin } = await import("@sunglint/compiler/bun")
  const compiler = await createSunglintBuildPlugin((source, file) =>
    file === entry ? selectApplicationTarget(source, file, "desktop") : source)
  const publicDir = join(project.root, "public")
  mkdirSync(root, { recursive: true })
  if (existsSync(publicDir)) copyBundleFiles(publicDir, directoryFiles(publicDir), root)
  const assets = {
    name: "sunglint-desktop-assets",
    setup(builder) {
      builder.onResolve({ filter: /\?url(?:&no-inline)?$/ }, args => {
        const file = args.path.split("?")[0]
        return { path: file.startsWith("/") ? join(publicDir, file) : resolve(dirname(args.importer), file), namespace: "sunglint-asset" }
      })
      builder.onLoad({ filter: /.*/, namespace: "sunglint-asset" }, ({ path }) => {
        const bytes = readFileSync(path)
        const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 16)
        const name = `assets/${basename(path, extname(path))}-${hash}${extname(path)}`
        const target = join(root, name)
        mkdirSync(dirname(target), { recursive: true })
        if (existsSync(target) && !readFileSync(target).equals(bytes)) throw new Error(`Conflicting desktop asset: ${name}`)
        writeFileSync(target, bytes)
        const encoded = name.split("/").map(encodeURIComponent).join("/")
        return { loader: "js", contents: `export default new URL(${JSON.stringify(encoded)}, globalThis.__sunglintAppUrl).href` }
      })
    },
  }
  const result = await Bun.build({
    entrypoints: [entry], target: "node", format: "esm", splitting: true,
    naming: { entry: "main.js", chunk: "chunks/[name]-[hash].[ext]", asset: "assets/[name]-[hash].[ext]" },
    external: embeddedDesktopImports, plugins: [assets, compiler],
    define: { __SUNGLINT_PACKAGED__: "true" },
  })
  if (!result.success) throw new AggregateError(result.logs, "Could not compile the desktop application with Bun.")
  const scripts = new Set()
  for (const artifact of result.outputs) {
    const name = artifact.path.replace(/^\.\//, "")
    const target = join(root, name)
    if (existsSync(target)) throw new Error(`Desktop output collides with a public file: ${name}`)
    await Bun.write(target, artifact)
    if (artifact.kind === "entry-point" || artifact.kind === "chunk") scripts.add(name)
  }
  return { root, entry: join(root, "main.js"), files: directoryFiles(root).filter(name => !scripts.has(name)) }
}

export async function prepareDesktopBundle(project, root, options, destination) {
  if (options.fromBundle) return prebuiltBundle(project, options.fromBundle, destination)
  return options.bundler === "vite" ? viteBundle(project, root) : bunBundle(project, root)
}
