export type Color = `#${string}`

declare const rawBrand: unique symbol
/** A hex colour that bypasses the theme. Create one with `rawColor`. */
export type RawColor = Color & { readonly [rawBrand]: true }

/**
 * Mark a hex colour as deliberately outside the theme, such as terminal output or a user's chosen colour. It only
 * marks the type, so it is free in a render or per-cell path; an invalid hex throws where it is painted.
 */
export function rawColor(color: Color): RawColor {
  return color as RawColor
}

/** Pass an already-resolved hex colour back into a paint slot. Internal; apps use `rawColor`. */
export function resolvedPaint(color: Color): RawColor {
  return color as RawColor
}

const hexBytes: readonly string[] = Array.from({ length: 256 }, (_, value) => value.toString(16).padStart(2, "0"))
const colorChannelCache = new Map<Color, readonly [number, number, number, number]>()
const colorPackedCache = new Map<Color, number>()
const maxColorCacheSize = 2048

function hexDigit(code: number): number {
  if (code >= 48 && code <= 57) return code - 48
  if (code >= 65 && code <= 70) return code - 55
  if (code >= 97 && code <= 102) return code - 87
  return -1
}

function parseColorChannels(color: Color): readonly [number, number, number, number] {
  const cached = colorChannelCache.get(color)
  if (cached) return cached
  const len = color.length
  if (len === 0 || color.charCodeAt(0) !== 35) throw new Error(`Invalid hex color: ${color}`)
  let r: number, g: number, b: number, a = 255
  if (len === 7 || len === 9) {
    const r1 = hexDigit(color.charCodeAt(1)), r2 = hexDigit(color.charCodeAt(2))
    const g1 = hexDigit(color.charCodeAt(3)), g2 = hexDigit(color.charCodeAt(4))
    const b1 = hexDigit(color.charCodeAt(5)), b2 = hexDigit(color.charCodeAt(6))
    if ((r1 | r2 | g1 | g2 | b1 | b2) < 0) throw new Error(`Invalid hex color: ${color}`)
    r = (r1 << 4) | r2
    g = (g1 << 4) | g2
    b = (b1 << 4) | b2
    if (len === 9) {
      const a1 = hexDigit(color.charCodeAt(7)), a2 = hexDigit(color.charCodeAt(8))
      if ((a1 | a2) < 0) throw new Error(`Invalid hex color: ${color}`)
      a = (a1 << 4) | a2
    }
  } else if (len === 4 || len === 5) {
    const r1 = hexDigit(color.charCodeAt(1))
    const g1 = hexDigit(color.charCodeAt(2))
    const b1 = hexDigit(color.charCodeAt(3))
    if ((r1 | g1 | b1) < 0) throw new Error(`Invalid hex color: ${color}`)
    r = (r1 << 4) | r1
    g = (g1 << 4) | g1
    b = (b1 << 4) | b1
    if (len === 5) {
      const a1 = hexDigit(color.charCodeAt(4))
      if (a1 < 0) throw new Error(`Invalid hex color: ${color}`)
      a = (a1 << 4) | a1
    }
  } else {
    throw new Error(`Invalid hex color: ${color}`)
  }
  // A Float64Array always stores doubles. A plain array literal would start as an integer array when the first colour
  // parsed has whole channels (white or black, as building a theme does), and the paint path that reads channels then
  // runs about 8% slower for the life of the process.
  const channels = Float64Array.of(r / 255, g / 255, b / 255, a / 255) as unknown as readonly [number, number, number, number]
  if (colorChannelCache.size >= maxColorCacheSize) {
    colorChannelCache.clear()
    colorPackedCache.clear()
  }
  colorChannelCache.set(color, channels)
  colorPackedCache.set(color, (r | (g << 8) | (b << 16) | (a << 24)) >>> 0)
  return channels
}

export function formatHexColor(r: number, g: number, b: number, a: number): Color {
  return `#${hexBytes[Math.round(r * 255)]}${hexBytes[Math.round(g * 255)]}${hexBytes[Math.round(b * 255)]}${hexBytes[Math.round(a * 255)]}`
}

/** Fast read-only cached RGBA channels in [0, 1]. Do not mutate the returned tuple. */
export function readColorChannels(color: Color): readonly [number, number, number, number] {
  return parseColorChannels(color)
}

export function colorChannels(color: Color): [number, number, number, number] {
  const [r, g, b, a] = parseColorChannels(color)
  return [r, g, b, a]
}

/** A colour with its alpha multiplied by `factor`, from 0 to 1. */
export function withAlpha(color: Color, factor: number): RawColor {
  if (factor >= 1) return color as RawColor
  const [r, g, b, a] = parseColorChannels(color)
  return formatHexColor(r, g, b, a * Math.max(0, factor)) as RawColor
}

/** Mix two resolved colours. The result can be painted directly. */
export function mixColors(from: Color, to: Color, amount: number): RawColor {
  if (amount <= 0 || Number.isNaN(amount)) return from as RawColor
  if (amount >= 1) return to as RawColor
  const start = parseColorChannels(from)
  const end = parseColorChannels(to)
  return <RawColor>formatHexColor(
    start[0] + (end[0] - start[0]) * amount,
    start[1] + (end[1] - start[1]) * amount,
    start[2] + (end[2] - start[2]) * amount,
    start[3] + (end[3] - start[3]) * amount,
  )
}

let lastPackedColor: Color | undefined
let lastPackedValue = 0

/** Pack a hex color into a little-endian RGBA8 `u32` matching WGSL `unpack4x8unorm`. */
export function packColorU32(color: Color): number {
  if (color === lastPackedColor) return lastPackedValue
  let packed = colorPackedCache.get(color)
  if (packed === undefined) {
    parseColorChannels(color)
    packed = colorPackedCache.get(color)!
  }
  lastPackedColor = color
  return lastPackedValue = packed
}
