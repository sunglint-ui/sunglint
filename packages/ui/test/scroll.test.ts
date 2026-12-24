import { coversViewport, viewportLayoutOf } from "../src/layout/protocol"
import { expect, test } from "bun:test"
import {
  Col, For, Layout, LazyList, Overlay, Rect, Row, ScrollView, Layers,
  coversInterval, coversWindow, createGeometry, createLayoutWindow, createMemo, createOverlayAnchor, createScrollController,
  createSignal, defineLayoutProtocol, observe, onCleanup, onMount, signal,
  type Accessor, type Bounds, type Child, type DrawCanvas, type LayoutPlacement, type OverlayAnchor, type Point,
  type ScrollAxis, type ViewGeometry,
} from "../src"
import { noop, stubScene } from "./harness"


const fixture = () => stubScene()

/**
 * Mount a view once and feed later values through a signal, the Setup-once equivalent of re-rendering with new props.
 * The first call mounts; every later call updates the signal the view reads.
 */
function reactiveShow<T>(app: ReturnType<typeof fixture>, view: (value: Accessor<T>) => Child): (value: T) => void {
  let write: ((value: T) => void) | undefined
  return value => {
    if (write) {
      write(value)
      return
    }
    const [read, set] = createSignal(value)
    write = next => { set(() => next) }
    app.scene.update(() => view(read))
  }
}

test("rows, columns and scroll variants share one stack protocol with their own constraints", () => {
  const app = fixture()
  app.viewport.height = 200
  const items = [0, 1]
  const itemWidth = (id: number) => id === 0 ? 56 : 28
  const renderItem = (id: number) => Rect({ width: itemWidth(id), height: 12 })
  const box = { width: 60, height: 40, padding: 4, gap: 4, align: "center" as const }
  try {
    app.scene.update(() => [
      Row({ ...box, children: items.map(renderItem) }),
      Col({ ...box, children: items.map(renderItem) }),
      ScrollView({ ...box, axis: "horizontal", children: items.map(renderItem) }),
      LazyList({ ...box, axis: "horizontal", items, itemKey: id => id, renderItem, estimatedItemWidth: itemWidth }),
    ])
    app.settle()
    const [row, col, scroll, lazy] = app.tree.root.layoutChildren
    expect(viewportLayoutOf(row)).toBeUndefined()
    expect(row.layoutProtocol).toBeUndefined()
    expect(col.layoutProtocol).toBeUndefined()
    expect(scroll.layoutProtocol).toBeUndefined()
    expect(viewportLayoutOf(lazy)).toBeDefined()
    expect(lazy.layoutProtocol).toBeDefined()

    const positions = (container: typeof row) => container.layoutChildren.map(({ bounds }) => [
      bounds.x - container.bounds.x, bounds.y - container.bounds.y, bounds.width, bounds.height,
    ])
    expect(positions(row)).toEqual([[4, 14, 56, 12], [64, 14, 28, 12]])
    expect(positions(col)).toEqual([[4, 4, 52, 12], [16, 20, 28, 12]])
    expect(positions(scroll)).toEqual([[4, 4, 56, 12], [18, 20, 28, 12]])
    expect(scroll.contentWidth).toBe(64)
    expect(positions(lazy)).toEqual(positions(row))
  } finally {
    app.scene.dispose()
  }
})

test.each(["ScrollView", "LazyList"] as const)("%s includes both ends of per-edge padding in two-axis scroll extents", kind => {
  const app = fixture()
  const controller = createScrollController()
  const items = [0, 1, 2, 3]
  const renderItem = (id: number) => Rect({ id, width: 120, height: 30 })
  const props = { controller, axis: "both" as const, width: 90, height: 55, gap: 4,
    padding: { top: 3, right: 10, bottom: 15, left: 7 } }
  try {
    app.scene.update(() => kind === "ScrollView" ? ScrollView({ ...props, children: items.map(renderItem) }) :
      LazyList({ ...props, items, itemKey: id => id, renderItem, estimatedItemHeight: 30 }))
    app.settle()
    expect(app.tree.root.layoutChildren[0].layoutChildren[0].bounds).toMatchObject({ x: 7, y: 3, height: 30 })
    expect(controller.horizontalMetrics.get()).toMatchObject({ contentWidth: 137, maxOffset: 47 })
    expect(controller.metrics.get()).toMatchObject({ contentHeight: 150, maxOffset: 95 })
    controller.scrollTo(2, { align: "start" })
    app.settle()
    expect(controller.metrics.get().offset).toBe(71)
    controller.scrollToEnd()
    app.settle()
    expect(controller.metrics.get().offset).toBe(95)
  } finally { app.scene.dispose() }
})

test("a custom node layout reacts to its model and publishes geometry inside a two-axis scroll view", () => {
  const app = fixture()
  const controller = createScrollController()
  const ref = createOverlayAnchor()
  const [extent, setExtent] = createSignal(400)
  const [nodeWidth, setNodeWidth] = createSignal(48)
  const [position, setPosition] = createSignal({ x: 220, y: 160 })
  let geometry!: Accessor<ViewGeometry | undefined>
  let renders = 0
  const customLayout = defineLayoutProtocol({
    idealWidth: () => extent(),
    measure(_, children) {
      const nodes = children.map(child => ({ id: child.id, measured: child.measure(nodeWidth()) }))
      return { height: 300, place(_, placeChild) {
        for (const { id, measured } of nodes) placeChild(measured, id === "target" ? position() : { x: 10, y: 12 })
      } }
    },
  })
  function Graph() {
    renders++
    geometry = createGeometry(ref)
    return ScrollView({ axis: "both", height: 80, controller, children: Layout({ layout: customLayout, children: [
      Rect({ id: "source", height: 20, draw: noop }),
      Rect({ id: "target", anchorRef: ref, height: 20, draw: noop }),
    ] }) })
  }
  try {
    app.scene.update(() => Graph())
    app.settle()
    expect(controller.horizontalMetrics.get().contentWidth).toBe(400)
    expect(controller.metrics.get().contentHeight).toBe(300)
    expect(geometry()?.frame).toEqual({ x: 220, y: 160, width: 48, height: 20 })

    controller.scrollTo("target", { align: "start" })
    app.settle()
    expect(geometry()?.frame).toEqual({ x: 0, y: 0, width: 48, height: 20 })

    setPosition({ x: 230, y: 168 })
    app.settle()
    expect(geometry()?.frame).toEqual({ x: 10, y: 8, width: 48, height: 20 })
    expect(app.frames.at(-1)).toMatchObject({ layoutPasses: 1, drawCallbacks: 0 })

    setNodeWidth(56)
    setExtent(480)
    app.settle()
    expect(geometry()?.frame).toEqual({ x: 10, y: 8, width: 56, height: 20 })
    expect(controller.horizontalMetrics.get().contentWidth).toBe(480)
    expect(renders).toBe(1)
  } finally {
    app.scene.dispose()
  }
})

test("LazyList measures custom layouts only inside the mounted window", () => {
  const app = fixture()
  const controller = createScrollController()
  const items = Array.from({ length: 20_000 }, (_, id) => id)
  const target = 10_000
  let measured = 0
  const customLayout = defineLayoutProtocol({
    measure(width, [child]) {
      measured++
      const row = child.measure(width)
      return { height: row.height, place: (_, placeChild) => placeChild(row, { x: 0, y: 0 }) }
    },
  })
  try {
    controller.scrollTo(target, { align: "center" })
    app.scene.update(() => LazyList({ items, itemKey: id => id, controller, overscan: 10, estimatedItemHeight: 20,
      renderItem: id => Layout({ id, layout: customLayout, children: Rect({ height: id === target ? 32 : 20 }) }) }))
    app.tick()
    expect(controller.metrics.get().offset).toBe(199966)
    expect(measured).toBeLessThan(12)
    const mounted = app.tree.root.layoutChildren[0].layoutChildren
    expect(mounted.some(row => row.spec.props.id === target)).toBe(true)
    expect(mounted.some(row => row.spec.props.id === 0)).toBe(false)
  } finally {
    app.scene.dispose()
  }
})

test("a viewport can supply only visible graph nodes while a custom layout reports the full extent", () => {
  const app = fixture()
  const [offset, setOffset] = createSignal(0)
  const [offsetX, setOffsetX] = createSignal(0)
  const controller = createScrollController()
  const columns = 10_000
  const rows = 5_000
  const cell = 50
  let measured = 0
  const customLayout = defineLayoutProtocol({
    idealWidth: () => columns * cell,
    measure(_, children) {
      measured += children.length
      const nodes = children.map(child => ({ id: Number(child.id), bounds: child.measure(cell) }))
      return { height: rows * cell, place(_, placeChild) {
        for (const { id, bounds } of nodes) {
          placeChild(bounds, { x: id % columns * cell, y: Math.floor(id / columns) * cell })
        }
      } }
    },
  })
  function GraphWindow() {
    const visible = createMemo(() => {
      const x = offsetX()
      const y = offset()
      const ids: number[] = []
      for (let row = Math.floor(y / cell); row < Math.ceil((y + 100) / cell); row++) {
        for (let column = Math.floor(x / cell); column < Math.ceil((x + 100) / cell); column++) ids.push(row * columns + column)
      }
      return ids
    })
    return ScrollView({ axis: "both", width: 100, height: 100,
      get offset() { return offset() }, onScroll: setOffset, get offsetX() { return offsetX() }, onScrollX: setOffsetX, controller,
      children: Layout({ layout: customLayout, children: For({ get each() { return visible() }, children: id => Rect({ id, height: cell }) }) }) })
  }
  try {
    app.scene.update(() => GraphWindow())
    app.settle()
    expect(measured).toBe(4)

    setOffsetX(120_025)
    setOffset(86_010)
    app.tick()
    expect(measured).toBe(13)
    const layout = app.tree.root.layoutChildren[0].layoutChildren[0]
    expect(layout.layoutChildren).toHaveLength(9)
    expect(layout.layoutChildren[0].bounds).toEqual({ x: 120_000, y: 86_000, width: 50, height: 50 })
    expect(controller.horizontalMetrics.get()).toMatchObject({ offset: 120_025, contentWidth: 500_000 })
    expect(controller.metrics.get()).toMatchObject({ offset: 86_010, contentHeight: 250_000 })
  } finally {
    app.scene.dispose()
  }
})

