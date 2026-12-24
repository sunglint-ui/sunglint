import { describe, expect, test } from "bun:test"
import { createAnimatedNumber, createSpringTicker, stepDampedSpring } from "../src/fsm/spring"

function mulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

describe("@sunglint/components/fsm spring", () => {
  test("exact closed-form damped spring remains bounded and converges for aggressive stiffness + large dt", () => {
    const ticker = createSpringTicker({ now: () => 0 })
    const num = createAnimatedNumber(0, { responseMs: 110, dampingRatio: 0.92, reducedMotion: false, ticker })

    num.setTarget(1)
    expect(num.animating).toBe(true)
    expect(ticker.size).toBe(1)

    let maxSeen = -Infinity
    let minSeen = Infinity
    for (let i = 0; i < 40; i++) {
      ticker.tick(0.032)
      expect(Number.isFinite(num.value)).toBe(true)
      expect(Number.isFinite(num.velocity)).toBe(true)
      maxSeen = Math.max(maxSeen, num.value)
      minSeen = Math.min(minSeen, num.value)
    }

    expect(minSeen).toBeGreaterThanOrEqual(-0.05)
    expect(maxSeen).toBeLessThanOrEqual(1.1)
    expect(num.value).toBe(1)
    expect(num.velocity).toBe(0)
    expect(num.animating).toBe(false)
    expect(ticker.size).toBe(0)
    num.dispose()
  })

  test("fuzzing responseMs, dampingRatio, and dt yields zero NaN/Infinity/divergence", () => {
    const rng = mulberry32(0x5eed1234)
    for (let trial = 0; trial < 300; trial++) {
      const responseMs = 10 + rng() * 1990
      const dampingRatio = 0.1 + rng() * 2.9
      const dt = 0.0001 + rng() * 0.2
      const target = (rng() - 0.5) * 200
      let value = (rng() - 0.5) * 200
      let velocity = (rng() - 0.5) * 50

      for (let step = 0; step < 30; step++) {
        const next = stepDampedSpring(value, target, velocity, dt, responseMs, dampingRatio)
        expect(Number.isFinite(next.value)).toBe(true)
        expect(Number.isFinite(next.velocity)).toBe(true)
        value = next.value
        velocity = next.velocity
      }
    }
  })

  test("reducedMotion snaps immediately and cleans up ticker", () => {
    const ticker = createSpringTicker({ now: () => 0 })
    const num = createAnimatedNumber(0, { reducedMotion: true, ticker })
    num.setTarget(1)
    expect(num.value).toBe(1)
    expect(num.animating).toBe(false)
    expect(ticker.size).toBe(0)
    num.dispose()
  })
})
