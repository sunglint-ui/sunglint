import { viewportLayoutOf } from "../layout/protocol"
import { envelopeBox } from "../render/box"
import {
  DirectDrawCanvas, releaseDirectExternalDrawState,
  type DirectCustomPassEntry, type DirectExternalDrawState,
} from "../render/direct-canvas"
import {
  computeDirectFlipBounds, invalidateDirectCompositionAncestors,
  type DirectColorTransitionState, type DirectCompositionState, type DirectFlipSnapshot,
} from "../render/direct-presentation"
import type { EffectSpec, ResolvedBackdropEffect } from "../render/effects"
import type { PaintUniformBinding, PaintUniforms } from "../render/paint-uniforms"
import type { Backdrop } from "../render/presenter"
import {
  PackedGlyphBuffer, type CachedTexture, type FragmentPaint, type ImageTextures, type LineTextures, type TextLineCommand,
} from "../render/resources"
import type { ShaderPaint } from "../render/shader-paint"
import type { EditorTextServices, TextCache } from "../text/layout"
import type { DirectInteractionController } from "./direct-interaction"
import { Observation } from "./reactive"
import { constantPaintColor, type PaintColor, type Theme } from "../render/theme"
import { readPaintColor, type ThemeSource } from "./theme-fields"
import { clearStage2TemplateBindings, unbindHostShared, type HostNode, type OverlayNode } from "./tree-nodes"
import type { Bounds, ColorSource, OverlayAnchor, OverlayPlacement, Size } from "./views"
import {
  CommandRingWriter, COMP_STATE_OUT_WORDS, OVERLAY_LAYER_WORDS, SUBTREE_OUT_WORDS, SUBTREE_PARAMS_WORDS,
  type SceneDirectDrawResult, type SharedSceneBackend,
} from "./shared-scene-bridge"

export interface SubtreeScratchFrame {
  readonly cmd: CommandRingWriter
  readonly params: Float32Array
  readonly out: Float32Array
  readonly handleToNode: HandleSlotMap<HostNode>
  readonly islands: HostNode[]
  readonly pendingAllocNodes: HostNode[]
  pendingKinds: Uint8Array
  pendingOutHandles: Uint32Array
}

const subtreeScratchPool: SubtreeScratchFrame[] = []
let subtreeScratchDepth = 0

export function acquireSubtreeScratch(): SubtreeScratchFrame {
  const frame = subtreeScratchPool[subtreeScratchDepth] ??= {
    cmd: new CommandRingWriter(256),
    params: new Float32Array(SUBTREE_PARAMS_WORDS),
    out: new Float32Array(SUBTREE_OUT_WORDS),
    handleToNode: new HandleSlotMap<HostNode>(),
    islands: [],
    pendingAllocNodes: [],
    pendingKinds: new Uint8Array(64),
    pendingOutHandles: new Uint32Array(64),
  }
  subtreeScratchDepth++
  frame.cmd.reset()
  frame.handleToNode.clear()
  frame.islands.length = 0
  frame.pendingAllocNodes.length = 0
  return frame
}

export function releaseSubtreeScratch(): void {
  subtreeScratchDepth--
}

/** O(1) generation-checked dense slot table keyed by SoA handle (`handle >>> 8`). */
export class HandleSlotMap<T> {
  private handles: number[] = []
  private values: (T | undefined)[] = []
  private _size = 0

  get size(): number { return this._size }

  get(handle: number): T | undefined {
    if (!handle) return undefined
    const idx = handle >>> 8
    return this.handles[idx] === handle ? this.values[idx] : undefined
  }

  has(handle: number): boolean {
    return handle !== 0 && this.handles[handle >>> 8] === handle
  }

  set(handle: number, value: T): void {
    const idx = handle >>> 8
    if (!this.handles[idx]) this._size++
    this.handles[idx] = handle
    this.values[idx] = value
  }

  delete(handle: number): boolean {
    if (!handle) return false
    const idx = handle >>> 8
    if (this.handles[idx] !== handle) return false
    this.handles[idx] = 0
    this.values[idx] = undefined
    this._size--
    return true
  }

  clear(): void {
    this.handles.length = 0
    this.values.length = 0
    this._size = 0
  }

  forEach(fn: (value: T, handle: number) => void): void {
    const hs = this.handles, vs = this.values
    for (let i = 0; i < hs.length; i++) if (hs[i]) fn(vs[i] as T, hs[i])
  }
}

interface SharedTextColor {
  readonly theme: ThemeSource
  readonly role: PaintColor
  readonly members: Set<HostNode>
  readonly observer: Observation
  value?: ReturnType<typeof readPaintColor>
}

/** Within one instance a handle owns exactly one paint dependency: local reads, a shared theme field, or neither. */
class PaintSubscriptions {
  private readonly bindings = new HandleSlotMap<Observation | SharedTextColor>()
  private readonly colors = new Map<ThemeSource, Map<PaintColor, SharedTextColor>>()

  constructor(private readonly state: SharedCutoverState) {}

  local(h: number, node: HostNode, reactive: boolean): Observation | undefined {
    const old = this.bindings.get(h)
    if (reactive && old instanceof Observation) return old
    if (old) this.release(h, node)
    if (!reactive) return
    const obs = new Observation(() => { this.state.markPaintDirty(node); this.state.directWake?.() })
    this.bindings.set(h, obs)
    return obs
  }

  sharedRole(h: number, node: HostNode, theme: ThemeSource, role: PaintColor): void {
    this.textColor(h, node, theme, role)
  }

  textColor(h: number, node: HostNode, theme: ThemeSource, source: ColorSource) {
    const old = this.bindings.get(h)
    if (old && !(old instanceof Observation) && old.theme === theme && old.role === source) {
      return old.value ??= old.observer.run(() => readPaintColor(theme, old.role))
    }
    if (typeof source !== "string") return this.local(h, node, true)!.run(() => readPaintColor(theme, source.get()))
    if (old) this.release(h, node)
    const literal = constantPaintColor(source)
    if (literal !== undefined) return literal
    let roles = this.colors.get(theme)
    if (!roles) this.colors.set(theme, roles = new Map())
    let group = roles.get(source)
    if (!group) {
      const members = new Set<HostNode>()
      const observer = new Observation(() => {
        group!.value = undefined
        for (const member of members) this.state.markPaintDirty(member)
        this.state.directWake?.()
      })
      roles.set(source, group = { theme, role: source, members, observer })
    }
    group.members.add(node)
    this.bindings.set(h, group)
    return group.value ??= group.observer.run(() => readPaintColor(theme, source))
  }

