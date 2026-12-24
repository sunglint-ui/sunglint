import {
  createPressable,
  createTrack,
  type ClockAdapter,
  type ConnectTrackOptions,
  type DynamicsConfig,
  type InteractionPhase,
  type PressEvent,
  type PressableDynamics,
  type PressableOptions,
  type PressableSnapshot,
  type PressableState,
  type TrackOptions,
  type TrackState,
} from "./fsm"
import {
  createAnimatedValue,
  createEffect,
  createSignal,
  getOwner,
  interact,
  onCleanup,
  type AnimatedValue,
  type InteractController,
  type InteractSubscriber,
  type InteractionTarget,
  type KeyInputEvent,
  type PointerButton,
  type PointerInputEvent,
} from "@sunglint/ui"

/** Shared `interact` subscriber that calls `preventDefault()` on primary `pointerdown` to preserve text-field focus. */
export const preserveFocusInteract: InteractSubscriber = interact((target) =>
  target.on("pointerdown", (event) => {
    if (event.button === 0) event.preventDefault()
  }),
)

/**
 * Wraps a `(event: PointerInputEvent) => void` session handler into a zero-idle-cost `interact` subscriber:
 * subscribes strictly to `pointerdown` while idle and dynamically attaches `pointermove` / `pointerup` / `pointercancel`
 * only during an active pointer capture session.
 */
export function pointerSessionInteract(
  handler: (event: PointerInputEvent) => void,
  options?: { readonly buttons?: readonly PointerButton[]; readonly onHoverMove?: (event: PointerInputEvent) => void },
): InteractSubscriber {
  return interact((target) => {
    let sessionCleanup: (() => void) | undefined
    const clear = (): void => {
      if (sessionCleanup) {
        const fn = sessionCleanup
        sessionCleanup = undefined
        fn()
      }
    }
    const disposers: Array<() => void> = [
      () => clear(),
      target.on(
        "pointerdown",
        (down) => {
          clear()
          handler(down)
          const offMove = target.on("pointermove", (mv) => handler(mv))
          const finish = (ev: PointerInputEvent): void => {
            clear()
            handler(ev)
          }
          const offUp = target.on("pointerup", finish)
          const offCancel = target.on("pointercancel", finish)
          sessionCleanup = () => {
            offMove()
            offUp()
            offCancel()
          }
        },
        options?.buttons ? { buttons: options.buttons } : undefined,
      ),
    ]
    if (options?.onHoverMove) {
      const hoverFn = options.onHoverMove
      disposers.push(
        target.on("pointermove", (ev) => {
          if (ev.buttons === 0) hoverFn(ev)
        }),
      )
    }
    return disposers
  })
}

type TimerHandle = unknown
interface TimerHost {
  setTimeout?: (callback: () => void, ms: number) => TimerHandle
  clearTimeout?: (handle: TimerHandle) => void
}

export interface GraceTimerOptions {
  readonly delayMs: number | (() => number)
  readonly onExpire: () => void
}

export interface GraceTimer {
  enter(): void
  leave(): void
  cancel(): void
  isPending(): boolean
}

/** Lightweight component-scoped grace-period timer replacing the removed engine `createCoyoteTimer`. */
export function createGraceTimer(options: GraceTimerOptions): GraceTimer {
  const host = globalThis as unknown as TimerHost
  let pending: TimerHandle | undefined
  let disposed = false

  const clear = (): void => {
    if (pending !== undefined) {
      host.clearTimeout?.(pending)
      pending = undefined
    }
  }

  if (getOwner()) onCleanup(() => { disposed = true; clear() })

  return {
    enter() {
      clear()
    },
    leave() {
      if (disposed) return
      clear()
      const ms = typeof options.delayMs === "function" ? options.delayMs() : options.delayMs
      if (!Number.isFinite(ms) || ms <= 0 || typeof host.setTimeout !== "function") {
        options.onExpire()
        return
      }
      pending = host.setTimeout(() => {
        pending = undefined
        if (!disposed) options.onExpire()
      }, ms)
    },
    cancel: clear,
    isPending: () => pending !== undefined,
  }
}

