import { expect, test } from "bun:test"
import { Rect, defineCustomPass, useGpuDevice, type GpuDevice } from "@sunglint/ui"
import { createComponent, createScene, type ScenePresenter } from "@sunglint/ui/host"
import { getDevelopmentAddonDirectory, setDevelopmentAddonDirectory, type NativeBackend } from "../src/gpu/addon"
import { NativePresenter } from "../src/gpu/native-presenter"
import { testDark as darkTheme } from "../../ui/test/themes"
import { Presenter } from "./gpu-backend"

const directory = process.env.SUNGLINT_HAL_TEST_DIR
const fill = /* wgsl */ `
  @group(0) @binding(0) var output: texture_storage_2d<rgba8unorm, write>;
  @group(0) @binding(2) var<storage, read_write> values: array<u32>;
  @compute @workgroup_size(1) fn fill(@builtin(global_invocation_id) id: vec3u) {
    if (all(id.xy == vec2u(0))) { values[0] += 13u; }
    textureStore(output, vec2i(id.xy), vec4f(1.0, 0.0, 0.0, 1.0));
  }
`
const read = /* wgsl */ `
  @group(0) @binding(0) var input: texture_2d<f32>;
  @group(0) @binding(1) var<storage, read_write> values: array<u32>;
  @compute @workgroup_size(1) fn main() {
    values[1] = u32(textureLoad(input, vec2i(2, 1), 0).r * 255.0);
  }
`
const writeUint = /* wgsl */ `
  @group(0) @binding(0) var<uniform> params: vec4u;
  @group(0) @binding(1) var output: texture_storage_2d<r32uint, write>;
  @compute @workgroup_size(1) fn main(@builtin(global_invocation_id) id: vec3u) {
    textureStore(output, vec2i(id.xy), vec4u(params.x + id.x + id.y * 10u, 0u, 0u, 0u));
  }
`

test("createNativeGpuDevice validates bindings and treats post-dispose release as a no-op", async () => {
  let disposed = false
  let releasedPipelines = 0
  let releasedTextures = 0
  let releasedBuffers = 0
  const backend: NativeBackend = {
    deviceName: "mock-hal",
    maxTextureDimension2D: 8192,
    render: () => true,
    uploadTexture: () => 1,
    renderVectorTexture: () => 1,
    releaseTexture: () => {},
    createStorageBuffer: () => 1,
    writeStorageBuffer: () => {},
    releaseStorageBuffer: () => {
      if (disposed) throw new Error("disposed")
      releasedBuffers++
    },
    createComputePipeline: () => 1,
    releaseComputePipeline: () => {
      if (disposed) throw new Error("disposed")
      releasedPipelines++
    },
    dispatchCompute: () => 1n,
    isComputeComplete: () => false,
    createStorageTexture: () => 1,
    releaseStorageTexture: () => {
      if (disposed) throw new Error("disposed")
      releasedTextures++
    },
    beginBufferReadback: () => 1,
    beginTextureReadback: () => 1,
    takeReadback: () => undefined,
    getGpuMemoryStats: () => new Float64Array([0, 0, 0, 0]),
    readPixels: () => new Uint8Array(0),
    dispose: () => { disposed = true },
  }
  const presenter = new NativePresenter(backend, () => ({ vertices: new Float32Array(0), indices: new Uint32Array(0) }))
  const gpu = presenter.gpu!
  expect(gpu).toBeDefined()

  const pipeline = await gpu.createComputePipeline({ wgsl: "@compute @workgroup_size(1) fn main() {}" })
  await expect(gpu.dispatchCompute(pipeline, [
    { binding: 0, buffer: 1 },
    { binding: 0, texture: 2 },
  ], [1, 1, 1])).rejects.toThrow("Duplicate compute binding.")
  await expect(gpu.dispatchCompute(pipeline, [], [0, 1, 1])).rejects.toThrow(RangeError)
  await expect(gpu.readStorageBuffer(1, -4, 4)).rejects.toThrow(RangeError)

  const pendingDispatch = gpu.dispatchCompute(pipeline, [{ binding: 0, buffer: 1 }], [1, 1, 1]).then(() => undefined, error => error)
  const pendingReadback = gpu.readStorageBuffer(1, 0, 4).then(() => undefined, error => error)
  presenter.dispose()

  const [dispatchError, readbackError] = await Promise.all([pendingDispatch, pendingReadback])
  expect(dispatchError).toBeInstanceOf(Error)
  expect((dispatchError as Error).message).toContain("disposed")
  expect(readbackError).toBeInstanceOf(Error)
  expect((readbackError as Error).message).toContain("disposed")
  expect(() => gpu.getMemoryStats()).toThrow("disposed")

  // Post-dispose releases must not throw.
  gpu.releaseComputePipeline(pipeline)
  gpu.releaseStorageTexture(1)
  gpu.releaseStorageBuffer(1)
  expect(releasedPipelines).toBe(0)
  expect(releasedTextures).toBe(0)
  expect(releasedBuffers).toBe(0)
})

