import { describe, expect, test } from "bun:test"
import {
  composeInteract,
  connectInteract,
  createRoot,
  interact,
  type InteractionEventMap,
  type InteractionEventType,
  type InteractionTarget,
  type PointerInputEvent,
} from "@sunglint/ui"
import {
  createPressable,
  createSpringTicker,
  createTrack,
  type ClockAdapter,
} from "../src/fsm"
import { usePressable } from "../src/interact-hooks"

function createVirtualClock(): {
  readonly clock: ClockAdapter
  advance(ms: number): void
  readonly pendingTimeouts: number
  readonly activeTickerSize: number
} {
  let now = 0
  let nextId = 1
  const timers = new Map<number, { runAt: number; fn: () => void }>()
  const ticker = createSpringTicker({ now: () => now })

  return {
    clock: {
      now: () => now,
      setTimeout: (fn, delayMs) => {
        const id = nextId++
        timers.set(id, { runAt: now + Math.max(0, delayMs), fn })
        return id
      },
      clearTimeout: (handle) => {
        if (typeof handle === "number") timers.delete(handle)
      },
      ticker,
      reducedMotion: false,
    },
    advance(ms) {
      const end = now + Math.max(0, ms)
      while (now < end) {
        const step = Math.min(16, end - now)
        const nextNow = now + step
        for (const [id, entry] of [...timers.entries()]) {
          if (entry.runAt <= nextNow) {
            timers.delete(id)
            entry.fn()
          }
        }
        now = nextNow
        ticker.tick(step / 1000, now)
      }
    },
    get pendingTimeouts() {
      return timers.size
    },
    get activeTickerSize() {
      return ticker.size
    },
  }
}

function createMockTarget(width = 120, height = 36) {
  const subs = new Map<InteractionEventType, Set<(event: any) => void>>()
  let focused = false
  let cursor: string | undefined
  let aria: unknown

  const count = (type: InteractionEventType): number => subs.get(type)?.size ?? 0

  const dispatch = <K extends InteractionEventType>(type: K, event: InteractionEventMap[K]): void => {
    const list = subs.get(type)
    if (!list) return
    for (const fn of [...list]) fn(event)
  }

  const makePointer = (
    type: "down" | "move" | "up" | "cancel",
    x: number,
    y: number,
    originX = 0,
    originY = 0,
  ): PointerInputEvent => ({
    type,
    pointerId: 1,
    pointerType: "mouse",
    isPrimary: true,
    button: 0,
    buttons: type === "up" || type === "cancel" ? 0 : 1,
    timestamp: 0,
    pressure: type === "up" || type === "cancel" ? 0 : 0.5,
    tiltX: 0,
    tiltY: 0,
    inside: x >= 0 && x <= width && y >= 0 && y <= height,
    dragThresholdReached: Math.hypot(x - originX, y - originY) >= 4,
    position: { x, y },
    canvasPosition: { x, y },
    size: { width, height },
    translation: { x: x - originX, y: y - originY },
    delta: { x: 0, y: 0 },
    velocity: { x: 0, y: 0 },
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    preventDefault() {},
    stopPropagation() {},
  })

  const target: InteractionTarget = {
    on(type, listener) {
      let set = subs.get(type)
      if (!set) {
        set = new Set()
        subs.set(type, set)
      }
      set.add(listener as (event: any) => void)
      return () => {
        set!.delete(listener as (event: any) => void)
        if (set!.size === 0) subs.delete(type)
      }
    },
    focus() {
      focused = true
      return true
    },
    blur() {
      focused = false
    },
    bounds: () => ({ x: 0, y: 0, width, height }),
    setCursor: (c) => { cursor = c },
    setAria: (a) => { aria = a },
  }

  return {
    target,
    count,
    dispatch,
    makePointer,
    get focused() { return focused },
    get cursor() { return cursor },
    get aria() { return aria },
  }
}

