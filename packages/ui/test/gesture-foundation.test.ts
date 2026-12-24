import { describe, expect, test } from "bun:test"
import {
  Col, Rect, Layers, createAnimatedValue, createSignal, projectValue, rubberBand, spring,
  type PointerInputEvent, type WheelInputEvent,
} from "../src"
import { VelocityTracker } from "../src/input/velocity-tracker"
import { readPointerState } from "../src/host"
import { createPointerScene } from "./harness"

const createHeadless = (width = 200, height = 200) => createPointerScene(width, height)

describe("VelocityTracker", () => {
  test("estimates constant velocity in units per second", () => {
    const tracker = new VelocityTracker()
    tracker.addSample(0, 0, 100)
    tracker.addSample(20, -10, 120)
    tracker.addSample(40, -20, 140)
    tracker.addSample(60, -30, 160)
    const v = tracker.velocity(160)
    expect(v.x).toBeCloseTo(1000, 1)
    expect(v.y).toBeCloseTo(-500, 1)
  })

  test("zeros velocity after a pause longer than 40ms before release", () => {
    const tracker = new VelocityTracker()
    tracker.addSample(0, 0, 100)
    tracker.addSample(50, 0, 120)
    tracker.addSample(100, 0, 140)
    // User holds still for 60ms before releasing.
    expect(tracker.velocity(200)).toEqual({ x: 0, y: 0 })
    // Also truncates pre-pause motion if a small jitter happens after the pause.
    tracker.addSample(100, 0, 200)
    expect(tracker.velocity(200)).toEqual({ x: 0, y: 0 })
  })

  test("handles coalesced identical timestamps and clamps extreme spikes", () => {
    const tracker = new VelocityTracker()
    tracker.addSample(0, 0, 10)
    tracker.addSample(5, 0, 10) // same timestamp overwrites latest
    tracker.addSample(500, 0, 11) // 495px in 1ms -> clamped to 8000
    expect(tracker.velocity(11).x).toBe(8000)
  })
})

describe("PointerSession Phase 1 extensions", () => {
  test("computes translation, delta, velocity, coalesced samples, and touch vs mouse thresholds", () => {
    const app = createHeadless()
    const events: PointerInputEvent[] = []
    try {
      app.scene.update(() => Rect({
        width: 200, height: 200,
        interact: t => [
          t.on("pointerdown", e => events.push(e)),
          t.on("pointermove", e => events.push(e)),
          t.on("pointerup", e => events.push(e)),
        ],
      }))
      app.tick(0)

      // Mouse drag: 5px crosses 4px threshold and tracks coalesced velocity.
      app.session.down({
        pointerId: 1, pointerType: "mouse", timestamp: 100,
        point: { x: 10, y: 10 }, state: readPointerState({ buttons: 1 }),
      }, 0)
      app.session.move({
        pointerId: 1, pointerType: "mouse", timestamp: 120,
        coalesced: [{ point: { x: 20, y: 10 }, timestamp: 110 }],
        point: { x: 30, y: 10 }, state: readPointerState({ buttons: 1 }),
      })
      app.session.up({
        pointerId: 1, pointerType: "mouse", timestamp: 125,
        point: { x: 30, y: 10 }, state: readPointerState({ buttons: 0 }),
      }, 0)

      expect(events.map(e => e.type)).toEqual(["down", "move", "up"])
      expect(events[0].pointerType).toBe("mouse")
      expect(events[0].translation).toEqual({ x: 0, y: 0 })
      expect(events[1].dragThresholdReached).toBe(true)
      expect(events[1].translation).toEqual({ x: 20, y: 0 })
      expect(events[1].delta).toEqual({ x: 20, y: 0 })
      expect(events[1].velocity.x).toBeCloseTo(1000, 0)
      // Releasing 5ms later without moving preserves the gesture fling velocity.
      expect(events[2].velocity.x).toBeCloseTo(1000, 0)

      // Touch drag: 6px does NOT cross the 8px touch slop, 9px does.
      events.length = 0
      app.session.down({
        pointerId: 2, pointerType: "touch", hover: false, timestamp: 300,
        point: { x: 50, y: 50 }, state: readPointerState({ buttons: 1 }),
      }, 0)
      app.session.move({
        pointerId: 2, pointerType: "touch", hover: false, timestamp: 316,
        point: { x: 56, y: 50 }, state: readPointerState({ buttons: 1 }),
      })
      expect(events[1].pointerType).toBe("touch")
      expect(events[1].dragThresholdReached).toBe(false)
      app.session.move({
        pointerId: 2, pointerType: "touch", hover: false, timestamp: 332,
        point: { x: 59, y: 50 }, state: readPointerState({ buttons: 1 }),
      })
      expect(events[2].dragThresholdReached).toBe(true)
      app.session.up({
        pointerId: 2, pointerType: "touch", hover: false, timestamp: 340,
        point: { x: 59, y: 50 }, state: readPointerState({ buttons: 0 }),
      }, 0)
    } finally {
      app.dispose()
    }
  })

  test("accepts side mouse buttons (3 and 4) when declared in pointerdown subscription options", () => {
    const app = createHeadless()
    const seen: number[] = []
    try {
      app.scene.update(() => Rect({
        width: 100, height: 100,
        interact: t => t.on("pointerdown", e => { seen.push(e.button) }, { buttons: [0, 3, 4] }),
      }))
      app.tick(0)
      app.session.down({ pointerId: 1, point: { x: 20, y: 20 }, state: readPointerState({ buttons: 8 }) }, 3)
      app.session.up({ pointerId: 1, point: { x: 20, y: 20 }, state: readPointerState({ buttons: 0 }) }, 3)
      app.session.down({ pointerId: 1, point: { x: 20, y: 20 }, state: readPointerState({ buttons: 16 }) }, 4)
      app.session.up({ pointerId: 1, point: { x: 20, y: 20 }, state: readPointerState({ buttons: 0 }) }, 4)
      expect(seen).toEqual([3, 4])
    } finally {
      app.dispose()
    }
  })
})

