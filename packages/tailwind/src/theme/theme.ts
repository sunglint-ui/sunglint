import {
  colorChannels, parseColorName, withAlpha, type BoxShadow, type Color, type RawColor, type SpringOptions, type Theme, type ThemeMode,
} from "@sunglint/ui"
import { chromaticFamilies, grayFamilies, steps, tailwindColors, type Step, type TailwindFamily } from "./colors"
import { contrastRatio, relativeLuminance } from "./contrast"
import { familySlots, roles, type FamilySlot, type Role } from "./roles"
import { generateScale } from "./scale"

export { roles, type Role } from "./roles"

export interface ThemeTypography {
  /** Font family list for interface text. */
  readonly family?: string
  /** Font family list for code and keyboard keys. */
  readonly monoFamily?: string
  /** Multiplies every font size and line height. Defaults to 1. */
  readonly scale?: number
}

export type ThemeRadiusStep = "sm" | "md" | "lg" | "xl"

/** `thumb` is for the small raised knobs of switches, sliders and segmented controls. */
export type ShadowLevel = "sm" | "md" | "lg" | "thumb"

export interface ThemeMotion {
  /** Replace transitions and loops with immediate changes. */
  readonly reduce?: boolean
  /** Duration of short transitions. Defaults to 50 ms for slider clicks and 100 ms for other controls. */
  readonly fastMs?: number
  /** Duration of most transitions. Defaults to 180 ms. */
  readonly normalMs?: number
  /** Spring for panels that move in and out. */
  readonly spring?: SpringOptions
}

export { defaultFontFamily, defaultMonoFamily } from "./fonts"

/** A step of a family: Tailwind's (`"red-500"`), a custom one, or the theme's `accent-*` and `base-*` aliases. */
export type FamilyColor = `${string}-${Step}`
/** A colour a link may point at: a family step, a role, white or black, optionally with an alpha (`"green-100/50"`). */
export type ColorLink = string

/** A custom colour family: one colour (used as the 500 step) or some of its steps. The rest are generated. */
export type CustomScale = Color | Partial<Readonly<Record<Step, Color>>>

/** Every built-in semantic role resolved to a paintable `RawColor`, plus scale steps and `--*` app colours. */
export type ThemeColorMap = Readonly<Record<Role, RawColor>> & Readonly<Record<string, RawColor>>

/** What a designer writes. Everything else follows from these choices by framework rules. */
export interface ThemeConfig {
  /** The grey family behind background, surfaces, borders and text. Defaults to "zinc". */
  readonly base?: string
  /** The family behind the accent, selection and focus. Defaults to "blue". */
  readonly accent?: string
  readonly danger?: string
  readonly success?: string
  readonly warning?: string
  /** Mirror numbered colour families in dark mode. Semantic roles and the base and accent aliases follow the mode. */
  readonly mirrorScales?: boolean
  /** Custom families, usable like Tailwind's: `brand: "#b4541a"` gives `brand-50` to `brand-950`. */
  readonly scales?: Readonly<Record<string, CustomScale>>
  /** Re-point a role or define an app colour (`--diff-add`), as a link to a family step/role or a direct hex colour. */
  readonly links?: Readonly<Record<string, ColorLink>>
  readonly typography?: ThemeTypography
  /** A base radius (default 8) from which sm, md and xl derive, or explicit steps. */
  readonly radius?: number | Partial<Readonly<Record<ThemeRadiusStep, number>>>
  readonly shadows?: Partial<Readonly<Record<"sm" | "md" | "lg" | "thumb", BoxShadow | readonly BoxShadow[]>>>
  readonly motion?: ThemeMotion
}

/** A theme built by `createTheme`: the renderer's colour table plus the design tokens and the config it came from. */
export interface DesignTheme extends Theme {
  readonly colors: ThemeColorMap
  readonly config: ThemeConfig
  readonly typography?: ThemeTypography
  readonly radius?: ThemeConfig["radius"]
  readonly shadows?: ThemeConfig["shadows"]
  readonly motion?: ThemeMotion
}

type Slot = FamilySlot

