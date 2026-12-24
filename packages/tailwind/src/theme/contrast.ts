import { colorChannels, type Color } from "@sunglint/ui"

function toLinear(channel: number): number {
  return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
}

function luminanceFromRgb(r: number, g: number, b: number): number {
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b)
}

const hexByte = (value: number) => Math.round(Math.min(1, Math.max(0, value)) * 255).toString(16).padStart(2, "0")

/** WCAG relative luminance of an sRGB hex colour (ignoring alpha). */
export function relativeLuminance(color: Color): number {
  const [r, g, b] = colorChannels(color)
  return luminanceFromRgb(r, g, b)
}

/** Alpha-composite a foreground colour over an opaque background colour (source-over). */
export function compositeOver(foreground: Color, background: Color): Color {
  const [fr, fg, fb, fa] = colorChannels(foreground)
  if (fa >= 1) return foreground
  const [br, bg, bb] = colorChannels(background)
  const inv = 1 - fa
  return `#${hexByte(fr * fa + br * inv)}${hexByte(fg * fa + bg * inv)}${hexByte(fb * fa + bb * inv)}`
}

/**
 * WCAG contrast ratio between a foreground and background colour, from 1 to 21.
 * Translucent foregrounds are composited over `background` before measuring luminance.
 */
export function contrastRatio(foreground: Color, background: Color): number {
  const effective = compositeOver(foreground, background)
  const la = relativeLuminance(effective)
  const lb = relativeLuminance(background)
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}
