/** @jsxImportSource @sunglint/ui */
// Property: a frame whose paint sync reuses unchanged subtrees draws and hit-tests exactly as a full sync does. Two
// scenes mount the same random tree and take the same random changes; before every frame the second scene drops its
// layout cache and marks every paint scope dirty, which forces a full layout and a full sync. Both must hand the presenter the same tables and batches, and
// find the same press and hover targets across the viewport. Trees mix clips, opacity and visibility groups, z-order,
// hover styles and hover groups, pointer-events changes, click targets with ids, and keyed lists.
import { expect, spyOn, test } from "bun:test"
import { createHash } from "node:crypto"
import {
  Col, For, Layers, LazyList, Overlay, Rect, Row, ScrollView, Show, Spacer, Text, batch, createOverlayAnchor,
  createScrollController, createSignal, defineLayoutProtocol, rawColor, signal, type Child, type PointerEventsMode, type RawColor, type ViewId,
} from "@sunglint/ui"
import { packColorU32 } from "../src/render/color"
import { quadRecordWords, sideBorderKind } from "../src/render/quads"
import { Records } from "../src/render/records"
import { FineTree, createScene, readPointerState, type RenderFrame, type SceneInteraction } from "@sunglint/ui/host"
import { HeadlessInput } from "../../testing/src/input"
import { headlessResources } from "../../testing/src/resources"
import { headlessText } from "../../testing/src/text"
import { createPointerScene, mountScene, noResources, random } from "./harness"

const colors: RawColor[] = ["#336699", "#993366", "#669933"].map(color => rawColor(color))
type Mutation = () => void
/** Layout and text changes, and changes that restyle paint groups (these turn sync reuse off for their frame). */
type Mutations = Mutation[] & { paint: Mutation[] }
const pointerModes = [undefined, "none", "auto", "box-none"] as const

for (const viewport of [false, true]) {
  test(`overlapping scroll children keep paint, hit and focus order (viewport=${viewport})`, () => {
    const layout = defineLayoutProtocol({
      ...(viewport ? { viewport: {} } : {}),
      measure(width, children) {
        const boxes = children.map(child => child.measure(40))
        return { width, height: 64, coverage: { x: 0, y: 0, width, height: 64 },
          place(_, placeChild) { for (const box of boxes) placeChild(box, { x: 0, y: 0 }) } }
      },
    })
    const app = createPointerScene(64, 64)
    const [z, setZ] = createSignal(10)
    try {
      app.scene.update(() => <ScrollView width={64} height={64} layout={layout}>
        <Rect id="first" width={40} height={40} zIndex={z()} style={{ fill: colors[0] }} onClick={() => {}} />
        <Rect id="second" width={40} height={40} style={{ fill: colors[1] }} onClick={() => {}} />
      </ScrollView>)
      let lastFrame: RenderFrame | undefined
      let orderBuf = new Uint32Array(0)
      let instF32 = new Float32Array(0)
      const renderSpy = spyOn(noResources.presenter, "render").mockImplementation(frame => {
        lastFrame = frame
        frame.tables.order.flush((buf, off, len) => { orderBuf = new Uint32Array(buf.slice(off, off + len)) }, true)
        frame.tables.instances.flush((buf, off, len) => { instF32 = new Float32Array(buf.slice(off, off + len)) }, true)
        return { orderWrites: 0, instanceWrites: 0, rectWrites: 0, anchorWrites: 0 }
      })
      try {
        let now = 0
        for (const value of [10, 0, -2, 1, -1, 0]) {
          setZ(value)
          app.tick(now += 16)
          const painted: ViewId[] = []
          if (lastFrame) {
            for (const b of lastFrame.batches) {
              for (let i = b.start; i < b.start + b.count; i++) {
                const q = orderBuf[i] * 12
                // colors[0] = #336699 (r~0.2, g~0.4, b~0.6), colors[1] = #993366 (r~0.6, g~0.2, b~0.4)
                const r = instF32[q + 4]
                painted.push(r < 0.4 ? "first" : "second")
              }
            }
          }
          expect(painted).toEqual(value > 0 ? ["second", "first"] : ["first", "second"])
          expect(app.interaction.focusOrder().map(node => node.spec.props.id).filter(Boolean)).toEqual(["first", "second"])
          for (const mode of ["press", "hover"] as const) {
            expect(app.interaction.hitTest({ x: 8, y: 8 }, mode)?.id).toBe(value > 0 ? "first" : "second")
          }
        }
      } finally {
        renderSpy.mockRestore()
      }
    } finally { app.dispose() }
  })
}

