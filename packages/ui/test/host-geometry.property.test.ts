import { expect, spyOn, test } from "bun:test"
import {
  Col, Grid, Overlay, Rect, ScrollView, Show, createGeometry, createOverlayAnchor, signal,
  type Bounds, type Child, type ViewHost,
} from "../src"
import { FineTree, SceneFocus, createScene, type AccessibilityNode, type SceneInteraction } from "../src/host"
import { setHostProp } from "../src/compiler-runtime"
import { AccessibilityTree } from "../src/runtime/accessibility"
import { manualFrames, noResources, noop, random } from "./harness"

const projections = AccessibilityTree.prototype as unknown as { project(host: unknown): unknown }
const caret = { x: 2, y: 1, width: 1, height: 5 }

function fixture() {
  const viewport = { width: 240, height: 180, scale: 1 }
  const clock = manualFrames()
  const tree = new FineTree()
  const moved: number[] = [], described: number[] = []
  const positions = new Map<number, { frame: Bounds; caret: Bounds }>()
  let interaction!: SceneInteraction
  let focus!: SceneFocus
  let nodes: readonly AccessibilityNode[] = [], drag: readonly Bounds[] = []
  let publications = 0, now = 0
  const scene = createScene({
    ...noResources, viewTree: tree, viewport: () => viewport, requestFrame: clock.requestFrame,
    connectInput(input) {
      interaction = input
      focus = new SceneFocus({ isFocused: () => true, focus: noop, blur: noop }, input)
      return {
        focus, pointer: { reconcile: noop, dispose: noop }, openLink: noop,
        viewHost(node, bounds, transform) {
          return {
            text: noResources.text, clientBounds: bounds, toClientBounds: transform,
            isFocused: () => true, registerFocus: target => focus.register(node, target),
          }
        },
      }
    },
    onWindowDragRegions(value) { drag = value },
    onAccessibility(value) { nodes = value; publications++ },
    onError(error) { throw error },
  })
  const props = (id: number) => ({
    id: String(id), width: 8, height: 8, onClick: noop,
    connect(host: ViewHost) {
      return {
        reposition() {
          moved.push(id)
          positions.set(id, { frame: host.clientBounds(), caret: host.toClientBounds!(caret) })
        },
        dispose() { positions.delete(id) },
      }
    },
    accessibility() { described.push(id); return { role: "button" as const, label: String(id) } },
  })
  function settle() {
    for (let i = 0; clock.pending; i++) {
      if (i > 12) throw new Error("Unsettled geometry")
      clock.run(now += 16)
    }
  }
  return {
    props, moved, described, positions, viewport, tree, scene, settle,
    mount(view: () => Child) { scene.update(view); settle() },
    clear() { moved.length = described.length = publications = 0 },
    get publications() { return publications }, get nodes() { return nodes }, get drag() { return drag },
    get input() { return interaction }, get focus() { return focus },
  }
}

test("one transformed cell updates one reader without replaying unrelated overlay placement, drag regions or descriptions", () => {
  const app = fixture()
  const shift = signal(0), width = signal(14)
  const fixed = createOverlayAnchor()
  const project = spyOn(projections, "project")
  try {
    app.mount(() => Grid({
      columns: Array(64).fill(12), rows: Array(64).fill(12),
      children: [
        ...Array.from({ length: 4096 }, (_, i) => Rect({
          ...app.props(i), width: i === 1 ? width : 8, windowDragRegion: i === 2,
          anchorRef: i === 3 ? fixed : undefined, transform: i === 0 ? { translateX: shift } : undefined,
        })),
        Overlay({ open: true, placement: { kind: "anchor", anchor: fixed }, width: 16, children: Rect({ height: 8 }) }),
      ],
    }))
    expect(app.moved).toHaveLength(4096)
    const stable = app.nodes[2]
    app.clear()
    project.mockClear()
    width.set(13)
    app.settle()
    expect(app.moved).toEqual([])
    expect(project).not.toHaveBeenCalled()
    shift.set(2)
    app.settle()
    expect(app.moved).toEqual([0])
    expect(app.positions.get(0)?.frame.x).toBe(2)
    expect(app.nodes[0].bounds.x).toBe(2)
    expect(app.nodes[2]).toBe(stable)
    expect(app.described).toEqual([])
    expect(project).toHaveBeenCalledTimes(1)
    expect(app.publications).toBe(1)
    app.clear()
    project.mockClear()
    setHostProp(app.tree.root.layoutChildren[0].layoutChildren[0], "zIndex", 1, app.tree)
    app.settle()
    expect(app.moved).toEqual([])
    expect(project).not.toHaveBeenCalled()
    expect(app.publications).toBe(0)
    app.viewport.scale = 2
    app.scene.requestFrame()
    app.settle()
    expect(app.moved).toHaveLength(4096)
    expect(project).not.toHaveBeenCalled()
  } finally {
    app.scene.dispose()
    project.mockRestore()
  }
})

