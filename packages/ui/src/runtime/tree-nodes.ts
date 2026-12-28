import { createSizeLimits, hasSizeLimits, type StoredSizeLimits } from "../layout/values"
import type { CustomLayoutState } from "../layout/custom"
import type { LayoutMemo } from "../layout/engine"
import { resolvePadding, zeroPadding, type ContentPadding } from "../layout/padding"
import type { LayoutProtocol } from "../layout/protocol"
import type { ParagraphCache, TextCache } from "../text/layout"
import type { AccessibilityProps } from "./accessibility"
import type { ContextScope } from "./context"
import type { HostLifecycleState } from "./lifecycle"
import type { Observation } from "./reactive"
import type { ViewTransition } from "./transition"
import { isContainer, type Bounds, type HostSpec, type OverlayAnchor, type OverlaySpec, type ViewStateStyle } from "./views"
import {
  HG_BOUNDS_H, HG_BOUNDS_W, HG_BOUNDS_X, HG_BOUNDS_Y, HG_CONTENT_H, HG_CONTENT_W, HG_MEASURED_H, HG_MEASURED_W,
  HG_NATURAL_H, HG_PAINT_H, SOA_GEO_STRIDE, soaHandleChunk, soaHandleSlot,
} from "./soa-store"
import { CAP_LAID_OUT, capOfHostSpec } from "./capability"
import type { SharedSceneBackend } from "./shared-scene-bridge"

export interface RustTemplateStage2Plan {
  readonly payload: Uint32Array
  /** Indices requested back from Rust `instantiate_template` (JS-materialized nodes + direct elided children of JS parents). */
  readonly rustOutIndices: Uint16Array
  /** Map from template node index -> slot in `rustOutHandles` (`-1` for nested elided grandchildren). */
  readonly rustOutPos: Int16Array
  /** Template node indices that must materialize a JS `HostNode` (strict subset of `0..nodeCount`). */
  readonly jsNodeIndices: Uint16Array
  /** Number of pure-static internal nodes elided from JS `HostNode` materialization per instantiation. */
  readonly elidedCount: number
  /** Per-JS-parent ordered child template indices (only set for JS parents that own >= 1 elided direct child). */
  readonly parentChildTemplateIndices: Map<number, readonly number[]>
  /** Map from template node index -> true iff elided from JS. */
  readonly isElided: Uint8Array
  /** Registered 1-based template IDs keyed per `SharedSceneBackend`. */
  readonly registeredIds: WeakMap<SharedSceneBackend, number>
  /** Reusable output buffer for `backend.instantiateTemplate`. */
  readonly scratchOut: Uint32Array
}

export interface RustTemplateStage2Instance {
  readonly plan: RustTemplateStage2Plan
  readonly nodesByTplIndex: readonly (HostNode | undefined)[]
}

/** A managed insertion range inside a parent HostNode's child list (or nested inside a parent FineSlot). */
export interface FineSlot {
  readonly kind: "slot"
  parent?: HostNode
  parentSlot?: FineSlot
  items: (HostNode | FineSlot)[]
  exits?: FineExitEntry[]
  /** When true, exiting nodes flatten before live items so incoming branches paint above outgoing branches. */
  exitsFirst?: boolean
  /** Set by `For`: the slot's items come from a keyed list, so a stack made only of this slot can retain placements. */
  keyed?: boolean
}

export interface FineExitEntry {
  readonly scope: ExitScope
  readonly nodes: HostNode[]
  readonly dispose: () => void
  slot?: FineSlot
  /** The overlay this entry keeps alive while it closes. */
  overlay?: OverlayNode
  /** Invoked once after the exit completes and its nodes are removed/disposed (not called on restore or cancel). */
  onComplete?: () => void
}

export interface FineChildAccessor { (): Child }

/**
 * Anything a component may render: host nodes, dynamic slots, overlays, arrays, accessors, and the empty values
 * `null`, `undefined`, `false` and `true`.
 */
export type Child =
  | HostNode
  | OverlayNode
  | FineSlot
  | null
  | undefined
  | boolean
  | readonly Child[]
  | FineChildAccessor

export interface NodeState {
  owner?: HostNode | OverlayNode
  exiting?: ExitScope
}

