import { expect, test } from "bun:test"
import { Col, Collapse, For, Rect, Show, createAnimatedValue, createSignal, defineShaderPaint, keyframes, spring } from "../src"
import { FineTree, layoutChildren, sampleAnimation } from "../src/host"
import { AnimationSampler } from "../src/render/animation"
import { sampleColorTransition, transitionColor } from "../src/render/color-transition"
import { PaintUniforms } from "../src/render/paint-uniforms"

test("animation delay holds the current value, including for a zero-duration change", () => {
  const initial = sampleAnimation(undefined, 0, 0)
  const options = { delayMs: 50, durationMs: 100, easing: "linear" } as const
  const track = sampleAnimation(initial, 10, 20, options)
  expect(sampleAnimation(track, 10, 69, options).value).toBe(0)
  expect(sampleAnimation(track, 10, 70, options).value).toBe(0)
  expect(sampleAnimation(track, 10, 120, options).value).toBe(5)
  expect(sampleAnimation(track, 10, 170, options).value).toBe(10)

  const step = { delayMs: 50, durationMs: 0 }
  const retargeted = sampleAnimation(track, 2, 120, step)
  expect(retargeted.value).toBe(5)
  expect(sampleAnimation(retargeted, 2, 169, step).value).toBe(5)
  expect(sampleAnimation(retargeted, 2, 170, step).value).toBe(2)
  for (const delayMs of [-1, NaN, Infinity]) {
    expect(() => sampleAnimation(initial, 10, 0, { delayMs })).toThrow("Animation delay")
  }
})

test("CSS Bézier curves sample y at the time represented by x", () => {
  const start = sampleAnimation(undefined, 0, 0)
  const easing = [0.4, 0, 0.2, 1] as const
  const running = sampleAnimation(start, 1, 10, { easing, durationMs: 100 })
  const halfway = sampleAnimation(running, 1, 60, { easing: [...easing], durationMs: 100 })
  expect(halfway.startedAt).toBe(10)
  expect(halfway.value).toBeCloseTo(0.775561, 5)
  expect(halfway.velocity).toBeGreaterThan(0)
  expect(() => sampleAnimation(start, 1, 0, { easing: [-0.1, 0, 1, 1] })).toThrow("Cubic Bézier")
})

test("a spring preserves its sampled position and velocity when its target reverses", () => {
  const options = spring({ responseMs: 280, dampingRatio: 0.55 })
  const start = sampleAnimation(undefined, 0, 0, options)
  const outward = sampleAnimation(start, 1, 10, options)
  const before = sampleAnimation(outward, 1, 50, options)
  const reversed = sampleAnimation(outward, 0, 50, options)
  expect(before.velocity).toBeGreaterThan(0)
  expect(reversed.value).toBe(before.value)
  expect(reversed.velocity).toBe(before.velocity)
  expect(sampleAnimation(reversed, 0, 51, options).value).toBeGreaterThan(reversed.value)
  expect(sampleAnimation(reversed, 0, 4000, options)).toMatchObject({ value: 0, velocity: 0, done: true })
})

test("a spring stays active at a target crossing and supports critical and overdamped settling", () => {
  const responseMs = 200
  const dampingRatio = 0.5
  const options = spring({ responseMs, dampingRatio })
  const initial = sampleAnimation(undefined, 0, 0, options)
  const track = sampleAnimation(initial, 1, 0, options)
  const rate = Math.sqrt(1 - dampingRatio ** 2)
  const crossing = (Math.PI - Math.atan(rate / dampingRatio)) * responseMs / (2 * Math.PI * rate)
  const current = sampleAnimation(track, 1, crossing, options)
  expect(current.value).toBeCloseTo(1, 12)
  expect(current.velocity).toBeGreaterThan(0)
  expect(current.done).toBe(false)
  expect(sampleAnimation(track, 1, crossing + 10, options).value).toBeGreaterThan(1)

  for (const dampingRatio of [1, 1.8]) {
    const options = spring({ responseMs, dampingRatio, delayMs: 40 })
    const track = sampleAnimation(initial, 1, 0, options)
    expect(sampleAnimation(track, 1, 39, options)).toMatchObject({ value: 0, velocity: 0, done: false })
    const moving = sampleAnimation(track, 1, 100, options)
    expect(moving.value).toBeGreaterThan(0)
    expect(moving.value).toBeLessThan(1)
    const settled = sampleAnimation(moving, 1, 4000, options)
    expect(settled).toMatchObject({ value: 1, velocity: 0, done: true })
    expect(sampleAnimation(settled, 1, 4016, options)).toBe(settled)
  }
  expect(() => spring({ responseMs: 0 })).toThrow("Spring response")
  expect(() => spring({ dampingRatio: 0 })).toThrow("Spring damping ratio")
})

