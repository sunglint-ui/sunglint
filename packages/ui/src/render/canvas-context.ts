import type { ImageFit, ImageOptions, ImageSource, ImageStatus } from "../runtime/image-view"
import type { VideoFit, VideoPlayer } from "../runtime/video"
import type { DrawCanvas, Key, TextPaint } from "../runtime/views"
import { defaultFont } from "../text/layout"
import type { AnimationOptions } from "./animation"
import type { CustomPassHandle } from "./presenter"
import type { Paint, ShaderPaint } from "./shader-paint"
import { withAlpha, type Color, type RawColor } from "./color"
import { identityAffine } from "./affine"
import type { PaintColor, Theme } from "./theme"
import {
  multiplyAffine,
  PathBuilder,
  recordVectorPath,
  type Affine,
  type PathCommand,
  type VectorCanvas,
  type VectorFillRule,
  type VectorPaint,
  type VectorStroke,
} from "./vector/canvas"

export type LineCap = "butt" | "round" | "square"

export interface PolylineOptions {
  readonly cap?: LineCap
  readonly closed?: boolean
  readonly dash?: readonly number[]
  readonly dashOffset?: number
  readonly join?: "miter" | "round" | "bevel"
}

export type PolylinePoints = readonly (readonly [number, number])[] | Float32Array | Float64Array

/**
 * Unified functional 2D drawing context for `<Canvas>` and `<CanvasLayer>`.
 * Fast geometric primitives (`fillRect`, `strokeRect`, `fillCircle`, `drawLine`, `drawPolyline`, `fillText`)
 * route straight into the batched GPU quad stream with zero offscreen textures, while complex vector paths
 * (`beginPath` ... `fill` / `stroke`) automatically coalesce into offscreen vector batches in Z-order.
 */
export interface CanvasContext {
  readonly width: number
  readonly height: number
  readonly theme: Theme
  readonly textRevision: number
  resolveColor(color: PaintColor): RawColor
  measureText(text: string, font?: string): number
  animated(key: Key, target: number, options?: AnimationOptions): number

  // Transform & opacity state stack
  save(): void
  restore(): void
  translate(x: number, y: number): void
  scale(x: number, y?: number): void
  rotate(radians: number): void
  transform(a: number, b: number, c: number, d: number, e: number, f: number): void
  setAlpha(alpha: number): void

  // Fast GPU quad primitives
  fillRect(x: number, y: number, width: number, height: number, fill: Paint, radius?: number, rotation?: number): void
  /** Fill the entire layer `(0, 0, width, height)` with a portable `ShaderPaint`. */
  fillShader(shader: ShaderPaint, radius?: number): void
  strokeRect(x: number, y: number, width: number, height: number, color: PaintColor, lineWidth?: number, radius?: number): void
  fillCircle(cx: number, cy: number, radius: number, fill: Paint): void
  strokeCircle(cx: number, cy: number, radius: number, color: PaintColor, lineWidth?: number): void
  drawLine(x1: number, y1: number, x2: number, y2: number, color: PaintColor, lineWidth?: number, cap?: LineCap): void
  drawPolyline(points: PolylinePoints, color: PaintColor, lineWidth?: number, options?: PolylineOptions): void
  fillText(text: string, x: number, y: number, paint?: TextPaint): void
  drawImage(source: ImageSource, x: number, y: number, width: number, height: number, fit?: ImageFit, options?: ImageOptions): ImageStatus
  drawVideo(player: VideoPlayer, x: number, y: number, width: number, height: number, fit?: VideoFit): ImageStatus
  drawSvg(markup: string, x: number, y: number, width: number, height: number, fit?: ImageFit): ImageStatus

