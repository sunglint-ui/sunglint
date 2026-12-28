import { hasAnimationTiming, isAnimatedValue, isMappedSource } from "../render/animation"
import type { PaintColor } from "../render/theme"
import { readMergedKey } from "./reactive"
import type { ClassValue, StyleVars } from "./views"

export const TW_STYLE_FILL = 1 << 0
export const TW_STYLE_RADIUS = 1 << 1
export const TW_STYLE_BORDER_WIDTH = 1 << 2
export const TW_STYLE_BORDER_COLOR = 1 << 3
export const TW_STYLE_EXTRA = 1 << 4

export const TW_BOX_STYLE = 1 << 0
export const TW_BOX_PAD_ALL = 1 << 1
export const TW_BOX_PAD_T = 1 << 2
export const TW_BOX_PAD_R = 1 << 3
export const TW_BOX_PAD_B = 1 << 4
export const TW_BOX_PAD_L = 1 << 5
export const TW_BOX_GAP = 1 << 6
export const TW_BOX_WIDTH = 1 << 7
export const TW_BOX_HEIGHT = 1 << 8
export const TW_BOX_EXTRA = 1 << 9
const TW_BOX_PAD_EDGES = TW_BOX_PAD_T | TW_BOX_PAD_R | TW_BOX_PAD_B | TW_BOX_PAD_L

/** Monomorphic structured box-style patch emitted by `@sunglint/tailwind`. */
export class TwStyle {
  readonly mask: number
  readonly fill: unknown
  readonly radius: unknown
  readonly borderWidth: unknown
  readonly borderColor: unknown
  readonly extra: Record<string, unknown> | null

  constructor(
    mask: number,
    fill: unknown,
    radius: unknown,
    borderWidth: unknown,
    borderColor: unknown,
    extra: Record<string, unknown> | null,
  ) {
    this.mask = mask
    this.fill = fill
    this.radius = radius
    this.borderWidth = borderWidth
    this.borderColor = borderColor
    this.extra = extra
  }
}

export function twStyle(
  mask: number,
  fill?: unknown,
  radius?: unknown,
  borderWidth?: unknown,
  borderColor?: unknown,
  extra: Record<string, unknown> | null = null,
): TwStyle {
  return new TwStyle(mask, fill, radius, borderWidth, borderColor, extra)
}

/** Monomorphic structured box-channel patch emitted by `@sunglint/tailwind`. */
export class TwBox {
  readonly mask: number
  readonly style: TwStyle | null
  readonly padT: number
  readonly padR: number
  readonly padB: number
  readonly padL: number
  readonly gap: unknown
  readonly width: unknown
  readonly height: unknown
  readonly extra: Record<string, unknown> | null

  constructor(
    mask: number,
    style: TwStyle | null,
    padT: number,
    padR: number,
    padB: number,
    padL: number,
    gap: unknown,
    width: unknown,
    height: unknown,
    extra: Record<string, unknown> | null,
  ) {
    this.mask = mask
    this.style = style
    this.padT = padT
    this.padR = padR
    this.padB = padB
    this.padL = padL
    this.gap = gap
    this.width = width
    this.height = height
    this.extra = extra
  }
}

export function twBox(
  mask: number,
  style: TwStyle | null = null,
  padT = 0,
  padR = 0,
  padB = 0,
  padL = 0,
  gap?: unknown,
  width?: unknown,
  height?: unknown,
  extra: Record<string, unknown> | null = null,
): TwBox {
  return new TwBox(mask, style, padT, padR, padB, padL, gap, width, height, extra)
}

export type TwChannelValue = TwBox | Record<string, unknown>
export type TwChannel = TwChannelValue | (() => TwChannelValue)

/** Structural protocol for compiled dual-channel Tailwind class tokens produced by `@sunglint/tailwind`. */
export interface CompiledClassToken {
  readonly __sunglintTw: true
  readonly box?: TwChannel
  readonly text?: TwChannel
  /** Ordered composition. A resolved record cannot represent a reset followed by a partial write. */
  readonly parts?: readonly CompiledClassToken[]
}

/** Monomorphic compiled dual-channel token class for Bun AOT direct slot access. */
export class TwClassToken implements CompiledClassToken {
  readonly __sunglintTw = true as const
  readonly box: TwChannel | undefined
  readonly text: TwChannel | undefined
  readonly parts: readonly CompiledClassToken[] | undefined

  constructor(
    box: TwChannel | undefined,
    text: TwChannel | undefined,
    parts: readonly CompiledClassToken[] | undefined,
  ) {
    this.box = box
    this.text = text
    this.parts = parts
  }
}

export function twTok(box?: TwChannel, text?: TwChannel): TwClassToken {
  return new TwClassToken(box, text, undefined)
}

/** Compile-time reference to a runtime custom CSS variable (`var(--name, fallback)` or affine `calc(...)`). */
export interface CompiledVarRef {
  readonly __sunglintVar: string
  readonly kind: "number" | "color"
  readonly fallback?: number | PaintColor
  readonly scale?: number
  readonly offset?: number
}

export function isCompiledClassToken(value: unknown): value is CompiledClassToken {
  if (value instanceof TwClassToken) return true
  return typeof value === "object" && value !== null && (value as { __sunglintTw?: unknown }).__sunglintTw === true
}

