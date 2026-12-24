/**
 * Renderer-agnostic damped harmonic spring channel with shared rAF ticker,
 * injectable virtual clock/frame scheduler, velocity injection, and reduced-motion support.
 */

export type TickerListener = (dtSeconds: number, nowMs: number) => void
export type AnimationUpdateListener = (value: number, velocity: number, animating: boolean) => void

export interface FrameScheduler {
  now(): number
  requestFrame?(cb: (nowMs: number) => void): unknown
  cancelFrame?(handle: unknown): void
}

export interface SpringTicker {
  add(fn: TickerListener): void
  remove(fn: TickerListener): void
  /** Manually advance all active listeners by `dtSeconds` (for deterministic testing). */
  tick(dtSeconds: number, nowMs?: number): void
  readonly size: number
  readonly isAvailable: boolean
}

export interface AnimatedNumberOptions {
  readonly responseMs?: number
  readonly dampingRatio?: number
  readonly reducedMotion?: boolean
  readonly ticker?: SpringTicker
  readonly onUpdate?: AnimationUpdateListener
}

export interface AnimatedTargetOptions {
  readonly immediate?: boolean
  readonly velocity?: number
}

export interface AnimatedNumber {
  readonly value: number
  readonly target: number
  readonly velocity: number
  readonly animating: boolean
  setTarget(next: number, options?: AnimatedTargetOptions): void
  addVelocity(deltaVelocity: number): void
  subscribe(fn: AnimationUpdateListener): () => void
  dispose(): void
}

interface SpringHostMediaQuery {
  readonly matches: boolean
}

const springHost = globalThis as unknown as {
  readonly performance?: { now(): number }
  readonly requestAnimationFrame?: (cb: (nowMs: number) => void) => number
  readonly cancelAnimationFrame?: (handle: number) => void
  readonly window?: {
    matchMedia?: (query: string) => SpringHostMediaQuery
  }
}

const defaultNow = (): number =>
  typeof springHost.performance?.now === "function" ? springHost.performance.now() : Date.now()

/**
 * Creates a shared animation frame ticker. Pass a custom `scheduler` (without rAF)
 * to drive frames deterministically via `ticker.tick(dtSeconds)` in tests.
 */
export function createSpringTicker(scheduler?: FrameScheduler): SpringTicker {
  const subscribers = new Set<TickerListener>()
  let rafHandle: unknown = 0
  let lastTime = 0
  const getNow = scheduler?.now ?? defaultNow
  const reqFrame: ((cb: (nowMs: number) => void) => unknown) | undefined =
    scheduler && "requestFrame" in scheduler
      ? scheduler.requestFrame
      : typeof springHost.requestAnimationFrame === "function"
        ? (cb) => springHost.requestAnimationFrame!(cb)
        : undefined
  const cancelFrame: ((handle: unknown) => void) | undefined =
    scheduler && "cancelFrame" in scheduler
      ? scheduler.cancelFrame
      : typeof springHost.cancelAnimationFrame === "function"
        ? (handle) => springHost.cancelAnimationFrame!(handle as number)
        : undefined

  const dispatch = (dtSeconds: number, nowMs: number): void => {
    const active = Array.from(subscribers)
    for (const fn of active) fn(dtSeconds, nowMs)
  }

  const tickFrame = (now: number): void => {
    const dt = Math.min(0.032, Math.max(0.001, (now - lastTime) / 1000))
    lastTime = now
    try {
      dispatch(dt, now)
    } finally {
      if (subscribers.size > 0 && typeof reqFrame === "function") {
        rafHandle = reqFrame(tickFrame)
      } else {
        rafHandle = 0
      }
    }
  }

  return {
    add(fn) {
      subscribers.add(fn)
      if (!rafHandle && typeof reqFrame === "function") {
        lastTime = getNow()
        rafHandle = reqFrame(tickFrame)
      }
    },
    remove(fn) {
      subscribers.delete(fn)
      if (subscribers.size === 0 && rafHandle && typeof cancelFrame === "function") {
        cancelFrame(rafHandle)
        rafHandle = 0
      }
    },
    tick(dtSeconds, nowMs) {
      const clampedDt = Math.max(0.0001, Math.min(1.0, dtSeconds))
      lastTime = nowMs ?? lastTime + clampedDt * 1000
      dispatch(clampedDt, lastTime)
    },
    get size() {
      return subscribers.size
    },
    get isAvailable() {
      return Boolean(scheduler) || typeof reqFrame === "function"
    },
  }
}

export const sharedTicker: SpringTicker = createSpringTicker()

let reducedMotionQuery: SpringHostMediaQuery | null = null

