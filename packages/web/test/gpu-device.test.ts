import { expect, test } from "bun:test"
import { Presenter } from "../src/render/gpu"
import { WebGpuDevice } from "../src/render/gpu-device"
import { WebGpuMemory } from "../src/render/gpu-memory"

// Provide WebGPU bitflag constants in Bun's headless test environment.
const g = globalThis as Record<string, unknown>
g.GPUBufferUsage ??= { MAP_READ: 0x0001, MAP_WRITE: 0x0002, COPY_SRC: 0x0004, COPY_DST: 0x0008, INDEX: 0x0010, VERTEX: 0x0020, UNIFORM: 0x0040, STORAGE: 0x0080 }
g.GPUTextureUsage ??= { COPY_SRC: 0x01, COPY_DST: 0x02, TEXTURE_BINDING: 0x04, STORAGE_BINDING: 0x08, RENDER_ATTACHMENT: 0x10 }
g.GPUMapMode ??= { READ: 0x0001, WRITE: 0x0002 }

interface FakeBuffer {
  readonly size: number
  readonly usage: number
  readonly data: Uint8Array
  destroyed: boolean
  destroy(): void
  mapAsync(): Promise<void>
  getMappedRange(): ArrayBuffer
}

interface FakeTexture {
  readonly width: number
  readonly height: number
  readonly depthOrArrayLayers: number
  readonly mipLevelCount: number
  readonly sampleCount: number
  readonly format: GPUTextureFormat
  readonly data: Uint8Array
  destroyed: boolean
  destroy(): void
  createView(): object
}

function createFakeWebGpu() {
  const errorStack: (GPUError | null)[] = []
  const storageBuffers = new Map<number, FakeBuffer>()
  let nextStorage = 1

  const device = {
    limits: {
      maxTextureDimension2D: 8192,
      maxBufferSize: 1024 * 1024,
      maxComputeWorkgroupsPerDimension: 65535,
      maxBindingsPerBindGroup: 16,
    },
    createBuffer(desc: GPUBufferDescriptor): FakeBuffer {
      const data = new Uint8Array(desc.size)
      return {
        size: desc.size,
        usage: desc.usage,
        data,
        destroyed: false,
        destroy() { this.destroyed = true },
        async mapAsync() {},
        getMappedRange() { return data.buffer },
      }
    },
    createTexture(desc: GPUTextureDescriptor): FakeTexture {
      const size = desc.size as { width: number; height: number; depthOrArrayLayers?: number }
      const width = size.width
      const height = size.height
      const bpp = desc.format === "rgba16float" ? 8 : 4
      return {
        width,
        height,
        depthOrArrayLayers: size.depthOrArrayLayers ?? 1,
        mipLevelCount: desc.mipLevelCount ?? 1,
        sampleCount: desc.sampleCount ?? 1,
        format: desc.format,
        data: new Uint8Array(width * height * bpp),
        destroyed: false,
        destroy() { this.destroyed = true },
        createView() { return { texture: this } },
      }
    },
    createShaderModule() { return {} },
    async createComputePipelineAsync() {
      return { getBindGroupLayout: () => ({}) }
    },
    createBindGroup() { return {} },
    pushErrorScope() { errorStack.push(null) },
    async popErrorScope() { return errorStack.pop() ?? null },
    createCommandEncoder() {
      const ops: (() => void)[] = []
      return {
        beginComputePass() {
          return {
            setPipeline() {},
            setBindGroup() {},
            dispatchWorkgroups() {},
            end() {},
          }
        },
        copyBufferToBuffer(src: FakeBuffer, srcOffset: number, dst: FakeBuffer, dstOffset: number, size: number) {
          ops.push(() => dst.data.set(src.data.subarray(srcOffset, srcOffset + size), dstOffset))
        },
        copyTextureToBuffer(
          src: { texture: FakeTexture },
          dst: { buffer: FakeBuffer; bytesPerRow: number },
          extent: { width: number; height: number },
        ) {
          const bpp = src.texture.format === "rgba16float" ? 8 : 4
          const row = extent.width * bpp
          ops.push(() => {
            for (let y = 0; y < extent.height; y++) {
              dst.buffer.data.set(src.texture.data.subarray(y * row, (y + 1) * row), y * dst.bytesPerRow)
            }
          })
        },
        finish() { return { ops } },
      }
    },
    queue: {
      submit(commands: readonly { ops: (() => void)[] }[]) {
        for (const cmd of commands) for (const op of cmd.ops) op()
      },
      async onSubmittedWorkDone() {},
    },
  }

  const memory = new WebGpuMemory(device as unknown as GPUDevice)
  const storage = {
    createStorageBuffer(byteLength: number): number {
      if (!Number.isInteger(byteLength) || byteLength <= 0 || byteLength % 4 !== 0) {
        throw new RangeError("Storage buffer size must be a positive multiple of four.")
      }
      const buffer = memory.createBuffer({ size: byteLength, usage: 0 }) as unknown as FakeBuffer
      const id = nextStorage++
      storageBuffers.set(id, buffer)
      return id
    },
    writeStorageBuffer(id: number, offset: number, data: Uint8Array): void {
      const buffer = storageBuffers.get(id)
      if (!buffer) throw new Error("Unknown storage buffer.")
      buffer.data.set(data, offset)
    },
    releaseStorageBuffer(id: number): void {
      memory.destroyBuffer(storageBuffers.get(id) as unknown as GPUBuffer | undefined)
      storageBuffers.delete(id)
    },
    getStorageBuffer(id: number): GPUBuffer | undefined {
      return storageBuffers.get(id) as unknown as GPUBuffer | undefined
    },
  }

  return { device, memory, storage, gpu: new WebGpuDevice(device as unknown as GPUDevice, memory, storage) }
}

