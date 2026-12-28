import type { LayoutValues } from "../layout/values"
import { viewportLayoutOf } from "../layout/protocol"
import { envelopeBox } from "../render/box"
import {
  createDirectExternalDrawState, DirectDrawCanvas, type DirectExternalDrawState,
} from "../render/direct-canvas"
import {
  allocateDirectCompositionState, DIRECT_TRANSPARENT_COLOR, invalidateDirectCompositionAncestors,
  resolveDirectPresentation, sampleDirectColor, type DirectCompositionState,
} from "../render/direct-presentation"
import type { DirectParagraphSelectionCoordinator } from "../render/direct-selection"
import { resolveBackdropEffectBinding, resolvePaintEffectBinding, type EffectSpec } from "../render/effects"
import type { PaintUniforms } from "../render/paint-uniforms"
import type { ShaderPaint } from "../render/shader-paint"
import { placedBoxes } from "../text/inline-box"
import type { EditorTextServices } from "../text/layout"
import { cellBox, hasTextInk, inkX, paragraphLineOffset } from "../text/paragraph-geometry"
import type { ImageTextures, LineTextures } from "../render/resources"
import {
  boxShadows, boxStyleOf, dimension, interactionOf, pressedStateOf, viewStatesOf,
  type Bounds, type BoxBorder, type BoxRadius, type BoxRing, type ColorSource, type GradientDirection,
  type LinearGradient, type OverlayAnchor, type Size, type ViewStateStyle,
} from "./views"
import { nodeHasDirectPointerTarget, type DirectResolvedAppearance } from "./direct-interaction"
import { colorTransitionOf, type ViewTransitionProp } from "./transition"
import { clampScroll } from "./scroll"
import { packColorU32, readColorChannels, type Color } from "../render/color"
import { readPaintColor, readReducedMotion, themeSource, type ThemeSource } from "./theme-fields"
import { readScoped } from "./context"
import { Observation, untracked, type ReadonlySignal } from "./reactive"
import { resourcePolicyOf } from "./resource-policy"
import { constantPaintColor, type PaintColor, type Theme } from "../render/theme"
import { CAP_CLICK, CAP_COLD_PAINT, CAP_HOVER, CAP_PRESENTATION } from "./capability"
import { bindHostShared, layoutChildren, type HostNode } from "./tree-nodes"
import {
  HG_BOUNDS_H, HG_BOUNDS_W, HG_BOUNDS_X, HG_BOUNDS_Y, HG_CONTENT_H, HG_CONTENT_W, HG_MEASURED_H, HG_MEASURED_W,
  HG_NATURAL_H, HG_PAINT_H, HP_BORDER_COLOR, HP_BORDER_WIDTH, HP_FILL_COLOR, HP_PAINT_FLAGS, HP_RADIUS,
  SOA_DIRTY_PAINT, SOA_DIRTY_TRANSFORM, SOA_FLAG_EXITING, SOA_FLAG_POP_LAYOUT, SOA_GEO_STRIDE, SOA_PAINT_HAS_BORDER,
  SOA_PAINT_HAS_FILL, SOA_PAINT_IS_TEXT, SOA_PAINT_STRIDE, SOA_TOPO_STRIDE, TOPO_KIND_FLAGS, soaHandleChunk, soaHandleSlot,
} from "./soa-store"
import {
  COLD_PAINT_BACKDROP, COLD_PAINT_CORNER_RADII, COLD_PAINT_GRADIENT, COLD_PAINT_RING, COLD_PAINT_SHADER,
  COLD_PAINT_SHADOWS, COLD_PAINT_SIDE_BORDER, CommandRingWriter, f32Bits, PRES_FLAG_BACKFACE_CULLED, PRES_FLAG_BOX_NONE,
  PRES_FLAG_CLIP, PRES_FLAG_COMPOSITION, PRES_FLAG_EXPLICIT_Z, PRES_FLAG_HIDDEN, PRES_FLAG_HIT_CONTEXT_MENU,
  PRES_FLAG_HIT_DRAG_REGION, PRES_FLAG_HIT_POINTER, PRES_FLAG_HIT_SURFACE, PRES_FLAG_NO_IMPLICIT_CLIP,
  PRES_FLAG_POINTER_AUTO, PRES_FLAG_POINTER_NONE, PRES_FLAG_SCROLL, PRES_FLAG_SPATIAL_TRACK, PRES_FLAG_STICKY_BOTTOM,
  PRES_FLAG_STICKY_TOP, PRES_FLAG_TRANSFORM, PRES_FLAG_VISIBLE, PRES_FLAG_ZERO_OPACITY, SOA_PAINT_HAS_COLD,
  SOA_PAINT_HAS_EXTERNAL, SOA_PAINT_HAS_PRESENTATION, writeF64Bits, type SharedSceneBackend,
} from "./shared-scene-bridge"
import {
  isOpaqueIslandNode, SharedCutoverState, type DirectBackdropState,
  type DirectShaderFillState, type DirectTextGlyphState,
} from "./shared-cutover-state"
import { effectiveChildHandles, reconcileTopoChildren, syncNodeProps } from "./shared-layout-sync"

let nextDirectBackdropId = 1
let nextDirectCustomPassId = 1
const DIRECT_INACTIVE_SIGNAL: ReadonlySignal<boolean> = { get: () => false }
const DIRECT_INACTIVE_INTERACTION = Object.freeze({
  hovered: DIRECT_INACTIVE_SIGNAL, pressed: DIRECT_INACTIVE_SIGNAL,
  focused: DIRECT_INACTIVE_SIGNAL, focusVisible: DIRECT_INACTIVE_SIGNAL,
})
const DIRECT_GRADIENT_DIRECTIONS: Record<GradientDirection, number> = {
  top: 0, topRight: 1, right: 2, bottomRight: 3, bottom: 4, bottomLeft: 5, left: 6, topLeft: 7,
}

export const scratchUniformWorldBounds = new Float32Array(4)

/** Axiom A2 pruning telemetry counters (zero-alloc scalar counters for formal verification & perf audits). */
export const paintPruningStats = { hotBoxFastPath: 0, coldBoxProbes: 0, presFastSkip: 0, presFullProbes: 0 }

const isSimpleNumberOrUnset = (v: unknown): boolean => v === undefined || (typeof v === "number" && Number.isFinite(v))
const isReactiveColorSignal = (v: unknown): v is ReadonlySignal<PaintColor> =>
  typeof v === "object" && v !== null && "get" in v && typeof (v as { get?: unknown }).get === "function"
const isDirectColorSource = (v: unknown): boolean => typeof v === "string" || isReactiveColorSignal(v)
const isDirectShaderPaint = (v: unknown): v is ShaderPaint =>
  typeof v === "object" && v !== null && "shader" in v && "uniforms" in v && typeof (v as ShaderPaint).shader?.id === "number"
const isPointerEventsSource = (v: unknown): boolean =>
  typeof v === "function" || (v !== null && typeof v === "object" && typeof (v as { get?: unknown }).get === "function")

function isDirectLinearGradient(v: unknown): v is LinearGradient<ColorSource> {
  if (typeof v !== "object" || v === null || "shader" in v || "get" in v) return false
  const g = v as Record<string, unknown>
  return typeof g.direction === "string" && g.direction in DIRECT_GRADIENT_DIRECTIONS &&
    isDirectColorSource(g.from) && isDirectColorSource(g.to) && (g.via === undefined || isDirectColorSource(g.via)) &&
    isSimpleNumberOrUnset(g.fromAt) && isSimpleNumberOrUnset(g.toAt) && isSimpleNumberOrUnset(g.viaAt)
}

function readPointerEvents(value: unknown): unknown {
  if (typeof value === "function") return (value as () => unknown)()
  if (value !== null && typeof value === "object" && typeof (value as { get?: unknown }).get === "function") {
    return (value as { get(): unknown }).get()
  }
  return value
}

function ensureColdBuf(state: SharedCutoverState, needed: number): Uint32Array<ArrayBuffer> {
  if (state.coldPaintBuf.length < needed) {
    let cap = state.coldPaintBuf.length
    while (cap < needed) cap *= 2
    state.coldPaintBuf = new Uint32Array(cap)
  }
  return state.coldPaintBuf
}

export function readControlledScrollNumber(raw: unknown): number {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : 0
  if (typeof raw === "object" && raw !== null && "get" in raw) {
    const v = untracked(() => (raw as ReadonlySignal<number>).get())
    return typeof v === "number" && Number.isFinite(v) ? v : 0
  }
  return 0
}

/** Resolve clamped controlled scroll offsets directly from host props when headless without `DirectScrollCoordinator`. */
export function resolveControlledScrollFallback(
  props: Record<string, unknown>, contentW: number, contentH: number, viewportW: number, viewportH: number,
): readonly [number, number] {
  const axis = props.axis as string | undefined
  const sx = axis === "horizontal" || axis === "both" ? clampScroll(readControlledScrollNumber(props.offsetX), Math.max(0, contentW - viewportW)) : 0
  const sy = axis !== "horizontal" ? clampScroll(readControlledScrollNumber(props.offset), Math.max(0, contentH - viewportH)) : 0
  return [sx, sy]
}

export function findEnclosingDirectComposition(node: HostNode, state: SharedCutoverState): DirectCompositionState | undefined {
  if (state.directCompositions.size === 0) return undefined
  let cur = node.sharedHandle ? state.handleToParent.get(node.sharedHandle) : node.layoutParent
  while (cur) {
    const ch = cur.sharedHandle
    if (ch) {
      const comp = state.directCompositions.get(ch)
      if (comp) return comp
      cur = state.handleToParent.get(ch)
    } else cur = cur.layoutParent
  }
  return undefined
}

function invalidateEnclosingComposition(node: HostNode, state: SharedCutoverState): void {
  if (state.directCompositions.size === 0) return
  const enclosing = findEnclosingDirectComposition(node, state)
  if (enclosing) invalidateDirectCompositionAncestors(enclosing.scope)
}

export function flushDirectCompositionLinks(state: SharedCutoverState): void {
  if (!state.directCompositionsNeedRelink) return
  state.directCompositionsNeedRelink = false
  if (state.directCompositions.size === 0) return
  state.directCompositions.forEach((entry, handle) => {
    const node = state.handleToNode.get(handle)
    if (!node) return
    const parent = findEnclosingDirectComposition(node, state)
    const nextParentId = parent?.id ?? 0
    if (entry.parentId !== nextParentId) { entry.parentId = nextParentId; entry.scope.parent = parent?.scope }
  })
}

function hasProjectedDirectDescendant(node: HostNode, state: SharedCutoverState): boolean {
  if (state.direct3dCompHandles.size === 0) return false
  for (const handle of state.direct3dCompHandles) {
    for (let cur = state.handleToParent.get(handle); cur; cur = cur.sharedHandle ? state.handleToParent.get(cur.sharedHandle) : cur.layoutParent) {
      if (cur === node) return true
    }
  }
  return false
}

