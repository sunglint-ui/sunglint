import { describe, expect, test } from "bun:test"
import {
  Col, Rect, interact, type InteractGestureEvent,
} from "../src"
import { readPointerState } from "../src/host"
import { createPointerScene } from "./harness"

const createHeadless = (width = 300, height = 300) => createPointerScene(width, height)

describe("Trackpad pinch/rotate and multi-pointer touch on interact('gesture')", () => {
  test("desktop trackpad magnify and rotate events stream to interact gesture subscribers", () => {
    const app = createHeadless()
    const pinches: InteractGestureEvent[] = []
    const rotates: InteractGestureEvent[] = []
    try {
      app.scene.update(() => Rect({
        width: 240, height: 240,
        interact: t => t.on("gesture", e => {
          if (e.kind === "pinch") pinches.push(e)
          else if (e.kind === "rotate") rotates.push(e)
        }),
      }))
      app.tick(0)

      const pt = { x: 100, y: 100 }
      const st = readPointerState({})

      expect(app.interaction.trackpadGesture!({
        kind: "pinch", point: pt, delta: 0, phase: "began", timestamp: 10, state: st,
      })).toBe(true)
      app.interaction.trackpadGesture!({ kind: "pinch", point: pt, delta: 0.2, phase: "changed", timestamp: 26, state: st })
      app.interaction.trackpadGesture!({ kind: "pinch", point: pt, delta: 0.25, phase: "changed", timestamp: 42, state: st })
      app.interaction.trackpadGesture!({ kind: "pinch", point: pt, delta: 0, phase: "ended", timestamp: 50, state: st })

      expect(pinches.map(e => e.phase)).toEqual(["start", "change", "change", "end"])
      expect(pinches[2].scale).toBeCloseTo(1.5, 5)
      expect(pinches[2].velocity).toBeGreaterThan(0)

      expect(app.interaction.trackpadGesture!({
        kind: "rotate", point: pt, delta: 0, phase: "began", timestamp: 100, state: st,
      })).toBe(true)
      app.interaction.trackpadGesture!({ kind: "rotate", point: pt, delta: 0.3, phase: "changed", timestamp: 116, state: st })
      app.interaction.trackpadGesture!({ kind: "rotate", point: pt, delta: 0.2, phase: "changed", timestamp: 132, state: st })
      app.interaction.trackpadGesture!({ kind: "rotate", point: pt, delta: 0, phase: "ended", timestamp: 140, state: st })

      expect(rotates.map(e => e.phase)).toEqual(["start", "change", "change", "end"])
      expect(rotates[2].rotation).toBeCloseTo(0.5, 5)
    } finally {
      app.dispose()
    }
  })

  test("Ctrl+Wheel maps to pinch gesture when subscribed to gesture and falls back to onWheel otherwise", () => {
    const app = createHeadless()
    const scales: number[] = []
    let wheelCalls = 0
    try {
      app.scene.update(() => Col({
        width: 200, height: 200,
        interact: interact(t => t.on("gesture", e => {
          if (e.kind === "pinch" && e.phase === "change") scales.push(e.scale)
        })),
        onWheel() { wheelCalls++; return 1 },
        children: Rect({ width: 200, height: 200 }),
      }))
      app.tick(0)

      const consumed = app.interaction.scroll({ x: 80, y: 80 }, { x: 0, y: -25 }, "pixel", readPointerState({ ctrlKey: true }), {
        timestamp: 20, precise: true,
      })
      expect(consumed).toBe(true)
      expect(scales.length).toBe(1)
      expect(scales[0]).toBeCloseTo(1.25, 5)
      expect(wheelCalls).toBe(0)
    } finally {
      app.dispose()
    }
  })

  test("two-finger touch drives pinch and rotate simultaneously and cancels single-finger pointer capture", () => {
    const app = createHeadless()
    let pointerCancelled = false
    const scales: number[] = []
    const rotations: number[] = []
    try {
      app.scene.update(() => Rect({
        width: 260, height: 260,
        interact: t => [
          t.on("pointerdown", e => {
            e.preventDefault()
            const offCancel = t.on("pointercancel", () => {
              pointerCancelled = true
              offCancel()
            })
          }),
          t.on("gesture", e => {
            if (e.phase !== "change") return
            if (e.kind === "pinch") scales.push(e.scale)
            else if (e.kind === "rotate") rotations.push(e.rotation)
          }),
        ],
      }))
      app.tick(0)

      // Finger 1 starts dragging.
      app.session.down({
        pointerId: 10, pointerType: "touch", hover: false, timestamp: 10,
        point: { x: 100, y: 120 }, state: readPointerState({ buttons: 1 }),
      }, 0)
      app.session.move({
        pointerId: 10, pointerType: "touch", hover: false, timestamp: 20,
        point: { x: 112, y: 120 }, state: readPointerState({ buttons: 1 }),
      })

      // Finger 2 lands 40px to the right -> upgrades cleanly to two-finger pinch & rotate and cancels single-finger capture.
      app.session.down({
        pointerId: 11, pointerType: "touch", isPrimary: false, hover: false, timestamp: 30,
        point: { x: 152, y: 120 }, state: readPointerState({ buttons: 1 }),
      }, 0)
      expect(pointerCancelled).toBe(true)

      // Spread to 80px distance (2x scale) and rotate 90deg clockwise (finger 2 moves below finger 1).
      app.session.move({
        pointerId: 11, pointerType: "touch", isPrimary: false, hover: false, timestamp: 46,
        point: { x: 112, y: 200 }, state: readPointerState({ buttons: 1 }),
      })
      expect(scales.at(-1)).toBeCloseTo(2.0, 4)
      expect(rotations.at(-1)).toBeCloseTo(Math.PI / 2, 4)

      app.session.up({
        pointerId: 11, pointerType: "touch", isPrimary: false, hover: false, timestamp: 60,
        point: { x: 112, y: 200 }, state: readPointerState({ buttons: 0 }),
      }, 0)
    } finally {
      app.dispose()
    }
  })
})
