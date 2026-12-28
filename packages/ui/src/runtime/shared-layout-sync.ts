import type { createLayout } from "../layout/engine"
import {
  constrainSize, normalizeLayoutValue, reconcileLimits, sizeLimitKeys, type LayoutProperty, type LayoutValues,
} from "../layout/values"
import { viewportLayoutOf, type LayoutAxis } from "../layout/protocol"
import { AnimationSampler, readNumberSource } from "../render/animation"
import { hasInlineBox, prepareParagraph } from "../text/inline-box"
import type { TextLayoutEngine } from "../text/layout"
import type { ContentPadding } from "../layout/padding"
import {
  containerPaints, dimension, isContainer, type Alignment, type Bounds, type HostSpec, type Justify,
  type LayersAlignment, type NumberSource, type OverlayPlacement, type Size,
} from "./views"
import { CAP_GEOMETRY_OBS, CAP_LAID_OUT } from "./capability"
import {
  bindHostShared, clearStage2TemplateBindings, hydrateStage2TemplateInstance, instantiateScratchStage2Template,
  layoutChildren, unbindHostShared, type HostNode, type OverlayNode,
} from "./tree-nodes"
import {
  HG_BOUNDS_H, HG_BOUNDS_W, HG_BOUNDS_X, HG_BOUNDS_Y, HG_CONTENT_H, HG_CONTENT_W, HG_MEASURED_H, HG_MEASURED_W,
  HG_NATURAL_H, HG_PAINT_H, HL_FLEX_GROW, HL_FLEX_SHRINK, HL_GAP_CROSS, HL_GAP_MAIN, HL_HEIGHT, HL_LAYOUT_FLAGS,
  HL_MAX_H, HL_MAX_W, HL_MIN_H, HL_MIN_W, HL_PAD_BOTTOM, HL_PAD_LEFT, HL_PAD_RIGHT, HL_PAD_TOP, HL_WIDTH,
  NULL_HANDLE, SOA_DIRTY_LAYOUT, SOA_DIRTY_PAINT, SOA_FLAG_OBSERVE_BOUNDS, SOA_FLAG_POP_LAYOUT, SOA_GEO_STRIDE,
  SOA_KIND_PARAGRAPH, SOA_KIND_TEXT, SOA_LAYOUT_STRIDE, SOA_TOPO_STRIDE, TOPO_DIRTY_MASK, TOPO_FIRST_CHILD,
  TOPO_KIND_FLAGS, TOPO_NEXT_SIBLING, TOPO_PARENT, soaHandleChunk, soaHandleSlot,
} from "./soa-store"
import {
  CommandRingWriter, decodeF32Bits, f32Ceil, hostKindCode, OVERLAY_FLAG_FILL_HEIGHT, OVERLAY_FLAG_FILL_WIDTH,
  OVERLAY_FLAG_HAS_ANCHOR, OVERLAY_KIND_ABSOLUTE, OVERLAY_KIND_ANCHOR, OVERLAY_KIND_ANCHOR_CUSTOM_POS,
  OVERLAY_KIND_CENTER, OVERLAY_KIND_POINT, OVERLAY_KIND_VIEWPORT, OVERLAY_OUT_WORDS, OVERLAY_PARAMS_WORDS,
  OVERLAY_SIDE_BOTTOM, OVERLAY_SIDE_LEFT, OVERLAY_SIDE_RIGHT, OVERLAY_SIDE_TOP, OV_ANCHOR_H, OV_ANCHOR_W,
  OV_ANCHOR_X, OV_ANCHOR_Y, OV_FLAGS, OV_GAP, OV_KIND, OV_MARGIN, OV_MAX_HEIGHT, OV_OUT_AREA_H, OV_OUT_AREA_W,
  OV_OUT_AREA_X, OV_OUT_AREA_Y, OV_OUT_PANEL_H, OV_OUT_PANEL_W, OV_OUT_PANEL_X, OV_OUT_PANEL_Y, OV_P0, OV_P1,
  OV_TARGET_H, OV_TARGET_W, OV_TARGET_X, OV_TARGET_Y, SCENE_EVENT_BOUNDS_CHANGED, SCENE_EVENT_NEED_ISLAND_MEASURE,
  SCENE_EVENT_STRIDE_WORDS, ST_AXIS, ST_MODE, ST_OUT_NATURAL_H, ST_OUT_PRIMARY, ST_OUT_SECONDARY, ST_P0, ST_P1,
  ST_P2, SUBTREE_AXIS_HEIGHT, SUBTREE_AXIS_NONE, SUBTREE_AXIS_WIDTH, SUBTREE_MODE_IDEAL_WIDTH, SUBTREE_MODE_MEASURE,
  SUBTREE_MODE_PLACE, type EncodableGridTrack, type SceneTickResult, type SharedSceneBackend,
} from "./shared-scene-bridge"
import {
  acquireSubtreeScratch, HandleSlotMap, isOpaqueIslandNode, releaseSubtreeScratch, SharedCutoverState,
  type IslandPrepHint, type OverlaySyncScope, type SubtreeScratchFrame, type TreeSyncScope,
} from "./shared-cutover-state"

export { f32Ceil }

/** Canonical layout flag bits (exact parity with `sunglint-scene-core::abi`). */
const LAYOUT_FLAG_WIDTH_PCT = 1 << 6
const LAYOUT_FLAG_HEIGHT_PCT = 1 << 7
const LAYOUT_FLAG_ISLAND = 1 << 8
const LAYOUT_FLAG_SCROLL_H = 1 << 9
const LAYOUT_FLAG_ROW_WRAP = 1 << 10
const LAYOUT_ALIGN_SELF_SHIFT = 11
const LAYOUT_JUSTIFY_SELF_SHIFT = 14
const LAYOUT_SIZING_SHIFT = 17
const LAYOUT_FLAG_SEAM = 1 << 19
const LAYOUT_FLAG_HAS_RESIZE_FACTOR = 1 << 20
const LAYOUT_FLAG_FIXED_HEIGHT = 1 << 21
const LAYOUT_FLAG_BASIS_ZERO = 1 << 22
const LAYOUT_FLAG_HAS_BASIS = 1 << 23
const LAYOUT_FLAG_BASIS_PCT = 1 << 24
const LAYOUT_BASIS_MASK = LAYOUT_FLAG_BASIS_ZERO | LAYOUT_FLAG_HAS_BASIS | LAYOUT_FLAG_BASIS_PCT

const ALIGN_CODE: Record<Alignment, number> = { start: 0, center: 1, end: 2, stretch: 3 }
const JUSTIFY_CODE: Record<Justify, number> = { start: 0, center: 1, end: 2, between: 3, around: 4, evenly: 5 }
const LAYER_ALIGN_CODE: Record<LayersAlignment, number> = {
  topStart: 0, topCenter: 1 << 3, topEnd: 2 << 3,
  centerStart: 1, center: 1 | (1 << 3), centerEnd: 1 | (2 << 3),
  bottomStart: 2, bottomCenter: 2 | (1 << 3), bottomEnd: 2 | (2 << 3),
}
const DIRECT_DIM_FIELD: Partial<Record<string, readonly [LayoutProperty, number]>> = {
  width: ["width", HL_WIDTH], height: ["height", HL_HEIGHT],
  minWidth: ["minWidth", HL_MIN_W], maxWidth: ["maxWidth", HL_MAX_W],
  minHeight: ["minHeight", HL_MIN_H], maxHeight: ["maxHeight", HL_MAX_H],
}
const DIRECT_FLAG_KEYS = new Set(["align", "justify", "alignment", "wrap", "alignSelf", "justifySelf", "layoutRole"])
const DEFAULT_GRID_COLUMNS: readonly EncodableGridTrack[] = [{ fraction: 1 }]
const EMPTY_GRID_ROWS: readonly EncodableGridTrack[] = []
const NO_FIT_PROOF: readonly [number, number] = [Number.NaN, Number.NaN]

let staticSampler: AnimationSampler | undefined

interface LayoutPassEnv {
  readonly backend: SharedSceneBackend
  readonly cmd: CommandRingWriter
  readonly state?: SharedCutoverState
  readonly scope?: TreeSyncScope
  readonly text?: TextLayoutEngine
  readonly textRevision: number
  readonly jsLayout?: ReturnType<typeof createLayout>
  readonly dirtyPaint?: Set<HostNode>
  readonly values?: LayoutValues
  readonly handleMap?: Map<HostNode, number>
}

interface ConstraintState {
  readonly definiteW: number | undefined
  readonly limitW: number | undefined
  readonly maxAvailW: number | undefined
}

const definiteC = (w: number): ConstraintState => ({ definiteW: w, limitW: undefined, maxAvailW: w })
const openC = (limitW: number | undefined, maxAvailW: number | undefined): ConstraintState => ({ definiteW: undefined, limitW, maxAvailW })

function parsePercentDimension(v: unknown): number | undefined {
  if (typeof v !== "string" || !v.endsWith("%")) return undefined
  const n = Number(v.slice(0, -1))
  return Number.isFinite(n) && n >= 0 ? n : undefined
}

function resolveDimSource(node: HostNode, key: LayoutProperty, source: NumberSource | string | undefined, values?: LayoutValues): number {
  if (source === undefined || typeof source === "string") return Number.NaN
  if (typeof source === "number") return normalizeLayoutValue(key, source)
  if (values) return values.read(node, key, source)
  return normalizeLayoutValue(key, readNumberSource(source, anim => (staticSampler ??= new AnimationSampler()).sample(anim, 0).value))
}

function resolveNodeGaps(kind: HostSpec["kind"], props: Record<string, unknown>): readonly [number, number] {
  if (kind === "spacer") return [dimension(props.minLength as number | undefined), 0]
  if (kind === "row" || kind === "grid") {
    return [dimension((props.columnGap ?? props.gap) as number | undefined), dimension((props.rowGap ?? props.gap) as number | undefined)]
  }
  const gap = dimension((props.rowGap ?? props.gap) as number | undefined)
  return [gap, gap]
}

const isLayerMatchParentNode = (node: HostNode): boolean =>
  node.spec.props.sizing === "matchParent" && node.owner?.kind === "host" && node.owner.spec.kind === "layers"

type BasisFlagKind = "auto" | "zero" | "px" | "pct"

function resolveFlexBasis(
  node: HostNode, raw: unknown, values?: LayoutValues,
): { readonly kind: BasisFlagKind; readonly value: number } {
  if (raw === undefined || raw === "auto") return { kind: "auto", value: Number.NaN }
  if (raw === 0 || raw === "0%") return { kind: "zero", value: 0 }
  const pct = parsePercentDimension(raw)
  if (pct !== undefined) return pct <= 0 ? { kind: "zero", value: 0 } : { kind: "pct", value: pct }
  const v = resolveDimSource(node, "basis", raw as NumberSource | string | undefined, values)
  if (Number.isNaN(v)) return { kind: "auto", value: Number.NaN }
  return v <= 0 ? { kind: "zero", value: 0 } : { kind: "px", value: v }
}

function encodeLayoutFlagsFromProps(
  kind: HostSpec["kind"], props: Record<string, unknown>, isIsland: boolean, widthPct: boolean, heightPct: boolean, resizes: boolean,
  basisKind: BasisFlagKind = "auto",
): number {
  let flags = kind === "layers"
    ? (LAYER_ALIGN_CODE[(props.alignment as LayersAlignment | undefined) ?? "center"] ?? LAYER_ALIGN_CODE.center)
    : ((ALIGN_CODE[props.align as Alignment] ?? (kind === "col" || kind === "scroll" || kind === "grid-cell" ? 3 : 0)) |
       ((JUSTIFY_CODE[props.justify as Justify] ?? 0) << 3))
  if (widthPct) flags |= LAYOUT_FLAG_WIDTH_PCT
  if (heightPct) flags |= LAYOUT_FLAG_HEIGHT_PCT
  if (isIsland) flags |= LAYOUT_FLAG_ISLAND
  if (kind === "scroll" && (props.axis === "horizontal" || props.axis === "both")) flags |= LAYOUT_FLAG_SCROLL_H
  if (kind === "row" && props.wrap) flags |= LAYOUT_FLAG_ROW_WRAP
  const alignSelf = ALIGN_CODE[props.alignSelf as Alignment]
  if (alignSelf !== undefined) flags |= (alignSelf + 1) << LAYOUT_ALIGN_SELF_SHIFT
  const justifySelf = ALIGN_CODE[props.justifySelf as Alignment]
  if (justifySelf !== undefined) flags |= (justifySelf + 1) << LAYOUT_JUSTIFY_SELF_SHIFT
  if (props.sizing === "matchParent") flags |= 1 << LAYOUT_SIZING_SHIFT
  else if (props.sizing === "overlay") flags |= 2 << LAYOUT_SIZING_SHIFT
  if (props.layoutRole === "seam") flags |= LAYOUT_FLAG_SEAM
  if (resizes) flags |= LAYOUT_FLAG_HAS_RESIZE_FACTOR
  if (kind === "rect" && props.measureHeight !== undefined) flags |= LAYOUT_FLAG_FIXED_HEIGHT
  if (basisKind === "zero") flags |= LAYOUT_FLAG_BASIS_ZERO
  else if (basisKind === "px") flags |= LAYOUT_FLAG_HAS_BASIS
  else if (basisKind === "pct") flags |= LAYOUT_FLAG_HAS_BASIS | LAYOUT_FLAG_BASIS_PCT
  return flags >>> 0
}

const getNodeHandle = (node: HostNode, handleMap?: Map<HostNode, number>): number =>
  handleMap ? (handleMap.get(node) ?? 0) : (node.sharedHandle ?? 0)