function resolveDirectColorValue(theme: ThemeSource, source: ColorSource | PaintColor | Color): ReturnType<typeof readPaintColor> {
  return readPaintColor(theme, (isReactiveColorSignal(source) ? source.get() : source) as Parameters<typeof readPaintColor>[1])
}

function pickAppearanceField<K extends keyof ViewStateStyle>(
  active: ViewStateStyle | undefined, appearance: DirectResolvedAppearance | undefined, key: K,
): ViewStateStyle[K] | undefined {
  return active?.[key] ?? appearance?.groupedDisabled?.[key] ?? appearance?.groupedActive?.[key] ??
    appearance?.groupedFocus?.[key] ?? appearance?.groupedHover?.[key]
}

const LOCAL_BOX_OBS = Symbol("local-box-obs")

/**
 * Classify a box node's paint dependency:
 * - `LOCAL_BOX_OBS`: requires a dedicated per-node `Observation` (reads a JS signal/function, multiple distinct theme roles, or effects).
 * - `PaintColor` string: depends on a single semantic theme role -> shares one `SharedTextColor` observer per `(theme, role)` with exact key granularity.
 * - `undefined`: pure literals / unstyled -> zero paint subscriptions.
 */
function nodeBoxPaintSubscription(
  node: HostNode, style: ReturnType<typeof boxStyleOf>, props: Record<string, unknown>,
  appearance: DirectResolvedAppearance | undefined,
): PaintColor | typeof LOCAL_BOX_OBS | undefined {
  if (typeof props.contentOffset === "function" || isPointerEventsSource(props.pointerEvents)) return LOCAL_BOX_OBS
  if (node.spec.kind === "layout" && node.customLayout?.committedOrigin !== undefined) return LOCAL_BOX_OBS
  let singleRole: PaintColor | undefined
  const check = (v: unknown): boolean => {
    if (isReactiveColorSignal(v)) return true
    if (typeof v === "string" && constantPaintColor(v as PaintColor) === undefined) {
      if (singleRole === undefined) singleRole = v as PaintColor
      else if (singleRole !== v) return true
    }
    return false
  }
  // Read the same effective values and defaults as `publishNodePaint`; a colour it reads but this misses stays stale.
  const active = appearance?.activeStyle
  if (style?.backdropEffect || style?.paintEffect) return LOCAL_BOX_OBS
  const fill = pickAppearanceField(active, appearance, "fill") ?? style?.fill
  if (check(fill)) return LOCAL_BOX_OBS
  if (isDirectLinearGradient(fill) && (check(fill.from) || check(fill.to) || check(fill.via))) return LOCAL_BOX_OBS
  const borderColor = pickAppearanceField(active, appearance, "borderColor") ?? style?.border?.color ?? "border"
  if (style && (style.borderTop || style.borderRight || style.borderBottom || style.borderLeft)) {
    if (check(style.borderTop?.color ?? borderColor) || check(style.borderRight?.color ?? borderColor) ||
        check(style.borderBottom?.color ?? borderColor) || check(style.borderLeft?.color ?? borderColor)) return LOCAL_BOX_OBS
  } else if (style?.border && check(borderColor)) return LOCAL_BOX_OBS
  const ring = pickAppearanceField(active, appearance, "ring") ?? style?.ring
  if (ring && (check(ring.color ?? "text") || check(ring.offsetColor))) return LOCAL_BOX_OBS
  const shadows = boxShadows(pickAppearanceField(active, appearance, "shadow") ?? style?.shadow)
  for (let i = 0; i < shadows.length; i++) if (check(shadows[i].color)) return LOCAL_BOX_OBS
  return singleRole
}

function syncDirectBackdrop(
  node: HostNode, h: number, backdropSpec: EffectSpec | undefined, resolvedTheme: ThemeSource,
  resolveEffectColor: (s: ColorSource) => Color, uniforms: PaintUniforms | undefined,
  state: SharedCutoverState, degraded: boolean,
): { readonly entry?: DirectBackdropState; readonly degradedFallback?: PaintColor } {
  if (!backdropSpec || !uniforms) {
    if (state.directBackdrops.has(h) || state.directDegradedFallbackObs.has(h)) state.releaseDirectBackdrop(h)
    return {}
  }
  state.directUniforms = uniforms
  if (degraded) {
    const prev = state.directBackdrops.get(h)
    if (prev) {
      state.directBackdrops.delete(h); state.directBackdropById.delete(prev.id)
      state.untrackUniformBinding(prev.binding, h); uniforms.release(prev.binding)
    }
    let obs = state.directDegradedFallbackObs.get(h)
    if (!obs) {
      obs = new Observation(() => { state.markPaintDirty(node); state.directWake?.() })
      state.directDegradedFallbackObs.set(h, obs)
    }
    const resolved = resolveBackdropEffectBinding(backdropSpec, resolveEffectColor)
    return { degradedFallback: obs.run(() => resolved.fallbackColor) }
  }
  const obs = state.directDegradedFallbackObs.get(h)
  if (obs) { obs.clear(); state.directDegradedFallbackObs.delete(h) }
  const prev = state.directBackdrops.get(h)
  if (prev && prev.spec === backdropSpec && prev.theme === resolvedTheme) return { entry: prev }
  const resolved = resolveBackdropEffectBinding(backdropSpec, resolveEffectColor)
  const binding = uniforms.retain(resolved.paint)
  if (prev) { state.directBackdropById.delete(prev.id); state.untrackUniformBinding(prev.binding, h); uniforms.release(prev.binding) }
  state.trackUniformBinding(binding, h)
  const id = nextDirectBackdropId++, sampleParent = node === node.overlay?.backdrop
  const entry: DirectBackdropState = {
    id, spec: backdropSpec, theme: resolvedTheme, resolved, binding,
    measureFn: () => ({ x: node.bounds.x, y: node.bounds.y, width: node.bounds.width, height: node.bounds.height }),
    backdropObj: {
      get sigma() { return resolved.sigma },
      maxDisplacement: resolved.maxDisplacement,
      get needsBlur() { return resolved.needsBlur },
      sampleParent, sampleThroughOpacity: !sampleParent, measure: () => entry.measureFn(),
    },
  }
  state.directBackdrops.set(h, entry)
  state.directBackdropById.set(id, entry)
  return { entry }
}

function syncDirectShaderFill(
  h: number, shaderSource: EffectSpec | ShaderPaint | undefined, resolvedTheme: ThemeSource,
  resolveEffectColor: (s: ColorSource) => Color, uniforms: PaintUniforms | undefined, state: SharedCutoverState,
): DirectShaderFillState | undefined {
  if (!shaderSource || !uniforms) {
    if (state.directShaderFills.has(h)) state.releaseDirectShaderFill(h)
    return undefined
  }
  state.directUniforms = uniforms
  const prev = state.directShaderFills.get(h)
  if (prev && prev.source === shaderSource && prev.theme === resolvedTheme) return prev
  const paint = isDirectShaderPaint(shaderSource) ? shaderSource : resolvePaintEffectBinding(shaderSource, resolveEffectColor)
  const binding = uniforms.retain(paint)
  if (prev) { state.untrackUniformBinding(prev.binding, h); uniforms.release(prev.binding) }
  state.trackUniformBinding(binding, h)
  const entry: DirectShaderFillState = { source: shaderSource, theme: resolvedTheme, paint, binding }
  state.directShaderFills.set(h, entry)
  return entry
}

export function syncNodePaint(
  node: HostNode, backend: SharedSceneBackend, rootTheme: ReadonlySignal<Theme>, cmd: CommandRingWriter,
  state: SharedCutoverState, degraded = false, uniforms?: PaintUniforms, now = 0,
): void {
  const h = node.sharedHandle
  if (!h) return
  const style = boxStyleOf(node.spec), props = node.spec.props as Record<string, unknown>
  const isClosing = Boolean(node.exiting || node.overlay?.exiting), directInt = state.directInteraction
  if (isClosing) directInt?.disconnect(node)
  const appearance = directInt && !isClosing && directInt.syncNode(node) ? directInt.resolveNodeAppearance(node) : undefined

  const glyphHost = node.spec.kind === "text" || node.spec.kind === "paragraph"
  let obs: Observation | undefined
  // A text host's glyph colour already owns its `paintSubscriptions` slot, so a state fill behind it binds separately.
  const subscriptions = glyphHost ? state.glyphBoxSubscriptions : state.paintSubscriptions
  const sub = glyphHost && !appearance ? undefined : nodeBoxPaintSubscription(node, style, props, appearance)
  if (sub === LOCAL_BOX_OBS) obs = subscriptions.local(h, node, true)
  else if (sub !== undefined) subscriptions.sharedRole(h, node, themeSource(node.themeScope, rootTheme), sub)
  else subscriptions.local(h, node, false)
  const previous = obs?.begin()
  try {
    publishNodePaint(node, h, backend, rootTheme, cmd, state, degraded, uniforms, now, style, isClosing, appearance)
  } finally { obs?.end(previous) }
}

