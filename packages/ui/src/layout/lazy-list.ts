import type { HostNode } from "../runtime/tree-nodes"
import { alignedScroll, clampScroll, resolveScrollAxisRequest, scrollEndTolerance } from "../runtime/scroll"
import { dimension, type Alignment, type Key, type LazyListProps, type ScrollAxis } from "../runtime/views"
import { defineHostLayout, visibleScrollWindow, type LayoutContext, type LayoutProtocol, type LayoutViewportInput, type LayoutViewportResult } from "./protocol"
import { constrainSize } from "./values"
import { ListEntry, ListIndex, SparseUniformIndex } from "./list-index"

// Lists at or below this length eagerly validate global key uniqueness on edits in uniform mode;
// larger lists validate the mounted window so O(1) edits never scan millions of offscreen items.
const smallDuplicateScanLimit = 256
const localAnchorRadius = 32

function alignedOffset(align: Alignment, available: number, actual: number): number {
  return align === "center" ? (available - actual) / 2 : align === "end" ? available - actual : 0
}

function placeWindowChildren(
  node: HostNode,
  context: LayoutContext,
  horizontal: boolean,
  align: Alignment,
  starts: readonly number[],
  beforePlace: (child: HostNode, start: number) => void,
): void {
  const { x, y, width, height } = node.bounds
  const padding = node.padding
  const left = x + padding.left
  const top = y + padding.top
  const children = node.layoutChildren
  if (horizontal) {
    const innerHeight = Math.max(0, height - padding.vertical)
    for (let i = 0; i < children.length; i++) {
      const child = children[i]
      const childAlign = child.spec.props.alignSelf ?? align
      let childHeight = childAlign === "stretch" || child.spec.props.sizing === "matchParent"
        ? innerHeight : Math.min(child.measuredHeight, innerHeight)
      if (child.sizeLimits && !child.transition?.resizes) {
        childHeight = constrainSize(childHeight, child.sizeLimits.minHeight, child.sizeLimits.maxHeight)
      }
      const childX = x + starts[i]
      const childY = top + alignedOffset(childAlign, innerHeight, childHeight)
      beforePlace(child, childX)
      context.place(child, childX, childY, childHeight, node)
    }
    return
  }
  for (let i = 0; i < children.length; i++) {
    const child = children[i]
    const childY = y + starts[i]
    beforePlace(child, childY)
    context.place(child, left, childY, child.measuredHeight, node)
  }
}

interface ListEditRange {
  start: number
  removed: number
  inserted: number
}

export type LazyListSource = Pick<LazyListProps<unknown>, "items" | "itemKey" | "renderItem" | "overscan"> & {
  readonly estimate: NonNullable<LazyListProps<unknown>["estimatedItemHeight"]>
}

interface ListViewport extends LayoutViewportInput {
  readonly axis: ScrollAxis
  readonly width: number
  readonly extent: number
  readonly align?: Alignment
  readonly leadingPadding: number
  readonly paddingExtent: number
  readonly gap: number
  readonly revision: number
}

interface ItemWindow {
  first: number
  end: number
}

interface Item {
  key: Key
  index: number
}

/** The last measurement belongs to a particular row setup, including any index reads by its descendants. */
export class RowMeasurement {
  extent = 0
  private indexRead = false
  private tracked?: Set<Key>

  constructor(readonly key: Key, readonly item: unknown, public index: number) {}

  readIndex(index: () => number): number {
    if (!this.indexRead) {
      this.indexRead = true
      this.tracked?.add(this.key)
    }
    return index()
  }

  validAt(index: number): boolean { return !this.indexRead || this.index === index }

  /** Index reads can first occur in a deferred measurement or paint callback. */
  track(keys?: Set<Key>): void {
    if (this.indexRead) {
      this.tracked?.delete(this.key)
      keys?.add(this.key)
    }
    this.tracked = keys
  }
}

interface LazyListRow {
  host: HostNode
  data: RowMeasurement
}

