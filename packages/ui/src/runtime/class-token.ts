import { hasAnimationTiming, isAnimatedValue, isMappedSource } from "../render/animation"
import type { PaintColor } from "../render/theme"
import { readMergedKey } from "./reactive"
import type { ClassValue, StyleVars } from "./views"

export type TwChannel = Record<string, unknown> | (() => Record<string, unknown>)

/** Structural protocol for compiled dual-channel Tailwind class tokens produced by `@sunglint/tailwind`. */
export interface CompiledClassToken {
  readonly __sunglintTw: true
  readonly box?: TwChannel
  readonly text?: TwChannel
  /** Ordered composition. A resolved record cannot represent a reset followed by a partial write. */
  readonly parts?: readonly CompiledClassToken[]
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
const styleNestedKeys = new Set([
  "__shadows", "transform", "ring", "border", "borderTop", "borderRight", "borderBottom", "borderLeft",
])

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

// An absent layer leaves that channel alone, [] clears it. Color and geometry are independent writers.
function finishShadows(style: Record<string, unknown>): Record<string, unknown> {
  if (!isPlainObject(style.__shadows)) return style
  const { __shadows: patch, shadow, ...next } = style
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
    return { ...style, backdropEffect: { name: "blur", params } }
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
  const params = isPlainObject(base.params) && isPlainObject(override.params)
    ? { ...base.params, ...override.params } : override.params ?? base.params
  return { ...(name !== undefined ? { name } : {}), ...(params !== undefined ? { params } : {}) }
}

function mergeStyleObjects(
  base: Record<string, unknown>,
  override: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base }
  const overrideSetsPaintEffect = override.paintEffect !== undefined
  const overrideSetsFill = override.fill !== undefined
  if (overrideSetsPaintEffect && !overrideSetsFill) delete out.fill
  if (overrideSetsFill && !overrideSetsPaintEffect) delete out.paintEffect
  for (const key of Object.keys(override)) {
    const val = override[key]
    if (val === undefined) continue
    if (key === "shadow") {
      delete out.__shadows
      out.shadow = val
    } else if ((key === "paintEffect" || key === "backdropEffect") && isPlainObject(out[key]) && isPlainObject(val)) {
      out[key] = mergeEffectSpecs(out[key] as Record<string, unknown>, val)
    } else if (stateKeys.has(key) && isPlainObject(out[key]) && isPlainObject(val)) {
      out[key] = mergeStyleObjects(out[key], val)
    } else if (styleNestedKeys.has(key) && isPlainObject(out[key]) && isPlainObject(val)) {
      out[key] = { ...(out[key] as Record<string, unknown>), ...val }
    } else {
      out[key] = val
    }
  }
  return out
}