describe("AnimatedValue physics handoff", () => {
  test("peek, velocity, stop, and spring initialVelocity hand off seamlessly", () => {
    const app = createHeadless()
    const x = createAnimatedValue(0)
    try {
      app.scene.update(() => Rect({ width: 50, height: 50, transform: { translateX: x } }))
      app.tick(0)

      // Launch spring from 0 toward 0 with a strong +1500 px/s flick impulse.
      x.animateTo(0, spring({ responseMs: 300, dampingRatio: 0.85, initialVelocity: 1500 }))
      app.tick(0)
      app.tick(50)
      expect(x.peek()).toBeGreaterThan(20)
      expect(x.velocity()).not.toBe(0)

      // Interrupt mid-flight: stop freezes at sampled value and returns live snapshot.
      const snap = x.stop()
      expect(snap.value).toBeCloseTo(x.peek(), 6)
      expect(Math.abs(snap.velocity)).toBeGreaterThan(0)
      expect(x.velocity()).toBe(0)
      const frozen = x.peek()
      app.tick(150)
      expect(x.peek()).toBe(frozen)
    } finally {
      app.dispose()
    }
  })

  test("decay coasts to projectValue and respects clamp bounds", async () => {
    const app = createHeadless()
    const x = createAnimatedValue(10)
    try {
      app.scene.update(() => Rect({ width: 50, height: 50, transform: { translateX: x } }))
      app.tick(0)

      const expected = projectValue(10, 1000, 0.995)
      expect(expected).toBeGreaterThan(200)

      x.decay({ velocity: 1000, deceleration: 0.995 })
      app.tick(0)
      app.tick(50)
      expect(x.peek()).toBeGreaterThan(10)
      expect(x.velocity()).toBeGreaterThan(0)
      expect(x.velocity()).toBeLessThan(1000)

      // Clamped decay stops cleanly at the bound.
      x.set(10)
      app.tick(100)
      const playback = x.decay({ velocity: 1000, deceleration: 0.995, clamp: [0, 80] })
      app.tick(100)
      app.tick(600)
      expect(x.peek()).toBe(80)
      expect(x.velocity()).toBe(0)
      expect(await playback.finished).toBe("finished")
      expect(x.state.get()).toBe("finished")
    } finally {
      app.dispose()
    }
  })

  test("rubberBand resists displacement monotonically and stays bounded", () => {
    expect(rubberBand(0, 200)).toBe(0)
    const small = rubberBand(20, 200)
    const large = rubberBand(400, 200)
    expect(small).toBeGreaterThan(0)
    expect(small).toBeLessThan(20)
    expect(large).toBeGreaterThan(small)
    expect(large).toBeLessThan(200)
    expect(rubberBand(-100, 200)).toBeCloseTo(-rubberBand(100, 200), 6)
  })
})