function publishNodePaint(
  node: HostNode, h: number, backend: SharedSceneBackend, rootTheme: ReadonlySignal<Theme>,
  cmd: CommandRingWriter, state: SharedCutoverState, degraded: boolean,
  uniforms: PaintUniforms | undefined, now: number, style: ReturnType<typeof boxStyleOf>,
  isClosing: boolean, appearance: DirectResolvedAppearance | undefined,
): void {
  const directInt = state.directInteraction
  node.directPlacement = true
  const views = backend.chunkViews(soaHandleChunk(h)), slot = soaHandleSlot(h), pBase = slot * SOA_PAINT_STRIDE
  const kfIdx = slot * SOA_TOPO_STRIDE + TOPO_KIND_FLAGS, kf = views.topo[kfIdx]
  if (isClosing ? (kf & SOA_FLAG_EXITING) === 0 : (kf & SOA_FLAG_EXITING) !== 0) {
    views.topo[kfIdx] = (isClosing ? (kf | SOA_FLAG_EXITING) : (kf & ~SOA_FLAG_EXITING)) >>> 0
  }
  const u = views.paintU32, f = views.paintF32
  const props = node.spec.props as Record<string, unknown>, resolvedTheme: ThemeSource = themeSource(node.themeScope, rootTheme)

  const prevFlags = u[pBase + HP_PAINT_FLAGS]
  const prevHasCold = (prevFlags & SOA_PAINT_HAS_COLD) !== 0, prevHasPres = (prevFlags & SOA_PAINT_HAS_PRESENTATION) !== 0
  let flags = prevFlags & (SOA_PAINT_IS_TEXT | SOA_PAINT_HAS_COLD | SOA_PAINT_HAS_PRESENTATION | SOA_PAINT_HAS_EXTERNAL)
  let fillRgba = 0, borderRgba = 0, borderW = 0, radius = 0
  let coldMask = 0, coldBuf = state.coldPaintBuf, coldLen = 0

  const effectiveBoxStyle = style ?? (
    appearance && (appearance.groupedDisabled || appearance.groupedActive || appearance.groupedFocus || appearance.groupedHover)
      ? ({} as NonNullable<ReturnType<typeof boxStyleOf>>) : undefined
  )
  const cap = node.cap
  const hotPaintOnly = (cap & (CAP_COLD_PAINT | CAP_HOVER)) === 0 && !appearance && !prevHasCold

  if (effectiveBoxStyle) {
    const st = effectiveBoxStyle
    if (hotPaintOnly) {
      paintPruningStats.hotBoxFastPath++
      if (isDirectColorSource(st.fill)) { fillRgba = packColorU32(resolveDirectColorValue(resolvedTheme, st.fill as ColorSource)); flags |= SOA_PAINT_HAS_FILL }
      if (typeof st.radius === "number" && Number.isFinite(st.radius)) radius = dimension(st.radius)
      if (st.border && (borderW = dimension(st.border.width)) > 0) {
        flags |= SOA_PAINT_HAS_BORDER
        borderRgba = packColorU32(resolveDirectColorValue(resolvedTheme, isDirectColorSource(st.border.color) ? (st.border.color as ColorSource) : "border"))
      }
    } else {
      paintPruningStats.coldBoxProbes++
      const activeState = appearance?.activeStyle
      const effectiveFill = pickAppearanceField(activeState, appearance, "fill") ?? st.fill
      const effectiveBorderColor = pickAppearanceField(activeState, appearance, "borderColor") ?? st.border?.color
      const effectiveShadow = pickAppearanceField(activeState, appearance, "shadow") ?? st.shadow
      const effectiveRing = pickAppearanceField(activeState, appearance, "ring") ?? st.ring

      const rawColorTrans = colorTransitionOf(props.transition as ViewTransitionProp | undefined)
      const isPressed = directInt?.isNodePressed(node) ?? false
      let colorState = rawColorTrans ? state.directColorTransitions.get(h) : undefined
      const colorTrans = rawColorTrans ? (isPressed && !(colorState?.wasPressed ?? false) ? { durationMs: 0 } : rawColorTrans) : undefined
      const reducedMotion = colorTrans ? (degraded || readReducedMotion(resolvedTheme)) : false
      let activeColorCount = 0
      if (colorTrans && !colorState) state.directColorTransitions.set(h, colorState = { wasPressed: isPressed, activeCount: 0 })

      const resolveEffectColor = (source: ColorSource) => resolveDirectColorValue(resolvedTheme, source)
      const { entry: backdropEntry, degradedFallback } = syncDirectBackdrop(node, h, st.backdropEffect, resolvedTheme, resolveEffectColor, uniforms, state, degraded)
      const shaderSource: EffectSpec | ShaderPaint | undefined = isDirectShaderPaint(effectiveFill) ? effectiveFill : (effectiveFill === undefined ? st.paintEffect : undefined)
      const shaderFillEntry = syncDirectShaderFill(h, shaderSource, resolvedTheme, resolveEffectColor, uniforms, state)

      const isSolidFillColor = isDirectColorSource(effectiveFill)
      const useDegradedFallback = degraded && effectiveFill === undefined && !shaderFillEntry && degradedFallback !== undefined
      if (colorState && colorTrans) {
        const solidFill = isSolidFillColor ? resolveDirectColorValue(resolvedTheme, effectiveFill as ColorSource)
          : (effectiveFill === undefined && !shaderFillEntry && degradedFallback === undefined ? DIRECT_TRANSPARENT_COLOR : undefined)
        if (solidFill !== undefined) {
          const sampled = sampleDirectColor(colorState.fill, solidFill, now, colorTrans, reducedMotion)
          colorState.fill = sampled.track
          if (sampled.moving) activeColorCount++
          const stateFill = st.hover?.fill ?? st.pressed?.fill ?? st.active?.fill ?? st.focused?.fill ?? st.focus?.fill ??
            st.focusVisible?.fill ?? st.disabled?.fill ?? node.spec.props.groupDisabled?.fill ?? node.spec.props.groupActive?.fill ??
            node.spec.props.groupFocusWithin?.fill ?? node.spec.props.groupHover?.fill
          if (effectiveFill !== undefined || sampled.moving || stateFill !== undefined) { fillRgba = packColorU32(sampled.color); flags |= SOA_PAINT_HAS_FILL }
        } else {
          colorState.fill = undefined
          if (useDegradedFallback) { fillRgba = packColorU32(readPaintColor(resolvedTheme, degradedFallback!)); flags |= SOA_PAINT_HAS_FILL }
        }
      } else if (isSolidFillColor) {
        fillRgba = packColorU32(resolveDirectColorValue(resolvedTheme, effectiveFill as ColorSource)); flags |= SOA_PAINT_HAS_FILL
      } else if (useDegradedFallback) {
        fillRgba = packColorU32(readPaintColor(resolvedTheme, degradedFallback!)); flags |= SOA_PAINT_HAS_FILL
      }

      if (typeof st.radius === "number" && Number.isFinite(st.radius)) radius = dimension(st.radius)
      else if (st.radius && typeof st.radius === "object") {
        coldMask |= COLD_PAINT_CORNER_RADII
        const cr = st.radius as Exclude<BoxRadius, number>
        coldBuf = ensureColdBuf(state, coldLen + 4)
        coldBuf[coldLen++] = f32Bits(dimension(cr.topLeft)); coldBuf[coldLen++] = f32Bits(dimension(cr.topRight))
        coldBuf[coldLen++] = f32Bits(dimension(cr.bottomRight)); coldBuf[coldLen++] = f32Bits(dimension(cr.bottomLeft))
      }

      const hasSideBorders = Boolean(st.borderTop || st.borderRight || st.borderBottom || st.borderLeft)
      borderW = dimension(st.border?.width)
      if (borderW > 0) flags |= SOA_PAINT_HAS_BORDER
      if (!hasSideBorders && borderW > 0) {
        let resolvedBorder: Color = resolveDirectColorValue(resolvedTheme, isDirectColorSource(effectiveBorderColor) ? (effectiveBorderColor as ColorSource) : "border")
        if (colorState && colorTrans) {
          colorState.sideBorders = undefined
          const sampled = sampleDirectColor(colorState.border, resolvedBorder, now, colorTrans, reducedMotion)
          colorState.border = sampled.track
          if (sampled.moving) activeColorCount++
          resolvedBorder = sampled.color
        }
        borderRgba = packColorU32(resolvedBorder)
      } else if (colorState && !hasSideBorders) { colorState.border = colorState.sideBorders = undefined }

      if (effectiveShadow !== undefined) {
        const list = boxShadows(effectiveShadow)
        let emitCount = 0
        for (let i = 0; i < list.length; i++) if (!degraded || list[i].inset) emitCount++
        if (emitCount > 0) {
          coldMask |= COLD_PAINT_SHADOWS
          coldBuf = ensureColdBuf(state, coldLen + 1 + emitCount * 6)
          coldBuf[coldLen++] = emitCount >>> 0
          for (let i = 0; i < list.length; i++) {
            const s = list[i]
            if (degraded && !s.inset) continue
            coldBuf[coldLen++] = packColorU32(resolveDirectColorValue(resolvedTheme, s.color))
            coldBuf[coldLen++] = f32Bits(dimension(s.blur)); coldBuf[coldLen++] = f32Bits(s.spread ?? 0)
            coldBuf[coldLen++] = f32Bits(s.offsetX ?? 0); coldBuf[coldLen++] = f32Bits(s.offsetY ?? 0)
            coldBuf[coldLen++] = s.inset ? 1 : 0
          }
        }
      }

      if (effectiveRing !== undefined) {
        const ring = effectiveRing as BoxRing<ColorSource>, offsetW = dimension(ring.offsetWidth), ringW = dimension(ring.width)
        if (offsetW + ringW > 0) {
          coldMask |= COLD_PAINT_RING
          coldBuf = ensureColdBuf(state, coldLen + 4)
          coldBuf[coldLen++] = packColorU32(resolveDirectColorValue(resolvedTheme, ring.color ?? "text"))
          coldBuf[coldLen++] = packColorU32(resolveDirectColorValue(resolvedTheme, ring.offsetColor ?? "#ffffff"))
          coldBuf[coldLen++] = f32Bits(offsetW); coldBuf[coldLen++] = f32Bits(ringW)
        }
      }

      if (isDirectLinearGradient(effectiveFill)) {
        const g = effectiveFill, stop = (at: number) => Math.round(Math.max(0, Math.min(1, at)) * 1023)
        const first = stop(g.fromAt ?? 0), last = Math.max(first, stop(g.toAt ?? 1))
        const middle = g.via === undefined ? 0 : Math.max(first, stop(g.viaAt ?? (first + last) / 2046))
        coldMask |= COLD_PAINT_GRADIENT
        coldBuf = ensureColdBuf(state, coldLen + 5)
        coldBuf[coldLen++] = packColorU32(resolveDirectColorValue(resolvedTheme, g.from))
        coldBuf[coldLen++] = packColorU32(resolveDirectColorValue(resolvedTheme, g.to))
        coldBuf[coldLen++] = g.via === undefined ? 0 : packColorU32(resolveDirectColorValue(resolvedTheme, g.via))
        coldBuf[coldLen++] = (first | (middle << 10) | (Math.max(last, middle) << 20) | (Number(g.via !== undefined) << 30)) >>> 0
        coldBuf[coldLen++] = DIRECT_GRADIENT_DIRECTIONS[g.direction] >>> 0
      }

      if (hasSideBorders) {
        coldMask |= COLD_PAINT_SIDE_BORDER
        coldBuf = ensureColdBuf(state, coldLen + 8)
        const sides: (BoxBorder<ColorSource> | undefined)[] = [st.borderTop, st.borderRight, st.borderBottom, st.borderLeft]
        const widths = coldLen
        coldLen += 4
        if (colorState) { colorState.border = undefined; colorState.sideBorders ??= [undefined, undefined, undefined, undefined] }
        for (let edge = 0; edge < 4; edge++) {
          const s = sides[edge], w = s?.width === undefined ? undefined : dimension(s.width)
          coldBuf[widths + edge] = f32Bits(w ?? Number.NaN)
          let resolvedEdge: Color = resolveDirectColorValue(resolvedTheme, s?.color ?? effectiveBorderColor ?? "border")
          if (colorState && colorTrans) {
            if ((w ?? borderW) > 0) {
              const sampled = sampleDirectColor(colorState.sideBorders![edge], resolvedEdge, now, colorTrans, reducedMotion)
              colorState.sideBorders![edge] = sampled.track
              if (sampled.moving) activeColorCount++
              resolvedEdge = sampled.color
            } else colorState.sideBorders![edge] = undefined
          }
          coldBuf[coldLen++] = packColorU32(resolvedEdge)
        }
      }

      if (colorState) {
        colorState.wasPressed = isPressed; colorState.activeCount = activeColorCount
        if (activeColorCount > 0) state.directAnimatingColorHandles.add(h)
        else state.directAnimatingColorHandles.delete(h)
      } else if (state.directColorTransitions.has(h)) state.releaseDirectColorTransition(h)

      if (!degraded && backdropEntry) {
        coldMask |= COLD_PAINT_BACKDROP; coldBuf = ensureColdBuf(state, coldLen + 3)
        coldBuf[coldLen++] = backdropEntry.id >>> 0; coldBuf[coldLen++] = backdropEntry.resolved.paint.shader.id >>> 0
        coldBuf[coldLen++] = backdropEntry.binding.offset >>> 0
      }
      if (shaderFillEntry) {
        coldMask |= COLD_PAINT_SHADER; coldBuf = ensureColdBuf(state, coldLen + 2)
        coldBuf[coldLen++] = shaderFillEntry.paint.shader.id >>> 0; coldBuf[coldLen++] = shaderFillEntry.binding.offset >>> 0
      }
    }
  } else if (!hotPaintOnly) {
    if (state.directBackdrops.has(h)) state.releaseDirectBackdrop(h)
    if (state.directShaderFills.has(h)) state.releaseDirectShaderFill(h)
    if (state.directColorTransitions.has(h)) state.releaseDirectColorTransition(h)
  }

  let presFlags = 0, zIndex = 0, presLen = 0, presHasTransform = false
  const presBuf = state.presBuf
  const skipPresentation =
    (cap & (CAP_PRESENTATION | CAP_HOVER | CAP_CLICK)) === 0 && !appearance && !prevHasPres &&
    !isClosing && !node.transition && !node.presentationOverride && !node.accessibilityObservation && !node.registeredAnchor

  if (skipPresentation) {
    paintPruningStats.presFastSkip++
  } else {
    paintPruningStats.presFullProbes++
    const flipScope = state.scopeFor(node.overlay)
    if (node.transition && (props.layoutTransition !== undefined || props.layoutId !== undefined)) flipScope.directFlipCandidates.add(node)
    else flipScope.directFlipCandidates.delete(node)
    const pres = resolveDirectPresentation(node)
    presHasTransform = pres.hasTransform
    if (node.spec.kind === "scroll") {
      presFlags |= PRES_FLAG_SCROLL | PRES_FLAG_CLIP
      const resolved = state.getDirectScrollResolved(h), g = views.geoF32, gBase = soaHandleSlot(h) * SOA_GEO_STRIDE
      const gw = g[gBase + HG_BOUNDS_W], gh = g[gBase + HG_BOUNDS_H]
      const [sx, sy] = resolved ? [resolved.resolvedX, resolved.resolvedY]
        : resolveControlledScrollFallback(props, g[gBase + HG_CONTENT_W], g[gBase + HG_CONTENT_H], gw, gh)
      const origin = node.customLayout?.committedOrigin
      const effSx = state.paintedScroll(sx) - (origin?.x ?? 0), effSy = state.paintedScroll(sy) - (origin?.y ?? 0)
      state.syncDirectScrollPresentation(h, node, effSx, effSy, gw, gh, true)
      presBuf[presLen++] = f32Bits(effSx); presBuf[presLen++] = f32Bits(effSy)
    } else {
      if (props.clip === true || props.overflow === "hidden" || props.overflow === "clip" || pres.resizes) presFlags |= PRES_FLAG_CLIP
      else if (props.clip === false || props.overflow === "visible") presFlags |= PRES_FLAG_NO_IMPLICIT_CLIP
      const layoutOrigin = node.spec.kind === "layout" ? node.customLayout?.committedOrigin : undefined
      const customOffsetFn = typeof props.contentOffset === "function" ? (props.contentOffset as () => { x: number; y: number } | undefined) : undefined
      if (layoutOrigin !== undefined || customOffsetFn !== undefined) {
        const visible = layoutOrigin ? node.customLayout?.liveVisible.get() : undefined, custom = customOffsetFn?.()
        const scrollX = (layoutOrigin ? visible?.x ?? 0 : 0) - (custom && Number.isFinite(custom.x) ? custom.x : 0)
        const scrollY = (layoutOrigin ? visible?.y ?? 0 : 0) - (custom && Number.isFinite(custom.y) ? custom.y : 0)
        const effSx = state.paintedScroll(scrollX) - (layoutOrigin?.x ?? 0), effSy = state.paintedScroll(scrollY) - (layoutOrigin?.y ?? 0)
        state.syncDirectScrollPresentation(h, node, effSx, effSy, 0, 0, false)
        if (effSx !== 0 || effSy !== 0) { presFlags |= PRES_FLAG_SCROLL; presBuf[presLen++] = f32Bits(effSx); presBuf[presLen++] = f32Bits(effSy) }
      } else state.clearDirectScrollPresentation(h, node)
    }
    if (props.sticky === "top" || props.sticky === "bottom") {
      presFlags |= props.sticky === "top" ? PRES_FLAG_STICKY_TOP : PRES_FLAG_STICKY_BOTTOM
      presBuf[presLen++] = f32Bits(typeof props.stickyOffset === "number" && Number.isFinite(props.stickyOffset) ? props.stickyOffset : 0)
      state.directSpatialChanged = true
      if (node.overlay) state.directOverlayScrollChanged = true
      else state.directScrollChanged = true
    }
    if (pres.hasTransform) {
      presFlags |= PRES_FLAG_TRANSFORM
      presLen = writeF64Bits(presBuf, presLen, pres.tx)
      presLen = writeF64Bits(presBuf, presLen, pres.ty)
      presLen = writeF64Bits(presBuf, presLen, pres.sx)
      presLen = writeF64Bits(presBuf, presLen, pres.sy)
      presLen = writeF64Bits(presBuf, presLen, pres.rotation)
      presLen = writeF64Bits(presBuf, presLen, pres.originX)
      presLen = writeF64Bits(presBuf, presLen, pres.originY)
    }
    const effVisibility = appearance?.effectiveVisibility ?? props.visibility
    if (effVisibility === "hidden") presFlags |= PRES_FLAG_HIDDEN
    else if (effVisibility === "visible") presFlags |= PRES_FLAG_VISIBLE
    if (typeof props.zIndex === "number" && Number.isFinite(props.zIndex)) { presFlags |= PRES_FLAG_EXPLICIT_Z; zIndex = Math.trunc(props.zIndex) }
    const pe = readPointerEvents(props.pointerEvents)
    if (isClosing || pe === "none") presFlags |= PRES_FLAG_POINTER_NONE
    else if (pe === "box-none") presFlags |= PRES_FLAG_BOX_NONE
    else if (pe === "auto") presFlags |= PRES_FLAG_POINTER_AUTO
    if (pres.backfaceCulled) presFlags |= PRES_FLAG_BACKFACE_CULLED
    else if (pres.zeroOpacity) presFlags |= PRES_FLAG_ZERO_OPACITY

    if (pres.needsComposition) {
      const parentComp = findEnclosingDirectComposition(node, state), parentCompId = parentComp?.id ?? 0
      let entry = state.directCompositions.get(h)
      const created = !entry
      if (!entry) { entry = allocateDirectCompositionState(h); state.directCompositions.set(h, entry); state.directCompById.set(entry.id, entry) }
      const { scope } = entry
      const prevOpacity = entry.lastOpacity, prevHas3d = entry.lastHas3d, prevBackface = entry.lastBackfaceCulled, prevParentId = entry.parentId
      const prevRx = scope.rotateX, prevRy = scope.rotateY, prevPersp = scope.perspective, prevBfH = scope.backfaceHidden, prevPx = scope.pivotX, prevPy = scope.pivotY
      entry.parentId = parentCompId; entry.lastOpacity = pres.opacity; entry.lastHas3d = pres.has3d; entry.lastBackfaceCulled = pres.backfaceCulled
      scope.configure(parentComp?.scope, pres.opacity, pres.transform3d)
      if (pres.has3d) state.direct3dCompHandles.add(h)
      else state.direct3dCompHandles.delete(h)
      if (created || prevParentId !== parentCompId || prevOpacity !== pres.opacity || prevHas3d !== pres.has3d || prevBackface !== pres.backfaceCulled ||
          prevRx !== scope.rotateX || prevRy !== scope.rotateY || prevPersp !== scope.perspective || prevBfH !== scope.backfaceHidden || prevPx !== scope.pivotX || prevPy !== scope.pivotY) {
        if (scope.parent) invalidateDirectCompositionAncestors(scope.parent)
        let ancestor3d = false
        for (let anc = scope.parent; anc; anc = anc.parent) if (anc.has3d) { ancestor3d = true; break }
        const fullDmg = ancestor3d || prevHas3d || pres.has3d || prevBackface !== pres.backfaceCulled ||
          ((prevOpacity === 1 || pres.opacity === 1) && hasProjectedDirectDescendant(node, state))
        state.recordCompVisualChange(Boolean(node.overlay), fullDmg, entry.bounds)
      }
      if (!pres.backfaceCulled) { presFlags |= PRES_FLAG_COMPOSITION; presBuf[presLen++] = entry.id >>> 0 }
      if (created) { state.directCompBoundsSynced = false; if (state.directCompositions.size > 1) state.directCompositionsNeedRelink = true }
    } else if (state.directCompositions.has(h)) {
      const prev = state.directCompositions.get(h)!
      state.recordCompVisualChange(Boolean(node.overlay), prev.lastHas3d || hasProjectedDirectDescendant(node, state), prev.bounds)
      if (pres.zeroOpacity) {
        const parentComp = findEnclosingDirectComposition(node, state)
        prev.parentId = parentComp?.id ?? 0; prev.lastOpacity = 0; prev.lastHas3d = pres.has3d; prev.lastBackfaceCulled = pres.backfaceCulled
        prev.scope.configure(parentComp?.scope, 0, pres.transform3d)
        if (pres.has3d) state.direct3dCompHandles.add(h)
        else state.direct3dCompHandles.delete(h)
        if (prev.scope.parent) invalidateDirectCompositionAncestors(prev.scope.parent)
      } else {
        state.releaseDirectComposition(h)
        if (state.directCompositions.size > 0) state.directCompositionsNeedRelink = true
      }
    }

    const input = interactionOf(node.spec)
    if (directInt) { if (appearance) presFlags |= directInt.nodeHitFlags(node) }
    else {
      if (nodeHasDirectPointerTarget(node)) presFlags |= PRES_FLAG_HIT_POINTER
      if (input?.onContextMenu) presFlags |= PRES_FLAG_HIT_CONTEXT_MENU
      if (input?.onPointerEnter || input?.onPointerLeave) presFlags |= PRES_FLAG_HIT_SURFACE
    }
    const isDragRegion = node.spec.kind === "rect" && props.windowDragRegion === true && !node.overlay
    if (isDragRegion) presFlags |= PRES_FLAG_HIT_DRAG_REGION
    const anchor = props.anchorRef as OverlayAnchor | undefined
    if (anchor !== node.registeredAnchor) {
      if (node.registeredAnchor !== undefined && state.directAnchors.get(node.registeredAnchor) === node) state.directAnchors.delete(node.registeredAnchor)
      node.registeredAnchor = anchor
      if (anchor !== undefined) state.directAnchors.set(anchor, node)
      state.directSpatialChanged = true
    } else if (anchor !== undefined && state.directAnchors.get(anchor) !== node) {
      state.directAnchors.set(anchor, node); state.directSpatialChanged = true
    }
    if (
      anchor !== undefined || isDragRegion || props.accessibility !== undefined || node.accessibilityObservation !== undefined ||
      node.interactAria !== undefined || props.connect !== undefined || input?.tabIndex !== undefined || input?.focusRef !== undefined
    ) {
      presFlags |= PRES_FLAG_SPATIAL_TRACK
    }
  }

  let changed = false
  if (u[pBase + HP_FILL_COLOR] !== fillRgba) { u[pBase + HP_FILL_COLOR] = fillRgba; changed = true }
  if (u[pBase + HP_BORDER_COLOR] !== borderRgba) { u[pBase + HP_BORDER_COLOR] = borderRgba; changed = true }
  if (f[pBase + HP_BORDER_WIDTH] !== Math.fround(borderW)) { f[pBase + HP_BORDER_WIDTH] = borderW; changed = true }
  if (f[pBase + HP_RADIUS] !== Math.fround(radius)) { f[pBase + HP_RADIUS] = radius; changed = true }
  if (u[pBase + HP_PAINT_FLAGS] !== flags) { u[pBase + HP_PAINT_FLAGS] = flags; changed = true }

  let presChanged = false
  if (!skipPresentation) {
    const prevPresFlags = state.directPresFlags.get(h) ?? 0
    if (presFlags !== prevPresFlags) { state.directPresFlags.set(h, presFlags); presChanged = true }
    if (((presFlags ^ prevPresFlags) & ~PRES_FLAG_SPATIAL_TRACK) !== 0 || presHasTransform) state.directSpatialChanged = true
  }
  if (changed || presChanged) invalidateEnclosingComposition(node, state)

  if (coldMask !== 0) cmd.setNodeColdPaint(h, coldMask, coldBuf, coldLen)
  else if (prevHasCold) cmd.clearNodeColdPaint(h)
  if (presFlags !== 0 || zIndex !== 0) cmd.setNodePresentation(h, presFlags, zIndex, presBuf, presLen)
  else if (prevHasPres) cmd.clearNodePresentation(h)
  if (changed) cmd.markDirty(h, SOA_DIRTY_PAINT)
}

