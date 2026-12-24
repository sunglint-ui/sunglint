import { expect, test } from "bun:test"
import {
  Col, Rect, Row, Show, TitleBar, WindowControlsSpace, WindowDragRegion, createAnimatedValue, createRenderEffect,
  createSignal, signal, useSafeArea,
  type Bounds, type Child, type SafeAreaInsets,
} from "../src"
import {
  SafeAreaContext, WindowControlsAlignmentContext, createSafeArea, createScene,
  emptySafeArea, sameSafeArea, type WindowControlsAlignmentHost,
} from "../src/host"
import { focusInput, noResources, noop } from "./harness"


/** Mount a view and report the window drag regions, which follow the laid-out bounds of marked Rects. */
function fixture(view: () => Child) {
  let pending: ((now: number) => void) | undefined
  let time = 0
  let regions: readonly Bounds[] = []
  const scene = createScene({
    viewport: () => ({ width: 400, height: 300, scale: 1 }),
    requestFrame(callback) {
      pending = callback
      return () => { if (pending === callback) pending = undefined }
    },
    ...noResources,
    connectInput: interaction => ({ ...focusInput(interaction), pointer: { reconcile: noop, dispose: noop } }),
    onWindowDragRegions(next) { regions = next },
    onError(error) { throw error },
  })
  scene.update(view)
  const frame = () => {
    const callback = pending
    pending = undefined
    callback?.(time += 16)
  }
  frame()
  return {
    frame,
    get regions() { return regions },
    dispose: () => scene.dispose(),
  }
}

const macOS: SafeAreaInsets = {
  top: 32, right: 0, bottom: 0, left: 0,
  titleBar: { height: 32, left: 78, right: 0 },
  controls: { x: 20, y: 9, width: 58, height: 14 },
}

const windows: SafeAreaInsets = {
  top: 32, right: 0, bottom: 0, left: 0,
  titleBar: { height: 32, left: 0, right: 138 },
  controls: { x: 262, y: 0, width: 138, height: 32 },
}

function createAlignmentSpy() {
  const centers = new Map<object, number>()
  const history: (number | undefined)[] = []
  let current: number | undefined
  const host: WindowControlsAlignmentHost = {
    setControlsCenterY(owner, centerY) {
      if (centerY !== undefined) centers.set(owner, centerY)
      else centers.delete(owner)
      const next = centers.values().next().value
      if (next !== current) {
        current = next
        history.push(next)
      }
    },
  }
  return {
    host,
    history,
    get current() { return current },
  }
}

test("a safe area defaults to zero without a provider", () => {
  let seen: SafeAreaInsets | undefined
  function Probe() {
    seen = useSafeArea()()
    return Rect({ grow: 1, windowDragRegion: true })
  }
  const scene = fixture(() => Probe())
  expect(seen).toBe(emptySafeArea)
  expect(scene.regions).toEqual([{ x: 0, y: 0, width: 400, height: 300 }])
  scene.dispose()
})

test("WindowControlsSpace reserves only the active edge and collapses to nothing on the opposite edge", () => {
  const safeArea = createSafeArea(macOS)
  const scene = fixture(() => SafeAreaContext.Provider({
    value: safeArea,
    get children() {
      return Row({ height: 44, align: "stretch", children: [
        WindowControlsSpace({ side: "left", spacing: 8 }),
        Rect({ width: 40 }),
        WindowDragRegion({}),
        WindowControlsSpace({ side: "right", spacing: 8 }),
      ] })
    },
  }))
  // On macOS, left reserves 78 + 8 = 86 and right collapses completely (no extra drag rect).
  expect(scene.regions).toEqual([
    { x: 0, y: 0, width: 86, height: 44 },
    { x: 126, y: 0, width: 274, height: 44 },
  ])

  // On Windows, left collapses completely so the 40px button starts at x = 0, and right reserves 138 + 8 = 146.
  safeArea.update(windows)
  scene.frame()
  expect(scene.regions).toEqual([
    { x: 40, y: 0, width: 214, height: 44 },
    { x: 254, y: 0, width: 146, height: 44 },
  ])

  // In full screen both collapse and the drag region spans from x = 40 to the right edge.
  safeArea.update(emptySafeArea)
  scene.frame()
  expect(scene.regions).toEqual([
    { x: 40, y: 0, width: 360, height: 44 },
  ])
  scene.dispose()
})

