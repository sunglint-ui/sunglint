import { batch, signal, untracked, type ReadonlySignal, type Signal } from "../runtime/reactive"
import type { NumberSource } from "../runtime/views"

/** Named CSS easing keyword or CSS cubic Bézier control points, [x1, y1, x2, y2]. */
export type AnimationEasing =
  | "linear" | "ease" | "ease-in" | "ease-out" | "ease-in-out"
  | readonly [x1: number, y1: number, x2: number, y2: number]

const namedCubicEasings: Readonly<Partial<Record<string, readonly [number, number, number, number]>>> = {
  ease: [0.25, 0.1, 0.25, 1],
  "ease-in": [0.42, 0, 1, 1],
  "ease-out": [0, 0, 0.58, 1],
  "ease-in-out": [0.42, 0, 0.58, 1],
}

function easingPoints(easing: AnimationEasing | undefined): readonly [number, number, number, number] | undefined {
  if (easing === undefined) return undefined
  if (typeof easing === "string") return namedCubicEasings[easing]
  return easing
}

export interface SpringOptions {
  /** Undamped period in milliseconds. Defaults to 280. */
  responseMs?: number
  /** Values below one allow overshoot. Defaults to 0.85. */
  dampingRatio?: number
  delayMs?: number
  /** Hold at zero velocity for this many milliseconds before releasing the spring. */
  hitstopMs?: number
  /** Initial velocity in units per second. Defaults to inheriting any active track velocity. */
  initialVelocity?: number
}

export interface DecayOptions {
  /** Initial velocity in units per second. */
  readonly velocity: number
  /** Per-millisecond deceleration factor in (0, 1). Defaults to 0.998 (iOS normal). */
  readonly deceleration?: number
  /** Optional [min, max] bounds; decay finishes immediately on reaching a bound. */
  readonly clamp?: readonly [min: number, max: number]
  readonly delayMs?: number
}

export interface AnimatedSnapshot {
  readonly value: number
  /** Instantaneous velocity in units per second. */
  readonly velocity: number
}

type SpringTiming = {
  readonly responseMs: number
  readonly dampingRatio: number
  readonly initialVelocity?: number
}

type DecayTiming = {
  readonly deceleration: number
  readonly velocity: number
  readonly clamp?: readonly [min: number, max: number]
}

export interface AnimationOptions {
  /** Hold the current value for this many milliseconds before moving to a new target. */
  delayMs?: number
  /** Velocity clamp duration (ms) applied before advancing motion. */
  hitstopMs?: number
  durationMs?: number
  easing?: AnimationEasing
  spring?: Readonly<SpringTiming>
}

export interface KeyframeOptions {
  readonly durationMs: number
  readonly delayMs?: number
  /** Applied to each segment. Defaults to linear. */
  readonly easing?: AnimationEasing
}

export interface Keyframes extends KeyframeOptions {
  /** Values spaced evenly across the duration, including both endpoints. */
  readonly values: readonly number[]
}

export type AnimationState = "idle" | "running" | "paused" | "finished" | "cancelled"
export type AnimationResult = "finished" | "cancelled"

/** Controls one playback. A replaced playback's controls no longer affect the value. */
export interface AnimationPlayback {
  /** Resolves once; cancellation, including replacement, does not reject. */
  readonly finished: Promise<AnimationResult>
  pause(): void
  resume(): void
  /** Keep the last sampled value. */
  cancel(): void
  /** Apply the destination immediately. */
  finish(): void
}

type PlaybackControl = "pause" | "resume" | "cancel" | "finish"

class Playback implements AnimationPlayback {
  result?: AnimationResult
  /** Lets a replacement preserve controls that have not reached a scene frame yet. */
  revision = 0
  private promise?: Promise<AnimationResult>
  private resolve?: (result: AnimationResult) => void

  constructor(private readonly control: (playback: Playback, action: PlaybackControl) => void) {}

