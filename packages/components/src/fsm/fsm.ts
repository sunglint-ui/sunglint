import type { InteractController, InteractionTarget } from "@sunglint/ui"
import {
  connectPressableTarget,
  connectTrackTarget,
  type ConnectPressableOptions,
  type ConnectTrackOptions,
} from "./controllers"
import {
  createAnimatedNumber,
  prefersReducedMotion,
  sharedTicker,
  stepDampedSpring,
  type AnimatedNumber,
  type AnimatedTargetOptions,
  type SpringTicker,
  type TickerListener,
} from "./spring"
import { createTopicBus } from "./topic-bus"

export type InteractionPhase = "disabled" | "pressed" | "hovered" | "idle"

export interface ClockAdapter {
  readonly now?: () => number
  readonly setTimeout?: (fn: () => void, delayMs: number) => unknown
  readonly clearTimeout?: (handle: unknown) => void
  readonly ticker?: SpringTicker
  readonly reducedMotion?: boolean
}

export interface ModalityEventTarget {
  addEventListener(type: string, listener: (event: any) => void, capture?: boolean): void
  removeEventListener(type: string, listener: (event: any) => void, capture?: boolean): void
}

export interface ModalityTracker {
  isKeyboard(): boolean
  setKeyboard(next: boolean): void
  subscribe(fn: (isKeyboard: boolean) => void): () => void
  dispose(): void
}

const hostRuntime = globalThis as unknown as {
  readonly performance?: { now(): number }
  readonly window?: ModalityEventTarget
  setTimeout(fn: () => void, delayMs: number): unknown
  clearTimeout(handle: unknown): void
}

const defaultNow = (): number =>
  typeof hostRuntime.performance?.now === "function" ? hostRuntime.performance.now() : Date.now()

const hostTimers = hostRuntime

/**
 * Global interaction modality tracker (keyboard vs pointer) used by DOM hosts when native
 * `:focus-visible` / `SceneFocus` modality is not directly supplied on the focus event.
 */
export function createModalityTracker(
  win: ModalityEventTarget | undefined = hostRuntime.window,
): ModalityTracker {
  let keyboardModality = false
  const listeners = new Set<(isKeyboard: boolean) => void>()

  const setKeyboard = (next: boolean): void => {
    if (keyboardModality === next) return
    keyboardModality = next
    for (const fn of listeners) fn(next)
  }

  const onKeyDown = (e: { key?: string }): void => {
    if (e.key === "Shift" || e.key === "Control" || e.key === "Alt" || e.key === "Meta") return
    setKeyboard(true)
  }

  const onPointerDown = (e: { target?: { closest?: (selector: string) => unknown } | null }): void => {
    if (e.target?.closest?.("[data-sim-kbd]")) return
    setKeyboard(false)
  }

  if (win?.addEventListener) {
    win.addEventListener("keydown", onKeyDown, true)
    win.addEventListener("pointerdown", onPointerDown, true)
  }

  return {
    isKeyboard: () => keyboardModality,
    setKeyboard,
    subscribe(fn) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    dispose() {
      if (win?.removeEventListener) {
        win.removeEventListener("keydown", onKeyDown, true)
        win.removeEventListener("pointerdown", onPointerDown, true)
      }
      listeners.clear()
    },
  }
}

export const globalModality: ModalityTracker = createModalityTracker()

export function normalizePointerPressure(
  pressure: number | undefined,
  pointerType = "mouse",
  isDown = true,
): number {
  if (!isDown) return 0
  if (typeof pressure !== "number" || !Number.isFinite(pressure) || pressure <= 0) {
    return pointerType === "mouse" ? 0.5 : 0.5
  }
  return Math.max(0, Math.min(1, pressure))
}

export interface PressableDynamics {
  readonly pressDurationMs: number
  readonly holdProgress: number
  readonly pressure: number
  readonly velocity: number
  readonly speed: number
}

export type PressSource = "pointer" | "keyboard" | "programmatic"

export interface PressEvent {
  readonly source: PressSource
}

export interface FocusState {
  readonly focused: boolean
  readonly focusVisible: boolean
}

export interface PressableSnapshot {
  readonly phase: InteractionPhase
  readonly hovered: boolean
  readonly pressed: boolean
  readonly focused: boolean
  readonly focusVisible: boolean
  readonly disabled: boolean
  readonly readonly: boolean
  readonly invalid: boolean
  readonly longPressed: boolean
  readonly deepPressed: boolean
  readonly slopExceeded: boolean
  readonly [key: string]: unknown
}

export interface PressableTopicMap {
  readonly phase: InteractionPhase
  readonly pressed: boolean
  readonly hovered: boolean
  readonly focus: FocusState
  readonly disabled: boolean
  readonly readonly: boolean
  readonly invalid: boolean
  readonly longPress: boolean
  readonly deepPress: boolean
  readonly dynamics: PressableDynamics
  readonly activate: PressEvent
  readonly secondaryActivate: PressEvent
}

export interface DynamicsConfig {
  readonly holdThresholdMs?: number
  readonly pressureThreshold?: number
  readonly flickVelocityThreshold?: number
  readonly coyoteTimeMs?: number
  readonly slopPx?: number
  readonly onDynamics?: (dynamics: PressableDynamics, fsm: PressableState) => void
}

export interface PressableOptions extends ConnectPressableOptions {
  readonly disabled?: boolean
  readonly readonly?: boolean
  readonly invalid?: boolean
  readonly holdThresholdMs?: number
  readonly pressureThreshold?: number
  readonly coyoteTimeMs?: number
  readonly slopPx?: number
  readonly suppressPressOnLongPress?: boolean
  readonly onPress?: (event: PressEvent) => void
  readonly onSecondaryPress?: (event: PressEvent) => void
  readonly onLongPress?: () => void
  readonly onDynamics?: (dynamics: PressableDynamics, fsm: PressableState) => void
  readonly dynamics?: DynamicsConfig
  readonly extra?: Record<string, unknown>
  readonly clock?: ClockAdapter
}

export interface PressableState extends InteractController {
  readonly hasActivationHandler: boolean
  readonly hasSecondaryHandler: boolean
  snapshot(): PressableSnapshot
  dynamics(): PressableDynamics
  on<K extends keyof PressableTopicMap>(
    topic: K,
    listener: (payload: PressableTopicMap[K]) => void,
  ): () => void
  /** Subscribe lazily to a single user-defined `extra` state key updated via `updateExtra`. */
  onExtra<T = unknown>(key: string, listener: (value: T) => void): () => void
  connect(target: InteractionTarget, opts?: ConnectPressableOptions): () => void
  setHovered(next: boolean): void
  setPressed(next: boolean, nextPressure?: number): void
  setPointerDistance(distancePx: number): void
  releasePress(opts?: { readonly inside?: boolean; readonly distancePx?: number; readonly source?: PressSource }): boolean
  activate(source?: PressSource): boolean
  triggerSecondary(source?: PressSource): boolean
  setPressure(nextPressure: number): void
  setVelocity(nextVelocity: number): void
  configureDynamics(cfg?: { readonly holdThresholdMs?: number; readonly pressureThreshold?: number }): void
  setFocused(next: boolean, modalityKeyboard?: boolean): void
  syncModality(isKbd: boolean): void
  setDisabled(next: boolean): void
  setReadonly(next: boolean): void
  setInvalid(next: boolean): void
  updateExtra(patch: Record<string, unknown>, reason?: string, silent?: boolean): void
  subscribe(fn: (snapshot: PressableSnapshot, reason: string) => void): () => void
  subscribeDynamics(fn: (dynamics: PressableDynamics) => void): () => void
  dispose(): void
}

