import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import {
  backdropHorizontalShader, backdropShader, builtinBlurShader, builtinGlassShader, compositeShader,
  quadBackdropShader, quadPaintShader, quadShader, vectorMeshShader,
} from "@sunglint/ui/host"
import type { BackdropShader, PaintShader } from "@sunglint/ui"
import { runShaderTool } from "./shader-tool.mjs"

const argv = process.argv.slice(2)
const requireCompiler = argv.includes("--require-compiler") || process.env.SUNGLINT_REQUIRE_PRECOMPILED_SHADERS === "1"
const positional = argv.filter(arg => arg !== "--require-compiler")
const [target, directory, buildDirectory, manifest] = positional
if ((target !== "metal" && target !== "dx12" && target !== "vulkan") || !directory || !buildDirectory) {
  throw new Error("Usage: run-hal-shaders.mjs [--require-compiler] metal|dx12|vulkan OUTPUT BUILD [PAINT_MANIFEST]")
}

const output = resolve(directory, target)
const build = resolve(buildDirectory)
const sourceFile = (file: string) => readFileSync(new URL("../crates/hal/src/" + file, import.meta.url), "utf8")
const shaders: { name: string; layout: string; source: string; id?: number; stage?: "paint" | "backdrop" }[] = [
  { name: "QUAD", layout: "Quad", source: quadShader },
  { name: "CLEAR", layout: "Clear", source: sourceFile("clear.wgsl") },
  { name: "COMPOSITE", layout: "Surface", source: compositeShader },
  { name: "HORIZONTAL", layout: "Surface", source: backdropHorizontalShader },
  { name: "BACKDROP", layout: "Backdrop", source: backdropShader },
  { name: "BLIT", layout: "Image", source: sourceFile("blit.wgsl") },
  { name: "MESH", layout: "Mesh", source: vectorMeshShader },
]
const manifestEntries: (PaintShader | BackdropShader)[] = manifest ? (await import(/* @vite-ignore */ pathToFileURL(resolve(manifest)).href)).default : []
const builtinBackdrops: readonly BackdropShader[] = [builtinBlurShader, builtinGlassShader]
const seenKeys = new Set<string>()
for (const shader of builtinBackdrops) {
  seenKeys.add(`backdrop:${shader.id}`)
  shaders.push({
    name: `BACKDROP_${shader.id}`,
    layout: "Backdrop",
    source: quadBackdropShader(shader),
    id: shader.id,
    stage: "backdrop",
  })
}
for (const shader of manifestEntries) {
  const isBackdrop = "needsBlur" in shader || "maxDisplacement" in shader
  const stage = isBackdrop ? "backdrop" : "paint"
  const key = `${stage}:${shader.id}`
  if (!Number.isInteger(shader.id) || shader.id <= 0 || shader.id > 0xffffffff || seenKeys.has(key)) {
    throw new Error(`Invalid or duplicate ${stage} shader ID ${shader.id}.`)
  }
  seenKeys.add(key)
  shaders.push({
    name: `${isBackdrop ? "BACKDROP" : "PAINT"}_${shader.id}`,
    layout: isBackdrop ? "Backdrop" : "Quad",
    source: isBackdrop ? quadBackdropShader(shader as BackdropShader) : quadPaintShader(shader as PaintShader),
    id: shader.id,
    stage,
  })
}

mkdirSync(output, { recursive: true })
const metal = target === "metal" ? findMetalCompiler(requireCompiler) : undefined
const metalModuleCache = metal ? prepareMetalModuleCache(build) : undefined
if (target === "metal" && !metal) {
  console.warn("[shaders] Metal compiler unavailable; deferring Metal binary compilation to first run.")
}
const dx12Entries: string[][] = []
const translatedEntries: { name: string; layout: string; id?: number; stage?: "paint" | "backdrop"; fields: string }[] = []