interface ListLayout {
  offset: number
  contentExtent: number
  coveredStart: number
  coveredEnd: number
  widestWidth: number
  handledRequest: boolean
  starts: readonly number[]
}

export class LazyListState {
  private readonly index = new ListIndex()
  private readonly uniform = new SparseUniformIndex()
  private uniformMode = false
  private readonly measured = new Map<Key, RowMeasurement>()
  private readonly widths = new Map<Key, number>()
  private widestWidth = 0
  private widthDirty = false
  private readonly indexedMeasurements = new Set<Key>()
  private source?: LazyListSource
  private axis?: ScrollAxis
  private width = 0
  private align?: Alignment
  private revision = -1
  private gap = 0
  private leadingPadding = 0
  private paddingExtent = 0
  private viewportExtent = 0
  private window: ItemWindow = { first: 0, end: 0 }

  constructor(
    private readonly owner: HostNode,
    private readonly onInvalidate: () => void,
    readonly itemKey: (node: HostNode) => Key | undefined,
    private readonly mount: (source: LazyListSource, items: readonly Item[]) => ReadonlyMap<Key, LazyListRow>,
  ) {}

  invalidate(): void {
    this.onInvalidate()
  }

  private get itemCount(): number { return this.uniformMode ? this.uniform.length : this.index.length }
  private get totalExtent(): number { return this.uniformMode ? this.uniform.total : this.index.total }
  private startOfIndex(index: number): number { return this.uniformMode ? this.uniform.startOf(index) : this.index.startOf(index) }
  private extentOfIndex(index: number): number { return this.uniformMode ? this.uniform.extentAt(index) : this.index.at(index).extent }
  private indexAtOffset(offset: number): number { return this.uniformMode ? this.uniform.indexAt(offset) : this.index.indexAt(offset) }
  private firstIndexAtOffset(offset: number): number { return this.uniformMode ? this.uniform.firstIndexAt(offset) : this.index.firstIndexAt(offset) }

  private setMeasuredExtent(key: Key, index: number, extent: number): void {
    if (this.uniformMode) this.uniform.setExtent(index, extent)
    else this.index.set(this.index.get(key)!, extent)
  }

  itemIndex(key: Key): number | undefined {
    if (!this.uniformMode) return this.index.get(key)?.index
    const source = this.source
    if (!source) return undefined
    const items = source.items
    const measured = this.measured.get(key)
    if (measured && measured.index >= 0 && measured.index < items.length
      && Object.is(source.itemKey(items[measured.index]), key)) {
      return measured.index
    }
    const start = Math.max(0, this.window.first)
    const end = Math.min(items.length, this.window.end)
    for (let i = start; i < end; i++) {
      if (Object.is(source.itemKey(items[i]), key)) return i
    }
    for (let i = 0; i < items.length; i++) {
      if (i >= start && i < end) { i = end - 1; continue }
      if (Object.is(source.itemKey(items[i]), key)) return i
    }
    return undefined
  }

  private needsWindow(offset: number): boolean {
    if (!this.viewportExtent) return false
    const visible = this.windowAt(clampScroll(offset, this.maxOffset), 0)
    return visible.first < this.window.first || visible.end > this.window.end
  }

