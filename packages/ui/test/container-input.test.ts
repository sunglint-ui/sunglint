import { expect, test } from "bun:test"
import {
  Col, For, Grid, GridCell, Layout, Overlay, Rect, Row, ScrollView, Layers, createGeometry, createMemo,
  createOverlayAnchor, createScrollController, createSignal, defineLayoutProtocol, fr, interact, mergeProps, signal,
  type Alignment, type ClickInputEvent, type ContainerProps, type InteractSubscriber, type Justify, type LayoutChild, type PaintColor, type PointerButton, type PointerInputEvent,
  type RectProps, type Size,
  type ViewGeometry,
  type LayerChildProps,
} from "../src"
import { testLight } from "./themes"
import {
  SceneFocus, FineTree, PointerSession, createLayout, createScene, readPointerState,
  type AccessibilityNode, type FrameStats, type SceneInteraction, type SceneOptions,
} from "../src/host"
import { noText, noop, unexpected } from "./harness"

const text = noText

function fixture(textServices: SceneOptions["text"] = text) {
  let pending: ((now: number) => void) | undefined
  let time = 0
  let interaction: SceneInteraction | undefined
  let focus!: SceneFocus
  let pointer!: PointerSession
  let nodes: readonly AccessibilityNode[] = []
  const frames: FrameStats[] = []
  const options: SceneOptions = {
    theme: { get: () => testLight },
    viewport: () => ({ width: 200, height: 100, scale: 1 }),
    requestFrame(callback) {
      pending = callback
      return () => { if (pending === callback) pending = undefined }
    },
    text: textServices,
    lineTextures: { emitText: unexpected, emitTextLine: unexpected, emitParagraph: unexpected, prune: noop, dispose: noop },
    imageTextures: { image: unexpected, svg: unexpected, prune: noop, dispose: noop },
    presenter: {
      render: () => ({ orderWrites: 0, instanceWrites: 0, rectWrites: 0, anchorWrites: 0, textureUploads: 0, drawCalls: 0 }),
      dispose: noop,
    },
    connectInput(scene) {
      interaction = scene
      focus = new SceneFocus({ isFocused: () => true, focus: noop, blur: noop }, scene)
      pointer = new PointerSession(scene, {
        contains: ({ x, y }) => x >= 0 && y >= 0 && x < 200 && y < 100,
        clearFocus: () => focus.clearFocus(),
      })
      return {
        focus,
        pointer,
        openLink: noop,
        viewHost: (node, bounds) => ({ text: textServices, clientBounds: bounds, isFocused: () => true,
          registerFocus: target => focus.register(node, target) }),
      }
    },
    onAccessibility(next) { nodes = next },
    onFrame(stats) { frames.push(stats) },
    onError(error) { throw error },
  }
  const scene = createScene(options)
  function pressPointer(x: number, y: number, button: PointerButton = 0) {
    const pressed = readPointerState({ buttons: button === 0 ? 1 : 4 })
    if (!pointer.down({ pointerId: 1, point: { x, y }, state: pressed }, button)) return
    return (type: Exclude<PointerInputEvent["type"], "down">, x: number, y: number): void => {
      const point = { x, y }
      if (type === "move") pointer.move({ pointerId: 1, point, state: pressed })
      else if (type === "up") pointer.up({ pointerId: 1, point, state: readPointerState({}) }, button)
      else pointer.cancel(1)
    }
  }
  return {
    scene, frames, focus, pressPointer,
    get nodes() { return nodes },
    settle() {
      for (let count = 0; pending; count++) {
        if (count > 20) throw new Error("The scene did not settle.")
        const callback = pending
        pending = undefined
        callback(time += 16)
      }
    },
    key(key: string): boolean {
      let prevented = false
      focus.keyDown({
        ...readPointerState({}), key, repeat: false,
        get defaultPrevented() { return prevented },
        preventDefault() { prevented = true },
      })
      return prevented
    },
    /** Press and release at a point, as a host would. Returns false when nothing takes the press. */
    click(x: number, y: number): boolean {
      const deliver = pressPointer(x, y)
      if (!deliver) return false
      deliver("up", x, y)
      return true
    },
    hovers: (x: number, y: number) => interaction!.hitTest({ x, y }, "hover") !== undefined,
    pressable: (x: number, y: number) => interaction!.hitTest({ x, y }) !== undefined,
    hitAt: (point: { x: number; y: number }, button: PointerButton = 0) => {
      const target = interaction?.hitTest(point, "press", button)
      if (!target) return undefined
      const { position, size } = target.locate(point)
      return { id: target.id, anchor: target.anchor, position, size }
    },
    hover(x?: number, y = 0) {
      if (x === undefined) pointer.leave()
      else pointer.move({ pointerId: 1, point: { x, y }, state: readPointerState({}) })
    },
    wheel: (x: number, y: number, delta: number) => interaction!.scroll({ x, y }, delta, "pixel"),
  }
}

test("named group hover reveals row actions without layout or repainting their cached draws", () => {
  const app = fixture()
  const events: string[] = []
  let paints = 0
  try {
    app.scene.update(() => Col({ children: [
      Row({ hoverGroup: "item", children: [
        Rect({ width: 20, height: 30, style: { fill: "surface" } }),
        Rect({ width: 20, height: 30, visibility: "hidden", groupHover: { name: "item", visibility: "visible" },
          accessibility: { role: "button", label: "Row action" },
          interact: presses(events, "action"), onKeyDown: noop,
          draw(canvas) { paints++; canvas.fillRect(0, 0, 20, 30, "accent") } }),
      ] }),
      Row({ hoverGroup: "other", children: Rect({ width: 40, height: 30 }) }),
    ] }))
    app.settle()
    expect(paints).toBe(1)
    expect(app.click(25, 10)).toBe(false)
    expect(JSON.stringify(app.nodes)).not.toContain("Row action")
    app.hover(5, 40)
    app.settle()
    expect(app.click(25, 10)).toBe(false)

    app.hover(5, 10)
    app.settle()
    expect(app.frames.at(-1)).toMatchObject({ layoutPasses: 0, drawCallbacks: 0 })
    expect(JSON.stringify(app.nodes)).toContain("Row action")
    app.hover(25, 10)
    app.settle()
    expect(app.click(25, 10)).toBe(true)
    expect(events).toEqual(["action"])

    app.hover()
    app.settle()
    expect(app.click(25, 10)).toBe(false)
    expect(JSON.stringify(app.nodes)).not.toContain("Row action")
    expect(paints).toBe(1)
  } finally { app.scene.dispose() }
})

test("group hover follows translated descendants and yields to passive boxes in front", () => {
  const app = fixture()
  const childX = signal(70)
  const coverX = signal(120)
  const action = (name: string) => Rect({
    width: 10, height: 12, visibility: "hidden", groupHover: { name, visibility: "visible" },
    accessibility: { role: "button", label: name },
  })
  const labels = () => app.nodes.map(node => node.label)
  const hover = (x: number) => { app.hover(x, 18); app.settle() }
  try {
    app.scene.update(() => Layers({ width: 180, height: 60, alignment: "topStart", clip: false, children: [
      Col({ width: 40, hoverGroup: "outer", children: [
        action("outer"),
        Row({ width: 40, height: 16, hoverGroup: "inner", children: [
          Rect({ width: 10, height: 12, transform: { translateX: childX } }), action("inner"),
        ] }),
      ] }),
      ...Array.from({ length: 32 }, () => Rect({ width: 10, height: 12, transform: { translateX: 125, translateY: 12 } })),
      Rect({ width: 10, height: 12, transform: { translateX: coverX, translateY: 12 } }),
    ] }))
    app.settle()
    hover(74)
    expect(labels()).toEqual(["outer", "inner"])

    coverX.set(70)
    app.settle()
    hover(74)
    expect(labels()).toEqual([])
    expect(app.frames.at(-1)?.layoutPasses).toBe(0)

    childX.set(96)
    app.settle()
    hover(99)
    expect(labels()).toEqual(["outer", "inner"])
  } finally { app.scene.dispose() }
})

