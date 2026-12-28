import {
  hostPrimitives, isTextHost, PROP_SLOT_FILL, PROP_SLOT_GAP, PROP_SLOT_GROW, PROP_SLOT_HEIGHT,
  PROP_SLOT_OPACITY, PROP_SLOT_PADDING, PROP_SLOT_RADIUS, PROP_SLOT_RUNS, PROP_SLOT_SHRINK,
  PROP_SLOT_TEXT, PROP_SLOT_TEXT_COLOR, PROP_SLOT_WIDTH, type HostKind,
} from "../host-primitives"
import {
  CAP_CLICK, CAP_COLD_PAINT, CAP_GEOMETRY_OBS, CAP_HOVER, CAP_PRESENTATION, capOfHostKind, capOfHostSpec,
  capOfPropWrite, capOfStyleKey, capOfStyleObject, capOfStyleValue, hasNodeLaidOut, widenHostCapability,
} from "./capability"
import { createSizeLimits, hasSizeLimits, type SizeLimit, type StoredSizeLimits } from "../layout/values"
import { CustomLayoutState, type LayoutWindowHandle } from "../layout/custom"
import { resolvePadding, zeroPadding, type ContentPadding } from "../layout/padding"
import { defineHostLayout, viewportLayoutOf, type LayoutProtocol } from "../layout/protocol"
import { equalRunMetrics } from "../text/layout"
import { unpackClassValue, unpackHostClassProps } from "./class-token"
import { themeScopeOf } from "./context"
import type { FineTree } from "./fine-tree"
import { bindResourcePolicy, currentResourcePolicy, type ResourcePolicy } from "./resource-policy"
import { append, branchAppliedTransition, currentOverlay, currentTree, insert } from "./fine-slots"
import { publishHostInput, type HostInput } from "./host-inputs"
import { hostPropAction, mayFlipPaint } from "./host-prop-effects"
import {
  beginBindingProbe, createBindingEffect, createRenderEffect, failBindingProbe, getOwner, hasDynamicProps,
  needsBindingPromotion, Observation, onCleanup, promoteBindingProbe, readPropsSnapshot, runWithOwner,
  signal, type Accessor, type Signal,
} from "./reactive"
import { equalColorTransition, type ViewTransitionProp } from "./transition"
import {
  clearStage2TemplateBindings, cloneCowSpec, clonePropsWithStyle, createFastHostNode, createHostNode, emptyChildren,
  hydrateStage2TemplateInstance, layoutProtocolOf, templateCloneStats, unbindHostShared, type Child, type HostNode,
  type RustTemplateStage2Instance, type RustTemplateStage2Plan, type TemplateSharedBlockB,
} from "./tree-nodes"

export { clearStage2TemplateBindings, hydrateStage2TemplateInstance, templateCloneStats }
import {
  HP_BORDER_COLOR, HP_BORDER_WIDTH, HP_FILL_COLOR, HP_PAINT_FLAGS, HP_RADIUS,
  SOA_FLAG_CONTAINER, SOA_FLAG_IN_FLOW, SOA_FLAG_OBSERVE_BOUNDS, SOA_LAYOUT_STRIDE, SOA_PAINT_HAS_BORDER,
  SOA_PAINT_HAS_FILL, SOA_PAINT_STRIDE, SOA_TO_HOST_KIND, type CompiledSubtreeTemplate,
} from "./soa-store"
import { f32Bits, type SharedSceneBackend } from "./shared-scene-bridge"
import { packColorU32, type Color } from "../render/color"
import {
  prebakeStaticBlockB, queueDirectWriteOpacity, tryDirectWriteHotFill,
  tryDirectWriteSharedLayoutProp,
} from "./shared-layout-cutover"
import {
  boxShadows, boxStyleOf, containerPaints, createSpec, dimension, hasStatePresentation, isContainer, normalizeTextProps, projectText, resolveTextInput, resolvedZIndex, textFromChildren, validateGridSpan, validateMaxLines, viewStatesOf,
  type ContainerProps, type GridCellProps, type GridProps, type HostSpec, type LayoutProps, type LayersProps,
  type ParagraphProps, type RectProps, type RectStyle, type RowProps, type ScrollSpecProps,
  type ScrollViewProps, type SpacerProps, type TextProps, type TextSpec,
} from "./views"

/** The `value + callback` pairs a host bridges into engine-writable signals. */
class ControlledNumber {
  readonly signal: Signal<number>
  private readonly inner: Signal<number>
  private last: number

  constructor(initial: number, public callback?: (value: number) => void) {
    const inner = this.inner = signal(initial)
    this.last = initial
    this.signal = {
      get: inner.get,
      set: next => {
        if (Object.is(this.last, next)) return
        this.last = next
        inner.set(next)
        this.callback?.(next)
      },
    }
  }

  write(value: number): boolean {
    if (Object.is(this.last, value)) return false
    this.last = value
    this.inner.set(value)
    return true
  }

  dispose(): void { this.callback = undefined }
}

const rectLayout = defineHostLayout({
  cacheable: true,
  idealWidth(node, { text, revision }, assignedWidth) {
    const obs = node.measureWidthObservation
    if (!obs) return 0
    if (assignedWidth !== undefined) { obs.clear(); return 0 }
    return dimension(obs.run(() => (node.spec as Extract<HostSpec, { kind: "rect" }>).props.measureWidth!({ text, textRevision: revision })))
  },
  measure(node, width, { text, revision }, assignedHeight) {
    const obs = node.measureHeightObservation
    if (!obs) return 0
    if (assignedHeight !== undefined) { obs.clear(); return 0 }
    return dimension(obs.run(() => (node.spec as Extract<HostSpec, { kind: "rect" }>).props.measureHeight!(width, { text, textRevision: revision })))
  },
  place() {},
})

/** Compare the fields actually supplied. Opaque values (signals, shaders and future style fields) keep identity. */
function equalFields(a: object, b: object, equal = (_key: string, left: unknown, right: unknown) => Object.is(left, right)): boolean {
  const left = a as Record<string, unknown>
  const right = b as Record<string, unknown>
  const lkeys = Object.keys(left)
  for (let i = 0; i < lkeys.length; i++) {
    const key = lkeys[i]
    if (!equal(key, left[key], right[key])) return false
  }
  const rkeys = Object.keys(right)
  for (let i = 0; i < rkeys.length; i++) {
    const key = rkeys[i]
    if (!Object.hasOwn(left, key) && right[key] !== undefined) return false
  }
  return true
}

function equalStyleField(key: string, a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (key === "shadow") {
    const left = boxShadows(a as RectStyle["shadow"])
    const right = boxShadows(b as RectStyle["shadow"])
    return left.length === right.length && left.every((shadow, i) => shadow === right[i] || equalFields(shadow, right[i]))
  }
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false
  switch (key) {
    case "hover": case "pressed": case "active": case "focused": case "focus": case "focusVisible": case "disabled":
    case "paintEffect": case "backdropEffect": case "transform":
      return equalFields(a, b, equalStyleField)
    case "fill":
      if (!("kind" in a && a.kind === "linear-gradient" && "kind" in b && b.kind === "linear-gradient")) return false
      return equalFields(a, b)
    case "border": case "borderTop": case "borderRight": case "borderBottom": case "borderLeft":
    case "radius": case "ring": case "origin": case "spotlight":
      return equalFields(a, b)
    default:
      return false
  }
}

interface ControlledProps {
  offset?: ControlledNumber
  offsetX?: ControlledNumber
}

export function releaseScrollBindings(node: HostNode): void {
  const bindings = node.controlledScroll as ControlledProps | undefined
  if (!bindings) return
  bindings.offset?.dispose()
  bindings.offsetX?.dispose()
  node.controlledScroll = undefined
}

function syncMeasurement(tree: FineTree, node: HostNode, measureWidth: boolean, measureHeight = false): void {
  const invalidate = () => tree.invalidateLayout(node)
  if (measureWidth) {
    node.measureWidthObservation ??= new Observation(invalidate)
  } else {
    node.measureWidthObservation?.clear()
    node.measureWidthObservation = undefined
  }
  if (measureHeight) {
    node.measureHeightObservation ??= new Observation(invalidate)
  } else {
    node.measureHeightObservation?.clear()
    node.measureHeightObservation = undefined
  }
}

function syncRectMeasurement(tree: FineTree, node: HostNode, { width, height, measureWidth, measureHeight }: RectProps): void {
  syncMeasurement(tree, node, width === undefined && Boolean(measureWidth), height === undefined && Boolean(measureHeight))
  node.layoutProtocol = node.measureWidthObservation || node.measureHeightObservation ? rectLayout : undefined
}