test("relative geometry keeps wire drawing cached through common scrolling and zoom", () => {
  const app = fixture()
  const portRef = createOverlayAnchor()
  const wireRef = createOverlayAnchor()
  const viewportRef = createOverlayAnchor()
  const zoom = signal(1)
  const pan = signal(0)
  const [offset, setOffset] = createSignal(0)
  const portX = signal(0)
  const rotation = signal(0)
  const opacity = signal(0)
  const wireRotation = signal(0)
  let inScene!: Accessor<ViewGeometry | undefined>
  let inLayout!: Accessor<ViewGeometry | undefined>
  let inWire!: Accessor<ViewGeometry | undefined>
  let viewport!: Accessor<ViewGeometry | undefined>
  const endpoints: Point[] = []
  let renders = 0
  function Graph() {
    renders++
    inScene = createGeometry(portRef)
    inLayout = createGeometry(portRef, { mode: "layout" })
    inWire = createGeometry(portRef, { relativeTo: wireRef })
    viewport = createGeometry(viewportRef)
    const wireGeometry = inWire
    return ScrollView({ anchorRef: viewportRef, height: 100, get offset() { return offset() }, children: Layers({
      width: 100, height: 200, alignment: "topStart", transform: { translateX: pan, scale: zoom, origin: { x: 0, y: 0 } },
      children: [
        Col({ width: 50, height: 70, padding: 10, children: Rect({
          anchorRef: portRef, width: 20, height: 12,
          transform: { translateX: portX, rotation, origin: { x: 0, y: 0 } }, opacity,
        }) }),
        Rect({ anchorRef: wireRef, width: 100, height: 200, transform: { rotation: wireRotation, origin: { x: 0, y: 0 } }, draw: canvas => {
          const geometry = wireGeometry()
          if (!geometry) return
          const endpoint = geometry.point({ x: geometry.size.width, y: geometry.size.height / 2 })
          endpoints.push(endpoint)
          canvas.fillRect(0, endpoint.y, endpoint.x, 1, "accent")
        } }),
      ],
    }) })
  }
  try {
    app.scene.update(() => Graph())
    expect(inWire()).toBeUndefined()
    app.tick()
    const initial = inWire()
    const layout = inLayout()
    const initialViewport = viewport()
    expect(layout?.frame).toEqual({ x: 10, y: 10, width: 20, height: 12 })
    expect(inScene()?.frame).toEqual(layout?.frame)
    expect(initialViewport?.frame).toEqual({ x: 0, y: 0, width: 100, height: 100 })
    expect(endpoints).toEqual([{ x: 30, y: 16 }])

    zoom.set(1.25)
    pan.set(8)
    setOffset(35)
    opacity.set(1)
    app.settle()
    expect(inScene()?.frame).toEqual({ x: 20.5, y: -22.5, width: 25, height: 15 })
    const pointInPort = inScene()!.localPoint({ x: 33, y: -15 })!
    expect(pointInPort.x).toBeCloseTo(10)
    expect(pointInPort.y).toBeCloseTo(6)
    expect(inWire()).toBe(initial)
    expect(inWire()?.localPoint({ x: 30, y: 16 })).toEqual({ x: 20, y: 6 })
    expect(inLayout()).toBe(layout)
    expect(viewport()).toBe(initialViewport)
    expect(endpoints).toHaveLength(1)
    expect(app.frames.at(-1)).toMatchObject({ layoutPasses: 0, drawCallbacks: 0, rectWrites: 0 })

    portX.set(5)
    app.settle()
    expect(endpoints.at(-1)).toEqual({ x: 35, y: 16 })
    expect(app.frames.at(-1)).toMatchObject({ layoutPasses: 0, drawCallbacks: 1 })

    rotation.set(Math.PI / 2)
    app.settle()
    expect(inWire()?.frame.width).toBeCloseTo(12)
    expect(inWire()?.frame.height).toBeCloseTo(20)
    expect(endpoints.at(-1)?.x).toBeCloseTo(9)
    expect(endpoints.at(-1)?.y).toBeCloseTo(30)

    wireRotation.set(Math.PI / 2)
    app.settle()
    expect(endpoints.at(-1)?.x).toBeCloseTo(30)
    expect(endpoints.at(-1)?.y).toBeCloseTo(-9)
    expect(inLayout()).toBe(layout)
    expect(renders).toBe(1)
  } finally {
    app.scene.dispose()
  }
})

test("changing a nonpainted anchor publishes both query results together without another layout", () => {
  const app = fixture()
  const firstRef = createOverlayAnchor()
  const secondRef = createOverlayAnchor()
  const [paintedRef, setPaintedRef] = createSignal<OverlayAnchor>(firstRef)
  const [queried, setQueried] = createSignal<OverlayAnchor | undefined>(undefined)
  let first!: Accessor<ViewGeometry | undefined>
  let second!: Accessor<ViewGeometry | undefined>
  function Probe() {
    first = createGeometry(() => queried())
    second = createGeometry(secondRef)
    return null
  }
  try {
    app.scene.update(() => [
      Col({ width: 60, height: 20, get anchorRef() { return paintedRef() } }), Probe(),
    ])
    app.settle()
    expect(first()).toBeUndefined()
    expect(app.frames.at(-1)?.rectWrites).toBe(0)

    setQueried(firstRef)
    app.settle()
    expect(first()?.frame).toEqual({ x: 0, y: 0, width: 60, height: 20 })
    const seen: boolean[][] = []
    const stop = observe(() => { seen.push([!!first(), !!second()]) })
    setPaintedRef(secondRef)
    app.settle()
    stop()
    expect(seen).toEqual([[true, false], [false, true]])
    expect(app.frames.at(-1)).toMatchObject({ layoutPasses: 0, rectWrites: 0, drawCallbacks: 0 })

    app.viewport.width = 0
    app.scene.requestFrame()
    app.settle()
    expect(second()).toBeUndefined()
    app.viewport.width = 100
    app.scene.requestFrame()
    app.settle()
    expect(second()?.size).toEqual({ width: 60, height: 20 })

    app.scene.dispose()
    expect(second()).toBeUndefined()
  } finally {
    app.scene.dispose()
  }
})

test("queried overlay children use the final panel position and can refer to a plain container anchor", () => {
  const app = fixture()
  const anchor = createOverlayAnchor()
  const panelRef = createOverlayAnchor()
  const [open, setOpen] = createSignal(true)
  const translateX = signal(0)
  let panel!: Accessor<ViewGeometry | undefined>
  let relative!: Accessor<ViewGeometry | undefined>
  function Popover() {
    panel = createGeometry(panelRef)
    relative = createGeometry(panelRef, { relativeTo: anchor })
    return [
      Col({ padding: 10, align: "start", children: Col({ anchorRef: anchor, width: 60, height: 20, transform: { translateX } }) }),
      Overlay({ get open() { return open() }, placement: { kind: "anchor", anchor, gap: 4 }, width: 40, margin: 0,
        get children() { return Rect({ anchorRef: panelRef, height: 12 }) } }),
    ]
  }
  try {
    app.scene.update(() => Popover())
    app.tick()
    expect(panel()?.frame).toEqual({ x: 10, y: 34, width: 40, height: 12 })
    const anchored = relative()
    expect(anchored?.point({ x: 0, y: 0 })).toEqual({ x: 0, y: 24 })

    translateX.set(12)
    app.settle()
    expect(panel()?.frame.x).toBe(22)
    expect(relative()).toBe(anchored)

    setOpen(false)
    app.settle()
    expect(panel()).toBeUndefined()
    expect(relative()).toBeUndefined()
  } finally {
    app.scene.dispose()
  }
})

test("geometry follows LazyList item mounting and recycling", () => {
  const app = fixture()
  const anchorRef = createOverlayAnchor()
  const controller = createScrollController()
  const items = Array.from({ length: 200 }, (_, id) => id)
  let geometry!: Accessor<ViewGeometry | undefined>
  function Probe() {
    geometry = createGeometry(anchorRef)
    return LazyList({ items, itemKey: id => id, controller, estimatedItemHeight: 20,
      renderItem: id => Col({ anchorRef: id === 0 ? anchorRef : undefined, height: 20 }) })
  }
  try {
    app.scene.update(() => Probe())
    app.settle()
    expect(geometry()?.frame).toEqual({ x: 0, y: 0, width: 100, height: 20 })

    controller.scrollTo(100, { align: "start" })
    app.tick()
    expect(geometry()).toBeUndefined()

    controller.scrollToStart()
    app.tick()
    expect(geometry()?.frame).toEqual({ x: 0, y: 0, width: 100, height: 20 })
  } finally {
    app.scene.dispose()
  }
})

test("LazyList lays out only the viewport and resolves a queued jump to an unmounted, variable-height item", () => {
  const app = fixture()
  const scroll = createScrollController()
  const items = Array.from({ length: 20_000 }, (_, index) => index)
  const target = 15_000
  const mounted = new Set<number>()
  let renders = 0
  function Item({ id }: { id: number }) {
    renders++
    onMount(() => { mounted.add(id) })
    onCleanup(() => { mounted.delete(id) })
    return Rect({ id, draw: noop, height: id === target ? 74 : 40 })
  }
  try {
    scroll.scrollTo(target, { align: "center" })
    app.scene.update(() => LazyList({ items, itemKey: id => id, estimatedItemHeight: 40, gap: 3, padding: 5,
      controller: scroll, renderItem: id => Item({ id }) }))
    app.tick()
    const offset = 5 + target * 43 - 13
    expect(scroll.metrics.get()).toMatchObject({ offset, viewportHeight: 100, contentHeight: items.length * 43 + 41 })
    expect(mounted.has(target)).toBe(true)
    expect(mounted.has(0)).toBe(false)
    expect(renders).toBeLessThan(12)

    expect(app.wheel(5)).toBe(true)
    app.settle()
    expect(scroll.metrics.get().offset).toBe(offset + 5)
    expect(app.frames.at(-1)).toMatchObject({ layoutPasses: 0, drawCallbacks: 0 })

    scroll.scrollToStart()
    app.settle()
    expect(scroll.metrics.get().offset).toBe(0)
    expect(mounted.has(0)).toBe(true)
    expect(mounted.has(target)).toBe(false)
    expect(mounted.size).toBeLessThan(12)
  } finally {
    app.scene.dispose()
  }
})

test("LazyList can recycle rows with transitions without retaining them in the measured window", () => {
  const app = fixture()
  const controller = createScrollController()
  const mounted = new Set<number>()
  function Item({ id }: { id: number }) {
    onMount(() => { mounted.add(id) })
    onCleanup(() => { mounted.delete(id) })
    return Rect({ height: 40, transition: { enter: { translateX: 10 }, animation: { durationMs: 64 } } })
  }
  try {
    app.scene.update(() => LazyList({ items: Array.from({ length: 100 }, (_, id) => id), itemKey: id => id,
      estimatedItemHeight: 40, controller, renderItem: id => Item({ id }),
    }))
    app.settle()
    expect(mounted.has(0)).toBe(true)
    controller.scrollTo(90)
    app.settle()
    expect(mounted.has(0)).toBe(false)
    expect(mounted.has(90)).toBe(true)
    expect(mounted.size).toBeLessThan(10)
    controller.scrollToStart()
    app.settle()
    expect(mounted.has(0)).toBe(true)
    expect(mounted.has(90)).toBe(false)
  } finally {
    app.scene.dispose()
  }
})

