/**
 * Phase S10-3 / R3: Unified DirectDraw Spatial Query, Geometry, Window Drag Region,
 * Accessibility, & Modal/Anchor Overlay Coordinator.
 *
 * Single spatial authority backed directly by Rust `sunglint-scene-core` (`SpatialHitIndex`
 * O(1) queries via `queryNodeSpatial` + pure-Rust SoA Frame-0 resolution via `computeNodeSpatial`).
 */
import type { KeyInputEvent } from "../input/events"
import { transformBounds } from "./affine"
import { contains, intersect, zero } from "./box"
import { resolveDirectPresentation } from "./direct-presentation"
import type { Affine } from "./vector/canvas"
import type { GeometryRequest, ReadGeometry, ResolvedGeometry, TrackGeometry } from "../runtime/geometry"
import {
  SPATIAL_FLAG_HAS_VISIBLE, SPATIAL_FLAG_HIDDEN, SPATIAL_FLAG_HIT_BLOCKED, SPATIAL_FLAG_INVERTIBLE,
  SPATIAL_FLAG_PURE_TRANSLATE, SPATIAL_FLAG_SELF_BOX_NONE, SPATIAL_OUT_WORDS, type SharedSceneBackend,
} from "../runtime/shared-scene-bridge"
import type { HostNode, OverlayNode } from "../runtime/tree-nodes"
import { CAP_GEOMETRY_OBS, widenHostCapability } from "../runtime/capability"
import { containerPaints, isContainer, type Bounds, type OverlayAnchor, type Point, type Size } from "../runtime/views"

/** Shared invalidation token tracked by DirectDraw `GeometryQueries` readers. */
export const DIRECT_GEOMETRY_EPOCH = Object.freeze({ kind: "direct-geometry-epoch" })

export interface DirectOverlayRuntimeEntry {
  readonly overlay: OverlayNode
  readonly panelBounds: Bounds
  readonly targetBounds: Bounds
  readonly anchorHit?: Bounds
  readonly interactive: boolean
  readonly modal: boolean
}

export interface DirectOverlayStackState {
  readonly ordered: readonly DirectOverlayRuntimeEntry[]
  readonly interactive: readonly DirectOverlayRuntimeEntry[]
  readonly modalOverlays: readonly OverlayNode[]
  readonly topModal?: OverlayNode
}

export function withinDirectOverlay(node: OverlayNode, parent: OverlayNode): boolean {
  for (let cur: OverlayNode | undefined = node; cur; cur = cur.parent) {
    if (cur === parent) return true
  }
  return false
}

/** Order active DirectDraw overlays identically to `OverlayManager.syncOverlays` (lifting top modal & its descendants). */
export function orderDirectOverlays(entries: readonly DirectOverlayRuntimeEntry[]): DirectOverlayStackState {
  if (entries.length === 0) return { ordered: [], interactive: [], modalOverlays: [], topModal: undefined }
  const interactiveAll: DirectOverlayRuntimeEntry[] = [], modalOverlays: OverlayNode[] = []
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]
    if (!e.overlay.exiting && e.interactive) {
      interactiveAll.push(e)
      if (e.modal) modalOverlays.push(e.overlay)
    }
  }
  const topModal = modalOverlays.at(-1)
  if (!topModal) return { ordered: entries, interactive: interactiveAll, modalOverlays, topModal: undefined }
  const background: DirectOverlayRuntimeEntry[] = [], foreground: DirectOverlayRuntimeEntry[] = []
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]
    ;(withinDirectOverlay(e.overlay, topModal) ? foreground : background).push(e)
  }
  return {
    ordered: [...background, ...foreground],
    interactive: interactiveAll.filter(e => withinDirectOverlay(e.overlay, topModal)),
    modalOverlays, topModal,
  }
}

export function overlayOfNode(node: HostNode): OverlayNode | undefined {
  if (node.overlay) return node.overlay
  for (let cur = node.layoutParent; cur; cur = cur.layoutParent) if (cur.overlay) return cur.overlay
  return undefined
}

function isOverlayInteractive(ov: OverlayNode | undefined, overlayStack: DirectOverlayStackState): boolean {
  if (!ov) return overlayStack.modalOverlays.length === 0
  for (let i = 0; i < overlayStack.interactive.length; i++) if (overlayStack.interactive[i].overlay === ov) return true
  return false
}

const scratchSpatial = new Float64Array(SPATIAL_OUT_WORDS)
const scratchRelMatrix = new Float64Array(6)

