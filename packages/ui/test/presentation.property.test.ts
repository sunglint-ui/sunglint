import { expect, spyOn, test } from "bun:test"
import { Col, Layers, Rect, createAnimatedValue, signal, type Child } from "../src"
import { Compositor, FineTree, createScene, isComposite, readPointerState, type CompositeCommand, type CompositeFrame,
  type FrameStats, type RenderFrame, type SceneInteraction } from "../src/host"
import { AccessibilityTree } from "../src/runtime/accessibility"
import { createHost, setHostProp } from "../src/compiler-runtime"
import { focusInput, manualFrames, mountScene, noResources, noop, random, tablePresenter } from "./harness"

const viewport = { width: 128, height: 80, pixelWidth: 128, pixelHeight: 80, scale: 1 }
const box = { width: 24, height: 16, style: { fill: "#fff" } } as const

function fixture(view: () => Child) {
  const tree = new FineTree()
  const clock = manualFrames()
  const compositor = new Compositor()
  const frames: FrameStats[] = []
  let input!: SceneInteraction
  let frame!: RenderFrame
  let plan!: CompositeFrame
  let now = 0
  const scene = createScene({
    ...noResources, viewTree: tree, viewport: () => viewport, requestFrame: clock.requestFrame,
    presenter: {
      ...tablePresenter(next => {
        frame = next
        plan = compositor.plan(frame.batches, viewport)
        plan.commit()
      }, true),
      damageStage: "paint",
    },
    connectInput(interaction) {
      input = interaction
      return { ...focusInput(interaction), pointer: { reconcile: noop, dispose: noop } }
    },
    onAccessibility: noop,
    onFrame: stats => frames.push(stats),
    onError(error) { throw error },
  })
  const tick = (dt = 16) => clock.run(now += dt)
  scene.update(view)
  tick()
  return {
    tree, clock, frames, tick, dispose: () => scene.dispose(),
    get frame() { return frame }, get plan() { return plan },
    hit: (x = 2) => input.hitTest({ x, y: 4 })?.id,
  }
}

const variants = ["binding", "signal", "animated", "entry", "flip", "timed"] as const
function channel(kind: typeof variants[number], value: number) {
  const source = signal(value)
  const animated = createAnimatedValue(value)
  const props = {
    get opacity() { return kind === "signal" ? source : kind === "animated" ? animated : source.get() },
    transition: kind === "entry" ? { exit: { opacity: 0 } } :
      kind === "timed" ? { opacity: { durationMs: 0 } } : undefined,
    layoutTransition: kind === "flip" ? { durationMs: 80 } : undefined,
  }
  return { props, set: (next: number) => kind === "animated" ? animated.set(next) : source.set(next) }
}

test("an interior fade changes one blend without tree sync, geometry publication or recapture", () => {
  const geometry = spyOn(AccessibilityTree.prototype, "invalidateGeometry")
  try {
    for (const kind of variants) {
      const alpha = channel(kind, 0.8)
      const app = fixture(() => Rect(Object.assign(alpha.props, box)))
      try {
        const batches = app.frame.batches
        const scope = batches[0].composition!
        const revision = scope.revision
        geometry.mockClear()
        for (const opacity of [0.2, 0.9, 0.6]) {
          const before = app.frames.length
          alpha.set(opacity)
          app.tick()
          expect(app.frames.length).toBe(before + 1)
          expect(app.frames.at(-1)).toMatchObject({
            drawCallbacks: 0, layoutPasses: 0, orderWrites: 0, instanceWrites: 0, rectWrites: 0, anchorWrites: 0,
            batchItemsArranged: 0, batchItemsScanned: 0, compositionBoundsItemsScanned: 0,
          })
          expect(app.frame.batches).toBe(batches)
          expect(app.frame.dirtyRect).toEqual({ x: 0, y: 0, width: box.width, height: box.height })
          expect(scope.opacity).toBeCloseTo(opacity)
          expect(scope.revision).toBe(revision)
          expect(app.plan.commands.find(isComposite)?.capture).toBe(false)
        }
        expect(geometry).not.toHaveBeenCalled()
      } finally { app.dispose() }
    }
  } finally {
    geometry.mockRestore()
  }
})

// All quads cover the probe point. Replay source-over on one alpha channel, including retained captures.
function pixel(commands: readonly CompositeCommand[], cache: Map<number, number>): number {
  let out = 0
  for (const command of commands) {
    if (!isComposite(command)) {
      if ("kind" in command) throw new Error("Expected a solid draw.")
      if (command.count > 0) out = 1
      continue
    }
    const { scope, capture, children } = command
    if (capture) cache.set(scope.id, pixel(children, cache))
    const source = cache.get(scope.id)! * scope.opacity
    out = source + out * (1 - source)
  }
  return out
}

test("nested opacity, occlusion and membership match full source-over across 0 and 1 without changing hit order", () => {
  const values = [0, 0.25, 0.5, 0.75, 1]
  for (const kind of variants) {
    const next = random(0x5151)
    const parent = channel(kind, 0.75)
    const top = channel(kind, 0.5)
    const cache = new Map<number, number>()
    const app = fixture(() => Layers(Object.assign(parent.props, {
      width: box.width, height: box.height, children: [
        Rect({ ...box, opacity: 0.5, id: "base", onClick: noop }),
        Rect(Object.assign(top.props, box, { id: "top", onClick: noop })),
      ],
    })))
    try {
      let a = 0.75, b = 0.5
      for (let i = 0; i < 120; i++) {
        const expected = a * (b + (1 - b) * 0.5)
        expect(pixel(app.plan.commands, cache)).toBeCloseTo(expected, 6)
        expect(app.hit()).toBe("top")
        if (next() < 0.55) parent.set(a = values[Math.floor(next() * values.length)])
        top.set(b = values[Math.floor(next() * values.length)])
        app.tick()
      }
    } finally { app.dispose() }
  }
})

