/**
 * Phase S10-4: Zero-Legacy-Dependency DirectDraw Paragraph Selection, Inline Links,
 * and Cross-Paragraph `DocumentSelection` Coordinator.
 *
 * Replaces `DocumentSelectionController` + `ParagraphSelection`/`ParagraphLinks` `Chunk` wiring
 * for DirectDraw scenes without touching `SpatialManager` `Chunk`s or `Group`s.
 */
import { viewportLayoutOf } from "../layout/protocol"
import type { KeyInputEvent, PointerInputEvent } from "../input/events"
import { DocumentSelection, type DocumentBlock, type DocumentCaret } from "../text/document-selection"
import type { TextLayoutEngine } from "../text/layout"
import { ParagraphLinks } from "../text/paragraph-links"
import { ParagraphSelection, selectsAllText } from "../text/paragraph-selection"
import { clampScroll } from "../runtime/scroll"
import { untracked } from "../runtime/reactive"
import { resourcePolicyOf } from "../runtime/resource-policy"
import type { SharedSceneBackend } from "../runtime/shared-scene-bridge"
import type { HostNode, OverlayNode } from "../runtime/tree-nodes"
import { isContainer, type Bounds, type Key, type Point } from "../runtime/views"
import { intersect } from "./box"
import type { DirectScrollCoordinator } from "./direct-scroll"

export interface DirectParagraphEntry {
  readonly node: HostNode
  selection?: ParagraphSelection
  links?: ParagraphLinks
  selectionLayout?: unknown
}

interface DirectSelectionScope {
  readonly owner: HostNode
  readonly selection: DocumentSelection
}

interface DirectSelectionDrag {
  readonly node: HostNode
  readonly pointerId: number
  point?: Point
  time?: number
}

export interface DirectSelectionHost {
  readonly text: TextLayoutEngine
  readonly openLink: (href: string) => void
  readonly wake: () => void
  readonly getBackend: () => SharedSceneBackend
  readonly getDirectScroll: () => DirectScrollCoordinator
  readonly getViewport: () => Readonly<Bounds>
  readonly focusAllowed: (node: HostNode) => boolean
  readonly accessibilityBounds: (node: HostNode) => Bounds | undefined
  readonly locateNode: (node: HostNode, point: Point) => { readonly position: Point; readonly inside: boolean }
  readonly markNodePaintDirty: (node: HostNode) => void
}

export function isDirectSelectionScope(node: HostNode): boolean {
  return isContainer(node.spec) && node.spec.props.selectionScope === true
}

export function directSelectionOwner(node: HostNode): HostNode | undefined {
  for (let parent = node.layoutParent; parent; parent = parent.layoutParent) {
    if (isDirectSelectionScope(parent)) return parent
  }
  return undefined
}

export function directParagraphView(node: HostNode) {
  const { spec, paragraphCache, bounds } = node
  return spec.kind === "paragraph" && paragraphCache
    ? { cache: paragraphCache, props: spec.props, size: bounds, align: spec.props.align, insetLeft: node.paragraphInset?.left }
    : undefined
}

function isNodeHiddenOrInert(node: HostNode, stopAt?: HostNode): boolean {
  let visibleOverride = false
  for (let cur: HostNode | undefined = node; cur; cur = cur.layoutParent) {
    if (cur.exiting) return true
    const props = cur.spec.props as Record<string, unknown>
    if (props.pointerEvents === "none") return true
    if (props.visibility === "visible") visibleOverride = true
    else if (props.visibility === "hidden" && !visibleOverride) return true
    if (cur === stopAt) break
  }
  return false
}

const scratchWorldBounds = new Float32Array(4)

export class DirectParagraphSelectionCoordinator {
  private readonly entries = new Map<HostNode, DirectParagraphEntry>()
  private scope?: DirectSelectionScope
  private drag?: DirectSelectionDrag
  private needsRefresh = false
  private targetsChanged = false

  constructor(private readonly host: DirectSelectionHost) {}

