import {
  advanceAnimation, equalAnimation, hasAnimationTiming, sampleAnimation, settledTrack, validateAnimationOptions,
  AnimationSampler, type AnimationOptions, type AnimationTrack,
} from "../render/animation"
import {
  ViewAnimation, equalOrigin, transformIdentity, validateOrigin, type TransformOrigin, type TransformSource,
} from "./presentation"
import type { NumberSource, ViewStateStyle } from "./views"

/** Values applied relative to the view's normal layout and appearance. */
export interface TransitionValues {
  translateX?: number
  translateY?: number
  /** Uniform scale, multiplied by scaleX and scaleY. */
  scale?: number
  scaleX?: number
  scaleY?: number
  /** Clockwise rotation in radians. */
  rotation?: number
  /** 3D pitch rotation around the horizontal X axis in radians. */
  rotateX?: number
  /** 3D yaw rotation around the vertical Y axis in radians. */
  rotateY?: number
  /** Camera perspective distance in CSS pixels (`0` = orthographic). */
  perspective?: number
  /** Opacity of the composited subtree, between zero and one. */
  opacity?: number
  /** Fraction of the natural layout height, clipped without rewrapping the contents. */
  heightFactor?: number
}

export interface TransitionSpec {
  /** Initial values when entering the scene. */
  enter?: Readonly<TransitionValues>
  /** Defaults to enter for a symmetric transition. */
  exit?: Readonly<TransitionValues>
  /** Shared timing for enter and exit transitions when per-phase timing is omitted. Defaults to `all`. */
  animation?: AnimationOptions
  /** Override timing for the enter phase (falls back to `animation ?? all`). */
  enterAnimation?: AnimationOptions
  /** Override timing for the exit phase (falls back to `animation ?? all`). */
  exitAnimation?: AnimationOptions
  /** Animate views already present in the scene's first render. Defaults to false. */
  appear?: boolean
  /** Transform origin as fractions of the natural size. Defaults to the center. */
  origin?: Readonly<TransformOrigin>
  /** Fired once when an enter transition settles (not fired if interrupted by exit or unmount). */
  onEnterComplete?: () => void
  /** Fired once when an exit transition settles (not fired if reversed or cancelled). */
  onExitComplete?: () => void
  /** Animate changes to `transform` while mounted. */
  transform?: AnimationOptions
  /** Animate changes to `opacity` while mounted. */
  opacity?: AnimationOptions
  /** Animate changes to solid `style` fill, border, and interaction state colors while mounted. */
  colors?: AnimationOptions
  /** Shorthand timing applied to every transition channel unless overridden individually. */
  all?: AnimationOptions
}

/** Coordination mode for branch swaps in `Show`, `Switch`, `For`, and `RouteView`. */
export type TransitionMode = "sync" | "wait" | "popLayout"

/** Static or transition-aware spec attached by a control-flow primitive to its direct root host nodes. */
export type BranchTransition<Prev = unknown, Next = unknown> =
  | TransitionSpec
  | ((previous: Prev, next: Next) => TransitionSpec | undefined)

/** Pass a `TransitionSpec` or a single `AnimationOptions` shorthand (equivalent to `{ all: options }`). */
export type ViewTransitionProp = TransitionSpec | AnimationOptions

/** Configuration for automatic FLIP layout and shared-element animations. */
export interface LayoutTransitionSpec extends AnimationOptions {
  /** Animate only position (`"position"`), or both position and size (`"size"`, default). */
  mode?: "position" | "size"
  /** `"all"` (default) animates both in-place layout moves and `layoutId` handoffs; `"handoff"` animates only `layoutId` handoffs so resizing ancestors never causes lag. */
  scope?: "all" | "handoff"
}

/** Enable FLIP layout animations with default timing (`true`), custom `AnimationOptions`, or `{ mode, ...timing }`. */
export type LayoutTransitionProp = boolean | AnimationOptions | LayoutTransitionSpec