function controlledOf(node: HostNode): ControlledProps {
  let controlled = node.controlledScroll as ControlledProps | undefined
  if (!controlled) node.controlledScroll = controlled = {}
  return controlled
}

function numberOf(value: unknown): number | undefined {
  return typeof value === "number" ? value : undefined
}

/** Route a scroll offset prop through its engine-writable bridge. */
function setScrollOffset(tree: FineTree, node: HostNode, key: "offset" | "offsetX", value: unknown): void {
  const controlled = controlledOf(node)
  const props = node.spec.props as ScrollSpecProps
  const next = numberOf(value) ?? 0
  const bridge = controlled[key]
  if (!bridge) {
    const callback = (node.spec.props as unknown as Record<string, unknown>)[key === "offset" ? "onScroll" : "onScrollX"]
    const created = controlled[key] = new ControlledNumber(next, callback as ((value: number) => void) | undefined)
    props[key] = created.signal
    tree.sharedCutover?.markPaintDirty(node)
    tree.requestWake()
  } else if (bridge.write(next)) {
    tree.sharedCutover?.markPaintDirty(node)
    tree.requestWake()
  }
}

function setScrollCallback(tree: FineTree, node: HostNode, key: "onScroll" | "onScrollX", value: unknown): void {
  const callback = typeof value === "function" ? value as (offset: number) => void : undefined
  const field = key === "onScroll" ? "offset" : "offsetX"
  const controlled = controlledOf(node)
  const props = node.spec.props as ScrollSpecProps & Record<string, unknown>
  const prevCallback = props[key]
  props[key] = callback as never
  if (Boolean(prevCallback) !== Boolean(callback)) {
    tree.markPaintScopeDirty(node.overlay)
  }
  const bridge = controlled[field]
  if (bridge) bridge.callback = callback
  else if (callback) {
    // The scroll manager needs a signal to write; start it at the current position.
    const created = controlled[field] = new ControlledNumber(0, callback)
    props[field] = created.signal
    tree.requestWake()
  }
}

// ---------------------------------------------------------------------------
// Host creation
// ---------------------------------------------------------------------------

const scrollOnlyKeys = new Set(["offset", "offsetX", "onScroll", "onScrollX"])

function cloneStaticProps(raw: Readonly<Record<string, unknown>> | undefined): Record<string, unknown> | undefined {
  return raw ? clonePropsWithStyle(raw) : undefined
}

function tryPackHexColor(raw: unknown): number | undefined {
  if (typeof raw !== "string" || raw.length < 4 || raw.charCodeAt(0) !== 35) return undefined
  try {
    return packColorU32(raw as Color)
  } catch {
    return undefined
  }
}

function prebakeConstHotPaintD(spec: HostSpec, cap: number, outWords: Uint32Array, index: number): boolean {
  const k = spec.kind
  if (cap !== 0 || k === "text" || k === "paragraph" || k === "scroll" || k === "layout" || k === "grid" || k === "grid-cell") return false
  const style = boxStyleOf(spec)
  if (!style) return true
  let flags = 0, fillRgba = 0, borderRgba = 0, borderW = 0, radius = 0
  if (style.fill !== undefined) {
    const packed = tryPackHexColor(style.fill)
    if (packed === undefined) return false
    fillRgba = packed; flags |= SOA_PAINT_HAS_FILL
  }
  if (style.radius !== undefined) {
    if (typeof style.radius !== "number" || !Number.isFinite(style.radius)) return false
    radius = dimension(style.radius)
  }
  if (style.border !== undefined && (borderW = dimension(style.border.width)) > 0) {
    const packed = tryPackHexColor(style.border.color)
    if (packed === undefined) return false
    borderRgba = packed; flags |= SOA_PAINT_HAS_BORDER
  }
  const base = index * SOA_PAINT_STRIDE
  outWords[base + HP_FILL_COLOR] = fillRgba; outWords[base + HP_BORDER_COLOR] = borderRgba
  outWords[base + HP_BORDER_WIDTH] = f32Bits(borderW); outWords[base + HP_RADIUS] = f32Bits(radius); outWords[base + HP_PAINT_FLAGS] = flags
  return true
}

interface TemplateRuntimeCache {
  readonly baseSpecs: readonly HostSpec[]
  readonly paddings: readonly ContentPadding[]
  readonly sizeLimits: readonly (StoredSizeLimits | undefined)[]
  readonly layoutProtocols: readonly (LayoutProtocol<unknown> | undefined)[]
  readonly isContainers: Uint8Array
  readonly paintsOnMount: Uint8Array
  readonly fastPath: Uint8Array
  readonly caps: Uint8Array
  readonly sharedBlockB: readonly (TemplateSharedBlockB | undefined)[]
  readonly stage2?: RustTemplateStage2Plan
}

