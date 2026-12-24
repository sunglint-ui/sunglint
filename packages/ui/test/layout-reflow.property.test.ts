import { expect, spyOn, test } from "bun:test"
import { Col, Grid, Layers, Layout, Rect, Row, createAnimatedValue, defineLayoutProtocol, signal, type Size } from "../src"
import { publishIslandMetrics } from "../src/runtime/shared-layout-sync"
import { CommandRingWriter } from "../src/runtime/shared-scene-bridge"
import { append, createHost, setHostProp } from "../src/compiler-runtime"
import { FineTree, createScene, type FrameStats, type HostNode } from "../src/host"
import { HeadlessInput } from "../../testing/src/input"
import { headlessResources } from "../../testing/src/resources"
import { headlessText } from "../../testing/src/text"
import { manualFrames, mountScene, noInput, noResources, noop, random, stubScene, tablePresenter } from "./harness"

test("a fixed track replays only the changed edge, including bindings, placement and geometry readers", () => {
  const app = stubScene({ width: 192, height: 192 }, true)
  const moved: number[] = []
  const described: number[] = []
  const width = signal(14)
  const publish = spyOn(app.tree.geometry, "publish")
  try {
    app.scene.update(() => Grid({
      columns: Array(16).fill(12), rows: Array(16).fill(12),
      children: Array.from({ length: 256 }, (_, i) => Rect({
        id: String(i), width: i ? 8 : width, height: 8, onClick: noop,
        style: { fill: "text" },
        accessibility() { described.push(i); return { role: "button", label: String(i) } },
        connect: () => ({ reposition() { moved.push(i) }, dispose: noop }),
      })),
    }))
    app.tick()
    const grid = app.tree.root.layoutChildren[0]
    const [first, second] = grid.layoutChildren
    expect(app.hitTest({ x: 9, y: 4 })?.id).toBe("0")
    const untouched = grid.layoutChildren[255]
    const oldSnapshot = app.accessibility()
    const spec = untouched.spec
    let visits = 0
    Object.defineProperty(untouched, "spec", { configurable: true, get() { visits++; return spec } })
    moved.length = described.length = 0
    publish.mockClear()
    for (const value of [13, 14, 13]) {
      width.set(value)
      app.tick()
      expect(first.bounds.width).toBe(12)
    }
    expect(publish).not.toHaveBeenCalled()
    expect(moved).toEqual([])
    expect(described).toEqual([])
    expect(app.frames).toHaveLength(1)
    expect(app.accessibility()).toBe(oldSnapshot)

    for (const value of [8, 10, 8]) {
      width.set(value)
      app.tick()
      expect(app.frames.at(-1)).toMatchObject({ layoutPasses: 1, rectWrites: 1, anchorWrites: 0, batchItemsScanned: 0 })
      expect(first.bounds.width).toBe(value)
      expect(app.accessibility()[0].bounds.width).toBe(value)
      expect(app.accessibility()[255]).toBe(oldSnapshot[255])
    }
    expect(visits).toBe(0)
    expect(moved).toEqual([0, 0, 0])
    expect(oldSnapshot[0].bounds.width).toBe(12)
    expect(app.hitTest({ x: 9, y: 4 })?.id).toBeUndefined()
    setHostProp(second, "width", 10, app.tree)
    setHostProp(first, "height", 10, app.tree)
    width.set(10)
    app.tick()
    expect(moved.slice(3)).toEqual([0, 1])
    expect(described).toEqual(moved)
    expect(app.hitTest({ x: 9, y: 4 })?.id).toBe("0")
    expect(first.bounds).toMatchObject({ width: 10, height: 10 })
  } finally {
    publish.mockRestore()
    app.scene.dispose()
  }
})

test("one placement write covers the previous and final paint bounds after any sequence of resizes", () => {
  const clock = manualFrames()
  const frames: FrameStats[] = []
  const scene = createScene({
    ...noResources, viewport: () => ({ width: 160, height: 100, scale: 1 }),
    requestFrame: clock.requestFrame, connectInput: noInput, presenter: tablePresenter(undefined, true),
    onFrame: frame => frames.push(frame), onError(error) { throw error },
  })
  const width = signal(24), height = signal(24)
  const next = random(374)
  try {
    scene.update(() => Grid({ columns: [40], rows: [40], align: "end",
      children: Rect({ width, height, style: { fill: "text" } }) }))
    clock.run(0)
    for (let step = 1; step <= 60; step++) {
      const before = frames.length
      const w = width.get(), h = height.get()
      const x = 2 + Math.floor(next() * 32), y = 2 + Math.floor(next() * 32)
      width.set(37)
      height.set(y)
      width.set(x)
      clock.run(step * 16)
      const changed = x !== w || y !== h
      expect(frames).toHaveLength(before + Number(changed))
      if (changed) {
        const last = frames.at(-1)!
        expect(last.rectWrites).toBe(1)
        expect(last.dirtyRect).toEqual({
          x: 0, y: 40 - Math.max(h, y), width: Math.max(w, x), height: Math.max(h, y),
        })
      }
    }
  } finally {
    scene.dispose()
  }
})

