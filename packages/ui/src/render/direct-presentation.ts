/**
 * Phase S10-2: DirectDraw Presentation, Offscreen Composition, Color Transition, & FLIP Helpers.
 *
 * Pure zero-legacy-dependency module used by `shared-layout-cutover.ts` to run:
 * - `0 < opacity < 1` offscreen `Composition` scopes with nested parent propagation and revision caching;
 * - 3D perspective projection (`rotateX`, `rotateY`, `perspective`, `backfaceVisibility`) + backface culling;
 * - Live `ViewTransition` / `ViewAnimation` / `NumberSource` sampling (transform, opacity, heightFactor);
 * - Dynamic solid `colorTransition` interpolation (fill, uniform border, and side borders);
 * - FLIP (`layoutTransition` / `layoutId`) snapshot capture and delta commit.
 */
import { transformBounds } from "./affine"
import type { AnimationOptions } from "./animation"
import type { Color } from "./color"
import { sampleColorTransition, transitionColor, type ColorTransition } from "./color-transition"
import { Composition, invalidateComposition, type CompositionTransform3D } from "./compositor"
import { multiplyAffine, type Affine } from "./vector/canvas"
import type { TransformTarget } from "../runtime/presentation"
import { resolveLayoutTransition } from "../runtime/transition"
import type { HostNode } from "../runtime/tree-nodes"
import type { Bounds } from "../runtime/views"

const DEFAULT_PERSPECTIVE = 900
const IMMEDIATE_ANIMATION: AnimationOptions = { durationMs: 0 }
export const DIRECT_TRANSPARENT_COLOR: Color = "#00000000"

/** Per-handle retained offscreen `Composition` scope owned by `SharedCutoverState`. */
export interface DirectCompositionState {
  readonly id: number
  readonly scope: Composition
  handle: number
  parentId: number
  bounds?: Bounds
  lastOpacity: number
  lastHas3d: boolean
  lastBackfaceCulled: boolean
  hadPaintedBounds: boolean
}

let nextDirectCompositionId = 1

export function allocateDirectCompositionState(handle: number): DirectCompositionState {
  const state: DirectCompositionState = {
    id: nextDirectCompositionId++, scope: new Composition(() => state.bounds),
    handle, parentId: 0, bounds: undefined, lastOpacity: 1, lastHas3d: false, lastBackfaceCulled: false, hadPaintedBounds: false,
  }
  return state
}

/** Per-handle retained solid color transition tracks for Rust `DirectDraw`. */
export interface DirectColorTransitionState {
  fill?: ColorTransition
  border?: ColorTransition
  sideBorders?: (ColorTransition | undefined)[]
  wasPressed: boolean
  activeCount: number
}

export function sampleDirectColor(
  previous: ColorTransition | undefined, target: Color, now: number, options: AnimationOptions, reducedMotion: boolean,
): { readonly track: ColorTransition; readonly color: Color; readonly moving: boolean } {
  const track = sampleColorTransition(previous, target, now, reducedMotion ? IMMEDIATE_ANIMATION : options)
  return { track, color: transitionColor(track), moving: !track.progress.done }
}

export interface ResolvedDirectPresentation {
  readonly hasTransform: boolean
  readonly tx: number
  readonly ty: number
  readonly sx: number
  readonly sy: number
  readonly rotation: number
  readonly originX: number
  readonly originY: number
  readonly opacity: number
  readonly zeroOpacity: boolean
  readonly has3d: boolean
  readonly backfaceHidden: boolean
  readonly backfaceCulled: boolean
  readonly needsComposition: boolean
  readonly transform3d?: CompositionTransform3D
  readonly resizes: boolean
}

const identityPresentation: ResolvedDirectPresentation = {
  hasTransform: false, tx: 0, ty: 0, sx: 1, sy: 1, rotation: 0, originX: 0.5, originY: 0.5,
  opacity: 1, zeroOpacity: false, has3d: false, backfaceHidden: false, backfaceCulled: false,
  needsComposition: false, resizes: false,
}

function hasNonZero3d(rotateX: number, rotateY: number): boolean {
  return (
    Math.abs(Math.sin(rotateX)) > 1e-4 ||
    Math.abs(Math.sin(rotateY)) > 1e-4 ||
    Math.cos(rotateX) * Math.cos(rotateY) < 0
  )
}