  release(h: number, node: HostNode): void {
    const old = this.bindings.get(h)
    if (!old) return
    this.bindings.delete(h)
    if (old instanceof Observation) return old.clear()
    old.members.delete(node)
    if (old.members.size !== 0) return
    old.observer.clear()
    const roles = this.colors.get(old.theme)!
    roles.delete(old.role)
    if (!roles.size) this.colors.delete(old.theme)
  }

  clear(): void {
    this.bindings.forEach(b => { if (b instanceof Observation) b.clear() })
    for (const roles of this.colors.values()) for (const g of roles.values()) g.observer.clear()
    this.bindings.clear()
    this.colors.clear()
  }
}

/** Paint requests join by channel. A second reconciliation at the same clock time is a new pass. */
export const PaintWork = { Box: 1, Glyphs: 2, External: 4, Content: 6, All: 7 } as const

/** Unified per-node presentation/spatial dirty channel bitmask (Stage S5). */
export const PRES_CH_PAINT = 1 << 0
export const PRES_CH_TRANSITION = 1 << 1

export class DirectPaintPass {
  private readonly stamps = new HandleSlotMap<number>()
  private epoch = 0

  begin(): void {
    if (this.epoch === 0x7ffffff8) { this.stamps.clear(); this.epoch = 0 }
    this.epoch += PaintWork.All + 1
  }

  claim(handle: number, request: number): number {
    const stamp = this.stamps.get(handle) ?? 0
    const done = stamp < this.epoch ? 0 : stamp & PaintWork.All
    const pending = request & ~done
    if (pending) this.stamps.set(handle, this.epoch | done | pending)
    return pending
  }
}

export interface DirectScrollSlot {
  resolvedX: number
  resolvedY: number
  hasResolved: boolean
  readonly synced: [number, number]
  hasSynced: boolean
  vpW: number
  vpH: number
  hasVp: boolean
  glyphVis?: [number, number, number, number]
}

export interface DirectTextGlyphState {
  font: string
  color: string
  theme?: Theme
  scale: number
  revision: number
  height: number
  text: string
  wrapped: TextCache["wrapped"] | unknown
  runs?: unknown
  width?: number
  align?: unknown
  underline?: boolean
  strikethrough?: boolean
  insetLeft?: number
  runTextures: (CachedTexture | undefined)[]
  runCounts: number[]
  runCount: number
  prefixLines?: readonly TextLineCommand[]
}

export interface DirectBackdropState {
  readonly id: number
  spec: EffectSpec
  theme: ThemeSource
  resolved: ResolvedBackdropEffect
  binding: PaintUniformBinding
  backdropObj: Backdrop
  measureFn: () => Bounds
}

export interface DirectShaderFillState {
  source: EffectSpec | ShaderPaint
  theme: ThemeSource
  paint: ShaderPaint
  binding: PaintUniformBinding
}

export interface IslandPrepHint {
  readonly skipParagraphIdeal: boolean
  readonly paragraphLimit: number | undefined
  readonly maxAvailableWidth: number | undefined
}

export interface SurfaceCompState {
  visual: boolean
  full: boolean
  damage?: Bounds
  pendingVisual: boolean
  pendingFull: boolean
  pendingDamage?: Bounds
  pendingPaint: boolean
}

const createSurfaceComp = (): SurfaceCompState => ({
  visual: false, full: false, damage: undefined, pendingVisual: false, pendingFull: false, pendingDamage: undefined, pendingPaint: false,
})

function resetSurfaceComp(s: SurfaceCompState): void {
  s.visual = s.full = s.pendingVisual = s.pendingFull = s.pendingPaint = false
  s.damage = s.pendingDamage = undefined
}

function latchSurfaceComp(s: SurfaceCompState): void {
  s.visual = s.pendingVisual; s.full = s.pendingFull; s.damage = s.pendingDamage
  s.pendingVisual = s.pendingFull = s.pendingPaint = false; s.pendingDamage = undefined
}

/** Per-root layout & paint synchronization scope (`main` + one `OverlaySyncScope` per active overlay). */
export class TreeSyncScope {
  fullSyncNeeded = true
  paintSynced = false
  lastTextRevision = -1
  lastViewportWidth = -1
  lastViewportHeight = -1
  lastDirectScale = -1
  lastDirectTextRevision = -1
  lastDirectDegraded = false
  readonly dirtyNodes = new Set<HostNode>()
  readonly directDirtyNodes = new Set<HostNode>()
  readonly dirtyTopologyParents = new Set<HostNode>()
  readonly dirtyPaintNodes = new Set<HostNode>()
  readonly dirtyIslands = new Set<HostNode>()
  readonly paintChildrenParents = new Set<HostNode>()
  readonly islandNodes = new Set<HostNode>()
  readonly viewportIslands = new Set<HostNode>()
  readonly containerIslands = new Set<HostNode>()
  readonly lastIslandHints = new Map<HostNode, IslandPrepHint>()
  readonly paragraphSubtreeCount = new Map<HostNode, number>()
  lastHintWalkNodes = 0
  readonly scrollNodes = new Set<HostNode>()
  readonly scrollLastContent = new Map<HostNode, [number, number]>()
  readonly duplicateHandles: number[] = []
  readonly duplicateHandleByKey = new Map<string, number>()
  readonly directFlipCandidates = new Set<HostNode>()
  readonly directFlipNodes = new Set<HostNode>()
  paragraphCount = 0
  containerIslandCount = 0

  markTopologyDirty(): void {
    this.fullSyncNeeded = true
    this.paintSynced = false
    this.dirtyNodes.clear()
    this.directDirtyNodes.clear()
    this.dirtyTopologyParents.clear()
    this.dirtyPaintNodes.clear()
    this.dirtyIslands.clear()
  }

  markParentTopologyDirty(parent: HostNode): void {
    if (parent.paintChildren !== undefined) this.paintChildrenParents.add(parent)
    if (!this.fullSyncNeeded) this.dirtyTopologyParents.add(parent)
  }

  markNodeDirty(node: HostNode): void { if (!this.fullSyncNeeded) this.dirtyNodes.add(node) }
  markDirectDirty(node: HostNode): void { if (!this.fullSyncNeeded && !this.dirtyNodes.has(node)) this.directDirtyNodes.add(node) }
  markIslandDirty(node: HostNode): void { this.dirtyIslands.add(node); if (!this.fullSyncNeeded) this.dirtyNodes.add(node) }
  markPaintDirty(node: HostNode): void { if (!this.fullSyncNeeded && this.paintSynced) this.dirtyPaintNodes.add(node) }
  markAllPaintDirty(): void { this.paintSynced = false; this.dirtyPaintNodes.clear() }

