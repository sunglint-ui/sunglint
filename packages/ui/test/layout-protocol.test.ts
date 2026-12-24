import { expect, test } from "bun:test"
import {
  Canvas, CanvasLayer, Col, For, Layout, LazyList, Overlay, Rect, Row, ScrollView,
  clampInterval, createGeometry, createLayoutWindow, createLinearScale, createOverlayAnchor, createScrollController,
  createSignal, defineLayoutProtocol, panInterval, resolveViewportWindow, zoomInterval,
  type Bounds, type LayoutViewport, type Point, type Size,
} from "../src"
import {
  FineTree, SceneFocus, createScene,
  type AccessibilityNode, type FrameStats, type SceneInteraction, type SceneOptions,
} from "../src/host"
import { noop, stubScene } from "./harness"


const fixture = (size: Size = { width: 200, height: 160 }) => stubScene(size, true)

test("resolveViewportWindow resolves bounded scroll requests, asymmetric padding, directional overscan, and unbounded cameras", () => {
  const paddedVertical: LayoutViewport = {
    visible: { x: -8, y: 490, width: 400, height: 300 },
    width: 368, height: 270, offsetX: 0, offsetY: 500, axis: "vertical", followEnd: false,
    padding: { top: 10, right: 24, bottom: 20, left: 8 },
  }

  const mid = resolveViewportWindow(paddedVertical, { extent: { width: 368, height: 1000 } })
  expect(mid.offsetX).toBe(0)
  expect(mid.offsetY).toBe(500)
  expect(mid.handledRequest).toBe(false)
  expect(mid.visible).toEqual({ x: 0, y: 490, width: 368, height: 300 })
  expect(mid.coverage).toEqual({ x: 0, y: 490, width: 368, height: 300 })

  const end = resolveViewportWindow(
    { ...paddedVertical, offsetY: 0, visible: { x: -8, y: -10, width: 400, height: 300 }, request: { kind: "edge", edge: "end" } },
    { extent: { width: 368, height: 1000 }, overscan: { top: 40, bottom: 80 } },
  )
  expect(end.offsetY).toBe(730)
  expect(end.handledRequest).toBe(true)
  expect(end.visible).toEqual({ x: 0, y: 720, width: 368, height: 280 })
  expect(end.coverage).toEqual({ x: 0, y: 680, width: 368, height: 320 })

  const centered = resolveViewportWindow(
    {
      visible: { x: 0, y: 0, width: 200, height: 100 },
      width: 200, height: 100, offsetX: 0, offsetY: 0, axis: "both", followEnd: false,
      request: { kind: "id", id: "target", align: "center" },
    },
    {
      extent: { width: 1000, height: 800 },
      overscan: { x: 50, y: 25 },
      target: { x: 600, y: 400, width: 80, height: 40 },
    },
  )
  expect(centered.offsetX).toBe(540)
  expect(centered.offsetY).toBe(370)
  expect(centered.handledRequest).toBe(true)
  expect(centered.coverage).toEqual({ x: 490, y: 345, width: 300, height: 150 })

  const unmatchedId = resolveViewportWindow(
    { ...paddedVertical, request: { kind: "id", id: "missing", align: "start" } },
    { extent: { width: 368, height: 1000 } },
  )
  expect(unmatchedId.handledRequest).toBe(false)
  expect(unmatchedId.offsetY).toBe(500)

  const camera = resolveViewportWindow(
    {
      visible: { x: -500, y: 1_000_000, width: 400, height: 200 },
      width: 400, height: 200, offsetX: -500, offsetY: 1_000_000, axis: "both", followEnd: false,
    },
    { overscan: 100 },
  )
  expect(camera.extent).toBeUndefined()
  expect(camera.handledRequest).toBe(false)
  expect(camera.coverage).toEqual({ x: -600, y: 999_900, width: 600, height: 400 })

  expect(() => resolveViewportWindow(paddedVertical, { overscan: -1 })).toThrow(RangeError)
  expect(() => resolveViewportWindow(paddedVertical, { extent: { width: -10, height: 100 } })).toThrow(RangeError)
  expect(() => resolveViewportWindow(paddedVertical, { target: { x: Number.NaN, y: 0, width: 10, height: 10 } })).toThrow(RangeError)
})