test("a reflected local caret moves inside the same world box, and a change of space keeps subsequent reads live", () => {
  const app = fixture()
  const flip = signal(1), shift = signal(0), clipped = signal(false)
  let external = 0
  try {
    app.mount(() => Col({ transform: { translateX: shift }, children: [
      Col({ get clip() { return clipped.get() }, width: 16, height: 16, children: [
        Rect({ ...app.props(0), transform: { scaleX: flip }, accessibility: { role: "text", label: "caret", bounds: caret } }),
        Rect(app.props(1)),
      ] }),
      Rect({ height: 8, connect(host) {
        host.clientBounds()
        return { reposition() { external++ }, dispose: noop }
      } }),
    ] }))
    const initial = app.positions.get(0)!
    app.clear()
    external = 0
    flip.set(-1)
    app.settle()
    expect(app.positions.get(0)?.frame).toEqual(initial.frame)
    expect(app.positions.get(0)?.caret.x).toBe(5)
    expect(app.nodes[0].bounds).toEqual(app.positions.get(0)!.caret)
    expect(app.moved).toEqual([0])
    expect(external).toBe(1)
    for (const flag of [true, false, true]) {
      app.clear()
      clipped.set(flag)
      app.settle()
      expect(app.moved).toEqual([])
      const x = 1 + shift.get() + 1e-8
      shift.set(x)
      app.settle()
      expect(app.positions.get(1)?.frame.x).toBeCloseTo(x, 11)
      expect(app.nodes[1].bounds.x).toBeCloseTo(x, 11)
      expect(app.moved).toEqual([0, 1])
    }
  } finally { app.scene.dispose() }
})

test("a clip can change accessibility and drag regions while a connection stays fixed", () => {
  const app = fixture()
  const height = signal(6)
  try {
    app.mount(() => Col({ height, clip: true, children: Rect({ ...app.props(0), windowDragRegion: true }) }))
    app.clear()
    for (const h of [4, 8, 3, 6]) {
      height.set(h)
      app.settle()
      expect(app.nodes[0].bounds.height).toBe(h)
      expect(app.drag[0].height).toBe(h)
      expect(app.moved).toEqual([])
      expect(app.described).toEqual([])
    }
  } finally { app.scene.dispose() }
})

test("independent scroll spaces publish only the affected readers in registration order", () => {
  const app = fixture()
  const offsets = [signal(0), signal(0)]
  try {
    app.mount(() => Col({ children: offsets.map((offset, i) => ScrollView({
      width: 120, height: 20, get offset() { return offset.get() },
      children: [Rect(app.props(2 * i)), Rect(app.props(2 * i + 1)), Rect({ height: 50 })],
    })) }))
    app.clear()
    offsets[1].set(4)
    app.settle()
    expect(app.moved).toEqual([2, 3])
    expect(app.nodes.map(n => n.bounds.y)).toEqual([0, 8, 20, 24])
    expect(app.described).toEqual([])
    app.clear()
    offsets[1].set(8)
    offsets[0].set(8)
    app.settle()
    expect(app.moved).toEqual([0, 1, 2, 3])
    expect(app.nodes.map(n => n.label)).toEqual(["1", "3"])
    app.clear()
    offsets[1].set(12)
    offsets[1].set(8)
    app.settle()
    expect(app.moved).toEqual([])
    expect(app.publications).toBe(0)
  } finally { app.scene.dispose() }
})