function eligibleDirectOpacityEntry(node: HostNode, state: SharedCutoverState | undefined, nextOpacity: unknown): DirectCompositionState | undefined {
  const scope = state?.existingScopeFor(node.overlay)
  if (!state || !scope || !scope.paintSynced || scope.fullSyncNeeded || node.presentationOverride) return undefined
  const h = node.sharedHandle
  if (!h || state.handleToNode.get(h) !== node) return undefined
  if (typeof nextOpacity !== "number" || !Number.isFinite(nextOpacity) || nextOpacity <= 0 || nextOpacity >= 1) return undefined
  const entry = state.directCompositions.get(h)
  if (!entry || entry.lastHas3d || entry.lastBackfaceCulled || entry.lastOpacity <= 0 || entry.lastOpacity >= 1) return undefined
  return entry
}

/** Pre-frame O(1) queueing for pure-opacity direct write (preserves pre-submission revert 0-frame semantics). */
export function queueDirectWriteOpacity(node: HostNode, state: SharedCutoverState | undefined, nextOpacity: unknown): boolean {
  if (!eligibleDirectOpacityEntry(node, state, nextOpacity)) return false
  if (state!.pendingDirectOpacityNode === undefined) state!.pendingDirectOpacityNode = node
  else if (state!.pendingDirectOpacityNode !== node) state!.pendingDirectOpacityNodes.add(node)
  return true
}

