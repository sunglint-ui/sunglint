import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { dirname, join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { createSunglintSolidPlugin } from "../packages/compiler/src/bun-plugin.ts"
import { getDefaultTailwindCompiler, transformTailwindTsx } from "../packages/tailwind/src/browser.ts"

const repoRoot = resolve(fileURLToPath(new URL("..", import.meta.url)))

interface PackageBuildSpec {
  readonly dir: string
  readonly outDir: string
  readonly target: "browser" | "node" | "bun"
  readonly compileTsx?: boolean
  readonly pureJs?: boolean
  readonly licenses?: Readonly<Record<string, string>>
}

const PUBLIC_PACKAGES: readonly PackageBuildSpec[] = [
  { dir: "packages/ui", outDir: "dist", target: "browser" },
  { dir: "packages/tailwind", outDir: "dist", target: "node" },
  { dir: "packages/compiler", outDir: "dist", target: "node" },
  { dir: "packages/components", outDir: "dist", target: "browser", compileTsx: true },
  { dir: "packages/web", outDir: "dist", target: "browser" },
  { dir: "packages/testing", outDir: "dist", target: "bun" },
  { dir: "packages/native", outDir: "lib", target: "bun" },
  { dir: "packages/live", outDir: "dist", target: "browser", compileTsx: true },
  { dir: "packages/cli", outDir: "src", target: "bun", pureJs: true },
  { dir: "packages/create-sunglint", outDir: "src", target: "bun", pureJs: true },
]

function findFiles(dir: string, predicate: (file: string) => boolean, out: string[] = []): string[] {
  if (!existsSync(dir)) return out
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) findFiles(full, predicate, out)
    else if (entry.isFile() && predicate(full)) out.push(full)
  }
  return out
}

function collectSourceEntries(pkgDir: string, exportsField: Record<string, unknown>): string[] {
  const entries = new Set<string>()
  for (const target of Object.values(exportsField)) {
    if (typeof target === "string" && /\.(ts|tsx)$/.test(target) && !target.endsWith(".d.ts")) {
      entries.add(resolve(pkgDir, target))
    }
  }
  return [...entries].sort()
}

function resolveTsc(pkgDir: string): string {
  const local = join(pkgDir, "node_modules", ".bin", "tsc")
  if (existsSync(local)) return local
  const fallback = join(repoRoot, "packages/ui/node_modules/.bin/tsc")
  if (existsSync(fallback)) return fallback
  throw new Error("Could not find local tsc binary. Run bun install first.")
}

function validatePublishedExports(pkgDir: string, manifest: Record<string, any>) {
  const pubExports = manifest.publishConfig?.exports ?? manifest.exports
  if (!pubExports || typeof pubExports !== "object") return
  for (const [subpath, target] of Object.entries(pubExports)) {
    const paths = typeof target === "string"
      ? [target]
      : target && typeof target === "object"
        ? Object.values(target).filter((v): v is string => typeof v === "string")
        : []
    for (const rel of paths) {
      const full = resolve(pkgDir, rel)
      if (!existsSync(full)) {
        throw new Error(`${manifest.name}: export "${subpath}" -> "${rel}" does not exist at ${full}`)
      }
    }
  }
  if (manifest.bin && typeof manifest.bin === "object") {
    for (const [name, rel] of Object.entries(manifest.bin)) {
      if (typeof rel !== "string") continue
      const full = resolve(pkgDir, rel)
      if (!existsSync(full)) {
        throw new Error(`${manifest.name}: bin "${name}" -> "${rel}" does not exist at ${full}`)
      }
    }
  }
}

function rewriteDeps(
  deps: Record<string, string> | undefined,
  versionByName: Map<string, string>,
): Record<string, string> | undefined {
  if (!deps) return undefined
  const out: Record<string, string> = {}
  for (const [name, spec] of Object.entries(deps)) {
    if (spec.startsWith("workspace:")) {
      const resolved = versionByName.get(name)
      if (!resolved) throw new Error(`Cannot resolve workspace dependency "${name}".`)
      out[name] = spec === "workspace:*" || spec === "workspace:^" ? `^${resolved}` : resolved
    } else {
      out[name] = spec
    }
  }
  return out
}