/** Hover and pressed tones of a solid fill: derived from the fill itself, so linked and custom colours keep theirs. */
const stateFills = {
  accentHover: ["accent", "onAccent", 0.15], accentActive: ["accent", "onAccent", 0.28],
  dangerHover: ["danger", "onDanger", 0.15], dangerActive: ["danger", "onDanger", 0.28],
} as const
type StateFill = keyof typeof stateFills
/** A role's source: a family slot or Tailwind family at a step (optionally with alpha), white or black, or a fixed alpha of white/black. */
type Source =
  | readonly [Slot | TailwindFamily, Step]
  | readonly [Slot | TailwindFamily, Step, number]
  | "white"
  | "black"
  | readonly ["black" | "white", number]

const roleSources: Readonly<Record<ThemeMode, Readonly<Record<Exclude<Role, "onAccent" | "onDanger" | "indicatorText" | StateFill>, Source>>>> = {
  light: {
    background: ["base", 50], surface: "white", panel: ["base", 100],
    border: ["base", 200], controlBorder: ["base", 300],
    disabledText: ["base", 400], mutedText: ["base", 500], text: ["base", 900],
    control: "white", track: ["base", 300], trackHover: ["base", 400], thumb: "white",
    accent: ["accent", 600], focusRing: ["accent", 500], highlight: ["accent", 50],
    selection: ["accent", 100], onSelection: ["accent", 800],
    indicator: "white", indicatorBorder: ["base", 300],
    danger: ["danger", 600], success: ["success", 600], warning: ["warning", 600],
    backdrop: ["black", 0.3], shadow: "black",
    codeKeyword: ["violet", 600], codeString: ["green", 700], codeNumber: ["orange", 600], codeTag: ["cyan", 700],
    codeComment: ["base", 400],
    s0: "white", s1: ["base", 50], s2: ["base", 100], s3: ["base", 200], s4: ["base", 300],
    s5: ["base", 400], s6: ["base", 500], s7: ["base", 600], s8: ["base", 800], s9: ["base", 900],
    stateHover: ["black", 0.05], stateActive: ["black", 0.11],
    glassTint: ["white", 0.18], glassBorder: ["white", 0.24],
  },
  dark: {
    background: ["base", 950], surface: ["base", 900], panel: ["base", 800],
    border: ["base", 800], controlBorder: ["base", 700],
    disabledText: ["base", 500], mutedText: ["base", 400], text: ["base", 50],
    control: ["base", 900], track: ["base", 700], trackHover: ["base", 600], thumb: "white",
    accent: ["accent", 500], focusRing: ["accent", 400], highlight: ["accent", 950],
    selection: ["accent", 900], onSelection: ["accent", 200],
    indicator: ["base", 800], indicatorBorder: ["base", 700],
    danger: ["danger", 500], success: ["success", 500], warning: ["warning", 500],
    backdrop: ["black", 0.55], shadow: "black",
    codeKeyword: ["violet", 400], codeString: ["green", 400], codeNumber: ["orange", 400], codeTag: ["cyan", 400],
    codeComment: ["base", 500],
    s0: ["base", 950], s1: ["base", 900], s2: ["base", 800], s3: ["base", 700], s4: ["base", 600],
    s5: ["base", 500], s6: ["base", 400], s7: ["base", 300], s8: ["base", 200], s9: ["base", 50],
    stateHover: ["white", 0.07], stateActive: ["white", 0.12],
    glassTint: ["base", 900, 0.24], glassBorder: ["white", 0.12],
  },
}

/**
 * Where a role's colour comes from in one mode, before links: "base-50", "accent-600", "white", "black/30", or for
 * onAccent and onDanger "white or base-950", whichever reads better on the fill, and for their hover and pressed
 * tones the fill mixed away from that text colour.
 */
