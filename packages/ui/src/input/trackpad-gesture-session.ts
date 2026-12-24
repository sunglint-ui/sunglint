import type { Point, Size } from "../runtime/views"
import { cancelTimeout, scheduleTimeout, type TimerHandle } from "./clock"
import type { GestureStreamPhase, PointerState } from "./events"
import type { InteractGestureEvent } from "./interact"
import type { HitPathEntry } from "./interaction"
import { VelocityTracker } from "./velocity-tracker"

const SYNTHETIC_PINCH_TIMEOUT_MS = 140

export interface TrackpadGestureSample {
  readonly kind: "pinch" | "rotate" | "smartMagnify"
  readonly point: Point
  readonly delta: number
  readonly phase: GestureStreamPhase
  readonly timestamp: number
  readonly state: PointerState
  readonly source?: "trackpad" | "wheel"
}

interface ActiveChannel {
  readonly entry: HitPathEntry
  readonly source: "trackpad" | "touch" | "wheel"
  readonly velocity: VelocityTracker
  value: number
  focalPoint: Point
  lastTimestamp: number
  lastState: PointerState
}

function locateEntry(entry: HitPathEntry, focalPoint: Point): { position: Point; size: Size } {
  const hit = entry.locate?.(focalPoint)
  if (hit) return { position: hit.position, size: hit.size }
  return {
    position: focalPoint,
    size: { width: entry.node.bounds.width, height: entry.node.bounds.height },
  }
}

function findGestureEntry(path: readonly HitPathEntry[]): HitPathEntry | undefined {
  for (const entry of path) {
    if (entry.dispatchGesture && entry.allowed()) return entry
  }
  return undefined
}

class GestureChannel {
  active?: ActiveChannel

  constructor(
    private readonly kind: "pinch" | "rotate",
    private readonly initialValue: number,
  ) {}

  private emit(active: ActiveChannel, phase: "start" | "change" | "end" | "cancel", delta: number): void {
    const dispatch = active.entry.dispatchGesture
    if (!dispatch) return
    const { position, size } = locateEntry(active.entry, active.focalPoint)
    const vel = phase === "cancel" ? 0 : active.velocity.velocity(active.lastTimestamp).x
    const event: InteractGestureEvent = {
      kind: this.kind,
      phase,
      source: active.source,
      timestamp: active.lastTimestamp,
      scale: this.kind === "pinch" ? active.value : 1,
      deltaScale: this.kind === "pinch" ? delta : 0,
      rotation: this.kind === "rotate" ? active.value : 0,
      deltaRotation: this.kind === "rotate" ? delta : 0,
      velocity: vel,
      position,
      focalPoint: active.focalPoint,
      size,
      altKey: active.lastState.altKey,
      ctrlKey: active.lastState.ctrlKey,
      metaKey: active.lastState.metaKey,
      shiftKey: active.lastState.shiftKey,
    }
    dispatch(event)
  }

  start(
    entry: HitPathEntry,
    source: "trackpad" | "touch" | "wheel",
    focalPoint: Point,
    timestamp: number,
    state: PointerState,
  ): void {
    const velocity = new VelocityTracker()
    velocity.addSample(this.initialValue, 0, timestamp)
    const active: ActiveChannel = {
      entry,
      source,
      velocity,
      value: this.initialValue,
      focalPoint,
      lastTimestamp: timestamp,
      lastState: state,
    }
    this.active = active
    this.emit(active, "start", this.kind === "pinch" ? 1 : 0)
  }

  step(value: number, delta: number, focalPoint: Point, timestamp: number, state: PointerState): void {
    const active = this.active!
    active.value = value
    active.focalPoint = focalPoint
    active.lastTimestamp = timestamp
    active.lastState = state
    active.velocity.addSample(value, 0, timestamp)
    this.emit(active, "change", delta)
  }

  finish(phase: "end" | "cancel", focalPoint: Point, timestamp: number, state: PointerState): void {
    const active = this.active
    if (!active) return
    this.active = undefined
    active.focalPoint = focalPoint
    active.lastTimestamp = timestamp
    active.lastState = state
    this.emit(active, phase, this.kind === "pinch" ? 1 : 0)
  }

  dispose(): void {
    const a = this.active
    if (a) this.finish("cancel", a.focalPoint, a.lastTimestamp, a.lastState)
  }
}

/**
 * Coordinates desktop trackpad gestures (magnify / rotate / Ctrl+Wheel pinch) as well as
 * two-finger touchscreen pinch & rotate streams, routing strictly to views subscribed to `"gesture"`.
 */
export class TrackpadGestureSession {
  private readonly pinch = new GestureChannel("pinch", 1)
  private readonly rotate = new GestureChannel("rotate", 0)
  private syntheticPinchTimer?: TimerHandle