/** Query world-space f64 spatial transform, size, clipped visible AABB, and flags directly from Rust. */
export function queryDirectSpatial(
  node: HostNode,
  backend: SharedSceneBackend,
  out: Float64Array,
  forceLive = false,
  overlayOrigin?: Readonly<Point>,
): boolean {
  const h = node.sharedHandle
  if (!h || backend.disposed) return false
  if (forceLive) return backend.computeNodeSpatial(h, overlayOrigin ? overlayOrigin.x : 0, overlayOrigin ? overlayOrigin.y : 0, out)
  return backend.queryNodeSpatial(h, out)
}

/** Convert a Rust `SPATIAL_OUT_WORDS` record into world-space bounds (using the pure-translate fast path). */
export function directSpatialWorldBounds(node: HostNode, sp: Float64Array, local?: Readonly<Bounds>): Bounds {
  const f = sp[12] | 0
  const w = sp[6], h = node.transition?.resizes ? node.bounds.height : sp[7]
  if ((f & SPATIAL_FLAG_PURE_TRANSLATE) !== 0) {
    return local
      ? { x: local.x + sp[4], y: local.y + sp[5], width: local.width, height: local.height }
      : { x: sp[4], y: sp[5], width: w, height: h }
  }
  return transformBounds([sp[0], sp[1], sp[2], sp[3], sp[4], sp[5]], local ?? { x: 0, y: 0, width: w, height: h })
}

/** Single-authority Rust hit-block check with live inter-frame override guard (`pointerEvents: () => ...`, `presentationOverride.visibility`). */
export function isDirectNodeHitBlocked(
  node: HostNode,
  backend: SharedSceneBackend | undefined,
  selfCheck = true,
  getParent?: (n: HostNode) => HostNode | undefined,
): boolean {
  if (node.exiting || !backend || backend.disposed || !node.sharedHandle) return true
  let liveVis: "visible" | "hidden" | undefined
  let livePe: "auto" | "none" | "box-none" | undefined
  let sawStaticPeNone = false
  for (let cur: HostNode | undefined = node; cur; cur = getParent ? getParent(cur) : cur.layoutParent) {
    if (cur.exiting) return true
    if (liveVis === undefined) {
      const ov = cur.presentationOverride?.visibility
      if (ov === "hidden") return true
      if (ov === "visible") liveVis = "visible"
    }
    if (livePe === undefined) {
      const peRaw = (cur.spec.props as Record<string, unknown>).pointerEvents
      if (typeof peRaw === "function") {
        const pe = peRaw() as "auto" | "none" | "box-none" | undefined
        if (pe === "none") return true
        if (pe === "box-none" && cur === node && selfCheck) return true
        if (pe === "auto") livePe = "auto"
      } else if (peRaw === "none") {
        sawStaticPeNone = true
      } else if (peRaw === "auto") {
        livePe = "auto"
      }
    }
  }
  if (!backend.queryNodeSpatial(node.sharedHandle, scratchSpatial)) return true
  const f = scratchSpatial[12] | 0
  if (liveVis === "visible") {
    if (sawStaticPeNone) return true
    return selfCheck && (f & SPATIAL_FLAG_SELF_BOX_NONE) !== 0
  }
  if (livePe === "auto") {
    return (f & SPATIAL_FLAG_HIDDEN) !== 0
  }
  if ((f & SPATIAL_FLAG_HIT_BLOCKED) !== 0) return true
  return selfCheck && (f & SPATIAL_FLAG_SELF_BOX_NONE) !== 0
}

/** Resolve an anchored `<Overlay>`'s world-space anchor bounds & hit bounds via Rust live SoA projection. */
export function resolveDirectAnchorForOverlay(
  anchor: OverlayAnchor,
  backend: SharedSceneBackend,
  findAnchorNode: (anchor: OverlayAnchor) => HostNode | undefined,
  placedOverlays: ReadonlySet<OverlayNode>,
  viewportFor: (overlay: OverlayNode | undefined) => Readonly<Bounds>,
  getOverlayOrigin?: (overlay: OverlayNode) => Readonly<Point> | undefined,
): { readonly anchorBounds: Bounds; readonly anchorHit: Bounds } | undefined {
  const node = findAnchorNode(anchor)
  if (!node || node.exiting) return undefined
  const nodeOv = overlayOfNode(node)
  if (nodeOv && !placedOverlays.has(nodeOv)) return undefined
  if (!queryDirectSpatial(node, backend, scratchSpatial, true, nodeOv ? getOverlayOrigin?.(nodeOv) : undefined)) return undefined
  const f = scratchSpatial[12] | 0
  if ((f & SPATIAL_FLAG_HAS_VISIBLE) === 0) return undefined
  const vis = intersect({ x: scratchSpatial[8], y: scratchSpatial[9], width: scratchSpatial[10], height: scratchSpatial[11] }, viewportFor(nodeOv))
  if (vis.width <= 0 || vis.height <= 0) return undefined
  const full = directSpatialWorldBounds(node, scratchSpatial)
  return { anchorBounds: full, anchorHit: vis }
}

