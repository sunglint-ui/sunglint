import type { Bounds, PaintShader, Size } from "@sunglint/ui"
import {
  Compositor, batchScissor, emptyUniformTable, lookupPaintShader, passScissor, FrameSubmission,
  type CompositeFrame, type CompositeSegment, type RecordTable, type RenderFrame, type ScenePresenter,
  type SubmissionPlan, type SubmissionReceipt, type SurfaceSignature, type UploadStats,
} from "@sunglint/ui/host"
import type { TexturePresenter, TextureUploadSource } from "./texture-presenter"

type BackdropPass = Extract<CompositeSegment, { kind: "backdrop" }>

interface ProgramSource {
  readonly vertex: string
  readonly fragment: string
  readonly textures: Readonly<Record<string, number>>
  readonly firstInstance: string
}

/** Programs generated from the application's WGSL by the WebGL2 shader build. */
export interface WebGL2Shaders {
  readonly quad: ProgramSource
  readonly composite: ProgramSource
  readonly backdrop: ProgramSource
  readonly backdropHorizontal: ProgramSource
  readonly paints: Readonly<Record<number, ProgramSource>>
  readonly backdrops?: Readonly<Record<number, ProgramSource>>
}

interface Program {
  handle: WebGLProgram
  firstInstance: WebGLUniformLocation | null
}

interface ImageTexture extends Size {
  texture: WebGLTexture
  layers: number
}

interface TableTexture {
  texture: WebGLTexture
  width: number
  height: number
}

interface Surface extends Size {
  framebuffer: WebGLFramebuffer
  texture: WebGLTexture
}

class CanvasLayer {
  readonly compositor = new Compositor()
  readonly compositions = new Map<number, Surface>()
  root?: Surface

  constructor(readonly output?: ImageBitmapRenderingContext) {}
}

interface PixelViewport {
  width: number
  height: number
  sx: number
  sy: number
  scale: number
  originX: number
  originY: number
  backdropContent?: { surface: Surface; size: Readonly<Size> }
}

const imageUnit = 5
const filterUnit = 6
const uploadUnit = 7
const transparentBlack = [0, 0, 0, 0] as const

function requireHandle<T>(handle: T | null, label: string): T {
  if (!handle) throw new Error(`Could not create WebGL2 ${label}.`)
  return handle
}

function linkProgram(gl: WebGL2RenderingContext, source: ProgramSource, label: string): Program {
  const program = requireHandle(gl.createProgram(), label)
  try {
    for (const [type, code] of [[gl.VERTEX_SHADER, source.vertex], [gl.FRAGMENT_SHADER, source.fragment]] as const) {
      const shader = requireHandle(gl.createShader(type), label)
      try {
        gl.shaderSource(shader, code)
        gl.compileShader(shader)
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
          throw new Error(`WebGL2 ${label}: ${gl.getShaderInfoLog(shader)}`)
        }
        gl.attachShader(program, shader)
      } finally {
        gl.deleteShader(shader)
      }
    }
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(`WebGL2 ${label}: ${gl.getProgramInfoLog(program)}`)
    }
    gl.useProgram(program)
    for (const [name, unit] of Object.entries(source.textures)) {
      gl.uniform1i(gl.getUniformLocation(program, name), unit)
    }
    const blockCount = gl.getProgramParameter(program, gl.ACTIVE_UNIFORM_BLOCKS) as number
    for (let block = 0; block < blockCount; block++) gl.uniformBlockBinding(program, block, 0)
    return { handle: program, firstInstance: gl.getUniformLocation(program, source.firstInstance) }
  } catch (error) {
    gl.deleteProgram(program)
    throw error
  }
}

export class WebGL2Presenter implements ScenePresenter, TexturePresenter {
  readonly maxTextureDimension2D: number
  readonly maxTextureArrayLayers: number
  private readonly maxViewport: Int32Array
  private readonly images = new Map<number, ImageTexture>()
  private readonly tables: TableTexture[] = []
  private readonly programs = new Map<number | string, Program>()
  private readonly viewport = new Float32Array(16)
  private viewportBuffer?: WebGLBuffer
  private indices?: WebGLBuffer
  private copyFramebuffer?: WebGLFramebuffer
  private backdropOriginal?: Surface
  private backdropHorizontal?: Surface
  private backdropCombined?: Surface
  private activeProgram?: Program
  private blank = 0
  private nextImage = 1
  private readonly submission: FrameSubmission
  private textureUploads = 0
  private textureUploadBytes = 0