export function isCompiledVarRef(value: unknown): value is CompiledVarRef {
  return typeof value === "object" && value !== null && typeof (value as { __sunglintVar?: unknown }).__sunglintVar === "string"
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

const stateKeys = new Set(["hover", "pressed", "active", "focused", "focus", "focusVisible", "disabled"])
const groupKeys = new Set(["groupHover", "groupFocusWithin", "groupActive", "groupDisabled"])

const transitionChannelKeys = ["all", "colors", "transform", "opacity"] as const
const defaultTwDurationMs = 150
const defaultTwEasing = [0.4, 0, 0.2, 1] as const
const deepMergedTopKeys = new Set([
  "transform", "vars", "__font",
])

const numberSourceTopKeys = new Set(["opacity", "width", "height", "basis"])
const identityOneKeys = new Set(["opacity", "scale", "scaleX", "scaleY"])

function isSignalLike(value: unknown): value is { get(): unknown } {
  return typeof value === "object" && value !== null && typeof (value as { get?: unknown }).get === "function"
}

function unwrapNumeric(value: unknown): number | undefined {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined
  if (isAnimatedValue(value)) return value.peek()
  if (isSignalLike(value)) {
    const v = value.get()
    return typeof v === "number" && Number.isFinite(v) ? v : undefined
  }
  if (isMappedSource(value)) {
    const inner = unwrapNumeric(value.source)
    if (inner === undefined) return undefined
    const mapped = value.map(inner)
    return Number.isFinite(mapped) ? mapped : undefined
  }
  return undefined
}

function resolveVarRef(
  ref: CompiledVarRef,
  vars: Record<string, unknown> | undefined,
  propKey: string,
  allowNumberSource: boolean,
): unknown {
  const raw = vars?.[ref.__sunglintVar]
  if (ref.kind === "color") {
    if (raw !== undefined) return raw
    return ref.fallback ?? "transparent"
  }
  const scale = ref.scale ?? 1
  const offset = ref.offset ?? 0
  const hasAffine = ref.scale !== undefined || ref.offset !== undefined
  if (raw === undefined) {
    if (typeof ref.fallback === "number") return hasAffine ? offset + ref.fallback * scale : ref.fallback
    if (hasAffine) return offset
    return identityOneKeys.has(propKey) ? 1 : 0
  }
  if (typeof raw === "number") {
    return hasAffine ? offset + raw * scale : raw
  }
  if (allowNumberSource) {
    if (isMappedSource(raw)) {
      return hasAffine
        ? { source: raw.source, map: (x: number) => offset + raw.map(x) * scale }
        : raw
    }
    if (isAnimatedValue(raw) || isSignalLike(raw)) {
      return hasAffine
        ? { source: raw, map: (x: number) => offset + x * scale }
        : raw
    }
  }
  const numeric = unwrapNumeric(raw)
  if (numeric !== undefined) return hasAffine ? offset + numeric * scale : numeric
  if (typeof ref.fallback === "number") return hasAffine ? offset + ref.fallback * scale : ref.fallback
  return hasAffine ? offset : (identityOneKeys.has(propKey) ? 1 : 0)
}

function resolveVarObject(
  obj: Record<string, unknown>,
  vars: Record<string, unknown> | undefined,
  allowNumberSource: boolean,
): Record<string, unknown> {
  let next: Record<string, unknown> | undefined
  for (const key of Object.keys(obj)) {
    const val = obj[key]
    if (isCompiledVarRef(val)) {
      next ??= { ...obj }
      next[key] = resolveVarRef(val, vars, key, allowNumberSource)
    } else if (Array.isArray(val)) {
      let arrNext: unknown[] | undefined
      for (let i = 0; i < val.length; i++) {
        const item = val[i]
        if (isCompiledVarRef(item)) {
          arrNext ??= [...val]
          arrNext[i] = resolveVarRef(item, vars, key, false)
        } else if (isPlainObject(item)) {
          const resolvedItem = resolveVarObject(item, vars, false)
          if (resolvedItem !== item) {
            arrNext ??= [...val]
            arrNext[i] = resolvedItem
          }
        }
      }
      if (arrNext) {
        next ??= { ...obj }
        next[key] = arrNext
      }
    } else if (isPlainObject(val) && !isAnimatedValue(val) && !isSignalLike(val) && !isMappedSource(val)) {
      const childAllowSource = key === "transform" || key === "params"
      const resolved = resolveVarObject(val, vars, childAllowSource)
      if (resolved !== val) {
        next ??= { ...obj }
        next[key] = resolved
      }
    }
  }
  return next ?? obj
}

function copyWithoutKey(source: Record<string, unknown>, omitA?: string, omitB?: string): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  const keys = Object.keys(source)
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i]
    if (key !== omitA && key !== omitB) {
      const val = source[key]
      if (val !== undefined) out[key] = val
    }
  }
  return out
}

// An absent layer leaves that channel alone, [] clears it. Color and geometry are independent writers.
function finishShadows(style: Record<string, unknown>): Record<string, unknown> {
  const patch = style.__shadows
  if (!isPlainObject(patch)) return style
  const shadow = style.shadow
  const next = copyWithoutKey(style, "__shadows", "shadow")
  if (patch.inset !== undefined || patch.outer !== undefined || shadow !== undefined) {
    const previous = Array.isArray(shadow) ? shadow : shadow ? [shadow] : []
    function layers(inset: boolean, value: unknown, tint: unknown) {
      const list = Array.isArray(value) ? value : previous.filter(layer => Boolean(layer.inset) === inset)
      return tint === undefined ? list : list.map(layer => ({ ...layer, color: tint }))
    }
    next.shadow = [...layers(true, patch.inset, patch.insetColor), ...layers(false, patch.outer, patch.outerColor)]
  }
  return next
}

// Standalone Tailwind `backdrop-blur-*` compiles as an unnamed blur patch so `cn("backdrop-glass", "backdrop-blur-[2px]")`
// preserves the active named shader; host materialization resolves any remaining unnamed blur patch to the built-in `"blur"`.
function finishBackdropEffect(style: Record<string, unknown>): Record<string, unknown> {
  const bd = style.backdropEffect
  if (!isPlainObject(bd) || bd.name !== undefined) return style
  const params = isPlainObject(bd.params) ? bd.params : undefined
  if (params?.blur !== undefined) {
    const out = copyWithoutKey(style)
    out.backdropEffect = { name: "blur", params }
    return out
  }
  return style
}

function finishStyleFields(style: Record<string, unknown>): Record<string, unknown> {
  return finishBackdropEffect(finishShadows(style))
}

function mergeEffectSpecs(
  base: Record<string, unknown>,
  override: Record<string, unknown>,
): Record<string, unknown> {
  // An unnamed patch modifies the active effect. Switching names forgets every previous parameter.
  if (override.name !== undefined && base.name !== undefined && override.name !== base.name) return override
  const name = override.name ?? base.name
  let params: unknown
  if (isPlainObject(base.params) && isPlainObject(override.params)) {
    params = mergeDefined(base.params, override.params)
  } else {
    params = override.params ?? base.params
  }
  const out: Record<string, unknown> = {}
  if (name !== undefined) out.name = name
  if (params !== undefined) out.params = params
  return out
}

function mergeBorderSpec(base: Record<string, unknown>, override: Record<string, unknown>): Record<string, unknown> {
  const width = override.width !== undefined ? override.width : base.width
  const color = override.color !== undefined ? override.color : base.color
  if (width !== undefined && color !== undefined) return { width, color }
  if (width !== undefined) return { width }
  if (color !== undefined) return { color }
  return {}
}

/** Merge every field that the override defines. Rare specs use it, so no list of their fields can go out of date. */
function mergeDefined(base: Record<string, unknown>, override: Record<string, unknown>): Record<string, unknown> {
  const out = copyWithoutKey(base)
  const keys = Object.keys(override)
  for (let i = 0; i < keys.length; i++) {
    const value = override[keys[i]]
    if (value !== undefined) out[keys[i]] = value
  }
  return out
}

function mergeShadowPatch(base: Record<string, unknown>, override: Record<string, unknown>): Record<string, unknown> {
  return {
    inset: override.inset !== undefined ? override.inset : base.inset,
    insetColor: override.insetColor !== undefined ? override.insetColor : base.insetColor,
    outer: override.outer !== undefined ? override.outer : base.outer,
    outerColor: override.outerColor !== undefined ? override.outerColor : base.outerColor,
  }
}

