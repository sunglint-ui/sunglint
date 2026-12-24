export const maxCachedTextLength = 256

/** Bounded insertion-order storage. Keep the eviction cursor across misses. */
export class PreparedEntries<T> {
  private readonly entries = new Map<string, T>()
  private oldest?: MapIterator<string>

  constructor(private readonly capacity = 1024) {}

  get(key: string): T | undefined { return this.entries.get(key) }

  set(key: string, entry: T): void {
    if (this.entries.size === this.capacity && !this.entries.has(key)) {
      this.oldest ??= this.entries.keys()
      this.entries.delete(this.oldest.next().value!)
    }
    this.entries.set(key, entry)
  }

  clear(): void {
    this.oldest = undefined
    this.entries.clear()
  }
}