test("LazyList uses per-item estimates for unmounted files and measures the destination of a jump", () => {
  const app = fixture()
  const scroll = createScrollController()
  const files = Array.from({ length: 800 }, (_, index) => ({ path: `file-${index}`, preview: index % 4 === 0 }))
  const destination = files[320]
  const estimate = (file: typeof files[number]) => file.preview ? 110 : 26
  const destinationHeight = 138
  let rendered = 0
  try {
    scroll.scrollTo(destination.path, { align: "center" })
    app.scene.update(() => LazyList({ items: files, itemKey: file => file.path, estimatedItemHeight: estimate, controller: scroll,
      renderItem: file => {
        rendered++
        return Rect({ id: file.path, height: file === destination ? destinationHeight : estimate(file) })
      } }))
    app.tick()
    const leadingHeight = files.slice(0, 320).reduce((sum, file) => sum + estimate(file), 0)
    const estimatedHeight = files.reduce((sum, file) => sum + estimate(file), 0)
    expect(scroll.metrics.get()).toMatchObject({
      offset: leadingHeight + (destinationHeight - app.viewport.height) / 2,
      contentHeight: estimatedHeight + destinationHeight - estimate(destination),
    })
    expect(rendered).toBeLessThan(12)
  } finally {
    app.scene.dispose()
  }
})

test("LazyList corrects measurement, prepend and resize in the frame that lays out the items", () => {
  const app = fixture()
  const [offset, setOffset] = createSignal(0)
  const scroll = createScrollController()
  const heights = Array.from({ length: 40 }, () => signal(40))
  const items = heights.map((height, id) => ({ id, height }))
  type Entry = typeof items[number]
  const itemKey = (item: Entry) => item.id
  const renderItem = ({ id, height }: Entry) => Rect({ id, measureHeight: width => height.get() + (width < 80 ? 10 : 0) })
  const show = reactiveShow<Entry[]>(app, value => LazyList({ get items() { return value() }, itemKey, renderItem,
    get offset() { return offset() }, onScroll: setOffset, controller: scroll, estimatedItemHeight: 40, overscan: 180 }))
  const reference = () => app.tree.root.layoutChildren[0].layoutChildren.find(row => row.spec.props.id === 2)!
  try {
    show(items)
    app.settle()
    app.wheel(85)
    app.settle()
    const row = reference()
    const visibleY = row.bounds.y - offset()
    expect(visibleY).toBe(-5)

    heights[1].set(70)
    app.tick()
    expect(scroll.metrics.get().offset).toBe(115)
    expect(reference()).toBe(row)
    expect(row.bounds.y - offset()).toBe(visibleY)

    show([{ id: -1, height: signal(65) }, ...items])
    app.tick()
    expect(scroll.metrics.get().offset).toBe(180)
    expect(reference()).toBe(row)
    expect(row.bounds.y - offset()).toBe(visibleY)

    app.viewport.width = 70
    app.scene.requestFrame()
    app.tick()
    expect(scroll.metrics.get().offset).toBe(210)
    expect(row.bounds.y - offset()).toBe(visibleY)
  } finally {
    app.scene.dispose()
  }
})

test.each(["vertical", "horizontal"] as const)("prepending to a %s LazyList shifts its old items with one anchor", axis => {
  const app = stubScene(undefined, false, false)
  const extent = axis === "horizontal" ? "width" : "height"
  const coordinate = axis === "horizontal" ? "x" : "y"
  app.viewport[extent] = 1500
  const items = Array.from({ length: 130 }, (_, id) => id)
  const draw = (canvas: DrawCanvas) => {
    canvas.fillRect(0, 0, 10, 10, "#ffffff")
  }
  const itemKey = (id: number) => id
  const renderItem = (id: number) => Rect({ id, width: 10, height: 10, draw })
  const show = reactiveShow<number[]>(app, value => LazyList({ axis, get items() { return value() }, itemKey, renderItem,
    estimatedItemHeight: 10, estimatedItemWidth: 10 }))
  try {
    show(items)
    app.settle()
    const mounted = () => app.tree.root.layoutChildren[0].layoutChildren
    const first = mounted()[0]
    show([-1, ...items])
    app.settle()
    expect(mounted()[1]).toBe(first)
    expect(first.bounds[coordinate]).toBe(10)
    expect(app.frames.at(-1)).toMatchObject({
      drawCallbacks: 1, instanceWrites: 1, rectWrites: 1, orderWrites: 1, drawCalls: 1,
    })

    app.viewport[extent]++
    app.scene.requestFrame()
    app.settle()
    expect(app.frames.at(-1)).toMatchObject({ batchRebuilds: 0, orderWrites: 0, rectWrites: 0, drawCalls: 1 })
  } finally {
    app.scene.dispose()
  }
})

test("LazyList retains scroll offset on sorting and can reset it when applying a filter", () => {
  const app = fixture()
  const scroll = createScrollController()
  const files = Array.from({ length: 40 }, (_, id) => ({ id, hidden: id % 2 === 1 }))
  const itemKey = (file: typeof files[number]) => file.id
  const renderItem = (file: typeof files[number]) => Rect({ id: file.id, height: 40 })
  const show = reactiveShow<typeof files>(app, value => LazyList({ get items() { return value() }, itemKey, renderItem, controller: scroll,
    estimatedItemHeight: 40 }))
  const firstVisibleId = () => {
    const { offset } = scroll.metrics.get()
    return app.tree.root.layoutChildren[0].layoutChildren.find(row => row.bounds.y + row.bounds.height > offset)!
      .spec.props.id
  }
  try {
    show(files)
    app.settle()
    app.wheel(85)
    app.settle()
    expect(firstVisibleId()).toBe(2)

    const sorted = [...files].reverse()
    show(sorted)
    app.tick()
    expect(scroll.metrics.get().offset).toBe(85)
    expect(firstVisibleId()).toBe(37)

    show(sorted.filter(file => !file.hidden))
    scroll.scrollToStart()
    app.tick()
    expect(scroll.metrics.get().offset).toBe(0)
    expect(firstVisibleId()).toBe(38)
  } finally {
    app.scene.dispose()
  }
})

test.each(["vertical", "horizontal"] as const)("a %s LazyList follows a growing last item while pinned to the end", axis => {
  const app = fixture()
  const scroll = createScrollController()
  const horizontal = axis === "horizontal"
  const tail = signal(40)
  const items = Array.from({ length: 50 }, (_, id) => ({ id, size: id === 49 ? tail : signal(40) }))
  type Entry = typeof items[number]
  const itemKey = (item: Entry) => item.id
  const renderItem = ({ id, size }: Entry) =>
    Rect(horizontal ? { id, width: size, height: 40 } : { id, measureHeight: () => size.get() })
  const show = reactiveShow<Entry[]>(app, value => LazyList({ axis, get items() { return value() }, itemKey, renderItem, controller: scroll,
    estimatedItemHeight: 40, estimatedItemWidth: 40, anchor: "end" }))
  const metrics = () => {
    if (horizontal) {
      const { offset, contentWidth } = scroll.horizontalMetrics.get()
      return { offset, content: contentWidth }
    }
    const { offset, contentHeight } = scroll.metrics.get()
    return { offset, content: contentHeight }
  }
  try {
    show(items)
    app.settle()
    expect(metrics().offset).toBe(1900)

    tail.set(90)
    app.tick()
    expect(metrics()).toEqual({ offset: 1950, content: 2050 })
    expect(scroll.atEnd.get()).toBe(true)

    app.wheel(horizontal ? { x: -200, y: 0 } : -200)
    app.settle()
    const before = metrics().offset
    tail.set(120)
    show([...items, { id: 50, size: signal(60) }])
    app.tick()
    expect(metrics().offset).toBe(before)
    expect(scroll.atEnd.get()).toBe(false)

    scroll.scrollToEnd()
    app.tick()
    expect(metrics()).toEqual({ offset: 2040, content: 2140 })
    expect(scroll.atEnd.get()).toBe(true)
  } finally {
    app.scene.dispose()
  }
})

test("revealing a mounted LazyList descendant fills the resulting viewport", () => {
  const app = fixture()
  const scroll = createScrollController()
  const items = Array.from({ length: 30 }, (_, id) => id)
  try {
    app.scene.update(() => LazyList({ items, itemKey: id => id, renderItem: id => Rect({ id: `nested-${id}`, height: 40 }),
      controller: scroll, estimatedItemHeight: 40, overscan: 60 }))
    app.settle()
    const before = app.frames.length
    scroll.scrollTo("nested-4", { align: "start" })
    app.settle()
    expect(app.frames).toHaveLength(before + 1)
    expect(scroll.metrics.get().offset).toBe(160)
    const rows = app.tree.root.layoutChildren[0].layoutChildren
    expect(rows.some(row => row.spec.props.id === "nested-6")).toBe(true)
  } finally {
    app.scene.dispose()
  }
})

test("horizontal LazyList defers a jump until it has a viewport, then measures only the destination window", () => {
  const app = fixture()
  const controller = createScrollController()
  const [offsetX, setOffsetX] = createSignal(0)
  const [height, setHeight] = createSignal(0)
  const items = Array.from({ length: 20_000 }, (_, index) => index)
  const target = 15_000
  let renders = 0
  try {
    controller.scrollTo(target, { align: "center" })
    app.scene.update(() => LazyList({ axis: "horizontal", items, itemKey: id => id, estimatedItemWidth: id => id === 0 ? 32 : 40,
      controller, get offsetX() { return offsetX() }, onScrollX: setOffsetX, get height() { return height() }, align: "center", gap: 3, padding: { left: 7, right: 14, top: 3, bottom: 9 },
      renderItem: id => {
        renders++
        return Rect({ id, width: id === target ? 74 : id === 0 ? 32 : 40, height: 28, draw: noop })
      } }))
    app.settle()
    expect(renders).toBe(0)
    expect(offsetX()).toBe(0)

    setHeight(60)
    app.tick()
    const offset = 7 + target * 43 - 8 - 13
    expect(controller.horizontalMetrics.get()).toMatchObject({ offset, viewportWidth: 100, contentWidth: items.length * 43 + 44 })
    const mounted = app.tree.root.layoutChildren[0].layoutChildren
    expect(mounted.find(item => item.spec.props.id === target)?.bounds).toMatchObject({ width: 74, y: 13, height: 28 })
    expect(renders).toBeLessThan(12)
    expect(app.wheel(15)).toBe(false)
    expect(app.wheel({ x: 5, y: 0 })).toBe(true)
    app.settle()
    expect(offsetX()).toBe(offset + 5)
    expect(app.frames.at(-1)).toMatchObject({ layoutPasses: 0, drawCallbacks: 0 })
  } finally {
    app.scene.dispose()
  }
})

