/// <reference path="./raw-css.d.ts" />
import CssColor from "colorjs.io"
import type { ChildNode } from "postcss"
import parse from "postcss/lib/parse"
import builtinThemeCss from "../theme.css?raw"
import type {
  AnimationEasing, AnimationOptions, BoxBorder, BoxShadow, BoxStyle, Color, ContainerProps, GroupHover,
  Justify, PaintColor, RawColor, ThemeColor, BoxRadius, BoxRing, GradientDirection, GridCellProps, GridProps, ImageProps,
  LinearGradient, PointerCursor, RowProps, TextProps, TransformOrigin, LayerChildProps,
} from "@sunglint/ui"
import { isCompiledVarRef, materializeClassFields, type CompiledVarRef } from "@sunglint/ui/internal/class-token"
import { chromaticFamilies, grayFamilies, steps, type Step } from "./theme/colors.ts"
import { familySlots, roles, type FamilySlot, type Role } from "./theme/roles.ts"
import { defaultFontFamily, defaultMonoFamily } from "./theme/fonts.ts"
import type { ThemeConfig, ThemeRadiusStep } from "./index.ts"
import { isUtilityMetadata, prepareCandidates, type UtilityNode, type UtilityRule } from "./candidates.ts"

export { isCompiledVarRef, type CompiledVarRef }

export type StyleTarget = "rect" | "image" | "container" | "stack" | "layers" | "layout" | "grid" | "grid-cell" | "scroll" | "text"
const isContainerTarget = (kind: StyleTarget): boolean => kind !== "rect" && kind !== "image" && kind !== "text"
type Variables = ReadonlyMap<string, string>
type ColorTokens = ReadonlyMap<string, ThemeColor>
export type BindingKind = "color" | "number" | "time"
type Binding<Kind extends BindingKind> = { binding: string; type: Kind }
export type ClassBinding = Binding<BindingKind>
type NumberValue = number | Binding<"number"> | CompiledVarRef
type SizeValue = NumberValue | `${number}%`
type SizeProp = "width" | "height" | "minWidth" | "maxWidth" | "minHeight" | "maxHeight"
type Appearance = Pick<ContainerProps, "grow" | "shrink" | "padding" | "gap" | "columnGap" | "rowGap" | "justify"> &
  Pick<RowProps, "wrap"> &
  Pick<ContainerProps, "hoverGroup" | "visibility" | "zIndex" | "sticky" | "stickyOffset" | "clip" | "cursor" | "pointerEvents"> &
  Partial<Pick<GridProps, "columns">> & Pick<GridCellProps, "columnSpan" | "rowSpan"> &
  Pick<ImageProps, "fit"> & LayerChildProps & Partial<Record<SizeProp, SizeValue>> & { basis?: SizeValue | "auto" }
type ColorValue = PaintColor | Binding<"color"> | CompiledVarRef
type StateColors = { fill?: ColorValue; borderColor?: ColorValue }
type EffectParamCompiled = NumberValue | ColorValue
type CompiledEffectSpec = {
  name?: string
  params?: Record<string, EffectParamCompiled>
}
type ShadowPatch = {
  outer?: readonly BoxShadow<ColorValue>[]
  inset?: readonly BoxShadow<ColorValue>[]
  outerColor?: ColorValue
  insetColor?: ColorValue
}
type CompiledStateStyle = StateColors & {
  paintEffect?: CompiledEffectSpec
  backdropEffect?: CompiledEffectSpec
  color?: ColorValue
  opacity?: NumberValue
  transform?: CompiledTransform
  ring?: BoxRing<ColorValue>
  shadow?: readonly BoxShadow<ColorValue>[]
  __shadows?: ShadowPatch
}
type StateName = "hover" | "pressed" | "focused" | "focusVisible" | "disabled"
type Transition = Omit<AnimationOptions, "delayMs" | "durationMs"> & {
  delayMs?: number | Binding<"time">
  durationMs: number | Binding<"time">
}
type CompiledBoxRadius = NumberValue | {
  topLeft?: NumberValue
  topRight?: NumberValue
  bottomRight?: NumberValue
  bottomLeft?: NumberValue
}
type CompiledStyle = Omit<BoxStyle<ColorValue>, "fill" | "radius" | "paintEffect" | "backdropEffect"> & {
  fill?: ColorValue | LinearGradient<ColorValue>
  radius?: CompiledBoxRadius
  paintEffect?: CompiledEffectSpec
  backdropEffect?: CompiledEffectSpec
  __shadows?: ShadowPatch
} & Partial<Record<StateName, CompiledStateStyle>>
type CompiledTransform = {
  translateX?: NumberValue
  translateY?: NumberValue
  scale?: NumberValue
  scaleX?: NumberValue
  scaleY?: NumberValue
  rotation?: NumberValue
  rotateX?: NumberValue
  rotateY?: NumberValue
  perspective?: NumberValue
  backfaceVisibility?: "visible" | "hidden"
  origin?: TransformOrigin
}
type PartialTransition = Partial<Transition>
type CompiledTransition = {
  colors?: PartialTransition
  transform?: PartialTransition
  opacity?: PartialTransition
  all?: PartialTransition
  __timing?: PartialTransition
  __defaults?: PartialTransition
}
type CompiledGroupStyle = CompiledStateStyle & {
  name?: string
  visibility?: "visible" | "hidden"
}
type CompiledFontParts = {
  style?: "normal" | "italic" | "oblique"
  weight?: number
  size?: number
  family?: string
  defaultFamily?: string
}
type CompiledTextStyle = Pick<TextProps,
  "font" | "lineHeight" | "letterSpacing" | "tabularNums" | "textTransform" | "align" | "whiteSpace" |
  "maxLines" | "overflow" | "selectable" | "underline" | "strikethrough"> & {
  __font?: CompiledFontParts
}
export type CompiledAppearance = Appearance & Omit<CompiledTextStyle, "align"> & {
  align?: TextProps["align"] | ContainerProps["align"]
  color?: ColorValue
  opacity?: NumberValue
  style?: CompiledStyle
  transform?: CompiledTransform
  transition?: CompiledTransition
  groupHover?: CompiledGroupStyle
  groupFocusWithin?: CompiledGroupStyle
  groupActive?: CompiledGroupStyle
  groupDisabled?: CompiledGroupStyle
  vars?: Record<string, number | PaintColor>
  __hasVars?: true
  variants?: { widths: readonly number[]; dark: boolean; styles: readonly CompiledAppearance[] }
}

/** Dual-channel compiled class token for custom components: splits container/box styles from text styles. */
export interface CompiledComponentClass {
  box?: CompiledAppearance
  text?: CompiledAppearance
}

