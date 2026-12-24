import type { GpuDevice } from "@sunglint/ui"
import {
  batchPublication, customPassTopologyCode, emptyUniformTable, FrameSubmission,
  lookupBackdropShader, lookupPaintShader, packCustomPassConfig, packPhysicalDamageRects,
  quadBackdropShader, quadPaintShader, quadRecordWords,
  type CustomPassBackend, type CustomPassDrawConfig, type CustomPassHandle, type CustomPassShader, type PaintTables,
  type RenderFrame, type ScenePresenter, type SubmissionPlan, type SubmissionReceipt, type UploadStats, type VectorMesh,
} from "@sunglint/ui/host"
import type { TessellateContours } from "@sunglint/ui/host/vector-mesh"
import type { NativeBackend, NativeTextureRegions } from "./addon"
import { NativeDrawStream, type NativeDrawPacket } from "./draw-stream"
import { createNativeGpuDevice } from "./gpu-device"
import { createNativeAtlas, type NativeAtlas } from "./texture-atlas"

const baseBuffersLen = 2 + Object.keys(quadRecordWords).length
const dirtyBuffersLen = baseBuffersLen + 5
const dirtyRectPaddingPx = 2
/** Coalesce adjacent dirty table ranges separated by at most this many bytes into one GPU copy. */
const maxCoalesceGapBytes = 512
const emptyWords = new Uint32Array(0)
const emptyBytes = new Uint8Array(0)

export interface NativePresenterOptions {
  /**
   * Split Content and Overlay rendering into independent GPU targets when the
   * native backend supports `renderLayered`. Defaults to `false`.
   */
  readonly layered?: boolean
  /** Optional native overlay surface handle to attach immediately (onscreen only). */
  readonly overlaySurface?: unknown
}

/** Packs the shared draw stream for the native addon. */
export class NativePresenter implements ScenePresenter, CustomPassBackend {
  private readonly capacities = new Uint32Array(Object.keys(quadRecordWords).length)
  private readonly viewScratch = new Float32Array(6)
  private readonly overlayViewScratch = new Float32Array(8)
  readonly maxDamageRects: number
  private readonly buffersScratch: Uint32Array
  private readonly bufferViews: Uint32Array[]
  private readonly tableSizes: Uint32Array
  private readonly overlayBuffersScratch = new Uint32Array([0, 0, 1])
  private readonly overlayExtent = this.overlayBuffersScratch.subarray(0, 2)
  private readonly customPassConfigScratch = new Uint32Array(12)
  private readonly registeredBatches = new WeakSet<object>()
  private readonly bufferByteViews = new WeakMap<ArrayBuffer, Uint8Array>()
  private readonly registeredPaintShaders = new Set<number>()
  private readonly registeredBackdropShaders = new Set<number>()
  private readonly registeredCustomShaders = new Set<number>()
  get damageStage(): "paint" | "output" { return this.backend.paintDamage ? "paint" : "output" }
  get partialRedraw(): boolean { return this.backend.partialRedraw === true }
  get layered(): boolean { return this.layeredEnabled && typeof this.backend.renderLayered === "function" }
  private layeredEnabled = false
  private rangesScratch = new Uint32Array(64)
  private staging = new Uint8Array(0)
  private readonly submission: FrameSubmission
  private textureUploads = 0
  private textureUploadBytes = 0
  private vectorRasters = 0
  private atlasVectorCopyBytes = 0
  private readonly contentStream = new NativeDrawStream()
  private readonly overlayStream = new NativeDrawStream()
  readonly textureRegions?: NativeTextureRegions
  readonly gpu?: GpuDevice
  /** The textures that glyphs, text lines and small images share, so quads that sample them can draw in one call. */
  readonly atlas?: NativeAtlas