test("WebGpuMemory tracks mip, array, sample, and buffer payload sizes", () => {
  const { memory } = createFakeWebGpu()
  const buf = memory.createBuffer({ size: 20, usage: 0 })
  const tex = memory.createTexture({
    size: { width: 4, height: 4, depthOrArrayLayers: 2 },
    mipLevelCount: 3, // 4x4 + 2x2 + 1x1 = 21 texels * 2 layers * 8 bpp = 336 bytes
    format: "rgba16float",
    usage: 0,
  })
  expect(memory.stats()).toEqual({ bufferBytes: 20, textureBytes: 336, bufferCount: 1, textureCount: 1 })
  memory.destroyBuffer(buf)
  memory.destroyTexture(tex)
  expect(memory.stats()).toEqual({ bufferBytes: 0, textureBytes: 0, bufferCount: 0, textureCount: 0 })
})

test("WebGpuDevice validates duplicate bindings, reads packed buffer/texture rows, and cleans up on dispose", async () => {
  const { gpu, storage } = createFakeWebGpu()
  const buf = gpu.createStorageBuffer(8)
  expect(gpu.getMemoryStats().bufferBytes).toBe(8)
  gpu.writeStorageBuffer(buf, 0, new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]))
  expect(await gpu.readStorageBuffer(buf)).toEqual(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]))
  expect(await gpu.readStorageBuffer(buf, 4, 4)).toEqual(new Uint8Array([5, 6, 7, 8]))

  const tex = gpu.createStorageTexture({ width: 3, height: 2, format: "rgba8unorm" })
  expect(gpu.getMemoryStats().textureBytes).toBe(24)
  // Unpads 256-byte rows back to tightly packed 3*4*2 = 24 bytes and destroys staging buffer.
  expect(await gpu.readStorageTexture(tex)).toEqual(new Uint8Array(24))
  expect(gpu.getMemoryStats().bufferBytes).toBe(8)

  const pipeline = await gpu.createComputePipeline({ wgsl: "@compute @workgroup_size(1) fn main() {}" })
  await expect(gpu.dispatchCompute(pipeline, [
    { binding: 0, buffer: buf },
    { binding: 0, texture: tex },
  ], [1, 1, 1])).rejects.toThrow("Duplicate compute binding.")
  await expect(gpu.dispatchCompute(pipeline, [], [0, 1, 1])).rejects.toThrow(RangeError)
  await gpu.dispatchCompute(pipeline, [{ binding: 0, buffer: buf }, { binding: 1, texture: tex }], [1, 1, 1])

  gpu.dispose()
  expect(gpu.getMemoryStats.bind(gpu)).toThrow("disposed")
  // Releasing after dispose is a safe no-op matching NativeGpuDevice.
  gpu.releaseComputePipeline(pipeline)
  gpu.releaseStorageTexture(tex)
  gpu.releaseStorageBuffer(buf)
  expect(storage.getStorageBuffer(buf)).toBeUndefined()
})