function mergePaddingScalar(top: unknown, right: unknown, bottom: unknown, left: unknown): Record<string, unknown> {
  if (top !== undefined && right !== undefined && bottom !== undefined && left !== undefined) {
    return { top, right, bottom, left }
  }
  const out: Record<string, unknown> = {}
  if (top !== undefined) out.top = top
  if (right !== undefined) out.right = right
  if (bottom !== undefined) out.bottom = bottom
  if (left !== undefined) out.left = left
  return out
}

const OWN_STYLE = 1 << 0
const OWN_PADDING = 1 << 1
const OWN_BORDER = 1 << 2

interface FoldOwnership {
  mask: number
}

function mergeBorderInto(
  out: Record<string, unknown>,
  overrideBorder: Record<string, unknown>,
  own: FoldOwnership | undefined,
): void {
  const prev = out.border
  if (!isPlainObject(prev)) {
    out.border = overrideBorder
    if (own) own.mask &= ~OWN_BORDER
    return
  }
  const nextW = overrideBorder.width
  const nextC = overrideBorder.color
  if (own && (own.mask & OWN_BORDER) !== 0 && prev.width !== undefined && prev.color !== undefined) {
    if (nextW !== undefined) prev.width = nextW
    if (nextC !== undefined) prev.color = nextC
    return
  }
  out.border = mergeBorderSpec(prev, overrideBorder)
  if (own) own.mask |= OWN_BORDER
}

function mergeStyleObjects(
  base: Record<string, unknown>,
  override: Record<string, unknown>,
  own?: FoldOwnership,
): Record<string, unknown> {
  const overrideSetsPaintEffect = override.paintEffect !== undefined
  const overrideSetsFill = override.fill !== undefined
  const omitBaseKey = overrideSetsPaintEffect && !overrideSetsFill
    ? "fill"
    : overrideSetsFill && !overrideSetsPaintEffect
      ? "paintEffect"
      : undefined
  const omitShadows = override.shadow !== undefined && base.__shadows !== undefined ? "__shadows" : undefined

  let out: Record<string, unknown>
  if (omitBaseKey !== undefined || omitShadows !== undefined) {
    out = copyWithoutKey(base, omitBaseKey, omitShadows)
    if (own) {
      own.mask |= OWN_STYLE
      own.mask &= ~OWN_BORDER
    }
  } else if (own && (own.mask & OWN_STYLE) !== 0) {
    out = base
  } else {
    out = { ...base }
    if (own) {
      own.mask |= OWN_STYLE
      own.mask &= ~OWN_BORDER
    }
  }

  if (overrideSetsFill) out.fill = override.fill
  if (override.radius !== undefined) out.radius = override.radius
  if (override.opacity !== undefined) out.opacity = override.opacity
  if (override.color !== undefined) out.color = override.color
  if (override.borderColor !== undefined) out.borderColor = override.borderColor
  if (override.font !== undefined) out.font = override.font
  if (override.visibility !== undefined) out.visibility = override.visibility
  if (override.name !== undefined) out.name = override.name
  if (override.shadow !== undefined) out.shadow = override.shadow

  if (overrideSetsPaintEffect) {
    const val = override.paintEffect
    out.paintEffect = isPlainObject(out.paintEffect) && isPlainObject(val)
      ? mergeEffectSpecs(out.paintEffect, val)
      : val
  }
  if (override.backdropEffect !== undefined) {
    const val = override.backdropEffect
    out.backdropEffect = isPlainObject(out.backdropEffect) && isPlainObject(val)
      ? mergeEffectSpecs(out.backdropEffect, val)
      : val
  }
  if (override.border !== undefined) {
    const val = override.border
    if (isPlainObject(val)) mergeBorderInto(out, val, own)
    else {
      out.border = val
      if (own) own.mask &= ~OWN_BORDER
    }
  }
  if (override.borderTop !== undefined) {
    const val = override.borderTop
    out.borderTop = isPlainObject(out.borderTop) && isPlainObject(val) ? mergeBorderSpec(out.borderTop, val) : val
  }
  if (override.borderRight !== undefined) {
    const val = override.borderRight
    out.borderRight = isPlainObject(out.borderRight) && isPlainObject(val) ? mergeBorderSpec(out.borderRight, val) : val
  }
  if (override.borderBottom !== undefined) {
    const val = override.borderBottom
    out.borderBottom = isPlainObject(out.borderBottom) && isPlainObject(val) ? mergeBorderSpec(out.borderBottom, val) : val
  }
  if (override.borderLeft !== undefined) {
    const val = override.borderLeft
    out.borderLeft = isPlainObject(out.borderLeft) && isPlainObject(val) ? mergeBorderSpec(out.borderLeft, val) : val
  }
  if (override.ring !== undefined) {
    const val = override.ring
    out.ring = isPlainObject(out.ring) && isPlainObject(val) ? mergeDefined(out.ring, val) : val
  }
  if (override.transform !== undefined) {
    const val = override.transform
    out.transform = isPlainObject(out.transform) && isPlainObject(val) ? mergeDefined(out.transform, val) : val
  }
  if (override.__shadows !== undefined) {
    const val = override.__shadows
    out.__shadows = isPlainObject(out.__shadows) && isPlainObject(val) ? mergeShadowPatch(out.__shadows, val) : val
  }
  if (override.hover !== undefined) {
    const val = override.hover
    out.hover = isPlainObject(out.hover) && isPlainObject(val) ? mergeStyleObjects(out.hover, val) : val
  }
  if (override.pressed !== undefined) {
    const val = override.pressed
    out.pressed = isPlainObject(out.pressed) && isPlainObject(val) ? mergeStyleObjects(out.pressed, val) : val
  }
  if (override.active !== undefined) {
    const val = override.active
    out.active = isPlainObject(out.active) && isPlainObject(val) ? mergeStyleObjects(out.active, val) : val
  }
  if (override.focused !== undefined) {
    const val = override.focused
    out.focused = isPlainObject(out.focused) && isPlainObject(val) ? mergeStyleObjects(out.focused, val) : val
  }
  if (override.focus !== undefined) {
    const val = override.focus
    out.focus = isPlainObject(out.focus) && isPlainObject(val) ? mergeStyleObjects(out.focus, val) : val
  }
  if (override.focusVisible !== undefined) {
    const val = override.focusVisible
    out.focusVisible = isPlainObject(out.focusVisible) && isPlainObject(val) ? mergeStyleObjects(out.focusVisible, val) : val
  }
  if (override.disabled !== undefined) {
    const val = override.disabled
    out.disabled = isPlainObject(out.disabled) && isPlainObject(val) ? mergeStyleObjects(out.disabled, val) : val
  }
  return out
}

