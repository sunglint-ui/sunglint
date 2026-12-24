import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"

const PACK_MAGIC = Buffer.from("NSPK", "ascii")
const PACK_VERSION = 2

export const PackShaderStage = {
  Paint: 1,
  Backdrop: 2,
}

export const PackEntryKind = {
  MetalLib: 1,
  Msl: 2,
  Dxil: 3,
  Hlsl: 4,
  SpirV: 5,
  Wgsl: 6,
}

function pushBytes(chunks, buf) {
  const len = Buffer.allocUnsafe(4)
  len.writeUInt32LE(buf.byteLength, 0)
  chunks.push(len, buf)
}

function pushString(chunks, text) {
  pushBytes(chunks, Buffer.from(text, "utf8"))
}

export function encodeShaderPack(entries) {
  const chunks = [PACK_MAGIC]
  const header = Buffer.allocUnsafe(8)
  header.writeUInt32LE(PACK_VERSION, 0)
  header.writeUInt32LE(entries.length, 4)
  chunks.push(header)

  for (const entry of entries) {
    const meta = Buffer.allocUnsafe(6)
    meta.writeUInt32LE(entry.id >>> 0, 0)
    meta.writeUInt8(entry.stage ?? PackShaderStage.Paint, 4)
    meta.writeUInt8(entry.kind, 5)
    chunks.push(meta)
    pushString(chunks, entry.vertexEntry ?? "vs")
    pushString(chunks, entry.fragmentEntry ?? "fs")
    pushBytes(chunks, entry.primary ?? Buffer.alloc(0))
    pushBytes(chunks, entry.secondary ?? Buffer.alloc(0))
    pushString(chunks, entry.wgsl)
  }
  return Buffer.concat(chunks)
}

function findMetalCompiler() {
  if (process.env.SUNGLINT_DISABLE_METAL_COMPILER === "1") return undefined
  if (process.platform !== "darwin") return undefined
  if (!process.env.DEVELOPER_DIR && !existsSync("/var/db/xcode_select_link") && !existsSync("/Applications/Xcode.app")) {
    return undefined
  }
  const base = ["xcrun", "-sdk", "macosx"]
  const probe = cmd => spawnSync(cmd[0], [...cmd.slice(1), "metal", "--version"], { stdio: "ignore" }).status === 0
  if (probe(base)) return [...base, "metal"]
  const component = spawnSync("xcodebuild", ["-showComponent", "metalToolchain", "-json"], { encoding: "utf8" })
  if (component.status === 0) {
    try {
      const { toolchainIdentifier } = JSON.parse(component.stdout)
      if (typeof toolchainIdentifier === "string") {
        const selected = [...base, "--toolchain", toolchainIdentifier]
        if (probe(selected)) return [...selected, "metal"]
      }
    } catch {
      // Ignore malformed xcodebuild metadata and defer compilation to first run.
    }
  }
  return undefined
}

function findDxcCompiler() {
  if (process.env.SUNGLINT_DISABLE_DX12_COMPILER === "1") return undefined
  const env = process.env.SUNGLINT_DXC
  if (env) return env
  if (process.platform === "win32") {
    if (spawnSync("dxc.exe", ["--version"], { stdio: "ignore" }).status === 0) return "dxc.exe"
  }
  return undefined
}

async function loadShaderToolRunner(project) {
  if (process.env.SUNGLINT_DISABLE_SHADER_TOOL === "1") return undefined
  const shaderToolToml = join(project.native, "crates", "shader-tool", "Cargo.toml")
  const shaderToolMjs = join(project.native, "scripts", "shader-tool.mjs")
  if (!existsSync(shaderToolToml) || !existsSync(shaderToolMjs)) return undefined
  if (spawnSync("cargo", ["--version"], { stdio: "ignore" }).status !== 0) return undefined
  const mod = await import(pathToFileURL(shaderToolMjs).href)
  return mod.runShaderTool
}