test("WebGpuDevice supports all portable formats, empty bindings, validation errors, and in-flight dispose", async () => {
  const { device, gpu } = createFakeWebGpu()

  // rgba16float (8 B/px), r32float (4 B/px), r32uint (4 B/px) row unpadding
  const f16Tex = gpu.createStorageTexture({ width: 3, height: 2, format: "rgba16float" })
  const f32Tex = gpu.createStorageTexture({ width: 3, height: 2, format: "r32float" })
  const u32Tex = gpu.createStorageTexture({ width: 3, height: 2, format: "r32uint" })
  expect((await gpu.readStorageTexture(f16Tex)).byteLength).toBe(3 * 2 * 8)
  expect((await gpu.readStorageTexture(f32Tex)).byteLength).toBe(3 * 2 * 4)
  expect((await gpu.readStorageTexture(u32Tex)).byteLength).toBe(3 * 2 * 4)
  expect(gpu.getMemoryStats().textureBytes).toBe(3 * 2 * (8 + 4 + 4))

  const pipeline = await gpu.createComputePipeline({ wgsl: "@compute @workgroup_size(1) fn main() {}" })
  // Zero-binding shader skips bind group creation cleanly.
  await gpu.dispatchCompute(pipeline, [], [1, 1, 1])

  // Invalid binding descriptors and unknown IDs
  const buf = gpu.createStorageBuffer(4)
  await expect(gpu.dispatchCompute(999, [], [1, 1, 1])).rejects.toThrow("Unknown compute pipeline.")
  await expect(gpu.dispatchCompute(pipeline, [{ binding: 0, buffer: 999 }], [1, 1, 1])).rejects.toThrow("Unknown compute storage buffer.")
  await expect(gpu.dispatchCompute(pipeline, [{ binding: 0, texture: 999 }], [1, 1, 1])).rejects.toThrow("Unknown storage texture.")
  await expect(gpu.dispatchCompute(pipeline, [{ binding: 0 } as never], [1, 1, 1])).rejects.toThrow(TypeError)
  await expect(gpu.dispatchCompute(pipeline, [{ binding: 0, buffer: buf, texture: f16Tex } as never], [1, 1, 1])).rejects.toThrow(TypeError)

  // Validation error scope surfaces GPUError message
  const origPop = device.popErrorScope
  device.popErrorScope = async () => ({ message: "simulated validation error" } as GPUError)
  await expect(gpu.dispatchCompute(pipeline, [], [1, 1, 1])).rejects.toThrow("simulated validation error")
  device.popErrorScope = origPop

  // Disposing while createComputePipelineAsync is pending rejects cleanly
  let finishPipeline!: () => void
  device.createComputePipelineAsync = () => new Promise(resolve => {
    finishPipeline = () => resolve({ getBindGroupLayout: () => ({}) })
  })
  const pending = gpu.createComputePipeline({ wgsl: "@compute @workgroup_size(1) fn main() {}" })
  gpu.dispose()
  finishPipeline()
  await expect(pending).rejects.toThrow("disposed")
})

test("Web Presenter.createStorageBuffer allocates exact 4-byte multiples matching Native HAL", () => {
  const { device, memory } = createFakeWebGpu()
  const storageBuffers = new Map<number, GPUBuffer>()
  const fakePresenter = {
    device,
    memory,
    storageBuffers,
    nextStorageBuffer: 1,
  }
  const create = Presenter.prototype.createStorageBuffer.bind(fakePresenter)
  const id = create(4)
  expect(storageBuffers.get(id)!.size).toBe(4)
  expect(memory.stats().bufferBytes).toBe(4)
  expect(() => create(0)).toThrow(RangeError)
  expect(() => create(-4)).toThrow(RangeError)
  expect(() => create(6)).toThrow(RangeError)
  expect(() => create(1.5)).toThrow(RangeError)
})