  handle(sample: TrackpadGestureSample, hitPath: () => readonly HitPathEntry[]): boolean {
    if (sample.kind === "smartMagnify") {
      const candidate = findGestureEntry(hitPath())
      if (!candidate?.dispatchGesture) return false
      const { position, size } = locateEntry(candidate, sample.point)
      candidate.dispatchGesture({
        kind: "smartMagnify",
        phase: sample.phase === "cancelled" ? "cancel" : "end",
        source: sample.source ?? "trackpad",
        timestamp: sample.timestamp,
        scale: 1,
        deltaScale: 0,
        rotation: 0,
        deltaRotation: 0,
        velocity: 0,
        position,
        focalPoint: sample.point,
        size,
        altKey: sample.state.altKey,
        ctrlKey: sample.state.ctrlKey,
        metaKey: sample.state.metaKey,
        shiftKey: sample.state.shiftKey,
      })
      return true
    }

    const isPinch = sample.kind === "pinch"
    const channel = isPinch ? this.pinch : this.rotate
    const source = isPinch ? (sample.source ?? "trackpad") : "trackpad"
    const isSynthetic = isPinch && source === "wheel"
    const stepDelta = () => {
      const active = channel.active!
      if (isPinch) {
        const factor = Math.max(0.1, 1 + sample.delta)
        channel.step(Math.max(0.01, active.value * factor), factor, sample.point, sample.timestamp, sample.state)
      } else {
        channel.step(active.value + sample.delta, sample.delta, sample.point, sample.timestamp, sample.state)
      }
    }

    if (sample.phase === "began" || (!channel.active && sample.phase === "changed")) {
      if (isPinch) this.clearSyntheticPinchTimer()
      if (channel.active) channel.finish("cancel", sample.point, sample.timestamp, sample.state)
      const entry = findGestureEntry(hitPath())
      if (!entry) return false
      channel.start(entry, source, sample.point, sample.timestamp, sample.state)
      if (sample.delta !== 0 && channel.active) stepDelta()
      if (isSynthetic) this.armSyntheticPinchEnd(sample.point, sample.timestamp, sample.state)
      return true
    }
    const active = channel.active
    if (!active) return false
    if (sample.phase === "ended" || sample.phase === "cancelled") {
      if (isPinch) this.clearSyntheticPinchTimer()
      channel.finish(sample.phase === "cancelled" ? "cancel" : "end", sample.point, sample.timestamp, sample.state)
      return true
    }
    if (!active.entry.allowed()) {
      if (isPinch) this.clearSyntheticPinchTimer()
      channel.finish("cancel", sample.point, sample.timestamp, sample.state)
      return false
    }
    stepDelta()
    if (isSynthetic) this.armSyntheticPinchEnd(sample.point, sample.timestamp, sample.state)
    return true
  }

  beginTouchPair(
    focalPoint: Point, timestamp: number, state: PointerState, path: readonly HitPathEntry[],
    acquire?: () => boolean,
  ): boolean {
    const entry = findGestureEntry(path)
    if (!entry || (acquire && !acquire())) return false
    this.pinch.start(entry, "touch", focalPoint, timestamp, state)
    // The first start callback may already have cancelled or disposed both channels.
    if (this.pinch.active?.entry !== entry) return false
    this.rotate.start(entry, "touch", focalPoint, timestamp, state)
    return this.rotate.active?.entry === entry
  }

  updateTouchPair(scale: number, rotation: number, focalPoint: Point, timestamp: number, state: PointerState): void {
    this.stepTouchChannel(this.pinch, scale, prev => (prev > 0 ? scale / prev : 1), focalPoint, timestamp, state)
    this.stepTouchChannel(this.rotate, rotation, prev => rotation - prev, focalPoint, timestamp, state)
  }

  private stepTouchChannel(
    channel: GestureChannel, value: number, delta: (prev: number) => number,
    focalPoint: Point, timestamp: number, state: PointerState,
  ): void {
    const active = channel.active
    if (active?.source !== "touch") return
    if (!active.entry.allowed()) channel.finish("cancel", focalPoint, timestamp, state)
    else if (Math.abs(value - active.value) > 1e-5) channel.step(value, delta(active.value), focalPoint, timestamp, state)
  }

  endTouchPair(phase: "end" | "cancel", focalPoint: Point, timestamp: number, state: PointerState): void {
    if (this.pinch.active?.source === "touch") this.pinch.finish(phase, focalPoint, timestamp, state)
    if (this.rotate.active?.source === "touch") this.rotate.finish(phase, focalPoint, timestamp, state)
  }

  dispose(): void {
    this.clearSyntheticPinchTimer()
    this.pinch.dispose()
    this.rotate.dispose()
  }

  private clearSyntheticPinchTimer(): void {
    if (this.syntheticPinchTimer !== undefined) {
      cancelTimeout(this.syntheticPinchTimer)
      this.syntheticPinchTimer = undefined
    }
  }

  private armSyntheticPinchEnd(point: Point, timestamp: number, state: PointerState): void {
    this.clearSyntheticPinchTimer()
    this.syntheticPinchTimer = scheduleTimeout(() => {
      this.syntheticPinchTimer = undefined
      if (this.pinch.active?.source === "wheel") {
        this.pinch.finish("end", point, timestamp + SYNTHETIC_PINCH_TIMEOUT_MS, state)
      }
    }, SYNTHETIC_PINCH_TIMEOUT_MS)
  }
}