function setNodeHandle(node: HostNode, handle: number, backend: SharedSceneBackend, handleMap?: Map<HostNode, number>): void {
  if (handleMap) handleMap.set(node, handle)
  else if (handle) bindHostShared(node, backend, handle)
  else unbindHostShared(node)
}

const topoWord = (backend: SharedSceneBackend, h: number, field: number): number =>
  backend.chunkViews(soaHandleChunk(h)).topo[soaHandleSlot(h) * SOA_TOPO_STRIDE + field]

function topoChildrenMatchHandles(parentHandle: number, childHandles: readonly number[], backend: SharedSceneBackend): boolean {
  let cur = topoWord(backend, parentHandle, TOPO_FIRST_CHILD)
  let idx = 0
  while (cur !== NULL_HANDLE && idx < childHandles.length) {
    if (cur !== childHandles[idx]) return false
    cur = topoWord(backend, cur, TOPO_NEXT_SIBLING)
    idx++
  }
  return cur === NULL_HANDLE && idx === childHandles.length
}

/** Build the effective Rust child handle sequence when `parent` owns elided Rust-only template children. */
export function effectiveChildHandles(
  parent: HostNode, jsKids: readonly HostNode[], jsHandles: readonly number[], overrideSlots?: readonly (number | HostNode)[],
): readonly number[] {
  const slots = overrideSlots ?? parent.templateElidedSlots
  if (!slots) return jsHandles
  const out: number[] = []
  let nextJsIdx = 0
  for (let i = 0; i < slots.length; i++) {
    const entry = slots[i]
    if (typeof entry === "number") {
      if (entry !== 0) out.push(entry)
    } else {
      const foundIdx = jsKids.indexOf(entry, nextJsIdx)
      if (foundIdx >= 0) {
        for (let k = nextJsIdx; k <= foundIdx; k++) if (jsHandles[k]) out.push(jsHandles[k])
        nextJsIdx = foundIdx + 1
      }
    }
  }
  for (let k = nextJsIdx; k < jsHandles.length; k++) if (jsHandles[k]) out.push(jsHandles[k])
  return out
}

function topoChildrenMatchNodes(parentHandle: number, kids: readonly HostNode[], backend: SharedSceneBackend, parentNode?: HostNode): boolean {
  if (parentNode?.templateElidedSlots) {
    const jsHandles = new Array<number>(kids.length)
    for (let i = 0; i < kids.length; i++) jsHandles[i] = kids[i].sharedHandle ?? 0
    return topoChildrenMatchHandles(parentHandle, effectiveChildHandles(parentNode, kids, jsHandles), backend)
  }
  let cur = topoWord(backend, parentHandle, TOPO_FIRST_CHILD)
  let idx = 0
  while (cur !== NULL_HANDLE && idx < kids.length) {
    if (cur !== kids[idx].sharedHandle) return false
    cur = topoWord(backend, cur, TOPO_NEXT_SIBLING)
    idx++
  }
  return cur === NULL_HANDLE && idx === kids.length
}

function clearTopoChildren(parentHandle: number, backend: SharedSceneBackend, cmd: CommandRingWriter): void {
  if (topoWord(backend, parentHandle, TOPO_FIRST_CHILD) !== NULL_HANDLE) cmd.clearChildren(parentHandle)
}

/** Single authoritative SoA child-list reconciler: rewrites via `clearChildren` + `appendChild` iff mismatched. */
export function reconcileTopoChildren(
  parentHandle: number, childHandles: readonly number[], backend: SharedSceneBackend, cmd: CommandRingWriter, dirtyMask = 0,
): boolean {
  if (topoChildrenMatchHandles(parentHandle, childHandles, backend)) return false
  clearTopoChildren(parentHandle, backend, cmd)
  for (let i = 0; i < childHandles.length; i++) cmd.appendChild(parentHandle, childHandles[i])
  if (dirtyMask) cmd.markDirty(parentHandle, dirtyMask)
  return true
}

function syncContainerChildren(
  h: number, node: HostNode, kids: readonly HostNode[], slots: readonly (number | HostNode)[] | undefined,
  isFresh: boolean, backend: SharedSceneBackend, cmd: CommandRingWriter,
  syncChild: (child: HostNode, index: number, fresh: boolean) => number,
): void {
  if (isFresh && !slots) {
    for (let i = 0; i < kids.length; i++) cmd.appendChild(h, syncChild(kids[i], i, true))
    return
  }
  const childHandles = new Array<number>(kids.length)
  for (let i = 0; i < kids.length; i++) childHandles[i] = syncChild(kids[i], i, false)
  reconcileTopoChildren(h, slots ? effectiveChildHandles(node, kids, childHandles, slots) : childHandles, backend, cmd)
}

const encodeBlockBNumber = (key: LayoutProperty, value: unknown): number =>
  value === undefined ? Number.NaN : normalizeLayoutValue(key, value as number)
const encodeBlockBGrow = (kind: HostSpec["kind"], value: unknown): number =>
  typeof value === "number" ? value : (kind === "spacer" ? 1 : 0)
const encodeBlockBShrink = (value: unknown): number => (typeof value === "number" ? value : Number.NaN)

/** Single authoritative Block B 14-scalar encoder (Invariant I-B1). */
function writeBlockBScalars(
  f: Float32Array, base: number,
  w: number, ht: number, minW: number, maxW: number, minH: number, maxH: number,
  pad: ContentPadding, gapMain: number, gapCross: number, grow: number, shrink: number, diff: boolean,
): boolean {
  const padTop = pad.top, padRight = pad.horizontal - pad.left, padBottom = pad.vertical - pad.top, padLeft = pad.left
  if (!diff) {
    f[base + HL_WIDTH] = w; f[base + HL_HEIGHT] = ht
    f[base + HL_MIN_W] = minW; f[base + HL_MAX_W] = maxW
    f[base + HL_MIN_H] = minH; f[base + HL_MAX_H] = maxH
    f[base + HL_PAD_TOP] = padTop; f[base + HL_PAD_RIGHT] = padRight
    f[base + HL_PAD_BOTTOM] = padBottom; f[base + HL_PAD_LEFT] = padLeft
    f[base + HL_GAP_MAIN] = gapMain; f[base + HL_GAP_CROSS] = gapCross
    f[base + HL_FLEX_GROW] = grow; f[base + HL_FLEX_SHRINK] = shrink
    return true
  }
  let changed = false
  if (!Object.is(f[base + HL_WIDTH], Math.fround(w))) { f[base + HL_WIDTH] = w; changed = true }
  if (!Object.is(f[base + HL_HEIGHT], Math.fround(ht))) { f[base + HL_HEIGHT] = ht; changed = true }
  if (!Object.is(f[base + HL_MIN_W], Math.fround(minW))) { f[base + HL_MIN_W] = minW; changed = true }
  if (!Object.is(f[base + HL_MAX_W], Math.fround(maxW))) { f[base + HL_MAX_W] = maxW; changed = true }
  if (!Object.is(f[base + HL_MIN_H], Math.fround(minH))) { f[base + HL_MIN_H] = minH; changed = true }
  if (!Object.is(f[base + HL_MAX_H], Math.fround(maxH))) { f[base + HL_MAX_H] = maxH; changed = true }
  if (f[base + HL_PAD_TOP] !== padTop) { f[base + HL_PAD_TOP] = padTop; changed = true }
  if (f[base + HL_PAD_RIGHT] !== padRight) { f[base + HL_PAD_RIGHT] = padRight; changed = true }
  if (f[base + HL_PAD_BOTTOM] !== padBottom) { f[base + HL_PAD_BOTTOM] = padBottom; changed = true }
  if (f[base + HL_PAD_LEFT] !== padLeft) { f[base + HL_PAD_LEFT] = padLeft; changed = true }
  if (f[base + HL_GAP_MAIN] !== gapMain) { f[base + HL_GAP_MAIN] = gapMain; changed = true }
  if (f[base + HL_GAP_CROSS] !== gapCross) { f[base + HL_GAP_CROSS] = gapCross; changed = true }
  if (f[base + HL_FLEX_GROW] !== grow) { f[base + HL_FLEX_GROW] = grow; changed = true }
  if (!Object.is(f[base + HL_FLEX_SHRINK], Math.fround(shrink))) { f[base + HL_FLEX_SHRINK] = shrink; changed = true }
  return changed
}

/** Pre-bake static template Block B `layoutF32` + `layoutFlags` once per `CompiledSubtreeTemplate`. */
export function prebakeStaticBlockB(
  spec: HostSpec, padding: ContentPadding, outF32: Float32Array, outFlags: Uint32Array, index: number,
): { readonly ok: boolean; readonly isIsland: boolean } {
  const kind = spec.kind
  const props = spec.props as Record<string, unknown>
  const rawBasis = props.basis
  const staticBasisZero = rawBasis === 0 || rawBasis === "0%"
  if (
    kind === "grid" || kind === "grid-cell" || kind === "scroll" || kind === "layout" || kind === "paragraph" ||
    props.sizing === "matchParent" || props.transition !== undefined ||
    props.measureWidth !== undefined || props.measureHeight !== undefined ||
    (rawBasis !== undefined && rawBasis !== "auto" && !staticBasisZero) ||
    (props.width !== undefined && typeof props.width !== "number") ||
    (props.height !== undefined && typeof props.height !== "number") ||
    (props.minWidth !== undefined && typeof props.minWidth !== "number") ||
    (props.maxWidth !== undefined && typeof props.maxWidth !== "number") ||
    (props.minHeight !== undefined && typeof props.minHeight !== "number") ||
    (props.maxHeight !== undefined && typeof props.maxHeight !== "number")
  ) return { ok: false, isIsland: false }
  const isIsland = kind === "text"
  const [gapMain, gapCross] = resolveNodeGaps(kind, props)
  writeBlockBScalars(
    outF32, index * SOA_LAYOUT_STRIDE,
    encodeBlockBNumber("width", props.width), encodeBlockBNumber("height", props.height),
    encodeBlockBNumber("minWidth", props.minWidth), encodeBlockBNumber("maxWidth", props.maxWidth),
    encodeBlockBNumber("minHeight", props.minHeight), encodeBlockBNumber("maxHeight", props.maxHeight),
    padding, gapMain, gapCross, encodeBlockBGrow(kind, props.grow), encodeBlockBShrink(props.shrink), false,
  )
  outFlags[index] = encodeLayoutFlagsFromProps(kind, props, isIsland, false, false, false, staticBasisZero ? "zero" : "auto")
  return { ok: true, isIsland }
}

/** Write a hot scalar layout prop directly into `node`'s live Block B `layoutF32` slot in O(1). */
export function tryDirectWriteSharedLayoutProp(
  node: HostNode, key: string, value: unknown, cutover?: SharedCutoverState,
): boolean {
  const backend = node.sharedBackend, h = node.sharedHandle
  const scope = cutover?.existingScopeFor(node.overlay)
  if (
    !cutover || !scope || scope.fullSyncNeeded || !backend || backend.disposed || !h ||
    !node.writeSharedLayoutF32 || !node.readSharedLayoutU32 ||
    cutover.handleToNode.get(h) !== node || isOpaqueIslandNode(node) || node.sizeLimits?.dynamic
  ) return false
  const flags = node.readSharedLayoutU32(HL_LAYOUT_FLAGS)
  if ((flags & LAYOUT_FLAG_ISLAND) !== 0 || isLayerMatchParentNode(node)) return false

  let changed = false
  const dimSpec = DIRECT_DIM_FIELD[key]
  if (dimSpec) {
    if (value !== undefined && typeof value !== "number") return false
    if ((key === "width" && (flags & LAYOUT_FLAG_WIDTH_PCT) !== 0) ||
        (key === "height" && (flags & LAYOUT_FLAG_HEIGHT_PCT) !== 0)) return false
    changed = node.writeSharedLayoutF32(dimSpec[1], encodeBlockBNumber(dimSpec[0], value))
  } else if (key === "padding") {
    const pad = node.padding
    changed = node.writeSharedLayoutF32(HL_PAD_TOP, pad.top)
    changed = node.writeSharedLayoutF32(HL_PAD_RIGHT, pad.horizontal - pad.left) || changed
    changed = node.writeSharedLayoutF32(HL_PAD_BOTTOM, pad.vertical - pad.top) || changed
    changed = node.writeSharedLayoutF32(HL_PAD_LEFT, pad.left) || changed
  } else if (key === "gap" || key === "columnGap" || key === "rowGap") {
    const [gapMain, gapCross] = resolveNodeGaps(node.spec.kind, node.spec.props as Record<string, unknown>)
    changed = node.writeSharedLayoutF32(HL_GAP_MAIN, gapMain)
    changed = node.writeSharedLayoutF32(HL_GAP_CROSS, gapCross) || changed
  } else if (key === "grow" || key === "shrink" || (key === "minLength" && node.spec.kind === "spacer")) {
    if (value !== undefined && typeof value !== "number") return false
    changed = key === "grow"
      ? node.writeSharedLayoutF32(HL_FLEX_GROW, encodeBlockBGrow(node.spec.kind, value))
      : key === "shrink"
        ? node.writeSharedLayoutF32(HL_FLEX_SHRINK, encodeBlockBShrink(value))
        : node.writeSharedLayoutF32(HL_GAP_MAIN, dimension(value as number | undefined))
  } else if (key === "basis") {
    if (!node.writeSharedLayoutU32 || (flags & LAYOUT_FLAG_HAS_BASIS) !== 0) return false
    if (value !== undefined && value !== "auto" && value !== 0 && value !== "0%") return false
    const nextFlags = value === 0 || value === "0%"
      ? ((flags & ~LAYOUT_BASIS_MASK) | LAYOUT_FLAG_BASIS_ZERO) >>> 0
      : (flags & ~LAYOUT_BASIS_MASK) >>> 0
    changed = node.writeSharedLayoutU32(HL_LAYOUT_FLAGS, nextFlags)
  } else if (DIRECT_FLAG_KEYS.has(key)) {
    if (!node.writeSharedLayoutU32) return false
    const basisBits = flags & LAYOUT_BASIS_MASK
    const encoded = encodeLayoutFlagsFromProps(
      node.spec.kind, node.spec.props as Record<string, unknown>, false,
      (flags & LAYOUT_FLAG_WIDTH_PCT) !== 0, (flags & LAYOUT_FLAG_HEIGHT_PCT) !== 0, Boolean(node.transition?.resizes),
    )
    changed = node.writeSharedLayoutU32(HL_LAYOUT_FLAGS, ((encoded & ~LAYOUT_BASIS_MASK) | basisBits) >>> 0)
  } else {
    return false
  }
  if (changed) cutover.cmd.markDirty(h, SOA_DIRTY_LAYOUT)
  return true
}