  get hasSelectionWork(): boolean { return this.scrollTarget() !== undefined }
  get activeDragNode(): HostNode | undefined { return this.drag?.node }
  takeTargetsChanged(): boolean { const c = this.targetsChanged; this.targetsChanged = false; return c }
  getEntry(node: HostNode): DirectParagraphEntry | undefined { return this.entries.get(node) }
  hasSelection(node: HostNode): boolean { return Boolean(this.entries.get(node)?.selection) }
  hasVisibleLinks(node: HostNode): boolean { return Boolean(this.entries.get(node)?.links?.visible) }
  linksAt(node: HostNode, localPoint: Readonly<Point>): boolean { return Boolean(this.entries.get(node)?.links?.at(localPoint)) }
  selectionForOwner(owner: HostNode): DocumentSelection | undefined { return this.scope?.owner === owner ? this.scope.selection : undefined }
  hasRangeForOwner(owner: HostNode | undefined): boolean | undefined { return this.scope && this.scope.owner === owner ? this.scope.selection.hasRange : undefined }
  copyFor(node: HostNode): string | undefined { return this.scope && this.scope.owner === directSelectionOwner(node) ? this.scope.selection.copy() : undefined }
  getRetainedNodes(owner: HostNode): readonly (HostNode | undefined)[] {
    const sel = this.selectionForOwner(owner)
    return [this.drag?.node, sel?.anchor?.block.node, sel?.head?.block.node]
  }

  private notifyDirty(node: HostNode): void { this.host.markNodePaintDirty(node); this.host.wake() }

  syncParagraphNode(node: HostNode): DirectParagraphEntry | undefined {
    if (node.spec.kind !== "paragraph") { this.removeNode(node); return undefined }
    const props = node.spec.props
    const wantsSelection = props.selectable !== false
    let wantsLinks = false
    const runs = props.runs
    if (runs) {
      for (let i = 0; i < runs.length; i++) if (runs[i].href) { wantsLinks = true; break }
    }
    let entry = this.entries.get(node)
    if (!wantsSelection && !wantsLinks) { if (entry) this.removeNode(node); return undefined }
    if (!entry) this.entries.set(node, entry = { node })

    const prevSelection = entry.selection, prevLinks = entry.links
    if (wantsSelection) {
      entry.selection ??= new ParagraphSelection(() => directParagraphView(node), (f, t, d) => this.host.text.measureText(f, t, d))
    } else if (entry.selection) {
      entry.selection.clear(); entry.selection = undefined
    }
    entry.links = wantsLinks ? (entry.links ?? new ParagraphLinks(() => directParagraphView(node), href => {
      const policy = resourcePolicyOf(node)
      if (policy?.openLink) policy.openLink(href)
      else this.host.openLink(href)
    })) : undefined

    const wrapped = entry.selection ? node.paragraphCache?.wrapped : undefined
    const selectionChanged = entry.selection !== prevSelection || wrapped !== entry.selectionLayout
    if (selectionChanged) {
      entry.selectionLayout = wrapped
      if (this.scope) this.needsRefresh = true
    }
    if (selectionChanged || Boolean(entry.links) !== Boolean(prevLinks) || (entry.selection && this.drag)) this.targetsChanged = true
    return entry
  }

  wantsFocus(node: HostNode): boolean { const e = this.entries.get(node); return Boolean(e && (e.selection || e.links?.visible)) }

  onFocusChange(node: HostNode, focused: boolean, reverseTab?: boolean): void {
    const entry = this.entries.get(node)
    if (!entry) return
    if (!focused) this.clearTextSelection(node)
    entry.links?.focus(focused, reverseTab)
    this.notifyDirty(node)
  }

  onTab(node: HostNode, reverse: boolean): boolean {
    const entry = this.entries.get(node)
    if (!entry?.links?.tab(reverse)) return false
    this.clearTextSelection(node)
    this.notifyDirty(node)
    return true
  }

  onKeyDown(node: HostNode, event: KeyInputEvent): void {
    const entry = this.entries.get(node)
    if (!entry) return
    entry.links?.keyDown(event)
    if (!event.defaultPrevented) this.keyDown(node, event)
  }

  onCopy(node: HostNode): string | undefined { return this.copyFor(node) ?? this.entries.get(node)?.selection?.copy() }

  handlePointer(node: HostNode, event: PointerInputEvent): void {
    const entry = this.entries.get(node)
    if (!entry) return
    const owner = entry.selection && directSelectionOwner(node)
    const anchor = event.type === "down" && event.shiftKey && this.scope?.owner === owner ? this.scope?.selection.anchor : undefined
    if (owner) this.selectInScope(owner, node, event, anchor)
    else entry.selection?.pointer(event)
    entry.links?.pointer(event, this.hasRangeForOwner(owner) ?? entry.selection?.hasRange)
    this.notifyDirty(node)
  }