test("standalone compute and async readbacks use the HAL queue without a render frame", async () => {
  const previous = getDevelopmentAddonDirectory()
  if (directory) setDevelopmentAddonDirectory(directory)
  let presenter: ReturnType<typeof Presenter.createOffscreen> | undefined
  try {
    presenter = Presenter.createOffscreen()
    const gpu = presenter.gpu
    if (!gpu) throw new Error("Expected the default native HAL renderer with standalone compute support.")
    const baseline = gpu.getMemoryStats()
    const values = gpu.createStorageBuffer(16)
    const texture = gpu.createStorageTexture({ width: 3, height: 2 })
    expect(gpu.getMemoryStats().bufferBytes - baseline.bufferBytes).toBe(16)
    expect(gpu.getMemoryStats().textureBytes - baseline.textureBytes).toBe(24)
    expect(await gpu.readStorageTexture(texture)).toEqual(new Uint8Array(24))

    // Verify clear_buffer -> copy_buffer_to_buffer ordering on immediate readback without a dispatch.
    gpu.writeStorageBuffer(values, 0, new Uint8Array(new Uint32Array([7]).buffer))
    const initial = await gpu.readStorageBuffer(values, 0, 8)
    expect(new Uint32Array(initial.buffer, initial.byteOffset, 2)).toEqual(new Uint32Array([7, 0]))

    const writer = await gpu.createComputePipeline({ wgsl: fill, entryPoint: "fill" })
    const reader = await gpu.createComputePipeline({ wgsl: read })
    const uintWriter = await gpu.createComputePipeline({ wgsl: writeUint })

    await expect(gpu.dispatchCompute(writer, [{ binding: 0, texture }], [3, 2, 1])).rejects.toThrow()
    await expect(gpu.dispatchCompute(writer, [
      { binding: 0, texture },
      { binding: 0, buffer: values },
    ], [3, 2, 1])).rejects.toThrow("Duplicate compute binding.")

    const writing = gpu.dispatchCompute(writer, [{ binding: 2, buffer: values }, { binding: 0, texture }], [3, 2, 1])
    const reading = gpu.dispatchCompute(reader, [{ binding: 0, texture }, { binding: 1, buffer: values }], [1, 1, 1])
    const bufferResult = gpu.readStorageBuffer(values, 0, 8)
    const textureResult = gpu.readStorageTexture(texture)
    gpu.releaseComputePipeline(writer)
    gpu.releaseComputePipeline(reader)
    gpu.releaseStorageBuffer(values)
    gpu.releaseStorageTexture(texture)
    const [bytes, pixels] = await Promise.all([bufferResult, textureResult, writing, reading])
    expect(new Uint32Array(bytes.buffer, bytes.byteOffset, 2)).toEqual(new Uint32Array([20, 255]))
    expect(pixels).toEqual(Uint8Array.from(Array.from({ length: 6 }, () => [255, 0, 0, 255]).flat()))

    // Exercise uniform buffer + r32uint storage texture and burst > IN_FLIGHT concurrent dispatches.
    const uniform = gpu.createStorageBuffer(16)
    gpu.writeStorageBuffer(uniform, 0, new Uint8Array(new Uint32Array([100, 0, 0, 0]).buffer))
    const uintTex = gpu.createStorageTexture({ width: 2, height: 2, format: "r32uint" })
    const burst = Array.from({ length: 8 }, () =>
      gpu.dispatchCompute(uintWriter, [{ binding: 0, buffer: uniform }, { binding: 1, texture: uintTex }], [2, 2, 1]))
    const uintPixels = await Promise.all([gpu.readStorageTexture(uintTex), ...burst]).then(([raw]) => raw)
    expect(new Uint32Array(uintPixels.buffer, uintPixels.byteOffset, 4)).toEqual(new Uint32Array([100, 101, 110, 111]))
    gpu.releaseComputePipeline(uintWriter)
    gpu.releaseStorageBuffer(uniform)
    gpu.releaseStorageTexture(uintTex)

    expect(gpu.getMemoryStats().textureBytes).toBe(baseline.textureBytes)

    // Releasing after presenter disposal must remain a safe no-op.
    presenter.dispose()
    presenter = undefined
    gpu.releaseComputePipeline(uintWriter)
    gpu.releaseStorageTexture(uintTex)
    gpu.releaseStorageBuffer(uniform)
  } finally {
    presenter?.dispose()
    if (directory) setDevelopmentAddonDirectory(previous ?? "")
  }
})