// Theme names mirror @sunglint/tailwind's theme module. These imports carry no runtime UI code, so Vite can load them.
const tailwindFamilies = new Set<string>([...chromaticFamilies, ...grayFamilies])
const stepNames = new Set<string>(steps.map(String))
/** Theme variables that `compiler.theme()` reads from the app's theme file, besides colors. */
const fontTokens = { "--font-sans": "family", "--font-mono": "monoFamily" } as const
const radiusTokens = { "--radius-sm": "sm", "--radius-md": "md", "--radius-lg": "lg", "--radius-xl": "xl" } as const
const shadowTokens = { "--shadow-sm": "sm", "--shadow-md": "md", "--shadow-lg": "lg", "--shadow-thumb": "thumb" } as const
const designTokens = new Set<string>([...Object.keys(fontTokens), ...Object.keys(radiusTokens), ...Object.keys(shadowTokens)])
const colorVariable = (name: string) => `--color-${name.replace(/[A-Z]/g, char => `-${char.toLowerCase()}`)}`
const roleVariables = new Map<string, Role>(roles.map(name => [colorVariable(name), name]))
const slotVariables = new Map<string, FamilySlot>(familySlots.map(name => [`--theme-${name}`, name]))
const familyStep = /^--color-([a-z][a-z0-9]*)-(\d+)$/
const fixedColors = new Set(["white", "black"])
const mixPattern = /^color-mix\(in (?:srgb|oklab),\s*(.+)\s+(\S+),\s*transparent\)$/
const singleDarkSelector = /^(?::root\s*\[data-theme\s*=\s*(?:"dark"|'dark'|dark)\s*\]|\[data-theme\s*=\s*(?:"dark"|'dark'|dark)\s*\]|:root\.dark|\.dark)$/
function isDarkSelector(selector: string): boolean {
  const parts = selector.split(",").map(part => part.trim()).filter(Boolean)
  return parts.length > 0 && parts.every(part => singleDarkSelector.test(part))
}
const importTarget = /^(?:url\(\s*(?:"([^"]+)"|'([^']+)'|([^)\s]+))\s*\)|"([^"]+)"|'([^']+)')$/
const builtinImportSpecifiers = new Set([
  "tailwindcss",
  "tailwindcss/theme.css",
  "@sunglint/tailwind/theme.css",
  "@sunglint/components/theme.css",
])
const variablePattern = /^var\(\s*(--[\w-]+)\s*\)$/
const translateRule = "var(--tw-translate-x) var(--tw-translate-y)"
const scaleRule = "var(--tw-scale-x) var(--tw-scale-y)"
const transformRule = "var(--tw-rotate-x, ) var(--tw-rotate-y, ) var(--tw-rotate-z, ) var(--tw-skew-x, ) var(--tw-skew-y, )"
const groupMarker = /^group(?:\/([\w-]+))?$/
const groupSelector = /^:is\(:where\(\.group(?:\\\/([\w-]+))?\):(hover|focus-within|active|disabled) &\)$/
const edgeBorder = { top: "borderTop", right: "borderRight", bottom: "borderBottom", left: "borderLeft" } as const
type BoxEdge = keyof typeof edgeBorder
const physicalEdges = Object.keys(edgeBorder) as BoxEdge[]
const edgesByAxis: Readonly<Record<string, readonly BoxEdge[]>> = {
  inline: ["left", "right"], block: ["top", "bottom"], top: ["top"], right: ["right"], bottom: ["bottom"], left: ["left"],
}
const sizeLimits = new Map<string, SizeProp>([
  ["min-width", "minWidth"], ["max-width", "maxWidth"], ["min-height", "minHeight"], ["max-height", "maxHeight"],
])
const cursors: ReadonlySet<string> = new Set<PointerCursor>([
  "default", "pointer", "text", "not-allowed", "grab", "grabbing", "ew-resize", "ns-resize", "nesw-resize", "nwse-resize", "move",
])
const cornerByProperty = new Map<string, keyof Exclude<BoxRadius, number>>([
  ["border-top-left-radius", "topLeft"], ["border-top-right-radius", "topRight"],
  ["border-bottom-right-radius", "bottomRight"], ["border-bottom-left-radius", "bottomLeft"],
])
const gradientDirection = new Map<string, GradientDirection>([
  ["to top", "top"], ["to top right", "topRight"], ["to right", "right"], ["to bottom right", "bottomRight"],
  ["to bottom", "bottom"], ["to bottom left", "bottomLeft"], ["to left", "left"], ["to top left", "topLeft"],
])
const gradientColor = new Map<string, "from" | "via" | "to">([
  ["--tw-gradient-from", "from"], ["--tw-gradient-via", "via"], ["--tw-gradient-to", "to"],
])
const gradientPosition = new Map<string, "fromAt" | "viaAt" | "toAt">([
  ["--tw-gradient-from-position", "fromAt"], ["--tw-gradient-via-position", "viaAt"], ["--tw-gradient-to-position", "toAt"],
])

function readVariables(nodes: readonly ChildNode[], target: Map<string, string>, strict: boolean): void {
  for (const node of nodes) {
    if (node.type === "decl" && node.prop.startsWith("--") && !node.prop.includes("*") &&
        !node.important && node.value !== "initial") {
      target.set(node.prop, node.value)
    } else if (strict && node.type !== "comment") {
      throw node.error("Expected an explicit Tailwind variable value.")
    }
  }
}

function resolveVariables(value: string, variables: Variables, resolving: readonly string[] = []): string {
  return value.replace(/var\(\s*(--[\w-]+)\s*\)/g, (_, name: string) => {
    const reference = variables.get(name)
    if (reference === undefined) throw new Error(`Unknown Tailwind variable ${name}.`)
    if (resolving.includes(name)) throw new Error(`Circular Tailwind variable ${name}.`)
    return resolveVariables(reference, variables, [...resolving, name])
  })
}

function resolveKnownVariables(value: string, variables: Variables, resolving: readonly string[] = []): string {
  return value.replace(/var\(\s*(--[\w-]+)\s*\)/g, (full, name: string) => {
    const reference = variables.get(name)
    if (reference === undefined) return full
    if (resolving.includes(name)) throw new Error(`Circular Tailwind variable ${name}.`)
    return resolveKnownVariables(reference, variables, [...resolving, name])
  })
}

type AffineUnitKind = "ratio" | "length" | "angle" | "plain"

interface AffineExpr {
  varName?: string
  fallback?: number
  a: number
  b: number
}

function unitScale(unit: string, unitKind: AffineUnitKind, rootFontSize: number): number | undefined {
  if (unit === "") return 1
  if (unit === "px") return unitKind === "length" || unitKind === "plain" ? 1 : undefined
  if (unit === "rem") return unitKind === "length" || unitKind === "plain" ? rootFontSize : undefined
  if (unit === "%") return unitKind === "ratio" || unitKind === "plain" ? 0.01 : undefined
  if (unit === "deg") return unitKind === "angle" || unitKind === "plain" ? Math.PI / 180 : undefined
  if (unit === "rad") return unitKind === "angle" || unitKind === "plain" ? 1 : undefined
  if (unit === "turn") return unitKind === "angle" || unitKind === "plain" ? Math.PI * 2 : undefined
  if (unit === "grad") return unitKind === "angle" || unitKind === "plain" ? Math.PI / 200 : undefined
  return undefined
}

function parseAffineVarRef(
  raw: string,
  unitKind: AffineUnitKind,
  variables: Variables,
  rootFontSize: number,
): CompiledVarRef | undefined {
  if (!raw.includes("var(")) return undefined
  const expanded = resolveKnownVariables(raw, variables).trim()
  if (!expanded.includes("var(")) return undefined

  let pos = 0
  const len = expanded.length
  const skipWs = (): void => { while (pos < len && /\s/.test(expanded[pos])) pos++ }

  const parseVarCall = (): AffineExpr => {
    skipWs()
    if (!expanded.startsWith("var(", pos)) throw new Error(`Unsupported variable expression "${raw}".`)
    pos += 4
    skipWs()
    const nameMatch = /^(--[\w-]+)/.exec(expanded.slice(pos))
    if (!nameMatch) throw new Error(`Invalid CSS variable in "${raw}".`)
    const name = nameMatch[1]
    pos += name.length
    skipWs()
    let fallback: number | undefined
    if (pos < len && expanded[pos] === ",") {
      pos++
      const fbExpr = parseAddSub()
      if (fbExpr.varName !== undefined) {
        throw new Error(`Nested runtime variable fallback in "${raw}" is not supported.`)
      }
      fallback = fbExpr.b
      skipWs()
    }
    if (pos >= len || expanded[pos] !== ")") throw new Error(`Unclosed var() in "${raw}".`)
    pos++
    return { varName: name, fallback, a: 1, b: 0 }
  }

  const parsePrimary = (): AffineExpr => {
    skipWs()
    if (expanded.startsWith("calc(", pos)) {
      pos += 5
      const inner = parseAddSub()
      skipWs()
      if (pos >= len || expanded[pos] !== ")") throw new Error(`Unclosed calc() in "${raw}".`)
      pos++
      return inner
    }
    if (expanded.startsWith("var(", pos)) return parseVarCall()
    if (pos < len && expanded[pos] === "(") {
      pos++
      const inner = parseAddSub()
      skipWs()
      if (pos >= len || expanded[pos] !== ")") throw new Error(`Unclosed parenthesis in "${raw}".`)
      pos++
      return inner
    }
    const numMatch = /^(?:\d+(?:\.\d+)?|\.\d+)(px|rem|%|deg|rad|turn|grad)?/.exec(expanded.slice(pos))
    if (!numMatch) throw new Error(`Unsupported token in variable expression "${raw}".`)
    pos += numMatch[0].length
    const factor = unitScale(numMatch[1] ?? "", unitKind, rootFontSize)
    if (factor === undefined) throw new Error(`Unsupported unit "${numMatch[1]}" in "${raw}".`)
    const num = Number(numMatch[0].slice(0, numMatch[0].length - (numMatch[1]?.length ?? 0))) * factor
    if (!Number.isFinite(num)) throw new Error(`Invalid number in "${raw}".`)
    return { a: 0, b: num }
  }

  const parseUnary = (): AffineExpr => {
    skipWs()
    if (pos < len && expanded[pos] === "+") { pos++; return parseUnary() }
    if (pos < len && expanded[pos] === "-") {
      pos++
      const inner = parseUnary()
      return { varName: inner.varName, fallback: inner.fallback, a: -inner.a, b: -inner.b }
    }
    return parsePrimary()
  }

  const combineVar = (left: AffineExpr, right: AffineExpr): { varName?: string; fallback?: number } => {
    if (left.varName && right.varName && left.varName !== right.varName) {
      throw new Error(`Expression "${raw}" references multiple runtime variables (${left.varName}, ${right.varName}); use one variable per property.`)
    }
    return {
      varName: left.varName ?? right.varName,
      fallback: left.fallback ?? right.fallback,
    }
  }

  const parseMulDiv = (): AffineExpr => {
    let left = parseUnary()
    while (true) {
      skipWs()
      if (pos >= len || (expanded[pos] !== "*" && expanded[pos] !== "/")) break
      const op = expanded[pos++]
      const right = parseUnary()
      if (op === "*") {
        if (left.varName && right.varName) {
          throw new Error(`Non-linear variable product in "${raw}" is not supported.`)
        }
        const meta = combineVar(left, right)
        if (left.varName) {
          left = { ...meta, a: left.a * right.b, b: left.b * right.b }
        } else if (right.varName) {
          left = { ...meta, a: left.b * right.a, b: left.b * right.b }
        } else {
          left = { a: 0, b: left.b * right.b }
        }
      } else {
        if (right.varName || right.b === 0) {
          throw new Error(`Division by runtime variable or zero in "${raw}" is not supported.`)
        }
        left = { varName: left.varName, fallback: left.fallback, a: left.a / right.b, b: left.b / right.b }
      }
    }
    return left
  }

  const parseAddSub = (): AffineExpr => {
    let left = parseMulDiv()
    while (true) {
      skipWs()
      if (pos >= len || (expanded[pos] !== "+" && expanded[pos] !== "-")) break
      const op = expanded[pos++]
      const right = parseMulDiv()
      const meta = combineVar(left, right)
      const sign = op === "+" ? 1 : -1
      left = { ...meta, a: left.a + sign * right.a, b: left.b + sign * right.b }
    }
    return left
  }

  const result = parseAddSub()
  skipWs()
  if (pos !== len || !result.varName) {
    throw new Error(`Unsupported variable expression "${raw}".`)
  }
  const ref: { -readonly [K in keyof CompiledVarRef]: CompiledVarRef[K] } = {
    __sunglintVar: result.varName,
    kind: "number",
  }
  if (result.fallback !== undefined) ref.fallback = result.fallback
  if (Math.abs(result.a - 1) > 1e-12) ref.scale = result.a
  if (Math.abs(result.b) > 1e-12) ref.offset = result.b
  return ref
}

function parseColorVarRef(
  value: string,
  variables: Variables,
  tokens: ColorTokens,
  alpha = 1,
  shadowAlpha?: number,
): CompiledVarRef | undefined {
  const trimmed = value.trim()
  if (!trimmed.startsWith("var(") || !trimmed.endsWith(")")) return undefined
  const inner = trimmed.slice(4, -1).trim()
  const comma = inner.indexOf(",")
  const name = (comma === -1 ? inner : inner.slice(0, comma)).trim()
  if (!/^--[\w-]+$/.test(name)) return undefined
  if (tokens.has(name) || variables.has(name)) return undefined
  let fallback: PaintColor | undefined
  if (comma !== -1) {
    const rawFallback = inner.slice(comma + 1).trim()
    fallback = paintColor(rawFallback, variables, tokens, alpha, shadowAlpha)
  }
  return {
    __sunglintVar: name,
    kind: "color",
    ...(fallback !== undefined ? { fallback } : {}),
  }
}

function parseCustomVarDeclaration(
  value: string,
  variables: Variables,
  tokens: ColorTokens,
  rootFontSize: number,
): number | PaintColor {
  const trimmed = resolveVariables(value, variables).trim()
  if (trimmed === "transparent") return "transparent"
  const colorName = variablePattern.exec(value.trim())?.[1]
  if (colorName && tokens.has(colorName)) return tokens.get(colorName)!
  const numMatch = /^(-?(?:\d+(?:\.\d+)?|\.\d+))(px|rem|%|deg|rad|turn|grad)?$/.exec(trimmed)
  if (numMatch) {
    const factor = unitScale(numMatch[2] ?? "", "plain", rootFontSize)
    if (factor !== undefined) {
      const n = Number(numMatch[1]) * factor
      if (Number.isFinite(n)) return n
    }
  }
  try {
    return paintColor(value, variables, tokens)
  } catch {
    throw new Error(`Unsupported custom variable value "${value}". Use a number, px/rem/%/deg/rad, or theme/CSS color.`)
  }
}

function containsVarRef(value: unknown): boolean {
  if (isCompiledVarRef(value)) return true
  if (Array.isArray(value)) return value.some(containsVarRef)
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) {
      if (containsVarRef(child)) return true
    }
  }
  return false
}

export function hasRuntimeVars(appearance: CompiledAppearance): boolean {
  if (appearance.__hasVars || appearance.vars !== undefined) return true
  return Boolean(appearance.variants?.styles.some(hasRuntimeVars))
}