  constructor(
    private readonly backend: NativeBackend,
    readonly tessellateContours: TessellateContours,
    options?: NativePresenterOptions,
  ) {
    this.submission = new FrameSubmission((frame, plan) => this.issue(frame, plan), this.contentStream, this.overlayStream)
    this.maxDamageRects = Math.max(1, Math.min(32, backend.maxDamageRects ?? 1) | 0)
    this.buffersScratch = new Uint32Array(dirtyBuffersLen + 4 * (this.maxDamageRects - 1))
    this.tableSizes = this.buffersScratch.subarray(2, baseBuffersLen)
    this.bufferViews = Array.from({ length: this.maxDamageRects + 1 }, (_, count) =>
      this.buffersScratch.subarray(0, count ? baseBuffersLen + 1 + count * 4 : baseBuffersLen))
    if (options?.overlaySurface !== undefined) {
      this.setOverlaySurface(options.overlaySurface)
    }
    if (options?.layered) {
      this.layeredEnabled = true
    }
    const appUrl = (globalThis as { __sunglintAppUrl?: string }).__sunglintAppUrl
    const envPack = typeof process !== "undefined" ? process.env?.SUNGLINT_SHADER_PACK : undefined
    const packPath = envPack || (typeof appUrl === "string" ? new URL("shaders/pack.bin", appUrl).href : undefined)
    if (packPath) {
      backend.loadShaderPack?.(packPath)
    }
    this.gpu = createNativeGpuDevice(backend, this, () => this.submission.disposed)
    const { createTexture, growTextureArray, writeTexture, writeTextureRegions, renderVectorRegion } = backend
    if (createTexture && writeTexture) {
      this.textureRegions = {
        createTexture: (width, height, layers = 1) => {
          this.assertActive()
          return createTexture.call(backend, width, height, layers)
        },
        growTextureArray: growTextureArray && ((id, layers) => {
          this.assertActive()
          growTextureArray.call(backend, id, layers)
        }),
        writeTexture: (id, x, y, width, height, pixels, layer = 0) => {
          this.assertActive()
          writeTexture.call(backend, id, x, y, width, height, pixels, layer)
          this.textureUploads++
          this.textureUploadBytes += pixels.byteLength
        },
        writeTextureRegions: writeTextureRegions && ((id, layer, rectangles, pixels) => {
          this.assertActive()
          writeTextureRegions.call(backend, id, layer, rectangles, pixels)
          this.textureUploads += rectangles.length / 4
          this.textureUploadBytes += pixels.byteLength
        }),
        renderVectorRegion: renderVectorRegion && ((id, x, y, width, height, vertices, indices, layer = 0) => {
          this.assertActive()
          renderVectorRegion.call(backend, id, x, y, width, height, vertices, indices, layer)
          this.textureUploads++
          this.vectorRasters++
          this.atlasVectorCopyBytes += (width + 2) * (height + 2) * 4
        }),
      }
      this.atlas = createNativeAtlas({
        maxTextureDimension2D: backend.maxTextureDimension2D,
        maxTextureArrayLayers: backend.maxTextureArrayLayers,
        textureRegions: this.textureRegions,
        releaseTexture: id => this.releaseTexture(id),
      })
    }
  }

  get deviceName(): string {
    return this.backend.deviceName
  }

  get maxTextureDimension2D(): number {
    return this.backend.maxTextureDimension2D
  }

  /** Upload tightly packed premultiplied RGBA8 pixels. */
  uploadTexture(width: number, height: number, pixels: Uint8Array): number {
    this.assertActive()
    const id = this.backend.uploadTexture(width, height, pixels)
    this.textureUploads++
    this.textureUploadBytes += pixels.byteLength
    return id
  }

  renderVectorTexture(width: number, height: number, mesh: VectorMesh): number {
    this.assertActive()
    const id = this.backend.renderVectorTexture(width, height, mesh.vertices, mesh.indices)
    this.textureUploads++
    this.vectorRasters++
    return id
  }

  releaseTexture(id: number): void {
    if (!this.submission.disposed) this.backend.releaseTexture(id)
  }

  createStorageBuffer(byteLength: number): number {
    this.assertActive()
    const fn = this.backend.createStorageBuffer
    if (!fn) throw new Error("This native backend does not support GPU storage buffers.")
    return fn.call(this.backend, byteLength)
  }

  writeStorageBuffer(id: number, offset: number, data: Uint8Array): void {
    this.assertActive()
    const fn = this.backend.writeStorageBuffer
    if (!fn) throw new Error("This native backend does not support GPU storage buffers.")
    fn.call(this.backend, id, offset, data)
  }

  /**
   * GPU milliseconds of each frame that finished since the last call, oldest first, or undefined when the
   * backend cannot time frames. Frames still running are reported by a later call; `readPixels` waits for them.
   */
  takeGpuFrameTimes(): Float64Array | undefined {
    return this.submission.disposed ? undefined : this.backend.takeGpuFrameTimes?.()
  }

