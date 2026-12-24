import type { FrameLifetime } from "./frame-scheduler"

export class EffectQueue {
  private readonly pending = new Set<() => void>()

  constructor(private readonly wake: () => void) {}

  get hasWork(): boolean {
    return this.pending.size > 0
  }

  schedule(run: () => void): void {
    if (this.pending.has(run)) return
    this.pending.add(run)
    this.wake()
  }

  flush(frame?: FrameLifetime): void {
    if (!this.hasWork) return
    const pending = [...this.pending]
    for (const run of pending) {
      if (frame?.isDisposed) break
      if (this.pending.delete(run)) run()
    }
  }
}
