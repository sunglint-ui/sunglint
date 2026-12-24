import { colorChannels, type Color } from "@sunglint/ui"
import { scaleProfile, steps, type Step } from "./colors"

// OKLab and OKLCH conversions (Björn Ottosson), small enough that the theme needs no colour library at runtime.

type Lch = readonly [lightness: number, chroma: number, hue: number]

function toLinear(value: number): number {
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
}

function fromLinear(value: number): number {
  return value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055
}

export function toOklch(color: Color): Lch {
  const [sr, sg, sb] = colorChannels(color)
  const r = toLinear(sr), g = toLinear(sg), b = toLinear(sb)
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  const lightness = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s
  const bb = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
  const hue = (Math.atan2(bb, a) * 180) / Math.PI
  return [lightness, Math.hypot(a, bb), hue < 0 ? hue + 360 : hue]
}

function oklchToLinear([lightness, chroma, hue]: Lch): readonly [number, number, number] {
  const a = chroma * Math.cos((hue * Math.PI) / 180)
  const b = chroma * Math.sin((hue * Math.PI) / 180)
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ]
}

const inGamut = (channels: readonly number[]) => channels.every(value => value >= -1e-4 && value <= 1 + 1e-4)
const hex = (value: number) => Math.round(Math.min(1, Math.max(0, fromLinear(value))) * 255).toString(16).padStart(2, "0")

/** An oklch colour as sRGB hex. Out-of-gamut colours keep their lightness and hue and lose chroma until they fit. */
export function fromOklch(color: Lch): Color {
  let channels = oklchToLinear(color)
  if (!inGamut(channels)) {
    let low = 0, high = color[1]
    for (let i = 0; i < 24; i++) {
      const mid = (low + high) / 2
      if (inGamut(oklchToLinear([color[0], mid, color[2]]))) low = mid
      else high = mid
    }
    channels = oklchToLinear([color[0], low, color[2]])
  }
  return `#${hex(channels[0])}${hex(channels[1])}${hex(channels[2])}`
}

const stepIndex = (step: Step) => steps.indexOf(step)

/**
 * Eleven steps from the colours given. Given steps keep their value; the rest follow Tailwind's average lightness and
 * chroma curve, anchored on the given step nearest 500 and keeping its hue.
 */
export function generateScale(given: Color | Partial<Readonly<Record<Step, Color>>>): readonly Color[] {
  const known: Partial<Record<Step, Color>> = typeof given === "string" ? { 500: given } : given
  const anchorStep = steps.filter(step => known[step] !== undefined)
    .sort((a, b) => Math.abs(a - 500) - Math.abs(b - 500))[0]
  if (anchorStep === undefined) throw new Error("A custom colour scale needs at least one step.")
  const [anchorLightness, anchorChroma, hue] = toOklch(known[anchorStep]!)
  const { lightness: curve, chroma: chromaCurve } = scaleProfile
  const anchor = stepIndex(anchorStep)
  const lightest = curve[0], darkest = curve[curve.length - 1]
  return steps.map((step, index) => {
    const value = known[step]
    if (value !== undefined) return value
    // Remap the curve so the anchor lands on its own lightness and the ends stay at Tailwind's ends.
    let lightness: number
    if (index < anchor) {
      const t = (curve[index] - curve[anchor]) / (lightest - curve[anchor])
      lightness = anchorLightness + t * (lightest - anchorLightness)
    } else {
      const t = (curve[anchor] - curve[index]) / (curve[anchor] - darkest)
      lightness = anchorLightness - t * (anchorLightness - darkest)
    }
    const chroma = anchorChroma * (chromaCurve[index] / chromaCurve[anchor])
    return fromOklch([lightness, chroma, hue])
  })
}