test("group hover reuses local ranges while its ScrollView anchor moves", () => {
  const app = fixture()
  const [offset, setOffset] = createSignal(0)
  const labels = () => app.nodes.map(node => node.label)
  try {
    app.scene.update(() => ScrollView({ height: 60, get offset() { return offset() }, children: Array.from({ length: 40 }, (_, index) =>
      Row({ height: 24, hoverGroup: "row", children: [
        Rect({ width: 40, height: 24 }),
        Rect({ width: 20, height: 24, visibility: "hidden", groupHover: { name: "row", visibility: "visible" },
          accessibility: { role: "button", label: `Row ${index}` } }),
      ] }),
    ) }))
    app.settle()
    app.hover(10, 8)
    app.settle()
    expect(labels()).toEqual(["Row 0"])

    setOffset(24 * 19)
    app.settle()
    app.hover(10, 8)
    app.settle()
    expect(labels()).toEqual(["Row 19"])
    expect(app.frames.at(-1)).toMatchObject({ layoutPasses: 0, drawCallbacks: 0 })

    app.hover(10, 65)
    app.settle()
    expect(labels()).toEqual([])
  } finally { app.scene.dispose() }
})

test("focus within reveals the action in time for the next Tab and keeps it visible while focused", () => {
  const app = fixture()
  const pressed: string[] = []
  let paints = 0
  const action = (name: string) => Rect({
    width: 20, height: 30, visibility: "hidden",
    groupHover: { name: "item", visibility: "visible" },
    groupFocusWithin: { name: "item", visibility: "visible" },
    accessibility: { role: "button", label: name },
    interact: presses(pressed, name),
    onKeyDown(event) {
      if (event.key === "Enter") {
        pressed.push(name)
        event.preventDefault()
      }
    },
    draw(canvas) { paints++; canvas.fillRect(0, 0, 20, 30, "accent") },
  })
  const descriptions = () => app.nodes.map(node => node.label)
  const focused = () => app.nodes.find(node => node.focused)?.label
  try {
    app.scene.update(() => Col({ children: [
      Row({ hoverGroup: "item", children: [
        Rect({ width: 20, height: 30, onKeyDown: noop, accessibility: { role: "button", label: "First row" } }),
        action("First action"),
      ] }),
      Row({ hoverGroup: "item", onKeyDown: noop, accessibility: { role: "button", label: "Second row" }, children: [
        Rect({ width: 20, height: 30 }),
        action("Second action"),
      ] }),
    ] }))
    app.settle()
    expect(descriptions()).toEqual(["First row", "Second row"])
    expect(app.click(25, 10)).toBe(false)
    expect(paints).toBe(2)

    expect(app.key("Tab")).toBe(true)
    expect(app.key("Tab")).toBe(true)
    app.settle()
    expect(focused()).toBe("First action")
    expect(descriptions()).toEqual(["First row", "First action", "Second row"])
    expect(app.frames.at(-1)).toMatchObject({ layoutPasses: 0, drawCallbacks: 0 })
    expect(app.key("Enter")).toBe(true)
    expect(pressed).toEqual(["First action"])

    app.hover(5, 40)
    app.settle()
    expect(descriptions()).toContain("Second action")
    app.hover()
    app.settle()
    expect(descriptions()).not.toContain("Second action")
    expect(descriptions()).toContain("First action")

    expect(app.key("Tab")).toBe(true)
    app.settle()
    expect(focused()).toBe("Second row")
    expect(descriptions()).toEqual(["First row", "Second row", "Second action"])
    expect(app.pressable(25, 10)).toBe(false)

    app.focus.surfaceBlur()
    app.settle()
    expect(descriptions()).toEqual(["First row", "Second row"])
    app.focus.surfaceFocused()
    app.settle()
    expect(focused()).toBe("Second row")
    expect(descriptions()).toContain("Second action")
    expect(paints).toBe(2)
  } finally { app.scene.dispose() }
})

test("a newly matching focus-within rule applies to a group that already has focus", () => {
  const app = fixture()
  const [group, setGroup] = createSignal("other")
  try {
    app.scene.update(() => Row({
      hoverGroup: "item", onKeyDown: noop,
      children: Rect({
        width: 20, height: 30, visibility: "hidden",
        get groupFocusWithin() { return { name: group(), visibility: "visible" } },
        accessibility: { role: "button", label: "Row action" },
      }),
    }))
    app.settle()
    expect(app.key("Tab")).toBe(true)
    app.settle()
    expect(app.nodes).toHaveLength(0)
    setGroup("item")
    app.settle()
    expect(app.nodes.map(node => node.label)).toEqual(["Row action"])
    expect(app.frames.at(-1)).toMatchObject({ layoutPasses: 0 })
    setGroup("other")
    app.settle()
    expect(app.nodes).toHaveLength(0)
  } finally { app.scene.dispose() }
})

function presses(log: string[], name: string): InteractSubscriber {
  return interact(t => [
    t.on("pointerdown", noop),
    t.on("pointerup", event => { if (event.inside) log.push(name) }),
  ])
}

const fillLayer = { sizing: "matchParent" } satisfies LayerChildProps

const fitColumn = [20]
const fitChild = defineLayoutProtocol({
  measure(width, [child]) {
    const measured = child.measure(width)
    return { height: measured.height, place: (_, place) => place(measured, { x: 0, y: 0 }) }
  },
})

test.each([
  ["Row", Row], ["Col", Col], ["Layers", Layers],
  ["Grid", (props: ContainerProps) => Grid(mergeProps(props, { columns: fitColumn }))],
  ["Layout", (props: ContainerProps) => Layout(mergeProps(props, { layout: fitChild }))],
] as const)("%s measures and places children with per-edge padding", (_, container) => {
  const tree = new FineTree(noop, noop)
  const [top, setTop] = createSignal(3)
  tree.mount(() => container({
    get padding() { return { top: top(), right: 9 } }, paddingX: 2, paddingY: 11, children: Rect({ width: 20, height: 10 }),
  }))
  const show = (next: number) => setTop(next)
  const place = () => {
    const layout = createLayout(0, tree.dirtyPaint, text)
    const size = layout.measureRoot(tree.root, 100, true)
    layout.placeRoot(tree.root, size.height)
    return { size, child: tree.root.layoutChildren[0].layoutChildren[0].bounds }
  }
  try {
    expect(place()).toEqual({ size: { width: 31, height: 24 }, child: { x: 2, y: 3, width: 20, height: 10 } })
    tree.layoutDirty = false
    show(3)
    expect(tree.layoutDirty).toBe(false)
    show(7)
    expect(tree.layoutDirty).toBe(true)
    expect(place()).toEqual({ size: { width: 31, height: 28 }, child: { x: 2, y: 7, width: 20, height: 10 } })
  } finally { tree.dispose() }
})