test("fixed layers, independent decorations and sampled layout values use the same measurement boundary", () => {
  const width = createAnimatedValue(8)
  const app = mountScene(() => Col({ children: [
    Layers({ width: 80, height: 40, children: Rect({ width, height: 16 }) }),
    Layers({ children: [Rect({ width: 64, height: 40 }), Rect({ sizing: "overlay", width, height: 16 })] }),
  ] }))
  try {
    app.tick(0)
    const [fixed, natural] = app.tree.root.layoutChildren[0].layoutChildren
    width.animateTo(24, { durationMs: 100, easing: "linear" })
    app.tick(1)
    for (const size of [12, 16, 20, 24]) {
      expect(app.tick(25)?.layoutPasses).toBe(1)
      expect(fixed.layoutChildren[0].bounds).toMatchObject({ x: (80 - size) / 2, width: size })
      expect(natural.layoutChildren[1].bounds).toMatchObject({ x: (natural.bounds.width - size) / 2, width: size })
    }
  } finally { app.dispose() }
})

test("a stable parent box does not imply stable row breaks or implicit clips", () => {
  const width = signal(8)
  const row = mountScene(() => Row({ wrap: true, width: 16, height: 20, children: [
    Rect({ width, height: 8 }), Rect({ width: 8, height: 8 }),
  ] }))
  const grid = stubScene()
  try {
    grid.scene.update(() => Grid({ columns: [12], rows: [10], width: 9, children:
      Rect({ width, height: 8, id: "cell", onClick: noop }) }))
    row.tick()
    grid.tick()
    const sibling = row.tree.root.layoutChildren[0].layoutChildren[1]
    expect(grid.hitTest({ x: 7, y: 2 })?.id).toBe("cell")
    for (const value of [10, 8, 10]) {
      width.set(value)
      expect(row.tick()?.layoutPasses).toBe(1)
      expect(sibling.bounds.y).toBe(value === 8 ? 0 : 8)
      grid.tick()
      expect(grid.frames.at(-1)?.layoutPasses).toBe(1)
      expect(grid.hitTest({ x: 9.5, y: 2 })?.id).toBeUndefined()
    }
  } finally {
    row.dispose()
    grid.scene.dispose()
  }
})

test("a custom layout can observe limits independently of measured width and height", () => {
  const width = signal(14)
  const maxWidth = signal(12)
  const events: string[] = []
  const layout = defineLayoutProtocol({
    measure(_width, [child]) {
      const box = child.measure(child.idealWidth)
      events.push("measure")
      return { height: box.height, place(_, placeChild) {
        events.push("place")
        placeChild(box, { x: child.maxWidth!, y: 0 })
      } }
    },
  })
  const app = mountScene(() => Layout({ layout, children: Rect({ width, height: 10, maxWidth }) }))
  try {
    app.tick()
    const node = app.tree.root.layoutChildren[0].layoutChildren[0]
    events.length = 0
    width.set(13)
    app.tick()
    expect(node.bounds).toMatchObject({ x: 12, width: 12 })
    width.set(8)
    app.tick()
    expect(node.bounds).toMatchObject({ x: 12, width: 8 })
    maxWidth.set(11)
    app.tick()
    expect(node.bounds).toMatchObject({ x: 11, width: 8 })
    expect(events).toEqual(["measure", "place", "measure", "place", "measure", "place"])
  } finally { app.dispose() }
})

function snapshot(node: HostNode): unknown {
  return [node.spec.kind, node.idealWidth, node.measuredWidth, node.measuredHeight, node.bounds, node.paintHeight,
    node.contentWidth, node.contentHeight, (node.textCache ?? node.paragraphCache)?.wrapped, node.layoutChildren.map(snapshot)]
}