/**
 * Dual-track Pressable Finite State Machine + Lazy Topic Publisher:
 * - Discrete mutually-exclusive `phase`: `"disabled" > "pressed" > "hovered" > "idle"`
 * - Selective topic subscriptions (`on("phase" | "pressed" | "hovered" | "focus" | "longPress" | "deepPress" | "dynamics" | ...)` and `onExtra(key)`)
 * - Invariant I1: 60fps dynamics ticker & hold timer stay completely dormant unless subscribed.
 */
export function createPressableState(options: PressableOptions = {}): PressableState {
  const dynOpts = options.dynamics ?? {}
  const explicitHoldConfigured =
    options.holdThresholdMs !== undefined || dynOpts.holdThresholdMs !== undefined
  let holdThresholdMs = Math.max(40, dynOpts.holdThresholdMs ?? options.holdThresholdMs ?? 360)
  let pressureThreshold = dynOpts.pressureThreshold ?? options.pressureThreshold ?? 0.75
  const coyoteTimeMs = Math.max(0, dynOpts.coyoteTimeMs ?? options.coyoteTimeMs ?? 0)
  const slopPx = Math.max(0, dynOpts.slopPx ?? options.slopPx ?? 5)
  const suppressPressOnLongPress = Boolean(options.suppressPressOnLongPress)
  const onPressHook = options.onPress
  const onSecondaryPressHook = options.onSecondaryPress
  const onLongPressHook = options.onLongPress
  const onDynamicsHook = dynOpts.onDynamics ?? options.onDynamics

  const clock = options.clock
  const nowMs = clock?.now ?? defaultNow
  const schedSetTimeout = clock?.setTimeout ?? ((fn: () => void, ms: number) => hostTimers.setTimeout(fn, ms))
  const schedClearTimeout = clock?.clearTimeout ?? ((id: unknown) => hostTimers.clearTimeout(id))
  const ticker = clock?.ticker ?? sharedTicker

  let hasCustomExtra = Boolean(options.extra && Object.keys(options.extra).length > 0)
  const extra: Record<string, unknown> = {
    longPressed: false,
    deepPressed: false,
  }
  if (options.extra) {
    const extraKeys = Object.keys(options.extra)
    for (let i = 0; i < extraKeys.length; i++) {
      const k = extraKeys[i]!
      extra[k] = options.extra[k]
    }
  }
  const state = {
    hovered: false,
    pressed: false,
    focused: false,
    focusVisible: false,
    disabled: Boolean(options.disabled),
    readonly: Boolean(options.readonly),
    invalid: Boolean(options.invalid),
    slopExceeded: false,
    extra,
  }

  let pressStartTime = 0
  let pressDurationMs = 0
  let holdProgress = 0
  let pressure = 0
  let velocity = 0
  let velocitySetTime = 0
  let activeTicker = false
  let coyoteTimer: unknown = undefined
  let holdTimer: unknown = undefined
  let pressEpoch = 0
  let disposed = false

  const topics = createTopicBus<PressableTopicMap>()
  const extraTopics = createTopicBus<Record<string, unknown>>()
  const listeners = new Set<(snapshot: PressableSnapshot, reason: string) => void>()
  const dynamicsListeners = new Set<(dynamics: PressableDynamics) => void>()

  const getPhase = (): InteractionPhase => {
    if (state.disabled) return "disabled"
    if (state.pressed) return "pressed"
    if (state.hovered && !state.readonly) return "hovered"
    return "idle"
  }

  let lastEmittedPhase: InteractionPhase = getPhase()
  let lastEmittedHovered = state.hovered
  let lastEmittedPressed = state.pressed
  let lastEmittedFocused = state.focused
  let lastEmittedFocusVisible = state.focusVisible
  let lastEmittedDisabled = state.disabled
  let lastEmittedReadonly = state.readonly
  let lastEmittedInvalid = state.invalid
  let lastEmittedLongPressed = Boolean(state.extra.longPressed)
  let lastEmittedDeepPressed = Boolean(state.extra.deepPressed)

  const needsContinuousDynamics = (): boolean =>
    dynamicsListeners.size > 0 ||
    topics.count("dynamics") > 0 ||
    Boolean(onDynamicsHook)

  const needsHoldDetection = (): boolean =>
    needsContinuousDynamics() ||
    topics.count("longPress") > 0 ||
    Boolean(onLongPressHook) ||
    suppressPressOnLongPress ||
    explicitHoldConfigured ||
    listeners.size > 0

  const snapshot = (): PressableSnapshot => {
    const base: PressableSnapshot = {
      phase: getPhase(),
      hovered: state.hovered,
      pressed: state.pressed,
      focused: state.focused,
      focusVisible: state.focusVisible,
      disabled: state.disabled,
      readonly: state.readonly,
      invalid: state.invalid,
      longPressed: Boolean(state.extra.longPressed),
      deepPressed: Boolean(state.extra.deepPressed),
      slopExceeded: state.slopExceeded,
    }
    if (!hasCustomExtra) return base
    const out: Record<string, unknown> = {}
    const ekeys = Object.keys(state.extra)
    for (let i = 0; i < ekeys.length; i++) out[ekeys[i]!] = state.extra[ekeys[i]!]
    const bkeys = Object.keys(base)
    for (let i = 0; i < bkeys.length; i++) out[bkeys[i]!] = base[bkeys[i]!]
    return out as PressableSnapshot
  }

  const dynamicsSnapshot = (): PressableDynamics => {
    const now = nowMs()
    const liveDuration = state.pressed && !activeTicker
      ? Math.max(0, now - pressStartTime)
      : pressDurationMs
    const liveHold = state.pressed && !activeTicker
      ? Math.min(1, liveDuration / holdThresholdMs)
      : holdProgress
    let liveVel = velocity
    if (!activeTicker && Math.abs(liveVel) > 0) {
      const dt = Math.max(0, (now - velocitySetTime) / 1000)
      if (dt > 0) {
        liveVel *= Math.exp(-14 * dt)
        if (Math.abs(liveVel) <= 0.002) liveVel = 0
      }
    }
    return {
      pressDurationMs: liveDuration,
      holdProgress: liveHold,
      pressure,
      velocity: liveVel,
      speed: Math.abs(liveVel),
    }
  }

  const flushDiscreteTopics = (): void => {
    const nextPhase = getPhase()
    if (nextPhase !== lastEmittedPhase) {
      lastEmittedPhase = nextPhase
      topics.emit("phase", nextPhase)
    }
    if (state.pressed !== lastEmittedPressed) {
      lastEmittedPressed = state.pressed
      topics.emit("pressed", state.pressed)
    }
    if (state.hovered !== lastEmittedHovered) {
      lastEmittedHovered = state.hovered
      topics.emit("hovered", state.hovered)
    }
    if (state.focused !== lastEmittedFocused || state.focusVisible !== lastEmittedFocusVisible) {
      lastEmittedFocused = state.focused
      lastEmittedFocusVisible = state.focusVisible
      topics.emit("focus", { focused: state.focused, focusVisible: state.focusVisible })
    }
    if (state.disabled !== lastEmittedDisabled) {
      lastEmittedDisabled = state.disabled
      topics.emit("disabled", state.disabled)
    }
    if (state.readonly !== lastEmittedReadonly) {
      lastEmittedReadonly = state.readonly
      topics.emit("readonly", state.readonly)
    }
    if (state.invalid !== lastEmittedInvalid) {
      lastEmittedInvalid = state.invalid
      topics.emit("invalid", state.invalid)
    }
    const longP = Boolean(state.extra.longPressed)
    if (longP !== lastEmittedLongPressed) {
      lastEmittedLongPressed = longP
      topics.emit("longPress", longP)
      if (longP) onLongPressHook?.()
    }
    const deepP = Boolean(state.extra.deepPressed)
    if (deepP !== lastEmittedDeepPressed) {
      lastEmittedDeepPressed = deepP
      topics.emit("deepPress", deepP)
    }
  }

  const emit = (reason: string): void => {
    flushDiscreteTopics()
    if (listeners.size > 0) {
      const snap = snapshot()
      for (const fn of listeners) fn(snap, reason)
    }
  }

  let syncGuard = false
  const updateExtra = (patch: Record<string, unknown>, reason = "extra", silent = false): void => {
    const changedKeys: string[] = []
    for (const [k, v] of Object.entries(patch)) {
      if (!Object.is(state.extra[k], v)) {
        if (k !== "longPressed" && k !== "deepPressed") hasCustomExtra = true
        state.extra[k] = v
        changedKeys.push(k)
      }
    }
    if (changedKeys.length > 0) {
      for (const k of changedKeys) extraTopics.emit(k, state.extra[k])
      if (!silent && !syncGuard) emit(reason)
    }
  }

  const syncDerivedStates = (reason = "dynamics", silent = false): void => {
    const liveDur = state.pressed && !activeTicker
      ? Math.max(pressDurationMs, nowMs() - pressStartTime)
      : pressDurationMs
    const patch = {
      longPressed: state.pressed && liveDur >= holdThresholdMs,
      deepPressed: state.pressed && pressure >= pressureThreshold,
    }
    const prevGuard = syncGuard
    if (silent) syncGuard = true
    try {
      updateExtra(patch, reason, silent)
      onDynamicsHook?.(dynamicsSnapshot(), api)
    } finally {
      syncGuard = prevGuard
    }
  }

  const emitDynamics = (): void => {
    if (dynamicsListeners.size === 0 && topics.count("dynamics") === 0) return
    const d = dynamicsSnapshot()
    for (const fn of dynamicsListeners) fn(d)
    topics.emit("dynamics", d)
  }

  const clearHoldTimer = (): void => {
    if (holdTimer !== undefined) {
      schedClearTimeout(holdTimer)
      holdTimer = undefined
    }
  }

  const stopDynamicsTicker = (): void => {
    if (!activeTicker) return
    activeTicker = false
    ticker.remove(stepDynamics)
  }

  const stepDynamics: TickerListener = (dt, now) => {
    let keepRunning = false
    if (state.pressed) {
      const t = typeof now === "number" ? now : nowMs()
      pressDurationMs = Math.max(0, t - pressStartTime)
      holdProgress = Math.min(1, pressDurationMs / holdThresholdMs)
      if (holdProgress < 1 || !state.extra.longPressed) keepRunning = true
    } else if (holdProgress > 0 || pressDurationMs > 0) {
      holdProgress = Math.max(0, holdProgress - dt * 5)
      if (holdProgress <= 0.001) {
        holdProgress = 0
        pressDurationMs = 0
      } else {
        keepRunning = true
      }
    }

    if (Math.abs(velocity) > 0.002) {
      velocity *= Math.exp(-14 * dt)
      if (Math.abs(velocity) <= 0.002) velocity = 0
      else keepRunning = true
    }

    syncDerivedStates("dynamics")
    emitDynamics()
    if (!keepRunning) stopDynamicsTicker()
  }

  const ensureDynamicsTicker = (): void => {
    if (disposed || activeTicker) return
    if (!ticker.isAvailable) return
    clearHoldTimer()
    activeTicker = true
    ticker.add(stepDynamics)
  }

  const armPressSamplers = (): void => {
    if (disposed || !state.pressed) return
    if (needsContinuousDynamics()) {
      ensureDynamicsTicker()
      return
    }
    if (needsHoldDetection() && holdTimer === undefined && !state.extra.longPressed) {
      const epoch = pressEpoch
      const elapsed = Math.max(0, nowMs() - pressStartTime)
      const remaining = Math.max(0, holdThresholdMs - elapsed)
      holdTimer = schedSetTimeout(() => {
        holdTimer = undefined
        if (disposed || !state.pressed || pressEpoch !== epoch) return
        pressDurationMs = Math.max(holdThresholdMs, nowMs() - pressStartTime)
        holdProgress = 1
        syncDerivedStates("dynamics")
      }, remaining)
    }
  }

  const clearCoyoteTimer = (): void => {
    if (coyoteTimer !== undefined) {
      schedClearTimeout(coyoteTimer)
      coyoteTimer = undefined
    }
  }

  const commitHoverOut = (expectedPressEpoch = pressEpoch): void => {
    clearCoyoteTimer()
    if (disposed || !state.hovered) return
    state.hovered = false
    if (state.pressed && !state.extra.dragging && pressEpoch === expectedPressEpoch) {
      state.pressed = false
      state.slopExceeded = false
      pressure = 0
      clearHoldTimer()
      syncDerivedStates("hover-out", true)
      emitDynamics()
      if (needsContinuousDynamics() && (holdProgress > 0 || Math.abs(velocity) > 0)) {
        ensureDynamicsTicker()
      } else {
        pressDurationMs = 0
        holdProgress = 0
      }
    }
    emit("hover-out")
  }

  const syncHandlerFlags = (): void => {
    ;(api as { hasActivationHandler: boolean; hasSecondaryHandler: boolean }).hasActivationHandler =
      Boolean(onPressHook) || topics.count("activate") > 0
    ;(api as { hasActivationHandler: boolean; hasSecondaryHandler: boolean }).hasSecondaryHandler =
      Boolean(onSecondaryPressHook) || topics.count("secondaryActivate") > 0
  }

  const api: PressableState = {
    hasActivationHandler: Boolean(onPressHook),
    hasSecondaryHandler: Boolean(onSecondaryPressHook),
    snapshot,
    dynamics: dynamicsSnapshot,
    on(topic, listener) {
      const off = topics.on(topic, listener, (t, count) => {
        if ((t === "dynamics" || t === "longPress") && count > 0 && state.pressed) {
          armPressSamplers()
        }
      })
      if (topic === "activate" || topic === "secondaryActivate") syncHandlerFlags()
      return () => {
        off()
        if (topic === "activate" || topic === "secondaryActivate") syncHandlerFlags()
      }
    },
    onExtra(key, listener) {
      return extraTopics.on(key, listener as (v: unknown) => void)
    },
    connect(target, connectOpts) {
      return connectPressableTarget(target, api, connectOpts ?? options)
    },
    setHovered(next) {
      if (disposed) return
      if (next) {
        clearCoyoteTimer()
        if (state.hovered || state.disabled) return
        state.hovered = true
        emit("hover-in")
        return
      }
      if (!state.hovered) return
      if (coyoteTimeMs > 0 && !state.disabled) {
        clearCoyoteTimer()
        const epochAtLeave = pressEpoch
        coyoteTimer = schedSetTimeout(() => commitHoverOut(epochAtLeave), coyoteTimeMs)
        return
      }
      commitHoverOut(pressEpoch)
    },
    setPressed(next, nextPressure) {
      if (disposed) return
      if (next && (state.disabled || state.readonly)) return
      if (typeof nextPressure === "number") {
        pressure = Math.max(0, Math.min(1, nextPressure))
      } else if (next && pressure === 0) {
        pressure = 0.5
      } else if (!next) {
        pressure = 0
      }
      if (state.pressed === next) {
        syncDerivedStates("pressure")
        emitDynamics()
        return
      }
      state.pressed = next
      if (next) {
        pressEpoch++
        pressStartTime = nowMs()
        pressDurationMs = 0
        holdProgress = 0
        state.slopExceeded = false
        armPressSamplers()
      } else {
        state.slopExceeded = false
        clearHoldTimer()
        if (needsContinuousDynamics() && (holdProgress > 0 || Math.abs(velocity) > 0)) {
          ensureDynamicsTicker()
        } else {
          pressDurationMs = 0
          holdProgress = 0
        }
      }
      syncDerivedStates(next ? "press-down" : "press-up", true)
      emitDynamics()
      emit(next ? "press-down" : "press-up")
    },
    setPointerDistance(distancePx) {
      if (disposed || !state.pressed || state.slopExceeded) return
      if (slopPx > 0 && Number.isFinite(distancePx) && distancePx >= slopPx) {
        state.slopExceeded = true
        emit("slop")
      }
    },
    releasePress({ inside = true, distancePx, source = "pointer" } = {}) {
      if (disposed) return false
      if (typeof distancePx === "number" && Number.isFinite(distancePx) && slopPx > 0 && distancePx >= slopPx) {
        state.slopExceeded = true
      }
      if (state.pressed && needsHoldDetection()) {
        syncDerivedStates("release-check", true)
      }
      const snapBefore = snapshot()
      const canActivate =
        snapBefore.pressed &&
        !snapBefore.disabled &&
        !snapBefore.readonly &&
        inside &&
        !snapBefore.slopExceeded &&
        !(suppressPressOnLongPress && snapBefore.longPressed)
      api.setPressed(false)
      if (!canActivate) return false
      const ev: PressEvent = { source }
      onPressHook?.(ev)
      topics.emit("activate", ev)
      return true
    },
    activate(source = "programmatic") {
      if (disposed || state.disabled || state.readonly) return false
      const ev: PressEvent = { source }
      onPressHook?.(ev)
      topics.emit("activate", ev)
      return true
    },
    triggerSecondary(source = "programmatic") {
      if (disposed || state.disabled || state.readonly) return false
      const ev: PressEvent = { source }
      onSecondaryPressHook?.(ev)
      topics.emit("secondaryActivate", ev)
      return true
    },
    setPressure(nextPressure) {
      if (disposed) return
      const clamped = state.disabled || state.readonly ? 0 : Math.max(0, Math.min(1, nextPressure))
      if (Math.abs(clamped - pressure) < 1e-4) return
      pressure = clamped
      syncDerivedStates("pressure")
      emitDynamics()
    },
    setVelocity(nextVelocity) {
      if (disposed) return
      const raw = Number.isFinite(nextVelocity) ? nextVelocity : 0
      const v = Math.abs(raw) <= 0.002 ? 0 : raw
      velocity = v
      velocitySetTime = nowMs()
      if (v !== 0 && needsContinuousDynamics()) ensureDynamicsTicker()
      syncDerivedStates("velocity")
      emitDynamics()
    },
    configureDynamics(cfg = {}) {
      if (typeof cfg.holdThresholdMs === "number") holdThresholdMs = Math.max(40, cfg.holdThresholdMs)
      if (typeof cfg.pressureThreshold === "number") pressureThreshold = cfg.pressureThreshold
      syncDerivedStates("configure-dynamics")
      emitDynamics()
    },
    setFocused(next, modalityKeyboard = globalModality.isKeyboard()) {
      if (disposed) return
      const nextVisible = next ? modalityKeyboard : false
      const clearingStalePress = !next && state.pressed
      if (state.focused === next && state.focusVisible === nextVisible && !clearingStalePress) return
      const focusChanged = state.focused !== next || state.focusVisible !== nextVisible
      state.focused = next
      state.focusVisible = nextVisible
      if (clearingStalePress) {
        state.pressed = false
        state.slopExceeded = false
        pressure = 0
        clearHoldTimer()
        if (needsContinuousDynamics() && (holdProgress > 0 || Math.abs(velocity) > 0)) {
          ensureDynamicsTicker()
        } else {
          pressDurationMs = 0
          holdProgress = 0
        }
        syncDerivedStates("blur", true)
        emitDynamics()
      }
      if (focusChanged || clearingStalePress) emit(next ? "focus" : "blur")
    },
    syncModality(isKbd) {
      if (!state.focused) return
      if (state.focusVisible !== isKbd) {
        state.focusVisible = isKbd
        emit(isKbd ? "modality-keyboard" : "modality-pointer")
      }
    },
    setDisabled(next) {
      if (disposed || state.disabled === next) return
      clearCoyoteTimer()
      clearHoldTimer()
      state.disabled = next
      if (next) {
        state.pressed = false
        state.hovered = false
        state.slopExceeded = false
        pressure = 0
        holdProgress = 0
        pressDurationMs = 0
        velocity = 0
        stopDynamicsTicker()
        syncDerivedStates("disabled", true)
        emitDynamics()
      }
      emit("disabled")
    },
    setReadonly(next) {
      if (disposed || state.readonly === next) return
      clearHoldTimer()
      state.readonly = next
      if (next) {
        state.pressed = false
        state.slopExceeded = false
        pressure = 0
        pressDurationMs = 0
        holdProgress = 0
        syncDerivedStates("readonly", true)
        emitDynamics()
      }
      emit("readonly")
    },
    setInvalid(next) {
      if (disposed || state.invalid === next) return
      state.invalid = next
      emit("invalid")
    },
    updateExtra,
    subscribe(fn) {
      listeners.add(fn)
      if (state.pressed) armPressSamplers()
      fn(snapshot(), "init")
      return () => listeners.delete(fn)
    },
    subscribeDynamics(fn) {
      dynamicsListeners.add(fn)
      if (state.pressed) ensureDynamicsTicker()
      fn(dynamicsSnapshot())
      return () => dynamicsListeners.delete(fn)
    },
    dispose() {
      disposed = true
      clearCoyoteTimer()
      clearHoldTimer()
      stopDynamicsTicker()
      topics.clear()
      syncHandlerFlags()
      extraTopics.clear()
      listeners.clear()
      dynamicsListeners.clear()
    },
  }

  return api
}