interface BatchAllocSink {
  pendingAllocNodes: HostNode[]
  pendingKinds: Uint8Array
  pendingOutHandles: Uint32Array
}

/** Single authoritative batch handle allocator preserving Flush-Before-Batch-Alloc (Invariant I-H1). */
function batchAllocHandles(
  root: HostNode | readonly HostNode[], backend: SharedSceneBackend, sink: BatchAllocSink,
  opts: {
    readonly handleMap?: Map<HostNode, number>
    readonly tracked?: HandleSlotMap<HostNode>
    readonly flushCmd?: CommandRingWriter
    readonly incremental?: boolean
    readonly allowIslandOnRoot?: boolean
    readonly writeLayoutChildren?: boolean
    readonly elidedSlotsMap?: Map<HostNode, readonly (number | HostNode)[]>
  } = {},
): void {
  const { handleMap, tracked, flushCmd, incremental = false, allowIslandOnRoot = true, writeLayoutChildren = false, elidedSlotsMap } = opts
  const multi = Array.isArray(root)
  const rootLive = multi || handleMap !== undefined || incremental || Boolean((root as HostNode).sharedHandle && backend.isAlive((root as HostNode).sharedHandle!))
  const pending = sink.pendingAllocNodes
  pending.length = 0
  const flushDeferredFrees = (): void => {
    if (flushCmd && flushCmd.length > 0) { backend.commitCommands(flushCmd.words, flushCmd.length); flushCmd.reset() }
  }

  const collect = (node: HostNode, isRoot: boolean): void => {
    if (handleMap) {
      if (!handleMap.get(node) && !(node.templateStage2 && elidedSlotsMap && instantiateScratchStage2Template(node.templateStage2, backend, handleMap, elidedSlotsMap) > 0)) {
        pending.push(node)
      }
    } else {
      if (!rootLive && !(node.sharedBackend === backend && node.sharedHandle && backend.isAlive(node.sharedHandle))) {
        unbindHostShared(node)
        if (node.templateStage2 || node.templateElidedSlots) clearStage2TemplateBindings(node)
      } else if (incremental && node.sharedHandle && tracked?.get(node.sharedHandle) === node) {
        return
      }
      if (!node.sharedHandle || (incremental && !backend.isAlive(node.sharedHandle))) {
        unbindHostShared(node)
        if (node.templateStage2) {
          clearStage2TemplateBindings(node)
          if (!hydrateStage2TemplateInstance(node.templateStage2, backend, flushDeferredFrees)) pending.push(node)
        } else pending.push(node)
      }
    }
    if ((allowIslandOnRoot || !isRoot) && isOpaqueIslandNode(node)) return
    const kids = layoutChildren(node)
    if (writeLayoutChildren) node.layoutChildren = kids
    for (let i = 0; i < kids.length; i++) collect(kids[i], false)
  }
  if (multi) {
    const roots = root as readonly HostNode[]
    for (let i = 0; i < roots.length; i++) collect(roots[i], true)
  } else {
    collect(root as HostNode, true)
  }

  const count = pending.length
  if (count === 0) return
  flushDeferredFrees()
  if (sink.pendingKinds.length < count) {
    let cap = sink.pendingKinds.length * 2
    while (cap < count) cap *= 2
    sink.pendingKinds = new Uint8Array(cap)
    sink.pendingOutHandles = new Uint32Array(cap)
  }
  const kinds = sink.pendingKinds, out = sink.pendingOutHandles
  for (let i = 0; i < count; i++) kinds[i] = hostKindCode(pending[i].spec.kind)
  const allocated = backend.allocNodesBatch(kinds, count, out)
  for (let i = 0; i < allocated; i++) setNodeHandle(pending[i], out[i], backend, handleMap)
  pending.length = 0
}

export function syncNodeProps(
  node: HostNode, backend: SharedSceneBackend, isIsland: boolean, cmd: CommandRingWriter,
  mode: "diff" | "invalidate" | "mount" = "diff", values?: LayoutValues, handleMap?: Map<HostNode, number>, overrideHandle?: number,
): number {
  let dirtyMask = SOA_DIRTY_LAYOUT
  let h = overrideHandle ?? getNodeHandle(node, handleMap)
  if (h === 0 || (handleMap !== undefined && !backend.isAlive(h))) {
    h = backend.allocNode(node.spec.kind)
    if (overrideHandle === undefined) setNodeHandle(node, h, backend, handleMap)
  } else if (overrideHandle === undefined) {
    const kViews = backend.chunkViews(soaHandleChunk(h))
    const topoIdx = soaHandleSlot(h) * SOA_TOPO_STRIDE + TOPO_KIND_FLAGS
    const existingFlags = kViews.topo[topoIdx]
    const existingKind = existingFlags & 0xff, nextKind = hostKindCode(node.spec.kind)
    if (existingKind !== nextKind) {
      if (isIsland && (existingKind === SOA_KIND_TEXT || existingKind === SOA_KIND_PARAGRAPH) &&
          (nextKind === SOA_KIND_TEXT || nextKind === SOA_KIND_PARAGRAPH)) {
        kViews.topo[topoIdx] = (existingFlags & ~0xff) | nextKind
        mode = "invalidate"; dirtyMask |= SOA_DIRTY_PAINT
      } else if (!isIsland) {
        cmd.freeNode(h)
        h = backend.allocNode(node.spec.kind)
        setNodeHandle(node, h, backend, handleMap)
        mode = "invalidate"
      }
    } else if (!handleMap && node.sharedBackend !== backend) bindHostShared(node, backend, h)
  }

  const views = backend.chunkViews(soaHandleChunk(h)), slot = soaHandleSlot(h)
  if (overrideHandle === undefined && !handleMap) {
    const observeBounds = (node.cap & CAP_GEOMETRY_OBS) !== 0 || node.spec.kind === "scroll" || node.owner === undefined
    const isPopOut = Boolean(node.exiting?.popLayout && node.exiting !== (node.owner?.kind === "host" ? node.owner.exiting : undefined))
    const tfIdx = slot * SOA_TOPO_STRIDE + TOPO_KIND_FLAGS, curTf = views.topo[tfIdx]
    let nextTf = (observeBounds ? (curTf | SOA_FLAG_OBSERVE_BOUNDS) : (curTf & ~SOA_FLAG_OBSERVE_BOUNDS)) >>> 0
    if (!isPopOut && (nextTf & SOA_FLAG_POP_LAYOUT) !== 0) nextTf = (nextTf & ~SOA_FLAG_POP_LAYOUT) >>> 0
    if (nextTf !== curTf) views.topo[tfIdx] = nextTf
  }

  const initializedDirty = mode === "mount" &&
    views.topo[slot * SOA_TOPO_STRIDE + TOPO_PARENT] === NULL_HANDLE &&
    (views.topo[slot * SOA_TOPO_STRIDE + TOPO_DIRTY_MASK] & SOA_DIRTY_LAYOUT) !== 0
  const base = slot * SOA_LAYOUT_STRIDE, f = views.layoutF32, u = views.layoutU32, tpl = node.templateBlockB

  if (overrideHandle === undefined && !handleMap && node.rustTemplateOwned && node.sharedBackend === backend &&
      mode === "mount" && node.cowProps && !node.transition?.resizes && tpl && tpl.isIsland === isIsland) {
    if (node.naturalHeight !== undefined) node.naturalHeight = undefined
    return h
  }
  if (tpl && tpl.isIsland === isIsland && !node.transition?.resizes) {
    const src = tpl.layoutF32, srcBase = tpl.index * SOA_LAYOUT_STRIDE
    for (let i = 0; i < 14; i++) f[base + i] = src[srcBase + i]
    u[base + HL_LAYOUT_FLAGS] = tpl.layoutFlags[tpl.index]
    if (node.naturalHeight !== undefined) node.naturalHeight = undefined
    if (!initializedDirty) cmd.markDirty(h, dirtyMask)
    return h
  }

  const props = node.spec.props as Record<string, unknown>
  const isLayerMatchParent = isLayerMatchParentNode(node)
  const wPct = isLayerMatchParent ? undefined : parsePercentDimension(props.width)
  const hPct = isLayerMatchParent ? undefined : parsePercentDimension(props.height)
  if (isLayerMatchParent && values) { values.remove(node, "width"); values.remove(node, "height") }
  const w = isLayerMatchParent ? Number.NaN : (wPct ?? resolveDimSource(node, "width", props.width as NumberSource | string | undefined, values))
  const ht = isLayerMatchParent ? Number.NaN : (hPct ?? resolveDimSource(node, "height", props.height as NumberSource | string | undefined, values))
  const minW = resolveDimSource(node, "minWidth", props.minWidth as NumberSource | undefined, values)
  const maxW = resolveDimSource(node, "maxWidth", props.maxWidth as NumberSource | undefined, values)
  const minH = resolveDimSource(node, "minHeight", props.minHeight as NumberSource | undefined, values)
  const maxH = resolveDimSource(node, "maxHeight", props.maxHeight as NumberSource | undefined, values)

  if (node.sizeLimits?.dynamic) {
    const limits = node.sizeLimits
    for (const key of sizeLimitKeys) {
      const resolved = key === "minWidth" ? minW : key === "maxWidth" ? maxW : key === "minHeight" ? minH : maxH
      limits[key] = Number.isNaN(resolved) ? undefined : resolved
    }
    reconcileLimits(limits)
  }

  const kind = node.spec.kind, [gapMain, gapCross] = resolveNodeGaps(kind, props)
  const basis = resolveFlexBasis(node, props.basis, values)
  const prevFlags = u[base + HL_LAYOUT_FLAGS]
  const flags = encodeLayoutFlagsFromProps(kind, props, isIsland, wPct !== undefined, hPct !== undefined, Boolean(node.transition?.resizes), basis.kind)
  let changed = writeBlockBScalars(
    f, base, w, ht, minW, maxW, minH, maxH, node.padding,
    gapMain, gapCross, encodeBlockBGrow(kind, props.grow), encodeBlockBShrink(props.shrink), true,
  )
  if (prevFlags !== flags) { u[base + HL_LAYOUT_FLAGS] = flags; changed = true }

  if (kind === "grid") {
    const rawCols = props.columns as readonly EncodableGridTrack[] | undefined
    cmd.setGridSpec(h, rawCols && rawCols.length > 0 ? rawCols : DEFAULT_GRID_COLUMNS, (props.rows as readonly EncodableGridTrack[] | undefined) ?? EMPTY_GRID_ROWS)
  } else if (kind === "grid-cell") {
    const colSpan = typeof props.columnSpan === "number" ? props.columnSpan : 1
    const rowSpan = typeof props.rowSpan === "number" ? props.rowSpan : 1
    if (colSpan > 1 || rowSpan > 1 || mode !== "diff") cmd.setGridCellSpan(h, colSpan, rowSpan)
  }
  if (basis.kind === "px" || basis.kind === "pct") cmd.setFlexBasis(h, basis.value, basis.kind === "pct")
  else if ((prevFlags & LAYOUT_FLAG_HAS_BASIS) !== 0) cmd.setFlexBasis(h, basis.kind === "zero" ? 0 : Number.NaN, false)
  if (node.transition?.resizes) cmd.setHeightFactor(h, node.transition.heightFactor)
  else if ((prevFlags & LAYOUT_FLAG_HAS_RESIZE_FACTOR) !== 0) cmd.setHeightFactor(h, Number.NaN)
  if (!node.transition?.resizes && node.naturalHeight !== undefined) node.naturalHeight = undefined
  if (!initializedDirty && (changed || mode !== "diff")) cmd.markDirty(h, dirtyMask)
  return h
}

function registerIslandInScope(scope: TreeSyncScope, node: HostNode, parent: HostNode | undefined, isFresh: boolean): void {
  if (!isFresh && scope.islandNodes.has(node)) return
  scope.islandNodes.add(node)
  const k = node.spec.kind
  if (k === "paragraph") { scope.paragraphCount++; scope.adjustParagraphSubtreeCount(node, parent, 1) }
  if (k !== "text") scope.containerIslandCount++
  if ((k === "layout" && node.spec.props.viewport !== undefined) || (k === "scroll" && viewportLayoutOf(node) !== undefined)) {
    scope.viewportIslands.add(node)
  }
  if (k === "layout" || (k === "scroll" && (viewportLayoutOf(node) !== undefined || node.customLayout !== undefined))) {
    scope.containerIslands.add(node)
  }
}