test("LayoutPlan.window forwards extent, coverage, offsets, and handledRequest cleanly in a padded two-axis ScrollView", () => {
  const app = fixture({ width: 200, height: 120 })
  const controller = createScrollController()
  const windowRef = createLayoutWindow()
  const items = Array.from({ length: 20 }, (_, i) => ({
    id: `cell-${i}`,
    bounds: { x: i * 120, y: i * 60, width: 100, height: 40 },
  }))
  const [mounted, setMounted] = createSignal<typeof items>([])
  let prepares = 0

  const layout = defineLayoutProtocol({
    viewport: {
      prepare(viewport) {
        prepares++
        const target = viewport.request?.kind === "id"
          ? items.find(item => item.id === viewport.request!.id)?.bounds
          : undefined
        const window = resolveViewportWindow(viewport, {
          extent: { width: 2400, height: 1200 },
          overscan: { x: 80, y: 40 },
          target,
        })
        const cov = window.coverage
        setMounted(items.filter(({ bounds: b }) =>
          b.x < cov.x + cov.width && b.x + b.width > cov.x && b.y < cov.y + cov.height && b.y + b.height > cov.y))
        return window
      },
    },
    measure(_width, children, _viewport, window) {
      const measured = children.map(child => ({
        item: items.find(entry => entry.id === child.id)!,
        box: child.measure(100),
      }))
      return {
        window: window!,
        place(_, placeChild) {
          for (const { item, box } of measured) {
            placeChild(box, { x: item.bounds.x, y: item.bounds.y, height: item.bounds.height })
          }
        },
      }
    },
  })

  try {
    app.scene.update(() => ScrollView({
      axis: "both", width: 200, height: 120,
      padding: { top: 8, right: 16, bottom: 12, left: 4 },
      controller, windowRef, layout,
      children: For({
        get each() { return mounted() },
        children: item => Rect({ id: item.id, width: 100, height: 40, accessibility: { role: "button", label: item.id } }),
      }),
    }))
    app.settle()
    expect(prepares).toBe(1)
    expect(windowRef.extent.get()).toEqual({ x: 0, y: 0, width: 2400, height: 1200 })

    // Scrolling within overscan takes 0 layout passes.
    const beforeScroll = app.frames.length
    expect(app.wheel({ x: 20, y: 15 })).toBe(true)
    app.settle()
    expect(app.frames.slice(beforeScroll).every(f => f.layoutPasses === 0)).toBe(true)
    expect(prepares).toBe(1)

    // Jumping directly to an unmounted item settles in 1 layout pass.
    const beforeJump = app.frames.length
    controller.scrollTo("cell-15", { align: "center" })
    app.settle()
    expect(app.frames.slice(beforeJump).reduce((n, f) => n + f.layoutPasses, 0)).toBe(1)
    expect(prepares).toBe(2)
    // innerWidth = 200 - 20 = 180; cell-15 x=1800, w=100 -> center offsetX = 1800 + (100 - 180)/2 = 1760
    // innerHeight = 120 - 20 = 100; cell-15 y=900, h=40 -> center offsetY = 900 + (40 - 100)/2 = 870
    expect(controller.horizontalMetrics.get().offset).toBe(1760)
    expect(controller.metrics.get().offset).toBe(870)
    expect(app.accessibility().some(node => node.label === "cell-15")).toBe(true)

    controller.scrollToEnd()
    app.settle()
    expect(controller.horizontalMetrics.get().offset).toBe(2400 - 180)
    expect(controller.metrics.get().offset).toBe(1200 - 100)
  } finally {
    app.scene.dispose()
  }
})