  private bumpParagraphCount(cur: HostNode, delta: number): void {
    const next = (this.paragraphSubtreeCount.get(cur) ?? 0) + delta
    if (next > 0) this.paragraphSubtreeCount.set(cur, next)
    else this.paragraphSubtreeCount.delete(cur)
  }

  adjustAncestorsParagraphCount(start: HostNode | undefined, delta: number): void {
    if (delta === 0) return
    for (let cur = start; cur; cur = cur.layoutParent) this.bumpParagraphCount(cur, delta)
  }

  adjustParagraphSubtreeCount(node: HostNode, parent: HostNode | undefined, delta: number): void {
    if (delta === 0) return
    this.bumpParagraphCount(node, delta)
    this.adjustAncestorsParagraphCount(parent, delta)
  }

  onTextKindProjection(node: HostNode, prevKind: "text" | "paragraph", nextKind: "text" | "paragraph"): void {
    if (prevKind === nextKind) return
    if (this.islandNodes.has(node)) {
      const delta = nextKind === "paragraph" ? 1 : -1
      this.paragraphCount = Math.max(0, this.paragraphCount + delta)
      this.containerIslandCount = Math.max(0, this.containerIslandCount + delta)
      this.adjustParagraphSubtreeCount(node, node.layoutParent, delta)
      if (delta < 0) this.lastIslandHints.delete(node)
    }
    this.markIslandDirty(node)
    this.markPaintDirty(node)
  }

  clearLayoutSets(): void {
    this.dirtyNodes.clear(); this.directDirtyNodes.clear(); this.dirtyTopologyParents.clear()
    this.islandNodes.clear(); this.viewportIslands.clear(); this.containerIslands.clear()
    this.dirtyIslands.clear(); this.lastIslandHints.clear(); this.paragraphSubtreeCount.clear()
    this.scrollNodes.clear(); this.scrollLastContent.clear()
    this.lastHintWalkNodes = this.paragraphCount = this.containerIslandCount = 0
  }

  clearAll(): void {
    this.clearLayoutSets()
    this.fullSyncNeeded = true; this.paintSynced = false; this.lastTextRevision = -1
    this.paintChildrenParents.clear(); this.dirtyPaintNodes.clear()
    this.directFlipCandidates.clear(); this.directFlipNodes.clear()
    this.lastViewportWidth = this.lastViewportHeight = this.lastDirectScale = this.lastDirectTextRevision = -1
    this.lastDirectDegraded = false
  }
}

/** Per-overlay layout/paint sync scope with overlay placement caches. */
export class OverlaySyncScope extends TreeSyncScope {
  wasOverlayExiting = false
  directOverlayPlacementObs?: Observation
  directOverlayPlacementDirty = false
  directOverlayPlacementUntracked = false
  lastResolvedPlacement?: OverlayPlacement
  lastOverlayParams?: Float32Array
  lastOverlayPanelBounds?: Bounds
  lastOverlayArea?: Bounds
  lastOverlayTargetBounds?: Bounds
  lastOverlayAnchorBounds?: Bounds
  lastOverlayAnchorMissing?: boolean

  clearPlacement(): void {
    if (this.directOverlayPlacementObs) {
      this.directOverlayPlacementObs.clear()
      this.directOverlayPlacementObs = undefined
    }
    this.directOverlayPlacementDirty = this.directOverlayPlacementUntracked = this.wasOverlayExiting = false
    this.lastResolvedPlacement = this.lastOverlayParams = this.lastOverlayPanelBounds = this.lastOverlayArea = undefined
    this.lastOverlayTargetBounds = this.lastOverlayAnchorBounds = this.lastOverlayAnchorMissing = undefined
  }
}

/** Single global incremental synchronization & DirectDraw state per `SharedSceneBackend` / `FineTree`. */
export class SharedCutoverState {
  readonly main = new TreeSyncScope()
  readonly overlayScopes = new Map<OverlayNode, OverlaySyncScope>()
  readonly paintPass = new DirectPaintPass()
  /** Device pixels per point of the frame being painted. */
  deviceScale = 1
  readonly dirtyPresChannels = new Map<HostNode, number>()
  dirtyMainPresMask = 0
  dirtyOverlayPresMask = 0
  readonly handleToNode = new HandleSlotMap<HostNode>()
  readonly handleToParent = new HandleSlotMap<HostNode | undefined>()
  readonly mirroredEpoch: number[] = []
  mirrorSeq = 0
  readonly coldSyncEpoch: number[] = []
  coldSyncSeq = 0
  readonly childSeenEpoch: number[] = []
  childSeenSeq = 0
  readonly cmd: CommandRingWriter
  private readonly ownsCmd: boolean

  constructor(cmd?: CommandRingWriter) {
    this.ownsCmd = cmd === undefined
    this.cmd = cmd ?? new CommandRingWriter(2048)
  }

