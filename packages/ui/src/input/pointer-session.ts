import type { Point } from "../runtime/views"
import { monotonicNow } from "./clock"
import type {
  PointerButton, PointerCoalescedSample, PointerCursor, PointerInputEvent, PointerState, PointerType,
} from "./events"
import type { HitPathEntry, PointerTarget, SceneInteraction } from "./interaction"
import {
  capturedButtonForPointer,
  capturedPointerId,
  idlePointerCapture,
  isPointerCaptured,
  stepPointerCapture,
  type PointerCaptureEffect,
  type PointerCaptureState,
  type PointerCaptureStep,
} from "./pointer-state"
import { TrackpadGestureSession } from "./trackpad-gesture-session"
import { VelocityTracker } from "./velocity-tracker"

const defaultDragDistanceSquared = 4 * 4
const touchDragDistanceSquared = 8 * 8
const touchScrollSlopPx = 8

function dragThresholdSquaredFor(pointerType: PointerType): number {
  return pointerType === "touch" ? touchDragDistanceSquared : defaultDragDistanceSquared
}

export interface PointerSample {
  readonly pointerId: number
  readonly point: Point
  readonly state: PointerState
  readonly pointerType?: PointerType
  readonly isPrimary?: boolean
  readonly timestamp?: number
  readonly pressure?: number
  readonly tiltX?: number
  readonly tiltY?: number
  /** Earlier coalesced samples in chronological order. */
  readonly coalesced?: readonly PointerCoalescedSample[]
  /** Touch gestures do not maintain a hover position. */
  readonly hover?: boolean
  preventDefault?(): void
}

interface PointerSurface {
  contains(point: Point): boolean
  clearFocus?(): void
  setCursor?(cursor: PointerCursor | undefined): void
  capturePointer?(pointerId: number): boolean
  releasePointer?(pointerId: number): void
}

interface TouchScroller {
  readonly entry: HitPathEntry
  lastPoint: Point
}

interface Capture {
  readonly pointerId: number
  readonly pointerType: PointerType
  readonly isPrimary: boolean
  readonly target?: PointerTarget
  readonly button: PointerButton
  readonly origin: Point
  readonly dragThresholdSq: number
  readonly velocity: VelocityTracker
  point: Point
  lastPoint: Point
  timestamp: number
  pressure: number
  tiltX: number
  tiltY: number
  state: PointerState
  start?: Point
  downPrevented: boolean
  touchScroll?: TouchScroller
  /** The last raw handler is also the cleanup endpoint if the view loses its handler. */
  handler?: (event: PointerInputEvent) => void
}

interface TouchPointRecord {
  point: Point
  timestamp: number
  state: PointerState
}

interface TouchPairState {
  readonly idA: number
  readonly idB: number
  readonly initialDistance: number
  lastAngle: number
  cumulativeRotation: number
}

function unwrapAngleDelta(delta: number): number {
  let d = delta
  while (d > Math.PI) d -= Math.PI * 2
  while (d < -Math.PI) d += Math.PI * 2
  return d
}

function findTouchScrollEntry(path: readonly HitPathEntry[] | undefined): HitPathEntry | undefined {
  if (!path) return undefined
  for (const entry of path) {
    if (entry.isSelection) return undefined
    if (entry.scrollAxis && entry.scrollBy && entry.allowed()) return entry
  }
  return undefined
}

function exceedsScrollSlop(axis: "vertical" | "horizontal" | "both", dx: number, dy: number): boolean {
  const ax = Math.abs(dx)
  const ay = Math.abs(dy)
  if (axis === "vertical") return ay >= touchScrollSlopPx && ay >= ax
  if (axis === "horizontal") return ax >= touchScrollSlopPx && ax >= ay
  return Math.hypot(dx, dy) >= touchScrollSlopPx
}

const neutralPointerState: PointerState = {
  buttons: 0, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false,
}

