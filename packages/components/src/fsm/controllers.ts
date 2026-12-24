import type {
  InteractAriaSpec,
  InteractionTarget,
  KeyInputEvent,
  PointerCursor,
  PointerInputEvent,
} from "@sunglint/ui"
import type {
  PressableSnapshot,
  PressableState,
  TrackState,
  WheelTrackOptions,
} from "./fsm"
import { normalizePointerPressure } from "./fsm"

export interface ConnectPressableOptions {
  readonly role?: string
  readonly label?: string | (() => string)
  readonly preserveFocus?: boolean
  readonly focusOnPress?: boolean
  readonly stopPropagation?: boolean
  readonly preventContextMenu?: boolean
  /**
   * When `"keyup"`, `Space` activates on `keyup` (matching native HTML `<button>`);
   * when `"keydown"` (default for headless/GPU controls), both `Enter` and `Space` activate on `keydown`.
   */
  readonly spaceActivation?: "keydown" | "keyup"
  readonly cursor?: PointerCursor | false | ((snap: PressableSnapshot) => PointerCursor | undefined)
  readonly accessibility?: false | ((snap: PressableSnapshot) => InteractAriaSpec | undefined)
  readonly onKeyDown?: (event: KeyInputEvent, snap: PressableSnapshot) => boolean | void
}

export type TrackKind = "switch" | "tabs" | "slider" | "threshold"

export interface ConnectTrackWheelOptions extends WheelTrackOptions {
  readonly enabled?: boolean
  readonly allowCtrlWheel?: boolean
}

export interface ConnectTrackOptions {
  readonly kind?: TrackKind
  readonly orientation?: "horizontal" | "vertical"
  readonly scrubbable?: boolean
  readonly slopPx?: number
  readonly role?: string
  readonly label?: string | (() => string)
  readonly preserveFocus?: boolean
  readonly focusOnPointerDown?: boolean
  readonly stopPropagation?: boolean
  readonly loop?: boolean
  readonly resetOnEscape?: boolean
  readonly wheel?: boolean | ConnectTrackWheelOptions
  readonly insetPx?: number
  readonly getFraction?: (event: PointerInputEvent) => number
  readonly valueText?: (value: number, track: TrackState) => string | undefined
  readonly cursor?: PointerCursor | false | ((snap: PressableSnapshot, track: TrackState) => PointerCursor | undefined)
  readonly accessibility?: false | ((snap: PressableSnapshot, track: TrackState) => InteractAriaSpec | undefined)
  readonly onKeyDown?: (event: KeyInputEvent, snap: PressableSnapshot, track: TrackState) => boolean | void
}

function readLabel(label: string | (() => string) | undefined): string {
  if (typeof label === "function") return label()
  return label ?? ""
}

function resolveWheel<T extends { enabled?: boolean; allowCtrlWheel?: boolean }>(
  wheel: boolean | T | undefined,
): T | null {
  if (!wheel) return null
  if (wheel === true) return {} as T
  if (wheel.enabled === false) return null
  return wheel
}

/**
 * Connects a renderer-agnostic `PressableState` to any `InteractionTarget` (Sunglint HostNode or DOM Element).
 * Enforces Invariant I1: `pointermove`, `pointerup`, and `pointercancel` are subscribed ONLY during an active press,
 * and `contextmenu` is subscribed ONLY when secondary press handling is requested.
 */
