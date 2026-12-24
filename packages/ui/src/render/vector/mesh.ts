import type { Bounds, Point } from "../../runtime/views"
import { colorChannels } from "../color"
import { multiplyAffine, type Affine, type ResolvedGradient, type VectorDrawing, type VectorFillRule } from "./canvas"
import { contourBounds, flattenPath, strokePolygons } from "./geometry"
import { vectorVertexFloats } from "./shader"

export interface VectorMesh {
  /** Clip-space x and y followed by straight RGBA, six floats per vertex. */
  readonly vertices: Float32Array
  readonly indices: Uint32Array
}

type RGBA = ReturnType<typeof colorChannels>
type AddVertex = (x: number, y: number, color: RGBA) => number

interface Geometry {
  points: Float64Array
  indices: Uint32Array
}

/** Points are packed x/y pairs. Each end is the exclusive point offset of a contour. */
export type TessellateContours = (points: Float64Array, ends: Uint32Array, evenOdd: boolean) => Geometry

const identity: Affine = [1, 0, 0, 1, 0, 0]

function tessellate(polygons: readonly Point[][], rule: VectorFillRule, tessellateContours: TessellateContours): Geometry {
  const contours = polygons.filter(polygon => polygon.length >= 3 &&
    polygon.every(point => Number.isFinite(point.x) && Number.isFinite(point.y)))
  const ends = new Uint32Array(contours.length)
  let count = 0
  for (let i = 0; i < contours.length; i++) {
    count += contours[i].length
    if (count > 0xffff_ffff) throw new RangeError("Vector contours exceed the mesh index limit.")
    ends[i] = count
  }
  const points = new Float64Array(count * 2)
  let offset = 0
  for (const contour of contours) {
    for (const { x, y } of contour) {
      points[offset++] = x
      points[offset++] = y
    }
  }
  return tessellateContours(points, ends, rule === "evenodd")
}

function appendSolid({ points, indices }: Geometry, color: RGBA, vertex: AddVertex, output: number[]): void {
  if (color[3] === 0 || indices.length === 0) return
  const base = vertex(points[0], points[1], color)
  for (let i = 2; i < points.length; i += 2) vertex(points[i], points[i + 1], color)
  for (const index of indices) output.push(base + index)
}

interface Stop {
  offset: number
  color: RGBA
}

interface GradientPoint extends Point {
  t: number
}

function clipBand(points: readonly GradientPoint[], boundary: number, side: 1 | -1): GradientPoint[] {
  if (!points.length || !Number.isFinite(boundary)) return [...points]
  const result: GradientPoint[] = []
  let before = points[points.length - 1]
  let inside = side * (before.t - boundary) >= 0
  for (const point of points) {
    const nextInside = side * (point.t - boundary) >= 0
    if (inside !== nextInside) {
      const ratio = (boundary - before.t) / (point.t - before.t)
      result.push({ x: before.x + (point.x - before.x) * ratio, y: before.y + (point.y - before.y) * ratio, t: boundary })
    }
    if (nextInside) result.push(point)
    before = point
    inside = nextInside
  }
  return result
}

function stopColor(from: Stop, to: Stop, t: number): RGBA {
  if (from === to) return from.color
  const weight = Math.max(0, Math.min(1, (t - from.offset) / (to.offset - from.offset)))
  return [
    from.color[0] + (to.color[0] - from.color[0]) * weight,
    from.color[1] + (to.color[1] - from.color[1]) * weight,
    from.color[2] + (to.color[2] - from.color[2]) * weight,
    from.color[3] + (to.color[3] - from.color[3]) * weight,
  ]
}