export function computeDirectRelativeMatrix(
  node: HostNode, refNode: HostNode, backend: SharedSceneBackend,
): Affine | undefined {
  if (node === refNode) return [1, 0, 0, 1, 0, 0]
  if (!node.sharedHandle || !refNode.sharedHandle || backend.disposed) return undefined
  if (!backend.queryRelativeMatrix(node.sharedHandle, refNode.sharedHandle, scratchRelMatrix)) return undefined
  return [
    scratchRelMatrix[0], scratchRelMatrix[1], scratchRelMatrix[2],
    scratchRelMatrix[3], scratchRelMatrix[4], scratchRelMatrix[5],
  ]
}

/**
 * DirectDraw implementation of `GeometryQueries`'s `PrepareGeometry` hook.
 * Reads exact forward affine matrices directly from Rust `sunglint-scene-core`.
 */
export function prepareDirectGeometry(
  request: GeometryRequest, track: TrackGeometry, backend: SharedSceneBackend,
  findAnchorNode: (anchor: OverlayAnchor) => HostNode | undefined, placedOverlays: ReadonlySet<OverlayNode>,
  getParent: (node: HostNode) => HostNode | undefined,
): ReadGeometry | undefined {
  if (request.anchor === undefined) return undefined
  track(request.anchor)
  if (request.relativeTo !== undefined) track(request.relativeTo)
  track(DIRECT_GEOMETRY_EPOCH)

  const node = findAnchorNode(request.anchor)
  if (!node || node.exiting) return undefined
  const nodeOv = overlayOfNode(node)
  if (nodeOv && !placedOverlays.has(nodeOv)) return undefined
  for (let cur: HostNode | undefined = node; cur; cur = getParent(cur)) {
    widenHostCapability(cur, CAP_GEOMETRY_OBS); track(cur)
  }
  if (nodeOv) track(nodeOv)

  if (request.mode === "layout") {
    return (): ResolvedGeometry => {
      const parent = node.layoutParent?.bounds ?? zero
      return { width: node.bounds.width, height: node.bounds.height, matrix: [1, 0, 0, 1, node.bounds.x - parent.x, node.bounds.y - parent.y] }
    }
  }

  if (request.relativeTo === undefined) {
    return (): ResolvedGeometry | undefined => {
      if (node.exiting || !queryDirectSpatial(node, backend, scratchSpatial)) return undefined
      return {
        width: scratchSpatial[6],
        height: node.naturalHeight ?? scratchSpatial[7],
        matrix: [scratchSpatial[0], scratchSpatial[1], scratchSpatial[2], scratchSpatial[3], scratchSpatial[4], scratchSpatial[5]],
      }
    }
  }

  const refNode = findAnchorNode(request.relativeTo)
  if (!refNode || refNode.exiting) return undefined
  const refOv = overlayOfNode(refNode)
  if (refOv && !placedOverlays.has(refOv)) return undefined
  for (let cur: HostNode | undefined = refNode; cur; cur = getParent(cur)) { widenHostCapability(cur, CAP_GEOMETRY_OBS); track(cur) }
  if (refOv) track(refOv)

  return (): ResolvedGeometry | undefined => {
    if (node.exiting || refNode.exiting) return undefined
    const matrix = computeDirectRelativeMatrix(node, refNode, backend)
    return matrix ? { width: node.bounds.width, height: node.naturalHeight ?? node.bounds.height, matrix } : undefined
  }
}

let dragScratch = new Float32Array(64)