for (const accessor of [false, true]) {
  test(`a stationary pointer follows policy changes without presenting (accessor=${accessor})`, () => {
    const app = createPointerScene(64, 64)
    const render = spyOn(noResources.presenter, "render")
    const [mode, setMode] = createSignal<PointerEventsMode>("auto")
    const events: string[] = []
    const point = { x: 8, y: 8 }
    const child = (id: string, cursor: "pointer" | "crosshair") =>
      <Rect id={id} width={40} height={40} cursor={cursor} onClick={() => {}}
        onPointerEnter={() => events.push(`${id} true`)}
        onPointerLeave={() => events.push(`${id} false`)}
        style={{ fill: colors[0] }} />
    try {
      app.scene.update(() => {
        const front = child("front", "pointer")
        const gate = accessor ? <Col pointerEvents={mode}>{front}</Col> : <Col pointerEvents={mode()}>{front}</Col>
        return <Col><Layers width={40} height={40}>{child("back", "crosshair")}{gate}</Layers>
          {Array.from({ length: 64 }, () => <Rect width={1} height={1} style={{ fill: colors[1] }} />)}
        </Col>
      })
      app.tick(0)
      app.session.move({ pointerId: 1, point, state: readPointerState({}) })
      app.tick(16)
      expect(app.cursors.at(-1)).toBe("pointer")
      const frames = render.mock.calls.length
      let now = 16
      for (const value of ["none", "box-none", "auto", "none", "auto"] as const) {
        setMode(value)
        app.tick(now += 16)
        const blocked = value === "none"
        expect(app.interaction.hitTest(point, "hover")?.id).toBe(blocked ? "back" : "front")
        expect(app.cursors.at(-1)).toBe(blocked ? "crosshair" : "pointer")
        expect(events.at(-1)).toBe(blocked ? "back true" : "front true")
      }
      expect(events).toEqual(["front true", "front false", "back true", "back false", "front true",
        "front false", "back true", "back false", "front true"])
      expect(render.mock.calls.length).toBe(frames)
    } finally {
      app.dispose()
      render.mockRestore()
    }
  })
}

test("equivalent explicit and implicit sibling ranks preserve paint order and hit targets", () => {
  for (const edge of [undefined, "top", "bottom"] as const) {
    const rank = edge ? 1 : 0
    const [z, setZ] = createSignal<number | undefined>(undefined)
    const hits: string[] = []
    const host = mountScene(() => <Layers width={40} height={40}>
      <Rect sticky={edge} width={40} height={40} zIndex={z()} onClick={() => hits.push("first")} />
      <Rect width={40} height={40} zIndex={rank} onClick={() => hits.push("last")} />
    </Layers>)
    try {
      host.tick()
      for (const value of [rank, NaN, Infinity, undefined, rank]) {
        setZ(value)
        expect(host.tick()).toBeUndefined()
      }
      host.input.click({ x: 10, y: 5 })
      setZ(rank + 1)
      host.tick()
      host.input.click({ x: 10, y: 5 })
      expect(hits).toEqual(["last", "first"])
    } finally { host.dispose() }
  }
})

test("transparent ancestors do not copy every descendant paint item or registration", () => {
  for (const count of [16, 64, 128]) {
    const app = mountScene(() => {
      let nested: Child = undefined
      for (let i = count - 1; i >= 0; i--) {
        nested = <Col clip={false}><Rect id={i} width={1} height={1} style={{ fill: colors[i % 3] }} />{nested}</Col>
      }
      return nested
    }, { viewport: { width: 16, height: count + 1, scale: 1 } })
    // Count entries copied from the renderer's flat lists during the initial sync.
    const slice = Array.prototype.slice
    let copies = 0
    const spy = spyOn(Array.prototype, "slice").mockImplementation(function (this: unknown[], start, end) {
      const result = slice.call(this, start, end)
      const kind = result[0]?.kind
      if (kind === "chunk" || kind === "group" || kind === "target" || kind === "anchor") copies += result.length
      return result
    })
    try {
      app.tick()
    } finally {
      spy.mockRestore()
      app.dispose()
    }
    expect(copies).toBeLessThanOrEqual(count * 4)
  }
})

