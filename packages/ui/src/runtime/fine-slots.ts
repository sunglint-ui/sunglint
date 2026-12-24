import type { FineTree } from "./fine-tree"
import { CAP_COLD_PAINT, CAP_GEOMETRY_OBS, CAP_PRESENTATION, widenHostCapability } from "./capability"
import { advanceHost } from "./lifecycle"
import { createRenderEffect, createRoot, createTrackedRoot, getOwner, onCleanup, runWithOwner, setProviderChildrenHook, untracked, type Accessor, type Owner } from "./reactive"
import type { TransformSource } from "./presentation"
import type { TransitionSpec, ViewTransitionProp } from "./transition"
import { cloneCowSpec, emptyChildren, setChildrenProjectionHook, type Child, type FineExitEntry, type FineSlot, type HostNode, type OverlayNode } from "./tree-nodes"
import type { NumberSource } from "./views"

interface ContainerSlots {
  readonly segments: (HostNode | FineSlot)[]
  ownersDirty: boolean
}

const containerSegments = new WeakMap<HostNode, ContainerSlots>()

function setSubtreeOverlay(node: HostNode, overlay: OverlayNode | undefined): void {
  if (node.overlay === overlay) return
  node.overlay = overlay
  const kids = node.children
  for (let i = 0; i < kids.length; i++) setSubtreeOverlay(kids[i], overlay)
}

/** A host can be attached more than once. Publish its previous parent's order before transferring ownership. */
export function attachHost(parent: HostNode, child: HostNode): void {
  const previous = child.owner
  if (previous && previous !== parent && previous.kind === "host") {
    const meta = containerSegments.get(previous)
    if (meta) {
      if (previous.childrenPending) rebuildParentChildren(previous)
      meta.ownersDirty = true
    }
  }
  child.owner = parent
  if (child.overlay !== parent.overlay) setSubtreeOverlay(child, parent.overlay)
  if (child.lifetime && advanceHost(child, { type: "mount" }) === "reattach") {
    for (const descendant of child.children) attachHost(child, descendant)
  }
}

/** Parent links belong to a mount. The child projection belongs to the reusable host. */
export function detachHost(node: HostNode): boolean {
  flushParentChildren(node)
  if (advanceHost(node, { type: "dispose" }) !== "cleanup") return false
  node.owner = undefined
  return true
}

export function forgetSlots(parent: HostNode): void {
  const meta = containerSegments.get(parent)
  if (!meta) {
    parent.childrenPending = false
    return
  }
  if (parent.childrenPending) rebuildParentChildren(parent)
  parent.childrenPending = false
  containerSegments.delete(parent)
}

/** Nodes whose `spec.props.transition` was attached by an enclosing `Show`/`Switch`/`For` rather than declared directly. */
export const branchAppliedTransition = new WeakSet<HostNode>()

let activeTree: FineTree | undefined
let activeOverlay: OverlayNode | undefined

export function currentTree(): FineTree {
  if (!activeTree) throw new Error("Host primitives must be created inside a mounted Sunglint scene.")
  return activeTree
}

export function currentOverlay(): OverlayNode | undefined {
  return activeOverlay
}

/** Run `fn` with `tree` and `overlay` as the creation context of host nodes. */
export function withTreeContext<T>(tree: FineTree, overlay: OverlayNode | undefined, fn: () => T): T {
  const previousTree = activeTree
  const previousOverlay = activeOverlay
  activeTree = tree
  activeOverlay = overlay
  try {
    return fn()
  } finally {
    activeTree = previousTree
    activeOverlay = previousOverlay
  }
}

function isChildArray(value: unknown): value is readonly Child[] {
  return Array.isArray(value)
}

/** Collect direct HostNode / FineSlot items from a Child (linking nested slots to `ownerSlot`). */
function collectSlotItems(
  value: Child,
  out: (HostNode | FineSlot)[],
  ownerSlot?: FineSlot,
  tree?: FineTree,
  overlay?: OverlayNode,
): void {
  if (value == null || typeof value === "boolean") return
  if (typeof value === "function") {
    if (ownerSlot && tree) {
      out.push(createDynamicSlot(tree, overlay, value, getOwner(), ownerSlot))
    } else {
      collectSlotItems(value(), out, ownerSlot, tree, overlay)
    }
    return
  }
  if (isChildArray(value)) {
    for (let i = 0; i < value.length; i++) collectSlotItems(value[i], out, ownerSlot, tree, overlay)
    return
  }
  if (value.kind === "host") {
    out.push(value)
  } else if (value.kind === "slot") {
    if (ownerSlot) value.parentSlot = ownerSlot
    out.push(value)
  }
}