export interface UsePressableOptions {
  readonly disabled?: () => boolean
  readonly readonly?: () => boolean
  readonly invalid?: () => boolean
  readonly slopPx?: number
  readonly coyoteTimeMs?: number
  readonly holdThresholdMs?: number
  readonly pressureThreshold?: number
  readonly suppressPressOnLongPress?: boolean
  readonly preserveFocus?: boolean
  readonly stopPropagation?: boolean
  readonly focusOnPress?: boolean
  readonly extra?: Record<string, unknown>
  readonly dynamics?: DynamicsConfig
  readonly clock?: ClockAdapter
  readonly onPress?: (event: PressEvent) => void
  readonly onSecondaryPress?: (event: PressEvent) => void
  readonly onLongPress?: () => void
  readonly onDynamics?: (dynamics: PressableDynamics, fsm: PressableState) => void
  readonly onKeyDown?: (event: KeyInputEvent) => boolean | void
}

export interface PressableBinding extends InteractController {
  readonly fsm: PressableState
  readonly snapshot: () => PressableSnapshot
  readonly phase: () => InteractionPhase
  readonly hovered: () => boolean
  readonly pressed: () => boolean
  readonly focused: () => boolean
  readonly focusVisible: () => boolean
  /** Lazy Signal subscribing strictly to the `longPress` threshold topic (zero idle timer cost). */
  readonly longPressed: () => boolean
  /** Lazy Signal subscribing strictly to the `deepPress` threshold topic. */
  readonly deepPressed: () => boolean
  /** Lazy Signal subscribing strictly to one user-defined `extra` state key updated via `fsm.updateExtra(...)`. */
  readonly extra: <T = unknown>(key: string) => () => T
  /** Lazy GPU `AnimatedValue` tracking `holdProgress` (0..1) via `dynamics` with zero Signal/cva recomputation. */
  readonly holdProgress: AnimatedValue
  /** Lazy GPU `AnimatedValue` tracking normalized `pressure` (0..1) via `dynamics` with zero Signal/cva recomputation. */
  readonly pressure: AnimatedValue
  /** Subscribes strictly to `pointerenter` / `pointerleave` without capturing presses or focus. */
  readonly hoverOnly: InteractSubscriber
  readonly activate: (source?: PressEvent["source"]) => boolean
}

function createLazyTopicSignal<T>(
  initial: () => T,
  subscribe: (update: () => void) => () => void,
  cleanups: Array<() => void>,
): () => T {
  let sig: ReturnType<typeof createSignal<T>> | undefined
  return () => {
    if (!sig) {
      const tuple = createSignal<T>(initial())
      sig = tuple
      cleanups.push(subscribe(() => tuple[1](() => initial())))
    }
    return sig[0]()
  }
}

/**
 * Setup-once reactive hook bridging `@sunglint/components/fsm`'s `PressableState` to Sunglint GPU views:
 * connects directly via `interact={press}` (or `interact={press.hoverOnly}`) and allocates topic Signals & GPU
 * `AnimatedValue` channels lazily.
 */