function hexColor(value: string, alpha = 1): Color {
  try {
    const parsed = new CssColor(value).to("srgb").toGamut({ space: "srgb" })
    const combinedAlpha = Math.max(0, Math.min(1, (parsed.alpha ?? 1) * alpha))
    parsed.alpha = combinedAlpha
    const hex = parsed.toString({ format: "hex", collapse: false })
    if (/^#[\da-f]{6}([\da-f]{2})?$/i.test(hex)) return hex.toLowerCase() as Color
  } catch {
    // Report the original CSS value below.
  }
  throw new Error(`Unsupported color value "${value}".`)
}

function tryHexColor(value: string, alpha = 1): Color | undefined {
  try {
    return hexColor(value, alpha)
  } catch {
    return undefined
  }
}

function withAlpha(token: ThemeColor, alpha: number): PaintColor {
  if (alpha >= 1) return token
  return `${token}/${Math.round(alpha * 1000) / 10}`
}

/**
 * A colour utility's value as a theme paint name or compiled hex literal.
 * Theme variables resolve to semantic/palette tokens; valid arbitrary CSS colour literals (e.g. `#1e293b`, `oklch(...)`)
 * compile to sRGB hex and emit a non-fatal theme warning via `fixedColorWarnings`.
 */
function paintColor(value: string, variables: Variables, tokens: ColorTokens, alpha = 1, shadowAlpha?: number): PaintColor {
  value = value.trim()
  if (value === "transparent") return "transparent"
  const mix = mixPattern.exec(value)
  if (mix) {
    const percent = (mix[2] === "var(--tw-shadow-alpha)" || mix[2] === "var(--tw-inset-shadow-alpha)")
      ? shadowAlpha ?? 1 : opacityValue(mix[2], variables)
    return paintColor(mix[1], variables, tokens, alpha * percent, shadowAlpha)
  }
  const name = variablePattern.exec(value)?.[1]
  const token = name && tokens.get(name)
  if (token) return withAlpha(token, alpha)
  if (!name) {
    const literal = tryHexColor(value, alpha)
    if (literal) return literal as RawColor
  }
  throw new Error(`"${value}" is not a theme colour. Use a Tailwind colour such as bg-red-500, a role such as bg-surface or text-muted-text, or bg-accent/20.`)
}

function rectColor(value: string, variables: Variables, tokens: ColorTokens, bindings: boolean): ColorValue {
  const name = variablePattern.exec(value)?.[1]
  if (bindings && name && !variables.has(name) && !tokens.has(name)) return { binding: name, type: "color" }
  const varRef = parseColorVarRef(value, variables, tokens)
  if (varRef) return varRef
  return paintColor(value, variables, tokens)
}

function pixelLength(value: string, variables: Variables, rootFontSize: number, signed = false): number {
  const resolved = resolveVariables(value, variables).trim()
  const length = /^(-?[\d.]+)(px|rem)$/.exec(resolved)
  const product = /^calc\(\s*(-?[\d.]+)(px|rem)\s*\*\s*(-?[\d.]+)\s*\)$/.exec(resolved)
  const match = length ?? product
  if (/^0(?:\.0+)?$/.test(resolved)) return 0
  if (match) {
    const pixels = Number(match[1]) * (match[2] === "rem" ? rootFontSize : 1) * Number(product?.[3] ?? 1)
    if (Number.isFinite(pixels) && (signed || pixels >= 0)) return pixels
  }
  throw new Error(`Unsupported length "${value}". Use px, rem, or a Tailwind spacing value.`)
}

function dimensionValue(value: string, variables: Variables, rootFontSize: number, bindings: boolean, signed = false): NumberValue {
  const name = variablePattern.exec(value)?.[1]
  if (bindings && name && !variables.has(name)) return { binding: name, type: "number" }
  const varRef = parseAffineVarRef(value, "length", variables, rootFontSize)
  if (varRef) return varRef
  return pixelLength(value, variables, rootFontSize, signed)
}

function radiusValue(value: string, variables: Variables, rootFontSize: number): NumberValue {
  if (value === "calc(infinity * 1px)") return Number.MAX_SAFE_INTEGER
  const varRef = parseAffineVarRef(value, "length", variables, rootFontSize)
  if (varRef) return varRef
  return pixelLength(value, variables, rootFontSize)
}

function sizeValue(value: string, variables: Variables, rootFontSize: number, bindings: boolean): SizeValue {
  const percentage = /^([\d.]+)%$/.exec(value)
  const fraction = /^calc\(\s*([\d.]+)\s*\/\s*([\d.]+)\s*\*\s*100%\s*\)$/.exec(value)
  if (!percentage && !fraction) return dimensionValue(value, variables, rootFontSize, bindings)
  const amount = percentage ? Number(percentage[1]) : Number(fraction![1]) / Number(fraction![2]) * 100
  if (!Number.isFinite(amount) || amount < 0) throw new Error(`Unsupported size "${value}".`)
  return `${amount}%`
}

function basisValue(value: string, variables: Variables, rootFontSize: number, bindings: boolean): SizeValue | "auto" {
  const trimmed = value.trim()
  if (trimmed === "auto") return "auto"
  const resolved = sizeValue(trimmed, variables, rootFontSize, bindings)
  return resolved === "0%" ? 0 : resolved
}

function flexFactor(raw: string, variables: Variables): number | undefined {
  const resolved = resolveVariables(raw, variables).trim()
  if (!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(resolved)) return undefined
  const n = Number(resolved)
  return Number.isFinite(n) && n >= 0 ? n : undefined
}

function parseFlexShorthand(
  value: string, variables: Variables, rootFontSize: number, bindings: boolean,
): { grow: number; shrink: number; basis: SizeValue | "auto" } {
  const trimmed = value.trim()
  if (trimmed === "none") return { grow: 0, shrink: 0, basis: "auto" }
  if (trimmed === "auto") return { grow: 1, shrink: 1, basis: "auto" }
  if (trimmed === "initial") return { grow: 0, shrink: 1, basis: "auto" }
  const parts = splitValues(trimmed, /\s+/)
  if (parts.length === 1) {
    const g = flexFactor(parts[0], variables)
    if (g !== undefined) return { grow: g, shrink: 1, basis: 0 }
    return { grow: 1, shrink: 1, basis: basisValue(parts[0], variables, rootFontSize, bindings) }
  }
  if (parts.length === 2) {
    const g = flexFactor(parts[0], variables)
    if (g === undefined) throw new Error(`Unsupported flex "${value}".`)
    const s = flexFactor(parts[1], variables)
    if (s !== undefined) return { grow: g, shrink: s, basis: 0 }
    return { grow: g, shrink: 1, basis: basisValue(parts[1], variables, rootFontSize, bindings) }
  }
  if (parts.length === 3) {
    const g = flexFactor(parts[0], variables)
    const s = flexFactor(parts[1], variables)
    if (g === undefined || s === undefined) throw new Error(`Unsupported flex "${value}".`)
    return { grow: g, shrink: s, basis: basisValue(parts[2], variables, rootFontSize, bindings) }
  }
  throw new Error(`Unsupported flex "${value}".`)
}

function opacityValue(value: string, variables: Variables): number {
  const resolved = resolveVariables(value, variables).trim()
  const parsed = /^(\d+(?:\.\d+)?|\.\d+)(%)?$/.exec(resolved)
  const opacity = parsed ? Number(parsed[1]) / (parsed[2] ? 100 : 1) : NaN
  if (!(opacity >= 0 && opacity <= 1)) throw new Error(`Unsupported opacity "${value}".`)
  return opacity
}

function opacityBinding(value: string, variables: Variables, bindings: boolean, rootFontSize = 16): NumberValue {
  const name = variablePattern.exec(value)?.[1]
  if (bindings && name && !variables.has(name)) return { binding: name, type: "number" }
  const varRef = parseAffineVarRef(value, "ratio", variables, rootFontSize)
  if (varRef) return varRef
  return opacityValue(value, variables)
}

function scaleValue(value: string, variables: Variables, bindings: boolean, rootFontSize = 16): NumberValue {
  const name = variablePattern.exec(value)?.[1]
  if (bindings && name && !variables.has(name)) return { binding: name, type: "number" }
  const varRef = parseAffineVarRef(value, "ratio", variables, rootFontSize)
  if (varRef) return varRef
  const resolved = resolveVariables(value, variables).trim()
  if (resolved === "none") return 1
  const plain = /^(-?(?:\d+(?:\.\d+)?|\.\d+))(%?)$/.exec(resolved)
  const product = /^calc\(\s*(-?(?:\d+(?:\.\d+)?|\.\d+))(%?)\s*\*\s*(-?(?:\d+(?:\.\d+)?|\.\d+))\s*\)$/.exec(resolved)
  const match = plain ?? product
  if (match) {
    const scaled = Number(match[1]) / (match[2] === "%" ? 100 : 1) * Number(product?.[3] ?? 1)
    if (Number.isFinite(scaled)) return scaled
  }
  throw new Error(`Unsupported scale "${value}".`)
}

function angleValue(value: string, variables: Variables, bindings: boolean, rootFontSize = 16): NumberValue {
  const name = variablePattern.exec(value)?.[1]
  if (bindings && name && !variables.has(name)) return { binding: name, type: "number" }
  const varRef = parseAffineVarRef(value, "angle", variables, rootFontSize)
  if (varRef) return varRef
  const resolved = resolveVariables(value, variables).trim()
  if (resolved === "none" || /^0(?:\.0+)?$/.test(resolved)) return 0
  const plain = /^(-?(?:\d+(?:\.\d+)?|\.\d+))(deg|rad|turn|grad)$/.exec(resolved)
  const product = /^calc\(\s*(-?(?:\d+(?:\.\d+)?|\.\d+))(deg|rad|turn|grad)\s*\*\s*(-?(?:\d+(?:\.\d+)?|\.\d+))\s*\)$/.exec(resolved)
  const match = plain ?? product
  if (match) {
    const raw = Number(match[1]) * Number(product?.[3] ?? 1)
    const unit = match[2]
    const radians = unit === "rad" ? raw : unit === "deg" ? raw * Math.PI / 180 :
      unit === "turn" ? raw * Math.PI * 2 : raw * Math.PI / 200
    if (Number.isFinite(radians)) return radians
  }
  throw new Error(`Unsupported rotation "${value}".`)
}

function rotateFunctionAngle(
  value: string,
  fnName: "rotateX" | "rotateY" | "rotateZ",
  variables: Variables,
  bindings: boolean,
): NumberValue {
  const trimmed = value.trim()
  if (trimmed === "initial" || trimmed === "none") return 0
  const prefix = `${fnName}(`
  if (trimmed.startsWith(prefix) && trimmed.endsWith(")")) {
    return angleValue(trimmed.slice(prefix.length, -1).trim(), variables, bindings)
  }
  return angleValue(trimmed, variables, bindings)
}

function originAxis(token: string, axis: "x" | "y"): number | undefined {
  if (token === "center") return 0.5
  if (axis === "x" && token === "left") return 0
  if (axis === "x" && token === "right") return 1
  if (axis === "y" && token === "top") return 0
  if (axis === "y" && token === "bottom") return 1
  if (/^0(?:\.0+)?%?$/.test(token)) return 0
  const pct = /^(\d+(?:\.\d+)?|\.\d+)%$/.exec(token)
  if (pct) {
    const ratio = Number(pct[1]) / 100
    if (ratio >= 0 && ratio <= 1) return ratio
  }
  return undefined
}

function originValue(value: string, variables: Variables): TransformOrigin {
  const parts = resolveVariables(value, variables).trim().split(/\s+/)
  if (parts.length === 1) {
    const token = parts[0]
    if (token === "center") return { x: 0.5, y: 0.5 }
    if (token === "top") return { x: 0.5, y: 0 }
    if (token === "bottom") return { x: 0.5, y: 1 }
    const x = originAxis(token, "x")
    if (x !== undefined) return { x, y: 0.5 }
  } else if (parts.length === 2) {
    const x = originAxis(parts[0], "x")
    const y = originAxis(parts[1], "y")
    if (x !== undefined && y !== undefined) return { x, y }
  }
  throw new Error(`Unsupported transform-origin "${value}".`)
}

function visibilityValue(value: string): "visible" | "hidden" {
  if (value === "visible" || value === "hidden") return value
  throw new Error(`Unsupported visibility "${value}".`)
}

/** CSS functions can contain their own whitespace and commas. */
function splitValues(value: string, separator: RegExp): string[] {
  const parts: string[] = []
  let start = 0
  let depth = 0
  for (let i = 0; i < value.length; i++) {
    const ch = value[i]
    if (ch === "(") depth++
    else if (ch === ")") depth--
    else if (depth === 0 && separator.test(ch)) {
      if (start !== i) parts.push(value.slice(start, i).trim())
      start = i + 1
    }
  }
  if (start < value.length) parts.push(value.slice(start).trim())
  return parts
}

/**
 * A shadow colour. Theme colours work as in other utilities. Literal black becomes the theme's `shadow` role at that
 * alpha and literal white becomes `white` at that alpha; any other literal colour is rejected.
 */
function shadowPaint(value: string, variables: Variables, tokens: ColorTokens, alpha?: number): PaintColor {
  value = value.trim()
  if (value === "transparent" || mixPattern.test(value) || variablePattern.test(value)) {
    // Tailwind applies the shadow alpha inside the mix, through var(--tw-shadow-alpha) or var(--tw-inset-shadow-alpha).
    return paintColor(value, variables, tokens, 1, alpha)
  }
  const relative = /^oklab\(from (.+) l a b \/ (.+)\)$/.exec(value)
  const resolvedBase = resolveVariables(relative?.[1] ?? value, variables)
  const neutral = neutralShadowColor(resolvedBase)
  if (neutral !== undefined) {
    // A relative colour sets the alpha outright, as `shadow-sm/20` does; otherwise a shadow alpha scales the colour's own.
    return withAlpha(neutral.token, relative ? opacityValue(relative[2], variables) : neutral.alpha * (alpha ?? 1))
  }
  const effectiveAlpha = relative ? opacityValue(relative[2], variables) : (alpha ?? 1)
  const literal = tryHexColor(resolvedBase, effectiveAlpha)
  if (literal) return literal as RawColor
  throw new Error(`Shadow colour "${value}" is not a theme colour. Use black, white, the shadow role, or a theme colour such as shadow-accent/30.`)
}

/** The token and alpha of a pure black or white CSS colour, read without rounding through hex, or undefined otherwise. */
function neutralShadowColor(value: string): { token: "shadow" | "white"; alpha: number } | undefined {
  try {
    const color = new CssColor(value).to("srgb")
    if (color.coords.every(channel => Math.abs(channel ?? 0) < 1e-6)) return { token: "shadow", alpha: color.alpha ?? 1 }
    if (color.coords.every(channel => Math.abs((channel ?? 0) - 1) < 1e-6)) return { token: "white", alpha: color.alpha ?? 1 }
  } catch {
    // Not a colour this renderer understands; the caller reports it.
  }
  return undefined
}

function parseShadows(value: string, variables: Variables, tokens: ColorTokens, rootFontSize: number): BoxShadow<ColorValue>[] {
  if (variablePattern.test(value)) value = resolveVariables(value, variables)
  if (value === "0 0 #0000" || value === "inset 0 0 #0000" || value === "none") return []
  return splitValues(value, /,/).map(shadow => {
    const lengths: number[] = []
    let color: ColorValue | undefined
    let inset = false
    for (const part of splitValues(shadow, /\s/)) {
      if (part === "inset" && !inset) {
        inset = true
      } else if (/^(?:-?(?:[\d.]+)(?:px|rem)?$|calc\()/.test(part)) {
        lengths.push(pixelLength(part, variables, rootFontSize, true))
      } else {
        if (part === "inset" || color !== undefined) throw new Error(`Unsupported shadow "${shadow}".`)
        const fallback = /^var\(--tw-(?:inset-)?shadow-color,\s*(.+)\)$/.exec(part)?.[1]
        color = shadowPaint(fallback ?? part, variables, tokens)
      }
    }
    const [offsetX, offsetY, blur = 0, spread = 0] = lengths
    if (lengths.length < 2 || lengths.length > 4 || blur < 0) throw new Error(`Unsupported shadow "${shadow}".`)
    return inset ? { color: color ?? "text", offsetX, offsetY, blur, spread, inset } : { color: color ?? "text", offsetX, offsetY, blur, spread }
  })
}

/** A CSS letter-spacing as px, or `em` kept for the text engine to resolve against its font size. */
export function letterSpacing(value: string, rootFontSize: number): number | `${number}em` | undefined {
  const trimmed = value.trim()
  if (trimmed === "0" || trimmed === "normal") return 0
  const plain = /^(-?(?:\d+(?:\.\d+)?|\.\d+))(px|rem|em)$/.exec(trimmed)
  const product = /^calc\(\s*(-?(?:\d+(?:\.\d+)?|\.\d+))(px|rem|em)\s*\*\s*(-?(?:\d+(?:\.\d+)?|\.\d+))\s*\)$/.exec(trimmed)
  const flipped = /^calc\(\s*(-?(?:\d+(?:\.\d+)?|\.\d+))\s*\*\s*(-?(?:\d+(?:\.\d+)?|\.\d+))(px|rem|em)\s*\)$/.exec(trimmed)
  const raw = plain ? Number(plain[1]) : product ? Number(product[1]) * Number(product[3]) :
    flipped ? Number(flipped[1]) * Number(flipped[2]) : NaN
  const unit = plain?.[2] ?? product?.[2] ?? flipped?.[3]
  if (!unit || !Number.isFinite(raw)) return undefined
  const amount = Object.is(raw, -0) ? 0 : raw
  return unit === "em" ? `${amount}em` : unit === "rem" ? amount * rootFontSize : amount
}

const textChannelProperties = new Set([
  "font-family", "font-size", "font-weight", "font-style", "--tw-font-weight", "line-height", "--tw-leading", "text-align",
  "white-space", "text-overflow", "-webkit-box-orient", "-webkit-line-clamp",
  "user-select", "-webkit-user-select", "text-decoration-line",
  "letter-spacing", "--tw-tracking", "text-transform", "font-variant-numeric", "--tw-numeric-spacing", "color",
])

/** Partition expanded Tailwind AST nodes into container (`box`) and typography (`text`) channels. */
function partitionComponentNodes(nodes: readonly UtilityNode[]): { box: UtilityNode[]; text: UtilityNode[] } {
  const box: UtilityNode[] = []
  const text: UtilityNode[] = []
  const hasTextOverflow = nodes.some(
    node => node.kind === "declaration" && (node.property === "text-overflow" || node.property === "-webkit-line-clamp"),
  )
  for (const node of nodes) {
    if (isUtilityMetadata(node)) continue
    if (node.kind === "declaration") {
      const prop = node.property
      const isCustomVarDecl = prop.startsWith("--") && !prop.startsWith("--tw-") && !prop.startsWith("--sunglint-")
      const isText =
        textChannelProperties.has(prop) ||
        (prop === "overflow" && hasTextOverflow) ||
        (prop === "display" && node.value === "-webkit-box")
      if (isCustomVarDecl) {
        box.push(node)
        text.push(node)
      } else if (isText) {
        text.push(node)
      } else {
        box.push(node)
      }
    } else if ("nodes" in node) {
      const nested = partitionComponentNodes(node.nodes)
      if (nested.box.length > 0) box.push({ ...node, nodes: nested.box } as UtilityNode)
      if (nested.text.length > 0) text.push({ ...node, nodes: nested.text } as UtilityNode)
    } else {
      box.push(node)
    }
  }
  return { box, text }
}

const textProperties = new Set([
  "font-family", "font-size", "font-weight", "font-style", "--tw-font-weight", "line-height", "--tw-leading", "text-align",
  "white-space", "text-overflow", "overflow", "display", "-webkit-box-orient", "-webkit-line-clamp",
  "user-select", "-webkit-user-select", "text-decoration-line",
])

function textStyle(
  declarations: ReadonlyMap<string, string>, variables: Variables, rootFontSize: number,
): CompiledTextStyle {
  const props: CompiledTextStyle = {}
  const family = declarations.get("font-family")
  const size = declarations.get("font-size")
  const weight = declarations.get("font-weight")
  const fontStyle = declarations.get("font-style")
  const fontSize = size === undefined ? 14 : pixelLength(size, variables, rootFontSize)
  if (fontSize <= 0) throw new Error("Font size must be positive.")
  if (fontStyle !== undefined && fontStyle !== "normal" && fontStyle !== "italic" && fontStyle !== "oblique") {
    throw new Error(`Unsupported font style "${fontStyle}". Use italic or not-italic.`)
  }
  if (family !== undefined || size !== undefined || weight !== undefined || fontStyle !== undefined) {
    const cssWeight = weight === undefined ? "400" : resolveVariables(
      /^var\(--tw-font-weight,\s*(.+)\)$/.exec(weight)?.[1] ?? weight, variables).trim()
    const fontWeight = cssWeight === "normal" ? 400 : cssWeight === "bold" ? 700 : Number(cssWeight)
    if (!(fontWeight >= 1 && fontWeight <= 1000)) throw new Error(`Unsupported font weight "${weight}".`)
    const defaultSans = resolveVariables(variables.get("--font-sans") ?? "system-ui, sans-serif", variables)
      .trim().replace(/\r?\n\s*/g, " ")
    const fontFamily = family === undefined ? defaultSans : resolveVariables(family, variables)
      .trim().replace(/\r?\n\s*/g, " ")
    if (!fontFamily) throw new Error("Expected a font family.")
    const parts: CompiledFontParts = { defaultFamily: defaultSans }
    if (fontStyle !== undefined) parts.style = fontStyle
    if (weight !== undefined) parts.weight = fontWeight
    if (size !== undefined) parts.size = fontSize
    if (family !== undefined) parts.family = fontFamily
    props.__font = parts
  }
  const lineHeight = declarations.get("line-height")
  if (lineHeight !== undefined) {
    const resolved = resolveVariables(
      /^var\(--tw-leading,\s*(.+)\)$/.exec(lineHeight)?.[1] ?? lineHeight, variables).trim()
    const ratio = /^calc\(\s*([\d.]+)\s*\/\s*([\d.]+)\s*\)$/.exec(resolved)
    const relative = /^([\d.]+)(em|%)?$/.exec(resolved)
    const height = ratio ? Number(ratio[1]) / Number(ratio[2]) * fontSize
      : relative ? Number(relative[1]) * fontSize / (relative[2] === "%" ? 100 : 1)
      : pixelLength(resolved, variables, rootFontSize)
    if (!Number.isFinite(height) || height < 0) throw new Error(`Unsupported line height "${lineHeight}".`)
    props.lineHeight = height
  }
  const align = declarations.get("text-align")
  if (align !== undefined) {
    if (align !== "start" && align !== "end" && align !== "left" && align !== "right" && align !== "center") {
      throw new Error(`Unsupported text alignment "${align}".`)
    }
    props.align = align
  }
  const select = declarations.get("user-select")
  if (select !== undefined) {
    if (select !== "text" && select !== "none") throw new Error("Use select-text or select-none on text.")
    props.selectable = select === "text"
  }
  const decoration = declarations.get("text-decoration-line")
  if (decoration !== undefined) {
    if (decoration === "underline") {
      props.underline = true
    } else if (decoration === "line-through") {
      props.strikethrough = true
    } else if (decoration === "none") {
      props.underline = false
      props.strikethrough = false
    } else {
      throw new Error("Use underline, line-through, or no-underline on text.")
    }
  }
  const whiteSpace = declarations.get("white-space")
  const truncate = declarations.get("text-overflow") === "ellipsis" && whiteSpace === "nowrap"
  if (whiteSpace === "normal" || whiteSpace === "pre-wrap") props.whiteSpace = whiteSpace
  else if (whiteSpace !== undefined && !truncate) throw new Error("Use whitespace-normal, whitespace-pre-wrap, or truncate on text.")

  const clamp = declarations.get("-webkit-line-clamp")
  if (clamp !== undefined) {
    const count = clamp === "unset" ? Infinity : Number(resolveVariables(clamp, variables))
    if (count !== Infinity && (!Number.isSafeInteger(count) || count < 1)) throw new Error(`Unsupported line clamp "${clamp}".`)
    props.maxLines = count
    props.overflow = count === Infinity ? "clip" : "ellipsis"
  } else if (declarations.has("display") || declarations.has("-webkit-box-orient")) {
    throw new Error("Use line-clamp-* to limit text lines.")
  }
  if (truncate) {
    props.maxLines = 1
    props.overflow = "ellipsis"
  } else if (declarations.has("text-overflow") || (declarations.has("overflow") && clamp === undefined)) {
    throw new Error("Use truncate or line-clamp-* for text overflow.")
  }
  return props
}

function kebabToCamel(name: string): string {
  return name.replace(/-([a-z0-9])/g, (_, ch: string) => ch.toUpperCase())
}

function parseEffectName(value: string, variables: Variables): string {
  const resolved = resolveVariables(value, variables).trim()
  const unquoted = (resolved.startsWith('"') && resolved.endsWith('"')) || (resolved.startsWith("'") && resolved.endsWith("'"))
    ? resolved.slice(1, -1).trim()
    : resolved
  if (!unquoted) throw new Error(`Expected a non-empty effect name, got "${value}".`)
  return unquoted
}

const effectFieldRanges: Readonly<Record<string, { min: number; max: number; allowLength?: boolean; percentScale?: boolean }>> = {
  blur: { min: 0, max: 128, allowLength: true },
  refraction: { min: 0, max: 32 },
  vibrancy: { min: 0, max: 2, percentScale: true },
  rim: { min: 0, max: 1, percentScale: true },
  spotX: { min: 0, max: 1, percentScale: true },
  spotY: { min: 0, max: 1, percentScale: true },
  spotIntensity: { min: 0, max: 1, percentScale: true },
}

function isEffectColorField(field: string): boolean {
  return field === "tint" || field === "color" || field.endsWith("Color") || field.endsWith("Tint")
}

function parseEffectParamValue(
  field: string,
  value: string,
  alphaRaw: string | undefined,
  variables: Variables,
  tokens: ColorTokens,
  rootFontSize: number,
  bindings: boolean,
): EffectParamCompiled {
  if (alphaRaw !== undefined || isEffectColorField(field)) {
    if (alphaRaw === undefined && !bindings) {
      const colorVar = parseColorVarRef(value, variables, tokens)
      if (colorVar) return colorVar
    }
    return glassTintColor(value, alphaRaw, variables, tokens, bindings)
  }
  const range = effectFieldRanges[field]
  if (range) {
    return glassNumber(value, variables, rootFontSize, range.min, range.max, `effect ${field}`, range)
  }
  const trimmed = value.trim()
  const varName = variablePattern.exec(trimmed)?.[1]
  if (varName && tokens.has(varName)) {
    return glassTintColor(trimmed, undefined, variables, tokens, bindings)
  }
  const affine = parseAffineVarRef(trimmed, "plain", variables, rootFontSize)
  if (affine) return affine
  const resolved = resolveVariables(trimmed, variables).trim()
  if (/^-?[\d.]+(?:px|rem)$/.test(resolved)) {
    return pixelLength(resolved, variables, rootFontSize)
  }
  if (/^-?(?:\d+(?:\.\d+)?|\.\d+)%$/.test(resolved)) {
    return Number(resolved.slice(0, -1)) / 100
  }
  if (/^-?(?:\d+(?:\.\d+)?|\.\d+)$/.test(resolved)) {
    return Number(resolved)
  }
  return glassTintColor(trimmed, undefined, variables, tokens, bindings)
}

function glassNumber(
  value: string, variables: Variables, rootFontSize: number, min: number, max: number, label: string,
  options?: { allowLength?: boolean; percentScale?: boolean },
): NumberValue {
  const varRef = parseAffineVarRef(
    value,
    options?.allowLength ? "length" : options?.percentScale ? "ratio" : "plain",
    variables,
    rootFontSize,
  )
  if (varRef) return varRef
  const resolved = resolveVariables(value, variables).trim()
  let parsed: number
  if (options?.allowLength && /^-?[\d.]+(?:px|rem)$/.test(resolved)) {
    parsed = pixelLength(resolved, variables, rootFontSize)
  } else if (options?.percentScale && /^-?(?:\d+(?:\.\d+)?|\.\d+)%$/.test(resolved)) {
    parsed = Number(resolved.slice(0, -1)) / 100
  } else {
    parsed = /^-?(?:\d+(?:\.\d+)?|\.\d+)$/.test(resolved) ? Number(resolved) : NaN
    if (options?.percentScale && Number.isFinite(parsed) && parsed > max) {
      parsed /= 100
    }
  }
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
    throw new Error(`Unsupported ${label} "${value}". Expected a number between ${min} and ${max}.`)
  }
  return parsed
}

function glassTintAlphaValue(value: string, variables: Variables): number {
  const resolved = resolveVariables(value, variables).trim()
  const match = /^(\d+(?:\.\d+)?|\.\d+)(%)?$/.exec(resolved)
  const alpha = match ? Number(match[1]) / 100 : NaN
  if (!(alpha >= 0 && alpha <= 1)) throw new Error(`Unsupported glass tint opacity "${value}".`)
  return alpha
}

function glassTintColor(
  value: string, alphaRaw: string | undefined, variables: Variables, tokens: ColorTokens, bindings: boolean,
): ColorValue {
  const trimmed = value.trim()
  const name = variablePattern.exec(trimmed)?.[1]
  if (bindings && name && !variables.has(name) && !tokens.has(name)) {
    return { binding: name, type: "color" }
  }
  const alpha = alphaRaw === undefined ? 1 : glassTintAlphaValue(alphaRaw, variables)
  if (trimmed.startsWith("#")) {
    const hex = hexColor(trimmed)
    if (alpha >= 1) return hex as PaintColor
    const base = hex.length === 9 ? hex.slice(0, 7) : hex
    const existingAlpha = hex.length === 9 ? parseInt(hex.slice(7, 9), 16) / 255 : 1
    const byte = Math.round(Math.max(0, Math.min(1, existingAlpha * alpha)) * 255).toString(16).padStart(2, "0")
    return `${base}${byte}` as PaintColor
  }
  return paintColor(trimmed, variables, tokens, alpha)
}

function hoverDeclarations(rule: UtilityRule, variant: string): UtilityNode[] {
  const media = rule.nodes.length === 1 ? rule.nodes[0] : undefined
  if (media?.kind === "at-rule" && media.name === "@media" && media.params === "(hover: hover)") {
    return media.nodes
  }
  if (rule.nodes.length > 0 && rule.nodes.every(node => isUtilityMetadata(node) || node.kind === "declaration")) {
    return rule.nodes
  }
  throw new Error(`Expected a ${variant}: color utility.`)
}

function sceneCondition(node: UtilityNode, rootFontSize: number): "dark" | number | undefined {
  if (node.kind !== "at-rule" || node.name !== "@media") return
  if (node.params === "(prefers-color-scheme: dark)") return "dark"
  const width = /^\(width\s*>=\s*([\d.]+)(rem|px)\)$/.exec(node.params)
  if (width) return Number(width[1]) * (width[2] === "rem" ? rootFontSize : 1)
}

function sceneBranches(nodes: readonly UtilityNode[], rootFontSize: number) {
  const breakpoints = new Set<number>()
  let hasDark = false
  function inspect(list: readonly UtilityNode[]): void {
    for (const node of list) {
      const condition = sceneCondition(node, rootFontSize)
      if (condition === "dark") hasDark = true
      else if (condition !== undefined) breakpoints.add(condition)
      if ("nodes" in node) inspect(node.nodes)
    }
  }
  inspect(nodes)
  if (!hasDark && !breakpoints.size) return
  const widths = [...breakpoints].sort((a, b) => a - b)
  function select(list: readonly UtilityNode[], width: number, dark: boolean): UtilityNode[] {
    const selected: UtilityNode[] = []
    for (const node of list) {
      const condition = sceneCondition(node, rootFontSize)
      if (!("nodes" in node)) selected.push(node)
      else if (condition === undefined) {
        const children = select(node.nodes, width, dark)
        if (children.length) selected.push({ ...node, nodes: children })
      } else if (condition === "dark" ? dark : width >= condition) {
        selected.push(...select(node.nodes, width, dark))
      }
    }
    return selected
  }
  return { widths, dark: hasDark, select: (width: number, dark: boolean) => select(nodes, width, dark) }
}

function groupStyle(
  nodes: readonly UtilityNode[], name: string | undefined, state: string, kind: StyleTarget,
  variables: Variables, tokens: ColorTokens, rootFontSize: number, bindings: boolean,
): CompiledGroupStyle {
  const variant = `group-${state}`
  const result: CompiledGroupStyle = name ? { name } : {}
  const stateNodes: UtilityNode[] = []
  for (const node of nodes) {
    if (isUtilityMetadata(node)) continue
    if (node.kind !== "declaration" || node.important || node.value === undefined) {
      throw new Error(`Only static ${variant}: utilities are supported.`)
    }
    if (node.property === "visibility") result.visibility = visibilityValue(node.value)
    else stateNodes.push(node)
  }
  if (stateNodes.length > 0) {
    Object.assign(result, lowerStateStyle(variant, stateNodes, kind, variables, tokens, rootFontSize, bindings))
  }
  return result
}

function selfAlignment(value: string): NonNullable<LayerChildProps["alignSelf"]> {
  if (value === "start" || value === "flex-start") return "start"
  if (value === "end" || value === "flex-end") return "end"
  if (value === "center") return "center"
  if (value === "stretch") return "stretch"
  throw new Error(`Unsupported self alignment "${value}". Use start, center, end, or stretch.`)
}

function justifyValue(value: string): Justify {
  if (value === "flex-start" || value === "start") return "start"
  if (value === "center") return "center"
  if (value === "flex-end" || value === "end") return "end"
  if (value === "space-between") return "between"
  if (value === "space-around") return "around"
  if (value === "space-evenly") return "evenly"
  throw new Error(`Unsupported justify-content "${value}". Use justify-start, justify-center, justify-end, justify-between, justify-around, or justify-evenly.`)
}

function unsupportedUtilityError(prop: string, value: string, kind: StyleTarget): Error {
  if (prop === "display") {
    if (value === "none") {
      return new Error('Use <Show when={...}> for conditional rendering (or "invisible" to keep layout space) instead of "hidden" (display: none).')
    }
    if (value === "flex" || value === "inline-flex") return new Error('Use <Row> or <Col> instead of "flex".')
    if (value === "grid" || value === "inline-grid") return new Error('Use <Grid> instead of "grid".')
    if (value === "block" || value === "inline" || value === "inline-block") {
      return new Error(`Sunglint uses <Row>, <Col>, <Layers>, <Grid>, and <Text>/<Paragraph> instead of "display: ${value}".`)
    }
  }
  if (prop === "flex-direction") return new Error('Use <Row> or <Col> instead of "flex-row" / "flex-col".')
  if (prop === "margin" || prop.startsWith("margin-")) {
    return new Error("Margins are not supported. Use gap-* on the parent <Row>/<Col>/<Grid> or padding (p-*) on the container.")
  }
  if (prop === "position" && (value === "relative" || value === "fixed")) {
    return new Error(`Use <Layers> with "absolute" children or <Overlay> instead of "${value}".`)
  }
  if (prop === "justify-content") return new Error("Use justify-* on <Row> or <Col>.")
  if (prop === "align-items") return new Error("Use items-* on <Row> or <Col>.")
  if (prop === "flex-wrap") return new Error('Use "flex-wrap" or "flex-nowrap" on <Row>.')
  if (prop === "gap") return new Error("Use gap-* on <Row>, <Col>, <Grid>, or <ScrollView>.")
  if (prop === "column-gap" || prop === "row-gap") return new Error("Use gap-x-* or gap-y-* on <Row>, <Col>, or <Grid>.")
  return new Error(`"${prop}: ${value}" is unsupported on a ${kind} component.`)
}

function milliseconds(value: string, variables: Variables, bindings: boolean): number | Binding<"time"> {
  const name = variablePattern.exec(value)?.[1]
  if (bindings && name && !variables.has(name)) return { binding: name, type: "time" }
  const resolved = resolveVariables(value, variables).trim()
  const time = /^(\d+(?:\.\d+)?|\.\d+)(ms|s)$/.exec(resolved)
  const result = time ? Number(time[1]) * (time[2] === "s" ? 1000 : 1) : NaN
  if (!Number.isFinite(result)) throw new Error(`Unsupported transition time "${resolved}".`)
  return result
}

function transitionDefaults(variables: Variables, bindings: boolean): Transition {
  const duration = variables.get("--default-transition-duration") ?? "150ms"
  const timing = variables.get("--default-transition-timing-function") ?? "ease"
  return { durationMs: milliseconds(duration, variables, bindings), easing: cssEasing(resolveVariables(timing, variables).trim()) }
}

function partialTransitionOptions(
  declarations: ReadonlyMap<string, string>,
  variables: Variables,
  bindings: boolean,
): PartialTransition {
  const out: PartialTransition = {}
  const rawDuration = declarations.get("transition-duration")
  if (rawDuration !== undefined && !rawDuration.startsWith("var(--tw-duration,")) {
    out.durationMs = milliseconds(rawDuration, variables, bindings)
  }
  const delay = declarations.get("transition-delay")
  if (delay !== undefined) {
    out.delayMs = milliseconds(delay, variables, bindings)
  }
  const rawTiming = declarations.get("transition-timing-function")
  if (rawTiming !== undefined && !rawTiming.startsWith("var(--tw-ease,")) {
    out.easing = cssEasing(resolveVariables(rawTiming, variables).trim())
  }
  return out
}

const cssEasings: Readonly<Partial<Record<string, AnimationEasing>>> = {
  linear: "linear",
  ease: [0.25, 0.1, 0.25, 1],
  "ease-in": [0.42, 0, 1, 1],
  "ease-out": [0, 0, 0.58, 1],
  "ease-in-out": [0.42, 0, 0.58, 1],
}

function cssEasing(value: string): AnimationEasing {
  if (Object.hasOwn(cssEasings, value)) return cssEasings[value]!
  const values = /^cubic-bezier\(([^)]+)\)$/.exec(value)?.[1].split(",").map(number =>
    /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(number.trim()) ? Number(number) : NaN)
  if (values?.length === 4 && values.every(Number.isFinite)) {
    const [x1, y1, x2, y2] = values
    if (x1 >= 0 && x1 <= 1 && x2 >= 0 && x2 <= 1) return [x1, y1, x2, y2]
  }
  throw new Error(`Unsupported transition easing "${value}". Use linear or a cubic Bézier curve.`)
}

