/** Recency-ordered runs bounded by both entry count and retained text or glyphs. */
export class TextRunCache<T> {
  private readonly entries = new Map<string, T>()
  private readonly probation?: Set<string>
  private readonly probationCapacity: number
  private lastKey?: string
  private lastValue?: T
  private weight = 0

  constructor(
    private readonly maxEntries: number,
    private readonly maxWeight: number,
    private readonly weigh: (value: T) => number,
    probationary = false,
  ) {
    this.probationCapacity = probationary ? Math.max(maxEntries * 2, 16) : 0
    if (probationary) this.probation = new Set()
  }

  get size(): number {
    return this.entries.size
  }

  get totalWeight(): number {
    return this.weight
  }

  get probationSize(): number {
    return this.probation?.size ?? 0
  }

  get(key: string): T | undefined {
    if (key === this.lastKey) return this.lastValue
    const value = this.entries.get(key)
    if (value !== undefined) {
      this.entries.delete(key)
      this.entries.set(key, value)
      this.lastKey = key
      this.lastValue = value
    }
    return value
  }

  /**
   * 2-Hit probationary admission gate.
   * For probationary caches, the first miss records the key in the bounded probation set and
   * returns false (preventing transient reflow sweeps from polluting Main LRU); the second
   * observation promotes the key and returns true.
   */
  shouldAdmit(key: string, weight: number): boolean {
    if (weight > this.maxWeight / 4 || key.length > this.maxWeight / 4) return false
    if (!this.probation || this.entries.has(key)) return true
    if (this.probation.delete(key)) return true
    if (this.probation.size >= this.probationCapacity) {
      for (const oldest of this.probation) {
        this.probation.delete(oldest)
        break
      }
    }
    this.probation.add(key)
    return false
  }

  /** Insert or replace a run, applying probationary admission when enabled. */
  add(key: string, value: T): boolean {
    const existing = this.entries.get(key)
    const weight = this.weigh(value)
    if (existing !== undefined) {
      this.entries.delete(key)
      this.weight -= this.weigh(existing)
      if (key === this.lastKey) {
        this.lastKey = undefined
        this.lastValue = undefined
      }
      if (weight > this.maxWeight / 4 || key.length > this.maxWeight / 4) return false
      this.insertAdmitted(key, value, weight)
      return true
    }
    if (!this.shouldAdmit(key, weight)) return false
    this.insertAdmitted(key, value, weight)
    return true
  }

  /** Insert an entry already cleared by `shouldAdmit()`. */
  addAdmitted(key: string, value: T): void {
    const existing = this.entries.get(key)
    if (existing !== undefined) {
      this.entries.delete(key)
      this.weight -= this.weigh(existing)
      if (key === this.lastKey) {
        this.lastKey = undefined
        this.lastValue = undefined
      }
    }
    const weight = this.weigh(value)
    if (weight > this.maxWeight / 4 || key.length > this.maxWeight / 4) return
    this.insertAdmitted(key, value, weight)
  }

  private insertAdmitted(key: string, value: T, weight: number): void {
    this.entries.set(key, value)
    this.weight += weight
    this.lastKey = key
    this.lastValue = value
    this.evictTo(this.maxEntries, this.maxWeight)
  }

  private evictTo(maxEntries: number, maxWeight: number): number {
    let evicted = 0
    // Never retain a persistent MapIterator across LRU delete+set cycles: JSC pins dead OrderedHashMap
    // buffers on live iterators. Eviction walks only the oldest head entries on overflow misses.
    if (this.entries.size > maxEntries || this.weight > maxWeight) {
      for (const [oldKey, oldValue] of this.entries) {
        if (this.entries.size <= maxEntries && this.weight <= maxWeight) break
        this.entries.delete(oldKey)
        this.weight -= this.weigh(oldValue)
        evicted++
        if (oldKey === this.lastKey) {
          this.lastKey = undefined
          this.lastValue = undefined
        }
      }
    }
    return evicted
  }

  /** Shrink retained entries and probation metadata to `fraction` of configured capacity (0..1). */
  shrinkTo(fraction: number): number {
    if (fraction <= 0) {
      const evicted = this.entries.size
      this.clear()
      return evicted
    }
    if (fraction >= 1) return 0
    const targetEntries = Math.floor(this.maxEntries * fraction)
    const targetWeight = Math.floor(this.maxWeight * fraction)
    const evicted = this.evictTo(targetEntries, targetWeight)
    if (this.probation) {
      const targetProbation = Math.floor(this.probationCapacity * fraction)
      if (this.probation.size > targetProbation) {
        for (const oldKey of this.probation) {
          if (this.probation.size <= targetProbation) break
          this.probation.delete(oldKey)
        }
      }
    }
    return evicted
  }

  deleteIf(matches: (value: T) => boolean): void {
    for (const [key, value] of this.entries) {
      if (!matches(value)) continue
      this.entries.delete(key)
      this.weight -= this.weigh(value)
      if (key === this.lastKey) {
        this.lastKey = undefined
        this.lastValue = undefined
      }
    }
  }

  clear(): void {
    this.entries.clear()
    this.probation?.clear()
    this.lastKey = undefined
    this.lastValue = undefined
    this.weight = 0
  }
}
