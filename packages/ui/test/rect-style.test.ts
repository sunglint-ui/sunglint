import { expect, test } from "bun:test"
import {
  Col, Collapse, For, Overlay, Rect, Resizer, Row, ScrollView, Show, batch, createAnimatedValue, createSignal, defineShaderPaint, keyframes,
  onCleanup, onMount, signal, spring,
  type DrawCanvas, type HoverInputEvent, type PaintColor, type Point, type PointerCursor, type PointerInputEvent,
  type WheelInputEvent,
} from "../src"
import { createScene, quadRecordWords, type Batch, type FrameStats, type PointerState, type SceneInput, type SceneInteraction } from "../src/host"
import { NativeInput } from "../../native/src/platform/native-input"
import { PointerInput } from "../../web/src/input/pointer"
import { lightTheme } from "../../tailwind/src"
import { noInput, noResources, noText, noop, stubScene, unexpected } from "./harness"

const text = noText
const emptyUploads = { orderWrites: 0, instanceWrites: 0, rectWrites: 0, anchorWrites: 0, textureUploads: 0, drawCalls: 0 }

type PointerEventType = "pointermove" | "pointerleave" | "pointerdown" | "pointerup" | "pointercancel"
type TestPointer = Partial<PointerState> & { button?: number; pointerType?: "mouse" | "touch"; earlier?: readonly Point[] }
type TestWheel = Partial<PointerState & Point>
type TestInput = {
  readonly cursor?: string
  focus?: SceneInput["focus"]
  pointer: { reconcile(changed: boolean): void; dispose(): void }
  send(type: PointerEventType, x?: number, y?: number, state?: TestPointer): void
  sendWheel(delta: Point, state?: TestWheel): boolean | void
  keyDown?(key: string): void
}

function fixture(
  makeInput?: (interaction: SceneInteraction) => TestInput,
  themeSignal?: { get(): typeof lightTheme },
) {
  let pending: ((now: number) => void) | undefined
  let interaction!: SceneInteraction
  let input: TestInput | undefined
  let paintBatches: readonly Batch[] = []
  const frames: FrameStats[] = []
  const colors = new Map<number, number[]>()
  const boxes = new Map<number, number[]>()
  const order = new Map<number, number>()
  const rects = new Map<number, number[]>()
  const rectAnchors = new Map<number, number>()
  const anchors = new Map<number, number[]>()
  const uniforms = new Map<number, number>()
  const scene = createScene({
    // The fixture renders Toggle, which paints the theme roles.
    theme: themeSignal ?? { get: () => lightTheme },
    viewport: () => ({ width: 80, height: 80, scale: 1 }),
    requestFrame(callback) {
      pending = callback
      return () => { if (pending === callback) pending = undefined }
    },
    ...noResources,
    presenter: {
      render({ tables, batches }) {
        paintBatches = batches
        const instanceWrites = tables.instances.flush((data, offset, length) => {
          const words = quadRecordWords.instances
          const floats = new Float32Array(data, offset, length / 4)
          for (let start = 0; start < floats.length; start += words) {
            const index = offset / (4 * words) + start / words
            boxes.set(index, [...floats.subarray(start, start + 4)])
            colors.set(index, [...floats.subarray(start + 4, start + 8)])
          }
        })
        const rectWrites = tables.rects.flush((data, offset, length) => {
          const words = quadRecordWords.rects
          const floats = new Float32Array(data, offset, length / 4)
          const uints = new Uint32Array(data, offset, length / 4)
          for (let start = 0; start < floats.length; start += words) {
            const index = offset / (4 * words) + start / words
            rects.set(index, [...floats.subarray(start, start + 4)])
            rectAnchors.set(index, uints[start + 6])
          }
        })
        const anchorWrites = tables.anchors.flush((data, offset, length) => {
          const words = quadRecordWords.anchors
          const floats = new Float32Array(data, offset, length / 4)
          for (let start = 0; start < floats.length; start += words) {
            anchors.set(offset / (4 * words) + start / words, [...floats.subarray(start, start + 6)])
          }
        })
        const uniformWrites = tables.uniforms?.flush((data, offset, length) => {
          const floats = new Float32Array(data, offset, length / 4)
          for (let index = 0; index < floats.length; index++) uniforms.set(offset / 4 + index, floats[index])
        })
        const orderWrites = tables.order.flush((data, offset, length) => {
          const entries = new Uint32Array(data, offset, length / 4)
          for (let index = 0; index < entries.length; index++) order.set(offset / 4 + index, entries[index])
        })
        return {
          ...emptyUploads, instanceWrites, orderWrites, drawCalls: batches.length,
          rectWrites, anchorWrites, uniformWrites,
        }
      },
      dispose: noop,
    },
    connectInput(sceneInteraction) {
      interaction = sceneInteraction
      input = makeInput?.(sceneInteraction)
      const stub = noInput()
      return { pointer: input?.pointer ?? stub.pointer, focus: input?.focus ?? stub.focus, openLink: noop, viewHost: unexpected }
    },
    onFrame: frame => frames.push(frame),
    onError: error => { throw error },
  })
  return {
    scene, boxes, colors, order, rects, anchors, uniforms, frames,
    worldRect(index: number): number[] | undefined {
      const rect = rects.get(index)
      if (!rect) return undefined
      const anchor = anchors.get(rectAnchors.get(index) ?? 0)
      if (!anchor) return rect
      return [rect[0] + anchor[4], rect[1] + anchor[5], rect[2], rect[3]]
    },
    activeBoxes() {
      const active: number[][] = []
      for (const batch of paintBatches) {
        for (let slot = batch.start; slot < batch.start + batch.count; slot++) {
          const instance = order.get(slot)
          const box = instance === undefined ? undefined : boxes.get(instance)
          if (box) active.push(box)
        }
      }
      return active
    },
    get batches() { return paintBatches },
    get interaction() { return interaction },
    get input() { return input },
    get pending() { return pending !== undefined },
    tick(now: number) {
      const callback = pending
      if (!callback) throw new Error("Expected a scheduled frame.")
      pending = undefined
      callback(now)
    },
  }
}

for (const [name, Stack] of [["Col", Col], ["Row", Row]] as const) {
  test(`a ${name} reuses its keyed children's placements and batches when prepending`, () => {
    const app = fixture()
    const data = Array.from({ length: 70 }, (_, id) => id)
    const draw = (canvas: DrawCanvas) => canvas.fillRect(0, 0, 1, 1, "#ffffff")
    const [items, setItems] = createSignal(data)
    try {
      app.scene.update(() => Stack({ get children() {
        return For({ get each() { return items() }, children: id => Rect({ id, width: 1, height: 1, draw }) })
      } }))
      app.tick(0)
      const start = app.batches[0].start
      setItems([-1, ...data])
      app.tick(16)
      expect(app.frames.at(-1)).toMatchObject({
        drawCallbacks: 1, instanceWrites: 1, rectWrites: 1,
        orderWrites: 1, drawCalls: 1,
      })
      expect(app.batches).toMatchObject([{ count: 71 }])
    } finally {
      app.scene.dispose()
    }
  })
}

test("geometry and prepend arrangement stay local as a keyed stack grows", () => {
  for (const size of [128, 1024, 4096]) {
    const data = Array.from({ length: size }, (_, id) => id)
    const [items, setItems] = createSignal(data)
    const [height, setHeight] = createSignal(1)
    const app = stubScene({ width: 10, height: size + 4 }, false)
    try {
      app.scene.update(() => Col({ get children() {
        return For({ get each() { return items() }, children: id => Rect({
          id, width: 1, get height() { return id === size - 1 ? height() : 1 }, style: { fill: "#fff" },
        }) })
      } }))
      app.settle()
      setHeight(2)
      app.settle()
      expect(app.frames.at(-1)).toMatchObject({ orderWrites: 0 })
      setItems([-1, ...data])
      app.settle()
      expect(app.frames.at(-1)).toMatchObject({ drawCalls: 1, layoutPasses: 1 })
    } finally {
      app.scene.dispose()
    }
  }
})

test("inserting near the start of a stack preserves the long suffix of placements", () => {
  const app = fixture()
  const data = Array.from({ length: 70 }, (_, id) => id)
  const style = { fill: "#fff" } as const
  const [items, setItems] = createSignal(data)
  try {
    app.scene.update(() => Col({ get children() {
      return For({ get each() { return items() }, children: id => Rect({ id, width: 1, height: 1, style }) })
    } }))
    app.tick(0)
    setItems([...data.slice(0, 10), -1, ...data.slice(10)])
    app.tick(16)
    const frame = app.frames.at(-1)!
    expect(frame).toMatchObject({ instanceWrites: 1, drawCalls: 1 })
    expect(frame.rectWrites).toBeLessThanOrEqual(11)
    expect(frame.orderWrites).toBeLessThanOrEqual(11)
  } finally {
    app.scene.dispose()
  }
})

test("a Row lays out gap and grow for each keyed child", () => {
  const app = fixture()
  const widths = new Map<number, number>()
  function Tile({ id }: { id: number }) {
    return Rect({ grow: 1, height: 10, draw(canvas, { width, height }) {
      widths.set(id, width)
      canvas.fillRect(0, 0, width, height, "#ffffff")
    } })
  }
  const [items, setItems] = createSignal([0, 1, 2])
  try {
    app.scene.update(() => Row({ gap: 4, get children() {
      return For({ get each() { return items() }, children: id => Tile({ id }) })
    } }))
    app.tick(0)
    expect([...widths.values()]).toEqual([24, 24, 24])
    setItems([-1, 0, 1, 2])
    app.tick(16)
    expect([...widths.values()]).toEqual([17, 17, 17, 17])
    expect(app.frames.at(-1)).toMatchObject({ drawCallbacks: 4, instanceWrites: 4 })
  } finally {
    app.scene.dispose()
  }
})

