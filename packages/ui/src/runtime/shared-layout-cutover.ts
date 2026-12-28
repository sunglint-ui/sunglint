import type { createLayout } from "../layout/engine"
import type { LayoutValues } from "../layout/values"
import { viewportLayoutOf } from "../layout/protocol"
import { envelopeBox, sameBox } from "../render/box"
import { buildDirectCustomPass } from "../render/direct-canvas"
import {
  commitDirectFlipTransitions, computeDirectFlipBounds, invalidateDirectCompositionAncestors,
} from "../render/direct-presentation"
import {
  orderDirectOverlays, resolveDirectAnchorForOverlay,
  type DirectOverlayRuntimeEntry, type DirectOverlayStackState,
} from "../render/direct-spatial"
import type { DirectScrollCoordinator } from "../render/direct-scroll"
import type { DirectParagraphSelectionCoordinator } from "../render/direct-selection"
import type { PaintUniforms } from "../render/paint-uniforms"
import type { TextLayoutEngine } from "../text/layout"
import type { ImageTextures, LineTextures } from "../render/resources"
import {
  boxShadows, boxStyleOf, type Bounds, type OverlayPlacement, type Size,
} from "./views"
import type { DirectInteractionController } from "./direct-interaction"
import { Observation, type ReadonlySignal } from "./reactive"
import type { Theme } from "../render/theme"
import type { HostNode, OverlayNode } from "./tree-nodes"
import {
  HG_BOUNDS_H, HG_BOUNDS_W, HG_CONTENT_H, HG_CONTENT_W, HG_MEASURED_H, HG_MEASURED_W, NULL_HANDLE,
  SOA_DIRTY_LAYOUT, SOA_GEO_STRIDE, soaHandleChunk, soaHandleSlot,
} from "./soa-store"
import {
  CommandRingWriter, f32Bits, OVERLAY_LAYER_CLIP_TO_CONTENT, OVERLAY_LAYER_UNCLIPPED_SHADOW,
  OVERLAY_LAYER_WORDS, type SceneDirectDrawResult, type SharedSceneBackend,
} from "./shared-scene-bridge"
import {
  HandleSlotMap, isBuiltInRustContainer, isOpaqueIslandNode, OverlaySyncScope, PaintWork,
  PRES_CH_PAINT, PRES_CH_TRANSITION, releaseSharedHandles, SharedCutoverState, TreeSyncScope,
  type DirectBackdropState, type DirectShaderFillState, type DirectTextGlyphState,
} from "./shared-cutover-state"
import {
  effectiveChildHandles, mirrorSharedGeometryToTree, prebakeStaticBlockB, runSharedBackendLayout,
  runSharedOverlayLayout, runSharedSubtreeIdealWidth, runSharedSubtreeMeasure, runSharedSubtreePlace,
  syncNodeProps, tryDirectWriteSharedLayoutProp, type SharedLayoutRunResult, type SharedOverlayLayoutResult,
} from "./shared-layout-sync"
import {
  ensureDirectExitingSubtree, ensureOverlayAuxHandle, findEnclosingDirectComposition, flushDirectCompositionLinks,
  flushPendingDirectOpacities, queueDirectWriteOpacity, resolveControlledScrollFallback, reconcileDirectTopoHandles,
  scratchUniformWorldBounds, syncDirectExternalDrawNode, syncDirectGlyphHost, syncDirectParagraphExternal,
  syncDirectViewportChildren, syncNodePaint, syncScrollSubtreeGlyphs, tryDirectWriteHotFill,
  tryDirectWriteOpacity,
} from "./direct-paint-sync"

export {
  HandleSlotMap, isBuiltInRustContainer, isOpaqueIslandNode, mirrorSharedGeometryToTree, OverlaySyncScope,
  prebakeStaticBlockB, PRES_CH_PAINT, PRES_CH_TRANSITION, queueDirectWriteOpacity,
  releaseSharedHandles, runSharedBackendLayout, runSharedOverlayLayout, runSharedSubtreeIdealWidth,
  runSharedSubtreeMeasure, runSharedSubtreePlace, SharedCutoverState, TreeSyncScope,
  tryDirectWriteHotFill, tryDirectWriteOpacity, tryDirectWriteSharedLayoutProp,
  type DirectBackdropState, type DirectShaderFillState, type DirectTextGlyphState,
  type SharedLayoutRunResult, type SharedOverlayLayoutResult,
}

const EMPTY_OVERLAY_HIT_REGIONS: Bounds[] = []
const EMPTY_HIDDEN_OVERLAYS: OverlayNode[] = []
const EMPTY_OVERLAY_STACK: DirectOverlayStackState = Object.freeze({
  ordered: Object.freeze([]),
  interactive: Object.freeze([]),
  modalOverlays: Object.freeze([]),
  topModal: undefined,
})

export interface DirectOverlayOptions {
  readonly overlays: ReadonlySet<OverlayNode>
  readonly overlayBounds?: Readonly<Bounds>
  readonly overlayBoundsChanged?: boolean
  readonly dirtyOverlayLayouts?: ReadonlySet<OverlayNode>
  readonly overlaysDirty?: boolean
  readonly uniforms?: PaintUniforms
  readonly imageTextures?: ImageTextures
  readonly now?: number
  readonly wake?: () => void
  readonly isDisposed?: () => boolean
  readonly isReducedMotion?: (node: HostNode) => boolean
  readonly onFlipStateChange?: (node: HostNode, active: boolean) => void
  readonly directScroll?: DirectScrollCoordinator
  readonly directSelection?: DirectParagraphSelectionCoordinator
  readonly directInteraction?: DirectInteractionController
  readonly getFocusedNode?: () => HostNode | undefined
  readonly allowDirectText?: boolean
  readonly allowDirectParagraph?: boolean
}

export interface SharedDirectDrawFrameResult {
  readonly measured: Size
  readonly draw: SceneDirectDrawResult
  readonly textLayouts: number
  readonly drawCallbacks: number
  readonly externalActiveAnimations: number
  readonly colorActiveAnimations: number
  readonly passes: number
  readonly viewportLayoutPasses: number
  readonly overlayLayoutPasses: number
  readonly overlayActive: boolean
  readonly overlayPaintedBounds?: Bounds
  readonly overlayHitRegions: Bounds[]
  readonly overlayStack: DirectOverlayStackState
  readonly hiddenOverlays: readonly OverlayNode[]
  readonly uniformValuesChanged: boolean
  readonly uniformDamage?: Bounds
  readonly uniformOverlayDamage?: Bounds
  readonly uniformOverlayDirty: boolean
  readonly compositionVisualChanged: boolean
  readonly compositionFullDamage: boolean
  readonly compositionDamage?: Bounds
  readonly compositionOverlayDamage?: Bounds
  readonly compositionOverlayDirty: boolean
  readonly spatialChanged: boolean
  readonly scrollChanged: boolean
  readonly overlayScrollChanged: boolean
  readonly globalLayoutChanged: boolean
  readonly anyBoundsChanged?: boolean
  readonly changedBoundsNodes?: readonly HostNode[]
  readonly movedOverlays?: readonly OverlayNode[]
  readonly changedSpatialNodes?: readonly HostNode[]
}