  layoutWindow(source: LazyListSource, viewport: ListViewport, measure: (node: HostNode) => void): ListLayout {
    const { axis, extent, leadingPadding, paddingExtent, request } = viewport
    const horizontal = axis === "horizontal"
    const sameDirection = horizontal === (this.axis === "horizontal")
    const previousOffset = clampScroll(viewport.offset, this.maxOffset)
    const previousAnchor = viewport.preserveOffset && sameDirection ? this.readAnchor(previousOffset) : undefined
    const wasAtEnd = !sameDirection || !this.viewportExtent || this.maxOffset - previousOffset <= scrollEndTolerance
    const retainedKeys = this.retainedKeys(viewport.retain)

    const update = this.updateExtents(source, viewport, previousAnchor)
    this.viewportExtent = extent
    this.leadingPadding = leadingPadding
    this.paddingExtent = paddingExtent
    // Preserve the pixel position on reorder. The previous item may have moved far away.
    const anchorIndex = update.reordered ? undefined
      : this.uniformMode ? update.anchorIndex
      : previousAnchor ? this.itemIndex(previousAnchor.key) : undefined
    const targetIndex = request && "id" in request ? this.itemIndex(request.id) : undefined
    const followEnd = viewport.followEnd && (viewport.preserveOffset ? wasAtEnd :
      this.maxOffset - clampScroll(viewport.offset, this.maxOffset) <= scrollEndTolerance)
    const overscan = source.overscan ?? extent / 2

    const position = () => {
      const max = this.maxOffset
      const current = clampScroll(viewport.offset, max)
      const direct = resolveScrollAxisRequest(request, horizontal, Math.max(0, extent - paddingExtent), max, current)
      if (direct !== undefined) return direct
      if (request && "offset" in request) return current
      if (request && "id" in request && targetIndex !== undefined) {
        return clampScroll(alignedScroll(request.align, leadingPadding + this.startOfIndex(targetIndex),
          this.extentOfIndex(targetIndex), extent, current), max)
      }
      if (followEnd) return max
      if (!previousAnchor || anchorIndex === undefined) return current
      const inset = Math.min(previousAnchor.inset, this.extentOfIndex(anchorIndex))
      return clampScroll(leadingPadding + this.startOfIndex(anchorIndex) + inset, max)
    }

    let offset = position()
    let items: readonly Item[] = []
    const measuredThisFrame = new Set<RowMeasurement>()
    // Measuring estimates can uncover more of the viewport. Fill it before presenting when possible.
    for (let pass = 0; pass < 4; pass++) {
      this.window = this.windowAt(offset, overscan)
      items = this.windowItems(this.window, retainedKeys)
      const rows = this.mount(source, items)
      for (const { index, key } of items) {
        const { host: node, data: measurement } = rows.get(key)!
        if (measuredThisFrame.has(measurement)) continue
        measuredThisFrame.add(measurement)
        measure(node)
        measurement.index = index
        measurement.extent = horizontal ? node.measuredWidth : node.measuredHeight
        this.setMeasuredExtent(key, index, measurement.extent)
        const previous = this.measured.get(key)
        if (previous !== measurement) {
          previous?.track(undefined)
          this.measured.set(key, measurement)
          measurement.track(this.indexedMeasurements)
        }
        if (axis === "both") this.setWidth(key, node.idealWidth ?? 0)
      }
      offset = position()
      if (!this.needsWindow(offset)) break
    }

    const starts = items.map(({ index }) => leadingPadding + this.startOfIndex(index))
    if (this.widthDirty) {
      this.widestWidth = 0
      for (const width of this.widths.values()) this.widestWidth = Math.max(this.widestWidth, width)
      this.widthDirty = false
    }
    const coveredStart = this.window.first === 0 ? 0 : leadingPadding + this.startOfIndex(this.window.first)
    const coveredEnd = this.window.end === this.itemCount
      ? this.contentExtent : leadingPadding + this.startOfIndex(this.window.end)
    return { offset, contentExtent: this.contentExtent, coveredStart, coveredEnd, widestWidth: this.widestWidth, starts,
      handledRequest: Boolean(request && ("edge" in request || "rect" in request || "offset" in request || targetIndex !== undefined)) }
  }

  private get contentExtent(): number { return this.paddingExtent + this.totalExtent }
  private get maxOffset(): number { return Math.max(0, this.contentExtent - this.viewportExtent) }