  get finished(): Promise<AnimationResult> {
    return this.promise ??= this.result !== undefined ? Promise.resolve(this.result) :
      new Promise(resolve => { this.resolve = resolve })
  }

  pause(): void { this.control(this, "pause") }
  resume(): void { this.control(this, "resume") }
  cancel(): void { this.control(this, "cancel") }
  finish(): void { this.control(this, "finish") }

  settle(result: AnimationResult, notify: () => void, defer = false): void {
    if (this.result !== undefined) return
    this.result = result
    const complete = () => {
      try { notify() }
      finally { this.resolve?.(result) }
    }
    // Natural completion notifies app code after the frame's bindings finish sampling.
    if (defer) void Promise.resolve().then(complete)
    else complete()
  }
}

export interface AnimationTrack {
  from: number
  target: number
  startedAt: number
  delayMs?: number
  hitstopMs?: number
  durationMs: number
  easing: AnimationEasing
  spring?: Readonly<SpringTiming>
  decay?: Readonly<DecayTiming>
  keyframes?: readonly number[]
  initialVelocity: number
  value: number
  /** Change in value per millisecond. */
  velocity: number
  done: boolean
  /** Paused tracks are unfinished but do not request another frame. */
  paused?: boolean
}

type AnimationRequest = {
  readonly origin: { readonly value: number }
  readonly playback?: Playback
  readonly paused?: boolean
  readonly revision?: number
} & ({
  readonly target: number
  readonly options: AnimationOptions
} | {
  readonly decay: Readonly<DecayTiming>
  readonly delayMs: number
} | {
  readonly keyframes: Required<Keyframes>
})

/** A number sampled on the scene's frame clock by its animated bindings. */
export class AnimatedValue {
  private readonly request: Signal<AnimationRequest>
  private readonly status = signal<AnimationState>("idle")
  private playback?: Playback
  private sampledValue: number
  /** Sampled velocity in units per millisecond. */
  private sampledVelocity = 0
  /** Committed resting target of the active request once sampled (immutable for decay). */
  private sampledTarget?: number
  /** Remaining tween duration in ms at the latest sample (used by mid-flight hitstop). */
  private sampledRemainingMs?: number
  readonly state: ReadonlySignal<AnimationState> = { get: () => this.status.get() }

  constructor(value: number) {
    this.request = signal(this.immediate(value))
    this.sampledValue = value
  }

  /** Non-reactively read the latest sampled value. */
  peek(): number {
    return this.sampledValue
  }

  /** Non-reactively read the latest sampled velocity in units per second. */
  velocity(): number {
    return this.sampledVelocity * 1000
  }

  /**
   * Immediately freeze the value at its latest sampled position and return the snapshot
   * (value + velocity in units/sec) for seamless gesture handoff.
   */
  stop(): AnimatedSnapshot {
    const snapshot: AnimatedSnapshot = {
      value: this.sampledValue,
      velocity: this.sampledVelocity * 1000,
    }
    this.sampledVelocity = 0
    if (this.playback && this.playback.result === undefined) {
      this.replace(this.immediate(this.sampledValue), "cancelled")
    }
    return snapshot
  }

  set(value: number): void {
    const request = this.immediate(value)
    this.sampledValue = value
    this.sampledVelocity = 0
    this.replace(request, "idle")
  }

  animateTo(target: number, options: AnimationOptions = {}): AnimationPlayback {
    const { delayMs, hitstopMs, durationMs, easing, spring } = sampleAnimation(undefined, target, 0, options)
    const { origin } = untracked(() => this.request.get())
    const playback = this.createPlayback()
    const normalized: AnimationOptions = hitstopMs === undefined
      ? { delayMs, durationMs, easing, spring: spring && { ...spring } }
      : { delayMs, hitstopMs, durationMs, easing, spring: spring && { ...spring } }
    this.replace({ origin, playback, target, options: normalized }, "running")
    return playback
  }