/** Commit a pure-opacity direct write into an active `DirectCompositionState` without touching Rust or `syncNodePaint`. */
export function tryDirectWriteOpacity(node: HostNode, state: SharedCutoverState | undefined, nextOpacity: unknown): boolean {
  const entry = eligibleDirectOpacityEntry(node, state, nextOpacity)
  if (!entry) return false
  const op = nextOpacity as number
  if (entry.lastOpacity === op) return true
  entry.scope.opacity = entry.lastOpacity = op
  const parent = entry.scope.parent
  let has3dAnc = false
  if (parent) {
    invalidateDirectCompositionAncestors(parent)
    for (let anc: typeof parent | undefined = parent; anc; anc = anc.parent) {
      if (anc.has3d) { has3dAnc = true; break }
    }
  }
  state!.recordCompVisualChange(Boolean(node.overlay), has3dAnc, entry.bounds, true)
  return true
}

export function flushPendingDirectOpacities(state: SharedCutoverState): void {
  const flushOne = (node: HostNode): void => {
    if (!node.transition && !tryDirectWriteOpacity(node, state, (node.spec.props as Record<string, unknown>).opacity)) {
      state.markPaintDirty(node)
    }
  }
  if (state.pendingDirectOpacityNode !== undefined) {
    const first = state.pendingDirectOpacityNode
    state.pendingDirectOpacityNode = undefined
    flushOne(first)
  }
  if (state.pendingDirectOpacityNodes.size > 0) {
    for (const node of state.pendingDirectOpacityNodes) flushOne(node)
    state.pendingDirectOpacityNodes.clear()
  }
}

/** O(1) Block D solid literal hex `fill` direct write for plain leaf `<Rect>` nodes. */
export function tryDirectWriteHotFill(node: HostNode, state: SharedCutoverState | undefined, nextFill: unknown): boolean {
  const scope = state?.existingScopeFor(node.overlay)
  if (!state || !scope || !scope.paintSynced || scope.fullSyncNeeded || node.spec.kind !== "rect") return false
  if (typeof nextFill !== "string" || nextFill.length < 4 || nextFill.charCodeAt(0) !== 35) return false
  const h = node.sharedHandle, backend = node.sharedBackend
  if (!h || !backend || backend.disposed || state.handleToNode.get(h) !== node) return false
  if ((node.cap & (CAP_HOVER | CAP_COLD_PAINT)) !== 0 || node.transition || node.presentationOverride) return false
  if (state.directColorTransitions.has(h) || state.directShaderFills.has(h) || state.directBackdrops.has(h)) return false
  // Keep the subscription: the border may read it, and one left over from the previous fill costs a single repaint.
  const fillRgba = packColorU32(nextFill as Color), u = backend.chunkViews(soaHandleChunk(h)).paintU32
  const pBase = soaHandleSlot(h) * SOA_PAINT_STRIDE, prevFlags = u[pBase + HP_PAINT_FLAGS], nextFlags = (prevFlags | SOA_PAINT_HAS_FILL) >>> 0
  if (u[pBase + HP_FILL_COLOR] === fillRgba && prevFlags === nextFlags) return true
  u[pBase + HP_FILL_COLOR] = fillRgba; u[pBase + HP_PAINT_FLAGS] = nextFlags
  state.cmd.markDirty(h, SOA_DIRTY_PAINT)
  state.surfaceComp(Boolean(node.overlay)).pendingPaint = true
  invalidateEnclosingComposition(node, state)
  return true
}

function classifyScrollCullNode(n: HostNode, state: SharedCutoverState): 0 | 1 | 2 {
  const p = n.spec.props as Record<string, unknown>
  if (p.sticky !== undefined || p.transform !== undefined || n.transition !== undefined) return 2
  return (typeof p.opacity === "number" && p.opacity < 1) || Boolean(n.sharedHandle && state.directCompositions.has(n.sharedHandle)) ? 1 : 0
}

function isNodeVisibleInDirectScrollAncestors(node: HostNode, backend: SharedSceneBackend, state: SharedCutoverState): boolean {
  let nbx: number, nby: number, nbw: number, nbh: number
  const nh = node.sharedHandle
  if (nh) {
    const ng = backend.chunkViews(soaHandleChunk(nh)).geoF32, nBase = soaHandleSlot(nh) * SOA_GEO_STRIDE
    nbx = ng[nBase + HG_BOUNDS_X]; nby = ng[nBase + HG_BOUNDS_Y]; nbw = ng[nBase + HG_BOUNDS_W]; nbh = ng[nBase + HG_BOUNDS_H]
  } else {
    const nb = node.bounds
    nbx = nb.x; nby = nb.y; nbw = nb.width; nbh = nb.height
  }
  if (nbw <= 0 || nbh <= 0) return false
  const scope = state.existingScopeFor(node.overlay)
  if (!scope || scope.scrollNodes.size === 0) return true
  let cur: HostNode | undefined = node, accScrollX = 0, accScrollY = 0, insideComposition = false
  while (cur) {
    const s = classifyScrollCullNode(cur, state)
    if (s === 2) return true
    if (s === 1) insideComposition = true
    const parent: HostNode | undefined = cur.layoutParent
    if (parent && parent.spec.kind === "scroll") {
      const ps = classifyScrollCullNode(parent, state)
      if (ps === 2) return true
      if (ps === 1) insideComposition = true
      const sh = parent.sharedHandle
      if (sh) {
        const g = backend.chunkViews(soaHandleChunk(sh)).geoF32, sb = soaHandleSlot(sh) * SOA_GEO_STRIDE
        const px = g[sb + HG_BOUNDS_X], py = g[sb + HG_BOUNDS_Y], pw = g[sb + HG_BOUNDS_W], ph = g[sb + HG_BOUNDS_H]
        if (pw <= 0 || ph <= 0) return false
        const pair = state.getDirectScrollSynced(sh), sx = pair ? pair[0] : 0, sy = pair ? pair[1] : 0
        // Virtualized LazyList (`viewportLayoutOf(parent) !== undefined`) already bounds mounted rows to
        // its viewport + overscan window; letting those mounted rows retain glyphs avoids walking every
        // row in JS on every scroll step. Non-virtualized ScrollViews still cull strictly to [px..px+pw].
        if (!insideComposition && viewportLayoutOf(parent) === undefined) {
          const nx = nbx - accScrollX, ny = nby - accScrollY
          if (nx + nbw <= px + sx || nx >= px + sx + pw || ny + nbh <= py + sy || ny >= py + sy + ph) return false
        }
        accScrollX += sx; accScrollY += sy
      }
    }
    cur = parent
  }
  return true
}

function resolveDirectTextColorTarget(node: HostNode, state: SharedCutoverState): ColorSource {
  const props = node.spec.props as {
    color?: ColorSource; style?: { color?: ColorSource }
    groupHover?: unknown; groupFocusWithin?: unknown; groupActive?: unknown; groupDisabled?: unknown
  }
  const fallback = (props.color ?? props.style?.color ?? "text") as ColorSource
  if (!state.directInteraction || (!props.style && !props.groupHover && !props.groupFocusWithin && !props.groupActive && !props.groupDisabled)) {
    return fallback
  }
  const appearance = state.directInteraction.resolveNodeAppearance(node)
  return (appearance ? pickAppearanceField(appearance.activeStyle, appearance, "color") ?? fallback : fallback) as ColorSource
}

function clearGlyphsIfPresent(
  h: number, node: HostNode, prev: DirectTextGlyphState | undefined, state: SharedCutoverState, cmd: CommandRingWriter,
): void {
  state.paintSubscriptions.release(h, node)
  if (!prev) return
  state.releaseDirectTextGlyph(h)
  cmd.clearNodeGlyphs(h)
}