  private readAnchor(offset: number): { key: Key; index: number; inset: number } | undefined {
    const count = this.itemCount
    if (!count || !this.viewportExtent) return
    const position = offset - this.leadingPadding
    let index = this.indexAtOffset(position)
    if (index + 1 < count && position >= this.startOfIndex(index) + this.extentOfIndex(index)) index++
    const key = this.uniformMode ? this.source!.itemKey(this.source!.items[index]) : this.index.at(index).key
    return { key, index, inset: position - this.startOfIndex(index) }
  }

  private windowAt(offset: number, overscan: number): ItemWindow {
    if (!this.itemCount) return { first: 0, end: 0 }
    return {
      first: this.firstIndexAtOffset(offset - this.leadingPadding - overscan),
      end: this.indexAtOffset(offset + this.viewportExtent - this.leadingPadding + overscan) + 1,
    }
  }

  private retainedKeys(nodes: readonly (HostNode | undefined)[]): Set<Key> {
    const keys = new Set<Key>()
    for (let node of nodes) {
      while (node && node.layoutParent !== this.owner) node = node.layoutParent
      if (!node) continue
      const key = this.itemKey(node)
      if (key !== undefined) keys.add(key)
    }
    return keys
  }

  private windowItems({ first, end }: ItemWindow, retained: ReadonlySet<Key>): readonly Item[] {
    const items: Item[] = []
    if (this.uniformMode) {
      const source = this.source!
      const seen = new Set<Key>()
      for (let i = first; i < end; i++) {
        const key = source.itemKey(source.items[i])
        if (seen.has(key)) throw new Error(`Duplicate LazyList item key: ${key}`)
        seen.add(key)
        items.push({ key, index: i })
      }
    } else {
      this.index.visit(first, end, (row, index) => items.push({ key: row.key, index }))
    }
    for (const key of retained) {
      const index = this.itemIndex(key)
      if (index !== undefined && (index < first || index >= end)) items.push({ key, index })
    }
    if (items.length > end - first) items.sort((a, b) => a.index - b.index)
    return items
  }

  private setWidth(key: Key, width: number | undefined): void {
    const previous = this.widths.get(key)
    if (previous === width) return
    if (width === undefined) this.widths.delete(key)
    else this.widths.set(key, width)
    if (width !== undefined && width > this.widestWidth) {
      this.widestWidth = width
      this.widthDirty = false
    } else if (previous === this.widestWidth) {
      this.widthDirty = true
    }
  }

  private findKeyNear(source: LazyListSource, key: Key, hintIndex: number, shift: number): number | undefined {
    const items = source.items
    const len = items.length
    if (hintIndex >= 0 && hintIndex < len && Object.is(source.itemKey(items[hintIndex]), key)) return hintIndex
    const shifted = hintIndex + shift
    if (shift !== 0 && shifted >= 0 && shifted < len && Object.is(source.itemKey(items[shifted]), key)) return shifted
    for (let delta = 1; delta <= localAnchorRadius; delta++) {
      const hi = hintIndex + delta
      if (hi >= 0 && hi < len && Object.is(source.itemKey(items[hi]), key)) return hi
      const lo = hintIndex - delta
      if (lo >= 0 && lo < len && Object.is(source.itemKey(items[lo]), key)) return lo
      if (shift !== 0) {
        const sHi = shifted + delta
        if (sHi >= 0 && sHi < len && Object.is(source.itemKey(items[sHi]), key)) return sHi
        const sLo = shifted - delta
        if (sLo >= 0 && sLo < len && Object.is(source.itemKey(items[sLo]), key)) return sLo
      }
    }
    return undefined
  }