export interface ExitScope {
  root: HostNode | OverlayNode
  overlay?: OverlayNode
  /** Exclude direct exiting roots from parent layout flow while continuing to paint them at frozen bounds. */
  popLayout?: boolean
  /** Remove completed tracks so finishing a scope requires no descendant scan. */
  transitions: Set<HostNode>
}

export interface HostNode extends NodeState {
  kind: "host"
  spec: HostSpec
  children: HostNode[]
  layoutProtocol?: LayoutProtocol<unknown>
  layoutChildren: HostNode[]
  /**
   * Painted children when different from `layoutChildren` (allocated only while a container has active
   * `popLayout` exiting children that remain painted at their frozen bounds outside layout flow).
   */
  paintChildren?: HostNode[]
  layoutParent?: HostNode
  padding: ContentPadding
  sizeLimits?: StoredSizeLimits
  measureWidthObservation?: Observation
  measureHeightObservation?: Observation
  /** Installed while assistive technology observes this host's semantics. */
  accessibilityObservation?: Observation
  /** Fallback accessibility semantics published via `InteractionTarget.setAria` when `props.accessibility` is unset. */
  interactAria?: AccessibilityProps
  idealWidth?: number
  measuredWidth: number
  measuredHeight: number
  contentWidth: number
  contentHeight: number
  bounds: Bounds
  /** The reference registered in the current paint tree. */
  registeredAnchor?: OverlayAnchor
  /** The last paint sync placed this leaf directly in its enclosing group with no external anchor. */
  directPlacement?: boolean
  textCache?: TextCache
  paragraphCache?: ParagraphCache
  paragraphInset?: { preferred: number; left: number }
  overlay?: OverlayNode
  themeScope?: ContextScope
  customLayout?: CustomLayoutState
  transition?: ViewTransition
  /** Interaction state outlives a change of the base source or its animation owner. */
  presentationOverride?: Pick<ViewStateStyle, "opacity" | "transform"> & { readonly visibility?: "visible" | "hidden" }
  naturalHeight?: number
  paintHeight?: number
  /** Optional dynamic slot segment table owned by `fine-slots.ts` (replaces hot `WeakMap` lookup). */
  containerSlots?: { readonly segments: (HostNode | FineSlot)[]; ownersDirty: boolean }
  /** Optional scroll controlled-number bindings owned by `host-props.ts` (replaces `WeakMap` lookup). */
  controlledScroll?: unknown
  /** Optional reactive layout-value slots owned by `LayoutValues` (replaces `WeakMap` lookup). */
  layoutValueSlots?: unknown
  /** The layout epoch in which this subtree was last laid out without an invalidation since. See `LayoutCache`. */
  layoutValid?: number
  layoutMemo?: LayoutMemo
  /** True while deferred exit removal postpones flattening child sequences until the next read or write. */
  childrenPending?: boolean
  /** Absent on the common first mount. Only the release machine can change exit ownership. */
  lifetime?: HostLifecycleState<ExitScope>
  readonly exiting?: ExitScope
  /** True while `spec` / `spec.props` are borrowed from a pre-compiled static subtree template (copy-on-write on mutation). */
  cowProps?: boolean
  /** Generational u32 handle into an attached native/WASM `SharedSceneBackend` (`0` = unattached). */
  sharedHandle?: number
  /** Attached native/WASM `SharedSceneBackend` for direct TypedArray decoding & Block B writes (Phase 9-1). */
  sharedBackend?: SharedSceneBackend
  /** Pre-baked static template Block B slice for zero-parse cold sync into `SharedSceneBackend`. */
  templateBlockB?: TemplateSharedBlockB
  /** True while this node's geometry/metrics are authored by an enclosing JS `<Layout>` / `LazyList` island rather than Rust layout. */
  directViewportOwned?: boolean
  /** Axiom A2 monotonic capability bitmask (`CAP_*`): `ActualUsedChannels(node) ⊆ cap`. */
  cap: number
  /** Last mirrored width scalar for live-bound observed nodes (avoids allocating `{ x, y, width, height }` on move). */
  mirroredWidth?: number
  /** Last mirrored paintHeight scalar for opaque islands (`Paragraph`) to preserve exact width/height `dirtyPaint`. */
  mirroredPaintHeight?: number
  /** Track 2 Stage 2: Ordered direct template child slots mixing elided Rust-only handles (`number`) & JS `HostNode`s. */
  templateElidedSlots?: readonly (number | HostNode)[]
  /** Track 2 Stage 2: True when this node's handle & static Block B/D were bulk-cloned by Rust `instantiateTemplate`. */
  rustTemplateOwned?: boolean
  /** Track 2 Stage 2: Root descriptor allowing re-hydration across backend swaps or standalone subtree measurement. */
  templateStage2?: RustTemplateStage2Instance
  /** Bind this node directly to a live `SharedSceneBackend` handle. */
  bindShared?(backend: SharedSceneBackend, handle: number): void
  /** Detach from `SharedSceneBackend`, optionally snapshotting live Block C geometry into local fallback scalars. */
  unbindShared?(snapshot?: boolean): void
  /** Decode one Block B `layoutF32` scalar directly from shared memory (`NaN` when unbound). */
  readSharedLayoutF32?(field: number): number
  /** Write one Block B `layoutF32` scalar directly into shared memory; returns true if the f32 value changed. */
  writeSharedLayoutF32?(field: number, value: number): boolean
  /** Decode one Block B `layoutU32` word directly from shared memory (`0` when unbound). */
  readSharedLayoutU32?(field: number): number
  /** Write one Block B `layoutU32` word directly into shared memory; returns true if the u32 value changed. */
  writeSharedLayoutU32?(field: number, value: number): boolean
  /** Decode Block C bounds (`x`, `y`, `width`, `height`) directly from shared memory. */
  decodeSharedBounds?(out?: Bounds): Bounds
  /** Fast O(1) check whether a live-bound node has a local bounds override at `rev`. */
  hasLocalBoundsOverride?(rev: number): boolean
}