export type SlotItem = HostNode | FineSlot

/** In paint order. Branch transitions visit only live roots; disposal also visits retained exits. */
function flattenSlotItems(items: readonly SlotItem[], out: HostNode[], includeExits = true): void {
  for (const item of items) {
    if (item.kind === "host") {
      out.push(item)
      continue
    }
    const exits = includeExits ? item.exits : undefined
    if (item.exitsFirst && exits) appendExits(exits, out)
    flattenSlotItems(item.items, out, includeExits)
    if (!item.exitsFirst && exits) appendExits(exits, out)
  }
}

function appendExits(exits: readonly FineExitEntry[], out: HostNode[]): void {
  for (const exit of exits) for (const node of exit.nodes) out.push(node)
}

export function slotNodes(items: SlotItem[]): HostNode[] {
  if (items.length === 1 && items[0].kind === "host") return [items[0]]
  const nodes: HostNode[] = []
  flattenSlotItems(items, nodes)
  return nodes
}

/**
 * Attach a branch-level `TransitionSpec` to top-level host roots of a branch unless a root node defines its own
 * `transition` prop. When `forExit` is true, existing roots update their exit config without starting an enter phase.
 */
export function applyBranchTransition(
  tree: FineTree,
  items: readonly (HostNode | FineSlot)[],
  spec: TransitionSpec | undefined,
  forExit: boolean,
): void {
  const roots: HostNode[] = []
  flattenSlotItems(items, roots, false)
  for (let i = 0; i < roots.length; i++) {
    const node = roots[i]
    let props = node.spec.props as { transition?: ViewTransitionProp; transform?: TransformSource; opacity?: NumberSource }
    if (props.transition !== undefined && !branchAppliedTransition.has(node)) continue
    if (spec === undefined) {
      if (branchAppliedTransition.has(node)) {
        branchAppliedTransition.delete(node)
        if (node.cowProps) {
          cloneCowSpec(node)
          props = node.spec.props as { transition?: ViewTransitionProp; transform?: TransformSource; opacity?: NumberSource }
        }
        node.templateBlockB = undefined
        props.transition = undefined
        tree.syncTransition(node, props, false)
      }
      continue
    }
    const hadTransition = Boolean(node.transition)
    branchAppliedTransition.add(node)
    widenHostCapability(node, CAP_COLD_PAINT | CAP_PRESENTATION | CAP_GEOMETRY_OBS)
    node.templateBlockB = undefined
    if (node.cowProps) {
      cloneCowSpec(node)
      props = node.spec.props as { transition?: ViewTransitionProp; transform?: TransformSource; opacity?: NumberSource }
    }
    props.transition = spec
    tree.syncTransition(node, props, !forExit)
    if (!forExit && hadTransition && node.transition?.retainsExit && tree.shouldEnterTransition(node.transition.spec)) {
      const reduced = untracked(() => tree.reducedMotion(node))
      node.transition.primeEnter(reduced)
      if (!node.transition.done) tree.transitions.add(node)
      tree.markPaintScopeDirty(node.overlay)
      if (node.transition.resizes) tree.invalidateLayout(node)
    }
  }
}

export function findSlotHost(slot: FineSlot): HostNode | undefined {
  let cur: FineSlot | undefined = slot
  while (cur) {
    if (cur.parent) return cur.parent
    cur = cur.parentSlot
  }
  return undefined
}

export function notifySlotChanged(tree: FineTree, slot: FineSlot): void {
  const host = findSlotHost(slot)
  if (!host) return
  rebuildParentChildren(host)
  tree.markSharedTopologyParentDirty(host)
  if (host !== tree.viewportMountOwner) tree.invalidateLayout(host)
}

function isKeyedSegment(item: HostNode | FineSlot | undefined): boolean {
  let cur = item
  while (cur && cur.kind === "slot") {
    if (cur.keyed) return true
    if (cur.items.length !== 1) return false
    cur = cur.items[0]
  }
  return false
}