function withHalPresenter(run: (presenter: InstanceType<typeof Presenter>) => Promise<void> | void) {
  return async () => {
    const previous = getDevelopmentAddonDirectory()
    if (directory) setDevelopmentAddonDirectory(directory)
    const presenter = Presenter.createOffscreen()
    try {
      await run(presenter)
    } finally {
      presenter.dispose()
      if (directory) setDevelopmentAddonDirectory(previous ?? "")
    }
  }
}

test("HAL storage textures support rgba16float, r32float, and r32uint round-trips", withHalPresenter(async presenter => {
  const gpu = presenter.gpu!
  const writeF32 = await gpu.createComputePipeline({ wgsl: /* wgsl */ `
    @group(0) @binding(0) var dst: texture_storage_2d<r32float, write>;
    @compute @workgroup_size(1) fn main(@builtin(global_invocation_id) id: vec3u) {
      textureStore(dst, vec2i(id.xy), vec4f(f32(id.x + id.y * 4u) + 0.5, 0.0, 0.0, 0.0));
    }
  ` })
  const copyF32 = await gpu.createComputePipeline({ wgsl: /* wgsl */ `
    @group(0) @binding(0) var src: texture_2d<f32>;
    @group(0) @binding(1) var<storage, read_write> out: array<f32>;
    @compute @workgroup_size(1) fn main(@builtin(global_invocation_id) id: vec3u) {
      out[id.x + id.y * 2u] = textureLoad(src, vec2i(id.xy), 0).r;
    }
  ` })
  const writeF16 = await gpu.createComputePipeline({ wgsl: /* wgsl */ `
    @group(0) @binding(0) var dst: texture_storage_2d<rgba16float, write>;
    @compute @workgroup_size(1) fn main(@builtin(global_invocation_id) id: vec3u) {
      textureStore(dst, vec2i(id.xy), vec4f(1.0, 0.5, 0.25, 1.0));
    }
  ` })
  const f32Tex = gpu.createStorageTexture({ width: 2, height: 2, format: "r32float" })
  const f16Tex = gpu.createStorageTexture({ width: 2, height: 1, format: "rgba16float" })
  const outBuf = gpu.createStorageBuffer(16)
  try {
    await gpu.dispatchCompute(writeF32, [{ binding: 0, texture: f32Tex }], [2, 2, 1])
    await gpu.dispatchCompute(copyF32, [{ binding: 0, texture: f32Tex }, { binding: 1, buffer: outBuf }], [2, 2, 1])
    const texBytes = await gpu.readStorageTexture(f32Tex)
    const bufBytes = await gpu.readStorageBuffer(outBuf)
    expect(new Float32Array(texBytes.buffer, texBytes.byteOffset, 4)).toEqual(new Float32Array([0.5, 1.5, 4.5, 5.5]))
    expect(new Float32Array(bufBytes.buffer, bufBytes.byteOffset, 4)).toEqual(new Float32Array([0.5, 1.5, 4.5, 5.5]))

    await gpu.dispatchCompute(writeF16, [{ binding: 0, texture: f16Tex }], [2, 1, 1])
    const f16Bytes = await gpu.readStorageTexture(f16Tex)
    expect(f16Bytes.byteLength).toBe(16)
    // IEEE 754 binary16: 1.0 = 0x3c00, 0.5 = 0x3800, 0.25 = 0x3400
    expect(new Uint16Array(f16Bytes.buffer, f16Bytes.byteOffset, 8)).toEqual(
      new Uint16Array([0x3c00, 0x3800, 0x3400, 0x3c00, 0x3c00, 0x3800, 0x3400, 0x3c00]),
    )
  } finally {
    gpu.releaseComputePipeline(writeF32)
    gpu.releaseComputePipeline(copyF32)
    gpu.releaseComputePipeline(writeF16)
    gpu.releaseStorageTexture(f32Tex)
    gpu.releaseStorageTexture(f16Tex)
    gpu.releaseStorageBuffer(outBuf)
  }
}))

