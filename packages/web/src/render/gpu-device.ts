import type { ComputeBinding, ComputePipelineDescriptor, GpuDevice, GpuMemoryStats, StorageBufferBackend, StorageTextureDescriptor } from "@sunglint/ui"
import { gpuInteger, readbackRange, storageTextureFormatCode } from "@sunglint/ui/host"
import { WebGpuMemory, textureBytesPerPixel } from "./gpu-memory"

interface StorageBuffers extends StorageBufferBackend {
  getStorageBuffer(id: number): GPUBuffer | undefined
}

export class WebGpuDevice implements GpuDevice {
  private readonly pipelines = new Map<number, GPUComputePipeline>()
  private readonly textures = new Map<number, GPUTexture>()
  private nextPipeline = 1
  private nextTexture = 1
  private disposed = false

  constructor(
    private readonly device: GPUDevice,
    private readonly memory: WebGpuMemory,
    private readonly storage: StorageBuffers,
  ) {}

  createStorageBuffer(byteLength: number): number {
    this.assertActive()
    return this.storage.createStorageBuffer(byteLength)
  }

  writeStorageBuffer(id: number, offset: number, data: Uint8Array): void {
    this.assertActive()
    this.storage.writeStorageBuffer(id, offset, data)
  }

  releaseStorageBuffer(id: number): void {
    this.storage.releaseStorageBuffer(id)
  }

  async createComputePipeline({ wgsl, entryPoint = "main" }: ComputePipelineDescriptor): Promise<number> {
    this.assertActive()
    const module = this.device.createShaderModule({ code: wgsl })
    const pipeline = await this.device.createComputePipelineAsync({ layout: "auto", compute: { module, entryPoint } })
    this.assertActive()
    const id = this.nextPipeline++
    this.pipelines.set(id, pipeline)
    return id
  }

  releaseComputePipeline(id: number): void {
    this.pipelines.delete(id)
  }

  async dispatchCompute(id: number, bindings: readonly ComputeBinding[], [x, y, z]: readonly [number, number, number]): Promise<void> {
    this.assertActive()
    const pipeline = this.pipelines.get(id)
    if (!pipeline) throw new Error("Unknown compute pipeline.")
    const limit = this.device.limits.maxComputeWorkgroupsPerDimension
    for (const count of [x, y, z]) gpuInteger(count, "compute workgroup count", 1, limit)
    const slots = new Set<number>()
    const entries = bindings.map(({ binding, buffer, texture }): GPUBindGroupEntry => {
      gpuInteger(binding, "compute binding", 0, this.device.limits.maxBindingsPerBindGroup - 1)
      if (slots.has(binding)) throw new Error("Duplicate compute binding.")
      slots.add(binding)
      if ((buffer === undefined) === (texture === undefined)) throw new TypeError("Specify one compute binding resource.")
      if (buffer !== undefined) {
        const resource = this.storage.getStorageBuffer(buffer)
        if (!resource) throw new Error("Unknown compute storage buffer.")
        return { binding, resource: { buffer: resource } }
      }
      return { binding, resource: this.texture(texture!).createView() }
    })
    await this.validate(() => {
      const encoder = this.device.createCommandEncoder()
      const pass = encoder.beginComputePass()
      pass.setPipeline(pipeline)
      if (entries.length) {
        const group = this.device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries })
        pass.setBindGroup(0, group)
      }
      pass.dispatchWorkgroups(x, y, z)
      pass.end()
      this.device.queue.submit([encoder.finish()])
    })
    await this.device.queue.onSubmittedWorkDone()
  }

  createStorageTexture({ width, height, format = "rgba8unorm" }: StorageTextureDescriptor): number {
    this.assertActive()
    const limit = this.device.limits.maxTextureDimension2D
    gpuInteger(width, "storage texture width", 1, limit)
    gpuInteger(height, "storage texture height", 1, limit)
    storageTextureFormatCode(format)
    const texture = this.memory.createTexture({
      size: { width, height }, format,
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC,
    })
    const id = this.nextTexture++
    this.textures.set(id, texture)
    return id
  }

  releaseStorageTexture(id: number): void {
    this.memory.destroyTexture(this.textures.get(id))
    this.textures.delete(id)
  }

  async readStorageBuffer(id: number, offset = 0, byteLength?: number): Promise<Uint8Array> {
    this.assertActive()
    const buffer = this.storage.getStorageBuffer(id)
    if (!buffer) throw new Error("Unknown storage buffer.")
    const size = readbackRange(buffer.size, offset, byteLength)
    return this.readback(size, size, 1, (encoder, result) => encoder.copyBufferToBuffer(buffer, offset, result, 0, size))
  }

  async readStorageTexture(id: number): Promise<Uint8Array> {
    this.assertActive()
    const texture = this.texture(id)
    const { width, height } = texture
    const row = width * textureBytesPerPixel(texture.format)
    const pitch = Math.ceil(row / 256) * 256
    return this.readback(row, pitch, height, (encoder, result) =>
      encoder.copyTextureToBuffer({ texture }, { buffer: result, bytesPerRow: pitch, rowsPerImage: height }, { width, height }))
  }

  getMemoryStats(): GpuMemoryStats {
    this.assertActive()
    return this.memory.stats()
  }

  dispose(): void {
    this.disposed = true
    this.pipelines.clear()
    for (const texture of this.textures.values()) this.memory.destroyTexture(texture)
    this.textures.clear()
  }

  private texture(id: number): GPUTexture {
    const texture = this.textures.get(id)
    if (!texture) throw new Error("Unknown storage texture.")
    return texture
  }

  private assertActive(): void {
    if (this.disposed) throw new Error("The Web GPU device has been disposed.")
  }

  private async validate(submit: () => void): Promise<void> {
    this.device.pushErrorScope("validation")
    // Error scopes are popped before yielding so concurrent submissions cannot interleave them.
    let error: GPUError | null
    try { submit() } finally { error = await this.device.popErrorScope() }
    if (error) throw new Error(error.message)
  }

  private async readback(
    row: number, pitch: number, rows: number, copy: (encoder: GPUCommandEncoder, result: GPUBuffer) => void,
  ): Promise<Uint8Array> {
    const size = pitch * rows
    if (size > this.device.limits.maxBufferSize) throw new RangeError("Readback exceeds the device buffer size limit.")
    const result = this.memory.createBuffer({ size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ })
    try {
      await this.validate(() => {
        const encoder = this.device.createCommandEncoder()
        copy(encoder, result)
        this.device.queue.submit([encoder.finish()])
      })
      await result.mapAsync(GPUMapMode.READ)
      const source = new Uint8Array(result.getMappedRange())
      if (row === pitch) return source.slice()
      const bytes = new Uint8Array(row * rows)
      for (let i = 0; i < rows; i++) bytes.set(source.subarray(i * pitch, i * pitch + row), i * row)
      return bytes
    } finally {
      this.memory.destroyBuffer(result)
    }
  }
}