function assertValidOpacity(value: number): void {
  if (!Number.isFinite(value) || value < 0 || value > 1) throw new RangeError("Opacity requires a number from 0 to 1.")
}

/** Build the 2D local-space affine matrix for a resolved presentation transform around `(bx, by, w, h)`. */
export function presTransformMatrix(pres: ResolvedDirectPresentation, bx: number, by: number, w: number, h: number): Affine {
  const px = bx + pres.originX * w, py = by + pres.originY * h
  const cos = Math.cos(pres.rotation), sin = Math.sin(pres.rotation)
  const a = cos * pres.sx, b = sin * pres.sx, c = -sin * pres.sy, d = cos * pres.sy
  return [a, b, c, d, px + pres.tx - (a * px + c * py), py + pres.ty - (b * px + d * py)]
}

/**
 * Resolve effective 2D transform, 3D perspective projection, backface culling, opacity,
 * and `Composition` ownership for a `HostNode` with exact parity to `PaintTree.syncComposition`
 * and `ViewTransition`.
 */
export function resolveDirectPresentation(node: HostNode): ResolvedDirectPresentation {
  const props = node.spec.props as Record<string, unknown>, t = node.transition
  if (!t && !node.presentationOverride && props.transform === undefined && props.opacity === undefined) return identityPresentation

  let tx = 0, ty = 0, sx = 1, sy = 1, rotation = 0, originX = 0.5, originY = 0.5
  let rotateX = 0, rotateY = 0, perspective = DEFAULT_PERSPECTIVE
  let backfaceHidden = false, hasTransform = false, has3d = false, backfaceCulled = false, opacity = 1, needsComposition = false, resizes = false

  if (t) {
    tx = t.translateX; ty = t.translateY; sx = t.scaleX; sy = t.scaleY; rotation = t.rotation
    originX = t.origin?.x ?? 0.5; originY = t.origin?.y ?? 0.5
    rotateX = t.rotateX; rotateY = t.rotateY; perspective = t.perspective
    backfaceHidden = t.backfaceHidden; has3d = t.has3d; backfaceCulled = t.isBackfaceCulled; resizes = t.resizes
    hasTransform = tx !== 0 || ty !== 0 || sx !== 1 || sy !== 1 || rotation !== 0 || props.transform !== undefined
    const baseOp = t.tracksOpacity ? undefined : node.presentationOverride?.opacity ?? (typeof props.opacity === "number" ? props.opacity : undefined)
    if (baseOp !== undefined) assertValidOpacity(baseOp)
    opacity = Math.max(0, Math.min(1, (baseOp ?? 1) * t.opacity))
    needsComposition = (opacity > 0 && opacity < 1) || has3d || backfaceHidden || t.fades
  } else {
    const rawTr = node.presentationOverride?.transform ?? props.transform
    if (rawTr !== undefined && typeof rawTr === "object" && rawTr !== null && !("get" in rawTr)) {
      const tr = rawTr as TransformTarget, uniformScale = typeof tr.scale === "number" ? tr.scale : 1
      tx = typeof tr.translateX === "number" ? tr.translateX : 0
      ty = typeof tr.translateY === "number" ? tr.translateY : 0
      sx = uniformScale * (typeof tr.scaleX === "number" ? tr.scaleX : 1)
      sy = uniformScale * (typeof tr.scaleY === "number" ? tr.scaleY : 1)
      rotation = typeof tr.rotation === "number" ? tr.rotation : typeof tr.rotate === "number" ? tr.rotate : typeof tr.rotateZ === "number" ? tr.rotateZ : 0
      originX = tr.origin?.x ?? 0.5; originY = tr.origin?.y ?? 0.5
      rotateX = typeof tr.rotateX === "number" ? tr.rotateX : 0
      rotateY = typeof tr.rotateY === "number" ? tr.rotateY : 0
      perspective = typeof tr.perspective === "number" ? Math.max(0, tr.perspective) : DEFAULT_PERSPECTIVE
      backfaceHidden = tr.backfaceVisibility === "hidden"
      has3d = hasNonZero3d(rotateX, rotateY)
      backfaceCulled = backfaceHidden && Math.cos(rotateX) * Math.cos(rotateY) <= 0
      hasTransform = true
    }
    const rawOp = node.presentationOverride?.opacity ?? props.opacity
    if (typeof rawOp === "number") { assertValidOpacity(rawOp); opacity = rawOp }
    needsComposition = (opacity > 0 && opacity < 1) || has3d || backfaceHidden
  }

  return {
    hasTransform, tx, ty, sx, sy, rotation, originX, originY, opacity, zeroOpacity: opacity <= 0,
    has3d, backfaceHidden, backfaceCulled, needsComposition, resizes,
    transform3d: has3d || backfaceHidden ? { rotateX, rotateY, perspective, backfaceHidden, pivotX: originX, pivotY: originY } : undefined,
  }
}

