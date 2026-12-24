import type { Bounds, Size } from "../runtime/views"
import type { Records } from "./records"
import type { colorChannels } from "./color"
import type { Composition } from "./compositor"
import type { CustomPassDrawConfig, CustomPassShader } from "./custom-pass"
import type { GpuDevice } from "./gpu-device"

export type RecordTable = Pick<Records, "byteLength" | "flush"> & {
  /** Optional zero-copy slice uploader when source storage starts at a non-zero offset inside `data` (e.g. WASM linear memory). */
  flushSlices?(
    write: (data: ArrayBuffer, dstByteOffset: number, srcByteOffset: number, byteLength: number) => void,
    full?: boolean,
  ): number
}

export interface PaintTables {
  readonly order: RecordTable
  readonly instances: RecordTable
  readonly rects: RecordTable
  readonly anchors: RecordTable
  readonly uniforms?: RecordTable
}

const zeroUniform = new Uint32Array(1)
export const emptyUniformTable: RecordTable = {
  byteLength: zeroUniform.byteLength,
  flush(write, full) {
    if (full) write(zeroUniform.buffer, 0, zeroUniform.byteLength)
    return 0
  },
}

export interface Clip {
  bounds: Bounds
}

export interface Backdrop {
  sigma: number
  /** Maximum logical-pixel sampling displacement per axis (for compositor padding and damage propagation). */
  maxDisplacement?: number
  /** Whether the horizontal Gaussian blur pass should run before this backdrop shader (default true when sigma > 0). */
  needsBlur?: boolean
  /** Sample the parent surface before composing an overlay's tint and panel. */
  sampleParent?: boolean
  /** Cross empty translucent scopes, multiplying their opacities up to the first painted or 3D surface. */
  sampleThroughOpacity?: boolean
  /** World-space output bounds of the backdrop quad, before clipping or padding the sample. */
  measure(): Bounds
}

/** Opaque descriptor passed to `DrawCanvas.drawCustom`. */
export interface CustomPassHandle {
  readonly passKind: number
  readonly resourceId: number
  readonly hasCompute?: boolean
}

/** Opaque GPU pass embedded in the UI draw stream with automatic scissor and composition capture. */
export interface CustomPass extends CustomPassHandle {
  /** Returns the pass destination rectangle in root-surface logical coordinates (CSS px). */
  measure(): Bounds
}

/** Generic GPU storage-buffer lifecycle exposed by presenters that support custom GPU passes. */
export interface StorageBufferBackend {
  createStorageBuffer(byteLength: number): number
  writeStorageBuffer(id: number, offset: number, data: Uint8Array): void
  releaseStorageBuffer(id: number): void
}

/** Portable runtime-compiled custom GPU pass backend (WebGPU, Metal, D3D12). */
export interface CustomPassBackend extends StorageBufferBackend {
  registerCustomPassShader(shader: CustomPassShader): void
  createCustomPass(shader: CustomPassShader, config: CustomPassDrawConfig): CustomPassHandle
  updateCustomPass(handle: CustomPassHandle, config: CustomPassDrawConfig): void
  releaseCustomPass(handle: CustomPassHandle): void
}

/** Runtime check for presenters that implement portable GPU storage buffers and custom passes. */
export function isCustomPassBackend(presenter: ScenePresenter): presenter is ScenePresenter & CustomPassBackend {
  const candidate = presenter as Partial<CustomPassBackend>
  return typeof candidate.createStorageBuffer === "function" &&
    typeof candidate.writeStorageBuffer === "function" &&
    typeof candidate.releaseStorageBuffer === "function" &&
    typeof candidate.registerCustomPassShader === "function" &&
    typeof candidate.createCustomPass === "function" &&
    typeof candidate.updateCustomPass === "function" &&
    typeof candidate.releaseCustomPass === "function"
}

export interface Batch {
  start: number
  count: number
  texture?: number
  shader?: number
  clip?: Clip
  composition?: Composition
  backdrop?: Backdrop
  custom?: CustomPass
}

/** Content and overlay draw batches sharing one GPU order/instance table without merging across the layer boundary. */
export interface LayeredBatches {
  readonly content: readonly Batch[]
  readonly overlay: readonly Batch[]
}