function syncNodeRecursive(
  node: HostNode, parent: HostNode | undefined, env: StatefulLayoutPassEnv, childIndex = 0,
  newlySynced?: HostNode[], dirtyIslandsOut?: Set<HostNode>, coldObserveNodes?: HostNode[], coldSyncSeq = 0,
): number {
  const { backend, state, scope, cmd, values } = env
  const existingH = node.sharedHandle ?? 0
  const isDuplicate = existingH !== 0 && (
    coldSyncSeq > 0
      ? state.coldSyncEpoch[existingH >>> 8] === coldSyncSeq
      : state.handleToNode.get(existingH) === node
  )
  const isFresh = !isDuplicate && newlySynced !== undefined
  const isIsland = isOpaqueIslandNode(node)
  let overrideHandle: number | undefined
  if (isDuplicate) {
    overrideHandle = backend.allocNode(node.spec.kind)
    scope.duplicateHandles.push(overrideHandle)
    scope.duplicateHandleByKey.set(`${parent?.sharedHandle ?? 0}:${childIndex}`, overrideHandle)
  }
  const h = syncNodeProps(node, backend, isIsland, cmd, isFresh ? "mount" : isDuplicate ? "invalidate" : "diff", values, undefined, overrideHandle)
  if (newlySynced && !isDuplicate) newlySynced.push(node)
  if (coldObserveNodes && !isDuplicate && !isIsland && ((node.cap & CAP_GEOMETRY_OBS) !== 0 || parent === undefined)) {
    coldObserveNodes.push(node)
  }
  if (!isDuplicate && coldSyncSeq > 0) state.coldSyncEpoch[h >>> 8] = coldSyncSeq
  state.handleToNode.set(h, node)
  state.handleToParent.set(h, parent)
  if (!isDuplicate) {
    node.layoutParent = parent
    if (node.spec.kind === "scroll") scope.scrollNodes.add(node)
    if (isIsland) { registerIslandInScope(scope, node, parent, isFresh); dirtyIslandsOut?.add(node) }
  }
  if (isIsland) {
    if (!isFresh) { state.syncedViewportHandles.delete(h); clearTopoChildren(h, backend, cmd) }
    return h
  }
  const kids = layoutChildren(node)
  node.layoutChildren = kids
  if (node.paintChildren !== undefined) scope.paintChildrenParents.add(node)
  syncContainerChildren(
    h, node, kids, overrideHandle !== undefined ? undefined : node.templateElidedSlots, isFresh, backend, cmd,
    (child, i) => syncNodeRecursive(child, node, env, i, newlySynced, dirtyIslandsOut, coldObserveNodes, coldSyncSeq),
  )
  return h
}

function mirrorSingleNode(
  node: HostNode, parent: HostNode | undefined, backend: SharedSceneBackend, dirtyPaint: Set<HostNode> | undefined,
  jsLayout?: ReturnType<typeof createLayout>, forceMirror = false, handleMap?: Map<HostNode, number>,
  overrideHandle?: number, overrideViews?: ReturnType<SharedSceneBackend["chunkViews"]>,
  fromBoundsEvent = false, forceLocalMirror = false,
): boolean {
  const h = overrideHandle ?? getNodeHandle(node, handleMap)
  if (!h) return false
  const liveBound = !forceLocalMirror && !node.directViewportOwned && node.sharedBackend === backend && node.sharedHandle === h

  if (liveBound && !fromBoundsEvent && forceMirror && (node.cap & CAP_GEOMETRY_OBS) === 0 && !isOpaqueIslandNode(node)) {
    node.layoutParent = parent
    if (jsLayout?.epoch) node.layoutValid = jsLayout.epoch
    return true
  }

  const g = (overrideViews ?? backend.chunkViews(soaHandleChunk(h))).geoF32
  const gBase = soaHandleSlot(h) * SOA_GEO_STRIDE
  const x = g[gBase + HG_BOUNDS_X], y = g[gBase + HG_BOUNDS_Y]
  const width = g[gBase + HG_BOUNDS_W], height = g[gBase + HG_BOUNDS_H], paintH = g[gBase + HG_PAINT_H]
  const spec = node.spec

  if (isOpaqueIslandNode(node) && spec.kind !== "text" && jsLayout) {
    if (liveBound && spec.kind === "paragraph") {
      const firstPlace = (node.cap & CAP_LAID_OUT) === 0 && node.mirroredWidth === undefined
      if (firstPlace || (node.mirroredWidth ?? 0) !== width || (node.mirroredPaintHeight ?? 0) !== paintH) {
        dirtyPaint?.add(node)
      }
      node.mirroredWidth = width; node.mirroredPaintHeight = paintH
      node.cap |= CAP_LAID_OUT; node.layoutParent = parent
      const pCache = node.paragraphCache, wrapped = pCache?.wrapped
      if (wrapped && pCache.fitWidth !== undefined) {
        const contentW = width - (node.paragraphInset?.left ?? 0)
        if (wrapped.width !== contentW && contentW >= pCache.fitWidth) {
          pCache.wrapped = wrapped.withWidth ? wrapped.withWidth(contentW) : { ...wrapped, width: contentW }
        }
      }
      if (jsLayout.epoch) node.layoutValid = jsLayout.epoch
      return true
    }
    if (spec.kind === "layout" || spec.kind === "scroll") node.directViewportOwned = true
    node.measuredWidth = width
    if (!liveBound || node.directViewportOwned) {
      node.measuredHeight = g[gBase + HG_MEASURED_H]
      node.naturalHeight = node.transition?.resizes ? g[gBase + HG_NATURAL_H] : undefined
    }
    jsLayout.placeNode(node, x, y, height, parent)
    if (spec.kind === "scroll") { g[gBase + HG_CONTENT_W] = node.contentWidth; g[gBase + HG_CONTENT_H] = node.contentHeight }
    else if (spec.kind === "paragraph") {
      const pCache = node.paragraphCache, wrapped = pCache?.wrapped
      if (wrapped && pCache.fitWidth !== undefined) {
        const contentW = width - (node.paragraphInset?.left ?? 0)
        if (wrapped.width !== contentW && contentW >= pCache.fitWidth) {
          pCache.wrapped = wrapped.withWidth ? wrapped.withWidth(contentW) : { ...wrapped, width: contentW }
        }
      }
      if (jsLayout.epoch) node.layoutValid = jsLayout.epoch
    }
    return true
  }

  if (!liveBound) {
    node.measuredWidth = g[gBase + HG_MEASURED_W]; node.measuredHeight = g[gBase + HG_MEASURED_H]
    node.naturalHeight = node.transition?.resizes ? g[gBase + HG_NATURAL_H] : undefined
    if (spec.kind === "scroll") { node.contentWidth = g[gBase + HG_CONTENT_W]; node.contentHeight = g[gBase + HG_CONTENT_H] }
  }

  const firstPlace = (node.cap & CAP_LAID_OUT) === 0 && node.mirroredWidth === undefined
  const prevW = liveBound ? (node.mirroredWidth ?? 0) : node.bounds.width
  const prevPaintH = liveBound ? (node.mirroredPaintHeight ?? 0) : (node.paintHeight ?? 0)
  const changed = firstPlace || node.layoutParent !== parent || prevW !== width || prevPaintH !== paintH ||
    (liveBound ? fromBoundsEvent : (node.bounds.x !== x || node.bounds.y !== y || node.bounds.height !== height))
  if (changed) {
    const paints = spec.kind === "rect" || spec.kind === "text" || spec.kind === "paragraph" || (isContainer(spec) && containerPaints(spec))
    if (paints && (spec.kind === "text" ? (prevPaintH !== paintH || (prevW > 0) !== (width > 0)) : (prevW !== width || prevPaintH !== paintH))) {
      dirtyPaint?.add(node)
    }
    if (liveBound) { node.mirroredWidth = width; node.mirroredPaintHeight = paintH }
    else { node.paintHeight = paintH; node.bounds = { x, y, width, height } }
  }
  if (changed || forceMirror) { node.cap |= CAP_LAID_OUT; node.layoutParent = parent }
  if (jsLayout?.epoch) node.layoutValid = jsLayout.epoch
  return changed || forceMirror
}

function mirrorGeometryRecursive(
  node: HostNode, parent: HostNode | undefined, backend: SharedSceneBackend, dirtyPaint: Set<HostNode> | undefined,
  jsLayout?: ReturnType<typeof createLayout>, forceMirror = false, handleMap?: Map<HostNode, number>,
  scope?: TreeSyncScope, childIndex = 0, forceLocalMirror = false,
): boolean {
  const dupHandle = scope && scope.duplicateHandleByKey.size > 0
    ? scope.duplicateHandleByKey.get(`${parent?.sharedHandle ?? 0}:${childIndex}`) : undefined
  let anyChanged = mirrorSingleNode(node, parent, backend, dirtyPaint, jsLayout, forceMirror, handleMap, dupHandle, undefined, false, forceLocalMirror)
  if (isOpaqueIslandNode(node)) return anyChanged
  const kids = node.layoutChildren
  for (let i = 0; i < kids.length; i++) {
    if (mirrorGeometryRecursive(kids[i], node, backend, dirtyPaint, jsLayout, forceMirror, handleMap, scope, i, forceLocalMirror)) anyChanged = true
  }
  return anyChanged
}

function hasHardBreakChar(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    if (c === 10 || c === 13 || c === 12) return true
  }
  return false
}

const scratchFitProof: [number, number] = [Number.NaN, Number.NaN]

function writeNodeFitProof(node: HostNode, out: [number, number]): void {
  if (node.spec.kind === "text") {
    const cache = node.textCache, fitW = cache?.fitWidth, wrapped = cache?.wrapped, p = node.spec.props
    if (fitW === undefined || !wrapped || cache.lineHeight !== dimension(p.lineHeight ?? 20) ||
        cache.maxLines !== p.maxLines || !Number.isFinite(fitW) || fitW < 0 || !Number.isFinite(wrapped.height) || wrapped.height < 0) {
      out[0] = Number.NaN; out[1] = Number.NaN; return
    }
    const minW = f32Ceil(fitW)
    if (Number.isFinite(minW)) { out[0] = minW; out[1] = wrapped.height } else { out[0] = Number.NaN; out[1] = Number.NaN }
    return
  }
  if (node.spec.kind === "paragraph") {
    const cache = node.paragraphCache, fitW = cache?.fitWidth, wrapped = cache?.wrapped, p = node.spec.props
    if (fitW === undefined || !wrapped || wrapped.lineHeight !== dimension(p.lineHeight ?? 20) ||
        wrapped.maxLines !== (p.maxLines ?? Infinity) || wrapped.overflow !== (p.overflow ?? "clip") ||
        !Number.isFinite(fitW) || fitW < 0 || !Number.isFinite(wrapped.height) || wrapped.height < 0) {
      out[0] = Number.NaN; out[1] = Number.NaN; return
    }
    let exactMinW = fitW
    const inset = node.paragraphInset
    if (inset) {
      if (inset.left !== inset.preferred) { out[0] = Number.NaN; out[1] = Number.NaN; return }
      if (inset.preferred > 0) exactMinW = Math.max(inset.preferred + 1, fitW + inset.preferred)
    }
    const minW = f32Ceil(exactMinW)
    if (Number.isFinite(minW)) { out[0] = minW; out[1] = wrapped.height } else { out[0] = Number.NaN; out[1] = Number.NaN }
    return
  }
  out[0] = Number.NaN; out[1] = Number.NaN
}

/** Extract the exact width-invariance proof `(fitMinWidth, fitHeight)` for `<Text>` or `<Paragraph>`. */
export function resolveNodeFitProof(node: HostNode): readonly [number, number] {
  writeNodeFitProof(node, scratchFitProof)
  return Number.isNaN(scratchFitProof[0]) ? NO_FIT_PROOF : [scratchFitProof[0], scratchFitProof[1]]
}

function resolveContainerOwnWidth(node: HostNode, incoming: ConstraintState, values?: LayoutValues): ConstraintState {
  const props = node.spec.props as Record<string, unknown>, pctW = parsePercentDimension(props.width)
  let explicitW: number | undefined
  if (pctW !== undefined) {
    if (incoming.definiteW !== undefined) explicitW = incoming.definiteW * (pctW / 100)
  } else if (props.width !== undefined) {
    const resolved = resolveDimSource(node, "width", props.width as NumberSource, values)
    if (!Number.isNaN(resolved)) explicitW = resolved
  }
  const limits = node.sizeLimits, baseDefinite = explicitW ?? incoming.definiteW
  if (baseDefinite !== undefined) return definiteC(limits ? constrainSize(baseDefinite, limits.minWidth, limits.maxWidth) : baseDefinite)
  const lim = limits?.maxWidth !== undefined
    ? (incoming.limitW !== undefined ? Math.min(incoming.limitW, limits.maxWidth) : limits.maxWidth) : incoming.limitW
  const maxAvailW = incoming.maxAvailW !== undefined && lim !== undefined ? Math.min(incoming.maxAvailW, lim) : (lim ?? incoming.maxAvailW)
  return openC(lim, maxAvailW)
}

function fixedGridColumns(props: Record<string, unknown>): readonly number[] | undefined {
  const rawCols = props.columns as readonly unknown[] | undefined
  return rawCols && rawCols.length > 0 && rawCols.every(c => typeof c === "number") ? (rawCols as readonly number[]) : undefined
}

function stepGridColumnSpan(child: HostNode, fixedCols: readonly number[], colGap: number, colIdx: number): readonly [number, number] {
  const span = child.spec.kind === "grid-cell" && typeof child.spec.props.columnSpan === "number"
    ? Math.max(1, Math.min(fixedCols.length, Math.floor(child.spec.props.columnSpan))) : 1
  const start = colIdx % fixedCols.length
  let spanW = 0
  for (let c = 0; c < span && start + c < fixedCols.length; c++) spanW += dimension(fixedCols[start + c])
  if (span > 1) spanW += colGap * (span - 1)
  return [spanW, start + span]
}

