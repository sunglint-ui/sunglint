/**
 * Phase S10-1: Thin JS `DirectDrawCanvas` packer for Rust `sunglint-scene-core` ExternalDraw (`CMD_SET_NODE_EXTERNAL_DRAW`).
 *
 * Implements `DrawCanvas` directly into reusable `Uint32Array` quad words + flat run tuples
 * `(count, texId, shaderOrCustom)` + tight local ink bounds `[minX, minY, maxX, maxY]`,
 * bypassing `PaintTree`, `ViewRecorder`, `SpatialManager`, and `DrawList`.
 *
 * Resource conservation invariants (Formal Model #43):
 * - Every `CachedTexture` acquired during `draw()` is tracked in staged runs and released on `abort()`,
 *   or transferred atomically on `commit()` (retain-before-release).
 * - Every `PaintImage` referenced during `draw()` has its refcount incremented on `commit()` before
 *   decrementing the previous frame's images, and untouched on `abort()`.
 * - Every `ShaderPaint` uniform binding is retained before releasing the previous frame's bindings,
 *   and rolled back on `abort()`.
 * - Every `CustomPass` descriptor is registered in the cutover's ID map on `commit()` and cleaned up
 *   when replaced, unmounted, or switched away from DirectDraw.
 */
import { readScoped } from "../runtime/context"
import type { ImageFit, ImageOptions, ImageSource, ImageStatus } from "../runtime/image-view"
import type { ResourcePolicy } from "../runtime/resource-policy"
import { Observation, type ReadonlySignal } from "../runtime/reactive"
import { runStagedRefs, type RefLifecycle } from "../runtime/staged-refs"
import { readPaintColor, type ThemeSource } from "../runtime/theme-fields"
import type { VideoFit, VideoPlayer } from "../runtime/video"
import {
  dimension,
  type Bounds,
  type ColorSource,
  type DrawCanvas,
  type GradientDirection,
  type Key,
  type LinearGradient,
  type TextPaint,
} from "../runtime/views"
import { graphemeEnds } from "../text/editor-layout"
import { defaultFont, type EditorTextServices, type MeasureText } from "../text/layout"
import { sampleAnimation, type AnimationOptions, type AnimationTrack } from "./animation"
import type { LineCap, PolylinePoints } from "./canvas-context"
import { packColorU32, readColorChannels, resolvedPaint, type RawColor } from "./color"
import type { PaintUniformBinding, PaintUniforms } from "./paint-uniforms"
import type { CustomPass, CustomPassHandle } from "./presenter"
import {
  borderedFillKind,
  linearGradientKind,
  quadKindBits,
  quadLayerMask,
  quadRecordWords,
  quadUniformStride,
  textMaskKind,
} from "./quads"
import {
  PackedGlyphBuffer,
  type LineTextures,
  type CachedTexture,
  type ImageTextures,
  type PaintImage,
} from "./resources"
import type { Paint, ShaderPaint } from "./shader-paint"
import type { PaintColor, Theme } from "./theme"
import { recordVector, type VectorCanvas } from "./vector/canvas"

const wordsPerInstance = quadRecordWords.instances
const paintImageRefLifecycle: RefLifecycle<PaintImage> = {
  retain: img => { img.references++ },
  release: img => { img.references-- },
}
const fullUV: readonly [number, number, number, number] = [0, 0, 1, 1]
const gradientDirections: Record<GradientDirection, number> = {
  top: 0,
  topRight: 1,
  right: 2,
  bottomRight: 3,
  bottom: 4,
  bottomLeft: 5,
  left: 6,
  topLeft: 7,
}

function isValidBox(x: number, y: number, width: number, height: number): boolean {
  return (
    width > 0 &&
    height > 0 &&
    Number.isFinite(x) &&
    Number.isFinite(y) &&
    Number.isFinite(width) &&
    Number.isFinite(height)
  )
}

class DirectLineFit {
  private readonly lines = new Map<string, { readonly text: string; readonly width: number } | null>()
  constructor(private readonly measure: MeasureText) {}
  clear(): void {
    this.lines.clear()
  }
  fit(text: string, font: string, limit: number): { readonly text: string; readonly width: number } | null {
    if (Number.isNaN(limit) || limit <= 0) return null
    const key = `${font}\0${limit}\0${text}`
    const cached = this.lines.get(key)
    if (cached !== undefined) return cached
    const line = this.measureLine(text, font, limit)
    this.lines.set(key, line)
    if (this.lines.size > 128) this.lines.delete(this.lines.keys().next().value!)
    return line
  }
  private measureLine(text: string, font: string, limit: number): { readonly text: string; readonly width: number } | null {
    const width = this.measure(font, text)
    if (width <= limit) return { text, width }
    const markerWidth = this.measure(font, "…")
    if (markerWidth > limit) return null
    const ends = graphemeEnds(text)
    let line = { text: "…", width: markerWidth }, low = 1, high = ends.length - 2
    while (low <= high) {
      const middle = (low + high) >>> 1
      const candidate = text.slice(0, ends[middle]).trimEnd() + "…"
      const candidateWidth = this.measure(font, candidate)
      if (candidateWidth <= limit) {
        line = { text: candidate, width: candidateWidth }
        low = middle + 1
      } else high = middle - 1
    }
    return line
  }
}