  /** Coast from the current value with an initial velocity (units/sec) and exponential deceleration. */
  decay({ velocity, deceleration = 0.998, clamp, delayMs = 0 }: DecayOptions): AnimationPlayback {
    validateDecay(velocity, deceleration, clamp, delayMs)
    const { origin } = untracked(() => this.request.get())
    const playback = this.createPlayback()
    this.replace({
      origin,
      playback,
      delayMs,
      decay: { velocity, deceleration, clamp: clamp && [clamp[0], clamp[1]] },
    }, "running")
    return playback
  }

  /** @internal Read the destination of the current request. */
  target(): number {
    const request = this.request.get()
    if ("target" in request) return request.target
    if ("decay" in request) {
      if (this.sampledTarget !== undefined) return this.sampledTarget
      const projected = projectValue(this.sampledValue, request.decay.velocity, request.decay.deceleration)
      const clamp = request.decay.clamp
      return clamp ? Math.max(clamp[0], Math.min(clamp[1], projected)) : projected
    }
    return request.keyframes.values.at(-1)!
  }

  /** Start a new playback at the first keyframe, including when replaying the same sequence. */
  play({ values, durationMs, delayMs = 0, easing = "linear" }: Keyframes): AnimationPlayback {
    validateTiming(delayMs, durationMs)
    validateEasing(easing)
    const frames = [...values]
    if (frames.length < 2 || !frames.every(Number.isFinite)) {
      throw new RangeError("Keyframes require at least two finite values.")
    }
    const { origin } = untracked(() => this.request.get())
    const playback = this.createPlayback()
    this.replace({ origin, playback, keyframes: { values: frames, durationMs, delayMs, easing } }, "running")
    return playback
  }

  pause(): void { this.playback?.pause() }
  resume(): void { this.playback?.resume() }
  cancel(): void { this.playback?.cancel() }
  finish(): void { this.playback?.finish() }

  /**
   * Hold the animated value at its current sampled position with zero velocity for `durationMs`
   * before resuming toward the active target (Hitstop snap lock).
   */
  hitstop(durationMs: number): void {
    if (!Number.isFinite(durationMs) || durationMs < 0) {
      throw new RangeError("Hitstop duration must be a non-negative finite number of milliseconds.")
    }
    if (durationMs === 0) return
    const current = untracked(() => this.request.get())
    if (!("target" in current)) return
    const value = this.sampledValue
    if (value === current.target && this.sampledVelocity === 0) return
    this.sampledVelocity = 0
    const { playback } = current
    if (playback) playback.revision++
    const remainingDuration = current.options.spring
      ? current.options.durationMs
      : this.sampledRemainingMs ?? current.options.durationMs
    this.request.set({
      origin: { value },
      playback,
      paused: current.paused,
      revision: playback?.revision,
      target: current.target,
      options: {
        ...current.options,
        delayMs: 0,
        durationMs: remainingDuration,
        hitstopMs: durationMs,
        spring: current.options.spring
          ? { ...current.options.spring, initialVelocity: 0 }
          : undefined,
      },
    })
  }

  /** @internal Read the requested animation, tracked by each binding. */
  read(): AnimationRequest {
    return this.request.get()
  }

  /** @internal Update controls from a scene sample without publishing per-frame Signal writes. */
  didSample(request: AnimationRequest, track: AnimationTrack, now = track.startedAt): void {
    if (untracked(() => this.request.get()) !== request) return
    this.sampledValue = track.value
    this.sampledVelocity = track.done || track.paused ? 0 : track.velocity
    this.sampledTarget = track.target
    if (!track.spring && !track.decay && !track.keyframes && track.durationMs > 0) {
      const elapsed = Math.max(0, now - track.startedAt - (track.delayMs ?? 0) - (track.hitstopMs ?? 0))
      this.sampledRemainingMs = Math.max(0, track.durationMs - elapsed)
    } else {
      this.sampledRemainingMs = undefined
    }
    const { playback } = request
    if (track.done && playback) playback.settle("finished", () => {
      if (this.playback === playback) this.status.set("finished")
    }, true)
  }

