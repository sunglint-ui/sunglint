import type { Bounds, PaintShader, Size } from "@sunglint/ui"
import {
  backdropHorizontalShader, backdropShader, batchScissor, passScissor, Compositor, compositeShader,
  emptyUniformTable, lookupBackdropShader, lookupPaintShader, quadBackdropShader, quadPaintShader, quadShader, FrameSubmission,
  type CompositeFrame, type CompositePass, type CompositeSegment, type CustomPassBackend, type CustomPassCommand,
  type CustomPassDrawConfig, type SubmissionPlan, type SubmissionReceipt, type SurfaceSignature,
  type CustomPassHandle, type CustomPassShader, type RecordTable, type RenderFrame, type ScenePresenter, type UploadStats,
} from "@sunglint/ui/host"
import { WebGpuDevice } from "./gpu-device"
import { WebGpuMemory } from "./gpu-memory"
import type { TextureUploadSource } from "./texture-presenter"

export interface WebGPUCustomPassContext {
  readonly device: GPUDevice
  readonly format: GPUTextureFormat
  readonly getStorageBuffer: (id: number) => GPUBuffer | undefined
}

export interface WebGPUCustomPassHandler {
  compute?(encoder: GPUCommandEncoder, command: CustomPassCommand, context: WebGPUCustomPassContext): void
  draw(pass: GPURenderPassEncoder, command: CustomPassCommand, area: Readonly<Bounds>, context: WebGPUCustomPassContext): void
}

export class WebGPUUnavailableError extends Error {}

interface ImageTexture {
  texture: GPUTexture
  binding: GPUBindGroup
}

interface CompositionTexture extends ImageTexture {
  viewport: GPUBuffer
  captureViewport: GPUBuffer
  captureBinding?: GPUBindGroup
  tables?: GPUBindGroup
  binding0?: GPUBindGroup
}

class CanvasLayer {
  readonly compositor = new Compositor()
  readonly compositions = new Map<number, CompositionTexture>()
  painted = false

  constructor(readonly canvas: HTMLCanvasElement, readonly context: GPUCanvasContext) {}
}

interface PortableCustomPassPipeline {
  readonly render: GPURenderPipeline
  readonly compute?: GPUComputePipeline
  readonly renderLayout: GPUBindGroupLayout
  readonly hasRenderRw: boolean
}

interface PortableCustomPassInstance {
  readonly shaderId: number
  config: CustomPassDrawConfig
  computePending: boolean
  readonly viewport: GPUBuffer
  readonly computeViewport?: GPUBuffer
}

const mipmapShader = /* wgsl */ `
@group(0) @binding(0) var mipSampler: sampler;
@group(0) @binding(1) var mipSource: texture_2d<f32>;
struct MipVertex { @builtin(position) position: vec4f, @location(0) uv: vec2f }
@vertex fn vs(@builtin(vertex_index) index: u32) -> MipVertex {
  let uv = vec2f(f32(index & 1u), f32(index >> 1u));
  return MipVertex(vec4f(uv * vec2f(2.0, -2.0) + vec2f(-1.0, 1.0), 0.0, 1.0), uv);
}
@fragment fn fs(in: MipVertex) -> @location(0) vec4f {
  return textureSample(mipSource, mipSampler, in.uv);
}
`

interface SharedWebGpuResources {
  readonly device: GPUDevice
  readonly adapter: GPUAdapterInfo
  readonly format: GPUTextureFormat
  readonly tableLayout: GPUBindGroupLayout
  readonly quadImageLayout: GPUBindGroupLayout
  readonly surfaceImageLayout: GPUBindGroupLayout
  readonly backdropLayout: GPUBindGroupLayout
  readonly backdropPipelineLayout: GPUPipelineLayout
  readonly quadLayout: GPUPipelineLayout
  readonly quadPipeline: GPURenderPipeline
  readonly compositePipeline: GPURenderPipeline
  readonly horizontalPipeline: GPURenderPipeline
  readonly backdropPipeline: GPURenderPipeline
  readonly mipmapPipeline: GPURenderPipeline
  lost?: GPUDeviceLostInfo
}

let sharedWebGpuPromise: Promise<SharedWebGpuResources> | undefined

function createPipeline(
  device: GPUDevice,
  format: GPUTextureFormat,
  label: string,
  code: string,
  composite: boolean,
  pipelineLayout: GPUPipelineLayout,
  targetFormat = format,
): Promise<GPURenderPipeline> {
  const blend = { srcFactor: "one", dstFactor: "one-minus-src-alpha" } as const
  const module = device.createShaderModule({ label, code })
  return device.createRenderPipelineAsync({
    label,
    layout: pipelineLayout,
    vertex: { module, entryPoint: "vs" },
    fragment: {
      module,
      entryPoint: "fs",
      targets: [{ format: targetFormat, blend: composite ? { color: blend, alpha: blend } : undefined }],
    },
  })
}

async function createWebGpuResources(): Promise<SharedWebGpuResources> {
  const gpu = navigator.gpu
  const adapter = await gpu?.requestAdapter().catch(cause => {
    throw new WebGPUUnavailableError("Could not request a WebGPU adapter.", { cause })
  })
  if (!gpu || !adapter) throw new WebGPUUnavailableError("WebGPU adapter unavailable.")
  const device = await adapter.requestDevice().catch(cause => {
    throw new WebGPUUnavailableError("Could not request a WebGPU device.", { cause })
  })
  const resources: { lost?: GPUDeviceLostInfo } = {}
  void device.lost.then(info => { resources.lost = info })
  try {
    const format = gpu.getPreferredCanvasFormat()
    const tableLayout = device.createBindGroupLayout({
      entries: [0, 1, 2, 3, 4, 5].map(binding => ({
        binding,
        visibility: binding === 5 ? GPUShaderStage.FRAGMENT :
          GPUShaderStage.VERTEX | (binding === 0 || binding === 3 || binding === 4 ? GPUShaderStage.FRAGMENT : 0),
        buffer: { type: binding === 0 ? "uniform" : "read-only-storage" },
      })),
    })
    const quadImageLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { viewDimension: "2d-array" } },
      ],
    })
    const surfaceImageBindings: GPUBindGroupLayoutEntry[] = [
      { binding: 0, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { viewDimension: "2d" } },
    ]
    const surfaceImageLayout = device.createBindGroupLayout({ entries: surfaceImageBindings })
    const backdropLayout = device.createBindGroupLayout({
      entries: [...surfaceImageBindings, { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { viewDimension: "2d" } }],
    })
    const quadLayout = device.createPipelineLayout({ bindGroupLayouts: [tableLayout, quadImageLayout] })
    const backdropPipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [tableLayout, backdropLayout] })
    const surfaceLayout = device.createPipelineLayout({ bindGroupLayouts: [tableLayout, surfaceImageLayout] })
    const mipmapLayout = device.createPipelineLayout({ bindGroupLayouts: [surfaceImageLayout] })
    const [quadPipeline, compositePipeline, horizontalPipeline, backdropPipeline, mipmapPipeline] = await Promise.all([
      createPipeline(device, format, "sunglint indexed quads", quadShader, true, quadLayout),
      createPipeline(device, format, "sunglint subtree composite", compositeShader, true, surfaceLayout),
      createPipeline(device, format, "sunglint horizontal backdrop blur", backdropHorizontalShader, false, surfaceLayout),
      createPipeline(device, format, "sunglint vertical backdrop blur", backdropShader, false, backdropPipelineLayout),
      createPipeline(device, format, "sunglint texture mipmap", mipmapShader, false, mipmapLayout, "rgba8unorm"),
    ])
    if (resources.lost) throw new Error("WebGPU device lost during startup.")
    return {
      device,
      adapter: adapter.info,
      format,
      tableLayout,
      quadImageLayout,
      surfaceImageLayout,
      backdropLayout,
      backdropPipelineLayout,
      quadLayout,
      quadPipeline,
      compositePipeline,
      horizontalPipeline,
      backdropPipeline,
      mipmapPipeline,
      get lost() { return resources.lost },
    }
  } catch (error) {
    device.destroy()
    if (resources.lost) {
      throw new WebGPUUnavailableError(`WebGPU device lost during startup: ${resources.lost.message || resources.lost.reason}`, { cause: error })
    }
    throw error
  }
}