function latchPendingDirectState(state: SharedCutoverState): void {
  flushPendingDirectOpacities(state)
  state.latchPendingDirectState()
}

function intersectBounds(a: Readonly<Bounds>, b: Readonly<Bounds>): Bounds | undefined {
  const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y)
  const r = Math.min(a.x + a.width, b.x + b.width), bt = Math.min(a.y + a.height, b.y + b.height)
  return r > x && bt > y ? { x, y, width: r - x, height: bt - y } : undefined
}

function emptyFrameResult(
  measured: Size, draw: SceneDirectDrawResult,
  extra?: Partial<SharedDirectDrawFrameResult>,
): SharedDirectDrawFrameResult {
  return {
    measured, draw, textLayouts: 0, drawCallbacks: 0, externalActiveAnimations: 0, colorActiveAnimations: 0,
    passes: 0, viewportLayoutPasses: 0, overlayLayoutPasses: 0, overlayActive: false,
    overlayHitRegions: EMPTY_OVERLAY_HIT_REGIONS, overlayStack: EMPTY_OVERLAY_STACK, hiddenOverlays: EMPTY_HIDDEN_OVERLAYS,
    uniformValuesChanged: false, uniformOverlayDirty: false,
    compositionVisualChanged: false, compositionFullDamage: false, compositionOverlayDirty: false,
    spatialChanged: false, scrollChanged: false, overlayScrollChanged: false, globalLayoutChanged: false,
    ...extra,
  }
}

function clearDirectOverlayRoots(state: SharedCutoverState, cmd: CommandRingWriter): void {
  cmd.clearOverlayRoots()
  state.hadDirectOverlays = false
  state.lastOverlayOrderedIds = undefined
}