export interface TemplateSharedBlockB {
  readonly layoutF32: Float32Array
  readonly layoutFlags: Uint32Array
  readonly index: number
  readonly isIsland: boolean
}

export interface OverlayNode extends NodeState {
  kind: "overlay"
  spec: OverlaySpec
  children: HostNode[]
  root: HostNode
  panel: HostNode
  backdrop: HostNode
  parent?: OverlayNode
}

export function layoutProtocolOf(spec: HostSpec): LayoutProtocol<unknown> | undefined {
  switch (spec.kind) {
    case "scroll": return spec.props.layout
    case "layout": return spec.props.layout
  }
}

export const emptyChildren = Object.freeze([]) as unknown as HostNode[]

let flushProjectedChildren: ((node: HostNode) => void) | undefined

export function setChildrenProjectionHook(flush: (node: HostNode) => void): void {
  flushProjectedChildren = flush
}

const FLAG_CHILDREN_PENDING = 1 << 0
const FLAG_COW_PROPS = 1 << 1
const FLAG_DIRECT_VIEWPORT_OWNED = 1 << 2

const GEO_BOUNDS_CACHED = 1 << 0
const GEO_BOUNDS_LOCAL = 1 << 1
const GEO_PAINT_H = 1 << 2
const GEO_NATURAL_H = 1 << 3
const GEO_MEASURED_W = 1 << 4
const GEO_MEASURED_H = 1 << 5
const GEO_CONTENT_W = 1 << 6
const GEO_CONTENT_H = 1 << 7

interface LocalGeoState {
  geoEpoch: number
  geoMask: number
  bounds?: Bounds
  paintHeight: number
  naturalHeight?: number
  measuredWidth: number
  measuredHeight: number
  contentWidth: number
  contentHeight: number
}

function createLocalGeoState(): LocalGeoState {
  return {
    geoEpoch: -1, geoMask: 0, bounds: undefined, paintHeight: 0, naturalHeight: undefined,
    measuredWidth: 0, measuredHeight: 0, contentWidth: 0, contentHeight: 0,
  }
}

function resetLocalGeoEpochs(g: LocalGeoState): void {
  g.geoEpoch = -1
  g.geoMask = 0
}

class ProjectedHostNode implements HostNode {
  // Constant `kind` lives on the prototype (zero per-instance slot).
  declare readonly kind: "host"

  // 12-slot hot shell (identical own-property order on every instance).
  spec: HostSpec
  overlay: OverlayNode | undefined
  themeScope: ContextScope | undefined
  owner: HostNode["owner"] = undefined
  layoutParent: HostNode | undefined = undefined
  cap = 0
  sharedHandle = 0
  sharedBackend: SharedSceneBackend | undefined = undefined
  /** Packed `(chunkId << 8) | slot` into `sharedBackend`, or `-1` when unbound (1 SMI instead of 3 fields). */
  private _sharedLoc = -1
  /** Packed booleans: `childrenPending | cowProps | directViewportOwned`. */
  private _flags = 0
  private _children: HostNode[]
  private _layoutChildren: HostNode[]
  containerSlots: { readonly segments: (HostNode | FineSlot)[]; ownersDirty: boolean } | undefined = undefined

