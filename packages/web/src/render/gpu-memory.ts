import type { GpuMemoryStats } from "@sunglint/ui"

export function textureBytesPerPixel(format: GPUTextureFormat): number {
  switch (format) {
    case "rgba16float": return 8
    case "rgba8unorm":
    case "bgra8unorm":
    case "r32float":
    case "r32uint": return 4
    default: throw new Error(`Unsupported renderer texture format ${format}.`)
  }
}

/** Counts allocations made by this presenter, including its atlases, layer targets and readbacks. */
export class WebGpuMemory {
  private readonly buffers = new Set<GPUBuffer>()
  private readonly textures = new Set<GPUTexture>()

  constructor(private readonly device: GPUDevice) {}

  createBuffer(descriptor: GPUBufferDescriptor): GPUBuffer {
    const buffer = this.device.createBuffer(descriptor)
    this.buffers.add(buffer)
    return buffer
  }

  createTexture(descriptor: GPUTextureDescriptor): GPUTexture {
    const texture = this.device.createTexture(descriptor)
    this.textures.add(texture)
    return texture
  }

  destroyBuffer(buffer: GPUBuffer | undefined): void {
    if (buffer && this.buffers.delete(buffer)) buffer.destroy()
  }

  destroyTexture(texture: GPUTexture | undefined): void {
    if (texture && this.textures.delete(texture)) texture.destroy()
  }

  stats(): GpuMemoryStats {
    let bufferBytes = 0
    let textureBytes = 0
    for (const buffer of this.buffers) bufferBytes += buffer.size
    for (const texture of this.textures) {
      const bytes = textureBytesPerPixel(texture.format) * texture.depthOrArrayLayers * texture.sampleCount
      for (let mip = 0; mip < texture.mipLevelCount; mip++) {
        textureBytes += Math.max(1, texture.width >> mip) * Math.max(1, texture.height >> mip) * bytes
      }
    }
    return { bufferBytes, textureBytes, bufferCount: this.buffers.size, textureCount: this.textures.size }
  }

  clear(): void {
    this.buffers.clear()
    this.textures.clear()
  }

  /** Destroy every buffer and texture tracked by this presenter without destroying a shared GPUDevice. */
  destroyAll(): void {
    for (const buffer of this.buffers) buffer.destroy()
    for (const texture of this.textures) texture.destroy()
    this.buffers.clear()
    this.textures.clear()
  }
}