  readonly pendingAllocNodes: HostNode[] = []
  pendingKinds = new Uint8Array(256)
  pendingOutHandles = new Uint32Array(256)
  readonly scratchChangedHandles = new Set<number>()
  readonly scratchRebuiltIslands = new Set<HostNode>()
  readonly scratchSyncedAncestors = new Set<HostNode>()
  readonly scratchNewlySynced: HostNode[] = []
  readonly scratchDirtyParents: HostNode[] = []
  readonly scratchSyncedDirty: HostNode[] = []
  readonly directTextGlyphs = new HandleSlotMap<DirectTextGlyphState>()
  readonly directPackedGlyphs = new PackedGlyphBuffer()
  coldPaintBuf = new Uint32Array(64)
  readonly presBuf = new Uint32Array(24)
  readonly scratchFragments: FragmentPaint[] = []
  readonly scratchFragmentPool: {
    fragment: FragmentPaint["fragment"]
    text: string
    font: string
    x: number
    direction: FragmentPaint["direction"]
    underline: 0
    color: FragmentPaint["color"]
  }[] = []
  readonly directBackdrops = new HandleSlotMap<DirectBackdropState>()
  readonly directDegradedFallbackObs = new HandleSlotMap<Observation>()
  readonly paintSubscriptions = new PaintSubscriptions(this)
  /** Box colours of text hosts, whose `paintSubscriptions` slot belongs to their glyph colour. */
  readonly glyphBoxSubscriptions = new PaintSubscriptions(this)
  readonly directShaderFills = new HandleSlotMap<DirectShaderFillState>()
  readonly directBackdropById = new Map<number, DirectBackdropState>()
  readonly directUniformHandles = new Map<PaintUniformBinding, Set<number>>()
  readonly directExternalDraws = new HandleSlotMap<DirectExternalDrawState>()
  readonly directCustomPassById = new Map<number, DirectCustomPassEntry>()
  readonly directAnimatedExternalHandles = new Set<number>()
  readonly directCompositions = new HandleSlotMap<DirectCompositionState>()
  readonly directCompById = new Map<number, DirectCompositionState>()
  readonly direct3dCompHandles = new Set<number>()
  directCompositionsNeedRelink = false
  directCompBoundsSynced = false
  readonly directPresFlags = new HandleSlotMap<number>()
  readonly directColorTransitions = new HandleSlotMap<DirectColorTransitionState>()
  readonly directAnimatingColorHandles = new Set<number>()
  readonly directFlipSnapshots = new Map<HostNode, DirectFlipSnapshot>()
  readonly directDepartedLayoutIds = new Map<string, Bounds>()
  readonly directAnchors = new Map<OverlayAnchor, HostNode>()
  readonly directCompStateBuf = new Float32Array(COMP_STATE_OUT_WORDS)
  readonly mainComp = createSurfaceComp()
  readonly overlayComp = createSurfaceComp()
  directSpatialChanged = false
  directScrollChanged = false
  directOverlayScrollChanged = false
  pendingDirectOpacityNode?: HostNode
  readonly pendingDirectOpacityNodes = new Set<HostNode>()
  lastCleanDraw?: SceneDirectDrawResult
  lastCleanDrawRoot = 0
  lastCleanDrawTickRev = -1
  lastCleanMeasured?: Size
  directCanvas?: DirectDrawCanvas
  directCanvasText?: EditorTextServices
  directCanvasRasterizer?: LineTextures
  directCanvasImages?: ImageTextures
  directImagesMoved = false
  readonly directScrollSlots = new HandleSlotMap<DirectScrollSlot>()
  readonly syncedViewportHandles = new Set<number>()
  readonly scratchScrollGlyphRoots: HostNode[] = []
  directUniforms?: PaintUniforms
  directWake?: () => void
  directInteraction?: DirectInteractionController
  overlayRootsBuf = new Uint32Array(OVERLAY_LAYER_WORDS * 4)
  hadDirectOverlays = false
  directTexturesReleased = false
  lastOverlayOrderedIds?: number[]

  overlayScope(overlay: OverlayNode): OverlaySyncScope {
    let scope = this.overlayScopes.get(overlay)
    if (!scope) this.overlayScopes.set(overlay, scope = new OverlaySyncScope())
    return scope
  }

  existingOverlayScope(overlay: OverlayNode): OverlaySyncScope | undefined {
    return this.overlayScopes.get(overlay)
  }

  scopeFor(overlay?: OverlayNode): TreeSyncScope {
    return overlay ? this.overlayScope(overlay) : this.main
  }

  existingScopeFor(overlay?: OverlayNode): TreeSyncScope | undefined {
    return overlay ? this.overlayScopes.get(overlay) : this.main
  }

  overlayOrigin(overlay?: OverlayNode): Bounds | undefined {
    return overlay ? this.overlayScopes.get(overlay)?.lastOverlayPanelBounds : undefined
  }

  forEachScope(fn: (scope: TreeSyncScope) => void): void {
    fn(this.main)
    for (const scope of this.overlayScopes.values()) fn(scope)
  }

  disposeOverlayScope(overlay: OverlayNode, backend?: SharedSceneBackend): void {
    const scope = this.overlayScopes.get(overlay)
    if (scope) {
      this.releaseScopeDuplicateHandles(scope, backend, backend ? this.cmd : undefined)
      scope.clearPlacement()
      scope.clearAll()
      this.overlayScopes.delete(overlay)
    }
    this.flushIfLive(backend)
  }

  surfaceComp(isOverlay: boolean): SurfaceCompState { return isOverlay ? this.overlayComp : this.mainComp }

  recordCompVisualChange(isOverlay: boolean, fullDamage: boolean, damage?: Bounds, pending = false): void {
    const s = isOverlay ? this.overlayComp : this.mainComp
    if (pending) {
      s.pendingVisual = true
      if (fullDamage) s.pendingFull = true
      else if (damage) s.pendingDamage = envelopeBox(s.pendingDamage, damage)
    } else {
      s.visual = true
      if (fullDamage) s.full = true
      else if (damage) s.damage = envelopeBox(s.damage, damage)
    }
  }

  latchPendingDirectState(): void {
    latchSurfaceComp(this.mainComp)
    latchSurfaceComp(this.overlayComp)
    this.directSpatialChanged = this.directScrollChanged = this.directOverlayScrollChanged = false
  }

  get dirtyPresMask(): number { return this.dirtyMainPresMask | this.dirtyOverlayPresMask }

  markPresChannel(node: HostNode, bits: number): void {
    const prev = this.dirtyPresChannels.get(node) ?? 0
    if ((prev | bits) !== prev) this.dirtyPresChannels.set(node, prev | bits)
    if (node.overlay) this.dirtyOverlayPresMask |= bits
    else this.dirtyMainPresMask |= bits
  }

  deletePresChannelNode(node: HostNode): void {
    if (this.dirtyPresChannels.size > 0 && this.dirtyPresChannels.delete(node) && this.dirtyPresChannels.size === 0) {
      this.dirtyMainPresMask = this.dirtyOverlayPresMask = 0
    }
  }

  clearPresChannels(): void {
    if (this.dirtyPresChannels.size > 0) this.dirtyPresChannels.clear()
    this.dirtyMainPresMask = this.dirtyOverlayPresMask = 0
  }

  clearTransitionChannels(): void {
    if ((this.dirtyPresMask & PRES_CH_TRANSITION) === 0) return
    let nextMain = 0, nextOverlay = 0
    for (const [node, bits] of this.dirtyPresChannels) {
      const rest = bits & ~PRES_CH_TRANSITION
      if (rest === 0) this.dirtyPresChannels.delete(node)
      else {
        if (rest !== bits) this.dirtyPresChannels.set(node, rest)
        if (node.overlay) nextOverlay |= rest
        else nextMain |= rest
      }
    }
    this.dirtyMainPresMask = nextMain
    this.dirtyOverlayPresMask = nextOverlay
  }

  get hasPresentationWork(): boolean {
    return this.dirtyPresMask !== 0 || this.mainComp.pendingVisual || this.overlayComp.pendingVisual ||
      this.pendingDirectOpacityNode !== undefined || this.pendingDirectOpacityNodes.size > 0
  }