export interface DirectCustomPassEntry {
  readonly passKind: number
  readonly resourceId: number
  readonly hasCompute?: boolean
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface DirectTextureRefRun {
  readonly texture: CachedTexture
  readonly count: number
}

/**
 * Per-node retained external-draw state owned by `SharedCutoverState`.
 * Each custom-draw node owns its own `Observation` so reactive signal writes in one
 * `<CanvasLayer>` (e.g. moving crosshair) invalidate ONLY that layer without re-recording
 * sibling static layers (Invariant S10-1.2).
 */
export interface DirectExternalDrawState {
  readonly observation: Observation
  dirty: boolean
  lastWidth: number
  lastHeight: number
  lastScale: number
  lastTextRevision: number
  lastThemeSource?: ThemeSource
  lastBorderOpacity: number
  lastDrawFn?: unknown
  lastWrapped?: unknown
  lastInsetLeft?: number
  lastRuns?: unknown
  lastTextColor?: unknown
  lastAlign?: unknown
  usesText: boolean
  hasContent: boolean
  activeAnimations: number
  animations?: Map<Key, AnimationTrack>
  textureRuns?: DirectTextureRefRun[]
  images?: PaintImage[]
  uniformBindings?: PaintUniformBinding[]
  textFrames?: number[]
  customPassIds?: number[]
}

function releaseTextureRuns(runs: readonly DirectTextureRefRun[] | undefined): boolean {
  if (!runs) return false
  let released = false
  for (let i = 0; i < runs.length; i++) {
    const run = runs[i]
    run.texture.references -= run.count
    if (run.texture.references <= 0) released = true
  }
  return released
}

export function createDirectExternalDrawState(onInvalidate: () => void): DirectExternalDrawState {
  const state: DirectExternalDrawState = {
    observation: new Observation(() => { state.dirty = true; onInvalidate() }),
    dirty: true, lastWidth: -1, lastHeight: -1, lastScale: -1, lastTextRevision: -1, lastBorderOpacity: -1,
    usesText: false, hasContent: false, activeAnimations: 0,
  }
  return state
}

export interface DirectExternalReleaseResult {
  readonly texturesReleased: boolean
  readonly imagesReleased: boolean
}

export function releaseDirectExternalDrawState(
  state: DirectExternalDrawState, uniforms: PaintUniforms | undefined, customPassMap: Map<number, DirectCustomPassEntry>,
): DirectExternalReleaseResult {
  state.observation.clear()
  const texturesReleased = releaseTextureRuns(state.textureRuns)
  state.textureRuns = undefined
  const imagesReleased = Boolean(state.images)
  if (state.images) {
    for (let i = 0; i < state.images.length; i++) state.images[i].references--
    state.images = undefined
  }
  releaseTextFrames(uniforms, state.textFrames)
  state.textFrames = undefined
  if (state.uniformBindings) {
    if (uniforms) for (let i = 0; i < state.uniformBindings.length; i++) uniforms.release(state.uniformBindings[i])
    state.uniformBindings = undefined
  }
  if (state.customPassIds) {
    for (let i = 0; i < state.customPassIds.length; i++) customPassMap.delete(state.customPassIds[i])
    state.customPassIds = undefined
  }
  state.animations = undefined; state.activeAnimations = 0
  state.usesText = false; state.hasContent = false; state.dirty = true
  return { texturesReleased, imagesReleased }
}

export interface DirectDrawCommitResult {
  readonly quadCount: number
  readonly runCount: number
  readonly minX: number
  readonly minY: number
  readonly maxX: number
  readonly maxY: number
  readonly runs: Uint32Array
  readonly quadWords: Uint32Array
  readonly activeAnimations: number
  readonly texturesReleased: boolean
  readonly imagesMoved: boolean
  readonly hasUniforms: boolean
}

/**
 * Reusable `DrawCanvas` packer owned once per `SharedCutoverState`.
 * Encodes all `DrawCanvas` calls straight into flat `Uint32Array` quad + run buffers ready
 * for `CommandRingWriter.setNodeExternalDraw(...)`.
 */
export class DirectDrawCanvas implements DrawCanvas {
  textRevision = 0

