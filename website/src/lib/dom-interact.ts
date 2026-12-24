import type {
  Bounds,
  ClickInputEvent,
  ContextMenuEvent,
  HoverInputEvent,
  InteractAriaSpec,
  InteractionEventMap,
  InteractionEventType,
  InteractionTarget,
  KeyInputEvent,
  PointerButton,
  PointerInputEvent,
  PointerType,
  WheelInputEvent,
} from "@sunglint/ui"
import {
  connectPressableTarget,
  connectTrackTarget,
  globalModality,
  normalizePointerPressure,
  type PressableDynamics,
  type PressableSnapshot,
  type PressableState,
  type TrackKind,
  type TrackState,
  type WheelTrackOptions,
} from "@sunglint/components/fsm"

export type { InteractAriaSpec as AriaStateSpec, TrackKind }

export interface WheelDomOptions extends WheelTrackOptions {
  readonly enabled?: boolean
  readonly allowCtrlWheel?: boolean
}

export interface BindPressableOptions {
  readonly role?: string
  readonly label?: string
  readonly tabIndex?: number
  readonly preserveFocus?: boolean
  readonly stopPropagation?: boolean
  readonly preventContextMenu?: boolean
  readonly class?: string | ((snap: PressableSnapshot) => string)
  readonly accessibility?: (snap: PressableSnapshot) => InteractAriaSpec
  readonly onPress?: (event: Event, snap: PressableSnapshot) => void
  readonly onSecondaryPress?: (event: MouseEvent, snap: PressableSnapshot) => void
  readonly onKeyDown?: (event: KeyboardEvent, snap: PressableSnapshot) => boolean | void
  readonly onRender?: (el: HTMLElement, snap: PressableSnapshot) => void
  readonly onDynamics?: (el: HTMLElement, dynamics: PressableDynamics, snap: PressableSnapshot) => void
  readonly onInspect?: (el: HTMLElement, snap: PressableSnapshot, a11y: InteractAriaSpec, reason: string) => void
}

export interface BindTrackOptions {
  readonly kind?: TrackKind
  readonly orientation?: "horizontal" | "vertical"
  readonly railEl?: HTMLElement
  readonly scrubbable?: boolean
  readonly role?: string
  readonly label?: string
  readonly tabIndex?: number
  readonly preserveFocus?: boolean
  readonly stopPropagation?: boolean
  readonly focusOnPointerDown?: boolean
  readonly loop?: boolean
  readonly resetOnEscape?: boolean
  readonly wheel?: boolean | WheelDomOptions
  readonly class?: string | ((snap: PressableSnapshot, track: TrackState) => string)
  readonly accessibility?: (snap: PressableSnapshot, track: TrackState) => InteractAriaSpec
  readonly valueText?: (value: number, track: TrackState) => string
  readonly getFraction?: (event: PointerEvent, railEl: HTMLElement) => number
  readonly onKeyDown?: (event: KeyboardEvent, snap: PressableSnapshot, track: TrackState) => boolean | void
  readonly onRender?: (el: HTMLElement, snap: PressableSnapshot, track: TrackState) => void
  readonly onDynamics?: (el: HTMLElement, dynamics: PressableDynamics, track: TrackState) => void
  readonly onInspect?: (el: HTMLElement, snap: PressableSnapshot, a11y: InteractAriaSpec, reason: string) => void
}

function isNativeInteractiveElement(el: HTMLElement): boolean {
  return (
    el instanceof HTMLButtonElement ||
    el.tagName === "SUMMARY" ||
    (el.tagName === "A" && el.hasAttribute("href"))
  )
}

function normalizeWheelDelta(e: WheelEvent, el: HTMLElement): { dx: number; dy: number } {
  let factorX = 1
  let factorY = 1
  if (e.deltaMode === 1) {
    factorX = 16
    factorY = 16
  } else if (e.deltaMode === 2) {
    factorX = el.clientWidth || 800
    factorY = el.clientHeight || 600
  }
  return { dx: e.deltaX * factorX, dy: e.deltaY * factorY }
}

