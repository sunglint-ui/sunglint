import type { Color } from "@sunglint/ui"
import {
  colorChannels, multiplyAffine, vectorPathBounds,
  type Affine, type PathCommand, type ResolvedGradient, type VectorDrawing,
} from "@sunglint/ui/host"

const identity: Affine = [1, 0, 0, 1, 0, 0]

function canvasPath(commands: readonly PathCommand[]): Path2D {
  const path = new Path2D()
  let hasCursor = false
  for (const command of commands) {
    switch (command[0]) {
      case "M":
        path.moveTo(command[1], command[2])
        break
      case "L":
        path.lineTo(command[1], command[2])
        break
      case "Q":
        if (hasCursor) path.quadraticCurveTo(command[1], command[2], command[3], command[4])
        else path.moveTo(command[3], command[4])
        break
      case "C":
        if (hasCursor) path.bezierCurveTo(command[1], command[2], command[3], command[4], command[5], command[6])
        else path.moveTo(command[5], command[6])
        break
      case "Z":
        path.closePath()
        continue
    }
    hasCursor = true
  }
  return path
}

function linearGradient(
  context: OffscreenCanvasRenderingContext2D, gradient: ResolvedGradient, path: readonly PathCommand[], pixels: Affine,
): Color | CanvasGradient | undefined {
  const { from: [x, y], to: [endX, endY], stops } = gradient
  if (stops.length === 0) return
  let transform = gradient.transform ?? identity
  if (gradient.units === "objectBoundingBox") {
    const scale = Math.hypot(pixels[0], pixels[1], pixels[2], pixels[3])
    const { x, y, width, height } = vectorPathBounds(path, 0.2 / scale)
    if (!(width > 0 && height > 0)) return
    transform = multiplyAffine([width, 0, 0, height, x, y], transform)
  }
  if (!transform.every(Number.isFinite)) return
  const [a, b, c, d, e, f] = transform
  const determinant = a * d - b * c
  if (!Number.isFinite(determinant) || determinant === 0) return
  const dx = endX - x, dy = endY - y
  const squared = dx * dx + dy * dy
  if (!Number.isFinite(squared)) return
  if (stops.length === 1 || squared === 0) return stops[stops.length - 1][1]

  // Transform the projection direction by the inverse transpose to preserve the gradient under skew and nonuniform scale.
  const axisX = (d * dx - b * dy) / determinant
  const axisY = (a * dy - c * dx) / determinant
  const length = squared / (axisX * axisX + axisY * axisY)
  const startX = a * x + c * y + e, startY = b * x + d * y + f
  const endpoints = [startX, startY, startX + axisX * length, startY + axisY * length] as const
  if (!endpoints.every(Number.isFinite)) return
  const result = context.createLinearGradient(...endpoints)
  for (const [offset, color] of stops) result.addColorStop(offset, color)
  return result
}

export function paintVector(context: OffscreenCanvasRenderingContext2D, drawing: VectorDrawing): void {
  const viewport: Affine = [context.canvas.width / drawing.width, 0, 0, context.canvas.height / drawing.height, 0, 0]
  for (const operation of drawing.operations) {
    const transform = multiplyAffine(viewport, operation.transform)
    if (!transform.every(Number.isFinite)) continue
    context.setTransform(...transform)
    const paint = typeof operation.paint === "string"
      ? operation.paint : linearGradient(context, operation.paint, operation.path, transform)
    if (paint === undefined) continue
    // Canvas silently keeps the previous style if a solid color is invalid.
    if (typeof paint === "string") colorChannels(paint)
    const path = canvasPath(operation.path)
    if ("stroke" in operation) {
      const { width, cap, join, miterLimit, dash, dashOffset } = operation.stroke
      context.lineWidth = width
      context.lineCap = cap
      context.lineJoin = join
      context.miterLimit = miterLimit
      context.setLineDash(dash ? [...dash] : [])
      context.lineDashOffset = dashOffset
      context.strokeStyle = paint
      context.stroke(path)
    } else {
      context.fillStyle = paint
      context.fill(path, operation.rule)
    }
  }
}