/** Multi-pointer capture, touch-scroll handoff, and two-finger gesture session per surface. */
export class PointerSession {
  private captureState: PointerCaptureState = idlePointerCapture
  private pendingCapture?: { state: PointerCaptureState; cancelled: boolean }
  private capture?: Capture
  private readonly touchPoints = new Map<number, TouchPointRecord>()
  private readonly touchPairSession = new TrackpadGestureSession()
  private touchPair?: TouchPairState
  private hovered?: PointerTarget
  private hoverPoint?: Point
  private lastHoverState?: PointerState
  private pendingHoverRefresh = false
  private cursor?: PointerCursor

  constructor(
    private readonly scene: Pick<SceneInteraction, "hitTest" | "hitPath" | "outsidePointerDown" | "resolveHover">,
    private readonly surface: PointerSurface,
  ) {}

  private get isDisposed(): boolean {
    return this.captureState.kind === "disposed"
  }

  private get isTouchScrollActive(): boolean {
    return this.captureState.kind === "single" && this.captureState.touchScrollActive
  }

  get capturedId(): number | undefined {
    return capturedPointerId(this.captureState)
  }

  hasCapture(pointerId: number): boolean {
    return isPointerCaptured(this.captureState, pointerId)
  }

  capturedButtonFor(pointerId: number): PointerButton | undefined {
    return capturedButtonForPointer(this.captureState, pointerId)
  }

  get buttons(): number {
    return this.capture ? this.capture.state.buttons : 0
  }

  get trackingDragThreshold(): boolean { return Boolean(this.capture?.handler && this.capture.start !== undefined) }

  /** Acquire all new host pointers before publishing a transition or notifying any target.
   * A refusal or a reentrant state change rolls back only this attempt's acquisitions. */
  private acquire(step: PointerCaptureStep): boolean {
    if (!step.accepted || this.pendingCapture) return false
    const previous = this.captureState
    const pending = this.pendingCapture = { state: step.state, cancelled: false }
    let acquiredThrough = -1
    try {
      for (let i = 0; i < step.effects.length; i++) {
        const effect = step.effects[i]
        if (effect.kind !== "capture-host-pointer") continue
        if (this.surface.capturePointer?.(effect.pointerId) === false) return false
        acquiredThrough = i
        if (pending.cancelled || previous !== this.captureState) return false
      }
      this.captureState = step.state
      acquiredThrough = -1
      return true
    } finally {
      this.pendingCapture = undefined
      for (let i = acquiredThrough; i >= 0; i--) {
        const effect = step.effects[i]
        if (effect.kind === "capture-host-pointer") this.surface.releasePointer?.(effect.pointerId)
      }
    }
  }

  private runEffects(
    effects: readonly PointerCaptureEffect[],
    prevCapture: Capture | undefined,
    timestamp = monotonicNow(),
    state: PointerState = neutralPointerState,
  ): void {
    for (let i = 0; i < effects.length; i++) {
      const effect = effects[i]
      switch (effect.kind) {
        case "release-host-pointer":
          this.surface.releasePointer?.(effect.pointerId)
          break
        case "cancel-single-target":
          if (prevCapture && prevCapture.pointerId === effect.pointerId) {
            prevCapture.target?.setPressed?.(false)
            prevCapture.lastPoint = prevCapture.point
            prevCapture.pressure = 0
            prevCapture.state = { ...prevCapture.state, buttons: 0 }
            this.deliver(prevCapture, "cancel")
          }
          break
        case "end-touch-pair":
          this.endTouchPair(effect.phase, timestamp, state)
          break
      }
    }
  }

  private tryBeginTouchPair(timestamp: number, state: PointerState): boolean {
    if (this.touchPair || this.touchPoints.size < 2 || this.isDisposed) return false
    const entries = [...this.touchPoints.entries()]
    const [idA, recA] = entries[0]
    const [idB, recB] = entries[1]
    const focal: Point = { x: (recA.point.x + recB.point.x) / 2, y: (recA.point.y + recB.point.y) / 2 }
    const path = this.scene.hitPath?.(focal, 0)
    if (!path || path.length === 0) return false
    return this.touchPairSession.beginTouchPair(focal, timestamp, state, path, () => {
      const step = stepPointerCapture(this.captureState, { type: "begin-touch-pair", idA, idB })
      if (!this.acquire(step)) return false
      const previous = this.capture
      this.capture = undefined
      const dx = recB.point.x - recA.point.x
      const dy = recB.point.y - recA.point.y
      this.touchPair = {
        idA, idB,
        initialDistance: Math.max(1, Math.hypot(dx, dy)),
        lastAngle: Math.atan2(dy, dx),
        cumulativeRotation: 0,
      }
      this.runEffects(step.effects, previous, timestamp, state)
      return this.captureState === step.state
    })
  }