test("conditional transitions retain keyed instances, move cached paint and reverse before unmount", () => {
  const app = fixture()
  const [visible, setVisible] = createSignal(false)
  const motion = { durationMs: 100, easing: "linear" } as const
  let mounts = 0
  let unmounts = 0
  let draws = 0
  function Panel() {
    onMount(() => { mounts++ })
    onCleanup(() => { unmounts++ })
    return Col({ width: 20, height: 20,
      transition: { enter: { translateX: 20 }, exit: { translateX: -20 }, animation: motion },
      children: Rect({ height: 20, onClick: noop, draw(canvas) {
        draws++
        canvas.fillRect(0, 0, 20, 20, "#ff0000")
      } }),
    })
  }
  function App() { return Show({ get when() { return visible() }, get children() { return Panel() } }) }
  try {
    app.scene.update(() => App())
    app.tick(0)
    setVisible(true)
    app.tick(16)
    app.tick(66)
    expect(app.interaction.hitTest({ x: 12, y: 4 })).toBeDefined()
    expect(app.interaction.hitTest({ x: 4, y: 4 })).toBeUndefined()
    expect(draws).toBe(1)
    expect(app.frames.at(-1)).toMatchObject({
      layoutPasses: 0, drawCallbacks: 0, instanceWrites: 0, rectWrites: 0, orderWrites: 0,
    })
    app.tick(116)
    expect(app.pending).toBe(false)
    const target = app.interaction.hitTest({ x: 4, y: 4 })!
    setVisible(false)
    app.tick(132)
    expect(target.allowed()).toBe(false)
    expect(app.interaction.hitTest({ x: 4, y: 4 })).toBeUndefined()
    expect([mounts, unmounts]).toEqual([1, 0])
    app.tick(182)
    setVisible(true)
    app.tick(182)
    expect([mounts, unmounts]).toEqual([1, 0])
    app.tick(232)
    expect(app.interaction.hitTest({ x: 4, y: 4 })).toBeDefined()
    app.tick(282)
    expect(app.pending).toBe(false)
    setVisible(false)
    app.tick(300)
    app.tick(400)
    expect([mounts, unmounts]).toEqual([1, 1])
    expect(app.batches).toHaveLength(0)
    expect(app.pending).toBe(false)
  } finally {
    app.scene.dispose()
  }
})

test("opacity presents cached groups without layout work and keeps zero-opacity input", () => {
  const app = fixture()
  try {
    app.scene.update(() => Col({ width: 20, height: 20,
      transition: { enter: { opacity: 0 }, appear: true, animation: { durationMs: 100, easing: "linear" } },
      children: Rect({ height: 20, style: { fill: "#ff0000" }, onClick: noop }),
    }))
    app.tick(0)
    expect(app.batches).toHaveLength(0)
    expect(app.interaction.hitTest({ x: 4, y: 4 })).toBeDefined()
    app.tick(25)
    const batches = app.batches
    expect(batches[0].composition?.opacity).toBe(0.25)
    app.tick(50)
    expect(app.batches).toBe(batches)
    expect(batches[0].composition?.opacity).toBe(0.5)
    expect(app.interaction.hitTest({ x: 4, y: 4 })).toBeDefined()
    expect(app.frames.at(-1)).toMatchObject({ layoutPasses: 0, drawCallbacks: 0, instanceWrites: 0, rectWrites: 0, anchorWrites: 0, orderWrites: 0 })
    app.tick(100)
    expect(app.pending).toBe(false)
  } finally { app.scene.dispose() }
})

test("hidden boxes keep layout and an explicitly visible child still paints and receives focus", () => {
  const app = fixture(nativePointer)
  const [hidden, setHidden] = createSignal(true)
  const button = (id: string) => ({ role: "button" as const, label: id, onPress: noop })
  try {
    app.scene.update(() => Row({
      width: 60, height: 20,
      get visibility() { return hidden() ? "hidden" : undefined },
      children: [
        Rect({ id: "inherited", width: 20, height: 20, onClick: noop, accessibility: button("inherited"),
          style: { fill: "#ff0000" } }),
        Rect({ id: "visible", width: 20, height: 20, visibility: "visible", onClick: noop,
          accessibility: button("visible"), style: { fill: "#00ff00" } }),
        Rect({ id: "transparent", width: 20, height: 20, visibility: "visible", opacity: 0, onClick: noop,
          accessibility: button("transparent"), style: { fill: "#0000ff" } }),
      ],
    }))
    app.tick(0)
    expect(app.interaction.focusOrder().map(node => node.spec.props.id)).toEqual(["visible", "transparent"])
    expect(app.interaction.hitTest({ x: 5, y: 5 })).toBeUndefined()
    expect(app.interaction.hitTest({ x: 25, y: 5 })?.id).toBe("visible")
    expect(app.interaction.hitTest({ x: 45, y: 5 })?.id).toBe("transparent")
    expect(app.batches.reduce((sum, batch) => sum + batch.count, 0)).toBe(1)

    setHidden(false)
    app.tick(16)
    expect(app.frames.at(-1)?.layoutPasses).toBe(0)
    expect(app.interaction.focusOrder().map(node => node.spec.props.id)).toEqual(["inherited", "visible", "transparent"])
    expect(app.interaction.hitTest({ x: 5, y: 5 })?.id).toBe("inherited")
    expect(app.batches.reduce((sum, batch) => sum + batch.count, 0)).toBe(2)
  } finally {
    app.scene.dispose()
  }
})

test("toggling visibility inside a translucent composition invalidates the cached composition", () => {
  const app = fixture()
  const [hidden, setHidden] = createSignal(true)
  try {
    app.scene.update(() => Row({
      width: 40, height: 20, opacity: 0.5,
      children: [
        Rect({ width: 20, height: 20, style: { fill: "#ff0000" } }),
        Rect({ width: 20, height: 20, get visibility() { return hidden() ? "hidden" : "visible" }, style: { fill: "#00ff00" } }),
      ],
    }))
    app.tick(0)
    const scope = app.batches[0].composition!
    const revisionBefore = scope.revision
    expect(app.batches.reduce((sum, batch) => sum + batch.count, 0)).toBe(1)

    setHidden(false)
    app.tick(16)
    expect(app.batches.reduce((sum, batch) => sum + batch.count, 0)).toBe(2)
    expect(scope.revision).toBeGreaterThan(revisionBefore)
  } finally {
    app.scene.dispose()
  }
})

test("mounted presentation targets update only anchors and composition, preserving component state and hit coordinates", () => {
  const app = fixture()
  const [selected, setSelected] = createSignal(false)
  let renders = 0
  let draws = 0
  let cleanups = 0
  function App() {
    renders++
    onCleanup(() => { cleanups++ })
    return Col({ width: 20, height: 20,
      transform: () => ({ translateX: selected() ? 40 : 0, scale: selected() ? 2 : 1,
        rotation: selected() ? Math.PI / 2 : 0 }),
      get opacity() { return selected() ? 0.5 : 1 },
      transition: { durationMs: 100, easing: "linear" },
      children: Rect({ height: 20, onClick: noop, draw(canvas) {
        draws++
        canvas.fillRect(0, 0, 20, 20, "#ff0000")
      } }),
    })
  }
  try {
    app.scene.update(() => App())
    app.tick(0)
    const batches = app.batches
    setSelected(true)
    app.tick(10)
    app.tick(60)
    expect([renders, draws, cleanups]).toEqual([1, 1, 0])
    expect(app.batches).toBe(batches)
    expect(batches[0].composition?.opacity).toBe(0.75)
    const hit = app.interaction.hitTest({ x: 30, y: 10 })!.locate({ x: 30, y: 10 })
    expect(hit.position.x).toBeCloseTo(10)
    expect(hit.position.y).toBeCloseTo(10)
    expect(app.frames.at(-1)).toMatchObject({ layoutPasses: 0, drawCallbacks: 0, rectWrites: 0, instanceWrites: 0, orderWrites: 0 })
    expect(app.frames.at(-1)!.anchorWrites).toBeGreaterThan(0)
    setSelected(false)
    app.tick(60)
    app.tick(110)
    const reversed = app.interaction.hitTest({ x: 20, y: 10 })!.locate({ x: 20, y: 10 })
    expect(reversed.position.x).toBeCloseTo(10)
    app.tick(160)
    expect(app.pending).toBe(false)
    app.scene.update(() => null)
    app.tick(170)
    expect(cleanups).toBe(1)
    expect(app.batches).toHaveLength(0)
    setSelected(true)
    expect(app.pending).toBe(false)
  } finally { app.scene.dispose() }
})

test("updating numeric container presentation props preserves layout and painting", () => {
  const app = fixture()
  const draw = (canvas: DrawCanvas) => canvas.fillRect(0, 0, 20, 20, "#ff0000")
  const [translateX, setTranslateX] = createSignal(0)
  const [animated, setAnimated] = createSignal(true)
  try {
    app.scene.update(() => Col({ width: 20, height: 20,
      get transform() { return animated() ? { translateX: translateX() } : undefined },
      get transition() { return animated() ? { transform: { durationMs: 100, easing: "linear" as const } } : undefined },
      children: Rect({ height: 20, draw, onClick: noop }),
    }))
    app.tick(0)
    setTranslateX(40)
    app.tick(10)
    app.tick(60)
    expect(app.interaction.hitTest({ x: 30, y: 10 })).toBeDefined()
    expect(app.frames.at(-1)).toMatchObject({ layoutPasses: 0, drawCallbacks: 0, rectWrites: 0, instanceWrites: 0, orderWrites: 0 })
    app.tick(110)
    setAnimated(false)
    app.tick(120)
    expect(app.interaction.hitTest({ x: 10, y: 10 })).toBeDefined()
    expect(app.interaction.hitTest({ x: 30, y: 10 })).toBeUndefined()
    expect(app.frames.at(-1)).toMatchObject({ layoutPasses: 0, drawCallbacks: 0, instanceWrites: 0 })
  } finally { app.scene.dispose() }
})

test("an exit finishes on its lifecycle tracks even when its mounted target is still animating", () => {
  const app = fixture()
  const [visible, setVisible] = createSignal(true)
  const x = signal(0)
  let cleanups = 0
  function Panel() {
    onCleanup(() => { cleanups++ })
    return Rect({ width: 20, height: 20, style: { fill: "#ff0000" },
      transform: { translateX: x },
      transition: {
        enter: { opacity: 0 },
        animation: { durationMs: 100, easing: "linear" },
        transform: { durationMs: 1000 },
      },
    })
  }
  function App() { return Show({ get when() { return visible() }, get children() { return Panel() } }) }
  try {
    app.scene.update(() => App())
    app.tick(0)
    x.set(40)
    app.tick(10)
    setVisible(false)
    app.tick(20)
    app.tick(70)
    expect(cleanups).toBe(0)
    app.tick(120)
    expect(cleanups).toBe(1)
    expect(app.batches).toHaveLength(0)
    expect(app.pending).toBe(false)
  } finally { app.scene.dispose() }
})

