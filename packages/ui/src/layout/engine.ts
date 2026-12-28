import { AnimationSampler, readNumberSource } from "../render/animation"
import {
  layoutOf, viewportLayoutOf, type LayoutAxis, type LayoutContext,
  type LayoutViewportInput,
} from "./protocol"
import {
  constrainSize, normalizeLayoutValue, reconcileLimits, sizeLimitKeys,
  type LayoutProperty, type LayoutValues, type StoredSizeLimits,
} from "./values"
import { CAP_LAID_OUT } from "../runtime/capability"
import { batch } from "../runtime/reactive"
import { createDefaultSharedSceneBackend } from "../runtime/scene-wasm"
import {
  isBuiltInRustContainer, runSharedSubtreeIdealWidth, runSharedSubtreeMeasure, runSharedSubtreePlace,
} from "../runtime/shared-layout-cutover"
import type { SharedSceneBackend } from "../runtime/shared-scene-bridge"
import { layoutChildren, type HostNode, type OverlayNode } from "../runtime/tree-nodes"
import { containerPaints, dimension, isContainer, type NumberSource, type Size } from "../runtime/views"
import { prepareParagraph } from "../text/inline-box"
import type { TextLayoutEngine } from "../text/layout"

/**
 * Lets island and subtree layout skip unchanged nodes since the last pass.
 */
export class LayoutCache {
  epoch = 1
  private revision?: number
  private hasValid = false
  /** Set while a pass runs, so an invalidation from inside layout cannot be overwritten by the pass itself. */
  running = false

  invalidateAll(): void {
    this.epoch++
    this.hasValid = false
  }

  invalidate(target: HostNode | OverlayNode): void {
    if (this.running) {
      this.epoch++
      return
    }
    if (!this.hasValid) return
    if (target.kind === "overlay") {
      for (const node of [target.root, target.panel, target.backdrop]) this.invalidate(node)
      return
    }
    for (let node: HostNode | OverlayNode | undefined = target; node?.kind === "host"; node = node.owner) {
      node.layoutValid = undefined
      if (node.layoutParent && node.layoutParent !== node.owner) this.invalidate(node.layoutParent)
    }
  }

  begin(revision: number): number {
    if (this.revision !== revision) {
      this.revision = revision
      this.epoch++
    }
    this.hasValid = true
    return this.epoch
  }
}

let passes = 0
let standaloneBackend: SharedSceneBackend | undefined
let standaloneTopLevelHandles: Map<HostNode, number> | undefined
let standaloneActiveDepth = 0
const standaloneScopedStack: Set<Map<HostNode, number>>[] = []

function releaseHandleMap(handles: Map<HostNode, number> | undefined): void {
  if (!handles || handles.size === 0) return
  if (standaloneBackend && !standaloneBackend.disposed) {
    for (const h of handles.values()) {
      if (standaloneBackend.freeSubtree) standaloneBackend.freeSubtree(h)
      else standaloneBackend.freeNode(h)
    }
  }
  handles.clear()
}

function releaseStandaloneTopLevel(except?: Map<HostNode, number>): void {
  if (!standaloneTopLevelHandles || standaloneTopLevelHandles === except) return
  releaseHandleMap(standaloneTopLevelHandles)
  standaloneTopLevelHandles = undefined
}

/**
 * Minimal Island & Subtree Layout shell (Phase S8-4):
 * - Handles leaf primitives (`spacer`, `text`, `paragraph`, `rect`) and custom JS protocols (`<Layout>`, `LazyList`).
 * - Delegates all built-in containers (`col`, `row`, `layers`, `grid`, `grid-cell`, `scroll`) exclusively to
 *   Rust `sunglint-scene-core::layout_subtree` via `SharedSceneBackend`.
 */