test("a Row takes presses over itself and its passive children, and yields to a child with its own handler", () => {
  const log: string[] = []
  const app = fixture()
  app.scene.update(() => Row({ height: 40, gap: 10, padding: 10, interact: presses(log, "row"), children: [
    Rect({ width: 50, height: 20, style: { fill: "#ff0000" } }),
    Rect({ width: 50, height: 20, interact: presses(log, "button") }),
  ] }))
  app.settle()
  expect(app.click(5, 5)).toBe(true)
  expect(app.click(30, 20)).toBe(true)
  expect(app.click(90, 20)).toBe(true)
  expect(log).toEqual(["row", "row", "button"])
  expect(app.click(100, 80)).toBe(false)
})

test("a click bubbles after the captured release, using each receiver's local coordinates", () => {
  const app = fixture()
  const events: ClickInputEvent[] = []
  const order: string[] = []
  let stop = false
  function receive(event: ClickInputEvent): void {
    events.push(event)
    order.push(String(event.currentTarget.id))
    if (stop && event.currentTarget.id === "card") event.stopPropagation()
  }
  try {
    app.scene.update(() => Col({ id: "outer", width: 100, height: 70, padding: 10, onClick: receive,
      interact: t => [
        t.on("pointerdown", e => order.push(`outer:${e.type}`)),
        t.on("pointerup", e => order.push(`outer:${e.type}`)),
      ],
      children: Col({ id: "card", width: 70, height: 50, padding: 10, onClick: receive,
        children: Rect({ id: "field", width: 20, height: 18, onClick: receive,
          transform: { scale: 2, origin: { x: 0, y: 0 } },
          interact: t => [
            t.on("pointerdown", e => order.push(`field:${e.type}`)),
            t.on("pointerup", e => order.push(`field:${e.type}`)),
          ] }) }) }))
    app.settle()
    expect(app.click(32, 28)).toBe(true)
    expect(order).toEqual(["field:down", "field:up", "field", "card", "outer"])
    expect(events.map(event => event.position)).toEqual([{ x: 6, y: 4 }, { x: 22, y: 18 }, { x: 32, y: 28 }])
    expect(events[0].target).toBe(events[0].currentTarget)
    expect(events.every(event => event.target === events[0].target)).toBe(true)
    expect(events[1].target).not.toBe(events[1].currentTarget)
    expect(events[1].canvasPosition).toEqual({ x: 32, y: 28 })

    stop = true
    order.length = 0
    expect(app.click(32, 28)).toBe(true)
    expect(order).toEqual(["field:down", "field:up", "field", "card"])
  } finally {
    app.scene.dispose()
  }
})

test("dragging, cancellation, occlusion and unmount keep a captured press from becoming a click", () => {
  const app = fixture()
  const [front, setFront] = createSignal(false)
  const raw: string[] = []
  const clicks: string[] = []
  let unmountOnUp = false
  try {
    app.scene.update(() => Layers({ width: 80, height: 45, alignment: "topStart", onClick: () => clicks.push("stack"), children: [
      Rect({ width: 65, height: 40, onClick: () => clicks.push("back"), interact: t => [
        t.on("pointerdown", event => { raw.push(event.type) }),
        t.on("pointermove", event => { raw.push(event.type) }),
        t.on("pointercancel", event => { raw.push(event.type) }),
        t.on("pointerup", event => {
          raw.push(event.type)
          if (unmountOnUp) app.scene.update(() => Rect({ height: 5 }))
        }),
      ] }),
      Rect({ width: 65, height: 40, zIndex: 1, get visibility() { return front() ? "visible" : "hidden" },
        onClick: () => clicks.push("front") }),
    ] }))
    app.settle()
    const overlaid = app.pressPointer(25, 20)!
    setFront(true)
    app.settle()
    overlaid("up", 25, 20)
    expect(raw).toEqual(["down", "up"])
    expect(clicks).toEqual([])

    setFront(false)
    app.settle()
    const dragged = app.pressPointer(25, 20)!
    dragged("move", 38, 20)
    dragged("move", 25, 20)
    dragged("up", 25, 20)
    const cancelled = app.pressPointer(25, 20)!
    cancelled("cancel", 25, 20)
    cancelled("up", 25, 20)
    expect(clicks).toEqual([])

    unmountOnUp = true
    expect(app.click(25, 20)).toBe(true)
    expect(clicks).toEqual([])
    expect(raw.at(-1)).toBe("up")
  } finally {
    app.scene.dispose()
  }
})

test("a primary click and a middle-button gesture can share one view", () => {
  const app = fixture()
  const events: string[] = []
  try {
    app.scene.update(() => Rect({ width: 50, height: 25,
      onClick: () => events.push("click"),
      interact: t => [
        t.on("pointerdown", event => events.push(`${event.button}:${event.type}`), { buttons: [1] }),
        t.on("pointerup", event => events.push(`${event.button}:${event.type}`)),
      ] }))
    app.settle()
    expect(app.click(10, 10)).toBe(true)
    app.pressPointer(10, 10, 1)!("up", 10, 10)
    expect(events).toEqual(["click", "1:down", "1:up"])
  } finally {
    app.scene.dispose()
  }
})

test("a click bubbles inside its overlay without reaching the declaring view", () => {
  const app = fixture()
  const events: string[] = []
  try {
    app.scene.update(() => Col({ height: 100, onClick: () => events.push("page"), children: [
      Overlay({ open: true, modal: true, placement: { kind: "absolute", x: 35, y: 25 }, get children() {
        return Col({ width: 70, height: 35, onClick: () => events.push("panel"), children:
          Rect({ width: 50, height: 25, onClick: () => events.push("control"), accessibility: { role: "button", label: "Panel control" } }),
        })
      },
      }),
    ] }))
    app.settle()
    const { x, y } = app.nodes.find(node => node.label === "Panel control")!.bounds
    expect(app.click(x + 10, y + 10)).toBe(true)
    expect(events).toEqual(["control", "panel"])
  } finally {
    app.scene.dispose()
  }
})

test("a custom waterfall layout measures each tile once and receives its final allocated size", () => {
  const app = fixture()
  const gap = 4
  const widths: number[] = []
  let placementSize: Readonly<Size> | undefined
  const customLayout = defineLayoutProtocol({
    idealWidth: children => Math.max(0, ...children.map(child => child.idealWidth)) * 2 + gap,
    measure(width, children) {
      const columnWidth = (width - gap) / 2
      const nextY = [0, 0]
      const tiles = children.map(child => {
        const column = nextY[0] <= nextY[1] ? 0 : 1
        const tile = child.measure(columnWidth)
        const y = nextY[column]
        nextY[column] += tile.height + gap
        return { tile, x: column * (columnWidth + gap), y }
      })
      return {
        height: Math.max(...nextY) - gap,
        place({ size }, placeChild) {
          placementSize = size
          for (const { tile, x, y } of tiles) placeChild(tile, { x, y })
        },
      }
    },
  })
  try {
    app.scene.update(() => Row({ height: 100, align: "stretch", children: [
      Layout({ layout: customLayout, padding: 4, children: [1, 0.5, 1.5, 0.25].map((ratio, index) => Rect({
        width: 40, accessibility: { role: "img", label: `tile-${index}` },
        measureHeight(width) { widths.push(width); return width * ratio },
      })) }),
      Rect({ width: 8, height: 10, accessibility: { role: "img", label: "neighbor" } }),
    ] }))
    app.settle()
    expect(widths).toEqual([40, 40, 40, 40])
    expect(placementSize).toEqual({ width: 84, height: 92 })
    expect(Object.fromEntries(app.nodes.map(({ label, bounds }) => [label, bounds]))).toEqual({
      "tile-0": { x: 4, y: 4, width: 40, height: 40 },
      "tile-1": { x: 48, y: 4, width: 40, height: 20 },
      "tile-2": { x: 48, y: 28, width: 40, height: 60 },
      "tile-3": { x: 4, y: 48, width: 40, height: 10 },
      neighbor: { x: 92, y: 0, width: 8, height: 10 },
    })
  } finally {
    app.scene.dispose()
  }
})