  private updateTouchPair(timestamp: number, state: PointerState): void {
    const pair = this.touchPair
    if (!pair) return
    const recA = this.touchPoints.get(pair.idA)
    const recB = this.touchPoints.get(pair.idB)
    if (!recA || !recB) return
    const dx = recB.point.x - recA.point.x
    const dy = recB.point.y - recA.point.y
    const dist = Math.max(1, Math.hypot(dx, dy))
    const angle = Math.atan2(dy, dx)
    pair.cumulativeRotation += unwrapAngleDelta(angle - pair.lastAngle)
    pair.lastAngle = angle
    const focal: Point = { x: (recA.point.x + recB.point.x) / 2, y: (recA.point.y + recB.point.y) / 2 }
    this.touchPairSession.updateTouchPair(dist / pair.initialDistance, pair.cumulativeRotation, focal, timestamp, state)
  }

  private endTouchPair(phase: "end" | "cancel", timestamp: number, state: PointerState): void {
    const pair = this.touchPair
    if (!pair) return
    this.touchPair = undefined
    const recA = this.touchPoints.get(pair.idA)
    const recB = this.touchPoints.get(pair.idB)
    const focal: Point = recA && recB
      ? { x: (recA.point.x + recB.point.x) / 2, y: (recA.point.y + recB.point.y) / 2 }
      : recA?.point ?? recB?.point ?? { x: 0, y: 0 }
    this.touchPairSession.endTouchPair(phase, focal, timestamp, state)
  }

  down(sample: PointerSample, button: PointerButton): boolean {
    const { pointerId, point, state } = sample
    if (this.isDisposed || this.pendingCapture || this.hasCapture(pointerId) || !this.surface.contains(point)) return false
    const pointerType = sample.pointerType ?? "mouse"
    const timestamp = sample.timestamp ?? monotonicNow()

    if (pointerType !== "touch") return this.beginSingle(sample, button, pointerType, timestamp)
    this.touchPoints.set(pointerId, { point, timestamp, state })
    try {
      if (this.touchPoints.size === 1) return this.beginSingle(sample, button, pointerType, timestamp)
      if (!this.tryBeginTouchPair(timestamp, state)) return false
      sample.preventDefault?.()
      return true
    } finally {
      if (!this.hasCapture(pointerId)) this.touchPoints.delete(pointerId)
    }
  }

  private beginSingle(sample: PointerSample, button: PointerButton, pointerType: PointerType, timestamp: number): boolean {
    const { pointerId, point, state } = sample
    this.hoverPoint = sample.hover === false ? undefined : point
    this.lastHoverState = state
    if (this.captureState.kind === "idle" && this.scene.outsidePointerDown(point)) {
      sample.preventDefault?.()
      return true
    }

    if (this.captureState.kind !== "idle") return false
    const target = this.scene.hitTest(point, "press", button)
    const scrollEntry = pointerType === "touch" && button === 0
      ? findTouchScrollEntry(this.scene.hitPath?.(point, 0))
      : undefined

    if (!target && !scrollEntry) {
      if (button === 0) this.surface.clearFocus?.()
      return false
    }
    const touchScrollActive = Boolean(scrollEntry && !target)
    const step = stepPointerCapture(this.captureState, {
      type: "begin-single",
      pointerId,
      button,
      touchScrollActive,
      hasTarget: Boolean(target),
    })
    if (!this.acquire(step)) return false

    const velocity = new VelocityTracker()
    velocity.addSample(point.x, point.y, timestamp)
    const capture: Capture = {
      pointerId,
      pointerType,
      isPrimary: sample.isPrimary ?? true,
      point,
      lastPoint: point,
      origin: point,
      dragThresholdSq: dragThresholdSquaredFor(pointerType),
      velocity,
      timestamp,
      pressure: sample.pressure ?? (state.buttons ? 0.5 : 0),
      tiltX: sample.tiltX ?? 0,
      tiltY: sample.tiltY ?? 0,
      state,
      target,
      button,
      start: point,
      downPrevented: false,
      touchScroll: scrollEntry ? { entry: scrollEntry, lastPoint: point } : undefined,
    }
    this.capture = capture
    target?.setPressed?.(true)
    this.updateHover(state)
    if (this.capture !== capture) return true

    let focusedOnPress = Boolean(button === 0 && target?.focusOnPress())
    if (focusedOnPress) sample.preventDefault?.()
    if (this.capture !== capture) return true
    capture.handler = target?.pointerHandler(button)
    this.deliver(capture, "down", () => {
      capture.downPrevented = true
      focusedOnPress = true
      sample.preventDefault?.()
    })
    // Dynamic subscribers attached inside `pointerdown` (`target.on("pointermove" | "pointerup")`) refresh handler.
    if (this.capture === capture && target) {
      capture.handler = target.pointerHandler(button) ?? capture.handler
    }
    if (!focusedOnPress && button === 0 && this.capture === capture && !scrollEntry) {
      this.surface.clearFocus?.()
    }
    return true
  }