export interface ResolvedLayoutTransition {
  readonly animation: AnimationOptions
  readonly size: boolean
  readonly handoffOnly: boolean
}

const defaultFlipAnimation: AnimationOptions = { durationMs: 240, easing: "ease-out" }

/** Normalize `layoutTransition` and `layoutId` props into validated FLIP animation settings. */
export function resolveLayoutTransition(
  prop: LayoutTransitionProp | undefined,
  layoutId: string | undefined,
): ResolvedLayoutTransition | undefined {
  if (prop === false) return undefined
  if (prop === undefined) {
    if (layoutId === undefined || layoutId === "") return undefined
    return { animation: defaultFlipAnimation, size: true, handoffOnly: false }
  }
  if (prop === true) return { animation: defaultFlipAnimation, size: true, handoffOnly: false }
  const { mode, scope, ...timing } = prop as LayoutTransitionSpec
  const animation: AnimationOptions = hasAnimationTiming(timing) ? timing : defaultFlipAnimation
  validateAnimationOptions(animation)
  return { animation, size: mode !== "position", handoffOnly: scope === "handoff" }
}

const identity = {
  translateX: 0, translateY: 0, scale: 1, scaleX: 1, scaleY: 1, rotation: 0,
  rotateX: 0, rotateY: 0, perspective: 0, opacity: 1, heightFactor: 1,
} as const
const DEFAULT_PERSPECTIVE = 900
const properties = Object.keys(identity) as (keyof TransitionValues)[]
const immediate: AnimationOptions = { durationMs: 0 }

export interface ResolvedTransition {
  readonly spec: TransitionSpec
  readonly retainsExit: boolean
  readonly enter?: AnimationOptions
  readonly exit?: AnimationOptions
  readonly transform?: AnimationOptions
  readonly opacity?: AnimationOptions
  readonly colors?: AnimationOptions
}

/** Normalize a `TransitionSpec | AnimationOptions` prop into per-channel timing options and validate them. */
export function resolveTransition(prop: ViewTransitionProp | undefined): ResolvedTransition {
  if (prop === undefined) return { spec: {}, retainsExit: false }
  const spec: TransitionSpec = hasAnimationTiming(prop) ? { all: prop as AnimationOptions } : prop as TransitionSpec
  validateOrigin(spec.origin)
  for (const values of [spec.enter, spec.exit]) {
    if (!values) continue
    for (const key of properties) {
      const value = values[key]
      if (value === undefined) continue
      if (!Number.isFinite(value) || ((key === "heightFactor" || key === "opacity") && (value < 0 || value > 1)) ||
          (key === "perspective" && value < 0)) {
        throw new RangeError(`Invalid transition ${key}.`)
      }
    }
  }
  for (const key of ["animation", "enterAnimation", "exitAnimation", "transform", "opacity", "colors", "all"] as const) {
    if (spec[key] !== undefined) validateAnimationOptions(spec[key])
  }
  const shared = spec.animation ?? spec.all
  return {
    spec,
    retainsExit: spec.enter !== undefined || spec.exit !== undefined,
    enter: spec.enterAnimation ?? shared,
    exit: spec.exitAnimation ?? shared,
    transform: spec.transform ?? spec.all,
    opacity: spec.opacity ?? spec.all,
    colors: spec.colors ?? spec.all,
  }
}

/** Read the solid color transition timing from a view's `transition` prop without validating unrelated fields. */
export function colorTransitionOf(prop: ViewTransitionProp | undefined): AnimationOptions | undefined {
  if (prop === undefined) return undefined
  return hasAnimationTiming(prop) ? prop as AnimationOptions : (prop as TransitionSpec).colors ?? (prop as TransitionSpec).all
}

export function equalColorTransition(a: ViewTransitionProp | undefined, b: ViewTransitionProp | undefined): boolean {
  return equalAnimation(colorTransitionOf(a), colorTransitionOf(b))
}

/** Independent consumers of a sampled presentation. A single tick can affect several. */
export const PresentationChange = { blend: 1, spatial: 2, layout: 4, structure: 8 } as const