  private createPlayback(): Playback {
    return new Playback((playback, action) => {
      if (this.playback !== playback || playback.result !== undefined) return
      const request = untracked(() => this.request.get())
      if (action === "pause" || action === "resume") {
        const paused = action === "pause"
        if (Boolean(request.paused) === paused) return
        batch(() => {
          this.request.set({ ...request, paused, revision: ++playback.revision })
          this.status.set(paused ? "paused" : "running")
        })
      } else {
        const value = action === "finish" ? untracked(() => this.target()) : this.sampledValue
        this.sampledValue = value
        this.sampledVelocity = 0
        this.replace(this.immediate(value), action === "finish" ? "finished" : "cancelled")
      }
    })
  }

  private replace(request: AnimationRequest, state: AnimationState): void {
    const previous = this.playback
    this.playback = request.playback
    this.sampledTarget = undefined
    this.sampledRemainingMs = undefined
    batch(() => {
      this.request.set(request)
      this.status.set(state)
      previous?.settle(state === "finished" ? "finished" : "cancelled", () => {})
    })
  }

  private immediate(value: number): AnimationRequest {
    if (!Number.isFinite(value)) throw new RangeError("Animated value must be finite.")
    return { origin: { value }, target: value, options: { durationMs: 0 } }
  }
}

export function createAnimatedValue(initial: number): AnimatedValue {
  return new AnimatedValue(initial)
}

export function isAnimatedValue(value: unknown): value is AnimatedValue {
  return value instanceof AnimatedValue
}

export function isMappedSource(value: unknown): value is Extract<NumberSource, { map: unknown }> {
  return typeof value === "object" && value !== null && "source" in value && "map" in value && typeof value.map === "function"
}

export function keyframes(values: readonly number[], options: KeyframeOptions): Keyframes {
  return { ...options, values }
}

export function readNumberSource(source: NumberSource, sample: (value: AnimatedValue) => number): number {
  if (typeof source === "number") return source
  const mapped = !(source instanceof AnimatedValue) && !("get" in source)
  const value = mapped ? source.source : source
  const number = value instanceof AnimatedValue ? sample(value) : value.get()
  return mapped ? source.map(number) : number
}

export function animationActive(track: AnimationTrack): boolean { return !track.done && !track.paused }

interface SampledAnimation {
  readonly request: AnimationRequest
  readonly now: number
  readonly track: AnimationTrack
}

/** Shares a presentation track between all bindings of a value in one scene. */
export class AnimationSampler {
  private readonly samples = new WeakMap<AnimatedValue, SampledAnimation>()

