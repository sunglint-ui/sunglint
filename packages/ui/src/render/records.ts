const blockShift = 6

/** A growable table of fixed-size GPU records that remembers which records changed since the last upload. */
export class Records {
  private data: Uint32Array<ArrayBuffer>
  /** One flag per changed record, and one per block of records that holds a changed one. */
  private dirty: Uint8Array
  private dirtyBlocks: Uint8Array
  private readonly pendingBlocks: number[] = []
  private readonly free = new Map<number, number[]>()
  private next = 0
  private length = 0

  constructor(private readonly words: number) {
    this.data = new Uint32Array(16 * words)
    this.dirty = new Uint8Array(16)
    this.dirtyBlocks = new Uint8Array(1)
  }

  get byteLength(): number {
    return this.data.byteLength
  }

  /** Reserve `count` consecutive records. Their contents are undefined until written. */
  allocate(count = 1): number {
    const reused = this.free.get(count)?.pop()
    if (reused !== undefined) return reused
    const index = this.next
    this.next += count
    return index
  }

  /** A failed growth leaves the previous live ranges and upload length intact. */
  allocateReserved(count: number): number {
    const first = this.allocate(count)
    try {
      this.ensureCapacity(first + count)
      return first
    } catch (error) {
      this.release(first, count)
      throw error
    }
  }

  release(index: number, count = 1): void {
    const free = this.free.get(count)
    if (free) free.push(index)
    else this.free.set(count, [index])
  }

  /** Write consecutive, already packed records. */
  writePacked(index: number, values: Uint32Array): boolean {
    return this.writePackedCount(index, values, values.length / this.words)
  }

  /** Write `count` consecutive already-packed records from the prefix of `values` without allocating a subarray. */
  writePackedCount(index: number, values: Uint32Array, count: number): boolean {
    if (count <= 0) return false
    const { words } = this
    this.reserve(index + count)
    const { data } = this
    if (count === 1) {
      // One record, as placements and instances write: compare first and copy only on a change.
      const offset = index * words
      let at = 0
      while (at < words && data[offset + at] === values[at]) at++
      if (at === words) return false
      for (let i = 0; i < words; i++) data[offset + i] = values[i]
      this.mark(index)
      return true
    }
    let anyChanged = false
    for (let record = 0, from = 0, to = index * words; record < count; record++) {
      let changed = false
      for (const end = from + words; from < end; from++, to++) {
        if (data[to] !== values[from]) {
          data[to] = values[from]
          changed = true
        }
      }
      if (changed) { this.mark(index + record); anyChanged = true }
    }
    return anyChanged
  }

  /** Write a single u32 word in a 1-word-per-record table (e.g. paint uniforms). */
  writeWord(index: number, value: number): boolean {
    this.reserve(index + 1)
    const at = index * this.words
    if (this.data[at] === value) return false
    this.data[at] = value
    this.mark(index)
    return true
  }

  private mark(index: number): void {
    this.dirty[index] = 1
    const block = index >> blockShift
    if (!this.dirtyBlocks[block]) {
      this.dirtyBlocks[block] = 1
      this.pendingBlocks.push(block)
    }
  }

  private reserve(length: number): void {
    if (length <= this.length) return
    this.ensureCapacity(length)
    this.length = length
  }

  private ensureCapacity(length: number): void {
    if (length * this.words <= this.data.length) return
    const capacity = Math.max(2 * this.dirty.length, length)
    const data = new Uint32Array(capacity * this.words)
    data.set(this.data)
    const dirty = new Uint8Array(capacity)
    dirty.set(this.dirty)
    const blocks = new Uint8Array((capacity >> blockShift) + 1)
    blocks.set(this.dirtyBlocks)
    this.data = data
    this.dirty = dirty
    this.dirtyBlocks = blocks
  }

  /** Consume the dirty ranges. Copy bytes before returning from write, and request a full upload for new storage. */
  flush(write: (data: ArrayBuffer, byteOffset: number, byteLength: number) => void, full = false): number {
    const { dirty, dirtyBlocks, pendingBlocks, length } = this
    const stride = this.words * 4
    const data = this.data.buffer
    if (full) {
      if (length) write(data, 0, length * stride)
      dirty.fill(0)
      dirtyBlocks.fill(0)
      pendingBlocks.length = 0
      return length
    }
    if (pendingBlocks.length === 0) return 0
    if (pendingBlocks.length > 1) pendingBlocks.sort((a, b) => a - b)
    let written = 0
    let start = -1
    let end = 0
    for (const block of pendingBlocks) {
      const first = block << blockShift
      // Keep one upload across consecutive blocks, but never scan or upload an unchanged block.
      if (start >= 0 && first !== end) {
        write(data, start * stride, (end - start) * stride)
        start = -1
      }
      dirtyBlocks[block] = 0
      end = Math.min(length, (block + 1) << blockShift)
      for (let index = first; index < end; index++) {
        if (dirty[index]) {
          dirty[index] = 0
          written++
          if (start < 0) start = index
        } else if (start >= 0) {
          write(data, start * stride, (index - start) * stride)
          start = -1
        }
      }
    }
    if (start >= 0) write(data, start * stride, (end - start) * stride)
    pendingBlocks.length = 0
    return written
  }
}