function phaseTracks(initial?: Readonly<TransitionValues>): Record<keyof TransitionValues, AnimationTrack> {
  const tracks = {} as Record<keyof TransitionValues, AnimationTrack>
  for (const key of properties) tracks[key] = settledTrack(initial?.[key] ?? identity[key])
  return tracks
}

/** Scene-owned presentation tracks, independent of component renders. */
export class ViewTransition {
  private modifiers?: ReturnType<typeof phaseTracks>
  private pending = false
  private leaving = false
  private disposed = false
  private phase: "idle" | "entering" | "exiting" = "idle"
  private presentation?: ViewAnimation
  private enterOptions?: AnimationOptions
  private exitOptions?: AnimationOptions
  private transformOptions?: AnimationOptions
  private opacityOptions?: AnimationOptions
  private originChanged = false
  private flip?: {
    x: AnimationTrack
    y: AnimationTrack
    scaleX: AnimationTrack
    scaleY: AnimationTrack
  }
  spec: TransitionSpec = {}
  rawProp?: ViewTransitionProp
  retainsExit = false

  constructor(
    prop: ViewTransitionProp | undefined,
    enter: boolean,
    private readonly invalidate: () => void = () => {},
    private readonly animations = new AnimationSampler(),
    reducedEnter = false,
    resolved?: ResolvedTransition,
  ) {
    this.configure(prop, resolved)
    if (enter || reducedEnter) this.primeEnter(reducedEnter)
  }

  // Idle presentation and FLIP never need to allocate or advance enter/exit tracks.
  get tracks() { return this.modifiers ??= phaseTracks() }
  private modifier(key: keyof TransitionValues): number { return this.modifiers?.[key].value ?? identity[key] }
  get isPending(): boolean { return this.pending }
  get exitDone(): boolean { return !this.pending && (!this.modifiers || properties.every(key => this.modifiers![key].done)) }
  get flipDone(): boolean {
    const f = this.flip
    return !f || (f.x.done && f.y.done && f.scaleX.done && f.scaleY.done)
  }
  get done(): boolean { return !this.originChanged && this.exitDone && this.flipDone && (!this.presentation || this.presentation.done) }
  get flipTranslateX(): number { return this.flip?.x.value ?? 0 }
  get flipTranslateY(): number { return this.flip?.y.value ?? 0 }
  get flipScaleX(): number { return this.flip?.scaleX.value ?? 1 }
  get flipScaleY(): number { return this.flip?.scaleY.value ?? 1 }
  get translateX(): number { return this.modifier("translateX") + (this.presentation?.value("translateX") ?? 0) + this.flipTranslateX }
  get translateY(): number { return this.modifier("translateY") + (this.presentation?.value("translateY") ?? 0) + this.flipTranslateY }
  get scaleX(): number { return this.modifier("scale") * this.modifier("scaleX") *
    (this.presentation?.value("scale") ?? 1) * (this.presentation?.value("scaleX") ?? 1) * this.flipScaleX }
  get scaleY(): number { return this.modifier("scale") * this.modifier("scaleY") *
    (this.presentation?.value("scale") ?? 1) * (this.presentation?.value("scaleY") ?? 1) * this.flipScaleY }
  get rotation(): number { return this.modifier("rotation") + (this.presentation?.value("rotation") ?? 0) }
  get rotateX(): number { return this.modifier("rotateX") + (this.presentation?.value("rotateX") ?? 0) }
  get rotateY(): number { return this.modifier("rotateY") + (this.presentation?.value("rotateY") ?? 0) }
  get perspective(): number {
    if (this.presentation?.hasExplicitPerspective) return Math.max(0, this.presentation.value("perspective"))
    if (this.spec.enter?.perspective !== undefined || this.spec.exit?.perspective !== undefined) {
      return Math.max(0, this.modifier("perspective"))
    }
    return DEFAULT_PERSPECTIVE
  }
  get backfaceHidden(): boolean { return Boolean(this.presentation?.backfaceHidden) }
  get has3d(): boolean {
    const rx = this.rotateX
    const ry = this.rotateY
    return Math.abs(Math.sin(rx)) > 1e-4 || Math.abs(Math.sin(ry)) > 1e-4 || Math.cos(rx) * Math.cos(ry) < 0
  }
  get isBackfaceCulled(): boolean {
    if (!this.backfaceHidden) return false
    return Math.cos(this.rotateX) * Math.cos(this.rotateY) <= 0
  }
  get opacity(): number { return Math.max(0, Math.min(1, this.modifier("opacity") * (this.presentation?.value("opacity") ?? 1))) }
  get fades(): boolean { return this.spec.enter?.opacity !== undefined || this.spec.exit?.opacity !== undefined || Boolean(this.presentation?.fades) }
  get tracksOpacity(): boolean { return Boolean(this.presentation?.tracksOpacity) }
  get origin(): Readonly<TransformOrigin> | undefined { return this.presentation?.origin ?? this.spec.origin }
  get heightFactor(): number { return Math.max(0, Math.min(1, this.modifier("heightFactor"))) }
  get resizes(): boolean { return this.spec.enter?.heightFactor !== undefined || this.spec.exit?.heightFactor !== undefined }