  sample(value: AnimatedValue, now: number): AnimationTrack {
    const request = value.read()
    const previous = this.samples.get(value)
    let track: AnimationTrack
    if (previous?.request === request && (previous.now === now || previous.track.done)) return previous.track
    if (request.playback?.result === "finished") {
      const target = "target" in request
        ? request.target
        : "decay" in request
          ? value.target()
          : request.keyframes.values.at(-1)!
      track = settledTrack(target, now)
    } else if (previous?.request === request && !request.paused) {
      track = advanceAnimation(previous.track, now)
    } else if (request.playback && request.playback === previous?.request.playback && request.origin === previous?.request.origin) {
      // Controls hold the last displayed sample. Shift the time origin, including when
      // pause and resume coalesce before another frame, to preserve the trajectory.
      track = {
        ...previous.track, startedAt: previous.track.startedAt + now - previous.now,
        paused: request.paused || undefined,
      }
    } else if ("keyframes" in request) {
      const { values, durationMs, delayMs, easing } = request.keyframes
      track = advanceAnimation({
        from: values[0], target: values[values.length - 1], startedAt: now, durationMs, delayMs, easing,
        keyframes: values, initialVelocity: 0, value: values[0], velocity: 0, done: false,
      }, now)
    } else {
      const prior = previous?.request.origin === request.origin ? previous : undefined
      let seed = prior?.track ?? settledTrack(request.origin.value, now)
      if (prior && (seed.paused || (prior.request.playback &&
        prior.request.playback.revision !== (prior.request.revision ?? 0)))) {
        seed = { ...seed, paused: undefined, startedAt: seed.startedAt + now - prior.now }
      }
      const explicitImpulse = "target" in request &&
        request.options.spring?.initialVelocity !== undefined &&
        request.playback !== previous?.request.playback
      track = "decay" in request
        ? startDecay(advanceAnimation(seed, now).value, now, request.decay, request.delayMs)
        : sampleAnimation(seed, request.target, now, request.options, explicitImpulse)
    }
    if (request.paused) track = { ...track, paused: true }
    this.samples.set(value, { request, now, track })
    value.didSample(request, track, now)
    return track
  }
}

export function spring({
  responseMs = 280, dampingRatio = 0.85, delayMs = 0, hitstopMs, initialVelocity,
}: SpringOptions = {}): AnimationOptions {
  const springTiming: SpringTiming = initialVelocity === undefined
    ? { responseMs, dampingRatio }
    : { responseMs, dampingRatio, initialVelocity }
  const options: AnimationOptions = hitstopMs === undefined
    ? { delayMs, spring: springTiming }
    : { delayMs, hitstopMs, spring: springTiming }
  validateTiming(delayMs, 0, options.spring, hitstopMs)
  return options
}

/**
 * Predict the resting value after coasting from `value` with initial `velocity` (units/sec)
 * under exponential deceleration (default 0.998 per ms, matching iOS UIScrollView normal).
 */
export function projectValue(value: number, velocity: number, deceleration = 0.998): number {
  if (!Number.isFinite(value) || !Number.isFinite(velocity)) {
    throw new RangeError("Projected value and velocity must be finite.")
  }
  if (!Number.isFinite(deceleration) || deceleration <= 0 || deceleration >= 1) {
    throw new RangeError("Deceleration must be finite and strictly between 0 and 1.")
  }
  return value - (velocity / 1000) / Math.log(deceleration)
}

/**
 * Apply non-linear rubber-band resistance beyond a boundary.
 * Returns a dampened displacement with the same sign as `offset`.
 */
export function rubberBand(offset: number, dimension: number, resistance = 0.55): number {
  if (!Number.isFinite(offset) || !Number.isFinite(dimension) || !Number.isFinite(resistance)) return 0
  if (dimension <= 0 || resistance <= 0 || offset === 0) return 0
  const abs = Math.abs(offset)
  const dampened = (1 - 1 / (abs * resistance / dimension + 1)) * dimension
  return Math.sign(offset) * dampened
}

export function hasAnimationTiming(value: object): boolean {
  const options = value as AnimationOptions
  return options.durationMs !== undefined || options.delayMs !== undefined ||
    options.hitstopMs !== undefined || options.easing !== undefined || options.spring !== undefined
}

export function equalAnimation(a: AnimationOptions | undefined, b: AnimationOptions | undefined): boolean {
  return a === b || (a !== undefined && b !== undefined &&
    a.delayMs === b.delayMs && a.hitstopMs === b.hitstopMs && a.durationMs === b.durationMs && equalEasing(a.easing, b.easing) &&
    a.spring?.responseMs === b.spring?.responseMs && a.spring?.dampingRatio === b.spring?.dampingRatio &&
    a.spring?.initialVelocity === b.spring?.initialVelocity)
}

