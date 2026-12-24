export type QualityTier = "full" | "reduced"

export interface DegradationOptions {
  /** Frame time threshold (ms) above which consecutive slow frames accumulate. Defaults to 33. */
  readonly slowFrameMs?: number
  /** Consecutive slow frames needed to step down to `"reduced"`. Defaults to 4. */
  readonly enterFrames?: number
  /** Frame time threshold (ms) below which consecutive fast frames accumulate to recover. Defaults to 20. */
  readonly recoverFrameMs?: number
  /** Consecutive fast frames needed to recover back to `"full"`. Defaults to 30. */
  readonly recoverFrames?: number
}

/** Hysteresis-based frame budget controller that prevents single-frame spikes from toggling glass/shadows. */
export class FrameDegradationController {
  private readonly slowFrameMs: number
  private readonly enterFrames: number
  private readonly recoverFrameMs: number
  private readonly recoverFrames: number
  private current: QualityTier = "full"
  private slowCount = 0
  private fastCount = 0

  constructor(options: DegradationOptions = {}) {
    this.slowFrameMs = Math.max(1, options.slowFrameMs ?? 33)
    this.enterFrames = Math.max(1, Math.floor(options.enterFrames ?? 4))
    this.recoverFrameMs = Math.max(0, Math.min(this.slowFrameMs, options.recoverFrameMs ?? 20))
    this.recoverFrames = Math.max(1, Math.floor(options.recoverFrames ?? 30))
  }

  tier(): QualityTier {
    return this.current
  }

  isDegraded(): boolean {
    return this.current === "reduced"
  }

  recordFrame(frameTimeMs: number): QualityTier {
    if (!Number.isFinite(frameTimeMs) || frameTimeMs < 0) return this.current
    if (frameTimeMs > this.slowFrameMs) {
      this.fastCount = 0
      this.slowCount++
      if (this.current === "full" && this.slowCount >= this.enterFrames) {
        this.current = "reduced"
        this.slowCount = 0
      }
    } else if (frameTimeMs < this.recoverFrameMs) {
      this.slowCount = 0
      this.fastCount++
      if (this.current === "reduced" && this.fastCount >= this.recoverFrames) {
        this.current = "full"
        this.fastCount = 0
      }
    } else {
      this.slowCount = 0
      this.fastCount = 0
    }
    return this.current
  }

  reset(): void {
    this.current = "full"
    this.slowCount = 0
    this.fastCount = 0
  }
}