  private words = new Uint32Array(64 * wordsPerInstance)
  private floats = new Float32Array(this.words.buffer)
  private quadCapacity = 64
  private quadCount = 0

  private runs = new Uint32Array(16 * 3)
  private runCapacity = 16
  private runCount = 0

  private minX = Infinity
  private minY = Infinity
  private maxX = -Infinity
  private maxY = -Infinity

  private scale = 1
  private now = 0
  private themeSourceRef!: ThemeSource
  private activeState?: DirectExternalDrawState
  private allocCustomPassIdFn!: () => number

  private usesText = false
  /** The policy of the node being drawn. */
  policy?: ResourcePolicy
  private stagedAnimations?: Map<Key, AnimationTrack>
  private stagedImages?: PaintImage[]
  private stagedTextureRuns: DirectTextureRefRun[] = []
  private stagedPaints: { quadIdx: number; paint: ShaderPaint; count?: number; frame?: Float32Array }[] = []
  private stagedCustomPasses: { id: number; entry: DirectCustomPassEntry }[] = []
  private readonly linePackedGlyphs = new PackedGlyphBuffer()
  private readonly lineFit: DirectLineFit

  constructor(
    readonly text: EditorTextServices,
    private readonly rasterizer: LineTextures,
    private readonly imageRasterizer: ImageTextures | undefined,
  ) {
    this.lineFit = new DirectLineFit(text.measureText)
  }

  get theme(): Theme {
    return readScoped(this.themeSourceRef)
  }

  clearLineFitCache(): void {
    this.lineFit.clear()
  }

  begin(
    state: DirectExternalDrawState, themeSrc: ThemeSource, scale: number, now: number, textRevision: number, allocCustomPassId: () => number,
  ): void {
    this.activeState = state; this.themeSourceRef = themeSrc; this.scale = scale; this.now = now
    this.textRevision = textRevision; this.allocCustomPassIdFn = allocCustomPassId
    this.quadCount = this.runCount = 0
    this.minX = this.minY = Infinity; this.maxX = this.maxY = -Infinity
    this.usesText = false
    this.stagedAnimations = this.stagedImages = undefined
    this.stagedTextureRuns.length = this.stagedPaints.length = this.stagedCustomPasses.length = 0
  }

  private ensureQuads(needed: number): void {
    if (needed <= this.quadCapacity) return
    const nextCap = Math.max(needed, this.quadCapacity * 2), next = new Uint32Array(nextCap * wordsPerInstance)
    if (this.quadCount > 0) next.set(this.words.subarray(0, this.quadCount * wordsPerInstance))
    this.words = next; this.floats = new Float32Array(next.buffer); this.quadCapacity = nextCap
  }

  private ensureRuns(needed: number): void {
    if (needed <= this.runCapacity) return
    const nextCap = Math.max(needed, this.runCapacity * 2), next = new Uint32Array(nextCap * 3)
    if (this.runCount > 0) next.set(this.runs.subarray(0, this.runCount * 3))
    this.runs = next; this.runCapacity = nextCap
  }

  private extendBounds(x: number, y: number, width: number, height: number, rotation = 0): void {
    if (width <= 0 || height <= 0) return
    if (rotation) {
      const cx = x + width * 0.5, cy = y + height * 0.5, halfDiag = 0.5 * Math.hypot(width, height)
      if (cx - halfDiag < this.minX) this.minX = cx - halfDiag
      if (cy - halfDiag < this.minY) this.minY = cy - halfDiag
      if (cx + halfDiag > this.maxX) this.maxX = cx + halfDiag
      if (cy + halfDiag > this.maxY) this.maxY = cy + halfDiag
    } else {
      if (x < this.minX) this.minX = x
      if (y < this.minY) this.minY = y
      if (x + width > this.maxX) this.maxX = x + width
      if (y + height > this.maxY) this.maxY = y + height
    }
  }

  private pushRun(count: number, texId: number, shaderId: number): void {
    if (count <= 0) return
    const sh = shaderId >>> 0, tx = texId >>> 0
    if (this.runCount > 0) {
      const prevOff = (this.runCount - 1) * 3
      // Normal quad runs always have count > 0; 0-count runs are CustomPass sentinels.
      if (this.runs[prevOff] > 0 && this.runs[prevOff + 2] === sh) {
        const prevTex = this.runs[prevOff + 1]
        if (prevTex === tx || (sh === 0 && (prevTex === 0 || tx === 0))) {
          this.runs[prevOff] += count
          if (prevTex === 0) this.runs[prevOff + 1] = tx
          return
        }
      }
    }
    const idx = this.runCount
    if (idx + 1 > this.runCapacity) this.ensureRuns(idx + 1)
    const off = idx * 3
    this.runs[off] = count >>> 0; this.runs[off + 1] = tx; this.runs[off + 2] = sh
    this.runCount = idx + 1
  }