/** Execute one complete zero-bounce SoA direct-draw frame (`O(dirty)` layout + paint + glyph + overlay -> `emitDrawTables`). */
export function runSharedDirectDrawFrame(
  root: HostNode, viewportWidth: number, viewportHeight: number, runLayout: boolean,
  backend: SharedSceneBackend, rootTheme: ReadonlySignal<Theme>, state: SharedCutoverState,
  values?: LayoutValues, text?: TextLayoutEngine, textRevision = 0, rasterizer?: LineTextures,
  scale = 1, jsLayout?: ReturnType<typeof createLayout>, dirtyPaint?: Set<HostNode>,
  degraded = false, overlayOpts?: DirectOverlayOptions,
): SharedDirectDrawFrameResult {
  const { cmd, main } = state
  state.deviceScale = scale
  const uniforms = overlayOpts?.uniforms, imageTextures = overlayOpts?.imageTextures
  const now = overlayOpts?.now ?? 0, isDisposed = overlayOpts?.isDisposed
  if (overlayOpts?.wake) state.directWake = overlayOpts.wake
  if (overlayOpts?.directInteraction) state.directInteraction = overlayOpts.directInteraction
  const viewportChanged = viewportWidth !== main.lastViewportWidth || viewportHeight !== main.lastViewportHeight
  // A theme change is not a reason to repaint everything: each colour read subscribes its own node.
  const needFullPaint = !main.paintSynced || main.lastDirectScale !== scale ||
    main.lastDirectTextRevision !== textRevision || main.lastDirectDegraded !== degraded

  let textLayouts = 0, drawCallbacks = 0, passes = 0, viewportLayoutPasses = 0, overlayLayoutPasses = 0
  latchPendingDirectState(state)
  // Stage S4 zero-FFI fast return when pure JS presentation writes touched no Rust state.
  if (
    !runLayout && !viewportChanged && !needFullPaint && !main.fullSyncNeeded && !state.hadDirectOverlays &&
    (!overlayOpts || overlayOpts.overlays.size === 0) && state.lastCleanDraw !== undefined &&
    root.sharedHandle !== undefined && root.sharedHandle === state.lastCleanDrawRoot &&
    state.lastCleanDrawTickRev === (backend.tickRevision ?? 0) && state.directCompBoundsSynced &&
    !state.directCompositionsNeedRelink && cmd.length === 0 && main.dirtyTopologyParents.size === 0 &&
    main.dirtyNodes.size === 0 && main.directDirtyNodes.size === 0 && main.dirtyPaintNodes.size === 0 &&
    (state.dirtyMainPresMask & (PRES_CH_PAINT | PRES_CH_TRANSITION)) === 0 &&
    state.directAnimatingColorHandles.size === 0 && state.directAnimatedExternalHandles.size === 0 &&
    (!dirtyPaint || dirtyPaint.size === 0) && main.dirtyIslands.size === 0 && main.paintChildrenParents.size === 0 &&
    main.scrollNodes.size === 0 && main.directFlipNodes.size === 0 && !(uniforms && uniforms.hasWork)
  ) {
    return emptyFrameResult(
      state.lastCleanMeasured ?? { width: root.measuredWidth, height: root.measuredHeight },
      state.lastCleanDraw,
      {
        compositionVisualChanged: state.mainComp.visual,
        compositionFullDamage: state.mainComp.full,
        compositionDamage: state.mainComp.damage,
        spatialChanged: state.directSpatialChanged,
      },
    )
  }
  state.paintPass.begin()
  state.scratchScrollGlyphRoots.length = 0

  const isReducedMotion = overlayOpts?.isReducedMotion, onFlipStateChange = overlayOpts?.onFlipStateChange
  const directScroll = overlayOpts?.directScroll, directSelection = overlayOpts?.directSelection
  const getFocusedNode = overlayOpts?.getFocusedNode

  const paintNode = (node: HostNode, request: number): void => {
    const h = node.sharedHandle
    if (!h || isDisposed?.()) return
    const work = state.paintPass.claim(h, request)
    if (!work) return
    if (work & PaintWork.Box) syncNodePaint(node, backend, rootTheme, cmd, state, degraded, uniforms, now)
    if (!(work & PaintWork.Content)) return
    const kind = node.spec.kind
    if (kind === "text" || kind === "paragraph") {
      if ((work & PaintWork.Glyphs) && rasterizer) {
        syncDirectGlyphHost(node, backend, rootTheme, rasterizer, scale, textRevision, state, cmd, directSelection)
      }
      if (kind === "paragraph" && (work & PaintWork.External)) {
        const pp = node.spec.props
        let hasRunOverlay = false
        if (pp.runs) for (let i = 0; i < pp.runs.length; i++) if (pp.runs[i].href || pp.runs[i].box) { hasRunOverlay = true; break }
        if (pp.selectable !== false || pp.drawBackground !== undefined || hasRunOverlay ||
            state.directExternalDraws.has(h) || directSelection?.getEntry(node)) {
          drawCallbacks += syncDirectParagraphExternal(
            node, backend, rootTheme, text, rasterizer, imageTextures, scale, now, textRevision, state, cmd, uniforms,
            directSelection, state.directAnimatedExternalHandles.has(h), isDisposed,
          )
        }
      }
    } else if (kind === "rect" && (work & PaintWork.External) && (node.spec.props.draw !== undefined || state.directExternalDraws.has(h))) {
      drawCallbacks += syncDirectExternalDrawNode(
        node, backend, rootTheme, text, rasterizer, imageTextures, scale, now, textRevision, state, cmd, uniforms,
        state.directAnimatedExternalHandles.has(h) || Boolean(dirtyPaint?.has(node)), isDisposed,
      )
    }
  }

  const paintSubtree = (node: HostNode): void => {
    paintNode(node, PaintWork.All)
    const kids = node.paintChildren ?? node.layoutChildren
    for (let i = 0; i < kids.length && !isDisposed?.(); i++) paintSubtree(kids[i])
  }

  const paintChanges = (scope: TreeSyncScope, layoutRan: boolean, ov?: OverlayNode): void => {
    if (layoutRan) for (const node of state.scratchNewlySynced) paintNode(node, PaintWork.All)
    for (const node of scope.dirtyPaintNodes) paintNode(node, dirtyPaint?.has(node) ? PaintWork.Box : PaintWork.All)
    scope.dirtyPaintNodes.clear()
    const presMask = ov ? state.dirtyOverlayPresMask : state.dirtyMainPresMask
    if ((presMask & (PRES_CH_PAINT | PRES_CH_TRANSITION)) !== 0) {
      for (const [n, mask] of state.dirtyPresChannels) {
        if (n.overlay === ov && (mask & (PRES_CH_PAINT | PRES_CH_TRANSITION)) !== 0) paintNode(n, PaintWork.Box)
      }
    }
    if (state.directAnimatingColorHandles.size) {
      for (const h of Array.from(state.directAnimatingColorHandles)) {
        const n = state.handleToNode.get(h)
        if (n && n.overlay === ov) paintNode(n, PaintWork.Box)
      }
    }
    if (dirtyPaint) {
      for (const n of dirtyPaint) if (n.overlay === ov) paintNode(n, ov ? PaintWork.All : PaintWork.Content)
    }
    if (layoutRan) {
      for (const n of state.scratchRebuiltIslands) paintNode(n, PaintWork.Content)
      for (const h of state.scratchChangedHandles) {
        const moved = state.handleToNode.get(h)
        if (!moved) continue
        if (moved.spec.kind === "rect" && moved.spec.props.draw !== undefined) paintNode(moved, PaintWork.External)
        else if ((moved.spec.kind === "text" || moved.spec.kind === "paragraph") && (scope.scrollNodes.size || state.directExternalDraws.has(h))) {
          paintNode(moved, PaintWork.Content)
        }
      }
    } else {
      for (const n of scope.dirtyIslands) if (!dirtyPaint?.has(n)) paintNode(n, PaintWork.Content)
    }
    if (state.directAnimatedExternalHandles.size) {
      for (const h of Array.from(state.directAnimatedExternalHandles)) {
        const n = state.handleToNode.get(h)
        if (n && n.overlay === ov) paintNode(n, PaintWork.External)
      }
    }
    flushDirectCompositionLinks(state)
  }

  const paintAll = (node: HostNode, scope: TreeSyncScope): void => {
    paintSubtree(node)
    state.directCompositionsNeedRelink = false
    scope.paintSynced = true
    scope.lastDirectScale = scale
    scope.lastDirectTextRevision = textRevision
    scope.lastDirectDegraded = degraded
    scope.dirtyPaintNodes.clear()
  }

  const syncContainerIslandsInScope = (scope: TreeSyncScope, paintKids: boolean): void => {
    if (scope.containerIslands.size === 0) return
    for (const island of scope.containerIslands) {
      if (island.spec.kind !== "layout" && !(island.spec.kind === "scroll" && island.customLayout && viewportLayoutOf(island) === undefined)) continue
      if (!island.sharedHandle || state.handleToNode.get(island.sharedHandle) !== island) continue
      syncDirectViewportChildren(island, backend, state, cmd, values)
      if (paintKids) {
        paintNode(island, PaintWork.Box)
        for (let i = 0; i < island.layoutChildren.length && !isDisposed?.(); i++) paintSubtree(island.layoutChildren[i])
      }
    }
  }

  const flushScrollGlyphRoots = (): void => {
    if (!rasterizer || state.scratchScrollGlyphRoots.length === 0) return
    for (let i = 0; i < state.scratchScrollGlyphRoots.length; i++) {
      syncScrollSubtreeGlyphs(state.scratchScrollGlyphRoots[i], backend, rootTheme, rasterizer, scale, textRevision, state, cmd, directSelection)
    }
    state.scratchScrollGlyphRoots.length = 0
  }

  const captureForceScrolls = (scope: TreeSyncScope, forceAll: boolean): boolean | Set<HostNode> => {
    if (forceAll || scope.scrollNodes.size === 0) return forceAll
    let dirty: Set<HostNode> | undefined
    for (const sc of scope.scrollNodes) {
      if (scope.dirtyIslands.has(sc) || scope.dirtyNodes.has(sc) || scope.directDirtyNodes.has(sc) || scope.dirtyTopologyParents.has(sc)) {
        ;(dirty ??= new Set()).add(sc)
      }
    }
    return dirty ?? false
  }

  const syncDirectScrollsInScope = (scope: TreeSyncScope, forceViewportLayout: boolean | ReadonlySet<HostNode>, paintRefilledRows: boolean): void => {
    if (scope.scrollNodes.size === 0) return
    const focused = getFocusedNode?.()
    for (const sc of Array.from(scope.scrollNodes)) {
      const sh = sc.sharedHandle
      if (!sh || state.handleToNode.get(sh) !== sc) continue
      const g = backend.chunkViews(soaHandleChunk(sh)).geoF32, sb = soaHandleSlot(sh) * SOA_GEO_STRIDE
      const gw = g[sb + HG_BOUNDS_W], gh = g[sb + HG_BOUNDS_H], cw = g[sb + HG_CONTENT_W], ch = g[sb + HG_CONTENT_H]
      const isViewport = viewportLayoutOf(sc) !== undefined
      const forceForSc = typeof forceViewportLayout === "boolean" ? forceViewportLayout : forceViewportLayout.has(sc)
      if (directScroll && jsLayout) {
        const prevJsTextLayouts = jsLayout.textLayouts
        const res = directScroll.syncScrollNode(sc, jsLayout, gw, gh, cw, ch, forceForSc, focused, isViewport ? directSelection?.getRetainedNodes(sc) : undefined)
        textLayouts += jsLayout.textLayouts - prevJsTextLayouts
        state.setDirectScrollResolved(sh, res.scrollX, res.scrollY)
        const refill = isViewport && (res.viewportRefilled || !state.syncedViewportHandles.has(sh))
        let changedViewportRows: readonly HostNode[] | undefined
        if (isViewport) {
          g[sb + HG_CONTENT_W] = res.contentWidth; g[sb + HG_CONTENT_H] = res.contentHeight
          if (res.viewportRefilled) viewportLayoutPasses++
          if (refill) {
            changedViewportRows = syncDirectViewportChildren(sc, backend, state, cmd, values)
            scope.dirtyTopologyParents.delete(sc)
            state.syncedViewportHandles.add(sh)
            state.directSpatialChanged = true
          }
        }
        if (paintRefilledRows) {
          const origin = sc.customLayout?.committedOrigin
          const sx = state.paintedScroll(res.scrollX) - (origin?.x ?? 0), sy = state.paintedScroll(res.scrollY) - (origin?.y ?? 0)
          if (refill || state.needsDirectScrollBoxPaint(sh, sx, sy, gw, gh)) {
            paintNode(sc, PaintWork.Box)
          }
          if (changedViewportRows && changedViewportRows.length > 0) {
            for (let i = 0; i < changedViewportRows.length && !isDisposed?.(); i++) paintSubtree(changedViewportRows[i])
          }
        }
      } else if (paintRefilledRows) {
        const [sx, sy] = resolveControlledScrollFallback(sc.spec.props as Record<string, unknown>, cw, ch, gw, gh)
        if (state.needsDirectScrollBoxPaint(sh, state.paintedScroll(sx), state.paintedScroll(sy), gw, gh)) paintNode(sc, PaintWork.Box)
      }
    }
  }

  const getGlobalParent = (n: HostNode) => (n.sharedHandle ? state.handleToParent.get(n.sharedHandle) : n.layoutParent)
  const captureDirectFlip = (scope: TreeSyncScope, ov?: OverlayNode): void => {
    if (scope.directFlipNodes.size === 0) return
    const getScroll = (sh: number) => state.getDirectScrollSynced(sh), origin = state.overlayOrigin(ov)
    for (const node of scope.directFlipNodes) {
      const lay = computeDirectFlipBounds(node, false, getScroll, getGlobalParent, origin)
      const vis = computeDirectFlipBounds(node, true, getScroll, getGlobalParent, origin)
      if (lay && vis) state.directFlipSnapshots.set(node, { layout: lay.bounds, visual: vis.bounds })
    }
  }

  const commitDirectFlip = (scope: TreeSyncScope, layoutRan: boolean, ov?: OverlayNode): void => {
    if (scope.directFlipCandidates.size === 0 && scope.directFlipNodes.size === 0 && state.directDepartedLayoutIds.size === 0) return
    const changed = commitDirectFlipTransitions(
      Array.from(scope.directFlipCandidates), scope.directFlipNodes, state.directFlipSnapshots, state.directDepartedLayoutIds,
      layoutRan, now, sh => state.getDirectScrollSynced(sh), getGlobalParent, isReducedMotion, onFlipStateChange,
      state.overlayOrigin(ov), false,
    )
    for (let i = 0; i < changed.length; i++) syncNodePaint(changed[i], backend, rootTheme, cmd, state, degraded, uniforms, now)
    if (changed.length > 0) flushDirectCompositionLinks(state)
  }

  const restoreLayoutTopoBeforeLayout = (scope: TreeSyncScope): void => {
    if (scope.paintChildrenParents.size === 0 || scope.fullSyncNeeded) return
    for (const p of scope.paintChildrenParents) {
      if (p.sharedHandle && state.handleToNode.get(p.sharedHandle) === p && !scope.islandNodes.has(p)) scope.dirtyTopologyParents.add(p)
    }
  }

  const syncPaintChildrenInScope = (scope: TreeSyncScope, paintExitingSubtrees: boolean): void => {
    if (scope.paintChildrenParents.size === 0) return
    for (const parent of Array.from(scope.paintChildrenParents)) {
      const ph = parent.sharedHandle
      if (!ph || state.handleToNode.get(ph) !== parent) { scope.paintChildrenParents.delete(parent); continue }
      if (scope.containerIslands.has(parent)) { if (!parent.paintChildren) scope.paintChildrenParents.delete(parent); continue }
      const pc = parent.paintChildren
      const list = pc ?? parent.layoutChildren
      const handles = new Array<number>(list.length)
      for (let i = 0; i < list.length; i++) {
        const child = list[i]
        if (pc && child.exiting?.popLayout && child.exiting !== parent.exiting) {
          handles[i] = ensureDirectExitingSubtree(child, parent, backend, state, cmd, values)
          if (paintExitingSubtrees && !isDisposed?.()) paintSubtree(child)
        } else handles[i] = child.sharedHandle ?? 0
      }
      reconcileDirectTopoHandles(ph, effectiveChildHandles(parent, list, handles), backend, cmd)
      if (!pc) scope.paintChildrenParents.delete(parent)
    }
  }

  const needLayoutRun = main.fullSyncNeeded || !root.sharedHandle || runLayout || viewportChanged || main.dirtyTopologyParents.size > 0
  let globalLayoutChanged = false, anyBoundsChanged = false, changedBoundsNodes: readonly HostNode[] | undefined

  if (needLayoutRun) {
    restoreLayoutTopoBeforeLayout(main)
    if (main.directFlipNodes.size > 0) captureDirectFlip(main)
    const wasFullSync = main.fullSyncNeeded || !root.sharedHandle
    const forceMainScrolls = captureForceScrolls(main, wasFullSync || viewportChanged || main.lastTextRevision !== textRevision)
    const layoutRes = runSharedBackendLayout(root, viewportWidth, viewportHeight, backend, dirtyPaint, state, text, textRevision, jsLayout, values)
    textLayouts = layoutRes.textLayouts; passes = layoutRes.passes
    globalLayoutChanged = layoutRes.globalBoundsChanged; anyBoundsChanged = Boolean(layoutRes.anyBoundsChanged)
    changedBoundsNodes = layoutRes.changedBoundsNodes
    const willFullPaint = wasFullSync || needFullPaint
    syncPaintChildrenInScope(main, !willFullPaint)
    syncContainerIslandsInScope(main, !willFullPaint)
    syncDirectScrollsInScope(main, forceMainScrolls, !willFullPaint)
    if (viewportLayoutPasses > 0) globalLayoutChanged = true
    if (willFullPaint) paintAll(root, main)
    else paintChanges(main, true)
    if (!isDisposed?.()) commitDirectFlip(main, true)
  } else {
    if (main.dirtyNodes.size > 0) {
      for (const dn of main.dirtyNodes) if (dn.sharedHandle) syncNodeProps(dn, backend, isOpaqueIslandNode(dn), cmd, "invalidate", values)
      main.dirtyNodes.clear()
    }
    if (main.directDirtyNodes.size > 0) {
      for (const dn of main.directDirtyNodes) if (dn.sharedHandle) cmd.markDirty(dn.sharedHandle, SOA_DIRTY_LAYOUT)
      main.directDirtyNodes.clear()
    }
    syncPaintChildrenInScope(main, false)
    syncDirectScrollsInScope(main, false, !needFullPaint)
    if (viewportLayoutPasses > 0) globalLayoutChanged = true
    if (needFullPaint) paintAll(root, main)
    else paintChanges(main, false)
    main.dirtyIslands.clear()
    if (!isDisposed?.()) commitDirectFlip(main, false)
  }
  flushScrollGlyphRoots()

  // Sync active DirectDraw overlays (anchor, modal, dismiss, ordering).
  let overlayPaintedBounds: Bounds | undefined
  const overlayHitRegions: Bounds[] = [], hiddenOverlays: OverlayNode[] = []
  let movedOverlays: OverlayNode[] | undefined
  let overlayStack: DirectOverlayStackState = EMPTY_OVERLAY_STACK

  if (overlayOpts && overlayOpts.overlays.size > 0) {
    const vpBounds: Bounds = { x: 0, y: 0, width: viewportWidth, height: viewportHeight }
    const ovBounds = overlayOpts.overlayBounds
    let anyOverlaySpecChanged = !state.hadDirectOverlays || Boolean(overlayOpts.overlaysDirty) || viewportChanged || Boolean(overlayOpts.overlayBoundsChanged)
    const placedOverlays = new Set<OverlayNode>()
    const resolveAnchor = (anchor: Parameters<typeof resolveDirectAnchorForOverlay>[0]) => {
      if (cmd.length > 0 && !backend.disposed) { backend.commitCommands(cmd.words, cmd.length); cmd.reset() }
      return resolveDirectAnchorForOverlay(
        anchor, backend, a => state.directAnchors.get(a), placedOverlays,
        ov => (!ov || ov.spec.props.clipToContent || !ovBounds ? vpBounds : ovBounds),
        ov => state.overlayOrigin(ov),
      )
    }

    interface BuiltOverlayLayer {
      readonly entry: DirectOverlayRuntimeEntry
      readonly backdropH: number
      readonly panelH: number
      readonly rootH: number
      readonly ovFlags: number
      readonly hasBackdropPaint: boolean
    }
    const builtLayers: BuiltOverlayLayer[] = []

    for (const ov of overlayOpts.overlays) {
      const ovScope = state.overlayScope(ov)
      const props = ov.spec.props, isClosing = Boolean(ov.exiting)
      const closingChanged = ovScope.wasOverlayExiting !== isClosing
      if (closingChanged) { ovScope.wasOverlayExiting = isClosing; anyOverlaySpecChanged = true }
      const placementObsDirty = ovScope.directOverlayPlacementDirty
      ovScope.directOverlayPlacementDirty = false
      const targetBounds = !props.clipToContent && ovBounds ? ovBounds : vpBounds

      let placement: OverlayPlacement, anchorBounds: Bounds | undefined, anchorHit: Bounds | undefined
      let anchorChanged = false, anchorPreResolved = false

      if (typeof props.placement === "function") {
        const prevPlacement = ovScope.lastResolvedPlacement
        let mustEval = Boolean(
          !prevPlacement || placementObsDirty || (ovScope.directOverlayPlacementUntracked && (runLayout || state.directSpatialChanged)) ||
          ovScope.fullSyncNeeded || !ov.root.sharedHandle || !ovScope.lastOverlayPanelBounds ||
          !sameBox(ovScope.lastOverlayTargetBounds, targetBounds) || overlayOpts.dirtyOverlayLayouts?.has(ov) ||
          overlayOpts.overlaysDirty || closingChanged,
        )
        if (!mustEval && prevPlacement?.kind === "anchor") {
          const probe = resolveAnchor(prevPlacement.anchor)
          if (!probe && isClosing && ovScope.lastOverlayAnchorBounds) { anchorBounds = ovScope.lastOverlayAnchorBounds; anchorPreResolved = true }
          else if (!probe) mustEval = true
          else {
            anchorBounds = probe.anchorBounds; anchorHit = probe.anchorHit
            anchorChanged = !sameBox(ovScope.lastOverlayAnchorBounds, anchorBounds)
            if (anchorChanged || typeof prevPlacement.position === "function") mustEval = true
            else anchorPreResolved = true
          }
        }
        if (mustEval) {
          const obs = ovScope.directOverlayPlacementObs ??= new Observation(() => { ovScope.directOverlayPlacementDirty = true; state.directWake?.() })
          placement = obs.run(() => (props.placement as () => OverlayPlacement)())
          ovScope.directOverlayPlacementUntracked = obs.sources.length === 0
          ovScope.lastResolvedPlacement = placement
          anchorPreResolved = false
        } else placement = prevPlacement!
      } else {
        if (ovScope.directOverlayPlacementObs) { ovScope.directOverlayPlacementObs.clear(); ovScope.directOverlayPlacementObs = undefined }
        ovScope.directOverlayPlacementUntracked = false
        placement = ovScope.lastResolvedPlacement = props.placement
      }

      if (!anchorPreResolved) {
        anchorBounds = anchorHit = undefined
        if (placement.kind === "anchor") {
          const resolved = resolveAnchor(placement.anchor)
          if (!resolved && isClosing && ovScope.lastOverlayAnchorBounds) {
            anchorBounds = ovScope.lastOverlayAnchorBounds; ovScope.lastOverlayAnchorMissing = false
          } else if (!resolved) {
            if (ovScope.lastOverlayPanelBounds) { ovScope.lastOverlayPanelBounds = ovScope.lastOverlayAnchorBounds = undefined; anyOverlaySpecChanged = true }
            if (!ovScope.lastOverlayAnchorMissing) hiddenOverlays.push(ov)
            ovScope.lastOverlayAnchorMissing = true
            continue
          } else {
            ovScope.lastOverlayAnchorMissing = false; anchorBounds = resolved.anchorBounds; anchorHit = resolved.anchorHit
          }
        } else ovScope.lastOverlayAnchorMissing = false
        anchorChanged = anchorBounds !== undefined ? !sameBox(ovScope.lastOverlayAnchorBounds, anchorBounds) : ovScope.lastOverlayAnchorBounds !== undefined
      }

      const hasCustomPlacement = ovScope.directOverlayPlacementUntracked || (placement.kind === "anchor" && typeof placement.position === "function")
      const customPlacementDirty = Boolean(
        placementObsDirty || (hasCustomPlacement && (runLayout || state.directSpatialChanged ||
          (placement.kind === "anchor" && state.dirtyPresMask !== 0))),
      )
      const ovNeedLayout = Boolean(
        !ovScope.lastOverlayPanelBounds || !sameBox(ovScope.lastOverlayTargetBounds, targetBounds) || anchorChanged ||
        customPlacementDirty || ovScope.fullSyncNeeded || !ov.root.sharedHandle || overlayOpts.dirtyOverlayLayouts?.has(ov) ||
        overlayOpts.overlaysDirty || ovScope.dirtyTopologyParents.size > 0 || ovScope.dirtyIslands.size > 0 ||
        ovScope.dirtyNodes.size > 0 || ovScope.directDirtyNodes.size > 0,
      )
      const ovNeedFullPaint = !ovScope.paintSynced || needFullPaint || ovNeedLayout || closingChanged ||
        ovScope.lastDirectScale !== scale ||
        ovScope.lastDirectTextRevision !== textRevision || ovScope.lastDirectDegraded !== degraded

      let panelBounds = ovScope.lastOverlayPanelBounds
      let forceOvScrolls: boolean | Set<HostNode> = false
      if (ovNeedLayout || !panelBounds) {
        const prevPanel = ovScope.lastOverlayPanelBounds
        forceOvScrolls = captureForceScrolls(ovScope, Boolean(ovScope.fullSyncNeeded || !ov.root.sharedHandle || !prevPanel || ovScope.lastTextRevision !== textRevision || overlayOpts.overlaysDirty || overlayOpts.dirtyOverlayLayouts?.has(ov)))
        restoreLayoutTopoBeforeLayout(ovScope)
        if (ovScope.directFlipNodes.size > 0) captureDirectFlip(ovScope, ov)
        const res = runSharedOverlayLayout(ov, targetBounds, placement, anchorBounds, backend, dirtyPaint, state, text, textRevision, jsLayout, true, values)
        panelBounds = res.panelBounds
        if (!sameBox(prevPanel, panelBounds)) (movedOverlays ??= []).push(ov)
        if (props.clipToContent && ovScope.lastOverlayTargetBounds && !sameBox(ovScope.lastOverlayTargetBounds, targetBounds) && ov.root.sharedHandle) {
          const rootComp = state.directCompositions.get(ov.root.sharedHandle)
          if (rootComp) { rootComp.scope.revision++; state.recordCompVisualChange(true, false) }
        }
        ovScope.lastOverlayPanelBounds = panelBounds
        ovScope.lastOverlayTargetBounds = { ...targetBounds }
        ovScope.lastOverlayAnchorBounds = anchorBounds ? { ...anchorBounds } : undefined
        textLayouts += res.textLayouts; overlayLayoutPasses++; anyOverlaySpecChanged = true
      }

      const backdropH = ensureOverlayAuxHandle(ov.backdrop, targetBounds, backend, state, cmd)
      const panelH = ensureOverlayAuxHandle(ov.panel, { x: 0, y: 0, width: panelBounds.width, height: panelBounds.height }, backend, state, cmd)
      const rootH = ov.root.sharedHandle ?? NULL_HANDLE

      syncPaintChildrenInScope(ovScope, !ovNeedFullPaint)
      if (ovNeedLayout) syncContainerIslandsInScope(ovScope, false)
      syncDirectScrollsInScope(ovScope, forceOvScrolls, !ovNeedFullPaint)
      if (ovNeedFullPaint) {
        paintNode(ov.backdrop, PaintWork.Box)
        paintNode(ov.panel, PaintWork.Box)
        paintAll(ov.root, ovScope)
        anyOverlaySpecChanged = true
      } else paintChanges(ovScope, false, ov)
      if (!isDisposed?.()) commitDirectFlip(ovScope, ovNeedLayout, ov)
      flushScrollGlyphRoots()

      const bdStyle = boxStyleOf(ov.backdrop.spec)
      placedOverlays.add(ov)
      builtLayers.push({
        entry: { overlay: ov, panelBounds, targetBounds, anchorHit, interactive: !isClosing && props.interactive !== false, modal: !isClosing && Boolean(props.modal) },
        backdropH, panelH, rootH,
        ovFlags: (props.clipToContent ? OVERLAY_LAYER_CLIP_TO_CONTENT : 0) | (boxShadows(props.style?.shadow).length > 0 ? OVERLAY_LAYER_UNCLIPPED_SHADOW : 0),
        hasBackdropPaint: Boolean(bdStyle && (bdStyle.fill !== undefined || bdStyle.backdropEffect !== undefined || bdStyle.paintEffect !== undefined)),
      })
    }

    if (builtLayers.length > 0) {
      const byOverlay = new Map<OverlayNode, BuiltOverlayLayer>()
      const rawEntries: DirectOverlayRuntimeEntry[] = []
      for (let i = 0; i < builtLayers.length; i++) { byOverlay.set(builtLayers[i].entry.overlay, builtLayers[i]); rawEntries.push(builtLayers[i].entry) }
      overlayStack = orderDirectOverlays(rawEntries)
      const orderedCount = overlayStack.ordered.length, neededWords = orderedCount * OVERLAY_LAYER_WORDS
      if (state.overlayRootsBuf.length < neededWords) {
        const next = new Uint32Array(Math.max(neededWords, state.overlayRootsBuf.length * 2))
        next.set(state.overlayRootsBuf); state.overlayRootsBuf = next
      }
      const nextOrderIds = new Array<number>(orderedCount)
      for (let i = 0; i < orderedCount; i++) {
        const layer = byOverlay.get(overlayStack.ordered[i].overlay)!
        const { panelBounds: pb, targetBounds: tb } = layer.entry
        nextOrderIds[i] = layer.rootH
        const off = i * OVERLAY_LAYER_WORDS, buf = state.overlayRootsBuf
        buf[off] = layer.backdropH >>> 0; buf[off + 1] = layer.panelH >>> 0; buf[off + 2] = layer.rootH >>> 0
        buf[off + 3] = f32Bits(pb.x); buf[off + 4] = f32Bits(pb.y); buf[off + 5] = f32Bits(pb.width); buf[off + 6] = f32Bits(pb.height)
        buf[off + 7] = layer.ovFlags >>> 0
        buf[off + 8] = f32Bits(tb.x); buf[off + 9] = f32Bits(tb.y); buf[off + 10] = f32Bits(tb.width); buf[off + 11] = f32Bits(tb.height)
        if (layer.hasBackdropPaint) overlayPaintedBounds = envelopeBox(overlayPaintedBounds, tb)
      }
      for (let i = 0; i < overlayStack.interactive.length; i++) {
        const { overlay, panelBounds: pb, targetBounds: tb } = overlayStack.interactive[i]
        const hr = overlay.spec.props.clipToContent ? intersectBounds(pb, tb)
          : (pb.width > 0 && pb.height > 0 ? { x: pb.x, y: pb.y, width: pb.width, height: pb.height } : undefined)
        if (hr) overlayHitRegions.push(hr)
      }
      const prevOrderIds = state.lastOverlayOrderedIds
      if (!prevOrderIds || prevOrderIds.length !== nextOrderIds.length || nextOrderIds.some((id, idx) => prevOrderIds[idx] !== id)) {
        anyOverlaySpecChanged = true; state.lastOverlayOrderedIds = nextOrderIds
      }
      if (anyOverlaySpecChanged) cmd.setOverlayRoots(state.overlayRootsBuf, orderedCount)
      state.hadDirectOverlays = true
    } else if (state.hadDirectOverlays) clearDirectOverlayRoots(state, cmd)
  } else if (state.hadDirectOverlays) clearDirectOverlayRoots(state, cmd)

  if (isDisposed?.() || backend.disposed) {
    cmd.reset()
    return emptyFrameResult({ width: root.measuredWidth, height: root.measuredHeight }, undefined as unknown as SceneDirectDrawResult,
      { textLayouts, drawCallbacks, passes, viewportLayoutPasses, overlayLayoutPasses, overlayHitRegions, overlayStack, hiddenOverlays })
  }
  if (cmd.length > 0) { backend.commitCommands(cmd.words, cmd.length); cmd.reset() }
  if (overlayStack.ordered.length > 0 && backend.queryOverlayPaintedBounds(scratchUniformWorldBounds)) {
    const [x, y, width, height] = scratchUniformWorldBounds
    overlayPaintedBounds = envelopeBox(overlayPaintedBounds, { x, y, width, height })
  }

  const rootHandle = root.sharedHandle!
  const draw = backend.emitDrawTables(rootHandle)
  draw.attachBackdrops?.((id, _start, measure) => {
    const entry = state.directBackdropById.get(id)
    if (!entry) return undefined
    entry.measureFn = measure
    return entry.backdropObj
  })
  draw.attachCustomPasses?.((id, measureSubRect) => {
    const entry = state.directCustomPassById.get(id)
    return entry ? buildDirectCustomPass(entry, measureSubRect) : undefined
  })
  draw.attachCompositions?.(id => state.directCompById.get(id)?.scope)
  if (!state.hadDirectOverlays) {
    state.lastCleanDraw = {
      quadCount: draw.quadCount, rectCount: draw.rectCount, anchorCount: draw.anchorCount,
      batches: draw.batches, contentBatches: draw.contentBatches, overlayBatches: draw.overlayBatches,
      hasOverlay: false, overlayDirty: false, contentDirty: false, tables: draw.tables,
      fullDamage: false, hasDamage: false, damage: undefined,
    }
    state.lastCleanDrawRoot = rootHandle
    state.lastCleanDrawTickRev = backend.tickRevision ?? 0
    state.lastCleanMeasured = { width: root.measuredWidth, height: root.measuredHeight }
  } else state.lastCleanDraw = undefined

  let compositionOverlayDirty = state.overlayComp.visual
  let compositionOverlayDamage: Bounds | undefined = state.overlayComp.full ? undefined : state.overlayComp.damage
  if (state.directCompById.size > 0 && backend.queryCompositionState && (draw.contentDirty || draw.overlayDirty || !state.directCompBoundsSynced)) {
    const out = state.directCompStateBuf
    for (const entry of state.directCompById.values()) {
      if (backend.queryCompositionState(entry.id, out)) {
        if (entry.bounds) { entry.bounds.x = out[0]; entry.bounds.y = out[1]; entry.bounds.width = out[2]; entry.bounds.height = out[3] }
        else entry.bounds = { x: out[0], y: out[1], width: out[2], height: out[3] }
        entry.hadPaintedBounds = true
      } else { entry.bounds = undefined; entry.hadPaintedBounds = false }
      if (out[4] !== 0) {
        invalidateDirectCompositionAncestors(entry.scope)
        if (state.handleToNode.get(entry.handle)?.overlay) {
          compositionOverlayDirty = true
          if (!state.overlayComp.full && entry.bounds) compositionOverlayDamage = envelopeBox(compositionOverlayDamage, entry.bounds)
        }
      }
    }
    state.directCompBoundsSynced = true
  }

  let uniformValuesChanged = false, uniformDamage: Bounds | undefined, uniformOverlayDamage: Bounds | undefined
  let uniformOverlayDirty = false, uniformUnknownHandle = false
  if (uniforms && uniforms.hasWork) {
    const wb = scratchUniformWorldBounds
    uniforms.update(now, binding => {
      uniformValuesChanged = true
      const hs = state.directUniformHandles.get(binding)
      if (!hs) { uniformUnknownHandle = true; return }
      for (const h of hs) {
        const n = state.handleToNode.get(h)
        if (!n) { uniformUnknownHandle = true; continue }
        const isOv = Boolean(n.overlay)
        if (isOv) uniformOverlayDirty = true
        if (state.directCompositions.size > 0) {
          const comp = state.directCompositions.get(h) ?? findEnclosingDirectComposition(n, state)
          if (comp) invalidateDirectCompositionAncestors(comp.scope)
        }
        if (backend.queryNodeWorldBounds?.(h, wb)) {
          if (wb[2] > 0 && wb[3] > 0) {
            const box = { x: wb[0], y: wb[1], width: wb[2], height: wb[3] }
            if (isOv) uniformOverlayDamage = envelopeBox(uniformOverlayDamage, box)
            else uniformDamage = envelopeBox(uniformDamage, box)
          }
        } else if (!isOv) uniformUnknownHandle = true
      }
    })
  }
  if (uniformUnknownHandle) uniformDamage = undefined

  const g = backend.chunkViews(soaHandleChunk(rootHandle)).geoF32, rBase = soaHandleSlot(rootHandle) * SOA_GEO_STRIDE
  const measured = { width: (root.measuredWidth = g[rBase + HG_MEASURED_W]), height: (root.measuredHeight = g[rBase + HG_MEASURED_H]) }
  root.contentWidth = g[rBase + HG_CONTENT_W]; root.contentHeight = g[rBase + HG_CONTENT_H]

  let externalActiveAnimations = 0, colorActiveAnimations = 0
  for (const ah of state.directAnimatedExternalHandles) externalActiveAnimations += state.directExternalDraws.get(ah)?.activeAnimations ?? 0
  for (const ch of state.directAnimatingColorHandles) colorActiveAnimations += state.directColorTransitions.get(ch)?.activeCount ?? 0
  state.directDepartedLayoutIds.clear()
  return {
    measured, draw, textLayouts, drawCallbacks, externalActiveAnimations, colorActiveAnimations,
    passes, viewportLayoutPasses, overlayLayoutPasses,
    overlayActive: overlayStack.ordered.length > 0, overlayPaintedBounds, overlayHitRegions, overlayStack, hiddenOverlays,
    uniformValuesChanged, uniformDamage, uniformOverlayDamage, uniformOverlayDirty,
    compositionVisualChanged: state.mainComp.visual,
    compositionFullDamage: state.mainComp.full,
    compositionDamage: state.mainComp.damage, compositionOverlayDamage, compositionOverlayDirty,
    spatialChanged: state.directSpatialChanged,
    scrollChanged: state.directScrollChanged,
    overlayScrollChanged: state.directOverlayScrollChanged,
    globalLayoutChanged, anyBoundsChanged,
    changedBoundsNodes: globalLayoutChanged ? undefined : changedBoundsNodes, movedOverlays,
  }
}