test("changing transform.origin on a mounted view updates its anchor without remounting", () => {
  const app = fixture()
  const [originX, setOriginX] = createSignal(0)
  const draw = (canvas: DrawCanvas) => canvas.fillRect(0, 0, 20, 20, "#ff0000")
  try {
    app.scene.update(() => Rect({ width: 20, height: 20,
      get transform() { return { scale: 2, origin: { x: originX(), y: 0 } } },
      draw, onClick: noop,
    }))
    app.tick(0)
    expect(app.interaction.hitTest({ x: 35, y: 5 })).toBeDefined()
    setOriginX(1)
    app.tick(10)
    expect(app.interaction.hitTest({ x: 35, y: 5 })).toBeUndefined()
    expect(app.interaction.hitTest({ x: 5, y: 5 })).toBeDefined()
    expect(app.frames.at(-1)).toMatchObject({ layoutPasses: 0, drawCallbacks: 0 })
  } finally { app.scene.dispose() }
})

test("a mounted target reaching zero scale disables existing pointer targets until the transform is invertible again", () => {
  const app = fixture()
  const scale = signal(1)
  try {
    app.scene.update(() => Rect({ width: 20, height: 20, onClick: noop, transform: { scale },
      transition: { transform: { durationMs: 100, easing: "linear" } },
    }))
    app.tick(0)
    const target = app.interaction.hitTest({ x: 10, y: 10 })!
    expect(target.allowed()).toBe(true)
    scale.set(0)
    app.tick(10)
    app.tick(110)
    expect(target.allowed()).toBe(false)
    expect(app.interaction.hitTest({ x: 10, y: 10 })).toBeUndefined()
    scale.set(1)
    app.tick(120)
    app.tick(170)
    expect(target.allowed()).toBe(true)
  } finally { app.scene.dispose() }
})

test("scale and rotation animate cached groups while pointer coordinates remain local", () => {
  const app = fixture()
  let draws = 0
  try {
    app.scene.update(() => Col({ width: 40, height: 20,
      transition: { enter: { scale: 0.5, rotation: Math.PI / 2 }, appear: true,
        animation: { durationMs: 100, easing: "linear" } },
      children: Rect({ height: 20, onClick: noop, draw(canvas) {
        draws++
        canvas.fillRect(0, 0, 40, 20, "#ff0000")
      } }),
    }))
    app.tick(0)
    const hit = app.interaction.hitTest({ x: 20, y: 5 })!.locate({ x: 20, y: 5 })
    expect(hit.position.x).toBeCloseTo(10)
    expect(hit.position.y).toBeCloseTo(10)
    expect(hit.size).toEqual({ width: 40, height: 20 })
    app.tick(50)
    expect(app.interaction.hitTest({ x: 5, y: 0 })).toBeUndefined()
    expect(app.interaction.hitTest({ x: 20, y: 10 })).toBeDefined()
    expect(draws).toBe(1)
    expect(app.frames.at(-1)).toMatchObject({
      layoutPasses: 0, drawCallbacks: 0, instanceWrites: 0, rectWrites: 0, orderWrites: 0, anchorWrites: 1,
    })
    app.tick(100)
    expect(app.interaction.hitTest({ x: 4, y: 4 })!.locate({ x: 4, y: 4 }).position).toEqual({ x: 4, y: 4 })
    expect(app.pending).toBe(false)
  } finally {
    app.scene.dispose()
  }
})

test("rotated clip bounds reject points inside their axis-aligned envelope", () => {
  const app = fixture()
  try {
    app.scene.update(() => Col({ width: 40, height: 20, clip: true,
      transition: { enter: { rotation: Math.PI / 4 }, appear: true, animation: { durationMs: 100 } },
      children: Rect({ height: 40, onClick: noop, style: { fill: "#ff0000" } }),
    }))
    app.tick(0)
    expect(app.interaction.hitTest({ x: 20, y: 20 })).toBeDefined()
    expect(app.interaction.hitTest({ x: 15, y: 25 })).toBeUndefined()
    app.tick(100)
    expect(app.interaction.hitTest({ x: 15, y: 25 })).toBeUndefined()
  } finally {
    app.scene.dispose()
  }
})

test("nested transforms compose and a zero scale cannot receive input", () => {
  const app = fixture()
  try {
    app.scene.update(() => Col({ width: 20, height: 20,
      transition: { enter: { translateX: 40, rotation: Math.PI / 2 }, origin: { x: 0, y: 0 }, appear: true,
        animation: { durationMs: 100 } },
      children: Rect({ height: 20, onClick: noop, style: { fill: "#ff0000" },
        transition: { enter: { scale: 0.5 }, origin: { x: 0, y: 0 }, appear: true, animation: { durationMs: 100 } },
      }),
    }))
    app.tick(0)
    const hit = app.interaction.hitTest({ x: 35, y: 5 })!.locate({ x: 35, y: 5 })
    expect(hit.position.x).toBeCloseTo(10)
    expect(hit.position.y).toBeCloseTo(10)
    app.scene.update(() => Rect({ width: 20, height: 20, onClick: noop, transition: {
      enter: { scale: 0 }, appear: true, animation: { durationMs: 100 },
    } }))
    app.tick(0)
    expect(app.interaction.hitTest({ x: 10, y: 10 })).toBeUndefined()
  } finally {
    app.scene.dispose()
  }
})

test("Collapse can animate below its minimum height, clips cached contents and closes its surrounding gap", () => {
  const app = fixture()
  const [expanded, setExpanded] = createSignal(true)
  const sizes: number[] = []
  const panel = () => Rect({ height: 40, onClick: noop, draw(canvas, size) {
    sizes.push(size.height)
    canvas.fillRect(0, 0, size.width, size.height, "#ff0000")
  } })
  function App() {
    return Col({ gap: 8, children: [
      Rect({ height: 10 }),
      Collapse({ get expanded() { return expanded() }, minHeight: 40, animation: { durationMs: 100, easing: "linear" }, get children() { return panel() } }),
      Rect({ height: 10, onClick: noop, style: { fill: "#0000ff" } }),
    ] })
  }
  try {
    app.scene.update(() => App())
    app.tick(0)
    expect(app.interaction.hitTest({ x: 4, y: 70 })).toBeDefined()
    setExpanded(false)
    app.tick(16)
    app.tick(66)
    expect(sizes).toEqual([40])
    expect(app.batches.some(batch => batch.clip?.bounds.height === 20)).toBe(true)
    expect(app.interaction.hitTest({ x: 4, y: 22 })).toBeUndefined()
    expect(app.interaction.hitTest({ x: 4, y: 44 })).toBeDefined()
    app.tick(116)
    expect(app.interaction.hitTest({ x: 4, y: 22 })).toBeDefined()
    expect(app.pending).toBe(false)
  } finally {
    app.scene.dispose()
  }
})

test("a closing overlay releases modal input immediately and finishes its cached transition", () => {
  const app = fixture()
  const [open, setOpen] = createSignal(true)
  let cleaned = 0
  function Content() {
    onCleanup(() => { cleaned++ })
    return Rect({ height: 20, onClick: noop, style: { fill: "#ff0000" } })
  }
  try {
    app.scene.update(() => Col({ children: [
      Rect({ width: 80, height: 80, onClick: noop, style: { fill: "#0000ff" } }),
      Overlay({ get open() { return open() }, placement: { kind: "absolute", x: 20, y: 20 }, width: 20, modal: true,
        transition: { enter: { translateX: 20 }, animation: { durationMs: 100, easing: "linear" } },
        get children() { return Content() },
      }),
    ] }))
    app.tick(0)
    expect(app.interaction.hitTest({ x: 4, y: 4 })).toBeUndefined()
    const panel = app.interaction.hitTest({ x: 22, y: 22 })!
    expect(panel).toBeDefined()
    setOpen(false)
    app.tick(16)
    expect(panel.allowed()).toBe(false)
    expect(app.interaction.hitTest({ x: 4, y: 4 })).toBeDefined()
    expect(cleaned).toBe(0)
    app.tick(66)
    expect(app.frames.at(-1)).toMatchObject({ drawCallbacks: 0, instanceWrites: 0, rectWrites: 0 })
    app.tick(116)
    expect(cleaned).toBe(1)
    expect(app.pending).toBe(false)
  } finally {
    app.scene.dispose()
  }
})

test("a corner radius or border changes records and leaves the batches alone", () => {
  const app = fixture(undefined, undefined, false)
  const [radius, setRadius] = createSignal(0)
  const [shapeRadius, setShapeRadius] = createSignal(0)
  const [border, setBorder] = createSignal(false)
  function Tile() {
    return Rect({
      height: 16,
      get style() {
        return {
          fill: "#ffffff", radius: radius(),
          border: border() ? { width: 1, color: "#000000" } : undefined,
        }
      },
      draw: canvas => canvas.fillRect(2, 2, 8, 8, "#ff0000", shapeRadius()),
    })
  }
  app.scene.update(() => Col({ children: [Rect({ height: 4, style: { fill: "#000000" } }), Tile()] }))
  app.tick(0)
  const mounted = app.batches
  expect(mounted).toEqual([{ start: 0, count: 3, texture: undefined, shader: undefined, clip: undefined }])

  // The shader reads the view's radius from its placement and a quad's own radius from its record.
  setRadius(4)
  app.tick(16)
  expect(app.frames.at(-1)).toMatchObject({ rectWrites: 1, instanceWrites: 0, orderWrites: 0 })

  setShapeRadius(3)
  app.tick(32)
  expect(app.frames.at(-1)).toMatchObject({ rectWrites: 0, instanceWrites: 1, orderWrites: 0 })

  // A border is one more quad, so the draw order grows.
  setBorder(true)
  app.tick(48)
  expect(app.batches).toMatchObject([{ start: 0, count: 4 }])
  app.scene.dispose()
})