function appendGradient(mesh: Geometry, gradient: ResolvedGradient, bounds: Bounds, vertex: AddVertex, output: number[]): void {
  const stops = gradient.stops.map(([offset, color]) => ({ offset, color: colorChannels(color) }))
  if (stops.length === 0 || mesh.indices.length === 0) return
  let transform = gradient.transform ?? identity
  if (gradient.units === "objectBoundingBox") {
    if (!(bounds.width > 0 && bounds.height > 0)) return
    transform = multiplyAffine([bounds.width, 0, 0, bounds.height, bounds.x, bounds.y], transform)
  }
  const [a, b, c, d, e, f] = transform
  const determinant = a * d - b * c
  if (!Number.isFinite(determinant) || determinant === 0) return
  const [x, y] = gradient.from
  const dx = gradient.to[0] - x, dy = gradient.to[1] - y
  const squared = dx * dx + dy * dy
  const last = stops[stops.length - 1]
  if (stops.length === 1 || squared === 0) {
    appendSolid(mesh, last.color, vertex, output)
    return
  }
  if (!Number.isFinite(squared)) return
  const points: GradientPoint[] = []
  for (let i = 0; i < mesh.points.length; i += 2) {
    const px = mesh.points[i] - e, py = mesh.points[i + 1] - f
    const gx = (d * px - c * py) / determinant
    const gy = (a * py - b * px) / determinant
    points.push({ x: mesh.points[i], y: mesh.points[i + 1], t: ((gx - x) * dx + (gy - y) * dy) / squared })
  }
  // Split triangles at stop boundaries. The shader can then interpolate straight RGBA.
  const bands = [{ start: -Infinity, end: stops[0].offset, from: stops[0], to: stops[0] }]
  for (let i = 1; i < stops.length; i++) {
    const from = stops[i - 1], to = stops[i]
    if (to.offset > from.offset) bands.push({ start: from.offset, end: to.offset, from, to })
  }
  bands.push({ start: last.offset, end: Infinity, from: last, to: last })
  for (let i = 0; i < mesh.indices.length; i += 3) {
    const triangle = [points[mesh.indices[i]], points[mesh.indices[i + 1]], points[mesh.indices[i + 2]]]
    const [p, q, r] = triangle
    const low = Math.min(p.t, q.t, r.t), high = Math.max(p.t, q.t, r.t)
    if (!Number.isFinite(low) || !Number.isFinite(high)) continue
    for (const { start, end, from, to } of bands) {
      if (high < start || low >= end) continue
      const clipped = clipBand(clipBand(triangle, start, 1), end, -1)
      if (clipped.length < 3) continue
      const first = clipped[0]
      const base = vertex(first.x, first.y, stopColor(from, to, first.t))
      for (let j = 1; j < clipped.length; j++) {
        const { x, y, t } = clipped[j]
        vertex(x, y, stopColor(from, to, t))
      }
      for (let j = 2; j < clipped.length; j++) output.push(base, base + j - 1, base + j)
    }
  }
}

export function triangulateVector(drawing: VectorDrawing, width: number, height: number, tessellateContours: TessellateContours): VectorMesh {
  const vertices: number[] = []
  const indices: number[] = []
  const viewport: Affine = [width / drawing.width, 0, 0, height / drawing.height, 0, 0]
  const clip: Affine = [2 / drawing.width, 0, 0, -2 / drawing.height, -1, 1]
  for (const operation of drawing.operations) {
    const pixels = multiplyAffine(viewport, operation.transform)
    const scale = Math.hypot(pixels[0], pixels[1], pixels[2], pixels[3])
    const transform = multiplyAffine(clip, operation.transform)
    if (!(scale > 0 && Number.isFinite(scale)) || !transform.every(Number.isFinite)) continue
    const tolerance = 0.2 / scale
    const contours = flattenPath(operation.path, tolerance)
    const geometry = "stroke" in operation
      ? tessellate(strokePolygons(contours, operation.stroke, tolerance), "nonzero", tessellateContours)
      : tessellate(contours.map(contour => contour.points), operation.rule, tessellateContours)
    const [a, b, c, d, e, f] = transform
    const vertex: AddVertex = (x, y, color) => {
      const index = vertices.length / vectorVertexFloats
      vertices.push(a * x + c * y + e, b * x + d * y + f, ...color)
      return index
    }
    if (typeof operation.paint === "string") appendSolid(geometry, colorChannels(operation.paint), vertex, indices)
    else appendGradient(geometry, operation.paint, contourBounds(contours), vertex, indices)
  }
  return { vertices: Float32Array.from(vertices), indices: Uint32Array.from(indices) }
}