describe("pointerEvents hit-test control and wheel phase passthrough", () => {
  test("pointerEvents='none' passes clicks through to underlying stacked card reactively", () => {
    const app = createHeadless()
    const [dismissing, setDismissing] = createSignal(false)
    const clicks: string[] = []
    try {
      app.scene.update(() => Layers({
        width: 200, height: 200,
        children: [
          Rect({ width: 160, height: 160, onClick: () => clicks.push("bottom") }),
          Col({
            width: 160, height: 160,
            pointerEvents: () => dismissing() ? "none" : "auto",
            children: Rect({ width: 160, height: 160, onClick: () => clicks.push("top") }),
          }),
        ],
      }))
      app.tick(0)

      const clickAt = (x: number, y: number) => {
        app.session.down({ pointerId: 1, point: { x, y }, state: readPointerState({ buttons: 1 }) }, 0)
        app.session.up({ pointerId: 1, point: { x, y }, state: readPointerState({ buttons: 0 }) }, 0)
      }

      clickAt(100, 100)
      expect(clicks).toEqual(["top"])

      // Flipping dismissing immediately lets clicks pass through to the card underneath.
      setDismissing(true)
      clickAt(100, 100)
      expect(clicks).toEqual(["top", "bottom"])

      setDismissing(false)
      clickAt(100, 100)
      expect(clicks).toEqual(["top", "bottom", "top"])
    } finally {
      app.dispose()
    }
  })

  test("pointerEvents='box-none' skips container itself while allowing child hits", () => {
    const app = createHeadless()
    const clicks: string[] = []
    try {
      app.scene.update(() => Layers({
        width: 200, height: 200, alignment: "topStart",
        children: [
          Rect({ width: 200, height: 200, onClick: () => clicks.push("backdrop") }),
          Col({
            width: 200, height: 200,
            pointerEvents: "box-none",
            onClick: () => clicks.push("wrapper"),
            children: Rect({ width: 80, height: 80, onClick: () => clicks.push("button") }),
          }),
        ],
      }))
      app.tick(0)

      const clickAt = (x: number, y: number) => {
        app.session.down({ pointerId: 1, point: { x, y }, state: readPointerState({ buttons: 1 }) }, 0)
        app.session.up({ pointerId: 1, point: { x, y }, state: readPointerState({ buttons: 0 }) }, 0)
      }

      // Clicking outside the child button falls through the box-none wrapper to the backdrop.
      clickAt(150, 150)
      expect(clicks).toEqual(["backdrop"])

      // Clicking on the child button hits the button (and bubbles click normally).
      clickAt(40, 40)
      expect(clicks).toEqual(["backdrop", "button", "wrapper"])
    } finally {
      app.dispose()
    }
  })

  test("wheel delivers zero-delta phase boundaries and trackpad metadata to onWheel", () => {
    const app = createHeadless()
    const received: WheelInputEvent[] = []
    try {
      app.scene.update(() => Rect({
        width: 200, height: 200,
        onWheel(event) {
          received.push(event)
          return { x: event.deltaX, y: event.deltaY }
        },
      }))
      app.tick(0)

      app.interaction.scroll({ x: 50, y: 50 }, { x: 0, y: 0 }, "pixel", readPointerState({}), {
        timestamp: 100, precise: true, inverted: true, phase: "began",
      })
      app.interaction.scroll({ x: 50, y: 50 }, { x: -18, y: 0 }, "pixel", readPointerState({}), {
        timestamp: 116, precise: true, inverted: true, phase: "changed",
      })
      app.interaction.scroll({ x: 50, y: 50 }, { x: 0, y: 0 }, "pixel", readPointerState({}), {
        timestamp: 132, precise: true, inverted: true, phase: "ended",
      })

      expect(received.map(e => [e.phase, e.deltaX, e.precise, e.inverted, e.timestamp])).toEqual([
        ["began", 0, true, true, 100],
        ["changed", -18, true, true, 116],
        ["ended", 0, true, true, 132],
      ])
    } finally {
      app.dispose()
    }
  })
})
