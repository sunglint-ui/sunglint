import {
  AnimationSampler, animationActive, isAnimatedValue, isMappedSource, sampleAnimation, settledTrack,
  advanceAnimation, equalAnimation, validateAnimationOptions,
  type AnimationOptions, type AnimationTrack,
} from "../render/animation"
import { Observation, untracked, type ReadonlySignal } from "./reactive"
import type { NumberSource } from "./views"

export const transformIdentity = {
  translateX: 0, translateY: 0, scale: 1, scaleX: 1, scaleY: 1, rotation: 0,
  rotateX: 0, rotateY: 0, perspective: 0,
} as const
type TransformProperty = keyof typeof transformIdentity
const transformProperties = Object.keys(transformIdentity) as TransformProperty[]
const identity = {
  translateX: 0, translateY: 0, scale: 1, scaleX: 1, scaleY: 1, rotation: 0,
  rotateX: 0, rotateY: 0, perspective: 0, opacity: 1,
} as const
type Property = keyof typeof identity
const properties = Object.keys(identity) as Property[]
const immediate: AnimationOptions = { durationMs: 0 }

export interface TransformOrigin {
  readonly x: number
  readonly y: number
}

/** Visual transform in the view's local coordinates, independent of its layout size. */
export interface TransformTarget {
  readonly translateX?: NumberSource
  readonly translateY?: NumberSource
  /** Uniform scale, multiplied by scaleX and scaleY. */
  readonly scale?: NumberSource
  readonly scaleX?: NumberSource
  readonly scaleY?: NumberSource
  /** Clockwise rotation in radians. */
  readonly rotation?: NumberSource
  /** Web/CSS alias for `rotation` (clockwise 2D/Z-axis rotation in radians). */
  readonly rotate?: NumberSource
  /** Web/CSS alias for `rotation` (clockwise Z-axis rotation in radians). */
  readonly rotateZ?: NumberSource
  /** 3D pitch rotation around the horizontal X axis in radians (GPU perspective composition). */
  readonly rotateX?: NumberSource
  /** 3D yaw rotation around the vertical Y axis in radians (GPU perspective composition). */
  readonly rotateY?: NumberSource
  /** Camera perspective distance in CSS pixels (`0` = orthographic; defaults to `900` when omitted during 3D rotation). */
  readonly perspective?: NumberSource
  /** Hide this view and block pointer hit-testing when rotated past 90° away from the viewer. Defaults to `"visible"`. */
  readonly backfaceVisibility?: "visible" | "hidden"
  /** Transform pivot as fractions of the natural size (0..1). Defaults to the center. */
  readonly origin?: Readonly<TransformOrigin>
}

export type TransformSource =
  | Readonly<TransformTarget>
  | ReadonlySignal<Readonly<TransformTarget>>
  | (() => Readonly<TransformTarget>)

export function validateOrigin(origin: Readonly<TransformOrigin> | undefined): void {
  if (origin && ![origin.x, origin.y].every(value => Number.isFinite(value) && value >= 0 && value <= 1)) {
    throw new RangeError("Transform origin requires fractions between zero and one.")
  }
}

export function equalOrigin(a: Readonly<TransformOrigin> | undefined, b: Readonly<TransformOrigin> | undefined): boolean {
  return (a?.x ?? 0.5) === (b?.x ?? 0.5) && (a?.y ?? 0.5) === (b?.y ?? 0.5)
}

/** Observes only this view's transform and opacity targets and samples them on its scene's frame clock. */
export class ViewAnimation {
  private readonly tracks: Partial<Record<Property, AnimationTrack>> = {}
  private readonly maps: Partial<Record<Property, (value: number) => number>> = {}
  // Getters must never rerun a mapper against the *next* frame's reactive inputs.
  private readonly displayed: Record<Property, number> = { ...identity }
  private readonly observation: Observation
  private dirty = true
  private initialized: boolean
  private externalActive = false
  private suppliedOpacity = false
  private opacityOverride?: number
  private transformOverride?: Readonly<TransformTarget>
  private snapOpacity = false
  private snapTransform = false
  private targetOrigin?: Readonly<TransformOrigin>
  private targetBackfaceHidden = false
  private explicitPerspective = false

  constructor(
    private transformSource: TransformSource | undefined,
    private opacitySource: NumberSource | undefined,
    private transformOptions: AnimationOptions | undefined,
    private opacityOptions: AnimationOptions | undefined,
    private readonly invalidate: () => void,
    private readonly animations: AnimationSampler,
    seedFromIdentity = false,
  ) {
    this.observation = new Observation(() => { this.dirty = true; this.invalidate() })
    this.initialized = seedFromIdentity
  }

  get done(): boolean { return !this.dirty && !this.externalActive && properties.every(key => this.tracks[key]?.done !== false) }
  get fades(): boolean {
    return this.suppliedOpacity || this.opacityOverride !== undefined || this.value("opacity") !== 1 || this.tracks.opacity?.done === false
  }
  get tracksOpacity(): boolean {
    return this.opacitySource !== undefined || this.opacityOverride !== undefined || this.opacityOptions !== undefined ||
      this.value("opacity") !== 1 || this.tracks.opacity?.done === false
  }
  get origin(): Readonly<TransformOrigin> | undefined { return this.targetOrigin }
  get backfaceHidden(): boolean { return this.targetBackfaceHidden }
  get hasExplicitPerspective(): boolean { return this.explicitPerspective }

  value(key: Property): number { return this.displayed[key] }