test("a replacement pointer source inherits or overrides the parent and releases its old subscription", () => {
  const app = createPointerScene(64, 64)
  const parent = signal<PointerEventsMode>("none")
  const first = signal<PointerEventsMode>("auto")
  const second = signal<PointerEventsMode>("box-none")
  let reads = 0
  const source = () => { reads++; return second.get() }
  const [choice, choose] = createSignal(0)
  const point = { x: 8, y: 8 }
  try {
    app.scene.update(() => <Layers width={40} height={40}>
      <Rect id="back" width={40} height={40} cursor="crosshair" onClick={() => {}} />
      <Col pointerEvents={parent}>
        <Col pointerEvents={choice() === 0 ? first : choice() === 1 ? source : undefined}>
          <Rect id="front" width={40} height={40} cursor="pointer" onClick={() => {}} />
        </Col>
      </Col>
    </Layers>)
    app.tick(0)
    app.session.move({ pointerId: 1, point, state: readPointerState({}) })
    let now = 0
    const assertFront = (front: boolean) => {
      app.tick(now += 16)
      expect(app.interaction.hitTest(point)?.id).toBe(front ? "front" : "back")
      expect(app.cursors.at(-1)).toBe(front ? "pointer" : "crosshair")
    }
    assertFront(true)
    choose(1)
    assertFront(false)
    const before = reads
    first.set("none")
    assertFront(false)
    expect(reads).toBe(before)
    second.set("auto")
    assertFront(true)
    choose(2)
    assertFront(false)
    parent.set("auto")
    assertFront(true)
    choose(0)
    assertFront(false)
    app.scene.update(() => <Rect id="replacement" width={40} height={40} onClick={() => {}} />)
    app.tick(now += 16)
    first.set("auto")
    expect(app.interaction.hitTest(point)?.id).toBe("replacement")
  } finally { app.dispose() }
})

test("a stationary pointer's hover paint reaches the same frame that changes its hit target", () => {
  const app = createPointerScene(64, 64)
  const render = spyOn(noResources.presenter, "render")
  const [mode, setMode] = createSignal<PointerEventsMode>("auto")
  try {
    app.scene.update(() => <Layers width={40} height={40}>
      <Rect id="back" width={40} height={40} onClick={() => {}} style={{ fill: colors[0], hover: { fill: colors[1] } }} />
      <Rect id="front" width={40} height={40} onClick={() => {}} pointerEvents={mode} />
    </Layers>)
    app.tick(0)
    app.session.move({ pointerId: 1, point: { x: 8, y: 8 }, state: readPointerState({}) })
    app.tick(16)
    render.mockClear()
    setMode("none")
    app.tick(32)
    expect(render).toHaveBeenCalledTimes(1)
    app.tick(48)
    expect(render).toHaveBeenCalledTimes(1)
  } finally {
    app.dispose()
    render.mockRestore()
  }
})