function mergeTimingSpec(base: Record<string, unknown> | undefined, override: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  const durationMs = override.durationMs !== undefined ? override.durationMs : base?.durationMs
  const easing = override.easing !== undefined ? override.easing : base?.easing
  const delayMs = override.delayMs !== undefined ? override.delayMs : base?.delayMs
  const hitstopMs = override.hitstopMs !== undefined ? override.hitstopMs : base?.hitstopMs
  const spring = override.spring !== undefined ? override.spring : base?.spring
  if (durationMs !== undefined) out.durationMs = durationMs
  if (easing !== undefined) out.easing = easing
  if (delayMs !== undefined) out.delayMs = delayMs
  if (hitstopMs !== undefined) out.hitstopMs = hitstopMs
  if (spring !== undefined) out.spring = spring
  return out
}

function mergeFontParts(base: Record<string, unknown>, override: Record<string, unknown>): Record<string, unknown> {
  return {
    style: override.style !== undefined ? override.style : base.style,
    weight: override.weight !== undefined ? override.weight : base.weight,
    size: override.size !== undefined ? override.size : base.size,
    family: override.family !== undefined ? override.family : base.family,
    defaultFamily: override.defaultFamily !== undefined ? override.defaultFamily : base.defaultFamily,
  }
}

function mergeTransitionObjects(
  base: Record<string, unknown>,
  override: Record<string, unknown>,
): Record<string, unknown> {
  const normBase: Record<string, unknown> = hasAnimationTiming(base) ? { all: mergeTimingSpec(undefined, base) } : base
  const normOverride: Record<string, unknown> = hasAnimationTiming(override) ? { all: mergeTimingSpec(undefined, override) } : override
  const out: Record<string, unknown> = copyWithoutKey(normBase)

  if (isPlainObject(normOverride.__timing)) {
    const patch = normOverride.__timing
    out.__timing = mergeTimingSpec(isPlainObject(out.__timing) ? out.__timing : undefined, patch)
    for (let i = 0; i < transitionChannelKeys.length; i++) {
      const ch = transitionChannelKeys[i]
      if (isPlainObject(out[ch])) {
        out[ch] = mergeTimingSpec(out[ch] as Record<string, unknown>, patch)
      }
    }
  }

  const okeys = Object.keys(normOverride)
  for (let i = 0; i < okeys.length; i++) {
    const key = okeys[i]
    if (key === "__timing") continue
    const val = normOverride[key]
    if (val === undefined) continue
    if (
      (key === "all" || key === "colors" || key === "transform" || key === "opacity") &&
      isPlainObject(val)
    ) {
      const pending = isPlainObject(out.__timing) ? out.__timing : undefined
      out[key] = mergeTimingSpec(pending, val)
    } else {
      out[key] = val
    }
  }
  return out
}

function materializeFont(record: Record<string, unknown>): void {
  const parts = record.__font as {
    style?: string
    weight?: number
    size?: number
    family?: string
    defaultFamily?: string
  } | undefined
  if (!parts) return
  const stylePrefix = parts.style === "italic" || parts.style === "oblique" ? `${parts.style} ` : ""
  const weight = parts.weight ?? 400
  const size = parts.size ?? 14
  const family = parts.family ?? parts.defaultFamily ?? "system-ui, sans-serif"
  record.font = `${stylePrefix}${weight} ${size}px ${family}`
  record.__font = undefined
}

export function mergeAppearanceField(
  target: Record<string, unknown>,
  key: string,
  val: unknown,
  own?: FoldOwnership,
): void {
  if (val === undefined) return
  switch (key) {
    case "style": {
      const prev = target.style
      if (isPlainObject(prev) && isPlainObject(val)) {
        target.style = mergeStyleObjects(prev, val, own)
      } else {
        target.style = val
        if (own) own.mask &= ~(OWN_STYLE | OWN_BORDER)
      }
      return
    }
    case "groupHover":
    case "groupFocusWithin":
    case "groupActive":
    case "groupDisabled": {
      const prev = target[key]
      target[key] = isPlainObject(prev) && isPlainObject(val) ? mergeStyleObjects(prev, val) : val
      return
    }
    case "transition": {
      const prev = target.transition
      target.transition = isPlainObject(prev) && isPlainObject(val) ? mergeTransitionObjects(prev, val) : val
      return
    }
    case "padding": {
      if (typeof val === "number") {
        if (target.paddingX !== undefined) target.paddingX = undefined
        if (target.paddingY !== undefined) target.paddingY = undefined
        target.padding = val
        if (own) own.mask &= ~OWN_PADDING
      } else if (isPlainObject(val)) {
        const prev = target.padding
        const x = target.paddingX ?? (typeof prev === "number" ? prev : undefined)
        const y = target.paddingY ?? (typeof prev === "number" ? prev : undefined)
        const p = isPlainObject(prev) ? prev : undefined
        const top = val.top !== undefined ? val.top : (p?.top !== undefined ? p.top : y)
        const right = val.right !== undefined ? val.right : (p?.right !== undefined ? p.right : x)
        const bottom = val.bottom !== undefined ? val.bottom : (p?.bottom !== undefined ? p.bottom : y)
        const left = val.left !== undefined ? val.left : (p?.left !== undefined ? p.left : x)
        if (own && (own.mask & OWN_PADDING) !== 0 && p && p.top !== undefined && p.right !== undefined && p.bottom !== undefined && p.left !== undefined) {
          if (top !== undefined) p.top = top
          if (right !== undefined) p.right = right
          if (bottom !== undefined) p.bottom = bottom
          if (left !== undefined) p.left = left
        } else {
          target.padding = mergePaddingScalar(top, right, bottom, left)
          if (own) own.mask |= OWN_PADDING
        }
        if (target.paddingX !== undefined) target.paddingX = undefined
        if (target.paddingY !== undefined) target.paddingY = undefined
      } else {
        target.padding = val
        if (own) own.mask &= ~OWN_PADDING
      }
      return
    }
    case "paddingX":
    case "paddingY": {
      if (typeof val === "number" && isPlainObject(target.padding)) {
        const edges = target.padding
        if (own && (own.mask & OWN_PADDING) !== 0 && edges.top !== undefined && edges.right !== undefined && edges.bottom !== undefined && edges.left !== undefined) {
          if (key === "paddingX") { edges.left = val; edges.right = val }
          else { edges.top = val; edges.bottom = val }
        } else {
          target.padding = key === "paddingX"
            ? mergePaddingScalar(edges.top, val, edges.bottom, val)
            : mergePaddingScalar(val, edges.right, val, edges.left)
          if (own) own.mask |= OWN_PADDING
        }
        if (target[key] !== undefined) target[key] = undefined
      } else {
        target[key] = val
      }
      return
    }
    case "transform": {
      const prev = target.transform
      target.transform = isPlainObject(prev) && isPlainObject(val) ? mergeDefined(prev, val) : val
      return
    }
    case "__font": {
      const prev = target.__font
      target.__font = isPlainObject(prev) && isPlainObject(val) ? mergeFontParts(prev, val) : val
      return
    }
    case "vars": {
      const prev = target.vars
      if (isPlainObject(prev) && isPlainObject(val)) {
        const merged = copyWithoutKey(prev)
        const vkeys = Object.keys(val)
        for (let i = 0; i < vkeys.length; i++) merged[vkeys[i]] = val[vkeys[i]]
        target.vars = merged
      } else {
        target.vars = val
      }
      return
    }
    case "font":
      if (target.__font !== undefined) target.__font = undefined
      target.font = val
      return
    default:
      target[key] = val
  }
}