  // Auto-batched vector path primitives (Lyon tessellation)
  beginPath(): void
  moveTo(x: number, y: number): void
  lineTo(x: number, y: number): void
  quadTo(cx: number, cy: number, x: number, y: number): void
  bezierTo(cx1: number, cy1: number, cx2: number, cy2: number, x: number, y: number): void
  closePath(): void
  rect(x: number, y: number, width: number, height: number): void
  roundedRect(x: number, y: number, width: number, height: number, rx: number, ry?: number): void
  circle(cx: number, cy: number, radius: number): void
  ellipse(cx: number, cy: number, rx: number, ry: number): void
  arc(cx: number, cy: number, radius: number, start: number, end: number, counterclockwise?: boolean): void
  fill(paint: VectorPaint, rule?: VectorFillRule): void
  stroke(paint: VectorPaint, options?: VectorStroke): void

  // GPU escape hatch (WebGPU custom pass)
  drawCustom?(x: number, y: number, width: number, height: number, pass: CustomPassHandle): void
}

const rigidEpsilon = 1e-4

interface CanvasState {
  readonly matrix: Affine
  readonly alpha: number
}

interface PendingVectorOp {
  readonly commands: readonly PathCommand[]
  readonly matrix: Affine
  readonly paint: VectorPaint
  readonly rule?: VectorFillRule
  readonly stroke?: VectorStroke
}

function clampAlpha(value: number): number {
  if (!Number.isFinite(value)) return 1
  return value <= 0 ? 0 : value >= 1 ? 1 : value
}

function applyVectorAlpha(paint: VectorPaint, alpha: number, resolve: (color: PaintColor) => Color): VectorPaint {
  if (alpha >= 1) return paint
  if (typeof paint === "string") return withAlpha(resolve(paint), alpha)
  return {
    ...paint,
    stops: paint.stops.map(([offset, color]) => [offset, withAlpha(resolve(color), alpha)] as const),
  }
}

function isIdentity([a, b, c, d, e, f]: Affine): boolean {
  return a === 1 && b === 0 && c === 0 && d === 1 && e === 0 && f === 0
}

function decomposeSimilarity([a, b, c, d]: Affine): { scale: number; rotation: number } | undefined {
  if (a * d - b * c <= 0) return undefined
  const sx = Math.hypot(a, b)
  const sy = Math.hypot(c, d)
  if (sx <= 0 || Math.abs(sx - sy) > rigidEpsilon * Math.max(1, sx, sy)) return undefined
  if (Math.abs(a * c + b * d) > rigidEpsilon * sx * sy) return undefined
  return { scale: sx, rotation: Math.atan2(b, a) }
}

function replayCommands(v: VectorCanvas, commands: readonly PathCommand[]): void {
  v.beginPath()
  for (let i = 0; i < commands.length; i++) {
    const cmd = commands[i]
    switch (cmd[0]) {
      case "M": v.moveTo(cmd[1], cmd[2]); break
      case "L": v.lineTo(cmd[1], cmd[2]); break
      case "Q": v.quadTo(cmd[1], cmd[2], cmd[3], cmd[4]); break
      case "C": v.bezierTo(cmd[1], cmd[2], cmd[3], cmd[4], cmd[5], cmd[6]); break
      case "Z": v.closePath(); break
    }
  }
}

class CanvasContextImpl implements CanvasContext {
  private matrix: Affine = identityAffine
  private alpha = 1
  private readonly stack: CanvasState[] = []
  private readonly path = new PathBuilder()
  private readonly scratchPath = new PathBuilder()
  private readonly pendingVectors: PendingVectorOp[] = []

  constructor(
    private readonly base: DrawCanvas,
    readonly width: number,
    readonly height: number,
  ) {}

  get theme(): Theme { return this.base.theme }
  get textRevision(): number { return this.base.textRevision }

  resolveColor(color: PaintColor): RawColor {
    return this.base.resolveColor(color)
  }

  measureText(text: string, font = defaultFont): number {
    return this.base.text.measureText(font, text)
  }

  animated(key: Key, target: number, options?: AnimationOptions): number {
    return this.base.animated(key, target, options)
  }

  save(): void {
    this.stack.push({ matrix: this.matrix, alpha: this.alpha })
  }

  restore(): void {
    const previous = this.stack.pop()
    if (!previous) return
    this.matrix = previous.matrix
    this.alpha = previous.alpha
  }