const stateBySelector: Readonly<Record<string, { state: StateName; variant: string }>> = {
  "&:hover": { state: "hover", variant: "hover" },
  "&:active": { state: "pressed", variant: "active" },
  "&:focus": { state: "focused", variant: "focus" },
  "&:focus-visible": { state: "focusVisible", variant: "focus-visible" },
  "&:disabled": { state: "disabled", variant: "disabled" },
}

function lowerStateStyle(
  variant: string, declarations: readonly UtilityNode[], kind: StyleTarget,
  variables: Variables, tokens: ColorTokens, rootFontSize: number, bindings: boolean,
): CompiledStateStyle {
  const style: CompiledStateStyle = {}
  const values: UtilityNode[] = []
  for (const declaration of declarations) {
    if (isUtilityMetadata(declaration)) continue
    if (declaration.kind !== "declaration" || declaration.important || declaration.value === undefined) {
      throw new Error(`Expected a supported ${variant}: declaration.`)
    }
    if (declaration.property === "border-color" && kind !== "text") {
      style.borderColor = rectColor(declaration.value, variables, tokens, bindings)
    } else values.push(declaration)
  }
  const { opacity, transform, color, style: box, __hasVars: _hasVars, ...rest } = nativeProps(
    values, kind, variables, tokens, rootFontSize, bindings, new Set(),
  )
  if (Object.keys(rest).length || (box && Object.keys(box).some(key =>
    key !== "fill" && key !== "ring" && key !== "__shadows" && key !== "paintEffect" && key !== "backdropEffect")) ||
      (opacity !== undefined && typeof opacity !== "number" && !isCompiledVarRef(opacity))) {
    throw new Error(`${variant}: can change fill, border and text colors, rings, shadows, shader effects, opacity, and 2D/3D transforms.`)
  }
  if (opacity !== undefined) style.opacity = opacity
  if (transform !== undefined) style.transform = transform
  if (color !== undefined) style.color = color
  if (box?.ring !== undefined) style.ring = box.ring
  if (box?.__shadows !== undefined) style.__shadows = box.__shadows
  if (box?.paintEffect !== undefined) style.paintEffect = box.paintEffect
  if (box?.backdropEffect !== undefined) style.backdropEffect = box.backdropEffect
  if (box?.fill !== undefined) {
    if (typeof box.fill === "object" && "kind" in box.fill) throw new Error(`Use a solid ${variant}: fill color.`)
    style.fill = box.fill
  }
  return style
}

