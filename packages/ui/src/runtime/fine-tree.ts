import { LayoutCache } from "../layout/engine"
import { LayoutValues, type LayoutProperty } from "../layout/values"
import type { GpuDevice } from "../render/gpu-device"
import type { Theme } from "../render/theme"
import { CustomPassContext, GpuDeviceContext, ThemeContext, ViewportWidthContext, type CustomPassHost } from "./context"
import { EffectQueue } from "./effects"
import type { FrameLifetime } from "./frame-scheduler"
import {
  append, applyBranchTransition, createDynamicSlot, currentOverlay, currentTree, deferParentChildren, detachHost, disposeBranch,
  findSlotHost, flushParentChildren, forgetSlots, mountBranch, notifySlotChanged, rebuildParentChildren, slotNodes,
  withTreeContext, type MountedBranch, type SlotItem,
} from "./fine-slots"
import { GeometryQueries } from "./geometry"
import { CAP_GEOMETRY_OBS, hasNodeLaidOut } from "./capability"
import { releaseScrollBindings } from "./host-props"
import { advanceHost, finishHostExitTrack } from "./lifecycle"
import type { TransformSource } from "./presentation"
import {
  batch, catchError, createMemo, createRenderEffect, createSignal, createTreeRoot, getOwner, onCleanup, signal, untracked,
  type Accessor, type ReadonlySignal,
} from "./reactive"
import { readReducedMotion, themeSource } from "./theme-fields"
import {
  PresentationChange, resolveLayoutTransition, resolveTransition, ViewTransition,
  type BranchTransition, type LayoutTransitionProp, type TransitionMode, type TransitionSpec, type ViewTransitionProp,
} from "./transition"
import { clearStage2TemplateBindings, createHostNode, unbindHostShared, type Child, type ExitScope, type FineExitEntry, type FineSlot, type HostNode, type OverlayNode } from "./tree-nodes"
import { SOA_DIRTY_LAYOUT } from "./soa-store"
import { CommandRingWriter, type SharedSceneBackend } from "./shared-scene-bridge"
import {
  PRES_CH_PAINT, PRES_CH_TRANSITION, releaseSharedHandles, SharedCutoverState, tryDirectWriteOpacity,
} from "./shared-layout-cutover"
import { createSpec, hasStatePresentation, type Key, type NumberSource, type ViewStateStyle } from "./views"

export { append, createComponent, currentOverlay, currentTree, insert, withTreeContext } from "./fine-slots"
export {
  Col, createHost, Grid, GridCell, Layout, Layers, mountHost, Paragraph, Rect, Row, ScrollView,
  setHostProp, Spacer, Text,
} from "./host-props"
export { LazyList } from "./lazy-list"

interface RegisterExitOptions {
  popLayout?: boolean
  onComplete?: () => void
}

function collectExitingTransitions(nodes: readonly HostNode[], found?: Set<HostNode>): Set<HostNode> | undefined {
  for (const node of nodes) {
    if (node.transition?.retainsExit) (found ??= new Set()).add(node)
    if (node.children.length) found = collectExitingTransitions(node.children, found)
  }
  return found
}

function visitHosts(nodes: readonly HostNode[], visit: (node: HostNode) => void): void {
  for (const node of nodes) {
    visit(node)
    if (node.children.length) visitHosts(node.children, visit)
  }
}

/** A single exit on a host can publish eagerly. Earlier exits on the same host may share the final projection. */
function lastExitByParent(entries: readonly FineExitEntry[]): Map<HostNode, FineExitEntry> | undefined {
  if (entries.length < 2) return
  let last: Map<HostNode, FineExitEntry> | undefined
  for (const entry of entries) {
    if (!entry.slot || entry.scope.transitions.size) continue
    const host = findSlotHost(entry.slot)
    if (host) (last ??= new Map()).set(host, entry)
  }
  return last
}

function linkSlotExit(entry: FineExitEntry, slot: FineSlot): void {
  entry.slot = slot
  ;(slot.exits ??= []).push(entry)
}

/**
 * Setup-once scene tree implementing `SceneTree` so it plugs directly into `createScene`.
 * Components run once under an `Owner` tree; dynamic props and slots mutate `HostNode`s directly.
 */
export class FineTree {
  sharedBackend?: SharedSceneBackend
  /** Axiom A3 single ordered CommandRing shared across main tree and all overlays. */
  sharedCmd?: CommandRingWriter
  sharedCutover?: SharedCutoverState
  readonly root = createHostNode(createSpec("col", { align: "stretch" }), undefined, undefined, CAP_GEOMETRY_OBS)
  readonly geometry = new GeometryQueries(() => this.wake())
  readonly dirtyPaint = new Set<HostNode>()
  readonly dirtyPaintScopes = new Set<OverlayNode | undefined>()
  readonly dirtyDragRegions = new Set<HostNode>()
  readonly overlays = new Set<OverlayNode>()
  readonly dirtyOverlayLayouts = new Set<OverlayNode>()
  readonly layoutValues = new LayoutValues((node, key) => this.markSizeDirty(node, key), () => this.wake())
  private pendingPresentationFallback = false
  overlaysDirty = false
  layoutDirty = true
  accessibilityDirty = true
  readonly layoutCache = new LayoutCache()

  readonly effects: EffectQueue
  readonly transitions = new Set<HostNode>()
  private readonly exitEntries = new Set<FineExitEntry>()
  private readonly exitParents = new Set<HostNode>()
  private rootDispose?: () => void
  private rootTheme?: ReadonlySignal<Theme>
  private mountingViewport?: HostNode
  private initialized = false
  private reloading = false

  private readonly customPassHost = signal<CustomPassHost | undefined>(undefined)
  private readonly gpu = signal<GpuDevice | undefined>(undefined)
  private readonly viewportWidth = signal(0)
  private refreshInteractHook?: (node: HostNode) => boolean

  constructor(
    private wake: () => void = () => {},
    private onNodeRemoved: (node: HostNode | OverlayNode) => void = () => {},
  ) {
    this.effects = new EffectQueue(() => this.wake())
  }

