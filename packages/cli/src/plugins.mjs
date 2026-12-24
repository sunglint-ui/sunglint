import { createHash } from "node:crypto"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { filesIn, fingerprint } from "./project.mjs"
import { run as execute } from "./process.mjs"

const pluginNamePattern = /^[a-z0-9][a-z0-9_-]*$/i
const reservedPluginNames = new Set(["macos", "windows", "linux", "metal", "d3d12", "vulkan", "scene"])
const validPlatforms = new Set(["macos", "windows", "linux"])

const windowsTargets = {
  x64: { cpu: "x86_64", format: "COFF-x86-64" },
  arm64: { cpu: "aarch64", format: "COFF-ARM64" },
}

export function pluginFilename(name) {
  if (!pluginNamePattern.test(name) || reservedPluginNames.has(name.toLowerCase())) {
    throw new Error(`Invalid Sunglint native plugin name "${name}".`)
  }
  return `plugin-${name}.node`
}

function parseTomlSection(content, sectionName) {
  const sectionPattern = new RegExp(`^\\s*\\[${sectionName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\]\\s*$`, "m")
  const match = sectionPattern.exec(content)
  if (!match) return ""
  const rest = content.slice(match.index + match[0].length)
  const nextSection = /^\s*\[/m.exec(rest)
  return nextSection ? rest.slice(0, nextSection.index) : rest
}

function parseTomlString(section, key) {
  const match = new RegExp(`^\\s*${key}\\s*=\\s*"([^"]+)"`, "m").exec(section)
  return match?.[1]
}

function findCargoLock(manifestDir) {
  let current = manifestDir
  while (true) {
    const lock = join(current, "Cargo.lock")
    if (existsSync(lock)) return lock
    const parent = dirname(current)
    if (parent === current) return undefined
    current = parent
  }
}

function resolvePathDeps(manifestPath, content) {
  const baseDir = dirname(manifestPath)
  const dirs = []
  const pattern = /path\s*=\s*"([^"]+)"/g
  let match
  while ((match = pattern.exec(content))) {
    const depDir = resolve(baseDir, match[1])
    if (existsSync(join(depDir, "Cargo.toml"))) dirs.push(depDir)
  }
  return dirs
}

export function normalizePluginSpec(raw, baseDir) {
  if (!raw || typeof raw !== "object") {
    throw new Error("Each Sunglint plugin entry must be an object with { name, manifest }.")
  }
  const { name, manifest: rawManifest, platforms = [...validPlatforms], exports: rawExports = [] } = raw
  pluginFilename(name)
  if (typeof rawManifest !== "string" || !rawManifest.trim()) {
    throw new Error(`Sunglint plugin "${name}" must specify a Cargo.toml "manifest" path.`)
  }
  const manifest = resolve(baseDir, rawManifest)
  if (!existsSync(manifest)) {
    throw new Error(`Sunglint plugin "${name}" manifest not found at ${manifest}.`)
  }
  if (!Array.isArray(platforms) || platforms.length === 0 || platforms.some(p => !validPlatforms.has(p))) {
    throw new Error(`Sunglint plugin "${name}" has invalid platforms: ${JSON.stringify(platforms)}.`)
  }
  if (!Array.isArray(rawExports) || rawExports.some(item => typeof item !== "string" || !item)) {
    throw new Error(`Sunglint plugin "${name}" has invalid exports list.`)
  }
  const toml = readFileSync(manifest, "utf8")
  const pkgSection = parseTomlSection(toml, "package")
  const libSection = parseTomlSection(toml, "lib")
  const pkg = raw.package ?? parseTomlString(pkgSection, "name")
  if (!pkg) {
    throw new Error(`Sunglint plugin "${name}" could not determine Cargo package name from ${manifest}.`)
  }
  const lib = raw.lib ?? parseTomlString(libSection, "name") ?? pkg.replaceAll("-", "_")
  const lockfile = findCargoLock(dirname(manifest))
  const locked = raw.locked ?? Boolean(lockfile)
  return {
    name,
    filename: pluginFilename(name),
    manifest,
    directory: dirname(manifest),
    package: pkg,
    lib,
    platforms: [...new Set(platforms)],
    exports: [...rawExports],
    locked,
    lockfile,
  }
}

