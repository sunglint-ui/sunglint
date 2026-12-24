import type { LayoutInterval } from "./protocol"

export interface ScaleZoomOptions {
  /** Optional outer data bounds `[min, max]` to clamp the zoomed domain into. */
  readonly bounds?: LayoutInterval
  /** Minimum allowed domain span (must be finite and `> 0`). */
  readonly minSpan?: number
  /** Maximum allowed domain span (must be finite and `> 0`). */
  readonly maxSpan?: number
}

/** Pure 1D linear coordinate projection between a data-space `domain` and a pixel/output `range`. */
export interface LinearScale {
  /** Data-space interval `[start, end]`. */
  readonly domain: LayoutInterval
  /** Output/pixel interval `[start, end]` (may be inverted, e.g. `[height, 0]` for Y-up charts). */
  readonly range: LayoutInterval
  /** Output pixels per 1 unit of domain (`0` when `domain` is degenerate). */
  readonly pixelsPerUnit: number
  /** Domain units per 1 output pixel (`0` when `range` is degenerate). */
  readonly unitsPerPixel: number
  /** Map a data value to an output/pixel coordinate. */
  toRange(value: number): number
  /** Map an output/pixel coordinate back to a data value. */
  toDomain(position: number): number
  /** Convert a signed data delta into a signed output/pixel delta. */
  spanToRange(delta: number): number
  /** Convert a signed output/pixel delta into a signed data delta. */
  spanToDomain(delta: number): number
  /** Return a new domain panned by dragging the content by `pixelDelta` pixels, optionally clamped to `bounds`. */
  panBy(pixelDelta: number, bounds?: LayoutInterval): LayoutInterval
  /** Return a new domain zoomed by `factor` (`> 1` zooms in, `< 1` zooms out) keeping `anchorPosition` fixed in range space. */
  zoomAt(factor: number, anchorPosition: number, options?: ScaleZoomOptions): LayoutInterval
}

function assertInterval(interval: LayoutInterval, name: string): LayoutInterval {
  if (!Number.isFinite(interval[0]) || !Number.isFinite(interval[1])) {
    throw new RangeError(`Scale ${name} endpoints must be finite.`)
  }
  return Object.freeze([interval[0], interval[1]] as const)
}

function assertPositive(value: number, name: string): number {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`Scale ${name} must be finite and positive.`)
  }
  return value
}

/** Clamp a 1D interval into `bounds` while preserving its span whenever possible. */
export function clampInterval(interval: LayoutInterval, bounds: LayoutInterval): LayoutInterval {
  const [a, b] = assertInterval(interval, "interval")
  const [b0, b1] = assertInterval(bounds, "bounds")
  const bLo = Math.min(b0, b1)
  const bHi = Math.max(b0, b1)
  const ascending = b >= a
  let lo = ascending ? a : b
  let hi = ascending ? b : a
  const span = hi - lo
  const boundsSpan = bHi - bLo
  if (span >= boundsSpan) {
    return ascending ? [bLo, bHi] : [bHi, bLo]
  }
  if (lo < bLo) {
    lo = bLo
    hi = bLo + span
  } else if (hi > bHi) {
    hi = bHi
    lo = bHi - span
  }
  return ascending ? [lo, hi] : [hi, lo]
}

/** Shift a 1D domain by `delta` data units, optionally clamping into `bounds` while preserving span. */
export function panInterval(domain: LayoutInterval, delta: number, bounds?: LayoutInterval): LayoutInterval {
  const [d0, d1] = assertInterval(domain, "domain")
  if (!Number.isFinite(delta)) throw new RangeError("Scale pan delta must be finite.")
  const shifted: LayoutInterval = [d0 + delta, d1 + delta]
  return bounds ? clampInterval(shifted, bounds) : shifted
}

/** Zoom a 1D domain by `factor` (`> 1` zooms in, `< 1` zooms out) around `anchorValue` in data space. */
export function zoomInterval(
  domain: LayoutInterval,
  factor: number,
  anchorValue: number,
  options?: ScaleZoomOptions,
): LayoutInterval {
  const [d0, d1] = assertInterval(domain, "domain")
  assertPositive(factor, "zoom factor")
  if (!Number.isFinite(anchorValue)) throw new RangeError("Scale zoom anchor must be finite.")
  const span = d1 - d0
  if (span === 0) return [d0, d1]
  const sign = span > 0 ? 1 : -1
  let nextAbsSpan = Math.abs(span) / factor
  if (options?.maxSpan !== undefined) {
    nextAbsSpan = Math.min(nextAbsSpan, assertPositive(options.maxSpan, "maxSpan"))
  }
  if (options?.minSpan !== undefined) {
    nextAbsSpan = Math.max(nextAbsSpan, assertPositive(options.minSpan, "minSpan"))
  }
  const bounds = options?.bounds ? assertInterval(options.bounds, "bounds") : undefined
  if (bounds) {
    const boundsSpan = Math.abs(bounds[1] - bounds[0])
    if (boundsSpan > 0 && nextAbsSpan > boundsSpan) nextAbsSpan = boundsSpan
  }
  const t = (anchorValue - d0) / span
  const nextSpan = sign * nextAbsSpan
  const next0 = anchorValue - t * nextSpan
  const next: LayoutInterval = [next0, next0 + nextSpan]
  return bounds ? clampInterval(next, bounds) : next
}

/** Create a pure 1D linear projection shared across layout, canvas drawing, ticks, zoom, and hit-testing. */
export function createLinearScale(domain: LayoutInterval, range: LayoutInterval): LinearScale {
  const frozenDomain = assertInterval(domain, "domain")
  const frozenRange = assertInterval(range, "range")
  const [d0, d1] = frozenDomain
  const [r0, r1] = frozenRange
  const dSpan = d1 - d0
  const rSpan = r1 - r0
  const pixelsPerUnit = dSpan === 0 ? 0 : rSpan / dSpan
  const unitsPerPixel = rSpan === 0 ? 0 : dSpan / rSpan

  const toRange = (value: number): number => (dSpan === 0 ? r0 : r0 + (value - d0) * pixelsPerUnit)
  const toDomain = (position: number): number => (rSpan === 0 ? d0 : d0 + (position - r0) * unitsPerPixel)

  return Object.freeze({
    domain: frozenDomain,
    range: frozenRange,
    pixelsPerUnit,
    unitsPerPixel,
    toRange,
    toDomain,
    spanToRange: (delta: number) => delta * pixelsPerUnit,
    spanToDomain: (delta: number) => delta * unitsPerPixel,
    panBy(pixelDelta: number, bounds?: LayoutInterval): LayoutInterval {
      if (!Number.isFinite(pixelDelta)) throw new RangeError("Scale pan delta must be finite.")
      if (rSpan === 0) return [d0, d1]
      return panInterval(frozenDomain, -pixelDelta * unitsPerPixel, bounds)
    },
    zoomAt(factor: number, anchorPosition: number, options?: ScaleZoomOptions): LayoutInterval {
      assertPositive(factor, "zoom factor")
      if (!Number.isFinite(anchorPosition)) throw new RangeError("Scale zoom anchor must be finite.")
      if (rSpan === 0 || dSpan === 0) return [d0, d1]
      return zoomInterval(frozenDomain, factor, toDomain(anchorPosition), options)
    },
  })
}
