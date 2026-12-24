import type { StorageBufferBackend } from "./presenter"

export interface ComputePipelineDescriptor {
  /** Portable WGSL. Bind resources in group 0. */
  readonly wgsl: string
  /** Defaults to `main`. */
  readonly entryPoint?: string
}

export type ComputeBinding =
  | { readonly binding: number; readonly buffer: number; readonly texture?: never }
  | { readonly binding: number; readonly texture: number; readonly buffer?: never }

export const storageTextureFormats = ["rgba8unorm", "rgba16float", "r32float", "r32uint"] as const
export type StorageTextureFormat = typeof storageTextureFormats[number]

export interface StorageTextureDescriptor {
  readonly width: number
  readonly height: number
  /** Defaults to `rgba8unorm`. */
  readonly format?: StorageTextureFormat
}

/** Payload sizes of live renderer-owned allocations, including mip levels, array layers and samples. */
export interface GpuMemoryStats {
  readonly bufferBytes: number
  readonly textureBytes: number
  readonly bufferCount: number
  readonly textureCount: number
}

/** GPU resources and standalone compute on the presenter's queue. IDs belong to this device. */
export interface GpuDevice extends StorageBufferBackend {
  createComputePipeline(descriptor: ComputePipelineDescriptor): Promise<number>
  releaseComputePipeline(id: number): void
  /** Enqueues immediately. Resolves when the GPU has completed the submitted work. */
  dispatchCompute(id: number, bindings: readonly ComputeBinding[], workgroups: readonly [number, number, number]): Promise<void>
  createStorageTexture(descriptor: StorageTextureDescriptor): number
  releaseStorageTexture(id: number): void
  /** Offset and byte length are multiples of four. Defaults to the remainder of the buffer. */
  readStorageBuffer(id: number, offset?: number, byteLength?: number): Promise<Uint8Array>
  /** Returns tightly packed rows in the texture's declared format. */
  readStorageTexture(id: number): Promise<Uint8Array>
  getMemoryStats(): GpuMemoryStats
}

export function storageTextureFormatCode(format: StorageTextureFormat): number {
  const index = storageTextureFormats.indexOf(format)
  if (index < 0) throw new RangeError("Unsupported storage texture format.")
  return index
}

export function gpuInteger(value: number, name: string, minimum = 0, maximum = 0xffffffff): number {
  if (!Number.isInteger(value) || value < minimum || value > maximum) throw new RangeError(`Invalid ${name}.`)
  return value
}

export function readbackRange(size: number, offset: number, byteLength = size - offset): number {
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(byteLength) ||
      offset < 0 || byteLength <= 0 || offset % 4 !== 0 || byteLength % 4 !== 0 || byteLength > size - offset) {
    throw new RangeError("Invalid storage buffer read range.")
  }
  return byteLength
}