export function pluginInputs(plugin) {
  const seen = new Set()
  const dirs = [plugin.directory]
  const queue = [plugin.manifest]
  while (queue.length > 0) {
    const manifestPath = queue.pop()
    if (seen.has(manifestPath)) continue
    seen.add(manifestPath)
    const content = readFileSync(manifestPath, "utf8")
    for (const depDir of resolvePathDeps(manifestPath, content)) {
      if (!dirs.includes(depDir)) dirs.push(depDir)
      queue.push(join(depDir, "Cargo.toml"))
    }
  }
  const files = new Set()
  for (const dir of dirs) {
    for (const file of filesIn(dir, name => /\.(rs|toml|c|cc|cpp|h|hpp|m|mm|def)$/.test(name) || name === "Cargo.lock")) {
      files.add(file)
    }
  }
  if (plugin.lockfile && existsSync(plugin.lockfile)) files.add(plugin.lockfile)
  return [...files].sort()
}

export function pluginPlan(project, platform, arch, toolchainKey = "") {
  const active = (project.plugins ?? []).filter(plugin => plugin.platforms.includes(platform))
  const entries = active.map(plugin => {
    const inputs = pluginInputs(plugin)
    const key = createHash("sha256").update(JSON.stringify([
      platform, arch, toolchainKey, plugin.name, plugin.package, plugin.lib, plugin.exports,
      fingerprint(project.root, inputs),
    ])).digest("hex")
    return { ...plugin, key, inputs }
  })
  const key = createHash("sha256").update(JSON.stringify(entries.map(entry => [entry.name, entry.key]))).digest("hex")
  const inputs = entries.flatMap(entry => entry.inputs)
  return { platform, arch, entries, key, inputs }
}

function cachedPlugin(directory, entry) {
  const binary = join(directory, entry.filename)
  const metadataPath = join(directory, "build.json")
  if (!existsSync(binary) || !existsSync(metadataPath)) return undefined
  try {
    const metadata = JSON.parse(readFileSync(metadataPath, "utf8"))
    if (metadata.key === entry.key && metadata.name === entry.name) return binary
  } catch {}
  return undefined
}

async function verifyNativeExports(run, pluginPath, exportsList) {
  if (!exportsList.length) return
  const script = `
    const mod = require(process.argv[1]);
    const expected = JSON.parse(process.argv[2]);
    for (const name of expected) {
      if (typeof mod[name] !== "function") {
        throw new Error("Plugin " + process.argv[1] + " is missing exported function: " + name);
      }
    }
  `
  await run(process.execPath, ["-e", script, pluginPath, JSON.stringify(exportsList)])
}

