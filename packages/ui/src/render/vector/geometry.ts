import type { Bounds, Point } from "../../runtime/views"
import type { PathCommand, ResolvedVectorStroke } from "./canvas"

interface Contour {
  points: Point[]
  closed: boolean
}

function midpoint(a: Point, b: Point): Point {
  return { x: a.x / 2 + b.x / 2, y: a.y / 2 + b.y / 2 }
}

function samePoint(a: Point, b: Point): boolean {
  return a.x === b.x && a.y === b.y
}

function appendPoint(points: Point[], point: Point): void {
  if (!samePoint(points[points.length - 1], point)) points.push(point)
}

function cubic(points: Point[], a: Point, b: Point, c: Point, d: Point, tolerance: number, depth = 0): void {
  const bx = b.x - (a.x * (2 / 3) + d.x / 3)
  const by = b.y - (a.y * (2 / 3) + d.y / 3)
  const cx = c.x - (d.x * (2 / 3) + a.x / 3)
  const cy = c.y - (d.y * (2 / 3) + a.y / 3)
  if (depth === 11 || (Math.hypot(bx, by) <= tolerance && Math.hypot(cx, cy) <= tolerance)) {
    appendPoint(points, d)
    return
  }
  const ab = midpoint(a, b), bc = midpoint(b, c), cd = midpoint(c, d)
  const left = midpoint(ab, bc), right = midpoint(bc, cd)
  const center = midpoint(left, right)
  cubic(points, a, ab, left, center, tolerance, depth + 1)
  cubic(points, center, right, cd, d, tolerance, depth + 1)
}

export function flattenPath(path: readonly PathCommand[], tolerance: number): Contour[] {
  const contours: Contour[] = []
  let contour: Contour | undefined
  let cursor: Point | undefined
  for (const command of path) {
    const verb = command[0]
    if (verb === "Z") {
      if (contour) {
        contour.closed = true
        cursor = contour.points[0]
        contour = undefined
      }
      continue
    }
    const end = verb === "C" ? { x: command[5], y: command[6] }
      : verb === "Q" ? { x: command[3], y: command[4] } : { x: command[1], y: command[2] }
    if (verb === "M" || !cursor) {
      cursor = end
      contour = undefined
      continue
    }
    if (!contour) {
      contour = { points: [cursor], closed: false }
      contours.push(contour)
    }
    const { points } = contour
    if (verb === "C") {
      cubic(points, cursor, { x: command[1], y: command[2] }, { x: command[3], y: command[4] }, end, tolerance)
    } else if (verb === "Q") {
      const cx = command[1] * (2 / 3)
      const cy = command[2] * (2 / 3)
      cubic(points, cursor, { x: cursor.x / 3 + cx, y: cursor.y / 3 + cy },
        { x: end.x / 3 + cx, y: end.y / 3 + cy }, end, tolerance)
    } else {
      appendPoint(points, end)
    }
    cursor = end
  }
  return contours
}

export function contourBounds(contours: readonly Contour[]): Bounds {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity
  for (const { points } of contours) {
    for (const { x, y } of points) {
      left = Math.min(left, x)
      top = Math.min(top, y)
      right = Math.max(right, x)
      bottom = Math.max(bottom, y)
    }
  }
  return { x: left, y: top, width: right - left, height: bottom - top }
}

export function pathBounds(path: readonly PathCommand[], tolerance: number): Bounds {
  return contourBounds(flattenPath(path, tolerance))
}

function translate({ x, y }: Point, dx: number, dy: number): Point {
  return { x: x + dx, y: y + dy }
}

