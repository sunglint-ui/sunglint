import type { Key } from "../runtime/views"

const blockSize = 128

/** A key identifies a row; its absolute index is derived from its current block. */
export class ListEntry {
  block!: RowBlock
  slot = 0

  constructor(readonly key: Key, readonly item: unknown, public extent: number) {}

  get index(): number { return this.block.start + this.slot }
}

class RowBlock {
  start = 0
  ordinal = 0
  sum = 0
  private prefix?: Float64Array
  private validPrefix = 0

  constructor(readonly rows: ListEntry[]) {
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]
      row.block = this
      row.slot = i
      this.sum += row.extent
    }
  }

  resize(row: ListEntry, extent: number): number {
    const delta = extent - row.extent
    if (delta !== 0) {
      row.extent = extent
      this.sum += delta
      this.validPrefix = Math.min(this.validPrefix, row.slot)
    }
    return delta
  }

  /** Prefixes exclude the gap so a spacing change can reuse every row size. */
  starts(): Float64Array {
    const prefix = this.prefix ??= new Float64Array(this.rows.length + 1)
    for (let i = this.validPrefix; i < this.rows.length; i++) prefix[i + 1] = prefix[i] + this.rows[i].extent
    this.validPrefix = this.rows.length
    return prefix
  }
}

/** A Fenwick tree over bounded row blocks. Only the blocks bordering an edit need new slots. */
export class ListIndex {
  private blocks: RowBlock[] = []
  private sums: Float64Array = new Float64Array(1)
  private byKey = new Map<Key, ListEntry>()
  private gap = 0
  length = 0

  clear(): void {
    this.blocks = []
    this.sums = new Float64Array(1)
    this.byKey.clear()
    this.gap = 0
    this.length = 0
  }

  get(key: Key): ListEntry | undefined { return this.byKey.get(key) }

  at(index: number): ListEntry {
    const block = this.blockAt(index)
    return block.rows[index - block.start]
  }

  private blockAt(index: number): RowBlock {
    let low = 0
    let high = this.blocks.length
    while (low + 1 < high) {
      const mid = (low + high) >>> 1
      if (this.blocks[mid].start <= index) low = mid
      else high = mid
    }
    return this.blocks[low]
  }

  visit(start: number, end: number, fn: (row: ListEntry, index: number) => void): void {
    if (start >= end) return
    let blockIndex = this.blockAt(start).ordinal
    for (let index = start; index < end; blockIndex++) {
      const block = this.blocks[blockIndex]
      const stop = Math.min(end, block.start + block.rows.length)
      for (; index < stop; index++) fn(block.rows[index - block.start], index)
    }
  }

  /** Compare a snapshot with entries actually consumed, including when the previous array was mutated. */
  matchingEdge(items: readonly unknown[], keys: readonly Key[] | undefined, limit: number, fromEnd: boolean): number {
    const step = fromEnd ? -1 : 1
    let index = fromEnd ? items.length - 1 : 0
    let blockIndex = fromEnd ? this.blocks.length - 1 : 0
    let matched = 0
    while (matched < limit) {
      const rows = this.blocks[blockIndex].rows
      const count = Math.min(limit - matched, rows.length)
      let slot = fromEnd ? rows.length - 1 : 0
      for (let i = 0; i < count; i++, slot += step, index += step) {
        const row = rows[slot]
        if (!Object.is(row.item, items[index]) || (keys && !Object.is(row.key, keys[index]))) return matched + i
      }
      matched += count
      blockIndex += step
    }
    return matched
  }