  markNeedsRefresh(): void { if (this.scope) this.needsRefresh = true }

  refreshIfNeeded(): void {
    if (!this.needsRefresh) return
    this.needsRefresh = false
    if (this.scope) {
      this.scope.selection.refresh(this.selectionBlocks(this.scope.owner))
      if (!this.scope.selection.anchor) this.clearScope()
    }
  }

  clearScope(): void {
    const scope = this.scope
    this.scope = undefined; this.drag = undefined
    scope?.selection.clear()
  }

  clearTextSelection(node: HostNode): void {
    if (this.scope && this.scope.owner === directSelectionOwner(node)) this.clearScope()
    else this.entries.get(node)?.selection?.clear()
  }

  selectInScope(owner: HostNode, node: HostNode, event: PointerInputEvent, anchor?: DocumentCaret): void {
    const entry = this.entries.get(node)
    if (!entry?.selection) return
    if (event.type === "down") {
      const caret = entry.selection.hitCaret(event.position)
      if (!caret) return
      const blocks = this.selectionBlocks(owner), block = blocks.find(b => b.node === node)
      if (!block) return
      const scope = this.openScope(owner)
      if (!anchor) scope.selection.clear()
      const head: DocumentCaret = { block, ...caret }
      scope.selection.select(blocks, anchor ?? head, head)
      this.drag = { node, pointerId: event.pointerId }
      return
    }
    const drag = this.drag
    if (drag?.node !== node || drag.pointerId !== event.pointerId) return
    if (event.type !== "cancel") { drag.point = event.canvasPosition; this.updateSelectionDrag() }
    if (event.type !== "move") this.drag = undefined
    else if (this.hasSelectionWork) this.host.wake()
  }

  updateSelectionDrag(): void {
    const scope = this.scope, point = this.drag?.point, anchor = scope?.selection.anchor
    if (!scope || !point || !anchor) return
    const backend = this.host.getBackend(), blocks = this.selectionBlocks(scope.owner)
    let closest: { block: DocumentBlock; visible: Bounds; dx: number; dy: number } | undefined
    for (let i = 0; i < blocks.length; i++) {
      const block = blocks[i], visible = this.host.accessibilityBounds(block.node)
      if (!visible || !block.node.paragraphCache?.text) continue
      const dx = Math.max(visible.x - point.x, point.x - visible.x - visible.width, 0)
      const dy = Math.max(visible.y - point.y, point.y - visible.y - visible.height, 0)
      if (!closest || dy < closest.dy || (dy === closest.dy && dx < closest.dx)) closest = { block, visible, dx, dy }
      if (point.x >= visible.x && point.x < visible.x + visible.width && point.y >= visible.y && point.y < visible.y + visible.height) {
        closest = { block, visible, dx, dy }; break
      }
    }
    if (!closest) return
    const { block, visible } = closest, h = block.node.sharedHandle
    const bottom = visible.y + visible.height
    const worldBottom = !backend.disposed && h && backend.queryNodeWorldBounds(h, scratchWorldBounds) ? scratchWorldBounds[1] + scratchWorldBounds[3] : bottom
    const { position } = this.host.locateNode(block.node, {
      x: Math.max(visible.x, Math.min(visible.x + visible.width, point.x)),
      y: Math.max(visible.y, Math.min(bottom < worldBottom ? bottom - 1e-4 : bottom, point.y)),
    })
    const caret = block.selection.hitCaret(position)
    if (caret) scope.selection.select(blocks, anchor, { block, ...caret })
  }

  scrollSelection(now: number): boolean {
    const drag = this.drag
    if (!drag) return false
    const target = this.scrollTarget()
    if (!target) { drag.time = undefined; return false }
    const elapsed = drag.time === undefined ? 16 : Math.max(0, Math.min(32, now - drag.time))
    drag.time = now
    return this.host.getDirectScroll().setAxisOffset(target.node, "y", target.current + target.speed * elapsed / 1000)
  }

