import { cancelTimeout, monotonicNow, scheduleTimeout, type TimerHandle } from "../input/clock"
import type { FocusConnection, FocusTarget } from "../input/focus"
import { sameBox } from "../render/box"
import { PaintUniforms } from "../render/paint-uniforms"
import { backdropFilter, damageBackdrops } from "../render/compositor"
import type { PointerTarget, SceneInteraction } from "../input/interaction"
import { createLayout } from "../layout/engine"
import { DIRECT_GEOMETRY_EPOCH, prepareDirectGeometry } from "../render/direct-spatial"
import { DirectScrollCoordinator } from "../render/direct-scroll"
import { DirectParagraphSelectionCoordinator } from "../render/direct-selection"
import { FrameDegradationController, type DegradationOptions } from "../render/degradation"
import {
  isCustomPassBackend, type Batch, type FrameDamage, type OverlaySurfaceState, type PaintTables,
  type ScenePresenter, type UploadStats,
} from "../render/presenter"
import type { ImageTextures, LineTextures } from "../render/resources"
import { colorChannels, type Color } from "../render/color"
import { fallbackTheme, type Theme } from "../render/theme"
import { readBackground, readReducedMotion } from "./theme-fields"
import type { TextLayoutEngine } from "../text/layout"
import { AccessibilityTree, type AccessibilityAction, type AccessibilityNode, type LiveRegionPoliteness } from "./accessibility"
import type { CustomPassHost } from "./context"
import { FineTree } from "./fine-tree"
import { createDirectInteraction } from "./direct-interaction"
import type { ViewHost } from "./host"
import { createDefaultSharedSceneBackend } from "./scene-wasm"
import type { SharedSceneBackend } from "./shared-scene-bridge"
import { mergeDirectDrawPassResults, runSharedDirectDrawFrame, type SharedCutoverState } from "./shared-layout-cutover"
import { FrameScheduler } from "./frame-scheduler"
import { FrameWork, Surface, joinWork, needsFullDamage, needsGeometry, requiredSurfaces } from "./invalidation"
import { Observation, untracked, type ReadonlySignal } from "./reactive"
import type { HostNode, OverlayNode } from "./tree-nodes"
import type { Bounds, Child, OverlayAnchor, Size } from "./views"

export interface BatchRebuildStats {
  batchItemsArranged: number
  batchArrangeMs: number
  batchRebuilds: number
  batchItemsScanned: number
  batchRebuildMs: number
}

export type SceneTree = FineTree

const transparentClear: ReturnType<typeof colorChannels> = [0, 0, 0, 0]
const directDamageScratch = new Float32Array(128)
/** An update hands the host every visible node, so continuous changes to the focused element, like dragging a slider, need a limit too. */
const focusUpdateIntervalMs = 100

function fitBoundsToPainted(container: Readonly<Bounds>, painted?: Readonly<Bounds>): Bounds {
  if (!painted || painted.width <= 0 || painted.height <= 0) return { x: 0, y: 0, width: 0, height: 0 }
  const left = Math.max(container.x, Math.floor(painted.x)), top = Math.max(container.y, Math.floor(painted.y))
  const right = Math.min(container.x + container.width, Math.ceil(painted.x + painted.width))
  const bottom = Math.min(container.y + container.height, Math.ceil(painted.y + painted.height))
  return right > left && bottom > top ? { x: left, y: top, width: right - left, height: bottom - top } : { x: 0, y: 0, width: 0, height: 0 }
}

function unionDamageBox(a: Readonly<Bounds> | undefined, b: Readonly<Bounds> | undefined): Bounds | undefined {
  if (!b || b.width <= 0 || b.height <= 0) return a ? { x: a.x, y: a.y, width: a.width, height: a.height } : undefined
  if (!a || a.width <= 0 || a.height <= 0) return { x: b.x, y: b.y, width: b.width, height: b.height }
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y)
  return { x, y, width: Math.max(a.x + a.width, b.x + b.width) - x, height: Math.max(a.y + a.height, b.y + b.height) - y }
}

function appendScratchRects(count: number, out: Bounds[]): void {
  for (let i = 0; i < count; i++) {
    const off = i * 4
    out.push({ x: directDamageScratch[off], y: directDamageScratch[off + 1], width: directDamageScratch[off + 2], height: directDamageScratch[off + 3] })
  }
}

function expandDirectBackdropDamage(
  raw: Readonly<Bounds>, viewport: Readonly<Size>, batches: readonly Batch[],
  damageStage: ScenePresenter["damageStage"], hasBackdrops = true,
): FrameDamage | undefined {
  let minX = raw.x, minY = raw.y, maxX = raw.x + raw.width, maxY = raw.y + raw.height
  if (damageStage !== "paint" && hasBackdrops) {
    const backdrops = damageBackdrops(batches)
    if (backdrops === null) return undefined
    if (backdrops.length > 0) {
      const candidates: (Bounds | undefined)[] = []
      for (let i = 0; i < backdrops.length; i++) {
        const bd = backdrops[i], m = bd.measure()
        if (m.width <= 0 || m.height <= 0) continue
        const { pad } = backdropFilter(bd)
        candidates.push({ x: m.x - pad, y: m.y - pad, width: m.width + pad * 2, height: m.height + pad * 2 })
      }
      for (let expanded = true; expanded;) {
        expanded = false
        for (let i = 0; i < candidates.length; i++) {
          const c = candidates[i]
          if (!c || !(minX < c.x + c.width && c.x < maxX && minY < c.y + c.height && c.y < maxY)) continue
          if (c.x < minX) minX = c.x
          if (c.y < minY) minY = c.y
          if (c.x + c.width > maxX) maxX = c.x + c.width
          if (c.y + c.height > maxY) maxY = c.y + c.height
          candidates[i] = undefined; expanded = true
        }
      }
    }
  }
  const cx = Math.max(0, minX), cy = Math.max(0, minY)
  const cw = Math.min(viewport.width, maxX) - cx, ch = Math.min(viewport.height, maxY) - cy
  return cw > 0 && ch > 0 && cw * ch < viewport.width * viewport.height * 0.65 ? { dirtyRect: { x: cx, y: cy, width: cw, height: ch } } : undefined
}