async function acquireSharedWebGpuResources(): Promise<SharedWebGpuResources> {
  if (!sharedWebGpuPromise) {
    const pending = createWebGpuResources()
    sharedWebGpuPromise = pending
    pending.then(res => {
      void res.device.lost.then(() => {
        if (sharedWebGpuPromise === pending) sharedWebGpuPromise = undefined
      })
    }, () => {
      if (sharedWebGpuPromise === pending) sharedWebGpuPromise = undefined
    })
  }
  const res = await sharedWebGpuPromise
  if (res.lost) {
    sharedWebGpuPromise = undefined
    return acquireSharedWebGpuResources()
  }
  return res
}

export interface WebGpuPresenterOptions {
  /** Reuse a page-level shared GPUDevice and base render pipelines across multiple embedded canvases. */
  readonly sharedDevice?: boolean
  /** Configure the content swapchain with `alphaMode: "premultiplied"` so transparent areas composite over the page. */
  readonly transparent?: boolean
}

export class Presenter implements ScenePresenter, CustomPassBackend {
  readonly gpu: WebGpuDevice
  private readonly memory: WebGpuMemory
  private readonly buffers: GPUBuffer[] = []
  private readonly storageBuffers = new Map<number, GPUBuffer>()
  private readonly customPasses = new Map<number, WebGPUCustomPassHandler>()
  private readonly customShaders = new Map<number, PortableCustomPassPipeline>()
  private readonly customInstances = new Map<number, PortableCustomPassInstance>()
  private nextStorageBuffer = 1
  private nextCustomPass = 1
  private readonly startedAt = performance.now()
  private readonly viewport: GPUBuffer
  private readonly dummyBuffer: GPUBuffer
  private readonly customRenderLayout: GPUBindGroupLayout
  private customRenderRwLayout?: GPUBindGroupLayout
  private customComputeLayout?: GPUBindGroupLayout
  private readonly customViewportScratch = new Float32Array(8)
  private readonly indices: GPUBuffer
  private readonly sampler: GPUSampler
  private readonly blank: ImageTexture
  private tableBinding?: GPUBindGroup
  private lastViewport?: { width: number; height: number; sx: number; sy: number; x: number; y: number }
  private readonly textures = new Map<number, ImageTexture>()
  private readonly backdropPipelines = new Map<number, GPURenderPipeline>()
  private backdrop?: { original: ImageTexture; horizontal: GPUTexture; binding: GPUBindGroup }
  private backdropContent?: { image: ImageTexture; size: Readonly<Size> }
  private backdropCombined?: ImageTexture
  private readonly backdropViewports: {
    buffer: GPUBuffer; horizontal: GPUBuffer; tables?: GPUBindGroup; binding?: GPUBindGroup; filterBinding?: GPUBindGroup
    composite?: { buffer: GPUBuffer; tables?: GPUBindGroup; binding?: GPUBindGroup }[]
  }[] = []
  private readonly viewportScratch = new Float32Array(8)
  private readonly backdropScratch = new Float32Array(16)
  private nextTexture = 1
  private readonly submission: FrameSubmission
  private textureUploads = 0
  private textureUploadBytes = 0

  get maxTextureDimension2D(): number { return this.device.limits.maxTextureDimension2D }
  get maxTextureArrayLayers(): number { return this.device.limits.maxTextureArrayLayers }
  get layered(): boolean { return this.overlay !== undefined }

  static async create(
    canvas: HTMLCanvasElement,
    shaders: readonly PaintShader[],
    overlayCanvas?: HTMLCanvasElement,
    options?: WebGpuPresenterOptions,
  ): Promise<Presenter> {
    const shared = options?.sharedDevice === true
    const resources = shared ? await acquireSharedWebGpuResources() : await createWebGpuResources()
    const {
      device, format, tableLayout, quadImageLayout, surfaceImageLayout, backdropLayout, backdropPipelineLayout, quadLayout,
      quadPipeline, compositePipeline, horizontalPipeline, backdropPipeline, mipmapPipeline, adapter,
    } = resources
    try {
      const pipelines = new Map<number, GPURenderPipeline>([[0, quadPipeline]])
      for (const shader of shaders) {
        if (pipelines.has(shader.id)) throw new Error(`Duplicate paint shader "${shader.name}".`)
        pipelines.set(shader.id, await createPipeline(device, format, shader.name, quadPaintShader(shader), true, quadLayout))
      }
      if (resources.lost) throw new Error("WebGPU device lost during startup.")
      // A canvas that acquires a WebGPU context cannot be reused for WebGL2.
      const context = canvas.getContext("webgpu")
      if (!context) throw new WebGPUUnavailableError("Could not create a WebGPU canvas context.")
      const content = new CanvasLayer(canvas, context)
      const configuration = { device, format, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC }
      let overlay: CanvasLayer | undefined
      try {
        context.configure({ ...configuration, alphaMode: options?.transparent ? "premultiplied" : "opaque" })
        if (overlayCanvas) {
          const overlayContext = overlayCanvas.getContext("webgpu")
          if (!overlayContext) throw new Error("Could not create a WebGPU overlay context.")
          overlay = new CanvasLayer(overlayCanvas, overlayContext)
          overlayContext.configure({ ...configuration, alphaMode: "premultiplied" })
        }
        return new Presenter(content, device, pipelines, tableLayout, quadImageLayout, surfaceImageLayout, backdropLayout, backdropPipelineLayout, quadLayout, adapter, format,
          compositePipeline, horizontalPipeline, backdropPipeline, mipmapPipeline, overlay, !shared)
      } catch (error) {
        overlay?.context.unconfigure()
        context.unconfigure()
        throw error
      }
    } catch (error) {
      if (!shared) device.destroy()
      if (resources.lost) {
        throw new WebGPUUnavailableError(`WebGPU device lost during startup: ${resources.lost.message || resources.lost.reason}`, { cause: error })
      }
      throw error
    }
  }