function equalEasing(a: AnimationEasing | undefined, b: AnimationEasing | undefined): boolean {
  if (a === b) return true
  const pa = easingPoints(a)
  const pb = easingPoints(b)
  return pa !== undefined && pb !== undefined &&
    pa[0] === pb[0] && pa[1] === pb[1] && pa[2] === pb[2] && pa[3] === pb[3]
}

function finish(track: AnimationTrack): AnimationTrack {
  return { ...track, value: track.target, velocity: 0, done: true }
}

function startDecay(from: number, now: number, decay: Readonly<DecayTiming>, delayMs: number): AnimationTrack {
  const projected = projectValue(from, decay.velocity, decay.deceleration)
  const clamp = decay.clamp
  const clampedFrom = clamp ? Math.max(clamp[0], Math.min(clamp[1], from)) : from
  const target = clamp ? Math.max(clamp[0], Math.min(clamp[1], projected)) : projected
  const velocityMs = decay.velocity / 1000
  const stoppedAtBound = clamp !== undefined &&
    ((clampedFrom <= clamp[0] && velocityMs <= 0) || (clampedFrom >= clamp[1] && velocityMs >= 0))
  const done = stoppedAtBound || Math.abs(velocityMs) <= 0.0005
  return {
    from: clampedFrom,
    target: done ? clampedFrom : target,
    startedAt: now,
    delayMs,
    durationMs: 0,
    easing: "linear",
    decay,
    initialVelocity: done ? 0 : velocityMs,
    value: clampedFrom,
    velocity: done || delayMs > 0 ? 0 : velocityMs,
    done,
  }
}

function sampleDecay(track: AnimationTrack, elapsed: number, decay: Readonly<DecayTiming>): AnimationTrack {
  const d = decay.deceleration
  const lnD = Math.log(d)
  const factor = d ** elapsed
  const velocity = track.initialVelocity * factor
  const raw = track.from + track.initialVelocity * (factor - 1) / lnD
  if (decay.clamp) {
    const [min, max] = decay.clamp
    if (raw <= min) return { ...track, value: min, target: min, velocity: 0, done: true }
    if (raw >= max) return { ...track, value: max, target: max, velocity: 0, done: true }
  }
  if (!Number.isFinite(raw) || !Number.isFinite(velocity)) throw new RangeError("Decay sample must be finite.")
  if (Math.abs(velocity) <= 0.0005) return finish(track)
  return { ...track, value: raw, velocity }
}

function sampleSpring(
  track: AnimationTrack,
  elapsed: number,
  { responseMs, dampingRatio }: SpringTiming,
  initialVelocityOverride?: number,
): AnimationTrack {
  const frequency = 2 * Math.PI / responseMs
  const time = elapsed * frequency
  const displacement = track.from - track.target
  const initialSpeed = (initialVelocityOverride ?? track.initialVelocity) / frequency
  let cosine: number
  let sine: number

  // Solve the damped oscillator in units of its natural frequency.
  if (dampingRatio > 1) {
    const root = Math.sqrt(dampingRatio - 1) * Math.sqrt(dampingRatio + 1)
    const slow = -1 / dampingRatio / (1 + root / dampingRatio)
    const decay = Math.exp(slow * time)
    if (decay === 0) return finish(track)
    const difference = Math.expm1(-2 * (root * time))
    cosine = decay * (1 + difference / 2)
    sine = -decay * (difference / 2) / root
  } else {
    const decay = Math.exp(-dampingRatio * time)
    if (decay === 0) return finish(track)
    const root = Math.sqrt((1 - dampingRatio) * (1 + dampingRatio))
    cosine = decay * Math.cos(root * time)
    sine = root === 0 ? decay * time : decay * Math.sin(root * time) / root
  }

  const offset = (cosine + dampingRatio * sine) * displacement + sine * initialSpeed
  const speed = (cosine - dampingRatio * sine) * initialSpeed - sine * displacement
  const value = track.target + offset
  const velocity = speed * frequency
  if (!Number.isFinite(value) || !Number.isFinite(velocity)) throw new RangeError("Spring sample must be finite.")
  const tolerance = Math.max(0.0001, Math.abs(displacement) * 0.001, Math.abs(initialSpeed) * 0.001)
  if (Math.abs(offset) <= tolerance && Math.abs(speed) <= tolerance) return finish(track)
  return { ...track, value, velocity }
}

