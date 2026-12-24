export interface CacheClock {
  now(): number
  schedule?(delayMs: number, expire: () => void): () => void
}

export const wallClock: CacheClock = { now: Date.now }

/** One host timer for the earliest idle entry, independent of rendering or acquisition. */
export class CacheExpiry {
  private timer?: { deadline: number; cancel: () => void }

  constructor(private readonly clock: CacheClock, private readonly expire: () => void) {}

  update(deadline: number): void {
    if (!this.clock.schedule || this.timer?.deadline === deadline) return
    this.clear()
    if (!Number.isFinite(deadline)) return
    const cancel = this.clock.schedule(Math.max(0, deadline - this.clock.now()), () => {
      this.timer = undefined
      this.expire()
    })
    this.timer = { deadline, cancel }
  }

  clear(): void {
    this.timer?.cancel()
    this.timer = undefined
  }
}