export async function preparePlugins(project, plan, options = {}) {
  const { signal, ensureLlvmMingw } = options
  if (plan.entries.length === 0) return []
  const { platform, arch } = plan
  const run = (command, args, opts) => execute(command, args, { cwd: project.root, signal, ...opts })
  const built = []
  let llvmDir

  for (const entry of plan.entries) {
    const destination = join(project.buildDir, "plugins", `${platform}-${arch}`, entry.name, entry.key)
    const hit = cachedPlugin(destination, entry)
    if (hit) {
      built.push({ name: entry.name, filename: entry.filename, path: hit })
      continue
    }

    mkdirSync(dirname(destination), { recursive: true })
    const scratch = mkdtempSync(join(project.buildDir, `.plugin-${entry.name}-`))
    const targetDir = join(project.buildDir, "plugin-target", entry.name)
    const staged = join(scratch, entry.filename)
    try {
      const lockArgs = entry.locked ? ["--locked"] : []
      if (platform === "macos") {
        if (process.platform !== "darwin" || arch !== process.arch) {
          throw new Error(`Build macOS plugin "${entry.name}" on a Mac of architecture ${arch}.`)
        }
        await run("cargo", [
          "rustc", ...lockArgs, "--release",
          "--manifest-path", entry.manifest,
          "--package", entry.package,
          "--target-dir", targetDir,
          "--",
          "-C", "strip=none",
          "-C", "link-arg=-Wl,-S",
          "-C", `link-arg=-Wl,-install_name,@loader_path/${entry.filename}`,
        ], {
          env: { ...process.env, MACOSX_DEPLOYMENT_TARGET: "14.0" },
        })
        cpSync(join(targetDir, "release", `lib${entry.lib}.dylib`), staged)
        await verifyNativeExports(run, staged, entry.exports)
      } else if (platform === "linux" || platform === "windows" && process.platform === "win32") {
        if (platform === "linux" && (process.platform !== "linux" || arch !== process.arch)) {
          throw new Error(`Build Linux plugin "${entry.name}" on Linux of architecture ${arch}.`)
        }
        await run("cargo", [
          "rustc", ...lockArgs, "--release",
          "--manifest-path", entry.manifest,
          "--package", entry.package,
          "--target-dir", targetDir,
        ])
        cpSync(join(targetDir, "release", platform === "linux" ? `lib${entry.lib}.so` : `${entry.lib}.dll`), staged)
        await verifyNativeExports(run, staged, entry.exports)
      } else if (platform === "windows") {
        const target = windowsTargets[arch]
        if (!target) throw new Error(`Unsupported Windows plugin architecture "${arch}".`)
        if (!ensureLlvmMingw) throw new Error("Missing llvm-mingw toolchain resolver for Windows cross-compilation.")
        llvmDir ??= await ensureLlvmMingw()
        const triple = `${target.cpu}-pc-windows-gnullvm`
        const linkerVar = `CARGO_TARGET_${triple.toUpperCase().replaceAll("-", "_")}_LINKER`
        await run("cargo", [
          "rustc", ...lockArgs, "--release",
          "--manifest-path", entry.manifest,
          "--package", entry.package,
          "--target", triple,
          "--target-dir", targetDir,
          "--",
          "-C", "target-feature=+crt-static",
        ], {
          env: {
            ...process.env,
            [linkerVar]: join(llvmDir, "bin", `${target.cpu}-w64-mingw32-clang`),
          },
        })
        cpSync(join(targetDir, triple, "release", `${entry.lib}.dll`), staged)
        const readobj = join(llvmDir, "bin", "llvm-readobj")
        const pe = await run(readobj, ["--file-headers", "--coff-imports", "--coff-exports", staged], {
          stdio: ["ignore", "pipe", "inherit"],
        })
        if (!pe.includes(`Format: ${target.format}\n`) || !pe.includes("Name: napi_register_module_v1\n")) {
          throw new Error(`${entry.filename} has an unexpected architecture or missing Node-API entry point.`)
        }
        if (/^ *Name: (?:[^\n]+\.exe|(?:lib)?node\.dll)$/im.test(pe)) {
          throw new Error(`${entry.filename} must resolve Node-API dynamically from its Bun host at runtime.`)
        }
        if (/^ *Name: libunwind\.dll$/im.test(pe)) {
          throw new Error(`${entry.filename} must link the LLVM unwinder statically.`)
        }
      } else {
        throw new Error(`Unsupported plugin platform "${platform}".`)
      }

      writeFileSync(join(scratch, "build.json"), JSON.stringify({
        key: entry.key,
        name: entry.name,
        platform,
        arch,
        filename: entry.filename,
      }))
      try {
        renameSync(scratch, destination)
      } catch (error) {
        if (!cachedPlugin(destination, entry)) throw error
      }
      built.push({ name: entry.name, filename: entry.filename, path: join(destination, entry.filename) })
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
  }
  return built
}