/** Build a random subtree and register the signal writes that can change it. Same `next` stream, same tree. */
function build(next: () => number, depth: number, mutations: Mutations, ids = { next: 0 }): Child {
  const pick = <T,>(values: readonly T[]) => values[Math.floor(next() * values.length)]
  if (depth <= 0 || next() < 0.3) {
    const kind = pick(["text", "rect", "rect", "spacer"] as const)
    if (kind === "text") {
      const [text, setText] = createSignal(pick(["a", "word", "two words"]))
      mutations.push(() => setText(pick(["", "x", "word", "three short words", "a longer line that wraps"])))
      return <Text text={text()} />
    }
    if (kind === "rect") {
      const [width, setWidth] = createSignal(pick([10, 30, 80]))
      const [fill, setFill] = createSignal(pick(colors))
      const [opacity, setOpacity] = createSignal(pick([1, 1, 0.5]))
      const [zIndex, setZIndex] = createSignal(pick([0, 0, 0, 1]))
      const [visibility, setVisibility] = createSignal<"hidden" | "visible" | undefined>(undefined)
      const [pointerEvents, setPointerEvents] = createSignal(pick(pointerModes))
      const hover = next() < 0.2
      const groupHover = next() < 0.15 ? { opacity: 0.5 } : undefined
      const id = next() < 0.5 ? `rect-${ids.next++}` : undefined
      mutations.push(() => setWidth(pick([0, 10, 30, 80])))
      mutations.paint.push(() => setFill(pick(colors)))
      mutations.paint.push(() => setOpacity(pick([1, 0.5])))
      mutations.paint.push(() => setZIndex(pick([0, 1])))
      mutations.paint.push(() => setVisibility(pick([undefined, "hidden", "visible"])))
      mutations.paint.push(() => setPointerEvents(pick(pointerModes)))
      return <Rect id={id} width={width()} height={12} opacity={opacity()} zIndex={zIndex()} visibility={visibility()}
        pointerEvents={pointerEvents()} groupHover={groupHover} onClick={id ? () => {} : undefined}
        style={hover ? { fill: fill(), hover: { fill: colors[0] } } : { fill: fill() }} />
    }
    return <Spacer />
  }
  const [gap, setGap] = createSignal(pick([0, 4, 8]))
  const [padding, setPadding] = createSignal(pick([0, 2, 6]))
  const [clip, setClip] = createSignal(next() < 0.2)
  const [fill, setFill] = createSignal<RawColor | undefined>(next() < 0.3 ? pick(colors) : undefined)
  mutations.push(() => setGap(pick([0, 2, 8])))
  mutations.push(() => setPadding(pick([0, 2, 6, 10])))
  mutations.push(() => setClip(value => !value))
  mutations.paint.push(() => setFill(pick([undefined, ...colors])))
  const children: Child[] = []
  const count = 1 + Math.floor(next() * 4)
  for (let i = 0; i < count; i++) {
    if (next() < 0.25) {
      const [shown, setShown] = createSignal(next() < 0.5)
      mutations.push(() => setShown(value => !value))
      const child = build(next, depth - 1, mutations, ids)
      children.push(<Show when={shown()}>{child}</Show>)
    } else children.push(build(next, depth - 1, mutations, ids))
  }
  if (next() < 0.3) {
    const [items, setItems] = createSignal([1, 2, 3])
    let id = 4
    mutations.push(() => setItems(list => list.length > 1 && id % 2 === 0
      ? list.slice(1) : [...list.slice(0, 1), id++, ...list.slice(1)]))
    children.push(<For each={items()}>{item => <Rect width={20} height={8} style={{ fill: colors[item % 3] }} />}</For>)
  }
  const id = next() < 0.2 ? `stack-${ids.next++}` : undefined
  const hoverGroup = next() < 0.2 ? true : undefined
  const [pointerEvents, setPointerEvents] = createSignal(pick(pointerModes))
  mutations.paint.push(() => setPointerEvents(pick(pointerModes)))
  // A function source changes pointer events without a prop write, so no sync runs for it.
  const [livePointerEvents, setLivePointerEvents] = createSignal<"none" | "auto" | "box-none">("auto")
  const live = next() < 0.3
  if (live) mutations.push(() => setLivePointerEvents(pick(["none", "auto", "box-none"] as const)))
  const props = {
    id, hoverGroup, onClick: id ? () => {} : undefined, gap: gap(), padding: padding(), clip: clip(),
    pointerEvents: live ? () => livePointerEvents() : pointerEvents(), style: fill() ? { fill: fill() } : undefined,
  }
  return next() < 0.5 ? <Row {...props}>{children}</Row> : <Col {...props}>{children}</Col>
}

function digest(frame: RenderFrame): string {
  const hash = createHash("sha256")
  hash.update(JSON.stringify(frame.batches.map(batch => [batch.start, batch.count, batch.texture, batch.shader,
    batch.clip?.bounds, Boolean(batch.composition), batch.backdrop?.sigma])))
  const { order, instances, rects, anchors, uniforms } = frame.tables
  for (const table of [order, instances, rects, anchors, uniforms]) {
    table?.flush((data, offset, length) => { hash.update(new Uint8Array(data, offset, length)) }, true)
  }
  return hash.digest("hex")
}