  private pushCustomRun(customPassId: number): void {
    const idx = this.runCount
    if (idx + 1 > this.runCapacity) this.ensureRuns(idx + 1)
    const off = idx * 3
    this.runs[off] = 0; this.runs[off + 1] = 0; this.runs[off + 2] = (customPassId & 0x7fffffff) >>> 0
    this.runCount = idx + 1
  }

  private pushTextureRef(texture: CachedTexture, count = 1): void {
    const len = this.stagedTextureRuns.length
    if (len > 0) {
      const prev = this.stagedTextureRuns[len - 1]
      if (prev.texture === texture) {
        this.stagedTextureRuns[len - 1] = { texture, count: prev.count + count }
        return
      }
    }
    this.stagedTextureRuns.push({ texture, count })
  }

  readonly resolveColor = (color: PaintColor): RawColor => readPaintColor(this.themeSourceRef, color)

  private resolveColorSource(source: ColorSource): RawColor {
    return readPaintColor(this.themeSourceRef, typeof source === "string" ? source : source.get())
  }

  private allocQuadBase(x: number, y: number, width: number, height: number, radius: number, auxFloat: number, kind: number): number {
    const idx = this.quadCount
    if (idx + 1 > this.quadCapacity) this.ensureQuads(idx + 1)
    this.quadCount = idx + 1
    const base = idx * wordsPerInstance, f = this.floats, w = this.words
    f[base] = x; f[base + 1] = y; f[base + 2] = width; f[base + 3] = height
    f[base + 8] = radius
    if (auxFloat) f[base + 9] = auxFloat
    else w[base + 9] = 0
    w[base + 10] = 0
    w[base + 11] = kind
    return base
  }

  readonly fillRect: DrawCanvas["fillRect"] = (x, y, width, height, fill, radius, rotation = 0) => {
    if (!isValidBox(x, y, width, height) || !Number.isFinite(rotation)) return
    const r = Math.min(width / 2, height / 2, dimension(radius))
    if (typeof fill === "object" && !("shader" in fill)) {
      const grad = fill as LinearGradient<ColorSource>
      const stop = (at: number) => Math.round(Math.max(0, Math.min(1, at)) * 1023)
      const first = stop(grad.fromAt ?? 0), last = Math.max(first, stop(grad.toAt ?? 1))
      const middle = grad.via === undefined ? 0 : Math.max(first, stop(grad.viaAt ?? (first + last) / 2046))
      const stops = first | (middle << 10) | (Math.max(last, middle) << 20) | (Number(grad.via !== undefined) << 30)
      const from = this.resolveColorSource(grad.from), to = this.resolveColorSource(grad.to)
      const via = grad.via === undefined ? undefined : this.resolveColorSource(grad.via)
      this.extendBounds(x, y, width, height)
      this.pushRun(1, 0, 0)
      const base = this.allocQuadBase(x, y, width, height, r, gradientDirections[grad.direction], linearGradientKind)
      const w = this.words
      w[base + 4] = packColorU32(from); w[base + 5] = packColorU32(to)
      w[base + 6] = via === undefined ? 0 : packColorU32(via); w[base + 7] = stops >>> 0
      return
    }
    this.extendBounds(x, y, width, height, rotation)
    if (typeof fill === "string") {
      const ch = readColorChannels(readPaintColor(this.themeSourceRef, fill))
      this.pushRun(1, 0, 0)
      const base = this.allocQuadBase(x, y, width, height, r, rotation, 0), f = this.floats
      f[base + 4] = ch[0]; f[base + 5] = ch[1]; f[base + 6] = ch[2]; f[base + 7] = ch[3]
      return
    }
    const shader = fill as ShaderPaint
    this.pushRun(1, 0, shader.shader.id)
    const quadIdx = this.quadCount
    const base = this.allocQuadBase(x, y, width, height, r, rotation, 3), f = this.floats
    this.stagedPaints.push({ quadIdx, paint: shader })
    f[base + 4] = 0; f[base + 5] = 0; f[base + 6] = 1; f[base + 7] = 1
  }