export function invalidateDirectCompositionAncestors(scope: Composition | undefined): void { invalidateComposition(scope) }

/** Snapshot of a FLIP-tracked node's layout & visual world bounds prior to a layout pass. */
export interface DirectFlipSnapshot {
  readonly layout: Bounds
  readonly visual: Bounds
}

/**
 * Compute parent world-space affine matrix for `node` in DirectDraw (accounts for ancestor scroll offsets
 * and 2D transforms without needing JS `SpatialManager` groups).
 */
export function computeDirectParentMatrix(
  node: HostNode,
  getScrollOffset: (handle: number) => readonly [number, number] | undefined,
  getParent: (node: HostNode) => HostNode | undefined,
): Affine {
  const chain: HostNode[] = []
  for (let cur = getParent(node); cur; cur = getParent(cur)) chain.push(cur)
  let m: Affine = [1, 0, 0, 1, 0, 0]
  for (let i = chain.length - 1; i >= 0; i--) {
    const anc = chain[i], pres = resolveDirectPresentation(anc)
    if (pres.hasTransform) {
      const b = anc.bounds
      m = multiplyAffine(m, presTransformMatrix(pres, b.x, b.y, b.width, b.height))
    }
    if (anc.sharedHandle) {
      const off = getScrollOffset(anc.sharedHandle)
      if (off && (off[0] !== 0 || off[1] !== 0)) m = multiplyAffine(m, [1, 0, 0, 1, -off[0], -off[1]])
    }
  }
  return m
}

function rectMoved(a: Readonly<Bounds>, b: Readonly<Bounds>, includeSize: boolean): boolean {
  return Math.abs(a.x - b.x) > 0.25 || Math.abs(a.y - b.y) > 0.25 ||
    (includeSize && (Math.abs(a.width - b.width) > 0.25 || Math.abs(a.height - b.height) > 0.25))
}

/** Compute world-space FLIP bounds (`visual = false` is settled layout rect, `visual = true` includes in-flight FLIP). */
export function computeDirectFlipBounds(
  node: HostNode,
  visual: boolean,
  getScrollOffset: (handle: number) => readonly [number, number] | undefined,
  getParent: (node: HostNode) => HostNode | undefined,
  overlayOrigin?: { readonly x: number; readonly y: number },
): { readonly bounds: Bounds; readonly parentMatrix: Affine } | undefined {
  const width = node.bounds.width
  const height = node.naturalHeight ?? node.bounds.height
  if (width <= 0 || height <= 0) return undefined
  const rawParentMatrix = computeDirectParentMatrix(node, getScrollOffset, getParent)
  const parentMatrix: Affine = overlayOrigin && (overlayOrigin.x !== 0 || overlayOrigin.y !== 0)
    ? [rawParentMatrix[0], rawParentMatrix[1], rawParentMatrix[2], rawParentMatrix[3], rawParentMatrix[4] + overlayOrigin.x, rawParentMatrix[5] + overlayOrigin.y]
    : rawParentMatrix
  if (!visual) {
    return {
      parentMatrix,
      bounds: transformBounds(parentMatrix, { x: node.bounds.x, y: node.bounds.y, width, height }),
    }
  }
  const t = node.transition
  const fsx = t?.flipScaleX ?? 1
  const fsy = t?.flipScaleY ?? 1
  const ox = t?.origin?.x ?? 0.5
  const oy = t?.origin?.y ?? 0.5
  return {
    parentMatrix,
    bounds: transformBounds(parentMatrix, {
      x: node.bounds.x + (t?.flipTranslateX ?? 0) + ox * width * (1 - fsx),
      y: node.bounds.y + (t?.flipTranslateY ?? 0) + oy * height * (1 - fsy),
      width: width * fsx,
      height: height * fsy,
    }),
  }
}