  /** Attach or swap a zero-callback native/WASM `SharedSceneBackend` for layout cutover. */
  attachSharedBackend(backend: SharedSceneBackend | undefined): void {
    if (this.sharedBackend === backend) return
    if (this.sharedBackend) {
      for (const ov of this.overlays) {
        releaseSharedHandles(ov.root, this.sharedBackend, this.sharedCutover)
        releaseSharedHandles(ov.panel, this.sharedBackend, this.sharedCutover)
        releaseSharedHandles(ov.backdrop, this.sharedBackend, this.sharedCutover)
      }
      releaseSharedHandles(this.root, this.sharedBackend, this.sharedCutover)
    }
    this.sharedBackend = backend
    this.sharedCmd = backend ? new CommandRingWriter(2048) : undefined
    this.sharedCutover = backend ? new SharedCutoverState(this.sharedCmd) : undefined
    this.pendingPresentationFallback = false
    this.layoutDirty = true
    this.layoutCache.invalidateAll()
  }

  private markOverlayShellPaintDirty(overlay: OverlayNode): void {
    const cut = this.sharedCutover
    if (!cut) return
    cut.markPaintDirty(overlay.root)
    cut.markPaintDirty(overlay.panel)
    cut.markPaintDirty(overlay.backdrop)
  }

  private markSharedTopologyParentDirtyImpl(host: HostNode): void {
    const cutover = this.sharedCutover, scope = cutover?.existingScopeFor(host.overlay)
    if (!cutover || !scope || scope.fullSyncNeeded) return
    if (scope.containerIslands.size > 0) {
      for (let cur: HostNode | OverlayNode | undefined = host; cur?.kind === "host"; cur = cur.owner) {
        if (scope.containerIslands.has(cur)) { scope.markIslandDirty(cur); return }
      }
    }
    if (host.sharedHandle && cutover.handleToNode.get(host.sharedHandle) === host) {
      scope.markParentTopologyDirty(host); return
    }
    for (let cur = host.owner; cur?.kind === "host"; cur = cur.owner) {
      if (scope.islandNodes.has(cur)) { scope.markIslandDirty(cur); return }
      if (cur.sharedHandle && cutover.handleToNode.get(cur.sharedHandle) === cur) {
        scope.markParentTopologyDirty(cur); return
      }
    }
  }

  markSharedTopologyDirty(overlay?: OverlayNode): void {
    this.sharedCutover?.markTopologyDirty(overlay)
  }

  markSharedTopologyParentDirty(host: HostNode): void {
    this.markSharedTopologyParentDirtyImpl(host)
  }

  attach(
    wake: () => void, onNodeRemoved: (node: HostNode | OverlayNode) => void,
    customPassHost?: CustomPassHost, gpu?: GpuDevice,
    refreshInteract?: (node: HostNode) => boolean,
  ): void {
    this.wake = wake
    this.onNodeRemoved = onNodeRemoved
    this.refreshInteractHook = refreshInteract
    this.customPassHost.set(customPassHost)
    this.gpu.set(gpu)
  }

  refreshInteract(node: HostNode): boolean {
    return this.refreshInteractHook?.(node) === true
  }

  setViewportWidth(width: number): void { this.viewportWidth.set(width) }

  /**
   * Mount a Setup-once root factory into this tree, disposing any previous root. `theme` becomes the root theme
   * context. A reload is a full remount without enter transitions.
   */
  mount(factory: () => Child, theme?: ReadonlySignal<Theme>, reload = false): void {
    this.unmountRoot()
    this.rootTheme = theme
    const wasReloading = this.reloading
    withTreeContext(this, undefined, () => {
      this.reloading = reload
      try {
        createTreeRoot(this.effects, (dispose, owner) => {
          this.rootDispose = dispose
          const rootContext = new Map<symbol, Accessor<unknown>>([
            [CustomPassContext.id, () => this.customPassHost],
            [GpuDeviceContext.id, () => this.gpu],
            [ViewportWidthContext.id, () => this.viewportWidth],
          ])
          if (theme) rootContext.set(ThemeContext.id, () => theme)
          owner.context = rootContext
          append(this.root, factory())
        })
        this.initialized = true
        this.layoutDirty = true
        this.sharedCutover?.markTopologyDirty()
        this.layoutCache.invalidateAll()
        this.accessibilityDirty = true
      } catch (error) {
        this.unmountRoot()
        throw error
      } finally {
        this.reloading = wasReloading
      }
    })
    this.wake()
  }

  /** Hot reload: tear down the previous root Owner and mount the replacement without enter transitions. */
  reload(factory: () => Child, theme?: ReadonlySignal<Theme>): void {
    this.mount(factory, theme, true)
  }

  get hasReactiveWork(): boolean { return this.effects.hasWork }

  hasPresentationWork(): boolean {
    return this.pendingPresentationFallback || Boolean(this.sharedCutover?.hasPresentationWork)
  }

  clearPresentationChanges(): void {
    this.pendingPresentationFallback = false
    this.sharedCutover?.clearPresChannels()
  }

  private hasDirectPaintWork(): boolean {
    return Boolean(this.sharedCutover && (this.sharedCutover.hasDirectPaintWork || this.sharedCutover.hasMovedOverlay(this.overlays)))
  }

  get hasWork(): boolean {
    return this.layoutDirty || this.overlaysDirty || this.dirtyPaint.size > 0 ||
      this.dirtyPaintScopes.size > 0 || this.hasPresentationWork() || this.dirtyDragRegions.size > 0 ||
      this.hasReactiveWork || this.transitions.size > 0 || this.exitEntries.size > 0 ||
      this.layoutValues.hasWork || this.geometry.hasWork || this.hasDirectPaintWork()
  }

  get activeAnimations(): number { return this.transitions.size + this.layoutValues.activeAnimations }
  flushEffects(frame?: FrameLifetime): void { this.effects.flush(frame) }
  reducedMotion(node: HostNode): boolean { return readReducedMotion(themeSource(node.themeScope, this.rootTheme ?? ThemeContext.defaultValue)) }
  shouldEnterTransition(spec: TransitionSpec): boolean { return !this.reloading && (this.initialized || Boolean(spec.appear)) }