function mergeUniqueList<T>(a: readonly T[] | undefined, b: readonly T[] | undefined): readonly T[] | undefined {
  if (!a || a.length === 0) return b
  if (!b || b.length === 0) return a
  return Array.from(new Set([...a, ...b]))
}

/** Axiom A5 + A6 semilattice join of intra-frame Pass-1 and Pass-2 DirectDraw results. */
export function mergeDirectDrawPassResults(prev: SharedDirectDrawFrameResult, next: SharedDirectDrawFrameResult): SharedDirectDrawFrameResult {
  const prevDraw = prev.draw, nextDraw = next.draw
  const mergedDamage = envelopeBox(prevDraw.hasDamage ? prevDraw.damage : undefined, nextDraw.hasDamage ? nextDraw.damage : undefined)
  const globalLayoutChanged = prev.globalLayoutChanged || next.globalLayoutChanged
  return {
    ...next,
    textLayouts: prev.textLayouts + next.textLayouts,
    drawCallbacks: prev.drawCallbacks + next.drawCallbacks,
    passes: prev.passes + next.passes,
    viewportLayoutPasses: prev.viewportLayoutPasses + next.viewportLayoutPasses,
    overlayLayoutPasses: prev.overlayLayoutPasses + next.overlayLayoutPasses,
    uniformValuesChanged: prev.uniformValuesChanged || next.uniformValuesChanged,
    uniformDamage: envelopeBox(prev.uniformDamage, next.uniformDamage),
    uniformOverlayDamage: envelopeBox(prev.uniformOverlayDamage, next.uniformOverlayDamage),
    uniformOverlayDirty: prev.uniformOverlayDirty || next.uniformOverlayDirty,
    compositionVisualChanged: prev.compositionVisualChanged || next.compositionVisualChanged,
    compositionFullDamage: prev.compositionFullDamage || next.compositionFullDamage,
    compositionDamage: envelopeBox(prev.compositionDamage, next.compositionDamage),
    compositionOverlayDamage: envelopeBox(prev.compositionOverlayDamage, next.compositionOverlayDamage),
    compositionOverlayDirty: prev.compositionOverlayDirty || next.compositionOverlayDirty,
    spatialChanged: prev.spatialChanged || next.spatialChanged,
    scrollChanged: prev.scrollChanged || next.scrollChanged,
    overlayScrollChanged: prev.overlayScrollChanged || next.overlayScrollChanged,
    globalLayoutChanged,
    anyBoundsChanged: Boolean(prev.anyBoundsChanged || next.anyBoundsChanged),
    changedBoundsNodes: globalLayoutChanged ? undefined
      : (prev.changedBoundsNodes && next.changedBoundsNodes ? [...prev.changedBoundsNodes, ...next.changedBoundsNodes] : (next.changedBoundsNodes ?? prev.changedBoundsNodes)),
    movedOverlays: mergeUniqueList(prev.movedOverlays, next.movedOverlays),
    hiddenOverlays: mergeUniqueList(prev.hiddenOverlays, next.hiddenOverlays) ?? EMPTY_HIDDEN_OVERLAYS,
    draw: {
      ...nextDraw,
      contentDirty: prevDraw.contentDirty || nextDraw.contentDirty,
      overlayDirty: prevDraw.overlayDirty || nextDraw.overlayDirty,
      fullDamage: prevDraw.fullDamage || nextDraw.fullDamage,
      hasDamage: Boolean(mergedDamage),
      damage: mergedDamage,
    },
  }
}