function syncDirectTextNode(
  node: HostNode, backend: SharedSceneBackend, rootTheme: ReadonlySignal<Theme>, rasterizer: LineTextures,
  scale: number, state: SharedCutoverState, cmd: CommandRingWriter,
): void {
  const h = node.sharedHandle
  if (node.spec.kind !== "text" || !h) return
  if (state.directExternalDraws.size > 0 && state.directExternalDraws.has(h)) {
    state.releaseDirectExternalDraw(h); cmd.clearNodeExternalDraw(h)
  }
  node.directPlacement = true
  const g = backend.chunkViews(soaHandleChunk(h)).geoF32, gb = soaHandleSlot(h) * SOA_GEO_STRIDE
  const width = g[gb + HG_BOUNDS_W], height = g[gb + HG_BOUNDS_H], prev = state.directTextGlyphs.get(h)
  const scrollScope = node.overlay ? state.existingScopeFor(node.overlay) : state.main
  if (!(width > 0 && height > 0 && (scrollScope === undefined || scrollScope.scrollNodes.size === 0 || isNodeVisibleInDirectScrollAncestors(node, backend, state)))) {
    clearGlyphsIfPresent(h, node, prev, state, cmd); return
  }
  const resolvedTheme: ThemeSource = themeSource(node.themeScope, rootTheme)
  const color = state.paintSubscriptions.textColor(h, node, resolvedTheme, resolveDirectTextColorTarget(node, state))
  const cache = node.textCache, wrapped = cache?.wrapped
  if (!(cache && wrapped && (wrapped.lineCount ?? wrapped.lines.length) > 0)) { clearGlyphsIfPresent(h, node, prev, state, cmd); return }
  const font = cache.font, rev = cache.revision
  const sameStyle = prev && prev.font === font && prev.color === color && prev.scale === scale && prev.revision === rev
  if (sameStyle && prev.height === height && prev.wrapped === wrapped && prev.text === node.spec.props.text) return

  if (state.directPackedGlyphs.releaseAll()) state.directTexturesReleased = true
  const nextPrefixLines = rasterizer.emitText(
    state.directPackedGlyphs, wrapped, font, color, height, cache.lineHeight ?? 0, scale, rev, sameStyle ? prev.prefixLines : undefined,
  )
  const entry = state.commitGlyphs(h, prev, cmd)
  if (!entry) return
  entry.font = font; entry.color = color; entry.theme = undefined; entry.scale = scale; entry.revision = rev
  entry.width = width; entry.height = height; entry.text = node.spec.props.text
  entry.wrapped = wrapped; entry.prefixLines = nextPrefixLines; entry.runs = undefined
}

function syncDirectParagraphNode(
  node: HostNode, backend: SharedSceneBackend, rootTheme: ReadonlySignal<Theme>, rasterizer: LineTextures,
  scale: number, textRevision: number, state: SharedCutoverState, cmd: CommandRingWriter,
): void {
  const h = node.sharedHandle
  if (node.spec.kind !== "paragraph" || !h) return
  node.directPlacement = true
  const g = backend.chunkViews(soaHandleChunk(h)).geoF32, gb = soaHandleSlot(h) * SOA_GEO_STRIDE
  const width = g[gb + HG_BOUNDS_W], height = g[gb + HG_BOUNDS_H]
  const prev = state.directTextGlyphs.get(h)
  const scrollScope = node.overlay ? state.existingScopeFor(node.overlay) : state.main
  if (!(width > 0 && height > 0 && (scrollScope === undefined || scrollScope.scrollNodes.size === 0 || isNodeVisibleInDirectScrollAncestors(node, backend, state)))) {
    clearGlyphsIfPresent(h, node, prev, state, cmd); return
  }
  const wrapped = node.paragraphCache?.wrapped, lines = wrapped?.lines
  if (!(lines && lines.length > 0)) {
    clearGlyphsIfPresent(h, node, prev, state, cmd); return
  }
  const props = node.spec.props, resolvedTheme: ThemeSource = themeSource(node.themeScope, rootTheme)
  const pColorTarget = resolveDirectTextColorTarget(node, state)
  const runs = props.runs
  let hasSignalRunColor = false, hasThemedRunColor = false
  if (runs) {
    for (let i = 0; i < runs.length; i++) {
      const r = runs[i]
      if (isReactiveColorSignal(r.color)) { hasSignalRunColor = true; break }
      if (!hasThemedRunColor && (Boolean(r.href) || (typeof r.color === "string" && constantPaintColor(r.color as PaintColor) === undefined))) {
        hasThemedRunColor = true
      }
    }
  }
  const paraObs = hasSignalRunColor || hasThemedRunColor ? state.paintSubscriptions.local(h, node, true) : undefined
  const prevParaObs = paraObs?.begin()
  try {
    const themeVal = hasThemedRunColor ? readScoped(resolvedTheme) : undefined
    const baseColor = paraObs ? resolveDirectColorValue(resolvedTheme, pColorTarget)
      : state.paintSubscriptions.textColor(h, node, resolvedTheme, pColorTarget)
    const insetLeft = node.paragraphInset?.left ?? 0
    if (!hasSignalRunColor && prev && prev.color === baseColor && prev.theme === themeVal && prev.scale === scale && prev.revision === textRevision &&
        prev.height === height && prev.width === width && prev.wrapped === wrapped && prev.runs === runs &&
        prev.align === props.align && prev.underline === props.underline && prev.strikethrough === props.strikethrough && prev.insetLeft === insetLeft) return

    const packed = state.directPackedGlyphs, fragments = state.scratchFragments, pool = state.scratchFragmentPool
    const { align } = props
    if (packed.releaseAll()) state.directTexturesReleased = true
    let decorations: (Bounds & { color: ReturnType<typeof readPaintColor> })[] | undefined
    for (let li = 0; li < lines.length; li++) {
      const line = lines[li]
      if (line.y >= height) break
      const offset = paragraphLineOffset(line, width, align, insetLeft)
      fragments.length = 0
      if (decorations) decorations.length = 0
      let fragCount = 0
      for (let fi = 0; fi < line.fragments.length; fi++) {
        const fragment = line.fragments[fi]
        if (!hasTextInk(fragment.text)) continue
        const run = fragment.source && runs?.[fragment.source.run], link = Boolean(run?.href)
        const underline = run?.underline ?? props.underline ?? link, strikethrough = run?.strikethrough ?? props.strikethrough
        const resolvedColor = run?.color !== undefined ? resolveDirectColorValue(resolvedTheme, run.color as ColorSource)
          : link ? readPaintColor(resolvedTheme, "accent") : baseColor
        let slot = pool[fragCount]
        if (!slot) {
          slot = pool[fragCount] = { fragment, text: fragment.text, font: fragment.font, x: inkX(fragment), direction: fragment.direction, underline: 0, color: resolvedColor }
        } else {
          slot.fragment = fragment; slot.text = fragment.text; slot.font = fragment.font
          slot.x = inkX(fragment); slot.direction = fragment.direction; slot.color = resolvedColor
        }
        fragments[fragCount++] = slot
        if (underline || strikethrough) {
          const cell = cellBox(line, fragment, offset, width, height, insetLeft)
          if (!cell) continue
          const add = (top: number) => {
            const dh = Math.min(1, cell.height - top)
            if (dh > 0) (decorations ??= []).push({ x: cell.x, width: cell.width, y: cell.y + top, height: dh, color: resolvedColor })
          }
          if (underline) add(Math.max(0, Math.min(line.height - 1, line.baseline + 1)))
          if (strikethrough) add(Math.round(line.baseline - Math.min(line.baseline * 0.34, line.height * 0.28)))
        }
      }
      if (fragCount === 0) continue
      rasterizer.emitParagraph(packed, line, fragments, offset, scale, textRevision)
      if (decorations && decorations.length > 0) {
        for (let di = 0; di < decorations.length; di++) {
          const d = decorations[di], ch = readColorChannels(d.color)
          packed.pushSolid(d.x, d.y, d.width, d.height, ch[0], ch[1], ch[2], ch[3])
        }
      }
    }
    const entry = state.commitGlyphs(h, prev, cmd)
    if (!entry) return
    entry.color = baseColor; entry.theme = themeVal; entry.scale = scale; entry.revision = textRevision
    entry.height = height; entry.width = width; entry.wrapped = wrapped; entry.runs = runs
    entry.align = props.align; entry.underline = props.underline; entry.strikethrough = props.strikethrough
    entry.insetLeft = insetLeft; entry.prefixLines = undefined; entry.text = entry.font = ""
  } finally { paraObs?.end(prevParaObs) }
}

export function syncDirectGlyphHost(
  node: HostNode, backend: SharedSceneBackend, rootTheme: ReadonlySignal<Theme>, rasterizer: LineTextures,
  scale: number, textRevision: number, state: SharedCutoverState, cmd: CommandRingWriter,
  directSelection?: DirectParagraphSelectionCoordinator,
): void {
  if (node.spec.kind === "text") {
    directSelection?.removeNode(node)
    syncDirectTextNode(node, backend, rootTheme, rasterizer, scale, state, cmd)
  } else if (node.spec.kind === "paragraph") {
    syncDirectParagraphNode(node, backend, rootTheme, rasterizer, scale, textRevision, state, cmd)
  }
}

function clearExternalIfPresent(h: number, state: SharedCutoverState, cmd: CommandRingWriter): void {
  if (!state.directExternalDraws.has(h)) return
  state.releaseDirectExternalDraw(h)
  cmd.clearNodeExternalDraw(h)
}

/** Shared transactional runner for `Rect.draw` and `Paragraph` background/selection/link external draws. */
function runDirectExternalDraw(
  node: HostNode, h: number, width: number, height: number, resolvedTheme: ThemeSource,
  text: EditorTextServices, rasterizer: LineTextures, imageTextures: ImageTextures | undefined,
  scale: number, now: number, textRevision: number, state: SharedCutoverState, cmd: CommandRingWriter,
  uniforms: PaintUniforms | undefined, ext: DirectExternalDrawState, isDisposed: (() => boolean) | undefined,
  drawBody: (canvas: DirectDrawCanvas, drawSize: Size) => void,
  onAfterDraw?: (canvas: DirectDrawCanvas) => void,
  onCommit?: (ext: DirectExternalDrawState) => void,
): boolean {
  if (uniforms) state.directUniforms = uniforms
  const canvas = state.getDirectCanvas(text, rasterizer, imageTextures)
  const prevBindings = ext.uniformBindings
  canvas.begin(ext, resolvedTheme, scale, now, textRevision, () => nextDirectCustomPassId++)
  canvas.policy = resourcePolicyOf(node)
  const prevObs = ext.observation.begin()
  try {
    drawBody(canvas, { width, height })
  } catch (error) {
    if (canvas.abort()) state.directTexturesReleased = true
    throw error
  } finally { ext.observation.end(prevObs) }
  if (isDisposed?.()) { if (canvas.abort()) state.directTexturesReleased = true; return false }
  onAfterDraw?.(canvas)

  const res = canvas.commit(uniforms, state.directCustomPassById)
  state.syncUniformBindings(prevBindings, ext.uniformBindings, h)
  if (res.activeAnimations > 0) state.directAnimatedExternalHandles.add(h)
  else state.directAnimatedExternalHandles.delete(h)
  if (res.texturesReleased) state.directTexturesReleased = true
  if (res.imagesMoved) state.directImagesMoved = true
  ext.lastWidth = width; ext.lastHeight = height; ext.lastScale = scale
  ext.lastTextRevision = textRevision; ext.lastThemeSource = resolvedTheme
  onCommit?.(ext)

  if (res.quadCount > 0 || res.runCount > 0) {
    cmd.setNodeExternalDraw(h, res.quadCount, res.minX, res.minY, res.maxX, res.maxY, res.runs, res.runCount, res.quadWords)
  } else cmd.clearNodeExternalDraw(h)
  return true
}