for (const shader of shaders) {
  const { name, layout, source } = shader
  const file = name.toLowerCase()
  const translated = runShaderTool(source, ["hal", target, layout], name, build)
  if (target === "vulkan") {
    const [vertex, fragment] = translated.trim().split("\n")
    writeFileSync(join(output, file + "-vs.rs"), vertex)
    writeFileSync(join(output, file + "-fs.rs"), fragment)
    translatedEntries.push({
      name,
      layout,
      id: shader.id,
      stage: shader.stage,
      fields: `vertex: &include!("${file}-vs.rs"), fragment: &include!("${file}-fs.rs")`,
    })
    continue
  }

  const end = translated.indexOf("\n")
  const [vertex, fragment] = translated.slice(0, end).split(/\s+/)
  if (end < 0 || !vertex || !fragment) throw new Error(`Missing compiled entry points for ${name}.`)
  const nativeSource = translated.slice(end + 1)
  writeFileSync(join(output, file + ".wgsl"), source)
  if (target === "metal") {
    writeFileSync(join(output, file + ".metal"), nativeSource)
    let libraryField = "library: None"
    if (metal) {
      run([...metal, "-std=metal3.1", "-mmacosx-version-min=14.0", "-fpreserve-invariance", "-Wno-unused-variable",
        "-fmodules-cache-path=" + metalModuleCache!, "-c", file + ".metal", "-o", file + ".air"])
      run([...metal, "-o", file + ".metallib", file + ".air"])
      libraryField = `library: Some(include_bytes!("${file}.metallib"))`
    }
    translatedEntries.push({
      name,
      layout,
      id: shader.id,
      stage: shader.stage,
      fields: `${libraryField}, msl: Some(include_str!("${file}.metal")), wgsl: include_str!("${file}.wgsl"), vertex: "${vertex}", fragment: "${fragment}"`,
    })
  } else {
    writeFileSync(join(output, file + ".hlsl"), nativeSource)
    dx12Entries.push([file, vertex, fragment])
    translatedEntries.push({
      name,
      layout,
      id: shader.id,
      stage: shader.stage,
      // Populated after compileDx12 confirms whether DXC/Docker produced DXIL bytes.
      fields: "",
    })
  }
}

let dx12Precompiled = false
if (target === "dx12") {
  dx12Precompiled = compileDx12(dx12Entries, requireCompiler)
  if (!dx12Precompiled) {
    console.warn("[shaders] DX12 compiler (DXC/Docker) unavailable; deferring bytecode compilation to first run.")
  }
  for (let i = 0; i < translatedEntries.length; i++) {
    const [file, vertex, fragment] = dx12Entries[i]!
    const entry = translatedEntries[i]!
    const binaryFields = dx12Precompiled
      ? `vertex: Some(include_bytes!("${file}-vs.dxil")), fragment: Some(include_bytes!("${file}-fs.dxil"))`
      : "vertex: None, fragment: None"
    entry.fields = `${binaryFields}, hlsl: Some(include_str!("${file}.hlsl")), vertex_entry: "${vertex}", fragment_entry: "${fragment}", fallback: include_str!("${file}.wgsl")`
  }
}

const declarations = translatedEntries.map(({ name, layout, fields }) =>
  `const ${name}: StaticShader = StaticShader { name: "${name.toLowerCase()}", layout: ShaderLayout::${layout}, ${fields} };`,
)
writeFileSync(join(output, "shaders.rs"), [
  ...declarations,
  `const PAINTS: &[(u32, StaticShader)] = &[${translatedEntries.filter(entry => entry.id !== undefined && entry.stage === "paint").map(entry => `(${entry.id}, ${entry.name})`).join(", ")}];`,
  `const BACKDROPS: &[(u32, StaticShader)] = &[${translatedEntries.filter(entry => entry.id !== undefined && entry.stage === "backdrop").map(entry => `(${entry.id}, ${entry.name})`).join(", ")}];`,
  "",
].join("\n"))

function run([command, ...args]: string[], cwd = output) {
  const result = spawnSync(command, args, { cwd, stdio: "inherit" })
  if (result.status !== 0) throw new Error(`Shader build failed running ${command}.`, { cause: result.error })
}

function prepareMetalModuleCache(buildDir: string): string {
  // Clang embeds the absolute -fmodules-cache-path inside .pcm files; wipe the cache if the build path moved.
  const cacheDir = join(buildDir, "metal-module-cache")
  const marker = join(cacheDir, ".cache-path")
  let recorded: string | undefined
  try { recorded = readFileSync(marker, "utf8") } catch {}
  if (recorded !== cacheDir) {
    rmSync(cacheDir, { recursive: true, force: true })
    mkdirSync(cacheDir, { recursive: true })
    writeFileSync(marker, cacheDir)
  }
  return cacheDir
}