type TransitionChannel = "colors" | "transform" | "opacity" | "all"

function nativeProps(
  nodes: readonly UtilityNode[], kind: StyleTarget, variables: Variables, tokens: ColorTokens, rootFontSize: number, bindings: boolean,
  transitionChannels: ReadonlySet<TransitionChannel>,
): CompiledAppearance {
  const props: CompiledAppearance = {}
  const style: CompiledStyle = {}
  const customVars: Record<string, number | PaintColor> = {}
  let paintEffectName: string | undefined
  let backdropEffectName: string | undefined
  let twBackdropBlur: NumberValue | undefined
  const rawEffectParams = new Map<string, string>()
  const rawEffectAlphas = new Map<string, string>()
  const canUseBackdrop = kind !== "text" && kind !== "image"
  const gradient: { -readonly [K in keyof LinearGradient<ColorValue>]?: LinearGradient<ColorValue>[K] } = {}
  const transform: CompiledTransform = {}
  const transitions = new Map<string, string>()
  const textDeclarations = kind === "text" ? new Map<string, string>() : undefined
  const hasTransition = transitionChannels.size > 0
  let width: string | undefined
  let height: string | undefined
  let absolute = false
  let insetZero = false
  let sticky = false
  let stickyTop: number | undefined
  let stickyBottom: number | undefined
  let borderWidth: number | undefined
  let borderColor: ColorValue | undefined
  let shadow: string | undefined
  let shadowColor: string | undefined
  let shadowAlpha: number | undefined
  let insetShadow: string | undefined
  let insetShadowColor: string | undefined
  let insetShadowAlpha: number | undefined
  let edgePadding: Partial<Record<BoxEdge, number>> | undefined
  const sideBorders: Partial<Record<BoxEdge, Partial<BoxBorder<ColorValue>>>> = {}
  const stateBuckets = new Map<StateName, { variant: string; nodes: UtilityNode[] }>()
  const groupBuckets = new Map<"groupHover" | "groupFocusWithin" | "groupActive" | "groupDisabled", { name: string | undefined; state: string; nodes: UtilityNode[] }>()

  for (const node of nodes) {
    if (isUtilityMetadata(node)) continue
    if (kind !== "text" && node.kind === "at-rule" && node.name === "@supports" &&
        node.params === "(background-image: linear-gradient(in lab, red, red))" &&
        node.nodes.every(child => child.kind === "declaration" && child.property === "--tw-gradient-position")) {
      // Every Sunglint renderer uses the same Oklab interpolation.
      continue
    }
    if (node.kind === "rule") {
      if (node.selector.includes(":not(:last-child)")) {
        throw new Error("Use gap-* on <Row> or <Col> instead of space-x-*/space-y-*.")
      }
      const selector = groupSelector.exec(node.selector)
      if (selector) {
        const [, name, state] = selector
        const key =
          state === "hover" ? "groupHover" :
          state === "focus-within" ? "groupFocusWithin" :
          state === "active" ? "groupActive" : "groupDisabled"
        const inner = state === "hover" ? hoverDeclarations(node, "group-hover") : node.nodes
        let bucket = groupBuckets.get(key)
        if (!bucket) groupBuckets.set(key, bucket = { name, state, nodes: [] })
        else if (bucket.name !== name) throw new Error(`Use one ${state} group per component.`)
        bucket.nodes.push(...inner)
        continue
      }
      if (kind !== "scroll") {
        const mapped = stateBySelector[node.selector]
        if (!mapped) throw new Error("Use hover:, active:, focus:, focus-visible:, or disabled: for state styles.")
        const inner = mapped.state === "hover" ? hoverDeclarations(node, "hover") : node.nodes
        let bucket = stateBuckets.get(mapped.state)
        if (!bucket) stateBuckets.set(mapped.state, bucket = { variant: mapped.variant, nodes: [] })
        bucket.nodes.push(...inner)
        continue
      }
    }
    if (node.kind !== "declaration" || node.important || node.value === undefined) {
      throw new Error("Only static Tailwind utilities are supported.")
    }
    const { property: prop, value } = node
    if (textDeclarations && textProperties.has(prop)) {
      textDeclarations.set(prop, value)
      continue
    }
    const limit = sizeLimits.get(prop)
    const paddingSide = /^padding-(inline|block|top|right|bottom|left)$/.exec(prop)
    const borderSide = /^border-(inline|block|top|right|bottom|left)-(width|color|style)$/.exec(prop)
    const corner = cornerByProperty.get(prop)
    const stopColor = gradientColor.get(prop)
    const stopPosition = gradientPosition.get(prop)
    if (prop === "width") {
      width = value
    } else if (prop === "height") {
      height = value
    } else if (prop === "opacity") {
      props.opacity = opacityBinding(value, variables, bindings, rootFontSize)
    } else if (prop === "visibility") {
      props.visibility = visibilityValue(value)
    } else if (prop === "z-index") {
      const resolved = resolveVariables(value, variables).trim()
      const negative = /^calc\(\s*(\d+)\s*\*\s*-1\s*\)$/.exec(resolved)
      const index = negative ? -Number(negative[1]) : Number(resolved)
      if (!Number.isSafeInteger(index) || resolved === "") throw new Error(`Unsupported z-index "${value}".`)
      props.zIndex = index
    } else if (prop === "pointer-events" && (value === "auto" || value === "none")) {
      props.pointerEvents = value
    } else if (prop === "cursor" && kind !== "text" && kind !== "scroll" && cursors.has(value)) {
      props.cursor = value as PointerCursor
    } else if (prop === "object-fit" && kind === "image" && (value === "contain" || value === "cover" || value === "fill")) {
      props.fit = value
    } else if (limit) {
      if (value === "none" && prop.startsWith("max-")) delete props[limit]
      else props[limit] = dimensionValue(value, variables, rootFontSize, bindings)
    } else if (prop === "align-self") {
      props.alignSelf = selfAlignment(value)
    } else if (prop === "justify-self") {
      props.justifySelf = selfAlignment(value)
    } else if (prop === "place-self") {
      props.alignSelf = props.justifySelf = selfAlignment(value)
    } else if (prop === "align-items" && (kind === "stack" || kind === "container")) {
      props.align = value === "stretch" ? value : selfAlignment(value)
    } else if (prop === "justify-content" && kind === "stack") {
      props.justify = justifyValue(value)
    } else if (prop === "flex-wrap" && kind === "stack") {
      if (value === "wrap" || value === "nowrap") props.wrap = value === "wrap"
      else throw new Error(`Unsupported flex-wrap "${value}". Use flex-wrap or flex-nowrap on <Row>.`)
    } else if (prop === "overflow" && isContainerTarget(kind) && kind !== "scroll" && (value === "hidden" || value === "visible")) {
      props.clip = value === "hidden"
    } else if (prop === "grid-template-columns" && kind === "grid") {
      const repeat = /^repeat\(\s*(\d+),\s*minmax\(\s*0,\s*1fr\s*\)\s*\)$/.exec(value)
      const count = Number(repeat?.[1])
      if (!Number.isInteger(count) || count < 1 || count > 1024) throw new Error("Use grid-cols-N with 1 to 1024 columns on Grid.")
      props.columns = Array.from({ length: count }, () => ({ fraction: 1 }))
    } else if ((prop === "column-gap" || prop === "row-gap") && (kind === "grid" || kind === "stack")) {
      props[prop === "column-gap" ? "columnGap" : "rowGap"] = pixelLength(value, variables, rootFontSize)
    } else if ((prop === "grid-column" || prop === "grid-row") && kind === "grid-cell") {
      const span = /^span (\d+) \/ span \1$/.exec(value)
      const count = Number(span?.[1])
      if (!Number.isSafeInteger(count) || count < 1) throw new Error(`Unsupported grid span "${value}".`)
      props[prop === "grid-column" ? "columnSpan" : "rowSpan"] = count
    } else if (prop === "position" && value === "absolute") {
      absolute = true
    } else if (prop === "position" && value === "sticky") {
      sticky = true
    } else if (prop === "top") {
      stickyTop = pixelLength(value, variables, rootFontSize)
    } else if (prop === "bottom") {
      stickyBottom = pixelLength(value, variables, rootFontSize)
    } else if (prop === "inset" && pixelLength(value, variables, rootFontSize) === 0) {
      insetZero = true
    } else if (isContainerTarget(kind) && (prop === "padding" || (prop === "gap" && kind !== "layers" && kind !== "layout"))) {
      props[prop] = pixelLength(value, variables, rootFontSize)
    } else if (isContainerTarget(kind) && paddingSide) {
      const inset = pixelLength(value, variables, rootFontSize)
      edgePadding ??= {}
      for (const edge of edgesByAxis[paddingSide[1]]) edgePadding[edge] = inset
    } else if (prop === "flex-grow") {
      const grow = Number(resolveVariables(value, variables))
      if (!Number.isFinite(grow) || grow < 0) throw new Error(`Unsupported flex-grow "${value}".`)
      props.grow = grow
    } else if (prop === "flex-shrink") {
      const shrink = Number(resolveVariables(value, variables))
      if (!Number.isFinite(shrink) || shrink < 0) throw new Error(`Unsupported flex-shrink "${value}".`)
      props.shrink = shrink
    } else if (prop === "flex-basis") {
      props.basis = basisValue(value, variables, rootFontSize, bindings)
    } else if (prop === "flex") {
      const parsed = parseFlexShorthand(value, variables, rootFontSize, bindings)
      props.grow = parsed.grow
      props.shrink = parsed.shrink
      props.basis = parsed.basis
    } else if (kind === "text" && prop === "letter-spacing") {
      const spacing = letterSpacing(resolveVariables(value, variables), rootFontSize)
      if (spacing === undefined) throw new Error(`Unsupported letter-spacing "${value}".`)
      props.letterSpacing = spacing
    } else if (kind === "text" && prop === "text-transform") {
      if (value !== "uppercase" && value !== "lowercase" && value !== "capitalize" && value !== "none") {
        throw new Error(`Unsupported text-transform "${value}".`)
      }
      props.textTransform = value
    } else if (kind === "text" && prop === "--tw-numeric-spacing") {
      if (value === "tabular-nums") props.tabularNums = true
      else throw new Error(`Unsupported numeric spacing "${value}". Use tabular-nums.`)
    } else if (kind === "text" && prop === "--tw-tracking") {
      // Tailwind repeats the value in letter-spacing.
    } else if (kind === "text" && prop === "font-variant-numeric") {
      // Tailwind emits a composite declaration with tabular-nums, and a reset with normal-nums.
      if (value === "normal") props.tabularNums = false
    } else if (kind === "text" && prop === "color") {
      props.color = rectColor(value, variables, tokens, bindings)
    } else if (kind !== "text" && prop === "background-color") {
      style.fill = rectColor(value, variables, tokens, bindings)
    } else if (kind !== "text" && prop === "border-radius") {
      style.radius = radiusValue(value, variables, rootFontSize)
    } else if (kind !== "text" && corner) {
      const r = style.radius
      const isScalar = typeof r === "number" || isCompiledVarRef(r) || (r !== undefined && "binding" in r)
      const base = isScalar ? { topLeft: r, topRight: r, bottomRight: r, bottomLeft: r } : r
      style.radius = { ...base, [corner]: radiusValue(value, variables, rootFontSize) }
    } else if (kind !== "text" && prop === "border-width") {
      borderWidth = pixelLength(value, variables, rootFontSize)
    } else if (kind !== "text" && prop === "border-color") {
      borderColor = rectColor(value, variables, tokens, bindings)
    } else if (kind !== "text" && prop === "--tw-shadow") {
      shadow = value
    } else if (kind !== "text" && prop === "--tw-shadow-color") {
      shadowColor = value
    } else if (kind !== "text" && prop === "--tw-shadow-alpha") {
      shadowAlpha = opacityValue(value, variables)
    } else if (kind !== "text" && prop === "--tw-inset-shadow") {
      insetShadow = value
    } else if (kind !== "text" && prop === "--tw-inset-shadow-color") {
      insetShadowColor = value
    } else if (kind !== "text" && prop === "--tw-inset-shadow-alpha") {
      insetShadowAlpha = opacityValue(value, variables)
    } else if (kind !== "text" && prop === "--tw-ring-shadow") {
      const length = /0 0 0 calc\((.+) \+ var\(--tw-ring-offset-width\)\)/.exec(value)
      if (!length) throw new Error(`Unsupported ring width "${value}".`)
      ;(style.ring ??= {}).width = pixelLength(length[1], variables, rootFontSize)
    } else if (kind !== "text" && prop === "--tw-ring-color") {
      ;(style.ring ??= {}).color = rectColor(value, variables, tokens, bindings)
    } else if (kind !== "text" && prop === "--tw-ring-offset-width") {
      ;(style.ring ??= {}).offsetWidth = pixelLength(value, variables, rootFontSize)
    } else if (kind !== "text" && prop === "--tw-ring-offset-color") {
      ;(style.ring ??= {}).offsetColor = rectColor(value, variables, tokens, bindings)
    } else if (kind !== "text" && prop === "--tw-ring-offset-shadow" && value.includes("var(--tw-ring-offset-width)")) {
      // The offset color and width are emitted separately.
    } else if (kind !== "text" && prop === "--tw-gradient-position") {
      const direction = gradientDirection.get(value.replace(/\s+in oklab$/, ""))
      if (!direction) throw new Error("Use a named bg-linear-to-* direction.")
      gradient.direction = direction
    } else if (kind !== "text" && prop === "background-image" && (value === "none" || value === "linear-gradient(var(--tw-gradient-stops))")) {
      gradient.kind = value === "none" ? undefined : "linear-gradient"
    } else if (kind !== "text" && stopColor) {
      gradient[stopColor] = rectColor(value, variables, tokens, bindings)
    } else if (kind !== "text" && stopPosition) {
      const position = /^([\d.]+)%$/.exec(resolveVariables(value, variables))
      const amount = Number(position?.[1]) / 100
      if (!(amount >= 0 && amount <= 1)) throw new Error("Use a gradient stop position between 0% and 100%.")
      gradient[stopPosition] = amount
    } else if (kind !== "text" && (prop === "--tw-gradient-stops" || prop === "--tw-gradient-via-stops")) {
      if (prop === "--tw-gradient-via-stops" && value === "initial") delete gradient.via
    } else if (kind !== "text" && prop === "box-shadow" && value.endsWith("var(--tw-shadow)")) {
      // Tailwind emits this composite declaration alongside outer and inset shadows.
    } else if (kind !== "text" && prop === "--tw-backdrop-blur") {
      if (!canUseBackdrop) {
        throw new Error("Backdrop blur can only be used on box hosts and <Overlay>, not on <Image>.")
      }
      const blur = /^blur\((.+)\)$/.exec(value.trim())
      if (value.trim() !== "" && !blur) throw new Error(`Unsupported backdrop blur "${value}".`)
      twBackdropBlur = blur ? dimensionValue(blur[1], variables, rootFontSize, bindings) : 0
    } else if (kind !== "text" && prop === "--sunglint-paint") {
      paintEffectName = parseEffectName(value, variables)
    } else if (kind !== "text" && prop === "--sunglint-backdrop") {
      const name = parseEffectName(value, variables)
      if (!canUseBackdrop) {
        throw new Error(`Backdrop effect "${name}" can only be used on box hosts and <Overlay>, not on <Image>.`)
      }
      backdropEffectName = name
    } else if (kind !== "text" && prop.startsWith("--sunglint-effect-")) {
      const suffix = prop.slice("--sunglint-effect-".length)
      if (suffix.endsWith("-alpha") && suffix.length > "-alpha".length) {
        const field = kebabToCamel(suffix.slice(0, -"-alpha".length))
        rawEffectAlphas.set(field, value)
      } else if (suffix.length > 0) {
        const field = kebabToCamel(suffix)
        rawEffectParams.set(field, value)
        rawEffectAlphas.delete(field)
      }
    } else if (kind !== "text" && (prop === "backdrop-filter" || prop === "-webkit-backdrop-filter") &&
        value.startsWith("var(--tw-backdrop-blur, ")) {
      if (!canUseBackdrop) {
        throw new Error("Backdrop blur can only be used on box hosts and <Overlay>, not on <Image>.")
      }
      // The blur utility also emits the shared filter list.
    } else if (kind !== "text" && borderSide) {
      const [, side, field] = borderSide
      if (field === "style") {
        if (value !== "solid" && value !== "var(--tw-border-style)") throw new Error("Use a solid border.")
      } else {
        const update = field === "width" ? { width: pixelLength(value, variables, rootFontSize) } :
          { color: rectColor(value, variables, tokens, bindings) }
        for (const edge of edgesByAxis[side]) sideBorders[edge] = { ...sideBorders[edge], ...update }
      }
    } else if (prop === "--tw-translate-x" || prop === "--tw-translate-y") {
      transform[prop === "--tw-translate-x" ? "translateX" : "translateY"] =
        dimensionValue(value, variables, rootFontSize, bindings, true)
    } else if (prop === "translate" && (value === translateRule || value === "none")) {
      if (value === "none") {
        transform.translateX = 0
        transform.translateY = 0
      }
    } else if (prop === "--tw-scale-x" || prop === "--tw-scale-y") {
      transform[prop === "--tw-scale-x" ? "scaleX" : "scaleY"] = scaleValue(value, variables, bindings)
    } else if (prop === "--tw-scale-z") {
      // 2D renderer ignores the Z scale axis emitted alongside uniform scale utilities.
    } else if (prop === "scale") {
      if (value !== scaleRule) {
        delete transform.scaleX
        delete transform.scaleY
        transform.scale = scaleValue(value, variables, bindings)
      }
    } else if (prop === "rotate") {
      transform.rotation = angleValue(value, variables, bindings)
    } else if (prop === "--tw-rotate-x") {
      transform.rotateX = rotateFunctionAngle(value, "rotateX", variables, bindings)
    } else if (prop === "--tw-rotate-y") {
      transform.rotateY = rotateFunctionAngle(value, "rotateY", variables, bindings)
    } else if (prop === "--tw-rotate-z") {
      transform.rotation = rotateFunctionAngle(value, "rotateZ", variables, bindings)
    } else if (prop === "transform" && (value.replace(/\s+/g, " ").trim() === transformRule || value === "none")) {
      if (value === "none") {
        transform.translateX = 0
        transform.translateY = 0
        transform.scale = 1
        transform.rotation = 0
        transform.rotateX = 0
        transform.rotateY = 0
        delete transform.scaleX
        delete transform.scaleY
      }
    } else if (prop === "perspective") {
      const resolved = resolveVariables(value, variables).trim()
      transform.perspective = resolved === "none"
        ? 0
        : dimensionValue(value, variables, rootFontSize, bindings, false)
    } else if (prop === "backface-visibility") {
      transform.backfaceVisibility = visibilityValue(resolveVariables(value, variables).trim())
    } else if (prop === "transform-origin") {
      transform.origin = originValue(value, variables)
    } else if (prop === "transition-duration" || prop === "transition-timing-function" || prop === "transition-delay") {
      transitions.set(prop, value)
    } else if (prop === "transition-property" || prop === "--tw-duration" || prop === "--tw-ease") {
      // The supported transition utilities fix the channel set. Tailwind also emits the timing values directly.
    } else if (kind !== "text" && ((prop === "border-style" && value === "var(--tw-border-style)") ||
        ((prop === "border-style" || prop === "--tw-border-style") && value === "solid"))) {
      // BoxStyle draws a solid border.
    } else if (prop.startsWith("--") && !prop.startsWith("--tw-") && !prop.startsWith("--sunglint-")) {
      customVars[prop] = parseCustomVarDeclaration(value, variables, tokens, rootFontSize)
    } else {
      throw unsupportedUtilityError(prop, value, kind)
    }
  }
  for (const [key, bucket] of groupBuckets) {
    props[key] = groupStyle(bucket.nodes, bucket.name, bucket.state, kind, variables, tokens, rootFontSize, bindings)
  }
  for (const [state, bucket] of stateBuckets) {
    style[state] = lowerStateStyle(bucket.variant, bucket.nodes, kind, variables, tokens, rootFontSize, bindings)
  }
  if (borderWidth !== undefined || borderColor !== undefined) {
    style.border = {
      ...(borderWidth !== undefined ? { width: borderWidth } : {}),
      ...(borderColor !== undefined ? { color: borderColor } : {}),
    }
  }
  for (const edge of physicalEdges) {
    const border = sideBorders[edge]
    if (!border) continue
    const width = border.width ?? borderWidth
    const color = border.color ?? borderColor
    style[edgeBorder[edge]] = {
      ...(width !== undefined ? { width } : {}),
      ...(color !== undefined ? { color } : {}),
    }
  }
  if (edgePadding) {
    const padding = props.padding
    props.padding = typeof padding === "number" ? { top: padding, right: padding, bottom: padding, left: padding, ...edgePadding } : edgePadding
  }
  if (transform.scale === undefined && typeof transform.scaleX === "number" && transform.scaleX === transform.scaleY) {
    transform.scale = transform.scaleX
    delete transform.scaleX
    delete transform.scaleY
  }
  if (Object.keys(transform).length > 0) props.transform = transform
  if (hasTransition) {
    const opts = partialTransitionOptions(transitions, variables, bindings)
    const transition: CompiledTransition = { __defaults: transitionDefaults(variables, bindings) }
    if (transitionChannels.has("all")) {
      transition.all = opts
    } else {
      if (transitionChannels.has("colors")) transition.colors = opts
      if (transitionChannels.has("transform")) transition.transform = opts
      if (transitionChannels.has("opacity")) transition.opacity = opts
    }
    props.transition = transition
  } else if (transitions.size > 0) {
    const partial = partialTransitionOptions(transitions, variables, bindings)
    if (Object.keys(partial).length > 0) props.transition = { __timing: partial }
  }
  if (shadow !== undefined || shadowColor !== undefined || insetShadow !== undefined || insetShadowColor !== undefined) {
    const layers: ShadowPatch = {}
    if (shadowColor !== undefined) layers.outerColor = shadowPaint(shadowColor, variables, tokens, shadowAlpha)
    if (insetShadowColor !== undefined) layers.insetColor = shadowPaint(insetShadowColor, variables, tokens, insetShadowAlpha)
    if (shadow !== undefined) layers.outer = parseShadows(shadow, variables, tokens, rootFontSize)
    if (insetShadow !== undefined) layers.inset = parseShadows(insetShadow, variables, tokens, rootFontSize)
    style.__shadows = layers
  }
  const effectParams: Record<string, EffectParamCompiled> = {}
  for (const [field, raw] of rawEffectParams) {
    effectParams[field] = parseEffectParamValue(
      field, raw, rawEffectAlphas.get(field), variables, tokens, rootFontSize, bindings,
    )
  }
  if (twBackdropBlur !== undefined) {
    effectParams.blur = twBackdropBlur
  }
  const hasEffectParams = Object.keys(effectParams).length > 0
  if (paintEffectName !== undefined) {
    style.paintEffect = hasEffectParams ? { name: paintEffectName, params: effectParams } : { name: paintEffectName }
  }
  if (backdropEffectName !== undefined) {
    style.backdropEffect = hasEffectParams ? { name: backdropEffectName, params: effectParams } : { name: backdropEffectName }
  } else if (twBackdropBlur !== undefined || (hasEffectParams && paintEffectName === undefined)) {
    if (!canUseBackdrop) {
      throw new Error("Backdrop effect modifiers without --sunglint-paint can only be used on box hosts and <Overlay>, not on <Image>.")
    }
    style.backdropEffect = { params: effectParams }
  }
  if (gradient.kind) {
    if (!gradient.direction) throw new Error("Use a named bg-linear-to-* direction.")
    style.fill = { ...gradient, kind: gradient.kind, direction: gradient.direction,
      from: gradient.from ?? "transparent", to: gradient.to ?? "transparent" }
  }
  if (Object.keys(style).length > 0) props.style = style
  if (textDeclarations?.size) Object.assign(props, textStyle(textDeclarations, variables, rootFontSize))
  if (insetZero && !absolute) throw new Error("Use inset-0 with absolute inside a Layers container.")
  if ((stickyTop !== undefined || stickyBottom !== undefined) && !sticky) {
    throw new Error('Use "top-*" or "bottom-*" together with "sticky".')
  }
  if (sticky && stickyTop !== undefined && stickyBottom !== undefined) {
    throw new Error('Use either "top-*" or "bottom-*" with "sticky", not both.')
  }
  if (sticky) {
    props.sticky = stickyBottom !== undefined ? "bottom" : "top"
    const offset = stickyBottom ?? stickyTop
    if (offset !== undefined && offset !== 0) props.stickyOffset = offset
  }
  if (width !== undefined) props.width = sizeValue(width, variables, rootFontSize, bindings)
  if (height !== undefined) props.height = sizeValue(height, variables, rootFontSize, bindings)
  if (absolute) props.sizing = insetZero ? "matchParent" : "overlay"
  if (Object.keys(customVars).length > 0) props.vars = customVars
  if (containsVarRef(props)) props.__hasVars = true
  return props
}