test("two-axis LazyList keeps measured widths after recycling rows and shares scroll control across both axes", () => {
  const app = fixture()
  const controller = createScrollController()
  const [offset, setOffset] = createSignal(0)
  const [offsetX, setOffsetX] = createSignal(0)
  const items = Array.from({ length: 100 }, (_, id) => id)
  const itemKey = (id: number) => id
  const renderItem = (id: number) => id === 3
    ? Row({ children: [Rect({ width: 160, height: 40 }), Rect({ id: "cell", width: 40, height: 40 })] })
    : Rect({ id, width: id === 0 ? 360 : id === 99 ? 420 : 160, height: 40, draw: noop })
  const show = reactiveShow<number[]>(app, value => LazyList({ axis: "both", get items() { return value() }, itemKey, renderItem,
    controller, get offset() { return offset() }, onScroll: setOffset, get offsetX() { return offsetX() }, onScrollX: setOffsetX,
    estimatedItemHeight: 40, overscan: 60 }))
  try {
    show(items)
    app.settle()
    expect(controller.horizontalMetrics.get()).toEqual({ offset: 0, maxOffset: 260, viewportWidth: 100, contentWidth: 360 })

    controller.scrollTo("cell", { align: "end" })
    app.settle()
    expect([offsetX(), offset()]).toEqual([100, 60])
    expect(app.wheel({ x: 15, y: 5 })).toBe(true)
    app.settle()
    expect([offsetX(), offset()]).toEqual([115, 65])
    expect(app.frames.at(-1)).toMatchObject({ layoutPasses: 0, drawCallbacks: 0, rectWrites: 0 })

    expect(app.wheel({ x: 25, y: 880 })).toBe(true)
    app.settle()
    const mounted = app.tree.root.layoutChildren[0].layoutChildren
    expect(mounted.some(item => item.spec.props.id === 0)).toBe(false)
    expect(mounted.length).toBeLessThan(10)
    expect(controller.horizontalMetrics.get()).toMatchObject({ offset: 140, contentWidth: 360 })

    controller.scrollTo(90, { align: "start" })
    app.settle()
    expect([offsetX(), offset()]).toEqual([140, 3600])
    const seen: number[][] = []
    const stop = observe(() => { seen.push([offsetX(), offset()]) })
    controller.scrollToEnd()
    app.settle()
    stop()
    expect(seen).toEqual([[140, 3600], [320, 3900]])
    expect(controller.atEnd.get()).toBe(true)

    show(items.slice(1, -1))
    app.settle()
    expect(controller.horizontalMetrics.get()).toMatchObject({ offset: 100, maxOffset: 100, contentWidth: 200 })
    controller.scrollToStart()
    app.settle()
    expect([offsetX(), offset()]).toEqual([0, 0])
  } finally {
    app.scene.dispose()
  }
})

test("changing a LazyList axis rebuilds the extent index with the correct measurements", () => {
  const app = fixture()
  const controller = createScrollController()
  const items = Array.from({ length: 40 }, (_, id) => id)
  const itemKey = (id: number) => id
  const renderItem = (id: number) => Rect({ id, width: 75, height: 20 })
  const showAxis = reactiveShow<ScrollAxis>(app, value => LazyList({ get axis() { return value() }, items, itemKey, renderItem, controller,
    estimatedItemHeight: 20, estimatedItemWidth: 75 }))
  const show = (axis: ScrollAxis) => {
    showAxis(axis)
    app.settle()
  }
  try {
    show("vertical")
    expect(controller.metrics.get().contentHeight).toBe(800)

    show("horizontal")
    expect(controller.horizontalMetrics.get().contentWidth).toBe(3000)
    controller.scrollTo(15, { align: "start" })
    app.settle()
    expect(controller.horizontalMetrics.get().offset).toBe(1125)
    expect(controller.metrics.get().offset).toBe(0)

    show("both")
    expect(controller.metrics.get().contentHeight).toBe(800)
    expect(controller.horizontalMetrics.get()).toMatchObject({ offset: 0, contentWidth: 100 })
  } finally {
    app.scene.dispose()
  }
})

test("changing a LazyList axis rebuilds the index even when both axes share the default estimate", () => {
  const app = fixture()
  const controller = createScrollController()
  const items = Array.from({ length: 40 }, (_, id) => id)
  const showAxis = reactiveShow<ScrollAxis>(app, value => LazyList({ get axis() { return value() }, items, itemKey: id => id,
    renderItem: id => Rect({ id, width: 75, height: 20 }), controller }))
  try {
    showAxis("vertical")
    app.settle()
    expect(controller.metrics.get().contentHeight).toBeGreaterThan(0)

    showAxis("horizontal")
    app.settle()
    // 40 unmeasured items estimate 64 each; the ones realized on screen are measured at their real 75.
    expect(controller.horizontalMetrics.get().contentWidth).toBeGreaterThan(40 * 64)
    expect(controller.horizontalMetrics.get().contentWidth).toBeLessThanOrEqual(3000)
  } finally {
    app.scene.dispose()
  }
})

const rows = (count: number) => Array.from({ length: count }, () => Rect({ height: 40 }))
/** The same rows driven by a signal, for tests that grow or shrink the content. */
const reactiveRows = (count: Accessor<number>) => For({
  get each() { return Array.from({ length: count() }, (_, id) => id) },
  children: () => Rect({ height: 40 }),
})

test("horizontal scroll uses natural content width and reveals a target when its viewport becomes usable", () => {
  const app = fixture()
  const controller = createScrollController()
  const [offsetX, setOffsetX] = createSignal(0)
  const view = reactiveShow<number>(app, width => ScrollView({
    axis: "horizontal", get width() { return width() }, height: 40, controller, get offsetX() { return offsetX() }, onScrollX: setOffsetX,
    children: Row({ children: [Rect({ width: 200, height: 40 }), Rect({ id: "end", width: 60, height: 40 })] }),
  }))
  try {
    controller.scrollTo("end")
    view(0)
    app.settle()
    expect(offsetX()).toBe(0)

    view(100)
    app.settle()
    expect(controller.horizontalMetrics.get()).toEqual({ offset: 160, maxOffset: 160, viewportWidth: 100, contentWidth: 260 })
    expect(controller.metrics.get().offset).toBe(0)
    expect(controller.atEnd.get()).toBe(true)
    expect(app.wheel(30)).toBe(false)
    expect(app.wheel({ x: -20, y: 0 })).toBe(true)
    app.settle()
    expect(offsetX()).toBe(140)
    expect(controller.atEnd.get()).toBe(false)
    controller.scrollToStart()
    app.settle()
    expect(controller.horizontalMetrics.get().offset).toBe(0)
  } finally {
    app.scene.dispose()
  }
})

test("a nested ScrollView consumes wheel movement at the edge of each scrollable axis", () => {
  const app = fixture()
  const outer = createScrollController()
  const inner = createScrollController()
  const seen: string[] = []
  try {
    app.scene.update(() => ScrollView({ height: 100, controller: outer, children: [
      ScrollView({ axis: "both", height: 60, controller: inner, children: [
        Rect({ width: 240, height: 80, draw: noop }), Rect({ width: 240, height: 40 }),
      ] }),
      Rect({ height: 240 }),
    ] }))
    app.settle()
    const stop = observe(() => { seen.push(`${inner.horizontalMetrics.get().offset}/${inner.metrics.get().offset}`) })
    expect(app.wheel({ x: 50, y: 85 })).toBe(true)
    app.settle()
    expect(seen).toEqual(["0/0", "50/60"])
    expect(outer.metrics.get().offset).toBe(0)

    expect(app.wheel({ x: 5, y: 25 })).toBe(true)
    app.settle()
    stop()
    expect(seen).toEqual(["0/0", "50/60", "55/60"])
    expect(outer.metrics.get().offset).toBe(0)
    expect(app.frames.at(-1)).toMatchObject({ layoutPasses: 0, drawCallbacks: 0 })
    expect(app.frames.at(-1)!.anchorWrites).toBeGreaterThan(0)

    const frames = app.frames.length
    expect(app.wheel(60)).toBe(true)
    app.settle()
    expect(inner.metrics.get().offset).toBe(60)
    expect(outer.metrics.get().offset).toBe(0)
    expect(app.frames).toHaveLength(frames)
  } finally {
    app.scene.dispose()
  }
})

test("a nested horizontal LazyList contains horizontal wheel movement and passes through vertical movement", () => {
  const app = fixture()
  const outer = createScrollController()
  const inner = createScrollController()
  try {
    app.scene.update(() => ScrollView({ height: 100, axis: "both", controller: outer, children: [
      LazyList({ width: 80, height: 60, axis: "horizontal", controller: inner,
        items: [0, 1, 2, 3], itemKey: id => id, estimatedItemWidth: 40,
        renderItem: () => Rect({ width: 40, height: 60 }),
      }),
      Rect({ width: 240, height: 200 }),
    ] }))
    app.settle()

    expect(app.wheel({ x: 120, y: 12 })).toBe(true)
    app.settle()
    expect(inner.horizontalMetrics.get().offset).toBe(80)
    expect(outer.horizontalMetrics.get().offset).toBe(0)
    expect(outer.metrics.get().offset).toBe(12)

    expect(app.wheel({ x: 32, y: 20 })).toBe(true)
    app.settle()
    expect(inner.horizontalMetrics.get().offset).toBe(80)
    expect(outer.horizontalMetrics.get().offset).toBe(0)
    expect(outer.metrics.get().offset).toBe(32)
  } finally {
    app.scene.dispose()
  }
})

test("a scroll controller publishes geometry and whether the end is visible", () => {
  const scroll = createScrollController()
  const app = fixture()
  app.scene.update(() => ScrollView({ height: 100, controller: scroll, children: rows(5) }))
  app.settle()
  expect(scroll.metrics.get()).toEqual({ offset: 0, maxOffset: 100, viewportHeight: 100, contentHeight: 200 })
  expect(scroll.atEnd.get()).toBe(false)

  let flips = 0
  const stop = observe(() => { scroll.atEnd.get(); flips++ })
  app.wheel(30)
  app.settle()
  expect(scroll.metrics.get().offset).toBe(30)
  app.wheel(40)
  app.settle()
  expect(flips).toBe(1)
  app.wheel(500)
  app.settle()
  expect(scroll.metrics.get().offset).toBe(100)
  expect(scroll.atEnd.get()).toBe(true)
  expect(flips).toBe(2)
  stop()

  scroll.scrollToStart()
  app.settle()
  expect(scroll.metrics.get().offset).toBe(0)
  scroll.scrollToEnd()
  app.settle()
  expect(scroll.metrics.get().offset).toBe(100)

  // Content that fits has nowhere to scroll, so its end is visible.
  app.scene.update(() => ScrollView({ height: 100, controller: scroll, children: rows(2) }))
  app.settle()
  expect(scroll.metrics.get()).toEqual({ offset: 0, maxOffset: 0, viewportHeight: 100, contentHeight: 80 })
  expect(scroll.atEnd.get()).toBe(true)
})