// Only these fields have cross-writer state. Scalars use the normal JSX last-defined lookup so a
// shadowed spread getter contributes neither a value nor a reactive subscription.
const compoundFields = new Set(["style", "transition", "font", "padding", "paddingX", "paddingY", ...groupKeys, ...deepMergedTopKeys])
type ScalarWriters = Map<string, object[]>

function mergeAppearanceRecord(
  target: Record<string, unknown>,
  source: Record<string, unknown>,
  isText: boolean,
  writers?: ScalarWriters,
  own?: FoldOwnership,
): void {
  const keys = Object.keys(source)
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i]
    if (key === "class" || key === "className") {
      applyClassValue(target, source[key], isText, false, writers, own)
    } else if (key === "classList") continue
    else if (!writers || compoundFields.has(key)) mergeAppearanceField(target, key, source[key], own)
    else {
      const previous = writers.get(key)
      if (previous) previous.push(source)
      else writers.set(key, [source])
    }
  }
}

export function materializeHostAppearance(
  record: Record<string, unknown>,
  isText: boolean,
  extraVars?: StyleVars,
): void {
  materializeClassFields(record, isText)
  const recordVars = isPlainObject(record.vars) ? record.vars : undefined
  let vars: Record<string, unknown> | undefined
  if (recordVars && extraVars) {
    vars = copyWithoutKey(recordVars)
    const ekeys = Object.keys(extraVars)
    for (let i = 0; i < ekeys.length; i++) {
      const k = ekeys[i]
      const v = (extraVars as Record<string, unknown>)[k]
      if (v !== undefined) vars[k] = v
    }
  } else {
    vars = (extraVars as Record<string, unknown> | undefined) ?? recordVars
  }
  if (record.vars !== undefined) record.vars = undefined
  const hadVarsMarker = record.__hasVars !== undefined
  if (hadVarsMarker) record.__hasVars = undefined
  if (hadVarsMarker || vars !== undefined) {
    const rkeys = Object.keys(record)
    for (let i = 0; i < rkeys.length; i++) {
      const key = rkeys[i]
      if (!hostAppearanceProps.has(key)) continue
      const val = record[key]
      if (val === undefined) continue
      if (isCompiledVarRef(val)) {
        record[key] = resolveVarRef(val, vars, key, numberSourceTopKeys.has(key))
      } else if (isPlainObject(val) && !isAnimatedValue(val) && !isSignalLike(val) && !isMappedSource(val)) {
        record[key] = resolveVarObject(val, vars, key === "transform")
      }
    }
  }
}

function hasAnyDefinedKey(obj: Record<string, unknown>): boolean {
  const keys = Object.keys(obj)
  for (let i = 0; i < keys.length; i++) if (obj[keys[i]] !== undefined) return true
  return false
}

/** Finish partial class fields without resolving runtime variables (also used by the static compiler). */
export function materializeClassFields(record: Record<string, unknown>, isText: boolean): void {
  if (isText) materializeFont(record)
  if (isPlainObject(record.style)) {
    const style = record.style
    let next = finishStyleFields(style)
    for (const key of stateKeys) {
      const state = style[key]
      if (!isPlainObject(state)) continue
      const resolved = finishStyleFields(state)
      if (resolved === state) continue
      if (next === style) next = copyWithoutKey(style)
      next[key] = hasAnyDefinedKey(resolved) ? resolved : undefined
    }
    if (next !== style) {
      record.style = hasAnyDefinedKey(next) ? compactDefined(next) : undefined
    }
  }
  for (const key of groupKeys) {
    const group = record[key]
    if (!isPlainObject(group)) continue
    const resolved = finishStyleFields(group)
    if (resolved === group) continue
    record[key] = hasAnyDefinedKey(resolved) ? resolved : undefined
  }
  if (isPlainObject(record.transition)) {
    const transition = record.transition
    if (!hasAnimationTiming(transition)) {
      const cleaned: Record<string, unknown> = {}
      let count = 0
      const defaults = isPlainObject(transition.__defaults) ? transition.__defaults : undefined
      const tkeys = Object.keys(transition)
      for (let i = 0; i < tkeys.length; i++) {
        const key = tkeys[i]
        const val = transition[key]
        if (key === "__timing" || key === "__defaults" || val === undefined) continue
        count++
        if (
          (key === "all" || key === "colors" || key === "transform" || key === "opacity") &&
          isPlainObject(val)
        ) {
          if (val.spring !== undefined) {
            cleaned[key] = val
          } else {
            const entry: Record<string, unknown> = {
              durationMs: val.durationMs ?? defaults?.durationMs ?? defaultTwDurationMs,
              easing: val.easing ?? defaults?.easing ?? defaultTwEasing,
            }
            if (val.delayMs !== undefined) entry.delayMs = val.delayMs
            if (val.hitstopMs !== undefined) entry.hitstopMs = val.hitstopMs
            cleaned[key] = entry
          }
        } else {
          cleaned[key] = val
        }
      }
      record.transition = count === 0 ? undefined : cleaned
    }
  }
}

function compactDefined(record: Record<string, unknown>): Record<string, unknown> {
  const keys = Object.keys(record)
  for (let i = 0; i < keys.length; i++) {
    if (record[keys[i]] === undefined) return copyWithoutKey(record)
  }
  return record
}

function checkClassString(value: unknown): void {
  if (typeof value === "string" && value !== "") {
    throw new Error(
      `Uncompiled Tailwind class string "${value}" reached runtime. Keep Tailwind classes static in class="...", classList={{ ... }}, or cn("...", ...).`,
    )
  }
}

function materializeTwStyle(st: TwStyle): Record<string, unknown> {
  const sm = st.mask
  const out: Record<string, unknown> = {}
  if ((sm & TW_STYLE_FILL) !== 0) out.fill = st.fill
  if ((sm & TW_STYLE_RADIUS) !== 0) out.radius = st.radius
  const hasBw = (sm & TW_STYLE_BORDER_WIDTH) !== 0
  const hasBc = (sm & TW_STYLE_BORDER_COLOR) !== 0
  if (hasBw && hasBc) out.border = { width: st.borderWidth, color: st.borderColor }
  else if (hasBw) out.border = { width: st.borderWidth }
  else if (hasBc) out.border = { color: st.borderColor }
  if ((sm & TW_STYLE_EXTRA) !== 0 && st.extra !== null) {
    return mergeStyleObjects(out, st.extra)
  }
  return out
}