  fillPolyline(
    points: PolylinePoints, count: number, isTyped: boolean, color: RawColor, lineWidth: number,
    cap: LineCap, closed: boolean, matrix: readonly number[], simScale: number,
  ): void {
    const segments = closed ? count : count - 1
    const scaledWidth = lineWidth * simScale
    if (segments <= 0 || !(scaledWidth > 0) || !Number.isFinite(scaledWidth)) return
    const half = scaledWidth * 0.5, extend = cap === "butt" ? 0 : scaledWidth, rawRadius = cap === "round" ? half : 0
    const ch = readColorChannels(readPaintColor(this.themeSourceRef, color))
    const c0 = ch[0], c1 = ch[1], c2 = ch[2], c3 = ch[3]
    const [a, b, c, d, e, f] = matrix
    const identityMatrix = a === 1 && b === 0 && c === 0 && d === 1 && e === 0 && f === 0
    const readX = (i: number) => isTyped ? (points as Float32Array | Float64Array)[i * 2] : (points as readonly (readonly [number, number])[])[i][0]
    const readY = (i: number) => isTyped ? (points as Float32Array | Float64Array)[i * 2 + 1] : (points as readonly (readonly [number, number])[])[i][1]
    const rx0 = readX(0), ry0 = readY(0)
    let prevX = identityMatrix ? rx0 : a * rx0 + c * ry0 + e
    let prevY = identityMatrix ? ry0 : b * rx0 + d * ry0 + f
    const firstX = prevX, firstY = prevY, startIdx = this.quadCount
    if (startIdx + segments > this.quadCapacity) this.ensureQuads(startIdx + segments)
    const fl = this.floats, wr = this.words
    let written = 0, base = startIdx * wordsPerInstance
    for (let i = 1; i <= segments; i++) {
      let nextX: number, nextY: number
      if (i === count) { nextX = firstX; nextY = firstY }
      else {
        const rx = readX(i), ry = readY(i)
        nextX = identityMatrix ? rx : a * rx + c * ry + e
        nextY = identityMatrix ? ry : b * rx + d * ry + f
      }
      if (Number.isFinite(prevX) && Number.isFinite(prevY) && Number.isFinite(nextX) && Number.isFinite(nextY)) {
        const dx = nextX - prevX, dy = nextY - prevY, len = Math.hypot(dx, dy)
        let qx: number, qy: number, qw: number, qh: number, qrot = 0
        if (len === 0) {
          if (cap === "butt") { prevX = nextX; prevY = nextY; continue }
          qx = prevX - half; qy = prevY - half; qw = scaledWidth; qh = scaledWidth
        } else if (dy === 0) {
          qx = (prevX < nextX ? prevX : nextX) - extend * 0.5; qy = prevY - half; qw = len + extend; qh = scaledWidth
        } else if (dx === 0) {
          qx = prevX - half; qy = (prevY < nextY ? prevY : nextY) - extend * 0.5; qw = scaledWidth; qh = len + extend
        } else {
          const totalLen = len + extend
          qx = (prevX + nextX - totalLen) * 0.5; qy = (prevY + nextY) * 0.5 - half; qw = totalLen; qh = scaledWidth; qrot = Math.atan2(dy, dx)
        }
        if (isValidBox(qx, qy, qw, qh) && Number.isFinite(qrot)) {
          fl[base] = qx; fl[base + 1] = qy; fl[base + 2] = qw; fl[base + 3] = qh
          fl[base + 4] = c0; fl[base + 5] = c1; fl[base + 6] = c2; fl[base + 7] = c3
          fl[base + 8] = rawRadius > 0 ? Math.min(qw / 2, qh / 2, rawRadius) : 0
          if (qrot) fl[base + 9] = qrot
          else wr[base + 9] = 0
          wr[base + 10] = 0; wr[base + 11] = 0
          base += wordsPerInstance; written++
          this.extendBounds(qx, qy, qw, qh, qrot)
        }
      }
      prevX = nextX; prevY = nextY
    }
    if (written === 0) return
    this.quadCount = startIdx + written
    this.pushRun(written, 0, 0)
  }

  private emitImageQuad(
    x: number, y: number, width: number, height: number, texture: CachedTexture, uv: readonly [number, number, number, number] = fullUV,
  ): void {
    this.extendBounds(x, y, width, height, 0)
    this.pushRun(1, texture.id, 0)
    this.pushTextureRef(texture, 1)
    const base = this.allocQuadBase(x, y, width, height, 0, 0, 1 | (((texture.layer ?? 0) & quadLayerMask) << quadKindBits))
    const f = this.floats
    f[base + 4] = uv[0]; f[base + 5] = uv[1]; f[base + 6] = uv[2]; f[base + 7] = uv[3]
    this.words[base + 8] = 0
  }