export function createLayout(
  revision: number,
  dirtyPaint: Set<HostNode> | undefined,
  text: TextLayoutEngine,
  values?: LayoutValues,
  cache?: LayoutCache,
  sharedBackend?: SharedSceneBackend,
) {
  const epoch = cache ? cache.begin(revision) : 0
  const pass = ++passes
  const context: LayoutContext = { revision, text, prepareChildren, idealWidth, measure, place, afterLayout }
  let textLayouts = 0
  let pendingLayouts: Map<HostNode, { protocol: HostNode["layoutProtocol"]; result: unknown }> | undefined
  let staticSampler: AnimationSampler | undefined
  let scratchHandles: Map<HostNode, number> | undefined
  const preparedIslands = new Set<HostNode>()

  function resolveBackend(): { readonly backend: SharedSceneBackend; readonly handleMap: Map<HostNode, number> | undefined } {
    if (sharedBackend && !sharedBackend.disposed) {
      return { backend: sharedBackend, handleMap: undefined }
    }
    if (!standaloneBackend || standaloneBackend.disposed) {
      standaloneBackend = createDefaultSharedSceneBackend()
      standaloneTopLevelHandles = undefined
    }
    if (!scratchHandles) {
      scratchHandles = new Map()
      if (standaloneActiveDepth <= 1) {
        releaseStandaloneTopLevel(scratchHandles)
        standaloneTopLevelHandles = scratchHandles
      } else {
        // Reentrant standalone `createLayout()` inside an active outer call: isolate its handles and
        // automatically release them in the enclosing call's `finally` scope (Axiom A3/A4, C3).
        const outerScope = standaloneScopedStack[standaloneScopedStack.length - 2]
        outerScope?.add(scratchHandles)
      }
    }
    return { backend: standaloneBackend, handleMap: scratchHandles }
  }

  function disposeStandalone(): void {
    if (!scratchHandles) return
    const map = scratchHandles
    scratchHandles = undefined
    if (standaloneTopLevelHandles === map) standaloneTopLevelHandles = undefined
    releaseHandleMap(map)
  }

  function prepareChildren(node: HostNode): readonly HostNode[] {
    return node.layoutChildren = layoutChildren(node)
  }

  function afterLayout(node: HostNode, result: unknown): void {
    (pendingLayouts ??= new Map()).set(node, { protocol: node.layoutProtocol, result })
  }

  function publishLayouts(): void {
    const pending = pendingLayouts
    if (!pending) return
    pendingLayouts = undefined
    batch(() => {
      for (const [node, { protocol, result }] of pending) {
        if (node.layoutProtocol === protocol) layoutOf(node)?.publishLayout?.(node, result)
      }
    })
  }

  function size(node: HostNode, key: LayoutProperty, source: NumberSource | string | undefined, assigned?: number): number | undefined {
    if (assigned !== undefined) {
      values?.remove(node, key)
      return assigned
    }
    if (source === undefined || typeof source === "string") return undefined
    if (typeof source !== "number" && values) return values.read(node, key, source)
    const value = typeof source === "number" ? source :
      readNumberSource(source, animation => (staticSampler ??= new AnimationSampler()).sample(animation, 0).value)
    return normalizeLayoutValue(key, value)
  }

  function sampleLimits(node: HostNode, limits: StoredSizeLimits): void {
    for (const key of sizeLimitKeys) limits[key] = size(node, key, node.spec.props[key])
    reconcileLimits(limits)
  }

  function idealWidth(node: HostNode, axis?: LayoutAxis, assignedWidth?: number, limit?: number): number {
    const memo = cache && (node.layoutMemo ??= emptyMemo())
    if (memo) memo.idealRead = pass
    if (memo && node.layoutValid === epoch && node.idealWidth !== undefined &&
        memo.idealAxis === axis && memo.idealAssigned === assignedWidth && memo.idealLimit === limit) {
      return node.idealWidth
    }
    const width = computeIdealWidth(node, axis, assignedWidth, limit)
    if (memo) {
      memo.pass = pass
      memo.idealAxis = axis
      memo.idealAssigned = assignedWidth
      memo.idealLimit = limit
    }
    return width
  }

  function computeIdealWidth(node: HostNode, axis?: LayoutAxis, assignedWidth?: number, limit?: number): number {
    if (isBuiltInRustContainer(node)) {
      const { backend, handleMap } = resolveBackend()
      const w = runSharedSubtreeIdealWidth(node, axis, assignedWidth, limit, backend, text, revision, api, values, handleMap)
      return node.idealWidth = w
    }
    const spec = node.spec
    let width = 0
    if (spec.kind === "spacer") {
      width = axis === "width" ? dimension(spec.props.minLength) : 0
    } else if (spec.kind === "text") {
      node.textCache = text.prepareText(node.textCache, spec.props, revision)
      width = node.textCache.idealWidth
    } else if (spec.kind === "paragraph") {
      node.paragraphCache = prepareParagraph(text, node.paragraphCache, spec.props, revision)
      const measureInset = spec.props.measureInsetLeft
      if (measureInset) {
        const inset = node.paragraphInset ??= { preferred: 0, left: 0 }
        inset.preferred = dimension(node.measureWidthObservation!.run(() => measureInset({ text, textRevision: revision })))
      } else if (node.paragraphInset) node.paragraphInset = undefined
    } else {
      const layout = layoutOf(node)
      if (layout) {
        if (layout.prepare) {
          prepareChildren(node)
          layout.prepare(node, context)
        }
        width = layout.idealWidth(node, context, assignedWidth)
      }
    }
    let preferred = size(node, "width", spec.props.width, assignedWidth)
    if (preferred === undefined) {
      if (spec.kind === "paragraph") {
        const paragraph = node.paragraphCache!
        const inset = node.paragraphInset?.preferred ?? 0
        width = limit !== undefined && paragraph.widthAtMost
          ? paragraph.widthAtMost(Math.max(0, limit - inset), spec.props.maxLines) : paragraph.idealWidth
        if (inset) width = Math.max(width, 1) + inset
      }
      preferred = width
    }
    const limits = node.sizeLimits
    if (limits) {
      if (limits.dynamic) sampleLimits(node, limits)
      preferred = constrainSize(preferred, limits.minWidth, limits.maxWidth)
    }
    return node.idealWidth = limit === undefined ? preferred : Math.min(limit, preferred)
  }

  function measure(node: HostNode, width: number, axis?: LayoutAxis, assignedHeight?: number): number {
    const memo = cache && (node.layoutMemo ??= emptyMemo())
    if (memo) memo.measureRead = pass
    const wrappedValid =
      (node.spec.kind !== "paragraph" || Boolean(node.paragraphCache?.wrapped)) &&
      (node.spec.kind !== "text" || Boolean(node.textCache?.wrapped))
    if (memo && node.layoutValid === epoch && wrappedValid && memo.measureWidth === width && memo.measureAxis === axis &&
        memo.measureAssigned === assignedHeight && memo.measuredHeight !== undefined) {
      if (memo.measuredWidth !== undefined) node.measuredWidth = memo.measuredWidth
      return node.measuredHeight = memo.measuredHeight
    }
    const height = computeMeasure(node, width, axis, assignedHeight)
    if (memo) {
      memo.pass = pass
      memo.measureWidth = width
      memo.measureAxis = axis
      memo.measureAssigned = assignedHeight
      memo.measuredWidth = node.measuredWidth
      memo.measuredHeight = height
    }
    return height
  }

  function computeMeasure(node: HostNode, width: number, axis?: LayoutAxis, assignedHeight?: number): number {
    if (isBuiltInRustContainer(node)) {
      const { backend, handleMap } = resolveBackend()
      const res = runSharedSubtreeMeasure(node, width, axis, assignedHeight, backend, text, revision, api, dirtyPaint, values, handleMap)
      textLayouts += res.textLayouts
      node.measuredWidth = res.measuredWidth
      node.naturalHeight = node.transition?.resizes ? res.naturalHeight : undefined
      return node.measuredHeight = res.measuredHeight
    }
    const spec = node.spec
    const limits = node.sizeLimits
    if (limits) width = constrainSize(width, limits.minWidth, limits.maxWidth)
    node.measuredWidth = width
    let requestedHeight = size(node, "height", spec.props.height, assignedHeight)
    if (requestedHeight !== undefined && limits) requestedHeight = constrainSize(requestedHeight, limits.minHeight, limits.maxHeight)
    let height = 0
    if (spec.kind === "spacer") {
      height = axis === "height" ? dimension(spec.props.minLength) : 0
    } else if (spec.kind === "text" && node.textCache) {
      if (node.textCache.wrap(width, dimension(spec.props.lineHeight ?? 20), spec.props.maxLines)) {
        textLayouts++
        dirtyPaint?.add(node)
      }
      node.textCache.maxLines = spec.props.maxLines
      height = node.textCache.wrapped?.height ?? 0
    } else if (spec.kind === "paragraph" && node.paragraphCache) {
      const inset = node.paragraphInset
      const left = inset ? Math.min(inset.preferred, Math.max(0, width - 1)) : 0
      if (inset && inset.left !== left) {
        inset.left = left
        dirtyPaint?.add(node)
      }
      if (node.paragraphCache.wrap(width - left, spec.props)) {
        textLayouts++
        dirtyPaint?.add(node)
      }
      height = node.paragraphCache.wrapped?.height ?? 0
    } else {
      const layout = layoutOf(node)
      if (layout) {
        if (layout.prepare && (!node.layoutMemo || node.layoutMemo.idealRead !== pass)) {
          prepareChildren(node)
          layout.prepare(node, context)
        }
        height = layout.measure(node, width, context, assignedHeight)
      }
    }
    if (requestedHeight !== undefined) height = requestedHeight
    else if (limits) height = constrainSize(height, limits.minHeight, limits.maxHeight)
    node.naturalHeight = node.transition?.resizes ? height : undefined
    return node.measuredHeight = height * (node.transition?.heightFactor ?? 1)
  }

  function place(node: HostNode, x: number, y: number, height: number, parent?: HostNode): void {
    const { measuredWidth: width, spec } = node
    const effectiveHeight = node.transition?.resizes
      ? Math.min(height, node.measuredHeight)
      : (node.sizeLimits ? constrainSize(height, node.sizeLimits.minHeight, node.sizeLimits.maxHeight) : height)
    const paintHeight = node.naturalHeight ?? effectiveHeight
    const bounds = node.bounds
    if (cache && node.layoutValid === epoch && node.layoutMemo?.pass !== pass && bounds.x === x && bounds.y === y && bounds.width === width &&
        bounds.height === effectiveHeight && node.paintHeight === paintHeight && node.layoutParent === parent) return
    if (isBuiltInRustContainer(node)) {
      const { backend, handleMap } = resolveBackend()
      runSharedSubtreePlace(node, x, y, height, parent, backend, dirtyPaint, api, handleMap)
      if (cache) node.layoutValid = childrenValid(node) ? epoch : undefined
      return
    }
    height = effectiveHeight
    const paints = spec.kind === "rect" || spec.kind === "text" || spec.kind === "paragraph" ||
      (isContainer(spec) && containerPaints(spec))
    if (paints && (
      spec.kind === "text"
        ? node.paintHeight !== paintHeight || (bounds.width > 0) !== (width > 0)
        : bounds.width !== width || node.paintHeight !== paintHeight
    )) {
      dirtyPaint?.add(node)
    }
    node.paintHeight = paintHeight
    node.bounds = { x, y, width, height }
    node.cap |= CAP_LAID_OUT
    node.layoutParent = parent
    const layout = layoutOf(node)
    layout?.place(node, context)
    if (cache) node.layoutValid = !viewportLayoutOf(node) && (!layout || layout.cacheable) && childrenValid(node) ? epoch : undefined
  }

  function childrenValid(node: HostNode): boolean {
    const children = node.layoutChildren
    for (let i = 0; i < children.length; i++) if (children[i].layoutValid !== epoch) return false
    return true
  }

  function guarded<T, Args extends unknown[]>(run: (...args: Args) => T, ...args: Args): T {
    const isStandalone = !sharedBackend || sharedBackend.disposed
    if (isStandalone) {
      standaloneActiveDepth++
      const nestedCleanups = new Set<Map<HostNode, number>>()
      standaloneScopedStack.push(nestedCleanups)
      const enteredCache = Boolean(cache && !cache.running)
      if (enteredCache) cache!.running = true
      try {
        return run(...args)
      } finally {
        if (enteredCache) cache!.running = false
        standaloneScopedStack.pop()
        standaloneActiveDepth--
        for (const map of nestedCleanups) releaseHandleMap(map)
      }
    }
    if (!cache || cache.running) return run(...args)
    cache.running = true
    try {
      return run(...args)
    } finally {
      cache.running = false
    }
  }

  function measureRoot(root: HostNode, width: number, fit: boolean): Size {
    const measuredWidth = fit ? Math.min(idealWidth(root), width) : width
    const height = measure(root, measuredWidth)
    return { width: root.measuredWidth, height }
  }

  const api = {
    get epoch() { return epoch },
    get preparedIslands() { return preparedIslands },
    get textLayouts() { return textLayouts },
    idealWidth(node: HostNode, axis?: LayoutAxis, assignedWidth?: number, limit?: number): number {
      return guarded(idealWidth, node, axis, assignedWidth, limit)
    },
    measureRoot(root: HostNode, width: number, fit = false): Size {
      return guarded(measureRoot, root, width, fit)
    },
    remeasure(node: HostNode, width: number, axis?: LayoutAxis, assignedHeight?: number): number {
      return guarded(measure, node, width, axis, assignedHeight)
    },
    layoutViewport(node: HostNode, input: LayoutViewportInput) {
      return viewportLayoutOf(node)?.layout(node, input, context)
    },
    placeRoot(root: HostNode, height: number): void {
      guarded(place, root, 0, 0, height)
    },
    placeNode(node: HostNode, x: number, y: number, height: number, parent?: HostNode): void {
      guarded(place, node, x, y, height, parent)
    },
    publishLayouts,
    dispose: disposeStandalone,
  }
  return api
}

function emptyMemo(): LayoutMemo {
  return { pass: 0, idealAxis: undefined, idealAssigned: undefined, measureWidth: NaN, measureAxis: undefined, measureAssigned: undefined }
}

/** The arguments of a node's last `idealWidth` and `measure` calls, whose results its own fields keep. */
export interface LayoutMemo {
  pass: number
  idealAxis: LayoutAxis | undefined
  idealAssigned: number | undefined
  idealLimit?: number
  measureWidth: number
  measureAxis: LayoutAxis | undefined
  measureAssigned: number | undefined
  measuredWidth?: number
  measuredHeight?: number
  idealRead?: number
  measureRead?: number
}