function getOrCreateExternalState(node: HostNode, h: number, state: SharedCutoverState): DirectExternalDrawState {
  let ext = state.directExternalDraws.get(h)
  if (!ext) {
    ext = createDirectExternalDrawState(() => { state.markPaintDirty(node); state.directWake?.() })
    state.directExternalDraws.set(h, ext)
  }
  return ext
}

export function syncDirectExternalDrawNode(
  node: HostNode, backend: SharedSceneBackend, rootTheme: ReadonlySignal<Theme>, text: EditorTextServices | undefined,
  rasterizer: LineTextures | undefined, imageTextures: ImageTextures | undefined, scale: number, now: number,
  textRevision: number, state: SharedCutoverState, cmd: CommandRingWriter, uniforms: PaintUniforms | undefined,
  force = false, isDisposed?: () => boolean,
): number {
  const h = node.sharedHandle
  if (isDisposed?.() || !h) return 0
  const draw = node.spec.kind === "rect" ? node.spec.props.draw : undefined
  if (!draw) { clearExternalIfPresent(h, state, cmd); return 0 }
  if (!text || !rasterizer) return 0
  const g = backend.chunkViews(soaHandleChunk(h)).geoF32, gBase = soaHandleSlot(h) * SOA_GEO_STRIDE
  const width = g[gBase + HG_BOUNDS_W], height = g[gBase + HG_BOUNDS_H]
  if (!(width > 0 && height > 0)) { clearExternalIfPresent(h, state, cmd); return 0 }

  const resolvedTheme: ThemeSource = themeSource(node.themeScope, rootTheme)
  let borderOpacity = 0
  const style = boxStyleOf(node.spec)
  if (style && style.fill === undefined && style.paintEffect === undefined && style.border &&
      !style.borderTop && !style.borderRight && !style.borderBottom && !style.borderLeft && dimension(style.border.width) > 0) {
    const drawAppearance = state.directInteraction?.resolveNodeAppearance(node)
    const activeBorder = pickAppearanceField(drawAppearance?.activeStyle, drawAppearance, "borderColor")
    borderOpacity = readColorChannels(resolveDirectColorValue(resolvedTheme, activeBorder ?? style.border.color ?? "border"))[3]
  }

  const ext = getOrCreateExternalState(node, h, state)
  if (!force && !ext.dirty && ext.activeAnimations === 0 && ext.lastWidth === width && ext.lastHeight === height &&
      ext.lastScale === scale && ext.lastThemeSource === resolvedTheme && ext.lastBorderOpacity === borderOpacity &&
      ext.lastDrawFn === draw && (!ext.usesText || ext.lastTextRevision === textRevision)) return 0

  const drawInteraction = state.directInteraction ? state.directInteraction.getNodeViewInteraction(node) : DIRECT_INACTIVE_INTERACTION
  const ok = runDirectExternalDraw(
    node, h, width, height, resolvedTheme, text, rasterizer, imageTextures, scale, now, textRevision, state, cmd, uniforms, ext, isDisposed,
    (canvas, drawSize) => draw(canvas, drawSize, drawInteraction),
    canvas => {
      if (node.accessibilityObservation && typeof interactionOf(node.spec)?.accessibility === "function") node.accessibilityObservation.invalidate()
      if (borderOpacity > 0) canvas.patchFirstQuadBorderOpacity(width, height, borderOpacity)
    },
    e => { e.lastBorderOpacity = borderOpacity; e.lastDrawFn = draw },
  )
  return ok ? 1 : 0
}

export function syncDirectParagraphExternal(
  node: HostNode, backend: SharedSceneBackend, rootTheme: ReadonlySignal<Theme>, text: EditorTextServices | undefined,
  rasterizer: LineTextures | undefined, imageTextures: ImageTextures | undefined, scale: number, now: number,
  textRevision: number, state: SharedCutoverState, cmd: CommandRingWriter, uniforms: PaintUniforms | undefined,
  directSelection: DirectParagraphSelectionCoordinator | undefined, force = false, isDisposed?: () => boolean,
): number {
  const h = node.sharedHandle
  if (isDisposed?.() || node.spec.kind !== "paragraph" || !h) return 0
  const entry = directSelection?.syncParagraphNode(node)
  state.directInteraction?.syncNode(node)
  const drawBackground = node.spec.props.drawBackground
  const boxes = placedBoxes(node.paragraphCache)
  if (!drawBackground && boxes.length === 0 && !entry?.links && !entry?.selection) { clearExternalIfPresent(h, state, cmd); return 0 }
  if (!text || !rasterizer) return 0
  const g = backend.chunkViews(soaHandleChunk(h)).geoF32, gBase = soaHandleSlot(h) * SOA_GEO_STRIDE
  const width = g[gBase + HG_BOUNDS_W], height = g[gBase + HG_BOUNDS_H]
  if (!(width > 0 && height > 0)) { clearExternalIfPresent(h, state, cmd); return 0 }

  const resolvedTheme: ThemeSource = themeSource(node.themeScope, rootTheme)
  const wrapped = node.paragraphCache?.wrapped, insetLeft = node.paragraphInset?.left ?? 0
  const ext = getOrCreateExternalState(node, h, state)
  const { align, runs } = node.spec.props
  const textColor = boxes.length > 0 ? resolveDirectTextColorTarget(node, state) : undefined
  if (boxes.length > 0 && (ext.lastRuns !== runs || ext.lastTextColor !== textColor || ext.lastAlign !== align)) force = true
  if (!force && !ext.dirty && ext.activeAnimations === 0 && ext.lastWidth === width && ext.lastHeight === height &&
      ext.lastScale === scale && ext.lastThemeSource === resolvedTheme && ext.lastDrawFn === drawBackground &&
      ext.lastWrapped === wrapped && ext.lastInsetLeft === insetLeft && (!ext.usesText || ext.lastTextRevision === textRevision)) return 0

  const a11yProp = node.spec.props.accessibility
  const ok = runDirectExternalDraw(
    node, h, width, height, resolvedTheme, text, rasterizer, imageTextures, scale, now, textRevision, state, cmd, uniforms, ext, isDisposed,
    (canvas, drawSize) => {
      if (drawBackground) drawBackground({ fillRect: canvas.fillRect.bind(canvas), fillText: canvas.fillText.bind(canvas) }, drawSize, wrapped?.lines ?? [], insetLeft)
      const linkBoxes = entry?.links?.highlights()
      if (linkBoxes) for (let i = 0; i < linkBoxes.length; i++) { const b = linkBoxes[i]; canvas.fillRect(b.x, b.y, b.width, b.height, "highlight") }
      const selBoxes = entry?.selection?.highlights()
      if (selBoxes) for (let i = 0; i < selBoxes.length; i++) { const b = selBoxes[i]; canvas.fillRect(b.x, b.y, b.width, b.height, "selection") }
      for (const { run, line, x } of boxes) {
        const color = runs[run].color ?? (runs[run].href ? "accent" : textColor!)
        runs[run].box!.draw(canvas, paragraphLineOffset(line, width, align, insetLeft) + x, line.y + line.baseline, resolveDirectColorValue(resolvedTheme, color))
      }
    },
    () => { if (drawBackground && node.accessibilityObservation && typeof a11yProp === "function") node.accessibilityObservation.invalidate() },
    e => { e.lastDrawFn = drawBackground; e.lastWrapped = wrapped; e.lastInsetLeft = insetLeft; e.lastRuns = runs; e.lastTextColor = textColor; e.lastAlign = align },
  )
  return ok && drawBackground ? 1 : 0
}

function ensureDirectBoundHandle(
  node: HostNode, parent: HostNode | undefined, backend: SharedSceneBackend, state: SharedCutoverState,
  cmd: CommandRingWriter, values: LayoutValues | undefined, syncPropsWhenFresh: boolean,
): { readonly handle: number; readonly fresh: boolean } {
  let h = node.sharedHandle, fresh = false
  const knownLive = Boolean(h && node.sharedBackend === backend && state.handleToNode.get(h) === node)
  if (!h || (!knownLive && !backend.isAlive(h))) { h = backend.allocNode(node.spec.kind); bindHostShared(node, backend, h); fresh = true }
  else if (syncPropsWhenFresh && node.sharedBackend !== backend) { bindHostShared(node, backend, h); fresh = true }
  if (fresh && syncPropsWhenFresh) syncNodeProps(node, backend, isOpaqueIslandNode(node), cmd, "diff", values)
  if (!knownLive) state.handleToNode.set(h, node)
  if (syncPropsWhenFresh) state.handleToParent.set(h, parent)
  return { handle: h, fresh }
}

function writeDirectBlockCGeometry(
  h: number, bounds: Readonly<Bounds>, mw: number, mh: number, naturalH: number | undefined, paintH: number | undefined,
  fresh: boolean, alwaysWriteAux: boolean, backend: SharedSceneBackend, cmd: CommandRingWriter, scrollContent?: readonly [number, number],
): boolean {
  const g = backend.chunkViews(soaHandleChunk(h)).geoF32, gBase = soaHandleSlot(h) * SOA_GEO_STRIDE
  const fx = Math.fround(bounds.x), fy = Math.fround(bounds.y), fw = Math.fround(bounds.width), fh = Math.fround(bounds.height)
  const boundsChanged = fresh || g[gBase + HG_BOUNDS_X] !== fx || g[gBase + HG_BOUNDS_Y] !== fy ||
    g[gBase + HG_BOUNDS_W] !== fw || g[gBase + HG_BOUNDS_H] !== fh
  if (boundsChanged || alwaysWriteAux) {
    g[gBase + HG_BOUNDS_X] = fx; g[gBase + HG_BOUNDS_Y] = fy; g[gBase + HG_BOUNDS_W] = fw; g[gBase + HG_BOUNDS_H] = fh
    g[gBase + HG_MEASURED_W] = mw > 0 ? mw : fw; g[gBase + HG_MEASURED_H] = mh > 0 ? mh : fh
    if (naturalH !== undefined) g[gBase + HG_NATURAL_H] = naturalH
    if (paintH !== undefined) g[gBase + HG_PAINT_H] = paintH
    if (scrollContent) { g[gBase + HG_CONTENT_W] = scrollContent[0]; g[gBase + HG_CONTENT_H] = scrollContent[1] }
  }
  if (boundsChanged) cmd.markDirty(h, SOA_DIRTY_TRANSFORM)
  return boundsChanged
}