  private updateUniformExtents(
    source: LazyListSource,
    { axis, width, align, revision, gap }: ListViewport,
    previousAnchor: { key: Key; index: number; inset: number } | undefined,
  ): { reordered: boolean; anchorIndex: number | undefined } {
    const wasUniform = this.uniformMode
    const previous = this.source
    const estimate = source.estimate as number
    const resized = previous?.renderItem !== source.renderItem || this.axis !== axis || this.revision !== revision ||
      (axis !== "horizontal" && (this.width !== width || this.align !== align))
    const changed = !wasUniform || previous?.items !== source.items || previous.itemKey !== source.itemKey
    const estimateChanged = previous?.estimate !== source.estimate
    const gapChanged = this.gap !== gap

    let reordered = false
    let anchorIndex = previousAnchor?.index

    if (changed || resized || estimateChanged || gapChanged) {
      // Stage duplicate-key checks for small lists before publishing any state changes.
      if (changed && source.items.length <= smallDuplicateScanLimit) {
        const seen = new Set<Key>()
        for (let i = 0; i < source.items.length; i++) {
          const key = source.itemKey(source.items[i])
          if (seen.has(key)) throw new Error(`Duplicate LazyList item key: ${key}`)
          seen.add(key)
        }
      }

      if (!wasUniform && this.index.length > 0) this.index.clear()
      this.uniformMode = true

      if (!changed && !resized && !estimateChanged) {
        this.uniform.setGap(gap)
      } else {
        const prevItems = previous?.items
        const prevLen = prevItems ? prevItems.length : 0
        const nextLen = source.items.length
        const shift = nextLen - prevLen

        if (changed && previousAnchor && prevItems && prevLen > 0 && nextLen > 0) {
          const cand = this.findKeyNear(source, previousAnchor.key, previousAnchor.index, shift)
          if (cand === undefined) {
            anchorIndex = undefined
            reordered = true
          } else {
            // Confirm at least one immediate neighbor stayed adjacent to distinguish splices from
            // reorders that coincidentally leave the anchor key at the same index.
            let neighborMatch = prevLen <= 2 || nextLen <= 2
            if (!neighborMatch && previousAnchor.index + 1 < prevLen && cand + 1 < nextLen) {
              const prevNextKey = previous!.itemKey(prevItems[previousAnchor.index + 1])
              if (Object.is(source.itemKey(source.items[cand + 1]), prevNextKey)) neighborMatch = true
            }
            if (!neighborMatch && previousAnchor.index > 0 && cand > 0) {
              const prevBeforeKey = previous!.itemKey(prevItems[previousAnchor.index - 1])
              if (Object.is(source.itemKey(source.items[cand - 1]), prevBeforeKey)) neighborMatch = true
            }
            if (neighborMatch) {
              anchorIndex = cand
            } else {
              anchorIndex = undefined
              reordered = true
            }
          }
        } else if (changed && !previousAnchor) {
          anchorIndex = undefined
        }

        this.uniform.reset(nextLen, estimate, gap)
        if (resized || estimateChanged) {
          for (const measurement of this.measured.values()) measurement.track(undefined)
          this.measured.clear()
          this.widths.clear()
          this.widestWidth = 0
          this.widthDirty = false
        } else if (changed && this.measured.size > 0) {
          const discarded: Key[] = []
          for (const measurement of this.measured.values()) {
            const nextIdx = this.findKeyNear(source, measurement.key, measurement.index, shift)
            if (nextIdx !== undefined
              && Object.is(source.items[nextIdx], measurement.item)
              && measurement.validAt(nextIdx)) {
              measurement.index = nextIdx
              if (measurement.extent !== estimate) this.uniform.setExtent(nextIdx, measurement.extent)
            } else {
              discarded.push(measurement.key)
            }
          }
          for (const key of discarded) this.forgetMeasurement(key)
        }
      }
    } else {
      this.uniformMode = true
    }

    this.source = source
    this.axis = axis
    this.width = width
    this.align = align
    this.revision = revision
    this.gap = gap
    return { reordered, anchorIndex }
  }