test("HAL compute enforces aliasing, read-only sharing, format matching, and WAW write order", withHalPresenter(async presenter => {
  const gpu = presenter.gpu!
  // Consecutive overlapping writes before readback must preserve final bytes (COPY_DST -> COPY_DST barrier).
  const overlapBuf = gpu.createStorageBuffer(16)
  gpu.writeStorageBuffer(overlapBuf, 0, new Uint8Array(new Uint32Array([1, 2, 3, 4]).buffer))
  gpu.writeStorageBuffer(overlapBuf, 4, new Uint8Array(new Uint32Array([20, 30]).buffer))
  gpu.writeStorageBuffer(overlapBuf, 8, new Uint8Array(new Uint32Array([300]).buffer))
  const overlapBytes = await gpu.readStorageBuffer(overlapBuf)
  expect(new Uint32Array(overlapBytes.buffer, overlapBytes.byteOffset, 4)).toEqual(new Uint32Array([1, 20, 300, 4]))

  // Read-only aliasing (same buffer bound as uniform + storage read) is allowed.
  const sharedRead = await gpu.createComputePipeline({ wgsl: /* wgsl */ `
    @group(0) @binding(0) var<uniform> u: vec4u;
    @group(0) @binding(1) var<storage, read> s: array<u32>;
    @group(0) @binding(2) var<storage, read_write> out: array<u32>;
    @compute @workgroup_size(1) fn main() { out[0] = u.x + s[1]; }
  ` })
  const outBuf = gpu.createStorageBuffer(16)
  await gpu.dispatchCompute(sharedRead, [
    { binding: 0, buffer: overlapBuf },
    { binding: 1, buffer: overlapBuf },
    { binding: 2, buffer: outBuf },
  ], [1, 1, 1])
  const sumBytes = await gpu.readStorageBuffer(outBuf, 0, 4)
  expect(new Uint32Array(sumBytes.buffer, sumBytes.byteOffset, 1)[0]).toBe(21)

  // Writable buffer aliasing must be rejected.
  await expect(gpu.dispatchCompute(sharedRead, [
    { binding: 0, buffer: overlapBuf },
    { binding: 1, buffer: outBuf },
    { binding: 2, buffer: outBuf },
  ], [1, 1, 1])).rejects.toThrow("alias")

  // Writable texture aliasing and format mismatch must be rejected.
  const rwTexPipe = await gpu.createComputePipeline({ wgsl: /* wgsl */ `
    @group(0) @binding(0) var src: texture_2d<f32>;
    @group(0) @binding(1) var dst: texture_storage_2d<rgba8unorm, write>;
    @compute @workgroup_size(1) fn main() {
      textureStore(dst, vec2i(0, 0), textureLoad(src, vec2i(0, 0), 0));
    }
  ` })
  const rgbaTex = gpu.createStorageTexture({ width: 1, height: 1, format: "rgba8unorm" })
  const uintTex = gpu.createStorageTexture({ width: 1, height: 1, format: "r32uint" })
  await expect(gpu.dispatchCompute(rwTexPipe, [
    { binding: 0, texture: rgbaTex },
    { binding: 1, texture: rgbaTex },
  ], [1, 1, 1])).rejects.toThrow("alias")
  await expect(gpu.dispatchCompute(rwTexPipe, [
    { binding: 0, texture: uintTex },
    { binding: 1, texture: rgbaTex },
  ], [1, 1, 1])).rejects.toThrow("format")

  // Buffer smaller than shader uniform minimum size (16 bytes for vec4u) must be rejected.
  const tinyBuf = gpu.createStorageBuffer(4)
  await expect(gpu.dispatchCompute(sharedRead, [
    { binding: 0, buffer: tinyBuf },
    { binding: 1, buffer: overlapBuf },
    { binding: 2, buffer: outBuf },
  ], [1, 1, 1])).rejects.toThrow("size")

  // Non-group-0 shaders and missing entry points must be rejected.
  await expect(gpu.createComputePipeline({ wgsl: /* wgsl */ `
    @group(1) @binding(0) var<storage, read_write> x: array<u32>;
    @compute @workgroup_size(1) fn main() { x[0] = 1u; }
  ` })).rejects.toThrow("group 0")
  await expect(gpu.createComputePipeline({
    wgsl: "@compute @workgroup_size(1) fn main() {}",
    entryPoint: "missing",
  })).rejects.toThrow("entry point")

  gpu.releaseComputePipeline(sharedRead)
  gpu.releaseComputePipeline(rwTexPipe)
  gpu.releaseStorageBuffer(overlapBuf)
  gpu.releaseStorageBuffer(outBuf)
  gpu.releaseStorageBuffer(tinyBuf)
  gpu.releaseStorageTexture(rgbaTex)
  gpu.releaseStorageTexture(uintTex)
}))