  updateTransitions(now: number, frame?: FrameLifetime): void {
    this.sharedCutover?.clearTransitionChannels()
    if (this.transitions.size === 0 && this.exitEntries.size === 0) return
    let completedCallbacks: (() => void)[] | undefined
    let exitCallbacksByScope: Map<ExitScope, (() => void)[]> | undefined
    const collect = (callback: () => void, phase: "enter" | "exit", scope: ExitScope | undefined): void => {
      if (phase === "exit" && scope) {
        const map = exitCallbacksByScope ??= new Map()
        let list = map.get(scope)
        if (!list) map.set(scope, list = [])
        list.push(callback)
      } else {
        ;(completedCallbacks ??= []).push(callback)
      }
    }
    const advance = (node: HostNode): void => {
      const transition = node.transition
      if (!transition) {
        this.transitions.delete(node)
        return
      }
      const scope = node.exiting
      const changes = transition.advance(now, this.reducedMotion(node), (cb, phase) => collect(cb, phase, scope))
      if (changes & PresentationChange.structure) this.dirtyPaintScopes.add(node.overlay)
      if (changes & PresentationChange.layout) this.invalidateLayout(node)
      if (changes & PresentationChange.spatial) {
        const cut = this.sharedCutover
        if (cut) cut.markPresChannel(node, PRES_CH_TRANSITION)
        else this.pendingPresentationFallback = true
      } else if (changes & PresentationChange.blend) {
        const cut = this.sharedCutover
        if (cut) {
          if (!tryDirectWriteOpacity(node, cut, transition.opacity)) {
            cut.markPresChannel(node, PRES_CH_PAINT)
          }
        } else {
          this.pendingPresentationFallback = true
        }
      }
      if (transition.exitDone && node.exiting) finishHostExitTrack(node)
      if (transition.done) this.transitions.delete(node)
    }
    for (const node of [...this.transitions]) advance(node)
    const notify = (callbacks: readonly (() => void)[]) => {
      for (const callback of callbacks) {
        if (frame?.isDisposed) break
        untracked(callback)
      }
    }
    let ranOnComplete = false
    const settling = [...this.exitEntries]
    const last = lastExitByParent(settling)
    try {
      for (const entry of settling) {
        if (!this.exitEntries.has(entry) || entry.scope.transitions.size > 0) continue
        const slot = entry.slot
        this.releaseExit(entry)
        if (slot) {
          const host = findSlotHost(slot)
          if (host) {
            const final = last?.get(host)
            if (final && final !== entry) {
              this.exitParents.add(host)
              deferParentChildren(host)
            } else {
              rebuildParentChildren(host)
              this.markSharedTopologyParentDirty(host)
            }
            this.invalidateLayout(host)
            this.dirtyPaintScopes.add(host.overlay)
          }
        }
        entry.dispose()
        if (entry.overlay) this.cleanupOverlay(entry.overlay)
        else for (const n of entry.nodes) this.cleanupHostTree(n)
        const scopeCallbacks = exitCallbacksByScope?.get(entry.scope)
        if (scopeCallbacks) {
          exitCallbacksByScope!.delete(entry.scope)
          notify(scopeCallbacks)
        }
        if (frame?.isDisposed) return
        if (entry.onComplete) {
          ranOnComplete = true
          untracked(entry.onComplete)
          if (frame?.isDisposed) return
        }
      }
    } finally {
      if (this.exitParents.size) this.flushExitParents()
    }
    // Prime transitions created synchronously by `mode="wait"` completion callbacks so their clock starts on this frame.
    if (ranOnComplete) {
      for (const node of [...this.transitions]) {
        if (node.transition?.isPending) advance(node)
      }
    }
    if (exitCallbacksByScope) {
      for (const callbacks of exitCallbacksByScope.values()) notify(callbacks)
    }
    if (completedCallbacks) notify(completedCallbacks)
  }

  advanceLayoutValues(now: number): void {
    this.layoutValues.advance(now)
  }

  private markSharedNodeOrEnclosingIsland(
    node: HostNode,
    invalidateIsland: boolean,
    clearLayoutCache = true,
    directSynced = false,
  ): void {
    const cutover = this.sharedCutover, scope = cutover?.existingScopeFor(node.overlay)
    if (!cutover || !scope) return
    if (invalidateIsland && scope.islandNodes.has(node)) {
      // Content invalidates measurement evidence only. Size, kind and layout props
      // independently request a Block B write, including when local reflow fails.
      scope.dirtyIslands.add(node)
      if (clearLayoutCache) this.layoutCache.invalidate(node)
      return
    }
    if (scope.containerIslands.size > 0) {
      for (let cur = node.owner; cur?.kind === "host"; cur = cur.owner) {
        if (scope.containerIslands.has(cur)) {
          scope.markIslandDirty(cur)
          if (clearLayoutCache) this.layoutCache.invalidate(node)
          return
        }
      }
    }
    if (node.sharedHandle && cutover.handleToNode.get(node.sharedHandle) === node) {
      if (directSynced && !scope.islandNodes.has(node)) {
        scope.markDirectDirty(node)
      } else {
        scope.markNodeDirty(node)
      }
      if (scope.islandNodes.has(node)) {
        scope.markIslandDirty(node)
        if (clearLayoutCache) this.layoutCache.invalidate(node)
      }
      return
    }
    for (let cur = node.owner; cur?.kind === "host"; cur = cur.owner) {
      if (scope.islandNodes.has(cur)) {
        scope.markIslandDirty(cur)
        if (clearLayoutCache) this.layoutCache.invalidate(node)
        return
      }
      if (cur.sharedHandle && cutover.handleToNode.get(cur.sharedHandle) === cur) {
        scope.markNodeDirty(cur)
        return
      }
    }
    // Detached node still being constructed (no synced handle or ancestor): its props will be
    // synced when its subtree attaches to a mounted parent.
    if (node.sharedHandle) scope.markNodeDirty(node)
  }

  private scheduleLayoutDirty(target?: HostNode | OverlayNode): void {
    if (target?.kind === "host" && this.isMountingViewportChild(target)) return
    const overlay = target?.kind === "overlay" ? target : target?.overlay
    if (overlay) {
      this.dirtyOverlayLayouts.add(overlay)
      this.overlaysDirty = true
    } else {
      this.layoutDirty = true
    }
    this.wake()
  }

  invalidateLayout(target?: HostNode | OverlayNode, directSynced = false): void {
    if (target) {
      this.layoutCache.invalidate(target)
      if (target.kind === "host") {
        this.markSharedNodeOrEnclosingIsland(target, false, true, directSynced)
      }
    } else {
      this.layoutCache.invalidateAll()
      if (this.sharedBackend && this.root.sharedHandle) {
        this.sharedBackend.markDirty(this.root.sharedHandle, SOA_DIRTY_LAYOUT)
      }
      this.sharedCutover?.markTopologyDirty()
    }
    this.scheduleLayoutDirty(target)
  }

  isMountingViewportChild(node: HostNode): boolean {
    const viewport = this.mountingViewport
    if (!viewport || viewport.overlay !== node.overlay) return false
    for (let parent = node.owner; parent?.kind === "host"; parent = parent.owner) {
      if (parent === viewport) return true
    }
    return false
  }