  private emitPackedGlyphBuffer(
    buffer: PackedGlyphBuffer, x: number, y: number, width: number, height: number, fit: number,
    rotation = 0, paint?: ShaderPaint,
  ): void {
    const len = buffer.count
    if (len === 0) {
      buffer.resetTransferred()
      return
    }
    const startIdx = this.quadCount
    const endIdx = startIdx + len
    if (endIdx > this.quadCapacity) this.ensureQuads(endIdx)
    this.quadCount = endIdx
    this.words.set(buffer.words.subarray(0, len * wordsPerInstance), startIdx * wordsPerInstance)
    if (rotation || fit !== 1 || paint) {
      const cx = x + width / 2, cy = y + height / 2
      const c = Math.cos(rotation), s = Math.sin(rotation)
      const f = this.floats
      for (let i = startIdx; i < endIdx; i++) {
        const b = i * wordsPerInstance
        const w = f[b + 2] * fit, h = f[b + 3]
        const dx = (f[b] - x) * fit + (w - width) / 2, dy = f[b + 1] + h / 2 - cy
        f[b] = cx + c * dx - s * dy - w / 2
        f[b + 1] = cy + s * dx + c * dy - h / 2
        f[b + 2] = w
        // Masked glyphs use the paint shader. Tinted glyphs store rotation in the unused radius.
        if (paint) {
          this.words[b + 11] = (this.words[b + 11] & ~((1 << quadKindBits) - 1)) | textMaskKind
          f[b + 9] = rotation
        } else f[b + 8] = rotation
        this.extendBounds(f[b], f[b + 1], w, h, rotation)
      }
      if (paint) this.stagedPaints.push({ quadIdx: startIdx, paint, count: len,
        frame: Float32Array.of(cx, cy, Math.max(width, 1e-6), height, c, s, 0) })
    } else if (buffer.maxX > buffer.minX && buffer.maxY > buffer.minY) {
      if (buffer.minX < this.minX) this.minX = buffer.minX
      if (buffer.minY < this.minY) this.minY = buffer.minY
      if (buffer.maxX > this.maxX) this.maxX = buffer.maxX
      if (buffer.maxY > this.maxY) this.maxY = buffer.maxY
    }
    for (let r = 0; r < buffer.runCount; r++) {
      const tex = buffer.runTextures[r]!
      const cnt = buffer.runCounts[r]
      this.pushRun(cnt, tex.id, paint?.shader.id ?? 0)
      this.pushTextureRef(tex, cnt)
    }
    buffer.resetTransferred()
  }

  readonly fillText: DrawCanvas["fillText"] = (text, x, y, paint?: TextPaint) => {
    this.usesText = true
    const font = paint?.font ?? defaultFont
    const lineHeight = paint?.lineHeight ?? 20
    const fill: Paint = paint?.fill ?? paint?.color ?? "text"
    const align = paint?.align
    const maxWidth = paint?.maxWidth
    const overflow = paint?.overflow
    const rotation = paint?.rotation
    const limit = maxWidth === undefined ? Infinity : dimension(maxWidth)
    if (
      !text.trim() ||
      !Number.isFinite(x) ||
      !Number.isFinite(y) ||
      !Number.isFinite(lineHeight) ||
      lineHeight <= 0 ||
      limit === 0 ||
      (rotation !== undefined && !Number.isFinite(rotation))
    ) {
      return
    }
    let advance: number | undefined
    if (overflow === "ellipsis" && maxWidth !== undefined) {
      const line = this.lineFit.fit(text, font, limit)
      if (!line) return
      text = line.text
      advance = line.width
    }
    const color = typeof fill === "string" ? readPaintColor(this.themeSourceRef, fill) : resolvedPaint("#ffffff")
    const alignment = align === "center" ? 0.5 : align === "end" ? 1 : 0
    const mask = typeof fill === "string" ? undefined : fill
    const natural = advance ?? (maxWidth !== undefined || alignment || rotation || mask ? this.text.measureText(font, text) : 0)
    const width = advance ?? Math.min(natural, limit)
    const drawX = x - width * alignment
    const buffer = this.linePackedGlyphs
    this.rasterizer.emitTextLine(buffer, text, font, color, drawX, y, lineHeight, this.scale, this.textRevision)
    this.emitPackedGlyphBuffer(buffer, drawX, y, width, lineHeight, natural > 0 ? width / natural : 1, rotation, mask)
  }

  private appendImage(lookup: () => PaintImage, box: Bounds, fit: ImageFit = "contain"): ImageStatus {
    const { x, y, width, height } = box
    if (!isValidBox(x, y, width, height)) return "error"
    const asset = lookup()
    const images = (this.stagedImages ??= [])
    images.push(asset)
    const sample = asset.acquire(box, fit, this.scale)
    if (typeof sample === "string") return sample
    const { box: sbox, texture, uv } = sample
    this.emitImageQuad(sbox.x, sbox.y, sbox.width, sbox.height, texture, uv)
    return "ready"
  }