  transform(a: number, b: number, c: number, d: number, e: number, f: number): void {
    if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(c) ||
        !Number.isFinite(d) || !Number.isFinite(e) || !Number.isFinite(f)) return
    this.matrix = multiplyAffine(this.matrix, [a, b, c, d, e, f])
  }

  translate(x: number, y: number): void {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return
    this.transform(1, 0, 0, 1, x, y)
  }

  scale(x: number, y = x): void {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return
    this.transform(x, 0, 0, y, 0, 0)
  }

  rotate(radians: number): void {
    if (!Number.isFinite(radians)) return
    const cos = Math.cos(radians)
    const sin = Math.sin(radians)
    this.transform(cos, sin, -sin, cos, 0, 0)
  }

  setAlpha(alpha: number): void {
    this.alpha = clampAlpha(alpha)
  }

  private resolveSolid(color: PaintColor): RawColor {
    return withAlpha(this.base.resolveColor(color), this.alpha)
  }

  private resolveFillPaint(fill: Paint): Paint {
    if (typeof fill === "string") return this.resolveSolid(fill)
    return fill
  }

  flushVectors(): void {
    if (this.pendingVectors.length === 0) return
    const ops = this.pendingVectors.splice(0, this.pendingVectors.length)
    this.base.drawVector(0, 0, this.width, this.height, vector => {
      for (let i = 0; i < ops.length; i++) {
        const op = ops[i]
        if (recordVectorPath(vector, op.commands, op.matrix, op.paint, op.rule, op.stroke)) continue
        vector.save()
        if (!isIdentity(op.matrix)) {
          const [a, b, c, d, e, f] = op.matrix
          vector.transform(a, b, c, d, e, f)
        }
        replayCommands(vector, op.commands)
        if (op.stroke) vector.stroke(op.paint, op.stroke)
        else vector.fill(op.paint, op.rule)
        vector.restore()
      }
    })
  }

  private buildPath(build: (path: PathBuilder) => void): PathCommand[] {
    this.scratchPath.beginPath()
    build(this.scratchPath)
    return this.scratchPath.snapshot()
  }

  private queueVectorPath(commands: PathCommand[], paint: VectorPaint, rule?: VectorFillRule, stroke?: VectorStroke): void {
    if (this.alpha <= 0 || commands.length === 0) return
    this.pendingVectors.push({
      commands,
      matrix: this.matrix,
      paint: applyVectorAlpha(paint, this.alpha, c => this.base.resolveColor(c)),
      rule,
      stroke,
    })
  }

  fillRect(x: number, y: number, width: number, height: number, fill: Paint, radius = 0, rotation = 0): void {
    if (this.alpha <= 0 || !(width > 0 && height > 0) ||
        !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(width) || !Number.isFinite(height)) return
    const m = this.matrix
    const r = radius > 0 && Number.isFinite(radius) ? Math.min(radius, width / 2, height / 2) : 0
    if (isIdentity(m)) {
      this.flushVectors()
      this.base.fillRect(x, y, width, height, this.resolveFillPaint(fill), r, rotation)
      return
    }
    const [a, b, c, d, e, f] = m
    if (b === 0 && c === 0 && a > 0 && d > 0 && (r === 0 || Math.abs(a - d) <= rigidEpsilon * Math.max(1, a, d))) {
      this.flushVectors()
      this.base.fillRect(e + x * a, f + y * d, width * a, height * d, this.resolveFillPaint(fill), r * a, rotation)
      return
    }
    const sim = decomposeSimilarity(m)
    if (sim) {
      this.flushVectors()
      const cx = x + width * 0.5
      const cy = y + height * 0.5
      const w = width * sim.scale
      const h = height * sim.scale
      const tx = a * cx + c * cy + e
      const ty = b * cx + d * cy + f
      this.base.fillRect(tx - w * 0.5, ty - h * 0.5, w, h, this.resolveFillPaint(fill), r * sim.scale, sim.rotation + rotation)
      return
    }
    if (typeof fill === "string") {
      this.queueVectorPath(
        this.buildPath(path => r > 0 ? path.roundedRect(x, y, width, height, r, r) : path.rect(x, y, width, height)),
        fill,
        "nonzero",
      )
    }
  }

  fillShader(shader: ShaderPaint, radius = 0): void {
    this.fillRect(0, 0, this.width, this.height, shader, radius)
  }

  strokeRect(x: number, y: number, width: number, height: number, color: PaintColor, lineWidth = 1, radius = 0): void {
    if (this.alpha <= 0 || !(width > 0 && height > 0) || !(lineWidth > 0) ||
        !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(width) || !Number.isFinite(height)) return
    if (radius > 0) {
      this.queueVectorPath(
        this.buildPath(path => path.roundedRect(x, y, width, height, radius, radius)),
        color,
        undefined,
        { width: lineWidth },
      )
      return
    }
    const half = lineWidth * 0.5
    // Fast path: 4 axis-aligned quads with zero offscreen vector rasterization.
    if (isIdentity(this.matrix) || (this.matrix[1] === 0 && this.matrix[2] === 0 && this.matrix[0] > 0 && this.matrix[3] > 0)) {
      const topY = y - half
      const bottomY = y + height - half
      const leftX = x - half
      const rightX = x + width - half
      const innerH = Math.max(0, height - lineWidth)
      this.fillRect(leftX, topY, width + lineWidth, lineWidth, color)
      this.fillRect(leftX, bottomY, width + lineWidth, lineWidth, color)
      if (innerH > 0) {
        this.fillRect(leftX, y + half, lineWidth, innerH, color)
        this.fillRect(rightX, y + half, lineWidth, innerH, color)
      }
      return
    }
    this.queueVectorPath(this.buildPath(path => path.rect(x, y, width, height)), color, undefined, { width: lineWidth })
  }

  fillCircle(cx: number, cy: number, radius: number, fill: Paint): void {
    if (this.alpha <= 0 || !(radius > 0) || !Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(radius)) return
    const diameter = radius * 2
    this.fillRect(cx - radius, cy - radius, diameter, diameter, fill, radius)
  }

  strokeCircle(cx: number, cy: number, radius: number, color: PaintColor, lineWidth = 1): void {
    if (this.alpha <= 0 || !(radius > 0) || !(lineWidth > 0) ||
        !Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(radius)) return
    this.queueVectorPath(this.buildPath(path => path.circle(cx, cy, radius)), color, undefined, { width: lineWidth })
  }

  private emitFastLine(x1: number, y1: number, x2: number, y2: number, color: RawColor, lineWidth: number, cap: LineCap): void {
    const dx = x2 - x1
    const dy = y2 - y1
    const len = Math.hypot(dx, dy)
    const half = lineWidth * 0.5
    const extend = cap === "butt" ? 0 : lineWidth
    const radius = cap === "round" ? half : 0
    if (len === 0) {
      if (cap !== "butt") this.base.fillRect(x1 - half, y1 - half, lineWidth, lineWidth, color, radius)
      return
    }
    if (dy === 0) {
      const minX = x1 < x2 ? x1 : x2
      this.base.fillRect(minX - extend * 0.5, y1 - half, len + extend, lineWidth, color, radius)
      return
    }
    if (dx === 0) {
      const minY = y1 < y2 ? y1 : y2
      this.base.fillRect(x1 - half, minY - extend * 0.5, lineWidth, len + extend, color, radius)
      return
    }
    const mx = (x1 + x2) * 0.5
    const my = (y1 + y2) * 0.5
    const totalLen = len + extend
    this.base.fillRect(mx - totalLen * 0.5, my - half, totalLen, lineWidth, color, radius, Math.atan2(dy, dx))
  }

  drawLine(x1: number, y1: number, x2: number, y2: number, color: PaintColor, lineWidth = 1, cap: LineCap = "butt"): void {
    if (this.alpha <= 0 || !(lineWidth > 0) ||
        !Number.isFinite(x1) || !Number.isFinite(y1) || !Number.isFinite(x2) || !Number.isFinite(y2)) return
    const m = this.matrix
    if (isIdentity(m)) {
      this.flushVectors()
      this.emitFastLine(x1, y1, x2, y2, this.resolveSolid(color), lineWidth, cap)
      return
    }
    const sim = decomposeSimilarity(m)
    if (sim) {
      this.flushVectors()
      const [a, b, c, d, e, f] = m
      this.emitFastLine(
        a * x1 + c * y1 + e, b * x1 + d * y1 + f,
        a * x2 + c * y2 + e, b * x2 + d * y2 + f,
        this.resolveSolid(color), lineWidth * sim.scale, cap,
      )
      return
    }
    this.queueVectorPath([["M", x1, y1], ["L", x2, y2]], color, undefined, { width: lineWidth, cap })
  }

  drawPolyline(points: PolylinePoints, color: PaintColor, lineWidth = 1, options?: PolylineOptions): void {
    if (this.alpha <= 0 || !(lineWidth > 0)) return
    const isTyped = points instanceof Float32Array || points instanceof Float64Array
    const count = isTyped ? Math.floor(points.length / 2) : points.length
    if (count < 2) return
    const cap = options?.cap ?? "round"
    const closed = options?.closed ?? false

    // Route dashed polylines or non-rigid transforms to the Lyon vector channel.
    const sim = isIdentity(this.matrix) ? { scale: 1, rotation: 0 } : decomposeSimilarity(this.matrix)
    if (options?.dash?.length || !sim) {
      const commands: PathCommand[] = []
      for (let i = 0; i < count; i++) {
        const px = isTyped ? points[i * 2] : points[i][0]
        const py = isTyped ? points[i * 2 + 1] : points[i][1]
        if (!Number.isFinite(px) || !Number.isFinite(py)) continue
        commands.push(commands.length === 0 ? ["M", px, py] : ["L", px, py])
      }
      if (closed && commands.length >= 2) commands.push(["Z"])
      this.queueVectorPath(commands, color, undefined, {
        width: lineWidth, cap, join: options?.join ?? "round", dash: options?.dash, dashOffset: options?.dashOffset,
      })
      return
    }

    this.flushVectors()
    const resolved = this.resolveSolid(color)
    const fast = this.base as DrawCanvas & {
      fillPolyline?(
        points: PolylinePoints, count: number, isTyped: boolean, color: RawColor,
        lineWidth: number, cap: LineCap, closed: boolean, matrix: Affine, simScale: number,
      ): void
    }
    if (fast.fillPolyline) {
      fast.fillPolyline(points, count, isTyped, resolved, lineWidth, cap, closed, this.matrix, sim.scale)
      return
    }
    const [a, b, c, d, e, f] = this.matrix
    const identityMatrix = isIdentity(this.matrix)
    const scaledWidth = lineWidth * sim.scale
    const segments = closed ? count : count - 1
    let prevX = isTyped ? points[0] : points[0][0]
    let prevY = isTyped ? points[1] : points[0][1]
    if (!identityMatrix) {
      const nx = a * prevX + c * prevY + e
      const ny = b * prevX + d * prevY + f
      prevX = nx
      prevY = ny
    }
    const firstX = prevX
    const firstY = prevY
    for (let i = 1; i <= segments; i++) {
      let nextX: number
      let nextY: number
      if (i === count) {
        nextX = firstX
        nextY = firstY
      } else {
        const rx = isTyped ? points[i * 2] : points[i][0]
        const ry = isTyped ? points[i * 2 + 1] : points[i][1]
        if (identityMatrix) {
          nextX = rx
          nextY = ry
        } else {
          nextX = a * rx + c * ry + e
          nextY = b * rx + d * ry + f
        }
      }
      if (Number.isFinite(prevX) && Number.isFinite(prevY) && Number.isFinite(nextX) && Number.isFinite(nextY)) {
        this.emitFastLine(prevX, prevY, nextX, nextY, resolved, scaledWidth, cap)
      }
      prevX = nextX
      prevY = nextY
    }
  }

  fillText(text: string, x: number, y: number, paint?: TextPaint): void {
    if (this.alpha <= 0) return
    this.flushVectors()
    const [a, b, c, d, e, f] = this.matrix
    const tx = isIdentity(this.matrix) ? x : a * x + c * y + e
    const ty = isIdentity(this.matrix) ? y : b * x + d * y + f
    const sim = isIdentity(this.matrix) ? undefined : decomposeSimilarity(this.matrix)
    const extraRot = sim ? sim.rotation : 0
    if (this.alpha >= 1 && extraRot === 0) {
      this.base.fillText(text, tx, ty, paint)
      return
    }
    const baseFill = paint?.fill ?? paint?.color ?? "text"
    const fill = typeof baseFill === "string" ? this.resolveSolid(baseFill) : baseFill
    const rotation = extraRot !== 0 ? (paint?.rotation ?? 0) + extraRot : paint?.rotation
    this.base.fillText(text, tx, ty, { ...paint, fill, color: undefined, rotation })
  }

  private transformBox(x: number, y: number, width: number, height: number): [number, number, number, number] {
    this.flushVectors()
    const [a, , , d, e, f] = this.matrix
    return [e + x * a, f + y * d, width * a, height * d]
  }

  drawImage(
    source: ImageSource, x: number, y: number, width: number, height: number, fit?: ImageFit, options?: ImageOptions,
  ): ImageStatus {
    return this.base.drawImage(source, ...this.transformBox(x, y, width, height), fit, options)
  }

  drawVideo(
    player: VideoPlayer, x: number, y: number, width: number, height: number, fit?: VideoFit,
  ): ImageStatus {
    return this.base.drawVideo(player, ...this.transformBox(x, y, width, height), fit)
  }

  drawSvg(markup: string, x: number, y: number, width: number, height: number, fit?: ImageFit): ImageStatus {
    return this.base.drawSvg(markup, ...this.transformBox(x, y, width, height), fit)
  }

  drawCustom(x: number, y: number, width: number, height: number, pass: CustomPassHandle): void {
    this.base.drawCustom?.(...this.transformBox(x, y, width, height), pass)
  }

  beginPath(): void { this.path.beginPath() }
  moveTo(x: number, y: number): void { this.path.moveTo(x, y) }
  lineTo(x: number, y: number): void { this.path.lineTo(x, y) }
  quadTo(cx: number, cy: number, x: number, y: number): void { this.path.quadTo(cx, cy, x, y) }
  bezierTo(cx1: number, cy1: number, cx2: number, cy2: number, x: number, y: number): void {
    this.path.bezierTo(cx1, cy1, cx2, cy2, x, y)
  }
  closePath(): void { this.path.closePath() }
  rect(x: number, y: number, width: number, height: number): void { this.path.rect(x, y, width, height) }
  roundedRect(x: number, y: number, width: number, height: number, rx: number, ry = rx): void {
    this.path.roundedRect(x, y, width, height, rx, ry)
  }
  circle(cx: number, cy: number, radius: number): void { this.path.circle(cx, cy, radius) }
  ellipse(cx: number, cy: number, rx: number, ry: number): void { this.path.ellipse(cx, cy, rx, ry) }
  arc(cx: number, cy: number, radius: number, start: number, end: number, counterclockwise = false): void {
    this.path.arc(cx, cy, radius, start, end, counterclockwise)
  }

  fill(paint: VectorPaint, rule: VectorFillRule = "nonzero"): void {
    if (this.path.isEmpty) return
    this.queueVectorPath(this.path.snapshot(), paint, rule)
  }

  stroke(paint: VectorPaint, options?: VectorStroke): void {
    if (this.path.isEmpty) return
    this.queueVectorPath(this.path.snapshot(), paint, undefined, options ? { ...options } : {})
  }
}

/** Run a `CanvasContext` draw callback against an underlying `DrawCanvas`, auto-flushing pending vectors. */
export function runCanvasDraw(
  base: DrawCanvas,
  width: number,
  height: number,
  draw: (ctx: CanvasContext) => void,
): void {
  const ctx = new CanvasContextImpl(base, width, height)
  draw(ctx)
  ctx.flushVectors()
}