test("LayoutPlan.origin shifts external-viewport Layout in float64 with same-frame accuracy at 1e9 coordinates and 0-layout panning", () => {
  const app = fixture({ width: 200, height: 160 })
  const windowRef = createLayoutWindow()
  const nodeAnchor = createOverlayAnchor()
  const overlayAnchor = createOverlayAnchor()
  const [camera, setCamera] = createSignal({ x: 0, y: 0, zoom: 2 })
  const [nodeWorld, setNodeWorld] = createSignal<Point>({ x: 10, y: -10 })
  const drawnOrigins: Point[] = []
  let prepares = 0

  const visible = (): Bounds => {
    const { x, y, zoom } = camera()
    const width = 200 / zoom
    const height = 160 / zoom
    return { x: x - width / 2, y: y - height / 2, width, height }
  }

  const layout = defineLayoutProtocol({
    viewport: {
      prepare(viewport) {
        prepares++
        return resolveViewportWindow(viewport, { overscan: 40 })
      },
      reuse: { maxOvercoverage: 4 },
    },
    measure(_width, [bg, node], _viewport, window) {
      const { coverage } = window!
      const bgBox = bg.measure(coverage.width)
      const nodeBox = node.measure(20)
      return {
        height: 160,
        window: window!,
        origin: coverage,
        place(_, placeChild) {
          placeChild(bgBox, { x: 0, y: 0, height: coverage.height })
          const pos = nodeWorld()
          placeChild(nodeBox, { x: pos.x - coverage.x, y: pos.y - coverage.y, height: 10 })
        },
      }
    },
  })

  let nodeGeometry!: ReturnType<typeof createGeometry>
  let overlayGeometry!: ReturnType<typeof createGeometry>

  try {
    app.scene.update(() => {
      nodeGeometry = createGeometry(nodeAnchor)
      overlayGeometry = createGeometry(overlayAnchor)
      return Canvas({
        width: 200, height: 160,
        children: [
          Layout({
            layout, viewport: visible, windowRef, sizing: "matchParent", clip: false,
            transform: () => ({ scale: camera().zoom, origin: { x: 0, y: 0 } }),
            children: [
              CanvasLayer({
                draw() {
                  const cov = windowRef.coverage.get()
                  if (cov) drawnOrigins.push({ x: cov.x, y: cov.y })
                },
              }),
              Rect({
                id: "node", width: 20, height: 10, anchorRef: nodeAnchor,
                onClick: noop, accessibility: { role: "button", label: "World node" },
              }),
            ],
          }),
          Overlay({
            open: true,
            placement: { kind: "anchor", anchor: nodeAnchor, side: "bottom", align: "start", gap: 4 },
            children: Rect({ width: 30, height: 12, anchorRef: overlayAnchor }),
          }),
        ],
      })
    })
    app.settle()

    // Initial screen position: world (10, -10), camera (0, 0), zoom 2, canvas 200x160
    // screenX = (10 - 0) * 2 + 100 = 120, screenY = (-10 - 0) * 2 + 80 = 60
    expect(prepares).toBe(1)
    expect(drawnOrigins.length).toBe(1)
    expect(nodeGeometry()?.frame.x).toBeCloseTo(120, 4)
    expect(nodeGeometry()?.frame.y).toBeCloseTo(60, 4)
    expect(nodeGeometry()?.frame.width).toBeCloseTo(40, 4)
    expect(nodeGeometry()?.frame.height).toBeCloseTo(20, 4)
    expect(app.hitTest({ x: 130, y: 65 })?.id).toBe("node")
    expect(overlayGeometry()?.frame.x).toBeCloseTo(120, 4)
    expect(overlayGeometry()?.frame.y).toBeCloseTo(84, 4)

    // Pan inside coverage: 0 layout passes, 0 redraws, 1 single frame updates geometry, hit-test, and overlay.
    const beforePan = app.frames.length
    const drawsBeforePan = drawnOrigins.length
    setCamera({ x: 10, y: 5, zoom: 2 })
    app.tick()
    expect(app.hasPendingFrame()).toBe(false)
    expect(app.frames.slice(beforePan).map(f => f.layoutPasses)).toEqual([0])
    expect(prepares).toBe(1)
    expect(drawnOrigins.length).toBe(drawsBeforePan)
    // New screen position: ((10 - 10) * 2 + 100, (-10 - 5) * 2 + 80) = (100, 50)
    expect(nodeGeometry()?.frame.x).toBeCloseTo(100, 4)
    expect(nodeGeometry()?.frame.y).toBeCloseTo(50, 4)
    expect(app.hitTest({ x: 110, y: 55 })?.id).toBe("node")
    expect(overlayGeometry()?.frame.x).toBeCloseTo(100, 4)
    expect(overlayGeometry()?.frame.y).toBeCloseTo(74, 4)

    // Jump to 1_000_000_000: same-frame origin update, draw, hit-test, and overlay with sub-pixel accuracy.
    const far = { x: 1_000_000_000, y: -1_000_000_000 }
    const beforeJump = app.frames.length
    setNodeWorld({ x: far.x - 5.25, y: far.y - 7.5 })
    setCamera({ x: far.x, y: far.y, zoom: 2 })
    app.tick()
    expect(app.hasPendingFrame()).toBe(false)
    expect(app.frames.slice(beforeJump).map(f => f.layoutPasses)).toEqual([1])
    expect(prepares).toBe(2)
    // screenX = (-5.25) * 2 + 100 = 89.5, screenY = (-7.5) * 2 + 80 = 65
    expect(nodeGeometry()?.frame.x).toBeCloseTo(89.5, 4)
    expect(nodeGeometry()?.frame.y).toBeCloseTo(65, 4)
    expect(app.hitTest({ x: 95, y: 70 })?.id).toBe("node")
    expect(overlayGeometry()?.frame.x).toBeCloseTo(89.5, 4)
    expect(overlayGeometry()?.frame.y).toBeCloseTo(89, 4)
    expect(drawnOrigins[drawnOrigins.length - 1]).toEqual({
      x: windowRef.coverage.get()!.x,
      y: windowRef.coverage.get()!.y,
    })
  } finally {
    app.scene.dispose()
  }
})