  readonly drawImage = (source: ImageSource, x: number, y: number, width: number, height: number, fit?: ImageFit, options?: ImageOptions): ImageStatus =>
    this.imageRasterizer && this.policy?.allows(source) !== false
      ? this.appendImage(() => this.imageRasterizer!.image(source, options), { x, y, width, height }, fit) : "error"

  readonly drawVideo = (player: VideoPlayer, x: number, y: number, width: number, height: number, fit?: VideoFit): ImageStatus => {
    player.frameRevision.get()
    return this.appendImage(() => player.image, { x, y, width, height }, fit)
  }

  readonly drawSvg = (markup: string, x: number, y: number, width: number, height: number, fit?: ImageFit): ImageStatus =>
    this.imageRasterizer ? this.appendImage(() => this.imageRasterizer!.svg(markup), { x, y, width, height }, fit) : "error"

  readonly drawVector = (x: number, y: number, width: number, height: number, draw: (vector: VectorCanvas) => void): ImageStatus => {
    const images = this.imageRasterizer, vector = images?.vector
    if (!vector || !images) return "error"
    return this.appendImage(() => vector.call(images, recordVector(width, height, draw, this.resolveColor)), { x, y, width, height }, "fill")
  }

  readonly drawCustom: NonNullable<DrawCanvas["drawCustom"]> = (x: number, y: number, width: number, height: number, pass: CustomPassHandle) => {
    if (!isValidBox(x, y, width, height)) return
    this.extendBounds(x, y, width, height)
    const id = this.allocCustomPassIdFn()
    this.stagedCustomPasses.push({
      id, entry: { passKind: pass.passKind, resourceId: pass.resourceId, hasCompute: pass.hasCompute, x, y, width, height },
    })
    this.pushCustomRun(id)
  }

  readonly animated = (key: Key, target: number, options?: AnimationOptions): number => {
    const tracks = (this.stagedAnimations ??= new Map())
    const previous = tracks.get(key) ?? this.activeState?.animations?.get(key)
    const track = sampleAnimation(previous, target, this.now, options)
    tracks.set(key, track)
    return track.value
  }

  /**
   * Match `DrawSink.patchBorderOpacity`: if the box has no `style.fill`, a uniform `style.border`,
   * and the first external-draw quad is a full-box solid or linear-gradient fill, patch it so
   * anti-aliased edges under the border do not bleed.
   */
  patchFirstQuadBorderOpacity(width: number, height: number, borderOpacity: number): void {
    if (this.quadCount === 0 || borderOpacity <= 0) return
    if (this.runCount > 0 && this.runs[0] === 0) return
    if (this.stagedPaints.length > 0 && this.stagedPaints[0].quadIdx === 0) return
    const f = this.floats
    const w = this.words
    if (f[0] !== 0 || f[1] !== 0 || f[2] !== Math.fround(width) || f[3] !== Math.fround(height)) return
    const kind = w[11]
    if (kind === 0 && f[8] === 0 && w[9] === 0) {
      w[11] = borderedFillKind
      f[9] = borderOpacity
    } else if (kind === linearGradientKind) {
      f[9] = f[9] + borderOpacity / 2
    }
  }