function isPointerInside(el: HTMLElement, e: MouseEvent): boolean {
  const r = el.getBoundingClientRect()
  if (r.width === 0 && r.height === 0) {
    return e.target instanceof Node && el.contains(e.target)
  }
  return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom
}

function trySetPointerCapture(el: HTMLElement, pointerId: number): void {
  try {
    el.setPointerCapture?.(pointerId)
  } catch {
    // Synthetic events ignore pointer capture.
  }
}

function tryReleasePointerCapture(el: HTMLElement, pointerId: number | null): void {
  if (pointerId === null) return
  try {
    if (el.hasPointerCapture?.(pointerId)) el.releasePointerCapture?.(pointerId)
  } catch {
    // Ignore cleanup after disconnect.
  }
}

function syncAriaToDom(el: HTMLElement, a11y: InteractAriaSpec | undefined, tabIndexOpt?: number): void {
  if (!a11y) return
  if (a11y.role) el.setAttribute("role", a11y.role)
  if (a11y.label) el.setAttribute("aria-label", a11y.label)
  if (a11y.checked !== undefined) el.setAttribute("aria-checked", String(a11y.checked))
  if (a11y.selected !== undefined) el.setAttribute("aria-selected", String(a11y.selected))
  if (a11y.expanded !== undefined) el.setAttribute("aria-expanded", String(a11y.expanded))
  if (a11y.orientation !== undefined) el.setAttribute("aria-orientation", a11y.orientation)
  if (a11y.valuemin !== undefined) el.setAttribute("aria-valuemin", String(a11y.valuemin))
  if (a11y.valuemax !== undefined) el.setAttribute("aria-valuemax", String(a11y.valuemax))
  if (a11y.valuenow !== undefined) el.setAttribute("aria-valuenow", String(a11y.valuenow))
  if (a11y.valuetext !== undefined) el.setAttribute("aria-valuetext", String(a11y.valuetext))

  if (a11y.disabled) {
    el.setAttribute("aria-disabled", "true")
    if (el instanceof HTMLButtonElement) el.disabled = true
    else el.removeAttribute("tabindex")
  } else {
    el.removeAttribute("aria-disabled")
    if (el instanceof HTMLButtonElement) el.disabled = false
    else if (tabIndexOpt !== -1 && !isNativeInteractiveElement(el) && el.getAttribute("tabindex") === null) {
      el.tabIndex = 0
    }
  }
}

function syncSnapshotDataAttrs(el: HTMLElement, snap: PressableSnapshot): void {
  if (snap.readonly) el.setAttribute("aria-readonly", "true")
  else el.removeAttribute("aria-readonly")
  if (snap.invalid) el.setAttribute("aria-invalid", "true")
  else el.removeAttribute("aria-invalid")

  el.setAttribute("data-phase", snap.phase)
  if (snap.focusVisible) el.setAttribute("data-focus-visible", "true")
  else el.removeAttribute("data-focus-visible")
  if (snap.longPressed) el.setAttribute("data-long-pressed", "true")
  else el.removeAttribute("data-long-pressed")
  if (snap.deepPressed) el.setAttribute("data-deep-pressed", "true")
  else el.removeAttribute("data-deep-pressed")
  if (snap.slopExceeded) el.setAttribute("data-slop-exceeded", "true")
  else el.removeAttribute("data-slop-exceeded")
}

export interface DomTargetOptions {
  readonly geometryEl?: HTMLElement
  readonly tabIndex?: number
  readonly captureOnPointerDown?: boolean
  readonly onDomEvent?: (rawEvent: Event) => void
}

/**
 * Wraps an `HTMLElement` as a renderer-agnostic `InteractionTarget`,
 * allowing `@sunglint/components/fsm` controllers to drive documentation shell DOM controls.
 */