test("an empty string from a conditional child occupies no layout space", () => {
  const app = fixture()
  const item = (label: string) => Rect({ width: 20, height: 20, accessibility: { role: "img", label } })
  const [branch, setBranch] = createSignal("")
  const show = (next: string) => setBranch(next)
  try {
    app.scene.update(() => Row({ gap: 6, children: [item("start"), () => branch() && item(branch()), item("end")] }))
    app.settle()
    expect(app.nodes.map(({ label, bounds }) => [label, bounds.x])).toEqual([["start", 0], ["end", 26]])
    show("branch")
    app.settle()
    expect(app.nodes.map(({ label, bounds }) => [label, bounds.x])).toEqual([["start", 0], ["branch", 26], ["end", 52]])
  } finally { app.scene.dispose() }
})

test("a custom layout sees resolved limits and measures and places within them", () => {
  const app = fixture()
  const maxWidth = signal(100)
  const proposal = signal(160)
  let preferred: LayoutChild | undefined
  let measured: Size | undefined
  let allocated: Size | undefined
  const customLayout = defineLayoutProtocol({
    idealWidth([child]) { preferred = child; return child.idealWidth },
    measure(width, [child]) {
      expect(width).toBe(120)
      expect(child).toMatchObject({ ...preferred })
      const size = measured = child.measure(proposal.get())
      return { height: size.height, place({ size: available }, placeChild) {
        allocated = available
        placeChild(size, { x: 0, y: 0, height: 100 })
      } }
    },
  })
  const update = (limit?: RectProps["maxWidth"]) => app.scene.update(() => Layout({
    layout: customLayout, padding: 5, maxWidth: 130, minHeight: 65,
    children: Rect({
      id: "tile", minWidth: 60, maxWidth: limit, minHeight: 25, maxHeight: 35,
      measureWidth: () => 30, measureHeight: width => width / 10,
      accessibility: { role: "img", label: "tile" },
    }),
  }))
  try {
    update(maxWidth)
    app.settle()
    expect(preferred).toEqual({ id: "tile", idealWidth: 60, minWidth: 60, maxWidth: 100, minHeight: 25, maxHeight: 35 })
    expect(measured).toMatchObject({ width: 100, height: 25 })
    expect(allocated).toEqual({ width: 120, height: 55 })
    expect(app.nodes[0].bounds).toEqual({ x: 5, y: 5, width: 100, height: 35 })

    maxWidth.set(40)
    app.settle()
    expect(preferred?.maxWidth).toBe(60)
    expect(measured?.width).toBe(60)
    expect(app.nodes[0].bounds.width).toBe(60)

    update()
    app.settle()
    expect(measured?.width).toBe(160)
    proposal.set(10)
    app.settle()
    expect(measured?.width).toBe(60)
    const frameCount = app.frames.length
    maxWidth.set(70)
    app.settle()
    expect(app.frames).toHaveLength(frameCount)
  } finally { app.scene.dispose() }
})

test("Row and Col redistribute flexible space within child limits", () => {
  for (const axis of ["width", "height"] as const) {
    const Container = axis === "width" ? Row : Col
    const limits = (min: number, max: number): ContainerProps => axis === "width"
      ? { minWidth: min, maxWidth: max } : { minHeight: min, maxHeight: max }
    const tile = (props: ContainerProps = {}) => Col({
      grow: 1, ...props, children: Rect({ width: 40, height: 40 }),
    })
    const tree = new FineTree(noop, noop)
    try {
      tree.mount(() => Container({ grow: 1, children: [tile(limits(30, 45)), tile(limits(15, 55)), tile()] }))
      const coordinate = axis === "width" ? "x" : "y"
      for (const [extent, first, second, third] of [[160, 45, 55, 60], [80, 30, 25, 25], [30, 30, 15, 0]]) {
        const layout = createLayout(0, tree.dirtyPaint, text, tree.layoutValues)
        layout.measureRoot(tree.root, axis === "width" ? extent : 80)
        layout.placeRoot(tree.root, axis === "height" ? extent : 80)
        expect(tree.root.layoutChildren[0].layoutChildren.map(({ bounds }) => [bounds[coordinate], bounds[axis]]))
          .toEqual([[0, first], [first, second], [first + second, third]])
      }
    } finally { tree.dispose() }
  }
})

test("Grid reserves fractional track minimums and respects a cell's cap within its track", () => {
  const tree = new FineTree(noop, noop)
  try {
    tree.mount(() => Grid({ height: 80, align: "stretch", columns: [fr(1), fr(1)], rows: [fr(1), fr(1)], children: [
      GridCell({ minWidth: 80, maxWidth: 90, minHeight: 56 }),
      GridCell({}),
      GridCell({ columnSpan: 2 }),
    ] }))
    function bounds(width: number) {
      const layout = createLayout(0, tree.dirtyPaint, text, tree.layoutValues)
      layout.measureRoot(tree.root, width)
      layout.placeRoot(tree.root, 100)
      const grid = tree.root.layoutChildren[0]
      expect(grid.layoutProtocol).toBeUndefined()
      return grid.layoutChildren.map(child => child.bounds)
    }
    expect(bounds(120)).toEqual([
      { x: 0, y: 0, width: 80, height: 56 }, { x: 80, y: 0, width: 40, height: 56 },
      { x: 0, y: 56, width: 120, height: 24 },
    ])
    expect(bounds(200)).toEqual([
      { x: 0, y: 0, width: 90, height: 56 }, { x: 100, y: 0, width: 100, height: 56 },
      { x: 0, y: 56, width: 200, height: 24 },
    ])
  } finally { tree.dispose() }
})

test("Grid preserves cell placement across height changes and reflows after a span change", () => {
  const tree = new FineTree(noop, noop)
  const [span, setSpan] = createSignal(1)
  const [height, setHeight] = createSignal(10)
  tree.mount(() => Grid({ columns: [20, 20], rowGap: 3, children: [
    GridCell({ get columnSpan() { return span() }, get height() { return height() } }),
    GridCell({ height: 10 }),
  ] }))
  const layout = createLayout(0, tree.dirtyPaint, text, tree.layoutValues)
  const placeGrid = () => {
    const { height } = layout.measureRoot(tree.root, 40)
    layout.placeRoot(tree.root, height)
    return tree.root.children[0]
  }
  try {
    const grid = placeGrid()
    expect(grid.children[0].bounds).toEqual({ x: 0, y: 0, width: 20, height: 10 })
    expect(grid.children[1].bounds).toEqual({ x: 20, y: 0, width: 20, height: 10 })

    setHeight(16)
    placeGrid()
    expect(grid.children[0].bounds).toEqual({ x: 0, y: 0, width: 20, height: 16 })
    expect(grid.children[1].bounds).toEqual({ x: 20, y: 0, width: 20, height: 10 })

    setSpan(2)
    placeGrid()
    expect(grid.children[0].bounds).toEqual({ x: 0, y: 0, width: 40, height: 16 })
    expect(grid.children[1].bounds).toEqual({ x: 0, y: 19, width: 20, height: 10 })
  } finally {
    tree.dispose()
  }
})

