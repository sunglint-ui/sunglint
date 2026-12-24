import { createHash } from "node:crypto"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { basename, dirname, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { filesIn, fingerprint, resolveProjectImport, shaderInputs, withNative } from "./project.mjs"
import { assertAotSupported, compileHost, minimumSystem } from "./bun-host.mjs"
import { copyBundleFiles, desktopBuildOptions, prepareDesktopBundle } from "./desktop-bundle.mjs"
import { linkDesktopHost } from "./desktop-link.mjs"
import { prepareMacOSIcon } from "./icon.mjs"
import { finishLinuxBundle, linuxAppInfo } from "./linux-bundle.mjs"
import { finishMacOSBundleMetadata } from "./macos-bundle.mjs"
import { pluginPlan, preparePlugins } from "./plugins.mjs"
import { run as execute } from "./process.mjs"
import { buildAppShaderPack } from "./shader-pack.mjs"
import { signUpdateArchive } from "./updater-sign.mjs"

/** The oldest systems that run the published addons: a version of macOS, and one of glibc. */
const oldestSystem = { macos: "14.0", linux: "2.35" }
/** The window addon comes first, then the graphics addons. */
const requiredAddons = {
  macos: ["macos.node", "metal.node"],
  windows: ["windows.node", "d3d12.node", "vulkan.node"],
  linux: ["linux.node", "vulkan.node"],
}
/** The file in `licenses` of a runtime and of an app. */
const nativeLicenses = "sunglint-native.txt"
const windowsTargets = {
  x64: { cpu: "x86_64", format: "COFF-x86-64" },
  arm64: { cpu: "aarch64", format: "COFF-ARM64" },
}
const llvmRelease = "20260616"
const llvmArchives = {
  "macos-universal": "2cab02a2e964bd4aae981150a45985d07c657cfa8d244959eb9e2dcc5eedd7b1",
  "ubuntu-22.04-x86_64": "534b92e067b22a6b4441f48ae9240a3341b17825d04d577eab0cf85c44b4deda",
  "ubuntu-22.04-aarch64": "e7e5d135d93d3f2a3beaaea633a5b0e66ac75391a53feae654391913dd76102b",
}

function packageDirectory(name, parent, specifier = name) {
  const entry = resolveProjectImport(specifier, parent)
  let directory = dirname(entry)
  while (directory !== dirname(directory)) {
    const manifest = join(directory, "package.json")
    if (existsSync(manifest) && readManifest(directory).name === name) return directory
    directory = dirname(directory)
  }
  throw new Error(`Could not locate installed package ${name}.`)
}

function readManifest(directory, name = "package.json") {
  return JSON.parse(readFileSync(join(directory, name), "utf8"))
}

function copyLicenses(project, licenses) {
  cpSync(new URL("./bun-license.md", import.meta.url), join(licenses, "bun.md"))
  const { native, ui } = project
  const bidi = packageDirectory("bidi-js", ui)
  const saxes = packageDirectory("saxes", ui)
  cpSync(join(bidi, "LICENSE.txt"), join(licenses, "bidi-js.txt"))
  cpSync(join(packageDirectory("require-from-string", bidi), "license"), join(licenses, "require-from-string.txt"))
  cpSync(join(ui, "licenses", "saxes.txt"), join(licenses, "saxes.txt"))
  cpSync(join(packageDirectory("xmlchars", saxes, "xmlchars/xml/1.0/ed5"), "LICENSE"), join(licenses, "xmlchars.txt"))
  cpSync(join(packageDirectory("svg-pathdata", ui), "LICENSE"), join(licenses, "svg-pathdata.txt"))
  const lyonLicense = existsSync(join(ui, "crates", "vector", "THIRD-PARTY-LICENSES.txt"))
    ? join(ui, "crates", "vector", "THIRD-PARTY-LICENSES.txt")
    : join(native, "crates", "vector", "THIRD-PARTY-LICENSES.txt")
  cpSync(lyonLicense, join(licenses, "lyon.txt"))
}

/** The licences of what the addons contain: they come with prebuilt addons, and a source checkout can write them. */
async function copyNativeLicenses(project, plan, runtime, licenses) {
  const destination = join(licenses, nativeLicenses)
  const delivered = join(runtime, "licenses", nativeLicenses)
  if (existsSync(delivered)) return cpSync(delivered, destination)
  if (!hasLocalNativeSource(project)) {
    throw new Error("The prebuilt native addons came without THIRD-PARTY-LICENSES.txt, which an app must be shipped with.")
  }
  const { thirdPartyLicenses } = await import(pathToFileURL(join(project.native, "scripts", "third-party-licenses.mjs")).href)
  writeFileSync(destination, thirdPartyLicenses(prebuiltPlatformKey(plan.platform, plan.arch)))
}

const defaultPrebuiltBaseUrl = "https://github.com/sunglint-ui/sunglint/releases/download"

export function prebuiltPlatformKey(platform, arch) {
  return `${{ macos: "darwin", windows: "win32", linux: "linux" }[platform]}-${arch}`
}

export function prebuiltAddonPackage(platform, arch) {
  return `@sunglint/native-${prebuiltPlatformKey(platform, arch)}`
}

export function rustWorkspaceRoot(project) {
  const monorepoRoot = dirname(dirname(project.native))
  if (basename(dirname(project.native)) === "packages" && existsSync(join(monorepoRoot, "Cargo.toml"))) {
    return monorepoRoot
  }
  if (existsSync(join(project.native, "Cargo.toml"))) return project.native
  return undefined
}

export function hasLocalNativeSource(project) {
  return rustWorkspaceRoot(project) !== undefined && existsSync(join(project.native, "crates"))
}

function hasAllAddons(dir, platform) {
  return requiredAddons[platform].every(name => existsSync(join(dir, name)))
}

export function resolvePrebuiltNativeDirectory(project, platform, arch, options = {}) {
  const envDir = options.envDir ?? process.env.SUNGLINT_PREBUILT_NATIVE_DIR
  if (envDir && hasAllAddons(envDir, platform)) {
    return { directory: envDir, source: "env" }
  }

  const pkgName = prebuiltAddonPackage(platform, arch)

  const bases = options.resolveFrom ?? [
    join(project.root, "package.json"),
    join(project.native, "package.json"),
  ]
  for (const base of bases) {
    if (!existsSync(base)) continue
    try {
      const manifestPath = createRequire(base).resolve(`${pkgName}/package.json`)
      const pkgDir = dirname(manifestPath)
      if (hasAllAddons(pkgDir, platform)) {
        return { directory: pkgDir, source: pkgName }
      }
    } catch {
      // Optional prebuilt addon package not installed at this resolution root.
    }
  }
  return undefined
}

export function nativePlan(project, platform, arch) {
  if (!["x64", "arm64"].includes(arch)) throw new Error(`Unsupported desktop architecture "${arch}".`)
  const shaders = shaderInputs(project)
  const shaderKey = fingerprint(project.root, shaders)
  const executable = project.executable + (platform === "windows" ? ".exe" : "")

  let nativeFiles = []
  let gpuFiles = []
  let sourceFingerprint
  if (hasLocalNativeSource(project)) {
    const workspaceRoot = rustWorkspaceRoot(project)
    const workspaceFiles = ["Cargo.toml", "Cargo.lock"]
      .map(file => join(workspaceRoot, file))
      .filter(existsSync)
    nativeFiles = [
      ...["scripts/prepare-hal-shaders.ts", "scripts/run-hal-shaders.mjs", "scripts/prepare-shader-paints.mjs", "scripts/shader-tool.mjs"]
        .map(file => join(project.native, file)),
      ...["napi-common", "host-common", "hal", "shader-tool", platform].flatMap(dir =>
        filesIn(join(project.native, "crates", dir), name => /\.(rs|toml|lock|sh|wgsl)$/.test(name))),
      ...(platform === "macos" ? [join(project.native, "scripts", "build-metal.sh")] : []),
    ]
    const uiCoreCrateFiles = ["scene-core", "text-core", "vector"].flatMap(dir =>
      filesIn(join(project.ui, "crates", dir), name => /\.(rs|toml|lock|sh|wgsl)$/.test(name)))
    gpuFiles = [
      ...uiCoreCrateFiles,
      ...["render/quads.ts", "render/shader-paint.ts", "render/vector/shader.ts", "render/compositor.ts"]
        .map(file => join(project.ui, "src", file))
        .filter(existsSync),
    ]
    sourceFingerprint = [
      fingerprint(workspaceRoot, workspaceFiles),
      fingerprint(project.native, nativeFiles),
      fingerprint(project.ui, gpuFiles),
    ]
    nativeFiles = [...workspaceFiles, ...nativeFiles]
  } else {
    const nativeManifest = readManifest(project.native)
    const uiManifest = readManifest(project.ui)
    sourceFingerprint = ["prebuilt", nativeManifest.version ?? "0.0.0", uiManifest.version ?? "0.0.0"]
  }

  const key = createHash("sha256").update(JSON.stringify([
    platform, arch, pluginToolchainKey(platform), requiredAddons[platform], shaderKey,
    ...sourceFingerprint,
  ])).digest("hex")
  return { platform, arch, key, shaderKey, executable, inputs: [...nativeFiles, ...gpuFiles, ...shaders] }
}

export function pluginToolchainKey(platform) {
  return { macos: `macos-${oldestSystem.macos}`, windows: `windows-${llvmRelease}`, linux: "linux" }[platform]
}

async function cachedDownload(run, cache, scratch, file, url, hash) {
  const destination = join(cache, file)
  const valid = path => createHash("sha256").update(readFileSync(path)).digest("hex") === hash
  if (existsSync(destination) && valid(destination)) return destination
  const path = join(scratch, file)
  await run("curl", ["-fLSs", "--retry", "2", "--connect-timeout", "20", "--max-time", "300", "-o", path, url])
  if (!valid(path)) throw new Error(`Checksum mismatch for ${path}.`)
  renameSync(path, destination)
  return destination
}

async function extractTool(run, cache, archive, name, strip = false) {
  const path = join(cache, name)
  if (existsSync(path)) return path
  const staging = mkdtempSync(join(cache, ".extract-"))
  try {
    const flags = strip ? ["--strip-components", "1"] : []
    await run("tar", ["-xf", archive, "-C", staging, ...flags])
    try { renameSync(staging, path) } catch (error) { if (!existsSync(path)) throw error }
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
  return path
}

function sharedNativeCacheDir(project) {
  if (process.env.SUNGLINT_NATIVE_BUILD) return resolve(process.env.SUNGLINT_NATIVE_BUILD)
  if (hasLocalNativeSource(project) && basename(dirname(project.native)) === "packages") {
    return join(dirname(dirname(project.native)), "dist", ".native-build")
  }
  return project.buildDir
}

export async function ensureLlvmMingw(project, signal) {
  if (!["darwin", "linux"].includes(process.platform) || !Object.hasOwn(windowsTargets, process.arch)) {
    throw new Error("Cross-compile native code for Windows on an x64 or ARM64 macOS or Linux host.")
  }
  const host = process.platform === "darwin" ? "macos-universal" : "ubuntu-22.04-" + windowsTargets[process.arch].cpu
  const cache = join(sharedNativeCacheDir(project), "windows-cross")
  mkdirSync(cache, { recursive: true })
  const tool = "llvm-mingw-" + llvmRelease + "-ucrt-" + host
  const existing = join(cache, tool)
  if (existsSync(existing)) return existing
  const scratch = mkdtempSync(join(project.buildDir, ".llvm-"))
  const run = (command, args, options) => execute(command, args, { cwd: project.root, signal, ...options })
  try {
    const archive = tool + ".tar.xz"
    const url = "https://github.com/mstorsjo/llvm-mingw/releases/download/" + llvmRelease + "/" + archive
    const downloaded = await cachedDownload(run, cache, scratch, archive, url, llvmArchives[host])
    return await extractTool(run, cache, downloaded, tool, true)
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

function validateBuildTarget({ platform, arch }) {
  if (platform === "macos" && (process.platform !== "darwin" || arch !== process.arch)) {
    throw new Error("Build macOS on a Mac of the target architecture.")
  }
  if (platform === "linux" && (process.platform !== "linux" || arch !== process.arch)) {
    throw new Error("Build Linux on Linux of the target architecture.")
  }
}

function artifact(root, plan) {
  const addonNames = requiredAddons[plan.platform]
  const manifest = join(root, "native", "build.json")
  if (![manifest, ...addonNames.map(name => join(root, "native", name))].every(existsSync)) return
  const metadata = readManifest(join(root, "native"), "build.json")
  if (metadata.key === plan.key && metadata.platform === plan.platform && metadata.arch === plan.arch) return metadata
}

function prebuiltWindows(project, plan) {
  const root = join(project.outDir, `${project.name}-windows-${plan.arch}`)
  if (artifact(root, plan)) return root
  throw new Error(`Extract a matching Windows ${plan.arch} build into ${root}. The native code and shaders must match this checkout.`)
}

/** `sunglint.shaders` needs the shader compiler, which only a Sunglint source checkout has. */
export function assertShadersSupported(project) {
  if (!project.shaders) return
  let native
  try { ({ native } = withNative(project)) } catch { /* No native package, so no source checkout either. */ }
  if (native && hasLocalNativeSource({ native })) return
  throw new Error(
    '"sunglint.shaders" (separate .wgsl files) is not supported with the published Sunglint packages. ' +
    'Remove it from package.json and pass the WGSL to defineShaderPaint() from "@sunglint/ui" instead.',
  )
}

export async function prepareBindings(project, plan) {
  if (!project.shaders) return
  const script = join(project.native, "scripts", "prepare-shader-paints.mjs")
  if (!existsSync(script)) return
  const tool = await import(pathToFileURL(script).href)
  if (process.platform === "win32") {
    const root = prebuiltWindows(project, plan)
    const { bindings } = readManifest(join(root, "native"), "build.json")
    tool.installShaderBindings(project.shaders.bindings, bindings)
  } else if (hasLocalNativeSource(project)) {
    tool.prepareShaderPaints(project.shaders.source, project.shaders.bindings, project.buildDir)
  }
}

export async function bundlePackagedEntry(project, entry) {
  const bundle = typeof entry === "string" ? { root: dirname(entry), entry } : entry
  const runtime = join(project.native, "src", "runtime-start.ts")
  return linkDesktopHost(project, bundle,
    `import { startPackagedRuntime } from ${JSON.stringify(runtime)}\nawait startPackagedRuntime(() => import(${JSON.stringify(bundle.entry)}), import.meta.url)\n`)
}

async function stagePrebuiltRuntime(destination, plan, sourceDir, sourceLabel) {
  const { platform, arch, key } = plan
  const addons = requiredAddons[platform]
  mkdirSync(dirname(destination), { recursive: true })
  const scratch = mkdtempSync(join(dirname(destination), ".prebuilt-"))
  const bundle = join(scratch, "runtime")
  const binaries = join(bundle, "native")
  try {
    mkdirSync(binaries, { recursive: true })
    for (const file of addons) {
      cpSync(join(sourceDir, file), join(binaries, file))
    }
    const notices = join(sourceDir, "THIRD-PARTY-LICENSES.txt")
    if (existsSync(notices)) cpSync(notices, join(bundle, "licenses", nativeLicenses))
    writeFileSync(
      join(binaries, "build.json"),
      JSON.stringify({ key, platform, arch, bindings: [], prebuiltSource: sourceLabel }),
    )
    try { renameSync(bundle, destination) } catch (error) {
      if (!artifact(destination, plan)) throw error
    }
    return destination
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

async function downloadPrebuiltRuntime(project, plan, destination, signal) {
  const { platform, arch } = plan
  const platformKey = prebuiltPlatformKey(platform, arch)
  const nativeVersion = readManifest(project.native).version ?? "0.1.0"
  const archiveName = `sunglint-native-${platformKey}.tar.gz`
  const baseUrl = (process.env.SUNGLINT_PREBUILT_URL || `${defaultPrebuiltBaseUrl}/v${nativeVersion}`).replace(/\/+$/, "")
  const url = `${baseUrl}/${archiveName}`
  const expectedSha = process.env.SUNGLINT_PREBUILT_SHA256?.trim().toLowerCase()

  const cache = join(project.buildDir, "prebuilt-cache")
  mkdirSync(cache, { recursive: true })
  const scratch = mkdtempSync(join(project.buildDir, ".prebuilt-dl-"))
  const run = (command, args, options) => execute(command, args, { cwd: project.root, signal, ...options })
  try {
    const archivePath = join(scratch, archiveName)
    await run("curl", ["-fLSs", "--retry", "2", "--connect-timeout", "20", "--max-time", "300", "-o", archivePath, url])
    if (expectedSha) {
      const actualSha = createHash("sha256").update(readFileSync(archivePath)).digest("hex")
      if (actualSha !== expectedSha) {
        throw new Error(`Checksum mismatch for ${archiveName}: expected ${expectedSha}, got ${actualSha}.`)
      }
    }
    const extracted = join(scratch, "extracted")
    mkdirSync(extracted, { recursive: true })
    await run("tar", ["-xzf", archivePath, "-C", extracted])
    const addonDir = hasAllAddons(extracted, platform)
      ? extracted
      : hasAllAddons(join(extracted, "native"), platform)
        ? join(extracted, "native")
        : undefined
    if (!addonDir) {
      throw new Error(`Prebuilt archive ${archiveName} did not contain required addons (${requiredAddons[platform].join(", ")}).`)
    }
    return await stagePrebuiltRuntime(destination, plan, addonDir, url)
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

export async function prepareNative(project, plan, signal) {
  const { platform, arch, key } = plan
  const build = project.buildDir
  const destination = join(build, "runtime", `${platform}-${arch}`, key)
  if (artifact(destination, plan)) return destination

  const canUsePrebuilt = process.env.SUNGLINT_BUILD_NATIVE_FROM_SOURCE !== "1"
  if (canUsePrebuilt) {
    const prebuilt = resolvePrebuiltNativeDirectory(project, platform, arch)
    if (prebuilt) {
      return await stagePrebuiltRuntime(destination, plan, prebuilt.directory, prebuilt.source)
    }
    if (!hasLocalNativeSource(project) || process.env.SUNGLINT_PREBUILT_DOWNLOAD === "1" || process.env.SUNGLINT_PREBUILT_URL) {
      return await downloadPrebuiltRuntime(project, plan, destination, signal)
    }
  }

  if (platform === "windows" && process.platform === "win32") return prebuiltWindows(project, plan)
  validateBuildTarget(plan)
  mkdirSync(dirname(destination), { recursive: true })
  const scratch = mkdtempSync(join(build, ".runtime-"))
  const bundle = join(scratch, "runtime")
  const binaries = join(bundle, "native")
  const paintArgs = project.shaders ? [project.shaders.manifest] : []
  const { native } = project
  const run = (command, args, options) => execute(command, args, { cwd: project.root, signal, ...options })

  const sharedBuild = sharedNativeCacheDir(project)
  async function buildWindows() {
    const shaders = join(native, "scripts", "run-hal-shaders.mjs")
    await run(process.execPath, [shaders, "dx12", scratch, sharedBuild, ...paintArgs])
    await run(process.execPath, [shaders, "vulkan", scratch, sharedBuild, ...paintArgs])
    await buildRustWindowsAddons(windowsTargets[arch])
  }

  async function buildRustWindowsAddons(target) {
    const llvm = await ensureLlvmMingw(project, signal)
    const triple = target.cpu + "-pc-windows-gnullvm"
    const linkerVariable = "CARGO_TARGET_" + triple.toUpperCase().replaceAll("-", "_") + "_LINKER"
    const output = join(sharedBuild, "rust-target")
    const env = {
      ...process.env,
      [linkerVariable]: join(llvm, "bin", target.cpu + "-w64-mingw32-clang"),
      SUNGLINT_HAL_SHADERS: scratch,
    }
    const readobj = join(llvm, "bin", "llvm-readobj")
    const capture = { stdio: ["ignore", "pipe", "inherit"] }
    const manifest = join(rustWorkspaceRoot(project) ?? native, "Cargo.toml")
    const addons = [
      {
        name: "d3d12",
        manifest,
        args: ["--package", "sunglint-hal", "--lib"],
        targetDir: output,
        dll: "sunglint_hal.dll",
      },
      {
        name: "vulkan",
        manifest,
        args: ["--package", "sunglint-hal", "--lib", "--features", "vulkan"],
        targetDir: output,
        dll: "sunglint_hal.dll",
      },
      {
        name: "windows",
        manifest,
        args: ["--package", "sunglint-windows"],
        targetDir: output,
        dll: "sunglint_windows.dll",
      },
    ]
    for (const addon of addons) {
      // Link the LLVM unwinder into each plugin for a clean Windows install.
      await run("cargo", ["rustc", "--locked", "--release", "--manifest-path", addon.manifest,
        ...addon.args, "--target", triple, "--target-dir", addon.targetDir,
        "--", "-C", "target-feature=+crt-static"], { env })
      const plugin = join(binaries, addon.name + ".node")
      cpSync(join(addon.targetDir, triple, "release", addon.dll), plugin)
      const pe = await run(readobj, ["--file-headers", "--coff-imports", "--coff-exports", plugin], capture)
      if (!pe.includes("Format: " + target.format + "\n") || !pe.includes("Name: napi_register_module_v1\n")) {
        throw new Error(`${addon.name}.node has an unexpected architecture or Node-API entry point.`)
      }
      if (/^ *Name: (?:[^\n]+\.exe|(?:lib)?node\.dll)$/im.test(pe)) {
        throw new Error(`${addon.name}.node must resolve Node-API from its Bun host at runtime.`)
      }
      if (/^ *Name: libunwind\.dll$/im.test(pe)) {
        throw new Error(`${addon.name}.node must link the LLVM unwinder statically.`)
      }
    }
  }

  async function buildLinux() {
    await run(process.execPath, [join(native, "scripts", "run-hal-shaders.mjs"), "vulkan", scratch, sharedBuild, ...paintArgs])
    const output = join(sharedBuild, "rust-target")
    await run("cargo", ["build", "--locked", "--release", "--manifest-path", join(rustWorkspaceRoot(project), "Cargo.toml"),
      "--package", "sunglint-linux", "--package", "sunglint-hal", "--lib", "--target-dir", output],
    { env: { ...process.env, SUNGLINT_HAL_SHADERS: scratch } })
    cpSync(join(output, "release", "libsunglint_linux.so"), join(binaries, "linux.node"))
    cpSync(join(output, "release", "libsunglint_hal.so"), join(binaries, "vulkan.node"))
  }

  try {
    mkdirSync(binaries, { recursive: true })
    if (platform === "windows") await buildWindows()
    else if (platform === "linux") await buildLinux()
    else {
      await run("sh", [join(native, "scripts", "build-metal.sh"), ...paintArgs], {
        env: { ...process.env, SUNGLINT_JS_RUNTIME: process.execPath, SUNGLINT_NATIVE_BUILD: sharedBuild, SUNGLINT_NATIVE_OUTPUT: binaries },
      })
    }
    if (!hasAllAddons(binaries, platform)) {
      throw new Error(`The build must produce ${requiredAddons[platform].join(", ")}, but made ${readdirSync(binaries).join(", ")}.`)
    }
    if (nativePlan(project, platform, arch).key !== key) {
      throw new Error("Native build inputs changed while compiling. Waiting for the next build.")
    }
    const bindings = project.shaders
      ? readdirSync(project.shaders.bindings, { withFileTypes: true })
        .filter(file => file.isFile() && file.name.endsWith(".ts"))
        .map(file => file.name)
        .sort()
        .map(name => [name, readFileSync(join(project.shaders.bindings, name), "utf8")])
      : []
    writeFileSync(join(binaries, "build.json"), JSON.stringify({ key, platform, arch, bindings }))
    try { renameSync(bundle, destination) } catch (error) {
      if (!artifact(destination, plan)) throw error
    }
    return destination
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

async function finishMacOSBundle(bundle, host, runtime, project, scratch, { builtPlugins, minimumVersion }) {
  const contents = join(bundle, "Contents")
  const executables = join(contents, "MacOS")
  const frameworks = join(contents, "Frameworks")
  const resources = join(contents, "Resources")
  mkdirSync(executables)
  mkdirSync(frameworks)
  mkdirSync(resources, { recursive: true })
  cpSync(host, join(executables, project.executable))
  for (const file of requiredAddons.macos) {
    const addon = join(frameworks, file)
    cpSync(join(runtime, "native", file), addon)
    await execute("codesign", ["--force", "--sign", "-", addon])
  }
  for (const plugin of builtPlugins) {
    const addon = join(frameworks, plugin.filename)
    cpSync(plugin.path, addon)
    await execute("codesign", ["--force", "--sign", "-", addon])
  }

  let iconName
  if (project.icon?.macos) {
    iconName = `${project.executable}.icns`
    await prepareMacOSIcon(project.icon.macos, join(resources, iconName), scratch, execute)
  }
  await finishMacOSBundleMetadata(bundle, project, scratch, { iconName, minimumVersion })
}

export async function buildDesktop(project, platform, arch, options = {}) {
  const build = desktopBuildOptions(options)
  const plan = nativePlan(project, platform, arch)
  const plugins = pluginPlan(project, platform, arch, pluginToolchainKey(platform))
  validateBuildTarget(plan)
  if (build.aot) assertAotSupported(plan)
  const { outDir, buildDir } = project
  const name = `${project.name}-${platform}-${arch}`
  const macos = platform === "macos"
  const product = macos ? name + ".app" : name
  mkdirSync(buildDir, { recursive: true })
  const scratch = mkdtempSync(join(buildDir, ".package-"))
  const bundle = join(scratch, product)
  const resources = macos ? join(bundle, "Contents", "Resources") : bundle
  const app = join(resources, "app")
  try {
    await prepareBindings(project, plan)
    const application = await prepareDesktopBundle(project, join(scratch, "application"), build, join(outDir, product))
    const source = await bundlePackagedEntry(project, application)
    const host = await compileHost({ source, platform, arch, aot: build.aot, icon: project.icon?.windows }, scratch, execute)
    const system = minimumSystem(platform, oldestSystem[platform])
    const runtime = await prepareNative(project, plan)
    const builtPlugins = await preparePlugins(project, plugins, {
      ensureLlvmMingw: () => ensureLlvmMingw(project),
    })
    mkdirSync(app, { recursive: true })
    await buildAppShaderPack(project, platform, join(app, "shaders", "pack.bin"))
    writeFileSync(join(app, "app-info.json"), JSON.stringify({
      name: project.name,
      executable: project.executable,
      version: project.version,
      platform,
      arch,
      plugins: builtPlugins.map(plugin => plugin.name),
      ...(project.updater ? { updater: project.updater } : {}),
      ...(platform === "linux" ? linuxAppInfo(project) : {}),
    }))
    copyBundleFiles(application.root, application.files, app)
    const licenses = join(resources, "licenses")
    mkdirSync(licenses)
    copyLicenses(project, licenses)
    await copyNativeLicenses(project, plan, runtime, licenses)
    let archiveName
    if (macos) {
      await finishMacOSBundle(bundle, host, runtime, project, scratch, { builtPlugins, minimumVersion: system.version })
      if (options.signUpdate) {
        archiveName = `${name}.tar.gz`
        await execute("tar", ["-czf", archiveName, product], { cwd: scratch })
      }
    } else {
      cpSync(join(runtime, "native"), join(bundle, "native"), { recursive: true })
      cpSync(host, join(bundle, plan.executable))
      for (const plugin of builtPlugins) {
        cpSync(plugin.path, join(bundle, "native", plugin.filename))
      }
      if (platform === "linux") {
        finishLinuxBundle(bundle, project)
        archiveName = `${name}.tar.gz`
        await execute("tar", ["-czf", archiveName, name], { cwd: scratch })
      } else {
        archiveName = `${name}.zip`
        // Windows has no zip, but its own tar makes one. Another tar may come first on the path there.
        const [command, ...args] = process.platform === "win32"
          ? [join(process.env.SystemRoot, "System32", "tar.exe"), "-a", "-cf"] : ["zip", "-qr"]
        await execute(command, [...args, archiveName, name], { cwd: scratch })
      }
    }
    let updateFragment
    if (options.signUpdate && archiveName) {
      const privateKey = readFileSync(options.signUpdate, "utf8")
      const { sha256, signature } = signUpdateArchive(join(scratch, archiveName), privateKey)
      updateFragment = {
        version: project.version,
        target: `${platform}-${arch}`,
        platform,
        arch,
        filename: archiveName,
        sha256,
        signature,
      }
    }
    const directory = join(outDir, product)
    rmSync(directory, { recursive: true, force: true })
    renameSync(bundle, directory)
    if (macos) {
      console.log(directory)
      if (archiveName) {
        const archive = join(outDir, archiveName)
        renameSync(join(scratch, archiveName), archive)
        console.log(archive)
      }
    } else {
      const archive = join(outDir, archiveName)
      renameSync(join(scratch, archiveName), archive)
      console.log(join(directory, plan.executable))
      console.log(archive)
    }
    if (updateFragment) {
      const fragmentPath = join(outDir, `${name}.update.json`)
      writeFileSync(fragmentPath, JSON.stringify(updateFragment, null, 2) + "\n")
      console.log(fragmentPath)
    }
    if (system.limitedByBun) {
      console.warn(`[sunglint] This app needs ${macos ? "macOS" : "glibc"} ${system.version} or later, because the Bun that ` +
        "built it does. To support older systems, build with a Bun from bun.sh.")
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}