  get hasMainTransitionChange(): boolean { return (this.dirtyMainPresMask & PRES_CH_TRANSITION) !== 0 }
  get hasOverlayTransitionChange(): boolean { return (this.dirtyOverlayPresMask & PRES_CH_TRANSITION) !== 0 }
  get hasTransitionChange(): boolean { return (this.dirtyPresMask & PRES_CH_TRANSITION) !== 0 }
  get hasHitPresentationWork(): boolean { return this.dirtyPresMask !== 0 }
  get hasExternalAnimations(): boolean { return this.directAnimatedExternalHandles.size > 0 }
  get hasColorAnimations(): boolean { return this.directAnimatingColorHandles.size > 0 }

  get hasAnyDirtyPaintNodes(): boolean {
    if (this.main.dirtyPaintNodes.size > 0) return true
    for (const scope of this.overlayScopes.values()) if (scope.dirtyPaintNodes.size > 0) return true
    return false
  }

  get hasDirectPaintWork(): boolean {
    return this.mainComp.pendingPaint || this.overlayComp.pendingPaint || this.hasAnyDirtyPaintNodes
  }

  hasMovedOverlay(overlays: ReadonlySet<OverlayNode>): boolean {
    for (const ov of overlays) if (this.overlayScopes.get(ov)?.directOverlayPlacementDirty) return true
    return false
  }

  hasDirtyOverlayWork(overlays: ReadonlySet<OverlayNode>): boolean {
    if (overlays.size === 0) return false
    if (this.overlayComp.pendingPaint || this.overlayComp.pendingVisual) return true
    if (this.pendingDirectOpacityNode?.overlay !== undefined) return true
    if (this.pendingDirectOpacityNodes.size > 0) {
      for (const n of this.pendingDirectOpacityNodes) if (n.overlay !== undefined) return true
    }
    for (const ov of overlays) {
      const sc = this.overlayScopes.get(ov)
      if (!sc || !sc.paintSynced || sc.dirtyPaintNodes.size > 0 || sc.directOverlayPlacementDirty) return true
    }
    return false
  }

  clearLastCleanDraw(): void {
    this.lastCleanDraw = undefined
    this.lastCleanDrawRoot = 0
    this.lastCleanDrawTickRev = -1
    this.lastCleanMeasured = undefined
  }

  markTopologyDirty(overlay?: OverlayNode): void {
    const scope = this.existingScopeFor(overlay)
    if (!scope) return
    scope.markTopologyDirty()
    if (!overlay) this.clearLastCleanDraw()
  }

  markParentTopologyDirty(parent: HostNode): void { this.existingScopeFor(parent.overlay)?.markParentTopologyDirty(parent) }
  markNodeDirty(node: HostNode): void { this.existingScopeFor(node.overlay)?.markNodeDirty(node) }
  markDirectDirty(node: HostNode): void { this.existingScopeFor(node.overlay)?.markDirectDirty(node) }
  markIslandDirty(node: HostNode): void { this.existingScopeFor(node.overlay)?.markIslandDirty(node) }
  markPaintDirty(node: HostNode): void { this.existingScopeFor(node.overlay)?.markPaintDirty(node) }
  markAllPaintDirty(): void { this.forEachScope(s => s.markAllPaintDirty()) }

  onTextKindProjection(node: HostNode, prevKind: "text" | "paragraph", nextKind: "text" | "paragraph"): void {
    this.existingScopeFor(node.overlay)?.onTextKindProjection(node, prevKind, nextKind)
  }

  /** Publish new glyph runs before releasing old ownership so shared atlas pages never retire prematurely. */
  commitGlyphs(handle: number, prev: DirectTextGlyphState | undefined, cmd: CommandRingWriter): DirectTextGlyphState | undefined {
    const packed = this.directPackedGlyphs, count = packed.runCount
    if (!packed.count || !count) {
      if (packed.releaseAll()) this.directTexturesReleased = true
      if (prev) { this.releaseDirectTextGlyph(handle); cmd.clearNodeGlyphs(handle) }
      return
    }
    cmd.setNodeGlyphs(handle, packed.count, packed.runTextures, packed.runCounts, count, packed.words,
      packed.minX, packed.minY, packed.maxX, packed.maxY)
    let entry = prev
    if (entry) {
      if (count === 1 && entry.runCount === 1) {
        const oldTex = entry.runTextures[0]
        if (oldTex && (oldTex.references -= entry.runCounts[0]) <= 0) { oldTex.references = 0; this.directTexturesReleased = true }
        entry.runTextures[0] = packed.runTextures[0]
        entry.runCounts[0] = packed.runCounts[0]
        packed.resetTransferred()
        return entry
      }
      const oldCount = entry.runCount
      for (let i = 0; i < oldCount; i++) {
        const tex = entry.runTextures[i]
        if (tex && (tex.references -= entry.runCounts[i]) <= 0) { tex.references = 0; this.directTexturesReleased = true }
      }
      for (let r = 0; r < count; r++) {
        entry.runTextures[r] = packed.runTextures[r]
        entry.runCounts[r] = packed.runCounts[r]
      }
      for (let r = count; r < oldCount; r++) entry.runTextures[r] = undefined
      entry.runCount = count
      packed.resetTransferred()
      return entry
    }
    const runTextures: (CachedTexture | undefined)[] = count === 1 ? [packed.runTextures[0]] : []
    const runCounts: number[] = count === 1 ? [packed.runCounts[0]] : []
    if (count > 1) {
      for (let r = 0; r < count; r++) {
        runTextures.push(packed.runTextures[r])
        runCounts.push(packed.runCounts[r])
      }
    }
    entry = {
      font: "", color: "", theme: undefined, scale: 0, revision: 0, height: 0, text: "", wrapped: undefined,
      runs: undefined, width: undefined, align: undefined, underline: undefined, strikethrough: undefined,
      insetLeft: undefined, prefixLines: undefined, runTextures, runCounts, runCount: count,
    }
    this.directTextGlyphs.set(handle, entry)
    packed.resetTransferred()
    return entry
  }

  private flushIfLive(backend: SharedSceneBackend | undefined): void {
    if (backend && !backend.disposed && this.cmd.length > 0) this.flushCommands(backend)
  }

  releaseDirectTextGlyph(handle: number): void {
    const entry = this.directTextGlyphs.get(handle)
    if (!entry) return
    this.directTextGlyphs.delete(handle)
    this.releaseGlyphRuns(entry)
  }

  releaseGlyphRuns(entry: DirectTextGlyphState): void {
    const count = entry.runCount
    for (let i = 0; i < count; i++) {
      const tex = entry.runTextures[i]
      entry.runTextures[i] = undefined
      if (tex && (tex.references -= entry.runCounts[i]) <= 0) { tex.references = 0; this.directTexturesReleased = true }
    }
    entry.runCount = 0
  }