test("keyframes can replay a delayed round trip with the same endpoints", () => {
  const value = createAnimatedValue(5)
  const sampler = new AnimationSampler()
  const jump = keyframes([0, -20, 0], { durationMs: 200, delayMs: 40 })
  expect(sampler.sample(value, 0).value).toBe(5)

  value.play(jump)
  const first = sampler.sample(value, 10)
  expect(first).toMatchObject({ value: 0, done: false })
  expect(sampler.sample(value, 10)).toBe(first)
  expect(sampler.sample(value, 49).value).toBe(0)
  expect(sampler.sample(value, 100).value).toBe(-10)

  value.play(jump)
  expect(sampler.sample(value, 100)).toMatchObject({ value: 0, done: false })
  expect(sampler.sample(value, 139).value).toBe(0)
  expect(sampler.sample(value, 240).value).toBe(-20)
  expect(sampler.sample(value, 340)).toMatchObject({ value: 0, done: true })

  value.play(jump)
  expect(sampler.sample(value, 350)).toMatchObject({ value: 0, done: false })
  expect(sampler.sample(value, 490).value).toBe(-20)
  value.set(3)
  expect(sampler.sample(value, 500)).toMatchObject({ value: 3, done: true })
})

test("animateTo can interrupt keyframes even when the destination and timing match", () => {
  const value = createAnimatedValue(0)
  const sampler = new AnimationSampler()
  const options = { durationMs: 200, easing: "linear" } as const
  value.play(keyframes([0, 20, 0], options))
  sampler.sample(value, 0)
  expect(sampler.sample(value, 50).value).toBe(10)

  value.animateTo(0, options)
  expect(sampler.sample(value, 75).value).toBe(15)
  expect(sampler.sample(value, 175).value).toBe(7.5)
  expect(sampler.sample(value, 275)).toMatchObject({ value: 0, done: true })
})

test("a retargeted color transition holds the current color until its new delay expires", () => {
  const initial = sampleColorTransition(undefined, "#000000", 0, {})
  const blend = sampleColorTransition(initial, "#ffffff", 0, { durationMs: 100, easing: "linear" })
  const step = { delayMs: 50, durationMs: 0 }
  const retargeted = sampleColorTransition(blend, "#ff0000", 50, step)
  expect(transitionColor(retargeted)).toBe("#808080ff")
  expect(transitionColor(sampleColorTransition(retargeted, "#ff0000", 99, step))).toBe("#808080ff")
  expect(transitionColor(sampleColorTransition(retargeted, "#ff0000", 100, step))).toBe("#ff0000")
})

test("transitionColor interpolates differing opacities monotonically in premultiplied alpha space", () => {
  // White (#ffffffff) -> 5% black (#0000000d) over a white backdrop should fade smoothly
  // instead of darkening through straight-alpha mid-gray (#80808086).
  const initial = sampleColorTransition(undefined, "#ffffffff", 0, {})
  const mid = sampleColorTransition(initial, "#0000000d", 50, { durationMs: 100, easing: "linear" })
  const hex = String(transitionColor(mid))
  const r = parseInt(hex.slice(1, 3), 16)
  const a = parseInt(hex.slice(7, 9), 16) / 255
  const overWhite = r * a + 255 * (1 - a)
  expect(r).toBeGreaterThanOrEqual(240)
  expect(overWhite).toBeGreaterThanOrEqual(242)
})