function buildTemplateRuntimeCache(template: CompiledSubtreeTemplate): TemplateRuntimeCache {
  const count = template.nodeCount, staticCaps = template.staticCaps
  const baseSpecs: HostSpec[] = new Array(count), paddings: ContentPadding[] = new Array(count)
  const sizeLimits: (StoredSizeLimits | undefined)[] = new Array(count), layoutProtocols: (LayoutProtocol<unknown> | undefined)[] = new Array(count)
  const isContainers = new Uint8Array(count), paintsOnMount = new Uint8Array(count), fastPath = new Uint8Array(count)
  const caps = new Uint8Array(count), constPaintOk = new Uint8Array(count)
  const sharedLayoutF32 = new Float32Array(count * SOA_LAYOUT_STRIDE), sharedLayoutFlags = new Uint32Array(count)
  const sharedBlockB: (TemplateSharedBlockB | undefined)[] = new Array(count)
  const sharedPaintWords = new Uint32Array(count * SOA_PAINT_STRIDE)

  for (let i = 0; i < count; i++) {
    const kind = SOA_TO_HOST_KIND[template.kinds[i]]!, raw = template.staticProps[i]
    const hadClass = Boolean(raw && ("class" in raw || "className" in raw || "classList" in raw || "vars" in raw))
    const cloned = cloneStaticProps(raw) ?? {}
    const props = hadClass ? unpackHostClassProps(cloned, isTextHost(kind)) : cloned
    const hasSpecial = hadClass || kind === "scroll" || props.transition !== undefined || props.transform !== undefined ||
      typeof props.opacity === "object" || props.layoutTransition !== undefined || props.layoutId !== undefined ||
      (kind === "rect" && Boolean(props.measureWidth || props.measureHeight)) || (kind === "paragraph" && Boolean(props.measureInsetLeft)) ||
      (kind === "layout" && Boolean(props.layout)) || Boolean((props as { windowDragRegion?: boolean }).windowDragRegion)

    const spec = createSpec(kind, props), container = isContainer(spec)
    baseSpecs[i] = spec; isContainers[i] = container ? 1 : 0; layoutProtocols[i] = layoutProtocolOf(spec)
    paddings[i] = container ? resolvePadding(spec.props) : zeroPadding
    sizeLimits[i] = hasSizeLimits(spec.props) ? createSizeLimits(spec.props) : undefined
    paintsOnMount[i] = (spec.kind !== "spacer" && !container) || (container && containerPaints(spec)) ? 1 : 0
    fastPath[i] = hasSpecial ? 0 : 1
    const cap = (staticCaps ? staticCaps[i] : 0) | capOfHostSpec(spec)
    caps[i] = cap
    if (!hasSpecial) {
      const baked = prebakeStaticBlockB(spec, paddings[i], sharedLayoutF32, sharedLayoutFlags, i)
      if (baked.ok) {
        sharedBlockB[i] = { layoutF32: sharedLayoutF32, layoutFlags: sharedLayoutFlags, index: i, isIsland: baked.isIsland }
        if (prebakeConstHotPaintD(spec, cap, sharedPaintWords, i)) constPaintOk[i] = 1
      }
    }
  }

  // Track 2 Stage 2: Identify unexposed pure-static internal subtrees that can live exclusively in Rust SoA.
  const isExposed = new Uint8Array(count)
  for (let k = 0; k < template.exposedIndices.length; k++) isExposed[template.exposedIndices[k]] = 1
  isExposed[0] = 1

  const underOpaqueContainer = new Uint8Array(count)
  for (let i = 0; i < count; i++) {
    const p = template.parentIndices[i], k = baseSpecs[i].kind
    if (k === "layout" || k === "scroll" || (p >= 0 && underOpaqueContainer[p] === 1)) underOpaqueContainer[i] = 1
  }

  const hasNonElidableDescendant = new Uint8Array(count), isElidable = new Uint8Array(count)
  let elidedCount = 0
  for (let i = count - 1; i >= 0; i--) {
    const pObj = baseSpecs[i].props as Record<string, unknown>
    if (i > 0 && isExposed[i] === 0 && underOpaqueContainer[i] === 0 &&
        pObj.id === undefined && pObj.layoutRole === undefined && pObj.layoutData === undefined &&
        caps[i] === 0 && fastPath[i] === 1 && sharedBlockB[i] !== undefined && constPaintOk[i] === 1 && hasNonElidableDescendant[i] === 0) {
      isElidable[i] = 1; elidedCount++
    } else if (template.parentIndices[i] >= 0) hasNonElidableDescendant[template.parentIndices[i]] = 1
  }

  let stage2: RustTemplateStage2Plan | undefined
  if (elidedCount > 0) {
    const jsNodes: number[] = [], rustOut: number[] = [], rustOutPos = new Int16Array(count).fill(-1)
    const childrenByParent = new Map<number, number[]>(), parentHasElidedChild = new Uint8Array(count)
    for (let i = 0; i < count; i++) {
      const p = template.parentIndices[i]
      if (p >= 0) {
        let arr = childrenByParent.get(p)
        if (!arr) childrenByParent.set(p, arr = [])
        arr.push(i)
        if (isElidable[i] === 1) parentHasElidedChild[p] = 1
      }
      if (isElidable[i] === 0 || (p >= 0 && isElidable[p] === 0)) {
        if (isElidable[i] === 0) jsNodes.push(i)
        rustOutPos[i] = rustOut.length
        rustOut.push(i)
      }
    }

    const parentChildTemplateIndices = new Map<number, readonly number[]>()
    for (const [p, list] of childrenByParent) if (isElidable[p] === 0 && parentHasElidedChild[p] === 1) parentChildTemplateIndices.set(p, list)

    const eCount = rustOut.length, tfStart = 2, pStart = tfStart + count, expStart = pStart + count
    const layStart = expStart + eCount, pntStart = layStart + count * SOA_LAYOUT_STRIDE
    const payload = new Uint32Array(pntStart + count * SOA_PAINT_STRIDE)
    payload[0] = count >>> 0; payload[1] = eCount >>> 0
    const layU32 = new Uint32Array(sharedLayoutF32.buffer, sharedLayoutF32.byteOffset, sharedLayoutF32.length)
    const nanBits = f32Bits(Number.NaN)
    for (let i = 0; i < count; i++) {
      const kindCode = template.kinds[i]
      payload[tfStart + i] = (kindCode | SOA_FLAG_IN_FLOW | (isContainers[i] === 1 ? SOA_FLAG_CONTAINER : 0) |
        (((caps[i] & CAP_GEOMETRY_OBS) !== 0 || kindCode === 11) ? SOA_FLAG_OBSERVE_BOUNDS : 0)) >>> 0
      payload[pStart + i] = (template.parentIndices[i] + 1) >>> 0
      const dstL = layStart + i * SOA_LAYOUT_STRIDE
      if (sharedBlockB[i] !== undefined) {
        const srcL = i * SOA_LAYOUT_STRIDE
        for (let k = 0; k < 14; k++) payload[dstL + k] = layU32[srcL + k]
        payload[dstL + 14] = sharedLayoutFlags[i]; payload[dstL + 15] = 0
      } else {
        for (let k = 0; k < 6; k++) payload[dstL + k] = nanBits
        for (let k = 6; k < 13; k++) payload[dstL + k] = 0
        payload[dstL + 13] = nanBits; payload[dstL + 14] = 0; payload[dstL + 15] = 0
      }
      const dstP = pntStart + i * SOA_PAINT_STRIDE, srcP = i * SOA_PAINT_STRIDE
      for (let k = 0; k < SOA_PAINT_STRIDE; k++) payload[dstP + k] = sharedPaintWords[srcP + k]
    }
    for (let k = 0; k < eCount; k++) payload[expStart + k] = rustOut[k] >>> 0

    stage2 = {
      payload, rustOutIndices: Uint16Array.from(rustOut), rustOutPos, jsNodeIndices: Uint16Array.from(jsNodes),
      elidedCount, parentChildTemplateIndices, isElided: isElidable, registeredIds: new WeakMap(), scratchOut: new Uint32Array(eCount),
    }
  }

  return { baseSpecs, paddings, sizeLimits, layoutProtocols, isContainers, paintsOnMount, fastPath, caps, sharedBlockB, stage2 }
}

function initHostNode(
  tree: FineTree, kind: HostKind, rawProps: Record<string, unknown> | undefined,
  overlay: ReturnType<typeof currentOverlay>, scope: ReturnType<typeof themeScopeOf>, staticCap?: number,
): HostNode {
  const props: Record<string, unknown> = rawProps ? unpackHostClassProps(rawProps, isTextHost(kind)) : {}
  const scrollKind = kind === "scroll"
  let bridged: Record<string, unknown> | undefined
  if (scrollKind) {
    for (const key of scrollOnlyKeys) {
      if (key in props) {
        ;(bridged ??= {})[key] = props[key]
        props[key] = undefined
      }
    }
  }
  const spec = createSpec(kind, props)
  const node = createHostNode(spec, overlay, scope, (staticCap ?? 0) | capOfHostSpec(spec))
  if (kind === "rect" || kind === "paragraph") {
    const policy = currentResourcePolicy()
    if (policy) bindResourcePolicy(node, policy)
  }
  if (tree.viewportMountOwner && tree.viewportMountOwner.overlay === overlay) node.owner = tree.viewportMountOwner
  if (spec.props.transition !== undefined || spec.props.transform !== undefined || typeof spec.props.opacity === "object" ||
      spec.props.layoutTransition !== undefined || spec.props.layoutId !== undefined) tree.syncTransition(node, spec.props)
  if (scrollKind && bridged) {
    if (bridged.onScroll !== undefined) setScrollCallback(tree, node, "onScroll", bridged.onScroll)
    if (bridged.onScrollX !== undefined) setScrollCallback(tree, node, "onScrollX", bridged.onScrollX)
    if (bridged.offset !== undefined) setScrollOffset(tree, node, "offset", bridged.offset)
    if (bridged.offsetX !== undefined) setScrollOffset(tree, node, "offsetX", bridged.offsetX)
  }
  if (spec.kind === "rect" && (spec.props.measureWidth || spec.props.measureHeight)) syncRectMeasurement(tree, node, spec.props)
  if (spec.kind === "paragraph" && spec.props.measureInsetLeft) syncMeasurement(tree, node, true)
  if ((spec.kind === "layout" || spec.kind === "scroll") && spec.props.layout) ensureCustomLayout(tree, node)
  if ((spec.kind !== "spacer" && !isContainer(spec)) || (isContainer(spec) && containerPaints(spec))) tree.dirtyPaint.add(node)
  if ("windowDragRegion" in spec.props && (spec.props as { windowDragRegion?: boolean }).windowDragRegion) tree.dirtyDragRegions.add(node)
  return node
}

/**
 * Create a HostNode directly (called by compiled JSX and internal engine tests). The node adopts `rawProps` as its
 * prop store, so callers pass a fresh object.
 */
export function createHost(kind: HostKind, rawProps?: Record<string, unknown>, staticCap?: number): HostNode {
  const tree = currentTree()
  return initHostNode(tree, kind, rawProps, currentOverlay(), themeScopeOf(), staticCap)
}

function attachTemplateNode(
  i: number,
  nodes: (HostNode | undefined)[],
  rt: TemplateRuntimeCache,
  template: CompiledSubtreeTemplate,
  tree: FineTree,
  overlay: ReturnType<typeof currentOverlay>,
  scope: ReturnType<typeof themeScopeOf>,
  viewportOwner: HostNode | undefined,
  policy: ResourcePolicy | undefined,
): HostNode {
  let node: HostNode
  if (rt.fastPath[i] === 1) {
    node = createFastHostNode(
      rt.baseSpecs[i], overlay, scope, rt.isContainers[i] === 1, rt.layoutProtocols[i],
      rt.paddings[i], rt.sizeLimits[i], true, rt.sharedBlockB[i], rt.caps[i],
    )
    // Props such as `draw` can still be bound to a templated node later.
    if (policy) bindResourcePolicy(node, policy)
    if (viewportOwner) node.owner = viewportOwner
    if (rt.paintsOnMount[i] === 1) tree.dirtyPaint.add(node)
  } else {
    node = initHostNode(tree, SOA_TO_HOST_KIND[template.kinds[i]]!, cloneStaticProps(template.staticProps[i]), overlay, scope, rt.caps[i])
  }
  nodes[i] = node
  const pIdx = template.parentIndices[i]
  if (pIdx >= 0) {
    const parent = nodes[pIdx]!
    node.owner = parent
    if (parent.children === emptyChildren) {
      const arr = [node]
      parent.children = arr
      parent.layoutChildren = arr
    } else {
      parent.children.push(node)
      if (parent.layoutChildren !== parent.children) parent.layoutChildren.push(node)
    }
  }
  return node
}