export function connectPressableTarget(
  target: InteractionTarget,
  pressable: PressableState,
  opts: ConnectPressableOptions = {},
): () => void {
  const isNative = Boolean(target.isNativeInteractive)
  const spaceMode = opts.spaceActivation ?? (isNative ? "keyup" : "keydown")
  let activePointerId: number | null = null
  let activeKey: string | null = null
  let downX = 0
  let downY = 0
  let handledPointerUp = false
  let pointerSessionCleanup: (() => void) | null = null

  const clearPointerSession = (): void => {
    if (pointerSessionCleanup) {
      const fn = pointerSessionCleanup
      pointerSessionCleanup = null
      fn()
    }
    activePointerId = null
  }

  const syncHostMeta = (snap: PressableSnapshot): void => {
    if (target.setAria && opts.accessibility !== false) {
      const spec = opts.accessibility
        ? opts.accessibility(snap)
        : {
            role: opts.role ?? (isNative ? undefined : "button"),
            label: readLabel(opts.label),
            disabled: snap.disabled,
          }
      target.setAria(spec)
    }
    if (target.setCursor && opts.cursor !== false) {
      const cur = typeof opts.cursor === "function"
        ? opts.cursor(snap)
        : (opts.cursor ?? (snap.disabled ? "default" : "pointer"))
      target.setCursor(cur)
    }
  }

  const needsHostMeta = Boolean(
    (target.setAria && opts.accessibility !== false) ||
    (target.setCursor && opts.cursor !== false),
  )

  if (needsHostMeta) syncHostMeta(pressable.snapshot())

  const disposers: Array<() => void> = [
    ...(needsHostMeta
      ? [
          pressable.on("phase", () => syncHostMeta(pressable.snapshot())),
          pressable.on("focus", () => syncHostMeta(pressable.snapshot())),
        ]
      : []),
    target.on("pointerenter", () => {
      pressable.setHovered(true)
    }),
    target.on("pointerleave", () => {
      pressable.setHovered(false)
    }),
    target.on("focus", (e) => {
      pressable.setFocused(true, e.focusVisible)
    }),
    target.on("blur", () => {
      clearPointerSession()
      activeKey = null
      pressable.setPressed(false)
      pressable.setFocused(false)
    }),
    target.on("pointerdown", (e) => {
      if (e.button !== 0) return
      const snap = pressable.snapshot()
      if (snap.disabled || snap.readonly) {
        pressable.setPressed(false)
        return
      }
      if (opts.preserveFocus) e.preventDefault()
      else if (opts.focusOnPress) target.focus("pointer")
      clearPointerSession()
      handledPointerUp = false
      activePointerId = e.pointerId
      downX = e.canvasPosition.x
      downY = e.canvasPosition.y
      pressable.syncModality(false)
      pressable.setPressed(true, normalizePointerPressure(e.pressure, e.pointerType, true))

      const offMove = target.on("pointermove", (mv) => {
        if (activePointerId === null || mv.pointerId !== activePointerId) return
        const dist = Math.hypot(mv.canvasPosition.x - downX, mv.canvasPosition.y - downY)
        pressable.setPointerDistance(dist)
        pressable.setPressure(normalizePointerPressure(mv.pressure, mv.pointerType, true))
      })
      const offUp = target.on("pointerup", (up) => {
        if (activePointerId === null || up.pointerId !== activePointerId) return
        clearPointerSession()
        if (activeKey) return
        handledPointerUp = true
        const dist = Math.hypot(up.canvasPosition.x - downX, up.canvasPosition.y - downY)
        if (pressable.releasePress({ inside: up.inside, distancePx: dist, source: "pointer" })) {
          if (opts.stopPropagation) up.stopPropagation?.()
        }
      })
      const offCancel = target.on("pointercancel", (cn) => {
        if (activePointerId !== null && cn.pointerId !== activePointerId) return
        clearPointerSession()
        handledPointerUp = true
        pressable.setPressed(false)
      })
      pointerSessionCleanup = () => {
        offMove()
        offUp()
        offCancel()
      }
    }),
    target.on("click", (e) => {
      if (handledPointerUp) {
        handledPointerUp = false
        if (opts.stopPropagation) e.stopPropagation()
        return
      }
      const snap = pressable.snapshot()
      if (snap.disabled || snap.readonly) return
      if (opts.stopPropagation) e.stopPropagation()
      pressable.activate("pointer")
    }),
    target.on("keydown", (e) => {
      const snap = pressable.snapshot()
      if (snap.disabled) return
      pressable.syncModality(true)
      if (opts.onKeyDown?.(e, snap) === true) return
      if ((e.key === "Enter" || e.key === " ") && !snap.readonly) {
        if (isNative && !pressable.hasActivationHandler) {
          if (!e.repeat) {
            activeKey = e.key
            pressable.setPressed(true)
          }
          return
        }
        e.preventDefault()
        if (e.repeat) return
        if (e.key === " " && spaceMode === "keyup") {
          activeKey = e.key
          pressable.setPressed(true)
          return
        }
        pressable.activate("keyboard")
      }
    }),
    target.on("keyup", (e) => {
      if (!activeKey || e.key !== activeKey) return
      const key = activeKey
      activeKey = null
      if (isNative && !pressable.hasActivationHandler) {
        pressable.setPressed(false)
        return
      }
      if (key === " " && spaceMode === "keyup") {
        pressable.releasePress({ inside: true, source: "keyboard" })
      } else {
        pressable.setPressed(false)
      }
    }),
  ]

  if (pressable.hasSecondaryHandler || opts.preventContextMenu) {
    disposers.push(
      target.on("contextmenu", (e) => {
        const snap = pressable.snapshot()
        if (snap.disabled || snap.readonly || snap.slopExceeded) return
        e.preventDefault?.()
        if (opts.stopPropagation) e.stopPropagation?.()
        pressable.triggerSecondary("pointer")
      }),
    )
  }

  return () => {
    clearPointerSession()
    for (let i = disposers.length - 1; i >= 0; i--) disposers[i]()
  }
}