  get viewportMountOwner(): HostNode | undefined {
    return this.mountingViewport
  }

  withViewportMount<T>(node: HostNode, fn: () => T): T {
    const prev = this.mountingViewport
    this.mountingViewport = node
    try {
      return fn()
    } finally {
      this.mountingViewport = prev
    }
  }

  markPaintDirty(node: HostNode): void {
    this.dirtyPaint.add(node)
    this.sharedCutover?.markPaintDirty(node)
    this.wake()
  }

  markTextDirty(node: HostNode): void {
    this.dirtyPaint.add(node)
    this.layoutCache.invalidate(node)
    this.markSharedNodeOrEnclosingIsland(node, true, false)
    this.scheduleLayoutDirty(node)
  }

  markSizeDirty(node: HostNode, _key: LayoutProperty, directSynced = false): void {
    this.invalidateLayout(node, directSynced)
  }

  markPresentationDirty(node: HostNode): void {
    const cut = this.sharedCutover
    if (cut) {
      cut.markPresChannel(node, PRES_CH_PAINT)
    } else {
      this.pendingPresentationFallback = true
    }
    this.wake()
  }

  markPaintScopeDirty(overlay?: OverlayNode): void {
    this.dirtyPaintScopes.add(overlay)
    this.wake()
  }

  markAccessibilityDirty(node?: HostNode): void {
    if (node) {
      node.accessibilityObservation?.invalidate()
      return
    }
    this.accessibilityDirty = true
    this.wake()
  }

  markDragRegionDirty(node: HostNode): void {
    this.dirtyDragRegions.add(node)
    this.sharedCutover?.markNodeDirty(node)
    this.wake()
  }

  markOverlaysDirty(): void {
    this.overlaysDirty = true
    this.wake()
  }

  requestWake(): void {
    this.wake()
  }

  syncTransition(
    node: HostNode,
    props: { transition?: ViewTransitionProp; transform?: TransformSource; opacity?: NumberSource; layoutTransition?: LayoutTransitionProp; layoutId?: string },
    allowEnter = true, promoteFromIdle = false, forcePresentation = false,
  ): void {
    const prop = props.transition, resolved = resolveTransition(prop)
    const flip = resolveLayoutTransition(props.layoutTransition, props.layoutId)
    const statePresentation = hasStatePresentation(node.spec)
    const hasBaseOpacity = typeof props.opacity === "object" || (typeof props.opacity === "number" && props.opacity !== 1 && resolved.opacity !== undefined)
    const needsPresentation = forcePresentation || props.transform !== undefined || hasBaseOpacity ||
      (node.transition !== undefined && (resolved.transform !== undefined || resolved.opacity !== undefined || statePresentation))
    if (!resolved.retainsExit && !needsPresentation && !flip) {
      if (node.transition) {
        if (node.exiting) finishHostExitTrack(node)
        const resized = node.transition.resizes
        node.transition.dispose(); node.transition = undefined
        this.transitions.delete(node); this.dirtyPaintScopes.add(node.overlay)
        if (resized) this.invalidateLayout(node)
      }
      return
    }
    if (node.transition) {
      const { resizes: resized, fades: faded, tracksOpacity: tracked } = node.transition
      if (prop !== node.transition.rawProp) {
        node.transition.configure(prop, resolved)
        if (node.exiting && !node.transition.retainsExit) finishHostExitTrack(node)
      }
      if (!flip && node.transition.clearFlip()) this.dirtyPaintScopes.add(node.overlay)
      node.transition.configurePresentation(props.transform, props.opacity, forcePresentation || statePresentation, promoteFromIdle)
      if (faded !== node.transition.fades) this.markPaintScopeDirty(node.overlay)
      else if (tracked !== node.transition.tracksOpacity) this.markPresentationDirty(node)
      if (resized !== node.transition.resizes) { this.invalidateLayout(node); this.dirtyPaintScopes.add(node.overlay) }
      if (!node.transition.done && !this.transitions.has(node)) { this.transitions.add(node); this.wake() }
    } else {
      const reduced = untracked(() => this.reducedMotion(node))
      const shouldEnter = allowEnter && resolved.retainsExit && this.shouldEnterTransition(resolved.spec)
      const transition = new ViewTransition(prop, shouldEnter && !reduced, () => { this.transitions.add(node); this.wake() },
        this.layoutValues.animations, shouldEnter && reduced, resolved)
      node.transition = transition
      if (needsPresentation) transition.configurePresentation(props.transform, props.opacity, forcePresentation || statePresentation, promoteFromIdle)
      if (!transition.done) this.transitions.add(node)
      this.dirtyPaintScopes.add(node.overlay)
      if (transition.resizes) this.invalidateLayout(node)
      this.wake()
    }
    if (node.presentationOverride) node.transition.setOverride(node.presentationOverride, true)
  }

  /** Lazily attach a presentation transition when a dormant pseudo-state (`active:scale-*`, `disabled:opacity-*`, etc.) activates. */
  promoteStatePresentation(
    node: HostNode,
    transform: ViewStateStyle["transform"],
    opacity: number | undefined,
    snap: boolean,
  ): void {
    this.syncTransition(node, node.spec.props, false, hasNodeLaidOut(node), true)
    const transition = node.transition
    if (!transition) return
    transition.setOverride({ transform, opacity }, snap)
    if (!transition.done) this.transitions.add(node)
  }

  /**
   * Start exit transitions for `nodes` when possible; otherwise dispose and clean up immediately (firing any
   * `onExitComplete` callbacks cleanly after disposal when reduced motion skips the exit animation).
   */
  exitOrDispose(
    slot: FineSlot | undefined,
    nodes: HostNode[],
    dispose: (() => void) | undefined,
    options?: RegisterExitOptions,
    overlay?: OverlayNode,
  ): FineExitEntry | undefined {
    const started = nodes.length === 0 || !dispose || this.reloading
      ? undefined : this.startExit(slot, nodes, dispose, overlay, options)
    if (started && !Array.isArray(started)) return started
    dispose?.()
    if (overlay) this.cleanupOverlay(overlay)
    else for (let i = 0; i < nodes.length; i++) this.cleanupHostTree(nodes[i])
    if (started) for (let i = 0; i < started.length; i++) untracked(started[i])
    return undefined
  }