export const createPressable = createPressableState

export interface ImpactPulse {
  readonly value: number
  trigger(intensity?: number): void
  subscribe(fn: (value: number) => void): () => void
  dispose(): void
}

export function createImpactPulse(durationMs = 55, clock?: ClockAdapter): ImpactPulse {
  let value = 0
  let peak = 1
  let elapsed = 0
  let running = false
  const ticker = clock?.ticker ?? sharedTicker
  const listeners = new Set<(value: number) => void>()

  const isReducedMotion = (): boolean =>
    typeof clock?.reducedMotion === "boolean" ? clock.reducedMotion : prefersReducedMotion()

  const notify = (): void => {
    for (const fn of listeners) fn(value)
  }

  const step: TickerListener = (dt) => {
    elapsed += dt * 1000
    if (elapsed >= durationMs) {
      value = 0
      running = false
      ticker.remove(step)
      notify()
      return
    }
    const t = elapsed / durationMs
    value = peak * Math.sin(t * Math.PI)
    notify()
  }

  return {
    get value() {
      return value
    },
    trigger(intensity = 1) {
      if (isReducedMotion() || durationMs <= 0 || !ticker.isAvailable) {
        value = 0
        notify()
        return
      }
      peak = Math.max(0, Math.min(1, intensity))
      elapsed = 0
      value = peak
      notify()
      if (!running) {
        running = true
        ticker.add(step)
      }
    },
    subscribe(fn) {
      listeners.add(fn)
      fn(value)
      return () => listeners.delete(fn)
    },
    dispose() {
      if (running) ticker.remove(step)
      running = false
      listeners.clear()
    },
  }
}