test("an end-anchored ScrollView follows growing content until the user scrolls away", () => {
  const scroll = createScrollController()
  const app = fixture()
  const [count, setCount] = createSignal(5)
  const [height, setHeight] = createSignal(100)
  app.scene.update(() => ScrollView({ get height() { return height() }, anchor: "end", controller: scroll, children: reactiveRows(count) }))
  const show = (next: number) => {
    setCount(next)
    app.settle()
  }
  app.settle()
  expect(scroll.metrics.get().offset).toBe(100)
  show(6)
  expect(scroll.metrics.get().offset).toBe(140)
  expect(scroll.atEnd.get()).toBe(true)

  app.wheel(-50)
  app.settle()
  show(7)
  expect(scroll.metrics.get()).toMatchObject({ offset: 90, maxOffset: 180 })
  expect(scroll.atEnd.get()).toBe(false)

  // Returning to the end by hand resumes following.
  app.wheel(500)
  app.settle()
  show(8)
  expect(scroll.metrics.get().offset).toBe(220)

  // A shorter viewport keeps the end in view.
  setHeight(60)
  app.settle()
  expect(scroll.metrics.get()).toMatchObject({ offset: 260, viewportHeight: 60 })
})

test("an end-anchored ScrollView writes the followed position to its offset callback", () => {
  const [offset, setOffset] = createSignal(0)
  const [count, setCount] = createSignal(5)
  const app = fixture()
  app.scene.update(() => ScrollView({ height: 100, anchor: "end", get offset() { return offset() }, onScroll: setOffset, children: reactiveRows(count) }))
  app.settle()
  expect(offset()).toBe(100)
  setCount(6)
  app.settle()
  expect(offset()).toBe(140)
  setOffset(20)
  app.settle()
  setCount(7)
  app.settle()
  expect(offset()).toBe(20)
})

test("an offset written by a metrics observer takes effect on the next frame", () => {
  const scroll = createScrollController()
  const [offset, setOffset] = createSignal(0)
  const app = fixture()
  app.scene.update(() => ScrollView({ height: 100, controller: scroll, get offset() { return offset() }, onScroll: setOffset, children: rows(5) }))
  app.settle()
  const stop = observe(() => { if (scroll.metrics.get().offset === 30) setOffset(50) })
  app.wheel(30)
  app.settle()
  expect(offset()).toBe(50)
  expect(scroll.metrics.get().offset).toBe(50)
  stop()
})

test("observers see only final, consistent geometry", () => {
  const scroll = createScrollController()
  const seen: string[] = []
  const stop = observe(() => {
    const { offset, maxOffset } = scroll.metrics.get()
    seen.push(`${offset}/${maxOffset}/${scroll.atEnd.get()}`)
  })
  scroll.scrollToEnd()
  const app = fixture()
  app.scene.update(() => ScrollView({ height: 100, controller: scroll, children: rows(5) }))
  app.settle()
  expect(seen).toEqual(["0/0/true", "100/100/true"])

  app.wheel(-40)
  app.settle()
  expect(seen).toEqual(["0/0/true", "100/100/true", "60/100/false"])
  stop()

  // A controller without a ScrollView reports nothing to scroll.
  app.scene.update(() => Rect({ height: 10 }))
  app.settle()
  expect(scroll.metrics.get()).toEqual({ offset: 0, maxOffset: 0, viewportHeight: 0, contentHeight: 0 })
  expect(scroll.atEnd.get()).toBe(true)
})

test("a requested offset keeps its own position in an end-anchored ScrollView", () => {
  const [offset, setOffset] = createSignal(0)
  const [count, setCount] = createSignal(5)
  const app = fixture()
  app.scene.update(() => ScrollView({ height: 100, anchor: "end", get offset() { return offset() }, onScroll: setOffset, children: reactiveRows(count) }))
  app.settle()
  expect(offset()).toBe(100)
  setOffset(20)
  app.settle()
  expect(offset()).toBe(20)
  setCount(6)
  app.settle()
  expect(offset()).toBe(20)

  // A request for the end is followed.
  setOffset(Infinity)
  app.settle()
  setCount(7)
  app.settle()
  expect(offset()).toBe(180)
})

test("a stopped observer stays stopped when a pending notification reaches it", () => {
  const scroll = createScrollController()
  const app = fixture()
  app.scene.update(() => ScrollView({ height: 100, controller: scroll, children: rows(5) }))
  app.settle()
  let calls = 0
  const stopEnd = observe(() => { scroll.atEnd.get(); calls++ })
  const stopMetrics = observe(() => { if (scroll.metrics.get().offset === 100) stopEnd() })
  app.wheel(500)
  app.settle()
  scroll.scrollToStart()
  app.settle()
  expect(calls).toBe(1)
  stopMetrics()

  // The same holds for an ordinary write that notifies an observer which stops a later one.
  const value = signal(0)
  let later = 0
  let stopLater = noop
  const stopFirst = observe(() => { if (value.get() === 1) stopLater() })
  stopLater = observe(() => { value.get(); later++ })
  value.set(1)
  value.set(2)
  expect(later).toBe(1)
  stopFirst()
})

test("a controller keeps its position when its ScrollView is replaced, and reports zeros when removed", () => {
  const scroll = createScrollController()
  const [offset, setOffset] = createSignal(60)
  const app = fixture()
  const show = () => {
    app.scene.update(() => ScrollView({ height: 100, controller: scroll, get offset() { return offset() }, onScroll: setOffset, children: rows(5) }))
    app.settle()
  }
  show()
  const seen: string[] = []
  const stop = observe(() => {
    const metrics = scroll.metrics.get()
    seen.push(`${metrics.offset}/${metrics.maxOffset}/${scroll.atEnd.get()}`)
    setOffset(metrics.offset)
  })
  show()
  expect(seen).toEqual(["60/100/false"])
  expect(offset()).toBe(60)

  app.scene.update(() => Rect({ height: 10 }))
  app.settle()
  expect(seen).toEqual(["60/100/false", "0/0/true"])
  stop()
})

test("closing a scene clears its controller without another frame", () => {
  const scroll = createScrollController()
  const app = fixture()
  app.scene.update(() => ScrollView({ height: 100, controller: scroll, offset: 60, children: rows(5) }))
  app.settle()
  expect(scroll.metrics.get().offset).toBe(60)
  expect(scroll.atEnd.get()).toBe(false)

  app.scene.dispose()

  expect(scroll.metrics.get()).toEqual({ offset: 0, maxOffset: 0, viewportHeight: 0, contentHeight: 0 })
  expect(scroll.atEnd.get()).toBe(true)
})

test("a removed ScrollView clears its controller while the scene has no drawable area", () => {
  const scroll = createScrollController()
  const app = fixture()
  app.scene.update(() => ScrollView({ height: 100, controller: scroll, offset: 60, children: rows(5) }))
  app.settle()

  app.viewport.height = 0
  app.scene.requestFrame()
  app.settle()
  expect(scroll.metrics.get().offset).toBe(60)

  app.scene.update(() => Rect({ height: 10 }))
  app.settle()

  expect(scroll.metrics.get()).toEqual({ offset: 0, maxOffset: 0, viewportHeight: 0, contentHeight: 0 })
  expect(scroll.atEnd.get()).toBe(true)
  app.scene.dispose()
})

test("a replacement while hidden keeps the position until it can lay out", () => {
  const scroll = createScrollController()
  const app = fixture()
  const [offset, setOffset] = createSignal(60)
  const view = () => ScrollView({ height: 100, controller: scroll, get offset() { return offset() }, onScroll: setOffset, children: rows(5) })
  app.scene.update(() => view())
  app.settle()
  const stop = observe(() => { setOffset(scroll.metrics.get().offset) })

  app.viewport.height = 0
  app.scene.update(() => view())
  app.settle()
  expect(offset()).toBe(60)

  app.viewport.height = 100
  app.scene.requestFrame()
  app.settle()
  expect(scroll.metrics.get().offset).toBe(60)
  stop()
  app.scene.dispose()
})

test("an old scene cannot reset a controller already used by another scene", () => {
  const scroll = createScrollController()
  const first = fixture()
  const second = fixture()
  const [offset, setOffset] = createSignal(75)
  const view = () => ScrollView({ height: 100, controller: scroll, get offset() { return offset() }, onScroll: setOffset, children: rows(5) })
  first.scene.update(() => view())
  first.settle()
  first.scene.update(() => Rect({ height: 10 }))
  second.scene.update(() => view())
  second.settle()
  const stop = observe(() => { setOffset(scroll.metrics.get().offset) })

  first.settle()
  second.settle()

  expect(scroll.metrics.get().offset).toBe(75)
  expect(scroll.atEnd.get()).toBe(false)
  expect(offset()).toBe(75)
  stop()
  first.scene.dispose()
  second.scene.dispose()
})

test("an old release cannot clear metrics while the new scene replaces its ScrollView", () => {
  const scroll = createScrollController()
  const first = fixture()
  const second = fixture()
  const [offset, setOffset] = createSignal(75)
  const view = () => ScrollView({ height: 100, controller: scroll, get offset() { return offset() }, onScroll: setOffset, children: rows(5) })
  first.scene.update(() => view())
  first.settle()
  first.scene.update(() => Rect({ height: 10 }))
  second.scene.update(() => view())
  second.settle()
  const stop = observe(() => { setOffset(scroll.metrics.get().offset) })

  second.scene.update(() => view())
  first.scene.dispose()
  second.settle()

  expect(scroll.metrics.get().offset).toBe(75)
  expect(scroll.atEnd.get()).toBe(false)
  expect(offset()).toBe(75)
  stop()
  second.scene.dispose()
})

test("a queued jump waits for a ScrollView that has no height yet", () => {
  const scroll = createScrollController()
  const app = fixture()
  const showHeight = reactiveShow<number>(app, value => ScrollView({ get height() { return value() }, controller: scroll, children: rows(5) }))
  const show = (height: number) => {
    showHeight(height)
    app.settle()
  }
  scroll.scrollToEnd()
  show(0)
  show(100)
  expect(scroll.metrics.get()).toMatchObject({ offset: 100, maxOffset: 100 })

  // A newer request replaces the waiting one.
  show(0)
  scroll.scrollToEnd()
  scroll.scrollToStart()
  show(100)
  expect(scroll.metrics.get().offset).toBe(0)
})