  // Cold / rare fields: zero own-property slots allocated on common static/leaf nodes until actually needed.
  declare private _padding?: ContentPadding
  declare private _localGeo?: LocalGeoState
  declare private _paintChildren?: HostNode[]
  declare templateBlockB?: TemplateSharedBlockB
  declare layoutValid?: number
  declare idealWidth?: number
  declare layoutProtocol?: LayoutProtocol<unknown>
  declare sizeLimits?: StoredSizeLimits
  declare textCache?: TextCache
  declare layoutMemo?: LayoutMemo
  declare transition?: ViewTransition
  declare lifetime?: HostLifecycleState<ExitScope>
  declare customLayout?: CustomLayoutState
  declare mirroredWidth?: number
  declare mirroredPaintHeight?: number
  declare templateElidedSlots?: readonly (number | HostNode)[]
  declare rustTemplateOwned?: boolean
  declare templateStage2?: RustTemplateStage2Instance
  declare controlledScroll?: unknown
  declare layoutValueSlots?: unknown

  constructor(
    spec: HostSpec,
    overlay: OverlayNode | undefined,
    themeScope: ContextScope | undefined,
    prebaked?: {
      readonly isContainer: boolean
      readonly layoutProtocol: LayoutProtocol<unknown> | undefined
      readonly padding: ContentPadding
      readonly sizeLimits: StoredSizeLimits | undefined
      readonly cowProps: boolean
      readonly templateBlockB?: TemplateSharedBlockB
      readonly cap?: number
    },
  ) {
    this.spec = spec
    this.overlay = overlay
    this.themeScope = themeScope
    if (prebaked) {
      this.cap = prebaked.cap ?? 0
      if (prebaked.cowProps) this._flags = FLAG_COW_PROPS
      this._children = prebaked.isContainer ? [] : emptyChildren
      this._layoutChildren = this._children
      if (prebaked.layoutProtocol !== undefined) this.layoutProtocol = prebaked.layoutProtocol
      if (prebaked.padding !== zeroPadding) this._padding = prebaked.padding
      if (prebaked.sizeLimits !== undefined) this.sizeLimits = prebaked.sizeLimits
      if (prebaked.templateBlockB !== undefined) this.templateBlockB = prebaked.templateBlockB
    } else {
      const container = isContainer(spec)
      this._children = container ? [] : emptyChildren
      this._layoutChildren = this._children
      const lp = layoutProtocolOf(spec)
      if (lp !== undefined) this.layoutProtocol = lp
      if (container) {
        const pad = resolvePadding(spec.props)
        if (pad !== zeroPadding) this._padding = pad
      }
      if (hasSizeLimits(spec.props)) this.sizeLimits = createSizeLimits(spec.props)
    }
  }

  get padding(): ContentPadding {
    return this._padding ?? zeroPadding
  }
  set padding(value: ContentPadding) {
    if (value !== zeroPadding || this._padding !== undefined) this._padding = value
  }

  private setFlag(bit: number, value: boolean): void {
    if (value) this._flags |= bit
    else this._flags &= ~bit
  }

  get childrenPending(): boolean { return (this._flags & FLAG_CHILDREN_PENDING) !== 0 }
  set childrenPending(value: boolean) { this.setFlag(FLAG_CHILDREN_PENDING, value) }

  get cowProps(): boolean { return (this._flags & FLAG_COW_PROPS) !== 0 }
  set cowProps(value: boolean) { this.setFlag(FLAG_COW_PROPS, value) }

  get directViewportOwned(): boolean { return (this._flags & FLAG_DIRECT_VIEWPORT_OWNED) !== 0 }
  set directViewportOwned(value: boolean) { this.setFlag(FLAG_DIRECT_VIEWPORT_OWNED, value) }

  private hasLocalGeo(rev: number, bit: number): boolean {
    const g = this._localGeo
    return g !== undefined && g.geoEpoch === rev && (g.geoMask & bit) !== 0
  }