test("a changed view rebuilds only its part of the batches, and an unchanged paint order keeps them", () => {
  const app = fixture()
  const [radius, setRadius] = createSignal(0)
  const [marks, setMarks] = createSignal(1)
  const [height, setHeight] = createSignal(2)
  function Tile() {
    return Rect({
      height: 2, get style() { return { fill: "#ffffff", radius: radius() } },
      draw: canvas => { for (let mark = 0; mark < marks(); mark++) canvas.fillRect(mark, 0, 1, 1, "#ff0000") },
    })
  }
  function Footer() {
    return Rect({ get height() { return height() }, style: { fill: "#000000" } })
  }
  const row = () => Rect({ height: 2, style: { fill: "#00ff00" } })
  app.scene.update(() => Col({ children: [
    ...Array.from({ length: 10 }, row), Tile(), ...Array.from({ length: 10 }, row), Footer(),
  ] }))
  app.tick(0)
  expect(app.batches).toMatchObject([{ start: 0, count: 23 }])

  setRadius(1)
  app.tick(16)
  expect(app.frames.at(-1)).toMatchObject({ rectWrites: 1, orderWrites: 0 })

  setMarks(3)
  app.tick(32)
  expect(app.batches).toMatchObject([{ start: 0, count: 25 }])
  // The tile's four quads take new records, and only the trailing quads shift.
  expect(app.frames.at(-1)!.orderWrites).toBeLessThanOrEqual(25)

  setHeight(4)
  app.tick(48)
  expect(app.frames.at(-1)).toMatchObject({
    layoutPasses: 1, rectWrites: 1, orderWrites: 0, instanceWrites: 1,
  })
  expect(app.batches).toMatchObject([{ start: 0, count: 25 }])
  app.scene.dispose()
})

test("a mapped translation tracks a Signal on the frame clock and moves only the anchor", () => {
  const app = fixture()
  const phase = signal(0)
  let renders = 0
  function Marker() {
    renders++
    return Rect({
      width: 20, height: 20, onClick: noop, draw: noop,
      style: { fill: "#ff0000" },
      transform: { translateY: { source: phase, map: progress => 80 * progress * (1 - progress) } },
      transition: { transform: { delayMs: 40, durationMs: 100, easing: "linear" } },
    })
  }
  app.scene.update(() => Marker())
  app.tick(0)
  const initial = { x: 10, y: 10 }
  const moved = { x: 10, y: 30 }
  expect(app.interaction.hitTest(initial)).toBeDefined()
  phase.set(1)
  app.tick(10)
  app.tick(49)
  expect(app.frames).toHaveLength(1)
  expect(app.worldRect(0)).toEqual([0, 0, 20, 20])

  app.tick(100)
  expect(app.worldRect(0)).toEqual([0, 20, 20, 20])
  expect(app.interaction.hitTest(initial)).toBeUndefined()
  expect(app.interaction.hitTest(moved)).toBeDefined()
  expect(app.frames.at(-1)).toMatchObject({ anchorWrites: 1, rectWrites: 0, instanceWrites: 0, layoutPasses: 0, drawCallbacks: 0 })
  expect(renders).toBe(1)

  app.tick(150)
  expect(app.worldRect(0)).toEqual([0, 0, 20, 20])
  expect(app.pending).toBe(false)
  phase.set(0)
  app.tick(160)
  app.tick(250)
  expect(app.worldRect(0)?.[1]).toBe(20)
  app.scene.update(() => undefined)
  app.tick(260)
  phase.set(1)
  expect(app.pending).toBe(false)
  app.scene.dispose()
})

test("a spring moves both Rect axes and their hit region with one anchor write", () => {
  const app = fixture()
  const x = signal(0)
  const y = signal(0)
  const animation = spring()
  const marker = (horizontal = true) => Rect({
    width: 20, height: 20, draw: noop, onClick: noop,
    style: { fill: "#ff0000" },
    transform: { translateX: horizontal ? x : undefined, translateY: y },
    transition: { transform: animation },
  })
  try {
    app.scene.update(() => marker())
    app.tick(0)
    batch(() => { x.set(30); y.set(40) })
    app.tick(16)
    app.tick(96)
    const placement = app.worldRect(0)!
    expect(placement[0]).toBeGreaterThan(0)
    expect(placement[1]).toBeGreaterThan(0)
    expect(app.interaction.hitTest({ x: 1, y: 1 })).toBeUndefined()
    expect(app.interaction.hitTest({ x: placement[0] + 8, y: placement[1] + 8 })).toBeDefined()
    expect(app.frames.at(-1)).toMatchObject({
      layoutPasses: 0, drawCallbacks: 0, rectWrites: 0, anchorWrites: 1, instanceWrites: 0, orderWrites: 0, activeAnimations: 1,
    })
    app.tick(1600)
    expect(app.worldRect(0)).toEqual([30, 40, 20, 20])
    expect(app.frames.at(-1)?.activeAnimations).toBe(0)
    expect(app.pending).toBe(false)

    app.scene.update(() => marker(false))
    app.tick(1616)
    expect(app.worldRect(0)).toEqual([0, 40, 20, 20])
    x.set(50)
    expect(app.pending).toBe(false)
  } finally {
    app.scene.dispose()
  }
})

test("Rect translation and a shader bound mid-playback share the same sampled keyframes", () => {
  const app = fixture()
  const offset = createAnimatedValue(0)
  const motion = keyframes([0, 40, 0], { durationMs: 200, delayMs: 20 })
  const shader = defineShaderPaint({
    name: "shared-animation", wgsl: "", usesTime: false, uniformWords: 1,
    fields: [{ name: "offset", kind: "f32", offset: 0 }],
  })
  const marker = (paint = false) => Rect({
    width: 20, height: 20, draw: noop, onClick: noop,
    style: { fill: paint ? shader.bind({ offset }) : "#ff0000" },
    transform: { translateY: offset },
  })
  try {
    app.scene.update(() => marker())
    app.tick(0)
    offset.play(motion)
    app.tick(16)
    app.tick(56)
    expect(app.worldRect(0)).toEqual([0, 8, 20, 20])
    expect(app.frames.at(-1)).toMatchObject({ layoutPasses: 0, drawCallbacks: 0, rectWrites: 0, anchorWrites: 1, instanceWrites: 0 })

    app.scene.update(() => marker(true))
    app.tick(86)
    expect(app.worldRect(0)).toEqual([0, 20, 20, 20])
    expect(app.uniforms.get(0)).toBe(20)
    app.tick(136)
    expect(app.worldRect(0)).toEqual([0, 40, 20, 20])
    expect(app.uniforms.get(0)).toBe(40)
    expect(app.interaction.hitTest({ x: 10, y: 10 })).toBeUndefined()
    expect(app.interaction.hitTest({ x: 10, y: 50 })).toBeDefined()
    expect(app.frames.at(-1)).toMatchObject({
      layoutPasses: 0, drawCallbacks: 0, rectWrites: 0, anchorWrites: 1, instanceWrites: 0, orderWrites: 0, uniformWrites: 1,
    })

    app.tick(236)
    expect(app.worldRect(0)).toEqual([0, 0, 20, 20])
    expect(app.uniforms.get(0)).toBe(0)
    expect(app.frames.at(-1)?.activeAnimations).toBe(0)
    expect(app.pending).toBe(false)

    offset.play(motion)
    app.tick(250)
    app.tick(370)
    expect(app.worldRect(0)?.[1]).toBe(40)
    expect(app.uniforms.get(0)).toBe(40)
    app.scene.update(() => undefined)
    app.tick(386)
    expect(app.pending).toBe(false)
  } finally {
    app.scene.dispose()
  }
})

test("animated layout shares its paint sample and skips layout while its size is unchanged", () => {
  const app = fixture()
  const width = createAnimatedValue(10)
  const height = signal(12)
  const [placed, setPlaced] = createSignal(false)
  const [fixed, setFixed] = createSignal(false)
  let renders = 0
  function Strip() {
    renders++
    return Row({ children: [
      Rect({
        get width() { return fixed() ? 6 : width }, height,
        style: { fill: "#ff0000" },
        get transform() { return placed() ? { translateY: width } : undefined },
      }),
      Rect({ width: 4, height: 10, style: { fill: "#0000ff" } }),
    ] })
  }
  try {
    app.scene.update(() => Strip())
    app.tick(0)
    expect(app.worldRect(0)).toEqual([0, 0, 10, 12])
    width.animateTo(30, { delayMs: 20, durationMs: 100, easing: "linear" })
    app.tick(10)
    app.tick(29)
    expect(app.frames).toHaveLength(1)

    app.tick(80)
    expect(app.worldRect(0)).toEqual([0, 0, 20, 12])
    expect(app.worldRect(1)).toEqual([20, 0, 4, 10])
    expect(app.frames.at(-1)?.layoutPasses).toBe(1)
    expect(renders).toBe(1)

    setPlaced(true)
    app.tick(105)
    expect(app.worldRect(0)).toEqual([0, 25, 25, 12])
    expect(app.worldRect(1)).toEqual([25, 0, 4, 10])
    app.tick(130)
    expect(app.pending).toBe(false)

    height.set(16)
    app.tick(145)
    expect(app.worldRect(0)).toEqual([0, 30, 30, 16])
    expect(renders).toBe(1)

    batch(() => { setPlaced(false); setFixed(true) })
    app.tick(160)
    width.set(40)
    expect(app.pending).toBe(false)
  } finally {
    app.scene.dispose()
  }
})

test("animation controls pause and finish shared layout, transform, and shader bindings together", async () => {
  const app = fixture()
  const size = createAnimatedValue(10)
  const shader = defineShaderPaint({
    name: "controlled-animation", wgsl: "", usesTime: false, uniformWords: 1,
    fields: [{ name: "size", kind: "f32", offset: 0 }],
  })
  const paint = shader.bind({ size })
  let renders = 0
  function Marker() {
    renders++
    return Rect({ width: size, height: 12, onClick: noop,
      transform: { translateX: size, translateY: size }, style: { fill: paint },
    })
  }
  const expectSize = (expected: number) => {
    expect(app.worldRect(0)).toEqual([expected, expected, expected, 12])
    expect(app.uniforms.get(0)).toBe(expected)
    expect(app.interaction.hitTest({ x: expected + 1, y: expected + 1 })).toBeDefined()
  }
  try {
    app.scene.update(() => Marker())
    app.tick(0)
    const playback = size.animateTo(30, { durationMs: 100, easing: "linear" })
    app.tick(10)
    app.tick(60)
    expectSize(20)
    size.pause()
    app.tick(100)
    expectSize(20)
    expect(app.frames.at(-1)?.activeAnimations).toBe(0)
    expect(app.pending).toBe(false)

    // An unrelated host frame while paused must not advance any of the bindings.
    app.scene.requestFrame()
    app.tick(300)
    expectSize(20)
    expect(app.pending).toBe(false)
    size.resume()
    app.tick(500)
    expectSize(20)
    app.tick(525)
    expectSize(25)
    playback.finish()
    app.tick(526)
    expectSize(30)
    expect(app.frames.at(-1)?.activeAnimations).toBe(0)
    expect(app.pending).toBe(false)
    expect(await playback.finished).toBe("finished")
    expect(renders).toBe(1)

    const next = size.animateTo(10, { durationMs: 100, easing: "linear" })
    app.tick(550)
    app.tick(600)
    expectSize(20)
    next.cancel()
    app.tick(700)
    expectSize(20)
    expect(await next.finished).toBe("cancelled")
    expect(app.pending).toBe(false)
    playback.resume()
    playback.finish()
    expect(app.pending).toBe(false)
  } finally {
    app.scene.dispose()
  }
})