function collectExposed(exposedIndices: readonly number[] | Uint16Array, nodes: readonly (HostNode | undefined)[]): HostNode[] {
  const exposed: HostNode[] = new Array(exposedIndices.length)
  for (let i = 0; i < exposedIndices.length; i++) exposed[i] = nodes[exposedIndices[i]]!
  return exposed
}

/**
 * Instantiate a pre-compiled static host subtree template in one tight loop.
 * Uses pre-baked COW template specs (`zero prop/style/spec/padding/limit cloning` for static nodes),
 * attaches pre-baked `SharedSceneBackend` Block B slices, links parent/child chains directly without
 * per-node `append()`, and returns only the exposed `HostNode` array.
 */
export function instantiateTemplate(template: CompiledSubtreeTemplate): HostNode[] {
  const tree = currentTree(), overlay = currentOverlay(), scope = themeScopeOf(), policy = currentResourcePolicy()
  const viewportOwner = tree.viewportMountOwner?.overlay === overlay ? tree.viewportMountOwner : undefined
  const rt = (template._rt as TemplateRuntimeCache | undefined) ?? (template._rt = buildTemplateRuntimeCache(template))
  const count = template.nodeCount, { stage2 } = rt
  const backend = tree.sharedBackend

  if (stage2 && !viewportOwner && backend && !backend.disposed && backend.registerTemplate && backend.instantiateTemplate) {
    const sparseNodes: (HostNode | undefined)[] = new Array(count)
    const jsIndices = stage2.jsNodeIndices
    for (let k = 0; k < jsIndices.length; k++) {
      attachTemplateNode(jsIndices[k], sparseNodes, rt, template, tree, overlay, scope, undefined, policy)
    }
    const st2Instance: RustTemplateStage2Instance = { plan: stage2, nodesByTplIndex: sparseNodes }
    const cutover = tree.sharedCutover
    if (hydrateStage2TemplateInstance(st2Instance, backend, () => {
      // Invariant I-H1: Flush deferred frees before allocating template handles so Rust recycles freed slots.
      if (cutover && cutover.cmd.length > 0) cutover.flushCommands(backend)
    })) {
      templateCloneStats.elidedJsNodes += stage2.elidedCount
      const rootNode = sparseNodes[0]!
      rootNode.templateStage2 = st2Instance
      if (getOwner()) {
        onCleanup(() => {
          if (!rootNode.sharedHandle) return
          let top: HostNode = rootNode
          while (top.owner?.kind === "host") top = top.owner
          if (top === tree.root || (top.overlay !== undefined && top === top.overlay.root)) return
          const h = rootNode.sharedHandle, b = rootNode.sharedBackend
          for (let k = 0; k < jsIndices.length; k++) unbindHostShared(sparseNodes[jsIndices[k]]!, false)
          clearStage2TemplateBindings(rootNode)
          const cut = tree.sharedCutover
          if (cut && b === tree.sharedBackend && b && !b.disposed) cut.cmd.freeSubtree(h)
          else if (b && !b.disposed) (b.freeSubtree ? b.freeSubtree(h) : b.freeNode(h))
        })
      }
      return collectExposed(template.exposedIndices, sparseNodes)
    }
    for (let k = 0; k < jsIndices.length; k++) tree.dirtyPaint.delete(sparseNodes[jsIndices[k]]!)
  }

  templateCloneStats.jsFallbackInstantiations++
  const nodes: (HostNode | undefined)[] = new Array(count)
  for (let i = 0; i < count; i++) attachTemplateNode(i, nodes, rt, template, tree, overlay, scope, viewportOwner, policy)
  return collectExposed(template.exposedIndices, nodes)
}

// ---------------------------------------------------------------------------
// Fine-grained prop and style mutation (key sets live in host-prop-effects.ts)
// ---------------------------------------------------------------------------

function ensureCustomLayout(tree: FineTree, node: HostNode): CustomLayoutState {
  const state = node.customLayout ??= new CustomLayoutState(
    () => tree.invalidateLayout(node),
    fn => tree.withViewportMount(node, fn),
  )
  if (node.spec.kind === "layout" || node.spec.kind === "scroll") {
    state.attachWindow(node.spec.props.windowRef)
  }
  return state
}

/** A write replaces one input to the same projection used by createSpec. Compare
 * the old and new materializations, so a source-only change needs no layout. */
function setTextProp(
  node: HostNode, tree: FineTree, action: "content" | "metrics" | "richMetrics" | "richPaint", key: string, value: unknown,
): void {
  const initial = node.spec as TextSpec
  let source = initial.textSource
  if (action === "content") {
    source = key === "runs" && value !== undefined ? value as TextSpec["textSource"] : textFromChildren(value)
    if (source === initial.textSource) return
  } else {
    if (key === "maxLines") validateMaxLines(value)
    if (Object.is((node.spec.props as Record<string, unknown>)[key], value)) return
  }

  if (node.cowProps) cloneCowSpec(node)
  const spec = node.spec as TextSpec
  const oldText = spec.kind === "text" ? spec.props.text : undefined
  const oldRuns = spec.props.runs
  if (action !== "content") {
    const props = node.spec.props as Record<string, unknown>
    const old = props[key]
    props[key] = value
    if (action === "metrics") {
      // Preserve the declared constraint, even when it denotes the implicit limit.
      const fallback = key === "maxLines" ? Infinity : key === "lineHeight" ? 20 : undefined
      if ((old ?? fallback) !== (value ?? fallback)) tree.markTextDirty(node)
      return
    }
    normalizeTextProps(spec.declaration, spec.props)
    if (Object.is(old, props[key])) return
    if (key === "measureInsetLeft") syncMeasurement(tree, node, Boolean(value))
  }

  const next = node.spec = projectText(spec.declaration, source, spec.props, spec)
  if (spec.kind !== next.kind) {
    widenHostCapability(node, capOfHostKind(next.kind))
    node.textCache = undefined
    node.paragraphCache = undefined
    node.paragraphInset = undefined
    tree.sharedCutover?.onTextKindProjection(node, spec.kind, next.kind)
    tree.markTextDirty(node)
    tree.markAccessibilityDirty(node)
    return
  }
  if (next.kind === "text" && oldText === next.props.text) return
  if (action === "richPaint") return tree.markPaintDirty(node)
  if (action === "richMetrics") return tree.markTextDirty(node)
  if (next.kind === "paragraph" && oldRuns) {
    const runs = next.props.runs
    const sameMetrics = equalRunMetrics(oldRuns, runs)
    if (sameMetrics && runs.every((run, index) => {
      const old = oldRuns[index]
      return run.color === old.color && run.href === old.href && run.underline === old.underline && run.strikethrough === old.strikethrough
    })) return
    // Links contribute to the pointer mask independently of text measurement.
    if (sameMetrics || (next.props.selectable === false &&
        oldRuns.some(run => run.href) !== runs.some(run => run.href))) tree.markPaintDirty(node)
    if (sameMetrics) return tree.markAccessibilityDirty(node)
  }
  tree.markAccessibilityDirty(node)
  tree.markTextDirty(node)
}