  private markLocalGeo(rev: number, bit: number): LocalGeoState {
    const g = this.ensureLocalGeo()
    if (g.geoEpoch !== rev) { g.geoEpoch = rev; g.geoMask = bit }
    else g.geoMask |= bit
    return g
  }

  hasLocalBoundsOverride(rev: number): boolean {
    return this.hasLocalGeo(rev, GEO_BOUNDS_LOCAL)
  }

  private ensureLocalGeo(): LocalGeoState {
    return this._localGeo ?? (this._localGeo = createLocalGeoState())
  }

  private liveBackend(): SharedSceneBackend | undefined {
    const b = this.sharedBackend
    return this._sharedLoc >= 0 && b && !b.disposed ? b : undefined
  }

  private liveGeoBackend(): SharedSceneBackend | undefined {
    return (this._flags & FLAG_DIRECT_VIEWPORT_OWNED) === 0 ? this.liveBackend() : undefined
  }

  private liveScrollBackend(): SharedSceneBackend | undefined {
    return this.spec.kind === "scroll" && !this.layoutProtocol && !this.customLayout ? this.liveGeoBackend() : undefined
  }

  private readGeo(backend: SharedSceneBackend, field: number): number {
    const loc = this._sharedLoc
    return backend.chunkViews(loc >>> 8).geoF32[(loc & 0xff) * SOA_GEO_STRIDE + field]
  }

  private flushIfPending(): void {
    if ((this._flags & FLAG_CHILDREN_PENDING) !== 0) flushProjectedChildren!(this)
  }

  bindShared(backend: SharedSceneBackend, handle: number): void {
    this.sharedBackend = backend
    this.sharedHandle = handle
    if (this._localGeo !== undefined) resetLocalGeoEpochs(this._localGeo)
    this._sharedLoc = handle ? ((soaHandleChunk(handle) << 8) | soaHandleSlot(handle)) : -1
  }

  unbindShared(snapshot = true): void {
    const loc = this._sharedLoc
    if (snapshot && loc >= 0) {
      const backend = this.sharedBackend
      if (backend && !backend.disposed && this.sharedHandle) {
        this.cap |= CAP_LAID_OUT
        const g = backend.chunkViews(loc >>> 8).geoF32
        const base = (loc & 0xff) * SOA_GEO_STRIDE
        const rev = backend.tickRevision ?? 0
        const lg = this.ensureLocalGeo()
        const validMask = lg.geoEpoch === rev ? lg.geoMask : 0
        if ((validMask & GEO_BOUNDS_LOCAL) === 0) {
          lg.bounds = { x: g[base + HG_BOUNDS_X], y: g[base + HG_BOUNDS_Y], width: g[base + HG_BOUNDS_W], height: g[base + HG_BOUNDS_H] }
        }
        if ((validMask & GEO_PAINT_H) === 0) lg.paintHeight = g[base + HG_PAINT_H]
        if ((validMask & GEO_NATURAL_H) === 0) lg.naturalHeight = this.transition?.resizes ? g[base + HG_NATURAL_H] : undefined
        if ((validMask & GEO_MEASURED_W) === 0) lg.measuredWidth = g[base + HG_MEASURED_W]
        if ((validMask & GEO_MEASURED_H) === 0) lg.measuredHeight = g[base + HG_MEASURED_H]
        if (this.spec.kind === "scroll" && !this.layoutProtocol && !this.customLayout) {
          if ((validMask & GEO_CONTENT_W) === 0) lg.contentWidth = g[base + HG_CONTENT_W]
          if ((validMask & GEO_CONTENT_H) === 0) lg.contentHeight = g[base + HG_CONTENT_H]
        }
      }
    }
    this.sharedBackend = undefined
    this.sharedHandle = 0
    this._sharedLoc = -1
    if (this._localGeo !== undefined) resetLocalGeoEpochs(this._localGeo)
  }

  readSharedLayoutF32(field: number): number {
    const backend = this.liveBackend()
    return backend ? backend.chunkViews(this._sharedLoc >>> 8).layoutF32[((this._sharedLoc & 0xff) << 4) + field] : Number.NaN
  }

  writeSharedLayoutF32(field: number, value: number): boolean {
    const backend = this.liveBackend()
    if (!backend) return false
    const f = backend.chunkViews(this._sharedLoc >>> 8).layoutF32
    const idx = ((this._sharedLoc & 0xff) << 4) + field
    if (Object.is(f[idx], Math.fround(value))) return false
    f[idx] = value
    return true
  }