  static create(
    canvas: HTMLCanvasElement, shaders: WebGL2Shaders, paints: readonly PaintShader[] = [], overlayCanvas?: HTMLCanvasElement,
    /** Keep the content canvas alpha channel, so transparent areas composite over the page. */
    { transparent = false }: { readonly transparent?: boolean } = {},
  ): WebGL2Presenter {
    const paintPrograms = new Map<number, { name: string; source: ProgramSource }>()
    for (const shader of paints) {
      if (paintPrograms.has(shader.id)) throw new Error(`Duplicate paint shader "${shader.name}".`)
      const source = Object.hasOwn(shaders.paints, shader.id) ? shaders.paints[shader.id] : undefined
      if (!source) throw new Error(`Missing generated WebGL2 program for paint shader "${shader.name}".`)
      paintPrograms.set(shader.id, { name: shader.name, source })
    }
    // GL resources belong to one context. Transfer each finished layer to its
    // visible canvas so both use the same atlas, programs and record tables.
    const renderCanvas = overlayCanvas ? new OffscreenCanvas(1, 1) : canvas
    const gl = renderCanvas.getContext("webgl2", { alpha: transparent || !!overlayCanvas, antialias: false, depth: false })
    if (!gl || gl.isContextLost()) throw new Error("WebGL2 canvas context unavailable.")
    const overlay = overlayCanvas && new CanvasLayer(requireHandle(overlayCanvas.getContext("bitmaprenderer"), "overlay canvas context"))
    const content = new CanvasLayer(overlay && requireHandle(canvas.getContext("bitmaprenderer", { alpha: transparent }), "content canvas context"))
    const presenter = new WebGL2Presenter(renderCanvas, gl, shaders, paintPrograms, content, overlay)
    try {
      presenter.initialize()
      return presenter
    } catch (error) {
      presenter.dispose()
      throw error
    }
  }

  private constructor(
    private readonly canvas: HTMLCanvasElement | OffscreenCanvas,
    private readonly gl: WebGL2RenderingContext,
    private readonly shaders: WebGL2Shaders,
    private readonly paintPrograms: ReadonlyMap<number, { name: string; source: ProgramSource }>,
    private readonly content: CanvasLayer,
    private readonly overlay?: CanvasLayer,
  ) {
    this.submission = new FrameSubmission((frame, plan) => this.issue(frame, plan), content.compositor, overlay?.compositor)
    this.maxTextureDimension2D = gl.getParameter(gl.MAX_TEXTURE_SIZE)
    this.maxTextureArrayLayers = gl.getParameter(gl.MAX_ARRAY_TEXTURE_LAYERS)
    this.maxViewport = gl.getParameter(gl.MAX_VIEWPORT_DIMS)
  }

  get contextLost(): boolean { return this.gl.isContextLost() }
  get contextTarget(): EventTarget { return this.canvas }
  get layered(): boolean { return this.overlay !== undefined }

  restore(): void {
    if (this.submission.disposed) return
    this.submission.invalidate("context-restored")
    // The browser invalidates all previous GL handles. Texture IDs keep increasing so releasing an old raster is safe.
    this.forgetResources()
    this.initialize()
  }