function mergeTransitionObjects(
  base: Record<string, unknown>,
  override: Record<string, unknown>,
): Record<string, unknown> {
  const normBase = hasAnimationTiming(base) ? { all: { ...base } } : base
  const normOverride = hasAnimationTiming(override) ? { all: { ...override } } : override
  const out: Record<string, unknown> = { ...normBase }

  if (isPlainObject(normOverride.__timing)) {
    const patch = normOverride.__timing
    out.__timing = isPlainObject(out.__timing) ? { ...out.__timing, ...patch } : { ...patch }
    for (const ch of transitionChannelKeys) {
      if (isPlainObject(out[ch])) {
        out[ch] = { ...(out[ch] as Record<string, unknown>), ...patch }
      }
    }
  }

  for (const key of Object.keys(normOverride)) {
    if (key === "__timing") continue
    const val = normOverride[key]
    if (val === undefined) continue
    if (
      (key === "all" || key === "colors" || key === "transform" || key === "opacity") &&
      isPlainObject(val)
    ) {
      const pending = isPlainObject(out.__timing) ? out.__timing : undefined
      out[key] = pending ? { ...pending, ...val } : { ...val }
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
  delete record.__font
}

export function mergeAppearanceField(
  target: Record<string, unknown>,
  key: string,
  val: unknown,
): void {
  if (val === undefined) return
  const prev = target[key]
  if ((key === "style" || groupKeys.has(key)) && isPlainObject(prev) && isPlainObject(val)) {
    target[key] = mergeStyleObjects(prev, val)
  } else if (key === "transition" && isPlainObject(prev) && isPlainObject(val)) {
    target.transition = mergeTransitionObjects(prev, val)
  } else if (key === "padding") {
    if (typeof val === "number") {
      delete target.paddingX
      delete target.paddingY
      target.padding = val
    } else if (isPlainObject(val)) {
      // A side only replaces that side. Preserve its opposite even when it came from paddingX/Y.
      const x = target.paddingX ?? (typeof prev === "number" ? prev : undefined)
      const y = target.paddingY ?? (typeof prev === "number" ? prev : undefined)
      target.padding = {
        ...(x !== undefined ? { left: x, right: x } : {}),
        ...(y !== undefined ? { top: y, bottom: y } : {}),
        ...(isPlainObject(prev) ? prev : {}),
        ...val,
      }
      delete target.paddingX
      delete target.paddingY
    } else {
      target.padding = val
    }
  } else if ((key === "paddingX" || key === "paddingY") && typeof val === "number" && isPlainObject(target.padding)) {
    const edges = target.padding as Record<string, unknown>
    target.padding = key === "paddingX"
      ? { ...edges, left: val, right: val }
      : { ...edges, top: val, bottom: val }
    delete target[key]
  } else if (deepMergedTopKeys.has(key) && isPlainObject(prev) && isPlainObject(val)) {
    target[key] = { ...prev, ...val }
  } else {
    if (key === "font") delete target.__font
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
): void {
  for (const key of Object.keys(source)) {
    if (key === "class" || key === "className") {
      applyClassValue(target, source[key], isText, false, writers)
    } else if (key === "classList") continue
    else if (!writers || compoundFields.has(key)) mergeAppearanceField(target, key, source[key])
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
  const vars: Record<string, unknown> | undefined = recordVars && extraVars
    ? { ...recordVars, ...extraVars }
    : (extraVars as Record<string, unknown> | undefined) ?? recordVars
  if ("vars" in record) delete record.vars
  const hadVarsMarker = "__hasVars" in record
  if (hadVarsMarker) delete record.__hasVars
  if (hadVarsMarker || vars !== undefined) {
    for (const key of Object.keys(record)) {
      if (!hostAppearanceProps.has(key)) continue
      const val = record[key]
      if (isCompiledVarRef(val)) {
        record[key] = resolveVarRef(val, vars, key, numberSourceTopKeys.has(key))
      } else if (isPlainObject(val) && !isAnimatedValue(val) && !isSignalLike(val) && !isMappedSource(val)) {
        record[key] = resolveVarObject(val, vars, key === "transform")
      }
    }
  }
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
      if (next === style) next = { ...style }
      if (Object.keys(resolved).length) next[key] = resolved
      else delete next[key]
    }
    if (next !== style) {
      if (Object.keys(next).length) record.style = next
      else delete record.style
    }
  }
  for (const key of groupKeys) {
    const group = record[key]
    if (!isPlainObject(group)) continue
    const resolved = finishStyleFields(group)
    if (resolved === group) continue
    if (Object.keys(resolved).length) record[key] = resolved
    else delete record[key]
  }
  if (isPlainObject(record.transition)) {
    const transition = record.transition
    if (!hasAnimationTiming(transition)) {
      const cleaned: Record<string, unknown> = {}
      const defaults = isPlainObject(transition.__defaults) ? transition.__defaults : undefined
      for (const [key, val] of Object.entries(transition)) {
        if (key === "__timing" || key === "__defaults" || val === undefined) continue
        if (
          (key === "all" || key === "colors" || key === "transform" || key === "opacity") &&
          isPlainObject(val)
        ) {
          if (val.spring !== undefined) {
            cleaned[key] = val
          } else {
            cleaned[key] = {
              durationMs: val.durationMs ?? defaults?.durationMs ?? defaultTwDurationMs,
              easing: val.easing ?? defaults?.easing ?? defaultTwEasing,
              ...(val.delayMs !== undefined ? { delayMs: val.delayMs } : {}),
              ...(val.hitstopMs !== undefined ? { hitstopMs: val.hitstopMs } : {}),
            }
          }
        } else {
          cleaned[key] = val
        }
      }
      if (Object.keys(cleaned).length === 0) delete record.transition
      else record.transition = cleaned
    }
  }
}

function checkClassString(value: unknown): void {
  if (typeof value === "string" && value !== "") {
    throw new Error(
      `Uncompiled Tailwind class string "${value}" reached runtime. Keep Tailwind classes static in class="...", classList={{ ... }}, or cn("...", ...).`,
    )
  }
}

/** Preserve operation boundaries. Repeated cn(previous, next) links the previous group in constant time. */
export function composeClassValues(inputs: readonly ClassValue[]): CompiledClassToken | undefined {
  if (inputs.every(isCompiledClassToken)) {
    return inputs.length < 2 ? inputs[0] : { __sunglintTw: true, parts: inputs }
  }
  const parts: CompiledClassToken[] = []
  function collect(items: readonly ClassValue[]): void {
    for (const item of items) {
      if (isCompiledClassToken(item)) parts.push(item)
      else if (Array.isArray(item)) collect(item)
      else checkClassString(item)
    }
  }
  collect(inputs)
  return parts.length < 2 ? parts[0] : { __sunglintTw: true, parts }
}

/** Fold in source order. An explicit stack keeps deeply nested composition off the JS call stack. */
function applyClassValue(
  target: Record<string, unknown>, value: unknown, isText: boolean, hostProps = false, writers?: ScalarWriters,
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
      if (record) mergeAppearanceRecord(target, record, isText, writers)
    } else if (hostProps && isPlainObject(value)) {
      mergeAppearanceRecord(target, value, isText, writers)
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

/** Single canonical fold → lazy-writer → materialize pipeline shared by all Tailwind class entrypoints. */
function resolveAppearancePipeline(
  input: unknown,
  isText: boolean,
  hostProps: boolean,
  multiSegment: boolean,
  spreads: boolean,
  extraVars?: StyleVars,
): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  const writers: ScalarWriters | undefined = spreads ? new Map() : undefined
  if (multiSegment) {
    const segments = input as readonly unknown[]
    for (let i = 0; i < segments.length; i++) applyClassValue(out, segments[i], isText, hostProps, writers)
  } else {
    applyClassValue(out, input, isText, hostProps, writers)
  }
  if (writers) {
    for (const [key, sources] of writers) {
      if (hostAppearanceProps.has(key)) {
        const value = readMergedKey(sources, key)
        if (value !== undefined) out[key] = value
      } else {
        Object.defineProperty(out, key, { enumerable: true, get: () => readMergedKey(sources, key) })
      }
    }
  }
  materializeHostAppearance(out, isText, extraVars)
  return out
}

/** Compiler spreads interleave host fields with class tokens. Materialize exactly once after the fold. */
export function mergeTwHostProps(segments: readonly unknown[], isText: boolean, spreads = false): Record<string, unknown> {
  return resolveAppearancePipeline(segments, isText, true, true, spreads)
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
  return resolveAppearancePipeline(values, isText, true, false, false)
}

/** Unpack a single `ClassValue` (from `class` / `className`) into plain host props for the requested channel. */
export function unpackClassValue(
  value: unknown,
  isText = false,
  vars?: StyleVars,
): Record<string, unknown> {
  return resolveAppearancePipeline(value, isText, false, false, false, vars)
}