/**
 * Connects a unified 1D `TrackState` (`Switch`, `Slider`, `Tabs`, `SlideConfirm`) to any `InteractionTarget`.
 */
export function connectTrackTarget(
  target: InteractionTarget,
  track: TrackState,
  opts: ConnectTrackOptions = {},
): () => void {
  const mode = track.mode
  const stopsCount = track.stops
  const kind: TrackKind =
    opts.kind ??
    (mode === "stops" ? (stopsCount === 2 ? "switch" : "tabs") : mode === "threshold" ? "threshold" : "slider")
  const orientation = opts.orientation ?? "horizontal"
  const immediateScrub = opts.scrubbable ?? (kind === "slider" || kind === "threshold")
  const switchDragSlop = opts.slopPx ?? 5
  const inset = opts.insetPx ?? 0

  let activePointerId: number | null = null
  let activeKey: string | null = null
  let downX = 0
  let downY = 0
  let dragScrubbing = false
  let handledPointerUp = false
  let pointerSessionCleanup: (() => void) | null = null

  const clearPointerSession = (): void => {
    if (pointerSessionCleanup) {
      const fn = pointerSessionCleanup
      pointerSessionCleanup = null
      fn()
    }
    activePointerId = null
  }

  const defaultFraction = (e: PointerInputEvent): number => {
    if (typeof opts.getFraction === "function") return opts.getFraction(e)
    const w = e.size.width
    const h = e.size.height
    if (orientation === "vertical") {
      const usable = Math.max(1, h - inset * 2)
      return Math.max(0, Math.min(1, 1 - (e.position.y - inset) / usable))
    }
    const usable = Math.max(1, w - inset * 2)
    return Math.max(0, Math.min(1, (e.position.x - inset) / usable))
  }

  const defaultA11y = (snap: PressableSnapshot): InteractAriaSpec => {
    const label = readLabel(opts.label)
    if (kind === "switch") {
      return {
        role: opts.role ?? "switch",
        label,
        checked: track.progress >= 0.5,
        disabled: snap.disabled,
      }
    }
    if (kind === "tabs") {
      return {
        role: opts.role ?? "tablist",
        label,
        orientation,
        disabled: snap.disabled,
      }
    }
    const val = Math.round(track.value * 100) / 100
    return {
      role: opts.role ?? "slider",
      label,
      orientation,
      valuemin: track.min,
      valuemax: track.max,
      valuenow: val,
      valuetext: opts.valueText ? opts.valueText(val, track) : undefined,
      disabled: snap.disabled,
    }
  }

  const syncHostMeta = (): void => {
    const snap = track.fsm.snapshot()
    if (target.setAria && opts.accessibility !== false) {
      const spec = opts.accessibility ? opts.accessibility(snap, track) : defaultA11y(snap)
      target.setAria(spec)
    }
    if (target.setCursor && opts.cursor !== false) {
      const cur = typeof opts.cursor === "function"
        ? opts.cursor(snap, track)
        : (opts.cursor ?? (snap.disabled ? "default" : track.dragging ? "grabbing" : "pointer"))
      target.setCursor(cur)
    }
  }

  const needsHostMeta = Boolean(
    (target.setAria && opts.accessibility !== false) ||
    (target.setCursor && opts.cursor !== false),
  )

  if (needsHostMeta) syncHostMeta()

  const disposers: Array<() => void> = [
    ...(needsHostMeta
      ? [
          track.on("phase", syncHostMeta),
          track.on("focus", syncHostMeta),
          track.on("value", syncHostMeta),
        ]
      : []),
    target.on("pointerenter", () => track.fsm.setHovered(true)),
    target.on("pointerleave", () => track.fsm.setHovered(false)),
    target.on("focus", (e) => track.fsm.setFocused(true, e.focusVisible)),
    target.on("blur", () => {
      clearPointerSession()
      activeKey = null
      dragScrubbing = false
      track.fsm.setPressed(false)
      if (track.dragging) track.release()
      track.fsm.setFocused(false)
    }),
    target.on("pointerdown", (e) => {
      if (e.button !== 0) return
      const snap = track.fsm.snapshot()
      if (snap.disabled || snap.readonly) return
      if (kind === "threshold" && track.committed) return
      if (opts.preserveFocus) e.preventDefault()
      else if (opts.focusOnPointerDown !== false && immediateScrub) {
        e.preventDefault()
        target.focus("pointer")
      }

      clearPointerSession()
      handledPointerUp = false
      activePointerId = e.pointerId
      downX = e.canvasPosition.x
      downY = e.canvasPosition.y
      dragScrubbing = immediateScrub
      const pressure = normalizePointerPressure(e.pressure, e.pointerType, true)
      track.fsm.syncModality(false)
      track.fsm.setPressed(true, pressure)
      if (immediateScrub) {
        track.scrub(defaultFraction(e), pressure)
      }

      const offMove = target.on("pointermove", (mv) => {
        if (activePointerId === null || mv.pointerId !== activePointerId) return
        const p = normalizePointerPressure(mv.pressure, mv.pointerType, true)
        if (!dragScrubbing && kind === "switch") {
          const dist = Math.hypot(mv.canvasPosition.x - downX, mv.canvasPosition.y - downY)
          if (dist > switchDragSlop) dragScrubbing = true
        }
        if (dragScrubbing) {
          track.scrub(defaultFraction(mv), p)
        }
      })

      const finishPointer = (up: PointerInputEvent, cancelled: boolean): void => {
        if (activePointerId !== null && up.pointerId !== activePointerId) return
        const wasScrubbing = dragScrubbing
        dragScrubbing = false
        clearPointerSession()
        handledPointerUp = true
        track.fsm.setPressed(false)
        if (wasScrubbing || track.dragging) {
          track.release()
          return
        }
        if (!cancelled && kind === "switch" && up.inside) {
          track.toggle()
        }
      }

      const offUp = target.on("pointerup", (up) => finishPointer(up, false))
      const offCancel = target.on("pointercancel", (cn) => finishPointer(cn, true))
      pointerSessionCleanup = () => {
        offMove()
        offUp()
        offCancel()
      }
    }),
    target.on("click", (e) => {
      if (handledPointerUp) {
        handledPointerUp = false
        if (opts.stopPropagation) e.stopPropagation()
        return
      }
      if (immediateScrub) return
      if (opts.stopPropagation) e.stopPropagation()
      const snap = track.fsm.snapshot()
      if (snap.disabled || snap.readonly) return
      if (kind === "switch") track.toggle()
    }),
    target.on("keydown", (e) => {
      const snap = track.fsm.snapshot()
      if (snap.disabled) return
      track.fsm.syncModality(true)
      if (opts.onKeyDown?.(e, snap, track) === true) return
      if (snap.readonly) return

      if (kind === "switch" && (e.key === "Enter" || e.key === " ")) {
        e.preventDefault()
        if (e.repeat) return
        track.toggle()
        return
      }
      if (kind === "threshold") {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault()
          if (!e.repeat && !track.committed) track.confirm()
        } else if (e.key === "Escape" && opts.resetOnEscape) {
          e.preventDefault()
          track.reset()
        }
        return
      }
      if (kind === "tabs") {
        const loop = opts.loop !== false
        const cur = track.activeStop
        if (e.key === "ArrowRight" || e.key === "ArrowDown") {
          e.preventDefault()
          track.setStop(cur + 1 >= stopsCount ? (loop ? 0 : stopsCount - 1) : cur + 1)
        } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
          e.preventDefault()
          track.setStop(cur - 1 < 0 ? (loop ? stopsCount - 1 : 0) : cur - 1)
        } else if (e.key === "Home") {
          e.preventDefault()
          track.setStop(0)
        } else if (e.key === "End") {
          e.preventDefault()
          track.setStop(stopsCount - 1)
        }
        return
      }
      if (e.key === "ArrowRight" || e.key === "ArrowUp") {
        e.preventDefault()
        track.stepBy(1, { page: e.shiftKey })
      } else if (e.key === "ArrowLeft" || e.key === "ArrowDown") {
        e.preventDefault()
        track.stepBy(-1, { page: e.shiftKey })
      } else if (e.key === "PageUp") {
        e.preventDefault()
        track.stepBy(1, { page: true })
      } else if (e.key === "PageDown") {
        e.preventDefault()
        track.stepBy(-1, { page: true })
      } else if (e.key === "Home") {
        e.preventDefault()
        track.stepToMin()
      } else if (e.key === "End") {
        e.preventDefault()
        track.stepToMax()
      }
    }),
    target.on("keyup", (e) => {
      if (!activeKey || e.key !== activeKey) return
      activeKey = null
      track.fsm.setPressed(false)
    }),
  ]

  const wheelOpt = resolveWheel(opts.wheel)
  if (wheelOpt) {
    disposers.push(
      target.on("wheel", (e) => {
        if (e.ctrlKey && !wheelOpt.allowCtrlWheel) return
        const snap = track.fsm.snapshot()
        if (snap.disabled || snap.readonly) return
        if (track.wheel(e.deltaX, e.deltaY, wheelOpt)) {
          e.consume?.({ x: e.deltaX, y: e.deltaY })
          e.preventDefault?.()
          if (opts.stopPropagation) e.stopPropagation?.()
        }
      }),
    )
  }

  return () => {
    clearPointerSession()
    for (let i = disposers.length - 1; i >= 0; i--) disposers[i]()
  }
}