  readSharedLayoutU32(field: number): number {
    const backend = this.liveBackend()
    return backend ? backend.chunkViews(this._sharedLoc >>> 8).layoutU32[((this._sharedLoc & 0xff) << 4) + field] : 0
  }

  writeSharedLayoutU32(field: number, value: number): boolean {
    const backend = this.liveBackend()
    if (!backend) return false
    const u = backend.chunkViews(this._sharedLoc >>> 8).layoutU32
    const idx = ((this._sharedLoc & 0xff) << 4) + field
    const next = value >>> 0
    if (u[idx] === next) return false
    u[idx] = next
    return true
  }

  decodeSharedBounds(out?: Bounds): Bounds {
    const backend = this.liveBackend()
    let x: number, y: number, width: number, height: number
    if (!backend) {
      const b = this.bounds
      x = b.x; y = b.y; width = b.width; height = b.height
    } else {
      const loc = this._sharedLoc
      const g = backend.chunkViews(loc >>> 8).geoF32
      const base = (loc & 0xff) * SOA_GEO_STRIDE
      x = g[base + HG_BOUNDS_X]; y = g[base + HG_BOUNDS_Y]; width = g[base + HG_BOUNDS_W]; height = g[base + HG_BOUNDS_H]
    }
    if (out) { out.x = x; out.y = y; out.width = width; out.height = height; return out }
    return { x, y, width, height }
  }

  get bounds(): Bounds {
    const backend = this.liveGeoBackend()
    if (backend) {
      const rev = backend.tickRevision ?? 0
      if (this.hasLocalGeo(rev, GEO_BOUNDS_LOCAL | GEO_BOUNDS_CACHED) && this._localGeo!.bounds) return this._localGeo!.bounds
      const loc = this._sharedLoc, g = backend.chunkViews(loc >>> 8).geoF32, base = (loc & 0xff) * SOA_GEO_STRIDE
      const b: Bounds = { x: g[base + HG_BOUNDS_X], y: g[base + HG_BOUNDS_Y], width: g[base + HG_BOUNDS_W], height: g[base + HG_BOUNDS_H] }
      this.markLocalGeo(rev, GEO_BOUNDS_CACHED).bounds = b
      return b
    }
    const lg = this.ensureLocalGeo()
    return lg.bounds ?? (lg.bounds = { x: 0, y: 0, width: 0, height: 0 })
  }
  set bounds(value: Bounds) {
    const backend = this.liveGeoBackend()
    const lg = backend ? this.markLocalGeo(backend.tickRevision ?? 0, GEO_BOUNDS_LOCAL | GEO_BOUNDS_CACHED) : this.ensureLocalGeo()
    lg.bounds = value
  }

  get naturalHeight(): number | undefined {
    const backend = this.liveGeoBackend()
    if (backend && !this.hasLocalGeo(backend.tickRevision ?? 0, GEO_NATURAL_H)) {
      return this.transition?.resizes ? this.readGeo(backend, HG_NATURAL_H) : undefined
    }
    return this._localGeo?.naturalHeight
  }
  set naturalHeight(value: number | undefined) {
    const backend = this.liveGeoBackend()
    const lg = backend ? this.markLocalGeo(backend.tickRevision ?? 0, GEO_NATURAL_H) : this.ensureLocalGeo()
    lg.naturalHeight = value
  }

  get paintHeight(): number {
    const backend = this.liveGeoBackend()
    if (backend && !this.hasLocalGeo(backend.tickRevision ?? 0, GEO_PAINT_H)) return this.readGeo(backend, HG_PAINT_H)
    return this._localGeo?.paintHeight ?? 0
  }
  set paintHeight(value: number) {
    const backend = this.liveGeoBackend()
    const lg = backend ? this.markLocalGeo(backend.tickRevision ?? 0, GEO_PAINT_H) : this.ensureLocalGeo()
    lg.paintHeight = value
  }

  get measuredWidth(): number {
    const backend = this.liveGeoBackend()
    if (backend && !this.hasLocalGeo(backend.tickRevision ?? 0, GEO_MEASURED_W)) return this.readGeo(backend, HG_MEASURED_W)
    return this._localGeo?.measuredWidth ?? 0
  }
  set measuredWidth(value: number) {
    const backend = this.liveGeoBackend()
    const lg = backend ? this.markLocalGeo(backend.tickRevision ?? 0, GEO_MEASURED_W) : this.ensureLocalGeo()
    lg.measuredWidth = value
  }