  releaseAllDirectTextGlyphs(backend?: SharedSceneBackend): void {
    if (this.directTextGlyphs.size === 0) return
    const cmd = backend && !backend.disposed ? this.cmd : undefined
    this.directTextGlyphs.forEach((entry, handle) => { this.releaseGlyphRuns(entry); cmd?.clearNodeGlyphs(handle) })
    this.directTextGlyphs.clear()
    this.markAllPaintDirty()
    this.flushIfLive(backend)
  }

  invalidateDirectTextGlyphs(backend?: SharedSceneBackend): void {
    this.releaseAllDirectTextGlyphs(backend)
    this.forEachScope(s => { s.paintSynced = false; s.lastDirectScale = s.lastDirectTextRevision = -1 })
  }

  takeDirectTexturesReleased(): boolean { const v = this.directTexturesReleased; this.directTexturesReleased = false; return v }
  takeDirectImagesMoved(): boolean { const v = this.directImagesMoved; this.directImagesMoved = false; return v }

  releaseDirectComposition(handle: number): void {
    const entry = this.directCompositions.get(handle)
    if (!entry) return
    this.directCompositions.delete(handle); this.directCompById.delete(entry.id); this.direct3dCompHandles.delete(handle)
    this.directCompBoundsSynced = false
    invalidateDirectCompositionAncestors(entry.scope.parent)
    entry.scope.parent = undefined
  }

  releaseDirectColorTransition(handle: number): void {
    this.directColorTransitions.delete(handle); this.directAnimatingColorHandles.delete(handle)
  }

  releaseAllDirectPresentation(): void {
    if (this.directCompositions.size > 0) {
      this.directCompositions.forEach(entry => { entry.scope.parent = undefined })
      this.directCompositions.clear(); this.directCompById.clear(); this.direct3dCompHandles.clear()
      this.markAllPaintDirty()
    }
    this.directCompositionsNeedRelink = this.directCompBoundsSynced = false
    this.directPresFlags.clear(); this.directColorTransitions.clear(); this.directAnimatingColorHandles.clear()
    this.forEachScope(s => { s.directFlipCandidates.clear(); s.directFlipNodes.clear() })
    this.directFlipSnapshots.clear(); this.directDepartedLayoutIds.clear()
    if (this.directAnchors.size > 0) {
      for (const [anchor, node] of this.directAnchors) if (node.registeredAnchor === anchor) node.registeredAnchor = undefined
      this.directAnchors.clear()
    }
    resetSurfaceComp(this.mainComp); resetSurfaceComp(this.overlayComp)
    this.directSpatialChanged = this.directScrollChanged = this.directOverlayScrollChanged = false
    this.pendingDirectOpacityNode = undefined
    this.pendingDirectOpacityNodes.clear()
    this.clearPresChannels(); this.clearLastCleanDraw()
  }

  private recordDepartedDirectFlip(node: HostNode, scope: TreeSyncScope | undefined): void {
    if (scope?.directFlipNodes.delete(node)) {
      const layoutId = node.spec.props.layoutId
      if (typeof layoutId === "string" && layoutId.length > 0) {
        const info = computeDirectFlipBounds(
          node, true, sh => this.getDirectScrollSynced(sh),
          n => (n.sharedHandle ? this.handleToParent.get(n.sharedHandle) : n.layoutParent),
          this.overlayOrigin(node.overlay),
        )
        if (info) this.directDepartedLayoutIds.set(layoutId, info.bounds)
      }
    }
    scope?.directFlipCandidates.delete(node)
    this.directFlipSnapshots.delete(node)
  }

  getDirectCanvas(text: EditorTextServices, rasterizer: LineTextures, imageTextures?: ImageTextures): DirectDrawCanvas {
    if (!this.directCanvas || this.directCanvasText !== text ||
        this.directCanvasRasterizer !== rasterizer || this.directCanvasImages !== imageTextures) {
      this.directCanvas = new DirectDrawCanvas(text, rasterizer, imageTextures)
      this.directCanvasText = text; this.directCanvasRasterizer = rasterizer; this.directCanvasImages = imageTextures
    }
    return this.directCanvas
  }

  private releaseExternalResources(ext: DirectExternalDrawState, handle: number): void {
    if (ext.uniformBindings) for (let i = 0; i < ext.uniformBindings.length; i++) this.untrackUniformBinding(ext.uniformBindings[i], handle)
    const released = releaseDirectExternalDrawState(ext, this.directUniforms, this.directCustomPassById)
    if (released.texturesReleased) this.directTexturesReleased = true
    if (released.imagesReleased) this.directImagesMoved = true
  }

  releaseDirectExternalDraw(handle: number): void {
    const ext = this.directExternalDraws.get(handle)
    if (!ext) return
    this.directExternalDraws.delete(handle); this.directAnimatedExternalHandles.delete(handle)
    this.releaseExternalResources(ext, handle)
  }

  releaseAllDirectExternalDraws(backend?: SharedSceneBackend): void {
    if (this.directExternalDraws.size === 0) return
    const cmd = backend && !backend.disposed ? this.cmd : undefined
    this.directExternalDraws.forEach((ext, handle) => { this.releaseExternalResources(ext, handle); cmd?.clearNodeExternalDraw(handle) })
    this.directExternalDraws.clear(); this.directAnimatedExternalHandles.clear(); this.directCustomPassById.clear()
    this.directCanvas?.clearLineFitCache()
    this.markAllPaintDirty()
    this.flushIfLive(backend)
  }

  trackUniformBinding(binding: PaintUniformBinding, handle: number): void {
    let set = this.directUniformHandles.get(binding)
    if (!set) this.directUniformHandles.set(binding, set = new Set())
    set.add(handle)
  }

  untrackUniformBinding(binding: PaintUniformBinding, handle: number): void {
    const set = this.directUniformHandles.get(binding)
    if (!set) return
    set.delete(handle)
    if (set.size === 0) this.directUniformHandles.delete(binding)
  }

  syncUniformBindings(prev: readonly PaintUniformBinding[] | undefined, next: readonly PaintUniformBinding[] | undefined, handle: number): void {
    if (prev) for (let i = 0; i < prev.length; i++) this.untrackUniformBinding(prev[i], handle)
    if (next) for (let i = 0; i < next.length; i++) this.trackUniformBinding(next[i], handle)
  }

  releaseDirectBackdrop(handle: number): void {
    const obs = this.directDegradedFallbackObs.get(handle)
    if (obs) { obs.clear(); this.directDegradedFallbackObs.delete(handle) }
    const entry = this.directBackdrops.get(handle)
    if (!entry) return
    this.directBackdrops.delete(handle); this.directBackdropById.delete(entry.id)
    this.untrackUniformBinding(entry.binding, handle); this.directUniforms?.release(entry.binding)
  }