/** Exact inverse projection of `emitStructuredBox` for cold/mixed record merging and `{...spread}` writers. */
function materializeTwBox(box: TwBox): Record<string, unknown> {
  const m = box.mask
  const out: Record<string, unknown> = (m & TW_BOX_EXTRA) !== 0 && box.extra !== null ? copyWithoutKey(box.extra) : {}
  if ((m & TW_BOX_STYLE) !== 0 && box.style !== null) out.style = materializeTwStyle(box.style)
  if ((m & TW_BOX_PAD_ALL) !== 0) {
    out.padding = box.padT
  } else if ((m & TW_BOX_PAD_EDGES) !== 0) {
    if ((m & TW_BOX_PAD_EDGES) === TW_BOX_PAD_EDGES) {
      out.padding = { top: box.padT, right: box.padR, bottom: box.padB, left: box.padL }
    } else {
      const p: Record<string, unknown> = {}
      if ((m & TW_BOX_PAD_T) !== 0) p.top = box.padT
      if ((m & TW_BOX_PAD_R) !== 0) p.right = box.padR
      if ((m & TW_BOX_PAD_B) !== 0) p.bottom = box.padB
      if ((m & TW_BOX_PAD_L) !== 0) p.left = box.padL
      out.padding = p
    }
  }
  if ((m & TW_BOX_GAP) !== 0) out.gap = box.gap
  if ((m & TW_BOX_WIDTH) !== 0) out.width = box.width
  if ((m & TW_BOX_HEIGHT) !== 0) out.height = box.height
  return out
}

/** Pack a pure hot plain box record (e.g. from `preFoldStaticClassToken`) into a flat `TwBox`, or `undefined` if cold keys exist. */
function tryPackPureTwBox(record: Record<string, unknown>): TwBox | undefined {
  let bMask = 0
  let styleObj: TwStyle | null = null
  let padT = 0, padR = 0, padB = 0, padL = 0
  let gap: unknown, width: unknown, height: unknown

  const keys = Object.keys(record)
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i]
    const v = record[k]
    if (v === undefined) continue
    if (k === "style") {
      if (!isPlainObject(v)) return undefined
      let sMask = 0
      let sFill: unknown, sRadius: unknown, sBw: unknown, sBc: unknown
      const skeys = Object.keys(v)
      for (let j = 0; j < skeys.length; j++) {
        const sk = skeys[j]
        const sv = v[sk]
        if (sv === undefined) continue
        if (isCompiledVarRef(sv)) return undefined
        if (sk === "fill") { sMask |= TW_STYLE_FILL; sFill = sv }
        else if (sk === "radius") { sMask |= TW_STYLE_RADIUS; sRadius = sv }
        else if (sk === "border") {
          if (!isPlainObject(sv)) return undefined
          const bkeys = Object.keys(sv)
          if (bkeys.length === 0) return undefined
          for (let b = 0; b < bkeys.length; b++) {
            const bk = bkeys[b]
            const bv = sv[bk]
            if (isCompiledVarRef(bv)) return undefined
            if (bk === "width") { sMask |= TW_STYLE_BORDER_WIDTH; sBw = bv }
            else if (bk === "color") { sMask |= TW_STYLE_BORDER_COLOR; sBc = bv }
            else return undefined
          }
        } else return undefined
      }
      if (sMask !== 0) {
        bMask |= TW_BOX_STYLE
        styleObj = new TwStyle(sMask, sFill, sRadius, sBw, sBc, null)
      }
    } else if (k === "padding") {
      if (typeof v === "number" && Number.isFinite(v)) {
        bMask |= TW_BOX_PAD_ALL
        padT = v
      } else if (isPlainObject(v)) {
        const pkeys = Object.keys(v)
        if (pkeys.length === 0) return undefined
        for (let p = 0; p < pkeys.length; p++) {
          const pk = pkeys[p]
          const pv = v[pk]
          if (typeof pv !== "number" || !Number.isFinite(pv)) return undefined
          if (pk === "top") { bMask |= TW_BOX_PAD_T; padT = pv }
          else if (pk === "right") { bMask |= TW_BOX_PAD_R; padR = pv }
          else if (pk === "bottom") { bMask |= TW_BOX_PAD_B; padB = pv }
          else if (pk === "left") { bMask |= TW_BOX_PAD_L; padL = pv }
          else return undefined
        }
      } else return undefined
    } else if (!isCompiledVarRef(v) && k === "gap") { bMask |= TW_BOX_GAP; gap = v }
    else if (!isCompiledVarRef(v) && k === "width") { bMask |= TW_BOX_WIDTH; width = v }
    else if (!isCompiledVarRef(v) && k === "height") { bMask |= TW_BOX_HEIGHT; height = v }
    else return undefined
  }
  return bMask !== 0 ? new TwBox(bMask, styleObj, padT, padR, padB, padL, gap, width, height, null) : undefined
}

/** Preserve operation boundaries with monomorphic TwClassToken instances. Repeated cn(previous, next) links in O(1). */
export function composeClassValues(inputs: readonly ClassValue[]): CompiledClassToken | undefined {
  let allTokens = true
  for (let i = 0; i < inputs.length; i++) {
    if (!isCompiledClassToken(inputs[i])) { allTokens = false; break }
  }
  if (allTokens) {
    return inputs.length < 2
      ? (inputs[0] as CompiledClassToken | undefined)
      : new TwClassToken(undefined, undefined, inputs as readonly CompiledClassToken[])
  }
  const parts: CompiledClassToken[] = []
  function collect(items: readonly ClassValue[]): void {
    for (let i = 0; i < items.length; i++) {
      const item = items[i]
      if (isCompiledClassToken(item)) parts.push(item)
      else if (Array.isArray(item)) collect(item)
      else checkClassString(item)
    }
  }
  collect(inputs)
  return parts.length < 2 ? parts[0] : new TwClassToken(undefined, undefined, parts)
}

function isPlainStaticChannel(ch: TwChannel | undefined): boolean {
  if (ch === undefined) return true
  if (typeof ch === "function") return false
  if (ch instanceof TwBox) {
    if ((ch.mask & TW_BOX_EXTRA) !== 0 && ch.extra !== null && !isPlainStaticChannel(ch.extra)) return false
    const st = ch.style
    if (st !== null && (st.mask & TW_STYLE_EXTRA) !== 0 && st.extra !== null) {
      if (st.extra.shadow !== undefined || st.extra.paintEffect !== undefined || st.extra.backdropEffect !== undefined) {
        return false
      }
    }
    return true
  }
  if (ch.__hasVars !== undefined || ch.vars !== undefined) return false
  if (ch.font !== undefined) return false
  const style = ch.style
  if (isPlainObject(style)) {
    if (style.shadow !== undefined || style.paintEffect !== undefined || style.backdropEffect !== undefined) {
      return false
    }
  }
  return true
}