test("LazyList skips re-measuring unchanged retained items during pure scroll while still re-measuring on resize or item signal change", () => {
  const app = fixture(200, 100)
  const [offset, setOffset] = createSignal(0)
  const extraHeight = signal(0)
  const measured = new Map<number, number>()
  const items = Array.from({ length: 40 }, (_, id) => id)
  app.scene.update(() => LazyList({
    height: 100, get offset() { return offset() }, onScroll: setOffset, items, itemKey: id => id, estimatedItemHeight: 20, overscan: 40,
    renderItem: id => Rect({
      measureHeight: () => {
        measured.set(id, (measured.get(id) ?? 0) + 1)
        return 20 + (id === 4 ? extraHeight.get() : 0)
      },
    }),
  }))
  app.settle()
  // Initial window covers 0..140 -> items 0..7
  expect(measured.get(4)).toBe(1)

  setOffset(60)
  app.settle()
  expect(app.frames.at(-1)?.layoutPasses).toBe(0)
  expect(measured.has(9)).toBe(false)

  // Passing the covered edge shifts the window, reusing the measurements of the retained items.
  setOffset(61)
  app.settle()
  expect(measured.get(4)).toBe(1)
  expect(measured.get(9)).toBe(1)

  // Reactive signal change inside mounted item 4 MUST re-measure item 4!
  extraHeight.set(15)
  app.settle()
  expect(measured.get(4)).toBe(2)

  // Viewport resize MUST re-measure mounted items!
  app.viewport.width = 240
  app.scene.requestFrame()
  app.settle()
  expect(measured.get(4)).toBe(3)
})

test("LayoutProtocol publishes typed post-layout results to publish and onLayout after layout settles", () => {
  const app = fixture(200, 120)
  const [gap, setGap] = createSignal(8)
  const events: string[] = []
  const publishedFromPolicy: { positions: readonly number[]; height: number }[] = []
  const publishedFromProp: { positions: readonly number[]; height: number }[] = []

  const customLayout = defineLayoutProtocol<{ positions: readonly number[]; height: number }>({
    measure(width, children) {
      const spacing = gap()
      const measured = children.map(child => child.measure(width))
      const height = measured.reduce((total, m, i) => total + m.height + (i > 0 ? spacing : 0), 0)
      return {
        height,
        place(_, placeChild) {
          events.push("place")
          const positions: number[] = []
          let y = 0
          for (const m of measured) {
            positions.push(y)
            placeChild(m, { x: 0, y })
            y += m.height + spacing
          }
          return { positions, height }
        },
      }
    },
    publish(result) {
      events.push("publish")
      publishedFromPolicy.push(result)
    },
  })

  try {
    app.scene.update(() => Layout({
      layout: customLayout,
      onLayout: result => {
        events.push("onLayout")
        publishedFromProp.push(result)
      },
      children: [Rect({ height: 20 }), Rect({ height: 30 })],
    }))
    app.settle()
    expect(events).toEqual(["place", "publish", "onLayout"])
    expect(publishedFromPolicy).toEqual([{ positions: [0, 28], height: 58 }])
    expect(publishedFromProp).toEqual([{ positions: [0, 28], height: 58 }])

    events.length = 0
    setGap(12)
    app.settle()
    expect(events).toEqual(["place", "publish", "onLayout"])
    expect(publishedFromPolicy.at(-1)).toEqual({ positions: [0, 32], height: 62 })
    expect(publishedFromProp.at(-1)).toEqual({ positions: [0, 32], height: 62 })
  } finally {
    app.scene.dispose()
  }
})

test("ScrollView with a virtualized 2D LayoutProtocol gates scroll layout, handles unmounted scrollTo, and publishes post-layout metrics", () => {
  const app = fixture(100, 100)
  const controller = createScrollController()
  const [visibleIds, setVisibleIds] = createSignal<number[]>([])
  const [cellSize, setCellSize] = createSignal(50)
  const columns = 10_000
  const rowsCount = 5_000
  const overscan = 50
  let measured = 0
  let window = { colStart: 0, colEnd: 0, rowStart: 0, rowEnd: 0 }
  const summaries: { mounted: number; width: number; height: number }[] = []

  const customLayout = defineLayoutProtocol<{ mounted: number; width: number; height: number }>({
    viewport: {
      prepare(vp) {
        const size = cellSize()
        let x = vp.offsetX
        let y = vp.offsetY
        if (vp.request?.kind === "id") {
          const id = Number(vp.request.id)
          x = (id % columns) * size
          y = Math.floor(id / columns) * size
        }
        const colStart = Math.max(0, Math.floor((x - overscan) / size))
        const colEnd = Math.min(columns, Math.ceil((x + vp.width + overscan) / size))
        const rowStart = Math.max(0, Math.floor((y - overscan) / size))
        const rowEnd = Math.min(rowsCount, Math.ceil((y + vp.height + overscan) / size))
        window = { colStart, colEnd, rowStart, rowEnd }
        const ids: number[] = []
        for (let r = rowStart; r < rowEnd; r++) {
          for (let c = colStart; c < colEnd; c++) ids.push(r * columns + c)
        }
        setVisibleIds(ids)
      },
    },
    measure(_, children, vp) {
      const size = cellSize()
      measured += children.length
      const nodes = children.map(child => ({ id: Number(child.id), bounds: child.measure(size) }))
      let offsetX: number | undefined
      let offsetY: number | undefined
      let handledRequest = false
      if (vp?.request?.kind === "id") {
        const id = Number(vp.request.id)
        offsetX = (id % columns) * size
        offsetY = Math.floor(id / columns) * size
        handledRequest = true
      }
      return {
        width: columns * size,
        height: rowsCount * size,
        coverage: {
          x: window.colStart * size,
          y: window.rowStart * size,
          width: (window.colEnd - window.colStart) * size,
          height: (window.rowEnd - window.rowStart) * size,
        },
        offsetX,
        offsetY,
        handledRequest,
        place({ size: viewportSize }, placeChild) {
          for (const { id, bounds } of nodes) {
            placeChild(bounds, { x: (id % columns) * size, y: Math.floor(id / columns) * size })
          }
          return { mounted: nodes.length, width: viewportSize.width, height: viewportSize.height }
        },
      }
    },
  })

  try {
    app.scene.update(() => ScrollView({
      axis: "both", grow: 1, controller, layout: customLayout,
      onLayout: summary => summaries.push(summary),
      children: For({ get each() { return visibleIds() }, children: id => Rect({ id, height: cellSize() }) }),
    }))
    app.settle()
    // 100x100 viewport + 50px overscan on right/bottom -> 3x3 = 9 cells mounted on frame 1 with zero blank flash.
    expect(measured).toBe(9)
    expect(summaries).toEqual([{ mounted: 9, width: 100, height: 100 }])
    expect(controller.horizontalMetrics.get()).toMatchObject({ offset: 0, contentWidth: 500_000 })
    expect(controller.metrics.get()).toMatchObject({ offset: 0, contentHeight: 250_000 })

    // Scrolling within the 50px overscan buffer runs 0 layout passes!
    expect(app.wheel({ x: 20, y: 20 })).toBe(true)
    app.settle()
    expect(app.frames.at(-1)?.layoutPasses).toBe(0)
    expect(measured).toBe(9)
    expect(controller.horizontalMetrics.get().offset).toBe(20)
    expect(controller.metrics.get().offset).toBe(20)

    // Scrolling horizontally past the overscan triggers a viewport layout pass!
    expect(app.wheel({ x: 40, y: 0 })).toBe(true)
    app.settle()
    expect(app.frames.at(-1)?.layoutPasses).toBe(1)
    expect(window.colStart).toBe(0)
    expect(window.colEnd).toBe(5) // x=60..160 + 50 overscan -> cols 0..5
    expect(controller.horizontalMetrics.get().offset).toBe(60)

    // Jumping via ScrollController to an unmounted cell far away resolves both axes in one layout pass!
    const farId = 1_720 * columns + 2_400
    controller.scrollTo(farId, { align: "start" })
    app.settle()
    expect(controller.horizontalMetrics.get().offset).toBe(2_400 * 50)
    expect(controller.metrics.get().offset).toBe(1_720 * 50)
    const scrollNode = app.tree.root.layoutChildren[0]
    expect(scrollNode.layoutChildren.some(child => child.spec.props.id === farId)).toBe(true)

    // Reactive signal read inside viewport.prepare re-runs viewport layout when data changes.
    const beforeResizeSummaries = summaries.length
    setCellSize(40)
    app.settle()
    expect(summaries.length).toBeGreaterThan(beforeResizeSummaries)
    expect(controller.horizontalMetrics.get().contentWidth).toBe(400_000)
    expect(controller.metrics.get().contentHeight).toBe(200_000)
  } finally {
    app.scene.dispose()
  }
})

test("a data-only timeline reuses the covered interval and refreshes it when the source changes", () => {
  const app = fixture()
  const controller = createScrollController()
  const [clips, setClips] = createSignal([
    { id: "intro", start: 10, end: 80 },
    { id: "crossing", start: 300, end: 380 },
    { id: "outro", start: 430, end: 500 },
  ])
  let queries = 0
  let visibleIds: string[] | undefined
  const layout = defineLayoutProtocol({
    viewport: {
      prepare({ visible }) {
        queries++
        const start = Math.max(0, visible.x - 20)
        const end = Math.min(1_000, visible.x + visible.width + 20)
        return {
          coverage: { x: start, y: 0, width: end - start, height: 40 },
          clips: clips().filter(clip => clip.start < end && clip.end > start),
        }
      },
    },
    measure(_width, children, _viewport, prepared) {
      expect(children).toHaveLength(0)
      return {
        width: 1_000, height: 40, coverage: prepared!.coverage,
        place({ size, extent }) {
          expect(size).toEqual({ width: 100, height: 40 })
          expect(extent).toEqual({ width: 1_000, height: 40 })
          return prepared!.clips.map(clip => clip.id)
        },
      }
    },
  })

  try {
    app.scene.update(() => ScrollView({
      axis: "horizontal", height: 40, controller, layout, onLayout: ids => { visibleIds = ids },
    }))
    app.settle()
    expect(visibleIds).toEqual(["intro"])
    expect(queries).toBe(1)

    expect(app.wheel({ x: 10, y: 0 })).toBe(true)
    app.settle()
    expect(app.frames.at(-1)?.layoutPasses).toBe(0)
    expect(queries).toBe(1)

    expect(app.wheel({ x: 340, y: 0 })).toBe(true)
    app.settle()
    expect(queries).toBe(2)
    expect(visibleIds).toEqual(["crossing", "outro"])

    setClips(previous => previous.filter(clip => clip.id !== "crossing"))
    app.settle()
    expect(queries).toBe(3)
    expect(visibleIds).toEqual(["outro"])
  } finally {
    app.scene.dispose()
  }
})