export function usePressable(options: UsePressableOptions = {}): PressableBinding {
  const fsmOptions: PressableOptions = {
    disabled: options.disabled?.() ?? false,
    readonly: options.readonly?.() ?? false,
    invalid: options.invalid?.() ?? false,
    slopPx: options.slopPx,
    coyoteTimeMs: options.coyoteTimeMs ?? 0,
    holdThresholdMs: options.holdThresholdMs,
    pressureThreshold: options.pressureThreshold,
    suppressPressOnLongPress: options.suppressPressOnLongPress,
    extra: options.extra,
    dynamics: options.dynamics,
    clock: options.clock,
    onPress: options.onPress,
    onSecondaryPress: options.onSecondaryPress,
    onLongPress: options.onLongPress,
    onDynamics: options.onDynamics,
  }
  const fsm = createPressable(fsmOptions)
  const cleanups: Array<() => void> = []

  if (getOwner()) {
    if (options.disabled) {
      createEffect(() => {
        fsm.setDisabled(Boolean(options.disabled!()))
      })
    }
    if (options.readonly) {
      createEffect(() => {
        fsm.setReadonly(Boolean(options.readonly!()))
      })
    }
    if (options.invalid) {
      createEffect(() => {
        fsm.setInvalid(Boolean(options.invalid!()))
      })
    }
    onCleanup(() => {
      for (const fn of cleanups) fn()
      cleanups.length = 0
      fsm.dispose()
    })
  }

  const phase = createLazyTopicSignal(() => fsm.snapshot().phase, (cb) => fsm.on("phase", cb), cleanups)
  const hovered = createLazyTopicSignal(() => fsm.snapshot().hovered, (cb) => fsm.on("hovered", cb), cleanups)
  const pressed = createLazyTopicSignal(() => fsm.snapshot().pressed, (cb) => fsm.on("pressed", cb), cleanups)
  const focused = createLazyTopicSignal(() => fsm.snapshot().focused, (cb) => fsm.on("focus", cb), cleanups)
  const focusVisible = createLazyTopicSignal(() => fsm.snapshot().focusVisible, (cb) => fsm.on("focus", cb), cleanups)
  const longPressed = createLazyTopicSignal(() => fsm.snapshot().longPressed, (cb) => fsm.on("longPress", cb), cleanups)
  const deepPressed = createLazyTopicSignal(() => fsm.snapshot().deepPressed, (cb) => fsm.on("deepPress", cb), cleanups)
  const snapshot = createLazyTopicSignal(() => fsm.snapshot(), (cb) => fsm.subscribe(cb), cleanups)

  const extraSignals = new Map<string, () => unknown>()
  const extra = <T = unknown>(key: string): (() => T) => {
    let getter = extraSignals.get(key)
    if (!getter) {
      getter = createLazyTopicSignal(() => fsm.snapshot()[key], (cb) => fsm.onExtra(key, cb), cleanups)
      extraSignals.set(key, getter)
    }
    return getter as () => T
  }

  let holdAnim: AnimatedValue | undefined
  let pressureAnim: AnimatedValue | undefined
  let dynamicsWired = false
  const ensureDynamicsAnim = (): void => {
    if (dynamicsWired) return
    dynamicsWired = true
    cleanups.push(
      fsm.on("dynamics", (d) => {
        holdAnim?.set(d.holdProgress)
        pressureAnim?.set(d.pressure)
      }),
    )
  }

  const hoverOnly: InteractSubscriber = interact((target) => [
    target.on("pointerenter", () => fsm.setHovered(true)),
    target.on("pointerleave", () => fsm.setHovered(false)),
  ])

  return {
    fsm,
    snapshot,
    phase,
    hovered,
    pressed,
    focused,
    focusVisible,
    longPressed,
    deepPressed,
    extra,
    get holdProgress() {
      if (!holdAnim) {
        holdAnim = createAnimatedValue(fsm.dynamics().holdProgress)
        ensureDynamicsAnim()
      }
      return holdAnim
    },
    get pressure() {
      if (!pressureAnim) {
        pressureAnim = createAnimatedValue(fsm.dynamics().pressure)
        ensureDynamicsAnim()
      }
      return pressureAnim
    },
    hoverOnly,
    connect(target: InteractionTarget) {
      return fsm.connect(target, {
        accessibility: false,
        cursor: false,
        preserveFocus: options.preserveFocus,
        stopPropagation: options.stopPropagation,
        focusOnPress: options.focusOnPress,
        onKeyDown: options.onKeyDown ? (ev) => options.onKeyDown!(ev as KeyInputEvent) : undefined,
      })
    },
    activate(source = "programmatic") {
      if (options.disabled?.() || options.readonly?.()) return false
      return fsm.activate(source)
    },
  }
}

export interface UseTrackOptions extends TrackOptions {
  readonly disabledAccessor?: () => boolean
  readonly readonlyAccessor?: () => boolean
  readonly orientation?: ConnectTrackOptions["orientation"]
  readonly insetPx?: number
  readonly wheel?: boolean
  readonly getFraction?: (event: PointerInputEvent) => number
}

export interface TrackBinding extends InteractController {
  readonly track: TrackState
  readonly fsm: PressableState
  readonly snapshot: () => PressableSnapshot
  readonly phase: () => InteractionPhase
  readonly hovered: () => boolean
  readonly pressed: () => boolean
  readonly focused: () => boolean
  readonly focusVisible: () => boolean
  readonly progress: () => number
  readonly value: () => number
  readonly dragging: () => boolean
  readonly activeStop: () => number
  readonly committed: () => boolean
  /** Subscribes strictly to `pointerenter` / `pointerleave` without capturing presses or focus. */
  readonly hoverOnly: InteractSubscriber
  readonly toggle: () => void
  readonly scrub: (rawProgress: number, pressure?: number) => void
  readonly release: () => void
  readonly setValue: TrackState["setValue"]
  readonly setStop: TrackState["setStop"]
  readonly stepBy: TrackState["stepBy"]
  readonly stepToMin: TrackState["stepToMin"]
  readonly stepToMax: TrackState["stepToMax"]
  readonly wheel: TrackState["wheel"]
}