  replace(start: number, removed: number, inserted: Map<Key, ListEntry>, gap: number): void {
    const insertedCount = inserted.size
    if (removed || insertedCount) {
      const end = start + removed
      let first = start > 0 ? this.blockAt(start - 1).ordinal : 0
      let after = end < this.length ? this.blockAt(end).ordinal + 1 : this.blocks.length
      const left = this.blocks[first]
      const right = this.blocks[after - 1]
      // A splice between complete blocks can keep both. Absorb short edge blocks as the sequence grows.
      if (start > 0 && left.start + left.rows.length === start && left.rows.length >= blockSize / 2) first++
      if (end < this.length && right.start === end && right.rows.length >= blockSize / 2) after--
      const keptBefore = start - (this.blocks[first]?.start ?? this.length)
      const keptAfter = (this.blocks[after]?.start ?? this.length) - end
      const edgeCount = keptBefore + insertedCount + keptAfter
      // Interior blocks stay at least half full; the two outside blocks can grow from either end.
      if (edgeCount > 0 && edgeCount < blockSize / 2 && first > 0 && after < this.blocks.length) first--
      let rows: ListEntry[]
      if (removed === this.length) {
        this.byKey = inserted
        rows = new Array<ListEntry>(insertedCount)
        let write = 0
        for (const row of inserted.values()) rows[write++] = row
      } else if (removed > this.length / 2) {
        // Reuse the newly built Map when replacing more than half the list to avoid deleting and
        // re-inserting O(N) keys into the previous Map (which causes ~2x Map rehash churn).
        const keptStart = this.blocks[first]?.start ?? this.length
        const keptEnd = this.blocks[after]?.start ?? this.length
        rows = new Array<ListEntry>((start - keptStart) + insertedCount + (keptEnd - end))
        let write = 0
        this.visit(keptStart, start, row => { rows[write++] = row })
        for (const row of inserted.values()) rows[write++] = row
        this.visit(end, keptEnd, row => { rows[write++] = row })
        this.visit(0, start, row => inserted.set(row.key, row))
        this.visit(end, this.length, row => inserted.set(row.key, row))
        this.byKey = inserted
      } else {
        this.visit(start, end, row => this.byKey.delete(row.key))
        const keptStart = this.blocks[first]?.start ?? this.length
        const keptEnd = this.blocks[after]?.start ?? this.length
        rows = new Array<ListEntry>((start - keptStart) + insertedCount + (keptEnd - end))
        let write = 0
        this.visit(keptStart, start, row => { rows[write++] = row })
        for (const row of inserted.values()) {
          this.byKey.set(row.key, row)
          rows[write++] = row
        }
        this.visit(end, keptEnd, row => { rows[write++] = row })
      }
      const count = Math.ceil(rows.length / blockSize)
      const replacements: RowBlock[] = []
      for (let i = 0; i < count; i++) {
        const begin = Math.floor(i * rows.length / count)
        const end = Math.floor((i + 1) * rows.length / count)
        replacements.push(new RowBlock(rows.slice(begin, end)))
      }
      this.blocks = this.blocks.slice(0, first).concat(replacements, this.blocks.slice(after))
      this.length += insertedCount - removed
    } else if (gap === this.gap) return
    this.gap = gap
    this.rebuildSums()
  }

  private rebuildSums(): void {
    const blocks = this.blocks
    if (this.sums.length !== blocks.length + 1) this.sums = new Float64Array(blocks.length + 1)
    else this.sums.fill(0)
    let start = 0
    for (let i = 1; i <= blocks.length; i++) {
      const block = blocks[i - 1]
      block.start = start
      block.ordinal = i - 1
      start += block.rows.length
      this.sums[i] += block.sum + block.rows.length * this.gap
      const parent = i + (i & -i)
      if (parent <= blocks.length) this.sums[parent] += this.sums[i]
    }
  }

  set(row: ListEntry, extent: number): void {
    const delta = row.block.resize(row, extent)
    if (delta === 0) return
    for (let i = row.block.ordinal + 1; i < this.sums.length; i += i & -i) this.sums[i] += delta
  }

  apply(changes: readonly { row: ListEntry; extent: number }[]): void {
    if (changes.length <= this.blocks.length) {
      for (const { row, extent } of changes) this.set(row, extent)
    } else {
      for (const { row, extent } of changes) row.block.resize(row, extent)
      this.rebuildSums()
    }
  }

  get total(): number { return this.length ? Math.max(0, this.startOf(this.length) - this.gap) : 0 }

  startOf(index: number): number {
    let count = this.blocks.length
    let sum = 0
    if (index < this.length) {
      const block = this.blockAt(index)
      const slot = index - block.start
      sum = block.starts()[slot] + slot * this.gap
      count = block.ordinal
    }
    for (let i = count; i > 0; i -= i & -i) sum += this.sums[i]
    return sum
  }

  indexAt(offset: number): number {
    if (offset <= 0 || this.length === 0) return 0
    let before = 0
    for (let step = 2 ** Math.floor(Math.log2(this.blocks.length)); step >= 1; step /= 2) {
      const next = before + step
      if (next >= this.sums.length || this.sums[next] > offset) continue
      offset -= this.sums[next]
      before = next
    }
    const block = this.blocks[before]
    if (!block) return this.length - 1
    const prefix = block.starts()
    let low = 0
    let high = block.rows.length
    while (low + 1 < high) {
      const mid = (low + high) >>> 1
      if (prefix[mid] + mid * this.gap <= offset) low = mid
      else high = mid
    }
    return block.start + low
  }

  firstIndexAt(offset: number): number {
    const index = this.indexAt(offset)
    if (index === 0 || this.gap !== 0 || this.at(index - 1).extent !== 0) return index
    // Include all zero-sized rows at the same start, even across block boundaries.
    const start = this.startOf(index)
    let low = 0
    let high = index
    while (low < high) {
      const mid = (low + high) >>> 1
      if (this.startOf(mid) < start) low = mid + 1
      else high = mid
    }
    return low
  }
}

function lowerBound(sorted: readonly number[], target: number): number {
  let low = 0
  let high = sorted.length
  while (low < high) {
    const mid = (low + high) >>> 1
    if (sorted[mid] < target) low = mid + 1
    else high = mid
  }
  return low
}