test("a Row allocates a Rect's preferred text width before measuring its height", () => {
  const app = fixture({ ...text, measureText: (_font, value) => value === "Run" ? 24 : 120 })
  const label = signal("Run")
  const fill = signal<PaintColor>("accent")
  const widths: number[] = []
  const bounds = (label: string) => app.nodes.find(node => node.label === label)?.bounds
  try {
    app.scene.update(() => Row({ width: 120, gap: 4, children: [
      Rect({
        measureWidth: ({ text }) => text.measureText("13px system-ui", label.get()) + 16,
        measureHeight(width) { widths.push(width); return width / 4 },
        draw: (canvas, size) => canvas.fillRect(0, 0, size.width, size.height, fill.get()),
        accessibility: { role: "button", label: "custom" },
      }),
      Rect({ width: 32, height: 8, accessibility: { role: "button", label: "details" } }),
      Rect({ grow: 1, height: 8, accessibility: { role: "img", label: "filler" } }),
    ] }))
    app.settle()
    expect(bounds("custom")).toEqual({ x: 0, y: 0, width: 40, height: 10 })
    expect(bounds("filler")?.width).toBe(40)

    fill.set("text")
    app.settle()
    expect(app.frames.at(-1)?.layoutPasses).toBe(0)
    expect(widths).toEqual([40])

    label.set("打开工作区")
    app.settle()
    expect(widths).toEqual([40, 80])
    expect(bounds("custom")).toEqual({ x: 0, y: 0, width: 80, height: 20 })
    expect(bounds("details")?.x).toBe(84)
  } finally {
    app.scene.dispose()
  }
})

test("an explicit width and matchParent suspend a Rect's intrinsic width measurement", () => {
  const tree = new FineTree(noop, noop)
  const preferredWidth = signal(24)
  const preferredHeight = signal(12)
  let widthReads = 0
  const measureWidth: RectProps["measureWidth"] = context => {
    expect(context.text).toBe(text)
    expect(context.textRevision).toBe(7)
    widthReads++
    return preferredWidth.get()
  }
  const measureHeight = () => preferredHeight.get()
  const layout = createLayout(7, tree.dirtyPaint, text)
  const show = (props: RectProps = {}) => {
    tree.mount(() => Layers({ children: [
      Rect({ width: 90, height: 25 }),
      Rect({ measureWidth, measureHeight, ...props }),
    ] }))
    layout.measureRoot(tree.root, 160)
    layout.placeRoot(tree.root, 100)
    tree.layoutDirty = false
    return tree.root.layoutChildren[0].layoutChildren[1].bounds
  }

  try {
    expect(show()).toMatchObject({ width: 24, height: 12 })
    expect(show({ width: 0 })).toMatchObject({ width: 0, height: 12 })
    expect(widthReads).toBe(1)
    preferredWidth.set(32)
    expect(tree.layoutDirty).toBe(false)
    preferredHeight.set(18)
    expect(tree.layoutDirty).toBe(true)

    expect(show()).toMatchObject({ width: 32, height: 18 })
    expect(show(fillLayer)).toMatchObject({ width: 160, height: 25 })
    expect(widthReads).toBe(2)
    preferredWidth.set(38)
    expect(tree.layoutDirty).toBe(false)
    expect(show({ height: 14 })).toMatchObject({ width: 38, height: 14 })
    preferredHeight.set(19)
    expect(tree.layoutDirty).toBe(false)
    preferredWidth.set(42)
    expect(tree.layoutDirty).toBe(true)

    tree.mount(() => null)
    tree.layoutDirty = false
    preferredWidth.set(44)
    expect(tree.layoutDirty).toBe(false)
  } finally {
    tree.dispose()
  }
})

test("a parent-assigned height suspends the intrinsic Rect measurement and its subscriptions", () => {
  const tree = new FineTree(noop, noop)
  const height = signal(20)
  const widths: number[] = []
  try {
    tree.mount(() => Rect({ measureHeight(width, context) {
      expect(context.text).toBe(text)
      expect(context.textRevision).toBe(7)
      widths.push(width)
      return height.get()
    } }))
    const layout = createLayout(7, tree.dirtyPaint, text)
    expect(layout.measureRoot(tree.root, 160).height).toBe(20)
    const [leaf] = tree.root.layoutChildren
    expect(layout.remeasure(leaf, 140, undefined, 30)).toBe(30)
    expect(widths).toEqual([160])

    tree.layoutDirty = false
    height.set(25)
    expect(tree.layoutDirty).toBe(false)
    expect(layout.remeasure(leaf, 140)).toBe(25)
    expect(widths).toEqual([160, 140])
    height.set(26)
    expect(tree.layoutDirty).toBe(true)
  } finally {
    tree.dispose()
  }
})

test("custom layout measurement and placement handles are limited to their phase", () => {
  const app = fixture()
  let measureOutside!: () => void
  let placeOutside!: () => void
  try {
    app.scene.update(() => Layout({ children: Rect({ height: 12 }), layout: defineLayoutProtocol({
      measure(width, [child]) {
        measureOutside = () => { child.measure(width) }
        const measured = child.measure(width)
        return { height: measured.height, place(_, placeChild) {
          placeOutside = () => placeChild(measured, { x: 0, y: 0 })
          placeOutside()
        } }
      },
    }) }))
    app.settle()
    expect(measureOutside).toThrow("Measure Layout children during the measure callback.")
    expect(placeOutside).toThrow("Place Layout children during the place callback.")
  } finally {
    app.scene.dispose()
  }
})