  /**
   * Retain `nodes` while their exit transitions run. Returns the entry, or the `onExitComplete` callbacks to run when
   * reduced motion skips every exit, or `undefined` when nothing has an exit transition.
   */
  private startExit(
    slot: FineSlot | undefined, nodes: HostNode[], dispose: () => void, overlay: OverlayNode | undefined,
    options: RegisterExitOptions | undefined,
  ): FineExitEntry | (() => void)[] | undefined {
    const exiting = collectExitingTransitions(nodes)
    if (!exiting) return undefined
    let allReduced = true
    for (const node of exiting) {
      if (node.exiting || !untracked(() => this.reducedMotion(node))) {
        allReduced = false
        break
      }
    }
    if (allReduced) {
      const callbacks: (() => void)[] = []
      for (const node of exiting) {
        const cb = node.transition?.spec.onExitComplete
        if (cb) callbacks.push(cb)
      }
      return callbacks
    }
    const host = slot ? findSlotHost(slot) : undefined
    const scope: ExitScope = {
      root: overlay ?? nodes[0],
      overlay: overlay ?? host?.overlay ?? nodes[0]?.overlay,
      popLayout: options?.popLayout || undefined,
      transitions: exiting,
    }
    const retain = { type: "retain", scope } as const
    visitHosts(nodes, node => {
      if (advanceHost(node, retain) === "startExit" && exiting.has(node)) node.transition!.target(true)
      this.sharedCutover?.markPaintDirty(node)
    })
    if (overlay) {
      overlay.exiting = scope
      this.markOverlayShellPaintDirty(overlay)
    }
    for (const node of exiting) this.transitions.add(node)
    const entry: FineExitEntry = { scope, nodes, dispose, slot, overlay, onComplete: options?.onComplete }
    this.exitEntries.add(entry)
    if (slot) linkSlotExit(entry, slot)
    this.dirtyPaintScopes.add(scope.overlay)
    this.markOverlaysDirty()
    return entry
  }

  private releaseExit(entry: FineExitEntry, restore = false): boolean {
    if (!this.exitEntries.delete(entry)) return false
    const exits = entry.slot?.exits
    if (exits) {
      const index = exits.indexOf(entry)
      if (index >= 0) exits.splice(index, 1)
    }
    if (entry.overlay) {
      entry.overlay.exiting = undefined
      this.markOverlayShellPaintDirty(entry.overlay)
    }
    const release = { type: "release", scope: entry.scope, restore } as const
    visitHosts(entry.nodes, node => {
      if (advanceHost(node, release) === "reverseExit" && node.transition?.retainsExit) {
        node.transition.target(false)
        this.transitions.add(node)
      }
      if (restore) this.sharedCutover?.markPaintDirty(node)
    })
    return true
  }

  /** Releasing the last claim reverses the physical exit. Nested exits keep their own tracks and owners. */
  restoreExit(entry: FineExitEntry): boolean {
    if (!this.releaseExit(entry, true)) return false
    this.dirtyPaintScopes.add(entry.scope.overlay)
    this.markOverlaysDirty()
    return true
  }

  restoreOverlay(overlay: OverlayNode): boolean {
    if (overlay.exiting) {
      for (const entry of this.exitEntries) if (entry.overlay === overlay) return this.restoreExit(entry)
    }
    return false
  }

  /** Dispose the slot's exits without firing completion callbacks. */
  cancelSlotExits(slot: FineSlot): void {
    const exits = slot.exits
    if (!exits) return
    slot.exits = undefined
    for (const entry of exits) {
      if (!this.releaseExit(entry)) continue
      entry.dispose()
      for (const node of entry.nodes) this.cleanupHostTree(node)
    }
  }

  cleanupHostTree(node: HostNode, isSubtreeRoot = true, freedParent?: HostNode): void {
    if (!detachHost(node)) return
    node.measureWidthObservation?.clear()
    node.measureHeightObservation?.clear()
    if (node.accessibilityObservation) { node.accessibilityObservation.clear(); node.accessibilityObservation = undefined }
    node.customLayout?.dispose()
    if (node.transition) { node.transition.dispose(); this.transitions.delete(node) }
    if (node.spec.kind === "scroll") releaseScrollBindings(node)
    if (this.dirtyPaint.size) this.dirtyPaint.delete(node)
    if (this.dirtyDragRegions.size) this.dirtyDragRegions.delete(node)
    if (this.exitParents.size) this.exitParents.delete(node)
    node.layoutValid = node.layoutParent = undefined
    this.layoutValues.remove(node)
    const cutover = this.sharedCutover
    const hasElided = node.templateElidedSlots !== undefined || node.templateStage2 !== undefined
    const h = this.sharedBackend ? (node.sharedHandle ?? 0) : 0
    const freedByAncestor = Boolean(
      freedParent !== undefined && h && cutover && cutover.handleToParent.get(h) === freedParent,
    )
    const freeSubtreeHere = Boolean(
      !freedByAncestor && h && (hasElided || (isSubtreeRoot && node.children.length > 0 && cutover !== undefined)),
    )
    const nextFreedParent = (freedByAncestor || freeSubtreeHere) && h ? node : undefined
    for (const child of node.children) this.cleanupHostTree(child, false, nextFreedParent)
    if (this.sharedBackend && h) {
      unbindHostShared(node, false)
      clearStage2TemplateBindings(node)
      if (freedByAncestor) {
        // Ancestor's `CMD_FREE_SUBTREE` frees this linked Rust handle top-down; only clear JS sidecars.
        cutover!.removeNode(node, h, false)
      } else if (cutover) {
        if (freeSubtreeHere) cutover.queueFreeSubtree(node, h, isSubtreeRoot)
        else cutover.queueFreeNode(node, h, isSubtreeRoot)
      } else if (hasElided && this.sharedBackend.freeSubtree) {
        this.sharedBackend.freeSubtree(h)
      } else {
        this.sharedBackend.freeNode(h)
      }
    } else {
      cutover?.deletePresChannelNode(node)
      if (hasElided) clearStage2TemplateBindings(node)
    }
    this.onNodeRemoved(node)
  }

  cleanupOverlay(node: OverlayNode): void {
    if (node.exiting) {
      for (const entry of this.exitEntries) if (entry.overlay === node) { this.releaseExit(entry); break }
      node.exiting = undefined
    }
    this.overlays.delete(node); this.dirtyOverlayLayouts.delete(node); this.dirtyPaintScopes.delete(node)
    this.overlaysDirty = true
    this.cleanupHostTree(node.root); this.cleanupHostTree(node.panel); this.cleanupHostTree(node.backdrop)
    this.sharedCutover?.disposeOverlayScope(node, this.sharedBackend)
    this.onNodeRemoved(node)
  }