interface LazySpringSlot {
  readonly get: () => AnimatedNumber
  readonly sampleValue: () => number
  setTarget(next: number, opts?: AnimatedTargetOptions): void
  dispose(): void
}

function createLazySpringSlot(
  initial: number,
  responseMs: number,
  dampingRatio: number,
  clock?: ClockAdapter,
): LazySpringSlot {
  const nowMs = clock?.now ?? defaultNow
  const isReduced = (): boolean =>
    typeof clock?.reducedMotion === "boolean" ? clock.reducedMotion : prefersReducedMotion()
  let instance: AnimatedNumber | undefined
  let anchorVal = initial
  let targetVal = initial
  let anchorVel = 0
  let anchorTime = nowMs()
  let settled = true

  const sampleAt = (now: number): { value: number; velocity: number; settled: boolean } => {
    if (settled || isReduced()) return { value: targetVal, velocity: 0, settled: true }
    const dt = Math.max(0, (now - anchorTime) / 1000)
    if (dt === 0) return { value: anchorVal, velocity: anchorVel, settled: false }
    const next = stepDampedSpring(anchorVal, targetVal, anchorVel, dt, responseMs, dampingRatio)
    if (Math.abs(targetVal - next.value) < 0.001 && Math.abs(next.velocity) < 0.004) {
      return { value: targetVal, velocity: 0, settled: true }
    }
    return { value: next.value, velocity: next.velocity, settled: false }
  }

  return {
    sampleValue() {
      return instance ? instance.value : sampleAt(nowMs()).value
    },
    get() {
      if (!instance) {
        const cur = sampleAt(nowMs())
        instance = createAnimatedNumber(cur.value, {
          responseMs,
          dampingRatio,
          ticker: clock?.ticker,
          reducedMotion: clock?.reducedMotion,
        })
        if (!cur.settled) {
          instance.setTarget(targetVal, { immediate: false, velocity: cur.velocity })
        }
      }
      return instance
    },
    setTarget(next, opts = {}) {
      if (instance) {
        instance.setTarget(next, opts)
        return
      }
      const now = nowMs()
      const cur = sampleAt(now)
      targetVal = next
      if (opts.immediate || isReduced()) {
        anchorVal = next
        anchorVel = 0
        anchorTime = now
        settled = true
        return
      }
      const vel = typeof opts.velocity === "number" && Number.isFinite(opts.velocity)
        ? opts.velocity
        : cur.velocity
      if (Math.abs(next - cur.value) < 0.0005 && Math.abs(vel) < 0.001) {
        anchorVal = next
        anchorVel = 0
        anchorTime = now
        settled = true
        return
      }
      anchorVal = cur.value
      anchorVel = vel
      anchorTime = now
      settled = false
    },
    dispose() {
      instance?.dispose()
      instance = undefined
      settled = true
    },
  }
}