test("ordinary Layout prepares and mounts an external window before measurement and reuses its coverage", () => {
  const app = fixture()
  const [camera, setCamera] = createSignal(-20)
  const [records, setRecords] = createSignal([{ id: "near", x: -15 }, { id: "far", x: 210 }])
  const [mounted, setMounted] = createSignal<readonly { id: string; x: number }[]>([])
  const [extraHeight, setExtraHeight] = createSignal(5)
  const [enabled, setEnabled] = createSignal(true)
  const preparations: number[] = []
  const measurements: (number | undefined)[] = []
  const layout = defineLayoutProtocol({
    viewport: {
      prepare({ visible }) {
        preparations.push(visible.x)
        if (visible.x === 500) setCamera(610)
        const coverage = { ...visible, x: visible.x - 16, width: visible.width + 32 }
        const items = records().filter(item => item.x >= coverage.x && item.x < coverage.x + coverage.width)
        setMounted(items)
        return { coverage, items }
      },
    },
    measure(_width, children, viewport, prepared) {
      measurements.push(viewport?.visible.x)
      const slots = children.map(child => child.measure(24))
      if (viewport) expect(children.map(child => child.id)).toEqual(prepared!.items.map(item => item.id))
      return { height: 30, coverage: prepared?.coverage, place(_, place) {
        slots.forEach((slot, i) => place(slot, { x: i * 24, y: 0 }))
      } }
    },
  })
  try {
    app.scene.update(() => {
      const visible = createMemo(() => ({ x: camera(), y: -12, width: 45, height: 30 }))
      return Col({ children: [
        Rect({ get height() { return extraHeight() } }),
        Layout({ layout, get viewport() { return enabled() ? visible : undefined },
          children: For({ get each() { return mounted() }, children: item => Rect({ id: item.id, height: 25,
            accessibility: { role: "button", label: item.id } }) }),
        }),
      ] })
    })
    app.settle()
    expect(preparations).toEqual([-20])
    expect(app.nodes.map(node => node.label)).toEqual(["near"])

    const before = app.frames.length
    setCamera(-10)
    app.settle()
    expect(app.frames.length).toBe(before)
    expect(measurements).toEqual([-20])

    setExtraHeight(6)
    app.settle()
    expect(measurements.at(-1)).toBe(-10)
    expect(preparations).toEqual([-20])

    setCamera(205)
    app.settle()
    expect(preparations).toEqual([-20, 205])
    expect(app.nodes.map(node => node.label)).toEqual(["far"])

    setRecords([{ id: "updated", x: 225 }])
    app.settle()
    expect(preparations).toEqual([-20, 205, 205])
    expect(app.nodes.map(node => node.label)).toEqual(["updated"])

    setEnabled(false)
    app.settle()
    expect(measurements.at(-1)).toBeUndefined()
    const disabledFrames = app.frames.length
    setCamera(500)
    app.settle()
    expect(app.frames.length).toBe(disabledFrames)
    setEnabled(true)
    app.settle()
    expect(preparations.slice(-2)).toEqual([500, 610])
    expect(measurements.at(-1)).toBe(610)
  } finally {
    app.scene.dispose()
  }
})

test("public hit queries share press stacking, clipping, and button rules", () => {
  const app = fixture()
  const front = createOverlayAnchor()
  const back = createOverlayAnchor()
  const [scale, setScale] = createSignal(1)
  const presses: string[] = []
  let geometry!: () => ViewGeometry | undefined
  try {
    app.scene.update(() => {
      geometry = createGeometry(front)
      return Layers({ width: 60, height: 40, alignment: "topStart", clip: true, children: [
        Rect({ id: "back", anchorRef: back, width: 50, height: 40,
          interact: t => [
            t.on("pointerdown", noop, { buttons: [0, 1] }),
            t.on("pointerup", () => { presses.push("back") }),
          ] }),
        Rect({ id: "front", anchorRef: front, width: 50, height: 40, zIndex: 1,
          transform: () => ({ scale: scale(), translateX: 12, origin: { x: 0, y: 0 } }),
          interact: t => [
            t.on("pointerdown", noop),
            t.on("pointerup", () => { presses.push("front") }),
          ] }),
      ] })
    })
    const point = { x: 24, y: 15 }
    expect(app.hitAt(point)).toBeUndefined()
    app.settle()
    expect(app.hitAt(point)).toEqual({ id: "front", anchor: front, position: { x: 12, y: 15 }, size: { width: 50, height: 40 } })
    expect(app.hitAt(point, 1)?.anchor).toBe(back)
    expect(app.hitAt({ x: 61, y: 15 })).toBeUndefined()
    expect(presses).toEqual([])
    expect(app.click(point.x, point.y)).toBe(true)
    expect(presses).toEqual(["front"])

    setScale(0)
    app.settle()
    expect(geometry()!.localPoint(point)).toBeUndefined()
    expect(app.hitAt(point)?.anchor).toBe(back)
  } finally {
    app.scene.dispose()
  }
})

test("Layers sizes to its largest content on each axis and aligns decorations within its padding", () => {
  const app = fixture()
  const layer = (label: string, props: RectProps) => Rect({ ...props, accessibility: { role: "img", label } })
  app.scene.update(() => Col({ align: "start", children: Layers({ padding: 8, children: [
    layer("background", { width: 160, height: 100, ...fillLayer }),
    layer("wide", { width: 60, height: 20 }),
    layer("tall", { width: 20, height: 40 }),
    layer("decoration", { width: 180, height: 100, sizing: "overlay" }),
    layer("badge", { width: 12, height: 8, sizing: "overlay", alignSelf: "start", justifySelf: "end" }),
    layer("footer", { width: 90, height: 5, sizing: "overlay", alignSelf: "end" }),
  ] }) }))
  app.settle()

  expect(Object.fromEntries(app.nodes.map(({ label, bounds }) => [label, bounds]))).toEqual({
    background: { x: 8, y: 8, width: 60, height: 40 },
    wide: { x: 8, y: 18, width: 60, height: 20 },
    tall: { x: 28, y: 8, width: 20, height: 40 },
    decoration: { x: 8, y: 8, width: 60, height: 40 },
    badge: { x: 56, y: 8, width: 12, height: 8 },
    footer: { x: 8, y: 43, width: 60, height: 5 },
  })
  app.scene.dispose()
})

test("Layers updates item placement when its values change", () => {
  const app = fixture()
  const width = signal(80)
  const height = signal(16)
  const [placement, setPlacement] = createSignal<LayerChildProps>({ sizing: "overlay" })
  app.scene.update(() => Col({ align: "start", children: Layers({ alignment: "bottomEnd", children: [
    Rect({ width: 40, height: 24 }),
    Col({
      width, height, onClick: noop,
      get sizing() { return placement().sizing }, get alignSelf() { return placement().alignSelf },
    }),
  ] }) }))
  function show(next: LayerChildProps) {
    setPlacement(next)
    app.settle()
  }

  app.settle()
  expect(app.click(10, 4)).toBe(false)
  expect(app.click(10, 20)).toBe(true)
  const frames = app.frames.length

  show({ sizing: "overlay" })
  expect(app.frames).toHaveLength(frames)
  show({ sizing: "overlay", alignSelf: "start" })
  expect(app.click(10, 4)).toBe(true)
  expect(app.click(10, 20)).toBe(false)
  expect(app.click(70, 4)).toBe(false)
  show({ alignSelf: "start" })
  expect(app.click(70, 4)).toBe(true)

  show({ sizing: "matchParent" })
  expect(app.click(35, 22)).toBe(true)
  expect(app.click(70, 4)).toBe(false)
  const filledFrames = app.frames.length
  width.set(60)
  height.set(21)
  app.settle()
  expect(app.frames).toHaveLength(filledFrames)
  show({ alignSelf: "start" })
  expect(app.click(55, 20)).toBe(true)
  expect(app.click(70, 4)).toBe(false)
  app.scene.dispose()
})