function overlaySurfaceKey(state: OverlaySurfaceState): string {
  const b = state.bounds, p = state.paintedBounds
  let key = `${state.active ? 1 : 0}:${state.modal ? 1 : 0}:${state.dismissOnOutside ? 1 : 0}|${b.x},${b.y},${b.width},${b.height}|`
  if (p) key += `${p.x},${p.y},${p.width},${p.height}`
  for (let i = 0; i < state.hitRegions.length; i++) { const r = state.hitRegions[i]; key += `|${r.x},${r.y},${r.width},${r.height}` }
  return key
}

export interface FrameStats extends UploadStats, BatchRebuildStats, FrameDamage {
  timestampMs: number
  frameTimeMs: number
  prepareTimeMs: number
  submitTimeMs: number
  uniformWrites: number
  textureUploadBytes: number
  vectorRasters: number
  atlasVectorCopyBytes: number
  compositionRenders: number
  compositionTextureBytes: number
  compositionBoundsItemsScanned: number
  frame: number
  layoutPasses: number
  sharedLayoutPasses?: number
  directDraw?: boolean
  overlayLayoutPasses: number
  sharedOverlayLayoutPasses?: number
  textLayouts: number
  drawCallbacks: number
  activeAnimations: number
  size: Readonly<Size>
}

export interface SceneInput {
  readonly focus: {
    register(node: HostNode, target: FocusTarget): FocusConnection
    hasTarget(node: HostNode): boolean
    remove(node: HostNode): void
    focusedNode?(): HostNode | undefined
    focusVisibleNode?(): HostNode | undefined
    reconcile(modals: readonly OverlayNode[]): void
    focusNode?(node: HostNode): boolean
    dispose(): void
  }
  viewHost(node: HostNode, bounds: () => Bounds, transformBounds?: (bounds: Bounds) => Bounds): ViewHost
  openLink(href: string): void
  readonly pointer: { reconcile(hitTestChanged: boolean): void; removeTarget?(target: PointerTarget): void; dispose(): void }
}

export interface SceneOptions {
  viewTree?: SceneTree
  sharedBackend?: SharedSceneBackend
  viewport(): Readonly<Size> & { readonly scale: number }
  overlayViewport?(): Readonly<Bounds> | undefined
  fitOverlaySurface?: boolean
  onOverlaySurface?(state: OverlaySurfaceState): void
  degradation?: FrameDegradationController | DegradationOptions | boolean
  requestFrame(callback: (now: number) => void): () => void
  presenter: ScenePresenter
  text: TextLayoutEngine & { clearCache(): void }
  lineTextures: LineTextures
  imageTextures: ImageTextures
  connectInput(interaction: SceneInteraction, fail: (error: unknown) => void): SceneInput
  theme?: ReadonlySignal<Theme>
  clearColor?: Color
  onContentSize?(size: Readonly<Size>): void
  onFrame?(stats: FrameStats): void
  onAccessibility?(nodes: readonly AccessibilityNode[]): void
  onAnnounce?(message: string, politeness: LiveRegionPoliteness): void
  /** `updateIntervalMs` spaces out updates. Changes to the focused element wait at most `focusUpdateIntervalMs`. */
  accessibility?: { deferUntilRequested?: boolean; updateIntervalMs?: number }
  onWindowDragRegions?(regions: readonly Bounds[], size: Readonly<Size>, scale: number): void
  onError(error: unknown): void
}

export interface MountedScene {
  update(view: () => Child, options?: { reload?: boolean }): void
  requestAccessibility(): void
  performAccessibility(action: AccessibilityAction): boolean
  announce(message: string, politeness?: LiveRegionPoliteness): void
  requestFrame(): void
  requestPresent(): void
  invalidateText(): void
  invalidateTextures(): void
  fail(error: unknown): void
  dispose(): void
}