test("LayoutPlan.origin preserves float64 precision in a huge ScrollView and keeps metrics, hit-testing, and mounted scrollTo aligned", () => {
  const app = fixture({ width: 200, height: 80 })
  // Scrolled content is painted on whole device pixels. At this scale every offset below is one.
  app.viewport.scale = 4
  const controller = createScrollController()
  const windowRef = createLayoutWindow()
  const targetX = 8_000_000.5
  const totalWidth = 10_000_000
  const itemAnchor = createOverlayAnchor()
  let prepares = 0

  const layout = defineLayoutProtocol({
    viewport: {
      prepare(viewport) {
        prepares++
        const target = viewport.request?.kind === "id" && viewport.request.id === "far-clip"
          ? { x: targetX, y: 10, width: 60, height: 30 }
          : undefined
        return resolveViewportWindow(viewport, {
          extent: { width: totalWidth, height: 80 },
          overscan: { x: 100, y: 0 },
          target,
        })
      },
    },
    measure(_width, [clip], _viewport, window) {
      const { coverage } = window!
      const measured = clip.measure(60)
      return {
        window: window!,
        origin: { x: coverage.x, y: 0 },
        place(_, placeChild) {
          placeChild(measured, { x: targetX - coverage.x, y: 10, height: 30 })
        },
      }
    },
  })

  let clipGeometry!: ReturnType<typeof createGeometry>

  try {
    app.scene.update(() => {
      clipGeometry = createGeometry(itemAnchor)
      return ScrollView({
        axis: "horizontal", width: 200, height: 80, controller, windowRef, layout,
        children: Row({
          id: "far-clip", width: 60, height: 30, anchorRef: itemAnchor, onClick: noop,
          children: [
            Rect({ width: 40, height: 30 }),
            Rect({ id: "inner-handle", width: 20, height: 30 }),
          ],
        }),
      })
    })
    app.settle()

    controller.scrollTo("far-clip", { align: "start" })
    app.settle()
    expect(controller.horizontalMetrics.get().offset).toBeCloseTo(targetX, 4)
    expect(windowRef.visible.get()?.x).toBeCloseTo(targetX, 4)
    expect(clipGeometry()?.frame.x).toBeCloseTo(0, 4)
    expect(app.hitTest({ x: 20, y: 20 })?.id).toBe("far-clip")

    // Wheel inside overscan shifts with 0 layout passes and exact subpixel screen bounds.
    const beforeWheel = app.frames.length
    expect(app.wheel({ x: 12.25, y: 0 })).toBe(true)
    app.settle()
    expect(app.frames.slice(beforeWheel).every(f => f.layoutPasses === 0)).toBe(true)
    expect(controller.horizontalMetrics.get().offset).toBeCloseTo(targetX + 12.25, 4)
    expect(clipGeometry()?.frame.x).toBeCloseTo(-12.25, 4)
    expect(app.hitTest({ x: 20, y: 20 })?.id).toBe("far-clip")

    // Mounted-descendant fallback scrollTo("inner-handle", { align: "end" }) accounts for scroll.origin.
    // inner-handle is at targetX + 40 with width 20 -> end align offset = targetX + 60 - 200 = targetX - 140
    controller.scrollTo("inner-handle", { align: "end" })
    app.settle()
    expect(controller.horizontalMetrics.get().offset).toBeCloseTo(targetX - 140, 4)
    expect(clipGeometry()?.frame.x).toBeCloseTo(140, 4)
    expect(prepares).toBeGreaterThanOrEqual(2)
  } finally {
    app.scene.dispose()
  }
})