test("a presentation animation resumes and chains after completion without repainting or relayout", async () => {
  const app = fixture()
  const x = createAnimatedValue(0)
  let draws = 0
  try {
    app.scene.update(() => Rect({ width: 12, height: 12,
      transform: { translateX: x }, style: { fill: "#ff0000" }, draw() { draws++ },
    }))
    app.tick(0)
    const playback = x.animateTo(40, { durationMs: 100, easing: "linear" })
    app.tick(10)
    app.tick(60)
    x.pause()
    app.tick(100)
    expect(app.pending).toBe(false)
    x.resume()
    app.tick(500)
    app.tick(550)
    expect(await playback.finished).toBe("finished")
    expect(app.pending).toBe(false)
    expect(x.state.get()).toBe("finished")
    x.animateTo(0, { durationMs: 100, easing: "linear" })
    expect(app.pending).toBe(true)
    app.tick(600)
    app.tick(700)
    expect(app.pending).toBe(false)
    expect(draws).toBe(1)
    for (const frame of app.frames.slice(1)) {
      expect(frame).toMatchObject({ layoutPasses: 0, drawCallbacks: 0, instanceWrites: 0, orderWrites: 0 })
    }
  } finally {
    app.scene.dispose()
  }
})

test("Resizer occupies zero layout width in Row, floats above siblings, resizes via drag/keys, and keeps sibling state when toggled", () => {
  const app = fixture(nativePointer)
  const [sidebarWidth, setSidebarWidth] = createSignal(28)
  const [sidebarOpen, setSidebarOpen] = createSignal(true)
  let mainMounts = 0
  let mainUnmounts = 0
  let lastMainWidth = 0

  function MainPane() {
    onMount(() => { mainMounts++ })
    onCleanup(() => { mainUnmounts++ })
    return Rect({
      grow: 1,
      style: { fill: "#223344" },
      draw(_canvas, size) { lastMainWidth = size.width },
    })
  }

  try {
    app.scene.update(() => Row({
      width: 80,
      height: 80,
      align: "stretch",
      children: [
        Show({
          get when() { return sidebarOpen() },
          get children() {
            return [
              Rect({ get width() { return sidebarWidth() }, style: { fill: "#443322" } }),
              Resizer({
                get value() { return sidebarWidth() },
                onChange: setSidebarWidth,
                min: 12,
                max: 56,
              }),
            ]
          },
        }),
        MainPane(),
      ],
    }))
    app.tick(0)

    // Sidebar (28) + Resizer (0) + MainPane (52) = 80 with zero transparent gap.
    expect(lastMainWidth).toBe(52)
    expect([mainMounts, mainUnmounts]).toEqual([1, 0])

    // Hovering right side of the seam (+2px into MainPane) still hits the zIndex=1 Resizer above MainPane!
    app.input!.send("pointermove", 30, 40)
    app.tick(16)
    expect(app.input!.cursor).toBe("ew-resize")

    // Dragging right increases sidebarWidth smoothly and shrinks MainPane flush against it.
    app.input!.send("pointerdown", 30, 40)
    app.input!.send("pointermove", 42, 40)
    app.tick(32)
    expect(sidebarWidth()).toBe(40)
    expect(lastMainWidth).toBe(40)

    // Clamping past max (56) and releasing works accurately.
    app.input!.send("pointermove", 72, 40)
    app.tick(48)
    expect(sidebarWidth()).toBe(56)
    expect(lastMainWidth).toBe(24)
    app.input!.send("pointerup", 72, 40)

    // Keyboard arrow nudging + Home/End shortcuts.
    app.input!.keyDown!("Home")
    app.tick(64)
    expect(sidebarWidth()).toBe(12)
    app.input!.keyDown!("ArrowRight")
    app.tick(80)
    expect(sidebarWidth()).toBe(20)

    // Hiding the sidebar via <Show> expands MainPane to 80px WITHOUT remounting MainPane!
    setSidebarOpen(false)
    app.tick(96)
    expect(lastMainWidth).toBe(80)
    expect([mainMounts, mainUnmounts]).toEqual([1, 0])
  } finally {
    app.scene.dispose()
  }
})

test("Resizer supports vertical edge='end' drawers, onResize deltas, and partial-seam on-demand handle rendering", () => {
  const app = fixture(nativePointer)
  const [drawerHeight, setDrawerHeight] = createSignal(24)
  let totalDelta = 0
  let handleMounts = 0
  let handleUnmounts = 0
  let lastOffset: number | undefined
  let lastLength = 0
  let paneClicks = 0

  function Handle() {
    onMount(() => { handleMounts++ })
    onCleanup(() => { handleUnmounts++ })
    return Rect({ width: 24, height: 4, style: { fill: "accent", radius: 2 } })
  }

  try {
    app.scene.update(() => Col({
      width: 80,
      height: 80,
      align: "stretch",
      children: [
        Rect({ grow: 1, style: { fill: "#223344" }, onClick: () => { paneClicks++ } }),
        Resizer({
          axis: "vertical",
          edge: "end",
          get value() { return drawerHeight() },
          onChange: setDrawerHeight,
          onResize: d => { totalDelta += d },
          min: 10,
          max: 60,
          hitSize: 10,
          length: 30,
          children: ({ hovered, dragging, pointerOffset, length }) => Show({
            get when() {
              lastOffset = pointerOffset.get()
              lastLength = length.get()
              return hovered.get() || dragging.get()
            },
            get children() { return Handle() },
          }),
        }),
        Rect({ get height() { return drawerHeight() }, style: { fill: "#443322" }, onClick: () => { paneClicks++ } }),
      ],
    }))
    app.tick(0)

    // Seam is at y = 56 (80 - 24). Centered 30px segment covers x ∈ [25, 55], y ∈ [51, 61].
    expect(lastLength).toBe(30)
    expect([handleMounts, handleUnmounts]).toEqual([0, 0])

    // Moving & clicking on the seam OUTSIDE x ∈ [25, 55] passes through to the pane with zero extra frames.
    app.input!.send("pointermove", 8, 56)
    expect(app.pending).toBe(false)
    expect(app.input!.cursor).toBe("default")
    app.input!.send("pointerdown", 8, 56)
    app.input!.send("pointerup", 8, 56)
    expect(paneClicks).toBe(1)

    // Hovering INSIDE the centered 30px segment activates ns-resize cursor & mounts handle on demand.
    app.input!.send("pointermove", 40, 56)
    app.tick(16)
    expect(app.input!.cursor).toBe("ns-resize")
    expect(lastOffset).toBe(15)
    expect([handleMounts, handleUnmounts]).toEqual([1, 0])

    // Dragging UP (-14px) with edge="end" INCREASES bottom drawerHeight from 24 to 38!
    app.input!.send("pointerdown", 40, 56)
    app.input!.send("pointermove", 40, 42)
    app.tick(32)
    expect(drawerHeight()).toBe(38)
    expect(totalDelta).toBe(14)
    app.input!.send("pointerup", 40, 42)
    expect(app.pending).toBe(false)
    expect([handleMounts, handleUnmounts]).toEqual([1, 0])

    // Moving away unmounts the on-demand handle and restores default cursor.
    app.input!.send("pointermove", 40, 10)
    app.tick(48)
    expect(app.input!.cursor).toBe("default")
    expect([handleMounts, handleUnmounts]).toEqual([1, 1])
  } finally {
    app.scene.dispose()
  }
})

function nativePointer(interaction: SceneInteraction): TestInput {
  let cursor: PointerCursor = "default"
  const input = new NativeInput({
    setWindowTextInput: noop, writeWindowClipboard: noop, setWindowCursor: next => { cursor = next }, openWindowURL: noop,
  }, interaction, () => ({ width: 80, height: 80, scale: 1, visible: true, focused: true, dark: false }), text,
  error => { throw error })
  return {
    get cursor() { return cursor },
    focus: input.focus,
    pointer: input.pointer,
    keyDown(key) {
      input.handle({ type: "keydown", key, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, repeat: false })
    },
    send(type, x = 10, y = 10, { earlier, ...state } = {}) {
      input.handle({ type, x, y, button: 0, ...state,
        coalescedPositions: earlier && Float64Array.from(earlier.flatMap(({ x, y }) => [x, y])) })
    },
    sendWheel(delta, state) {
      input.handle({ type: "wheel", x: 10, y: 10, deltaX: delta.x, deltaY: delta.y, ...state })
    },
  }
}

function webPointer(interaction: SceneInteraction): TestInput {
  let captured = false
  const style = { cursor: "crosshair", getPropertyPriority: () => "", setProperty(_: string, value: string) { this.cursor = value } }
  const element = Object.assign(new EventTarget(), {
    clientWidth: 80, clientHeight: 80, style,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 80, height: 80 }),
    setPointerCapture() { captured = true },
    releasePointerCapture() { captured = false },
    hasPointerCapture() { return captured },
  })
  const pointer = new PointerInput(element as unknown as HTMLCanvasElement, interaction, error => { throw error })
  return {
    get cursor() { return style.cursor },
    pointer,
    send(type, x = 10, y = 10, { earlier, ...state } = {}) {
      element.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), {
        clientX: x, clientY: y, pointerId: 1, isPrimary: true, pointerType: "mouse", button: 0,
        buttons: type === "pointerdown" || (type === "pointermove" && captured) ? 1 : 0, ...state,
        getCoalescedEvents: earlier && (() => earlier.map(({ x, y }) => ({ clientX: x, clientY: y }))),
      }))
    },
    sendWheel(delta, { x = 10, y = 10, ...state } = {}) {
      return !element.dispatchEvent(Object.assign(new Event("wheel", { cancelable: true }), {
        clientX: x, clientY: y, deltaMode: 0, deltaX: delta.x, deltaY: delta.y, ...state,
      }))
    },
  }
}