/** Mutate a single property on an existing HostNode and mark only the affected engine channels dirty. */
export function setHostProp(node: HostNode, key: string, value: unknown, tree: FineTree = currentTree()): void {
  const initialSpec = node.spec
  const initialProps = initialSpec.props as Record<string, unknown>

  const action = hostPropAction(initialSpec.kind, key)
  if (value !== undefined && action !== "ignore" && action !== "expand" && action !== "style") {
    widenHostCapability(node, capOfPropWrite(initialSpec.kind, key, value))
  }
  switch (action) {
    case "scroll":
      if (node.cowProps) cloneCowSpec(node)
      if (key === "offset" || key === "offsetX") return setScrollOffset(tree, node, key, value)
      return setScrollCallback(tree, node, key as "onScroll" | "onScrollX", value)
    case "customLayout": {
      if (Object.is(initialProps.layout, value)) return
      if (node.cowProps) cloneCowSpec(node)
      const s = node.spec
      ;(s.props as Record<string, unknown>).layout = value
      node.layoutProtocol = layoutProtocolOf(s)
      node.customLayout?.dispose()
      node.customLayout = undefined
      if (value) ensureCustomLayout(tree, node)
      node.templateBlockB = undefined
      tree.invalidateLayout(node)
      return
    }
    case "windowRef":
      if (Object.is(initialProps.windowRef, value)) return
      if (node.cowProps) cloneCowSpec(node)
      ;(node.spec.props as Record<string, unknown>).windowRef = value
      if (node.customLayout) {
        node.customLayout.attachWindow(value as LayoutWindowHandle | undefined)
        if (node.customLayout.committedWindow) node.customLayout.publishWindow(node.customLayout.committedWindow)
      }
      return
    case "expand": {
      const unpacked = unpackClassValue(value, isTextHost(initialSpec.kind))
      for (const field of Object.keys(unpacked)) setHostProp(node, field, unpacked[field], tree)
      return
    }
    case "content": case "metrics": case "richMetrics": case "richPaint":
      return setTextProp(node, tree, action, key, value)
    case "ignore": return
    case "style": return updateStyle(tree, node, value as RectStyle | undefined)
  }
  if (Object.is(initialProps[key], value)) return
  if (initialSpec.kind === "scroll" && viewportLayoutOf(node)?.setInput?.(key, value)) return

  if (initialSpec.kind === "grid-cell" && (key === "columnSpan" || key === "rowSpan")) validateGridSpan(value)
  if (node.cowProps) cloneCowSpec(node)
  const spec = node.spec
  const props = spec.props as Record<string, unknown>
  const previous = props[key]
  const paintsBefore = isContainer(spec) && mayFlipPaint(action) ? containerPaints(spec) : undefined
  props[key] = value

  if (action === "presentation" || action === "transition") {
    if (key === "transition") {
      node.templateBlockB = undefined
      branchAppliedTransition.delete(node)
    }
    tree.syncTransition(node, spec.props, true, key === "transform" && hasNodeLaidOut(node))
    if (key === "transform") {
      tree.sharedCutover?.markPaintDirty(node)
      tree.requestWake()
    }
    if (key === "transition") {
      if (!equalColorTransition(previous as ViewTransitionProp | undefined, value as ViewTransitionProp | undefined)) {
        tree.markPaintDirty(node)
      }
      if (isContainer(spec) && paintsBefore !== undefined && paintsBefore !== containerPaints(spec)) {
        tree.markPaintScopeDirty(node.overlay)
      }
    }
    return
  }

  const existingCutover = tree.sharedCutover
  const container = isContainer(spec)
  const flipped = () => container && paintsBefore !== undefined && paintsBefore !== containerPaints(spec)

  switch (action) {
    case "drag":
      if (!node.overlay && Boolean(previous) !== Boolean(value)) {
        tree.markDragRegionDirty(node); tree.sharedCutover?.markPaintDirty(node)
      }
      return
    case "measure":
      if (spec.kind === "rect") {
        node.templateBlockB = undefined
        syncRectMeasurement(tree, node, spec.props)
        if ((spec.props.width === undefined && key === "measureWidth") || (spec.props.height === undefined && key === "measureHeight")) {
          tree.invalidateLayout(node)
        }
      }
      return
    case "opacity": {
      if (node.transition || typeof value === "object" || spec.props.transition !== undefined) {
        tree.syncTransition(node, spec.props, true, hasNodeLaidOut(node))
      }
      const opCut = tree.sharedCutover
      if (!node.transition && queueDirectWriteOpacity(node, opCut, value)) { tree.requestWake(); return }
      opCut?.markPaintDirty(node)
      if (node.transition?.tracksOpacity) return
      if (((previous ?? 1) === 1) !== ((value ?? 1) === 1)) tree.markPaintScopeDirty(node.overlay)
      else if ((value ?? 1) !== 1) tree.markPresentationDirty(node)
      else if (opCut?.existingScopeFor(node.overlay)?.paintSynced) tree.requestWake()
      return
    }
    case "zIndex":
      if (resolvedZIndex(previous, spec.props.sticky) !== resolvedZIndex(value, spec.props.sticky)) {
        tree.markPaintScopeDirty(node.overlay); tree.sharedCutover?.markPaintDirty(node)
      }
      return
    case "scope":
      tree.markPaintScopeDirty(node.overlay); tree.sharedCutover?.markPaintDirty(node)
      if (key === "visibility") tree.sharedCutover?.directInteraction?.invalidateDirectFocusOrder()
      return
    case "input":
    case "scopedInput": {
      if (action === "scopedInput" && (previous === undefined) !== (value === undefined)) tree.markPaintScopeDirty(node.overlay)
      publishHostInput(node, key as HostInput)
      const inpCut = tree.sharedCutover, wasSynced = Boolean(inpCut?.existingScopeFor(node.overlay)?.paintSynced)
      inpCut?.markPaintDirty(node)
      if (wasSynced) tree.requestWake()
      return
    }
    case "hoverGroup":
      tree.markPaintScopeDirty(node.overlay)
      if (flipped()) tree.markPaintDirty(node)
      return
    case "group":
      if (!previous || !value || !equalFields(previous, value, equalStyleField)) { tree.markPaintScopeDirty(node.overlay); tree.markPaintDirty(node) }
      return
    case "anchor":
      tree.markPaintScopeDirty(node.overlay); tree.sharedCutover?.markPaintDirty(node); tree.markOverlaysDirty()
      return
    case "accessibility":
      tree.markAccessibilityDirty(node); tree.sharedCutover?.markPaintDirty(node)
      if (viewStatesOf(spec)?.disabled || ("hoverGroup" in spec.props && spec.props.hoverGroup !== undefined)) {
        tree.markPaintDirty(node)
        if (hasStatePresentation(spec)) tree.markPaintScopeDirty(node.overlay)
      }
      if (flipped()) tree.markPaintScopeDirty(node.overlay)
      return
    case "interact":
      if (Boolean(previous) !== Boolean(value) || !tree.refreshInteract(node)) tree.markPaintDirty(node)
      if (flipped()) tree.markPaintScopeDirty(node.overlay)
      return
    case "listener":
      if (key === "cursor" ? previous !== value : Boolean(previous) !== Boolean(value)) tree.markPaintDirty(node)
      if (flipped()) tree.markPaintScopeDirty(node.overlay)
      return
    case "focus":
      if (key === "focusRef" || previous === undefined || value === undefined) tree.markPaintDirty(node)
      if (flipped()) tree.markPaintScopeDirty(node.overlay)
      return
    case "paint": tree.markPaintDirty(node); return
    case "size":
    case "limit": {
      node.templateBlockB = undefined
      if (action === "size" && spec.kind === "rect" && (spec.props.measureWidth || spec.props.measureHeight)) syncRectMeasurement(tree, node, spec.props)
      const property = key as "width" | "height" | SizeLimit
      tree.layoutValues.remove(node, property)
      if (action === "limit") node.sizeLimits = hasSizeLimits(spec.props) ? createSizeLimits(spec.props) : undefined
      tree.markSizeDirty(node, property, tryDirectWriteSharedLayoutProp(node, property, value, existingCutover))
      return
    }
    case "padding": {
      if (!container) return
      const next = resolvePadding(spec.props), current = node.padding
      if (next.left === current.left && next.top === current.top && next.horizontal === current.horizontal && next.vertical === current.vertical) return
      node.padding = next; node.templateBlockB = undefined
      tree.invalidateLayout(node, tryDirectWriteSharedLayoutProp(node, "padding", next, existingCutover))
      return
    }
    case "layout":
      node.templateBlockB = undefined
      if (key === "basis") tree.layoutValues.remove(node, "basis")
      if (key === "clip" || key === "overflow") { existingCutover?.markPaintDirty(node); tree.markPresentationDirty(node) }
      tree.invalidateLayout(node, tryDirectWriteSharedLayoutProp(node, key, value, existingCutover))
      return
    case "store": return
    default: action satisfies never
  }
}

const stateStyleKeys = new Set(["hover", "pressed", "active", "focused", "focus", "focusVisible", "disabled"])

/** These style features change the structure of a paint scope even when its host already paints. */
function styleShape(style: RectStyle | undefined): number {
  if (!style) return 0
  const hasShadow = Boolean(style.shadow && (!Array.isArray(style.shadow) || style.shadow.length > 0))
  return Number(hasShadow) | (Number(Boolean(style.backdropEffect)) << 1) |
    (Number(Boolean(style.hover)) << 2) | (Number(Boolean(style.pressed || style.active)) << 3)
}

