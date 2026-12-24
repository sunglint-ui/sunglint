import { dimension, type Bounds, type BoxRadius, type Point, type Size } from "../runtime/views"

export type CornerRadii = readonly [topLeft: number, topRight: number, bottomRight: number, bottomLeft: number]

export const zero: Readonly<Point> = { x: 0, y: 0 }
export const empty: Readonly<Bounds> = { x: 0, y: 0, width: 0, height: 0 }

export function boxRadii(radius: BoxRadius | undefined, { width, height }: Size): CornerRadii {
  if (typeof radius !== "object") {
    const value = Math.min(width / 2, height / 2, dimension(radius))
    return [value, value, value, value]
  }
  const topLeft = dimension(radius.topLeft)
  const topRight = dimension(radius.topRight)
  const bottomRight = dimension(radius.bottomRight)
  const bottomLeft = dimension(radius.bottomLeft)
  const fit = (span: number, sum: number) => sum > 0 ? span / sum : 1
  const scale = Math.min(
    1,
    fit(width, topLeft + topRight),
    fit(width, bottomLeft + bottomRight),
    fit(height, topLeft + bottomLeft),
    fit(height, topRight + bottomRight),
  )
  return [topLeft * scale, topRight * scale, bottomRight * scale, bottomLeft * scale]
}

export function insideCorners({ x, y }: Point, { width, height }: Size, radii: CornerRadii): boolean {
  const [tl, tr, br, bl] = radii
  const outside = (dx: number, dy: number, radius: number) => dx < radius && dy < radius &&
    (dx - radius) ** 2 + (dy - radius) ** 2 > radius ** 2
  return !(outside(x, y, tl) || outside(width - x, y, tr) ||
    outside(width - x, height - y, br) || outside(x, height - y, bl))
}

export function sameBox(a: Readonly<Bounds> | undefined, b: Readonly<Bounds> | undefined): boolean {
  return a === b || Boolean(a && b && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height)
}

/** Symmetric bounding-box envelope monoid (`undefined` is identity). Always returns a fresh `Bounds` when defined. */
export function envelopeBox(a: Readonly<Bounds> | undefined, b: Readonly<Bounds> | undefined): Bounds | undefined {
  if (!a) return b ? { x: b.x, y: b.y, width: b.width, height: b.height } : undefined
  if (!b) return { x: a.x, y: a.y, width: a.width, height: a.height }
  const x = Math.min(a.x, b.x)
  const y = Math.min(a.y, b.y)
  return {
    x,
    y,
    width: Math.max(a.x + a.width, b.x + b.width) - x,
    height: Math.max(a.y + a.height, b.y + b.height) - y,
  }
}

export function unionBox(a: Bounds | undefined, b: Bounds | undefined): Bounds | undefined {
  if (!b || b.width <= 0 || b.height <= 0) return a
  if (!a) return b
  const x = Math.min(a.x, b.x)
  const y = Math.min(a.y, b.y)
  return {
    x,
    y,
    width: Math.max(a.x + a.width, b.x + b.width) - x,
    height: Math.max(a.y + a.height, b.y + b.height) - y,
  }
}

export function contains(box: Bounds, point: Point): boolean {
  return point.x >= box.x && point.y >= box.y &&
    point.x < box.x + box.width && point.y < box.y + box.height
}

export function intersect(a: Bounds, b?: Bounds): Bounds {
  if (!b) return a
  const x = Math.max(a.x, b.x)
  const y = Math.max(a.y, b.y)
  return {
    x,
    y,
    width: Math.max(0, Math.min(a.x + a.width, b.x + b.width) - x),
    height: Math.max(0, Math.min(a.y + a.height, b.y + b.height) - y),
  }
}