function gridChildSpanWidth(grid: HostNode, targetChild: HostNode, fixedCols: readonly number[], colGap: number): number {
  const kids = grid.layoutChildren
  let colIdx = 0
  for (let i = 0; i < kids.length; i++) {
    const [spanW, nextCol] = stepGridColumnSpan(kids[i], fixedCols, colGap, colIdx)
    if (kids[i] === targetChild) return spanW
    colIdx = nextCol
  }
  return dimension(fixedCols[0])
}

function stepChildConstraint(parent: HostNode, child: HostNode, parentSelf: ConstraintState, precomputedGridSpanW?: number): ConstraintState {
  const kind = parent.spec.kind, props = parent.spec.props as Record<string, unknown>, padH = parent.padding.horizontal
  const innerDefiniteW = parentSelf.definiteW !== undefined ? Math.max(0, parentSelf.definiteW - padH) : undefined
  const innerLimitW = parentSelf.limitW !== undefined ? Math.max(0, parentSelf.limitW - padH) : undefined
  const innerMaxW = parentSelf.maxAvailW !== undefined
    ? (parentSelf.maxAvailW === Infinity ? Infinity : Math.max(0, parentSelf.maxAvailW - padH)) : undefined
  const childProps = child.spec.props as Record<string, unknown>, childPct = parsePercentDimension(childProps.width)

  if (kind === "scroll" && (props.axis === "horizontal" || props.axis === "both")) return openC(undefined, Infinity)
  if (kind === "layers" && childProps.sizing === "matchParent") {
    return { definiteW: innerDefiniteW, limitW: undefined, maxAvailW: innerDefiniteW ?? innerMaxW }
  }
  if (childPct !== undefined && innerDefiniteW !== undefined &&
      (kind === "col" || kind === "grid-cell" || kind === "scroll" || kind === "layers" ||
        (kind === "row" && (childProps.basis === undefined || childProps.basis === "auto")))) {
    return definiteC(innerDefiniteW * (childPct / 100))
  }
  if (kind === "col" || kind === "grid-cell" || kind === "scroll") {
    const childAlign = (childProps.alignSelf as Alignment | undefined) ?? (props.align as Alignment | undefined) ?? "stretch"
    return innerDefiniteW !== undefined && childAlign === "stretch" && childProps.width === undefined
      ? definiteC(innerDefiniteW) : openC(innerDefiniteW ?? innerLimitW, innerMaxW)
  }
  if (kind === "grid") {
    const fixedCols = precomputedGridSpanW !== undefined ? undefined : fixedGridColumns(props)
    if (precomputedGridSpanW !== undefined || fixedCols) {
      const spanW = precomputedGridSpanW ?? gridChildSpanWidth(parent, child, fixedCols!, dimension((props.columnGap ?? props.gap) as number | undefined))
      return childProps.width === undefined ? definiteC(spanW) : openC(spanW, spanW)
    }
    return openC(undefined, innerMaxW)
  }
  if (kind === "rect") {
    return innerDefiniteW !== undefined && childProps.width === undefined ? definiteC(innerDefiniteW) : openC(innerDefiniteW ?? innerLimitW, innerMaxW)
  }
  return openC(kind === "layers" ? (innerDefiniteW ?? innerLimitW) : undefined, innerMaxW)
}

function hintFromConstraint(island: HostNode, incoming: ConstraintState): IslandPrepHint {
  const skipParagraphIdeal = (incoming.definiteW !== undefined || isLayerMatchParentNode(island)) && island.spec.props.width === undefined
  return {
    skipParagraphIdeal,
    paragraphLimit: !skipParagraphIdeal && island.spec.props.width === undefined ? incoming.limitW : undefined,
    maxAvailableWidth: incoming.definiteW ?? incoming.maxAvailW,
  }
}

function resolveNodeIncomingConstraint(node: HostNode, rootIn: ConstraintState, values?: LayoutValues): ConstraintState {
  if (!node.layoutParent) return rootIn
  const chain: HostNode[] = []
  for (let cur: HostNode | undefined = node; cur; cur = cur.layoutParent) chain.push(cur)
  let incoming = rootIn
  for (let i = chain.length - 1; i > 0; i--) {
    incoming = stepChildConstraint(chain[i], chain[i - 1], resolveContainerOwnWidth(chain[i], incoming, values))
  }
  return incoming
}

function collectSubtreeHints(
  node: HostNode, incoming: ConstraintState, out: Map<HostNode, IslandPrepHint>, values: LayoutValues | undefined,
  scope?: TreeSyncScope, onlyParagraphSubtrees = false, dirtySet?: ReadonlySet<HostNode>,
  visited?: Set<HostNode>, markChangedParagraphs?: Set<HostNode>,
): void {
  if (onlyParagraphSubtrees && scope && (scope.paragraphSubtreeCount.get(node) ?? 0) === 0) return
  if (visited) { if (visited.has(node)) return; visited.add(node) }
  if (scope) scope.lastHintWalkNodes++
  if (isOpaqueIslandNode(node)) {
    const nextHint = hintFromConstraint(node, incoming)
    const prevHint = markChangedParagraphs ? out.get(node) : undefined
    out.set(node, nextHint)
    if (markChangedParagraphs && node.spec.kind === "paragraph" &&
        (!prevHint || prevHint.skipParagraphIdeal !== nextHint.skipParagraphIdeal || prevHint.paragraphLimit !== nextHint.paragraphLimit)) {
      markChangedParagraphs.add(node)
    }
    return
  }
  const self = resolveContainerOwnWidth(node, incoming, values), kids = node.layoutChildren
  const props = node.spec.props as Record<string, unknown>
  const fixedCols = node.spec.kind === "grid" ? fixedGridColumns(props) : undefined
  const colGap = fixedCols ? dimension((props.columnGap ?? props.gap) as number | undefined) : 0
  let colIdx = 0
  for (let i = 0; i < kids.length; i++) {
    const child = kids[i]
    let spanW: number | undefined
    if (fixedCols) { [spanW, colIdx] = stepGridColumnSpan(child, fixedCols, colGap, colIdx) }
    if (onlyParagraphSubtrees && scope && (scope.paragraphSubtreeCount.get(child) ?? 0) === 0) continue
    if (markChangedParagraphs && !isOpaqueIslandNode(child) && !dirtySet?.has(child) && typeof child.spec.props.width === "number") continue
    collectSubtreeHints(child, stepChildConstraint(node, child, self, spanW), out, values, scope, onlyParagraphSubtrees, dirtySet, visited, markChangedParagraphs)
  }
}

function updateAffectedParagraphHints(
  root: HostNode, rootIn: ConstraintState, scope: TreeSyncScope, syncedDirty: readonly HostNode[],
  dirtyParents: readonly HostNode[], values: LayoutValues | undefined, viewportWidthChanged: boolean,
): void {
  scope.lastHintWalkNodes = 0
  if (scope.paragraphCount === 0 || (!viewportWidthChanged && syncedDirty.length === 0 && dirtyParents.length === 0)) return
  let dirtySet: Set<HostNode> | undefined
  for (let i = 0; i < syncedDirty.length; i++) {
    if (viewportWidthChanged || (scope.paragraphSubtreeCount.get(syncedDirty[i]) ?? 0) > 0) (dirtySet ??= new Set()).add(syncedDirty[i])
  }
  for (let i = 0; i < dirtyParents.length; i++) {
    if (viewportWidthChanged || (scope.paragraphSubtreeCount.get(dirtyParents[i]) ?? 0) > 0) (dirtySet ??= new Set()).add(dirtyParents[i])
  }
  if (viewportWidthChanged) {
    collectSubtreeHints(root, rootIn, scope.lastIslandHints, values, scope, true, dirtySet, undefined, scope.dirtyIslands)
    return
  }
  if (!dirtySet) return
  const visited = new Set<HostNode>()
  for (const target of dirtySet) {
    if (!visited.has(target)) {
      collectSubtreeHints(target, resolveNodeIncomingConstraint(target, rootIn, values), scope.lastIslandHints, values, scope, true, dirtySet, visited, scope.dirtyIslands)
    }
  }
}

function propagateInvalidDescendant(node: HostNode, epoch: number): boolean {
  const kids = node.layoutChildren
  let anyInvalid = false
  for (let i = 0; i < kids.length; i++) if (propagateInvalidDescendant(kids[i], epoch)) anyInvalid = true
  if (anyInvalid || node.layoutValid !== epoch) { node.layoutValid = undefined; return true }
  return false
}

/**
 * The width a text asks for, on a grid of 1/64 px. Its parents add their padding and take it off again in f32. That is exact
 * on the grid, while the nearest f32 to the width itself can come back smaller, and then the text does not fit any more.
 * Past 131072 px f32 is coarser than the grid, and only never rounds down.
 */
const textDemand = (width: number): number => f32Ceil(Math.ceil(width * 64) / 64)

export function publishIslandMetrics(
  target: CommandRingWriter | SharedSceneBackend, node: HostNode, handle: number,
  ideal: number, width: number, height: number, fitMinWidth = Number.NaN, fitHeight = Number.NaN,
): void {
  if (ideal > 0 && (node.spec.kind === "text" || node.spec.kind === "paragraph") && node.spec.props.width === undefined) {
    ideal = textDemand(ideal)
  }
  target.setIslandMetrics(handle, ideal, width, height, fitMinWidth, fitHeight)
}

function syncTextIsland(node: HostNode, h: number, env: LayoutPassEnv, assignedW: number, speculativeUpperW?: number): number {
  const spec = node.spec as Extract<HostSpec, { kind: "text" }>
  node.textCache = env.text!.prepareText(node.textCache, spec.props, env.textRevision)
  const idealW = node.textCache.idealWidth
  let preferred = typeof spec.props.width === "number" ? dimension(spec.props.width) : idealW
  if (node.sizeLimits) preferred = constrainSize(preferred, node.sizeLimits.minWidth, node.sizeLimits.maxWidth)
  node.idealWidth = preferred

  let wrapW: number | undefined, publishMeasured = false
  if (Number.isFinite(assignedW)) { wrapW = assignedW; publishMeasured = true }
  else if (typeof spec.props.width === "number") { wrapW = preferred; publishMeasured = true }
  else if (speculativeUpperW !== undefined) {
    const upperW = node.sizeLimits?.maxWidth !== undefined ? Math.min(speculativeUpperW, node.sizeLimits.maxWidth) : speculativeUpperW
    if (idealW <= upperW && (idealW > 0 || spec.props.text.length === 0) &&
        (spec.props.maxLines === undefined || spec.props.maxLines >= 1) && !hasHardBreakChar(spec.props.text)) {
      wrapW = idealW
    }
  }
  let textLayoutsDelta = 0
  if (wrapW !== undefined) {
    if (node.textCache.wrap(wrapW, dimension(spec.props.lineHeight ?? 20), spec.props.maxLines)) {
      textLayoutsDelta = 1; env.dirtyPaint?.add(node)
    }
    node.textCache.maxLines = spec.props.maxLines
  }
  writeNodeFitProof(node, scratchFitProof)
  publishIslandMetrics(env.cmd, node, h, idealW, publishMeasured ? wrapW! : assignedW, publishMeasured ? (node.textCache.wrapped?.height ?? 0) : Number.NaN, scratchFitProof[0], scratchFitProof[1])
  return textLayoutsDelta
}

function prepareIsland(node: HostNode, env: LayoutPassEnv, hint?: IslandPrepHint, fallbackAvailableW = 1024): number {
  const h = getNodeHandle(node, env.handleMap)
  if (!h) return 0
  if (node.spec.kind === "text" && env.text) return syncTextIsland(node, h, env, Number.NaN, hint?.maxAvailableWidth ?? fallbackAvailableW)

  let idealW = 0, measuredW = Number.NaN, measuredH = Number.NaN, fitMinW = Number.NaN, fitH = Number.NaN, textLayoutsDelta = 0
  const isLayerMatchParent = isLayerMatchParentNode(node), { text, textRevision, jsLayout } = env
  if (node.spec.kind === "paragraph" && text) {
    const fixedNumW = typeof node.spec.props.width === "number" && !isLayerMatchParent ? dimension(node.spec.props.width) : undefined
    if (hint?.skipParagraphIdeal || isLayerMatchParent || fixedNumW !== undefined) {
      const reuseValid = Boolean(jsLayout?.epoch && node.layoutValid === jsLayout.epoch && node.paragraphCache?.revision === textRevision && node.paragraphCache.wrapped)
      if (!reuseValid) {
        node.paragraphCache = prepareParagraph(text, node.paragraphCache, node.spec.props, textRevision)
        const measureInset = node.spec.props.measureInsetLeft
        if (measureInset) {
          (node.paragraphInset ??= { preferred: 0, left: 0 }).preferred = dimension(node.measureWidthObservation!.run(() => measureInset({ text, textRevision })))
        } else if (node.paragraphInset) node.paragraphInset = undefined
      }
      if (fixedNumW !== undefined) {
        idealW = fixedNumW
        const preferred = node.sizeLimits ? constrainSize(fixedNumW, node.sizeLimits.minWidth, node.sizeLimits.maxWidth) : fixedNumW
        node.idealWidth = preferred
        if (!node.paragraphInset) {
          if ((!reuseValid || node.paragraphCache!.wrapped?.width !== preferred) && node.paragraphCache!.wrap(preferred, node.spec.props)) {
            textLayoutsDelta = 1; env.dirtyPaint?.add(node)
          }
          measuredW = preferred; measuredH = node.paragraphCache!.wrapped?.height ?? 0
        }
      }
    } else if (jsLayout) {
      idealW = jsLayout.idealWidth(node, undefined, undefined, hint?.paragraphLimit)
      if (hint?.paragraphLimit !== undefined && Number.isFinite(hint.paragraphLimit) && hint.paragraphLimit > 0 &&
          !node.paragraphInset && !node.sizeLimits && node.paragraphCache) {
        const parentKind = node.layoutParent?.spec.kind
        if (parentKind === "grid-cell" || parentKind === "col" || parentKind === "scroll" || parentKind === "rect") {
          const proposed = Math.min(idealW > 0 ? textDemand(idealW) : 0, hint.paragraphLimit)
          if (proposed > 0) {
            if (node.paragraphCache.wrap(proposed, node.spec.props)) {
              textLayoutsDelta = 1; env.dirtyPaint?.add(node)
            }
            measuredW = proposed; measuredH = node.paragraphCache.wrapped?.height ?? 0
          }
        }
      }
    }
    writeNodeFitProof(node, scratchFitProof)
    fitMinW = scratchFitProof[0]; fitH = scratchFitProof[1]
  } else if (jsLayout) {
    if (jsLayout.epoch) propagateInvalidDescendant(node, jsLayout.epoch)
    if (!isLayerMatchParent) idealW = jsLayout.idealWidth(node)
  }
  publishIslandMetrics(env.cmd, node, h, idealW, measuredW, measuredH, fitMinW, fitH)
  return textLayoutsDelta
}