/**
 * With current owners, exit removal only changes the child sequences. Postpone flattening until the first read or write.
 * Callers holding previous child arrays keep that snapshot while the HostNode keeps a monomorphic hidden class.
 */
export function deferParentChildren(parent: HostNode): void {
  if (parent.childrenPending) return
  const meta = containerSegments.get(parent)
  if (!meta) return
  if (meta.ownersDirty) {
    rebuildParentChildren(parent)
    return
  }
  parent.childrenPending = true
}

export function flushParentChildren(parent: HostNode): void {
  if (parent.childrenPending) rebuildParentChildren(parent)
}

export function rebuildParentChildren(parent: HostNode): void {
  const meta = containerSegments.get(parent)
  if (!meta) return
  if (parent.childrenPending) parent.childrenPending = false
  const next: HostNode[] = []
  flattenSlotItems(meta.segments, next)
  let hasPopLayout = false
  for (let i = 0; i < next.length; i++) {
    const child = next[i]
    attachHost(parent, child)
    if (child.exiting?.popLayout && child.exiting !== parent.exiting) hasPopLayout = true
  }
  meta.ownersDirty = false
  parent.children = next
  if (hasPopLayout) {
    parent.paintChildren = next
    const inFlow: HostNode[] = []
    for (let i = 0; i < next.length; i++) {
      const child = next[i]
      if (!(child.exiting?.popLayout && child.exiting !== parent.exiting)) inFlow.push(child)
    }
    parent.layoutChildren = inFlow
  } else {
    parent.paintChildren = undefined
    parent.layoutChildren = next
  }
  const kind = parent.spec.kind
  if (kind === "col" || kind === "row") {
    // A stack whose entire child list is one keyed `For` reuses its children's placements across insertions.
    const props = parent.spec.props as { __sunglintKeyedChildren?: boolean }
    const only = meta.segments.length === 1 ? meta.segments[0] : undefined
    if (isKeyedSegment(only)) props.__sunglintKeyedChildren = true
    else if (props.__sunglintKeyedChildren) delete props.__sunglintKeyedChildren
  }
}

function ensureSegments(parent: HostNode): ContainerSlots {
  let meta = containerSegments.get(parent)
  if (!meta) {
    meta = { segments: [...parent.children], ownersDirty: true }
    containerSegments.set(parent, meta)
  }
  return meta
}

/** Append static children to a container HostNode (fast path: no Slot allocated for plain HostNodes). */
export function append(parent: HostNode, ...children: Child[]): void {
  for (let i = 0; i < children.length; i++) {
    // A dynamic child creates the segment table, so later children must see it: look it up again each time.
    appendOne(parent, children[i], containerSegments.get(parent))
  }
  if (containerSegments.has(parent)) {
    rebuildParentChildren(parent)
  } else {
    parent.layoutChildren = parent.children
  }
}

function appendOne(parent: HostNode, child: Child, existingMeta: ContainerSlots | undefined): void {
  if (child == null || typeof child === "boolean") return
  if (typeof child === "function") {
    insert(parent, child)
    return
  }
  if (isChildArray(child)) {
    for (let i = 0; i < child.length; i++) appendOne(parent, child[i], containerSegments.get(parent))
    return
  }
  if (child.kind === "overlay") return
  if (child.kind === "slot") {
    const meta = existingMeta ?? ensureSegments(parent)
    child.parent = parent
    meta.segments.push(child)
    return
  }
  attachHost(parent, child)
  if (existingMeta) {
    existingMeta.segments.push(child)
  } else if (parent.children === emptyChildren) {
    parent.children = [child]
  } else {
    parent.children.push(child)
  }
}

