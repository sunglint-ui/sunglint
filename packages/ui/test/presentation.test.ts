import { expect, test } from "bun:test"
import { AnimationSampler, createAnimatedValue, spring } from "../src/render/animation"
import { signal } from "../src/runtime/reactive"
import { ViewTransition } from "../src/runtime/transition"

const linear = { durationMs: 100, easing: "linear" } as const

test("mounted targets start at their requested appearance and reverse from the sampled value", () => {
  const position = signal(20)
  const view = new ViewTransition(linear, false)
  view.configurePresentation(() => ({ translateX: position.get() }), 0.5)
  view.advance(10_000)
  expect([view.translateX, view.opacity, view.done]).toEqual([20, 0.5, true])
  position.set(60)
  view.advance(10_010)
  view.advance(10_060)
  expect(view.translateX).toBe(40)
  position.set(20)
  view.advance(10_060)
  expect(view.translateX).toBe(40)
  view.advance(10_110)
  expect(view.translateX).toBe(30)
  view.advance(10_160)
  expect(view.translateX).toBe(20)
  expect(view.done).toBe(true)
  view.dispose()
})

test("transform updates are immediate by default without a transition", () => {
  const position = signal(0)
  const view = new ViewTransition(undefined, false)
  view.configurePresentation({ translateX: position }, undefined)
  view.advance(0)
  expect([view.translateX, view.done]).toEqual([0, true])
  position.set(40)
  view.advance(16)
  expect([view.translateX, view.done]).toEqual([40, true])
  view.dispose()
})

test("spring target interruption retains velocity", () => {
  const position = signal(0)
  const view = new ViewTransition({ transform: spring({ responseMs: 300 }) }, false)
  view.configurePresentation({ translateX: position }, undefined)
  view.advance(0)
  position.set(100)
  view.advance(0)
  view.advance(40)
  const before = view.translateX
  position.set(0)
  view.advance(40)
  expect(view.translateX).toBe(before)
  view.advance(41)
  // The presentation still carries forward momentum immediately after the target reverses.
  expect(view.translateX).toBeGreaterThan(before)
  view.dispose()
})

test("AnimatedValue targets share the scene sampler without a second interpolation", () => {
  const value = createAnimatedValue(1)
  const animations = new AnimationSampler()
  const view = new ViewTransition({ all: { durationMs: 1000 } }, false, () => {}, animations)
  view.configurePresentation({ scale: value }, { source: value, map: n => n / 2 })
  value.play({ values: [1, 2], durationMs: 100 })
  view.advance(10_000)
  view.advance(10_050)
  expect(view.scaleX).toBe(1.5)
  expect(view.opacity).toBe(0.75)
  expect(animations.sample(value, 10_050).value).toBe(1.5)
  view.advance(10_100)
  expect(view.scaleX).toBe(2)
  expect(view.done).toBe(true)
  view.dispose()
})

test("entry and exit modifiers compose with mounted targets and have independent completion", () => {
  const x = signal(20)
  const view = new ViewTransition({
    enter: { translateX: 10, scale: 0.5, opacity: 0 },
    animation: linear,
    transform: { durationMs: 1000 },
    opacity: { durationMs: 1000 },
  }, true)
  view.configurePresentation({ translateX: x, scale: 2 }, 0.5)
  view.advance(0)
  expect([view.translateX, view.scaleX, view.opacity]).toEqual([30, 1, 0])
  view.advance(50)
  expect([view.translateX, view.scaleX, view.opacity]).toEqual([25, 1.5, 0.25])
  view.advance(100)
  x.set(40)
  view.advance(100)
  view.target(true)
  view.advance(100)
  view.advance(200)
  expect(view.opacity).toBe(0)
  expect(view.exitDone).toBe(true)
  expect(view.done).toBe(false)
  view.dispose()
})

test("target functions observe conditional dependencies and unsubscribe on disposal", () => {
  const first = signal(true)
  const a = signal(1)
  const b = signal(2)
  let wakes = 0
  const view = new ViewTransition(undefined, false, () => { wakes++ })
  view.configurePresentation(() => ({ scale: first.get() ? a.get() : b.get() }), undefined)
  view.advance(0)
  first.set(false)
  view.advance(1)
  expect(view.scaleX).toBe(2)
  const before = wakes
  a.set(3)
  expect(wakes).toBe(before)
  b.set(4)
  expect(wakes).toBe(before + 1)
  view.dispose()
  b.set(5)
  expect(wakes).toBe(before + 1)
})

test("omitted target properties return to identity and invalid targets are rejected", () => {
  const target = signal<{ scale?: number; origin?: { x: number; y: number } }>({ scale: 2 })
  const opacity = signal(0.5)
  const view = new ViewTransition(linear, false)
  view.configurePresentation(target, opacity)
  view.advance(0)
  target.set({})
  view.configurePresentation(target, undefined)
  view.advance(0)
  view.advance(100)
  expect([view.scaleX, view.opacity, view.fades]).toEqual([1, 1, false])
  opacity.set(1.1)
  view.configurePresentation(target, opacity)
  expect(() => view.advance(110)).toThrow("Opacity requires a number from 0 to 1")
  opacity.set(1)
  target.set({ origin: { x: 2, y: 0 } })
  expect(() => view.advance(120)).toThrow("Transform origin requires fractions between zero and one")
  view.dispose()
})

test("reduced motion collapses enter/exit, transform, and opacity transitions to immediate changes", () => {
  const x = signal(0)
  const alpha = signal(1)
  const view = new ViewTransition({
    enter: { translateX: 20, opacity: 0 },
    animation: linear,
    transform: linear,
    opacity: linear,
  }, true)
  view.configurePresentation({ translateX: x }, alpha)
  view.advance(0, true)
  expect([view.translateX, view.opacity, view.done]).toEqual([0, 1, true])
  x.set(50)
  alpha.set(0.25)
  view.advance(10, true)
  expect([view.translateX, view.opacity, view.done]).toEqual([50, 0.25, true])
  view.dispose()
})

test("rotate and rotateZ act as Web aliases for rotation on TransformTarget and state overrides", () => {
  const view = new ViewTransition(undefined, false)
  view.configurePresentation({ rotate: 0.5 }, undefined)
  view.advance(0)
  expect(view.rotation).toBeCloseTo(0.5, 6)

  view.configurePresentation({ rotateZ: -0.75 }, undefined)
  view.advance(1)
  expect(view.rotation).toBeCloseTo(-0.75, 6)

  view.setOverride({ transform: { rotate: 1.25 } })
  view.advance(2)
  expect(view.rotation).toBeCloseTo(1.25, 6)
  view.dispose()
})

test("removing a mapping during a timed interpolation samples the old trajectory at the handoff", () => {
  const source = signal(0)
  const view = new ViewTransition({ transform: linear }, false)
  try {
    view.configurePresentation({ translateX: { source, map: value => value * 2 } }, undefined)
    view.advance(0)
    source.set(10)
    view.advance(0)
    view.advance(25)
    expect(view.translateX).toBe(5)
    view.configurePresentation({ translateX: 30 }, undefined)
    view.advance(50)
    expect(view.translateX).toBe(10)
    view.advance(100)
    expect(view.translateX).toBe(20)
  } finally { view.dispose() }
})