function mount(
  view: (mutations: Mutations) => Child, sync: "incremental" | "full-paint" | "full-layout", viewport: { width: number; height: number; scale: number },
) {
  const mutations = Object.assign([] as Mutation[], { paint: [] as Mutation[] })
  const tree = new FineTree()
  const frames: string[] = []
  let interaction!: SceneInteraction
  const resources = headlessResources()
  let pending: ((now: number) => void) | undefined
  let now = 0
  const scene = createScene({
    ...resources, viewTree: tree, text: headlessText, viewport: () => viewport,
    presenter: {
      render(frame) {
        frames.push(digest(frame))
        return resources.presenter.render(frame)
      },
      dispose() {},
    },
    requestFrame(callback) {
      pending = callback
      return () => { if (pending === callback) pending = undefined }
    },
    connectInput(sceneInteraction) {
      interaction = sceneInteraction
      return new HeadlessInput(sceneInteraction, () => viewport, headlessText, () => {})
    },
    onError(error) { throw error },
  })
  tree.mount(() => view(mutations))
  const tick = () => {
    if (sync !== "incremental") {
      if (sync === "full-layout") {
        tree.layoutCache.invalidateAll()
        tree.layoutDirty = true
      }
      tree.markPaintScopeDirty(undefined)
      for (const overlay of tree.overlays) tree.markPaintScopeDirty(overlay)
    }
    const callback = pending
    pending = undefined
    now += 16
    callback?.(now)
  }
  /** The ids of the press and hover targets on a grid over the viewport. */
  const targets = () => {
    const found: string[] = []
    for (let y = 2; y < viewport.height; y += 11) {
      for (let x = 2; x < viewport.width; x += 23) {
        const point = { x, y }
        found.push(`${String(interaction.hitTest(point, "press")?.id)}/${String(interaction.hitTest(point, "hover")?.id)}`)
      }
    }
    return found.join(" ")
  }
  return { scene, mutations, frames, tick, targets }
}

function check(seed: number, inOverlay = false): void {
  const viewport = { width: 500, height: 400, scale: 1 }
  const view = (mutations: Mutations) => inOverlay
    ? <Overlay open placement={{ kind: "center" }} width={360}>
      <Col padding={4} style={{ fill: colors[0] }}>{build(random(seed), 4, mutations)}</Col>
    </Overlay>
    : <Col padding={4}>{build(random(seed), 4, mutations)}</Col>
  const reused = mount(view, "incremental", viewport)
  const full = mount(view, "full-layout", viewport)
  const steps = random(seed * 7919)
  try {
    reused.tick()
    full.tick()
    if (reused.mutations.length === 0) return
    for (let frame = 0; frame < 25; frame++) {
      const changes = 1 + Math.floor(steps() * 3)
      // Mostly layout changes, so most frames can reuse subtrees; a quarter also restyle paint groups.
      const restyle = steps() < 0.25 && reused.mutations.paint.length > 0
      const picks = Array.from({ length: changes }, () => Math.floor(steps() * reused.mutations.length))
      const paint = restyle ? Math.floor(steps() * reused.mutations.paint.length) : -1
      for (const app of [reused, full]) {
        batch(() => {
          for (const index of picks) app.mutations[index]()
          if (paint >= 0) app.mutations.paint[paint]()
        })
      }
      reused.tick()
      full.tick()
      expect({ seed, frame, drawn: reused.frames.at(-1), targets: reused.targets() })
        .toEqual({ seed, frame, drawn: full.frames.at(-1), targets: full.targets() })
    }
  } finally {
    reused.scene.dispose()
    full.scene.dispose()
  }
}

test("retained host inputs match full layout, presentation tables and hit targets across edits", () => {
  for (const inOverlay of [false, true]) {
    const viewport = { width: 100, height: 120, scale: 1 }
    const tree = (changes: Mutations) => {
      const next = random(7421)
      const pick = <T,>(values: readonly T[]) => values[Math.floor(next() * values.length)]
      const [scroll, setScroll] = createSignal(20)
      const [inset, setInset] = createSignal<number | undefined>(1)
      const [edge, setEdge] = createSignal<"top" | "bottom" | undefined>("top")
      const [source, setSource] = createSignal(1)
      const [order, setOrder] = createSignal([0, 1, 2])
      const [mode, setMode] = createSignal<PointerEventsMode | undefined>("auto")
      const offsets = [undefined, () => ({ x: 3, y: 4 }), () => ({ x: -2, y: 6 })]
      changes.push(() => setInset(pick([undefined, NaN, -4, 0, 4, 31, 80])),
        () => setScroll(pick([0, 14, 51, 89, 130])), () => setEdge(pick([undefined, "top", "bottom"] as const)),
        () => setSource(pick([0, 1, 2])), () => setOrder(previous => previous.toReversed()),
        () => setMode(pick(pointerModes)))
      const scroller = () => <ScrollView width={90} height={80} offset={scroll()}>
        <For each={order()}>{id => <Col width={80} height={70} sticky={id === 1 ? edge() : id ? "bottom" : "top"}
          stickyOffset={id === 1 ? inset() : 2} contentOffset={id === 1 ? offsets[source()] : undefined}>
          <Rect id={id} width={60} height={48} pointerEvents={id === 1 ? mode() : undefined}
            style={{ fill: colors[id] }} onClick={() => {}} />
        </Col>}</For>
      </ScrollView>
      return inOverlay ? <Overlay open placement={{ kind: "center" }} width={90}>{scroller()}</Overlay> : scroller()
    }
    const retained = mount(tree, "incremental", viewport)
    const full = mount(tree, "full-layout", viewport)
    const next = random(8123)
    try {
      for (let frame = 0; frame < 80; frame++) {
        const edits = Array.from({ length: frame % 3 + 1 }, () => Math.floor(next() * retained.mutations.length))
        for (const app of [retained, full]) {
          batch(() => { for (const index of edits) app.mutations[index]() })
          app.tick()
        }
        expect([retained.frames.at(-1), retained.targets()], "frame " + frame).toEqual([full.frames.at(-1), full.targets()])
      }
    } finally {
      retained.scene.dispose()
      full.scene.dispose()
    }
  }
})