function rewriteOptionalDeps(
  deps: Record<string, string> | undefined,
  releaseVersion?: string,
): Record<string, string> | undefined {
  if (!deps) return undefined
  if (!releaseVersion) return deps
  const out: Record<string, string> = {}
  for (const [name, spec] of Object.entries(deps)) {
    out[name] = name.startsWith("@sunglint/native-") ? releaseVersion : spec
  }
  return out
}

async function buildAll(stageDir?: string, releaseVersion?: string) {
  if (releaseVersion && !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(releaseVersion)) {
    throw new Error(`Invalid release semver version "${releaseVersion}".`)
  }
  const rawCssPlugin = {
    name: "sunglint-raw-css",
    setup(build: {
      onResolve(
        opts: { filter: RegExp },
        cb: (args: { path: string; resolveDir: string }) => { path: string; namespace: string } | null | undefined,
      ): void
      onLoad(
        opts: { filter: RegExp; namespace: string },
        cb: (args: { path: string }) => { contents: string; loader: "js" },
      ): void
    }) {
      build.onResolve({ filter: /\.css\?raw$/ }, args => {
        if (!args.path.startsWith(".")) return null
        return { path: resolve(args.resolveDir, args.path.slice(0, -4)), namespace: "sunglint-raw-css" }
      })
      build.onLoad({ filter: /.*/, namespace: "sunglint-raw-css" }, args => ({
        contents: `export default ${JSON.stringify(readFileSync(args.path, "utf8"))}`,
        loader: "js",
      }))
    },
  }

  const twCompiler = await getDefaultTailwindCompiler()
  const sunglintPlugin = createSunglintSolidPlugin({
    filter: /\.[cm]?tsx?$/,
    preTransform: (source, path) =>
      transformTailwindTsx(source, { compiler: twCompiler, extension: path.endsWith("x") ? "tsx" : "ts" }),
  })

  const activeSpecs = PUBLIC_PACKAGES.filter(spec => existsSync(join(repoRoot, spec.dir, "package.json")))
  const versionByName = new Map<string, string>()

  for (const spec of activeSpecs) {
    const pkgDir = join(repoRoot, spec.dir)
    const manifest = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8"))
    if (manifest.private) {
      throw new Error(`Expected ${manifest.name} to have "private": false for publishing.`)
    }
    const version = releaseVersion ?? manifest.version
    if (!version) {
      throw new Error(`Expected ${manifest.name} to declare a semver "version".`)
    }
    versionByName.set(manifest.name, version)

    if (spec.pureJs) {
      validatePublishedExports(pkgDir, manifest)
      console.log(`[build-packages] verified ${manifest.name}@${version} (ESM JS)`)
      continue
    }

    const srcDir = join(pkgDir, "src")
    const outDir = join(pkgDir, spec.outDir)
    rmSync(outDir, { recursive: true, force: true })
    mkdirSync(outDir, { recursive: true })

    const entrypoints = collectSourceEntries(pkgDir, manifest.exports ?? {})
    if (entrypoints.length === 0) {
      throw new Error(`${manifest.name}: no TypeScript entrypoints found in exports.`)
    }

    const plugins = [rawCssPlugin as any, ...(spec.compileTsx ? [sunglintPlugin as any] : [])]
    const result = await Bun.build({
      entrypoints,
      root: srcDir,
      outdir: outDir,
      format: "esm",
      target: spec.target,
      packages: "external",
      splitting: true,
      sourcemap: "linked",
      plugins,
    })
    if (!result.success) {
      const messages = result.logs.map(log => log.message).join("\n")
      throw new Error(`${manifest.name}: Bun.build failed:\n${messages}`)
    }

    // Emit .d.ts declarations via TypeScript
    const tsc = resolveTsc(pkgDir)
    const proc = Bun.spawnSync(
      [tsc, "-p", "tsconfig.json", "--noEmit", "false", "--declaration", "--emitDeclarationOnly", "--rootDir", "src", "--outDir", spec.outDir],
      { cwd: pkgDir, stdout: "pipe", stderr: "pipe" },
    )
    if (proc.exitCode !== 0) {
      const stderr = proc.stderr.toString()
      const stdout = proc.stdout.toString()
      throw new Error(`${manifest.name}: tsc declaration emit failed:\n${stdout}\n${stderr}`)
    }

    for (const [filename, dependency] of Object.entries(spec.licenses ?? {})) {
      const dir = dirname(Bun.resolveSync(dependency + "/package.json", pkgDir))
      cpSync(join(dir, "LICENSE"), join(outDir, "licenses", filename))
    }

    // Copy hand-written .d.ts files (e.g. jsx-types.d.ts) from src/ into outDir
    for (const dts of findFiles(srcDir, file => file.endsWith(".d.ts"))) {
      const dest = join(outDir, relative(srcDir, dts))
      mkdirSync(dirname(dest), { recursive: true })
      cpSync(dts, dest)
    }

    validatePublishedExports(pkgDir, manifest)
    console.log(`[build-packages] built ${manifest.name}@${manifest.version} -> ${spec.outDir}/ (${result.outputs.length} JS output(s))`)
  }

  if (stageDir) {
    const absStage = resolve(process.cwd(), stageDir)
    rmSync(absStage, { recursive: true, force: true })
    mkdirSync(absStage, { recursive: true })
    for (const spec of activeSpecs) {
      const pkgDir = join(repoRoot, spec.dir)
      const manifest = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8"))
      const folderName = manifest.name.replace(/^@/, "").replace("/", "__")
      const dest = join(absStage, folderName)
      mkdirSync(dest, { recursive: true })

      for (const entry of manifest.files ?? []) {
        const src = join(pkgDir, entry)
        if (!existsSync(src)) throw new Error(`${manifest.name}: files entry "${entry}" missing`)
        const target = join(dest, entry)
        mkdirSync(dirname(target), { recursive: true })
        cpSync(src, target, { recursive: statSync(src).isDirectory() })
      }
      if (existsSync(join(repoRoot, "LICENSE"))) {
        cpSync(join(repoRoot, "LICENSE"), join(dest, "LICENSE"))
      }
      const pkgReadme = join(pkgDir, "README.md")
      if (existsSync(pkgReadme)) cpSync(pkgReadme, join(dest, "README.md"))
      else if (existsSync(join(repoRoot, "README.md"))) cpSync(join(repoRoot, "README.md"), join(dest, "README.md"))

      const stagedVersion = versionByName.get(manifest.name) ?? manifest.version
      const stagedManifest: Record<string, unknown> = {
        ...manifest,
        version: stagedVersion,
        exports: manifest.publishConfig?.exports ?? manifest.exports,
        dependencies: rewriteDeps(manifest.dependencies, versionByName),
        optionalDependencies: {
          ...rewriteDeps(manifest.optionalDependencies, versionByName),
          ...(rewriteOptionalDeps(manifest.publishConfig?.optionalDependencies, releaseVersion) ?? {}),
        },
        publishConfig: { access: manifest.publishConfig?.access ?? "public" },
      }
      if (Object.keys(stagedManifest.optionalDependencies as object).length === 0) {
        delete stagedManifest.optionalDependencies
      }
      delete stagedManifest.devDependencies
      writeFileSync(join(dest, "package.json"), JSON.stringify(stagedManifest, null, 2) + "\n")
    }
    console.log(`[build-packages] staged ${activeSpecs.length} publishable package(s) in ${absStage}`)
  }
}

const args = process.argv.slice(2)
let stageDir: string | undefined
let releaseVersion: string | undefined
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--stage") {
    stageDir = args[i + 1] && !args[i + 1].startsWith("-") ? args[++i] : "dist/publish"
  } else if (args[i] === "--version") {
    releaseVersion = args[++i]
    if (!releaseVersion) throw new Error("Specify a semver value after --version.")
  }
}

await buildAll(stageDir, releaseVersion)