test("WindowControlsSpace automatically centers native controls vertically in both stretch and center rows", () => {
  const safeArea = createSafeArea(macOS)
  const alignment = createAlignmentSpy()
  const [barHeight, setBarHeight] = createSignal(44)
  const [show, setShow] = createSignal(true)

  function App() {
    return Show({
      get when() { return show() },
      fallback: Rect({ grow: 1 }),
      get children() {
        return Row({ get height() { return barHeight() }, align: "center", children: [
          WindowControlsSpace({ side: "left", spacing: 6 }),
          WindowDragRegion({}),
        ] })
      },
    })
  }

  const scene = fixture(() => SafeAreaContext.Provider({
    value: safeArea,
    get children() {
      return WindowControlsAlignmentContext.Provider({
        value: alignment.host,
        get children() { return App() },
      })
    },
  }))
  // Effects run after the layout pass publishes geometry, so a second frame drains any queued update.
  scene.frame()
  expect(alignment.current).toBe(22)

  // Shrinking the row height immediately re-centers the traffic lights to 36 / 2 = 18.
  setBarHeight(36)
  scene.frame()
  scene.frame()
  expect(alignment.current).toBe(18)

  // Unmounting WindowControlsSpace restores the default system position (undefined).
  setShow(false)
  scene.frame()
  expect(alignment.current).toBeUndefined()
  scene.dispose()
})

test("TitleBar supports both children and leading/center/trailing slots and auto-centers macOS traffic lights", () => {
  const safeArea = createSafeArea(macOS)
  const alignment = createAlignmentSpy()
  const [barHeight, setBarHeight] = createSignal(40)

  function StructuredBar() {
    return Col({ grow: 1, children: [
      TitleBar({
        get height() { return barHeight() },
        align: "center",
        get leading() { return Rect({ width: 40, height: 20 }) },
        get center() { return Rect({ width: 80, height: 20 }) },
        get trailing() { return Rect({ width: 50, height: 20 }) },
      }),
      Rect({ grow: 1 }),
    ] })
  }

  const scene = fixture(() => SafeAreaContext.Provider({
    value: safeArea,
    get children() {
      return WindowControlsAlignmentContext.Provider({
        value: alignment.host,
        get children() { return StructuredBar() },
      })
    },
  }))
  scene.frame()
  // Left controls space (78 + 12 = 90), auto drag fill between leading (40) and trailing (50), right edge spacing (12).
  expect(scene.regions).toEqual([
    { x: 0, y: 0, width: 90, height: 40 },
    { x: 130, y: 0, width: 208, height: 40 },
    { x: 388, y: 0, width: 12, height: 40 },
  ])
  expect(alignment.current).toBe(20)

  // Shrinking TitleBar height updates alignment even while safeArea.titleBar.height still holds the previous band.
  safeArea.update({ ...macOS, top: 40, titleBar: { ...macOS.titleBar, height: 40 } })
  setBarHeight(32)
  scene.frame()
  scene.frame()
  expect(alignment.current).toBe(16)

  const byX = (list: readonly Bounds[]) => [...list].sort((a, b) => a.x - b.x)

  // On Windows, TitleBar grows to at least controls.height (32) and reserves the right edge (138 + 12 = 150).
  setBarHeight(28)
  safeArea.update(windows)
  scene.frame()
  expect(byX(scene.regions)).toEqual([
    { x: 0, y: 0, width: 12, height: 32 },
    { x: 52, y: 0, width: 148, height: 32 },
    { x: 250, y: 0, width: 150, height: 32 },
  ])

  // Fullscreen / no controls keeps TitleBar's own height (28) and edge spacing (12).
  safeArea.update(emptySafeArea)
  scene.frame()
  expect(byX(scene.regions)).toEqual([
    { x: 0, y: 0, width: 12, height: 28 },
    { x: 52, y: 0, width: 286, height: 28 },
    { x: 388, y: 0, width: 12, height: 28 },
  ])
  scene.dispose()
})