  releaseDirectShaderFill(handle: number): void {
    const entry = this.directShaderFills.get(handle)
    if (!entry) return
    this.directShaderFills.delete(handle)
    this.untrackUniformBinding(entry.binding, handle); this.directUniforms?.release(entry.binding)
  }

  releaseAllDirectEffects(backend?: SharedSceneBackend): void {
    const cmd = backend && !backend.disposed ? this.cmd : undefined
    if (this.directDegradedFallbackObs.size > 0) { this.directDegradedFallbackObs.forEach(obs => obs.clear()); this.directDegradedFallbackObs.clear() }
    if (this.directBackdrops.size > 0) {
      this.directBackdrops.forEach(e => this.directUniforms?.release(e.binding))
      this.directBackdrops.clear(); this.directBackdropById.clear(); this.markAllPaintDirty()
    }
    if (this.directShaderFills.size > 0) {
      this.directShaderFills.forEach(e => this.directUniforms?.release(e.binding))
      this.directShaderFills.clear(); this.markAllPaintDirty()
    }
    this.directUniformHandles.clear()
    if (this.hadDirectOverlays) { this.hadDirectOverlays = false; cmd?.clearOverlayRoots() }
    this.flushIfLive(backend)
  }

  private getOrCreateScrollSlot(handle: number): DirectScrollSlot {
    let slot = this.directScrollSlots.get(handle)
    if (!slot) this.directScrollSlots.set(handle, slot = { resolvedX: 0, resolvedY: 0, hasResolved: false, synced: [0, 0], hasSynced: false, vpW: 0, vpH: 0, hasVp: false })
    return slot
  }

  /**
   * Scrolled content moves by whole device pixels: nodes at different fractional offsets then snap on the same frame.
   * Ties go down, as in the quad shader, so a row aligned to the viewport edge keeps its first pixel.
   */
  paintedScroll(offset: number): number {
    return Math.ceil(Math.round(offset * this.deviceScale * 256) / 256 - 0.5) / this.deviceScale
  }

  setDirectScrollResolved(handle: number, scrollX: number, scrollY: number): void {
    const slot = this.getOrCreateScrollSlot(handle)
    slot.resolvedX = scrollX; slot.resolvedY = scrollY; slot.hasResolved = true
  }

  getDirectScrollResolved(handle: number): DirectScrollSlot | undefined { const s = this.directScrollSlots.get(handle); return s?.hasResolved ? s : undefined }
  getDirectScrollSynced(handle: number): readonly [number, number] | undefined { const s = this.directScrollSlots.get(handle); return s?.hasSynced ? s.synced : undefined }

  needsDirectScrollBoxPaint(handle: number, effSx: number, effSy: number, vpW: number, vpH: number): boolean {
    const slot = this.directScrollSlots.get(handle)
    return !slot || !slot.hasSynced || slot.synced[0] !== effSx || slot.synced[1] !== effSy || !slot.hasVp || slot.vpW !== vpW || slot.vpH !== vpH
  }

  syncDirectScrollPresentation(handle: number, node: HostNode, effSx: number, effSy: number, vpW: number, vpH: number, trackViewport: boolean): void {
    const existing = this.directScrollSlots.get(handle)
    const offsetChanged = !existing || !existing.hasSynced || existing.synced[0] !== effSx || existing.synced[1] !== effSy
    const vpChanged = trackViewport && (!existing || !existing.hasVp || existing.vpW !== vpW || existing.vpH !== vpH)
    if (!offsetChanged && !vpChanged) return
    if (offsetChanged) {
      this.directSpatialChanged = true
      if (node.overlay) this.directOverlayScrollChanged = true
      else this.directScrollChanged = true
    }
    const slot = existing ?? this.getOrCreateScrollSlot(handle)
    slot.synced[0] = effSx; slot.synced[1] = effSy; slot.hasSynced = true
    if (trackViewport) { slot.vpW = vpW; slot.vpH = vpH; slot.hasVp = true }
    const scope = this.existingScopeFor(node.overlay)
    if (trackViewport && scope && scope.paintSynced && scope.islandNodes.size > 0 && viewportLayoutOf(node) === undefined) {
      this.scratchScrollGlyphRoots.push(node)
    }
  }

  getDirectScrollGlyphVis(handle: number): readonly [number, number, number, number] | undefined {
    return this.directScrollSlots.get(handle)?.glyphVis
  }

  setDirectScrollGlyphVis(handle: number, x0: number, y0: number, x1: number, y1: number): void {
    const slot = this.getOrCreateScrollSlot(handle)
    if (slot.glyphVis) {
      slot.glyphVis[0] = x0; slot.glyphVis[1] = y0; slot.glyphVis[2] = x1; slot.glyphVis[3] = y1
    } else {
      slot.glyphVis = [x0, y0, x1, y1]
    }
  }

  clearDirectScrollPresentation(handle: number, node?: HostNode): void {
    const slot = this.directScrollSlots.get(handle)
    if (!slot || !slot.hasSynced) return
    slot.hasSynced = false
    if (!slot.hasResolved && !slot.hasVp) this.directScrollSlots.delete(handle)
    this.directSpatialChanged = true
    if ((node ?? this.handleToNode.get(handle))?.overlay) this.directOverlayScrollChanged = true
    else this.directScrollChanged = true
  }

  clearInteractiveStates(): void {
    this.directScrollSlots.clear(); this.syncedViewportHandles.clear()
  }

  queueFreeNode(node: HostNode, handle: number, markParentDirty = true): void { this.removeNode(node, handle, markParentDirty); this.cmd.freeNode(handle) }
  queueFreeSubtree(node: HostNode, handle: number, markParentDirty = true): void { this.removeNode(node, handle, markParentDirty); this.cmd.freeSubtree(handle) }

  flushCommands(backend: SharedSceneBackend | undefined): void {
    if (this.cmd.length === 0) return
    if (backend && !backend.disposed) backend.commitCommands(this.cmd.words, this.cmd.length)
    this.cmd.reset()
  }