  private initialize(): void {
    const { gl, shaders } = this
    this.indices = requireHandle(gl.createBuffer(), "quad index buffer")
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.indices)
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array([0, 1, 2, 2, 1, 3]), gl.STATIC_DRAW)
    this.viewportBuffer = requireHandle(gl.createBuffer(), "viewport buffer")
    gl.bindBuffer(gl.UNIFORM_BUFFER, this.viewportBuffer)
    gl.bufferData(gl.UNIFORM_BUFFER, this.viewport.byteLength, gl.DYNAMIC_DRAW)
    gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, this.viewportBuffer)
    this.copyFramebuffer = requireHandle(gl.createFramebuffer(), "atlas copy framebuffer")
    this.blank = this.createTexture(1, 1)
    this.programs.set(0, linkProgram(gl, shaders.quad, "quads"))
    this.programs.set("composite", linkProgram(gl, shaders.composite, "subtree composite"))
    this.programs.set("backdrop", linkProgram(gl, shaders.backdrop, "backdrop blur"))
    this.programs.set("backdropHorizontal", linkProgram(gl, shaders.backdropHorizontal, "horizontal blur"))
    if (shaders.backdrops) {
      for (const [id, source] of Object.entries(shaders.backdrops)) {
        this.programs.set(`backdrop:${id}`, linkProgram(gl, source, `backdrop shader #${id}`))
      }
    }
    for (const [id, { name, source }] of this.paintPrograms) {
      this.programs.set(id, linkProgram(gl, source, `paint shader "${name}"`))
    }
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    gl.enable(gl.BLEND)
  }

  createTexture(width: number, height: number, layers = 1): number {
    const id = this.nextImage++
    const image = this.createImage(width, height, layers, 1)
    if (image) this.images.set(id, image)
    return id
  }

  growTextureArray(id: number, layers: number): void {
    const gl = this.gl
    const old = this.imageTexture(id)
    if (!old || layers <= old.layers) return
    const next = this.createImage(old.width, old.height, layers, 1)
    if (!next) return
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.copyFramebuffer!)
    try {
      for (let layer = 0; layer < old.layers; layer++) {
        gl.framebufferTextureLayer(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, old.texture, 0, layer)
        gl.copyTexSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, layer, 0, 0, old.width, old.height)
      }
      this.checkError("grow the atlas")
    } catch (error) {
      gl.deleteTexture(next.texture)
      if (!this.contextLost) throw error
      return
    } finally {
      gl.framebufferTextureLayer(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, null, 0, 0)
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null)
    }
    this.images.set(id, next)
    gl.deleteTexture(old.texture)
  }

  writeTexture(
    id: number, source: TextureUploadSource,
    bounds?: Bounds,
    layer = 0, sourceOrigin?: { x: number; y: number },
  ): void {
    const gl = this.gl
    const target = this.imageTexture(id)
    if (!target) return
    const sourceWidth = "videoWidth" in source ? source.videoWidth : source.width
    const sourceHeight = "videoHeight" in source ? source.videoHeight : source.height
    const { x, y, width, height } = bounds ?? { x: 0, y: 0, width: sourceWidth, height: sourceHeight }
    const origin = sourceOrigin ?? { x, y }
    this.bindTexture(uploadUnit, gl.TEXTURE_2D_ARRAY, target.texture)
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true)
    gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, origin.x)
    gl.pixelStorei(gl.UNPACK_SKIP_ROWS, origin.y)
    try {
      gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, x, y, layer, width, height, 1, gl.RGBA, gl.UNSIGNED_BYTE, source)
    } finally {
      gl.pixelStorei(gl.UNPACK_SKIP_ROWS, 0)
      gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, 0)
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
    }
    this.textureUploads++
    this.textureUploadBytes += width * height * 4
  }

  uploadTexture(source: OffscreenCanvas): number {
    const gl = this.gl
    const id = this.nextImage++
    const levels = Math.floor(Math.log2(Math.max(source.width, source.height, 1))) + 1
    const image = this.createImage(source.width, source.height, 1, levels)
    if (!image) return id
    this.images.set(id, image)
    try {
      this.writeTexture(id, source)
      if (levels > 1) gl.generateMipmap(gl.TEXTURE_2D_ARRAY)
    } catch (error) {
      this.releaseTexture(id)
      throw error
    }
    return id
  }

  releaseTexture(id: number): void {
    this.gl.deleteTexture(this.images.get(id)?.texture ?? null)
    this.images.delete(id)
  }

  render(frame: RenderFrame): UploadStats | undefined {
    if (this.submission.disposed || this.contextLost) return
    try {
      const stats = this.submission.render(frame, this.layered,
        Math.min(this.maxTextureDimension2D, this.maxViewport[0]!), Math.min(this.maxTextureDimension2D, this.maxViewport[1]!))
      if (stats) this.textureUploads = this.textureUploadBytes = 0
      return stats
    } catch (error) {
      if (!this.contextLost) throw error
    }
  }

  private issue(
    { size, tables, batches, clearColor, overlay }: RenderFrame, plan: SubmissionPlan,
  ): SubmissionReceipt | undefined {
    const { uploadAll, renderContent, renderOverlay } = plan
    const { surface, overlaySurface, overlayUsesBackdrop } = plan.input
    const orderWrites = this.uploadTable(tables.order, 0, 1, uploadAll)
    const instanceWrites = this.uploadTable(tables.instances, 1, 4, uploadAll)
    const rectWrites = this.uploadTable(tables.rects, 2, 4, uploadAll)
    const anchorWrites = this.uploadTable(tables.anchors, 3, 4, uploadAll)
    const uniformWrites = this.uploadTable(tables.uniforms ?? emptyUniformTable, 4, 1, uploadAll)
    if (!this.submission.isCurrent(plan)) return
    const counts = { drawCalls: 0, compositionRenders: 0, compositionTextureBytes: 0 }
    if (!overlayUsesBackdrop && this.backdropCombined) {
      this.releaseSurface(this.backdropCombined)
      this.backdropCombined = undefined
    }
    let content: CompositeFrame | undefined, popup: CompositeFrame | undefined
    if (renderContent) {
      content = this.renderLayer(this.content, surface, batches, clearColor, counts, undefined, overlayUsesBackdrop)
      if (!content) return
    }
    if (this.overlay) {
      if (overlay && overlaySurface) {
        if (renderOverlay) {
          popup = this.renderLayer(this.overlay, overlaySurface, overlay.batches, overlay.clearColor, counts,
            overlayUsesBackdrop ? { surface: this.content.root!, size } : undefined)
          if (!popup) return
        }
      } else if (this.overlay.root) {
        this.releaseLayer(this.overlay)
        const canvas = this.overlay.output!.canvas
        canvas.width = canvas.height = 1
      }
    }
    if (this.contextLost) return
    const { textureUploads, textureUploadBytes } = this
    return {
      content, overlay: popup, retainsContent: true,
      stats: { orderWrites, instanceWrites, rectWrites, anchorWrites, uniformWrites, textureUploads, textureUploadBytes, ...counts },
    }
  }

  private renderLayer(
    layer: CanvasLayer, projection: SurfaceSignature, batches: RenderFrame["batches"],
    clearColor: RenderFrame["clearColor"], counts: { drawCalls: number; compositionRenders: number; compositionTextureBytes: number },
    backdropContent?: PixelViewport["backdropContent"], keepBackdrop = false,
  ): CompositeFrame | undefined {
    const { canvas, gl } = this
    const { pixelWidth: w, pixelHeight: h, originX = 0, originY = 0 } = projection
    if (canvas.width !== w) canvas.width = w
    if (canvas.height !== h) canvas.height = h
    const pixelWidth = gl.drawingBufferWidth
    const pixelHeight = gl.drawingBufferHeight
    if (!pixelWidth || !pixelHeight) return
    const { logicalWidth: width, logicalHeight: height } = projection
    const sx = pixelWidth / width
    const sy = pixelHeight / height
    const pixels: PixelViewport = { width: pixelWidth, height: pixelHeight, sx, sy, scale: Math.min(sx, sy), originX, originY, backdropContent }
    const plan = layer.compositor.beginFrame(batches, { width, height, pixelWidth, pixelHeight, originX, originY })
    if (plan.customPasses.length) throw new Error("Custom GPU passes require WebGPU.")
    layer.root = this.requireSurface(layer.root, { width: pixelWidth, height: pixelHeight })
    if (plan.backdropSize || (layer === this.content && !keepBackdrop)) {
      this.backdropOriginal = this.prepareBackdrop(this.backdropOriginal, plan.backdropSize)
      this.backdropHorizontal = this.prepareBackdrop(this.backdropHorizontal, plan.backdropFilterSize)
    }
    const area = { x: 0, y: 0, width: pixelWidth, height: pixelHeight }
    this.drawPass(layer.root, area, plan.segments, clearColor, pixels, counts, layer.compositions)

    // The Naga vertex transform puts logical top at framebuffer row zero, matching image uploads.
    gl.disable(gl.SCISSOR_TEST)
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, layer.root.framebuffer)
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null)
    gl.blitFramebuffer(0, 0, pixelWidth, pixelHeight, 0, pixelHeight, pixelWidth, 0, gl.COLOR_BUFFER_BIT, gl.NEAREST)
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null)
    if (layer.output) {
      const outputCanvas = layer.output.canvas
      if (outputCanvas.width !== pixelWidth) outputCanvas.width = pixelWidth
      if (outputCanvas.height !== pixelHeight) outputCanvas.height = pixelHeight
      const bitmap = (canvas as OffscreenCanvas).transferToImageBitmap()
      try { layer.output.transferFromImageBitmap(bitmap) } finally { bitmap.close() }
    }
    counts.compositionTextureBytes += plan.textureBytes
    for (const [id, surface] of layer.compositions) {
      if (plan.retained.has(id)) continue
      this.releaseSurface(surface)
      layer.compositions.delete(id)
    }
    return plan
  }

  dispose(): void {
    if (this.submission.disposed) return
    this.submission.invalidate("dispose")
    const gl = this.gl
    for (const texture of this.images.values()) gl.deleteTexture(texture.texture)
    for (const table of this.tables) gl.deleteTexture(table.texture)
    for (const program of this.programs.values()) gl.deleteProgram(program.handle)
    this.releaseLayer(this.content)
    if (this.overlay) this.releaseLayer(this.overlay)
    this.releaseSurface(this.backdropOriginal)
    this.releaseSurface(this.backdropHorizontal)
    this.releaseSurface(this.backdropCombined)
    gl.deleteFramebuffer(this.copyFramebuffer ?? null)
    gl.deleteBuffer(this.viewportBuffer ?? null)
    gl.deleteBuffer(this.indices ?? null)
    this.forgetResources()
  }

  private releaseLayer(layer: CanvasLayer): void {
    for (const surface of layer.compositions.values()) this.releaseSurface(surface)
    this.releaseSurface(layer.root)
    layer.compositions.clear()
    layer.root = undefined
    layer.compositor.invalidate()
  }

  private forgetResources(): void {
    this.images.clear()
    this.tables.length = 0
    this.programs.clear()
    for (const layer of [this.content, this.overlay]) {
      if (!layer) continue
      layer.compositions.clear()
      layer.root = undefined
      layer.compositor.invalidate()
    }
    this.backdropOriginal = this.backdropHorizontal = this.backdropCombined = undefined
    this.viewportBuffer = this.indices = undefined
    this.copyFramebuffer = undefined
    this.activeProgram = undefined
    this.textureUploads = this.textureUploadBytes = 0
  }

  private drawPass(
    target: Surface, area: Bounds, commands: readonly CompositeSegment[], clear: readonly [number, number, number, number],
    pixels: PixelViewport, counts: { drawCalls: number; compositionRenders: number },
    compositions: Map<number, Surface>,
  ): void {
    const gl = this.gl
    for (const command of commands) {
      if (command.kind !== "composite") continue
      const layer = this.requireSurface(compositions.get(command.scope.id), command.bounds)
      compositions.set(command.scope.id, layer)
      if (command.capture) {
        counts.compositionRenders++
        const isolated = pixels.backdropContent ? { ...pixels, backdropContent: undefined } : pixels
        this.drawPass(layer, command.bounds, command.segments, transparentBlack, isolated, counts, compositions)
      }
    }
    this.bindSurface(target, area)
    gl.disable(gl.SCISSOR_TEST)
    gl.clearColor(...clear)
    gl.clear(gl.COLOR_BUFFER_BIT)
    gl.enable(gl.SCISSOR_TEST)
    this.setQuadViewport(area, pixels)
    let lastTexture: number | undefined
    let textureBound = false
    let lastScissorX = -1
    let lastScissorY = -1
    let lastScissorW = -1
    let lastScissorH = -1
    const applyScissor = (x: number, y: number, w: number, h: number): void => {
      if (x === lastScissorX && y === lastScissorY && w === lastScissorW && h === lastScissorH) return
      gl.scissor(x, y, w, h)
      lastScissorX = x; lastScissorY = y; lastScissorW = w; lastScissorH = h
    }
    for (const command of commands) {
      if (command.kind === "composite") {
        const { x, y, width, height } = command.bounds
        const scope = command.scope
        applyScissor(0, 0, area.width, area.height)
        this.useProgram("composite")
        this.bindTexture(imageUnit, gl.TEXTURE_2D, compositions.get(scope.id)!.texture)
        this.writeViewport([
          area.width, area.height, pixels.scale, scope.opacity,
          x - area.x, y - area.y, width, height,
          scope.rotateX, scope.rotateY, scope.perspective * pixels.scale, scope.backfaceHidden ? 1 : 0,
          scope.pivotX, scope.pivotY, 0, 0,
        ])
        gl.drawElements(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0)
        this.bindTexture(imageUnit, gl.TEXTURE_2D, null)
        this.setQuadViewport(area, pixels)
        counts.drawCalls++
        continue
      }
      if (command.kind === "custom") continue
      const clip = command.kind === "draws" ? command.clip : command.batch.clip
      const world = batchScissor(clip, pixels.width, pixels.height, pixels.sx, pixels.sy, pixels.originX, pixels.originY)
      const scissor = world && passScissor(world, area)
      if (!scissor) continue
      if (command.kind === "backdrop") {
        if (!command.batch.count) continue
        this.drawBackdrop(target, area, command, scissor, pixels)
        lastScissorX = -1
        counts.drawCalls += (pixels.backdropContent ? 2 : 0) + (command.needsBlur ? 2 : 1)
        continue
      }
      applyScissor(scissor.x, scissor.y, scissor.width, scissor.height)
      for (const batch of command.batches) {
        if (!batch.count) continue
        const textureId = batch.texture ?? this.blank
        const program = this.useProgram(batch.shader ?? 0)
        if (!textureBound || textureId !== lastTexture) {
          const image = requireHandle(this.images.get(textureId) ?? null, `texture ${batch.texture}`)
          this.bindTexture(imageUnit, gl.TEXTURE_2D_ARRAY, image.texture)
          lastTexture = textureId
          textureBound = true
        }
        gl.uniform1ui(program.firstInstance, batch.start)
        gl.drawElementsInstanced(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0, batch.count)
        counts.drawCalls++
      }
    }
  }

  private drawBackdrop(
    target: Surface, area: Bounds, command: BackdropPass, scissor: Bounds, pixels: PixelViewport,
  ): void {
    const gl = this.gl
    const original = this.backdropOriginal!
    const horizontal = this.backdropHorizontal!
    const { width, height } = command.bounds
    const x = command.bounds.x - area.x
    const y = command.bounds.y - area.y
    const filter = command.filterSize
    gl.disable(gl.SCISSOR_TEST)
    gl.disable(gl.BLEND)
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, target.framebuffer)
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, original.framebuffer)
    gl.blitFramebuffer(x, y, x + width, y + height, 0, 0, width, height, gl.COLOR_BUFFER_BIT, gl.NEAREST)
    let source = original
    const content = pixels.backdropContent
    if (content) {
      const combined = this.backdropCombined = this.requireSurface(this.backdropCombined, original)
      this.bindSurface(combined, { width, height })
      gl.clearColor(0, 0, 0, 0)
      gl.clear(gl.COLOR_BUFFER_BIT)
      gl.enable(gl.BLEND)
      this.useProgram("composite")
      this.bindTexture(imageUnit, gl.TEXTURE_2D, content.surface.texture)
      this.writeViewport([width, height, pixels.scale, 1,
        -pixels.originX * pixels.sx - command.bounds.x, -pixels.originY * pixels.sy - command.bounds.y,
        content.size.width * pixels.sx, content.size.height * pixels.sy,
        0, 0, 0, 0, 0.5, 0.5, 0, 0])
      gl.drawElements(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0)
      this.bindTexture(imageUnit, gl.TEXTURE_2D, original.texture)
      this.writeViewport([width, height, pixels.scale, 1, 0, 0, original.width, original.height, 0, 0, 0, 0, 0.5, 0.5, 0, 0])
      gl.drawElements(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0)
      gl.disable(gl.BLEND)
      source = combined
    }
    if (command.needsBlur) {
      this.bindSurface(horizontal, filter)
      this.useProgram("backdropHorizontal")
      this.bindTexture(imageUnit, gl.TEXTURE_2D, source.texture)
      this.writeViewport([width, height, command.sigma, 0, 0, 0, 0, 0])
      gl.drawElements(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0)
    }
    this.bindSurface(target, area)
    const shaderId = command.batch.shader ?? 0
    const program = this.useProgram(shaderId !== 0 && this.programs.has(`backdrop:${shaderId}`) ? `backdrop:${shaderId}` : "backdrop")
    this.bindTexture(imageUnit, gl.TEXTURE_2D, original.texture)
    this.bindTexture(filterUnit, gl.TEXTURE_2D, horizontal.texture)
    this.writeViewport([area.width, area.height, pixels.scale, command.opacity, area.x, area.y, pixels.sx, pixels.sy,
      x, y, width, height, filter.width, filter.height, command.sigma, 0])
    gl.enable(gl.SCISSOR_TEST)
    gl.scissor(scissor.x, scissor.y, scissor.width, scissor.height)
    gl.uniform1ui(program.firstInstance, command.batch.start)
    gl.drawElementsInstanced(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0, 1)
    this.bindTexture(filterUnit, gl.TEXTURE_2D, null)
    this.bindTexture(imageUnit, gl.TEXTURE_2D, null)
    gl.enable(gl.BLEND)
    this.setQuadViewport(area, pixels)
  }

  private setQuadViewport(area: Bounds, pixels: PixelViewport): void {
    this.writeViewport([area.width, area.height, pixels.scale, 0,
      area.x + pixels.originX * pixels.sx, area.y + pixels.originY * pixels.sy, pixels.sx, pixels.sy])
  }

  private writeViewport(words: readonly number[]): void {
    const gl = this.gl
    this.viewport.set(words)
    gl.bufferSubData(gl.UNIFORM_BUFFER, 0, this.viewport, 0, words.length)
  }

  private bindSurface(surface: Surface, size: Size): void {
    this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, surface.framebuffer)
    this.gl.viewport(0, 0, size.width, size.height)
  }

  private useProgram(id: number | string): Program {
    let program = this.programs.get(id)
    if (!program && typeof id === "number" && id !== 0 && lookupPaintShader(id)) {
      // Runtime-defined WGSL paint shaders without precompiled GLSL degrade gracefully on WebGL2.
      program = this.programs.get(0)
    }
    if (!program) throw new Error(`No generated WebGL2 program for shader ${id}.`)
    if (this.activeProgram !== program) {
      this.gl.useProgram(program.handle)
      this.activeProgram = program
    }
    return program
  }

  private bindTexture(unit: number, target: number, texture: WebGLTexture | null): void {
    const gl = this.gl
    gl.activeTexture(gl.TEXTURE0 + unit)
    gl.bindTexture(target, texture)
  }

  private uploadTable(table: RecordTable, unit: number, wordsPerTexel: 1 | 4, full: boolean): number {
    const gl = this.gl
    const bytesPerTexel = wordsPerTexel * 4
    const capacity = Math.ceil(table.byteLength / bytesPerTexel)
    const previous = this.tables[unit]
    const grow = !previous || previous.width * previous.height < capacity
    const width = grow ? Math.min(this.maxTextureDimension2D, Math.max(Math.min(256, capacity),
      Math.ceil(capacity / this.maxTextureDimension2D))) : previous.width
    const height = grow ? Math.ceil(capacity / width) : previous.height
    if (height > this.maxTextureDimension2D) throw new RangeError("The WebGL2 paint table exceeds the texture size limit.")
    const target = gl.TEXTURE_2D
    const texture = grow ? requireHandle(gl.createTexture(), "paint table") : previous.texture
    this.bindTexture(unit, target, texture)
    try {
      const format = wordsPerTexel === 1 ? gl.RED_INTEGER : gl.RGBA_INTEGER
      if (grow) {
        gl.texStorage2D(target, 1, wordsPerTexel === 1 ? gl.R32UI : gl.RGBA32UI, width, height)
        gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
        gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
        this.checkError("allocate a paint table")
      }
      const uploadSlice = (data: ArrayBuffer, dst: number, src: number, length: number) => {
        const words = new Uint32Array(data, src, length / 4)
        let texel = dst / bytesPerTexel
        for (let left = length / bytesPerTexel, source = 0; left > 0;) {
          const x = texel % width
          const rows = x === 0 ? Math.floor(left / width) : 0
          const w = rows ? width : Math.min(width - x, left)
          const h = Math.max(1, rows)
          gl.texSubImage2D(target, 0, x, Math.floor(texel / width), w, h, format, gl.UNSIGNED_INT, words, source)
          texel += w * h
          left -= w * h
          source += w * h * wordsPerTexel
        }
      }
      const written = table.flushSlices
        ? table.flushSlices(uploadSlice, grow || full)
        : table.flush((data, offset, length) => uploadSlice(data, offset, offset, length), grow || full)
      if (grow) {
        gl.deleteTexture(previous?.texture ?? null)
        this.tables[unit] = { texture, width, height }
      }
      return written
    } catch (error) {
      if (grow) gl.deleteTexture(texture)
      throw error
    }
  }

  private imageTexture(id: number): ImageTexture | undefined {
    const image = this.images.get(id)
    if (!image && !this.contextLost) throw new Error(`WebGL2 texture ${id} does not exist.`)
    return image
  }

  private createImage(width: number, height: number, layers: number, levels: number): ImageTexture | undefined {
    const gl = this.gl
    const texture = gl.createTexture()
    try {
      const image = requireHandle(texture, "image texture")
      const target = gl.TEXTURE_2D_ARRAY
      this.bindTexture(uploadUnit, target, image)
      gl.texStorage3D(target, levels, gl.RGBA8, width, height, layers)
      this.setImageFilter(target, levels > 1)
      this.checkError("allocate an image texture")
      return { texture: image, width, height, layers }
    } catch (error) {
      gl.deleteTexture(texture)
      if (!this.contextLost) throw error
    }
  }

  private requireSurface(previous: Surface | undefined, { width, height }: Size): Surface {
    if (previous && previous.width === width && previous.height === height) return previous
    const gl = this.gl
    const framebuffer = requireHandle(gl.createFramebuffer(), "framebuffer")
    const texture = gl.createTexture()
    try {
      const color = requireHandle(texture, "framebuffer texture")
      this.bindTexture(uploadUnit, gl.TEXTURE_2D, color)
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, width, height)
      this.setImageFilter(gl.TEXTURE_2D, false)
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer)
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, color, 0)
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
        throw new Error("The WebGL2 framebuffer is incomplete.")
      }
      this.releaseSurface(previous)
      return { texture: color, framebuffer, width, height }
    } catch (error) {
      gl.deleteTexture(texture)
      gl.deleteFramebuffer(framebuffer)
      throw error
    }
  }

  private prepareBackdrop(previous: Surface | undefined, size: Size | undefined): Surface | undefined {
    if (!size) {
      this.releaseSurface(previous)
      return undefined
    }
    if (previous && previous.width >= size.width && previous.height >= size.height) return previous
    const round = (extent: number) => Math.min(this.maxTextureDimension2D, Math.ceil(extent / 64) * 64)
    return this.requireSurface(previous, {
      width: round(size.width),
      height: round(size.height),
    })
  }

  private setImageFilter(target: number, mipmap: boolean): void {
    const gl = this.gl
    gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, mipmap ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR)
    gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(target, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(target, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  }

  private releaseSurface(surface: Surface | undefined): void {
    if (surface) {
      this.gl.deleteFramebuffer(surface.framebuffer)
      this.gl.deleteTexture(surface.texture)
    }
  }

  private checkError(operation: string): void {
    const error = this.gl.getError()
    if (error !== this.gl.NO_ERROR) throw new Error(`WebGL2 could not ${operation} (0x${error.toString(16)}).`)
  }
}