for (const explicitCoverage of [false, true]) {
  test(`shrinking viewport content settles before presentation with ${explicitCoverage ? "explicit" : "default"} coverage`, () => {
    const app = fixture()
    const controller = createScrollController()
    const [itemCount, setItemCount] = createSignal(100)
    const preparations: number[] = []
    const publications: { rows: number[]; placement: LayoutPlacement; metricsOffset: number }[] = []
    const layout = defineLayoutProtocol({
      viewport: { prepare({ visible }) {
        preparations.push(visible.y)
        const first = Math.floor(visible.y / 20)
        const end = Math.min(itemCount(), Math.ceil((visible.y + visible.height) / 20))
        return { visible, rows: Array.from({ length: Math.max(0, end - first) }, (_, index) => first + index) }
      } },
      measure(_, _children, _viewport, prepared) {
        return {
          height: itemCount() * 20,
          coverage: explicitCoverage ? prepared!.visible : undefined,
          place: placement => ({ rows: prepared!.rows, placement }),
        }
      },
    })
    try {
      app.scene.update(() => ScrollView({
        height: 60, controller, layout,
        onLayout: result => publications.push({ ...result, metricsOffset: controller.metrics.get().offset }),
      }))
      app.settle()
      expect(app.wheel(1600)).toBe(true)
      app.settle()
      expect(publications.at(-1)?.rows).toEqual([80, 81, 82])
      preparations.length = publications.length = 0
      const before = app.frames.length

      setItemCount(10)
      app.settle()
      expect(preparations).toEqual([1600, 140])
      expect(app.frames).toHaveLength(before + 1)
      expect(publications).toHaveLength(1)
      expect(publications[0]).toMatchObject({
        metricsOffset: 140, rows: [7, 8, 9], placement: {
          viewport: { offsetY: 140 },
          window: {
            extent: { x: 0, y: 0, width: 100, height: 200 },
            visible: { x: 0, y: 140, width: 100, height: 60 },
            coverage: { x: 0, y: 140, width: 100, height: 60 },
          },
        },
      })
    } finally { app.scene.dispose() }
  })
}

test("a viewport offset correction is applied once when preparing the destination", () => {
  const app = fixture()
  const controller = createScrollController()
  const preparations: number[] = []
  const placements: { prepared: number; settled?: number }[] = []
  const layout = defineLayoutProtocol({
    viewport: { prepare({ offsetY }) { preparations.push(offsetY); return offsetY } },
    measure(_, _children, viewport, prepared) {
      const requested = viewport?.request?.kind === "id"
      return {
        height: 1000, offsetY: requested ? prepared! + 200 : undefined, handledRequest: requested,
        place: ({ viewport }) => ({ prepared: prepared!, settled: viewport?.offsetY }),
      }
    },
    publish: result => placements.push(result),
  })
  try {
    app.scene.update(() => ScrollView({ height: 60, layout, controller }))
    app.settle()
    preparations.length = placements.length = 0
    controller.scrollTo("target")
    app.settle()
    expect(preparations).toEqual([0, 200])
    expect(placements).toEqual([{ prepared: 200, settled: 200 }])
    expect(controller.metrics.get().offset).toBe(200)

    preparations.length = placements.length = 0
    const before = app.frames.length
    controller.scrollToEnd()
    app.settle()
    expect(app.frames).toHaveLength(before + 1)
    expect(preparations).toEqual([200, 940])
    expect(placements).toEqual([{ prepared: 940, settled: 940 }])
    expect(controller.metrics.get().offset).toBe(940)
  } finally { app.scene.dispose() }
})

test("viewport mounting does not swallow a sibling's layout invalidation", () => {
  const app = fixture()
  const [headerHeight, setHeaderHeight] = createSignal(8)
  const [scrollHeight, setScrollHeight] = createSignal(60)
  const header = defineLayoutProtocol({ measure: () => ({ height: headerHeight(), place() {} }) })
  const layout = defineLayoutProtocol({
    viewport: { prepare({ visible }) {
      if (visible.y >= 200) {
        setHeaderHeight(30)
        setScrollHeight(70)
      }
    } },
    measure: () => ({ height: 1000, place() {} }),
  })
  try {
    app.scene.update(() => [Layout({ layout: header }), ScrollView({ get height() { return scrollHeight() }, layout })])
    app.settle()
    const [title, scroll] = app.tree.root.layoutChildren
    expect(title.bounds.height).toBe(8)
    expect(app.wheel(200)).toBe(true)
    app.settle()
    expect(title.bounds.height).toBe(30)
    expect(scroll.bounds.y).toBe(30)
    expect(scroll.bounds.height).toBe(70)
  } finally { app.scene.dispose() }
})

test("an external viewport publishes its finite extent separately from the allocated size", () => {
  const app = fixture()
  let placed: LayoutPlacement | undefined
  const visible = { x: 100, y: 200, width: 90, height: 50 }
  const coverage = { x: 80, y: 160, width: 150, height: 170 }
  const layout = defineLayoutProtocol({
    measure() {
      return { width: 4000, height: 6000, coverage, place: placement => { placed = placement } }
    },
  })
  try {
    app.scene.update(() => Layout({ width: 100, height: 60, layout, viewport: () => visible }))
    app.settle()
    expect(placed).toMatchObject({
      size: { width: 100, height: 60 }, extent: { width: 4000, height: 6000 },
      window: { extent: { x: 0, y: 0, width: 4000, height: 6000 }, visible, coverage },
    })
  } finally { app.scene.dispose() }
})

test("reported virtual layout coverage includes padding at the content edges", () => {
  const app = fixture()
  const controller = createScrollController()
  let measures = 0
  const customLayout = defineLayoutProtocol({
    viewport: {},
    measure(width, children) {
      measures++
      const child = children[0].measure(width)
      return {
        height: child.height,
        coverage: { x: 0, y: 0, width, height: child.height },
        place(_, placeChild) { placeChild(child, { x: 0, y: 0 }) },
      }
    },
  })

  try {
    app.scene.update(() => ScrollView({
      height: 100, padding: { left: 5, right: 15, top: 10, bottom: 20 },
      controller, layout: customLayout, children: Rect({ height: 200 }),
    }))
    app.settle()
    expect(measures).toBe(1)
    expect(app.wheel(130)).toBe(true)
    app.settle()
    expect(controller.metrics.get()).toMatchObject({ offset: 130, contentHeight: 230 })
    expect(app.frames.at(-1)?.layoutPasses).toBe(0)
    expect(measures).toBe(1)
  } finally {
    app.scene.dispose()
  }
})

test("ScrollView with a non-virtualized LayoutProtocol computes extents and publishes post-layout results directly", () => {
  const app = fixture(120, 80)
  const controller = createScrollController()
  const reported: number[] = []
  const customLayout = defineLayoutProtocol<number>({
    idealWidth: () => 320,
    measure(_, children) {
      const nodes = children.map(child => child.measure(60))
      return {
        height: 240,
        place(_, placeChild) {
          nodes.forEach((m, i) => placeChild(m, { x: i * 100, y: i * 80 }))
          return nodes.length
        },
      }
    },
  })
  try {
    app.scene.update(() => ScrollView({
      axis: "both", height: 80, controller, layout: customLayout,
      onLayout: count => reported.push(count),
      children: [Rect({ height: 24 }), Rect({ height: 24 })],
    }))
    app.settle()
    expect(controller.horizontalMetrics.get().contentWidth).toBe(320)
    expect(controller.metrics.get().contentHeight).toBe(240)
    expect(reported).toEqual([2])

    expect(app.wheel({ x: 50, y: 40 })).toBe(true)
    app.settle()
    expect(app.frames.at(-1)?.layoutPasses).toBe(0)
    expect(controller.horizontalMetrics.get().offset).toBe(50)
    expect(controller.metrics.get().offset).toBe(40)
  } finally {
    app.scene.dispose()
  }
})

test("single-axis virtual scroll views accept 1D coverage and ignore non-scrolling axis bounds", () => {
  const app = fixture()
  const vertical = createScrollController()
  const horizontal = createScrollController()
  let vMeasures = 0
  let hMeasures = 0
  let vWindow: LayoutPlacement["window"]
  let hWindow: LayoutPlacement["window"]

  const vLayout = defineLayoutProtocol({
    viewport: {
      prepare({ visible }) {
        const start = Math.max(0, visible.y - 20)
        const end = Math.min(400, visible.y + visible.height + 20)
        return { y: start, height: end - start }
      },
    },
    measure(_, _children, _viewport, prepared) {
      vMeasures++
      return {
        height: 400,
        coverage: prepared!,
        place(placement) { vWindow = placement.window },
      }
    },
  })

  const hLayout = defineLayoutProtocol({
    viewport: {
      prepare({ visible }) {
        const start = Math.max(0, visible.x - 20)
        const end = Math.min(500, visible.x + visible.width + 20)
        return { x: start, width: end - start }
      },
    },
    measure(_, _children, _viewport, prepared) {
      hMeasures++
      return {
        width: 500, height: 30,
        coverage: prepared!,
        place(placement) { hWindow = placement.window },
      }
    },
  })

  try {
    app.scene.update(() => ScrollView({
      height: 50, padding: { left: 10, right: 10, top: 5, bottom: 5 }, controller: vertical, layout: vLayout,
    }))
    app.settle()
    expect(vMeasures).toBe(1)
    expect(vWindow).toEqual({
      extent: { x: 0, y: 0, width: 80, height: 400 },
      visible: { x: 0, y: 0, width: 80, height: 45 },
      coverage: { x: 0, y: 0, width: 80, height: 65 },
    })

    // Small scroll stays inside 1D coverage without re-running layout.
    expect(app.wheel(10)).toBe(true)
    app.settle()
    expect(vMeasures).toBe(1)
    expect(app.frames.at(-1)?.layoutPasses).toBe(0)

    // Scrolling past coverage refreshes cleanly.
    expect(app.wheel(40)).toBe(true)
    app.settle()
    expect(vMeasures).toBe(2)

    // Horizontal 1D coverage reuses inside overscan too.
    app.scene.update(() => ScrollView({ axis: "horizontal", height: 30, controller: horizontal, layout: hLayout }))
    app.settle()
    expect(hMeasures).toBe(1)
    expect(hWindow).toEqual({
      extent: { x: 0, y: 0, width: 500, height: 30 },
      visible: { x: 0, y: 0, width: 100, height: 30 },
      coverage: { x: 0, y: 0, width: 120, height: 30 },
    })

    expect(app.wheel({ x: 10, y: 0 })).toBe(true)
    app.settle()
    expect(hMeasures).toBe(1)
    expect(app.frames.at(-1)?.layoutPasses).toBe(0)
  } finally {
    app.scene.dispose()
  }
})

