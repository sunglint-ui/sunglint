import { withAlpha, type Color, type RawColor } from "./color"

export type { Color, RawColor } from "./color"
export { colorChannels, formatHexColor, mixColors, rawColor, readColorChannels, resolvedPaint, withAlpha } from "./color"

export type ThemeMode = "light" | "dark"

/**
 * The colour names a theme defines. `@sunglint/ui` itself only paints with these seven; a design system such as
 * `@sunglint/tailwind` adds its scales and roles by augmenting this interface:
 *
 *     declare module "@sunglint/ui" { interface ThemeColorNames { "brand-500": true } }
 */
export interface ThemeColorNames {
  background: true
  border: true
  text: true
  accent: true
  selection: true
  highlight: true
  backdrop: true
}

/** A name that resolves against the theme: a declared colour name or an app colour such as "--status-online". */
export type ThemeColor = (keyof ThemeColorNames & string) | `--${string}`

/**
 * A colour a view can paint with: a theme name, a theme name at a percentage alpha (`"text/50"`), `"transparent"`, or
 * an explicit `rawColor("#…")` for data colours that the theme cannot know about.
 */
export type PaintColor = ThemeColor | `${ThemeColor}/${number}` | "transparent" | RawColor

/**
 * What the renderer needs from a theme: light or dark, and every colour name resolved to hex. A design system builds
 * this table; `@sunglint/tailwind`'s `createTheme` builds it from colour scales and semantic roles.
 */
export interface Theme {
  readonly mode: ThemeMode
  /** Every colour name the theme defines, resolved to hex. */
  readonly colors: Readonly<Record<string, Color>>
  /** Motion preferences. When `reduce` is true, declarative transitions collapse to immediate changes. */
  readonly motion?: Readonly<{ readonly reduce?: boolean }>
}

/**
 * The theme a scene uses when its host passes none: the seven names `@sunglint/ui` paints with, in dark mode. Hosts
 * normally pass a full theme from a design system such as `@sunglint/tailwind`.
 */
export const fallbackTheme: Theme = Object.freeze({
  mode: "dark",
  colors: Object.freeze({
    background: "#09090b",
    border: "#27272a",
    text: "#fafafa",
    accent: "#2b7fff",
    selection: "#1c398e",
    highlight: "#162456",
    backdrop: "#0000008c",
  }),
})

/** Split a paint name into its colour name and alpha: `"green/12"` is green at 0.12. Undefined for a bad suffix. */
export function parseColorName(name: string): { readonly name: string; readonly alpha: number } | undefined {
  const slash = name.lastIndexOf("/")
  if (slash < 0) return { name, alpha: 1 }
  const suffix = name.slice(slash + 1)
  const percent = Number(suffix)
  if (suffix.trim() === "" || !(percent >= 0 && percent <= 100)) return undefined
  return { name: name.slice(0, slash), alpha: percent / 100 }
}

/** Fixed paints need neither a palette lookup nor a subscription. */
export function constantPaintColor(color: PaintColor): RawColor | undefined {
  if (color.charCodeAt(0) === 35) return color as RawColor
  if (color === "transparent") return "#00000000" as RawColor
}

const palettes = new WeakMap<Theme["colors"], Map<PaintColor, RawColor>>()

export function resolveThemeColor(theme: Theme, color: PaintColor): RawColor {
  const fixed = constantPaintColor(color)
  if (fixed !== undefined) return fixed
  const colors = theme.colors
  let cache = palettes.get(colors)
  if (!cache) palettes.set(colors, cache = new Map())
  const cached = cache.get(color)
  if (cached !== undefined) return cached
  const target = parseColorName(color)
  const base = target && colors[target.name]
  if (!target || base === undefined) throw new Error("Unknown theme color: " + color)
  const resolved = withAlpha(base, target.alpha)
  cache.set(color, resolved)
  return resolved
}