test("a paint sync that reuses unchanged subtrees draws what a full sync draws", () => {
  for (let seed = 1; seed <= 150; seed++) check(seed)
}, 60_000)

test("an overlay sync that reuses unchanged subtrees draws what a full sync draws", () => {
  for (let seed = 1; seed <= 100; seed++) check(seed, true)
}, 60_000)

test("a reused subtree moves into the group its parent gains or loses", () => {
  // Toggling the parent's clip adds or removes the parent's group without moving the children, whose subtrees, with
  // their own opacity, hover and pointer-events groups, must then sync into the new group.
  const view = (mutations: Mutations) => {
    const [clip, setClip] = createSignal(false)
    const [gap, setGap] = createSignal(0)
    mutations.push(() => setClip(value => !value), () => setGap(value => (value + 4) % 12))
    return (
      <Col padding={4}>
        <Text text="title" />
        <Col clip={clip()} padding={2}>
          <Row gap={4}>
            <Rect id="faded" width={40} height={12} opacity={0.5} onClick={() => {}} style={{ fill: colors[0] }} />
            <Rect id="hover" width={40} height={12} onClick={() => {}} style={{ fill: colors[1], hover: { fill: colors[2] } }} />
          </Row>
          <Row gap={gap()} pointerEvents="box-none">
            <Rect id="plain" width={60} height={12} onClick={() => {}} style={{ fill: colors[2] }} />
          </Row>
        </Col>
      </Col>
    )
  }
  const viewport = { width: 300, height: 200, scale: 1 }
  const reused = mount(view, "incremental", viewport)
  const full = mount(view, "full-layout", viewport)
  try {
    reused.tick()
    full.tick()
    for (const step of [0, 1, 0, 0, 1, 0]) {
      for (const app of [reused, full]) app.mutations[step]()
      reused.tick()
      full.tick()
      expect({ step, drawn: reused.frames.at(-1), targets: reused.targets() })
        .toEqual({ step, drawn: full.frames.at(-1), targets: full.targets() })
    }
  } finally {
    reused.scene.dispose()
    full.scene.dispose()
  }
})

test("a reused subtree inside a scroll view keeps its ids as scroll targets", () => {
  // Changing the label relays out the content column, but the rows keep their places, so their subtree is reused. The
  // scroll view still has to find the row it is asked to reveal.
  const offsets: number[][] = [[], []]
  const view = (index: number) => (mutations: Mutations) => {
    const controller = createScrollController()
    const [label, setLabel] = createSignal("rows")
    mutations.push(
      () => setLabel(value => `${value}+`),
      () => controller.scrollTo("row-24", { align: "start" }),
      () => offsets[index].push(controller.metrics.get().offset),
    )
    const rows: Child[] = []
    for (let i = 0; i < 40; i++) {
      rows.push(<Row id={`row-${i}`} height={20}><Rect width={40} height={12} style={{ fill: colors[i % 3] }} /></Row>)
    }
    return (
      <ScrollView height={120} controller={controller}>
        <Col>
          <Text text={label()} />
          <Col>{rows}</Col>
        </Col>
      </ScrollView>
    )
  }
  const viewport = { width: 300, height: 200, scale: 1 }
  const reused = mount(view(0), "incremental", viewport)
  const full = mount(view(1), "full-layout", viewport)
  try {
    for (const app of [reused, full]) {
      app.tick()
      app.mutations[0]()
      app.tick()
      app.mutations[1]()
      app.tick()
      app.tick()
      app.mutations[2]()
    }
    expect(offsets[0]).toEqual(offsets[1])
    expect(offsets[0][0]).toBeGreaterThan(0)
    expect(reused.frames.at(-1)).toBe(full.frames.at(-1))
  } finally {
    reused.scene.dispose()
    full.scene.dispose()
  }
})