  removeNode(node: HostNode, handle = node.sharedHandle ?? 0, markParentDirty = true): void {
    const scope = this.existingScopeFor(node.overlay)
    const trackedParent = handle ? this.handleToParent.get(handle) : undefined
    const parent = markParentDirty ? trackedParent : undefined
    if (handle) {
      if (this.directTextGlyphs.size > 0 && (node.spec.kind === "text" || node.spec.kind === "paragraph")) this.releaseDirectTextGlyph(handle)
      this.paintSubscriptions.release(handle, node)
      this.glyphBoxSubscriptions.release(handle, node)
      if (this.directBackdrops.size > 0 || this.directDegradedFallbackObs.size > 0) this.releaseDirectBackdrop(handle)
      if (this.directShaderFills.size > 0) this.releaseDirectShaderFill(handle)
      if (this.directExternalDraws.size > 0) this.releaseDirectExternalDraw(handle)
      if (this.directCompositions.size > 0) this.releaseDirectComposition(handle)
      if (this.directColorTransitions.size > 0) this.releaseDirectColorTransition(handle)
      if (scope && (scope.directFlipNodes.size > 0 || scope.directFlipCandidates.size > 0)) this.recordDepartedDirectFlip(node, scope)
      if (node.registeredAnchor !== undefined && this.directAnchors.get(node.registeredAnchor) === node) {
        this.directAnchors.delete(node.registeredAnchor); node.registeredAnchor = undefined
      }
      this.directScrollSlots.delete(handle)
      this.syncedViewportHandles.delete(handle); this.directPresFlags.delete(handle)
      this.handleToNode.delete(handle); this.handleToParent.delete(handle)
    }
    this.deletePresChannelNode(node)
    if (!scope) return
    scope.dirtyNodes.delete(node); scope.directDirtyNodes.delete(node); scope.dirtyTopologyParents.delete(node)
    scope.paintChildrenParents.delete(node); scope.dirtyPaintNodes.delete(node)
    if (scope.islandNodes.delete(node)) {
      const k = node.spec.kind
      if (k === "paragraph") {
        if (scope.paragraphCount > 0) scope.paragraphCount--
        scope.adjustParagraphSubtreeCount(node, trackedParent ?? node.layoutParent, -1)
      }
      if (k !== "text" && scope.containerIslandCount > 0) scope.containerIslandCount--
      scope.viewportIslands.delete(node); scope.containerIslands.delete(node)
    }
    scope.lastIslandHints.delete(node); scope.dirtyIslands.delete(node)
    if (node.spec.kind === "scroll") { scope.scrollNodes.delete(node); scope.scrollLastContent.delete(node) }
    if (!markParentDirty) return
    if (parent && !scope.fullSyncNeeded) { if (!scope.containerIslands.has(parent)) scope.dirtyTopologyParents.add(parent) }
    else { scope.fullSyncNeeded = true; scope.paintSynced = false }
  }

  releaseScopeDuplicateHandles(scope: TreeSyncScope, backend: SharedSceneBackend | undefined, cmd?: CommandRingWriter): void {
    if (scope.duplicateHandles.length === 0) return
    for (let i = 0; i < scope.duplicateHandles.length; i++) {
      const h = scope.duplicateHandles[i]
      this.handleToNode.delete(h); this.handleToParent.delete(h)
      if (cmd) cmd.freeNode(h)
      else if (backend && !backend.disposed) backend.freeNode(h)
    }
    scope.duplicateHandles.length = 0; scope.duplicateHandleByKey.clear()
  }

  /** Invariant R1-I1: Cold-sync resets ONLY the target scope without touching other scopes' handles. */
  resetScopeLayoutGraph(scope: TreeSyncScope, backend?: SharedSceneBackend, cmd?: CommandRingWriter): void {
    this.releaseScopeDuplicateHandles(scope, backend, cmd)
    scope.clearLayoutSets()
    if (scope === this.main) this.clearLastCleanDraw()
  }

  reset(backend?: SharedSceneBackend): void {
    this.clearInteractiveStates(); this.releaseAllDirectPresentation()
    this.releaseAllDirectTextGlyphs(backend); this.releaseAllDirectExternalDraws(backend); this.releaseAllDirectEffects(backend)
    const cmd = backend ? this.cmd : undefined
    this.releaseScopeDuplicateHandles(this.main, backend, cmd)
    for (const scope of this.overlayScopes.values()) {
      this.releaseScopeDuplicateHandles(scope, backend, cmd)
      scope.clearPlacement()
      scope.clearAll()
    }
    this.overlayScopes.clear()
    this.main.clearAll()
    this.handleToNode.clear(); this.handleToParent.clear()
    this.clearLastCleanDraw()
    if (backend) this.flushCommands(backend)
    else if (this.ownsCmd) this.cmd.reset()
    this.paintSubscriptions.clear()
    this.glyphBoxSubscriptions.clear()
    this.mirroredEpoch.length = this.coldSyncEpoch.length = this.pendingAllocNodes.length = this.scratchNewlySynced.length = this.scratchDirtyParents.length = this.scratchSyncedDirty.length = 0
    this.scratchScrollGlyphRoots.length = 0
    this.mirrorSeq = this.coldSyncSeq = 0
    this.lastOverlayOrderedIds = undefined
  }
}

/** True when `node` is a zero-callback measured opaque island (`LAYOUT_FLAG_ISLAND`) inside Rust layout. */
export function isOpaqueIslandNode(node: HostNode): boolean {
  if (node.customLayout || node.layoutProtocol) return true
  const k = node.spec.kind
  return k === "text" || k === "paragraph" || k === "layout"
}

/** True for built-in layout containers solved exclusively in Rust `sunglint-scene-core`. */
export function isBuiltInRustContainer(node: HostNode): boolean {
  if (isOpaqueIslandNode(node)) return false
  const k = node.spec.kind
  return k === "col" || k === "row" || k === "layers" || k === "grid" || k === "grid-cell" || k === "scroll"
}

/** Release all `sharedHandle`s owned by `node` and its descendants from `backend` (batched when `state` is given). */
export function releaseSharedHandles(node: HostNode, backend: SharedSceneBackend | undefined, state?: SharedCutoverState): void {
  const live = Boolean(backend && !backend.disposed)
  const useCmd = Boolean(live && state)
  const visit = (cur: HostNode): void => {
    const hasElided = cur.templateElidedSlots !== undefined || cur.templateStage2 !== undefined
    if (cur.sharedHandle) {
      if (useCmd) {
        if (hasElided) state!.cmd.freeSubtree(cur.sharedHandle)
        else state!.cmd.freeNode(cur.sharedHandle)
      } else if (live) {
        if (hasElided && backend!.freeSubtree) backend!.freeSubtree(cur.sharedHandle)
        else backend!.freeNode(cur.sharedHandle)
      }
      unbindHostShared(cur)
    }
    if (hasElided) clearStage2TemplateBindings(cur)
    for (let i = 0; i < cur.children.length; i++) visit(cur.children[i])
  }
  visit(node)
  if (useCmd) state!.flushCommands(backend)
}