function canPreFoldStaticToken(root: CompiledClassToken): boolean {
  const stack: CompiledClassToken[] = [root]
  while (stack.length > 0) {
    const tok = stack.pop()!
    if (!isPlainStaticChannel(tok.box) || !isPlainStaticChannel(tok.text)) return false
    if (tok.parts) {
      for (let i = 0; i < tok.parts.length; i++) stack.push(tok.parts[i])
    }
  }
  return true
}

// Reusable non-reentrant scratch stack for the SCALAR phase (drained to a local stack before any RECORD demotion/callback).
const fastFoldStack: unknown[] = []

function finishMaterializedRecord(
  out: Record<string, unknown>,
  isText: boolean,
  extraVars: StyleVars | undefined,
): Record<string, unknown> {
  materializeHostAppearance(out, isText, extraVars)
  if (
    out.__font === undefined && "__font" in out ||
    out.vars === undefined && "vars" in out ||
    out.__hasVars === undefined && "__hasVars" in out ||
    out.paddingX === undefined && "paddingX" in out ||
    out.paddingY === undefined && "paddingY" in out ||
    out.style === undefined && "style" in out ||
    out.transition === undefined && "transition" in out
  ) {
    return copyWithoutKey(out)
  }
  return out
}

/**
 * Single-pass monotonic `SCALAR → RECORD` fold for box-channel appearance resolution.
 * Pure `TwClassToken`/`TwBox` trees stay in local scalar registers with zero intermediate allocations;
 * upon encountering any cold/extra/variant/plain leaf, accumulated scalars materialize once into `out`
 * and the remaining stack continues in source order through the canonical record merger (never restarting).
 */
function resolveBoxSinglePass(
  input: unknown,
  hostProps: boolean,
  multiSegment: boolean,
  extraVars: StyleVars | undefined,
): Record<string, unknown> {
  let padKind = 0 // 0 = none, 1 = scalar (padAll), 2 = edges (padEdges bitmask)
  let padAll = 0
  let padEdges = 0
  let padT = 0
  let padR = 0
  let padB = 0
  let padL = 0
  let hasGap = false
  let gapVal: unknown = undefined
  let hasWidth = false
  let widthVal: unknown = undefined
  let hasHeight = false
  let heightVal: unknown = undefined
  let sMask = 0
  let sFill: unknown = undefined
  let sRadius: unknown = undefined
  let sBw: unknown = undefined
  let sBc: unknown = undefined

  let cur: unknown
  if (multiSegment) {
    const segs = input as readonly unknown[]
    const len = segs.length
    if (len === 0) return {}
    cur = segs[0]
    for (let i = len - 1; i > 0; i--) fastFoldStack.push(segs[i])
  } else {
    cur = input
  }

  let demoteItem: unknown = undefined
  let demoted = false
  for (;;) {
    let box: TwBox | null = null
    if (cur instanceof TwClassToken) {
      const parts = cur.parts
      if (parts !== undefined) {
        const plen = parts.length
        if (plen > 0) {
          for (let i = plen - 1; i > 0; i--) fastFoldStack.push(parts[i])
          cur = parts[0]
          continue
        }
      } else {
        const ch = cur.box
        if (ch instanceof TwBox) box = ch
        else if (ch !== undefined) { demoteItem = cur; demoted = true; break }
      }
    } else if (cur instanceof TwBox) {
      box = cur
    } else if (cur !== undefined && cur !== null && cur !== false && cur !== "") {
      demoteItem = cur; demoted = true; break
    }

    if (box !== null) {
      const m = box.mask
      const st = box.style
      if ((m & TW_BOX_EXTRA) !== 0 || (st instanceof TwStyle && (st.mask & TW_STYLE_EXTRA) !== 0)) {
        demoteItem = box; demoted = true; break
      }
      if (st instanceof TwStyle) {
        const sm = st.mask
        if ((sm & TW_STYLE_FILL) !== 0) { sMask |= TW_STYLE_FILL; sFill = st.fill }
        if ((sm & TW_STYLE_RADIUS) !== 0) { sMask |= TW_STYLE_RADIUS; sRadius = st.radius }
        if ((sm & TW_STYLE_BORDER_WIDTH) !== 0) { sMask |= TW_STYLE_BORDER_WIDTH; sBw = st.borderWidth }
        if ((sm & TW_STYLE_BORDER_COLOR) !== 0) { sMask |= TW_STYLE_BORDER_COLOR; sBc = st.borderColor }
      }
      if ((m & TW_BOX_PAD_ALL) !== 0) {
        padKind = 1
        padAll = box.padT
        padEdges = 0
      } else if ((m & TW_BOX_PAD_EDGES) !== 0) {
        if (padKind === 1) {
          padT = padAll; padR = padAll; padB = padAll; padL = padAll
          padEdges = TW_BOX_PAD_EDGES
          padKind = 2
        } else if (padKind === 0) {
          padKind = 2
          padEdges = 0
        }
        if ((m & TW_BOX_PAD_T) !== 0) { padT = box.padT; padEdges |= TW_BOX_PAD_T }
        if ((m & TW_BOX_PAD_R) !== 0) { padR = box.padR; padEdges |= TW_BOX_PAD_R }
        if ((m & TW_BOX_PAD_B) !== 0) { padB = box.padB; padEdges |= TW_BOX_PAD_B }
        if ((m & TW_BOX_PAD_L) !== 0) { padL = box.padL; padEdges |= TW_BOX_PAD_L }
      }
      if ((m & TW_BOX_GAP) !== 0) { hasGap = true; gapVal = box.gap }
      if ((m & TW_BOX_WIDTH) !== 0) { hasWidth = true; widthVal = box.width }
      if ((m & TW_BOX_HEIGHT) !== 0) { hasHeight = true; heightVal = box.height }
    }

    if (fastFoldStack.length === 0) break
    cur = fastFoldStack.pop()
  }

  const out: Record<string, unknown> = {}
  if (padKind === 1) {
    out.padding = padAll
  } else if (padKind === 2) {
    if (padEdges === TW_BOX_PAD_EDGES) {
      out.padding = { top: padT, right: padR, bottom: padB, left: padL }
    } else {
      const p: Record<string, unknown> = {}
      if ((padEdges & TW_BOX_PAD_T) !== 0) p.top = padT
      if ((padEdges & TW_BOX_PAD_R) !== 0) p.right = padR
      if ((padEdges & TW_BOX_PAD_B) !== 0) p.bottom = padB
      if ((padEdges & TW_BOX_PAD_L) !== 0) p.left = padL
      out.padding = p
    }
  }
  if (hasGap) out.gap = gapVal
  if (hasWidth) out.width = widthVal
  if (hasHeight) out.height = heightVal
  if (sMask !== 0) {
    const style: Record<string, unknown> = {}
    if ((sMask & TW_STYLE_FILL) !== 0) style.fill = sFill
    if ((sMask & TW_STYLE_RADIUS) !== 0) style.radius = sRadius
    const hasBw = (sMask & TW_STYLE_BORDER_WIDTH) !== 0
    const hasBc = (sMask & TW_STYLE_BORDER_COLOR) !== 0
    if (hasBw && hasBc) style.border = { width: sBw, color: sBc }
    else if (hasBw) style.border = { width: sBw }
    else if (hasBc) style.border = { color: sBc }
    out.style = style
  }
  if (!demoted) return out

  const pending = fastFoldStack.length > 0 ? fastFoldStack.slice() : undefined
  fastFoldStack.length = 0
  const own: FoldOwnership = { mask: OWN_STYLE | OWN_BORDER | OWN_PADDING }
  applyClassValue(out, demoteItem, false, hostProps, undefined, own)
  if (pending !== undefined) {
    for (let i = pending.length - 1; i >= 0; i--) {
      applyClassValue(out, pending[i], false, hostProps, undefined, own)
    }
  }
  return finishMaterializedRecord(out, false, extraVars)
}

