/**
 * Only a callback matching the waiting slot can send "frame". The reducer can admit
 * it only in "scheduled". "rerun" is a running frame with a pending request.
 * "revoke" retires a scheduled delivery and cleans up, possibly after registration returns.
 */
export type FrameSchedulerState = "idle" | "scheduled" | "running" | "rerun" | "stopping" | "disposed"
export type FrameSchedulerEvent = "wake" | "request" | "frame" | "complete" | "complete-more" | "dispose"
export type FrameSchedulerEffect = "none" | "schedule" | "run" | "revoke" | "cleanup"
export interface FrameSchedulerStep {
  readonly state: FrameSchedulerState
  readonly effect: FrameSchedulerEffect
}

const idle: FrameSchedulerStep = { state: "idle", effect: "none" }
const scheduled: FrameSchedulerStep = { state: "scheduled", effect: "none" }
const running: FrameSchedulerStep = { state: "running", effect: "none" }
const rerun: FrameSchedulerStep = { state: "rerun", effect: "none" }
const stopping: FrameSchedulerStep = { state: "stopping", effect: "none" }
const disposed: FrameSchedulerStep = { state: "disposed", effect: "none" }
const schedule: FrameSchedulerStep = { state: "scheduled", effect: "schedule" }
const run: FrameSchedulerStep = { state: "running", effect: "run" }
const revoke: FrameSchedulerStep = { state: "disposed", effect: "revoke" }
const cleanup: FrameSchedulerStep = { state: "disposed", effect: "cleanup" }

// Finite, immutable outcomes keep coalescing and dispatch free of transition allocations.
export function stepFrameScheduler(state: FrameSchedulerState, event: FrameSchedulerEvent): FrameSchedulerStep {
  switch (state) {
    case "idle":
      if (event === "wake" || event === "request") return schedule
      return event === "dispose" ? cleanup : idle
    case "scheduled":
      if (event === "frame") return run
      return event === "dispose" ? revoke : scheduled
    case "running":
    case "rerun":
      if (event === "dispose") return stopping
      if (event === "complete-more") return schedule
      if (event === "complete") return state === "rerun" ? schedule : idle
      return event === "request" || state === "rerun" ? rerun : running
    case "stopping":
      return event === "complete" || event === "complete-more" ? cleanup : stopping
    case "disposed":
      return disposed
  }
}

export interface FrameSchedulerHost {
  requestFrame(callback: (now: number) => void): () => void
  onFrame(now: number): boolean
  onCleanup(errors: unknown[]): void
  onError?(error: unknown): void
}

/** Shared cancellation signal for batches of host and user callbacks. */
export interface FrameLifetime {
  readonly isDisposed: boolean
}

// A registration is either waiting for delivery, consumed before return, or absent.
// Only a waiting registration can match a callback or own a cancellation handle.
type FrameRequest = { cancel?: () => void }

/** Imperative shell around `stepFrameScheduler` guaranteeing cancel-token hygiene and re-entrancy safety. */
export class FrameScheduler implements FrameLifetime {
  private state: FrameSchedulerState = "idle"
  private current?: FrameRequest | "consumed"
  private failure?: { readonly error: unknown }

  constructor(private readonly host: FrameSchedulerHost) {}

  get isDisposed(): boolean {
    return this.state === "disposed" || this.state === "stopping"
  }

  /** Internal tracked work notification (coalesced with same-frame consumption via `moreWork`). */
  wake(): void {
    this.dispatch("wake")
  }

  /** External untracked frame request (`scene.requestFrame()`); persists across `running` until served. */
  request(): void {
    this.dispatch("request")
  }

  fail(error: unknown): void {
    if (this.isDisposed) return
    this.failure = { error }
    this.dispose()
  }

  dispose(): void {
    this.dispatch("dispose")
  }

  private cleanup(cancel?: () => void, errors: unknown[] = []): void {
    this.current = undefined
    const failure = this.failure
    this.failure = undefined
    try { cancel?.() } catch (error) { errors.push(error) }
    try { this.host.onCleanup(errors) } catch (error) { errors.push(error) }
    if (failure) {
      const error = errors.length
        ? new AggregateError([failure.error, ...errors], "The scene failed and could not finish cleanup.")
        : failure.error
      if (!this.host.onError) throw error
      this.host.onError(error)
    } else if (errors.length === 1) throw errors[0]
    else if (errors.length > 1) throw new AggregateError(errors, "Scene cleanup failed.")
  }

  /**
   * One slot owns both registration and its eventual cancellation handle. During
   * synchronous delivery the slot stays occupied until requestFrame returns.
   * The reducer has already recorded any successor in scheduled, so the caller
   * can drain it without nesting another registration or queueing callbacks.
   */
  private schedule(): void {
    if (this.current) return
    for (;;) {
      const request: FrameRequest = {}
      this.current = request
      try {
        request.cancel = this.host.requestFrame(now => {
          if (this.current !== request) return
          // Consume before calling user code. Only a synchronous callback must hold the slot.
          this.current = request.cancel ? undefined : "consumed"
          this.dispatch("frame", now)
        })
      } catch (error) {
        if (this.isDisposed && this.current) return this.cleanup(undefined, [error])
        this.current = undefined
        // A synchronous cleanup or error handler can itself throw.
        if (this.isDisposed) throw error
        return this.fail(error)
      }
      // Cleanup clears the slot. A stopped scheduler that still owns it was revoked
      // while the handle was unavailable, so registration must finish teardown.
      if (this.isDisposed && this.current) return this.cleanup(this.current === request ? request.cancel : undefined)
      if (this.current === request) return
      this.current = undefined
      if (this.state !== "scheduled") return
    }
  }

  private dispatch(event: FrameSchedulerEvent, now = 0): void {
    const { state, effect } = stepFrameScheduler(this.state, event)
    this.state = state
    switch (effect) {
      case "none": return
      case "schedule": return this.schedule()
      case "run": {
        let moreWork = false
        try {
          moreWork = this.host.onFrame(now)
        } catch (error) {
          this.fail(error)
        } finally {
          this.dispatch(moreWork ? "complete-more" : "complete")
        }
        return
      }
      case "revoke": {
        const request = this.current
        // A synchronous predecessor still occupies the slot until registration returns.
        // Its successor was scheduled logically but has no host handle to cancel.
        if (!request || request === "consumed") return this.cleanup()
        if (request.cancel) this.cleanup(request.cancel)
        return
      }
      case "cleanup": return this.cleanup()
    }
  }
}