test("equal values can change the source and return to the original output before submission", () => {
  const first = signal(0.6), second = signal(0.6)
  let node!: ReturnType<typeof createHost>
  const app = fixture(() => node = createHost("rect", { ...box, opacity: first }))
  try {
    setHostProp(node, "opacity", second, app.tree)
    app.tick()
    expect(app.frames).toHaveLength(1)
    first.set(0.3)
    expect(app.clock.pending).toBe(false)
    second.set(0.4)
    app.tick()
    expect(app.frame.batches[0].composition?.opacity).toBe(0.4)
    setHostProp(node, "opacity", 0.4, app.tree)
    app.tick()
    const count = app.frames.length
    second.set(0.1)
    expect(app.clock.pending).toBe(false)
    for (const value of [0, 0.2, 0.4]) setHostProp(node, "opacity", value, app.tree)
    app.tick()
    expect(app.frames).toHaveLength(count)
  } finally { app.dispose() }
})

test("mapped outputs are snapshots, including when only a dependency of the map changes", () => {
  const source = signal(0.8)
  const factor = signal(1)
  let reads = 0
  const app = fixture(() => Rect({ ...box, opacity: { source, map(value) { reads++; return value * factor.get() } } }))
  try {
    expect(app.frame.batches[0].composition?.opacity).toBe(0.8)
    for (const n of [0.5, 0.75, 1]) {
      reads = 0
      factor.set(n)
      app.tick()
      expect(app.frame.batches[0].composition?.opacity).toBeCloseTo(0.8 * n)
      expect(reads).toBe(1)
    }
  } finally { app.dispose() }
})

test("a simultaneous fade and transform updates both damage bounds and live hit coordinates", () => {
  const alpha = signal(0.8), offset = signal(0)
  const app = fixture(() => Rect({ ...box, id: "moving", onClick: noop, opacity: alpha, transform: { translateX: offset } }))
  try {
    alpha.set(0.4)
    offset.set(32)
    app.tick()
    expect(app.frame.dirtyRect).toEqual({ x: 0, y: 0, width: 32 + box.width, height: box.height })
    expect(app.frame.batches[0].composition?.opacity).toBeCloseTo(0.4)
    expect(app.hit()).toBeUndefined()
    expect(app.hit(34)).toBe("moving")
    alpha.set(0.7)
    app.tick()
    expect(app.frame.dirtyRect).toEqual({ x: 32, y: 0, width: box.width, height: box.height })
  } finally { app.dispose() }
})

test("a retained exit modifier applies the base opacity exactly once across changes of owner", () => {
  for (const value of [0.25, 0.6, 1]) {
    let node!: ReturnType<typeof createHost>
    const app = fixture(() => node = createHost("rect", { ...box, opacity: 0.5, transition: { exit: { opacity: 0 } } }))
    try {
      const alpha = signal(value)
      setHostProp(node, "opacity", alpha, app.tree)
      app.tick()
      expect(app.frame.batches[0].composition?.opacity).toBeCloseTo(value)
      alpha.set(0.3)
      app.tick()
      expect(app.frame.batches[0].composition?.opacity).toBeCloseTo(0.3)
      setHostProp(node, "opacity", 0.7, app.tree)
      app.tick()
      expect(app.frame.batches[0].composition?.opacity).toBeCloseTo(0.7)
      alpha.set(0.1)
      expect(app.clock.pending).toBe(false)
    } finally { app.dispose() }
  }
})

test("active group overrides survive base source replacement and release to the latest sample", () => {
  for (const modifier of [undefined, { exit: { opacity: 0 } }]) {
    let node!: ReturnType<typeof createHost>
    const alpha = signal(0.3)
    const app = mountScene(() => Col({ width: box.width, height: box.height, hoverGroup: true, onClick: noop,
      children: node = createHost("rect", { ...box, opacity: 0.5, transition: modifier, groupHover: { opacity: 0.9 }, groupActive: { opacity: 0.2 } }),
    }))
    const current = () => app.lastFrame!.batches[0].composition!.opacity
    try {
      app.tick()
      app.input.hover({ x: 2, y: 2 })
      app.tick()
      expect(current()).toBe(0.9)
      setHostProp(node, "opacity", alpha, app.tree)
      app.tick()
      expect(current()).toBe(0.9)
      const sample = { pointerId: 1, point: { x: 2, y: 2 }, state: readPointerState({}) }
      app.input.pointer.down({ ...sample, state: { ...sample.state, buttons: 1 } }, 0)
      app.tick()
      expect(current()).toBe(0.2)
      alpha.set(0.7)
      app.tick()
      expect(current()).toBe(0.2)
      app.input.pointer.up(sample, 0)
      app.tick()
      expect(current()).toBe(0.9)
      app.input.hover()
      app.tick()
      expect(current()).toBe(0.7)
    } finally { app.dispose() }
  }
})