test("missing or insufficient coverage reports axis and rectangle diagnostics", () => {
  const badCoverage = defineLayoutProtocol({
    viewport: {},
    measure: () => ({ height: 400, coverage: { y: 100, height: 60 }, place() {} }),
  })
  const missingX = defineLayoutProtocol({
    viewport: {},
    measure: () => ({ width: 400, height: 400, coverage: { y: 0, height: 200 }, place() {} }),
  })
  const first = fixture()
  try {
    expect(() => {
      first.scene.update(() => ScrollView({ height: 60, layout: badCoverage }))
      first.settle()
    }).toThrow(/Layout coverage must contain the settled scroll viewport \(axis=vertical, visible=\{.*\}, coverage=\{.*\}, extent=\{.*\}\)\./)
  } finally {
    first.scene.dispose()
  }

  const second = fixture()
  try {
    expect(() => {
      second.scene.update(() => ScrollView({ axis: "both", height: 60, layout: missingX }))
      second.settle()
    }).toThrow("Layout coverage must include x and width for horizontal or two-axis viewports.")
  } finally {
    second.scene.dispose()
  }
})

test("coversViewport scales its tolerance for large coordinates while still detecting real pans", () => {
  const origin = 1e12
  const coverage = { x: origin, y: -origin, width: 1000, height: 500 }
  // Sub-ULP floating-point drift (~1e-4 at 1e12) stays covered.
  expect(coversViewport(coverage, { x: origin - 1e-4, y: -origin - 1e-4, width: 1000, height: 500 })).toBe(true)
  // Real movement past the edge is still detected.
  expect(coversViewport(coverage, { x: origin - 0.1, y: -origin, width: 1000, height: 500 })).toBe(false)
  expect(coversViewport(coverage, { x: origin, y: -origin, width: 1000.1, height: 500 })).toBe(false)
  // Single-axis check ignores the inactive axis.
  expect(coversViewport({ x: 50, y: 0, width: 10, height: 200 }, { x: 0, y: 20, width: 100, height: 60 }, "vertical")).toBe(true)
  expect(coversViewport({ x: 0, y: 50, width: 200, height: 10 }, { x: 20, y: 0, width: 60, height: 100 }, "horizontal")).toBe(true)
})

test("coversInterval and coversWindow support 1D Float64 domains and maxOvercoverage shrink bounds", () => {
  const base = 1.7e12
  expect(coversInterval([base, base + 10_000], [base - 1e-4, base + 5_000])).toBe(true)
  expect(coversInterval([base, base + 10_000], [base - 0.1, base + 5_000])).toBe(false)
  expect(coversInterval([base, base + 10_000], [base + 1_000, base + 4_000], { maxOvercoverage: 4 })).toBe(true)
  expect(coversInterval([base, base + 10_000], [base + 1_000, base + 3_000], { maxOvercoverage: 4 })).toBe(false)
  expect(() => coversInterval([0, 100], [0, 50], { maxOvercoverage: 1 })).toThrow(RangeError)

  const win = { coverage: { x: 0, y: 0, width: 1000, height: 500 } }
  expect(coversWindow(win, { x: 100, y: 50, width: 400, height: 200 }, { maxOvercoverage: 3 })).toBe(true)
  expect(coversWindow(win, { x: 100, y: 50, width: 200, height: 200 }, { maxOvercoverage: 3 })).toBe(false)
  expect(coversWindow(win, { x: 100, y: 50, width: 200, height: 200 }, { axis: "vertical", maxOvercoverage: 3 })).toBe(true)
})

test("viewport reuse supports maxOvercoverage shrink and custom LOD predicates without looping", () => {
  const app = fixture()
  const [camera, setCamera] = createSignal<Bounds>({ x: 0, y: 0, width: 1000, height: 600 })
  const windowRef = createLayoutWindow()
  let prepares = 0
  const lodOf = (b: Readonly<Bounds>) => b.width <= 400 ? "fine" : "coarse"
  let lastLod = ""

  const layout = defineLayoutProtocol({
    viewport: {
      prepare({ visible }) {
        prepares++
        lastLod = lodOf(visible)
        return { x: visible.x - visible.width / 2, y: visible.y - visible.height / 2, width: visible.width * 2, height: visible.height * 2 }
      },
      reuse: {
        maxOvercoverage: 3,
        shouldReuse(window, next) {
          return lodOf(window.visible) === lodOf(next)
        },
      },
    },
    measure(_, _children, _viewport, coverage) {
      return { height: 100, coverage: coverage!, place() {} }
    },
  })

  try {
    app.scene.update(() => Layout({ width: 100, height: 100, layout, viewport: camera, windowRef }))
    app.settle()
    expect(prepares).toBe(1)
    expect(lastLod).toBe("coarse")
    expect(windowRef.coverage.get()).toEqual({ x: -500, y: -300, width: 2000, height: 1200 })

    // Zooming slightly inside coverage with same LOD and ratio <= 3 reuses without re-preparing.
    setCamera({ x: 100, y: 60, width: 800, height: 480 })
    app.settle()
    expect(prepares).toBe(1)
    expect(windowRef.visible.get()).toEqual({ x: 100, y: 60, width: 800, height: 480 })
    expect(windowRef.coverage.get()).toEqual({ x: -500, y: -300, width: 2000, height: 1200 })

    // Zooming in past LOD / overcoverage shrinks the prepared coverage even though visible is still inside old coverage.
    setCamera({ x: 350, y: 210, width: 300, height: 180 })
    app.settle()
    expect(prepares).toBe(2)
    expect(lastLod).toBe("fine")
    expect(windowRef.coverage.get()).toEqual({ x: 200, y: 120, width: 600, height: 360 })

    // Even when a protocol returns wider coverage than maxOvercoverage, settling does not loop.
    const wide = defineLayoutProtocol({
      viewport: {
        prepare: () => { prepares++; return { x: 0, y: 0, width: 5000, height: 5000 } },
        reuse: { maxOvercoverage: 2 },
      },
      measure: (_, _children, _vp, coverage) => ({ height: 100, coverage: coverage!, place() {} }),
    })
    prepares = 0
    app.scene.update(() => Layout({ width: 100, height: 100, layout: wide, viewport: () => ({ x: 100, y: 100, width: 100, height: 100 }) }))
    app.settle()
    expect(prepares).toBe(1)

    // ScrollView viewport.reuse.shouldReuse can invalidate even while scrolling stays inside coverage.
    let scrollPrepares = 0
    const scrollReuse = defineLayoutProtocol({
      viewport: {
        prepare({ visible }) {
          scrollPrepares++
          return { y: Math.max(0, visible.y - 40), height: 200 }
        },
        reuse: {
          shouldReuse(window, next) {
            return Math.abs(next.y - window.visible.y) < 15
          },
        },
      },
      measure: (_, _children, _vp, coverage) => ({ height: 600, coverage: coverage!, place() {} }),
    })
    app.scene.update(() => ScrollView({ height: 60, layout: scrollReuse }))
    app.settle()
    expect(scrollPrepares).toBe(1)
    expect(app.wheel(10)).toBe(true)
    app.settle()
    expect(scrollPrepares).toBe(1)
    expect(app.wheel(10)).toBe(true)
    app.settle()
    expect(scrollPrepares).toBe(2)
  } finally {
    app.scene.dispose()
  }
})

test("ScrollController and createLayoutWindow expose reactive windows without spurious coverage notifications", () => {
  const app = fixture()
  const controller = createScrollController()
  const handle = createLayoutWindow()
  let coverageUpdates = 0
  let handleCoverageUpdates = 0
  let prepares = 0

  const stopControllerCoverage = observe(() => {
    controller.coverage.get()
    coverageUpdates++
  })
  const stopHandleCoverage = observe(() => {
    handle.coverage.get()
    handleCoverageUpdates++
  })

  const layout = defineLayoutProtocol({
    viewport: {
      prepare({ visible }) {
        prepares++
        const start = Math.max(0, visible.y - 30)
        const end = Math.min(400, visible.y + visible.height + 30)
        return { y: start, height: end - start }
      },
    },
    measure(_, _children, _viewport, coverage) {
      return { height: 400, coverage: coverage!, place() {} }
    },
  })

  try {
    expect(controller.window.get()).toBeUndefined()
    expect(handle.window.get()).toBeUndefined()

    app.scene.update(() => ScrollView({
      height: 60, padding: { left: 8, right: 8, top: 4, bottom: 4 }, controller, layout, windowRef: handle,
    }))
    app.settle()
    expect(prepares).toBe(1)
    expect(controller.window.get()).toEqual({
      extent: { x: 0, y: 0, width: 84, height: 400 },
      visible: { x: 0, y: 0, width: 84, height: 56 },
      coverage: { x: 0, y: 0, width: 84, height: 86 },
    })
    expect(handle.window.get()).toEqual(controller.window.get())
    expect(handle.extent.get()).toEqual({ x: 0, y: 0, width: 84, height: 400 })
    const initialCoverageNotifications = coverageUpdates
    const initialHandleCoverageNotifications = handleCoverageUpdates

    // Scrolling within coverage updates visible/window live while keeping coverage notifications at zero.
    expect(app.wheel(15)).toBe(true)
    app.settle()
    expect(prepares).toBe(1)
    expect(controller.window.get()?.visible).toEqual({ x: 0, y: 11, width: 84, height: 60 })
    expect(handle.visible.get()).toEqual({ x: 0, y: 11, width: 84, height: 60 })
    expect(coverageUpdates).toBe(initialCoverageNotifications)
    expect(handleCoverageUpdates).toBe(initialHandleCoverageNotifications)

    // Imperative handle.invalidate() forces a fresh viewport preparation on the next frame.
    handle.invalidate()
    app.settle()
    expect(prepares).toBe(2)

    // Unmounting detaches and resets both handles.
    app.scene.update(() => Rect({ height: 10 }))
    app.settle()
    expect(controller.window.get()).toBeUndefined()
    expect(controller.coverage.get()).toBeUndefined()
    expect(handle.window.get()).toBeUndefined()
    expect(handle.coverage.get()).toBeUndefined()
  } finally {
    stopControllerCoverage()
    stopHandleCoverage()
    app.scene.dispose()
  }
})