function dashContours(contours: readonly Contour[], dash: readonly number[], offset: number): Contour[] {
  const period = dash.reduce((sum, len) => sum + len, 0)
  if (!(period > 0)) return [...contours]
  const startOffset = ((offset % period) + period) % period
  const result: Contour[] = []
  for (const { points, closed } of contours) {
    if (points.length < 2) continue
    const segments = closed ? points.length : points.length - 1
    let patternIndex = 0
    let remaining = dash[0]
    let skip = startOffset
    while (skip >= remaining) {
      skip -= remaining
      patternIndex = (patternIndex + 1) % dash.length
      remaining = dash[patternIndex]
    }
    remaining -= skip
    let drawing = (patternIndex & 1) === 0
    let current: Point[] | undefined = drawing ? [points[0]] : undefined
    for (let s = 0; s < segments; s++) {
      const a = points[s]
      const b = points[(s + 1) % points.length]
      const dx = b.x - a.x, dy = b.y - a.y
      let segLen = Math.hypot(dx, dy)
      if (!(segLen > 1e-10)) continue
      let cx = a.x, cy = a.y
      const ux = dx / segLen, uy = dy / segLen
      while (segLen > 1e-10) {
        const step = Math.min(segLen, remaining)
        cx += ux * step
        cy += uy * step
        segLen -= step
        remaining -= step
        if (drawing) {
          current ??= [{ x: cx - ux * step, y: cy - uy * step }]
          current.push({ x: cx, y: cy })
        }
        if (remaining <= 1e-10) {
          if (drawing && current && current.length >= 2) result.push({ points: current, closed: false })
          current = undefined
          patternIndex = (patternIndex + 1) % dash.length
          remaining = dash[patternIndex]
          drawing = (patternIndex & 1) === 0
          if (drawing) current = [{ x: cx, y: cy }]
        }
      }
    }
    if (drawing && current && current.length >= 2) result.push({ points: current, closed: false })
  }
  return result
}

export function strokePolygons(contours: readonly Contour[], stroke: ResolvedVectorStroke, tolerance: number): Point[][] {
  const { width, join, cap, miterLimit, dash, dashOffset } = stroke
  const source = dash ? dashContours(contours, dash, dashOffset) : contours
  const polygons: Point[][] = []
  const radius = width / 2
  const steps = Math.min(256, Math.max(8, Math.ceil(Math.PI / Math.acos(1 - Math.min(1, tolerance / radius)))))
  function disc(center: Point): void {
    const points: Point[] = []
    for (let index = 0; index < steps; index++) {
      const angle = index * (2 * Math.PI / steps)
      points.push(translate(center, Math.cos(angle) * radius, Math.sin(angle) * radius))
    }
    polygons.push(points)
  }

  for (const { points, closed } of source) {
    if (closed && points.length > 1 && samePoint(points[0], points[points.length - 1])) points.pop()
    if (points.length === 1) {
      const point = points[0]
      if (!closed && cap === "round") disc(point)
      if (!closed && cap === "square") {
        polygons.push([
          translate(point, -radius, -radius), translate(point, radius, -radius),
          translate(point, radius, radius), translate(point, -radius, radius),
        ])
      }
      continue
    }
    const count = points.length - (closed ? 0 : 1)
    const directions: Point[] = []
    for (let index = 0; index < count; index++) {
      const a = points[index]
      const b = points[(index + 1) % points.length]
      const length = Math.hypot(b.x - a.x, b.y - a.y)
      const dx = (b.x - a.x) / length, dy = (b.y - a.y) / length
      directions.push({ x: dx, y: dy })
      const nx = -dy * radius, ny = dx * radius
      const start = !closed && cap === "square" && index === 0 ? translate(a, -dx * radius, -dy * radius) : a
      const end = !closed && cap === "square" && index === count - 1 ? translate(b, dx * radius, dy * radius) : b
      polygons.push([translate(start, -nx, -ny), translate(end, -nx, -ny), translate(end, nx, ny), translate(start, nx, ny)])
    }
    for (let index = closed ? 0 : 1; index < count; index++) {
      const point = points[index]
      const a = directions[(index + count - 1) % count]
      const b = directions[index]
      const turn = a.x * b.y - a.y * b.x
      const dot = a.x * b.x + a.y * b.y
      if (join === "round") {
        if (Math.abs(turn) > 1e-10 || dot < 0) disc(point)
        continue
      }
      if (Math.abs(turn) <= 1e-10) continue
      const side = turn > 0 ? -radius : radius
      const outer = [point, translate(point, -a.y * side, a.x * side)]
      if (join === "miter" && 1 + dot > 1e-10) {
        const mx = -(a.y + b.y) * side / (1 + dot)
        const my = (a.x + b.x) * side / (1 + dot)
        if (Math.hypot(mx, my) <= miterLimit * radius) outer.push(translate(point, mx, my))
      }
      outer.push(translate(point, -b.y * side, b.x * side))
      polygons.push(turn > 0 ? outer : outer.reverse())
    }
    if (!closed && cap === "round") {
      disc(points[0])
      disc(points[points.length - 1])
    }
  }
  return polygons
}