export function nodeDepth(node: HostNode, getParent: (n: HostNode) => HostNode | undefined): number {
  let d = 0
  for (let cur = getParent(node); cur; cur = getParent(cur)) d++
  return d
}

/** Commit DirectDraw FLIP transitions after a layout pass, returning the nodes whose presentation changed. */
export function commitDirectFlipTransitions(
  candidates: readonly HostNode[],
  trackedFlipNodes: Set<HostNode>,
  snapshots: Map<HostNode, DirectFlipSnapshot>,
  departedLayoutIds: Map<string, Bounds>,
  layoutRan: boolean,
  now: number,
  getScrollOffset: (handle: number) => readonly [number, number] | undefined,
  getParent: (node: HostNode) => HostNode | undefined,
  isReducedMotion?: (node: HostNode) => boolean,
  onFlipStateChange?: (node: HostNode, active: boolean) => void,
  overlayOrigin?: { readonly x: number; readonly y: number },
  clearDeparted = true,
): HostNode[] {
  const changed: HostNode[] = []
  if (candidates.length === 0 && trackedFlipNodes.size === 0 && departedLayoutIds.size === 0) {
    return changed
  }

  const ordered = candidates.length > 1
    ? [...candidates].sort((a, b) => nodeDepth(a, getParent) - nodeDepth(b, getParent))
    : candidates
  const nextTracked = new Set<HostNode>()

  for (let i = 0; i < ordered.length; i++) {
    const node = ordered[i]
    if (node.exiting || !node.transition) continue
    const config = resolveLayoutTransition(node.spec.props.layoutTransition, node.spec.props.layoutId)
    if (!config) continue
    const hasBounds = node.bounds.width > 0 && node.bounds.height > 0
    if (hasBounds) nextTracked.add(node)

    const wasTracked = trackedFlipNodes.has(node)
    let prevSnapshot: DirectFlipSnapshot | undefined
    let prevRect: Bounds | undefined
    if (wasTracked && layoutRan) {
      if (!config.handoffOnly) {
        prevSnapshot = snapshots.get(node)
        prevRect = prevSnapshot?.visual
      }
    } else if (!wasTracked && hasBounds) {
      const layoutId = node.spec.props.layoutId
      if (typeof layoutId === "string" && layoutId.length > 0) {
        prevRect = departedLayoutIds.get(layoutId)
      }
    }
    if (!prevRect || !hasBounds) continue
    if (prevRect.width <= 0 || prevRect.height <= 0) continue

    const nextInfo = computeDirectFlipBounds(node, false, getScrollOffset, getParent, overlayOrigin)
    if (!nextInfo) continue
    const nextRect = nextInfo.bounds
    if (prevSnapshot && !rectMoved(prevSnapshot.layout, nextRect, Boolean(config.size))) continue
    const dx = prevRect.x - nextRect.x, dy = prevRect.y - nextRect.y
    const transition = node.transition
    if (!rectMoved(prevRect, nextRect, Boolean(config.size)) || isReducedMotion?.(node)) {
      if (transition.clearFlip()) {
        if (transition.done) onFlipStateChange?.(node, false)
        changed.push(node)
      }
      continue
    }
    const m = nextInfo.parentMatrix, psx = Math.hypot(m[0], m[1]) || 1, psy = Math.hypot(m[2], m[3]) || 1
    const sx = config.size ? prevRect.width / nextRect.width : 1, sy = config.size ? prevRect.height / nextRect.height : 1
    const ox = transition.origin?.x ?? 0.5, oy = transition.origin?.y ?? 0.5
    transition.startFlip({ tx: (dx - ox * nextRect.width * (1 - sx)) / psx, ty: (dy - oy * nextRect.height * (1 - sy)) / psy, sx, sy }, config.animation, now)
    onFlipStateChange?.(node, !transition.done)
    changed.push(node)
  }

  trackedFlipNodes.clear()
  for (const node of nextTracked) trackedFlipNodes.add(node)
  snapshots.clear()
  if (clearDeparted) departedLayoutIds.clear()
  return changed
}