test("Web and native resolve a descendant cursor and update it under a stationary pointer", () => {
  for (const makeInput of [nativePointer, webPointer]) {
    const app = fixture(makeInput)
    const hover: boolean[] = []
    let presses = 0
    const [cursor, setCursor] = createSignal<PointerCursor>("text")
    try {
      app.scene.update(() => Row({
        cursor: "pointer", height: 30, children: [
          Rect({ width: 30, height: 30, interact: t => [
            t.on("pointerdown", noop),
            t.on("pointerup", () => { presses++ }),
          ] }),
          Rect({ width: 30, height: 30, get cursor() { return cursor() },
            onPointerEnter: () => hover.push(true),
            onPointerLeave: () => hover.push(false),
          }),
        ],
      }))
      app.tick(0)
      const input = app.input!
      const original = input.cursor
      input.send("pointermove", 10, 10)
      expect(input.cursor).toBe("pointer")
      input.send("pointerdown", 10, 10)
      input.send("pointerup", 10, 10)
      expect(presses).toBe(1)
      input.send("pointermove", 40, 10)
      expect(input.cursor).toBe("text")
      expect(hover).toEqual([true])

      const framesBeforeCursor = app.frames.length
      setCursor("default")
      app.tick(16)
      expect(input.cursor).toBe("default")
      if (app.frames.length > framesBeforeCursor) expect(app.frames.at(-1)?.layoutPasses).toBe(0)
      input.send("pointerleave")
      expect(input.cursor).toBe(original)
      expect(hover).toEqual([true, false])
    } finally { app.scene.dispose() }
  }
})

test("web hover stays active when the pointer moves between the canvas and its accessibility mirror", () => {
  const canvas = Object.assign(new EventTarget(), {
    clientWidth: 80, clientHeight: 80, style: {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 80, height: 80 }),
  }) as unknown as HTMLCanvasElement
  const mirror = new EventTarget() as HTMLElement
  const hover: (Point | undefined)[] = []
  const pointer = new PointerInput(canvas, {
    hitTest: () => undefined, outsidePointerDown: () => false, contextMenuAt: () => false, scroll: () => false,
    resolveHover: point => { hover.push(point); return undefined },
  }, error => { throw error }, mirror)
  try {
    canvas.dispatchEvent(Object.assign(new Event("pointermove"), {
      isPrimary: true, pointerId: 1, pointerType: "mouse", clientX: 10, clientY: 20,
    }))
    canvas.dispatchEvent(Object.assign(new Event("pointerleave"), { isPrimary: true, relatedTarget: mirror }))
    mirror.dispatchEvent(Object.assign(new Event("pointerleave"), { isPrimary: true, relatedTarget: canvas }))
    expect(hover).toEqual([{ x: 10, y: 20 }])
    canvas.dispatchEvent(Object.assign(new Event("pointerleave"), { isPrimary: true, relatedTarget: null }))
    expect(hover).toEqual([{ x: 10, y: 20 }, undefined])
  } finally { pointer.dispose() }
})

test("native and Web input forward horizontal wheels and Shift+wheel", () => {
  const hadWheelEvent = typeof WheelEvent !== "undefined"
  if (!hadWheelEvent) Reflect.set(globalThis, "WheelEvent", { DOM_DELTA_LINE: 1, DOM_DELTA_PAGE: 2 })
  try {
    for (const makeInput of [nativePointer, webPointer]) {
      const app = fixture(makeInput)
      const [offsetX, setOffsetX] = createSignal(0)
      try {
        app.scene.update(() => ScrollView({
          axis: "horizontal", height: 40, get offsetX() { return offsetX() }, onScrollX: setOffsetX,
          children: Rect({ width: 200, height: 40 }),
        }))
        app.tick(0)
        app.input!.sendWheel({ x: 12, y: 0 })
        app.tick(16)
        expect(offsetX()).toBe(12)
        app.input!.sendWheel({ x: 0, y: 20 }, { shiftKey: true })
        app.tick(32)
        expect(offsetX()).toBe(32)
      } finally {
        app.scene.dispose()
      }
    }
  } finally {
    if (!hadWheelEvent) Reflect.deleteProperty(globalThis, "WheelEvent")
  }
})

test("custom Ctrl+wheel receives transformed coordinates without scrolling the nested view", () => {
  const hadWheelEvent = typeof WheelEvent !== "undefined"
  if (!hadWheelEvent) Reflect.set(globalThis, "WheelEvent", { DOM_DELTA_LINE: 1, DOM_DELTA_PAGE: 2 })
  try {
    for (const makeInput of [nativePointer, webPointer]) {
      const app = fixture(makeInput)
      const [offset, setOffset] = createSignal(0)
      const wheels: WheelInputEvent[] = []
      let consume = true
      try {
        app.scene.update(() => Col({
          height: 60, padding: 4, transform: { translateX: 8, translateY: 5 },
          onWheel(event) {
            wheels.push(event)
            return consume ? { x: event.deltaX, y: event.deltaY } : 0
          },
          children: ScrollView({ height: 25, get offset() { return offset() }, onScroll: setOffset, children: Rect({ height: 120 }) }),
        }))
        app.tick(0)
        const point = { x: 22, y: 13 }
        const modifiers = { ctrlKey: true, altKey: true, metaKey: true, shiftKey: true }
        const handled = app.input!.sendWheel({ x: 2, y: 16 }, { ...point, ...modifiers })
        expect(wheels).toMatchObject([{
          ...modifiers, buttons: 0, position: { x: 14, y: 8 }, canvasPosition: point,
          size: { width: 80, height: 60 }, deltaX: 2, deltaY: 16, precise: true, inverted: false,
        }])
        expect(typeof wheels[0].timestamp).toBe("number")
        expect(offset()).toBe(0)
        if (makeInput === webPointer) expect(handled).toBe(true)

        consume = false
        const unhandled = app.input!.sendWheel({ x: 0, y: 20 }, { ...point, ctrlKey: true })
        expect(offset()).toBe(0)
        if (makeInput === webPointer) expect(unhandled).toBe(false)

        app.input!.sendWheel({ x: 0, y: 12 }, point)
        app.tick(16)
        expect(offset()).toBe(12)
        expect(wheels).toHaveLength(2)
      } finally {
        app.scene.dispose()
      }
    }
  } finally {
    if (!hadWheelEvent) Reflect.deleteProperty(globalThis, "WheelEvent")
  }
})

test("Rect color signals update only their paint records and detach when replaced or removed", () => {
  const app = fixture()
  const fill = signal<PaintColor>("#ff0000")
  const edge = signal<PaintColor>("#00ff00")
  const replacement = signal<PaintColor>("#00ff00")
  let renders = 0
  function Swatch({ color }: { color: typeof edge }) {
    renders++
    return Rect({ width: 40, height: 20, style: { fill, border: { width: 1, color } } })
  }

  app.scene.update(() => Col({ children: [Swatch({ color: edge }), Rect({ height: 20, style: { fill: "#ffffff" } })] }))
  app.tick(0)
  expect(app.colors.get(0)).toEqual([1, 0, 0, 1])
  expect(app.colors.get(1)).toEqual([0, 1, 0, 1])
  fill.set("#0000ff")
  app.tick(16)
  expect(app.colors.get(0)).toEqual([0, 0, 1, 1])
  expect(app.frames.at(-1)).toMatchObject({
    layoutPasses: 0, rectWrites: 0, orderWrites: 0, instanceWrites: 1, drawCallbacks: 0,
    batchRebuilds: 0, batchItemsScanned: 0, batchRebuildMs: 0,
  })
  edge.set("#ffffff")
  app.tick(32)
  expect(app.colors.get(1)).toEqual([1, 1, 1, 1])
  expect(app.frames.at(-1)).toMatchObject({ layoutPasses: 0, instanceWrites: 1 })
  expect(renders).toBe(1)
  fill.set("#0000ff")
  expect(app.pending).toBe(false)

  app.scene.update(() => Col({ children: [Swatch({ color: replacement }), Rect({ height: 20, style: { fill: "#ffffff" } })] }))
  app.tick(48)
  edge.set("#ff0000")
  expect(app.pending).toBe(false)
  replacement.set("#000000")
  app.tick(64)
  expect(app.colors.get(1)).toEqual([0, 0, 0, 1])

  app.scene.update(() => undefined)
  app.tick(80)
  fill.set("#ffffff")
  replacement.set("#ffffff")
  expect(app.pending).toBe(false)
  app.scene.dispose()
})

test("Rect hover retargets color transitions from the displayed value and stops on completion", () => {
  const app = fixture(nativePointer)
  const base = signal<PaintColor>("#000000")
  const hover = signal<PaintColor>("#ffffff")
  app.scene.update(() => Rect({
    width: 40, height: 20,
    style: { fill: base, hover: { fill: hover } },
    transition: { colors: { durationMs: 100, easing: "linear" } },
  }))
  app.tick(0)
  app.input!.send("pointermove")
  app.tick(10)
  app.tick(60)
  const midpoint = app.colors.get(0)!
  expect(midpoint[0]).toBeCloseTo(.5)
  expect(app.frames.at(-1)).toMatchObject({ layoutPasses: 0, instanceWrites: 1, activeAnimations: 1 })

  base.set("#ff0000")
  app.input!.send("pointerleave")
  app.tick(60)
  expect(app.colors.get(0)).toEqual(midpoint)
  app.tick(110)
  expect(app.colors.get(0)![0]).toBeCloseTo(.75)
  expect(app.colors.get(0)![1]).toBeCloseTo(.25)
  app.tick(160)
  expect(app.colors.get(0)).toEqual([1, 0, 0, 1])
  expect(app.frames.at(-1)?.activeAnimations).toBe(0)
  expect(app.pending).toBe(false)
  hover.set("#00ff00")
  expect(app.pending).toBe(false)
  app.input!.send("pointermove")
  app.tick(200)
  app.tick(300)
  expect(app.colors.get(0)).toEqual([0, 1, 0, 1])
  expect(app.pending).toBe(false)
  app.scene.dispose()
})