  /**
   * Commit staged quads & resources atomically into `state` (retain-before-release).
   * If retaining any uniform fails, rolls back via `abort()` without mutating `state`.
   */
  commit(
    uniforms: PaintUniforms | undefined,
    customPassMap: Map<number, DirectCustomPassEntry>,
  ): DirectDrawCommitResult {
    const state = this.activeState!
    const nextBindings: PaintUniformBinding[] = []
    let textFrames: number[] | undefined
    try {
      // 1. Retain new uniform bindings FIRST (before releasing old ones) & patch quad kind offsets.
      if (this.stagedPaints.length > 0) {
        if (!uniforms) throw new Error("PaintUniforms is required to bind ShaderPaint inside DirectDrawCanvas.")
        for (let i = 0; i < this.stagedPaints.length; i++) {
          const { quadIdx, paint, count = 1, frame } = this.stagedPaints[i]
          const binding = uniforms.retain(paint)
          nextBindings.push(binding)
          let offset = binding.offset
          if (frame) {
            const record = new Uint32Array(frame.buffer)
            record[6] = offset
            offset = uniforms.table.allocate(record.length)
            textFrames ??= []
            textFrames.push(offset)
            uniforms.table.writePacked(offset, record)
          }
          for (let q = quadIdx; q < quadIdx + count; q++) {
            const at = q * wordsPerInstance + 11
            const kind = this.words[at] + offset * quadUniformStride
            if (kind > 0xffffffff) throw new RangeError("Paint uniform table exceeds the quad index range.")
            this.words[at] = kind >>> 0
          }
        }
      }
    } catch (error) {
      if (uniforms) {
        releaseTextFrames(uniforms, textFrames)
        for (let i = nextBindings.length - 1; i >= 0; i--) uniforms.release(nextBindings[i])
      }
      this.abort()
      throw error
    }

    // 2. Retain new PaintImages BEFORE releasing previous PaintImages via Axiom A4 `StagedRefs`.
    const prevImages = state.images
    const nextImages = this.stagedImages
    if (prevImages || nextImages) {
      const committed = runStagedRefs(paintImageRefLifecycle, prevImages, tx => {
        if (nextImages) {
          for (let i = 0; i < nextImages.length; i++) tx.retain(nextImages[i])
        }
      })
      state.images = committed.length > 0 ? committed : undefined
    } else {
      state.images = undefined
    }
    const imagesMoved = Boolean(prevImages || nextImages)

    // 3. Release old CachedTextures (new ones already hold +1 from acquire/PackedGlyphBuffer).
    const texturesReleased = releaseTextureRuns(state.textureRuns)
    state.textureRuns = this.stagedTextureRuns.length > 0 ? this.stagedTextureRuns.slice() : undefined

    // 4. Release old uniform bindings AFTER new ones are retained.
    releaseTextFrames(uniforms, state.textFrames)
    state.textFrames = textFrames
    if (state.uniformBindings && uniforms) {
      for (let i = 0; i < state.uniformBindings.length; i++) uniforms.release(state.uniformBindings[i])
    }
    state.uniformBindings = nextBindings.length > 0 ? nextBindings : undefined

    // 5. Register new CustomPasses and remove replaced ones.
    if (state.customPassIds) for (let i = 0; i < state.customPassIds.length; i++) customPassMap.delete(state.customPassIds[i])
    if (this.stagedCustomPasses.length > 0) {
      const ids: number[] = []
      for (let i = 0; i < this.stagedCustomPasses.length; i++) {
        const { id, entry } = this.stagedCustomPasses[i]
        customPassMap.set(id, entry)
        ids.push(id)
      }
      state.customPassIds = ids
    } else {
      state.customPassIds = undefined
    }

    // 6. Update animations & text flag.
    let activeAnimations = 0
    if (this.stagedAnimations) {
      state.animations = this.stagedAnimations
      for (const track of this.stagedAnimations.values()) if (!track.done) activeAnimations++
    } else {
      state.animations = undefined
    }
    state.activeAnimations = activeAnimations
    state.usesText = this.usesText
    state.hasContent = this.quadCount > 0 || this.runCount > 0
    state.dirty = false

    const hasBounds = this.maxX > this.minX && this.maxY > this.minY
    const res: DirectDrawCommitResult = {
      quadCount: this.quadCount, runCount: this.runCount,
      minX: hasBounds ? this.minX : 0, minY: hasBounds ? this.minY : 0,
      maxX: hasBounds ? this.maxX : 0, maxY: hasBounds ? this.maxY : 0,
      runs: this.runs, quadWords: this.words, activeAnimations,
      texturesReleased, imagesMoved, hasUniforms: nextBindings.length > 0,
    }
    this.resetStaging()
    return res
  }

  /** Roll back an aborted `draw()` callback without touching `activeState`'s retained resources. */
  abort(): boolean {
    let texturesReleased = false
    if (this.linePackedGlyphs.count > 0) {
      for (let r = 0; r < this.linePackedGlyphs.runCount; r++) {
        const tex = this.linePackedGlyphs.runTextures[r]!
        tex.references -= this.linePackedGlyphs.runCounts[r]
        if (tex.references <= 0) texturesReleased = true
      }
      this.linePackedGlyphs.resetTransferred()
    }
    if (releaseTextureRuns(this.stagedTextureRuns)) texturesReleased = true
    this.resetStaging()
    return texturesReleased
  }

  private resetStaging(): void {
    this.activeState = undefined
    this.stagedAnimations = undefined
    this.stagedImages = undefined
    this.stagedTextureRuns.length = 0
    this.stagedPaints.length = 0
    this.stagedCustomPasses.length = 0
  }
}

export function buildDirectCustomPass(
  entry: DirectCustomPassEntry,
  measureSubRect: (x: number, y: number, width: number, height: number) => Bounds,
): CustomPass {
  return {
    passKind: entry.passKind,
    resourceId: entry.resourceId,
    hasCompute: entry.hasCompute,
    measure: () => measureSubRect(entry.x, entry.y, entry.width, entry.height),
  }
}

function releaseTextFrames(uniforms: PaintUniforms | undefined, offsets?: number[]): void {
  if (offsets && uniforms) for (const offset of offsets) uniforms.table.release(offset, 7)
}