test("interactive sibling headers synced via contentOffset to windowRef.visible move in the exact same frame with 0 tearing", () => {
  const app = fixture({ width: 200, height: 140 })
  const windowRef = createLayoutWindow()
  const headerAnchor = createOverlayAnchor()
  const tooltipAnchor = createOverlayAnchor()

  const layout = defineLayoutProtocol({
    viewport: {
      prepare: viewport => resolveViewportWindow(viewport, {
        extent: { width: 1000, height: 100 },
        overscan: { x: 120, y: 0 },
      }),
    },
    measure(_width, [content], _viewport, window) {
      const box = content.measure(window!.coverage.width)
      return {
        window: window!,
        origin: { x: window!.coverage.x, y: 0 },
        place(_, placeChild) {
          placeChild(box, { x: 0, y: 0, height: 100 })
        },
      }
    },
  })

  let headerGeometry!: ReturnType<typeof createGeometry>
  let tooltipGeometry!: ReturnType<typeof createGeometry>

  try {
    app.scene.update(() => {
      headerGeometry = createGeometry(headerAnchor)
      tooltipGeometry = createGeometry(tooltipAnchor)
      return Col({
        width: 200, height: 140,
        children: [
          Row({
            width: 200, height: 40, clip: true,
            contentOffset: () => ({ x: -(windowRef.visible.get()?.x ?? 0), y: 0 }),
            children: [
              Rect({ width: 100, height: 40 }),
              Rect({
                id: "col-header", width: 80, height: 40, anchorRef: headerAnchor, onClick: noop,
                accessibility: { role: "button", label: "Column 2" },
              }),
            ],
          }),
          ScrollView({
            axis: "horizontal", width: 200, height: 100, windowRef, layout,
            children: Rect({ width: 100, height: 100 }),
          }),
          Overlay({
            open: true,
            placement: { kind: "anchor", anchor: headerAnchor, side: "bottom", align: "start" },
            children: Rect({ width: 40, height: 16, anchorRef: tooltipAnchor }),
          }),
        ],
      })
    })
    app.settle()
    expect(headerGeometry()?.frame.x).toBe(100)
    expect(tooltipGeometry()?.frame.x).toBe(100)
    expect(app.hitTest({ x: 120, y: 20 })?.id).toBe("col-header")

    // Wheel the ScrollView by 35px and advance ONLY ONE frame.
    const beforeWheel = app.frames.length
    expect(app.wheel({ x: 35, y: 0 }, { x: 50, y: 80 })).toBe(true)
    app.tick()
    expect(app.hasPendingFrame()).toBe(false)
    expect(app.frames.slice(beforeWheel).map(f => f.layoutPasses)).toEqual([0])
    expect(windowRef.visible.get()?.x).toBe(35)
    // Header button, hit-testing, accessibility, and anchored overlay all moved in the same frame!
    expect(headerGeometry()?.frame.x).toBe(65)
    expect(tooltipGeometry()?.frame.x).toBe(65)
    expect(app.hitTest({ x: 80, y: 20 })?.id).toBe("col-header")
    expect(app.accessibility().find(node => node.label === "Column 2")?.bounds.x).toBe(65)
  } finally {
    app.scene.dispose()
  }
})