interface LazyImpactSlot {
  readonly get: () => ImpactPulse
  trigger(intensity?: number): void
  dispose(): void
}

function createLazyImpactSlot(durationMs: number, clock?: ClockAdapter): LazyImpactSlot {
  const nowMs = clock?.now ?? defaultNow
  const isReduced = (): boolean =>
    typeof clock?.reducedMotion === "boolean" ? clock.reducedMotion : prefersReducedMotion()
  let instance: ImpactPulse | undefined
  let lastTriggerTime = -Infinity
  let lastPeak = 0

  return {
    get() {
      if (!instance) {
        instance = createImpactPulse(durationMs, clock)
        const elapsed = nowMs() - lastTriggerTime
        if (!isReduced() && durationMs > 0 && elapsed >= 0 && elapsed < durationMs) {
          const factor = elapsed === 0 ? 1 : Math.sin((elapsed / durationMs) * Math.PI)
          instance.trigger(Math.max(0.01, lastPeak * factor))
        }
      }
      return instance
    },
    trigger(intensity = 1) {
      if (instance) {
        instance.trigger(intensity)
        return
      }
      lastTriggerTime = nowMs()
      lastPeak = Math.max(0, Math.min(1, intensity))
    },
    dispose() {
      instance?.dispose()
      instance = undefined
    },
  }
}