/** Query visible, unoccluded `windowDragRegion`s directly from Rust `SpatialHitIndex::query_drag_regions`. */
export function computeDirectWindowDragRegions(
  backend: SharedSceneBackend, viewport: Readonly<Size>, overlayStack: DirectOverlayStackState,
): readonly Bounds[] {
  if (backend.disposed || overlayStack.modalOverlays.length > 0 || overlayStack.interactive.at(-1)?.overlay.spec.props.onDismiss !== undefined) return []
  let count = backend.queryDragRegions(dragScratch)
  while (count * 4 >= dragScratch.length && dragScratch.length < 4096) {
    dragScratch = new Float32Array(dragScratch.length * 2)
    count = backend.queryDragRegions(dragScratch)
  }
  if (count === 0) return []
  const vpBox: Bounds = { x: 0, y: 0, width: viewport.width, height: viewport.height }, regions: Bounds[] = []
  for (let i = 0; i < count; i++) {
    const off = i * 4
    const vis = intersect({ x: dragScratch[off], y: dragScratch[off + 1], width: dragScratch[off + 2], height: dragScratch[off + 3] }, vpBox)
    if (vis.width <= 0 || vis.height <= 0) continue
    let covered = false
    for (let j = 0; j < overlayStack.interactive.length; j++) {
      const ov = intersect(vis, overlayStack.interactive[j].panelBounds)
      if (ov.width > 0 && ov.height > 0) { covered = true; break }
    }
    if (!covered) regions.push(vis)
  }
  return regions
}

/** Collect logical focus & accessibility sequence directly from `HostNode` tree & active overlay stack. */
export function directFocusSequence(root: HostNode, overlayStack: DirectOverlayStackState): readonly HostNode[] {
  const nodes: HostNode[] = []
  const visit = (node: HostNode, parentHidden: boolean): void => {
    if (node.exiting) return
    const visProp = node.presentationOverride?.visibility ?? (node.spec.props as Record<string, unknown>).visibility
    const hidden = visProp === undefined ? parentHidden : visProp === "hidden"
    if (resolveDirectPresentation(node).backfaceCulled || node.spec.kind === "spacer") return
    if (isContainer(node.spec)) {
      if (!hidden && containerPaints(node.spec)) nodes.push(node)
      for (let i = 0; i < node.layoutChildren.length; i++) visit(node.layoutChildren[i], hidden)
    } else if (!hidden) nodes.push(node)
  }
  if (overlayStack.modalOverlays.length === 0) for (let i = 0; i < root.layoutChildren.length; i++) visit(root.layoutChildren[i], false)
  for (let i = 0; i < overlayStack.interactive.length; i++) {
    const ov = overlayStack.interactive[i].overlay
    if (!isContainer(ov.panel.spec) || containerPaints(ov.panel.spec)) nodes.push(ov.panel)
    for (let j = 0; j < ov.root.layoutChildren.length; j++) visit(ov.root.layoutChildren[j], false)
  }
  return nodes
}

export function directFocusAllowed(
  node: HostNode,
  backend: SharedSceneBackend,
  overlayStack: DirectOverlayStackState,
  getParent?: (n: HostNode) => HostNode | undefined,
): boolean {
  if (node.exiting || node.bounds.width <= 0 || node.bounds.height <= 0) return false
  const ov = node.overlay ?? (overlayStack.interactive.length > 0 ? overlayOfNode(node) : undefined)
  if (!isOverlayInteractive(ov, overlayStack)) return false
  let liveVis: "visible" | "hidden" | undefined
  for (let cur: HostNode | undefined = node; cur; cur = getParent ? getParent(cur) : cur.layoutParent) {
    if (cur.exiting) return false
    const v = cur.presentationOverride?.visibility
    if (v === "hidden") return false
    if (v === "visible") { liveVis = "visible"; break }
  }
  if (!queryDirectSpatial(node, backend, scratchSpatial) && !(ov !== undefined && queryDirectSpatial(node, backend, scratchSpatial, true))) return false
  const f = scratchSpatial[12] | 0
  if ((f & SPATIAL_FLAG_INVERTIBLE) === 0) return false
  return liveVis === "visible" || (f & SPATIAL_FLAG_HIDDEN) === 0
}