  private updateExtents(
    source: LazyListSource,
    viewport: ListViewport,
    previousAnchor: { key: Key; index: number; inset: number } | undefined,
  ): { reordered: boolean; anchorIndex: number | undefined } {
    if (typeof source.estimate === "number") {
      return this.updateUniformExtents(source, viewport, previousAnchor)
    }
    const { axis, width, align, revision, gap } = viewport
    const wasUniform = this.uniformMode
    if (wasUniform) {
      this.uniform.reset(0, 0, 0)
      this.uniformMode = false
    }
    const previous = this.source
    const resized = previous?.renderItem !== source.renderItem || this.axis !== axis || this.revision !== revision ||
      (axis !== "horizontal" && (this.width !== width || this.align !== align))
    const changed = wasUniform || previous?.items !== source.items || previous.itemKey !== source.itemKey
    const estimateChanged = previous?.estimate !== source.estimate
    const gapChanged = this.gap !== gap
    let reordered = false
    if (changed || resized || estimateChanged || gapChanged) {
      let keys: Key[] | undefined
      let edit: ListEditRange = { start: this.index.length, removed: 0, inserted: 0 }
      if (changed && !this.index.length) edit = { start: 0, removed: 0, inserted: source.items.length }
      else if (changed) {
        // Plain arrays can change the results of opaque callbacks even when the references match.
        keys = new Array<Key>(source.items.length)
        for (let i = 0; i < keys.length; i++) keys[i] = source.itemKey(source.items[i])
        const limit = Math.min(keys.length, this.index.length)
        const start = this.index.matchingEdge(source.items, keys, limit, false)
        const suffix = this.index.matchingEdge(source.items, keys, limit - start, true)
        edit = { start, removed: this.index.length - start - suffix, inserted: keys.length - start - suffix }
      }
      const refresh = resized || estimateChanged || (keys !== undefined && typeof source.estimate === "function")
      reordered = this.replaceExtents(source, axis, gap, edit, keys, resized, refresh, changed, estimateChanged)
    }
    this.source = source
    this.axis = axis
    this.width = width
    this.align = align
    this.revision = revision
    this.gap = gap
    return { reordered, anchorIndex: undefined }
  }

  private replaceExtents(
    source: LazyListSource, axis: ScrollAxis, gap: number, edit: ListEditRange,
    keys: readonly Key[] | undefined, resized: boolean, refresh: boolean,
    changed: boolean, estimateChanged: boolean,
  ): boolean {
    const { start, removed, inserted } = edit
    const oldEnd = start + removed
    const shift = inserted - removed
    const rows = new Map<Key, ListEntry>()
    const changes: { row: ListEntry; extent: number }[] = []
    const discarded: Key[] = []

    const extentFor = (item: unknown, index: number, key: Key): number => {
      const measured = !resized && this.measured.get(key)
      if (measured) {
        if (Object.is(measured.item, item) && measured.validAt(index)) return measured.extent
        discarded.push(key)
      }
      return estimateItem(source.estimate, item, index, key, axis)
    }
    const refreshRow = (row: ListEntry, index: number) => {
      const extent = extentFor(row.item, index, row.key)
      if (extent !== row.extent) changes.push({ row, extent })
    }

    // Pure container resize (items & estimate unchanged): only previously measured rows can differ
    // from their estimate, avoiding an O(N) scan over all unmeasured rows.
    const resizeOnly = resized && !changed && !estimateChanged

    // Stage all callbacks and duplicate checks before publishing any change to keys, sizes or measurements.
    if (resizeOnly) {
      for (const key of this.measured.keys()) {
        const row = this.index.get(key)
        if (row) refreshRow(row, row.index)
      }
    } else if (refresh) {
      this.index.visit(0, start, refreshRow)
    }
    let lastOldIndex = start - 1
    let reordered = false
    const previous = this.index.length ? this.index : undefined
    const fixed = typeof source.estimate === "number" ? source.estimate : undefined
    for (let i = start; i < start + inserted; i++) {
      const item = source.items[i]
      const key = keys ? keys[i] : source.itemKey(item)
      const old = previous?.get(key)
      const row = old && Object.is(old.item, item) ? old : new ListEntry(key, item, fixed ?? 0)
      const oldIndex = old?.index
      rows.set(key, row)
      // Each incoming row must add a distinct key, and can only replace a key inside the edited range.
      if (rows.size !== i - start + 1 || (oldIndex !== undefined && (oldIndex < start || oldIndex >= oldEnd))) {
        throw new Error(`Duplicate LazyList item key: ${key}`)
      }
      if (oldIndex !== undefined) {
        if (oldIndex < lastOldIndex) reordered = true
        lastOldIndex = oldIndex
      }
      if (row === old) {
        if (fixed === undefined || refresh || this.indexedMeasurements.has(key)) refreshRow(row, i)
      } else {
        if (old && this.measured.has(key)) discarded.push(key)
        if (fixed === undefined) row.extent = estimateItem(source.estimate, item, i, key, axis)
      }
    }

    if (!resizeOnly && (refresh || (shift !== 0 && typeof source.estimate === "function"))) {
      this.index.visit(oldEnd, this.index.length, (row, i) => refreshRow(row, i + shift))
    } else if (shift !== 0 && oldEnd < this.index.length) {
      // Shifting a retained range preserves its internal distances. Only index-reading measurements can expire.
      for (const key of this.indexedMeasurements) {
        const row = this.index.get(key)!
        if (row.index >= oldEnd) refreshRow(row, row.index + shift)
      }
    }

    if (resized) {
      for (const measurement of this.measured.values()) measurement.track(undefined)
      this.measured.clear()
      this.widths.clear()
      this.widestWidth = 0
      this.widthDirty = false
    } else {
      if (removed > this.measured.size) {
        for (const key of this.measured.keys()) {
          const i = this.itemIndex(key)!
          if (i >= start && i < oldEnd && !rows.has(key)) this.forgetMeasurement(key)
        }
      } else this.index.visit(start, oldEnd, row => { if (!rows.has(row.key)) this.forgetMeasurement(row.key) })
      for (const key of discarded) this.forgetMeasurement(key)
    }
    this.index.replace(start, removed, rows, gap)
    this.index.apply(changes)
    return reordered
  }