test("viewport.prepare chains into prepare(children, viewportPrepared) with layoutRole/layoutData and isolated reactive invalidation", () => {
  const app = fixture({ width: 200, height: 120 })
  const [camera, setCamera] = createSignal<Bounds>({ x: 0, y: 0, width: 200, height: 120 })
  const [mounted, setMounted] = createSignal<readonly { id: string; x: number; y: number }[]>([])
  const [layerOrder, setLayerOrder] = createSignal<"normal" | "shifted">("normal")
  const [roleOfExtra, setRoleOfExtra] = createSignal("overlay")
  const [badgeData, setBadgeData] = createSignal(10)

  let viewportPrepares = 0
  let childPrepares = 0
  const seenRoles: (readonly (string | undefined)[])[] = []
  const placedPositions = new Map<string, Point>()

  const allNodes = [
    { id: "n1", x: 10, y: 20 },
    { id: "n2", x: 90, y: 30 },
    { id: "n3", x: 900, y: 30 },
  ]

  const layout = defineLayoutProtocol({
    viewport: {
      prepare(viewport) {
        viewportPrepares++
        const window = resolveViewportWindow(viewport, { overscan: 50 })
        const cov = window.coverage
        const visibleNodes = allNodes.filter(n => n.x >= cov.x && n.x <= cov.x + cov.width)
        setMounted(visibleNodes)
        return { window, visibleNodes }
      },
    },
    prepare(children, viewportPrepared) {
      childPrepares++
      const shiftY = layerOrder() === "shifted" ? 5 : 0
      seenRoles.push(children.map(c => c.layoutRole))
      const roles = children.map(child => ({
        role: child.layoutRole,
        data: child.layoutData,
        id: child.id,
      }))
      return { window: viewportPrepared!.window, roles, shiftY }
    },
    measure(_width, children, _viewport, prepared) {
      const { window, roles, shiftY } = prepared!
      const placements = children.map((child, index) => {
        const meta = roles[index]!
        if (meta.role === "background" || meta.role === "overlay") {
          return {
            key: String(meta.id ?? meta.role),
            box: child.measure(window.coverage.width),
            x: 0, y: shiftY, height: window.coverage.height,
          }
        }
        if (meta.role === "badge") {
          const offset = meta.data as number
          return { key: "badge", box: child.measure(20), x: offset, y: 0, height: 20 }
        }
        const item = meta.data as { id: string; x: number; y: number }
        return {
          key: item.id,
          box: child.measure(40),
          x: item.x - window.coverage.x,
          y: item.y - window.coverage.y + shiftY,
          height: 24,
        }
      })
      return {
        height: 120,
        window,
        origin: window.coverage,
        place(_, placeChild) {
          placedPositions.clear()
          for (const entry of placements) {
            placeChild(entry.box, { x: entry.x, y: entry.y, height: entry.height })
            placedPositions.set(entry.key, { x: entry.x, y: entry.y })
          }
        },
      }
    },
  })

  try {
    app.scene.update(() => Layout({
      width: 200, height: 120, layout, viewport: camera,
      children: [
        // Wrapped CanvasLayer (clip: true wraps in a Col) must still expose layoutRole/layoutData on its direct child host node.
        CanvasLayer({ id: "bg", layoutRole: "background", clip: true, draw: noop }),
        For({
          get each() { return mounted() },
          children: item => Rect({ id: item.id, layoutRole: "node", layoutData: item, width: 40, height: 24 }),
        }),
        Rect({ id: "extra", get layoutRole() { return roleOfExtra() }, get layoutData() { return badgeData() }, width: 20, height: 20 }),
      ],
    }))
    app.settle()
    expect(viewportPrepares).toBe(1)
    expect(childPrepares).toBe(1)
    expect(seenRoles[0]).toEqual(["background", "node", "node", "overlay"])
    expect(placedPositions.get("n1")).toEqual({ x: 60, y: 70 })
    expect(placedPositions.get("n2")).toEqual({ x: 140, y: 80 })
    expect(placedPositions.has("n3")).toBe(false)

    // Changing a signal read ONLY in Stage 2 re-runs Stage 2 without re-running Stage 1.
    setLayerOrder("shifted")
    app.settle()
    expect(viewportPrepares).toBe(1)
    expect(childPrepares).toBe(2)
    expect(placedPositions.get("n1")).toEqual({ x: 60, y: 75 })

    // Dynamically changing layoutRole & layoutData invalidates layout and re-classifies without re-running Stage 1.
    setRoleOfExtra("badge")
    setBadgeData(42)
    app.settle()
    expect(viewportPrepares).toBe(1)
    expect(childPrepares).toBe(3)
    expect(seenRoles[seenRoles.length - 1]).toEqual(["background", "node", "node", "badge"])
    expect(placedPositions.get("badge")).toEqual({ x: 42, y: 0 })

    // Moving camera outside coverage runs Stage 1 -> mounts n3 -> Stage 2 classifies the new children!
    setCamera({ x: 800, y: 0, width: 200, height: 120 })
    app.settle()
    expect(viewportPrepares).toBe(2)
    expect(childPrepares).toBe(4)
    expect(seenRoles[seenRoles.length - 1]).toEqual(["background", "node", "badge"])
    expect(placedPositions.has("n3")).toBe(true)
    expect(placedPositions.has("n1")).toBe(false)
  } finally {
    app.scene.dispose()
  }
})