  get measuredHeight(): number {
    const backend = this.liveGeoBackend()
    if (backend && !this.hasLocalGeo(backend.tickRevision ?? 0, GEO_MEASURED_H)) return this.readGeo(backend, HG_MEASURED_H)
    return this._localGeo?.measuredHeight ?? 0
  }
  set measuredHeight(value: number) {
    const backend = this.liveGeoBackend()
    const lg = backend ? this.markLocalGeo(backend.tickRevision ?? 0, GEO_MEASURED_H) : this.ensureLocalGeo()
    lg.measuredHeight = value
  }

  get contentWidth(): number {
    const backend = this.liveScrollBackend()
    if (backend && !this.hasLocalGeo(backend.tickRevision ?? 0, GEO_CONTENT_W)) return this.readGeo(backend, HG_CONTENT_W)
    return this._localGeo?.contentWidth ?? 0
  }
  set contentWidth(value: number) {
    const backend = this.liveScrollBackend()
    const lg = backend ? this.markLocalGeo(backend.tickRevision ?? 0, GEO_CONTENT_W) : this.ensureLocalGeo()
    lg.contentWidth = value
  }

  get contentHeight(): number {
    const backend = this.liveScrollBackend()
    if (backend && !this.hasLocalGeo(backend.tickRevision ?? 0, GEO_CONTENT_H)) return this.readGeo(backend, HG_CONTENT_H)
    return this._localGeo?.contentHeight ?? 0
  }
  set contentHeight(value: number) {
    const backend = this.liveScrollBackend()
    const lg = backend ? this.markLocalGeo(backend.tickRevision ?? 0, GEO_CONTENT_H) : this.ensureLocalGeo()
    lg.contentHeight = value
  }

  get exiting(): ExitScope | undefined {
    return this.lifetime?.kind === "retained" ? this.lifetime.claims[0] : undefined
  }

  get children(): HostNode[] { this.flushIfPending(); return this._children }
  set children(value: HostNode[]) { this.flushIfPending(); this._children = value }
  get layoutChildren(): HostNode[] { this.flushIfPending(); return this._layoutChildren }
  set layoutChildren(value: HostNode[]) { this.flushIfPending(); this._layoutChildren = value }
  get paintChildren(): HostNode[] | undefined { this.flushIfPending(); return this._paintChildren }
  set paintChildren(value: HostNode[] | undefined) { this.flushIfPending(); this._paintChildren = value }
}

;(ProjectedHostNode.prototype as { kind: "host" }).kind = "host"

export function createHostNode(
  spec: HostSpec,
  overlay?: OverlayNode,
  themeScope?: ContextScope,
  cap?: number,
): HostNode {
  const node = new ProjectedHostNode(spec, overlay, themeScope)
  node.cap = cap === undefined ? capOfHostSpec(spec) : cap
  return node
}

export function createFastHostNode(
  spec: HostSpec,
  overlay: OverlayNode | undefined,
  themeScope: ContextScope | undefined,
  isContainerHost: boolean,
  layoutProtocol: LayoutProtocol<unknown> | undefined,
  padding: ContentPadding,
  sizeLimits: StoredSizeLimits | undefined,
  cowProps: boolean,
  templateBlockB?: TemplateSharedBlockB,
  cap = 0,
): HostNode {
  return new ProjectedHostNode(spec, overlay, themeScope, {
    isContainer: isContainerHost,
    layoutProtocol,
    padding,
    sizeLimits,
    cowProps,
    templateBlockB,
    cap,
  })
}

export function bindHostShared(node: HostNode, backend: SharedSceneBackend, handle: number): void {
  if (node.bindShared) node.bindShared(backend, handle)
  else {
    node.sharedBackend = backend
    node.sharedHandle = handle
  }
}

export function unbindHostShared(node: HostNode, snapshot = true): void {
  if (node.unbindShared) node.unbindShared(snapshot)
  else {
    node.sharedBackend = undefined
    node.sharedHandle = 0
  }
}