/**
 * Setup-once reactive hook bridging `@sunglint/components/fsm`'s `TrackState` to Sunglint GPU views:
 * connects via `interact={track}` (or `interact={track.hoverOnly}`) with lazy topic Signals.
 */
export function useTrack(options: UseTrackOptions = {}): TrackBinding {
  const { disabledAccessor, readonlyAccessor, orientation, insetPx, wheel, getFraction, ...trackOptions } = options
  const track = createTrack({
    ...trackOptions,
    disabled: disabledAccessor?.() ?? trackOptions.disabled,
    readonly: readonlyAccessor?.() ?? trackOptions.readonly,
  })
  const cleanups: Array<() => void> = []

  if (getOwner()) {
    if (disabledAccessor) {
      createEffect(() => {
        track.setDisabled(Boolean(disabledAccessor()))
      })
    }
    if (readonlyAccessor) {
      createEffect(() => {
        track.setReadonly(Boolean(readonlyAccessor()))
      })
    }
    onCleanup(() => {
      for (const fn of cleanups) fn()
      cleanups.length = 0
      track.dispose()
    })
  }

  const subscribeValueAndScrub = (cb: () => void): (() => void) => {
    const a = track.on("value", cb)
    const b = track.on("scrub", cb)
    const c = track.on("commit", cb)
    return () => { a(); b(); c() }
  }

  const phase = createLazyTopicSignal(() => track.fsm.snapshot().phase, (cb) => track.on("phase", cb), cleanups)
  const hovered = createLazyTopicSignal(() => track.fsm.snapshot().hovered, (cb) => track.on("hovered", cb), cleanups)
  const pressed = createLazyTopicSignal(() => track.fsm.snapshot().pressed, (cb) => track.on("pressed", cb), cleanups)
  const focused = createLazyTopicSignal(() => track.fsm.snapshot().focused, (cb) => track.on("focus", cb), cleanups)
  const focusVisible = createLazyTopicSignal(() => track.fsm.snapshot().focusVisible, (cb) => track.on("focus", cb), cleanups)
  const progress = createLazyTopicSignal(() => track.progress, subscribeValueAndScrub, cleanups)
  const value = createLazyTopicSignal(() => track.value, subscribeValueAndScrub, cleanups)
  const dragging = createLazyTopicSignal(() => track.dragging, subscribeValueAndScrub, cleanups)
  const activeStop = createLazyTopicSignal(() => track.activeStop, subscribeValueAndScrub, cleanups)
  const committed = createLazyTopicSignal(() => track.committed, subscribeValueAndScrub, cleanups)
  const snapshot = createLazyTopicSignal(() => track.fsm.snapshot(), (cb) => track.fsm.subscribe(cb), cleanups)

  const hoverOnly: InteractSubscriber = interact((target) => [
    target.on("pointerenter", () => track.fsm.setHovered(true)),
    target.on("pointerleave", () => track.fsm.setHovered(false)),
  ])

  return {
    track,
    fsm: track.fsm,
    snapshot,
    phase,
    hovered,
    pressed,
    focused,
    focusVisible,
    progress,
    value,
    dragging,
    activeStop,
    committed,
    hoverOnly,
    connect(target: InteractionTarget) {
      return track.connect(target, {
        accessibility: false,
        cursor: false,
        orientation,
        insetPx,
        wheel,
        getFraction,
      })
    },
    toggle() {
      track.toggle()
    },
    scrub(rawProgress, pressure) {
      track.scrub(rawProgress, pressure)
    },
    release() {
      track.release()
    },
    setValue(nextVal, opts) {
      track.setValue(nextVal, opts)
    },
    setStop(index, opts) {
      track.setStop(index, opts)
    },
    stepBy(deltaSteps, opts) {
      track.stepBy(deltaSteps, opts)
    },
    stepToMin(opts) {
      track.stepToMin(opts)
    },
    stepToMax(opts) {
      track.stepToMax(opts)
    },
    wheel(deltaX, deltaY, opts) {
      return track.wheel(deltaX, deltaY, opts)
    },
  }
}