/**
 * Flatten a pure static composite `CompiledClassToken` (e.g. a cached `cva()` variant combo) into a single
 * monomorphic `TwClassToken` with pre-folded `box`/`text` channels, preserving composition semantics.
 */
export function preFoldStaticClassToken(value: ClassValue): ClassValue {
  if (!isCompiledClassToken(value) || value.parts === undefined) return value
  if (!canPreFoldStaticToken(value)) return value
  const text: Record<string, unknown> = {}
  applyClassValue(text, value, true, false, undefined)
  const cleanText = copyWithoutKey(text)
  const textChannel = hasAnyDefinedKey(cleanText) ? cleanText : undefined

  const box: Record<string, unknown> = {}
  applyClassValue(box, value, false, false, undefined)
  const cleanBox = copyWithoutKey(box)
  const boxChannel = hasAnyDefinedKey(cleanBox) ? (tryPackPureTwBox(cleanBox) ?? cleanBox) : undefined
  return new TwClassToken(boxChannel, textChannel, undefined)
}

/** Fold in source order. An explicit stack keeps deeply nested composition off the JS call stack. */
function applyClassValue(
  target: Record<string, unknown>, value: unknown, isText: boolean, hostProps = false, writers?: ScalarWriters, own?: FoldOwnership,
): void {
  let pending: unknown[] | undefined
  for (;;) {
    const token = isCompiledClassToken(value) ? value : undefined
    const parts = token?.parts ?? (Array.isArray(value) ? value : undefined)
    if (parts?.length) {
      if (parts.length > 1) {
        pending ??= []
        for (let i = parts.length - 1; i > 0; i--) pending.push(parts[i])
      }
      value = parts[0]
      continue
    }
    if (token) {
      const channel = isText ? token.text : token.box
      const record = typeof channel === "function" ? channel() : channel
      if (record instanceof TwBox) mergeAppearanceRecord(target, materializeTwBox(record), isText, writers, own)
      else if (record) mergeAppearanceRecord(target, record, isText, writers, own)
    } else if (value instanceof TwBox) {
      mergeAppearanceRecord(target, materializeTwBox(value), isText, writers, own)
    } else if (hostProps && isPlainObject(value)) {
      mergeAppearanceRecord(target, value, isText, writers, own)
    } else checkClassString(value)
    if (!pending?.length) return
    value = pending.pop()
  }
}

/** Host props that Tailwind classes can set/override and therefore participate in ordered dynamic `class` merging. */
export const hostAppearanceProps: ReadonlySet<string> = new Set([
  "class", "className", "classList", "__font", "__hasVars",
  "style", "transform", "transition", "vars",
  "padding", "paddingX", "paddingY", "gap", "columnGap", "rowGap",
  "width", "height", "minWidth", "maxWidth", "minHeight", "maxHeight",
  "grow", "shrink", "basis", "align", "justify", "alignSelf", "justifySelf", "sizing", "wrap", "clip",
  "opacity", "zIndex", "visibility", "cursor", "pointerEvents",
  "hoverGroup", "groupHover", "groupFocusWithin", "groupActive", "groupDisabled", "sticky", "stickyOffset",
  "columns", "columnSpan", "rowSpan", "fit",
  "font", "color", "lineHeight", "letterSpacing", "tabularNums", "textTransform",
  "whiteSpace", "maxLines", "overflow", "selectable", "underline", "strikethrough",
])

/** Isolated slow path when user `{...spread}` requires lazy getters on non-appearance keys. */
function resolveSpreadAppearance(
  segments: readonly unknown[],
  isText: boolean,
): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  const writers: ScalarWriters = new Map()
  for (let i = 0; i < segments.length; i++) applyClassValue(out, segments[i], isText, true, writers)
  for (const [key, sources] of writers) {
    if (hostAppearanceProps.has(key)) {
      const value = readMergedKey(sources, key)
      if (value !== undefined) out[key] = value
    } else {
      Object.defineProperty(out, key, { enumerable: true, get: () => readMergedKey(sources, key) })
    }
  }
  materializeHostAppearance(out, isText, undefined)
  return out
}

/** Single canonical fold → materialize pipeline shared by all non-spread Tailwind class entrypoints. */
function resolveAppearancePipeline(
  input: unknown,
  isText: boolean,
  hostProps: boolean,
  multiSegment: boolean,
  extraVars?: StyleVars,
): Record<string, unknown> {
  if (!isText) return resolveBoxSinglePass(input, hostProps, multiSegment, extraVars)
  const out: Record<string, unknown> = {}
  const own: FoldOwnership = { mask: 0 }
  if (multiSegment) {
    const segments = input as readonly unknown[]
    for (let i = 0; i < segments.length; i++) applyClassValue(out, segments[i], true, hostProps, undefined, own)
  } else {
    applyClassValue(out, input, true, hostProps, undefined, own)
  }
  return finishMaterializedRecord(out, true, extraVars)
}

/** Compiler spreads interleave host fields with class tokens. Materialize exactly once after the fold. */
export function mergeTwHostProps(segments: readonly unknown[], isText: boolean, spreads = false): Record<string, unknown> {
  return spreads
    ? resolveSpreadAppearance(segments, isText)
    : resolveAppearancePipeline(segments, isText, true, true)
}

/**
 * Unpack any `class` / `className` `CompiledClassToken` values inside a host prop snapshot in exact key order,
 * merging nested `style`, `transform`, `transition`, and `padding` fields with sibling props.
 */
export function unpackHostClassProps(
  values: Record<string, unknown>,
  isText: boolean,
): Record<string, unknown> {
  if (!("class" in values) && !("className" in values) && !("classList" in values) && !("vars" in values)) return values
  return resolveAppearancePipeline(values, isText, true, false)
}

/** Unpack a single `ClassValue` (from `class` / `className`) into plain host props for the requested channel. */
export function unpackClassValue(
  value: unknown,
  isText = false,
  vars?: StyleVars,
): Record<string, unknown> {
  return resolveAppearancePipeline(value, isText, false, false, vars)
}