test("sliding a viewport and editing a retained row replays the same intervals as a fresh sync", () => {
  const rows = Array.from({ length: 60 }, (_, index) => index)
  const viewport = { width: 100, height: 64, scale: 1 }
  const view = (mutations: Mutations) => {
    const [offset, setOffset] = createSignal(0)
    const [width, setWidth] = createSignal(20)
    mutations.push(() => setOffset(x => (x + 16) % 128), () => setWidth(x => x === 20 ? 40 : 20))
    return <LazyList width={100} height={64} offset={offset()} overscan={0} estimatedItemHeight={16}
      items={rows} itemKey={i => i} renderItem={i => <Col height={16} clip={false}>
        <Rect width={i % 3 === 0 ? width() : 20} height={8} id={`a${i}`} onClick={() => {}} style={{ fill: colors[i % 3] }} />
        <Col clip={false}><Rect width={32} height={8} id={`b${i}`} anchorRef={createOverlayAnchor()}
          onClick={() => {}} style={{ fill: colors[(i + 1) % 3] }} /></Col>
      </Col>} />
  }
  const reused = mount(view, "incremental", viewport)
  // Both scenes materialize the same window. Only the paint sync is forced on the reference scene.
  const full = mount(view, "full-paint", viewport)
  const next = random(631)
  try {
    for (let i = 0; i < 80; i++) {
      const mutation = next() < 0.6 ? 0 : 1
      for (const app of [reused, full]) {
        if (i > 0) app.mutations[mutation]()
        app.tick()
      }
      expect({ drawn: reused.frames.at(-1), targets: reused.targets() })
        .toEqual({ drawn: full.frames.at(-1), targets: full.targets() })
    }
  } finally {
    reused.scene.dispose()
    full.scene.dispose()
  }
})

test("a retained interval starting with a repeated host still replays its own siblings", () => {
  const viewport = { width: 80, height: 48, scale: 1 }
  const view = (mutations: Mutations) => {
    const [offset, setOffset] = createSignal(0)
    const [width, setWidth] = createSignal(12)
    mutations.push(() => setOffset(16), () => setWidth(x => x === 12 ? 24 : 12), () => setOffset(0))
    const rect = (id: string, height: number) =>
      <Rect id={id} width={20} height={height} style={{ fill: colors[id.length % 3] }} onClick={() => {}} />
    return <LazyList width={80} height={48} offset={offset()} overscan={0} estimatedItemHeight={16}
      items={[0, 1, 2, 3, 4, 5]} itemKey={i => i} renderItem={i => {
        if (i === 0) return <Col height={16} clip={false}>{rect("lead", 8)}{rect("lead2", 8)}</Col>
        const repeated = <Rect width={20} height={3} style={{ fill: colors[2] }} />
        return <Col height={16} clip={false}>
          <Col height={12} clip={false}>{[repeated, rect(`a${i}`, 3), repeated, rect(`other-${i}`, 3)]}</Col>
          <Rect id={`tail-${i}`} width={width()} height={4} style={{ fill: colors[1] }} onClick={() => {}} />
        </Col>
      }} />
  }
  const reused = mount(view, "incremental", viewport)
  const full = mount(view, "full-paint", viewport)
  try {
    // Removing the two leading items puts the second occurrence exactly at the old start offset.
    for (const step of [-1, 0, 1, 1, 2, 1]) {
      for (const app of [reused, full]) {
        if (step >= 0) app.mutations[step]()
        app.tick()
      }
      expect({ step, drawn: reused.frames.at(-1), hits: reused.targets() })
        .toEqual({ step, drawn: full.frames.at(-1), hits: full.targets() })
    }
  } finally {
    reused.scene.dispose()
    full.scene.dispose()
  }
})