export function ensureOverlayAuxHandle(
  node: HostNode, bounds: Readonly<Bounds>, backend: SharedSceneBackend, ovState: SharedCutoverState, cmd: CommandRingWriter,
): number {
  const { handle: h } = ensureDirectBoundHandle(node, undefined, backend, ovState, cmd, undefined, false)
  writeDirectBlockCGeometry(h, bounds, 0, 0, undefined, undefined, false, false, backend, cmd)
  node.bounds = { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height }
  return h
}

function syncDirectViewportNode(
  node: HostNode, parent: HostNode | undefined, backend: SharedSceneBackend, state: SharedCutoverState,
  cmd: CommandRingWriter, values?: LayoutValues,
): { readonly handle: number; readonly changed: boolean } {
  const isScroll = node.spec.kind === "scroll", b = node.bounds, mw = node.measuredWidth, mh = node.measuredHeight, ph = node.paintHeight
  const scrollContent = isScroll ? ([node.contentWidth, node.contentHeight] as const) : undefined
  const wasOwned = node.directViewportOwned === true
  node.directViewportOwned = true
  const { handle: h, fresh } = ensureDirectBoundHandle(node, parent, backend, state, cmd, values, true)
  const boundsChanged = writeDirectBlockCGeometry(h, b, mw, mh, node.naturalHeight ?? b.height, ph ?? b.height, fresh, !wasOwned, backend, cmd, scrollContent)
  if (fresh || !wasOwned || boundsChanged) {
    node.bounds = b; node.measuredWidth = mw; node.measuredHeight = mh; node.paintHeight = ph
    if (scrollContent) { node.contentWidth = scrollContent[0]; node.contentHeight = scrollContent[1] }
    if (isScroll) {
      const scope = state.scopeFor(node.overlay)
      scope.scrollNodes.add(node)
      if (viewportLayoutOf(node) !== undefined) { scope.viewportIslands.add(node); scope.containerIslands.add(node) }
    }
  }
  const kids = node.paintChildren ?? node.layoutChildren
  const needsPaint = fresh || boundsChanged || !node.directPlacement
  if (kids.length === 0) {
    if (fresh) reconcileTopoChildren(h, [], backend, cmd, 0)
    return { handle: h, changed: needsPaint }
  }
  const childHandles = new Array<number>(kids.length)
  let anyChanged = needsPaint
  for (let i = 0; i < kids.length; i++) {
    const res = syncDirectViewportNode(kids[i], node, backend, state, cmd, values)
    childHandles[i] = res.handle
    if (res.changed) anyChanged = true
  }
  if (reconcileTopoChildren(h, childHandles, backend, cmd, 0)) anyChanged = true
  return { handle: h, changed: anyChanged }
}

export function syncDirectViewportChildren(
  parent: HostNode, backend: SharedSceneBackend, state: SharedCutoverState, cmd: CommandRingWriter, values?: LayoutValues,
): readonly HostNode[] {
  const ph = parent.sharedHandle
  if (!ph) return []
  const kids = parent.paintChildren ?? parent.layoutChildren, childHandles = new Array<number>(kids.length)
  const changedRows: HostNode[] = []
  for (let i = 0; i < kids.length; i++) {
    const child = kids[i], res = syncDirectViewportNode(child, parent, backend, state, cmd, values)
    childHandles[i] = res.handle
    if (res.changed) changedRows.push(child)
  }
  reconcileTopoChildren(ph, childHandles, backend, cmd, SOA_DIRTY_TRANSFORM)
  return changedRows
}

/** Ensure a `popLayout` exiting branch has live SoA handles & frozen Block C geometry without re-laying it out. */
export function ensureDirectExitingSubtree(
  node: HostNode, parent: HostNode | undefined, backend: SharedSceneBackend, state: SharedCutoverState,
  cmd: CommandRingWriter, values?: LayoutValues,
): number {
  const { handle: h, fresh } = ensureDirectBoundHandle(node, parent, backend, state, cmd, values, true)
  if (node.exiting?.popLayout && node.exiting !== parent?.exiting) {
    const tfViews = backend.chunkViews(soaHandleChunk(h)), tfIdx = soaHandleSlot(h) * SOA_TOPO_STRIDE + TOPO_KIND_FLAGS
    if ((tfViews.topo[tfIdx] & SOA_FLAG_POP_LAYOUT) === 0) tfViews.topo[tfIdx] = (tfViews.topo[tfIdx] | SOA_FLAG_POP_LAYOUT) >>> 0
  }
  const b = node.bounds
  writeDirectBlockCGeometry(h, b, node.measuredWidth, node.measuredHeight, node.naturalHeight ?? b.height, node.paintHeight ?? b.height, fresh, false, backend, cmd)
  if (node.spec.kind === "text" || node.spec.kind === "paragraph") return h
  const kids = node.paintChildren ?? node.layoutChildren, childHandles = new Array<number>(kids.length)
  for (let i = 0; i < kids.length; i++) childHandles[i] = ensureDirectExitingSubtree(kids[i], node, backend, state, cmd, values)
  reconcileTopoChildren(h, effectiveChildHandles(node, kids, childHandles), backend, cmd, SOA_DIRTY_TRANSFORM)
  return h
}

export function reconcileDirectTopoHandles(
  parentHandle: number, childHandles: readonly number[], backend: SharedSceneBackend, cmd: CommandRingWriter,
): void {
  reconcileTopoChildren(parentHandle, childHandles, backend, cmd, SOA_DIRTY_TRANSFORM)
}

function nodeBlocksScrollGlyphCull(node: HostNode, state: SharedCutoverState): boolean {
  const p = node.spec.props as Record<string, unknown>
  if (p.sticky !== undefined || p.transform !== undefined || p.clip === false || node.transition !== undefined) return true
  if (typeof p.opacity === "number" && p.opacity < 1) return true
  const h = node.sharedHandle
  return Boolean(h && state.directCompositions.has(h))
}

function syncScrollSubtreeGlyphsCulled(
  node: HostNode, backend: SharedSceneBackend, rootTheme: ReadonlySignal<Theme>, rasterizer: LineTextures,
  scale: number, textRevision: number, state: SharedCutoverState, cmd: CommandRingWriter,
  cx0: number, cy0: number, cx1: number, cy1: number,
  px0: number, py0: number, px1: number, py1: number, hasPrev: boolean,
  directSelection?: DirectParagraphSelectionCoordinator,
): void {
  const k = node.spec.kind
  if (k === "text" || k === "paragraph") {
    syncDirectGlyphHost(node, backend, rootTheme, rasterizer, scale, textRevision, state, cmd, directSelection)
    return
  }
  const kids = node.paintChildren ?? layoutChildren(node)
  if (kids.length === 0) return
  // Check container AABB against currVis U prevVis (only when pruning is sound).
  if (hasPrev && k !== "scroll" && !nodeBlocksScrollGlyphCull(node, state)) {
    const h = node.sharedHandle
    if (h) {
      const g = backend.chunkViews(soaHandleChunk(h)).geoF32, gb = soaHandleSlot(h) * SOA_GEO_STRIDE
      const bx = g[gb + HG_BOUNDS_X], by = g[gb + HG_BOUNDS_Y], bw = g[gb + HG_BOUNDS_W], bh = g[gb + HG_BOUNDS_H]
      const inCurr = bx + bw > cx0 && bx < cx1 && by + bh > cy0 && by < cy1
      const inPrev = bx + bw > px0 && bx < px1 && by + bh > py0 && by < py1
      if (!inCurr && !inPrev) return
    }
  }
  if (k === "scroll" || nodeBlocksScrollGlyphCull(node, state)) {
    // Nested scroll or transformed/sticky/composition subtree: disable outer-scroll pruning conservatively.
    for (let i = 0; i < kids.length; i++) {
      syncScrollSubtreeGlyphsCulled(kids[i], backend, rootTheme, rasterizer, scale, textRevision, state, cmd,
        cx0, cy0, cx1, cy1, px0, py0, px1, py1, false, directSelection)
    }
    return
  }
  for (let i = 0; i < kids.length; i++) {
    syncScrollSubtreeGlyphsCulled(kids[i], backend, rootTheme, rasterizer, scale, textRevision, state, cmd,
      cx0, cy0, cx1, cy1, px0, py0, px1, py1, hasPrev, directSelection)
  }
}

/**
 * Paints the text that a scroll moved into or out of view. It takes no paint claim: a claim from earlier in the frame
 * may come from before the scroll moved, when the text was still outside the view.
 */
export function syncScrollSubtreeGlyphs(
  node: HostNode, backend: SharedSceneBackend, rootTheme: ReadonlySignal<Theme>, rasterizer: LineTextures,
  scale: number, textRevision: number, state: SharedCutoverState, cmd: CommandRingWriter,
  directSelection?: DirectParagraphSelectionCoordinator,
): void {
  const k = node.spec.kind
  if (k === "text" || k === "paragraph") {
    syncDirectGlyphHost(node, backend, rootTheme, rasterizer, scale, textRevision, state, cmd, directSelection)
    return
  }
  const kids = node.paintChildren ?? layoutChildren(node)
  if (kids.length === 0) return
  const sh = k === "scroll" ? node.sharedHandle : 0
  if (sh && !nodeBlocksScrollGlyphCull(node, state)) {
    const g = backend.chunkViews(soaHandleChunk(sh)).geoF32, sb = soaHandleSlot(sh) * SOA_GEO_STRIDE
    const px = g[sb + HG_BOUNDS_X], py = g[sb + HG_BOUNDS_Y], pw = g[sb + HG_BOUNDS_W], ph = g[sb + HG_BOUNDS_H]
    if (pw > 0 && ph > 0) {
      const pair = state.getDirectScrollSynced(sh), sx = pair ? pair[0] : 0, sy = pair ? pair[1] : 0
      const cx0 = px + sx, cy0 = py + sy, cx1 = px + sx + pw, cy1 = py + sy + ph
      const prev = state.getDirectScrollGlyphVis(sh)
      const hasPrev = prev !== undefined
      const px0 = hasPrev ? prev[0] : cx0, py0 = hasPrev ? prev[1] : cy0
      const px1 = hasPrev ? prev[2] : cx1, py1 = hasPrev ? prev[3] : cy1
      for (let i = 0; i < kids.length; i++) {
        syncScrollSubtreeGlyphsCulled(kids[i], backend, rootTheme, rasterizer, scale, textRevision, state, cmd,
          cx0, cy0, cx1, cy1, px0, py0, px1, py1, hasPrev, directSelection)
      }
      state.setDirectScrollGlyphVis(sh, cx0, cy0, cx1, cy1)
      return
    }
  }
  for (let i = 0; i < kids.length; i++) syncScrollSubtreeGlyphs(kids[i], backend, rootTheme, rasterizer, scale, textRevision, state, cmd, directSelection)
}