/**
 * O(1)-memory / O(log K) prefix-sum index for constant-estimate lists where only K << N rows
 * have measured extents differing from `estimate`. Avoids allocating per-item objects or Maps.
 */
export class SparseUniformIndex {
  length = 0
  estimate = 0
  gap = 0
  // Strictly ascending indices whose measured extent != estimate, plus prefix delta sum[0..K].
  private ovIndex: number[] = []
  private ovExtent: number[] = []
  private ovPrefix: number[] = [0]

  reset(length: number, estimate: number, gap: number): void {
    this.length = length
    this.estimate = estimate
    this.gap = gap
    this.clearOverrides()
  }

  setGap(gap: number): void {
    this.gap = gap
  }

  clearOverrides(): void {
    if (this.ovIndex.length === 0) return
    this.ovIndex.length = 0
    this.ovExtent.length = 0
    this.ovPrefix.length = 1
    this.ovPrefix[0] = 0
  }

  get overrideCount(): number { return this.ovIndex.length }

  get total(): number {
    if (this.length === 0) return 0
    const totalDelta = this.ovPrefix[this.ovIndex.length]
    return Math.max(0, this.length * this.estimate + (this.length - 1) * this.gap + totalDelta)
  }

  extentAt(index: number): number {
    if (this.ovIndex.length === 0) return this.estimate
    const pos = lowerBound(this.ovIndex, index)
    return pos < this.ovIndex.length && this.ovIndex[pos] === index ? this.ovExtent[pos] : this.estimate
  }

  startOf(index: number): number {
    const stride = this.estimate + this.gap
    if (this.ovIndex.length === 0) return index * stride
    const pos = lowerBound(this.ovIndex, index)
    return index * stride + this.ovPrefix[pos]
  }

  setExtent(index: number, extent: number): void {
    const delta = extent - this.estimate
    const count = this.ovIndex.length
    if (count === 0) {
      if (delta === 0) return
      this.ovIndex.push(index)
      this.ovExtent.push(extent)
      this.ovPrefix.push(delta)
      return
    }
    const pos = lowerBound(this.ovIndex, index)
    if (pos < count && this.ovIndex[pos] === index) {
      const previous = this.ovExtent[pos]
      if (previous === extent) return
      if (delta === 0) {
        const diff = this.estimate - previous
        this.ovIndex.splice(pos, 1)
        this.ovExtent.splice(pos, 1)
        this.ovPrefix.splice(pos + 1, 1)
        for (let i = pos + 1; i < this.ovPrefix.length; i++) this.ovPrefix[i] += diff
      } else {
        const diff = extent - previous
        this.ovExtent[pos] = extent
        for (let i = pos + 1; i < this.ovPrefix.length; i++) this.ovPrefix[i] += diff
      }
      return
    }
    if (delta === 0) return
    this.ovIndex.splice(pos, 0, index)
    this.ovExtent.splice(pos, 0, extent)
    this.ovPrefix.splice(pos + 1, 0, this.ovPrefix[pos] + delta)
    for (let i = pos + 2; i < this.ovPrefix.length; i++) this.ovPrefix[i] += delta
  }

  indexAt(offset: number): number {
    if (offset <= 0 || this.length === 0) return 0
    const stride = this.estimate + this.gap
    const count = this.ovIndex.length
    if (count === 0) {
      return Math.min(this.length - 1, Math.floor(offset / stride))
    }
    // Check if offset lies strictly before the first override.
    const firstIdx = this.ovIndex[0]
    if (firstIdx * stride > offset) {
      return Math.min(firstIdx - 1, Math.floor(offset / stride))
    }
    // Binary search for the largest k in [0, count) with startOf(ovIndex[k]) <= offset.
    let low = 0
    let high = count
    while (low + 1 < high) {
      const mid = (low + high) >>> 1
      if (this.ovIndex[mid] * stride + this.ovPrefix[mid] <= offset) low = mid
      else high = mid
    }
    const idx = this.ovIndex[low]
    const start = idx * stride + this.ovPrefix[low]
    const afterOverride = start + this.ovExtent[low] + this.gap
    if (offset < afterOverride) return idx
    const limit = low + 1 < count ? this.ovIndex[low + 1] - 1 : this.length - 1
    if (idx + 1 > limit) return idx
    return Math.min(limit, idx + 1 + Math.floor((offset - afterOverride) / stride))
  }

  firstIndexAt(offset: number): number {
    let index = this.indexAt(offset)
    if (index === 0 || this.gap !== 0 || this.ovIndex.length === 0) return index
    // Since estimate > 0, only override entries can have extent === 0.
    let pos = lowerBound(this.ovIndex, index - 1)
    while (index > 0 && pos < this.ovIndex.length && this.ovIndex[pos] === index - 1 && this.ovExtent[pos] === 0) {
      index--
      pos--
      if (pos < 0) break
    }
    return index
  }
}