export function domTarget(el: HTMLElement, options: DomTargetOptions = {}): InteractionTarget {
  const geomEl = options.geometryEl ?? el
  const isNative = isNativeInteractiveElement(el)
  if (el instanceof HTMLButtonElement && !el.hasAttribute("type")) el.type = "button"
  else if (!isNative && options.tabIndex !== undefined) el.tabIndex = options.tabIndex

  const moveSubs = new Set<(event: PointerInputEvent) => void>()
  const upSubs = new Set<(event: PointerInputEvent) => void>()
  const cancelSubs = new Set<(event: PointerInputEvent) => void>()

  let capturedId: number | null = null
  let originX = 0
  let originY = 0
  let lastX = 0
  let lastY = 0
  let lastTime = 0
  let dragReached = false
  let windowCaptureCleanup: (() => void) | null = null
  let hoverMoveCleanup: (() => void) | null = null

  const readRect = (): DOMRect => geomEl.getBoundingClientRect()

  const toHoverEvent = (e: MouseEvent): HoverInputEvent => {
    const r = readRect()
    return {
      altKey: e.altKey,
      ctrlKey: e.ctrlKey,
      metaKey: e.metaKey,
      shiftKey: e.shiftKey,
      buttons: e.buttons ?? 0,
      position: { x: e.clientX - r.left, y: e.clientY - r.top },
      canvasPosition: { x: e.clientX, y: e.clientY },
      size: { width: r.width, height: r.height },
    }
  }

  const toPointerEvent = (
    type: "down" | "move" | "up" | "cancel",
    e: PointerEvent,
  ): PointerInputEvent => {
    const r = readRect()
    const now = typeof e.timeStamp === "number" && e.timeStamp > 0 ? e.timeStamp : performance.now()
    const dx = type === "down" ? 0 : e.clientX - lastX
    const dy = type === "down" ? 0 : e.clientY - lastY
    const dt = Math.max(0.004, (now - lastTime) / 1000)
    const vx = type === "down" || type === "cancel" ? 0 : dx / dt
    const vy = type === "down" || type === "cancel" ? 0 : dy / dt
    const tx = type === "down" ? 0 : e.clientX - originX
    const ty = type === "down" ? 0 : e.clientY - originY
    const pType: PointerType =
      e.pointerType === "touch" || e.pointerType === "pen" ? e.pointerType : "mouse"
    const thresh = pType === "touch" ? 8 : 4
    if (type === "down") dragReached = false
    else if (!dragReached && Math.hypot(tx, ty) >= thresh) dragReached = true
    lastX = e.clientX
    lastY = e.clientY
    lastTime = now

    return {
      type,
      pointerId: e.pointerId ?? 1,
      pointerType: pType,
      isPrimary: e.isPrimary !== false,
      button: Math.max(0, Math.min(4, e.button ?? 0)) as PointerButton,
      buttons: e.buttons ?? (type === "up" || type === "cancel" ? 0 : 1),
      timestamp: now,
      pressure: normalizePointerPressure(e.pressure, pType, type !== "up" && type !== "cancel"),
      tiltX: e.tiltX ?? 0,
      tiltY: e.tiltY ?? 0,
      inside: isPointerInside(el, e),
      dragThresholdReached: dragReached,
      position: { x: e.clientX - r.left, y: e.clientY - r.top },
      canvasPosition: { x: e.clientX, y: e.clientY },
      size: { width: r.width, height: r.height },
      translation: { x: tx, y: ty },
      delta: { x: dx, y: dy },
      velocity: { x: vx, y: vy },
      altKey: e.altKey,
      ctrlKey: e.ctrlKey,
      metaKey: e.metaKey,
      shiftKey: e.shiftKey,
      preventDefault: () => e.preventDefault(),
      stopPropagation: () => e.stopPropagation(),
    }
  }

  const syncHoverMoveListener = (): void => {
    if (moveSubs.size > 0 && !hoverMoveCleanup) {
      const fn = (e: PointerEvent): void => {
        if (capturedId !== null) return
        options.onDomEvent?.(e)
        const mapped = toPointerEvent("move", e)
        for (const sub of [...moveSubs]) sub(mapped)
      }
      el.addEventListener("pointermove", fn)
      hoverMoveCleanup = () => el.removeEventListener("pointermove", fn)
    } else if (moveSubs.size === 0 && hoverMoveCleanup) {
      hoverMoveCleanup()
      hoverMoveCleanup = null
    }
  }

  const endWindowCapture = (): void => {
    if (windowCaptureCleanup) {
      const fn = windowCaptureCleanup
      windowCaptureCleanup = null
      fn()
    }
    tryReleasePointerCapture(el, capturedId)
    capturedId = null
  }

  const beginWindowCapture = (downEv: PointerEvent): void => {
    endWindowCapture()
    capturedId = downEv.pointerId ?? 1
    originX = downEv.clientX
    originY = downEv.clientY
    lastX = downEv.clientX
    lastY = downEv.clientY
    lastTime = typeof downEv.timeStamp === "number" && downEv.timeStamp > 0 ? downEv.timeStamp : performance.now()
    if (options.captureOnPointerDown) trySetPointerCapture(el, capturedId)

    const onWinMove = (e: PointerEvent): void => {
      if (capturedId === null || (e.pointerId !== undefined && e.pointerId !== capturedId)) return
      if (moveSubs.size === 0) return
      options.onDomEvent?.(e)
      const mapped = toPointerEvent("move", e)
      for (const sub of [...moveSubs]) sub(mapped)
    }
    const onWinUp = (e: PointerEvent): void => {
      if (capturedId === null || (e.pointerId !== undefined && e.pointerId !== capturedId)) return
      options.onDomEvent?.(e)
      const mapped = toPointerEvent("up", e)
      endWindowCapture()
      for (const sub of [...upSubs]) sub(mapped)
    }
    const onWinCancel = (e: PointerEvent): void => {
      if (capturedId === null || (e.pointerId !== undefined && e.pointerId !== capturedId)) return
      options.onDomEvent?.(e)
      const mapped = toPointerEvent("cancel", e)
      endWindowCapture()
      for (const sub of [...cancelSubs]) sub(mapped)
    }
    const onWinBlur = (): void => {
      if (capturedId === null) return
      const synthetic = {
        pointerId: capturedId,
        pointerType: "mouse",
        clientX: lastX,
        clientY: lastY,
        button: 0,
        buttons: 0,
        altKey: false,
        ctrlKey: false,
        metaKey: false,
        shiftKey: false,
        preventDefault() {},
        stopPropagation() {},
      } as unknown as PointerEvent
      const mapped = toPointerEvent("cancel", synthetic)
      endWindowCapture()
      for (const sub of [...cancelSubs]) sub(mapped)
    }

    window.addEventListener("pointermove", onWinMove, true)
    window.addEventListener("pointerup", onWinUp, true)
    window.addEventListener("pointercancel", onWinCancel, true)
    window.addEventListener("blur", onWinBlur)
    windowCaptureCleanup = () => {
      window.removeEventListener("pointermove", onWinMove, true)
      window.removeEventListener("pointerup", onWinUp, true)
      window.removeEventListener("pointercancel", onWinCancel, true)
      window.removeEventListener("blur", onWinBlur)
    }
  }

  return {
    isNativeInteractive: isNative,
    on<K extends InteractionEventType>(
      type: K,
      listener: (event: InteractionEventMap[K]) => void,
    ): () => void {
      switch (type) {
        case "pointerdown": {
          const fn = (e: PointerEvent): void => {
            options.onDomEvent?.(e)
            beginWindowCapture(e)
            ;(listener as (ev: PointerInputEvent) => void)(toPointerEvent("down", e))
          }
          el.addEventListener("pointerdown", fn)
          return () => el.removeEventListener("pointerdown", fn)
        }
        case "pointermove": {
          const sub = listener as (ev: PointerInputEvent) => void
          moveSubs.add(sub)
          syncHoverMoveListener()
          return () => {
            moveSubs.delete(sub)
            syncHoverMoveListener()
          }
        }
        case "pointerup": {
          const sub = listener as (ev: PointerInputEvent) => void
          upSubs.add(sub)
          return () => {
            upSubs.delete(sub)
          }
        }
        case "pointercancel": {
          const sub = listener as (ev: PointerInputEvent) => void
          cancelSubs.add(sub)
          return () => {
            cancelSubs.delete(sub)
          }
        }
        case "pointerenter":
        case "pointerleave": {
          const evType: "pointerenter" | "pointerleave" = type
          const fn = (e: PointerEvent): void => {
            options.onDomEvent?.(e)
            ;(listener as (ev: HoverInputEvent) => void)(toHoverEvent(e))
          }
          el.addEventListener(evType, fn)
          return () => el.removeEventListener(evType, fn)
        }
        case "click": {
          const fn = (e: MouseEvent): void => {
            options.onDomEvent?.(e)
            const h = toHoverEvent(e)
            const mapped: ClickInputEvent = {
              target: {},
              currentTarget: {},
              altKey: h.altKey,
              ctrlKey: h.ctrlKey,
              metaKey: h.metaKey,
              shiftKey: h.shiftKey,
              position: h.position,
              canvasPosition: h.canvasPosition,
              size: h.size,
              stopPropagation: () => e.stopPropagation(),
              preventDefault: () => e.preventDefault(),
            }
            ;(listener as (ev: ClickInputEvent) => void)(mapped)
          }
          el.addEventListener("click", fn)
          return () => el.removeEventListener("click", fn)
        }
        case "contextmenu": {
          const fn = (e: MouseEvent): void => {
            options.onDomEvent?.(e)
            const h = toHoverEvent(e)
            const mapped: ContextMenuEvent = {
              source: e.button === 2 ? "pointer" : "keyboard",
              position: h.position,
              canvasPosition: h.canvasPosition,
              size: h.size,
              preventDefault: () => e.preventDefault(),
              stopPropagation: () => e.stopPropagation(),
            }
            ;(listener as (ev: ContextMenuEvent) => void)(mapped)
          }
          el.addEventListener("contextmenu", fn)
          return () => el.removeEventListener("contextmenu", fn)
        }
        case "keydown":
        case "keyup": {
          const evType: "keydown" | "keyup" = type
          const fn = (e: KeyboardEvent): void => {
            options.onDomEvent?.(e)
            const mapped: KeyInputEvent = {
              key: e.key,
              repeat: e.repeat,
              get defaultPrevented() {
                return e.defaultPrevented
              },
              isComposing: e.isComposing,
              altKey: e.altKey,
              ctrlKey: e.ctrlKey,
              metaKey: e.metaKey,
              shiftKey: e.shiftKey,
              preventDefault: () => e.preventDefault(),
              stopPropagation: () => e.stopPropagation(),
            }
            ;(listener as (ev: KeyInputEvent) => void)(mapped)
          }
          el.addEventListener(evType, fn)
          return () => el.removeEventListener(evType, fn)
        }
        case "focus": {
          const fn = (e: FocusEvent): void => {
            options.onDomEvent?.(e)
            let focusVisible = globalModality.isKeyboard()
            try {
              if (typeof el.matches === "function" && el.matches(":focus-visible")) focusVisible = true
            } catch {
              // Ignore unsupported selector environments.
            }
            ;(listener as (ev: { focused: boolean; focusVisible: boolean }) => void)({
              focused: true,
              focusVisible,
            })
          }
          el.addEventListener("focus", fn)
          return () => el.removeEventListener("focus", fn)
        }
        case "blur": {
          const fn = (e: FocusEvent): void => {
            options.onDomEvent?.(e)
            endWindowCapture()
            ;(listener as (ev: { focused: boolean; focusVisible: boolean }) => void)({
              focused: false,
              focusVisible: false,
            })
          }
          el.addEventListener("blur", fn)
          return () => el.removeEventListener("blur", fn)
        }
        case "focusin":
        case "focusout": {
          const isIn = type === "focusin"
          const evType: "focusin" | "focusout" = type
          const fn = (e: FocusEvent): void => {
            options.onDomEvent?.(e)
            if (!isIn && e.relatedTarget instanceof Node && el.contains(e.relatedTarget)) return
            if (isIn && e.relatedTarget instanceof Node && el.contains(e.relatedTarget)) return
            ;(listener as (ev: { focused: boolean; focusVisible: boolean }) => void)({
              focused: isIn,
              focusVisible: isIn ? globalModality.isKeyboard() : false,
            })
          }
          el.addEventListener(evType, fn)
          return () => el.removeEventListener(evType, fn)
        }
        case "wheel": {
          const fn = (e: WheelEvent): void => {
            options.onDomEvent?.(e)
            const { dx, dy } = normalizeWheelDelta(e, geomEl)
            const h = toHoverEvent(e)
            const mapped: WheelInputEvent = {
              ...h,
              deltaX: dx,
              deltaY: dy,
              timestamp: typeof e.timeStamp === "number" ? e.timeStamp : performance.now(),
              precise: e.deltaMode === 0,
              inverted: false,
              consume: () => e.preventDefault(),
              preventDefault: () => e.preventDefault(),
              stopPropagation: () => e.stopPropagation(),
            }
            ;(listener as (ev: WheelInputEvent) => void)(mapped)
          }
          el.addEventListener("wheel", fn, { passive: false })
          return () => el.removeEventListener("wheel", fn)
        }
        default:
          return () => {}
      }
    },
    focus() {
      el.focus()
      return typeof document !== "undefined" ? document.activeElement === el : true
    },
    blur() {
      el.blur()
    },
    bounds(): Bounds {
      const r = readRect()
      return { x: r.left, y: r.top, width: r.width, height: r.height }
    },
    setCursor(cursor) {
      if (cursor) el.style.cursor = cursor
      else el.style.removeProperty("cursor")
    },
    setAria(spec) {
      syncAriaToDom(el, spec, options.tabIndex)
    },
  }
}

