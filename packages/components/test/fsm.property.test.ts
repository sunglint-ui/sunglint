import { describe, expect, test } from "bun:test"
import {
  createPressableState,
  createSpringTicker,
  createTrackState,
  type ClockAdapter,
  type PressEvent,
} from "../src/fsm"

function mulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

interface VirtualClockController {
  readonly clock: ClockAdapter
  advance(ms: number, frameStepMs?: number): void
  readonly pendingTimeouts: number
}

function createVirtualClock(): VirtualClockController {
  let now = 0
  let nextId = 1
  const timers = new Map<number, { runAt: number; fn: () => void }>()
  const ticker = createSpringTicker({ now: () => now })

  const flushTimers = (upTo: number): void => {
    while (true) {
      let earliestId: number | undefined
      let earliestRunAt = Infinity
      for (const [id, entry] of timers.entries()) {
        if (entry.runAt <= upTo && entry.runAt < earliestRunAt) {
          earliestRunAt = entry.runAt
          earliestId = id
        }
      }
      if (earliestId === undefined) break
      const task = timers.get(earliestId)!
      timers.delete(earliestId)
      now = task.runAt
      task.fn()
    }
  }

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
    advance(ms, frameStepMs = 16) {
      const target = now + Math.max(0, ms)
      while (now < target) {
        const step = Math.min(frameStepMs, target - now)
        const nextNow = now + step
        flushTimers(nextNow)
        now = nextNow
        ticker.tick(step / 1000, now)
      }
    },
    get pendingTimeouts() {
      return timers.size
    },
  }
}