  private flushExitParents(): void {
    for (const host of this.exitParents) { flushParentChildren(host); this.markSharedTopologyParentDirty(host) }
    this.exitParents.clear()
  }

  private unmountRoot(): void {
    this.flushExitParents()
    if (this.rootDispose) { const dispose = this.rootDispose; this.rootDispose = undefined; dispose() }
    for (const entry of this.exitEntries) {
      entry.dispose()
      if (entry.overlay) this.cleanupOverlay(entry.overlay)
      else for (const n of entry.nodes) this.cleanupHostTree(n)
    }
    this.exitEntries.clear()
    for (const overlay of [...this.overlays]) this.cleanupOverlay(overlay)
    for (const child of this.root.children) this.cleanupHostTree(child)
    this.root.children = []; this.root.layoutChildren = []; this.root.paintChildren = undefined
    forgetSlots(this.root)
    this.dirtyPaint.clear(); this.dirtyPaintScopes.clear(); this.dirtyDragRegions.clear()
    this.dirtyOverlayLayouts.clear(); this.transitions.clear()
    this.pendingPresentationFallback = this.overlaysDirty = false
    this.layoutDirty = this.accessibilityDirty = true
    this.sharedCutover?.reset(this.sharedBackend)
    this.layoutCache.invalidateAll()
  }

  dispose(): void {
    this.unmountRoot()
    if (this.sharedBackend) releaseSharedHandles(this.root, this.sharedBackend, this.sharedCutover)
    this.gpu.set(undefined)
  }
}

export interface ShowProps<T> {
  when: T | undefined | null | false
  keyed?: boolean
  fallback?: Child
  mode?: TransitionMode
  /** Applied to direct root host nodes of the rendered branch unless a node declares its own `transition`. */
  transition?: BranchTransition<T | undefined | null | false, T | undefined | null | false>
  children: Child | ((item: Accessor<NonNullable<T>>) => Child)
}

function resolveBranchTransition<Prev, Next>(
  prop: BranchTransition<Prev, Next> | undefined,
  previous: Prev,
  next: Next,
): TransitionSpec | undefined {
  if (prop === undefined) return undefined
  return typeof prop === "function" ? untracked(() => prop(previous, next)) : prop
}

interface ConditionalProps<T> {
  mode?: TransitionMode
  transition?: BranchTransition<T, T>
}

/** Show and Switch differ in selection and reversibility; they publish and retire branches identically. */
function conditionalSlot<T>(
  props: ConditionalProps<T>, selection: Accessor<T>, initial: T, render: (value: T) => Child,
  reversible?: (value: T) => boolean,
): FineSlot {
  const tree = currentTree()
  const overlay = currentOverlay()
  const owner = getOwner()
  const slot: FineSlot = { kind: "slot", items: [], exitsFirst: true }
  let live: MountedBranch | undefined
  let retained: { entry: FineExitEntry; branch: MountedBranch } | undefined
  let waiting: { from: T; value: T; spec?: TransitionSpec } | undefined
  let last = initial

  function publish(branch: MountedBranch): void {
    live = branch
    slot.items = branch.items
    notifySlotChanged(tree, slot)
  }

  function mount(value: T, spec?: TransitionSpec): void {
    withTreeContext(tree, overlay, () => publish(mountBranch(tree, owner, slot, () => render(value), spec)))
  }

  onCleanup(() => {
    waiting = undefined
    retained = undefined
    slot.items = []
    if (live) disposeBranch(tree, live)
    tree.cancelSlotExits(slot)
  })

  createRenderEffect(() => {
    const value = selection()
    const from = waiting ? waiting.from : last
    const mode = untracked(() => props.mode)
    const transition = untracked(() => props.transition)
    const spec = resolveBranchTransition(transition, from, value)
    last = value
    const restore = reversible?.(value) ? retained : undefined

    if (waiting && !restore) {
      waiting.value = value
      waiting.spec = spec
      return
    }

    const previous = live
    if (previous) {
      live = undefined
      slot.items = []
      if (spec !== undefined || typeof transition === "function") applyBranchTransition(tree, previous.items, spec, true)
      const pending = mode === "wait" && !restore ? { from, value, spec } : undefined
      const canRestore = reversible && !reversible(value)
      let entry: FineExitEntry | undefined
      entry = tree.exitOrDispose(slot, slotNodes(previous.items), previous.dispose, {
        popLayout: mode === "popLayout",
        onComplete: pending || canRestore ? () => {
          if (retained?.entry === entry) retained = undefined
          if (pending && waiting === pending) {
            waiting = undefined
            mount(pending.value, pending.spec)
          }
        } : undefined,
      })
      if (entry) {
        if (canRestore) retained = { entry, branch: previous }
        if (pending) {
          waiting = pending
          notifySlotChanged(tree, slot)
          return
        }
      }
    }
    if (restore) {
      retained = undefined
      if (tree.restoreExit(restore.entry)) {
        waiting = undefined
        publish(restore.branch)
        return
      }
    }
    mount(value, spec)
  })
  return slot
}

/** Only a keyed Show remounts on a change between two truthy values. */
export function Show<T>(props: ShowProps<T>): FineSlot {
  type Value = ShowProps<T>["when"]
  const keyed = props.keyed === true
  const condition = createMemo(() => keyed ? props.when : Boolean(props.when))
  const lastTruthy = createMemo<NonNullable<T>>(prev => {
    const value = props.when
    return value ? value as NonNullable<T> : prev!
  })
  return conditionalSlot<Value>(props, () => {
    const value = condition()
    return keyed ? value as Value : untracked(() => props.when)
  }, undefined, value => {
    if (!value) return "fallback" in props ? () => props.fallback : undefined
    const body = props.children
    return typeof body === "function"
      ? (body as (item: Accessor<NonNullable<T>>) => Child)(keyed ? () => value as NonNullable<T> : lastTruthy)
      : body
  }, keyed ? undefined : Boolean)
}

export interface MatchProps<T> {
  when: T | undefined | null | false
  children: Child | ((item: Accessor<NonNullable<T>>) => Child)
}

interface MatchDescriptor {
  readonly kind: "match"
  readonly props: MatchProps<unknown>
}

export function Match<T>(props: MatchProps<T>): Child {
  return ({ kind: "match", props } as unknown) as Child
}

export interface SwitchProps {
  fallback?: Child
  mode?: TransitionMode
  /** Receives `(previousBranchIndex, nextBranchIndex)` where `-1` represents `fallback`. */
  transition?: BranchTransition<number, number>
  children: Child
}