/** DOM adapter binding `PressableState` to standard HTML elements. */
export function bindPressable(
  el: HTMLElement,
  pressable: PressableState,
  opts: BindPressableOptions = {},
): () => void {
  const isNative = isNativeInteractiveElement(el)
  el.setAttribute("data-primitive", "pressable")
  let lastRawEvent: Event | undefined

  const target = domTarget(el, {
    tabIndex: opts.tabIndex,
    onDomEvent: (ev) => {
      lastRawEvent = ev
    },
  })

  const render = (snap: PressableSnapshot, reason: string): void => {
    const a11y: InteractAriaSpec = opts.accessibility
      ? opts.accessibility(snap)
      : { role: opts.role ?? (isNative ? undefined : "button"), label: opts.label ?? "", disabled: snap.disabled }
    syncAriaToDom(el, a11y, opts.tabIndex)
    syncSnapshotDataAttrs(el, snap)

    if (typeof opts.class === "function") {
      const nextCls = opts.class(snap)
      if (el.className !== nextCls) el.className = nextCls
    } else if (typeof opts.class === "string" && el.className !== opts.class) {
      el.className = opts.class
    }

    opts.onRender?.(el, snap)
    if (reason && reason !== "init" && el.isConnected) {
      opts.onInspect?.(el, snap, a11y, reason)
    }
  }

  const disposers: Array<() => void> = [
    connectPressableTarget(target, pressable, {
      role: opts.role,
      label: opts.label,
      preserveFocus: opts.preserveFocus,
      stopPropagation: opts.stopPropagation,
      preventContextMenu: Boolean(opts.preventContextMenu || opts.onSecondaryPress),
      cursor: false,
      accessibility: false,
      onKeyDown: opts.onKeyDown
        ? (_ev, snap) => opts.onKeyDown!(lastRawEvent as KeyboardEvent, snap)
        : undefined,
    }),
    pressable.subscribe(render),
    globalModality.subscribe((isKbd) => pressable.syncModality(isKbd)),
  ]

  if (opts.onDynamics) {
    disposers.push(
      pressable.subscribeDynamics((dyn) => opts.onDynamics!(el, dyn, pressable.snapshot())),
    )
  }
  if (opts.onPress) {
    disposers.push(
      pressable.on("activate", () => {
        if (lastRawEvent) opts.onPress!(lastRawEvent, pressable.snapshot())
      }),
    )
  }
  if (opts.onSecondaryPress) {
    disposers.push(
      pressable.on("secondaryActivate", () => {
        if (lastRawEvent) opts.onSecondaryPress!(lastRawEvent as MouseEvent, pressable.snapshot())
      }),
    )
  }

  return () => {
    for (let i = disposers.length - 1; i >= 0; i--) disposers[i]()
  }
}