  configure(prop: ViewTransitionProp | undefined, resolved = resolveTransition(prop)): void {
    const previousOrigin = this.origin
    this.rawProp = prop
    this.spec = resolved.spec
    this.retainsExit = resolved.retainsExit
    this.enterOptions = resolved.enter
    this.exitOptions = resolved.exit
    this.transformOptions = resolved.transform
    this.opacityOptions = resolved.opacity
    this.checkOrigin(previousOrigin)
  }

  /** Seed an enter transition when a branch transition is attached to a newly mounted node that already had presentation tracks. */
  primeEnter(reduced: boolean): void {
    if (!this.retainsExit) return
    this.leaving = false
    if (reduced) {
      if (this.spec.onEnterComplete) {
        this.pending = true
        this.phase = "entering"
      }
      return
    }
    this.modifiers = phaseTracks(this.spec.enter)
    this.pending = true
    this.phase = "entering"
  }

  configurePresentation(
    transform: TransformSource | undefined,
    opacity: NumberSource | undefined,
    interactionState = false,
    seedFromIdentity = false,
  ): void {
    const needsAnimation = interactionState || transform !== undefined || typeof opacity === "object" || this.opacityOptions !== undefined
    if (this.presentation) {
      this.presentation.configure(transform, opacity, this.transformOptions, this.opacityOptions)
    } else if (needsAnimation) {
      this.presentation = new ViewAnimation(
        transform, opacity, this.transformOptions, this.opacityOptions, this.invalidate, this.animations, seedFromIdentity,
      )
    }
  }

  setOverride(state?: Pick<ViewStateStyle, "opacity" | "transform">, snap = false): void {
    this.presentation?.setTransformOverride(state?.transform, snap)
    if (this.tracksOpacity) this.presentation?.setOpacityOverride(state?.opacity, snap)
  }

  private checkOrigin(previous: Readonly<TransformOrigin> | undefined): void {
    if (equalOrigin(previous, this.origin)) return
    this.originChanged = true
    this.invalidate()
  }

  dispose(): void {
    this.disposed = true
    this.pending = false
    this.phase = "idle"
    this.flip = undefined
    this.presentation?.dispose()
  }