export function Switch(props: SwitchProps): FineSlot {
  function matches(): MatchDescriptor[] {
    const out: MatchDescriptor[] = []
    function visit(child: unknown): void {
      if (typeof child === "function") visit(child())
      else if (Array.isArray(child)) for (const item of child) visit(item)
      else if ((child as MatchDescriptor | null)?.kind === "match") out.push(child as MatchDescriptor)
    }
    visit(props.children)
    return out
  }
  const selected = createMemo(() => matches().findIndex(match => Boolean(match.props.when)))
  return conditionalSlot(props, selected, -1, index => {
    const match = index < 0 ? undefined : matches()[index]
    if (!match) return "fallback" in props ? () => props.fallback : undefined
    const item = createMemo<unknown>(prev => match.props.when || prev)
    const body = match.props.children
    return typeof body === "function" ? (body as (item: Accessor<unknown>) => Child)(item) : body
  })
}

export interface ForProps<T> {
  each: readonly T[] | undefined | null | false
  /**
   * Identity of an item, for lists whose item objects are replaced on edit. A row is kept while its key stays in the
   * list and keeps the first item it was built with, so it should own the state that follows the edits. Defaults to
   * the item itself. It is not called `key` because JSX drops that attribute from components.
   */
  itemKey?: (item: T) => Key
  fallback?: Child
  mode?: "sync" | "popLayout"
  /** Applied to direct root host nodes of each item (and fallback if present). */
  transition?: TransitionSpec
  children: (item: T, index: Accessor<number>) => Child
}

/**
 * Shared fallback & cleanup helper for reactive list slots (`For` keyed vs `Index` index-keyed).
 * Keeps fallback mounting, exit/disposal, and slot teardown uniform across both list reconciliation policies.
 */
function reconcileListFallback(
  tree: FineTree,
  parentOwner: ReturnType<typeof getOwner>,
  slot: FineSlot,
  current: MountedBranch | undefined,
  empty: boolean,
  props: { fallback?: Child },
  spec?: TransitionSpec,
): MountedBranch | undefined {
  if (!empty || !("fallback" in props)) return undefined
  return current ?? mountBranch(tree, parentOwner, slot, () => () => props.fallback, spec)
}

function retireListFallback(
  tree: FineTree, slot: FineSlot, previous: MountedBranch | undefined, next: MountedBranch | undefined,
  spec?: TransitionSpec, popLayout?: boolean,
): void {
  if (!previous || previous === next) return
  if (spec !== undefined) applyBranchTransition(tree, previous.items, spec, true)
  if (spec !== undefined || popLayout !== undefined) {
    tree.exitOrDispose(slot, slotNodes(previous.items), previous.dispose, { popLayout })
  } else {
    disposeBranch(tree, previous)
  }
}

function cleanupListSlot(
  tree: FineTree,
  slot: FineSlot,
  fallback: MountedBranch | undefined,
  branches: readonly MountedBranch[],
  extraExitSlots?: Iterable<{ slot: FineSlot }>,
): void {
  if (fallback) disposeBranch(tree, fallback)
  for (const row of branches) disposeBranch(tree, row)
  if (extraExitSlots) for (const exit of extraExitSlots) tree.cancelSlotExits(exit.slot)
  tree.cancelSlotExits(slot)
  slot.items = []
}

/** Reference-keyed (or custom `key`-keyed) list primitive; each item runs Setup-once under its own Owner. */
export function For<T>(props: ForProps<T>): FineSlot {
  const tree = currentTree()
  const overlay = currentOverlay()
  const parentOwner = getOwner()
  const slot: FineSlot = { kind: "slot", items: [], exitsFirst: true, keyed: true }

  interface ForItem extends MountedBranch {
    key: unknown
    index: number
    setIndex: (index: number) => void
  }
  interface ForExit {
    slot: FineSlot
    before: unknown
    index: number
  }

  let current = new Map<unknown, ForItem>()
  let ordered: ForItem[] = []
  const exits = new Set<ForExit>()
  let deadExits = 0
  const noAnchor = Symbol()
  let fallback: MountedBranch | undefined

  function project(): SlotItem[] {
    deadExits = 0
    const buckets = exits.size ? new Map<number, FineSlot[]>() : undefined
    for (const exit of exits) {
      const position = current.get(exit.before)?.index ?? Math.min(exit.index, ordered.length)
      exit.index = position
      const bucket = buckets!.get(position)
      if (bucket) bucket.push(exit.slot)
      else buckets!.set(position, [exit.slot])
    }
    const items: SlotItem[] = []
    for (let i = 0; i <= ordered.length; i++) {
      const bucket = buckets?.get(i)
      if (bucket) for (const exit of bucket) items.push(exit)
      const branch = ordered[i] ?? (ordered.length === 0 ? fallback : undefined)
      if (branch) for (const item of branch.items) items.push(item)
    }
    return items
  }

  function retire(row: ForItem, before: ForItem | undefined, spec: TransitionSpec | undefined, popLayout: boolean): void {
    if (spec !== undefined) applyBranchTransition(tree, row.items, spec, true)
    const entry = tree.exitOrDispose(undefined, slotNodes(row.items), row.dispose, { popLayout })
    if (!entry) return
    const exitSlot: FineSlot = { kind: "slot", parentSlot: slot, items: [] }
    linkSlotExit(entry, exitSlot)
    const record = { slot: exitSlot, before: before ? before.key : noAnchor, index: row.index }
    exits.add(record)
    entry.onComplete = () => {
      exits.delete(record)
      deadExits++
      // Empty exit slots contribute no hosts. Compact them once they reach the active count (or when none remain).
      if (exits.size === 0 || (deadExits >= 32 && deadExits >= exits.size)) slot.items = project()
    }
  }

  onCleanup(() => cleanupListSlot(tree, slot, fallback, ordered, exits))

  function copyPrefix(length: number) {
    const order = ordered.slice(0, length)
    const byKey = new Map<unknown, ForItem>()
    for (const row of order) byKey.set(row.key, row)
    return { order, byKey }
  }

  createRenderEffect(() => {
    const list = props.each || []
    const keyOf = props.itemKey
    const spec = untracked(() => props.transition)
    const popLayout = untracked(() => props.mode) === "popLayout"
    withTreeContext(tree, overlay, () => {
      let next: ReturnType<typeof copyPrefix> | undefined
      const created: ForItem[] = []
      let nextFallback: MountedBranch | undefined
      try {
        for (let i = 0; i < list.length; i++) {
          const item = list[i]
          const key = keyOf ? keyOf(item) : item
          let row = current.get(key)
          if (!next && row && row === ordered[i]) continue
          next ??= copyPrefix(i)
          if (!row || next.byKey.has(key)) {
            let currentIdx = i
            let indexSig: readonly [() => number, (v: number) => void] | undefined
            const readIndex = () => (indexSig ??= createSignal(currentIdx))[0]()
            const setIndex = (nextIdx: number) => { currentIdx = nextIdx; indexSig?.[1](nextIdx) }
            const branch = mountBranch(tree, parentOwner, slot, () => props.children(item, readIndex), spec)
            row = { ...branch, key, index: i, setIndex }
            created.push(row)
          }
          if (!next.byKey.has(key)) next.byKey.set(key, row)
          next.order.push(row)
        }
        nextFallback = reconcileListFallback(tree, parentOwner, slot, fallback, list.length === 0, props, spec)
      } catch (error) {
        for (const row of created) disposeBranch(tree, row)
        throw error
      }
      if (!next && ordered.length === list.length && fallback === nextFallback) return
      next ??= copyPrefix(list.length)

      // Each maximal run of removed rows shares its first surviving right neighbour. Retire in source order.
      for (let i = 0; i < ordered.length;) {
        if (next.byKey.get(ordered[i].key) === ordered[i]) { i++; continue }
        let end = i + 1
        while (end < ordered.length && next.byKey.get(ordered[end].key) !== ordered[end]) end++
        const before = ordered[end]
        while (i < end) retire(ordered[i++], before, spec, popLayout)
      }
      retireListFallback(tree, slot, fallback, nextFallback, spec, popLayout)
      fallback = nextFallback
      current = next.byKey
      ordered = next.order
      for (let i = 0; i < ordered.length; i++) {
        const row = ordered[i]
        if (row.index !== i) {
          row.index = i
          row.setIndex(i)
        }
      }
      slot.items = project()
      notifySlotChanged(tree, slot)
    })
  })
  return slot
}