export type TrackMode = "continuous" | "stops" | "threshold"

export interface DetentSpec {
  readonly points: readonly number[]
  readonly radius?: number
  readonly strength?: number
}

export interface TrackOptions extends ConnectTrackOptions {
  readonly mode?: TrackMode
  readonly min?: number
  readonly max?: number
  readonly step?: number
  readonly stops?: number
  readonly threshold?: number
  readonly value?: number
  readonly responseMs?: number
  readonly dampingRatio?: number
  readonly disabled?: boolean
  readonly readonly?: boolean
  readonly dynamics?: DynamicsConfig
  readonly detent?: DetentSpec | false | null
  readonly impactMs?: number
  readonly clock?: ClockAdapter
  readonly onChange?: (value: number, progress: number) => void
  readonly onCommit?: (valueOrConfirmed: number | boolean, progress?: number) => void
}

export interface TrackProgressOptions extends AnimatedTargetOptions {
  readonly notify?: boolean
  readonly reason?: string
  readonly commit?: boolean
}

export interface TrackStepOptions {
  readonly page?: boolean
  readonly notify?: boolean
  readonly commit?: boolean
}

export interface WheelTrackOptions {
  /** Pixel-to-progress sensitivity for 1D continuous/threshold tracks (default `1 / 240`). */
  readonly sensitivity?: number
  /** Accumulated wheel px before discrete `stops` step advances (default `40`). */
  readonly stopThresholdPx?: number
  /** Axis mapping: `"auto"` picks dominant delta (`deltaX` / `-deltaY`), `"x"` uses `deltaX`, `"y"` uses `-deltaY`. */
  readonly axis?: "auto" | "x" | "y"
  /** Idle settle debounce in ms before emitting `onCommit` (default `140`). */
  readonly settleMs?: number
  /** Invert wheel direction (default `false`). */
  readonly invert?: boolean
  /** Return `false` at `0`/`1` bounds so outer containers can continue scrolling (default `false`). */
  readonly chainAtBoundary?: boolean
}

export interface TrackValueEvent {
  readonly value: number
  readonly progress: number
  readonly activeStop: number
  readonly dragging: boolean
  readonly immediate: boolean
  readonly velocity: number
  readonly reason: string
}

export interface TrackTopicMap extends PressableTopicMap {
  readonly value: TrackValueEvent
  readonly scrub: number
  readonly dragging: boolean
  readonly commit: number | boolean
  readonly impact: number
}

export interface TrackState extends InteractController {
  readonly fsm: PressableState
  readonly animatedProgress: AnimatedNumber
  readonly pressProgress: AnimatedNumber
  readonly impactProgress: ImpactPulse
  readonly triggerImpact: (intensity?: number) => void
  readonly mode: TrackMode
  readonly min: number
  readonly max: number
  readonly stops: number
  readonly threshold: number
  readonly activeStop: number
  readonly progress: number
  readonly value: number
  readonly step: number
  readonly dragging: boolean
  readonly committed: boolean
  on<K extends keyof TrackTopicMap>(
    topic: K,
    listener: (payload: TrackTopicMap[K]) => void,
  ): () => void
  connect(target: InteractionTarget, opts?: ConnectTrackOptions): () => void
  scrub(rawProgress: number, pressure?: number): void
  wheel(deltaX: number, deltaY: number, opts?: WheelTrackOptions): boolean
  release(): void
  setStop(index: number, opts?: TrackProgressOptions): void
  setValue(nextVal: number, opts?: TrackProgressOptions): void
  stepBy(deltaSteps: number, opts?: TrackStepOptions): void
  stepToMin(opts?: { readonly commit?: boolean }): void
  stepToMax(opts?: { readonly commit?: boolean }): void
  confirm(): void
  setStep(nextStep: number): void
  setDisabled(next: boolean): void
  setReadonly(next: boolean): void
  toggle(): void
  reset(): void
  setProgress(nextP: number, opts?: TrackProgressOptions): void
  dispose(): void
}

const pressableTopicsSet = new Set<string>([
  "phase",
  "pressed",
  "hovered",
  "focus",
  "disabled",
  "readonly",
  "invalid",
  "longPress",
  "deepPress",
  "dynamics",
  "activate",
  "secondaryActivate",
])

/**
 * Unified Track Primitive (Pointer/Keyboard/Wheel Input + Lazy Topic Subscription + Closed-Form Springs):
 * Consolidates Switch (2 stops), Tabs (N stops), Slider (continuous/stepped), and SlideConfirm (threshold latch).
 */