function model() {
  const tree = new FineTree()
  const clock = manualFrames()
  const viewport = { width: 120, height: 96, scale: 1 }
  const contents: Readonly<Size>[] = []
  const scene = createScene({
    ...headlessResources(), text: headlessText, viewTree: tree, viewport: () => viewport,
    connectInput: input => new HeadlessInput(input, () => viewport, headlessText, noop), requestFrame: clock.requestFrame,
    onContentSize: size => contents.push(size), onError(error) { throw error },
  })
  let parents!: HostNode[]
  let cells!: HostNode[]
  scene.update(() => {
    const root = createHost("col", { align: "start" })
    parents = [
      createHost("grid", { columns: [12, 17, 26], rows: Array(8).fill(14), gap: 1, align: "center" }),
      createHost("layers", { width: 48, height: 31, alignment: "bottomEnd", padding: 2 }),
      createHost("col", { width: 47, align: "center" }),
    ]
    cells = ["text", "rect", "paragraph", "rect", "text"].map((kind, i) =>
      createHost(kind as "text" | "rect" | "paragraph", { width: 7 + i, height: 12,
        ...(kind === "text" ? { text: "abc" } : kind === "paragraph" ? { runs: [{ text: "xyz" }] } : {}) }))
    const span = createHost("grid-cell", { columnSpan: 2, rowSpan: 2 })
    append(span, createHost("text", { text: "span" }))
    append(parents[0], span, cells.slice(0, 3))
    append(parents[1], cells[3])
    append(parents[2], cells[4])
    append(root, parents)
    return root
  })
  clock.run(0)
  return { tree, scene, parents, cells, contents, viewport, tick: clock.run }
}

test("replay equals cold layout after changing proposals, spans, text, viewport and ownership", () => {
  for (const seed of [42, 113, 2026, 9779]) {
    const next = random(seed)
    const pick = <T>(values: readonly T[]) => values[Math.floor(next() * values.length)]
    const local = model()
    const cold = model()
    try {
      for (let step = 1; step <= 120; step++) {
        const index = Math.floor(next() * local.cells.length)
        const target = Math.floor(next() * local.parents.length)
        const value = pick([undefined, 0, 5, 11, 13, 36, "50%"])
        const key = pick(["width", "height", "minWidth", "maxWidth", "minHeight", "maxHeight"])
        const text = pick(["abc", "一二三", "a\nb", "a longer label that wraps", ""])
        const event = Math.floor(next() * 12)
        for (const app of [local, cold]) {
          const { tree, parents, cells } = app
          const node = cells[index]
          const set = (key: string, value: unknown) => setHostProp(node, key, value, tree)
          if (event === 0) {
            // Transfer a live host between static child arrays. Invalidate both sides of the old edge.
            const previous = node.owner as HostNode
            previous.children.splice(previous.children.indexOf(node), 1)
            append(parents[target], node)
            tree.invalidateLayout(previous)
            tree.invalidateLayout(parents[target])
          } else if (event === 1) {
            app.viewport.width = 40 + 20 * target
            app.viewport.scale = 1 + index % 2
            app.scene.requestFrame()
          } else if (event === 2) {
            setHostProp(parents[0], "columns", target ? [12, 17, 26] : [18, 22], tree)
            setHostProp(parents[0].children[0], "columnSpan", 1 + index % 2, tree)
          } else {
            if (event < 6 && node.spec.kind !== "rect") set("text", text)
            if (event >= 4) set(key, key === "width" || key === "height" || typeof value !== "string" ? value : undefined)
            if (event === 4) set("width", value)
          }
          if (app === cold) tree.invalidateLayout()
          app.tick(step * 16)
        }
        expect({ seed, step, tree: snapshot(local.tree.root), contents: local.contents })
          .toEqual({ seed, step, tree: snapshot(cold.tree.root), contents: cold.contents })
      }
    } finally {
      local.scene.dispose()
      cold.scene.dispose()
    }
  }
})

test("only intrinsic text demand rounds up, to 1/64 px or the least fitting float32, across the scene boundary", () => {
  const app = mountScene(() => [
    createHost("text", { text: "x" }), createHost("paragraph", { runs: [{ text: "x" }] }),
    createHost("paragraph", { runs: [{ text: "x" }], width: 12 }), createHost("rect"),
  ])
  try {
    app.tick()
    const nodes = app.tree.root.layoutChildren
    expect(nodes.map(node => node.spec.kind)).toEqual(["text", "paragraph", "paragraph", "rect"])
    const cmd = new CommandRingWriter()
    const words = new Float32Array(cmd.words.buffer)
    // Enumerate both midpoint ties and their neighbors at each binary scale.
    for (let exponent = -8; exponent <= 22; exponent++) {
      const base = 2 ** exponent, step = base * 2 ** -23
      for (const fraction of [0, 0.25, 0.5, 0.75, 1, 1.5, 2]) {
        const width = base + fraction * step
        for (const [i, node] of nodes.entries()) {
          cmd.reset()
          publishIslandMetrics(cmd, node, 1, width, width, 11)
          const demand = width < 2 ** 17 ? Math.ceil(width * 64) / 64 : base + Math.ceil(fraction) * step
          expect(words[2]).toBe(i < 2 ? demand : Math.fround(width))
          expect(words[3]).toBe(Math.fround(width))
        }
      }
    }
  } finally { app.dispose() }
})
