import type { Bounds, Point } from "../runtime/views"
import type { Affine } from "./vector/canvas"

export const identityAffine: Affine = [1, 0, 0, 1, 0, 0]

export function sameAffine(a: Readonly<Affine> | undefined, b: Readonly<Affine> | undefined): boolean {
  return a === b || Boolean(a && b && a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && a[3] === b[3] && a[4] === b[4] && a[5] === b[5])
}

export function transformPoint([a, b, c, d, e, f]: Affine, { x, y }: Point): Point {
  return { x: a * x + c * y + e, y: b * x + d * y + f }
}

export function inverseAffine([a, b, c, d, e, f]: Affine): Affine | undefined {
  const determinant = a * d - b * c
  if (determinant === 0 || !Number.isFinite(determinant)) return
  const inverse: Affine = [d / determinant, -b / determinant, -c / determinant, a / determinant,
    (c * f - d * e) / determinant, (b * e - a * f) / determinant]
  return inverse.every(Number.isFinite) ? inverse : undefined
}

export function transformBounds(matrix: Affine, { x, y, width, height }: Bounds): Bounds {
  if (matrix[0] === 1 && matrix[1] === 0 && matrix[2] === 0 && matrix[3] === 1) {
    return { x: x + matrix[4], y: y + matrix[5], width, height }
  }
  const origin = transformPoint(matrix, { x, y })
  const widthX = matrix[0] * width
  const widthY = matrix[1] * width
  const heightX = matrix[2] * height
  const heightY = matrix[3] * height
  return {
    x: origin.x + Math.min(0, widthX) + Math.min(0, heightX),
    y: origin.y + Math.min(0, widthY) + Math.min(0, heightY),
    width: Math.abs(widthX) + Math.abs(heightX),
    height: Math.abs(widthY) + Math.abs(heightY),
  }
}