test("LayoutPlan.origin validates finite coordinates and resets shift when cleared", () => {
  const app = fixture({ width: 100, height: 100 })
  const anchor = createOverlayAnchor()
  const [origin, setOrigin] = createSignal<Point | undefined>({ x: 15, y: 25 })
  const layout = defineLayoutProtocol({
    measure(_width, [child]) {
      const box = child.measure(20)
      return {
        height: 100,
        origin: origin(),
        place(_, placeChild) {
          placeChild(box, { x: 0, y: 0, height: 20 })
        },
      }
    },
  })

  let geometry!: ReturnType<typeof createGeometry>

  try {
    app.scene.update(() => {
      geometry = createGeometry(anchor)
      return Layout({ width: 100, height: 100, layout, children: Rect({ width: 20, height: 20, anchorRef: anchor }) })
    })
    app.settle()
    expect(geometry()?.frame).toEqual({ x: 15, y: 25, width: 20, height: 20 })

    setOrigin(undefined)
    app.settle()
    expect(geometry()?.frame).toEqual({ x: 0, y: 0, width: 20, height: 20 })

    setOrigin({ x: Number.POSITIVE_INFINITY, y: 0 })
    expect(() => app.settle()).toThrow(RangeError)
  } finally {
    app.scene.dispose()
  }
})

test("ScrollController.scrollToRect and scrollToOffset work across ordinary ScrollView, LazyList, and defineLayoutProtocol", () => {
  // 1. Ordinary padded two-axis ScrollView
  const app = fixture({ width: 200, height: 120 })
  const controller = createScrollController()
  try {
    app.scene.update(() => ScrollView({
      axis: "both", width: 200, height: 120,
      padding: { top: 10, right: 16, bottom: 10, left: 4 },
      controller,
      children: Rect({ width: 1000, height: 800 }),
    }))
    app.settle()
    // innerWidth = 200 - 20 = 180, innerHeight = 120 - 20 = 100
    controller.scrollToRect({ x: 400, y: 300, width: 60, height: 40 }, { align: "center" })
    app.settle()
    // centerX = 400 + (60 - 180) / 2 = 340, centerY = 300 + (40 - 100) / 2 = 270
    expect(controller.horizontalMetrics.get().offset).toBe(340)
    expect(controller.metrics.get().offset).toBe(270)

    // Partial offset updates only the requested axis.
    controller.scrollToOffset({ x: 120 })
    app.settle()
    expect(controller.horizontalMetrics.get().offset).toBe(120)
    expect(controller.metrics.get().offset).toBe(270)

    controller.scrollToOffset({ y: 9999 })
    app.settle()
    expect(controller.horizontalMetrics.get().offset).toBe(120)
    expect(controller.metrics.get().offset).toBe(800 - 100)

    // Invalid inputs throw RangeError.
    expect(() => controller.scrollToRect({ x: Number.NaN, y: 0, width: 10, height: 10 })).toThrow(RangeError)
    expect(() => controller.scrollToRect({ x: 0, y: 0, width: -5, height: 10 })).toThrow(RangeError)
    expect(() => controller.scrollToOffset({ x: Number.POSITIVE_INFINITY })).toThrow(RangeError)

    // 2. LazyList (two-axis)
    const listController = createScrollController()
    const rows = Array.from({ length: 40 }, (_, i) => i)
    app.scene.update(() => LazyList({
      axis: "both", width: 200, height: 100, controller: listController,
      items: rows, itemKey: i => i, estimatedItemHeight: 25,
      renderItem: i => Rect({ width: 500, height: 25, id: `row-${i}` }),
    }))
    app.settle()
    listController.scrollToRect({ x: 150, y: 500, width: 80, height: 25 }, { align: "start" })
    app.settle()
    expect(listController.horizontalMetrics.get().offset).toBe(150)
    expect(listController.metrics.get().offset).toBe(500)

    listController.scrollToOffset({ y: 100 })
    app.settle()
    expect(listController.horizontalMetrics.get().offset).toBe(150)
    expect(listController.metrics.get().offset).toBe(100)

    // 3. Custom defineLayoutProtocol using resolveViewportWindow (zero extra request handling needed)
    const customController = createScrollController()
    let prepares = 0
    const customLayout = defineLayoutProtocol({
      viewport: {
        prepare(viewport) {
          prepares++
          return resolveViewportWindow(viewport, { extent: { width: 2000, height: 1000 }, overscan: 60 })
        },
      },
      measure(_width, [layer], _viewport, window) {
        const box = layer.measure(window!.coverage.width)
        return {
          window: window!,
          origin: window!.coverage,
          place(_, placeChild) {
            placeChild(box, { x: 0, y: 0, height: window!.coverage.height })
          },
        }
      },
    })
    app.scene.update(() => ScrollView({
      axis: "both", width: 200, height: 100, controller: customController, layout: customLayout,
      children: Rect({ width: 100, height: 100 }),
    }))
    app.settle()
    expect(prepares).toBe(1)

    const beforeRect = app.frames.length
    customController.scrollToRect({ x: 900, y: 400, width: 100, height: 50 }, { align: "end" })
    app.settle()
    expect(app.frames.slice(beforeRect).reduce((n, f) => n + f.layoutPasses, 0)).toBe(1)
    // endX = 900 + 100 - 200 = 800, endY = 400 + 50 - 100 = 350
    expect(customController.horizontalMetrics.get().offset).toBe(800)
    expect(customController.metrics.get().offset).toBe(350)

    customController.scrollToOffset({ x: 250, y: 50 })
    app.settle()
    expect(customController.horizontalMetrics.get().offset).toBe(250)
    expect(customController.metrics.get().offset).toBe(50)
  } finally {
    app.scene.dispose()
  }
})