export function roleSource(role: Role, mode: ThemeMode): string {
  if (role === "onAccent" || role === "onDanger" || role === "indicatorText") return "white or base-950"
  if (role in stateFills) {
    const [fill, on, amount] = stateFills[role as StateFill]
    return `${fill} ${Math.round(amount * 100)}% away from ${on}`
  }
  const source = roleSources[mode][role as Exclude<Role, "onAccent" | "onDanger" | "indicatorText" | StateFill>]
  if (typeof source === "string") return source
  if (source[0] === "black" || source[0] === "white") return `${source[0]}/${Math.round(Number(source[1]) * 100)}`
  return source.length === 3
    ? `${source[0]}-${source[1]}/${Math.round(source[2] * 100)}`
    : `${source[0]}-${source[1]}`
}

const white: Color = "#ffffff"
const black: Color = "#000000"
const roleNames = new Set<string>(roles)
const families = new Set<string>([...chromaticFamilies, ...grayFamilies])

export const defaultThemeConfig = Object.freeze({
  base: "zinc", accent: "blue", danger: "red", success: "green", warning: "amber",
}) satisfies ThemeConfig

/** The steps of every family the config can use, Tailwind's and its own. */
function familyScales(config: ThemeConfig): ReadonlyMap<string, readonly Color[]> {
  const scales = new Map<string, readonly Color[]>(Object.entries(tailwindColors))
  for (const [name, scale] of Object.entries(config.scales ?? {})) {
    if (!/^[a-z][a-z0-9]*$/.test(name)) throw new Error(`Custom colour family "${name}" must be lower-case letters and digits.`)
    if (families.has(name) || name === "accent" || name === "base") {
      throw new Error(`Custom colour family "${name}" would replace a built-in name.`)
    }
    scales.set(name, generateScale(scale))
  }
  return scales
}

const stepIndex = (step: number) => steps.indexOf(step as Step)
const mirrored = (step: Step, mode: ThemeMode): Step => (mode === "dark" ? 1000 - step : step) as Step

/**
 * The renderer's theme for one mode. Family steps keep their shade by default. Roles and the base and accent
 * aliases adapt to the mode.
 */
export function createTheme(config: ThemeConfig, mode: ThemeMode): DesignTheme {
  const settings = { ...defaultThemeConfig, ...config }
  const scales = familyScales(config)
  const slots: Record<Slot, string> = {
    base: settings.base, accent: settings.accent, danger: settings.danger, success: settings.success, warning: settings.warning,
  }
  for (const [slot, family] of Object.entries(slots)) {
    if (!scales.has(family)) throw new Error(`Theme ${slot} "${family}" is not a colour family. Use one of Tailwind's, such as "zinc" or "blue", or add it to scales.`)
  }
  const value = (family: string, step: Step) => scales.get(family)![stepIndex(step)]

  const colors: Record<string, Color> = { white, black }
  for (const [family] of scales) {
    for (const step of steps) colors[`${family}-${step}`] = value(family, config.mirrorScales ? mirrored(step, mode) : step)
  }
  for (const alias of ["accent", "base"] as const) {
    for (const step of steps) colors[`${alias}-${step}`] = value(slots[alias], mirrored(step, mode))
  }
  for (const [role, source] of Object.entries(roleSources[mode])) {
    if (source === "white") colors[role] = white
    else if (source === "black") colors[role] = black
    else if (source[0] === "black") colors[role] = withAlpha(black, source[1])
    else if (source[0] === "white") colors[role] = withAlpha(white, source[1])
    else {
      const base = value(slots[source[0] as Slot] ?? source[0], source[1] as Step)
      colors[role] = source.length === 3 ? withAlpha(base, source[2]) : base
    }
  }
  const ink = value(slots.base, 950)
  const readableOn = (fill: Color) => contrastRatio(white, fill) >= contrastRatio(ink, fill) ? white : ink
  colors.onAccent = readableOn(colors.accent)
  colors.onDanger = readableOn(colors.danger)
  colors.indicatorText = readableOn(colors.indicator)
  const deriveStateFills = (table: Record<string, Color>) => {
    for (const [name, [fill, on, amount]] of Object.entries(stateFills)) {
      if (config.links?.[name] !== undefined) continue
      const away = relativeLuminance(table[on]) > relativeLuminance(table[fill]) ? 0 : 1
      const [r, g, b, a] = colorChannels(table[fill])
      const hex = (channel: number) => Math.round(channel * 255).toString(16).padStart(2, "0")
      const mixed = [r, g, b].map(channel => hex(channel + (away - channel) * amount)).join("")
      table[name] = `#${mixed}${a < 1 ? hex(a) : ""}`
    }
  }
  deriveStateFills(colors)

  // Links resolve against the table above (or accept a direct hex colour), so a link never chains through another link.
  const resolved = { ...colors }
  for (const [name, link] of Object.entries(config.links ?? {})) {
    if (!roleNames.has(name) && !/^--[a-z0-9-]+$/i.test(name)) {
      throw new Error(`Theme link ${name} must name a role or an app colour such as --status-online.`)
    }
    if (/^#[\da-f]{6}(?:[\da-f]{2})?$/i.test(link)) {
      colors[name] = link.toLowerCase() as Color
      continue
    }
    const target = parseColorName(link)
    const base = target && resolved[target.name]
    if (!target || base === undefined || target.name.startsWith("--")) {
      throw new Error(`Theme link ${name} must point at a family step, role, white, black, or hex colour, such as "green-100", "surface/50", or "#f3f1ec", not "${link}".`)
    }
    colors[name] = withAlpha(base, target.alpha)
  }
  deriveStateFills(colors)

  return Object.freeze({
    mode,
    colors: Object.freeze(colors) as ThemeColorMap,
    config,
    typography: config.typography,
    radius: config.radius,
    shadows: config.shadows,
    motion: config.motion,
  })
}