export function createTrackState(rawOptions: TrackOptions = {}): TrackState {
  const {
    mode = "continuous",
    min = 0,
    max = 1,
    step = 0,
    stops = 2,
    threshold = 0.85,
    value = min,
    responseMs = 200,
    dampingRatio = 0.84,
    disabled = false,
    readonly = false,
    dynamics = {},
    detent,
    impactMs = 55,
    clock,
    onChange,
    onCommit,
  } = rawOptions

  const clamp01 = (v: number): number => Math.max(0, Math.min(1, v))
  const span = max - min
  const toProgress = (v: number): number => (span > 0 ? clamp01((v - min) / span) : 0)
  const toValue = (p: number): number => min + clamp01(p) * span
  const stopCount = Math.max(2, stops)
  const flickThreshold = dynamics.flickVelocityThreshold ?? 0.9
  const nowMs = clock?.now ?? defaultNow
  const schedSetTimeout = clock?.setTimeout ?? ((fn: () => void, ms: number) => hostTimers.setTimeout(fn, ms))
  const schedClearTimeout = clock?.clearTimeout ?? ((id: unknown) => hostTimers.clearTimeout(id))
  const detentSpec =
    detent === false
      ? null
      : detent ?? (mode === "threshold" ? { points: [threshold], radius: 0.03, strength: 0.45 } : null)

  let currentProgress = toProgress(value)
  let stepSize = step
  let dragging = false
  let lastEmittedDragging = false
  let committed = mode === "threshold" ? currentProgress >= threshold : false
  let lastScrubTime = 0
  let lastScrubProgress = currentProgress
  let lastRawProgress = currentProgress
  let wheelActive = false
  let wheelUnboundedProgress = currentProgress
  let wheelAccum = 0
  let wheelSettleTimer: unknown = undefined

  const trackTopics = createTopicBus<Pick<TrackTopicMap, "value" | "scrub" | "dragging" | "commit" | "impact">>()

  const clearWheelTimer = (): void => {
    if (wheelSettleTimer !== undefined) {
      schedClearTimeout(wheelSettleTimer)
      wheelSettleTimer = undefined
    }
  }

  const fsm = createPressableState({
    disabled,
    readonly,
    dynamics,
    clock,
    extra: { dragging: false, committed, value: toValue(currentProgress), progress: currentProgress },
  })
  const animatedProgressSlot = createLazySpringSlot(currentProgress, responseMs, dampingRatio, clock)
  const pressProgressSlot = createLazySpringSlot(0, 110, 0.92, clock)
  const impactProgressSlot = createLazyImpactSlot(impactMs, clock)

  const triggerImpact = (intensity = 1): void => {
    impactProgressSlot.trigger(intensity)
    trackTopics.emit("impact", intensity)
  }

  const emitCommit = (valOrConfirmed: number | boolean, prog?: number): void => {
    onCommit?.(valOrConfirmed, prog)
    trackTopics.emit("commit", valOrConfirmed)
  }

  const setDraggingState = (next: boolean): void => {
    dragging = next
    if (lastEmittedDragging !== next) {
      lastEmittedDragging = next
      trackTopics.emit("dragging", next)
    }
  }

  const applyDetent = (rawP: number): number => {
    if (!detentSpec?.points?.length) return rawP
    const radius = detentSpec.radius ?? 0.03
    const strength = detentSpec.strength ?? 0.45
    for (const pt of detentSpec.points) {
      const dist = rawP - pt
      if (Math.abs(dist) < radius) {
        return clamp01(pt + dist * (1 - strength))
      }
    }
    return rawP
  }

  fsm.on("phase", (phase) => {
    pressProgressSlot.setTarget(phase === "pressed" ? 1 : 0)
  })

  const isLocked = (): boolean => {
    const s = fsm.snapshot()
    return s.disabled || s.readonly
  }

  const snapProgress = (rawP: number): number => {
    const p = clamp01(rawP)
    if (mode === "stops") {
      return Math.round(p * (stopCount - 1)) / (stopCount - 1)
    }
    if (stepSize > 0 && span > 0) {
      const rawV = min + p * span
      const snappedV = Math.max(min, Math.min(max, Math.round((rawV - min) / stepSize) * stepSize + min))
      return toProgress(snappedV)
    }
    return p
  }

  const syncExtra = (reason: string): void => {
    fsm.updateExtra(
      { dragging, committed, value: toValue(currentProgress), progress: currentProgress },
      reason,
    )
  }

  const emitTrackValue = (immediate: boolean, nextVelocity: number, reason: string): void => {
    if (trackTopics.count("value") === 0) return
    trackTopics.emit("value", {
      value: toValue(currentProgress),
      progress: currentProgress,
      activeStop: Math.round(currentProgress * (stopCount - 1)),
      dragging,
      immediate,
      velocity: nextVelocity,
      reason,
    })
  }

  const setProgress = (
    nextP: number,
    { immediate = false, notify = true, reason = "track", velocity: nextVelocity }: TrackProgressOptions = {},
  ): void => {
    const resolved = immediate && mode === "threshold" ? clamp01(nextP) : snapProgress(nextP)
    const changed = Math.abs(resolved - currentProgress) > 1e-6
    currentProgress = resolved
    animatedProgressSlot.setTarget(resolved, { immediate, velocity: nextVelocity })
    if (changed && notify) onChange?.(toValue(resolved), resolved)
    syncExtra(reason)
    emitTrackValue(immediate, nextVelocity ?? 0, reason)
  }

  const api: TrackState = {
    fsm,
    get animatedProgress() {
      return animatedProgressSlot.get()
    },
    get pressProgress() {
      return pressProgressSlot.get()
    },
    get impactProgress() {
      return impactProgressSlot.get()
    },
    triggerImpact,
    get mode() {
      return mode
    },
    get min() {
      return min
    },
    get max() {
      return max
    },
    get stops() {
      return stopCount
    },
    get threshold() {
      return threshold
    },
    get activeStop() {
      return Math.round(currentProgress * (stopCount - 1))
    },
    get progress() {
      return currentProgress
    },
    get value() {
      return toValue(currentProgress)
    },
    get step() {
      return stepSize
    },
    get dragging() {
      return dragging
    },
    get committed() {
      return committed
    },
    on(topic, listener) {
      if (pressableTopicsSet.has(topic)) {
        return fsm.on(topic as keyof PressableTopicMap, listener as any)
      }
      return trackTopics.on(topic as Exclude<keyof TrackTopicMap, keyof PressableTopicMap>, listener as any)
    },
    connect(target, connectOpts) {
      return connectTrackTarget(target, api, connectOpts ?? rawOptions)
    },
    scrub(rawProgress, pressure) {
      if (isLocked() || (mode === "threshold" && committed)) return
      const now = nowMs()
      const rawClamped = clamp01(rawProgress)
      const next = applyDetent(rawClamped)
      if (!dragging) {
        setDraggingState(true)
        lastScrubTime = now
        lastScrubProgress = next
        lastRawProgress = rawClamped
      } else {
        const dtSec = Math.max(0.004, (now - lastScrubTime) / 1000)
        const instVel = (next - lastScrubProgress) / dtSec
        const prevVel = fsm.dynamics().velocity
        const emaVel = prevVel * 0.55 + Math.max(-8, Math.min(8, instVel)) * 0.45
        fsm.setVelocity(emaVel)
        if (detentSpec?.points?.length) {
          for (const pt of detentSpec.points) {
            if ((lastRawProgress < pt && rawClamped >= pt) || (lastRawProgress > pt && rawClamped <= pt)) {
              triggerImpact(0.75)
              break
            }
          }
        }
        lastScrubTime = now
        lastScrubProgress = next
        lastRawProgress = rawClamped
      }
      if (typeof pressure === "number") fsm.setPressure(pressure)
      const changed = Math.abs(next - currentProgress) > 1e-6
      currentProgress = next
      animatedProgressSlot.setTarget(currentProgress, { immediate: true })
      if (changed) onChange?.(toValue(currentProgress), currentProgress)
      syncExtra("scrub")
      trackTopics.emit("scrub", currentProgress)
      emitTrackValue(true, fsm.dynamics().velocity, "scrub")
    },
    wheel(deltaX, deltaY, opts = {}) {
      if (isLocked() || (mode === "threshold" && committed)) return false
      const axis = opts.axis ?? "auto"
      let rawDelta = axis === "x"
        ? deltaX
        : axis === "y"
          ? -deltaY
          : Math.abs(deltaX) > Math.abs(deltaY) ? deltaX : -deltaY
      if (opts.invert) rawDelta = -rawDelta
      if (!Number.isFinite(rawDelta) || rawDelta === 0) return false

      const chainAtBoundary = Boolean(opts.chainAtBoundary)
      const settleMs = Math.max(20, opts.settleMs ?? 140)

      if (mode === "stops") {
        const stopThresholdPx = Math.max(8, opts.stopThresholdPx ?? 40)
        const curStop = Math.round(currentProgress * (stopCount - 1))
        if (chainAtBoundary && ((curStop <= 0 && rawDelta < 0) || (curStop >= stopCount - 1 && rawDelta > 0))) {
          wheelAccum = 0
          return false
        }
        wheelAccum += rawDelta
        if (Math.abs(wheelAccum) >= stopThresholdPx) {
          const steps = Math.trunc(wheelAccum / stopThresholdPx)
          wheelAccum -= steps * stopThresholdPx
          const nextStop = Math.max(0, Math.min(stopCount - 1, curStop + steps))
          setProgress(nextStop / (stopCount - 1), { immediate: false, reason: "wheel" })
          emitCommit(toValue(currentProgress), currentProgress)
        }
        return true
      }

      const sensitivity = opts.sensitivity ?? 1 / 240
      const baseP = wheelActive ? wheelUnboundedProgress : currentProgress
      if (chainAtBoundary && ((baseP <= 0 && rawDelta < 0) || (baseP >= 1 && rawDelta > 0))) {
        return false
      }

      wheelActive = true
      wheelUnboundedProgress = clamp01(baseP + rawDelta * sensitivity)
      const targetP = applyDetent(wheelUnboundedProgress)
      setProgress(targetP, { immediate: false, reason: "wheel", notify: true })

      clearWheelTimer()
      wheelSettleTimer = schedSetTimeout(() => {
        wheelSettleTimer = undefined
        wheelActive = false
        wheelUnboundedProgress = currentProgress
        if (mode === "threshold" && currentProgress >= threshold) {
          committed = true
          triggerImpact(1)
          setProgress(1, { immediate: false, reason: "confirm" })
          emitCommit(true)
          return
        }
        if (mode === "threshold") {
          setProgress(0, { immediate: false, reason: "spring-back" })
          return
        }
        emitCommit(toValue(currentProgress), currentProgress)
      }, settleMs)

      return true
    },
    release() {
      if (!dragging) return
      setDraggingState(false)
      const releaseVelocity = fsm.dynamics().velocity
      if (mode === "threshold") {
        if (currentProgress >= threshold) {
          committed = true
          triggerImpact(1)
          setProgress(1, { immediate: false, reason: "confirm", velocity: Math.max(0, releaseVelocity * 0.35) })
          emitCommit(true)
        } else {
          committed = false
          setProgress(0, { immediate: false, reason: "spring-back", velocity: releaseVelocity * 0.2 })
        }
        return
      }
      if (mode === "stops" && Math.abs(releaseVelocity) >= flickThreshold) {
        const dir = releaseVelocity > 0 ? 1 : -1
        const targetStop =
          dir > 0 && currentProgress < 1
            ? Math.min(stopCount - 1, Math.floor(currentProgress * (stopCount - 1)) + 1)
            : dir < 0 && currentProgress > 0
              ? Math.max(0, Math.ceil(currentProgress * (stopCount - 1)) - 1)
              : Math.round(currentProgress * (stopCount - 1))
        setProgress(targetStop / (stopCount - 1), { immediate: false, reason: "flick", velocity: releaseVelocity * 0.35 })
        emitCommit(toValue(currentProgress), currentProgress)
        return
      }
      setProgress(currentProgress, { immediate: false, reason: "release", velocity: releaseVelocity * 0.25 })
      emitCommit(toValue(currentProgress), currentProgress)
    },
    setStop(index, opts = {}) {
      if (isLocked()) return
      const clamped = Math.max(0, Math.min(stopCount - 1, Math.round(index)))
      setProgress(clamped / (stopCount - 1), { reason: "stop", ...opts })
      if (opts.commit !== false) emitCommit(toValue(currentProgress), currentProgress)
    },
    setValue(nextVal, opts = {}) {
      if (isLocked() || (mode === "threshold" && committed)) return
      setProgress(toProgress(nextVal), { reason: "value", ...opts })
      if (opts.commit) emitCommit(toValue(currentProgress), currentProgress)
    },
    stepBy(deltaSteps, { page = false, notify = true, commit = true } = {}) {
      if (isLocked() || (mode === "threshold" && committed)) return
      if (mode === "stops") {
        const nextStop = Math.max(0, Math.min(stopCount - 1, Math.round(currentProgress * (stopCount - 1)) + deltaSteps))
        setProgress(nextStop / (stopCount - 1), { immediate: false, notify, reason: "step" })
        if (commit) emitCommit(toValue(currentProgress), currentProgress)
        return
      }
      const unit = stepSize > 0 ? stepSize : Math.max(1e-4, span * 0.05)
      const mult = page ? 10 : 1
      const nextV = Math.max(min, Math.min(max, toValue(currentProgress) + deltaSteps * unit * mult))
      setProgress(toProgress(nextV), { immediate: false, notify, reason: "step" })
      if (commit) emitCommit(toValue(currentProgress), currentProgress)
    },
    stepToMin({ commit = true } = {}) {
      if (isLocked() || (mode === "threshold" && committed)) return
      setProgress(0, { immediate: false, reason: "min" })
      if (commit) emitCommit(toValue(currentProgress), currentProgress)
    },
    stepToMax({ commit = true } = {}) {
      if (isLocked()) return
      if (mode === "threshold") {
        if (committed) return
        committed = true
        setProgress(1, { immediate: false, reason: "confirm" })
        emitCommit(true)
        return
      }
      setProgress(1, { immediate: false, reason: "max" })
      if (commit) emitCommit(toValue(currentProgress), currentProgress)
    },
    confirm() {
      if (isLocked() || mode !== "threshold" || committed) return
      setDraggingState(false)
      committed = true
      triggerImpact(1)
      setProgress(1, { immediate: false, reason: "confirm" })
      emitCommit(true)
    },
    setStep(nextStep) {
      stepSize = Math.max(0, nextStep)
      setProgress(currentProgress, { immediate: false, reason: "step" })
    },
    setDisabled(next) {
      if (next) {
        setDraggingState(false)
        wheelActive = false
        wheelAccum = 0
        clearWheelTimer()
      }
      fsm.setDisabled(next)
      syncExtra("disabled")
    },
    setReadonly(next) {
      if (next) {
        setDraggingState(false)
        wheelActive = false
        wheelAccum = 0
        clearWheelTimer()
      }
      fsm.setReadonly(next)
      syncExtra("readonly")
    },
    toggle() {
      if (isLocked()) return
      setProgress(currentProgress >= 0.5 ? 0 : 1, { reason: "toggle" })
      emitCommit(toValue(currentProgress), currentProgress)
    },
    reset() {
      setDraggingState(false)
      committed = false
      wheelActive = false
      wheelAccum = 0
      wheelUnboundedProgress = 0
      clearWheelTimer()
      setProgress(0, { immediate: false, reason: "reset" })
    },
    setProgress,
    dispose() {
      clearWheelTimer()
      trackTopics.clear()
      animatedProgressSlot.dispose()
      pressProgressSlot.dispose()
      impactProgressSlot.dispose()
      fsm.dispose()
    },
  }

  return api
}

export const createTrack = createTrackState