  move(sample: PointerSample): void {
    if (this.isDisposed) return
    const timestamp = sample.timestamp ?? monotonicNow()
    if (this.touchPoints.has(sample.pointerId)) {
      this.touchPoints.set(sample.pointerId, { point: sample.point, timestamp, state: sample.state })
      if (this.captureState.kind === "touch-pair" &&
          (this.captureState.idA === sample.pointerId || this.captureState.idB === sample.pointerId)) {
        this.updateTouchPair(timestamp, sample.state)
        return
      }
      if (this.captureState.kind === "touch-residual" && this.captureState.pointerId === sample.pointerId) {
        return
      }
    }

    if (this.capture && this.capture.pointerId !== sample.pointerId) return
    this.hoverPoint = sample.hover === false ? undefined : sample.point
    this.lastHoverState = sample.state
    this.updateHover(sample.state, true)
    const capture = this.currentCapture(sample.pointerId, true)
    if (!capture) return

    // Built-in touch-scroll slop handoff when an un-prevented press inside a ScrollView drags along the scroll axis.
    const ts = capture.touchScroll
    if (ts && !capture.downPrevented) {
      if (!this.isTouchScrollActive) {
        const dxTotal = sample.point.x - capture.origin.x
        const dyTotal = sample.point.y - capture.origin.y
        if (ts.entry.scrollAxis && ts.entry.allowed() && exceedsScrollSlop(ts.entry.scrollAxis, dxTotal, dyTotal)) {
          const step = stepPointerCapture(this.captureState, { type: "handoff-touch-scroll", pointerId: sample.pointerId })
          if (!step.accepted) return
          this.captureState = step.state
          ts.lastPoint = sample.point
          this.runEffects(step.effects, capture, timestamp, sample.state)
          capture.handler = undefined
          if (this.capture !== capture) return
          ts.entry.scrollBy?.(-dxTotal, -dyTotal)
          sample.preventDefault?.()
          return
        }
      } else {
        if (!ts.entry.allowed()) {
          this.cancel(sample.pointerId)
          return
        }
        const dx = sample.point.x - ts.lastPoint.x
        const dy = sample.point.y - ts.lastPoint.y
        ts.lastPoint = sample.point
        ts.entry.scrollBy?.(-dx, -dy)
        sample.preventDefault?.()
        return
      }
    }

    this.advanceCapture(capture, sample, timestamp, sample.point, sample.pressure ?? (sample.state.buttons ? 0.5 : 0), true)
    this.deliver(capture, "move", sample.preventDefault)
  }

  /** Feed an earlier coalesced position into drag recognition and velocity tracking without dispatching another move. */
  trackMovement(pointerId: number, point: Point, timestamp?: number): void {
    const capture = this.capture
    if (capture?.pointerId !== pointerId) return
    if (timestamp !== undefined) capture.velocity.addSample(point.x, point.y, timestamp)
    if (!capture.start) return
    const dx = point.x - capture.start.x
    const dy = point.y - capture.start.y
    if (dx * dx + dy * dy >= capture.dragThresholdSq) capture.start = undefined
  }