  /** Display presentation timestamps in milliseconds since the last call (from Metal presentedTime). */
  takePresentedTimes(): Float64Array | undefined {
    return this.submission.disposed ? undefined : this.backend.takePresentedTimes?.()
  }

  releaseStorageBuffer(id: number): void {
    if (!this.submission.disposed) this.backend.releaseStorageBuffer?.(id)
  }

  registerCustomPassShader(shader: CustomPassShader): void {
    this.assertActive()
    if (this.registeredCustomShaders.has(shader.id)) return
    const fn = this.backend.registerCustomPassShader
    if (!fn) throw new Error("This native backend does not support custom GPU passes.")
    fn.call(this.backend, shader.id, shader.wgsl, customPassTopologyCode(shader.topology))
    this.registeredCustomShaders.add(shader.id)
  }

  private ensurePaintShaders(batches: RenderFrame["batches"]): void {
    const paintFn = this.backend.registerPaintShader
    const backdropFn = this.backend.registerBackdropShader
    if (!paintFn && !backdropFn) return
    const publication = batchPublication(batches)
    if (publication && this.registeredBatches.has(publication)) return
    for (let i = 0; i < batches.length; i++) {
      const batch = batches[i]!
      const id = batch.shader
      if (!id) continue
      if (batch.backdrop) {
        if (!backdropFn || this.registeredBackdropShaders.has(id)) continue
        const shader = lookupBackdropShader(id)
        if (shader) backdropFn.call(this.backend, shader.id, quadBackdropShader(shader))
        this.registeredBackdropShaders.add(id)
      } else {
        if (!paintFn || this.registeredPaintShaders.has(id)) continue
        const shader = lookupPaintShader(id)
        if (shader) paintFn.call(this.backend, shader.id, quadPaintShader(shader))
        this.registeredPaintShaders.add(id)
      }
    }
    if (publication) this.registeredBatches.add(publication)
  }

  createCustomPass(shader: CustomPassShader, config: CustomPassDrawConfig): CustomPassHandle {
    this.assertActive()
    this.registerCustomPassShader(shader)
    const fn = this.backend.createCustomPass
    if (!fn) throw new Error("This native backend does not support custom GPU passes.")
    const resourceId = fn.call(this.backend, packCustomPassConfig(config, this.customPassConfigScratch))
    return { passKind: shader.id, resourceId, hasCompute: shader.hasCompute }
  }

  updateCustomPass(handle: CustomPassHandle, config: CustomPassDrawConfig): void {
    this.assertActive()
    const fn = this.backend.updateCustomPass
    if (!fn) throw new Error("This native backend does not support custom GPU passes.")
    fn.call(this.backend, handle.resourceId, packCustomPassConfig(config, this.customPassConfigScratch))
  }

  releaseCustomPass(handle: CustomPassHandle): void {
    if (!this.submission.disposed) this.backend.releaseCustomPass?.(handle.resourceId)
  }

  setLayered(enabled: boolean): void {
    this.assertActive()
    if (this.layeredEnabled === enabled) return
    this.layeredEnabled = enabled
    this.submission.invalidate("layered-toggle")
  }

  /** Attach or detach (`null`) an onscreen native overlay surface on HAL backends. */
  setOverlaySurface(surface: unknown | null): void {
    this.assertActive()
    const fn = this.backend.setOverlaySurface
    if (!fn) throw new Error("This native backend does not support a separate overlay surface.")
    fn.call(this.backend, surface)
    this.submission.invalidate("overlay-surface")
  }

  render(frame: RenderFrame): UploadStats | undefined {
    this.assertActive()
    const stats = this.submission.render(frame, this.layered, this.backend.maxTextureDimension2D)
    if (stats) {
      this.capacities.set(this.tableSizes)
      this.textureUploads = this.textureUploadBytes = this.vectorRasters = this.atlasVectorCopyBytes = 0
    }
    return stats
  }

