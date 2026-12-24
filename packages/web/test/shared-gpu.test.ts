import { describe, expect, test } from "bun:test"
import { Composition, publishBatches, type RenderFrame } from "@sunglint/ui/host"
import { verifyLayerRollback } from "./layer-rollback"
import { Presenter } from "../src/render/gpu"

function createMockWebGpu() {
  const draws: (number | undefined)[] = []
  let failAt = 0
  let deviceRequests = 0
  let deviceDestroyed = 0
  const unconfigured: object[] = []
  const destroyedBuffers: object[] = []
  const destroyedTextures: object[] = []

  const device = {
    limits: {
      maxTextureDimension2D: 8192,
      maxTextureArrayLayers: 256,
      maxComputeWorkgroupsPerDimension: 65535,
      maxBindingsPerBindGroup: 16,
      maxBufferSize: 256 * 1024 * 1024,
    },
    lost: new Promise(() => {}),
    createCommandEncoder: () => ({
      beginRenderPass: () => ({
        setPipeline() {}, setBindGroup() {}, setIndexBuffer() {}, setScissorRect() {}, end() {},
        drawIndexed(_count: number, _instances?: number, _index?: number, _base?: number, start?: number) { draws.push(start) },
      }),
      finish: () => ({}),
    }),
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createShaderModule: () => ({}),
    createRenderPipelineAsync: async () => ({}),
    createBindGroup: () => ({}),
    createSampler: () => ({}),
    createBuffer: ({ size }: { size: number }) => {
      const buf = { size, destroy() { destroyedBuffers.push(buf) } }
      return buf
    },
    createTexture: (desc: { size: unknown; format?: string; mipLevelCount?: number }) => {
      const tex = {
        width: 1,
        height: 1,
        depthOrArrayLayers: 1,
        sampleCount: 1,
        mipLevelCount: desc.mipLevelCount ?? 1,
        format: desc.format ?? "rgba8unorm",
        createView: () => ({}),
        destroy() { destroyedTextures.push(tex) },
      }
      return tex
    },
    queue: {
      writeBuffer() {},
      submit() { if (failAt && --failAt === 0) throw new Error("overlay submission") },
    },
    destroy() { deviceDestroyed++ },
  }

  const gpu = {
    getPreferredCanvasFormat: () => "bgra8unorm",
    requestAdapter: async () => ({
      info: { vendor: "mock", architecture: "mock", device: "mock", description: "mock" },
      requestDevice: async () => {
        deviceRequests++
        return device
      },
    }),
  }

  function makeCanvas(): HTMLCanvasElement {
    const context = {
      configure() {},
      getCurrentTexture: () => ({ createView: () => ({}) }),
      unconfigure() { unconfigured.push(context) },
    }
    return {
      getContext(type: string) {
        return type === "webgpu" ? context : null
      },
    } as unknown as HTMLCanvasElement
  }

  return {
    gpu,
    makeCanvas, draws,
    failOverlay() { failAt = 2 },
    stats: () => ({
      deviceRequests,
      deviceDestroyed,
      unconfiguredCount: unconfigured.length,
      destroyedBufferCount: destroyedBuffers.length,
      destroyedTextureCount: destroyedTextures.length,
    }),
  }
}

describe("Shared WebGPU device for embedded widgets", () => {
  test("multiple sharedDevice presenters share one GPUDevice and dispose their own resources safely", async () => {
    const prevNavigator = (globalThis as { navigator?: unknown }).navigator
    const prevShaderStage = (globalThis as { GPUShaderStage?: unknown }).GPUShaderStage
    const prevBufferUsage = (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage
    const prevTextureUsage = (globalThis as { GPUTextureUsage?: unknown }).GPUTextureUsage
    const mock = createMockWebGpu()
    Object.defineProperty(globalThis, "navigator", { value: { gpu: mock.gpu }, configurable: true })
    Object.assign(globalThis, {
      GPUShaderStage: { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 },
      GPUBufferUsage: { UNIFORM: 1, STORAGE: 2, INDEX: 4, COPY_DST: 8, COPY_SRC: 16, MAP_READ: 32 },
      GPUTextureUsage: { COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4, STORAGE_BINDING: 8, RENDER_ATTACHMENT: 16 },
    })

    try {
      const p1 = await Presenter.create(mock.makeCanvas(), [], undefined, { sharedDevice: true })
      const p2 = await Presenter.create(mock.makeCanvas(), [], mock.makeCanvas(), { sharedDevice: true })
      const p3 = await Presenter.create(mock.makeCanvas(), [], undefined, { sharedDevice: true })

      expect(p1.device).toBe(p2.device)
      expect(p2.device).toBe(p3.device)
      expect(mock.stats().deviceRequests).toBe(1)

      // A shared device does not give two targets the same captures or clip state.
      const table = { byteLength: 64, flush: () => 0 }
      const scope = new Composition()
      scope.opacity = 0.5
      const clip = { bounds: { x: 0, y: 0, width: 8, height: 8 } }
      const frame: RenderFrame = {
        size: { width: 16, height: 16 }, scale: 1, clearColor: [0, 0, 0, 1],
        tables: { order: table, instances: table, rects: table, anchors: table },
        batches: publishBatches([
          { start: 0, count: 1, clip }, { start: 2, count: 1, clip }, { start: 4, count: 1, composition: scope },
          { start: 6, count: 1 },
        ]),
      }
      for (const presenter of [p1, p3]) {
        clip.bounds.width = 8
        mock.draws.length = 0
        expect(presenter.render(frame)?.compositionRenders).toBe(1)
        expect(mock.draws).toEqual([4, 0, 2, undefined, 6])
        clip.bounds.width = 0
        mock.draws.length = 0
        expect(presenter.render(frame)?.compositionRenders).toBe(0)
        expect(mock.draws).toEqual([undefined, 6])
      }

      verifyLayerRollback(p2, mock.failOverlay)
      p1.dispose()
      expect(mock.stats().deviceDestroyed).toBe(0)
      expect(mock.stats().unconfiguredCount).toBe(1)
      expect(mock.stats().destroyedBufferCount).toBeGreaterThan(0)
      expect(mock.stats().destroyedTextureCount).toBeGreaterThan(0)

      p2.dispose()
      p3.dispose()
      expect(mock.stats().deviceDestroyed).toBe(0)
      expect(mock.stats().unconfiguredCount).toBe(4) // p1 content + p2 content & overlay + p3 content
    } finally {
      if (prevNavigator === undefined) delete (globalThis as { navigator?: unknown }).navigator
      else Object.defineProperty(globalThis, "navigator", { value: prevNavigator, configurable: true })
      if (prevShaderStage === undefined) delete (globalThis as { GPUShaderStage?: unknown }).GPUShaderStage
      else (globalThis as { GPUShaderStage?: unknown }).GPUShaderStage = prevShaderStage
      if (prevBufferUsage === undefined) delete (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage
      else (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage = prevBufferUsage
      if (prevTextureUsage === undefined) delete (globalThis as { GPUTextureUsage?: unknown }).GPUTextureUsage
      else (globalThis as { GPUTextureUsage?: unknown }).GPUTextureUsage = prevTextureUsage
    }
  })
})