test("host projections match fresh scenes through scroll, rebinding, clipping, modal and overlay edits", () => {
  for (const seed of [1, 2, 3, 7, 12, 17, 31, 47, 53, 63, 95, 118]) {
    const app = fixture()
    const next = random(seed)
    const pick = (n: number) => Math.floor(next() * n)
    const top = signal(0), shift = signal(0), mirror = signal(1), height = signal(12)
    const hidden = signal(false), landmark = signal(true)
    const clip = signal(true), mounted = signal(true), open = signal(true), modal = signal(false)
    function start(target: typeof app) {
      const anchor = createOverlayAnchor(), panel = createOverlayAnchor()
      let sample!: () => unknown
      target.mount(() => {
        const source = createGeometry(anchor), popup = createGeometry(panel)
        sample = () => [source(), popup()].map(g => g && [g.frame, g.point(caret)])
        return Col({ width: 120, children: [
          ScrollView({ width: 110, height: 34, get offset() { return top.get() }, children: [
            Rect({ height: 8 }),
            Col({ width: 64, height, get clip() { return clip.get() }, transform: { translateX: shift, scaleX: mirror },
              get visibility() { return hidden.get() ? "hidden" : "visible" },
              accessibility: () => landmark.get() && { role: "navigation", label: "landmark" },
              children: [
                Show({ get when() { return mounted.get() }, get children() {
                  return Rect({ ...target.props(10), anchorRef: anchor, windowDragRegion: true })
                } }),
                Rect({ ...target.props(11), windowDragRegion: true }),
              ],
            }),
            Rect({ height: 90 }),
          ] }),
          Rect(target.props(20)),
          Overlay({ get open() { return open.get() }, get modal() { return modal.get() },
            placement: { kind: "anchor", anchor }, width: 40,
            get children() { return Rect({ ...target.props(30), anchorRef: panel }) },
          }),
        ] })
      })
      return () => ({
        geometry: sample(), drag: [...target.drag].sort((a, b) => a.y - b.y),
        nodes: target.nodes.map(({ id, parentId, ...item }) => ({
          ...item, parent: target.nodes.find(node => node.id === parentId)?.label,
          position: target.positions.get(Number(item.label)),
        })),
        hits: [0, 4, 9, 15, 22, 35].flatMap(y => [3, 62].map(x => target.input.hitTest({ x, y })?.id)),
      })
    }
    const edits = [
      () => top.set(pick(24)), () => shift.set(pick(18)), () => height.set(4 + pick(16)),
      () => mirror.set(1 - 2 * pick(2)), () => clip.set(!clip.get()), () => mounted.set(!mounted.get()),
      () => open.set(!open.get()), () => modal.set(!modal.get()),
      () => hidden.set(!hidden.get()), () => landmark.set(!landmark.get()),
      () => { app.viewport.width = 50 + pick(110); app.scene.requestFrame() },
    ]
    try {
      const result = start(app)
      for (let step = 0; step < 96; step++) {
        for (let i = 1 + pick(3); i; i--) edits[pick(edits.length)]()
        app.settle()
        const fresh = fixture()
        fresh.viewport.width = app.viewport.width
        try {
          const expected = start(fresh)
          expect(result(), `seed ${seed}, step ${step}`).toEqual(expected())
        } finally { fresh.scene.dispose() }
      }
    } finally { app.scene.dispose() }
  }
})

test("anchor changes flow through dependent panels in one frame and skip independent panels", () => {
  const app = fixture()
  const a = createOverlayAnchor(), b = createOverlayAnchor(), c = createOverlayAnchor()
  const shift = signal(0), target = signal(a), close = signal(false)
  const reads = [0, 0, 0]
  const panel = (id: number, anchor: symbol, child?: symbol) => Overlay({
    get open() { return !close.get() },
    placement: () => {
      reads[id]++
      const first = target.get()
      return { kind: "anchor", anchor: id === 0 ? first : anchor, align: "start" }
    },
    width: 16, margin: 0, children: Rect({ ...app.props(id), anchorRef: child }),
  })
  try {
    app.mount(() => Col({ children: [
      Rect({ anchorRef: a, width: 16, height: 10, transform: { translateX: shift } }),
      Rect({ anchorRef: b, width: 16, height: 10 }),
      panel(0, a, c), panel(1, b), panel(2, c),
    ] }))
    const start = app.positions.get(2)!.frame.x
    reads.fill(0)
    app.clear()
    shift.set(12)
    app.settle()
    expect(reads).toEqual([1, 0, 1])
    expect(app.positions.get(2)!.frame.x).toBe(start + 12)
    expect(app.moved).toEqual([0, 2])
    expect(app.publications).toBe(1)
    target.set(b)
    app.settle()
    expect(app.positions.get(2)!.frame.x).toBe(start)
    reads.fill(0)
    shift.set(30)
    app.settle()
    expect(reads).toEqual([0, 0, 0])
    close.set(true)
    app.settle()
    for (const anchor of [a, b, c]) expect(app.tree.geometry.observes(anchor)).toBe(false)
  } finally { app.scene.dispose() }
})

test("opaque panel placement can depend on geometry outside the anchor", () => {
  const app = fixture()
  const ref = createOverlayAnchor(), shift = signal(0)
  let x = 10
  try {
    app.mount(() => Col({ children: [
      Rect({ anchorRef: ref, width: 16, height: 10 }),
      Rect({ width: 16, height: 10, transform: { translateX: shift } }),
      Overlay({ open: true, width: 16, placement: { kind: "anchor", anchor: ref, position: () => ({ x, y: 30 }) },
        children: Rect(app.props(0)) }),
    ] }))
    expect(app.positions.get(0)?.frame.x).toBe(x)
    x = 35
    shift.set(1)
    app.settle()
    expect(app.positions.get(0)?.frame.x).toBe(x)
  } finally { app.scene.dispose() }
})