test("a hover-only fill fades to transparent using the same paint record", () => {
  const app = fixture(nativePointer)
  app.scene.update(() => Rect({
    width: 40, height: 20,
    style: { hover: { fill: "#ff0000" } },
    transition: { colors: { durationMs: 100, easing: "linear" } },
  }))
  app.tick(0)
  expect(app.colors.get(0)).toEqual([0, 0, 0, 0])
  app.input!.send("pointermove")
  app.tick(10)
  app.tick(60)
  expect(app.colors.get(0)?.slice(0, 3)).toEqual([1, 0, 0])
  expect(app.colors.get(0)?.[3]).toBeCloseTo(.5)
  expect(app.frames.at(-1)).toMatchObject({ orderWrites: 0, rectWrites: 0, instanceWrites: 1 })
  app.input!.send("pointerleave")
  app.tick(60)
  app.tick(160)
  expect(app.colors.get(0)).toEqual([0, 0, 0, 0])
  expect(app.frames.at(-1)?.orderWrites).toBe(0)
  expect(app.pending).toBe(false)
  app.scene.dispose()
})

test("removing a container fill fades out without measuring its children", () => {
  const app = fixture()
  const colors = { durationMs: 100, easing: "linear" as const }
  const [fill, setFill] = createSignal<PaintColor | undefined>("#ff0000")
  app.scene.update(() => Row({ width: 40, height: 20, get style() { return { fill: fill() } }, transition: { colors } }))
  app.tick(0)
  setFill(undefined)
  app.tick(10)
  expect(app.colors.get(0)).toEqual([1, 0, 0, 1])
  app.tick(60)
  expect(app.colors.get(0)?.[3]).toBeCloseTo(.5)
  expect(app.frames.at(-1)).toMatchObject({ layoutPasses: 0, activeAnimations: 1 })
  app.tick(110)
  expect(app.frames.at(-1)).toMatchObject({ layoutPasses: 0, activeAnimations: 0, drawCalls: 0 })
  expect(app.pending).toBe(false)
  app.scene.dispose()
})

test("rounding a container updates hover under a stationary pointer without layout", () => {
  const app = fixture(nativePointer)
  const [radius, setRadius] = createSignal(0)
  app.scene.update(() => Row({ width: 40, height: 40,
    get style() { return { fill: "#000000", radius: radius(), hover: { fill: "#ff0000" } } },
  }))
  app.tick(0)
  app.input!.send("pointermove", 1, 1)
  app.tick(16)
  expect(app.colors.get(0)).toEqual([1, 0, 0, 1])
  setRadius(20)
  app.tick(32)
  expect(app.colors.get(0)).toEqual([0, 0, 0, 1])
  expect(app.frames.at(-1)?.layoutPasses).toBe(0)
  expect(app.pending).toBe(false)
  app.scene.dispose()
})

test("container colors respond to pointer capture and tab focus independently", () => {
  const app = fixture(nativePointer)
  app.scene.update(() => Col({ children: [
    Row({ width: 40, height: 20, onClick: noop, onKeyDown: noop, style: {
      fill: "#000000", border: { width: 1, color: "#000000" },
      hover: { fill: "#00ff00", borderColor: "#00ff00" },
      pressed: { fill: "#ff0000" }, focused: { borderColor: "#0000ff" },
    } }),
    Row({ height: 20, onKeyDown: noop }),
  ] }))
  app.tick(0)
  app.input!.keyDown!("Tab")
  app.tick(16)
  expect(app.colors.get(1)).toEqual([0, 0, 1, 1])
  app.input!.send("pointermove")
  app.tick(32)
  expect(app.colors.get(0)).toEqual([0, 1, 0, 1])
  expect(app.colors.get(1)).toEqual([0, 0, 1, 1])
  app.input!.send("pointerdown")
  app.tick(48)
  expect(app.colors.get(0)).toEqual([1, 0, 0, 1])
  app.input!.send("pointerup")
  app.tick(64)
  expect(app.colors.get(0)).toEqual([0, 1, 0, 1])
  app.input!.keyDown!("Tab")
  app.tick(80)
  expect(app.colors.get(1)).toEqual([0, 1, 0, 1])
  for (const frame of app.frames.slice(1)) {
    expect(frame).toMatchObject({ layoutPasses: 0, rectWrites: 0, orderWrites: 0 })
  }
  app.scene.dispose()
})

test("passive hover targets respect clipping and cannot capture pointer presses", () => {
  const app = fixture(nativePointer)
  const [open, setOpen] = createSignal(true)
  const events: string[] = []
  const view = () => Col({ children: [
    Rect({ height: 60, interact: t => [
      t.on("pointerdown", e => events.push(e.type)),
      t.on("pointerup", e => events.push(e.type)),
    ] }),
    Overlay({ get open() { return open() }, width: 30, placement: { kind: "absolute", x: 0, y: 0 }, get children() {
      return ScrollView({ height: 20, children: Rect({ width: 30, height: 40, style: { hover: { fill: "#ff0000" } } }) })
    } }),
  ] })
  app.scene.update(() => view())
  app.tick(0)
  const inside = { x: 10, y: 10 }
  const clipped = { x: 10, y: 25 }
  const passive = app.interaction.hitTest(inside, "hover")!
  expect(passive.acceptsButton(0)).toBe(false)
  expect(app.interaction.hitTest(inside)).toBeUndefined()
  expect(app.interaction.hitTest(clipped, "hover")).not.toBe(passive)
  app.input!.send("pointermove")
  expect(passive.interaction.hovered.get()).toBe(true)
  app.tick(16)
  expect([...app.colors.values()]).toContainEqual([1, 0, 0, 1])
  app.input!.send("pointerdown")
  app.input!.send("pointerup")
  expect(passive.interaction.pressed.get()).toBe(false)

  setOpen(false)
  app.tick(32)
  expect(passive.interaction.hovered.get()).toBe(false)
  expect(passive.allowed()).toBe(false)
  app.input!.send("pointerdown")
  app.input!.send("pointerup")
  expect(events).toEqual(["down", "up"])
  app.scene.dispose()
})