  configure(
    transformSource: TransformSource | undefined,
    opacitySource: NumberSource | undefined,
    transformOptions: AnimationOptions | undefined,
    opacityOptions: AnimationOptions | undefined,
  ): void {
    if (this.transformSource === transformSource && this.opacitySource === opacitySource &&
        equalAnimation(this.transformOptions, transformOptions) && equalAnimation(this.opacityOptions, opacityOptions)) {
      return
    }
    if (transformOptions !== undefined) validateAnimationOptions(transformOptions)
    if (opacityOptions !== undefined) validateAnimationOptions(opacityOptions)
    this.transformSource = transformSource
    this.opacitySource = opacitySource
    this.transformOptions = transformOptions
    this.opacityOptions = opacityOptions
    this.dirty = true
    this.invalidate()
  }

  setOpacityOverride(override: number | undefined, snap = false): void {
    if (this.opacityOverride === override) return
    this.opacityOverride = override
    if (snap) this.snapOpacity = true
    this.dirty = true
    this.invalidate()
  }

  setTransformOverride(override: Readonly<TransformTarget> | undefined, snap = false): void {
    const prior = this.transformOverride
    if (prior === override || (prior && override && equalOrigin(prior.origin, override.origin) &&
        prior.backfaceVisibility === override.backfaceVisibility &&
        transformProperties.every(key => (key === "rotation"
          ? (prior.rotation ?? prior.rotateZ ?? prior.rotate) === (override.rotation ?? override.rotateZ ?? override.rotate)
          : prior[key] === override[key])))) return
    this.transformOverride = override
    if (snap) this.snapTransform = true
    this.dirty = true
    this.invalidate()
  }

  private sample(key: Property, input: NumberSource | undefined, now: number, options: AnimationOptions): boolean {
    let previous = this.tracks[key]
    // An absent channel stays at identity. A removed channel still has to animate home.
    if (input === undefined && !previous) return false
    let raw: number
    let map: ((value: number) => number) | undefined
    let external = false
    let active = false
    if (input === undefined || typeof input === "number") {
      raw = input ?? identity[key]
    } else {
      const mapped = isMappedSource(input)
      const source = mapped ? input.source : input
      if (mapped) map = input.map
      if (isAnimatedValue(source)) {
        const track = this.animations.sample(source, now)
        external = true
        active = animationActive(track)
        raw = track.value
      } else raw = source.get()
    }
    const target = map ? map(raw) : raw
    if (!Number.isFinite(raw) || !Number.isFinite(target) ||
        (!external && ((key === "opacity" && (target < 0 || target > 1)) || (key === "perspective" && target < 0)))) {
      throw new RangeError(key === "opacity" ? "Opacity requires a number from 0 to 1." : `Invalid transform target ${key}.`)
    }

    const prevMap = this.maps[key]
    if (!this.initialized || external) previous = undefined
    else if (!previous || prevMap !== map) {
      // A new mapping need not have an inverse. Only unmapped targets can start from the previous display value.
      // When the previous mapped track has already settled, reuse the cached displayed snapshot directly so a
      // retired mapper is never re-evaluated against next-frame reactive state.
      let start: number
      if (map) start = raw
      else if (!previous) start = identity[key]
      else if (prevMap) {
        if (previous.done) start = this.displayed[key]
        else {
          const old = advanceAnimation(previous, now).value
          const mapped = untracked(() => prevMap(old))
          start = Number.isFinite(mapped) ? mapped : this.displayed[key]
        }
      } else {
        start = advanceAnimation(previous, now).value
      }
      previous = settledTrack(start, now)
    }
    const track = sampleAnimation(previous, raw, now, previous ? options : immediate)
    this.maps[key] = map
    this.tracks[key] = track
    this.displayed[key] = track.value === raw ? target : map ? map(track.value) : track.value
    if (!Number.isFinite(this.displayed[key])) throw new RangeError(`Invalid transform target ${key}.`)
    return active
  }

  advance(now: number, reduceMotion = false): void {
    if (!this.dirty && !this.externalActive) {
      for (const key of properties) {
        const track = this.tracks[key]
        if (!track || track.done) continue
        const next = this.tracks[key] = reduceMotion
          ? settledTrack(track.target, now) : advanceAnimation(track, now)
        const map = this.maps[key]
        this.displayed[key] = map ? map(next.value) : next.value
        if (!Number.isFinite(this.displayed[key])) throw new RangeError(`Invalid transform target ${key}.`)
      }
      return
    }
    const tOptions = reduceMotion || this.snapTransform ? immediate : (this.transformOptions ?? immediate)
    const oOptions = reduceMotion || this.snapOpacity ? immediate : (this.opacityOptions ?? immediate)
    this.externalActive = this.observation.run(() => {
      const source = this.transformSource
      const base = typeof source === "function" ? source() : source && "get" in source ? source.get() : source
      const override = this.transformOverride
      const overrideRotation = override?.rotation ?? override?.rotateZ ?? override?.rotate
      const origin = override?.origin ?? base?.origin
      validateOrigin(origin)
      this.targetOrigin = origin
      this.targetBackfaceHidden = (override?.backfaceVisibility ?? base?.backfaceVisibility) === "hidden"
      this.explicitPerspective = (override?.perspective ?? base?.perspective) !== undefined
      let active = false
      for (let i = 0; i < transformProperties.length; i++) {
        const key = transformProperties[i]
        const value = key === "rotation"
          ? (overrideRotation ?? base?.rotation ?? base?.rotateZ ?? base?.rotate)
          : (override?.[key] ?? base?.[key])
        if (this.sample(key, value, now, tOptions)) active = true
      }
      const opacity = this.opacityOverride ?? this.opacitySource
      this.suppliedOpacity = opacity !== undefined
      return this.sample("opacity", opacity, now, oOptions) || active
    })
    this.snapTransform = this.snapOpacity = false
    this.initialized = true
    this.dirty = false
  }

  dispose(): void { this.observation.clear() }
}