  private constructor(
    private readonly content: CanvasLayer,
    readonly device: GPUDevice,
    private readonly pipelines: Map<number, GPURenderPipeline>,
    private readonly tableLayout: GPUBindGroupLayout,
    private readonly quadImageLayout: GPUBindGroupLayout,
    private readonly imageLayout: GPUBindGroupLayout,
    private readonly backdropLayout: GPUBindGroupLayout,
    private readonly backdropPipelineLayout: GPUPipelineLayout,
    private readonly quadLayout: GPUPipelineLayout,
    readonly adapter: GPUAdapterInfo,
    private readonly format: GPUTextureFormat,
    private readonly compositePipeline: GPURenderPipeline,
    private readonly horizontalPipeline: GPURenderPipeline,
    private readonly backdropPipeline: GPURenderPipeline,
    private readonly mipmapPipeline: GPURenderPipeline,
    private readonly overlay?: CanvasLayer,
    private readonly ownsDevice = true,
  ) {
    this.submission = new FrameSubmission((frame, plan) => this.issue(frame, plan), content.compositor, overlay?.compositor)
    this.memory = new WebGpuMemory(device)
    this.gpu = new WebGpuDevice(device, this.memory, this)
    this.viewport = this.memory.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST })
    this.dummyBuffer = this.memory.createBuffer({
      size: 16,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    })
    this.customRenderLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: "uniform" } },
        { binding: 1, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: "uniform" } },
        { binding: 2, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: "read-only-storage" } },
        { binding: 3, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: "read-only-storage" } },
      ],
    })
    this.indices = this.memory.createBuffer({ size: 12, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST })
    device.queue.writeBuffer(this.indices, 0, new Uint16Array([0, 1, 2, 2, 1, 3]))
    this.sampler = device.createSampler({ minFilter: "linear", magFilter: "linear", mipmapFilter: "linear" })
    this.blank = this.bindArrayTexture(this.memory.createTexture({
      size: [1, 1, 1], format: "rgba8unorm", usage: GPUTextureUsage.TEXTURE_BINDING,
    }))
  }

  createTexture(width: number, height: number, layers = 1, mipLevelCount = 1): number {
    const texture = this.memory.createTexture({
      size: { width, height, depthOrArrayLayers: layers },
      mipLevelCount,
      format: "rgba8unorm",
      usage: GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    })
    const id = this.nextTexture++
    try {
      this.textures.set(id, this.bindArrayTexture(texture))
    } catch (error) {
      this.memory.destroyTexture(texture)
      throw error
    }
    return id
  }

  growTextureArray(id: number, layers: number): void {
    const current = this.textures.get(id)
    if (!current) throw new Error(`Unknown paint texture: ${id}`)
    const old = current.texture
    if (layers <= old.depthOrArrayLayers) return
    const next = this.memory.createTexture({
      size: { width: old.width, height: old.height, depthOrArrayLayers: layers },
      format: old.format,
      usage: GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    })
    try {
      const encoder = this.device.createCommandEncoder()
      encoder.copyTextureToTexture(
        { texture: old, origin: { x: 0, y: 0, z: 0 } },
        { texture: next, origin: { x: 0, y: 0, z: 0 } },
        { width: old.width, height: old.height, depthOrArrayLayers: old.depthOrArrayLayers },
      )
      this.device.queue.submit([encoder.finish()])
      this.textures.set(id, this.bindArrayTexture(next))
    } catch (error) {
      this.memory.destroyTexture(next)
      throw error
    }
    this.memory.destroyTexture(old)
  }

  writeTexture(
    id: number,
    source: TextureUploadSource,
    bounds?: Bounds,
    layer = 0,
    sourceOrigin?: { x: number; y: number },
  ): void {
    const sourceWidth = "videoWidth" in source ? source.videoWidth : source.width
    const sourceHeight = "videoHeight" in source ? source.videoHeight : source.height
    const { x, y, width, height } = bounds ?? { x: 0, y: 0, width: sourceWidth, height: sourceHeight }
    const origin = sourceOrigin ?? { x, y }
    const target = this.textures.get(id)
    if (!target) throw new Error(`Unknown paint texture: ${id}`)
    this.device.queue.copyExternalImageToTexture(
      { source, origin },
      { texture: target.texture, origin: { x, y, z: layer }, premultipliedAlpha: true },
      { width, height },
    )
    this.textureUploads++
    this.textureUploadBytes += width * height * 4
  }

  uploadTexture(source: OffscreenCanvas): number {
    const mipLevelCount = Math.floor(Math.log2(Math.max(1, source.width, source.height))) + 1
    const id = this.createTexture(source.width, source.height, 1, mipLevelCount)
    try {
      this.writeTexture(id, source, { x: 0, y: 0, width: source.width, height: source.height }, 0, { x: 0, y: 0 })
      if (mipLevelCount > 1) this.generateMipmaps(this.textures.get(id)!.texture, mipLevelCount)
    } catch (error) {
      this.releaseTexture(id)
      throw error
    }
    return id
  }

  releaseTexture(id: number): void {
    this.memory.destroyTexture(this.textures.get(id)?.texture)
    this.textures.delete(id)
  }

  createStorageBuffer(byteLength: number): number {
    if (!Number.isInteger(byteLength) || byteLength <= 0 || byteLength % 4 !== 0) {
      throw new RangeError("Storage buffer size must be a positive multiple of four.")
    }
    if (byteLength > this.device.limits.maxBufferSize) throw new RangeError("Storage buffer exceeds the device size limit.")
    const buffer = this.memory.createBuffer({
      size: byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
    })
    const id = this.nextStorageBuffer++
    this.storageBuffers.set(id, buffer)
    return id
  }

  writeStorageBuffer(id: number, offset: number, data: Uint8Array): void {
    const buffer = this.storageBuffers.get(id)
    if (!buffer) throw new Error(`Unknown storage buffer: ${id}`)
    if (!Number.isInteger(offset) || offset < 0 || offset % 4 !== 0 || data.byteLength % 4 !== 0 || data.byteLength > buffer.size - offset) {
      throw new RangeError("Invalid storage buffer write.")
    }
    this.device.queue.writeBuffer(buffer, offset, data.buffer, data.byteOffset, data.byteLength)
  }

  releaseStorageBuffer(id: number): void {
    this.memory.destroyBuffer(this.storageBuffers.get(id))
    this.storageBuffers.delete(id)
  }

  getStorageBuffer(id: number): GPUBuffer | undefined {
    return this.storageBuffers.get(id)
  }

  registerCustomPass(passKind: number, handler: WebGPUCustomPassHandler): void {
    this.customPasses.set(passKind, handler)
  }

  unregisterCustomPass(passKind: number): void {
    this.customPasses.delete(passKind)
  }

  registerCustomPassShader(shader: CustomPassShader): void {
    if (this.customShaders.has(shader.id)) return
    const module = this.device.createShaderModule({ label: shader.name, code: shader.wgsl })
    const hasRwDecl = /@binding\(\s*4\s*\)/.test(shader.wgsl)
    const hasRenderRw = hasRwDecl && !shader.hasCompute
    let renderLayout = this.customRenderLayout
    if (hasRenderRw) {
      this.customRenderRwLayout ??= this.device.createBindGroupLayout({
        entries: [
          { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: "uniform" } },
          { binding: 1, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: "uniform" } },
          { binding: 2, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: "read-only-storage" } },
          { binding: 3, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: "read-only-storage" } },
          { binding: 4, visibility: GPUShaderStage.FRAGMENT, buffer: { type: "storage" } },
        ],
      })
      renderLayout = this.customRenderRwLayout
    }
    const blend = { srcFactor: "one", dstFactor: "one-minus-src-alpha" } as const
    const render = this.device.createRenderPipeline({
      label: shader.name,
      layout: this.device.createPipelineLayout({ bindGroupLayouts: [renderLayout] }),
      vertex: { module, entryPoint: "vs" },
      fragment: { module, entryPoint: "fs", targets: [{ format: this.format, blend: { color: blend, alpha: blend } }] },
      primitive: { topology: shader.topology },
    })
    let compute: GPUComputePipeline | undefined
    if (shader.hasCompute) {
      this.customComputeLayout ??= this.device.createBindGroupLayout({
        entries: [
          { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: "uniform" } },
          { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: "uniform" } },
          { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: "read-only-storage" } },
          { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: "read-only-storage" } },
          { binding: 4, visibility: GPUShaderStage.COMPUTE, buffer: { type: "storage" } },
        ],
      })
      compute = this.device.createComputePipeline({
        label: `${shader.name} (compute)`,
        layout: this.device.createPipelineLayout({ bindGroupLayouts: [this.customComputeLayout] }),
        compute: { module, entryPoint: "cs" },
      })
    }
    const pipeline: PortableCustomPassPipeline = { render, compute, renderLayout, hasRenderRw }
    this.customShaders.set(shader.id, pipeline)
    const resolveBuffer = (id: number | undefined): GPUBuffer =>
      (id ? this.storageBuffers.get(id) : undefined) ?? this.dummyBuffer
    const writeViewport = (buffer: GPUBuffer, instance: PortableCustomPassInstance, ox: number, oy: number, width: number, height: number): void => {
      const data = this.customViewportScratch
      const params = instance.config.params
      data[0] = ox
      data[1] = oy
      data[2] = width
      data[3] = height
      const viewport = this.lastViewport
      data[4] = viewport ? Math.min(viewport.sx, viewport.sy) : 1
      data[5] = (performance.now() - this.startedAt) / 1000
      data[6] = params ? params[0] : 0
      data[7] = params ? params[1] : 0
      this.device.queue.writeBuffer(buffer, 0, data)
    }
    this.customPasses.set(shader.id, {
      compute: pipeline.compute ? (encoder, command) => {
        const instance = this.customInstances.get(command.pass.resourceId)
        const wg = instance?.config.workgroups
        if (!instance || !wg || wg[0] <= 0 || wg[1] <= 0 || wg[2] <= 0) return
        if (instance.config.computeOnUpdate && !instance.computePending) return
        const vpBuffer = instance.computeViewport ?? instance.viewport
        writeViewport(vpBuffer, instance, command.bounds.x, command.bounds.y, command.bounds.width, command.bounds.height)
        const rwId = instance.config.rwData
        const data0Buf = rwId && instance.config.data0 === rwId ? this.dummyBuffer : resolveBuffer(instance.config.data0)
        const data1Buf = rwId && instance.config.data1 === rwId ? this.dummyBuffer : resolveBuffer(instance.config.data1)
        const bindGroup = this.device.createBindGroup({
          layout: this.customComputeLayout!,
          entries: [
            { binding: 0, resource: { buffer: vpBuffer } },
            { binding: 1, resource: { buffer: resolveBuffer(instance.config.uniformBuffer) } },
            { binding: 2, resource: { buffer: data0Buf } },
            { binding: 3, resource: { buffer: data1Buf } },
            { binding: 4, resource: { buffer: resolveBuffer(rwId) } },
          ],
        })
        const computePass = encoder.beginComputePass()
        computePass.setPipeline(pipeline.compute!)
        computePass.setBindGroup(0, bindGroup)
        computePass.dispatchWorkgroups(wg[0], wg[1], wg[2])
        computePass.end()
        if (instance.config.computeOnUpdate) instance.computePending = false
      } : undefined,
      draw: (pass, command, area) => {
        const instance = this.customInstances.get(command.pass.resourceId)
        if (!instance) return
        const vertexCount = instance.config.vertexCount >>> 0
        const instanceCount = Math.max(1, instance.config.instanceCount ?? 1) >>> 0
        if (vertexCount === 0 || command.bounds.width <= 0 || command.bounds.height <= 0) return
        const ox = command.bounds.x - area.x
        const oy = command.bounds.y - area.y
        writeViewport(instance.viewport, instance, ox, oy, command.bounds.width, command.bounds.height)
        const entries: GPUBindGroupEntry[] = [
          { binding: 0, resource: { buffer: instance.viewport } },
          { binding: 1, resource: { buffer: resolveBuffer(instance.config.uniformBuffer) } },
          { binding: 2, resource: { buffer: resolveBuffer(instance.config.data0) } },
          { binding: 3, resource: { buffer: resolveBuffer(instance.config.data1) } },
        ]
        if (pipeline.hasRenderRw) {
          const rwId = instance.config.rwData
          const aliased = rwId !== undefined && (rwId === instance.config.data0 || rwId === instance.config.data1)
          entries.push({ binding: 4, resource: { buffer: aliased ? this.dummyBuffer : resolveBuffer(rwId) } })
        }
        const bindGroup = this.device.createBindGroup({ layout: pipeline.renderLayout, entries })
        pass.setViewport(ox, oy, command.bounds.width, command.bounds.height, 0, 1)
        pass.setPipeline(pipeline.render)
        pass.setBindGroup(0, bindGroup)
        pass.draw(vertexCount, instanceCount)
      },
    })
  }

  createCustomPass(shader: CustomPassShader, config: CustomPassDrawConfig): CustomPassHandle {
    this.registerCustomPassShader(shader)
    const resourceId = this.nextCustomPass++
    const viewport = this.memory.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST })
    const computeViewport = shader.hasCompute
      ? this.memory.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST })
      : undefined
    this.customInstances.set(resourceId, { shaderId: shader.id, config, computePending: true, viewport, computeViewport })
    return { passKind: shader.id, resourceId, hasCompute: shader.hasCompute }
  }

  updateCustomPass(handle: CustomPassHandle, config: CustomPassDrawConfig): void {
    const instance = this.customInstances.get(handle.resourceId)
    if (!instance) throw new Error(`Unknown custom pass instance: ${handle.resourceId}`)
    instance.config = config
    instance.computePending = true
  }

  releaseCustomPass(handle: CustomPassHandle): void {
    const instance = this.customInstances.get(handle.resourceId)
    if (instance) {
      this.memory.destroyBuffer(instance.viewport)
      this.memory.destroyBuffer(instance.computeViewport)
      this.customInstances.delete(handle.resourceId)
    }
  }

  render(frame: RenderFrame): UploadStats | undefined {
    const stats = this.submission.render(frame, this.layered, this.maxTextureDimension2D)
    if (stats) this.textureUploads = this.textureUploadBytes = 0
    return stats
  }

  private issue(
    { tables, batches, clearColor, overlay }: RenderFrame, plan: SubmissionPlan,
  ): SubmissionReceipt | undefined {
    const { uploadAll, renderContent, renderOverlay } = plan
    const { surface, overlaySurface, overlayUsesBackdrop } = plan.input
    const orderWrites = this.uploadTable(tables.order, 0, "draw order", uploadAll)
    const instanceWrites = this.uploadTable(tables.instances, 1, "local quads", uploadAll)
    const rectWrites = this.uploadTable(tables.rects, 2, "rect placements", uploadAll)
    const anchorWrites = this.uploadTable(tables.anchors, 3, "shared anchors", uploadAll)
    const uniformWrites = this.uploadTable(tables.uniforms ?? emptyUniformTable, 4, "paint uniforms", uploadAll)
    if (!this.submission.isCurrent(plan)) return
    if (!this.tableBinding) {
      this.tableBinding = this.device.createBindGroup({
        layout: this.tableLayout,
        entries: [this.viewport, ...this.buffers].map((buffer, binding) => ({ binding, resource: { buffer } })),
      })
    }
    const counts = { drawCalls: 0, compositionRenders: 0, compositionTextureBytes: 0 }
    const content = renderContent
      ? this.renderLayer(this.content, surface, batches, clearColor, counts, overlayUsesBackdrop)
      : undefined
    let popup: CompositeFrame | undefined
    if (this.overlay) {
      if (overlay && overlaySurface) {
        if (renderOverlay) {
          popup = this.renderLayer(this.overlay, overlaySurface, overlay.batches, overlay.clearColor, counts, overlayUsesBackdrop)
        }
      } else if (this.overlay.painted) {
        this.releaseCompositions(this.overlay.compositions)
        this.overlay.compositor.invalidate()
        this.overlay.canvas.width = this.overlay.canvas.height = 1
        this.overlay.painted = false
      }
    }
    // An aborted overlay-only attempt can leave the previous content snapshot in use.
    if (!overlayUsesBackdrop && this.backdropContent) {
      this.memory.destroyTexture(this.backdropContent.image.texture)
      this.memory.destroyTexture(this.backdropCombined?.texture)
      this.backdropContent = this.backdropCombined = undefined
    }
    const { textureUploads, textureUploadBytes } = this
    return {
      content, overlay: popup,
      stats: { orderWrites, instanceWrites, rectWrites, anchorWrites, uniformWrites, textureUploads, textureUploadBytes, ...counts },
    }
  }

  private renderLayer(
    layer: CanvasLayer, projection: SurfaceSignature, batches: RenderFrame["batches"],
    clearColor: RenderFrame["clearColor"], counts: { drawCalls: number; compositionRenders: number; compositionTextureBytes: number },
    overlayUsesBackdrop = false,
  ): CompositeFrame {
    const { device } = this
    const { canvas, context, compositor, compositions } = layer
    const { pixelWidth, pixelHeight, originX = 0, originY = 0 } = projection
    if (canvas.width !== pixelWidth) canvas.width = pixelWidth
    if (canvas.height !== pixelHeight) canvas.height = pixelHeight
    const { logicalWidth: width, logicalHeight: height } = projection
    const sx = pixelWidth / width
    const sy = pixelHeight / height
    const pixelScale = Math.min(sx, sy)
    const x = originX * sx
    const y = originY * sy
    const previous = this.lastViewport
    if (!previous || previous.width !== pixelWidth || previous.height !== pixelHeight ||
        previous.sx !== sx || previous.sy !== sy || previous.x !== x || previous.y !== y) {
      const data = this.viewportScratch
      data[0] = pixelWidth; data[1] = pixelHeight; data[2] = pixelScale; data[3] = 0
      data[4] = x; data[5] = y; data[6] = sx; data[7] = sy
      device.queue.writeBuffer(this.viewport, 0, data)
      this.lastViewport = { width: pixelWidth, height: pixelHeight, sx, sy, x, y }
    }
    const composition = compositor.beginFrame(batches, { width, height, pixelWidth, pixelHeight, originX, originY })
    const captureContent = layer === this.content && overlayUsesBackdrop
    const backdropContent = layer === this.overlay && overlayUsesBackdrop && this.backdropContent
    if (composition.backdropSize || (layer === this.content && !captureContent)) {
      this.prepareBackdrop(composition.backdropSize, composition.backdropFilterSize)
    }
    if (backdropContent && composition.backdropSize) {
      const { width, height } = this.backdrop!.original.texture
      this.backdropCombined = this.requireBackdropImage(this.backdropCombined, width, height, GPUTextureUsage.RENDER_ATTACHMENT)
    }
    const encoder = device.createCommandEncoder()
    const customContext: WebGPUCustomPassContext = {
      device, format: this.format, getStorageBuffer: id => this.storageBuffers.get(id),
    }
    for (const custom of composition.customPasses) {
      if (!custom.pass.hasCompute) continue
      const handler = this.customPasses.get(custom.pass.passKind)
      handler?.compute?.(encoder, custom, customContext)
    }
    let drawCalls = 0
    let compositionRenders = 0
    let backdropIndex = 0
    const obtain = (command: CompositePass, area: Readonly<Bounds>): CompositionTexture => {
      const bounds = command.bounds
      let layer = compositions.get(command.scope.id)
      if (layer && (layer.texture.width !== bounds.width || layer.texture.height !== bounds.height)) {
        this.memory.destroyTexture(layer.texture)
        this.memory.destroyBuffer(layer.viewport)
        this.memory.destroyBuffer(layer.captureViewport)
        layer = undefined
      }
      if (!layer) {
        layer = {
          ...this.bindTexture(this.memory.createTexture({
            label: "sunglint subtree", size: [bounds.width, bounds.height], format: this.format,
            usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC,
          })),
          viewport: this.memory.createBuffer({ size: 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }),
          captureViewport: this.memory.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }),
        }
        compositions.set(command.scope.id, layer)
      }
      const cdata = this.backdropScratch
      const scope = command.scope
      cdata[0] = area.width; cdata[1] = area.height; cdata[2] = pixelScale; cdata[3] = scope.opacity
      cdata[4] = bounds.x - area.x; cdata[5] = bounds.y - area.y; cdata[6] = bounds.width; cdata[7] = bounds.height
      cdata[8] = scope.rotateX; cdata[9] = scope.rotateY
      cdata[10] = scope.perspective * pixelScale; cdata[11] = scope.backfaceHidden ? 1 : 0
      cdata[12] = scope.pivotX; cdata[13] = scope.pivotY; cdata[14] = 0; cdata[15] = 0
      device.queue.writeBuffer(layer.viewport, 0, cdata)
      if (command.capture) {
        const vdata = this.viewportScratch
        vdata[0] = bounds.width; vdata[1] = bounds.height; vdata[2] = pixelScale; vdata[3] = 0
        vdata[4] = x + bounds.x; vdata[5] = y + bounds.y; vdata[6] = sx; vdata[7] = sy
        device.queue.writeBuffer(layer.captureViewport, 0, vdata)
      }
      if (layer.tables !== this.tableBinding) {
        layer.tables = this.tableBinding
        layer.captureBinding = device.createBindGroup({
          layout: this.tableLayout,
          entries: [layer.captureViewport, ...this.buffers].map((buffer, binding) => ({ binding, resource: { buffer } })),
        })
        layer.binding0 = device.createBindGroup({
          layout: this.tableLayout,
          entries: [layer.viewport, ...this.buffers].map((buffer, binding) => ({ binding, resource: { buffer } })),
        })
      }
      return layer
    }
    const encode = (target: GPUTexture, clear: GPUColor, commands: readonly CompositeSegment[],
      area: Readonly<Bounds>, binding: GPUBindGroup, sampleContent = false): void => {
      // Captures finish before their textures are sampled by this pass.
      for (const command of commands) {
        if (command.kind !== "composite") continue
        const layer = obtain(command, area)
        if (command.capture) { compositionRenders++; encode(layer.texture, [0, 0, 0, 0], command.segments, command.bounds, layer.captureBinding!) }
      }
      const view = target.createView()
      const begin = (loadOp: GPULoadOp): GPURenderPassEncoder => {
        const pass = encoder.beginRenderPass({ colorAttachments: [{ view, loadOp, storeOp: "store", clearValue: clear }] })
        pass.setBindGroup(0, binding)
        pass.setIndexBuffer(this.indices, "uint16")
        return pass
      }
      let pass = begin("clear")
      let lastTexture: number | undefined
      let textureBound = false
      let lastPipeline: GPURenderPipeline | undefined
      let lastScissorX = -1
      let lastScissorY = -1
      let lastScissorW = -1
      let lastScissorH = -1
      const applyScissor = (x: number, y: number, w: number, h: number): void => {
        if (x === lastScissorX && y === lastScissorY && w === lastScissorW && h === lastScissorH) return
        pass.setScissorRect(x, y, w, h)
        lastScissorX = x; lastScissorY = y; lastScissorW = w; lastScissorH = h
      }
      for (const command of commands) {
        if (command.kind === "composite") {
          const layer = compositions.get(command.scope.id)!
          pass.setPipeline(this.compositePipeline)
          pass.setBindGroup(0, layer.binding0!)
          pass.setBindGroup(1, layer.binding)
          applyScissor(0, 0, area.width, area.height)
          pass.drawIndexed(6)
          pass.setBindGroup(0, binding)
          textureBound = false
          lastPipeline = undefined
          drawCalls++
          continue
        }
        if (command.kind === "custom") {
          const scissor = passScissor(command.scissor, area)
          const handler = scissor && this.customPasses.get(command.pass.passKind)
          if (scissor && handler) {
            applyScissor(scissor.x, scissor.y, scissor.width, scissor.height)
            handler.draw(pass, command, area, customContext)
            pass.setViewport(0, 0, area.width, area.height, 0, 1)
            pass.setBindGroup(0, binding)
            pass.setIndexBuffer(this.indices, "uint16")
            textureBound = false
            lastPipeline = undefined
            lastScissorX = -1
            drawCalls++
          }
          continue
        }
        const clip = command.kind === "draws" ? command.clip : command.batch.clip
        const world = batchScissor(clip, pixelWidth, pixelHeight, sx, sy, originX, originY)
        const scissor = world && passScissor(world, area)
        if (!scissor) continue
        if (command.kind === "backdrop") {
          const { batch } = command
          if (!batch.count) continue
          const { width, height } = command.bounds
          const x = command.bounds.x - area.x
          const y = command.bounds.y - area.y
          const { original, horizontal, binding: images } = this.backdrop!
          const filterSize = command.filterSize
          pass.end()
          encoder.copyTextureToTexture({ texture: target, origin: [x, y] }, { texture: original.texture }, [width, height])
          const viewport = this.backdropViewports[backdropIndex] ??= {
            buffer: this.memory.createBuffer({ size: 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }),
            horizontal: this.memory.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }),
          }
          backdropIndex++
          let filterSource = original
          if (sampleContent && backdropContent) {
            const combined = this.backdropCombined!
            const pass = encoder.beginRenderPass({ colorAttachments: [{
              view: combined.texture.createView(), loadOp: "clear", storeOp: "store", clearValue: [0, 0, 0, 0],
            }] })
            pass.setViewport(0, 0, width, height, 0, 1)
            pass.setPipeline(this.compositePipeline)
            pass.setIndexBuffer(this.indices, "uint16")
            const inputs: NonNullable<typeof viewport.composite> = viewport.composite ??= Array.from({ length: 2 }, () => ({
              buffer: this.memory.createBuffer({ size: 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }),
            }))
            const blend = (index: number, image: ImageTexture, x: number, y: number, w: number, h: number) => {
              const input = inputs[index]
              this.backdropScratch.set([width, height, pixelScale, 1, x, y, w, h, 0, 0, 0, 0, 0.5, 0.5, 0, 0])
              device.queue.writeBuffer(input.buffer, 0, this.backdropScratch)
              if (input.tables !== this.tableBinding) {
                input.tables = this.tableBinding
                input.binding = device.createBindGroup({ layout: this.tableLayout,
                  entries: [input.buffer, ...this.buffers].map((buffer, binding) => ({ binding, resource: { buffer } })),
                })
              }
              pass.setBindGroup(0, input.binding!)
              pass.setBindGroup(1, image.binding)
              pass.drawIndexed(6)
            }
            blend(0, backdropContent.image, -originX * sx - command.bounds.x, -originY * sy - command.bounds.y,
              backdropContent.size.width * sx, backdropContent.size.height * sy)
            blend(1, original, 0, 0, original.texture.width, original.texture.height)
            pass.end()
            filterSource = combined
            drawCalls += 2
          }
          const bd = this.backdropScratch
          bd[0] = area.width; bd[1] = area.height; bd[2] = pixelScale; bd[3] = command.opacity
          bd[4] = area.x; bd[5] = area.y; bd[6] = sx; bd[7] = sy
          bd[8] = x; bd[9] = y; bd[10] = width; bd[11] = height
          bd[12] = filterSize.width; bd[13] = filterSize.height; bd[14] = command.sigma; bd[15] = 0
          device.queue.writeBuffer(viewport.buffer, 0, bd)
          const hd = this.viewportScratch
          hd[0] = width; hd[1] = height; hd[2] = command.sigma; hd[3] = 0
          hd[4] = 0; hd[5] = 0; hd[6] = 0; hd[7] = 0
          device.queue.writeBuffer(viewport.horizontal, 0, hd)
          if (viewport.tables !== this.tableBinding) {
            viewport.tables = this.tableBinding
            viewport.binding = device.createBindGroup({ layout: this.tableLayout,
              entries: [viewport.buffer, ...this.buffers].map((buffer, binding) => ({ binding, resource: { buffer } })),
            })
            viewport.filterBinding = device.createBindGroup({ layout: this.tableLayout,
              entries: [viewport.horizontal, ...this.buffers].map((buffer, binding) => ({ binding, resource: { buffer } })),
            })
          }
          if (command.needsBlur) {
            const filter = encoder.beginRenderPass({ colorAttachments: [{ view: horizontal.createView(), loadOp: "load", storeOp: "store" }] })
            filter.setViewport(0, 0, filterSize.width, filterSize.height, 0, 1)
            filter.setPipeline(this.horizontalPipeline)
            filter.setBindGroup(0, viewport.filterBinding!)
            filter.setBindGroup(1, filterSource.binding)
            filter.setIndexBuffer(this.indices, "uint16")
            filter.drawIndexed(6)
            filter.end()
            drawCalls++
          }
          pass = begin("load")
          lastScissorX = -1
          pass.setPipeline(this.ensureBackdropPipeline(batch.shader ?? 0))
          pass.setBindGroup(0, viewport.binding!)
          pass.setBindGroup(1, images)
          applyScissor(scissor.x, scissor.y, scissor.width, scissor.height)
          pass.drawIndexed(6, 1, 0, 0, batch.start)
          pass.setBindGroup(0, binding)
          textureBound = false
          lastPipeline = undefined
          drawCalls++
          continue
        }
        applyScissor(scissor.x, scissor.y, scissor.width, scissor.height)
        for (const batch of command.batches) {
          if (!batch.count) continue
          const shader = batch.shader ?? 0
          const pipeline = this.ensurePaintPipeline(shader)
          if (pipeline !== lastPipeline) {
            pass.setPipeline(pipeline)
            lastPipeline = pipeline
          }
          if (!textureBound || batch.texture !== lastTexture) {
            const texture = batch.texture === undefined ? this.blank : this.textures.get(batch.texture)
            if (!texture) throw new Error(`Unknown paint texture: ${batch.texture}`)
            pass.setBindGroup(1, texture.binding)
            lastTexture = batch.texture
            textureBound = true
          }
          pass.drawIndexed(6, batch.count, 0, 0, batch.start)
          drawCalls++
        }
      }
      pass.end()
    }
    const target = context.getCurrentTexture()
    encode(target, clearColor, composition.segments,
      { x: 0, y: 0, width: pixelWidth, height: pixelHeight }, this.tableBinding!, Boolean(backdropContent))
    if (captureContent) {
      const image = this.requireBackdropImage(this.backdropContent?.image, pixelWidth, pixelHeight, GPUTextureUsage.COPY_DST)
      encoder.copyTextureToTexture({ texture: target }, { texture: image.texture }, [pixelWidth, pixelHeight])
      this.backdropContent = { image, size: { width, height } }
    }
    device.queue.submit([encoder.finish()])
    layer.painted = true
    counts.drawCalls += drawCalls
    counts.compositionRenders += compositionRenders
    counts.compositionTextureBytes += composition.textureBytes
    this.releaseCompositions(compositions, composition.retained)
    return composition
  }

  private releaseCompositions(compositions: Map<number, CompositionTexture>, retained?: ReadonlySet<number>): void {
    for (const [id, layer] of compositions) {
      if (retained?.has(id)) continue
      this.memory.destroyTexture(layer.texture)
      this.memory.destroyBuffer(layer.viewport)
      this.memory.destroyBuffer(layer.captureViewport)
      compositions.delete(id)
    }
  }

  dispose(): void {
    if (this.submission.disposed) return
    this.submission.invalidate("dispose")
    this.customInstances.clear()
    this.customShaders.clear()
    this.gpu.dispose()
    this.content.context.unconfigure()
    this.overlay?.context.unconfigure()
    if (this.ownsDevice) {
      this.device.destroy()
      this.memory.clear()
    } else {
      this.memory.destroyAll()
    }
    this.textures.clear()
    this.storageBuffers.clear()
    this.customPasses.clear()
    this.content.compositions.clear()
    this.overlay?.compositions.clear()
    this.backdrop = undefined
    this.backdropContent = this.backdropCombined = undefined
    this.backdropViewports.length = 0
  }

  private requireBackdropImage(
    previous: ImageTexture | undefined, width: number, height: number, usage: GPUTextureUsageFlags,
  ): ImageTexture {
    if (previous?.texture.width === width && previous.texture.height === height) return previous
    this.memory.destroyTexture(previous?.texture)
    return this.bindTexture(this.memory.createTexture({
      size: [width, height], format: this.format, usage: usage | GPUTextureUsage.TEXTURE_BINDING,
    }))
  }

  private prepareBackdrop(sample: Readonly<Size> | undefined, extent: Readonly<Size> | undefined): void {
    const previous = this.backdrop
    if (!sample || !extent) {
      this.memory.destroyTexture(previous?.original.texture)
      this.memory.destroyTexture(previous?.horizontal)
      this.backdrop = undefined
      return
    }
    const fits = (texture: GPUTexture, { width, height }: Readonly<Size>) => texture.width >= width && texture.height >= height
    if (previous && fits(previous.original.texture, sample) && fits(previous.horizontal, extent)) return
    const bucket = (size: number) => Math.min(this.device.limits.maxTextureDimension2D, Math.ceil(size / 16) * 16)
    const allocate = ({ width, height }: Readonly<Size>, usage: GPUTextureUsageFlags) => this.memory.createTexture({
      size: [bucket(width), bucket(height)], format: this.format,
      usage: GPUTextureUsage.TEXTURE_BINDING | usage,
    })
    const original = previous && fits(previous.original.texture, sample) ? previous.original :
      this.bindTexture(allocate(sample, GPUTextureUsage.COPY_DST))
    const horizontal = previous && fits(previous.horizontal, extent) ? previous.horizontal :
      allocate(extent, GPUTextureUsage.RENDER_ATTACHMENT)
    this.backdrop = { original, horizontal, binding: this.device.createBindGroup({ layout: this.backdropLayout, entries: [
      { binding: 0, resource: this.sampler },
      { binding: 1, resource: original.texture.createView() },
      { binding: 2, resource: horizontal.createView() },
    ] }) }
    if (previous && previous.original !== original) this.memory.destroyTexture(previous.original.texture)
    if (previous && previous.horizontal !== horizontal) this.memory.destroyTexture(previous.horizontal)
  }

  private uploadTable(table: RecordTable, index: number, label: string, full: boolean): number {
    const { device } = this
    const previous = this.buffers[index]
    const grow = !previous || previous.size < table.byteLength
    const buffer = grow ? this.memory.createBuffer({
      label, size: table.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    }) : previous
    let writes: number
    try {
      writes = table.flushSlices
        ? table.flushSlices(
            (data, dst, src, length) => device.queue.writeBuffer(buffer, dst, data, src, length),
            grow || full,
          )
        : table.flush(
            (data, offset, length) => device.queue.writeBuffer(buffer, offset, data, offset, length),
            grow || full,
          )
    } catch (error) {
      if (grow) this.memory.destroyBuffer(buffer)
      throw error
    }
    if (grow) {
      this.buffers[index] = buffer
      this.tableBinding = undefined
      this.memory.destroyBuffer(previous)
    }
    return writes
  }

  private generateMipmaps(texture: GPUTexture, mipLevelCount: number): void {
    const encoder = this.device.createCommandEncoder()
    for (let level = 1; level < mipLevelCount; level++) {
      const bindGroup = this.device.createBindGroup({
        layout: this.imageLayout,
        entries: [
          { binding: 0, resource: this.sampler },
          {
            binding: 1,
            resource: texture.createView({
              dimension: "2d", baseMipLevel: level - 1, mipLevelCount: 1, baseArrayLayer: 0, arrayLayerCount: 1,
            }),
          },
        ],
      })
      const pass = encoder.beginRenderPass({
        colorAttachments: [{
          view: texture.createView({
            dimension: "2d", baseMipLevel: level, mipLevelCount: 1, baseArrayLayer: 0, arrayLayerCount: 1,
          }),
          loadOp: "clear",
          storeOp: "store",
        }],
      })
      pass.setPipeline(this.mipmapPipeline)
      pass.setBindGroup(0, bindGroup)
      pass.setIndexBuffer(this.indices, "uint16")
      pass.drawIndexed(6)
      pass.end()
    }
    this.device.queue.submit([encoder.finish()])
  }

  private bindArrayTexture(texture: GPUTexture): ImageTexture {
    return {
      texture,
      binding: this.device.createBindGroup({
        layout: this.quadImageLayout,
        entries: [
          { binding: 0, resource: this.sampler },
          { binding: 1, resource: texture.createView({ dimension: "2d-array" }) },
        ],
      }),
    }
  }

  private ensureBackdropPipeline(shaderId: number): GPURenderPipeline {
    if (shaderId === 0) return this.backdropPipeline
    const existing = this.backdropPipelines.get(shaderId)
    if (existing) return existing
    const shader = lookupBackdropShader(shaderId)
    if (!shader) throw new Error(`Backdrop shader ${shaderId} was not registered with the Web presenter.`)
    const module = this.device.createShaderModule({ label: shader.name, code: quadBackdropShader(shader) })
    const pipeline = this.device.createRenderPipeline({
      label: shader.name,
      layout: this.backdropPipelineLayout,
      vertex: { module, entryPoint: "vs" },
      fragment: {
        module,
        entryPoint: "fs",
        targets: [{ format: this.format }],
      },
    })
    this.backdropPipelines.set(shaderId, pipeline)
    return pipeline
  }

  private ensurePaintPipeline(shaderId: number): GPURenderPipeline {
    const existing = this.pipelines.get(shaderId)
    if (existing) return existing
    const shader = lookupPaintShader(shaderId)
    if (!shader) throw new Error(`Paint shader ${shaderId} was not registered with the Web presenter.`)
    const blend = { srcFactor: "one", dstFactor: "one-minus-src-alpha" } as const
    const module = this.device.createShaderModule({ label: shader.name, code: quadPaintShader(shader) })
    const pipeline = this.device.createRenderPipeline({
      label: shader.name,
      layout: this.quadLayout,
      vertex: { module, entryPoint: "vs" },
      fragment: {
        module,
        entryPoint: "fs",
        targets: [{ format: this.format, blend: { color: blend, alpha: blend } }],
      },
    })
    this.pipelines.set(shaderId, pipeline)
    return pipeline
  }

  private bindTexture(texture: GPUTexture): ImageTexture {
    return {
      texture,
      binding: this.device.createBindGroup({
        layout: this.imageLayout,
        entries: [
          { binding: 0, resource: this.sampler },
          { binding: 1, resource: texture.createView() },
        ],
      }),
    }
  }
}