test("Layers fills its allocated height, hits the top layer first and clips translated layers", () => {
  const app = fixture()
  const log: string[] = []
  const translateX = signal(0)
  app.scene.update(() => Layers({ width: 100, grow: 1, clip: true, children: [
    Rect({ ...fillLayer, style: { fill: "panel" }, interact: presses(log, "background") }),
    Rect({
      width: 60, height: 30, transform: { translateX }, interact: presses(log, "top"),
      draw: (canvas, { width, height }) => canvas.fillRect(0, 0, width, height, "accent"),
    }),
  ] }))
  app.settle()
  expect(app.frames.at(-1)?.drawCallbacks).toBe(1)
  expect(app.click(50, 50)).toBe(true)
  expect(app.click(10, 95)).toBe(true)

  translateX.set(60)
  app.settle()
  expect(app.frames.at(-1)).toMatchObject({ layoutPasses: 0, drawCallbacks: 0 })
  expect(app.click(50, 50)).toBe(true)
  expect(app.click(90, 50)).toBe(true)
  expect(app.click(110, 50)).toBe(false)
  expect(log).toEqual(["top", "background", "background", "top"])
  app.scene.dispose()
})

test("Layers resolves proportional widths on ordinary children and single-axis proportional sizes on overlay children", () => {
  const app = fixture()
  let baseSize: { width: number; height: number } | undefined
  let railSize: { width: number; height: number } | undefined
  app.scene.update(() => Layers({
    width: 200, padding: 8, alignment: "topStart", children: [
      Rect({
        width: "100%", height: 60,
        draw: (_canvas, size) => { baseSize = { ...size } },
      }),
      Rect({
        sizing: "overlay", justifySelf: "end", alignSelf: "start", width: 10, height: "100%",
        draw: (_canvas, size) => { railSize = { ...size } },
      }),
    ],
  }))
  app.settle()
  expect(baseSize).toEqual({ width: 184, height: 60 })
  expect(railSize).toEqual({ width: 10, height: 60 })
  app.scene.dispose()
})

test("a container without a fill is still a target, and stops being one when its handler goes away", () => {
  const log: string[] = []
  const app = fixture()
  const [pressable, setPressable] = createSignal(true)
  app.scene.update(() => Col({
    height: 40, get interact() { return pressable() ? presses(log, "col") : undefined }, children: [Rect({ height: 10 })],
  }))
  const show = (next: boolean) => {
    setPressable(next)
    app.settle()
  }
  show(true)
  expect(app.click(100, 30)).toBe(true)
  show(false)
  expect(app.click(100, 30)).toBe(false)
  expect(app.frames.at(-1)?.layoutPasses).toBe(0)
  show(true)
  expect(app.click(100, 30)).toBe(true)
  expect(app.frames.at(-1)?.layoutPasses).toBe(0)
  expect(log).toEqual(["col", "col"])
})

test("a new handler on every update costs no layout or paint", () => {
  const log: string[] = []
  const app = fixture()
  const [name, setName] = createSignal("first")
  app.scene.update(() => Row({
    height: 40, style: { fill: "#202020" }, get interact() { return presses(log, name()) }, children: [Rect({ width: 10, height: 10 })],
  }))
  app.settle()
  const presented = app.frames.length
  setName("second")
  app.settle()
  expect(app.frames.length).toBe(presented)
  app.click(100, 20)
  expect(log).toEqual(["second"])
})

test("adding a background inside a ScrollView preserves its current scroll offset", () => {
  const app = fixture()
  const [offset, setOffset] = createSignal(Infinity)
  const [filled, setFilled] = createSignal(false)
  const scroll = createScrollController()
  app.scene.update(() => ScrollView({
    height: 100, anchor: "end", controller: scroll, get offset() { return offset() }, onScroll: setOffset, children: [
      Col({ id: "first", height: 100, get style() { return filled() ? { fill: "#ff0000" } : undefined } }), Rect({ height: 100 }),
    ],
  }))
  app.settle()
  setOffset(99.75)
  app.settle()
  setFilled(true)
  app.settle()
  expect(scroll.metrics.get().offset).toBe(99.75)
  expect(app.frames.at(-1)?.layoutPasses).toBe(0)
  scroll.scrollTo("first", { align: "start" })
  app.settle()
  expect(scroll.metrics.get().offset).toBe(0)
  app.scene.dispose()
})

test("a container in an overlay can gain and lose input without another layout pass", () => {
  const app = fixture()
  const log: string[] = []
  const [handler, setHandler] = createSignal<InteractSubscriber | undefined>(undefined)
  app.scene.update(() => Overlay({
    open: true, width: 100, placement: { kind: "absolute", x: 20, y: 20 },
    get children() { return Row({ height: 40, get interact() { return handler() } }) },
  }))
  const show = (sub?: InteractSubscriber) => {
    setHandler(() => sub)
    app.settle()
  }
  show()
  expect(app.click(30, 30)).toBe(false)
  show(presses(log, "panel"))
  expect(app.click(30, 30)).toBe(true)
  expect(app.frames.at(-1)?.overlayLayoutPasses).toBe(0)
  show()
  expect(app.click(30, 30)).toBe(false)
  expect(app.frames.at(-1)?.overlayLayoutPasses).toBe(0)
  expect(log).toEqual(["panel"])
  app.scene.dispose()
})

test("a rounded container ignores presses outside its corners and reacts to hover colors", () => {
  const log: string[] = []
  const app = fixture()
  app.scene.update(() => Row({ width: 100, height: 40, style: { fill: "#202020", radius: 20 }, interact: presses(log, "pill") }))
  app.settle()
  expect(app.click(1, 1)).toBe(false)
  expect(app.click(50, 20)).toBe(true)

  app.scene.update(() => Row({ width: 100, height: 40, style: { hover: { fill: "#303030" } } }))
  app.settle()
  expect(app.hovers(50, 20)).toBe(true)
  expect(app.click(50, 20)).toBe(false)
})

test("a container exposes accessibility, takes focus for keys, and can be pressed by assistive tools", () => {
  let pressed = 0
  const app = fixture()
  app.scene.update(() => Col({ children: [
    Row({ height: 30, accessibility: { role: "button", label: "Open settings", onPress: () => pressed++ },
      onKeyDown: noop, children: [Rect({ width: 10, height: 10 })] }),
    Row({ height: 30, children: [Rect({ width: 10, height: 10 })] }),
  ] }))
  app.settle()
  expect(app.nodes).toHaveLength(1)
  expect(app.nodes[0]).toMatchObject({
    role: "button", label: "Open settings", focusable: true, pressable: true, bounds: { x: 0, y: 0, width: 200, height: 30 },
  })
  expect(app.scene.performAccessibility({ id: app.nodes[0].id, action: "press" })).toBe(true)
  expect(pressed).toBe(1)
})

test("a ScrollView consumes wheel movement from descendants at both edges", () => {
  const app = fixture()
  const outer = createScrollController()
  const inner = createScrollController()
  const calls: number[] = []
  app.scene.update(() => ScrollView({ height: 100, controller: outer, children: [
    Row({ height: 40, onWheel: ({ deltaY }) => { calls.push(deltaY); return 5 }, children: [
      ScrollView({ width: 60, height: 30, controller: inner, children: [
        Rect({ height: 40, onWheel: ({ deltaY }) => { calls.push(deltaY); return Math.sign(deltaY) * 10 } }),
      ] }),
    ] }),
    Rect({ height: 200 }),
  ] }))
  app.settle()

  expect(app.wheel(10, 5, 40)).toBe(true)
  app.settle()
  expect(calls).toEqual([40])
  expect(inner.metrics.get().offset).toBe(10)
  expect(outer.metrics.get().offset).toBe(0)

  expect(app.wheel(10, 5, 40)).toBe(true)
  app.settle()
  expect(calls).toEqual([40, 40])
  expect(inner.metrics.get().offset).toBe(10)
  expect(outer.metrics.get().offset).toBe(0)

  expect(app.wheel(80, 5, 20)).toBe(true)
  app.settle()
  expect(outer.metrics.get().offset).toBe(15)

  expect(app.wheel(10, 5, -20)).toBe(true)
  app.settle()
  expect(app.wheel(10, 5, -20)).toBe(true)
  app.settle()
  expect(calls).toEqual([40, 40, 20, -20, -20])
  expect(inner.metrics.get().offset).toBe(0)
  expect(outer.metrics.get().offset).toBe(15)
  app.scene.dispose()
})