function updateStyle(tree: FineTree, node: HostNode, value: unknown, field?: string): void {
  const initialProps = node.spec.props as { style?: RectStyle }
  const previous = initialProps.style
  const fields = previous as Record<string, unknown> | undefined
  if (field === undefined) {
    const next = value as RectStyle | undefined
    if (previous === next) return
    if (previous && next &&
        (Object.is(previous.fill, next.fill) || (typeof previous.fill === "object" && typeof next.fill === "object")) &&
        equalFields(previous, next, equalStyleField)) {
      if (!node.cowProps) initialProps.style = next
      return
    }
  } else if (Object.is(fields?.[field], value)) return

  if (node.cowProps) cloneCowSpec(node)
  const spec = node.spec
  const props = spec.props as { style?: RectStyle }
  const container = isContainer(spec)
  const painted = container && containerPaints(spec)
  const shape = styleShape(previous)
  const backdrop = previous?.backdropEffect
  const radius = previous?.radius
  const stateChange = field === undefined || stateStyleKeys.has(field)
  const presentation = stateChange && hasStatePresentation(spec)
  const previousFont = isTextHost(spec.kind) ? (previous as { font?: string } | undefined)?.font : undefined
  if (field === undefined) {
    widenHostCapability(node, capOfStyleObject(value))
    props.style = value as RectStyle | undefined
  } else {
    widenHostCapability(node, capOfStyleValue(field, value))
    ;((props.style ??= {}) as Record<string, unknown>)[field] = value
  }
  const next = props.style
  if (isTextHost(spec.kind) && previousFont !== (next as { font?: string } | undefined)?.font) {
    node.textCache = undefined
    node.paragraphCache = undefined
    tree.invalidateLayout(node)
  }
  if (stateChange && (presentation || hasStatePresentation(spec))) {
    tree.syncTransition(node, spec.props)
    tree.markPaintScopeDirty(node.overlay)
  } else if (shape !== styleShape(next) || backdrop !== next?.backdropEffect ||
      (container && (radius !== next?.radius || painted !== containerPaints(spec)))) {
    tree.markPaintScopeDirty(node.overlay)
  } else if (field === "fill" && !container && tryDirectWriteHotFill(node, tree.sharedCutover, value)) {
    tree.requestWake()
    return
  }
  tree.markPaintDirty(node)
}

/** Compiler-generated style field bindings update the existing object in place. */
export function setHostStyle(node: HostNode, field: string, value: unknown, tree: FineTree = currentTree()): void {
  updateStyle(tree, node, value, field)
}

function setBoxFillSlot(node: HostNode, value: unknown, tree: FineTree): void {
  const initialStyle = (node.spec.props as { style?: RectStyle }).style
  if (Object.is(initialStyle?.fill, value)) return
  if (node.cowProps) cloneCowSpec(node)
  const spec = node.spec
  const container = isContainer(spec)
  const painted = container && containerPaints(spec)
  const props = spec.props as { style?: RectStyle }
  widenHostCapability(node, capOfStyleValue("fill", value))
  ;(props.style ??= {}).fill = value as RectStyle["fill"]
  if (container && painted !== containerPaints(spec)) {
    tree.markPaintScopeDirty(node.overlay)
  } else if (!container && tryDirectWriteHotFill(node, tree.sharedCutover, value)) {
    tree.requestWake()
    return
  }
  tree.markPaintDirty(node)
}

function setBoxRadiusSlot(node: HostNode, value: unknown, tree: FineTree): void {
  const initialStyle = (node.spec.props as { style?: RectStyle }).style
  if (Object.is(initialStyle?.radius, value)) return
  if (node.cowProps) cloneCowSpec(node)
  const spec = node.spec
  const container = isContainer(spec)
  const props = spec.props as { style?: RectStyle }
  widenHostCapability(node, capOfStyleValue("radius", value))
  ;(props.style ??= {}).radius = value as RectStyle["radius"]
  if (container) tree.markPaintScopeDirty(node.overlay)
  tree.markPaintDirty(node)
}

function setOpacitySlot(node: HostNode, value: unknown, tree: FineTree): void {
  const initialProps = node.spec.props as { opacity?: unknown }
  if (Object.is(initialProps.opacity, value)) return
  if (value !== undefined) widenHostCapability(node, CAP_PRESENTATION)
  if (node.cowProps) cloneCowSpec(node)
  const spec = node.spec
  const props = spec.props as Record<string, unknown>
  const previous = props.opacity
  props.opacity = value
  if (node.transition || typeof value === "object" || spec.props.transition !== undefined) {
    tree.syncTransition(node, spec.props, true, hasNodeLaidOut(node))
  }
  const opCut = tree.sharedCutover
  if (!node.transition && queueDirectWriteOpacity(node, opCut, value)) { tree.requestWake(); return }
  opCut?.markPaintDirty(node)
  if (node.transition?.tracksOpacity) return
  if (((previous ?? 1) === 1) !== ((value ?? 1) === 1)) tree.markPaintScopeDirty(node.overlay)
  else if ((value ?? 1) !== 1) tree.markPresentationDirty(node)
  else if (opCut?.existingScopeFor(node.overlay)?.paintSynced) tree.requestWake()
}

function setSizeSlot(node: HostNode, key: "width" | "height", value: unknown, tree: FineTree): void {
  const initialProps = node.spec.props as Record<string, unknown>
  if (Object.is(initialProps[key], value)) return
  if (node.spec.kind === "scroll" && viewportLayoutOf(node)?.setInput?.(key, value)) return
  if (node.cowProps) cloneCowSpec(node)
  const spec = node.spec
  ;(spec.props as Record<string, unknown>)[key] = value
  node.templateBlockB = undefined
  if (spec.kind === "rect" && (spec.props.measureWidth || spec.props.measureHeight)) syncRectMeasurement(tree, node, spec.props)
  tree.layoutValues.remove(node, key)
  tree.markSizeDirty(node, key, tryDirectWriteSharedLayoutProp(node, key, value, tree.sharedCutover))
}

function setLayoutScalarSlot(node: HostNode, key: "gap" | "grow" | "shrink", value: unknown, tree: FineTree): void {
  const initialProps = node.spec.props as Record<string, unknown>
  if (Object.is(initialProps[key], value)) return
  if (node.spec.kind === "scroll" && viewportLayoutOf(node)?.setInput?.(key, value)) return
  if (node.cowProps) cloneCowSpec(node)
  ;(node.spec.props as Record<string, unknown>)[key] = value
  node.templateBlockB = undefined
  tree.invalidateLayout(node, tryDirectWriteSharedLayoutProp(node, key, value, tree.sharedCutover))
}

function setPaddingSlot(node: HostNode, value: unknown, tree: FineTree): void {
  const initialProps = node.spec.props as Record<string, unknown>
  if (Object.is(initialProps.padding, value)) return
  if (node.spec.kind === "scroll" && viewportLayoutOf(node)?.setInput?.("padding", value)) return
  if (node.cowProps) cloneCowSpec(node)
  const spec = node.spec
  ;(spec.props as Record<string, unknown>).padding = value
  if (!isContainer(spec)) return
  const next = resolvePadding(spec.props), current = node.padding
  if (next.left === current.left && next.top === current.top && next.horizontal === current.horizontal && next.vertical === current.vertical) return
  node.padding = next
  node.templateBlockB = undefined
  tree.invalidateLayout(node, tryDirectWriteSharedLayoutProp(node, "padding", next, tree.sharedCutover))
}

/**
 * Zero-string-dispatch integer-slot host setter for the 12 highest-frequency prop/style slots (Phase C5).
 */