function findMetalCompiler(required: boolean): string[] | undefined {
  if (process.env.SUNGLINT_DISABLE_METAL_COMPILER === "1") {
    if (required) throw new Error("Metal compiler disabled via SUNGLINT_DISABLE_METAL_COMPILER.")
    return undefined
  }
  const base = ["xcrun", "-sdk", "macosx"]
  const probe = (command: string[]) => spawnSync(command[0], [...command.slice(1), "metal", "--version"], { stdio: "ignore" }).status === 0
  if (process.env.DEVELOPER_DIR || existsSync("/var/db/xcode_select_link") || existsSync("/Applications/Xcode.app")) {
    if (probe(base)) return [...base, "metal"]
    const component = spawnSync("xcodebuild", ["-showComponent", "metalToolchain", "-json"], { encoding: "utf8" })
    if (component.status === 0) {
      const { toolchainIdentifier } = JSON.parse(component.stdout)
      if (typeof toolchainIdentifier === "string") {
        const selected = [...base, "--toolchain", toolchainIdentifier]
        if (probe(selected)) return [...selected, "metal"]
      }
    }
  }
  if (required) {
    throw new Error("Metal compiler unavailable. Install the Xcode Metal Toolchain with xcodebuild -downloadComponent metalToolchain.")
  }
  return undefined
}

function compileDx12(shaders: readonly string[][], required: boolean): boolean {
  if (process.env.SUNGLINT_DISABLE_DX12_COMPILER === "1") {
    if (required) throw new Error("DX12 compiler disabled via SUNGLINT_DISABLE_DX12_COMPILER.")
    return false
  }
  // Match the HAL's language version for Naga's vector selects.
  const flags = ["-O3", "-HV", "2018", "-Wno-parentheses-equality"]
  const compiler = process.env.SUNGLINT_DXC ?? (process.platform === "win32" ? "dxc.exe" : undefined)
  if (compiler) {
    for (const [file, vertex, fragment] of shaders) {
      run([compiler, ...flags, "-T", "vs_6_0", "-E", vertex, "-Fo", file + "-vs.dxil", file + ".hlsl"])
      run([compiler, ...flags, "-T", "ps_6_0", "-E", fragment, "-Fo", file + "-fs.dxil", file + ".hlsl"])
    }
    return true
  }

  const hasDocker = spawnSync("docker", ["info"], { stdio: "ignore" }).status === 0
  if (!hasDocker) {
    if (required) {
      throw new Error("DX12 compiler unavailable. Set SUNGLINT_DXC or run with Docker available.")
    }
    return false
  }

  const archive = "linux_dxc_2026_09_28.x86_x64.tar.gz"
  const hash = "96faadc7f5c282d2ffda49804beb4c3ee38127bc252b723234e3c5cdf7aa39a1"
  const release = "v1.9.2609"
  const cache = join(build, "windows-cross")
  const tools = join(cache, "dxc-" + release)
  const dxc = join(tools, "bin", "dxc")
  if (!existsSync(dxc)) {
    mkdirSync(cache, { recursive: true })
    const scratch = mkdtempSync(join(cache, ".dxc-"))
    try {
      const downloaded = join(scratch, archive)
      run(["curl", "-fLSs", "--retry", "2", "--connect-timeout", "20", "--max-time", "300",
        "-o", downloaded, `https://github.com/microsoft/DirectXShaderCompiler/releases/download/${release}/${archive}`])
      if (createHash("sha256").update(readFileSync(downloaded)).digest("hex") !== hash) {
        throw new Error("DXC archive checksum mismatch.")
      }
      const extracted = join(scratch, "dxc")
      mkdirSync(extracted)
      run(["tar", "-xf", downloaded, "-C", extracted])
      try { renameSync(extracted, tools) } catch (error) { if (!existsSync(dxc)) throw error }
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
  }
  writeFileSync(join(output, "dx12-entries"), shaders.map(shader => shader.join(" ")).join("\n") + "\n")
  run(["docker", "run", "--rm", "--network", "none", "--platform", "linux/amd64",
    "--user", `${process.getuid!()}:${process.getgid!()}`, "--workdir", "/work",
    "-v", `${tools}:/dxc:ro`, "-v", `${output}:/work`,
    "ubuntu:24.04@sha256:fe81560990fae86dc4743202b2cb4d3df98d0bcf949173cecef15ce1127ef852",
    "sh", "-eu", "-c", `
      while read -r file vertex fragment; do
        /dxc/bin/dxc ${flags.join(" ")} -T vs_6_0 -E "$vertex" -Fo "$file-vs.dxil" "$file.hlsl"
        /dxc/bin/dxc ${flags.join(" ")} -T ps_6_0 -E "$fragment" -Fo "$file-fs.dxil" "$file.hlsl"
      done < dx12-entries
    `])
  return true
}
