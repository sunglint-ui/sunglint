import type { Point } from "../runtime/views"

const CAPACITY = 20
const HORIZON_MS = 100
const PAUSE_CUTOFF_MS = 40
const DECAY_TIME_MS = 40
const MAX_VELOCITY = 8000

function clampVelocity(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.max(-MAX_VELOCITY, Math.min(MAX_VELOCITY, value))
}

/**
 * Allocation-free ring-buffer velocity estimator for pointer and trackpad streams.
 * Uses exponentially weighted linear regression over the recent 100ms window and
 * cuts off samples prior to a 40ms pause so holding still before release yields ~0 velocity.
 */
export class VelocityTracker {
  /** Packed [x0, y0, t0, x1, y1, t1, ...] ring buffer. */
  private readonly samples = new Float64Array(CAPACITY * 3)
  private head = 0
  private count = 0

  reset(): void {
    this.head = 0
    this.count = 0
  }

  addSample(x: number, y: number, timestamp: number): void {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(timestamp)) return
    if (this.count > 0) {
      const latestSlot = ((this.head - 1 + CAPACITY) % CAPACITY) * 3
      const prevTime = this.samples[latestSlot + 2]
      if (timestamp < prevTime) return
      if (timestamp === prevTime) {
        // Coalesce identical-timestamp samples by keeping the latest position.
        this.samples[latestSlot] = x
        this.samples[latestSlot + 1] = y
        return
      }
    }
    const slot = this.head * 3
    this.samples[slot] = x
    this.samples[slot + 1] = y
    this.samples[slot + 2] = timestamp
    this.head = (this.head + 1) % CAPACITY
    if (this.count < CAPACITY) this.count++
  }

  /** Estimate current instantaneous velocity in units per second. */
  velocity(now?: number): Point {
    if (this.count < 2) return { x: 0, y: 0 }
    const latestIdx = (this.head - 1 + CAPACITY) % CAPACITY
    const latestSlot = latestIdx * 3
    const latestTime = this.samples[latestSlot + 2]

    // If the caller passes a current time well past the last movement, treat as stopped.
    if (now !== undefined && Number.isFinite(now) && now - latestTime > PAUSE_CUTOFF_MS) {
      return { x: 0, y: 0 }
    }

    // Walk backward from the latest sample to find the active window.
    let used = 1
    let prevTime = latestTime
    for (let i = 1; i < this.count; i++) {
      const idx = (this.head - 1 - i + CAPACITY) % CAPACITY
      const t = this.samples[idx * 3 + 2]
      const age = latestTime - t
      const gap = prevTime - t
      if (age > HORIZON_MS || gap > PAUSE_CUTOFF_MS) break
      prevTime = t
      used++
    }

    if (used < 2) return { x: 0, y: 0 }

    if (used === 2) {
      const olderIdx = (this.head - 2 + CAPACITY) % CAPACITY
      const olderSlot = olderIdx * 3
      const dt = latestTime - this.samples[olderSlot + 2]
      if (dt <= 0) return { x: 0, y: 0 }
      const scale = 1000 / dt
      return {
        x: clampVelocity((this.samples[latestSlot] - this.samples[olderSlot]) * scale),
        y: clampVelocity((this.samples[latestSlot + 1] - this.samples[olderSlot + 1]) * scale),
      }
    }

    // Exponentially weighted linear regression around dt = t - latestTime (in ms):
    // Minimize sum_i w_i * (a + b * dt_i - p_i)^2; slope b is units/ms.
    let sumW = 0
    let sumWT = 0
    let sumWTT = 0
    let sumWX = 0
    let sumWTX = 0
    let sumWY = 0
    let sumWTY = 0

    for (let i = 0; i < used; i++) {
      const idx = (this.head - 1 - i + CAPACITY) % CAPACITY
      const slot = idx * 3
      const x = this.samples[slot]
      const y = this.samples[slot + 1]
      const dt = this.samples[slot + 2] - latestTime // <= 0
      const w = Math.exp(dt / DECAY_TIME_MS)
      const wt = w * dt
      sumW += w
      sumWT += wt
      sumWTT += wt * dt
      sumWX += w * x
      sumWTX += wt * x
      sumWY += w * y
      sumWTY += wt * y
    }

    const denom = sumW * sumWTT - sumWT * sumWT
    if (!(denom > 1e-9)) return { x: 0, y: 0 }

    const vxMs = (sumW * sumWTX - sumWT * sumWX) / denom
    const vyMs = (sumW * sumWTY - sumWT * sumWY) / denom
    return {
      x: clampVelocity(vxMs * 1000),
      y: clampVelocity(vyMs * 1000),
    }
  }
}
