import { expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { builtinGlassShader, defineShaderPaint } from "@sunglint/ui"
import { nativePlan, prepareNative } from "../src/native-build.mjs"
import { buildAppShaderPack, encodeShaderPack, PackEntryKind, PackShaderStage } from "../src/shader-pack.mjs"

const repoRoot = resolve(fileURLToPath(new URL("../../..", import.meta.url)))

async function withTempDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), "sunglint-shader-pack-"))
  try {
    return await fn(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test("prepare-hal-shaders defers binary compilation when platform shader compiler is absent unless required", async () => {
  await withTempDir(async root => {
    const out = join(root, "hal-out")
    const build = join(repoRoot, "dist/.native-build")
    const script = join(repoRoot, "packages/native/scripts/prepare-hal-shaders.ts")

    const metalFallback = Bun.spawnSync(["bun", script, "metal", out, build], {
      cwd: repoRoot,
      env: { ...process.env, SUNGLINT_DISABLE_METAL_COMPILER: "1", SUNGLINT_REQUIRE_PRECOMPILED_SHADERS: "" },
      stdout: "pipe",
      stderr: "pipe",
    })
    expect(metalFallback.exitCode).toBe(0)
    const metalRs = readFileSync(join(out, "metal/shaders.rs"), "utf8")
    expect(metalRs).toContain("library: None")
    expect(metalRs).toContain('msl: Some(include_str!("quad.metal"))')
    expect(metalRs).toContain('wgsl: include_str!("quad.wgsl")')
    expect(existsSync(join(out, "metal/quad.metallib"))).toBe(false)

    const metalStrict = Bun.spawnSync(["bun", script, "--require-compiler", "metal", out, build], {
      cwd: repoRoot,
      env: { ...process.env, SUNGLINT_DISABLE_METAL_COMPILER: "1" },
      stdout: "pipe",
      stderr: "pipe",
    })
    expect(metalStrict.exitCode).not.toBe(0)

    const dx12Fallback = Bun.spawnSync(["bun", script, "dx12", out, build], {
      cwd: repoRoot,
      env: { ...process.env, SUNGLINT_DISABLE_DX12_COMPILER: "1", SUNGLINT_REQUIRE_PRECOMPILED_SHADERS: "" },
      stdout: "pipe",
      stderr: "pipe",
    })
    expect(dx12Fallback.exitCode).toBe(0)
    const dx12Rs = readFileSync(join(out, "dx12/shaders.rs"), "utf8")
    expect(dx12Rs).toContain("vertex: None, fragment: None")
    expect(dx12Rs).toContain('hlsl: Some(include_str!("quad.hlsl"))')
    expect(dx12Rs).toContain('fallback: include_str!("quad.wgsl")')
  })
}, 60000)

test("buildAppShaderPack packages NSPK with MSL/HLSL or WGSL fallback and reuses prebuilt native addons", async () => {
  await withTempDir(async root => {
    const appRoot = join(root, "app")
    const fakeUi = join(appRoot, "node_modules/@sunglint/ui")
    const fakeNative = join(appRoot, "node_modules/@sunglint/native")
    const prebuiltPkg = join(appRoot, "node_modules/@sunglint/native-darwin-arm64")
    const manifestPath = join(appRoot, "src/shader-paints.mjs")
    mkdirSync(join(appRoot, "src"), { recursive: true })
    mkdirSync(fakeUi, { recursive: true })
    mkdirSync(fakeNative, { recursive: true })
    mkdirSync(prebuiltPkg, { recursive: true })

    writeFileSync(join(appRoot, "package.json"), JSON.stringify({ name: "shader-app", version: "1.0.0" }))
    writeFileSync(join(fakeUi, "package.json"), JSON.stringify({ name: "@sunglint/ui", version: "0.1.0" }))
    writeFileSync(join(fakeNative, "package.json"), JSON.stringify({ name: "@sunglint/native", version: "0.1.0" }))
    writeFileSync(join(prebuiltPkg, "package.json"), JSON.stringify({ name: "@sunglint/native-darwin-arm64", version: "0.1.0" }))
    writeFileSync(join(prebuiltPkg, "macos.node"), "prebuilt-macos")
    writeFileSync(join(prebuiltPkg, "metal.node"), "prebuilt-metal")

    const sampleShader = defineShaderPaint({
      name: "test-stripe",
      uniformWords: 4,
      usesTime: false,
      fields: [{ name: "tint", kind: "vec4f", offset: 0 }],
      wgsl: "var<private> uniforms: vec4f; fn preparePaint(_o: u32, _s: vec2f, _sc: f32) {} fn shade(uv: vec2f) -> vec4f { return vec4f(uv, 0.5, 1.0); }",
    })
    writeFileSync(manifestPath, `export default ${JSON.stringify([sampleShader, builtinGlassShader])};\n`)

    const project = {
      root: appRoot,
      name: "shader-app",
      executable: "shader-app",
      version: "1.0.0",
      outDir: join(appRoot, "dist"),
      buildDir: join(repoRoot, "dist/.native-build"),
      native: join(repoRoot, "packages/native"),
      ui: fakeUi,
      shaders: { source: join(appRoot, "src"), bindings: join(appRoot, "src"), manifest: manifestPath },
    }

    // With shader-tool + disabled metal compiler, pack embeds translated MSL + WGSL fallback.
    const prevMetalDisable = process.env.SUNGLINT_DISABLE_METAL_COMPILER
    const prevShaderToolDisable = process.env.SUNGLINT_DISABLE_SHADER_TOOL
    let mslPack
    let wgslPack
    try {
      process.env.SUNGLINT_DISABLE_METAL_COMPILER = "1"
      mslPack = join(root, "pack-msl.bin")
      await buildAppShaderPack(project, "macos", mslPack)
      const mslBytes = readFileSync(mslPack)
      expect(mslBytes.subarray(0, 4).toString("ascii")).toBe("NSPK")
      expect(mslBytes.readUInt32LE(8)).toBe(2)
      expect(mslBytes.toString("utf8")).toContain("sunglintPaint")
      expect(mslBytes.toString("utf8")).toContain("shadeBackdrop")

      // Without shader-tool / Cargo, pack falls back cleanly to pure WGSL NSPK entry.
      process.env.SUNGLINT_DISABLE_SHADER_TOOL = "1"
      wgslPack = join(root, "pack-wgsl.bin")
      await buildAppShaderPack({ ...project, native: fakeNative }, "macos", wgslPack)
      const wgslBytes = readFileSync(wgslPack)
      expect(wgslBytes.subarray(0, 4).toString("ascii")).toBe("NSPK")
      expect(wgslBytes.toString("utf8")).toContain("fn shade")
      expect(wgslBytes.toString("utf8")).toContain("fn shadeBackdrop")
    } finally {
      if (prevMetalDisable === undefined) delete process.env.SUNGLINT_DISABLE_METAL_COMPILER
      else process.env.SUNGLINT_DISABLE_METAL_COMPILER = prevMetalDisable
      if (prevShaderToolDisable === undefined) delete process.env.SUNGLINT_DISABLE_SHADER_TOOL
      else process.env.SUNGLINT_DISABLE_SHADER_TOOL = prevShaderToolDisable
    }

    // Installed prebuilt @sunglint/native-* still works even when project.shaders is present.
    const prebuiltProject = { ...project, native: fakeNative }
    const plan = nativePlan(prebuiltProject, "macos", "arm64")
    const runtime = await prepareNative(prebuiltProject, plan)
    expect(readFileSync(join(runtime, "native/metal.node"), "utf8")).toBe("prebuilt-metal")
  })
})

test("NSPK v2 stores the stage before each entry kind and defaults to paint", () => {
  for (const stage of [undefined, PackShaderStage.Paint, PackShaderStage.Backdrop]) {
    const encoded = encodeShaderPack([{ id: 7, stage, kind: PackEntryKind.Wgsl, wgsl: "fn main() {}" }])
    expect(encoded.readUInt32LE(4)).toBe(2)
    expect(encoded.readUInt32LE(8)).toBe(1)
    expect(encoded.readUInt32LE(12)).toBe(7)
    expect(encoded.readUInt8(16)).toBe(stage === PackShaderStage.Backdrop ? 2 : 1)
    expect(encoded.readUInt8(17)).toBe(PackEntryKind.Wgsl)
  }
})