  private issue(
    { size, scale, tables, batches, clearColor, dirtyRect, dirtyRects, overlay }: RenderFrame,
    plan: SubmissionPlan,
  ): SubmissionReceipt | undefined {
    if (![size.width, size.height, scale].every(value => Number.isFinite(value) && value > 0)) {
      throw new RangeError("Native rendering requires positive finite viewport dimensions and scale.")
    }
    const { uploadAll, renderContent, sameCommittedSurface } = plan
    const { useLayered, overlayUsesBackdrop, surface } = plan.input
    this.ensurePaintShaders(batches)
    if (overlay) this.ensurePaintShaders(overlay.batches)

    const limit = this.backend.maxTextureDimension2D
    const { pixelWidth: width, pixelHeight: height } = surface

    const uniformTable = tables.uniforms ?? emptyUniformTable
    const buffers = this.buffersScratch
    buffers[0] = width
    buffers[1] = height
    buffers[2] = tables.order.byteLength
    buffers[3] = tables.instances.byteLength
    buffers[4] = tables.rects.byteLength
    buffers[5] = tables.anchors.byteLength
    buffers[6] = uniformTable.byteLength
    let rangeLen = 0
    let used = 0
    const flushTable = (table: PaintTables["order"], index: number): number => {
      if (table.byteLength !== buffers[index + 2]) throw new RangeError("Native quad table exceeds the bridge size limit.")
      let tableBytes: Uint8Array | undefined
      let tableBuffer: ArrayBuffer | undefined
      let lastRangeAt = -1
      let lastEndOffset = 0
      return table.flush((data, offset, length) => {
        if (data !== tableBuffer) {
          tableBuffer = data
          tableBytes = this.bufferByteViews.get(data)
          if (!tableBytes) {
            tableBytes = new Uint8Array(data)
            this.bufferByteViews.set(data, tableBytes)
          }
        }
        const merge = lastRangeAt >= 0 && offset >= lastEndOffset && offset - lastEndOffset <= maxCoalesceGapBytes
        const copyOffset = merge ? lastEndOffset : offset
        const copyLength = merge ? (offset + length) - lastEndOffset : length
        const end = used + copyLength
        if (end > this.staging.length) {
          const next = new Uint8Array(Math.max(end, this.staging.length * 2))
          next.set(this.staging.subarray(0, used))
          this.staging = next
        }
        this.staging.set(tableBytes!.subarray(copyOffset, copyOffset + copyLength), used)
        if (merge) {
          this.rangesScratch[lastRangeAt + 2] += copyLength
        } else {
          const nextRange = rangeLen + 3
          if (nextRange > this.rangesScratch.length) {
            const grown = new Uint32Array(Math.max(nextRange, this.rangesScratch.length * 2))
            grown.set(this.rangesScratch.subarray(0, rangeLen))
            this.rangesScratch = grown
          }
          this.rangesScratch[rangeLen] = index
          this.rangesScratch[rangeLen + 1] = offset
          this.rangesScratch[rangeLen + 2] = length
          lastRangeAt = rangeLen
          rangeLen = nextRange
        }
        lastEndOffset = offset + length
        used = end
      }, uploadAll || this.capacities[index] !== table.byteLength)
    }
    const orderWrites = flushTable(tables.order, 0)
    const instanceWrites = flushTable(tables.instances, 1)
    const rectWrites = flushTable(tables.rects, 2)
    const anchorWrites = flushTable(tables.anchors, 3)
    const uniformWrites = flushTable(uniformTable, 4)

    const content = renderContent ? this.contentStream.prepare(batches, {
      width: size.width, height: size.height, pixelWidth: width, pixelHeight: height,
    }) : undefined
    const draws = content?.draws ?? emptyWords
    let drawCalls = content?.drawCalls ?? 0
    let compositionRenders = content?.compositionRenders ?? 0
    let compositionTextureBytes = content?.compositionTextureBytes ?? 0

    let frameBuffers: Uint32Array
    if (this.partialRedraw && renderContent) {
      const canPartial = sameCommittedSurface && Boolean(content?.allowsPartialRedraw) &&
        (this.backend.paintDamage || !content?.hasBackdrop)
      // [count, x, y, w, h, ...]. One empty rectangle retains the original full-frame encoding.
      // Round and pad each input independently; total summed area stays under the 65% budget.
      const count = dirtyRect && canPartial
        ? packPhysicalDamageRects(
            buffers, baseBuffersLen + 1, dirtyRect, dirtyRects, this.maxDamageRects,
            width, height, size.width, size.height, dirtyRectPaddingPx,
          )
        : 0
      if (!count) buffers.fill(0, baseBuffersLen + 1, dirtyBuffersLen)
      buffers[baseBuffersLen] = count || 1
      frameBuffers = this.bufferViews[count || 1]
    } else {
      frameBuffers = this.bufferViews[0]
    }

    const view = this.viewScratch
    view[0] = size.width; view[1] = size.height
    view[2] = clearColor[0]; view[3] = clearColor[1]; view[4] = clearColor[2]; view[5] = clearColor[3]
    const ranges = rangeLen ? this.rangesScratch.subarray(0, rangeLen) : emptyWords
    const stagedBytes = used ? this.staging.subarray(0, used) : emptyBytes

    let overlayPacket: NativeDrawPacket | undefined
    let presented: boolean
    if (useLayered && overlay) {
      let overlayBuffers = this.overlayExtent
      let overlayDirty = plan.renderOverlay
      if (overlayDirty && !overlay.active && overlay.batches.length === 0 && (overlay.bounds.width <= 0 || overlay.bounds.height <= 0)) {
        overlayDirty = false
      }
      if (overlayDirty) {
        const { x: originX, y: originY, width: ovLogicalWidth, height: ovLogicalHeight } = overlay.bounds
        if (![originX, originY, ovLogicalWidth, ovLogicalHeight].every(Number.isFinite) || ovLogicalWidth <= 0 || ovLogicalHeight <= 0) {
          throw new RangeError("Native overlay rendering requires positive finite bounds.")
        }
        const ovWidth = Math.max(1, Math.min(limit, Math.round(ovLogicalWidth * scale)))
        const ovHeight = Math.max(1, Math.min(limit, Math.round(ovLogicalHeight * scale)))
        overlayPacket = this.overlayStream.prepare(overlay.batches, {
          width: ovLogicalWidth, height: ovLogicalHeight, pixelWidth: ovWidth, pixelHeight: ovHeight, originX, originY,
        }, overlayUsesBackdrop)
        drawCalls += overlayPacket.drawCalls
        compositionRenders += overlayPacket.compositionRenders
        compositionTextureBytes += overlayPacket.compositionTextureBytes
        const ovView = this.overlayViewScratch
        // A clean overlay with the same projection only needs changes sampled from content.
        if (this.backend.paintDamage && plan.reuseOverlay) overlayBuffers = this.overlayBuffersScratch
        ovView[0] = originX; ovView[1] = originY
        ovView[2] = ovLogicalWidth; ovView[3] = ovLogicalHeight
        ovView[4] = 0; ovView[5] = 0; ovView[6] = 0; ovView[7] = 0
        this.overlayBuffersScratch[0] = ovWidth
        this.overlayBuffersScratch[1] = ovHeight
      }
      if (!this.submission.isCurrent(plan)) return
      presented = this.backend.renderLayered!(
        renderContent,
        view,
        frameBuffers,
        ranges,
        stagedBytes,
        draws,
        overlayDirty,
        this.overlayViewScratch,
        overlayBuffers,
        overlayPacket?.draws ?? emptyWords,
      )
    } else {
      if (!this.submission.isCurrent(plan)) return
      presented = this.backend.render(view, frameBuffers, ranges, stagedBytes, draws)
    }

    if (!presented) return
    const { textureUploads, textureUploadBytes, vectorRasters, atlasVectorCopyBytes } = this
    return {
      content, overlay: overlayPacket, overlaySamplesBackdrop: overlayPacket?.samplesBackdrop === true,
      stats: {
        orderWrites, instanceWrites, rectWrites, anchorWrites, uniformWrites, textureUploads, textureUploadBytes,
        vectorRasters, atlasVectorCopyBytes, drawCalls, compositionRenders, compositionTextureBytes,
      },
    }
  }

  /** Wait for the last frame and return tightly packed premultiplied RGBA8 pixels, top row first. */
  readPixels(): Uint8Array {
    this.assertActive()
    return this.backend.readPixels()
  }

  /** Wait for the last layered frame and return tightly packed premultiplied RGBA8 overlay pixels. */
  readOverlayPixels(): Uint8Array {
    this.assertActive()
    const fn = this.backend.readOverlayPixels
    if (!fn) throw new Error("This native backend does not support reading overlay pixels.")
    return fn.call(this.backend)
  }

  dispose(): void {
    if (this.submission.disposed) return
    this.submission.invalidate("dispose")
    this.backend.dispose()
    this.staging = new Uint8Array(0)
  }

  private assertActive(): void {
    if (this.submission.disposed) throw new Error("The native presenter has been disposed.")
  }
}