test("a ScrollView that cannot scroll passes the wheel to its containing Row", () => {
  const app = fixture()
  const calls: number[] = []
  app.scene.update(() => Row({ height: 60, onWheel: ({ deltaY }) => { calls.push(deltaY); return deltaY }, children:
    ScrollView({ width: 60, height: 40, children: Rect({ height: 20 }) }),
  }))
  app.settle()
  expect(app.wheel(10, 5, -24)).toBe(true)
  expect(calls).toEqual([-24])
  app.scene.dispose()
})

test("Row wrap packs items across lines with separate columnGap/rowGap, padding, justify, align, grow, and reactive toggle", () => {
  const app = fixture()
  const [wrap, setWrap] = createSignal(true)
  const [justify, setJustify] = createSignal<Justify>("start")
  const [align, setAlign] = createSignal<Alignment>("start")

  const chip = (label: string, width: number, height?: number, grow?: number) =>
    Rect({ width, height, grow, accessibility: { role: "button", label } })

  // Container width = 200, padding = 6 -> innerWidth = 188.
  // columnGap = 10, rowGap = 8.
  // Chips: A(80x16), B(70x24) -> 80 + 10 + 70 = 160 <= 188 (line 0, h=24)
  //        C(60x16) -> 160 + 10 + 60 = 230 > 188 -> wraps to line 1!
  //        D(90x12) -> 60 + 10 + 90 = 160 <= 188 (line 1, h=16)
  //        E(50x18) -> 160 + 10 + 50 = 220 > 188 -> wraps to line 2 (h=18)
  app.scene.update(() => Col({
    width: 200,
    align: "stretch",
    children: Row({
      get wrap() { return wrap() },
      get justify() { return justify() },
      get align() { return align() },
      padding: 6,
      columnGap: 10,
      rowGap: 8,
      accessibility: { role: "img", label: "WrapBox" },
      children: [
        chip("A", 80, 16),
        chip("B", 70, 24),
        chip("C", 60, 16),
        chip("D", 90, 12),
        chip("E", 50, 18),
      ],
    }),
  }))
  app.settle()

  const byLabel = () => Object.fromEntries(app.nodes.map(n => [n.label, n.bounds]))

  // Line 0 (y=6, h=24), Line 1 (y=6+24+8=38, h=16), Line 2 (y=38+16+8=62, h=18)
  // Total height = 6 + 24 + 8 + 16 + 8 + 18 + 6 = 86
  expect(byLabel()).toEqual({
    WrapBox: { x: 0, y: 0, width: 200, height: 86 },
    A: { x: 6, y: 6, width: 80, height: 16 },
    B: { x: 96, y: 6, width: 70, height: 24 },
    C: { x: 6, y: 38, width: 60, height: 16 },
    D: { x: 76, y: 38, width: 90, height: 12 },
    E: { x: 6, y: 62, width: 50, height: 18 },
  })

  // Per-line justify="between" and align="center"
  setJustify("between")
  setAlign("center")
  app.settle()
  const centered = byLabel()
  // Line 0: innerWidth=188, A=80, B=70 -> gap becomes 10 + 28 = 38 -> B.x = 6 + 80 + 38 = 124
  expect(centered.A).toEqual({ x: 6, y: 10, width: 80, height: 16 })
  expect(centered.B).toEqual({ x: 124, y: 6, width: 70, height: 24 })
  // Line 1: C=60, D=90 -> D.x = 6 + 60 + 38 = 104, D.y = 38 + (16-12)/2 = 40
  expect(centered.C).toEqual({ x: 6, y: 38, width: 60, height: 16 })
  expect(centered.D).toEqual({ x: 104, y: 40, width: 90, height: 12 })
  // Line 2: single item E stays at start x=6
  expect(centered.E).toEqual({ x: 6, y: 62, width: 50, height: 18 })

  // Reactive toggle wrap=false returns to a single horizontal line
  setWrap(false)
  setJustify("start")
  setAlign("start")
  app.settle()
  const singleLine = byLabel()
  expect(singleLine.WrapBox.height).toBe(36) // 6 + 24 + 6
  expect(singleLine.A.y).toBe(6)
  expect(singleLine.B.y).toBe(6)
  expect(singleLine.C.y).toBe(6)
  expect(singleLine.C.x).toBe(176)
  app.scene.dispose()
})

test("Row wrap allocates grow per line, stretches flexible children to line height, clamps oversized items, and keeps single-line idealWidth", () => {
  const app = fixture()
  app.scene.update(() => Col({
    width: 160,
    align: "stretch",
    children: [
      // Constrained width=160, gap=8:
      // Line 0: Fixed(60) + Flex(minWidth=40, grow=1) -> Flex grows to 160 - 60 - 8 = 92!
      //         Fixed has explicit height=32; Flex has no fixed height -> align="stretch" stretches Flex to 32!
      // Line 1: Oversized(minWidth=20, idealWidth=240 via child) shrinks to 160!
      Row({
        wrap: true,
        gap: 8,
        align: "stretch",
        children: [
          Rect({ width: 60, height: 32, accessibility: { role: "button", label: "Fixed" } }),
          Col({
            minWidth: 40, grow: 1,
            accessibility: { role: "button", label: "Flex" },
            children: Rect({ width: 40, height: 14 }),
          }),
          Col({
            minWidth: 20,
            accessibility: { role: "button", label: "Oversized" },
            children: Rect({ width: 240, height: 18 }),
          }),
        ],
      }),
      // Unconstrained intrinsic width check: inside Col align="start" with plenty of space (160),
      // two 50px items + 10px gap stay on one line with idealWidth = 110.
      Col({
        align: "start",
        children: Row({
          wrap: true,
          gap: 10,
          accessibility: { role: "img", label: "IntrinsicRow" },
          children: [
            Rect({ width: 50, height: 20, accessibility: { role: "button", label: "I1" } }),
            Rect({ width: 50, height: 20, accessibility: { role: "button", label: "I2" } }),
          ],
        }),
      }),
    ],
  }))
  app.settle()

  const byLabel = Object.fromEntries(app.nodes.map(n => [n.label, n.bounds]))
  expect(byLabel.Fixed).toEqual({ x: 0, y: 0, width: 60, height: 32 })
  expect(byLabel.Flex).toEqual({ x: 68, y: 0, width: 92, height: 32 })
  expect(byLabel.Oversized).toEqual({ x: 0, y: 40, width: 160, height: 18 })
  expect(byLabel.IntrinsicRow).toEqual({ x: 0, y: 58, width: 110, height: 20 })
  expect(byLabel.I1).toEqual({ x: 0, y: 58, width: 50, height: 20 })
  expect(byLabel.I2).toEqual({ x: 60, y: 58, width: 50, height: 20 })
  app.scene.dispose()
})