export function setSlot(node: HostNode, slot: number, value: unknown, tree: FineTree = currentTree()): void {
  switch (slot) {
    case PROP_SLOT_TEXT:
      setTextProp(node, tree, "content", "text", value)
      return
    case PROP_SLOT_RUNS:
      if (value !== undefined) widenHostCapability(node, CAP_CLICK | CAP_PRESENTATION)
      setTextProp(node, tree, "content", "runs", value)
      return
    case PROP_SLOT_TEXT_COLOR: {
      const props = node.spec.props as { color?: unknown }
      if (Object.is(props.color, value)) return
      if (node.cowProps) cloneCowSpec(node)
      ;(node.spec.props as { color?: unknown }).color = value
      tree.markPaintDirty(node)
      return
    }
    case PROP_SLOT_FILL:
      setBoxFillSlot(node, value, tree)
      return
    case PROP_SLOT_RADIUS:
      setBoxRadiusSlot(node, value, tree)
      return
    case PROP_SLOT_OPACITY:
      setOpacitySlot(node, value, tree)
      return
    case PROP_SLOT_WIDTH:
      setSizeSlot(node, "width", value, tree)
      return
    case PROP_SLOT_HEIGHT:
      setSizeSlot(node, "height", value, tree)
      return
    case PROP_SLOT_GAP:
      setLayoutScalarSlot(node, "gap", value, tree)
      return
    case PROP_SLOT_GROW:
      setLayoutScalarSlot(node, "grow", value, tree)
      return
    case PROP_SLOT_SHRINK:
      setLayoutScalarSlot(node, "shrink", value, tree)
      return
    case PROP_SLOT_PADDING:
      setPaddingSlot(node, value, tree)
      return
  }
}

/** Bind a reactive getter to an integer host prop/style slot (zero-string-dispatch, zero-dep-eliding). */
export function bindSlot(node: HostNode, slot: number, getter: Accessor<unknown>): void {
  const tree = currentTree()
  const probe = beginBindingProbe()
  if (!probe) return
  try {
    setSlot(node, slot, getter(), tree)
  } catch (error) {
    if (!failBindingProbe(probe, error, () => setSlot(node, slot, getter(), tree))) throw error
    return
  }
  if (needsBindingPromotion(probe)) {
    promoteBindingProbe(probe, () => setSlot(node, slot, getter(), tree))
  }
}

/**
 * Zero-allocation scalar padding edge updater (`padding={{ top, right, bottom, left }}`).
 * Reuses a node-private mutable edge object after initial setup instead of allocating `{ ... }` per tick.
 */
export function setPaddingEdges(
  node: HostNode,
  top: number | undefined,
  right: number | undefined,
  bottom: number | undefined,
  left: number | undefined,
  tree: FineTree = currentTree(),
): void {
  const initialProps = node.spec.props as ContainerProps & { padding?: { top?: number; right?: number; bottom?: number; left?: number } }
  const prevPad = initialProps.padding
  if (prevPad && typeof prevPad === "object" &&
      Object.is(prevPad.top, top) && Object.is(prevPad.right, right) &&
      Object.is(prevPad.bottom, bottom) && Object.is(prevPad.left, left)) {
    return
  }
  if (node.cowProps) cloneCowSpec(node)
  const spec = node.spec
  const props = spec.props as ContainerProps & { padding?: { top?: number; right?: number; bottom?: number; left?: number } }
  let edges = typeof props.padding === "object" && props.padding !== null ? props.padding : undefined
  if (!edges) {
    edges = {}
    props.padding = edges
  }
  if (top !== undefined || "top" in edges) edges.top = top
  if (right !== undefined || "right" in edges) edges.right = right
  if (bottom !== undefined || "bottom" in edges) edges.bottom = bottom
  if (left !== undefined || "left" in edges) edges.left = left
  if (!isContainer(spec)) return
  const x = props.paddingX ?? 0
  const y = props.paddingY ?? 0
  const l = dimension(left ?? x)
  const t = dimension(top ?? y)
  const h = l + dimension(right ?? x)
  const v = t + dimension(bottom ?? y)
  const cur = node.padding
  if (l === cur.left && t === cur.top && h === cur.horizontal && v === cur.vertical) return
  const next: ContentPadding = { left: l, top: t, horizontal: h, vertical: v }
  node.padding = next
  node.templateBlockB = undefined
  tree.invalidateLayout(node, tryDirectWriteSharedLayoutProp(node, "padding", next, tree.sharedCutover))
}

const BORDER_EDGE_KEYS = ["border", "borderTop", "borderRight", "borderBottom", "borderLeft"] as const

/**
 * Zero-allocation scalar border edge updater (`style={{ borderBottom: { width, color } }}`).
 */
export function setBorderEdge(
  node: HostNode,
  edgeId: number,
  width: number | undefined,
  color: unknown,
  tree: FineTree = currentTree(),
): void {
  const key = BORDER_EDGE_KEYS[edgeId]!
  const prevStyle = (node.spec.props as { style?: RectStyle }).style
  const prevEdge = prevStyle?.[key]
  if (prevEdge && Object.is(prevEdge.width, width) && Object.is(prevEdge.color, color)) return
  if (node.cowProps) cloneCowSpec(node)
  const spec = node.spec
  const container = isContainer(spec)
  const painted = container && containerPaints(spec)
  const props = spec.props as { style?: RectStyle }
  if (edgeId !== 0) widenHostCapability(node, CAP_COLD_PAINT)
  const style = (props.style ??= {})
  let edge = style[key] as { width?: number; color?: unknown } | undefined
  if (!edge) {
    edge = {}
    style[key] = edge as never
  }
  if (width !== undefined || "width" in edge) edge.width = width
  if (color !== undefined || "color" in edge) edge.color = color
  if (container && painted !== containerPaints(spec)) tree.markPaintScopeDirty(node.overlay)
  tree.markPaintDirty(node)
}

const STATE_STYLE_KEYS = ["hover", "pressed", "active", "focused", "focus", "focusVisible", "disabled"] as const

/**
 * Zero-allocation scalar state-style updater (`style={{ hover: { fill, opacity, color } }}`).
 */
export function setStateStyle(
  node: HostNode,
  stateId: number,
  fill: unknown,
  opacity: number | undefined,
  color: unknown,
  tree: FineTree = currentTree(),
): void {
  const key = STATE_STYLE_KEYS[stateId]!
  const prevStyle = (node.spec.props as { style?: RectStyle }).style
  const prevState = prevStyle?.[key]
  if (prevState && Object.is(prevState.fill, fill) && Object.is(prevState.opacity, opacity) && Object.is(prevState.color, color)) {
    return
  }
  if (node.cowProps) cloneCowSpec(node)
  const spec = node.spec
  const container = isContainer(spec)
  const painted = container && containerPaints(spec)
  const shape = styleShape(prevStyle)
  const presentation = hasStatePresentation(spec)
  const props = spec.props as { style?: RectStyle }
  widenHostCapability(node, CAP_HOVER | CAP_COLD_PAINT | CAP_PRESENTATION)
  const style = (props.style ??= {})
  let state = style[key] as { fill?: unknown; opacity?: number; color?: unknown } | undefined
  if (!state) {
    state = {}
    style[key] = state as never
  }
  if (fill !== undefined || "fill" in state) state.fill = fill
  if (opacity !== undefined || "opacity" in state) state.opacity = opacity
  if (color !== undefined || "color" in state) state.color = color
  if (presentation || hasStatePresentation(spec)) {
    tree.syncTransition(node, spec.props)
    tree.markPaintScopeDirty(node.overlay)
  } else if (shape !== styleShape(style) || (container && painted !== containerPaints(spec))) {
    tree.markPaintScopeDirty(node.overlay)
  }
  tree.markPaintDirty(node)
}

/**
 * Zero-allocation 4-corner radius updater (`style={{ radius: { topLeft, topRight, bottomRight, bottomLeft } }}`).
 */
export function setCornerRadius(
  node: HostNode,
  topLeft: number | undefined,
  topRight: number | undefined,
  bottomRight: number | undefined,
  bottomLeft: number | undefined,
  tree: FineTree = currentTree(),
): void {
  const prevStyle = (node.spec.props as { style?: RectStyle }).style
  const prevRad = prevStyle?.radius
  if (prevRad && typeof prevRad === "object" &&
      Object.is(prevRad.topLeft, topLeft) && Object.is(prevRad.topRight, topRight) &&
      Object.is(prevRad.bottomRight, bottomRight) && Object.is(prevRad.bottomLeft, bottomLeft)) {
    return
  }
  if (node.cowProps) cloneCowSpec(node)
  const spec = node.spec
  const container = isContainer(spec)
  const props = spec.props as { style?: RectStyle }
  widenHostCapability(node, CAP_COLD_PAINT)
  const style = (props.style ??= {})
  let rad = typeof style.radius === "object" && style.radius !== null
    ? style.radius as { topLeft?: number; topRight?: number; bottomRight?: number; bottomLeft?: number }
    : undefined
  if (!rad) {
    rad = {}
    style.radius = rad
  }
  if (topLeft !== undefined || "topLeft" in rad) rad.topLeft = topLeft
  if (topRight !== undefined || "topRight" in rad) rad.topRight = topRight
  if (bottomRight !== undefined || "bottomRight" in rad) rad.bottomRight = bottomRight
  if (bottomLeft !== undefined || "bottomLeft" in rad) rad.bottomLeft = bottomLeft
  if (container) tree.markPaintScopeDirty(node.overlay)
  tree.markPaintDirty(node)
}