  /** Start a FLIP inverse delta that animates back to identity `(0, 0, 1, 1)` on the GPU anchor. */
  startFlip(
    delta: { readonly tx: number; readonly ty: number; readonly sx: number; readonly sy: number },
    animation: AnimationOptions,
    now: number,
  ): void {
    if (this.disposed) return
    const prevX = this.flip ? advanceAnimation(this.flip.x, now).velocity : 0
    const prevY = this.flip ? advanceAnimation(this.flip.y, now).velocity : 0
    this.flip = {
      x: sampleAnimation({ ...settledTrack(delta.tx, now), velocity: prevX }, 0, now, animation),
      y: sampleAnimation({ ...settledTrack(delta.ty, now), velocity: prevY }, 0, now, animation),
      scaleX: sampleAnimation(settledTrack(delta.sx, now), 1, now, animation),
      scaleY: sampleAnimation(settledTrack(delta.sy, now), 1, now, animation),
    }
    if (this.flipDone) this.flip = undefined
  }

  /** Clear any in-flight FLIP delta immediately (for example under reduced motion). */
  clearFlip(): boolean {
    if (!this.flip) return false
    this.flip = undefined
    return true
  }

  target(leaving: boolean): void {
    if (this.disposed || this.leaving === leaving) return
    this.leaving = leaving
    // If an idle view's exit was reversed before any frame sampled it, cancel back to idle
    // without fabricating an enter transition or spurious onEnterComplete callback.
    if (!leaving && this.pending && (!this.modifiers || properties.every(key =>
        this.modifiers![key].done && this.modifiers![key].value === identity[key]))) {
      this.pending = false
      this.phase = "idle"
      return
    }
    this.pending = true
    this.phase = leaving ? "exiting" : "entering"
  }

  advance(
    now: number,
    reduceMotion = false,
    collectComplete?: (callback: () => void, phase: "enter" | "exit") => void,
  ): number {
    if (this.disposed) return 0
    const {
      translateX, translateY, heightFactor, scaleX, scaleY, rotation,
      rotateX, rotateY, perspective, backfaceHidden, opacity, fades, has3d, isBackfaceCulled,
    } = this
    const previousOrigin = this.origin
    this.presentation?.advance(now, reduceMotion)
    if (this.flip) {
      if (reduceMotion) {
        this.flip = undefined
      } else {
        this.flip.x = advanceAnimation(this.flip.x, now)
        this.flip.y = advanceAnimation(this.flip.y, now)
        this.flip.scaleX = advanceAnimation(this.flip.scaleX, now)
        this.flip.scaleY = advanceAnimation(this.flip.scaleY, now)
        if (this.flipDone) this.flip = undefined
      }
    }
    if (this.phase !== "idle") {
      const tracks = this.tracks
      const target = this.leaving ? this.spec.exit ?? this.spec.enter : undefined
      const timing = this.leaving ? this.exitOptions : this.enterOptions
      for (const key of properties) {
        const previous = tracks[key]
        tracks[key] = this.pending
          ? sampleAnimation(previous, target?.[key] ?? identity[key], now, reduceMotion ? immediate : timing)
          : reduceMotion && !previous.done
            ? settledTrack(previous.target, now)
            : advanceAnimation(previous, now)
      }
      this.pending = false
      if (this.exitDone) {
        const finished = this.phase
        this.phase = "idle"
        const callback = finished === "entering" ? this.spec.onEnterComplete : this.spec.onExitComplete
        if (callback) {
          if (collectComplete) collectComplete(callback, finished === "entering" ? "enter" : "exit")
          else callback()
        }
      }
    }
    let changes = this.opacity === opacity ? 0 : PresentationChange.blend
    if (this.heightFactor !== heightFactor) changes |= PresentationChange.layout
    if (this.originChanged || !equalOrigin(previousOrigin, this.origin) ||
        this.translateX !== translateX || this.translateY !== translateY ||
        this.scaleX !== scaleX || this.scaleY !== scaleY || this.rotation !== rotation ||
        this.rotateX !== rotateX || this.rotateY !== rotateY || this.perspective !== perspective ||
        this.backfaceHidden !== backfaceHidden) changes |= PresentationChange.spatial
    if (fades !== this.fades || (has3d || backfaceHidden) !== (this.has3d || this.backfaceHidden) ||
        isBackfaceCulled !== this.isBackfaceCulled) changes |= PresentationChange.structure
    this.originChanged = false
    return changes
  }
}