test("TitleBar backward-compatible children layout reserves controls on macOS and Windows", () => {
  const safeArea = createSafeArea(macOS)
  const scene = fixture(() => SafeAreaContext.Provider({
    value: safeArea,
    get children() {
      return Col({ grow: 1, children: [
        TitleBar({ height: 28, alignControls: false, get children() { return [Rect({ width: 40 }), WindowDragRegion({})] } }),
        Rect({ grow: 1 }),
      ] })
    },
  }))
  expect(scene.regions).toEqual([
    { x: 0, y: 0, width: 90, height: 32 },
    { x: 130, y: 0, width: 258, height: 32 },
    { x: 388, y: 0, width: 12, height: 32 },
  ])
  scene.dispose()
})

test("TitleBar samples animated safe-area reservations with the content layout", () => {
  const native = createSafeArea(macOS)
  const alignment = createAlignmentSpy()
  const progress = createAnimatedValue(0)
  const sidebarWidth = { source: progress, map: (value: number) => 160 * value }
  const trailingInset = signal(24)
  const scene = fixture(() => SafeAreaContext.Provider({
    value: native,
    get children() {
      return WindowControlsAlignmentContext.Provider({
        value: alignment.host,
        get children() {
          return Col({ grow: 1, children: [
            TitleBar({ height: 40, safeArea: { left: sidebarWidth, right: trailingInset },
              get leading() { return Rect({ width: 40 }) },
              get trailing() { return Rect({ width: 50 }) },
            }),
            Row({ height: 24, align: "stretch", children: [Rect({ width: sidebarWidth }), WindowDragRegion()] }),
          ] })
        },
      })
    },
  }))
  function expectLayout(sidebar: number, left: number, right: number) {
    expect(scene.regions).toEqual([
      { x: 0, y: 0, width: left, height: 40 },
      { x: left + 40, y: 0, width: 400 - left - right - 90, height: 40 },
      { x: 400 - right, y: 0, width: right, height: 40 },
      { x: sidebar, y: 40, width: 400 - sidebar, height: 24 },
    ])
  }
  try {
    expectLayout(0, 90, 36)
    progress.animateTo(1, { durationMs: 64, easing: "linear" })
    scene.frame()
    scene.frame()
    expectLayout(40, 90, 36)
    scene.frame()
    expectLayout(80, 92, 36)
    expect(native.get().titleBar.left).toBe(78)
    expect(alignment.current).toBe(20)

    native.update(emptySafeArea)
    trailingInset.set(28)
    scene.frame()
    expectLayout(120, 132, 40)
    expect(alignment.current).toBeUndefined()
  } finally {
    scene.dispose()
  }
})

test("createSafeArea notifies only when the insets change", () => {
  const safeArea = createSafeArea()
  let reads = 0
  function Probe() {
    const insets = useSafeArea()
    createRenderEffect(() => { insets(); reads++ })
    return Rect({ grow: 1 })
  }
  const scene = fixture(() => SafeAreaContext.Provider({ value: safeArea, get children() { return Probe() } }))
  expect(reads).toBe(1)
  safeArea.update({ ...emptySafeArea, titleBar: { ...emptySafeArea.titleBar } })
  scene.frame()
  expect(reads).toBe(1)
  safeArea.update(macOS)
  scene.frame()
  expect(reads).toBe(2)
  safeArea.update({ ...macOS, controls: { ...macOS.controls! } })
  scene.frame()
  expect(reads).toBe(2)
  expect(sameSafeArea(macOS, { ...macOS, controls: { ...macOS.controls!, x: 21 } })).toBe(false)
  scene.dispose()
})