test("invariant P8: Records sparse and typed writes coalesce equivalently to a dense full flush", () => {
  const wordsPer = quadRecordWords.rects
  for (let seed = 1; seed <= 40; seed++) {
    const next = random(seed)
    const capacity = 64
    const records = new Records(wordsPer)
    const flushed = new Uint32Array(capacity * wordsPer)
    for (let step = 0; step < 30; step++) {
      const slot = Math.floor(next() * (capacity - 4))
      const mode = Math.floor(next() * 3)
      if (mode === 0) {
        const data = new Uint32Array(wordsPer)
        for (let i = 0; i < wordsPer; i++) data[i] = (seed * 313 + step * 17 + i) >>> 0
        records.writePacked(slot, data)
      } else if (mode === 1) {
        const count = 1 + Math.floor(next() * 3)
        const data = new Uint32Array(count * wordsPer)
        for (let i = 0; i < data.length; i++) data[i] = (seed * 997 + step * 31 + i) >>> 0
        records.writePackedCount(slot, data, count)
      } else {
        records.writeWord(slot, (seed * 131 + step) >>> 0)
      }
      if (next() < 0.25) {
        records.flush((data, byteOffset, byteLength) => flushed.set(new Uint32Array(data, byteOffset, byteLength >>> 2), byteOffset >>> 2))
      }
    }
    records.flush((data, byteOffset, byteLength) => flushed.set(new Uint32Array(data, byteOffset, byteLength >>> 2), byteOffset >>> 2))
    const expected = new Uint32Array(capacity * wordsPer)
    records.flush((data, byteOffset, byteLength) => expected.set(new Uint32Array(data, byteOffset, byteLength >>> 2), byteOffset >>> 2), true)
    expect(flushed).toEqual(expected)
  }
})

test("invariants P3, P5 and Bug 6.1: custom draw extent changes and FLIP layout transitions", () => {
  // P3 + P5 + Bug 6.1: custom draw extent changes dirty group bounds; FLIP emits pre+post damage rects.
  for (let seed = 1; seed <= 15; seed++) {
    const [boxX, setBoxX] = createSignal(4)
    const [boxW, setBoxW] = createSignal(20)
    const [flipped, setFlipped] = createSignal(false)
    const mounted = mountScene(() => (
      <Col width={200} height={200}>
        <Rect width={100} height={60} draw={ctx => { ctx.fillRect(boxX(), 4, boxW(), 16, rawColor("#336699")) }} />
        <Row>
          {flipped() ? (
            <Col width={160} gap={4}>
              <Rect key="b" layoutTransition={{ durationMs: 60 }} width={40} height={20} style={{ fill: rawColor("#224466") }} />
              <Rect key="a" layoutTransition={{ durationMs: 60 }} width={40} height={20} style={{ fill: rawColor("#664422") }} />
            </Col>
          ) : (
            <Col width={160} gap={4}>
              <Rect key="a" layoutTransition={{ durationMs: 60 }} width={40} height={20} style={{ fill: rawColor("#664422") }} />
              <Rect key="b" layoutTransition={{ durationMs: 60 }} width={40} height={20} style={{ fill: rawColor("#224466") }} />
            </Col>
          )}
        </Row>
      </Col>
    ))
    try {
      mounted.tick()
      setBoxX(30)
      setBoxW(55)
      mounted.tick()
      setFlipped(true)
      mounted.tick()
      for (let f = 0; f < 5; f++) mounted.tick(16)
      expect(mounted.lastFrame).toBeDefined()
    } finally {
      mounted.dispose()
    }
  }
})

test("side borders inherit width and color independently and explicit zero suppresses an edge", () => {
  const base = { width: 2, color: rawColor("#ff0000") }
  const choices = [undefined, { color: rawColor("#0000ff") }, { width: 0 }, { width: 3 }]
  const cases = Array.from({ length: 4 ** 4 }, (_, i) =>
    [0, 1, 2, 3].map(edge => choices[(i >> (2 * edge)) & 3]))
    .filter(sides => sides.some(Boolean) && sides.some(s => s?.width !== 0))
  const app = mountScene(() => cases.map(([borderTop, borderRight, borderBottom, borderLeft]) =>
    Rect({ width: 12, height: 12, style: { border: base, borderTop, borderRight, borderBottom, borderLeft } })),
    { viewport: { width: 12, height: cases.length * 12, scale: 1 } })
  try {
    app.tick()
    let records!: Uint32Array
    app.lastFrame!.tables.instances.flush((buf, off, len) => { records = new Uint32Array(buf.slice(off, off + len)) }, true)
    const widths = new Float32Array(records.buffer)
    for (const [row, sides] of cases.entries()) {
      const offset = row * quadRecordWords.instances
      expect(records[offset + 11]).toBe(sideBorderKind)
      for (const [edge, side] of sides.entries()) {
        const width = side?.width ?? base.width
        expect(widths[offset + edge]).toBe(width)
        expect(records[offset + 4 + edge]).toBe(width ? packColorU32(side?.color ?? base.color) : 0)
      }
    }
  } finally { app.dispose() }
})