function measureIslandFromEvent(node: HostNode, assignedW: number, env: LayoutPassEnv): number {
  const h = getNodeHandle(node, env.handleMap)
  if (!h) return 0
  if (node.spec.kind === "text" && env.text) return syncTextIsland(node, h, env, assignedW)
  if (!env.jsLayout) return 0
  const outH = env.jsLayout.remeasure(node, assignedW)
  writeNodeFitProof(node, scratchFitProof)
  publishIslandMetrics(env.cmd, node, h, node.idealWidth ?? 0, assignedW, node.naturalHeight ?? outH, scratchFitProof[0], scratchFitProof[1])
  return 0
}

/** Synchronize only containers in `scope.dirtyTopologyParents` in O(dirty_parents + new_nodes). */
function syncDirtyTopologyParents(env: StatefulLayoutPassEnv, newlySynced: HostNode[], syncedParents: HostNode[]): boolean {
  const { state, scope } = env
  if (scope.dirtyTopologyParents.size === 0) return true
  if (scope.duplicateHandles.length > 0) return false

  const unallocatedRoots: HostNode[] = []
  for (const parent of scope.dirtyTopologyParents) {
    const ph = parent.sharedHandle
    if (!ph || state.handleToNode.get(ph) !== parent || scope.islandNodes.has(parent)) continue
    const kids = layoutChildren(parent)
    for (let i = 0; i < kids.length; i++) {
      const c = kids[i]
      if (!c.sharedHandle || state.handleToNode.get(c.sharedHandle) !== c) {
        unallocatedRoots.push(c)
      }
    }
  }
  if (unallocatedRoots.length > 0) {
    batchAllocHandles(unallocatedRoots, env.backend, state, { tracked: state.handleToNode, flushCmd: state.cmd, incremental: true, writeLayoutChildren: true })
  }
  const seenEpoch = state.childSeenEpoch
  for (const parent of scope.dirtyTopologyParents) {
    const ph = parent.sharedHandle
    if (!ph || state.handleToNode.get(ph) !== parent) continue
    if (scope.islandNodes.has(parent)) { scope.dirtyIslands.add(parent); continue }
    const kids = layoutChildren(parent)
    parent.layoutChildren = kids
    if (parent.paintChildren !== undefined) scope.paintChildrenParents.add(parent)
    const childHandles = new Array<number>(kids.length)
    const epoch = ++state.childSeenSeq
    for (let i = 0; i < kids.length; i++) {
      const child = kids[i], ch = child.sharedHandle
      if (ch && state.handleToNode.get(ch) === child) {
        const idx = ch & 0xffffff
        if (seenEpoch[idx] === epoch) return false
        seenEpoch[idx] = epoch
        const prevParent = state.handleToParent.get(ch)
        if (prevParent !== parent) {
          const subCount = scope.paragraphSubtreeCount.get(child) ?? 0
          if (subCount > 0) {
            scope.adjustAncestorsParagraphCount(prevParent, -subCount)
            scope.adjustAncestorsParagraphCount(parent, subCount)
          }
        }
        state.handleToParent.set(ch, parent)
        child.layoutParent = parent
        childHandles[i] = ch
      } else {
        const nextH = syncNodeRecursive(child, parent, env, i, newlySynced, scope.dirtyIslands)
        if (scope.duplicateHandles.length > 0) return false
        const idx = nextH & 0xffffff
        if (seenEpoch[idx] === epoch) return false
        seenEpoch[idx] = epoch
        childHandles[i] = nextH
      }
    }
    reconcileTopoChildren(ph, effectiveChildHandles(parent, kids, childHandles), env.backend, env.cmd, SOA_DIRTY_LAYOUT)
    syncedParents.push(parent)
  }
  scope.dirtyTopologyParents.clear()
  return true
}

// ─────────────────────────────────────────────────────────────────────────────
// Unified 4-Phase Layout Sync State Machine (`PlanSync` → `SyncGraph` → `Tick` → `Mirror`)
// Shared by `runSharedBackendLayout` (main tree) and `runSharedOverlayLayout` (overlays).
// ─────────────────────────────────────────────────────────────────────────────

interface PlannedLayoutSync {
  readonly rootHandle: number
  readonly coldSync: boolean
  readonly textLayouts: number
  readonly widthChanged: boolean
  readonly hadDirtyTopo: boolean
  readonly hadDirtyNodes: boolean
  readonly hadDirtyIslands: boolean
  readonly rebuiltIslands: Set<HostNode>
  readonly newlySynced: HostNode[]
  readonly dirtyParents: HostNode[]
  readonly syncedDirty: HostNode[]
}

function planAndSyncLayoutGraph(
  root: HostNode, env: StatefulLayoutPassEnv, rootConstraint: ConstraintState,
  maxSingleLineW: number, widthKey: number, includeViewportIslands: boolean,
): PlannedLayoutSync {
  const { backend, state, scope, cmd, text, textRevision, values } = env
  let coldSync = scope.fullSyncNeeded || !root.sharedHandle
  const hadDirtyTopo = scope.dirtyTopologyParents.size > 0
  const hadDirtyNodes = scope.dirtyNodes.size > 0 || scope.directDirtyNodes.size > 0
  const hadDirtyIslands = scope.dirtyIslands.size > 0 || scope.lastTextRevision !== textRevision

  const { scratchNewlySynced: newlySynced, scratchDirtyParents: dirtyParents, scratchSyncedDirty: syncedDirty, scratchRebuiltIslands: rebuiltIslands } = state
  newlySynced.length = 0; dirtyParents.length = 0; syncedDirty.length = 0

  const flushDirtyTopo = (): void => {
    if (syncDirtyTopologyParents(env, newlySynced, dirtyParents)) return
    coldSync = true; newlySynced.length = 0; dirtyParents.length = 0
  }
  if (!coldSync && hadDirtyTopo) flushDirtyTopo()
  if (!coldSync && scope.dirtyNodes.size > 0) {
    let drifted = false
    for (const dirty of scope.dirtyNodes) {
      if (isOpaqueIslandNode(dirty) || !isContainer(dirty.spec)) continue
      const dh = dirty.sharedHandle
      if (!dh) { coldSync = true; break }
      if (dirtyParents.length > 0 && dirtyParents.includes(dirty)) continue
      if (!topoChildrenMatchNodes(dh, layoutChildren(dirty), backend, dirty)) { scope.dirtyTopologyParents.add(dirty); drifted = true }
    }
    if (!coldSync && drifted) flushDirtyTopo()
  }

  rebuiltIslands.clear()
  let rootHandle: number, textLayouts = 0, widthChanged = false
  const prepareOne = (island: HostNode, hint: IslandPrepHint | undefined): void => {
    textLayouts += prepareIsland(island, env, hint, maxSingleLineW)
    rebuiltIslands.add(island)
  }

  if (coldSync) {
    state.resetScopeLayoutGraph(scope, backend, cmd)
    batchAllocHandles(root, backend, state, { flushCmd: state.cmd, writeLayoutChildren: true })
    newlySynced.length = 0
    rootHandle = syncNodeRecursive(root, undefined, env, 0, undefined, undefined, newlySynced, ++state.coldSyncSeq)
    if (scope.paragraphCount > 0) collectSubtreeHints(root, rootConstraint, scope.lastIslandHints, values, scope, true)
    for (const island of scope.islandNodes) {
      prepareOne(island, scope.lastIslandHints.get(island) ??
        (island.spec.kind === "text" ? hintFromConstraint(island, resolveNodeIncomingConstraint(island, rootConstraint, values)) : undefined))
    }
    scope.lastTextRevision = textRevision
  } else {
    rootHandle = root.sharedHandle!
    widthChanged = widthKey !== scope.lastViewportWidth
    if (scope.lastTextRevision !== textRevision) {
      scope.lastTextRevision = textRevision
      for (const island of scope.islandNodes) scope.dirtyIslands.add(island)
    }
    if (includeViewportIslands && scope.viewportIslands.size > 0) {
      for (const island of scope.viewportIslands) scope.dirtyIslands.add(island)
    }
    if (scope.dirtyNodes.size > 0) {
      for (const dirty of scope.dirtyNodes) {
        syncedDirty.push(dirty)
        if (scope.directDirtyNodes.size > 0) scope.directDirtyNodes.delete(dirty)
        if (dirty.sharedHandle) syncNodeProps(dirty, backend, scope.islandNodes.has(dirty), cmd, "invalidate", values)
      }
      scope.dirtyNodes.clear()
    }
    if (scope.directDirtyNodes.size > 0) {
      for (const dirty of scope.directDirtyNodes) {
        syncedDirty.push(dirty)
        if (dirty.sharedHandle) cmd.markDirty(dirty.sharedHandle, SOA_DIRTY_LAYOUT)
      }
      scope.directDirtyNodes.clear()
    }
    updateAffectedParagraphHints(root, rootConstraint, scope, syncedDirty, dirtyParents, values, widthChanged)
    if (scope.dirtyIslands.size > 0) {
      let prefetchBatch: Array<readonly [NonNullable<HostNode["paragraphCache"]>, Extract<HostSpec, { kind: "paragraph" }>["props"]]> | undefined
      if (text?.prefetchParagraphs && scope.dirtyIslands.size > 1) {
        for (const island of scope.dirtyIslands) {
          if (island.spec.kind === "paragraph" && island.paragraphCache?.revision === textRevision && !hasInlineBox(island.spec.props.runs)) {
            (prefetchBatch ??= []).push([island.paragraphCache, island.spec.props])
          }
        }
      }
      const endPrefetch = prefetchBatch && prefetchBatch.length > 1 ? text!.prefetchParagraphs!(prefetchBatch) : undefined
      try {
        let lastTextParent: HostNode | undefined
        let lastTextParentSelf: ConstraintState | undefined
        let lastTextRowInnerMaxW: number | undefined
        for (const island of scope.dirtyIslands) {
          if (!scope.islandNodes.has(island) || !island.sharedHandle) continue
          if (island.spec.kind === "text" && text) {
            let upperW: number | undefined
            if (typeof island.spec.props.width !== "number") {
              const parent = island.layoutParent
              if (parent && parent.spec.kind !== "grid") {
                if (parent !== lastTextParent) {
                  lastTextParent = parent
                  const self = resolveContainerOwnWidth(parent, resolveNodeIncomingConstraint(parent, rootConstraint, values), values)
                  lastTextParentSelf = self
                  if (parent.spec.kind === "row") {
                    const padH = parent.padding.horizontal
                    lastTextRowInnerMaxW = self.maxAvailW !== undefined
                      ? (self.maxAvailW === Infinity ? Infinity : Math.max(0, self.maxAvailW - padH)) : undefined
                  } else {
                    lastTextRowInnerMaxW = undefined
                  }
                }
                if (parent.spec.kind === "row" && island.spec.props.width === undefined) {
                  upperW = lastTextRowInnerMaxW
                } else {
                  const inc = stepChildConstraint(parent, island, lastTextParentSelf!)
                  upperW = inc.definiteW ?? inc.maxAvailW
                }
              } else {
                const inc = resolveNodeIncomingConstraint(island, rootConstraint, values)
                upperW = inc.definiteW ?? inc.maxAvailW
              }
            }
            textLayouts += syncTextIsland(island, island.sharedHandle, env, Number.NaN, upperW ?? maxSingleLineW)
            rebuiltIslands.add(island)
            continue
          }
          let hint = scope.lastIslandHints.get(island)
          if (!hint) {
            hint = hintFromConstraint(island, resolveNodeIncomingConstraint(island, rootConstraint, values))
            if (island.spec.kind === "paragraph") scope.lastIslandHints.set(island, hint)
          }
          prepareOne(island, hint)
        }
      } finally {
        endPrefetch?.()
      }
      scope.dirtyIslands.clear()
    }
  }

  return {
    rootHandle, coldSync, textLayouts, widthChanged, hadDirtyTopo, hadDirtyNodes, hadDirtyIslands,
    rebuiltIslands, newlySynced, dirtyParents, syncedDirty,
  }
}

interface StatefulLayoutPassEnv extends LayoutPassEnv {
  readonly state: SharedCutoverState
  readonly scope: TreeSyncScope
}