describe("@sunglint/components/fsm interact bidirectional subscription invariants", () => {
  test("I1 SubMask Zero-Overhead: dormant pointermove/wheel/contextmenu & zero idle timers/springs", () => {
    const env = createVirtualClock()
    const host = createMockTarget()
    const phases: string[] = []
    let pressedCalls = 0

    const press = createPressable({
      clock: env.clock,
      onPress: () => { pressedCalls++ },
    })
    press.on("phase", (p) => phases.push(p))

    const disconnect = connectInteract(host.target, press)

    expect(host.count("pointermove")).toBe(0)
    expect(host.count("pointerup")).toBe(0)
    expect(host.count("wheel")).toBe(0)
    expect(host.count("contextmenu")).toBe(0)

    host.dispatch("pointerdown", host.makePointer("down", 10, 10, 10, 10))
    expect(host.count("pointermove")).toBe(1)
    expect(host.count("pointerup")).toBe(1)
    expect(env.pendingTimeouts).toBe(0)
    expect(env.activeTickerSize).toBe(0)

    host.dispatch("pointerup", host.makePointer("up", 12, 10, 10, 10))
    expect(pressedCalls).toBe(1)
    expect(host.count("pointermove")).toBe(0)
    expect(host.count("pointerup")).toBe(0)
    expect(phases).toEqual(["pressed", "idle"])

    const track = createTrack({ mode: "stops", stops: 2, clock: env.clock })
    const values: number[] = []
    track.on("value", (v) => values.push(v.progress))
    const offTrack = connectInteract(host.target, track)
    expect(host.count("wheel")).toBe(0)
    track.toggle()
    expect(values).toEqual([1])
    expect(env.activeTickerSize).toBe(0)

    offTrack()
    disconnect()
    expect(host.count("pointerdown")).toBe(0)
    expect(host.count("pointerenter")).toBe(0)
  })

  test("I2 Composition Orthogonality & I4 Native focusVisible Single-Truth", () => {
    const host = createMockTarget()
    const log: string[] = []

    const press = createPressable({
      onPress: (e) => log.push(`press:${e.source}`),
    })
    const focusLog: boolean[] = []
    press.on("focus", (f) => focusLog.push(f.focusVisible))

    const hoverTooltip = interact((t) => [
      t.on("pointerenter", () => log.push("tooltip:enter")),
      t.on("pointerleave", () => log.push("tooltip:leave")),
    ])
    const rovingKey = interact((t) =>
      t.on("keydown", (e) => {
        if (e.key === "ArrowRight") log.push("roving:right")
      }),
    )

    const composed = composeInteract(press, [hoverTooltip, rovingKey])
    const disposeAll = connectInteract(host.target, composed)

    host.dispatch("pointerenter", {
      altKey: false, ctrlKey: false, metaKey: false, shiftKey: false,
      buttons: 0, position: { x: 4, y: 4 }, canvasPosition: { x: 4, y: 4 }, size: { width: 120, height: 36 },
    })
    expect(press.snapshot().phase).toBe("hovered")
    expect(log).toContain("tooltip:enter")

    host.dispatch("focus", { focused: true, focusVisible: false })
    expect(press.snapshot().focused).toBe(true)
    expect(press.snapshot().focusVisible).toBe(false)

    host.dispatch("blur", { focused: false, focusVisible: false })
    host.dispatch("focus", { focused: true, focusVisible: true })
    expect(press.snapshot().focusVisible).toBe(true)
    expect(focusLog).toEqual([false, false, true])

    host.dispatch("keydown", {
      key: "ArrowRight", repeat: false, defaultPrevented: false,
      altKey: false, ctrlKey: false, metaKey: false, shiftKey: false,
      preventDefault() {},
    })
    host.dispatch("keydown", {
      key: "Enter", repeat: false, defaultPrevented: false,
      altKey: false, ctrlKey: false, metaKey: false, shiftKey: false,
      preventDefault() {},
    })
    expect(log).toEqual(["tooltip:enter", "roving:right", "press:keyboard"])

    disposeAll()
    expect(host.count("keydown")).toBe(0)
  })

  test("usePressable exposes lazy discrete (longPressed/extra) and continuous (holdProgress AnimatedValue) channels", () => {
    const env = createVirtualClock()
    createRoot((dispose) => {
      const press = usePressable({
        holdThresholdMs: 200,
        clock: env.clock,
        extra: { stage: "idle" },
        onDynamics: (d, fsm) => {
          fsm.updateExtra({ stage: d.holdProgress >= 1 ? "armed" : d.holdProgress > 0.4 ? "charging" : "idle" })
        },
      })

      const stage = press.extra<string>("stage")
      const holdAnim = press.holdProgress

      expect(press.longPressed()).toBe(false)
      expect(stage()).toBe("idle")
      expect(holdAnim.peek()).toBe(0)

      press.fsm.setPressed(true)
      env.advance(100)
      expect(press.longPressed()).toBe(false)
      expect(stage()).toBe("charging")
      expect(holdAnim.peek()).toBeGreaterThan(0.4)
      expect(holdAnim.peek()).toBeLessThan(1)

      env.advance(120)
      expect(press.longPressed()).toBe(true)
      expect(stage()).toBe("armed")
      expect(holdAnim.peek()).toBe(1)

      press.fsm.setPressed(false)
      env.advance(300)
      expect(press.longPressed()).toBe(false)
      expect(stage()).toBe("idle")
      expect(holdAnim.peek()).toBe(0)

      dispose()
    })
  })

  test("a pressable binding works in parts: destructured, passed on, or spread into another object", () => {
    createRoot((dispose) => {
      const presses: string[] = []
      const disabled = { current: false }
      const press = usePressable({ onPress: (event) => presses.push(event.source), disabled: () => disabled.current })
      const { activate } = press
      const copy = { ...press }
      expect(activate("keyboard")).toBe(true)
      expect(copy.activate()).toBe(true)
      expect(presses).toEqual(["keyboard", "programmatic"])
      expect(copy.holdProgress).toBe(press.holdProgress)
      expect(copy.pressure).toBe(press.pressure)
      const { connect } = press
      for (const attach of [connect, copy.connect]) {
        const host = createMockTarget()
        attach(host.target)
        expect(host.count("pointerdown")).toBeGreaterThan(0)
      }
      disabled.current = true
      expect(activate()).toBe(false)
      dispose()
    })
  })
})