test("standalone compute feeds a CustomPass draw and cancelled texture uploads release cleanly", withHalPresenter(async presenter => {
  const gpu = presenter.gpu!
  const baselineTextures = gpu.getMemoryStats().textureBytes

  // Create, write, grow, and immediately release a texture before any render frame to verify pending-op pruning.
  const tempTex = presenter.textureRegions!.createTexture(16, 16, 1)
  presenter.textureRegions!.writeTexture(tempTex, 0, 0, 2, 2, new Uint8Array(16), 0)
  presenter.textureRegions!.growTextureArray!(tempTex, 2)
  presenter.textureRegions!.writeTexture(tempTex, 0, 0, 2, 2, new Uint8Array(16), 1)
  presenter.releaseTexture(tempTex)
  expect(gpu.getMemoryStats().textureBytes).toBe(baselineTextures)

  // Compute writes a solid green color into a storage buffer consumed by a CustomPass.
  const colorBuf = gpu.createStorageBuffer(16)
  const makeGreen = await gpu.createComputePipeline({ wgsl: /* wgsl */ `
    @group(0) @binding(0) var<storage, read_write> color: vec4f;
    @compute @workgroup_size(1) fn main() { color = vec4f(0.0, 1.0, 0.0, 1.0); }
  ` })
  await gpu.dispatchCompute(makeGreen, [{ binding: 0, buffer: colorBuf }], [1, 1, 1])
  gpu.releaseComputePipeline(makeGreen)

  const solidPass = defineCustomPass({
    name: "compute-fed-solid",
    wgsl: /* wgsl */ `
      struct Viewport { origin: vec2f, size: vec2f, scale: f32, time: f32, p0: f32, p1: f32 };
      @group(0) @binding(0) var<uniform> vp: Viewport;
      @group(0) @binding(2) var<storage, read> color: vec4f;
      @vertex fn vs(@builtin(vertex_index) idx: u32) -> @builtin(position) vec4f {
        var pos = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
        return vec4f(pos[idx], 0.0, 1.0);
      }
      @fragment fn fs() -> @location(0) vec4f { return color; }
    `,
    topology: "triangle-list",
  })
  const handle = presenter.createCustomPass(solidPass, { vertexCount: 3, data0: colorBuf })

  let seenGpu: GpuDevice | undefined
  let pending: ((now: number) => void) | undefined
  const noop = () => {}
  const unsupported = () => { throw new Error("Unexpected call") }
  const scene = createScene({
    viewport: () => ({ width: 16, height: 16, scale: 1 }),
    requestFrame(cb) { pending = cb; return () => { pending = undefined } },
    presenter: presenter as ScenePresenter,
    text: { measureText: unsupported, wrapEditorText: unsupported, prepareText: unsupported, prepareParagraph: unsupported, clearCache: noop },
    lineTextures: { emitText: unsupported, emitTextLine: unsupported, emitParagraph: unsupported, prune: noop, dispose: noop },
    imageTextures: { image: unsupported, svg: unsupported, prune: noop, dispose: noop },
    connectInput: () => ({
      focus: { register: unsupported, hasTarget: () => false, remove: noop, reconcile: noop, dispose: noop },
      pointer: { reconcile: noop, dispose: noop }, viewHost: unsupported, openLink: unsupported,
    }),
    theme: { get: () => darkTheme },
    onError: err => { throw err },
  })
  try {
    function View() {
      seenGpu = useGpuDevice().get()
      return Rect({
        width: 16,
        height: 16,
        draw(canvas) {
          canvas.drawCustom?.(0, 0, 16, 16, handle)
        },
      })
    }
    scene.update(() => createComponent(View, {}))
    pending!(0)
    expect(seenGpu).toBe(gpu)
    const pixels = presenter.readPixels()
    // Center pixel (8, 8) should be opaque green written by the standalone compute pass.
    const offset = (8 * 16 + 8) * 4
    expect([pixels[offset], pixels[offset + 1], pixels[offset + 2], pixels[offset + 3]]).toEqual([0, 255, 0, 255])
  } finally {
    presenter.releaseCustomPass(handle)
    gpu.releaseStorageBuffer(colorBuf)
    scene.dispose()
  }
}))