/** Bind a reactive getter directly to a HostNode property via a zero-dep-eliding render binding. */
export function bindProp(node: HostNode, key: string, getter: Accessor<unknown>): void {
  const tree = currentTree()
  const probe = beginBindingProbe()
  if (!probe) return
  try {
    setHostProp(node, key, getter(), tree)
  } catch (error) {
    if (!failBindingProbe(probe, error, () => setHostProp(node, key, getter(), tree))) throw error
    return
  }
  if (needsBindingPromotion(probe)) {
    promoteBindingProbe(probe, () => setHostProp(node, key, getter(), tree))
  }
}

/** Bind a reactive getter directly to a single field of `node.spec.props.style` (zero-dep-eliding). */
export function bindStyle(node: HostNode, field: string, getter: Accessor<unknown>): void {
  const tree = currentTree()
  const probe = beginBindingProbe()
  if (!probe) return
  try {
    setHostStyle(node, field, getter(), tree)
  } catch (error) {
    if (!failBindingProbe(probe, error, () => setHostStyle(node, field, getter(), tree))) throw error
    return
  }
  if (needsBindingPromotion(probe)) {
    promoteBindingProbe(probe, () => setHostStyle(node, field, getter(), tree))
  }
}

/** Run a coalesced compiler-generated binding effect (zero-dep-eliding, captures `FineTree` once on mount). */
export function bindEffect(fn: (tree: FineTree) => void): void {
  const tree = currentTree()
  const probe = beginBindingProbe()
  if (!probe) return
  try {
    fn(tree)
  } catch (error) {
    if (!failBindingProbe(probe, error, () => fn(tree))) throw error
    return
  }
  if (needsBindingPromotion(probe)) {
    promoteBindingProbe(probe, () => fn(tree))
  }
}

const reservedProps = new Set(["key", "children"])
const keyProp = new Set(["key"])
export const textContentKeys: ReadonlySet<string> = new Set(["text", "children", "runs"])

type HostFactory = HostKind | ((seed: Record<string, unknown>) => HostNode)

function fromSeed(factory: HostFactory, seed: Record<string, unknown>): HostNode {
  return typeof factory === "function" ? factory(seed) : createHost(factory, seed)
}

/**
 * Zero-Proxy fast path for host elements with dynamic compiled Tailwind classes (`mergeTwHostProps` without user
 * `{...spread}`). Reads compiled Tailwind appearance props once per tick and diffs only those appearance keys,
 * preserving disjoint static and bound host properties without `mergeProps` / `Proxy` / `WeakMap` overhead.
 */
export function createTwHost(
  kind: HostKind,
  read: () => Record<string, unknown>,
  staticProps?: Record<string, unknown>,
): HostNode {
  const tree = currentTree()
  const owner = getOwner()
  let node: HostNode
  let prevKeyCount = 0
  createRenderEffect<Record<string, unknown>>(previous => {
    const values = read()
    if (previous) {
      if (values === previous) return values
      const vkeys = Object.keys(values)
      let matchedPrev = 0
      for (let i = 0; i < vkeys.length; i++) {
        const key = vkeys[i]
        const prevVal = previous[key]
        const nextVal = values[key]
        if (Object.hasOwn(previous, key)) matchedPrev++
        if (!Object.is(prevVal, nextVal)) setHostProp(node, key, nextVal, tree)
      }
      if (matchedPrev < prevKeyCount) {
        const pkeys = Object.keys(previous)
        for (let i = 0; i < pkeys.length; i++) {
          const key = pkeys[i]
          if (!Object.hasOwn(values, key)) setHostProp(node, key, undefined, tree)
        }
      }
      prevKeyCount = vkeys.length
    } else {
      const seed: Record<string, unknown> = {}
      if (staticProps) {
        const skeys = Object.keys(staticProps)
        for (let i = 0; i < skeys.length; i++) seed[skeys[i]] = staticProps[skeys[i]]
      }
      const vkeys = Object.keys(values)
      for (let i = 0; i < vkeys.length; i++) seed[vkeys[i]] = values[vkeys[i]]
      prevKeyCount = vkeys.length
      node = runWithOwner(owner, () => createHost(kind, seed))
    }
    return values
  })
  return node!
}

/** One observed snapshot seeds the host. Later snapshots update it, including keys added or removed. */
export function createSpreadHost(factory: HostFactory, props: object, skip?: ReadonlySet<string>): HostNode {
  const tree = currentTree()
  const owner = getOwner()
  const textHost = isTextHost(factory)
  const reserved = textHost ? keyProp : reservedProps
  const omit = skip ? new Set([...reserved, ...skip]) : reserved
  const ownsText = textHost && !omit.has("text")
  let node: HostNode
  createRenderEffect<Record<string, unknown>>(previous => {
    const rawValues = readPropsSnapshot(props, omit)
    const values = unpackHostClassProps(rawValues, textHost)
    if (ownsText) resolveTextInput(values)
    if (previous) {
      const vkeys = Object.keys(values)
      for (let i = 0; i < vkeys.length; i++) {
        const key = vkeys[i]
        const nextVal = values[key]
        if (!Object.is(previous[key], nextVal)) setHostProp(node, key, nextVal, tree)
      }
      const pkeys = Object.keys(previous)
      for (let i = 0; i < pkeys.length; i++) {
        const key = pkeys[i]
        // The new text or runs field already replaced the whole content.
        if (!Object.hasOwn(values, key) && !(ownsText && textContentKeys.has(key))) setHostProp(node, key, undefined, tree)
      }
    } else node = runWithOwner(owner, () => fromSeed(factory, { ...values }))
    return values
  })
  return node!
}

/** Plain inputs seed the host. Each getter's first observed value participates in that same seed. */
export function mountHost(factory: HostFactory, props: object, skip?: ReadonlySet<string>): HostNode {
  if (hasDynamicProps(props) || "class" in props || "className" in props || "classList" in props || "vars" in props) {
    const node = createSpreadHost(factory, props, skip)
    if (!isTextHost(factory) && !skip?.has("children")) insert(node, () => (props as { children?: Child }).children)
    return node
  }
  const tree = currentTree()
  const seed: Record<string, unknown> = {}
  let node: HostNode | undefined
  let children: Child
  let childrenGetter: (() => Child) | undefined
  for (const name of Object.getOwnPropertyNames(props)) {
    if (name === "key" || skip?.has(name)) continue
    const descriptor = Object.getOwnPropertyDescriptor(props, name)!
    const key = name === "children" && isTextHost(factory) ? "text" : name
    if (key === "children") {
      if (descriptor.get) childrenGetter = descriptor.get.bind(props) as () => Child
      else children = descriptor.value as Child
    } else if (descriptor.get) {
      const getter = descriptor.get
      createRenderEffect(() => {
        const raw = getter.call(props)
        const value = key === "text" && isTextHost(factory) ? textFromChildren(raw) : raw
        if (node) setHostProp(node, key, value, tree)
        else seed[key] = value
      })
    } else seed[key] = descriptor.value
  }
  node = fromSeed(factory, seed)
  if (childrenGetter) insert(node, childrenGetter)
  else if (children !== undefined) append(node, children)
  return node
}

function hostComponent<Props extends object>(kind: HostKind): (props: Props) => HostNode {
  return (props: Props) => mountHost(kind, props)
}

type Children = { children?: Child }

export const Col = hostComponent<ContainerProps>(hostPrimitives.Col)
export const Row = hostComponent<RowProps>(hostPrimitives.Row)
export const Layers = hostComponent<LayersProps>(hostPrimitives.Layers)
export const Grid = hostComponent<GridProps>(hostPrimitives.Grid)
export const GridCell = hostComponent<GridCellProps>(hostPrimitives.GridCell)
export function Layout<Result = void>(props: LayoutProps<Result>): HostNode {
  return mountHost(hostPrimitives.Layout, props)
}
export const Rect = hostComponent<RectProps & Children>(hostPrimitives.Rect)
export const Text = hostComponent<TextProps>(hostPrimitives.Text)
export const Paragraph = hostComponent<ParagraphProps>(hostPrimitives.Paragraph)
export const Spacer = hostComponent<SpacerProps>(hostPrimitives.Spacer)
export function ScrollView<Result = void>(props: ScrollViewProps<Result>): HostNode {
  return mountHost(hostPrimitives.ScrollView, props)
}