/** Standard DOM adapter for unified `TrackState` (`Switch`, `Slider`, `Tabs`, `SlideConfirm`). */
export function bindTrack(
  el: HTMLElement,
  track: TrackState,
  opts: BindTrackOptions = {},
): () => void {
  const mode = track.mode
  const stopsCount = track.stops
  const kind: TrackKind =
    opts.kind ??
    (mode === "stops" ? (stopsCount === 2 ? "switch" : "tabs") : mode === "threshold" ? "threshold" : "slider")
  const orientation = opts.orientation ?? "horizontal"
  const railEl = opts.railEl ?? el
  const scrubbable = opts.scrubbable ?? (kind === "slider" || kind === "threshold")

  el.setAttribute("data-primitive", "track")
  el.setAttribute("data-track-kind", kind)
  let lastRawEvent: Event | undefined

  const target = domTarget(el, {
    geometryEl: railEl,
    tabIndex: opts.tabIndex,
    captureOnPointerDown: scrubbable,
    onDomEvent: (ev) => {
      lastRawEvent = ev
    },
  })

  const defaultA11y = (snap: PressableSnapshot): InteractAriaSpec => {
    if (kind === "switch") {
      return {
        role: opts.role ?? "switch",
        label: opts.label ?? "",
        checked: track.progress >= 0.5,
        disabled: snap.disabled,
      }
    }
    if (kind === "tabs") {
      return {
        role: opts.role ?? "tablist",
        label: opts.label ?? "",
        orientation,
        disabled: snap.disabled,
      }
    }
    const val = Math.round(track.value * 100) / 100
    return {
      role: opts.role ?? "slider",
      label: opts.label ?? "",
      orientation,
      valuemin: track.min,
      valuemax: track.max,
      valuenow: val,
      valuetext: opts.valueText ? opts.valueText(val, track) : undefined,
      disabled: snap.disabled,
    }
  }

  const renderVisual = (): { snap: PressableSnapshot; a11y: InteractAriaSpec } => {
    const snap = track.fsm.snapshot()
    const a11y = opts.accessibility ? opts.accessibility(snap, track) : defaultA11y(snap)
    syncAriaToDom(el, a11y, opts.tabIndex)
    syncSnapshotDataAttrs(el, snap)
    if (typeof opts.class === "function") {
      const nextCls = opts.class(snap, track)
      if (el.className !== nextCls) el.className = nextCls
    } else if (typeof opts.class === "string" && el.className !== opts.class) {
      el.className = opts.class
    }
    opts.onRender?.(el, snap, track)
    return { snap, a11y }
  }

  const disposers: Array<() => void> = [
    connectTrackTarget(target, track, {
      kind,
      orientation,
      scrubbable,
      role: opts.role,
      label: opts.label,
      preserveFocus: opts.preserveFocus,
      focusOnPointerDown: opts.focusOnPointerDown,
      stopPropagation: opts.stopPropagation,
      loop: opts.loop,
      resetOnEscape: opts.resetOnEscape,
      wheel: opts.wheel,
      cursor: false,
      accessibility: false,
      getFraction: opts.getFraction
        ? () => opts.getFraction!(lastRawEvent as PointerEvent, railEl)
        : undefined,
      onKeyDown: opts.onKeyDown
        ? (_ev, snap, t) => opts.onKeyDown!(lastRawEvent as KeyboardEvent, snap, t)
        : undefined,
    }),
    track.fsm.subscribe((snap, reason) => {
      const { a11y } = renderVisual()
      if (reason && reason !== "init" && el.isConnected) {
        opts.onInspect?.(el, snap, a11y, reason)
      }
    }),
    track.animatedProgress.subscribe(() => renderVisual()),
    track.pressProgress.subscribe(() => renderVisual()),
    track.impactProgress.subscribe(() => renderVisual()),
    globalModality.subscribe((isKbd) => track.fsm.syncModality(isKbd)),
  ]

  if (opts.onDynamics) {
    disposers.push(
      track.fsm.subscribeDynamics((dyn) => {
        opts.onDynamics!(el, dyn, track)
        renderVisual()
      }),
    )
  }

  return () => {
    for (let i = disposers.length - 1; i >= 0; i--) disposers[i]()
  }
}