for (const [platform, input] of [["Web", webPointer], ["native", nativePointer]] as const) {
  test(`${platform} sends hover coordinates and lets a canvas capture the middle button over a primary control`, () => {
    const app = fixture(input)
    const hovered: HoverInputEvent[] = []
    const presses: PointerInputEvent[] = []
    const drags: PointerInputEvent[] = []
    try {
      app.scene.update(() => Row({
        height: 50, padding: 5,
        interact: t => [
          t.on("pointerdown", e => drags.push(e), { buttons: [1] }),
          t.on("pointermove", e => { if (e.buttons !== 0) drags.push(e) }),
          t.on("pointerup", e => drags.push(e)),
          t.on("pointercancel", e => drags.push(e)),
        ],
        children: Rect({
          width: 30, height: 25, transform: { translateX: 10 },
          interact: t => [
            t.on("pointermove", event => {
              if (event.buttons === 0) {
                hovered.push({
                  altKey: event.altKey, ctrlKey: event.ctrlKey, metaKey: event.metaKey, shiftKey: event.shiftKey,
                  buttons: event.buttons, position: event.position, canvasPosition: event.canvasPosition, size: event.size,
                })
              }
            }),
            t.on("pointerdown", event => presses.push(event)),
            t.on("pointerup", event => presses.push(event)),
          ],
        }),
      }))
      app.tick(0)
      const send = app.input!.send
      const modifiers = { altKey: true, ctrlKey: true, metaKey: true, shiftKey: true }
      send("pointermove", 20, 10, modifiers)
      expect(hovered).toEqual([{
        ...modifiers, buttons: 0, position: { x: 5, y: 5 }, canvasPosition: { x: 20, y: 10 },
        size: { width: 30, height: 25 },
      }])

      send("pointerdown", 20, 10, { ...modifiers, button: 1, buttons: 4 })
      send("pointermove", 92, 58, { ...modifiers, button: -1, buttons: 4 })
      send("pointerup", 92, 58, { button: 1, buttons: 0 })
      expect(presses).toHaveLength(0)
      expect(drags.map(event => [event.type, event.button, event.buttons, event.inside])).toEqual([
        ["down", 1, 4, true], ["move", 1, 4, false], ["up", 1, 0, false],
      ])
      expect(drags[1]).toMatchObject({ ...modifiers, position: { x: 92, y: 58 }, canvasPosition: { x: 92, y: 58 } })

      send("pointerdown", 20, 10)
      send("pointerup", 20, 10)
      expect(presses.map(event => [event.type, event.button])).toEqual([["down", 0], ["up", 0]])

      send("pointerdown", 20, 10, { button: 1, buttons: 4 })
      send("pointermove", 28, 12, { button: -1, buttons: 4 })
      send("pointercancel")
      expect(drags.at(-1)).toMatchObject({ type: "cancel", button: 1, buttons: 0, inside: false, canvasPosition: { x: 28, y: 12 } })
    } finally {
      app.scene.dispose()
    }
  })

  test(`${platform} hover leaves pointer capture to the interactive Rect underneath`, () => {
    const app = fixture(input)
    const events: string[] = []
    app.scene.update(() => Col({ children: [
      Rect({ width: 40, height: 20, interact: t => [
        t.on("pointerdown", event => events.push(event.type)),
        t.on("pointerup", event => events.push(event.type)),
      ] }),
      Col({ contentOffset: () => ({ x: 0, y: -20 }), children:
        Rect({ width: 40, height: 20, style: { hover: { fill: "#ff0000" } } }),
      }),
    ] }))
    app.tick(0)
    const point = { x: 10, y: 10 }
    const hovered = app.interaction.hitTest(point, "hover")!
    const pressed = app.interaction.hitTest(point)!
    expect(hovered).not.toBe(pressed)
    expect(hovered.acceptsButton(0)).toBe(false)
    app.input!.send("pointermove")
    expect(hovered.interaction.hovered.get()).toBe(true)
    app.input!.send("pointerdown")
    expect(hovered.interaction.pressed.get()).toBe(false)
    expect(pressed.interaction.pressed.get()).toBe(true)
    app.input!.send("pointerup")
    expect(events).toEqual(["down", "up"])

    if (platform === "Web") {
      app.input!.send("pointermove", 10, 10, { pointerType: "touch" })
      expect(hovered.interaction.hovered.get()).toBe(false)
    }
    app.scene.dispose()
  })

  test(`${platform} terminates a capture once when the raw handler is removed or the target unmounts`, () => {
    const app = fixture(input)
    const [mounted, setMounted] = createSignal(true)
    const [disabled, setDisabled] = createSignal(false)
    const raw: PointerInputEvent[] = []
    const handler = (event: PointerInputEvent) => raw.push(event)
    const sub = (t: { on(type: any, fn: (e: PointerInputEvent) => void): () => void }) => [
      t.on("pointerdown", handler),
      t.on("pointermove", e => { if (e.buttons !== 0) handler(e) }),
      t.on("pointerup", handler),
      t.on("pointercancel", handler),
    ]
    let clicks = 0
    try {
      app.scene.update(() => Col({ children: () => mounted() &&
        Rect({ width: 40, height: 25, cursor: "pointer",
          get interact() { return disabled() ? undefined : sub },
          onClick: () => { clicks++ },
        }),
      }))
      app.tick(0)
      const send = app.input!.send
      send("pointerdown", 10, 10)
      send("pointermove", 16, 10)
      setDisabled(true)
      app.tick(16)
      send("pointerup", 16, 10)
      expect(raw.map(event => event.type)).toEqual(["down", "move", "cancel"])
      expect(raw.at(-1)).toMatchObject({ inside: false, buttons: 0, dragThresholdReached: true })
      expect(clicks).toBe(0)

      raw.length = 0
      setDisabled(false)
      app.tick(32)
      const target = app.interaction.hitTest({ x: 10, y: 10 })!
      send("pointerdown", 10, 10)
      setMounted(false)
      app.tick(48)
      expect(target.interaction.pressed.get()).toBe(false)
      send("pointercancel")
      send("pointerup", 10, 10)
      expect(raw.map(event => event.type)).toEqual(["down", "cancel"])
      expect(clicks).toBe(0)
    } finally { app.scene.dispose() }
  })

  test(`${platform} refreshes hover when capture cancels on reconcile without target layout changes`, () => {
    const app = fixture(input)
    const [disabled, setDisabled] = createSignal(false)
    const siblingHover: boolean[] = []
    const sub = (t: { on(type: "pointerdown", fn: () => void): () => void }) => t.on("pointerdown", noop)
    try {
      app.scene.update(() => Col({ children: [
        Rect({ width: 40, height: 20, cursor: "pointer", get interact() { return disabled() ? undefined : sub } }),
        Rect({ width: 40, height: 20,
          onPointerEnter: () => siblingHover.push(true),
          onPointerLeave: () => siblingHover.push(false),
        }),
      ] }))
      app.tick(0)
      const send = app.input!.send
      send("pointerdown", 10, 10)
      send("pointermove", 10, 30)
      expect(siblingHover).toEqual([])

      // Disabling interact keeps the chunk pointer target alive (cursor remains), so hitTestChanged is false.
      setDisabled(true)
      app.tick(16)
      expect(siblingHover).toEqual([true])
    } finally { app.scene.dispose() }
  })

  test(`${platform} keeps a coalesced excursion for drag recognition and delivers just the latest move`, () => {
    const app = fixture(input)
    const raw: PointerInputEvent[] = []
    let clicks = 0
    try {
      app.scene.update(() => Rect({ width: 40, height: 25,
        interact: t => [
          t.on("pointerdown", event => raw.push(event)),
          t.on("pointermove", event => { if (event.buttons !== 0) raw.push(event) }),
          t.on("pointerup", event => raw.push(event)),
        ],
        onClick: () => { clicks++ },
      }))
      app.tick(0)
      const send = app.input!.send
      send("pointerdown", 10, 10)
      send("pointermove", 10, 10, { button: -1, earlier: [{ x: 14, y: 10 }, { x: 11, y: 10 }] })
      send("pointerup", 10, 10)
      expect(raw.map(event => [event.type, event.dragThresholdReached, event.canvasPosition.x])).toEqual([
        ["down", false, 10], ["move", true, 10], ["up", true, 10],
      ])
      expect(clicks).toBe(0)

      send("pointerdown", 10, 10)
      send("pointermove", 12, 10)
      send("pointerup", 10, 10)
      expect(clicks).toBe(1)
    } finally { app.scene.dispose() }
  })
}

test("Web ends a middle drag when that button is released with the primary button still held", () => {
  const app = fixture(webPointer)
  const events: PointerInputEvent[] = []
  try {
    app.scene.update(() => Rect({ width: 40, height: 25,
      interact: t => [
        t.on("pointerdown", event => events.push(event), { buttons: [1] }),
        t.on("pointermove", event => { if (event.buttons !== 0) events.push(event) }),
        t.on("pointerup", event => events.push(event)),
      ],
    }))
    app.tick(0)
    const send = app.input!.send
    send("pointerdown", 10, 10, { button: 1, buttons: 4 })
    send("pointermove", 12, 10, { button: 0, buttons: 5 })
    send("pointermove", 14, 10, { button: 1, buttons: 1 })
    send("pointerup", 14, 10, { button: 0, buttons: 0 })
    expect(events.map(event => [event.type, event.button, event.buttons])).toEqual([
      ["down", 1, 4], ["move", 1, 5], ["up", 1, 1],
    ])
  } finally {
    app.scene.dispose()
  }
})

test("a toggle thumb slides by transform without layout or draw callbacks", () => {
  const app = fixture(nativePointer)
  const [checked, setChecked] = createSignal(false)
  const click = () => {
    app.input!.send("pointerdown")
    app.input!.send("pointerup")
  }
  try {
    app.scene.update(() => Row({
      width: 40, height: 22, padding: 2,
      get style() { return { fill: checked() ? "accent" : "track", radius: 11 } },
      onClick: () => setChecked(!checked()),
      children: Rect({
        width: 18, height: 18,
        style: { fill: "thumb", radius: 9 },
        get transform() { return { translateX: checked() ? 18 : 0 } },
        transition: { transform: spring() },
      }),
    }))
    app.tick(0)
    app.input!.send("pointerdown", 10, 10)
    app.input!.send("pointermove", 50, 10)
    app.input!.send("pointerup", 50, 10)
    expect(checked()).toBe(false)
    click()
    expect(checked()).toBe(true)
    app.tick(16)
    app.tick(64)
    click()
    expect(checked()).toBe(false)
    app.tick(64)
    expect(app.frames.at(-1)).toMatchObject({ layoutPasses: 0, drawCallbacks: 0 })
  } finally {
    app.scene.dispose()
  }
})

test("one-key transition animates transform, opacity, and colors together and automatically respects reduced motion", () => {
  const theme = signal({ ...lightTheme, motion: { reduce: false } })
  const app = fixture(nativePointer, theme)
  const [active, setActive] = createSignal(false)
  try {
    app.scene.update(() => Rect({
      width: 40, height: 20,
      get style() { return { fill: active() ? "#ffffff" : "#000000" } },
      get transform() { return { translateX: active() ? 20 : 0 } },
      get opacity() { return active() ? 0.5 : 1 },
      transition: { durationMs: 100, easing: "linear" },
    }))
    app.tick(0)
    expect(app.colors.get(0)).toEqual([0, 0, 0, 1])
    expect(app.worldRect(0)).toEqual([0, 0, 40, 20])
    expect(app.batches[0].composition?.opacity).toBe(1)

    setActive(true)
    app.tick(10)
    app.tick(60)
    expect(app.colors.get(0)![0]).toBeCloseTo(0.5)
    expect(app.worldRect(0)![0]).toBeCloseTo(10)
    expect(app.batches[0].composition?.opacity).toBeCloseTo(0.75)

    app.tick(110)
    expect(app.colors.get(0)).toEqual([1, 1, 1, 1])
    expect(app.worldRect(0)).toEqual([20, 0, 40, 20])
    expect(app.batches[0].composition?.opacity).toBe(0.5)

    // Enabling reduced motion collapses subsequent declarative transitions to immediate changes.
    theme.set({ ...lightTheme, motion: { reduce: true } })
    app.tick(120)
    setActive(false)
    app.tick(130)
    expect(app.colors.get(0)).toEqual([0, 0, 0, 1])
    expect(app.worldRect(0)).toEqual([0, 0, 40, 20])
    expect(app.batches[0].composition?.opacity).toBe(1)
    expect(app.pending).toBe(false)
  } finally {
    app.scene.dispose()
  }
})

test("groupHover opacity smoothly transitions when transition.opacity is configured", () => {
  const app = fixture(nativePointer)
  try {
    app.scene.update(() => Col({
      width: 40, height: 20, hoverGroup: true,
      children: Rect({
        width: 40, height: 20, opacity: 0,
        groupHover: { opacity: 1 },
        style: { fill: "#ff0000" },
        transition: { opacity: { durationMs: 100, easing: "linear" } },
      }),
    }))
    app.tick(0)
    expect(app.batches).toHaveLength(0)

    app.input!.send("pointermove", 10, 10)
    app.tick(10)
    app.tick(60)
    expect(app.batches[0].composition?.opacity).toBeCloseTo(0.5)
    app.tick(110)
    expect(app.batches[0].composition?.opacity).toBe(1)

    app.input!.send("pointerleave")
    app.tick(120)
    app.tick(170)
    expect(app.batches[0].composition?.opacity).toBeCloseTo(0.5)
    app.tick(220)
    expect(app.batches).toHaveLength(0)
    expect(app.pending).toBe(false)
  } finally {
    app.scene.dispose()
  }
})

test("an inset shadow records one quad over the fill with its offset and spread, and an outer shadow does not", () => {
  const app = fixture()
  try {
    app.scene.update(() => Rect({
      width: 40, height: 20,
      style: { fill: "surface", radius: 10, shadow: [{ inset: true, color: "text", offsetX: 3, offsetY: 2, blur: 4, spread: 1 }] },
    }))
    app.tick(0)
    const quads = [...app.colors.values()]
    expect(quads.filter(paint => paint[1] === 3 && paint[2] === 2 && paint[3] === 1)).toHaveLength(1)
    // The inset quad covers the view box itself, with no blur margin.
    const box = [...app.boxes.values()].filter(rect => rect[2] === 40 && rect[3] === 20)
    expect(box.length).toBeGreaterThanOrEqual(2)
  } finally {
    app.scene.dispose()
  }
})