export function directAccessibilityBounds(
  node: HostNode,
  backend: SharedSceneBackend,
  overlayStack: DirectOverlayStackState,
  viewportFor: (overlay: OverlayNode | undefined) => Readonly<Bounds>,
  local?: Readonly<Bounds>,
): Bounds | undefined {
  if (node.exiting) return undefined
  const ov = node.overlay ?? (overlayStack.interactive.length > 0 ? overlayOfNode(node) : undefined)
  if (!isOverlayInteractive(ov, overlayStack)) return undefined
  if (!queryDirectSpatial(node, backend, scratchSpatial)) return undefined
  const f = scratchSpatial[12] | 0
  if ((f & (SPATIAL_FLAG_INVERTIBLE | SPATIAL_FLAG_HAS_VISIBLE)) !== (SPATIAL_FLAG_INVERTIBLE | SPATIAL_FLAG_HAS_VISIBLE)) return undefined
  const vp = viewportFor(ov)
  const rawX = scratchSpatial[8], rawY = scratchSpatial[9], rawR = rawX + scratchSpatial[10], rawB = rawY + scratchSpatial[11]
  const vx = rawX > vp.x ? rawX : vp.x
  const vy = rawY > vp.y ? rawY : vp.y
  const vr = rawR < vp.x + vp.width ? rawR : vp.x + vp.width
  const vb = rawB < vp.y + vp.height ? rawB : vp.y + vp.height
  const vw = vr - vx, vh = vb - vy
  if (vw <= 0 || vh <= 0) return undefined
  if (!local) return { x: vx, y: vy, width: vw, height: vh }
  let wx: number, wy: number, ww: number, wh: number
  if ((f & SPATIAL_FLAG_PURE_TRANSLATE) !== 0) {
    wx = local.x + scratchSpatial[4]; wy = local.y + scratchSpatial[5]; ww = local.width; wh = local.height
  } else {
    const wb = transformBounds(
      [scratchSpatial[0], scratchSpatial[1], scratchSpatial[2], scratchSpatial[3], scratchSpatial[4], scratchSpatial[5]],
      local,
    )
    wx = wb.x; wy = wb.y; ww = wb.width; wh = wb.height
  }
  const ix = wx > vx ? wx : vx, iy = wy > vy ? wy : vy
  const iw = (wx + ww < vr ? wx + ww : vr) - ix
  const ih = (wy + wh < vb ? wy + wh : vb) - iy
  return iw > 0 && ih > 0 ? { x: ix, y: iy, width: iw, height: ih } : undefined
}

export function directOverlayLayerAt(
  overlayStack: DirectOverlayStackState,
  point: Readonly<Point>,
): DirectOverlayRuntimeEntry | undefined {
  const layers = overlayStack.interactive
  for (let i = layers.length - 1; i >= 0; i--) {
    const layer = layers[i]
    if (contains(layer.panelBounds, point) || layer.modal) return layer
  }
  return undefined
}

export function directOutsidePointerDown(
  overlayStack: DirectOverlayStackState,
  point: Readonly<Point>,
): boolean {
  const top = overlayStack.interactive.at(-1)
  if (!top || contains(top.panelBounds, point)) return false
  const { modal, dismissOnBackdrop, onDismiss } = top.overlay.spec.props
  if (!modal && top.anchorHit && contains(top.anchorHit, point)) return false
  if (onDismiss && (!modal || dismissOnBackdrop !== false)) {
    onDismiss("outside")
    return true
  }
  return Boolean(modal)
}

export function directOverlayHasInteractiveContent(
  overlay: OverlayNode,
  hasPointerTarget: (node: HostNode) => boolean,
  hasFocusTarget: (node: HostNode) => boolean,
): boolean {
  const visit = (node: HostNode, parentHidden: boolean): boolean => {
    if (node.exiting) return false
    const visProp = node.presentationOverride?.visibility ?? (node.spec.props as Record<string, unknown>).visibility
    const hidden = visProp === undefined ? parentHidden : visProp === "hidden"
    const pres = resolveDirectPresentation(node)
    if (pres.backfaceCulled) return false
    if (!hidden && (hasPointerTarget(node) || hasFocusTarget(node))) return true
    const kids = node.layoutChildren
    for (let i = 0; i < kids.length; i++) {
      if (visit(kids[i], hidden)) return true
    }
    return false
  }
  const kids = overlay.root.layoutChildren
  for (let i = 0; i < kids.length; i++) {
    if (visit(kids[i], false)) return true
  }
  return false
}

export function directOverlayKeyDown(
  overlayStack: DirectOverlayStackState,
  event: KeyInputEvent,
  hasInteractiveInOverlay: (overlay: OverlayNode) => boolean,
): void {
  const top = overlayStack.interactive.at(-1)
  if (!top) return
  const props = top.overlay.spec.props
  props.onKeyDown?.(event, top.panelBounds)
  if (event.defaultPrevented) return
  if (event.key !== "Escape" || !props.onDismiss) return
  if (props.dismissOnEscape === false) {
    // Empty-modal Escape valve prevents keyboard traps (mirrors OverlayManager.hasInteractiveContent).
    if (!props.modal || props.dismissOnBackdrop !== false || hasInteractiveInOverlay(top.overlay)) return
  }
  event.preventDefault()
  props.onDismiss("escape")
}

export function directOverlayBlur(overlayStack: DirectOverlayStackState): void {
  const top = overlayStack.interactive.at(-1)
  if (!top) return
  const { dismissOnBlur, onDismiss } = top.overlay.spec.props
  if (dismissOnBlur && onDismiss) onDismiss("outside")
}