export function prefersReducedMotion(): boolean {
  const matchMedia = springHost.window?.matchMedia
  if (typeof matchMedia !== "function") return false
  if (!reducedMotionQuery) {
    reducedMotionQuery = matchMedia("(prefers-reduced-motion: reduce)")
  }
  return Boolean(reducedMotionQuery.matches)
}

/**
 * Evaluates a damped harmonic oscillator over `dt` seconds using the exact
 * closed-form analytical solution (unconditionally stable across any `responseMs` / `dt`).
 */
export function stepDampedSpring(
  value: number,
  target: number,
  velocity: number,
  dt: number,
  responseMs: number,
  dampingRatio: number,
): { value: number; velocity: number } {
  const omega = (2 * Math.PI) / Math.max(0.01, responseMs / 1000)
  const zeta = Math.max(0.05, dampingRatio)
  const y0 = value - target
  const v0 = velocity

  let y = 0
  let v = 0
  if (zeta < 0.999) {
    const omegaD = omega * Math.sqrt(1 - zeta * zeta)
    const decay = Math.exp(-zeta * omega * dt)
    const a = y0
    const b = (v0 + zeta * omega * y0) / omegaD
    const cos = Math.cos(omegaD * dt)
    const sin = Math.sin(omegaD * dt)
    y = decay * (a * cos + b * sin)
    v = decay * ((b * omegaD - zeta * omega * a) * cos - (a * omegaD + zeta * omega * b) * sin)
  } else if (zeta <= 1.001) {
    const decay = Math.exp(-omega * dt)
    const a = y0
    const b = v0 + omega * y0
    y = decay * (a + b * dt)
    v = decay * (b - omega * (a + b * dt))
  } else {
    const s = Math.sqrt(zeta * zeta - 1)
    const r1 = -omega * (zeta - s)
    const r2 = -omega * (zeta + s)
    const c2 = (v0 - r1 * y0) / (r2 - r1)
    const c1 = y0 - c2
    const e1 = Math.exp(r1 * dt)
    const e2 = Math.exp(r2 * dt)
    y = c1 * e1 + c2 * e2
    v = c1 * r1 * e1 + c2 * r2 * e2
  }

  return { value: target + y, velocity: v }
}

export function createAnimatedNumber(initial = 0, options: AnimatedNumberOptions = {}): AnimatedNumber {
  let value = initial
  let target = initial
  let velocity = 0
  let running = false
  const responseMs = options.responseMs ?? 210
  const dampingRatio = options.dampingRatio ?? 0.84
  const ticker = options.ticker ?? sharedTicker
  const listeners = new Set<AnimationUpdateListener>()
  if (typeof options.onUpdate === "function") listeners.add(options.onUpdate)

  const isReducedMotion = (): boolean =>
    typeof options.reducedMotion === "boolean" ? options.reducedMotion : prefersReducedMotion()

  const notify = (active: boolean): void => {
    for (const fn of listeners) fn(value, velocity, active)
  }

  const stop = (): void => {
    if (!running) return
    running = false
    ticker.remove(step)
  }

  const step: TickerListener = (dt) => {
    const next = stepDampedSpring(value, target, velocity, dt, responseMs, dampingRatio)
    value = next.value
    velocity = next.velocity

    if (Math.abs(target - value) < 0.001 && Math.abs(velocity) < 0.004) {
      value = target
      velocity = 0
      stop()
      notify(false)
      return
    }
    notify(true)
  }

  return {
    get value() {
      return value
    },
    get target() {
      return target
    },
    get velocity() {
      return velocity
    },
    get animating() {
      return running
    },
    setTarget(next, targetOptions: AnimatedTargetOptions = {}) {
      target = next
      if (typeof targetOptions.velocity === "number" && Number.isFinite(targetOptions.velocity)) {
        velocity = targetOptions.velocity
      }
      if (targetOptions.immediate || isReducedMotion() || !ticker.isAvailable) {
        stop()
        value = next
        velocity = 0
        notify(false)
        return
      }
      if (Math.abs(target - value) < 0.0005 && Math.abs(velocity) < 0.001) {
        stop()
        value = target
        velocity = 0
        notify(false)
        return
      }
      if (!running) {
        running = true
        ticker.add(step)
      }
    },
    addVelocity(deltaVelocity) {
      if (isReducedMotion() || !ticker.isAvailable) return
      if (!Number.isFinite(deltaVelocity) || Math.abs(deltaVelocity) < 1e-5) return
      velocity += deltaVelocity
      if (!running) {
        running = true
        ticker.add(step)
      }
    },
    subscribe(fn) {
      listeners.add(fn)
      fn(value, velocity, running)
      return () => listeners.delete(fn)
    },
    dispose() {
      stop()
      listeners.clear()
    },
  }
}