export interface IndexProps<T> {
  each: readonly T[] | undefined | null | false
  fallback?: Child
  children: (item: Accessor<T>, index: number) => Child
}

/** Index-keyed list primitive (ideal for primitive arrays): reuses Owners by index and updates `item` signal. */
export function Index<T>(props: IndexProps<T>): FineSlot {
  const tree = currentTree()
  const overlay = currentOverlay()
  const parentOwner = getOwner()
  const slot: FineSlot = { kind: "slot", items: [] }

  interface IndexItem extends MountedBranch { setItem: (value: T) => void }
  const entries: IndexItem[] = []
  let fallback: MountedBranch | undefined

  onCleanup(() => cleanupListSlot(tree, slot, fallback, entries))

  createRenderEffect(() => {
    const list = props.each || []
    withTreeContext(tree, overlay, () => {
      const length = entries.length
      let nextFallback: MountedBranch | undefined
      try {
        for (let i = length; i < list.length; i++) {
          const [item, setItem] = createSignal(list[i])
          const branch = mountBranch(tree, parentOwner, slot, () => props.children(item, i))
          entries.push({ ...branch, setItem: value => setItem(() => value) })
        }
        nextFallback = reconcileListFallback(tree, parentOwner, slot, fallback, list.length === 0, props)
      } catch (error) {
        while (entries.length > length) disposeBranch(tree, entries.pop()!)
        throw error
      }
      for (let i = 0; i < Math.min(length, list.length); i++) entries[i].setItem(list[i])
      if (length === list.length && fallback === nextFallback) return
      while (entries.length > list.length) {
        const row = entries.pop()!
        tree.exitOrDispose(slot, slotNodes(row.items), row.dispose)
      }
      retireListFallback(tree, slot, fallback, nextFallback)
      fallback = nextFallback
      const items: SlotItem[] = []
      for (const row of entries) for (const item of row.items) items.push(item)
      slot.items = fallback?.items ?? items
      notifySlotChanged(tree, slot)
    })
  })
  return slot
}

export interface ErrorBoundaryProps {
  /** Fallback view rendered when a descendant throws during setup or reactive updates. */
  fallback: Child | ((error: unknown, reset: () => void) => Child)
  /** Optional observer invoked whenever this boundary catches an error. */
  onError?: (error: unknown) => void
  children?: Child
}

/** Catch synchronous setup and reactive errors from descendant components and render a local fallback. */
export function ErrorBoundary(props: ErrorBoundaryProps): FineSlot {
  const tree = currentTree()
  const overlay = currentOverlay()
  const parentOwner = getOwner()
  const [caught, setCaught] = createSignal<{ error: unknown } | undefined>(undefined, { equals: false })
  const [attempt, setAttempt] = createSignal(0)
  const slot: FineSlot = { kind: "slot", items: [] }
  let live: MountedBranch | undefined
  let disposed = false

  function clear(): void {
    slot.items = []
    if (live) disposeBranch(tree, live)
    live = undefined
    tree.cancelSlotExits(slot)
  }

  function reset(): void {
    if (!disposed) batch(() => {
      setCaught(undefined)
      setAttempt(n => n + 1)
    })
  }
  onCleanup(() => {
    disposed = true
    clear()
  })

  function fallback(error: unknown): MountedBranch {
    // Mount under the boundary's parent so an error in the fallback reaches the enclosing boundary.
    return mountBranch(tree, parentOwner, slot, () => {
      const render = props.fallback
      return typeof render === "function" ? render(error, reset) : () => props.fallback as Child
    })
  }

  createRenderEffect(() => {
    const activeError = caught()
    attempt()
    clear()
    withTreeContext(tree, overlay, () => {
      if (activeError) live = fallback(activeError.error)
      else {
        let mounting = true
        let failure: { error: unknown } | undefined
        live = mountBranch(tree, parentOwner, slot, () => catchError(
          () => createDynamicSlot(tree, overlay, () => props.children, getOwner(), slot),
          error => {
            if (disposed || failure) return
            failure = { error }
            if (!mounting) {
              untracked(() => props.onError?.(error))
              setCaught(failure)
            }
          },
        ))
        mounting = false
        if (failure) {
          clear()
          untracked(() => props.onError?.(failure!.error))
          live = fallback(failure.error)
        }
      }
      slot.items = live.items
      notifySlotChanged(tree, slot)
    })
  })

  return slot
}
