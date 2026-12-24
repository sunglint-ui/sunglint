import type { NativeFontSpec } from "../gpu/addon"

const units: Record<string, number> = {
  px: 1, pt: 4 / 3, pc: 16, in: 96, cm: 96 / 2.54, mm: 96 / 25.4, q: 96 / 101.6,
  em: 10, rem: 16, ex: 5, ch: 5, "%": .1,
}
const sizes: Record<string, number> = {
  "xx-small": 9, "x-small": 10, small: 13, medium: 16, large: 18, "x-large": 24, "xx-large": 32,
  "xxx-large": 48, smaller: 8, larger: 12,
}
const stretches = [
  "ultra-condensed", "extra-condensed", "condensed", "semi-condensed", "normal",
  "semi-expanded", "expanded", "extra-expanded", "ultra-expanded",
]
const fontSize = /(?:^|\s)(?:(\d+(?:\.\d*)?|\.\d+)(px|pt|pc|in|cm|mm|q|em|rem|ex|ch|%)|(xx-small|x-small|small|medium|large|x-large|xx-large|xxx-large|smaller|larger)|0)(?:\s*\/\s*[\w.+%-]+)?\s+(.+)$/i
const familyToken = /(?:[^"',]|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')+/g

export const defaultNativeFont = "10px sans-serif"

export function parseNativeFont(value: string): Omit<NativeFontSpec, "locale"> | undefined {
  const font = value.trim()
  const match = fontSize.exec(font)
  if (!match) return
  const size = match[3] ? sizes[match[3].toLowerCase()] :
    match[1] ? Number(match[1]) * units[match[2].toLowerCase()] : 0
  if (!Number.isFinite(size)) return
  const families = (match[4].match(familyToken) ?? []).map(raw => {
    const name = raw.trim()
    const first = name[0]
    return first === '"' || first === "'" ? name.slice(1, -1).replace(/\\(.)/g, "$1") : name
  }).filter(Boolean)
  if (!families.length) return

  let style: NativeFontSpec["style"] = "normal"
  let weight = 400
  let stretch = 5
  let smallCaps = false
  const descriptors = font.slice(0, match.index).trim().toLowerCase().split(/\s+/)
  for (const descriptor of descriptors) {
    if (!descriptor || descriptor === "normal") continue
    const width = stretches.indexOf(descriptor)
    if (descriptor === "italic" || descriptor === "oblique") style = descriptor
    else if (descriptor === "small-caps") smallCaps = true
    else if (descriptor === "bold" || descriptor === "bolder") weight = 700
    else if (descriptor === "lighter") weight = 100
    else if (/^\d+(?:\.\d+)?$/.test(descriptor) && Number(descriptor) >= 1 && Number(descriptor) <= 1000) {
      weight = Number(descriptor)
    } else if (width !== -1) stretch = width + 1
    else if (style !== "oblique" || !/^-?\d+(?:\.\d+)?(?:deg|grad|rad|turn)$/.test(descriptor)) return
  }
  return { families, size, weight, style, stretch, smallCaps }
}
