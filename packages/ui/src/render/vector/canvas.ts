import type { Color } from "../color"
import type { PaintColor } from "../theme"
import { PathBuilder, type PathCommand } from "./path"

export { PathBuilder, type PathCommand }

export type VectorFillRule = "nonzero" | "evenodd"

export interface VectorLinearGradient {
  readonly from: readonly [number, number]
  readonly to: readonly [number, number]
  readonly stops: readonly (readonly [offset: number, color: PaintColor])[]
  readonly units?: "userSpaceOnUse" | "objectBoundingBox"
  readonly transform?: Affine
}

export type VectorPaint = PaintColor | VectorLinearGradient

export interface VectorStroke {
  width?: number
  cap?: "butt" | "round" | "square"
  join?: "miter" | "round" | "bevel"
  miterLimit?: number
  dash?: readonly number[]
  dashOffset?: number
}

export interface VectorCanvas {
  save(): void
  restore(): void
  /** Compose the current transform. It is applied when filling or stroking the path. */
  transform(a: number, b: number, c: number, d: number, e: number, f: number): void
  translate(x: number, y: number): void
  scale(x: number, y?: number): void
  /** Rotate clockwise in radians. */
  rotate(angle: number): void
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
}

export type Affine = readonly [number, number, number, number, number, number]

export interface ResolvedGradient extends Omit<VectorLinearGradient, "stops"> {
  readonly stops: readonly (readonly [offset: number, color: Color])[]
}

interface OperationPaint {
  readonly path: readonly PathCommand[]
  readonly transform: Affine
  readonly paint: Color | ResolvedGradient
}

export interface ResolvedVectorStroke {
  readonly width: number
  readonly cap: "butt" | "round" | "square"
  readonly join: "miter" | "round" | "bevel"
  readonly miterLimit: number
  readonly dash?: readonly number[]
  readonly dashOffset: number
}

type VectorOperation = OperationPaint & ({ rule: VectorFillRule } | { stroke: ResolvedVectorStroke })

export interface VectorDrawing {
  readonly width: number
  readonly height: number
  readonly operations: readonly VectorOperation[]
}

const identity: Affine = [1, 0, 0, 1, 0, 0]

export function multiplyAffine([a, b, c, d, e, f]: Affine, [u, v, w, x, y, z]: Affine): Affine {
  return [a * u + c * v, b * u + d * v, a * w + c * x, b * w + d * x, a * y + c * z + e, b * y + d * z + f]
}

class Recorder implements VectorCanvas {
  readonly operations: VectorOperation[] = []
  private readonly path = new PathBuilder()
  private matrix = identity
  private readonly stack: Affine[] = []

  constructor(private readonly resolve: (color: PaintColor) => Color) {}

  save(): void { this.stack.push(this.matrix) }
  restore(): void { this.matrix = this.stack.pop() ?? this.matrix }

  transform(a: number, b: number, c: number, d: number, e: number, f: number): void {
    this.matrix = multiplyAffine(this.matrix, [a, b, c, d, e, f])
  }

  translate(x: number, y: number): void { this.transform(1, 0, 0, 1, x, y) }
  scale(x: number, y = x): void { this.transform(x, 0, 0, y, 0, 0) }
  rotate(angle: number): void {
    const cos = Math.cos(angle)
    const sin = Math.sin(angle)
    this.transform(cos, sin, -sin, cos, 0, 0)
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
    this.operations.push({ path: this.path.snapshot(), transform: this.matrix, paint: this.resolvePaint(paint), rule })
  }

  stroke(paint: VectorPaint, options?: VectorStroke): void {
    const stroke = this.resolveStroke(options)
    if (!stroke) return
    this.operations.push({ path: this.path.snapshot(), transform: this.matrix, paint: this.resolvePaint(paint), stroke })
  }

  recordPrepared(
    path: readonly PathCommand[], transform: Affine, paint: VectorPaint, rule?: VectorFillRule, options?: VectorStroke,
  ): void {
    const matrix = this.matrix === identity ? transform : multiplyAffine(this.matrix, transform)
    if (options) {
      const stroke = this.resolveStroke(options)
      if (!stroke) return
      this.operations.push({ path, transform: matrix, paint: this.resolvePaint(paint), stroke })
    } else {
      this.operations.push({ path, transform: matrix, paint: this.resolvePaint(paint), rule: rule ?? "nonzero" })
    }
  }

  private resolvePaint(paint: VectorPaint): Color | ResolvedGradient {
    return typeof paint === "string" ? this.resolve(paint) : this.resolveGradient(paint)
  }

  private resolveStroke(
    { width = 1, cap = "butt", join = "miter", miterLimit = 4, dash, dashOffset = 0 }: VectorStroke = {},
  ): ResolvedVectorStroke | undefined {
    if (!(width > 0) || !Number.isFinite(width) || !Number.isFinite(miterLimit)) return undefined
    const pattern = dash && dash.length > 0 && dash.every(v => Number.isFinite(v) && v >= 0) && dash.some(v => v > 0)
      ? (dash.length % 2 === 1 ? [...dash, ...dash] : [...dash]) : undefined
    return {
      width, cap, join, miterLimit: Math.max(1, miterLimit), dash: pattern,
      dashOffset: Number.isFinite(dashOffset) ? dashOffset : 0,
    }
  }

  private resolveGradient({ from, to, stops, transform, units }: VectorLinearGradient): ResolvedGradient {
    let previous = 0
    return {
      from: [...from], to: [...to], units, transform: transform && [...transform],
      stops: stops.map(([offset, color]) => {
        if (Number.isFinite(offset)) previous = Math.min(1, Math.max(previous, offset))
        return [previous, this.resolve(color)]
      }),
    }
  }
}

/** @internal Append a pre-built path directly to a `Recorder` without replaying commands; returns false for other mocks. */
export function recordVectorPath(
  vector: VectorCanvas,
  path: readonly PathCommand[],
  transform: Affine,
  paint: VectorPaint,
  rule?: VectorFillRule,
  stroke?: VectorStroke,
): boolean {
  if (!(vector instanceof Recorder)) return false
  vector.recordPrepared(path, transform, paint, rule, stroke)
  return true
}

export function recordVector(
  width: number, height: number, draw: (canvas: VectorCanvas) => void, resolve: (color: PaintColor) => Color,
): VectorDrawing {
  const canvas = new Recorder(resolve)
  draw(canvas)
  return { width, height, operations: canvas.operations.slice() }
}