  private forgetMeasurement(key: Key): void {
    this.measured.get(key)?.track(undefined)
    this.measured.delete(key)
    this.setWidth(key, undefined)
  }
}

function estimateItem(estimate: LazyListSource["estimate"], item: unknown, index: number, key: Key, axis: ScrollAxis): number {
  if (typeof estimate === "number") return estimate
  const value = estimate(item, index)
  if (Number.isFinite(value) && value > 0) return value
  const prop = axis === "horizontal" ? "estimatedItemWidth" : "estimatedItemHeight"
  throw new RangeError(`LazyList ${prop} for item ${key} must be positive and finite.`)
}

function validateEstimate(value: unknown, key: string): asserts value is LazyListProps<unknown>["estimatedItemHeight"] {
  if (value !== undefined && typeof value !== "function" && (typeof value !== "number" || !Number.isFinite(value) || value <= 0)) {
    throw new RangeError(`LazyList ${key} must be positive and finite.`)
  }
}

function validateOverscan(value: unknown): void {
  if (value !== undefined && (typeof value !== "number" || !Number.isFinite(value) || value < 0)) {
    throw new RangeError("LazyList overscan must be non-negative and finite.")
  }
}

/** Attach a one-dimensional item order and its geometry to an ordinary scroll viewport. */
export function createLazyStackLayout(state: LazyListState, props: LazyListProps<unknown>): LayoutProtocol {
  const initialEstimate = props.axis === "horizontal" ? "estimatedItemWidth" : "estimatedItemHeight"
  validateEstimate(props[initialEstimate], initialEstimate)
  validateOverscan(props.overscan)
  return defineHostLayout({
    idealWidth(node) {
      return node.padding.horizontal
    },

    measure(node, width) {
      node.contentWidth = width
      node.contentHeight = 0
      return 0
    },

    place() {
      // Mounted window children are placed during viewport layout once viewport bounds and scroll offset are known.
    },

    viewport: {
      items: state,
      setInput(key, value) {
        if (key === "grow" && value === undefined) {
          if (props.grow !== 1) { props.grow = 1; state.invalidate() }
          return true
        }
        if (key === "axis") {
          const estimate = value === "horizontal" ? "estimatedItemWidth" : "estimatedItemHeight"
          validateEstimate(props[estimate], estimate)
        }
        if (key === "overscan") validateOverscan(value)
        if (key !== "estimatedItemHeight" && key !== "estimatedItemWidth") return false
        validateEstimate(value, key)
        const previous = props[key] ?? 64
        props[key] = value
        if ((key === "estimatedItemWidth") === (props.axis === "horizontal") && !Object.is(previous, value ?? 64)) {
          state.invalidate()
        }
        return true
      },
      invalidate() {
        state.invalidate()
      },

      layout(node, input, context): LayoutViewportResult | undefined {
        const spec = node.spec
        const { width, height } = node.bounds
        if (spec.kind !== "scroll" || width <= 0 || height <= 0) return
        const { axis = "vertical", align, gap } = spec.props
        const horizontal = axis === "horizontal"
        const mainAxis = horizontal ? "width" : "height"
        const coordinate = horizontal ? "x" : "y"
        const padding = node.padding
        const innerWidth = Math.max(0, width - padding.horizontal)
        const source: LazyListSource = {
          items: props.items, itemKey: props.itemKey, renderItem: props.renderItem, overscan: props.overscan,
          estimate: (horizontal ? props.estimatedItemWidth : props.estimatedItemHeight) ?? 64,
        }
        const window = state.layoutWindow(source, {
          ...input, axis, width: innerWidth, extent: horizontal ? width : height, align,
          leadingPadding: horizontal ? padding.left : padding.top,
          paddingExtent: horizontal ? padding.horizontal : padding.vertical,
          gap: dimension(gap), revision: context.revision,
        }, item => {
          let itemWidth = innerWidth
          if (horizontal) itemWidth = context.idealWidth(item, mainAxis)
          else if (axis === "both") itemWidth = Math.max(innerWidth, context.idealWidth(item, mainAxis))
          context.measure(item, itemWidth, mainAxis)
        })
        node.contentWidth = horizontal ? window.contentExtent :
          axis === "both" ? Math.max(width, window.widestWidth + padding.horizontal) : width
        node.contentHeight = horizontal ? height : window.contentExtent
        let retainedShift: number | undefined
        placeWindowChildren(
          node,
          context,
          horizontal,
          align ?? (horizontal ? "start" : "stretch"),
          window.starts,
          (child, start) => {
            if (child.layoutParent === node && retainedShift === undefined) {
              retainedShift = start - child.bounds[coordinate]
            }
          },
        )
        const coveredExtent = window.coveredEnd - window.coveredStart
        const coverage = horizontal
          ? { x: window.coveredStart, y: 0, width: coveredExtent, height: node.contentHeight }
          : { x: 0, y: window.coveredStart, width: node.contentWidth, height: coveredExtent }
        const extent = { x: 0, y: 0, width: node.contentWidth, height: node.contentHeight }
        const maxX = Math.max(0, extent.width - width)
        let x = horizontal ? window.offset : 0
        let writeHorizontalOffset = false
        if (!horizontal && axis === "both") {
          const currentX = clampScroll(input.offsetX, maxX)
          const requestedX = resolveScrollAxisRequest(input.request, true, innerWidth, maxX, currentX)
          if (requestedX !== undefined) {
            x = requestedX
            writeHorizontalOffset = true
          } else {
            x = currentX
          }
        }
        const visible = visibleScrollWindow(extent, node.bounds, x, horizontal ? 0 : window.offset)
        return {
          window: { axis: horizontal ? "horizontal" : "vertical", extent, coverage, visible }, writeHorizontalOffset,
          handledRequest: window.handledRequest, retainedShift,
        }
      },
    },
  })
}
