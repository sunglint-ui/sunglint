/**
 * Tier-1 bounded Two-Generation Line Cache (`TwoGenLineCache`) — Axiom A4 & A1.
 *
 * - Partitioned per bucket key (`(locale, font, whiteSpace, letterSpacing, direction)` or `(locale, font, rtl)`).
 * - Hot hit in `curr`: O(1) zero-write lookup (no LRU linked-list churn or Map delete+set).
 * - Next-hot hit in `prev`: promotes into `curr` outside placement; inside placement reads the
 *   stable snapshot and stages promotion in `pending` so no live entry can be self-evicted.
 * - Full `curr` rotation: `prev = curr; curr = new Map()` avoids full-cache wipe jitter.
 * - Long lines (`text.length > maxLineLen`) bypass the cache completely.
 * - `invalidate()` atomically bumps `fontEpoch` and clears all generations and pending entries.
 */

export interface TwoGenBucket<V> {
  curr: Map<string, V>
  prev: Map<string, V>
}

export interface TwoGenCacheOptions {
  readonly maxEntriesPerGen?: number
  readonly maxLineLen?: number
  readonly maxBuckets?: number
}

export class TwoGenLineCache<V> {
  readonly maxEntriesPerGen: number
  readonly maxLineLen: number
  readonly maxBuckets: number
  private readonly byBucket = new Map<string, TwoGenBucket<V>>()
  private pending?: Map<string, Map<string, V>>
  private placementDepth = 0
  private fontEpoch = 1

  constructor(options: TwoGenCacheOptions = {}) {
    this.maxEntriesPerGen = options.maxEntriesPerGen ?? 4096
    this.maxLineLen = options.maxLineLen ?? 256
    this.maxBuckets = options.maxBuckets ?? 128
  }

  get epoch(): number {
    return this.fontEpoch
  }

  get inPlacement(): boolean {
    return this.placementDepth > 0
  }

  /** Enter a deferred-admission placement scope (Axiom A4). */
  beginPlacement(): void {
    this.placementDepth++
    if (!this.pending) this.pending = new Map()
  }

  /** Atomically admit staged entries into `(curr, prev)` once the outermost placement finishes. */
  commitPlacement(): void {
    if (this.placementDepth === 0) return
    this.placementDepth--
    if (this.placementDepth > 0) return
    const staged = this.pending
    this.pending = undefined
    if (!staged || staged.size === 0) return
    for (const [bucketKey, entries] of staged) {
      const bucket = this.ensureBucket(bucketKey)
      for (const [key, value] of entries) {
        this.admit(bucket, key, value)
      }
    }
  }

  /** Discard staged entries without mutating resident `(curr, prev)` generations. */
  abortPlacement(): void {
    if (this.placementDepth === 0) return
    this.placementDepth--
    if (this.placementDepth === 0) {
      this.pending = undefined
    }
  }

  /** Atomically bump `fontEpoch` and clear all buckets and pending entries. */
  invalidate(): void {
    this.fontEpoch++
    this.byBucket.clear()
    if (this.pending) this.pending.clear()
  }

  /** Lookup a cached entry without mutating `curr` on a hot hit. */
  get(bucketKey: string, key: string): V | undefined {
    if (key.length > this.maxLineLen) return undefined
    const bucket = this.byBucket.get(bucketKey)
    if (bucket) {
      const hot = bucket.curr.get(key)
      if (hot !== undefined) return hot
      const warm = bucket.prev.get(key)
      if (warm !== undefined) {
        if (this.placementDepth > 0) {
          this.stage(bucketKey, key, warm)
        } else {
          this.admit(bucket, key, warm)
        }
        return warm
      }
    }
    return this.pending?.get(bucketKey)?.get(key)
  }

  /** Admit an entry (or stage into `pending` if inside placement). Long keys bypass. */
  set(bucketKey: string, key: string, value: V): void {
    if (key.length > this.maxLineLen) return
    if (this.placementDepth > 0) {
      this.stage(bucketKey, key, value)
      return
    }
    this.admit(this.ensureBucket(bucketKey), key, value)
  }

  /** Inspect bucket generation sizes (for diagnostics & formal tests). */
  inspectBucket(bucketKey: string): { currSize: number; prevSize: number; pendingSize: number } {
    const bucket = this.byBucket.get(bucketKey)
    const pendingBucket = this.pending?.get(bucketKey)
    return {
      currSize: bucket?.curr.size ?? 0,
      prevSize: bucket?.prev.size ?? 0,
      pendingSize: pendingBucket?.size ?? 0,
    }
  }

  private ensureBucket(bucketKey: string): TwoGenBucket<V> {
    let bucket = this.byBucket.get(bucketKey)
    if (!bucket) {
      if (this.byBucket.size >= this.maxBuckets) {
        const oldest = this.byBucket.keys().next().value
        if (oldest !== undefined) this.byBucket.delete(oldest)
      }
      bucket = { curr: new Map(), prev: new Map() }
      this.byBucket.set(bucketKey, bucket)
    }
    return bucket
  }

  private stage(bucketKey: string, key: string, value: V): void {
    let staged = this.pending
    if (!staged) this.pending = staged = new Map()
    let entries = staged.get(bucketKey)
    if (!entries) {
      entries = new Map()
      staged.set(bucketKey, entries)
    }
    entries.set(key, value)
  }

  private admit(bucket: TwoGenBucket<V>, key: string, value: V): void {
    if (bucket.curr.has(key)) {
      bucket.curr.set(key, value)
      return
    }
    bucket.prev.delete(key)
    if (bucket.curr.size >= this.maxEntriesPerGen) {
      bucket.prev = bucket.curr
      bucket.curr = new Map()
    }
    bucket.curr.set(key, value)
  }
}