test("createLinearScale and interval helpers project, pan, and zoom consistently across normal and inverted axes", () => {
  const xScale = createLinearScale([10, 30], [0, 200])
  expect(xScale.pixelsPerUnit).toBe(10)
  expect(xScale.unitsPerPixel).toBe(0.1)
  expect(xScale.toRange(15)).toBeCloseTo(50, 8)
  expect(xScale.toDomain(50)).toBeCloseTo(15, 8)
  expect(xScale.spanToRange(2)).toBeCloseTo(20, 8)
  expect(xScale.spanToDomain(20)).toBeCloseTo(2, 8)

  // Dragging content +20px right moves visible domain left by 2 units, preserving span when clamped.
  expect(xScale.panBy(20)).toEqual([8, 28])
  expect(xScale.panBy(500, [0, 100])).toEqual([0, 20])
  expect(xScale.panBy(-5000, [0, 100])).toEqual([80, 100])

  // Zooming 2x at pixel 50 (data value 15) keeps data value 15 pinned at pixel 50.
  const zoomed = xScale.zoomAt(2, 50, { bounds: [0, 100], minSpan: 2 })
  expect(zoomed[1] - zoomed[0]).toBeCloseTo(10, 8)
  const zoomedScale = createLinearScale(zoomed, [0, 200])
  expect(zoomedScale.toRange(15)).toBeCloseTo(50, 8)

  // minSpan & maxSpan & bounds clamping.
  expect(xScale.zoomAt(100, 100, { minSpan: 4 })).toEqual([18, 22])
  expect(xScale.zoomAt(0.01, 100, { bounds: [0, 50], maxSpan: 40 })).toEqual([0, 40])
  expect(xScale.zoomAt(0.01, 100, { bounds: [0, 30] })).toEqual([0, 30])

  // Inverted Y-up axis ([0, 100] -> [200, 0]): dragging +20px down shifts domain up by +10.
  const yScale = createLinearScale([0, 100], [200, 0])
  expect(yScale.toRange(0)).toBe(200)
  expect(yScale.toRange(100)).toBe(0)
  expect(yScale.toDomain(100)).toBe(50)
  expect(yScale.panBy(20)).toEqual([10, 110])
  const zoomedY = yScale.zoomAt(2, 150) // data value 25 at pixel 150
  expect(createLinearScale(zoomedY, [200, 0]).toRange(25)).toBeCloseTo(150, 8)

  // Pure interval helpers & degenerate / invalid cases.
  expect(clampInterval([-5, 15], [0, 100])).toEqual([0, 20])
  expect(clampInterval([-10, 200], [0, 100])).toEqual([0, 100])
  expect(panInterval([10, 30], -20, [0, 100])).toEqual([0, 20])
  expect(zoomInterval([0, 100], 2, 25)).toEqual([12.5, 62.5])

  const flat = createLinearScale([5, 5], [10, 100])
  expect(flat.toRange(10)).toBe(10)
  expect(flat.pixelsPerUnit).toBe(0)
  expect(flat.zoomAt(2, 50)).toEqual([5, 5])

  expect(() => createLinearScale([Number.NaN, 10], [0, 100])).toThrow(RangeError)
  expect(() => xScale.zoomAt(0, 50)).toThrow(RangeError)
  expect(() => xScale.zoomAt(-2, 50)).toThrow(RangeError)
})