export function createScene(options: SceneOptions): MountedScene {
  const { presenter, text, lineTextures, imageTextures, onAccessibility, onAnnounce, accessibility: accessibilityOptions } = options
  const caches = [lineTextures, imageTextures], layered = presenter.layered === true
  const theme = options.theme ?? { get: () => fallbackTheme }
  const accessibilityInterval = accessibilityOptions?.updateIntervalMs ?? 0
  let viewport = { width: 0, height: 0 }, overlayBounds: Bounds | undefined
  let scale = 0, textRevision = 0, frame = 0
  let background = options.clearColor ?? fallbackTheme.colors.background!, clearColor = colorChannels(background)
  let backgroundDirty = true, pendingWork: FrameWork = FrameWork.None, directInitialized = false
  let lastOverlayActive = false, lastOverlaySurfaceBounds: Bounds | undefined, directRetryFullDamage = false
  let publishedOverlayKey = "", directTablesCache: PaintTables | undefined, publishedContentSize: Size | undefined
  let publishedDragRegions: { regions: readonly Bounds[]; size: Size; scale: number } | undefined
  let accessibilityTimer: TimerHandle | undefined, lastAccessibilityUpdate = -Infinity, themeObservationDirty = true

  const tree = options.viewTree ?? new FineTree()

  const backgroundObservation = new Observation(() => { backgroundDirty = true; wake() })
  const themeObservation = new Observation(() => { themeObservationDirty = true; tree.sharedCutover?.markAllPaintDirty(); wake() })

  const customPassHost: CustomPassHost | undefined = isCustomPassBackend(presenter) ? {
    createStorageBuffer: byteLength => presenter.createStorageBuffer(byteLength),
    writeStorageBuffer: (id, offset, data) => presenter.writeStorageBuffer(id, offset, data),
    releaseStorageBuffer: id => presenter.releaseStorageBuffer(id),
    registerCustomPassShader: shader => presenter.registerCustomPassShader(shader),
    createCustomPass: (shader, config) => presenter.createCustomPass(shader, config),
    updateCustomPass: (handle, config) => presenter.updateCustomPass(handle, config),
    releaseCustomPass: handle => presenter.releaseCustomPass(handle),
    requestPresent,
  } : undefined

  let ownedSharedBackend: SharedSceneBackend | undefined
  if (options.sharedBackend) tree.attachSharedBackend(options.sharedBackend)
  else if (!tree.sharedBackend || tree.sharedBackend.disposed) {
    ownedSharedBackend = createDefaultSharedSceneBackend()
    tree.attachSharedBackend(ownedSharedBackend)
  }
  const degradation = options.degradation instanceof FrameDegradationController
    ? options.degradation
    : new FrameDegradationController(typeof options.degradation === "object" ? options.degradation : undefined)
  const trackTiming = Boolean(options.onFrame || options.degradation)
  const uniforms = new PaintUniforms(wake, tree.layoutValues.animations)
  const directScroll = new DirectScrollCoordinator(node => { tree.sharedCutover?.markPaintDirty(node) }, wake)
  let directSelection!: DirectParagraphSelectionCoordinator
  const directInteraction = createDirectInteraction({
    getBackend: () => tree.sharedBackend!, getRoot: () => tree.root, getViewport: () => viewport,
    getOverlayBounds: () => overlayBounds, getCutover: () => tree.sharedCutover,
    removePointerTarget: target => input?.pointer.removeTarget?.(target),
    get focus() { return input.focus },
    viewHost: (node, bounds, transformBounds) => input.viewHost(node, bounds, transformBounds),
    promoteStatePresentation: (node, transform, opacity, snap) => tree.promoteStatePresentation(node, transform, opacity, snap),
    hasFocusTarget: node => input.focus.hasTarget(node),
    getDirectScroll: () => directScroll, getDirectSelection: () => directSelection, wake,
  })
  directSelection = new DirectParagraphSelectionCoordinator({
    text, openLink: href => input.openLink(href), wake, getBackend: () => tree.sharedBackend!,
    getDirectScroll: () => directScroll, getViewport: () => ({ x: 0, y: 0, width: viewport.width, height: viewport.height }),
    focusAllowed: node => directInteraction.focusAllowed(node),
    accessibilityBounds: node => directInteraction.accessibilityBounds(node),
    locateNode: (node, pt) => directInteraction.locateDirectNode(node, pt),
    markNodePaintDirty: node => { tree.sharedCutover?.markPaintDirty(node) },
  })

  const getDirectParent = (n: HostNode): HostNode | undefined =>
    (n.sharedHandle ? tree.sharedCutover?.handleToParent.get(n.sharedHandle) : undefined) ?? n.layoutParent
  const directIsReducedMotion = (node: HostNode) => untracked(() => tree.reducedMotion(node)) || degradation.isDegraded()
  const directRunOpts = {
    overlays: tree.overlays,
    overlayBounds: undefined as Readonly<Bounds> | undefined, overlayBoundsChanged: false,
    dirtyOverlayLayouts: tree.dirtyOverlayLayouts, overlaysDirty: false, uniforms, imageTextures, now: 0, wake,
    isDisposed: () => scheduler.isDisposed, isReducedMotion: directIsReducedMotion,
    onFlipStateChange: (node: HostNode, active: boolean) => { if (active) tree.transitions.add(node); else tree.transitions.delete(node) },
    directScroll, directSelection, directInteraction, getFocusedNode: () => input.focus.focusedNode?.(),
  }
  const narrowMovedNodes: HostNode[] = []

  let startupFailure: { error: unknown } | undefined
  let input: SceneInput
  input = options.connectInput(directInteraction, error => { if (input) fail(error); else startupFailure ??= { error } })
  let accessibility = onAccessibility && !accessibilityOptions?.deferUntilRequested
    ? new AccessibilityTree(directInteraction, input.focus, onAccessibility, wakeAccessibility, onAnnounce) : undefined
  const scheduler = new FrameScheduler({
    requestFrame: callback => options.requestFrame(callback), onFrame: flush, onCleanup: cleanupScene, onError: error => options.onError(error),
  })
  function wake(): void { scheduler.wake() }

  tree.attach(wake, node => {
    if (node.kind === "host") { directInteraction.removeDirectNode(node); directScroll.removeNode(node); directSelection.removeNode(node) }
  }, customPassHost, presenter.gpu, node => directInteraction.refreshNodeInteract(node))
  if (startupFailure) fail(startupFailure.error)
  else if (options.viewTree) wake()

  function wakeAccessibility(): void {
    if (accessibility?.focusDirty) cancelAccessibilityUpdate()
    if (accessibilityTimer === undefined) wake()
  }

  function takeAnyDirectRelease(): boolean {
    const c = tree.sharedCutover
    return Boolean(c && (c.takeDirectTexturesReleased() || c.takeDirectImagesMoved()))
  }

  function hasDirectAnimations(): boolean {
    const c = tree.sharedCutover
    return Boolean(c && (c.hasExternalAnimations || c.hasColorAnimations))
  }

  function flush(now: number): boolean {
    if (scheduler.isDisposed) return false
    const startedAt = trackTiming ? monotonicNow() : 0
    const { width, height, scale: nextScale } = options.viewport()
    if (scheduler.isDisposed) return false
    const drawable = width > 0 && height > 0
    if (drawable) presentFrame(now, { width, height }, nextScale, startedAt)
    else {
      directScroll.flushScrollReleases(tree.root, tree.overlays)
      tree.geometry.suspend(); cancelAccessibilityUpdate(); accessibility?.clear(); lastAccessibilityUpdate = -Infinity
    }
    if (!scheduler.isDisposed) tree.flushEffects(scheduler)
    if (scheduler.isDisposed) return false
    return Boolean(drawable
      ? tree.hasWork || uniforms.hasWork || hasDirectAnimations() || directScroll.hasOverscrollWork ||
        directScroll.hasScrollRequests || directScroll.hasDirtyViewports || directSelection.hasSelectionWork ||
        backgroundDirty || pendingWork !== FrameWork.None ||
        (accessibility && accessibilityTimer === undefined && (accessibility.dirty || tree.accessibilityDirty))
      : tree.hasReactiveWork)
  }

  function visitCaches(phase: "flush" | "prune"): boolean {
    for (const cache of caches) { cache[phase]?.(); if (scheduler.isDisposed) return false }
    return true
  }

  function dismissHiddenOverlays(hiddenOverlays: readonly OverlayNode[], lastMeasuredContent?: Size): void {
    for (const hidden of hiddenOverlays) {
      if (scheduler.isDisposed) return
      if (tree.overlays.has(hidden)) hidden.spec.props.onDismiss?.("anchor-hidden")
    }
    if (!scheduler.isDisposed && lastMeasuredContent) options.onContentSize?.(lastMeasuredContent)
  }

  function presentFrame(now: number, size: Size, nextScale: number, startedAt: number): void {
    let work: FrameWork = FrameWork.None
    const scaleChanged = nextScale !== scale
    if (scaleChanged) { scale = nextScale; work = joinWork(work, FrameWork.Scale) }
    const viewportChanged = size.width !== viewport.width || size.height !== viewport.height
    if (viewportChanged) {
      if (size.width !== viewport.width) tree.setViewportWidth(size.width)
      viewport = size; tree.layoutDirty = true; work = joinWork(work, FrameWork.Viewport)
    }
    const rawOverlayBounds = options.overlayViewport?.()
    if (scheduler.isDisposed) return
    const nextOverlayBounds = rawOverlayBounds && rawOverlayBounds.width > 0 && rawOverlayBounds.height > 0
      ? { x: rawOverlayBounds.x, y: rawOverlayBounds.y, width: rawOverlayBounds.width, height: rawOverlayBounds.height } : undefined
    const overlayBoundsChanged = !sameBox(overlayBounds, nextOverlayBounds)
    if (overlayBoundsChanged) { overlayBounds = nextOverlayBounds; work = joinWork(work, FrameWork.OverlayViewport) }

    if (tree.dirtyPaint.size > 0) directInteraction.promoteDirtyStatePresentations(tree.dirtyPaint)
    tree.sharedCutover?.forEachScope(s => { if (s.dirtyPaintNodes.size) directInteraction.promoteDirtyStatePresentations(s.dirtyPaintNodes) })
    tree.updateTransitions(now, scheduler)
    if (scheduler.isDisposed) return
    tree.advanceLayoutValues(now)

    const mainCut = tree.sharedCutover
    const hasPresentationWork = tree.hasPresentationWork()
    const hadMainTransitionChange = Boolean(mainCut?.hasMainTransitionChange)
    const hadOverlayTransitionChange = Boolean(mainCut?.hasOverlayTransitionChange)
    const layoutPasses = Number(tree.layoutDirty), { dirtyPaintScopes } = tree
    if (dirtyPaintScopes.delete(undefined)) work = joinWork(work, FrameWork.SyncRoot)
    const overlayChanged = tree.overlaysDirty || dirtyPaintScopes.size > 0 ||
      (overlayBoundsChanged && (tree.overlays.size > 0 || lastOverlayActive)) || (tree.overlays.size > 0 && viewportChanged)
    if (overlayChanged) work = joinWork(work, FrameWork.OverlaySync)
    if (backgroundDirty) {
      backgroundDirty = false
      const next = options.clearColor ?? backgroundObservation.run(() => readBackground(theme))
      if (next !== background) { background = next; clearColor = colorChannels(next); work = joinWork(work, FrameWork.Background) }
    }
    const geometryPending = needsGeometry(work) || layoutPasses > 0 || tree.geometry.hasWork
    const pointerReconciled = !geometryPending && tree.dirtyPaint.size === 0 && directInteraction.prepareDirectConnections()
    if (pointerReconciled) { directSelection.updateSelectionDrag(); input.pointer.reconcile(true); if (scheduler.isDisposed) return }

    work = joinWork(work, pendingWork); pendingWork = FrameWork.None
    const hasDirtyOverlayDirectPaint = Boolean(mainCut?.hasDirtyOverlayWork(tree.overlays))
    const hasDirtyMainDirectPaint = Boolean(mainCut && (mainCut.main.dirtyPaintNodes.size > 0 || mainCut.mainComp.pendingPaint || !mainCut.main.paintSynced))
    if (work === FrameWork.None && !geometryPending && !tree.dirtyPaint.size && !uniforms.hasWork &&
      !hasDirectAnimations() && !directScroll.hasOverscrollWork && !directScroll.hasScrollRequests &&
      !directScroll.hasDirtyViewports && !directSelection.hasSelectionWork && !hasPresentationWork &&
      !hasDirtyMainDirectPaint && !hasDirtyOverlayDirectPaint) {
      directScroll.flushScrollReleases(tree.root, tree.overlays)
      if (accessibility && accessibilityTimer === undefined && (accessibility.dirty || tree.accessibilityDirty)) {
        syncAccessibility(accessibility); if (scheduler.isDisposed) return
      }
      syncWindowDragRegions(pointerReconciled)
      return
    }

    const fullDamage = needsFullDamage(work), backend = tree.sharedBackend!, isInitialDirect = !directInitialized
    if (isInitialDirect) { backend.markDirectDrawFullUpload(); directInitialized = true }
    if (themeObservationDirty) { themeObservationDirty = false; themeObservation.run(() => readReducedMotion(theme)) }
    const overscrollMoved = directScroll.hasOverscrollWork ? directScroll.advanceOverscroll(now, directIsReducedMotion) : false
    const directSelectionScrolled = directSelection.hasSelectionWork ? directSelection.scrollSelection(now) : false
    let effectiveLayoutPasses = layoutPasses
    const lazyRefillNeeded = directScroll.prepareLazyViewports()
    if (tree.layoutDirty) effectiveLayoutPasses = Math.max(effectiveLayoutPasses, 1)
    tree.layoutDirty = false
    const hadDirectMainPaintWork = Boolean(mainCut && (mainCut.main.dirtyPaintNodes.size > 0 || mainCut.mainComp.pendingPaint))
    const hadDirtyDragRegions = tree.dirtyDragRegions.size > 0
    const directHitChanged = isInitialDirect || effectiveLayoutPasses > 0 || overlayChanged || overscrollMoved ||
      directSelectionScrolled || lazyRefillNeeded || viewportChanged || scaleChanged || tree.dirtyPaint.size > 0 ||
      hadDirectMainPaintWork || hasDirtyOverlayDirectPaint ||
      (hasPresentationWork && (!mainCut || mainCut.hasHitPresentationWork || tree.overlays.size > 0))
    const needJsLayout = effectiveLayoutPasses > 0 || Boolean(mainCut?.main.containerIslandCount) || Boolean(mainCut?.main.scrollNodes.size) || tree.overlays.size > 0 || lazyRefillNeeded
    let directJsLayout = needJsLayout ? createLayout(textRevision, tree.dirtyPaint, text, tree.layoutValues, tree.layoutCache, backend) : undefined

    const runDirectPass = (runLay: boolean) => untracked(() => runSharedDirectDrawFrame(
      tree.root, viewport.width, viewport.height, runLay, backend, theme, mainCut!, tree.layoutValues,
      text, textRevision, lineTextures, scale, directJsLayout, tree.dirtyPaint, degradation.isDegraded(), directRunOpts,
    ))
    directRunOpts.overlayBounds = overlayBounds; directRunOpts.overlayBoundsChanged = overlayBoundsChanged
    directRunOpts.overlaysDirty = tree.overlaysDirty; directRunOpts.now = now
    let directRes = runDirectPass(effectiveLayoutPasses > 0)
    if (scheduler.isDisposed) return
    directInteraction.setOverlayStack(directRes.overlayStack)
    tree.dirtyPaint.clear(); tree.dirtyOverlayLayouts.clear(); tree.overlaysDirty = false; dirtyPaintScopes.clear()

    const directGlobalGeometryChanged = isInitialDirect || directRes.globalLayoutChanged || overlayChanged ||
      viewportChanged || hadDirtyDragRegions || overscrollMoved || directSelectionScrolled || lazyRefillNeeded ||
      directRes.scrollChanged || directRes.overlayScrollChanged || directRes.hiddenOverlays.length > 0
    const directGeometryChanged = directGlobalGeometryChanged || directRes.overlayLayoutPasses > 0 ||
      Boolean(directRes.changedBoundsNodes?.length) || scaleChanged || directRes.spatialChanged ||
      directRes.draw.contentDirty || directRes.draw.overlayDirty

    const invalidateOverlayAnchors = (ov: OverlayNode, mode: "value" | "binding"): void => {
      tree.geometry.invalidate(ov, mode)
      if (mainCut && mainCut.directAnchors.size > 0) {
        for (const [anchor, node] of mainCut.directAnchors) if (node.overlay === ov) tree.geometry.invalidate(anchor, "binding")
      }
    }

    const publishDirectGeometry = (
      stack: typeof directRes.overlayStack, globalInvalidate: boolean,
      movedNodes?: readonly HostNode[], movedOverlays?: readonly OverlayNode[],
    ): void => {
      if (globalInvalidate) tree.geometry.invalidate(DIRECT_GEOMETRY_EPOCH, "binding")
      else {
        if (movedNodes) for (let i = 0; i < movedNodes.length; i++) tree.geometry.invalidate(movedNodes[i], "value")
        if (movedOverlays) for (let i = 0; i < movedOverlays.length; i++) invalidateOverlayAnchors(movedOverlays[i], "value")
        for (let i = 0; i < directRes.hiddenOverlays.length; i++) invalidateOverlayAnchors(directRes.hiddenOverlays[i], "binding")
      }
      const placedOverlays = new Set<OverlayNode>()
      for (let i = 0; i < stack.ordered.length; i++) placedOverlays.add(stack.ordered[i].overlay)
      const findDirectAnchor = (anchor: OverlayAnchor): HostNode | undefined => {
        const hit = mainCut?.directAnchors.get(anchor)
        return hit && (!hit.overlay || placedOverlays.has(hit.overlay)) ? hit : undefined
      }
      tree.geometry.publish((req, track) => prepareDirectGeometry(
        req, track, backend, findDirectAnchor, placedOverlays, getDirectParent,
      ))
    }

    let scrollRequestMoved: ReturnType<typeof directScroll.resolveScrollRequests> = false
    if (directScroll.hasScrollRequests) {
      scrollRequestMoved = directScroll.resolveScrollRequests(undefined, backend)
      for (let i = 0; i < directRes.overlayStack.ordered.length; i++) {
        const ovMoved = directScroll.resolveScrollRequests(directRes.overlayStack.ordered[i].overlay, backend)
        if (ovMoved) scrollRequestMoved = scrollRequestMoved === "window" ? "window" : ovMoved
      }
      if (scrollRequestMoved === "window") directScroll.prepareLazyViewports()
    }

    narrowMovedNodes.length = 0
    if (!directGlobalGeometryChanged) {
      if (directRes.changedBoundsNodes) for (let i = 0; i < directRes.changedBoundsNodes.length; i++) narrowMovedNodes.push(directRes.changedBoundsNodes[i])
      if (directRes.spatialChanged && mainCut) for (const n of mainCut.dirtyPresChannels.keys()) narrowMovedNodes.push(n)
    }
    tree.clearPresentationChanges()
    if (directGlobalGeometryChanged || Boolean(scrollRequestMoved) || narrowMovedNodes.length > 0 ||
        Boolean(directRes.movedOverlays?.length) || directRes.hiddenOverlays.length > 0 || tree.geometry.hasWork) {
      publishDirectGeometry(
        directRes.overlayStack, directGlobalGeometryChanged || Boolean(scrollRequestMoved),
        narrowMovedNodes.length > 0 ? narrowMovedNodes : undefined, directRes.movedOverlays,
      )
      if (scheduler.isDisposed) return
    }

    directSelection.refreshIfNeeded()
    const directTargetsChanged = directSelection.takeTargetsChanged() || directInteraction.prepareDirectConnections()
    if (directHitChanged || Boolean(scrollRequestMoved) || directTargetsChanged) {
      directSelection.updateSelectionDrag(); input.pointer.reconcile(true)
      if (scheduler.isDisposed) return
    }
    const pass2NeedsLayout = tree.layoutDirty && scrollRequestMoved !== "window"
    const pass2DirtiedPaint = Boolean(scrollRequestMoved) || pass2NeedsLayout || Boolean(mainCut?.hasAnyDirtyPaintNodes)
    if (pass2DirtiedPaint) {
      if (scrollRequestMoved === "window" || pass2NeedsLayout) tree.layoutDirty = false
      directJsLayout ??= createLayout(textRevision, tree.dirtyPaint, text, tree.layoutValues, tree.layoutCache, backend)
      directRunOpts.overlaysDirty = false; directRunOpts.overlayBoundsChanged = false
      const nextRes = runDirectPass(pass2NeedsLayout)
      if (scheduler.isDisposed) return
      directRes = mergeDirectDrawPassResults(directRes, nextRes)
      directInteraction.setOverlayStack(directRes.overlayStack)
      if (scrollRequestMoved || pass2NeedsLayout || directRes.scrollChanged || directRes.spatialChanged) {
        publishDirectGeometry(directRes.overlayStack, true)
        if (scheduler.isDisposed) return
      }
    }

    const {
      measured, draw, textLayouts: directTextLayouts, drawCallbacks: directDrawCallbacks,
      externalActiveAnimations, colorActiveAnimations, overlayLayoutPasses, overlayActive, overlayPaintedBounds,
      overlayHitRegions, overlayStack, hiddenOverlays, uniformValuesChanged, uniformDamage, uniformOverlayDamage,
      uniformOverlayDirty, compositionVisualChanged, compositionFullDamage, compositionDamage, compositionOverlayDamage,
      compositionOverlayDirty, scrollChanged: directScrollChanged, overlayScrollChanged: directOverlayScrollChanged,
    } = directRes

    const finalFocusOrderChanged = isInitialDirect || directRes.globalLayoutChanged || overlayChanged ||
      viewportChanged || lazyRefillNeeded || directRes.hiddenOverlays.length > 0 ||
      scrollRequestMoved === "window" || pass2NeedsLayout
    const finalGlobalGeometryChanged = directGlobalGeometryChanged || Boolean(scrollRequestMoved) || pass2NeedsLayout || directScrollChanged || directOverlayScrollChanged
    const finalDirectGeometryChanged = directGeometryChanged || Boolean(scrollRequestMoved) || pass2NeedsLayout || directRes.spatialChanged || directScrollChanged || directOverlayScrollChanged
    if (finalFocusOrderChanged) directInteraction.invalidateDirectFocusOrder()
    directScroll.publishScrollMetrics(tree.root, tree.overlays)
    if (scheduler.isDisposed) return
    if (directJsLayout) { directJsLayout.publishLayouts(); if (scheduler.isDisposed) return }

    directInteraction.publishDirectConnections(viewportChanged || scaleChanged, finalGlobalGeometryChanged, narrowMovedNodes.length > 0 ? narrowMovedNodes : undefined, directRes.movedOverlays)
    if (scheduler.isDisposed) return
    input.focus.reconcile(overlayStack.modalOverlays)
    if (scheduler.isDisposed) return
    syncWindowDragRegions(finalDirectGeometryChanged || hadDirtyDragRegions)
    if (scheduler.isDisposed) return
    if (accessibility) {
      if (finalGlobalGeometryChanged || tree.accessibilityDirty) {
        if (finalFocusOrderChanged || tree.accessibilityDirty) accessibility.invalidateOrder()
        accessibility.invalidateAllGeometry()
      } else {
        if (directInteraction.takeOrderChanged()) accessibility.invalidateOrder()
        if (narrowMovedNodes.length > 0 || directRes.movedOverlays?.length) {
          const rootKids = tree.root.layoutChildren
          if (narrowMovedNodes.includes(tree.root) || (rootKids.length === 1 && narrowMovedNodes.includes(rootKids[0]))) {
            accessibility.invalidateAllGeometry()
          } else {
            const movedA11y: HostNode[] = []
            const addSubtree = (n: HostNode): void => {
              movedA11y.push(n)
              const kids = n.paintChildren ?? n.layoutChildren
              for (let i = 0; i < kids.length; i++) addSubtree(kids[i])
            }
            for (let i = 0; i < narrowMovedNodes.length; i++) addSubtree(narrowMovedNodes[i])
            if (directRes.movedOverlays) for (let i = 0; i < directRes.movedOverlays.length; i++) addSubtree(directRes.movedOverlays[i].root)
            accessibility.invalidateGeometry(movedA11y)
          }
        }
      }
      if (accessibilityTimer === undefined && (accessibility.dirty || tree.accessibilityDirty)) {
        syncAccessibility(accessibility); if (scheduler.isDisposed) return
      }
    }

    if (!visitCaches("flush")) return
    let lastMeasuredContent: Size | undefined
    if (options.onContentSize) {
      const w = Math.ceil(measured.width), h = Math.ceil(measured.height)
      if (!publishedContentSize || publishedContentSize.width !== w || publishedContentSize.height !== h) {
        lastMeasuredContent = publishedContentSize = { width: w, height: h }
      }
    }
    const effectiveOverlayBounds = overlayBounds ?? { x: 0, y: 0, width: viewport.width, height: viewport.height }
    const topInteractiveOverlay = overlayStack.interactive.at(-1)
    let directOverlayState: OverlaySurfaceState | undefined
    if (layered || options.onOverlaySurface) {
      directOverlayState = {
        active: overlayActive, bounds: { ...effectiveOverlayBounds }, paintedBounds: overlayPaintedBounds,
        hitRegions: overlayHitRegions, modal: overlayStack.modalOverlays.length > 0,
        dismissOnOutside: Boolean(topInteractiveOverlay && !topInteractiveOverlay.modal && topInteractiveOverlay.overlay.spec.props.onDismiss),
      }
      if (options.fitOverlaySurface) {
        const fitted = directOverlayState.active ? fitBoundsToPainted(effectiveOverlayBounds, directOverlayState.paintedBounds) : { x: 0, y: 0, width: 0, height: 0 }
        directOverlayState = { ...directOverlayState, active: directOverlayState.active && fitted.width > 0 && fitted.height > 0, bounds: fitted }
      }
      if (options.onOverlaySurface) {
        const key = overlaySurfaceKey(directOverlayState)
        if (key !== publishedOverlayKey) { publishedOverlayKey = key; options.onOverlaySurface(directOverlayState); if (scheduler.isDisposed) return }
      }
    }
    const preparedAt = trackTiming ? monotonicNow() : 0
    if (!directTablesCache || directTablesCache.order !== draw.tables.order || directTablesCache.instances !== draw.tables.instances ||
        directTablesCache.rects !== draw.tables.rects || directTablesCache.anchors !== draw.tables.anchors || directTablesCache.uniforms !== uniforms.table) {
      directTablesCache = { ...draw.tables, uniforms: uniforms.table }
    }
    const directLayer = layered ? directOverlayState : undefined
    const batches: readonly Batch[] = directLayer ? draw.contentBatches : draw.batches
    if (directLayer && (!sameBox(lastOverlaySurfaceBounds, directLayer.bounds) || lastOverlayActive !== directLayer.active)) work = joinWork(work, FrameWork.OverlaySurface)
    if (draw.contentDirty || (uniformValuesChanged && (!uniformOverlayDirty || uniformDamage))) work = joinWork(work, FrameWork.ContentPaint)
    if (compositionVisualChanged || directScrollChanged || overscrollMoved || hadMainTransitionChange) work = joinWork(work, FrameWork.ContentPresentation)
    if (directOverlayScrollChanged || hadOverlayTransitionChange || compositionOverlayDirty) work = joinWork(work, FrameWork.OverlayPresentation)
    if (directSelectionScrolled) work = joinWork(work, directOverlayScrollChanged && !directScrollChanged ? FrameWork.OverlayPresentation : FrameWork.ContentPresentation)
    if (draw.overlayDirty || uniformOverlayDirty) work = joinWork(work, FrameWork.OverlayPaint)
    if (isInitialDirect) work = joinWork(work, FrameWork.ForcedPresent)
    if (directRes.globalLayoutChanged || directRes.anyBoundsChanged || Boolean(directRes.changedBoundsNodes?.length)) work = joinWork(work, FrameWork.Layout)

    const directSurfaces = requiredSurfaces(work, directLayer?.active ?? "shared")
    if (directSurfaces === FrameWork.None) { dismissHiddenOverlays(hiddenOverlays, lastMeasuredContent); return }
    const directContentDirty = (directSurfaces & Surface.Content) !== 0, directOverlayDirty = (directSurfaces & Surface.Overlay) !== 0

    let directDamage: FrameDamage | undefined
    if (presenter.partialRedraw && directContentDirty && !fullDamage && !directRetryFullDamage && !isInitialDirect && !draw.fullDamage && !compositionFullDamage) {
      const sharedTarget = !directLayer, maxDamageRects = presenter.maxDamageRects ?? 1
      const unknownUniform = Boolean(uniformValuesChanged && !uniformDamage && (!uniformOverlayDirty || (sharedTarget && !uniformOverlayDamage)))
      const sparseRects: Bounds[] = []
      let sparseAborted = unknownUniform || maxDamageRects <= 1 || !backend.queryDamageRects || pass2DirtiedPaint
      if (!sparseAborted) {
        const cap = Math.min(32, maxDamageRects | 0)
        if (draw.hasDamage) {
          const count = backend.queryDamageRects(cap, directDamageScratch)
          if (count === 0) sparseAborted = true
          else appendScratchRects(count, sparseRects)
        }
        if (!sparseAborted && sharedTarget && draw.overlayDirty) {
          const ovCount = backend.queryDamageRects((cap | 0x8000_0000) >>> 0, directDamageScratch)
          if (ovCount === 0 && !uniformOverlayDamage && !compositionOverlayDamage) sparseAborted = true
          else appendScratchRects(ovCount, sparseRects)
        }
        if (!sparseAborted) {
          const pushExtra = (box: Readonly<Bounds> | undefined) => {
            if (!box || box.width <= 0 || box.height <= 0) return
            for (let i = 0; i < sparseRects.length; i++) {
              const r = sparseRects[i]
              if (box.x <= r.x + r.width && box.x + box.width >= r.x && box.y <= r.y + r.height && box.y + box.height >= r.y) {
                sparseRects[i] = unionDamageBox(r, box)!; return
              }
            }
            sparseRects.push({ x: box.x, y: box.y, width: box.width, height: box.height })
          }
          if (compositionVisualChanged) pushExtra(compositionDamage)
          if (uniformValuesChanged) pushExtra(uniformDamage)
          if (sharedTarget && compositionOverlayDirty) pushExtra(compositionOverlayDamage)
          if (sharedTarget && uniformOverlayDirty) pushExtra(uniformOverlayDamage)
        }
      }

      const hasAnyBackdrops = Boolean(mainCut?.directBackdropById.size || mainCut?.directCompById.size) || tree.overlays.size > 0
      let resolvedMulti = false
      if (!sparseAborted && sparseRects.length > 1 && sparseRects.length <= maxDamageRects) {
        let envelope: Bounds | undefined
        for (let i = 0; i < sparseRects.length; i++) envelope = unionDamageBox(envelope, sparseRects[i])
        if (envelope) {
          if (presenter.damageStage === "paint" || !hasAnyBackdrops) { directDamage = { dirtyRect: envelope, dirtyRects: sparseRects }; resolvedMulti = true }
          else {
            const backdrops = damageBackdrops(batches)
            if (backdrops === null) { directDamage = undefined; resolvedMulti = true }
            else if (backdrops.length === 0) { directDamage = { dirtyRect: envelope, dirtyRects: sparseRects }; resolvedMulti = true }
          }
        }
      }
      if (!resolvedMulti && !unknownUniform) {
        let rawDamage: Bounds | undefined = draw.hasDamage ? unionDamageBox(undefined, draw.damage) : undefined
        if (compositionVisualChanged) rawDamage = unionDamageBox(rawDamage, compositionDamage)
        if (uniformValuesChanged) rawDamage = unionDamageBox(rawDamage, uniformDamage)
        if (sharedTarget) {
          if (draw.overlayDirty && backend.queryDamageRects) {
            const ovCount = backend.queryDamageRects((1 | 0x8000_0000) >>> 0, directDamageScratch)
            if (ovCount === 0 && !uniformOverlayDamage && !compositionOverlayDamage) rawDamage = undefined
            else if (ovCount > 0) rawDamage = unionDamageBox(rawDamage, { x: directDamageScratch[0], y: directDamageScratch[1], width: directDamageScratch[2], height: directDamageScratch[3] })
          }
          if (compositionOverlayDirty) rawDamage = unionDamageBox(rawDamage, compositionOverlayDamage)
          if (uniformOverlayDirty) rawDamage = unionDamageBox(rawDamage, uniformOverlayDamage)
        }
        if (rawDamage) directDamage = expandDirectBackdropDamage(rawDamage, viewport, batches, presenter.damageStage, hasAnyBackdrops)
      }
    }

    const uploads = presenter.render({
      size: viewport, scale, tables: directTablesCache, batches, clearColor, ...directDamage,
      contentDirty: directLayer ? directContentDirty : undefined,
      overlay: directLayer && { ...directLayer, batches: draw.overlayBatches, clearColor: transparentClear, dirty: directOverlayDirty },
    })
    if (scheduler.isDisposed) return
    if (!uploads) {
      pendingWork = joinWork(pendingWork, directSurfaces)
      if (directContentDirty) directRetryFullDamage = true
      backend.markDirectDrawFullUpload()
    } else {
      if (directContentDirty) directRetryFullDamage = false
      if (directLayer) { lastOverlayActive = directLayer.active; lastOverlaySurfaceBounds = { ...directLayer.bounds } }
    }
    const submittedAt = trackTiming ? monotonicNow() : 0
    if (takeAnyDirectRelease() && !visitCaches("prune")) return
    if (uploads && trackTiming) {
      const frameTimeMs = Math.max(0, monotonicNow() - startedAt), prevDegraded = degradation.isDegraded()
      if ((degradation.recordFrame(frameTimeMs) === "reduced") !== prevDegraded) {
        pendingWork = joinWork(pendingWork, FrameWork.ForcedPresent)
        tree.sharedCutover?.markAllPaintDirty()
      }
      if (options.onFrame) {
        options.onFrame({
          timestampMs: submittedAt, frameTimeMs, prepareTimeMs: Math.max(0, preparedAt - startedAt), submitTimeMs: Math.max(0, submittedAt - preparedAt),
          ...uploads, batchItemsArranged: 0, batchArrangeMs: 0, batchRebuilds: 0, batchItemsScanned: 0, batchRebuildMs: 0,
          uniformWrites: uploads.uniformWrites ?? 0, textureUploadBytes: uploads.textureUploadBytes ?? 0,
          vectorRasters: uploads.vectorRasters ?? 0, atlasVectorCopyBytes: uploads.atlasVectorCopyBytes ?? 0,
          compositionRenders: uploads.compositionRenders ?? 0, compositionTextureBytes: uploads.compositionTextureBytes ?? 0,
          compositionBoundsItemsScanned: 0, frame: ++frame,
          layoutPasses: effectiveLayoutPasses > 0 ? effectiveLayoutPasses : (directRes.viewportLayoutPasses > 0 ? 1 : 0),
          sharedLayoutPasses: effectiveLayoutPasses, directDraw: true,
          overlayLayoutPasses, sharedOverlayLayoutPasses: overlayLayoutPasses,
          textLayouts: directTextLayouts, drawCallbacks: directDrawCallbacks,
          activeAnimations: tree.activeAnimations + uniforms.activeAnimations + externalActiveAnimations + colorActiveAnimations + directScroll.activeOverscrollAnimations,
          size: { ...viewport }, ...directDamage,
        })
        if (scheduler.isDisposed) return
      }
    }
    dismissHiddenOverlays(hiddenOverlays, lastMeasuredContent)
  }

  function syncWindowDragRegions(geometryChanged = false): void {
    const hadDirtyDrag = tree.dirtyDragRegions.size > 0
    if (hadDirtyDrag) tree.dirtyDragRegions.clear()
    if ((!hadDirtyDrag && !geometryChanged) || !options.onWindowDragRegions) return
    const regions = directInteraction.windowDragRegions(), prev = publishedDragRegions
    if (prev && prev.size.width === viewport.width && prev.size.height === viewport.height &&
        prev.scale === scale && prev.regions.length === regions.length &&
        regions.every((r, i) => sameBox(prev.regions[i], r))) return
    options.onWindowDragRegions(regions, viewport, scale)
    publishedDragRegions = { regions, size: viewport, scale }
  }

  function cancelAccessibilityUpdate(): void {
    if (accessibilityTimer !== undefined) cancelTimeout(accessibilityTimer)
    accessibilityTimer = undefined
  }

  function syncAccessibility(snapshot: AccessibilityTree): void {
    if (accessibilityInterval > 0) {
      const interval = snapshot.focusDirty ? Math.min(focusUpdateIntervalMs, accessibilityInterval) : accessibilityInterval
      const delay = Math.ceil(lastAccessibilityUpdate + interval - monotonicNow())
      if (delay > 0) {
        snapshot.dirty = true
        accessibilityTimer = scheduleTimeout(() => { accessibilityTimer = undefined; wake() }, delay)
        return
      }
    }
    const all = tree.accessibilityDirty
    tree.accessibilityDirty = false
    snapshot.update(all)
    if (accessibilityInterval > 0) lastAccessibilityUpdate = monotonicNow()
  }

  function requestPresent(): void {
    if (scheduler.isDisposed) return
    pendingWork = joinWork(pendingWork, FrameWork.ForcedPresent)
    wake()
  }

  function invalidateText(): void {
    if (scheduler.isDisposed) return
    text.clearCache(); textRevision++
    tree.sharedCutover?.directCanvas?.clearLineFitCache()
    tree.layoutDirty = true
    pendingWork = joinWork(pendingWork, FrameWork.Layout)
    for (const overlay of tree.overlays) tree.dirtyOverlayLayouts.add(overlay)
    if (tree.overlays.size > 0) tree.overlaysDirty = true
    wake()
  }

  function fail(error: unknown): void { scheduler.fail(error) }

  function cleanupScene(errors: unknown[]): void {
    for (const cleanup of [
      () => backgroundObservation.clear(), () => themeObservation.clear(), cancelAccessibilityUpdate, () => accessibility?.clear(),
      () => directInteraction.clearDirectState(), () => input.pointer.dispose(),
      () => {
        const c = tree.sharedCutover
        if (!c) return
        c.releaseAllDirectPresentation(); c.releaseAllDirectExternalDraws(tree.sharedBackend); c.releaseAllDirectEffects(tree.sharedBackend)
      },
      () => tree.dispose(), () => { ownedSharedBackend?.dispose(); ownedSharedBackend = undefined }, () => tree.geometry.suspend(),
      () => directScroll.dispose(), () => directSelection.releaseAll(),
      () => lineTextures.dispose(), () => imageTextures.dispose(), () => input.focus.dispose(), () => presenter.dispose(),
    ]) {
      try { cleanup() } catch (error) { errors.push(error) }
    }
  }

  return {
    update(view, opts) {
      if (scheduler.isDisposed) throw new Error("The scene has been unmounted.")
      if (opts?.reload) tree.reload(view, theme)
      else tree.mount(view, theme)
    },
    requestAccessibility() {
      if (scheduler.isDisposed || accessibility || !onAccessibility) return
      accessibility = new AccessibilityTree(directInteraction, input.focus, onAccessibility, wakeAccessibility, onAnnounce)
      wake()
    },
    performAccessibility(action) {
      try { return !scheduler.isDisposed && (accessibility?.perform(action) ?? false) }
      catch (error) { fail(error); return false }
    },
    announce(message, politeness = "polite") {
      if (scheduler.isDisposed) return
      const trimmed = message.trim()
      if (trimmed) onAnnounce?.(trimmed, politeness)
    },
    requestFrame: () => scheduler.request(),
    requestPresent, invalidateText,
    invalidateTextures() {
      if (scheduler.isDisposed) return
      const c = tree.sharedCutover
      if (c) { c.invalidateDirectTextGlyphs(tree.sharedBackend); c.releaseAllDirectExternalDraws(tree.sharedBackend) }
      requestPresent()
    },
    fail,
    dispose: () => scheduler.dispose(),
  }
}