test("a closing spring Collapse retains its child through overshoot and releases it at rest", () => {
  const tree = new FineTree(() => {}, () => {})
  const animation = spring({ responseMs: 200, dampingRatio: 0.5 })
  const [expanded, setExpanded] = createSignal(true)
  try {
    tree.mount(() => Collapse({
      get expanded() { return expanded() }, animation, get children() { return Rect({ width: 20, height: 20 }) },
    }))
    const [panel] = layoutChildren(tree.root)
    const [child] = layoutChildren(panel)
    setExpanded(false)
    tree.updateTransitions(0)
    tree.updateTransitions(116)
    expect(panel.transition!.tracks.heightFactor.value).toBeLessThan(0)
    expect(layoutChildren(panel)).toEqual([child])
    expect(tree.activeAnimations).toBe(1)
    tree.updateTransitions(4000)
    expect(layoutChildren(tree.root)).toHaveLength(0)
    expect(tree.activeAnimations).toBe(0)
  } finally {
    tree.dispose()
  }
})

test("initial transitions opt into appearance and force disposal releases pending exits", () => {
  for (const appear of [false, true]) {
    const removed: unknown[] = []
    const tree = new FineTree(() => {}, node => removed.push(node))
    const [visible, setVisible] = createSignal(true)
    tree.mount(() => Show({
      get when() { return visible() },
      get children() {
        return Rect({ transition: { enter: { translateX: 200 }, appear, animation: { durationMs: 100, easing: "linear" } } })
      },
    }))
    const [node] = layoutChildren(tree.root)
    tree.updateTransitions(0)
    expect(node.transition!.translateX).toBe(appear ? 200 : 0)
    tree.updateTransitions(50)
    expect(node.transition!.translateX).toBe(appear ? 100 : 0)
    setVisible(false)
    tree.updateTransitions(50)
    expect(layoutChildren(tree.root)).toEqual([node])
    tree.dispose()
    expect(removed).toContain(node)
    expect(tree.activeAnimations).toBe(0)
    expect(tree.hasReactiveWork).toBe(false)
  }
})

test("removing an ancestor adopts pending descendant exits without restarting them", () => {
  const removed: unknown[] = []
  const tree = new FineTree(() => {}, node => removed.push(node))
  const transition = { exit: { translateX: 20 }, animation: { durationMs: 100 } }
  const [parentVisible, setParentVisible] = createSignal(true)
  const [childVisible, setChildVisible] = createSignal(true)
  try {
    tree.mount(() => Show({
      get when() { return parentVisible() },
      get children() {
        return Col({
          transition,
          get children() {
            return Show({
              get when() { return childVisible() },
              get children() {
                return Rect({
                  width: 20, height: 20,
                  transition: { exit: { translateY: 20 }, animation: { durationMs: 200, easing: "linear" } },
                })
              },
            })
          },
        })
      },
    }))
    const [parent] = layoutChildren(tree.root)
    const [nested] = layoutChildren(parent)
    setChildVisible(false)
    tree.updateTransitions(0)
    tree.updateTransitions(50)
    expect(nested.transition!.translateY).toBe(5)
    setParentVisible(false)
    tree.updateTransitions(50)
    tree.updateTransitions(150)
    expect(parent.transition!.done).toBe(true)
    expect(nested.transition!.translateY).toBe(15)
    expect(layoutChildren(tree.root)).toEqual([parent])
    expect(removed).toHaveLength(0)
    tree.updateTransitions(200)
    expect(layoutChildren(tree.root)).toHaveLength(0)
    expect(removed).toContain(nested)
    expect(tree.activeAnimations).toBe(0)
  } finally {
    tree.dispose()
  }
})