function driveBoundedIslandTicks(
  env: LayoutPassEnv, executeTick: (attempt: number) => SceneTickResult, lookupNode: (handle: number) => HostNode | undefined,
  mayReenter: boolean, collectBoundsChanges: boolean, allowDirectOnePass: boolean,
  changedHandlesOut: Set<number> | undefined, rebuiltIslands?: Set<HostNode>,
): { readonly tick: SceneTickResult; readonly passes: number; readonly textLayouts: number; readonly directOnePass: boolean } {
  let passes = 1
  let tick = executeTick(0)
  env.cmd.reset()

  const directOnePass = allowDirectOnePass && tick.needTextMeasures === 0
  const trackChanges = collectBoundsChanges && !directOnePass && changedHandlesOut !== undefined
  const recordBounds = (events: Uint32Array): void => {
    for (let i = 0; i < events.length; i += SCENE_EVENT_STRIDE_WORDS) {
      if (events[i] === SCENE_EVENT_BOUNDS_CHANGED) changedHandlesOut!.add(events[i + 1])
    }
  }
  if (trackChanges) { changedHandlesOut.clear(); recordBounds(tick.events) }

  let textLayouts = 0
  for (let attempt = 0; attempt < 2 && tick.needTextMeasures > 0; attempt++) {
    const ev = mayReenter ? tick.events.slice() : tick.events
    let resolvedAny = false
    for (let i = 0; i < ev.length; i += SCENE_EVENT_STRIDE_WORDS) {
      if (ev[i] !== SCENE_EVENT_NEED_ISLAND_MEASURE) continue
      const island = lookupNode(ev[i + 1])
      if (!island) continue
      textLayouts += measureIslandFromEvent(island, decodeF32Bits(ev[i + 2]), env)
      rebuiltIslands?.add(island)
      resolvedAny = true
    }
    if (!resolvedAny) { env.cmd.reset(); break }
    passes++
    tick = executeTick(attempt + 1)
    env.cmd.reset()
    if (trackChanges) recordBounds(tick.events)
  }
  return { tick, passes, textLayouts, directOnePass }
}

function syncScrollContentMetrics(scope: TreeSyncScope, backend: SharedSceneBackend, writeNode: boolean): boolean {
  if (scope.scrollNodes.size === 0) return false
  let changed = false
  for (const scroll of scope.scrollNodes) {
    const sh = scroll.sharedHandle
    if (!sh) continue
    const g = backend.chunkViews(soaHandleChunk(sh)).geoF32, sBase = soaHandleSlot(sh) * SOA_GEO_STRIDE
    const cw = g[sBase + HG_CONTENT_W], ch = g[sBase + HG_CONTENT_H]
    if (writeNode) { scroll.contentWidth = cw; scroll.contentHeight = ch }
    const prev = scope.scrollLastContent.get(scroll)
    if (!prev || prev[0] !== cw || prev[1] !== ch) {
      if (prev) { prev[0] = cw; prev[1] = ch }
      else scope.scrollLastContent.set(scroll, [cw, ch])
      changed = true
    }
  }
  return changed
}

function mirrorLayoutPassResult(
  root: HostNode, plan: PlannedLayoutSync, env: StatefulLayoutPassEnv, directOnePass: boolean,
  tick: SceneTickResult, changedHandles: Set<number> | undefined, forceLayout = false,
): { readonly globalBoundsChanged: boolean; readonly changedBoundsNodes?: readonly HostNode[] } {
  const { backend, state, scope, dirtyPaint, jsLayout } = env
  const { rootHandle, coldSync, rebuiltIslands, newlySynced, dirtyParents, syncedDirty } = plan
  let placedContainerIsland = false, scrollContentChanged = false, movedNodes: HostNode[] | undefined

  if (coldSync) {
    if (scope.duplicateHandleByKey.size === 0) {
      for (const island of scope.islandNodes) {
        const ih = island.sharedHandle
        if (!ih) continue
        if (island.spec.kind !== "text") placedContainerIsland = true
        mirrorSingleNode(island, state.handleToParent.get(ih), backend, dirtyPaint, jsLayout, true, undefined, ih)
      }
      for (let i = 0; i < newlySynced.length; i++) {
        const oh = newlySynced[i].sharedHandle
        if (oh) mirrorSingleNode(newlySynced[i], state.handleToParent.get(oh), backend, dirtyPaint, jsLayout, true, undefined, oh)
      }
      if (jsLayout?.epoch) {
        root.layoutValid = jsLayout.epoch
        for (const sc of scope.scrollNodes) sc.layoutValid = jsLayout.epoch
      }
    } else {
      mirrorGeometryRecursive(root, undefined, backend, dirtyPaint, jsLayout, true, undefined, scope, 0)
      for (const island of rebuiltIslands) if (island.spec.kind !== "text") { placedContainerIsland = true; break }
    }
    scope.fullSyncNeeded = false
    syncScrollContentMetrics(scope, backend, false)
  } else {
    const mSeq = ++state.mirrorSeq, mEpoch = state.mirroredEpoch
    let cachedChunkId = -1, cachedViews: ReturnType<SharedSceneBackend["chunkViews"]> | undefined
    const trackExternal = directOnePass && state.directExternalDraws.size > 0
    const trackScrollText = directOnePass && scope.scrollNodes.size > 0

    const handleChangedNode = (h: number, trackScratch: boolean): void => {
      const node = state.handleToNode.get(h)
      if (!node) return
      mEpoch[h >>> 8] = mSeq
      if (trackScratch && ((trackExternal && state.directExternalDraws.has(h)) ||
          (trackScrollText && (node.spec.kind === "text" || node.spec.kind === "paragraph")))) {
        state.scratchChangedHandles.add(h)
      }
      if (scope.containerIslandCount > 0 && isOpaqueIslandNode(node) && node.spec.kind !== "text") placedContainerIsland = true
      const cid = soaHandleChunk(h)
      if (cid !== cachedChunkId) { cachedChunkId = cid; cachedViews = backend.chunkViews(cid) }
      if (mirrorSingleNode(node, state.handleToParent.get(h), backend, dirtyPaint, jsLayout, false, undefined, h, cachedViews, true)) {
        ;(movedNodes ??= []).push(node)
      }
    }

    if (directOnePass) {
      state.scratchChangedHandles.clear()
      const events = tick.events
      for (let i = 0; i < events.length; i += SCENE_EVENT_STRIDE_WORDS) {
        if (events[i] === SCENE_EVENT_BOUNDS_CHANGED) handleChangedNode(events[i + 1], true)
      }
    } else {
      if (rebuiltIslands.size > 0 && scope.containerIslandCount > 0) {
        for (const island of rebuiltIslands) if (island.spec.kind !== "text" && island.sharedHandle) changedHandles!.add(island.sharedHandle)
      }
      for (const h of changedHandles!) handleChangedNode(h, false)
    }

    for (let i = 0; i < newlySynced.length; i++) {
      const node = newlySynced[i], h = node.sharedHandle
      if (!h || mEpoch[h >>> 8] === mSeq) continue
      if (scope.containerIslandCount > 0 && isOpaqueIslandNode(node) && node.spec.kind !== "text") placedContainerIsland = true
      mirrorSingleNode(node, state.handleToParent.get(h), backend, dirtyPaint, jsLayout, true, undefined, h)
    }
    if (jsLayout?.epoch) {
      for (let i = 0; i < syncedDirty.length; i++) {
        const dh = syncedDirty[i].sharedHandle
        if (dh && mEpoch[dh >>> 8] !== mSeq) syncedDirty[i].layoutValid = jsLayout.epoch
      }
    }
    scrollContentChanged = syncScrollContentMetrics(scope, backend, true)
  }

  if (placedContainerIsland) jsLayout?.publishLayouts()
  if (root.sharedBackend !== backend || root.sharedHandle !== rootHandle) {
    const g = backend.chunkViews(soaHandleChunk(rootHandle)).geoF32, rBase = soaHandleSlot(rootHandle) * SOA_GEO_STRIDE
    root.measuredWidth = g[rBase + HG_MEASURED_W]; root.measuredHeight = g[rBase + HG_MEASURED_H]
    root.contentWidth = g[rBase + HG_CONTENT_W]; root.contentHeight = g[rBase + HG_CONTENT_H]
  }
  const globalBoundsChanged = coldSync || forceLayout || newlySynced.length > 0 ||
    dirtyParents.length > 0 || placedContainerIsland || scrollContentChanged
  return { globalBoundsChanged, changedBoundsNodes: globalBoundsChanged ? undefined : movedNodes }
}

function createPassEnv(
  backend: SharedSceneBackend, state: SharedCutoverState, scope: TreeSyncScope,
  dirtyPaint: Set<HostNode> | undefined, text: TextLayoutEngine | undefined, textRevision: number,
  jsLayout: ReturnType<typeof createLayout> | undefined, values: LayoutValues | undefined,
): StatefulLayoutPassEnv {
  return { backend, cmd: state.cmd, state, scope, text, textRevision, jsLayout, dirtyPaint, values }
}

function tickAndMirrorLayoutPass(
  root: HostNode, plan: PlannedLayoutSync, env: StatefulLayoutPassEnv,
  executeTick: (attempt: number) => SceneTickResult, allowDirectOnePass: boolean, forceLayout = false,
) {
  const changedHandles = plan.coldSync ? undefined : env.state.scratchChangedHandles
  const tickRes = driveBoundedIslandTicks(
    env, executeTick, h => env.state.handleToNode.get(h),
    env.scope.containerIslandCount > 0, changedHandles !== undefined,
    allowDirectOnePass, changedHandles, plan.rebuiltIslands,
  )
  const mirrored = mirrorLayoutPassResult(root, plan, env, tickRes.directOnePass, tickRes.tick, changedHandles, forceLayout)
  return { tickRes, mirrored, changedHandles }
}

export interface SharedLayoutRunResult {
  readonly measured: Size
  readonly textLayouts: number
  readonly passes: number
  readonly hintWalkNodes?: number
  readonly globalBoundsChanged: boolean
  readonly anyBoundsChanged?: boolean
  readonly changedBoundsNodes?: readonly HostNode[]
}