function compileMetalLibrary(metal, msl, buildDir) {
  const scratch = mkdtempSync(join(buildDir, ".pack-metal-"))
  try {
    writeFileSync(join(scratch, "paint.metal"), msl)
    const moduleCache = join(buildDir, "metal-module-cache")
    const air = spawnSync(metal[0], [
      ...metal.slice(1), "-std=metal3.1", "-mmacosx-version-min=14.0",
      "-fpreserve-invariance", "-Wno-unused-variable", `-fmodules-cache-path=${moduleCache}`,
      "-c", "paint.metal", "-o", "paint.air",
    ], { cwd: scratch, stdio: "inherit" })
    if (air.status !== 0) return undefined
    const lib = spawnSync(metal[0], [...metal.slice(1), "-o", "paint.metallib", "paint.air"], { cwd: scratch, stdio: "inherit" })
    if (lib.status !== 0) return undefined
    return readFileSync(join(scratch, "paint.metallib"))
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

function compileDxcPair(dxc, hlsl, vertex, fragment, buildDir) {
  const scratch = mkdtempSync(join(buildDir, ".pack-dxc-"))
  try {
    writeFileSync(join(scratch, "paint.hlsl"), hlsl)
    const flags = ["-O3", "-HV", "2018", "-Wno-parentheses-equality"]
    const vs = spawnSync(dxc, [...flags, "-T", "vs_6_0", "-E", vertex, "-Fo", "vs.dxil", "paint.hlsl"], { cwd: scratch, stdio: "inherit" })
    if (vs.status !== 0) return undefined
    const fs = spawnSync(dxc, [...flags, "-T", "ps_6_0", "-E", fragment, "-Fo", "fs.dxil", "paint.hlsl"], { cwd: scratch, stdio: "inherit" })
    if (fs.status !== 0) return undefined
    return {
      vertex: readFileSync(join(scratch, "vs.dxil")),
      fragment: readFileSync(join(scratch, "fs.dxil")),
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

/**
 * Package application paint shaders into `pack.bin`, precompiling binaries when the
 * target compiler is available and deferring to WGSL/source fallback when absent.
 */
export async function buildAppShaderPack(project, platform, outputFile) {
  if (!project.shaders?.manifest) return undefined
  const manifestUrl = pathToFileURL(resolve(project.shaders.manifest)).href + `?t=${Date.now()}`
  const paints = (await import(manifestUrl)).default
  if (!Array.isArray(paints) || paints.length === 0) return undefined

  const { quadBackdropShader, quadPaintShader } = await import("@sunglint/ui/host")
  const runShaderTool = await loadShaderToolRunner(project)
  const metal = platform === "macos" ? findMetalCompiler() : undefined
  const dxc = platform === "windows" ? findDxcCompiler() : undefined
  const entries = []
  const ids = new Set()

  for (const shader of paints) {
    const isBackdrop = "needsBlur" in shader || "maxDisplacement" in shader || shader.stage === "backdrop"
    const stage = isBackdrop ? PackShaderStage.Backdrop : PackShaderStage.Paint
    const dedupKey = `${stage}:${shader.id}`
    if (!Number.isInteger(shader.id) || shader.id <= 0 || shader.id >= 0xffffffff || ids.has(dedupKey)) {
      throw new Error(`Invalid or duplicate shader ID ${shader.id}.`)
    }
    ids.add(dedupKey)
    const wgsl = isBackdrop ? quadBackdropShader(shader) : quadPaintShader(shader)

    if (!runShaderTool) {
      entries.push({
        id: shader.id,
        stage,
        kind: PackEntryKind.Wgsl,
        vertexEntry: "vs",
        fragmentEntry: "fs",
        primary: Buffer.alloc(0),
        secondary: Buffer.alloc(0),
        wgsl,
      })
      continue
    }

    const target = platform === "macos" ? "metal" : "dx12"
    const layoutName = isBackdrop ? "Backdrop" : "Quad"
    const translated = runShaderTool(wgsl, ["hal", target, layoutName], shader.name, project.buildDir)
    const newline = translated.indexOf("\n")
    const [vertexEntry, fragmentEntry] = translated.slice(0, newline).trim().split(/\s+/)
    const nativeSource = translated.slice(newline + 1)

    if (platform === "macos") {
      const metallib = metal ? compileMetalLibrary(metal, nativeSource, project.buildDir) : undefined
      entries.push(metallib ? {
        id: shader.id,
        stage,
        kind: PackEntryKind.MetalLib,
        vertexEntry,
        fragmentEntry,
        primary: metallib,
        secondary: Buffer.alloc(0),
        wgsl,
      } : {
        id: shader.id,
        stage,
        kind: PackEntryKind.Msl,
        vertexEntry,
        fragmentEntry,
        primary: Buffer.from(nativeSource, "utf8"),
        secondary: Buffer.alloc(0),
        wgsl,
      })
    } else {
      const dxil = dxc ? compileDxcPair(dxc, nativeSource, vertexEntry, fragmentEntry, project.buildDir) : undefined
      entries.push(dxil ? {
        id: shader.id,
        stage,
        kind: PackEntryKind.Dxil,
        vertexEntry,
        fragmentEntry,
        primary: dxil.vertex,
        secondary: dxil.fragment,
        wgsl,
      } : {
        id: shader.id,
        stage,
        kind: PackEntryKind.Hlsl,
        vertexEntry,
        fragmentEntry,
        primary: Buffer.from(nativeSource, "utf8"),
        secondary: Buffer.alloc(0),
        wgsl,
      })
    }
  }

  const encoded = encodeShaderPack(entries)
  mkdirSync(dirname(outputFile), { recursive: true })
  writeFileSync(outputFile, encoded)
  return outputFile
}
