import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { defineBackdropShader, defineShaderPaint } from "@sunglint/ui"
import { quadBackdropShader, quadPaintShader } from "@sunglint/ui/host"
import { encodeShaderPack, PackEntryKind, PackShaderStage } from "../../cli/src/shader-pack.mjs"

const packageRoot = resolve(fileURLToPath(new URL("..", import.meta.url)))

function runWorkerCode(code: string, env: Record<string, string>) {
  const result = Bun.spawnSync(["bun", "-e", code], {
    cwd: packageRoot,
    env: { ...process.env, ...env },
    stdout: "pipe",
    stderr: "pipe",
  })
  if (result.exitCode !== 0) {
    throw new Error(`Shader cache subprocess failed (${result.exitCode}):\n${result.stderr.toString()}\n${result.stdout.toString()}`)
  }
  return JSON.parse(result.stdout.toString().trim())
}

test("Metal HAL compiles deferred shaders, paint packs, custom passes, and compute pipelines to disk cache and reloads across restarts", () => {
  const root = mkdtempSync(join(tmpdir(), "sunglint-gpu-cache-"))
  const cacheDir = join(root, "cache")
  mkdirSync(cacheDir, { recursive: true })

  try {
    const packPaint = defineShaderPaint({
      name: "packed-green-paint",
      uniformWords: 0,
      usesTime: false,
      fields: [] as const,
      wgsl: /* wgsl */ `
        fn preparePaint(_offset: u32, _size: vec2f, _scale: f32) {}
        fn shade(_uv: vec2f) -> vec4f {
          return vec4f(0.0, 1.0, 0.0, 1.0);
        }
      `,
    })
    // Stage is part of the key. Both pipelines must survive the same numeric ID.
    const lens = { ...defineBackdropShader({
      name: "packed-swap", uniformWords: 0, usesTime: false, fields: [], needsBlur: false,
      wgsl: `
        fn preparePaint(_offset: u32, _size: vec2f, _scale: f32) {}
        fn shadeBackdrop(_uv: vec2f) -> vec4f { return sunglintSampleOriginal(vec2f(0.0)).rbga; }
      `,
    }), id: packPaint.id }
    const packPath = join(root, "pack.bin")
    writeFileSync(packPath, encodeShaderPack([{
      id: packPaint.id,
      kind: PackEntryKind.Wgsl,
      vertexEntry: "vs",
      fragmentEntry: "fs",
      wgsl: quadPaintShader(packPaint),
    }, {
      id: lens.id, stage: PackShaderStage.Backdrop, kind: PackEntryKind.Wgsl, wgsl: quadBackdropShader(lens),
    }]))

    const workerCode = `
      import { defineCustomPass, defineShaderPaint, Layers, Rect, registerEffect } from "@sunglint/ui"
      import { darkTheme } from "@sunglint/tailwind"
      import { createScene } from "@sunglint/ui/host"
      import { MetalPresenter } from "./src/metal"

      const usePack = process.env.PROBE_MODE === "pack"
      if (usePack) registerEffect("packed-swap", { stage: "backdrop", shader: ${JSON.stringify(lens)} })
      const inlinePaint = defineShaderPaint({
        name: "cached-stripe-paint",
        uniformWords: 0,
        usesTime: false,
        fields: [] as const,
        wgsl: \`
          fn preparePaint(_offset: u32, _size: vec2f, _scale: f32) {}
          fn shade(uv: vec2f) -> vec4f {
            return select(vec4f(1.0, 0.0, 0.0, 1.0), vec4f(0.0, 0.0, 1.0, 1.0), uv.x > 0.5);
          }
        \`,
      })
      const packPaint = defineShaderPaint({
        name: "packed-green-paint",
        uniformWords: 0,
        usesTime: false,
        fields: [] as const,
        wgsl: \`
          fn preparePaint(_offset: u32, _size: vec2f, _scale: f32) {}
          fn shade(_uv: vec2f) -> vec4f {
            return vec4f(0.0, 1.0, 0.0, 1.0);
          }
        \`,
      })
      const customPass = defineCustomPass({
        name: "cached-custom-triangle",
        topology: "triangle-list",
        wgsl: \`
          struct PassViewport { origin: vec2f, size: vec2f, scale: f32, time: f32, params0: u32, params1: u32 }
          @group(0) @binding(0) var<uniform> vp: PassViewport;
          @vertex fn vs(@builtin(vertex_index) idx: u32) -> @builtin(position) vec4f {
            var pos = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
            return vec4f(pos[idx], 0.0, 1.0);
          }
          @fragment fn fs() -> @location(0) vec4f {
            return vec4f(0.25, 0.5, 0.75, 1.0);
          }
        \`,
      })
      const computeWgsl = \`
        @group(0) @binding(0) var<storage, read_write> outBuf: array<u32>;
        @compute @workgroup_size(1) fn main() {
          outBuf[0] = 0x12345678u;
        }
      \`

      let pending: ((now: number) => void) | undefined
      const presenter = MetalPresenter.createOffscreen()
      const noop = () => {}
      const unsupported = () => { throw new Error("Unexpected text/image operation") }
      const scene = createScene({
        presenter,
        viewport: () => ({ width: 32, height: 16, scale: 1 }),
        requestFrame(callback) { pending = callback; return () => { pending = undefined } },
        text: { measureText: unsupported, wrapEditorText: unsupported, prepareText: unsupported, prepareParagraph: unsupported, clearCache: noop },
        lineTextures: { emitText: unsupported, emitTextLine: unsupported, emitParagraph: unsupported, prune: noop, dispose: noop },
        imageTextures: { image: unsupported, svg: unsupported, prune: noop, dispose: noop },
        theme: { get: () => ({ ...darkTheme, colors: { ...darkTheme.colors, background: "#000000" } }) },
        connectInput: () => ({
          focus: { register: () => ({ focus: noop, blur: noop, focused: false }), hasTarget: () => false, remove: noop, reconcile: noop, dispose: noop },
          pointer: { reconcile: noop, dispose: noop },
          viewHost: unsupported,
          openLink: unsupported,
        }),
        onError: error => { throw error },
      })

      try {
        scene.update(() => Layers({ width: 32, height: 16, alignment: "topStart", children: [
          Rect({ width: 32, height: 16, style: { fill: usePack ? packPaint.bind({}) : inlinePaint.bind({}) } }),
          usePack && Rect({ width: 16, height: 16, style: { backdropEffect: { name: "packed-swap" } } }),
        ] }))
        pending!(0)
        const pixels = Array.from(presenter.readPixels())

        const pass = presenter.createCustomPass(customPass, { bounds: { x: 0, y: 0, width: 8, height: 8 }, vertexCount: 3 })
        presenter.releaseCustomPass(pass)
        const pipe = await presenter.gpu!.createComputePipeline({ wgsl: computeWgsl })
        const buf = presenter.gpu!.createStorageBuffer(4)
        await presenter.gpu!.dispatchCompute(pipe, [{ binding: 0, buffer: buf }], [1, 1, 1])
        const readback = await presenter.gpu!.readStorageBuffer(buf, 0, 4)
        const magic = new Uint32Array(readback.buffer, readback.byteOffset, 1)[0]
        presenter.gpu!.releaseStorageBuffer(buf)
        presenter.gpu!.releaseComputePipeline(pipe)

        console.log(JSON.stringify({ left: pixels.slice(0, 4), right: pixels.slice(24 * 4, 24 * 4 + 4), magic }))
      } finally {
        scene.dispose()
      }
    `

    const baseEnv = {
      SUNGLINT_SHADER_CACHE_DIR: cacheDir,
      SUNGLINT_DISABLE_METAL_COMPILER: "1",
    }

    // 1. Cold start with packaged NSPK shader pack.
    const coldPack = runWorkerCode(workerCode, { ...baseEnv, PROBE_MODE: "pack", SUNGLINT_SHADER_PACK: packPath })
    expect(coldPack.left).toEqual([0, 0, 255, 255])
    expect(coldPack.right).toEqual([0, 255, 0, 255])
    expect(coldPack.magic).toBe(0x12345678)

    // 2. Cold start with inline PaintShader (auto-registered from JS).
    const coldInline = runWorkerCode(workerCode, { ...baseEnv, PROBE_MODE: "inline" })
    expect(coldInline.left).toEqual([255, 0, 0, 255])
    expect(coldInline.right).toEqual([0, 0, 255, 255])
    expect(coldInline.magic).toBe(0x12345678)

    const cachedFiles = readdirSync(cacheDir).filter(name => name.endsWith(".bin")).sort()
    expect(cachedFiles.some(name => name.startsWith("layout-"))).toBe(true)
    expect(cachedFiles.some(name => name.startsWith("custom-v1-"))).toBe(true)
    expect(cachedFiles.some(name => name.startsWith("compute-v1-"))).toBe(true)
    for (const file of cachedFiles) {
      expect(readFileSync(join(cacheDir, file)).subarray(0, 4).toString("ascii")).toBe("NSHC")
    }

    // 3. Warm start across fresh processes reads directly from disk cache.
    const warmPack = runWorkerCode(workerCode, { ...baseEnv, PROBE_MODE: "pack", SUNGLINT_SHADER_PACK: packPath })
    const warmInline = runWorkerCode(workerCode, { ...baseEnv, PROBE_MODE: "inline" })
    expect(warmPack).toEqual(coldPack)
    expect(warmInline).toEqual(coldInline)

    // 4. Corrupted cache record recovers seamlessly by recompiling and overwriting with valid NSHC binary.
    const targetCache = join(cacheDir, cachedFiles[0]!)
    writeFileSync(targetCache, "CORRUPTED_CACHE")
    const recovered = runWorkerCode(workerCode, { ...baseEnv, PROBE_MODE: "inline" })
    expect(recovered).toEqual(coldInline)
    expect(readFileSync(targetCache).subarray(0, 4).toString("ascii")).toBe("NSHC")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