export interface CreateCompilerOptions {
  themeFile?: string
  /** Resolve a non-builtin `@import` inside a theme stylesheet (e.g. relative CSS files). */
  resolveImport?: (specifier: string, fromFile?: string) => Promise<{ css: string; file?: string }> | { css: string; file?: string }
  /** Override the canonical Sunglint baseline stylesheet (defaults to `@sunglint/tailwind/theme.css`). */
  baseThemeCss?: string
}

export type TailwindCompiler = Awaited<ReturnType<typeof createCompiler>>

export async function createCompiler(
  defaultCss: string,
  themeCss: string,
  rootFontSize: number,
  themeFileOrOptions?: string | CreateCompilerOptions,
) {
  if (!Number.isFinite(rootFontSize) || rootFontSize <= 0) throw new Error("rootFontSize must be a positive number.")
  const options: CreateCompilerOptions = typeof themeFileOrOptions === "string"
    ? { themeFile: themeFileOrOptions }
    : (themeFileOrOptions ?? {})
  const themeFile = options.themeFile
  const baseThemeCss = options.baseThemeCss ?? builtinThemeCss

  // Tailwind's defaults, including its colour families. They are the theme's colours.
  const light = new Map<string, string>()
  parse(defaultCss).walkAtRules("theme", rule => readVariables(rule.nodes ?? [], light, false))

  // Load canonical Sunglint baseline (`packages/tailwind/theme.css`) for CJK-friendly font stacks and built-in
  // `@utility surface-*` / `glass-*` presets without marking baseline tokens as explicit app overrides.
  const baselineVars = new Map<string, string>()
  const baselineUtilities = new Map<string, string>()
  for (const node of parse(baseThemeCss).nodes) {
    if (node.type === "atrule" && node.name === "theme" && (node.params === "" || node.params === "static") && node.nodes) {
      readVariables(node.nodes, baselineVars, false)
    } else if (node.type === "atrule" && node.name === "utility" && node.params.trim() !== "" && node.nodes) {
      baselineUtilities.set(node.params.trim(), node.toString())
    }
  }
  light.set("--font-sans", baselineVars.get("--font-sans") ?? defaultFontFamily)
  light.set("--font-mono", baselineVars.get("--font-mono") ?? defaultMonoFamily)

  const darkOverrides = new Map<string, string>()
  // Fonts, radii and shadows come only from the app's theme file, so Tailwind's defaults never replace Sunglint's.
  const appVariables = new Map<string, string>()
  const appUtilityNames = new Set<string>()
  const effectiveThemeCssParts: string[] = []
  const visitedImports = new Set<string>(themeFile ? [themeFile] : [])

  async function ingestThemeCss(css: string, file?: string): Promise<void> {
    const root = parse(css, { from: file })
    const localParts: string[] = []
    for (const node of root.nodes) {
      if (node.type === "comment") continue
      if (node.type === "atrule" && node.name === "import") {
        const match = importTarget.exec(node.params.trim())
        const specifier = match ? (match[1] ?? match[2] ?? match[3] ?? match[4] ?? match[5]) : undefined
        if (!specifier) {
          throw node.error(`Unsupported @import "${node.params}". Expected a quoted CSS path or package specifier.`)
        }
        if (builtinImportSpecifiers.has(specifier)) continue
        if (!options.resolveImport) {
          throw node.error(`Cannot resolve @import "${specifier}" without a CSS loader.`)
        }
        const resolved = await options.resolveImport(specifier, file)
        const key = resolved.file ?? specifier
        if (visitedImports.has(key)) {
          throw node.error(`Circular @import "${specifier}".`)
        }
        visitedImports.add(key)
        await ingestThemeCss(resolved.css, resolved.file)
      } else if (node.type === "atrule" && node.name === "theme" && (node.params === "" || node.params === "static") && node.nodes) {
        readVariables(node.nodes, light, true)
        readVariables(node.nodes, appVariables, true)
        localParts.push(node.toString())
      } else if (node.type === "atrule" && node.name === "utility" && node.params.trim() !== "" && node.nodes) {
        appUtilityNames.add(node.params.trim())
        localParts.push(node.toString())
      } else if (node.type === "rule" && isDarkSelector(node.selector)) {
        readVariables(node.nodes, darkOverrides, true)
        localParts.push(node.toString())
      } else {
        throw node.error('Expected @import, @theme, @theme static, @utility, or a dark mode selector (:root[data-theme="dark"], [data-theme="dark"], .dark).')
      }
    }
    if (localParts.length > 0) effectiveThemeCssParts.push(localParts.join("\n"))
  }

  await ingestThemeCss(themeCss, themeFile)

  // Custom families: --color-brand-500 and friends. Missing steps are generated by createTheme.
  const custom = new Map<string, Partial<Record<Step, Color>>>()
  for (const [name, value] of appVariables) {
    const match = familyStep.exec(name)
    if (!match || !stepNames.has(match[2])) continue
    const [, family, step] = match
    if (tailwindFamilies.has(family) || family === "accent" || family === "base") {
      throw new Error(`${name} would change a built-in colour. Tailwind's families are fixed; define a custom family such as --color-brand-500.`)
    }
    let hex: Color
    try {
      hex = hexColor(resolveVariables(value, light))
    } catch {
      throw new Error(`Custom colour ${name} has an unsupported value "${value}".`)
    }
    if (!custom.has(family)) custom.set(family, {})
    custom.get(family)![Number(step) as Step] = hex
  }
  const isFamilyStep = (name: string) => {
    const match = familyStep.exec(name)
    return match !== null && stepNames.has(match[2]) && (tailwindFamilies.has(match[1]) || custom.has(match[1]) ||
      match[1] === "accent" || match[1] === "base")
  }

  // Every name className may paint with: family steps, the accent and base aliases, roles, white, black, app links.
  const colorTokens = new Map<string, ThemeColor>()
  for (const family of [...tailwindFamilies, ...custom.keys(), "accent", "base"]) {
    for (const step of steps) colorTokens.set(`--color-${family}-${step}`, `${family}-${step}` as ThemeColor)
  }
  for (const [name, role] of roleVariables) colorTokens.set(name, role)
  for (const name of fixedColors) colorTokens.set(`--color-${name}`, name as ThemeColor)
  const appLinks = new Set<string>()
  for (const name of appVariables.keys()) {
    if (name.startsWith("--color-") && !colorTokens.has(name)) {
      appLinks.add(name)
      colorTokens.set(name, name as `--color-${string}`)
    }
  }

  const families = new Set([...tailwindFamilies, ...custom.keys()])
  for (const [mode, declared] of [["light", appVariables], ["dark", darkOverrides]] as const) {
    const where = mode === "dark" ? " in dark mode" : ""
    for (const [name, value] of declared) {
      if (slotVariables.has(name)) {
        if (!families.has(value.trim())) {
          throw new Error(`${name}${where} must name a colour family, such as zinc or blue, or a custom family, not "${value}".`)
        }
      } else if (name.startsWith("--color-") && fixedColors.has(name.slice(8))) {
        throw new Error(`${name} is fixed. Link a role or app colour instead.`)
      } else if (name.startsWith("--color-") && !isFamilyStep(name)) {
        if (mode === "dark" && !roleVariables.has(name) && !appLinks.has(name)) {
          throw new Error(`Dark override ${name} must be a role or an app colour defined for light mode.`)
        }
        if (!colorLink(value, colorTokens)) {
          const kind = roleVariables.has(name) ? "is a role and" : "is an app colour and"
          throw new Error(`${name}${where} ${kind} must be a theme colour link or CSS colour, such as var(--color-green-100), ` +
            `color-mix(in srgb, var(--color-green-500) 12%, transparent), or #f3f1ec, not "${value}".`)
        }
      } else if (mode === "dark" && !designTokens.has(name)) {
        throw new Error(`Dark override ${name} must be a --theme-* family, a role or app colour link, or a font, radius or shadow.`)
      }
    }
  }
  const dark = new Map([...light, ...darkOverrides])

  // Declare the roles, aliases and custom steps so their utilities exist. Built-in surface/glass utilities come next
  // (skipping any name overridden by the app's own `@utility`), followed by the app's theme file.
  const placeholders = [...colorTokens.keys()]
    .filter(name => !light.has(name) || roleVariables.has(name))
    .map(name => `${name}: #000000;`).join(" ")
  const surfaceUtilitiesCss = [...baselineUtilities.entries()]
    .filter(([name]) => !appUtilityNames.has(name))
    .map(([, ruleCss]) => ruleCss)
    .join("\n")
  const effectiveThemeCss = effectiveThemeCssParts.join("\n")
  const expand = await prepareCandidates(`${defaultCss}\n@theme { ${placeholders} }\n${surfaceUtilitiesCss}\n${effectiveThemeCss}`)
  /** Host, classList and component tokens share validation, CSS ordering and responsive selection. */
  function prepare(kind: StyleTarget | "component", classes: string) {
    if (/[;{}]|\/\*|\*\//.test(classes)) throw new Error("Invalid Tailwind class list.")
    const tokens = classes.split(/\s+/)
    const markers = tokens.map(token => groupMarker.exec(token)).filter(marker => marker !== null)
    if (markers.length > 1 || (markers.length && kind !== "component" && !isContainerTarget(kind))) throw new Error("Use one group marker on a container.")
    const hoverGroup = markers[0] ? markers[0][1] ?? true : undefined
    const utilities = [...new Set(tokens.filter(token => !groupMarker.test(token)))]
    const transitionChannels = new Set<TransitionChannel>()
    for (const token of tokens) {
      if (token === "transition" || token === "transition-all") {
        transitionChannels.add("all")
      } else if (token === "transition-colors") {
        if (kind === "text") throw new Error("Text does not support transition-colors.")
        transitionChannels.add("colors")
      } else if (token === "transition-transform") {
        transitionChannels.add("transform")
      } else if (token === "transition-opacity") {
        transitionChannels.add("opacity")
      } else if (/^transition-/.test(token)) {
        throw new Error("Use transition, transition-all, transition-colors, transition-transform, or transition-opacity.")
      }
    }
    return { nodes: utilities.length ? expand(utilities) : [], hoverGroup, transitionChannels }
  }

  function lowerBranchable(
    nodes: readonly UtilityNode[],
    kind: StyleTarget,
    fontSize: number,
    bindings: boolean,
    transitionChannels: ReadonlySet<TransitionChannel>,
    hoverGroup: true | string | undefined,
    mode: "host" | "patch" | "component",
  ): CompiledAppearance {
    function lower(list: readonly UtilityNode[], variables: Variables): CompiledAppearance {
      const props = nativeProps(list, kind, variables, colorTokens, fontSize, bindings, transitionChannels)
      if (mode === "host") materializeClassFields(props as Record<string, unknown>, kind === "text")
      if (hoverGroup !== undefined && kind !== "text") props.hoverGroup = hoverGroup
      return props
    }
    const scene = sceneBranches(nodes, fontSize)
    if (!scene) return lower(nodes, light)
    const styles: CompiledAppearance[] = []
    for (const mode of scene.dark ? ["light", "dark"] : ["light"]) {
      for (const width of [-1, ...scene.widths]) {
        styles.push(lower(scene.select(width, mode === "dark"), mode === "dark" ? dark : light))
      }
    }
    return { ...styles[0], variants: { widths: scene.widths, dark: scene.dark, styles } }
  }

  const cache = new Map<string, CompiledAppearance>()
  const componentCache = new Map<string, CompiledComponentClass>()
  function cached<T>(entries: Map<string, T>, key: string, build: () => T): T {
    const hit = entries.get(key)
    if (hit !== undefined) return hit
    const value = build()
    if (entries.size >= 512) entries.delete(entries.keys().next().value!)
    entries.set(key, value)
    return value
  }

  return {
    rootFontSize,
    /** A patch may still receive other writers. Only a complete host can resolve defaults. */
    style(kind: StyleTarget, classes: string, bindings = false, fontSize = rootFontSize, mode: "host" | "patch" = "host"): CompiledAppearance {
      const normalized = classes.trim()
      if (!normalized) return {}
      return cached(cache, `${kind}:${bindings}:${fontSize}:${mode}:${normalized}`, () => {
        const { nodes, hoverGroup, transitionChannels } = prepare(kind, normalized)
        return lowerBranchable(nodes, kind, fontSize, bindings, transitionChannels, hoverGroup, mode)
      })
    },
    componentStyle(classes: string, bindings = false, fontSize = rootFontSize): CompiledComponentClass {
      const normalized = classes.trim()
      if (!normalized) return {}
      return cached(componentCache, `${bindings}:${fontSize}:${normalized}`, () => {
        const { nodes, hoverGroup, transitionChannels } = prepare("component", normalized)
        const { box, text } = partitionComponentNodes(nodes)
        const result: CompiledComponentClass = {}
        if (box.length || hoverGroup !== undefined) {
          result.box = lowerBranchable(box, "stack", fontSize, bindings, transitionChannels, hoverGroup, "component")
        }
        if (text.length) result.text = lowerBranchable(text, "text", fontSize, bindings, new Set(), undefined, "component")
        return result
      })
    },
    /**
     * The theme config for one mode: its families, custom families, role and app links, and any fonts, radii and
     * shadows the theme file sets. `createTheme(config, mode)` turns it into a theme.
     */
    theme(mode: string, fontSize = rootFontSize): ThemeConfig {
      if (mode !== "light" && mode !== "dark") throw new Error('Expected "light" or "dark".')
      const variables = mode === "dark" ? dark : light
      const set = (name: string) => appVariables.has(name) || (mode === "dark" && darkOverrides.has(name))
      const config: {
        -readonly [Key in keyof ThemeConfig]: Key extends "links" | "scales" | "typography" | "radius" | "shadows"
          ? Record<string, unknown> : ThemeConfig[Key]
      } = {}
      for (const [name, slot] of slotVariables) {
        const value = variables.get(name)
        if (value !== undefined) config[slot] = value.trim()
      }
      if (custom.size > 0) config.scales = Object.fromEntries(custom)
      for (const [name, value] of variables) {
        if (!roleVariables.has(name) && !appLinks.has(name)) continue
        if (roleVariables.has(name) && !set(name)) continue
        (config.links ??= {})[roleVariables.get(name) ?? name] = colorLink(value, colorTokens)!
      }
      for (const [name, key] of Object.entries(fontTokens)) {
        if (set(name)) (config.typography ??= {})[key] = resolveVariables(variables.get(name)!, variables).trim()
      }
      for (const [name, key] of Object.entries(radiusTokens)) {
        if (set(name)) (config.radius ??= {})[key] = pixelLength(variables.get(name)!, variables, fontSize)
      }
      for (const [name, key] of Object.entries(shadowTokens)) {
        if (set(name)) {
          (config.shadows ??= {})[key] = parseShadows(variables.get(name)!, variables, colorTokens, fontSize) as BoxShadow[]
        }
      }
      return config as ThemeConfig
    },
  }
}

/**
 * A role or app colour value: a theme link (`var(--color-green-100)` -> "green-100", `color-mix(...)` -> "green-100/12")
 * or a direct CSS colour literal normalized to hex. App colours can't link to other app colours, so links never chain.
 */
function colorLink(value: string, tokens: ColorTokens): string | undefined {
  value = value.trim()
  const mix = mixPattern.exec(value)
  const name = variablePattern.exec(mix ? mix[1].trim() : value)?.[1]
  if (name) {
    const target = tokens.get(name)
    if (!target || target.startsWith("--")) return undefined
    if (!mix) return target
    const percent = /^(\d+(?:\.\d+)?|\.\d+)%$/.exec(mix[2])
    return percent && Number(percent[1]) <= 100 ? `${target}/${Number(percent[1])}` : undefined
  }
  if (mix) return undefined
  try {
    return hexColor(value)
  } catch {
    return undefined
  }
}

const hexLiteralPattern = /^#[\da-f]{6}(?:[\da-f]{2})?$/i

/** Classes that painted white, black, or a raw hex literal, which do not follow dark mode. The plugin warns about them. */
export function fixedColorWarnings(appearance: CompiledAppearance): string[] {
  function visit(value: unknown, found: Set<string>): void {
    if (typeof value === "string") {
      const name = value.split("/")[0]
      if (fixedColors.has(name)) found.add(name)
      else if (hexLiteralPattern.test(value)) found.add(value)
    } else if (value && typeof value === "object") {
      for (const child of Object.values(value)) visit(child, found)
    }
  }
  const found = new Set<string>()
  const { variants } = appearance
  if (variants?.dark) {
    const count = variants.widths.length + 1
    const dark = new Set<string>()
    visit(variants.styles.slice(0, count), found)
    visit(variants.styles.slice(count), dark)
    for (const name of found) if (!dark.has(name)) found.delete(name)
  } else visit(appearance, found)
  return [...found].map(name => `${name} does not follow dark mode. Use a semantic colour or a dark: override when the colour should adapt.`)
}