  up(sample: PointerSample, button: PointerButton): void {
    if (this.isDisposed) return
    const { pointerId, point, state } = sample
    const timestamp = sample.timestamp ?? monotonicNow()

    if (this.touchPoints.has(pointerId)) {
      this.touchPoints.set(pointerId, { point, timestamp, state })
      const touchStep = stepPointerCapture(this.captureState, { type: "end-touch-finger", pointerId, phase: "end" })
      if (touchStep.accepted) {
        this.captureState = touchStep.state
        this.runEffects(touchStep.effects, undefined, timestamp, state)
        this.touchPoints.delete(pointerId)
        return
      }
      this.touchPoints.delete(pointerId)
    }

    if (this.capture && this.capture.pointerId !== pointerId) return
    const capture = this.capture?.button === button ? this.currentCapture(pointerId, true) : undefined
    this.hoverPoint = sample.hover === false ? undefined : point
    this.lastHoverState = state
    if (!capture) {
      this.updateHover(state)
      return
    }

    if (this.isTouchScrollActive) {
      this.releaseSingle(capture)
      this.updateHover(state)
      return
    }

    const movedOnRelease = point.x !== capture.point.x || point.y !== capture.point.y
    this.advanceCapture(capture, sample, timestamp, point, sample.pressure ?? 0, movedOnRelease)
    this.releaseSingle(capture)
    this.updateHover(state)

    const target = capture.target
    if (!target || this.isDisposed) return
    const possibleClick = button === 0 && (!capture.handler || capture.start !== undefined)
    const hit = possibleClick || capture.handler ? target.locate(point) : undefined
    let click = possibleClick && hit?.inside && this.surface.contains(point)
      ? target.prepareClick(point) : undefined
    if (click && this.scene.hitTest(point, "press", 0) !== target) click = undefined
    this.deliver(capture, "up", sample.preventDefault, hit)
    if (!this.isDisposed && click && target.allowed() && target.acceptsButton(0)) click(state)
  }

  cancel(pointerId?: number): void {
    const pending = this.pendingCapture
    if (pending && (pointerId === undefined || isPointerCaptured(pending.state, pointerId))) pending.cancelled = true
    const prevCapture = this.capture
    if (pointerId === undefined) {
      const step = stepPointerCapture(this.captureState, { type: "cancel-all" })
      this.captureState = step.state
      this.capture = undefined
      if (prevCapture) this.pendingHoverRefresh = true
      this.runEffects(step.effects, prevCapture)
      this.touchPoints.clear()
      return
    }

    const step = stepPointerCapture(this.captureState, { type: "cancel-pointer", pointerId })
    if (!step.accepted) {
      this.touchPoints.delete(pointerId)
      return
    }
    this.captureState = step.state
    if (prevCapture && prevCapture.pointerId === pointerId) {
      this.capture = undefined
      this.pendingHoverRefresh = true
    }
    this.runEffects(step.effects, prevCapture)
    this.touchPoints.delete(pointerId)
  }

  leave(): void {
    this.hoverPoint = undefined
    this.updateHover()
  }

  removeTarget(target: PointerTarget): void {
    if (this.capture?.target === target) this.cancel(this.capture.pointerId)
  }

  reconcile(hitTestChanged: boolean, point = this.hoverPoint): void {
    if (this.isDisposed) return
    const hadCapture = Boolean(this.capture)
    if (this.capture) this.currentCapture(this.capture.pointerId)
    const captureEnded = (hadCapture && !this.capture) || this.pendingHoverRefresh
    this.pendingHoverRefresh = false
    if (hitTestChanged || captureEnded) {
      this.hoverPoint = point
      this.updateHover(this.lastHoverState)
    } else if (this.hovered && !this.hovered.allowed()) {
      this.setHovered(undefined, undefined)
    }
  }

  dispose(): void {
    const prevCapture = this.capture
    const step = stepPointerCapture(this.captureState, { type: "dispose" })
    this.captureState = step.state
    this.capture = undefined
    try {
      this.runEffects(step.effects, prevCapture)
      this.touchPoints.clear()
      this.touchPairSession.dispose()
    } finally {
      this.leave()
    }
  }