/** Sample an existing trajectory before retargeting it. */
export function advanceAnimation(track: AnimationTrack, now: number): AnimationTrack {
  if (track.done || track.paused) return track
  let elapsed = now - track.startedAt - (track.delayMs ?? 0)
  if (elapsed < 0) return { ...track, value: track.from, velocity: 0 }
  const hitstopMs = track.hitstopMs ?? 0
  if (hitstopMs > 0) {
    if (elapsed < hitstopMs) return { ...track, value: track.from, velocity: 0 }
    elapsed -= hitstopMs
    if (track.spring) return sampleSpring(track, elapsed, track.spring, 0)
  }
  if (track.decay) return sampleDecay(track, elapsed, track.decay)
  if (track.spring) return sampleSpring(track, elapsed, track.spring)
  if (elapsed >= track.durationMs) return finish(track)
  let { from, target, durationMs } = track
  let progress = elapsed / durationMs
  if (track.keyframes) {
    const segments = track.keyframes.length - 1
    const position = progress * segments
    const index = Math.min(segments - 1, Math.floor(position))
    from = track.keyframes[index]
    target = track.keyframes[index + 1]
    durationMs /= segments
    progress = position - index
  }
  let weight = progress
  let slope = 1
  const points = easingPoints(track.easing)
  if (points) {
    const [x1, y1, x2, y2] = points
    // CSS defines progress on the x axis. Find its parameter before sampling y and dy/dx.
    let low = 0
    let high = 1
    let t = progress
    for (let i = 0; i < 24; i++) {
      const error = cubicCoordinate(t, x1, x2) - progress
      if (Math.abs(error) < 1e-8) break
      if (error < 0) low = t
      else high = t
      const derivative = cubicTangent(t, x1, x2)
      const next = t - error / derivative
      t = next > low && next < high ? next : (low + high) / 2
    }
    weight = cubicCoordinate(t, y1, y2)
    const dx = cubicTangent(t, x1, x2)
    slope = dx > 1e-8 ? cubicTangent(t, y1, y2) / dx : 0
  }
  return {
    ...track,
    value: from * (1 - weight) + target * weight,
    velocity: (target - from) * slope / durationMs,
  }
}

function cubicCoordinate(t: number, p1: number, p2: number): number {
  const u = 1 - t
  return t * (3 * u * u * p1 + 3 * u * t * p2 + t * t)
}

function cubicTangent(t: number, p1: number, p2: number): number {
  const u = 1 - t
  return 3 * (u * u * p1 + 2 * u * t * (p2 - p1) + t * t * (1 - p2))
}

function validateEasing(easing: AnimationEasing): void {
  if (Array.isArray(easing) &&
      (easing.length !== 4 || !easing.every(Number.isFinite) || easing[0] < 0 || easing[0] > 1 ||
        easing[2] < 0 || easing[2] > 1)) {
    throw new RangeError("Cubic Bézier easing requires finite control points with x between 0 and 1.")
  }
}