  keyDown(node: HostNode, event: KeyInputEvent): void {
    const paragraph = this.entries.get(node)?.selection
    if (!paragraph) return
    const owner = directSelectionOwner(node)
    if (!owner) { paragraph.keyDown(event); return }
    const scope = this.scope?.owner === owner ? this.scope : undefined
    if (event.key === "Escape" && scope?.selection.hasRange) { this.clearScope(); event.preventDefault() }
    else if (selectsAllText(event)) { this.openScope(owner).selection.selectAll(this.selectionBlocks(owner)); event.preventDefault() }
    else {
      const selection = scope?.selection.head?.block.selection ?? paragraph
      selection.keyDown(event)
      if (!event.defaultPrevented) return
      const carets = selection.carets(), blocks = this.selectionBlocks(owner), block = blocks.find(b => b.selection === selection)
      if (!carets || !block) return
      const anchor = (event.shiftKey ? scope?.selection.anchor : undefined) ?? { block, offset: carets.anchor }
      this.openScope(owner).selection.select(blocks, anchor, { block, ...carets.head })
    }
  }

  removeNode(node: HostNode): void {
    if (this.scope?.owner === node) this.clearScope()
    if (this.drag?.node === node) this.drag = undefined
    const entry = this.entries.get(node)
    if (!entry) return
    this.entries.delete(node)
    if (entry.selection && this.scope) this.needsRefresh = true
    entry.selection?.clear()
  }

  releaseAll(): void {
    this.clearScope()
    for (const entry of this.entries.values()) entry.selection?.clear()
    this.entries.clear()
    this.needsRefresh = this.targetsChanged = false
  }

  private openScope(owner: HostNode): DirectSelectionScope {
    if (this.scope?.owner !== owner) {
      this.clearScope()
      this.scope = { owner, selection: new DocumentSelection(viewportLayoutOf(owner)?.items) }
    }
    return this.scope
  }

  private selectionBlocks(owner: HostNode): DocumentBlock[] {
    if (!isDirectSelectionScope(owner)) return []
    const blocks: DocumentBlock[] = []
    let ordinal = 0
    const visit = (node: HostNode, item: Key | undefined): void => {
      if (isDirectSelectionScope(node)) return
      const entry = this.entries.get(node)
      if (entry?.selection && !isNodeHiddenOrInert(node, owner)) blocks.push({ node, selection: entry.selection, item, ordinal: ordinal++ })
      else for (let i = 0; i < node.layoutChildren.length; i++) visit(node.layoutChildren[i], item)
    }
    const order = viewportLayoutOf(owner)?.items
    for (let i = 0; i < owner.layoutChildren.length; i++) { ordinal = 0; visit(owner.layoutChildren[i], order?.itemKey(owner.layoutChildren[i])) }
    return blocks
  }

  private scrollTarget(): { readonly node: HostNode; readonly current: number; readonly speed: number } | undefined {
    const drag = this.drag
    if (!drag?.point || !this.host.focusAllowed(drag.node)) return undefined
    const backend = this.host.getBackend()
    if (backend.disposed) return undefined
    const directScroll = this.host.getDirectScroll(), rootVp = this.host.getViewport()
    for (let cur: HostNode | undefined = drag.node.layoutParent; cur; cur = cur.layoutParent) {
      if (cur.spec.kind !== "scroll") continue
      const axis = directScroll.getEntry(cur)?.y
      if (!axis || axis.max <= 0 || !cur.sharedHandle || !backend.queryNodeWorldBounds(cur.sharedHandle, scratchWorldBounds)) continue
      const viewport = intersect({ x: scratchWorldBounds[0], y: scratchWorldBounds[1], width: scratchWorldBounds[2], height: scratchWorldBounds[3] }, rootVp)
      if (viewport.height <= 0) continue
      const y = drag.point.y, bottom = viewport.y + viewport.height
      const distance = y < viewport.y ? y - viewport.y : y >= bottom ? y - bottom + 1 : 0
      const position = clampScroll(untracked(() => axis.position.get()), axis.max)
      if ((distance < 0 && position > 0) || (distance > 0 && position < axis.max)) {
        return { node: cur, current: position, speed: Math.sign(distance) * Math.min(960, 120 + 16 * Math.abs(distance)) }
      }
      if (distance === 0) break
    }
    return undefined
  }
}

export type DirectSelectionRetainOverlay = OverlayNode
