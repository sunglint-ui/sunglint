import { setTimeout as delay } from "node:timers/promises"
import type { GpuDevice, StorageBufferBackend } from "@sunglint/ui"
import { gpuInteger, storageTextureFormatCode } from "@sunglint/ui/host"
import type { NativeBackend, NativeGpuBackend } from "./addon"

const computeMethods: readonly (keyof NativeGpuBackend)[] = [
  "createComputePipeline", "releaseComputePipeline", "dispatchCompute", "isComputeComplete", "createStorageTexture",
  "releaseStorageTexture", "beginBufferReadback", "beginTextureReadback", "takeReadback", "getGpuMemoryStats",
]

function hasCompute(backend: NativeBackend): backend is NativeBackend & NativeGpuBackend {
  return computeMethods.every(name => typeof backend[name] === "function")
}

export function createNativeGpuDevice(
  backend: NativeBackend,
  storage: StorageBufferBackend,
  isDisposed: () => boolean = () => false,
): GpuDevice | undefined {
  if (!hasCompute(backend)) return
  const takeReadback = backend.takeReadback.bind(backend)

  function assertActive(): void {
    if (isDisposed()) throw new Error("The native GPU device has been disposed.")
  }

  async function readWhenReady(ticket: number): Promise<Uint8Array> {
    for (;;) {
      assertActive()
      const bytes = takeReadback(ticket)
      if (bytes) return bytes
      await delay(1)
    }
  }

  return {
    createStorageBuffer: size => storage.createStorageBuffer(size),
    writeStorageBuffer: (id, offset, data) => storage.writeStorageBuffer(id, offset, data),
    releaseStorageBuffer: id => storage.releaseStorageBuffer(id),
    async createComputePipeline({ wgsl, entryPoint = "main" }) {
      assertActive()
      return backend.createComputePipeline(wgsl, entryPoint)
    },
    releaseComputePipeline: id => {
      if (!isDisposed()) backend.releaseComputePipeline(id)
    },
    async dispatchCompute(id, bindings, [x, y, z]) {
      assertActive()
      for (const count of [x, y, z]) gpuInteger(count, "compute workgroup count", 1)
      const packed = new Uint32Array(bindings.length * 3)
      const slots = new Set<number>()
      for (const [index, { binding, buffer, texture }] of bindings.entries()) {
        if ((buffer === undefined) === (texture === undefined)) throw new TypeError("Specify one compute binding resource.")
        const slot = gpuInteger(binding, "compute binding")
        if (slots.has(slot)) throw new Error("Duplicate compute binding.")
        slots.add(slot)
        packed[index * 3] = slot
        packed[index * 3 + 1] = buffer === undefined ? 1 : 0
        packed[index * 3 + 2] = gpuInteger((buffer ?? texture)!, "compute resource ID", 1)
      }
      const serial = backend.dispatchCompute(id, packed, x, y, z)
      while (!backend.isComputeComplete(serial)) {
        await delay(1)
        assertActive()
      }
    },
    createStorageTexture({ width, height, format = "rgba8unorm" }) {
      assertActive()
      return backend.createStorageTexture(
        gpuInteger(width, "storage texture width", 1),
        gpuInteger(height, "storage texture height", 1),
        storageTextureFormatCode(format),
      )
    },
    releaseStorageTexture: id => {
      if (!isDisposed()) backend.releaseStorageTexture(id)
    },
    async readStorageBuffer(id, offset = 0, byteLength) {
      assertActive()
      const start = gpuInteger(offset, "readback offset")
      const length = byteLength === undefined ? 0 : gpuInteger(byteLength, "readback size", 1)
      return readWhenReady(backend.beginBufferReadback(id, start, length))
    },
    async readStorageTexture(id) {
      assertActive()
      return readWhenReady(backend.beginTextureReadback(id))
    },
    getMemoryStats() {
      assertActive()
      const [bufferBytes, textureBytes, bufferCount, textureCount] = backend.getGpuMemoryStats()
      return { bufferBytes: bufferBytes!, textureBytes: textureBytes!, bufferCount: bufferCount!, textureCount: textureCount! }
    },
  }
}