test("retained exits leave later sibling updates stable and a new item never reuses the exiting node", () => {
  const tree = new FineTree(() => {}, () => {})
  type Item = { id: string; width: number; exit?: boolean }
  const [items, setItems] = createSignal<Item[]>([{ id: "panel", width: 30, exit: true }, { id: "a", width: 10 }])
  try {
    tree.mount(() => For({
      get each() { return items() },
      itemKey: item => item.id,
      children: item => Rect({
        width: item.width,
        transition: item.exit ? { exit: { translateX: 10 }, animation: { durationMs: 100 } } : undefined,
      }),
    }))
    const [panel, stable] = layoutChildren(tree.root)
    setItems([{ id: "a", width: 10 }])
    tree.updateTransitions(0)
    // The exiting node stays anchored at its original slot position while animating out.
    expect(layoutChildren(tree.root)).toEqual([panel, stable])
    setItems([{ id: "a", width: 10 }, { id: "b", width: 40 }])
    const nodes = layoutChildren(tree.root)
    expect(nodes).toHaveLength(3)
    expect(nodes.filter(node => node === panel)).toHaveLength(1)
    expect(nodes[0]).toBe(panel)
    expect(nodes[1]).toBe(stable)
    expect(nodes.filter(node => node !== panel).map(node => node.spec.props.width)).toEqual([10, 40])
    tree.updateTransitions(100)
    expect(layoutChildren(tree.root)).toEqual(nodes.filter(node => node !== panel))
  } finally {
    tree.dispose()
  }
})

test("shader uniforms keep the delay in an AnimatedValue request and stop scheduling at its target", () => {
  const progress = createAnimatedValue(0)
  const shader = defineShaderPaint({
    name: "animation-test", wgsl: "", usesTime: false, uniformWords: 1,
    fields: [{ name: "progress", kind: "f32", offset: 0 }],
  })
  const uniforms = new PaintUniforms(() => {})
  const binding = uniforms.retain(shader.bind({ progress }))
  const tick = (now: number) => {
    uniforms.update(now)
    return binding.floats[0]
  }

  try {
    expect(tick(0)).toBe(0)
    expect(uniforms.hasWork).toBe(false)
    progress.animateTo(1, { delayMs: 40, durationMs: 100, easing: "linear" })
    expect(tick(10)).toBe(0)
    expect(tick(49)).toBe(0)
    expect(uniforms.hasWork).toBe(true)
    expect(tick(100)).toBe(0.5)
    expect(tick(150)).toBe(1)
    expect(uniforms.hasWork).toBe(false)
    progress.animateTo(0, spring())
    expect(tick(160)).toBe(1)
    expect(tick(224)).toBeLessThan(1)
    expect(uniforms.hasWork).toBe(true)
    expect(tick(1600)).toBe(0)
    expect(uniforms.hasWork).toBe(false)
  } finally {
    uniforms.release(binding)
  }
})

test("named CSS easings match exact cubic-bezier curves", () => {
  const pairs = [
    ["ease", [0.25, 0.1, 0.25, 1]],
    ["ease-in", [0.42, 0, 1, 1]],
    ["ease-out", [0, 0, 0.58, 1]],
    ["ease-in-out", [0.42, 0, 0.58, 1]],
  ] as const
  for (const [name, tuple] of pairs) {
    const start = sampleAnimation(undefined, 0, 0, { durationMs: 0 })
    const namedRun = sampleAnimation(start, 100, 0, { durationMs: 100, easing: name })
    const tupleRun = sampleAnimation(start, 100, 0, { durationMs: 100, easing: tuple })
    for (const t of [10, 25, 50, 75, 90]) {
      const a = sampleAnimation(namedRun, 100, t, { durationMs: 100, easing: name })
      const b = sampleAnimation(tupleRun, 100, t, { durationMs: 100, easing: tuple })
      expect(a.value).toBeCloseTo(b.value, 6)
    }
  }
})