describe("@sunglint/components/fsm invariants", () => {
  test("Safety & Liveness: arbitrary pointer/focus/disable sequences never deadlock", () => {
    const rng = mulberry32(0xdecafbad)
    const env = createVirtualClock()

    for (let trial = 0; trial < 200; trial++) {
      let emitCount = 0
      const fsm = createPressableState({
        holdThresholdMs: 320,
        pressureThreshold: 0.75,
        coyoteTimeMs: trial % 2 === 0 ? 60 : 0,
        clock: env.clock,
      })

      const assertSafety = () => {
        const s = fsm.snapshot()
        const expectedPhase = s.disabled ? "disabled" : s.pressed ? "pressed" : s.hovered && !s.readonly ? "hovered" : "idle"
        expect(s.phase).toBe(expectedPhase)
        if (s.disabled) {
          expect(s.hovered).toBe(false)
          expect(s.pressed).toBe(false)
        }
        if (s.readonly) {
          expect(s.pressed).toBe(false)
        }
        if (!s.focused) {
          expect(s.focusVisible).toBe(false)
        }
      }

      const unsub = fsm.subscribe(() => {
        emitCount++
        assertSafety()
      })

      for (let step = 0; step < 30; step++) {
        const op = Math.floor(rng() * 11)
        const beforeEmits = emitCount
        switch (op) {
          case 0:
            fsm.setHovered(true)
            break
          case 1:
            fsm.setHovered(false)
            break
          case 2:
            fsm.setPressed(true, rng())
            break
          case 3:
            fsm.setPressed(false)
            break
          case 4:
            fsm.setPressure(rng())
            break
          case 5:
            fsm.setVelocity((rng() - 0.5) * 6)
            break
          case 6:
            fsm.setFocused(true, rng() > 0.5)
            break
          case 7:
            fsm.setFocused(false)
            break
          case 8:
            fsm.setDisabled(rng() > 0.7)
            break
          case 9:
            fsm.setReadonly(rng() > 0.7)
            break
          default:
            env.advance(20 + rng() * 140)
            break
        }
        if (op <= 9) {
          expect(emitCount - beforeEmits).toBeLessThanOrEqual(1)
        }
        assertSafety()
      }

      fsm.setDisabled(false)
      fsm.setReadonly(false)
      fsm.setHovered(true)
      fsm.setPressed(false)
      fsm.setPressed(true, 0.9)
      expect(fsm.snapshot().pressed).toBe(true)
      env.advance(360)
      expect(fsm.snapshot().longPressed).toBe(true)
      expect(fsm.snapshot().deepPressed).toBe(true)

      fsm.setFocused(false)
      expect(fsm.snapshot().pressed).toBe(false)
      expect(fsm.snapshot().longPressed).toBe(false)

      env.advance(500)
      expect(fsm.dynamics().holdProgress).toBe(0)
      expect(fsm.dynamics().velocity).toBe(0)

      unsub()
      fsm.dispose()
    }
  })

  test("coyoteTime cancellation: re-hovering or disposing prevents stale hover-out clear", () => {
    const env = createVirtualClock()
    const fsm = createPressableState({ coyoteTimeMs: 80, clock: env.clock })

    fsm.setHovered(true)
    fsm.setPressed(true)
    fsm.setHovered(false)
    env.advance(40)
    expect(fsm.snapshot().hovered).toBe(true)

    fsm.setHovered(true)
    env.advance(80)
    expect(fsm.snapshot().hovered).toBe(true)
    expect(fsm.snapshot().pressed).toBe(true)

    fsm.setHovered(false)
    env.advance(90)
    expect(fsm.snapshot().hovered).toBe(false)
    expect(fsm.snapshot().pressed).toBe(false)
    fsm.dispose()
  })

  test("Track unified modes: threshold confirm/spring-back, Toggle 2-stop, Slider bounds", () => {
    const env = createVirtualClock()

    let confirmedCount = 0
    const confirmTrack = createTrackState({
      mode: "threshold",
      threshold: 0.85,
      clock: env.clock,
      onCommit: (ok) => {
        if (ok === true) confirmedCount++
      },
    })

    confirmTrack.scrub(0.4)
    confirmTrack.scrub(0.6)
    confirmTrack.release()
    env.advance(600)
    expect(confirmTrack.committed).toBe(false)
    expect(confirmTrack.progress).toBe(0)
    expect(confirmTrack.animatedProgress.value).toBe(0)

    confirmTrack.scrub(0.6)
    confirmTrack.scrub(0.92)
    confirmTrack.release()
    env.advance(600)
    expect(confirmTrack.committed).toBe(true)
    expect(confirmTrack.progress).toBe(1)
    expect(confirmTrack.animatedProgress.value).toBe(1)
    expect(confirmedCount).toBe(1)
    confirmTrack.dispose()

    const toggle = createTrackState({ mode: "stops", stops: 2, value: 0, clock: env.clock })
    toggle.toggle()
    expect(toggle.activeStop).toBe(1)
    env.advance(600)
    expect(toggle.animatedProgress.value).toBe(1)
    toggle.dispose()

    const slider = createTrackState({ mode: "continuous", min: 0, max: 100, step: 5, value: 25, clock: env.clock })
    slider.stepBy(3)
    expect(slider.value).toBe(40)
    slider.stepToMax()
    expect(slider.value).toBe(100)
    slider.stepToMin()
    expect(slider.value).toBe(0)
    slider.dispose()
  })

  test("PressableState enforces click/activation vs slopPx, long-press suppression, onExtra, and inside bounds", () => {
    const env = createVirtualClock()
    const events: PressEvent[] = []
    const stages: string[] = []
    const fsm = createPressableState({
      slopPx: 6,
      holdThresholdMs: 200,
      suppressPressOnLongPress: true,
      clock: env.clock,
      extra: { stage: "idle" },
      onDynamics: (d, self) => {
        const nextStage = d.holdProgress >= 1 ? "armed" : d.holdProgress > 0.3 ? "charging" : "idle"
        self.updateExtra({ stage: nextStage })
      },
      onPress: (e) => events.push(e),
    })

    const offStage = fsm.onExtra<string>("stage", (s) => stages.push(s))

    fsm.setPressed(true)
    fsm.setPointerDistance(4)
    expect(fsm.snapshot().slopExceeded).toBe(false)
    expect(fsm.releasePress({ inside: true, source: "pointer" })).toBe(true)
    expect(events).toEqual([{ source: "pointer" }])

    fsm.setPressed(true)
    fsm.setPointerDistance(7)
    expect(fsm.snapshot().slopExceeded).toBe(true)
    expect(fsm.releasePress({ inside: true, source: "pointer" })).toBe(false)
    expect(fsm.snapshot().slopExceeded).toBe(false)
    expect(events.length).toBe(1)

    fsm.setPressed(true)
    expect(fsm.releasePress({ inside: false, source: "pointer" })).toBe(false)
    expect(events.length).toBe(1)

    fsm.setPressed(true)
    env.advance(100)
    expect(fsm.snapshot().stage).toBe("charging")
    env.advance(150)
    expect(fsm.snapshot().longPressed).toBe(true)
    expect(fsm.snapshot().stage).toBe("armed")
    expect(stages).toContain("charging")
    expect(stages).toContain("armed")
    expect(fsm.releasePress({ inside: true, source: "pointer" })).toBe(false)

    fsm.setReadonly(true)
    expect(fsm.activate("keyboard")).toBe(false)
    fsm.setReadonly(false)
    fsm.setDisabled(true)
    expect(fsm.activate("keyboard")).toBe(false)
    fsm.setDisabled(false)
    expect(fsm.activate("keyboard")).toBe(true)
    expect(events.at(-1)).toEqual({ source: "keyboard" })
    offStage()
    fsm.dispose()
  })

  test("PressableState.triggerSecondary fires onSecondaryPress unless disabled or readonly", () => {
    const env = createVirtualClock()
    const secondary: PressEvent[] = []
    const fsm = createPressableState({
      clock: env.clock,
      onSecondaryPress: (ev) => secondary.push(ev),
    })

    expect(fsm.triggerSecondary("pointer")).toBe(true)
    expect(secondary).toEqual([{ source: "pointer" }])

    fsm.setReadonly(true)
    expect(fsm.triggerSecondary("keyboard")).toBe(false)
    fsm.setReadonly(false)

    fsm.setDisabled(true)
    expect(fsm.triggerSecondary("programmatic")).toBe(false)
    fsm.setDisabled(false)

    expect(fsm.triggerSecondary()).toBe(true)
    expect(secondary).toEqual([{ source: "pointer" }, { source: "programmatic" }])
    fsm.dispose()
  })

  test("Track.wheel handles continuous scrubbing with settle debounce, discrete stops accumulation, boundary chaining, and timer cleanup", () => {
    const env = createVirtualClock()
    const commits: number[] = []
    const slider = createTrackState({
      mode: "continuous",
      min: 0,
      max: 100,
      value: 0,
      detent: { points: [0.5], radius: 0.04, strength: 1 },
      clock: env.clock,
      onCommit: (v) => commits.push(v as number),
    })

    expect(slider.wheel(-40, 0, { chainAtBoundary: true })).toBe(false)

    expect(slider.wheel(120, 0, { sensitivity: 1 / 240, settleMs: 120 })).toBe(true)
    expect(slider.progress).toBe(0.5)
    expect(commits.length).toBe(0)

    env.advance(60)
    expect(slider.wheel(60, 0, { sensitivity: 1 / 240, settleMs: 120 })).toBe(true)
    expect(slider.progress).toBe(0.75)
    expect(commits.length).toBe(0)

    env.advance(140)
    expect(commits.length).toBe(1)
    env.advance(400)
    expect(slider.value).toBeCloseTo(75, 0)
    expect(env.pendingTimeouts).toBe(0)

    expect(slider.wheel(-60, 0, { sensitivity: 1 / 240, settleMs: 150 })).toBe(true)
    expect(env.pendingTimeouts).toBe(1)
    slider.setDisabled(true)
    expect(env.pendingTimeouts).toBe(0)
    slider.dispose()

    const tabCommits: number[] = []
    const tabs = createTrackState({
      mode: "stops",
      stops: 4,
      value: 0,
      clock: env.clock,
      onCommit: (v) => tabCommits.push(v as number),
    })
    expect(tabs.wheel(20, 0, { stopThresholdPx: 50 })).toBe(true)
    expect(tabs.activeStop).toBe(0)
    expect(tabs.wheel(35, 0, { stopThresholdPx: 50 })).toBe(true)
    expect(tabs.activeStop).toBe(1)
    expect(tabCommits.length).toBe(1)
    expect(tabCommits[0]).toBeCloseTo(1 / 3, 6)

    tabs.setStop(0)
    expect(tabs.wheel(-60, 0, { chainAtBoundary: true, stopThresholdPx: 50 })).toBe(false)
    tabs.setStop(3)
    expect(tabs.wheel(60, 0, { chainAtBoundary: true, stopThresholdPx: 50 })).toBe(false)
    tabs.dispose()
  })
})