/** Shallow-clone a static/COW props object along with its plain `style` sub-object so mutations stay isolated. */
export function clonePropsWithStyle(raw: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...raw }
  const style = out.style
  if (style && typeof style === "object" && !Array.isArray(style)) {
    out.style = { ...(style as Record<string, unknown>) }
  }
  return out
}

/** Materialize an owned shallow copy of `node.spec` + `props` (+ `style`) on first mutation of a COW template node. */
export function cloneCowSpec(node: HostNode): void {
  if (!node.cowProps) return
  node.cowProps = false
  const nextProps = clonePropsWithStyle(node.spec.props as Record<string, unknown>)
  node.spec = { ...node.spec, props: nextProps } as HostSpec
}

/** Track 2 Stage 2 telemetry counters for formal verification & performance audits. */
export const templateCloneStats = {
  rustInstantiations: 0,
  jsFallbackInstantiations: 0,
  elidedJsNodes: 0,
}

export function clearStage2TemplateBindings(node: HostNode): void {
  const st2 = node.templateStage2
  if (st2) {
    const jsIndices = st2.plan.jsNodeIndices
    for (let k = 0; k < jsIndices.length; k++) {
      const jn = st2.nodesByTplIndex[jsIndices[k]]
      if (jn) {
        jn.rustTemplateOwned = undefined
        jn.templateElidedSlots = undefined
      }
    }
  } else {
    node.rustTemplateOwned = undefined
    node.templateElidedSlots = undefined
  }
}

function instantiateTemplateCore(
  st2: RustTemplateStage2Instance,
  backend: SharedSceneBackend,
  onJsNode: (node: HostNode, handle: number) => void,
  onElidedSlots: (parent: HostNode, slots: readonly (number | HostNode)[]) => void,
  beforeInstantiate?: () => void,
): number {
  if (backend.disposed || !backend.registerTemplate || !backend.instantiateTemplate) return 0
  const plan = st2.plan
  let tplId = plan.registeredIds.get(backend)
  if (tplId === undefined) {
    tplId = backend.registerTemplate(plan.payload, plan.payload.length)
    if (tplId > 0) plan.registeredIds.set(backend, tplId)
  }
  if (!tplId) return 0
  beforeInstantiate?.()
  const outHandles = plan.scratchOut
  if (backend.instantiateTemplate(tplId, outHandles) !== plan.rustOutIndices.length) return 0
  const jsIndices = plan.jsNodeIndices, outPos = plan.rustOutPos, nodes = st2.nodesByTplIndex
  for (let k = 0; k < jsIndices.length; k++) {
    const i = jsIndices[k]
    onJsNode(nodes[i]!, outHandles[outPos[i]])
  }
  for (const [pIdx, childTemplateIndices] of plan.parentChildTemplateIndices) {
    const slots: (number | HostNode)[] = new Array(childTemplateIndices.length)
    for (let j = 0; j < childTemplateIndices.length; j++) {
      const cIdx = childTemplateIndices[j]
      slots[j] = plan.isElided[cIdx] === 1 ? outHandles[outPos[cIdx]] : nodes[cIdx]!
    }
    onElidedSlots(nodes[pIdx]!, slots)
  }
  return outHandles[outPos[0]]
}

export function hydrateStage2TemplateInstance(
  st2: RustTemplateStage2Instance,
  backend: SharedSceneBackend,
  beforeInstantiate?: () => void,
): boolean {
  const rootHandle = instantiateTemplateCore(
    st2, backend,
    (node, h) => { bindHostShared(node, backend, h); node.rustTemplateOwned = node.cowProps },
    (parent, slots) => { parent.templateElidedSlots = slots },
    beforeInstantiate,
  )
  if (!rootHandle) return false
  templateCloneStats.rustInstantiations++
  return true
}

export function instantiateScratchStage2Template(
  st2: RustTemplateStage2Instance,
  backend: SharedSceneBackend,
  handleMap: Map<HostNode, number>,
  elidedSlotsMap: Map<HostNode, readonly (number | HostNode)[]>,
): number {
  return instantiateTemplateCore(
    st2, backend,
    (node, h) => { handleMap.set(node, h) },
    (parent, slots) => { elidedSlotsMap.set(parent, slots) },
  )
}

/** The in-flow children of a host: excludes out-of-flow `popLayout` exits when present. */
export function layoutChildren(node: HostNode): HostNode[] {
  return node.paintChildren ? node.layoutChildren : node.children
}