export function createDynamicSlot(
  tree: FineTree,
  overlay: OverlayNode | undefined,
  accessor: Accessor<Child>,
  parentOwner: Owner | undefined,
  parentSlot?: FineSlot,
  parent?: HostNode,
  register?: (slot: FineSlot) => void,
): FineSlot {
  const slot: FineSlot = { kind: "slot", parent, parentSlot, items: [] }
  register?.(slot)

  let live: MountedBranch | undefined
  let currentValue: unknown = Symbol("uninitialized")
  onCleanup(() => {
    slot.items = []
    if (live) disposeBranch(tree, live)
    tree.cancelSlotExits(slot)
  })

  createRenderEffect(() => withTreeContext(tree, overlay, () => {
    const prepared = createTrackedRoot((dispose, owner) => {
      const value = accessor()
      const ownsEffects = Boolean(owner.children?.length || owner.cleanups?.length)
      if (Object.is(value, currentValue) && !ownsEffects) {
        dispose()
        return
      }
      const branch: MountedBranch = { items: [], dispose }
      try {
        runWithOwner(owner, () => collectSlotItems(value, branch.items, slot, tree, overlay))
      } catch (error) {
        disposeBranch(tree, branch)
        throw error
      }
      if (branch.items.length || ownsEffects || owner.children?.length || owner.cleanups?.length) return { value, branch }
      dispose()
      return { value, branch: undefined }
    }, parentOwner)
    if (!prepared) return
    const previous = live
    slot.items = []
    if (previous) tree.exitOrDispose(slot, slotNodes(previous.items), previous.dispose)
    currentValue = prepared.value
    live = prepared.branch
    slot.items = live?.items ?? []
    notifySlotChanged(tree, slot)
  }))

  return slot
}

function insertChildBefore(parent: HostNode, before: HostNode, child: Child): void {
  if (child == null || typeof child === "boolean") return
  if (typeof child === "function") {
    insert(parent, child, before)
    return
  }
  if (isChildArray(child)) {
    for (let i = 0; i < child.length; i++) insertChildBefore(parent, before, child[i])
    return
  }
  if (child.kind === "overlay") return
  const meta = ensureSegments(parent)
  const idx = meta.segments.indexOf(before)
  if (child.kind === "slot") {
    child.parent = parent
    if (idx >= 0) meta.segments.splice(idx, 0, child)
    else meta.segments.push(child)
    return
  }
  attachHost(parent, child)
  if (idx >= 0) meta.segments.splice(idx, 0, child)
  else meta.segments.push(child)
}

/** Insert static non-template children into `parent` immediately before template anchor `before`. */
export function appendBefore(parent: HostNode, before: HostNode, ...children: Child[]): void {
  for (let i = 0; i < children.length; i++) insertChildBefore(parent, before, children[i])
  if (containerSegments.has(parent)) {
    rebuildParentChildren(parent)
  } else {
    parent.layoutChildren = parent.children
  }
}

/** Create a dynamic insertion Slot inside `parent` driven by `accessor` (optionally before anchor `before`). */
export function insert(parent: HostNode, accessor: Accessor<Child>, before?: HostNode): FineSlot {
  const tree = currentTree()
  const meta = ensureSegments(parent)
  return createDynamicSlot(tree, parent.overlay, accessor, getOwner(), undefined, parent, slot => {
    if (before) {
      const idx = meta.segments.indexOf(before)
      if (idx >= 0) {
        meta.segments.splice(idx, 0, slot)
        return
      }
    }
    meta.segments.push(slot)
  })
}

setChildrenProjectionHook(rebuildParentChildren)

setProviderChildrenHook(read => {
  if (!activeTree) return read()
  return createDynamicSlot(activeTree, activeOverlay, read, getOwner())
})

/** Invoke a Setup-once component untracked (Solid's `createComponent`). */
export function createComponent<Props extends object>(
  component: (props: Props) => Child,
  props: Props,
): Child {
  return untracked(() => component(props))
}

export interface MountedBranch {
  items: SlotItem[]
  dispose: () => void
}

/** Capture the hosts before disposing the owner: nested slot cleanups can empty their items. */
export function disposeBranch(tree: FineTree, branch: MountedBranch): void {
  const nodes = slotNodes(branch.items)
  branch.dispose()
  for (const node of nodes) tree.cleanupHostTree(node)
}

export function mountBranch(
  tree: FineTree, owner: Owner | undefined, slot: FineSlot, render: () => Child, spec?: TransitionSpec,
): MountedBranch {
  return createRoot(dispose => {
    const branch: MountedBranch = { dispose, items: [] }
    try {
      collectSlotItems(render(), branch.items, slot, tree, activeOverlay)
      if (spec !== undefined) applyBranchTransition(tree, branch.items, spec, false)
      return branch
    } catch (error) {
      disposeBranch(tree, branch)
      throw error
    }
  }, owner)
}