function validateTiming(delayMs: number, durationMs: number, spring?: Readonly<SpringTiming>, hitstopMs?: number): void {
  if (!Number.isFinite(delayMs) || delayMs < 0) {
    throw new RangeError("Animation delay must be a non-negative number of milliseconds.")
  }
  if (hitstopMs !== undefined && (!Number.isFinite(hitstopMs) || hitstopMs < 0)) {
    throw new RangeError("Animation hitstop must be a non-negative number of milliseconds.")
  }
  if (!Number.isFinite(durationMs) || durationMs < 0) {
    throw new RangeError("Animation duration must be a non-negative number of milliseconds.")
  }
  if (spring) {
    const { responseMs, dampingRatio, initialVelocity } = spring
    if (!Number.isFinite(responseMs) || responseMs <= 0 || !Number.isFinite(2 * Math.PI / responseMs)) {
      throw new RangeError("Spring response must be a positive number of milliseconds.")
    }
    if (!Number.isFinite(dampingRatio) || dampingRatio <= 0) {
      throw new RangeError("Spring damping ratio must be positive and finite.")
    }
    if (initialVelocity !== undefined && !Number.isFinite(initialVelocity)) {
      throw new RangeError("Spring initial velocity must be finite.")
    }
  }
}

function validateDecay(
  velocity: number,
  deceleration: number,
  clamp: readonly [number, number] | undefined,
  delayMs: number,
): void {
  if (!Number.isFinite(velocity)) throw new RangeError("Decay velocity must be finite.")
  if (!Number.isFinite(deceleration) || deceleration <= 0 || deceleration >= 1) {
    throw new RangeError("Decay deceleration must be finite and strictly between 0 and 1.")
  }
  if (!Number.isFinite(delayMs) || delayMs < 0) {
    throw new RangeError("Animation delay must be a non-negative number of milliseconds.")
  }
  if (clamp && (!Number.isFinite(clamp[0]) || !Number.isFinite(clamp[1]) || clamp[0] > clamp[1])) {
    throw new RangeError("Decay clamp requires finite [min, max] bounds with min <= max.")
  }
}

/** Return a finished, zero-velocity track resting at `value`. */
export function settledTrack(value: number, now = 0): AnimationTrack {
  if (!Number.isFinite(value)) throw new RangeError("Animation target must be finite.")
  return {
    delayMs: 0, durationMs: 0, easing: "ease-out", spring: undefined,
    from: value, target: value, startedAt: now, initialVelocity: 0,
    value, velocity: 0, done: true,
  }
}

export function validateAnimationOptions({
  delayMs = 0, hitstopMs, durationMs = 180, easing = "ease-out", spring,
}: AnimationOptions): void {
  validateTiming(delayMs, durationMs, spring, hitstopMs)
  validateEasing(easing)
}

export function sampleAnimation(
  previous: AnimationTrack | undefined,
  target: number,
  now: number,
  { delayMs = 0, hitstopMs, durationMs = 180, easing = "ease-out", spring }: AnimationOptions = {},
  forceRestart = false,
): AnimationTrack {
  if (!Number.isFinite(target)) throw new RangeError("Animation target must be finite.")
  validateTiming(delayMs, durationMs, spring, hitstopMs)
  validateEasing(easing)
  const options = hitstopMs === undefined
    ? { delayMs, durationMs, easing, spring }
    : { delayMs, hitstopMs, durationMs, easing, spring }
  if (!forceRestart && previous?.target === target && !previous.keyframes && !previous.decay && equalAnimation(previous, options)) {
    return advanceAnimation(previous, now)
  }

  const sampled = previous && (spring || delayMs > 0 || (hitstopMs ?? 0) > 0 || durationMs > 0)
    ? advanceAnimation(previous, now) : undefined
  const value = sampled?.value ?? target
  const explicitVelocity = spring?.initialVelocity !== undefined ? spring.initialVelocity / 1000 : undefined
  const hasHold = delayMs > 0 || (hitstopMs ?? 0) > 0
  const initialVelocity = spring
    ? (hitstopMs ?? 0) > 0 ? 0 : explicitVelocity ?? (delayMs === 0 ? sampled?.velocity ?? 0 : 0)
    : 0
  const velocity = hasHold ? 0 : initialVelocity
  return {
    ...options, from: value, target, startedAt: now, initialVelocity,
    value, velocity, done: value === target && initialVelocity === 0,
  }
}