export const lightTheme: DesignTheme = createTheme(defaultThemeConfig, "light")
export const darkTheme: DesignTheme = createTheme(defaultThemeConfig, "dark")

export type ThemeIssueLevel = "warning" | "info"

/** A problem with a theme, naming the colours involved. */
export interface ThemeIssue {
  readonly level: ThemeIssueLevel
  readonly message: string
  readonly colors: readonly string[]
}

/** Check a theme for text that is hard to read (accounting for foreground alpha) and custom scales that do not darken. */
export function checkTheme(theme: Theme): ThemeIssue[] {
  const issues: ThemeIssue[] = []
  const colors = theme.colors
  const color = (name: string) => colors[name]
  for (const foreground of ["text", "mutedText"]) {
    for (const back of ["background", "surface"]) {
      const fg = color(foreground)
      const bg = color(back)
      if (!fg || !bg) continue
      const ratio = contrastRatio(fg, bg)
      if (ratio < 4.5) {
        issues.push({ level: "warning", message: `${foreground} on ${back} has contrast ${ratio.toFixed(2)}:1, below 4.5:1.`, colors: [foreground, back] })
      }
    }
  }
  for (const role of ["accent", "danger", "success", "warning"]) {
    const fg = color(role)
    const bg = color("background")
    if (!fg || !bg) continue
    const ratio = contrastRatio(fg, bg)
    if (ratio < 3) {
      issues.push({ level: "warning", message: `${role} on background has contrast ${ratio.toFixed(2)}:1, below 3:1.`, colors: [role, "background"] })
    }
  }
  const accent = color("accent")
  const onAccent = color("onAccent")
  if (accent && onAccent) {
    const ratio = contrastRatio(onAccent, accent)
    if (ratio < 4.5) {
      issues.push({ level: "warning", message: `Text on the accent has contrast ${ratio.toFixed(2)}:1 at best, below 4.5:1.`, colors: ["accent", "onAccent"] })
    }
  }
  const config = (theme as Partial<DesignTheme>).config
  for (const [name, scale] of Object.entries(config?.scales ?? {})) {
    const values = generateScale(scale)
    for (let i = 1; i < values.length; i++) {
      if (relativeLuminance(values[i]) >= relativeLuminance(values[i - 1])) {
        issues.push({
          level: "warning",
          message: `${name}-${steps[i]} should be darker than ${name}-${steps[i - 1]}.`,
          colors: [`${name}-${steps[i - 1]}`, `${name}-${steps[i]}`],
        })
      }
    }
  }
  return issues
}