export function batchScissor(
  clip: Clip | undefined, pixelWidth: number, pixelHeight: number, sx: number, sy: number,
  originX = 0, originY = 0,
): Bounds | undefined {
  if (!clip) return { x: 0, y: 0, width: pixelWidth, height: pixelHeight }
  const bounds = clip.bounds
  if (bounds.width <= 0 || bounds.height <= 0) return
  const x = Math.max(0, Math.floor((bounds.x - originX) * sx))
  const y = Math.max(0, Math.floor((bounds.y - originY) * sy))
  const right = Math.min(pixelWidth, Math.ceil((bounds.x + bounds.width - originX) * sx))
  const bottom = Math.min(pixelHeight, Math.ceil((bounds.y + bounds.height - originY) * sy))
  if (right > x && bottom > y) return { x, y, width: right - x, height: bottom - y }
}

export interface UploadStats {
  orderWrites: number
  instanceWrites: number
  rectWrites: number
  anchorWrites: number
  /** Number of 32-bit uniform words uploaded. */
  uniformWrites?: number
  /** Texture upload and rasterization requests since the last presented frame. */
  textureUploads: number
  /** Texture pixel payload submitted since the last presented frame, in bytes. */
  textureUploadBytes?: number
  /** Native vector textures or atlas regions rasterized on the GPU. */
  vectorRasters?: number
  /** Bytes copied into native atlas regions on the GPU, including their gutters. */
  atlasVectorCopyBytes?: number
  /** UI draws, including subtree captures and their composites. Vector rasterization is counted separately. */
  drawCalls: number
  /** Subtree captures refreshed this frame. Cached opacity-only frames need none. */
  compositionRenders?: number
  /** RGBA/BGRA8 payload bytes of the composition textures used by this frame. */
  compositionTextureBytes?: number
}

/** Geometry and input-routing summary of the overlay layer in content logical coordinates. */
export interface OverlaySurfaceState {
  /** Whether any overlay is mounted and placed (including exiting transitions). */
  readonly active: boolean
  /** Logical world-space bounds of the overlay surface (origin relative to content top-left). */
  readonly bounds: Readonly<Bounds>
  /** Union world-space paint + shadow bounds of active overlays, or undefined when none are active. */
  readonly paintedBounds?: Readonly<Bounds>
  /** Interactive overlay panel rectangles in content logical coordinates, for host hit-passthrough. */
  readonly hitRegions: readonly Bounds[]
  /** True when a modal overlay is active and must capture all outside input. */
  readonly modal: boolean
  /** True when the topmost non-modal interactive overlay dismisses on outside pointer-down. */
  readonly dismissOnOutside: boolean
}

/** Independent overlay render pass emitted when `ScenePresenter.layered` is true. */
export interface OverlayLayerFrame extends OverlaySurfaceState {
  /** Overlay-only draw batches sharing `RenderFrame.tables`. */
  readonly batches: readonly Batch[]
  /** Always premultiplied transparent `[0, 0, 0, 0]`. */
  readonly clearColor: ReturnType<typeof colorChannels>
  /** True when the overlay target must be repainted this frame. */
  readonly dirty: boolean
}

export interface FrameDamage {
  /** Logical envelope. An absent envelope always requests a full redraw. */
  readonly dirtyRect?: Readonly<Bounds>
  /** Disjoint refinement of dirtyRect, present only for a multi-region frame. */
  readonly dirtyRects?: readonly Readonly<Bounds>[]
}

export interface RenderFrame extends FrameDamage {
  readonly size: Readonly<Size>
  readonly scale: number
  readonly tables: PaintTables
  /** All batches in single-surface mode; content-only batches when `overlay` is present. */
  readonly batches: readonly Batch[]
  readonly clearColor: ReturnType<typeof colorChannels>
  /** True when the content target must be repainted this frame (defaults to true when omitted). */
  readonly contentDirty?: boolean
  /** Separate overlay render pass emitted when `ScenePresenter.layered` is true. */
  readonly overlay?: OverlayLayerFrame
}

export interface ScenePresenter {
  readonly gpu?: GpuDevice
  /** True when `render` can redraw only `RenderFrame.dirtyRect`. The scene tracks damage only for such presenters. */
  readonly partialRedraw?: boolean
  /** Maximum number of logical rectangles per submission. Defaults to one. */
  readonly maxDamageRects?: number
  /** Defaults to final output damage. A paint-stage presenter propagates changed inputs through its own passes. */
  readonly damageStage?: "paint" | "output"
  /** True when `render` consumes separate content (`batches`) and overlay (`overlay`) targets. */
  readonly layered?: boolean
  /** Consume frame data synchronously. Return undefined if the surface cannot accept a frame. */
  render(frame: RenderFrame): UploadStats | undefined
  dispose(): void
}