/** Single-authority main-tree layout pass (`commitAndTick`, 1 pass warm / <=3 bounded passes cold). */
export function runSharedBackendLayout(
  root: HostNode, viewportWidth: number, viewportHeight: number, backend: SharedSceneBackend,
  dirtyPaint: Set<HostNode> | undefined, state: SharedCutoverState, text?: TextLayoutEngine, textRevision = 0,
  jsLayout?: ReturnType<typeof createLayout>, values?: LayoutValues,
): SharedLayoutRunResult {
  const scope = state.main
  const env = createPassEnv(backend, state, scope, dirtyPaint, text, textRevision, jsLayout, values)
  const plan = planAndSyncLayoutGraph(
    root, env, viewportWidth > 0 ? definiteC(viewportWidth) : openC(undefined, undefined),
    viewportWidth > 0 ? viewportWidth : 1024, viewportWidth, true,
  )
  const forceLayout = plan.coldSync || plan.widthChanged || viewportHeight !== scope.lastViewportHeight
  scope.lastViewportWidth = viewportWidth; scope.lastViewportHeight = viewportHeight

  const { tickRes, mirrored } = tickAndMirrorLayoutPass(
    root, plan, env,
    attempt => backend.commitAndTick(env.cmd.words, env.cmd.length, plan.rootHandle, viewportWidth, viewportHeight, attempt === 0 ? forceLayout : false),
    !plan.coldSync && scope.containerIslandCount === 0, forceLayout,
  )
  const g = backend.chunkViews(soaHandleChunk(plan.rootHandle)).geoF32, rBase = soaHandleSlot(plan.rootHandle) * SOA_GEO_STRIDE
  return {
    measured: { width: g[rBase + HG_MEASURED_W], height: g[rBase + HG_MEASURED_H] },
    textLayouts: plan.textLayouts + tickRes.textLayouts, passes: tickRes.passes,
    hintWalkNodes: scope.lastHintWalkNodes, globalBoundsChanged: mirrored.globalBoundsChanged,
    anyBoundsChanged: mirrored.globalBoundsChanged || tickRes.tick.changedBounds > 0,
    changedBoundsNodes: mirrored.changedBoundsNodes,
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Detached Rust Subtree Layout (for `<Layout>` / `LazyList` islands & `createLayout`)
// ─────────────────────────────────────────────────────────────────────────────

const scratchElidedSlotsByHandleMap = new WeakMap<Map<HostNode, number>, Map<HostNode, readonly (number | HostNode)[]>>()

function writeSubtreeParams(scratch: SubtreeScratchFrame, mode: number, axis: LayoutAxis | undefined, p0: number, p1: number, p2: number): void {
  scratch.params[ST_MODE] = mode
  scratch.params[ST_AXIS] = axis === "width" ? SUBTREE_AXIS_WIDTH : axis === "height" ? SUBTREE_AXIS_HEIGHT : SUBTREE_AXIS_NONE
  scratch.params[ST_P0] = p0; scratch.params[ST_P1] = p1; scratch.params[ST_P2] = p2
}

function syncSubtreeAndPrepareIslands(
  root: HostNode, env: LayoutPassEnv, knownWidth: number | undefined, scratch: SubtreeScratchFrame,
): { readonly rootHandle: number; readonly handleToNode: HandleSlotMap<HostNode>; readonly textLayouts: number } {
  const { backend, cmd, values, handleMap } = env
  const { handleToNode, islands } = scratch
  const hadRootHandle = Boolean(getNodeHandle(root, handleMap))
  let elidedSlotsMap: Map<HostNode, readonly (number | HostNode)[]> | undefined
  if (handleMap) {
    elidedSlotsMap = scratchElidedSlotsByHandleMap.get(handleMap)
    if (!elidedSlotsMap) { elidedSlotsMap = new Map(); scratchElidedSlotsByHandleMap.set(handleMap, elidedSlotsMap) }
  }
  batchAllocHandles(root, backend, scratch, { handleMap, allowIslandOnRoot: false, elidedSlotsMap })

  const walk = (n: HostNode, parent: HostNode | undefined, parentFresh: boolean): number => {
    const isIsland = parent !== undefined && isOpaqueIslandNode(n)
    const isFresh = parentFresh || (parent === undefined && !hadRootHandle)
    const h = syncNodeProps(n, backend, isIsland, cmd, "invalidate", values, handleMap)
    handleToNode.set(h, n)
    if (isIsland) { islands.push(n); if (!isFresh) clearTopoChildren(h, backend, cmd); return h }
    const kids = layoutChildren(n)
    n.layoutChildren = kids
    syncContainerChildren(h, n, kids, handleMap ? elidedSlotsMap?.get(n) : n.templateElidedSlots, isFresh, backend, cmd,
      (child, _i, fresh) => walk(child, n, fresh))
    return h
  }

  const rootHandle = walk(root, undefined, !hadRootHandle)
  let textLayouts = 0
  if (islands.length > 0) {
    const hints = new Map<HostNode, IslandPrepHint>()
    collectSubtreeHints(root, knownWidth !== undefined && knownWidth > 0 ? definiteC(knownWidth) : openC(undefined, undefined), hints, values)
    const maxW = knownWidth !== undefined && knownWidth > 0 ? knownWidth : 1024
    for (let i = 0; i < islands.length; i++) {
      const island = islands[i]
      if (env.jsLayout!.preparedIslands.has(island)) continue
      env.jsLayout!.preparedIslands.add(island)
      textLayouts += prepareIsland(island, env, hints.get(island), maxW)
    }
  }
  return { rootHandle, handleToNode, textLayouts }
}

export function runSharedSubtreeIdealWidth(
  node: HostNode, axis: LayoutAxis | undefined, assignedWidth: number | undefined, limit: number | undefined,
  backend: SharedSceneBackend, text: TextLayoutEngine | undefined, textRevision: number,
  jsLayout: ReturnType<typeof createLayout>, values: LayoutValues | undefined, handleMap: Map<HostNode, number> | undefined,
): number {
  const scratch = acquireSubtreeScratch()
  try {
    const env: LayoutPassEnv = { backend, cmd: scratch.cmd, text, textRevision, jsLayout, values, handleMap }
    const knownW = assignedWidth ?? (typeof node.spec.props.width === "number" ? dimension(node.spec.props.width) : undefined)
    const { rootHandle } = syncSubtreeAndPrepareIslands(node, env, knownW, scratch)
    writeSubtreeParams(scratch, SUBTREE_MODE_IDEAL_WIDTH, axis, assignedWidth ?? Number.NaN, limit ?? Number.NaN, Number.NaN)
    backend.layoutSubtree(scratch.cmd.words, scratch.cmd.length, rootHandle, scratch.params, scratch.out)
    scratch.cmd.reset()
    return scratch.out[ST_OUT_PRIMARY]
  } finally { releaseSubtreeScratch() }
}

export function runSharedSubtreeMeasure(
  node: HostNode, width: number, axis: LayoutAxis | undefined, assignedHeight: number | undefined,
  backend: SharedSceneBackend, text: TextLayoutEngine | undefined, textRevision: number,
  jsLayout: ReturnType<typeof createLayout>, dirtyPaint: Set<HostNode> | undefined,
  values: LayoutValues | undefined, handleMap: Map<HostNode, number> | undefined,
): { readonly measuredWidth: number; readonly measuredHeight: number; readonly naturalHeight: number; readonly textLayouts: number } {
  const scratch = acquireSubtreeScratch()
  try {
    const env: LayoutPassEnv = { backend, cmd: scratch.cmd, text, textRevision, jsLayout, dirtyPaint, values, handleMap }
    const { rootHandle, handleToNode, textLayouts: prepLayouts } = syncSubtreeAndPrepareIslands(node, env, width, scratch)
    writeSubtreeParams(scratch, SUBTREE_MODE_MEASURE, axis, width, assignedHeight ?? Number.NaN, Number.NaN)
    const tickRes = driveBoundedIslandTicks(
      env, () => backend.layoutSubtree(scratch.cmd.words, scratch.cmd.length, rootHandle, scratch.params, scratch.out),
      h => handleToNode.get(h), true, false, false, undefined,
    )
    if (node.spec.kind === "scroll") {
      const g = backend.chunkViews(soaHandleChunk(rootHandle)).geoF32, rBase = soaHandleSlot(rootHandle) * SOA_GEO_STRIDE
      node.contentWidth = g[rBase + HG_CONTENT_W]; node.contentHeight = g[rBase + HG_CONTENT_H]
    }
    return {
      measuredHeight: scratch.out[ST_OUT_PRIMARY], measuredWidth: scratch.out[ST_OUT_SECONDARY],
      naturalHeight: scratch.out[ST_OUT_NATURAL_H], textLayouts: prepLayouts + tickRes.textLayouts,
    }
  } finally { releaseSubtreeScratch() }
}

export function runSharedSubtreePlace(
  node: HostNode, x: number, y: number, height: number, parent: HostNode | undefined,
  backend: SharedSceneBackend, dirtyPaint: Set<HostNode> | undefined,
  jsLayout: ReturnType<typeof createLayout>, handleMap: Map<HostNode, number> | undefined,
): void {
  const rootHandle = getNodeHandle(node, handleMap)
  if (!rootHandle) return
  const scratch = acquireSubtreeScratch()
  try {
    writeSubtreeParams(scratch, SUBTREE_MODE_PLACE, undefined, x, y, height)
    backend.layoutSubtree(scratch.cmd.words, 0, rootHandle, scratch.params, scratch.out)
    if (!mirrorGeometryRecursive(node, parent, backend, dirtyPaint, jsLayout, false, handleMap, undefined, 0, true)) {
      node.cap |= CAP_LAID_OUT; node.layoutParent = parent
    }
  } finally { releaseSubtreeScratch() }
}

// ─────────────────────────────────────────────────────────────────────────────
// Single-Authority Rust Overlay Layout & Placement (`backend.layoutOverlay`)
// ─────────────────────────────────────────────────────────────────────────────

const overlayParamsScratch = new Float32Array(OVERLAY_PARAMS_WORDS)
const overlayOutScratch = new Float32Array(OVERLAY_OUT_WORDS)
const OVERLAY_SIDE_CODE = { top: OVERLAY_SIDE_TOP, bottom: OVERLAY_SIDE_BOTTOM, left: OVERLAY_SIDE_LEFT, right: OVERLAY_SIDE_RIGHT } as const
const overlayAlignFrac = (align: "start" | "center" | "end" | undefined): number => (align === "end" ? 1 : align === "center" ? 0.5 : 0)

export interface SharedOverlayLayoutResult {
  readonly panelBounds: Bounds
  readonly area: Bounds
  readonly layoutChanged: boolean
  readonly textLayouts: number
  readonly passes: number
}

/** Single-authority Rust overlay layout & placement (`backend.layoutOverlay`, zero callbacks). */
export function runSharedOverlayLayout(
  overlay: OverlayNode, targetBounds: Readonly<Bounds>, placement: OverlayPlacement, anchor: Readonly<Bounds> | undefined,
  backend: SharedSceneBackend, dirtyPaint: Set<HostNode> | undefined, state: SharedCutoverState,
  text: TextLayoutEngine | undefined, textRevision: number, jsLayout: ReturnType<typeof createLayout> | undefined,
  forceMeasure: boolean, values?: LayoutValues,
): SharedOverlayLayoutResult {
  if (backend.disposed) throw new Error("SharedSceneBackend is disposed.")
  const root = overlay.root, props = overlay.spec.props
  const ovScope: OverlaySyncScope = state.overlayScope(overlay)
  const env = createPassEnv(backend, state, ovScope, dirtyPaint, text, textRevision, jsLayout, values)

  const prevRootW = root.bounds.width, prevRootH = root.bounds.height
  const fillW = props.fill === "width" || props.fill === "both", fillH = props.fill === "height" || props.fill === "both"
  const ovMargin = props.margin === undefined ? 0 : Math.max(0, props.margin)
  const ovAvailW = targetBounds.width > 0 ? Math.max(0, targetBounds.width - ovMargin * 2) : undefined

  const plan = planAndSyncLayoutGraph(
    root, env, fillW && ovAvailW !== undefined ? definiteC(ovAvailW) : openC(ovAvailW, ovAvailW),
    targetBounds.width > 0 ? targetBounds.width : 1024, ovAvailW ?? -1, false,
  )
  ovScope.lastViewportWidth = ovAvailW ?? -1

  const p = overlayParamsScratch
  p[OV_TARGET_X] = targetBounds.x; p[OV_TARGET_Y] = targetBounds.y
  p[OV_TARGET_W] = targetBounds.width; p[OV_TARGET_H] = targetBounds.height
  p[OV_MARGIN] = props.margin ?? Number.NaN; p[OV_MAX_HEIGHT] = props.maxHeight ?? Number.NaN
  p[OV_FLAGS] = (fillW ? OVERLAY_FLAG_FILL_WIDTH : 0) | (fillH ? OVERLAY_FLAG_FILL_HEIGHT : 0) | (anchor ? OVERLAY_FLAG_HAS_ANCHOR : 0)
  p[OV_GAP] = Number.NaN

  let customPosition: ((anchor: Bounds, size: Size) => { x: number; y: number }) | undefined
  if (placement.kind === "absolute" || placement.kind === "point") {
    p[OV_KIND] = placement.kind === "absolute" ? OVERLAY_KIND_ABSOLUTE : OVERLAY_KIND_POINT
    p[OV_P0] = placement.x; p[OV_P1] = placement.y
  } else if (placement.kind === "viewport") {
    p[OV_KIND] = OVERLAY_KIND_VIEWPORT
    p[OV_P0] = overlayAlignFrac(placement.horizontal); p[OV_P1] = overlayAlignFrac(placement.vertical)
  } else if (placement.kind === "anchor" && anchor) {
    if (placement.position) {
      p[OV_KIND] = OVERLAY_KIND_ANCHOR_CUSTOM_POS; p[OV_P0] = 0; p[OV_P1] = 0; customPosition = placement.position
    } else {
      p[OV_KIND] = OVERLAY_KIND_ANCHOR
      p[OV_P0] = placement.side ? OVERLAY_SIDE_CODE[placement.side] : OVERLAY_SIDE_BOTTOM
      p[OV_P1] = overlayAlignFrac(placement.align); p[OV_GAP] = placement.gap ?? Number.NaN
    }
  } else {
    p[OV_KIND] = OVERLAY_KIND_CENTER; p[OV_P0] = 0; p[OV_P1] = 0
  }
  p[OV_ANCHOR_X] = anchor ? anchor.x : 0; p[OV_ANCHOR_Y] = anchor ? anchor.y : 0
  p[OV_ANCHOR_W] = anchor ? anchor.width : 0; p[OV_ANCHOR_H] = anchor ? anchor.height : 0
  p[15] = 0

  if (!plan.coldSync && !forceMeasure && !plan.hadDirtyTopo && !plan.hadDirtyNodes && !plan.hadDirtyIslands && !customPosition &&
      ovScope.lastOverlayParams && ovScope.lastOverlayPanelBounds && ovScope.lastOverlayArea) {
    let same = true
    for (let i = 0; i < OVERLAY_PARAMS_WORDS; i++) if (!Object.is(p[i], ovScope.lastOverlayParams[i])) { same = false; break }
    if (same) return { panelBounds: ovScope.lastOverlayPanelBounds, area: ovScope.lastOverlayArea, layoutChanged: false, textLayouts: 0, passes: 0 }
  }

  const { tickRes, changedHandles } = tickAndMirrorLayoutPass(
    root, plan, env, () => backend.layoutOverlay(env.cmd.words, env.cmd.length, plan.rootHandle, p, overlayOutScratch), false,
  )
  const area: Bounds = {
    x: overlayOutScratch[OV_OUT_AREA_X], y: overlayOutScratch[OV_OUT_AREA_Y],
    width: overlayOutScratch[OV_OUT_AREA_W], height: overlayOutScratch[OV_OUT_AREA_H],
  }
  const panelW = overlayOutScratch[OV_OUT_PANEL_W], panelH = overlayOutScratch[OV_OUT_PANEL_H]
  let panelX = overlayOutScratch[OV_OUT_PANEL_X], panelY = overlayOutScratch[OV_OUT_PANEL_Y]
  if (customPosition && anchor) {
    const raw = customPosition(anchor, { width: panelW, height: panelH })
    panelX = Math.max(area.x, Math.min(area.x + area.width - panelW, Number.isFinite(raw.x) ? raw.x : area.x))
    panelY = Math.max(area.y, Math.min(area.y + area.height - panelH, Number.isFinite(raw.y) ? raw.y : area.y))
  }
  const layoutChanged = plan.coldSync || forceMeasure || plan.hadDirtyIslands ||
    (changedHandles !== undefined && changedHandles.size > 0) ||
    prevRootW !== root.bounds.width || prevRootH !== root.bounds.height
  const panelBounds: Bounds = { x: panelX, y: panelY, width: panelW, height: panelH }
  ;(ovScope.lastOverlayParams ??= new Float32Array(OVERLAY_PARAMS_WORDS)).set(p)
  ovScope.lastOverlayPanelBounds = panelBounds; ovScope.lastOverlayArea = area
  return { panelBounds, area, layoutChanged, textLayouts: plan.textLayouts + tickRes.textLayouts, passes: tickRes.passes }
}

/** Mirror Block C geometry from backend back into every JS HostNode in the tree. */
export function mirrorSharedGeometryToTree(root: HostNode, backend: SharedSceneBackend, dirtyPaint: Set<HostNode> | undefined): void {
  if (!root.sharedHandle || !backend.isAlive(root.sharedHandle)) return
  mirrorGeometryRecursive(root, undefined, backend, dirtyPaint)
}