  private currentCapture(pointerId: number, refreshHandler = false): Capture | undefined {
    const capture = this.capture
    if (!capture || capture.pointerId !== pointerId) return
    if (capture.touchScroll && this.isTouchScrollActive) {
      if (capture.touchScroll.entry.allowed()) return capture
      this.cancel(pointerId)
      return undefined
    }
    const { target, button, handler } = capture
    if (target?.allowed()) {
      const next = target.pointerHandler(button)
      if (next || (!handler && target.acceptsButton(button))) {
        if (next && refreshHandler) capture.handler = next
        return capture
      }
    }
    this.cancel(pointerId)
    return undefined
  }

  private releaseSingle(capture: Capture): void {
    const step = stepPointerCapture(this.captureState, { type: "end-single", pointerId: capture.pointerId, button: capture.button })
    this.captureState = step.state
    this.capture = undefined
    this.pendingHoverRefresh = true
    capture.target?.setPressed?.(false)
    this.runEffects(step.effects, undefined)
  }

  private advanceCapture(
    capture: Capture, sample: PointerSample, timestamp: number, point: Point, pressure: number, trackPoint: boolean,
  ): void {
    if (sample.coalesced) {
      for (const earlier of sample.coalesced) this.trackMovement(capture.pointerId, earlier.point, earlier.timestamp)
    }
    this.trackMovement(capture.pointerId, point, trackPoint ? timestamp : undefined)
    capture.lastPoint = capture.point
    capture.point = point
    capture.timestamp = timestamp
    capture.pressure = pressure
    capture.tiltX = sample.tiltX ?? capture.tiltX
    capture.tiltY = sample.tiltY ?? capture.tiltY
    capture.state = sample.state
  }

  private deliver(
    capture: Capture, type: PointerInputEvent["type"], preventDefault?: () => void,
    hit = capture.handler && capture.target ? capture.target.locate(capture.point) : undefined,
  ): void {
    const {
      handler, point, lastPoint, origin, state, button, pointerId, pointerType, isPrimary,
      timestamp, pressure, tiltX, tiltY, start, velocity,
    } = capture
    if (!handler || !hit) return
    const v = type === "down" || type === "cancel" ? { x: 0, y: 0 } : velocity.velocity(timestamp)
    handler({
      ...hit, ...state, type, button, pointerId, pointerType, isPrimary, timestamp, pressure, tiltX, tiltY,
      canvasPosition: point,
      inside: type !== "cancel" && hit.inside && this.surface.contains(point),
      dragThresholdReached: start === undefined,
      translation: { x: point.x - origin.x, y: point.y - origin.y },
      delta: type === "down" || type === "cancel" ? { x: 0, y: 0 } : { x: point.x - lastPoint.x, y: point.y - lastPoint.y },
      velocity: v,
      preventDefault: preventDefault ?? ignoreDefault,
    })
  }

  private updateHover(state?: PointerState, emitMove = false): void {
    this.pendingHoverRefresh = false
    const point = this.hoverPoint && this.surface.contains(this.hoverPoint) ? this.hoverPoint : undefined
    const captured = this.capture?.target
    const target = this.scene.resolveHover
      ? this.scene.resolveHover(point, state, captured, emitMove)
      : (!point ? undefined : captured ? (captured.locate(point).inside ? captured : undefined) : this.scene.hitTest(point, "hover"))
    if (!point) {
      this.setHovered(undefined, undefined)
      return
    }
    const cursor = target?.cursorAt?.(point) ??
      (target && !captured && !target.acceptsButton(0) && !target.acceptsButton(1)
        ? this.scene.hitTest(point, "press", 0)?.cursorAt?.(point) : undefined)
    this.setHovered(target, cursor)
  }

  private setHovered(target: PointerTarget | undefined, cursor: PointerCursor | undefined): void {
    this.hovered = target
    if (cursor === this.cursor) return
    this.cursor = cursor
    this.surface.setCursor?.(cursor)
  }
}

const ignoreDefault = () => {}
