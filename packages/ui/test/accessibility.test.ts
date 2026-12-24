import { expect, jest, spyOn, test } from "bun:test"
import { Col, For, Overlay, Rect, Row, ScrollView, Show, Layers, createFocusHandle, createScrollController, createSignal, signal, type Bounds, type PointerInputEvent } from "../src"
import {
  Observation, PointerSession, SceneFocus, createComponent, createScene, readPointerState,
  type AccessibilityNode, type FocusConnection, type FrameStats, type SceneInteraction, type SceneOptions,
} from "../src/host"
import { createHostNode } from "../src/runtime/tree-nodes"
import { noText, noop, random, unexpected } from "./harness"

const text = noText

function fixture(accessibility?: SceneOptions["accessibility"]) {
  let pending: ((now: number) => void) | undefined
  let time = 0
  let presents = 0
  let snapshot: readonly AccessibilityNode[] = []
  let publications = 0
  const announcements: { message: string; politeness: string }[] = []
  let dragRegions: readonly Bounds[] = []
  let dragUpdates = 0
  let dragViewport: { width: number; height: number; scale: number } | undefined
  let stats: FrameStats | undefined
  let sceneInteraction!: SceneInteraction
  let focus!: SceneFocus
  let pointer!: PointerSession
  const pointerReconciles: boolean[] = []
  const viewport = { width: 120, height: 120, scale: 1 }
  const options: SceneOptions = {
    viewport: () => viewport,
    requestFrame(callback) {
      pending = callback
      return () => { if (pending === callback) pending = undefined }
    },
    text,
    lineTextures: { emitText: unexpected, emitTextLine: unexpected, emitParagraph: unexpected, prune: noop, dispose: noop },
    imageTextures: { image: unexpected, svg: unexpected, prune: noop, dispose: noop },
    presenter: {
      render() {
        presents++
        return { orderWrites: 0, instanceWrites: 0, rectWrites: 0, anchorWrites: 0, textureUploads: 0, drawCalls: 0 }
      },
      dispose: noop,
    },
    connectInput(interaction) {
      sceneInteraction = interaction
      focus = new SceneFocus({ isFocused: () => true, focus: noop, blur: noop }, interaction)
      pointer = new PointerSession(interaction, {
        contains: ({ x, y }) => x >= 0 && y >= 0 && x < viewport.width && y < viewport.height,
      })
      return {
        focus,
        pointer: {
          reconcile(hitTestChanged) { pointerReconciles.push(hitTestChanged) },
          removeTarget: target => pointer.removeTarget(target),
          dispose: () => pointer.dispose(),
        },
        openLink: noop,
        viewHost: (node, bounds) => ({ text, clientBounds: bounds, isFocused: () => true,
          registerFocus: target => focus.register(node, target) }),
      }
    },
    accessibility,
    onAccessibility(nodes) { snapshot = nodes; publications++ },
    onAnnounce(message, politeness) { announcements.push({ message, politeness }) },
    onWindowDragRegions(regions, size, scale) {
      dragRegions = regions
      dragViewport = { ...size, scale }
      dragUpdates++
    },
    onFrame(frame) { stats = frame },
    onError(error) { throw error },
  }
  return {
    scene: createScene(options),
    viewport,
    get nodes() { return snapshot },
    get publications() { return publications },
    get announcements() { return announcements },
    get frameRequested() { return pending !== undefined },
    get dragRegions() { return dragRegions },
    get dragUpdates() { return dragUpdates },
    get dragViewport() { return dragViewport },
    get presents() { return presents },
    get stats() { return stats },
    get interaction() { return sceneInteraction },
    get focus() { return focus },
    get pointerReconciles() { return pointerReconciles },
    clickAt(x: number, y: number): boolean {
      const point = { x, y }
      const handled = pointer.down({ pointerId: 1, point, state: readPointerState({ buttons: 1 }) }, 0)
      if (handled) pointer.up({ pointerId: 1, point, state: readPointerState({}) }, 0)
      return handled
    },
    frame() {
      const callback = pending
      pending = undefined
      callback?.(time += 16)
    },
  }
}

test("window drag regions follow the visible layout and yield pointer-down to overlays", () => {
  const [offset, setOffset] = createSignal(0)
  const [hudOpen, setHudOpen] = createSignal(false)
  const [menuOpen, setMenuOpen] = createSignal(false)
  const app = fixture()
  app.scene.update(() => Col({ children: [
    Row({ height: 30, children: [
      ScrollView({ width: 80, height: 30, get offset() { return offset() }, children: [
        Rect({ height: 20 }), Rect({ height: 20, windowDragRegion: true }), Rect({ height: 20 }),
      ] }),
      Rect({ width: 40, height: 30, onClick: noop }),
    ] }),
    Overlay({ get open() { return hudOpen() }, placement: { kind: "absolute", x: 20, y: 40 }, width: 80, get children() { return Rect({ height: 16 }) } }),
    Overlay({ get open() { return menuOpen() }, placement: { kind: "center" }, width: 80, onDismiss: noop, get children() { return Rect({ height: 16 }) } }),
  ] }))
  app.frame()
  expect(app.dragRegions).toEqual([{ x: 0, y: 20, width: 80, height: 10 }])
  setOffset(15)
  app.frame()
  expect(app.dragRegions).toEqual([{ x: 0, y: 5, width: 80, height: 20 }])
  setHudOpen(true)
  app.frame()
  expect(app.dragRegions).toEqual([{ x: 0, y: 5, width: 80, height: 20 }])
  expect(app.dragUpdates).toBe(2)
  setMenuOpen(true)
  app.frame()
  expect(app.dragRegions).toEqual([])
  expect(app.dragUpdates).toBe(3)
  setMenuOpen(false)
  app.frame()
  expect(app.dragRegions).toEqual([{ x: 0, y: 5, width: 80, height: 20 }])
  expect(app.dragUpdates).toBe(4)
  app.scene.dispose()
})

test("a window drag region follows its inherited hit policy without repainting", () => {
  const app = fixture()
  const policy = signal<"auto" | "none">("auto")
  const bounds = [{ x: 0, y: 0, width: 48, height: 24 }]
  try {
    app.scene.update(() => Col({ pointerEvents: policy, children: Rect({ width: 48, height: 24, windowDragRegion: true }) }))
    app.frame()
    expect(app.dragRegions).toEqual(bounds)
    const presents = app.presents
    for (const mode of ["none", "auto", "none"] as const) {
      policy.set(mode)
      app.frame()
      expect(app.dragRegions).toEqual(mode === "none" ? [] : bounds)
      expect(app.presents).toBe(presents)
    }
  } finally { app.scene.dispose() }
})

test("a fixed window drag region is only sent when its bounds, viewport, or visibility change", () => {
  const app = fixture()
  const [offset, setOffset] = createSignal(0)
  const [present, setPresent] = createSignal(true)
  const [region, setRegion] = createSignal(true)
  const [visibility, setVisibility] = createSignal<"visible" | "hidden">("visible")
  const bounds = [{ x: 0, y: 0, width: 48, height: 24 }]
  try {
    app.scene.update(() => Col({ children: [
      Show({ get when() { return present() }, get children() {
        return Rect({ width: 48, height: 24, get windowDragRegion() { return region() }, get visibility() { return visibility() } })
      } }),
      ScrollView({ height: 60, get offset() { return offset() }, children: Rect({ height: 200 }) }),
    ] }))
    app.frame()
    expect(app.dragRegions).toEqual(bounds)
    expect(app.dragUpdates).toBe(1)

    for (const top of [8, 16, 24]) {
      setOffset(top)
      app.frame()
    }
    expect(app.dragUpdates).toBe(1)

    app.viewport.scale = 2
    app.scene.requestFrame()
    app.frame()
    expect(app.dragUpdates).toBe(2)
    expect(app.dragViewport).toEqual({ width: 120, height: 120, scale: 2 })
    expect(app.dragRegions).toEqual(bounds)

    app.viewport.width = 144
    app.scene.requestFrame()
    app.frame()
    expect(app.dragUpdates).toBe(3)
    expect(app.dragViewport).toEqual({ width: 144, height: 120, scale: 2 })
    expect(app.dragRegions).toEqual(bounds)

    setVisibility("hidden")
    app.frame()
    expect(app.dragRegions).toEqual([])
    expect(app.dragUpdates).toBe(4)
    setVisibility("visible")
    app.frame()
    expect(app.dragRegions).toEqual(bounds)
    expect(app.dragUpdates).toBe(5)

    const presents = app.presents
    setRegion(false)
    app.frame()
    expect(app.dragRegions).toEqual([])
    expect(app.dragUpdates).toBe(6)
    setRegion(true)
    app.frame()
    expect(app.dragRegions).toEqual(bounds)
    expect(app.dragUpdates).toBe(7)
    expect(app.presents).toBe(presents)

    setPresent(false)
    app.frame()
    expect(app.dragRegions).toEqual([])
    expect(app.dragUpdates).toBe(8)
  } finally { app.scene.dispose() }
})

test("accessibility state and actions use stable IDs without presenting a new frame", () => {
  const checked = signal(false)
  const disabled = signal(false)
  const app = fixture()
  app.scene.update(() => Rect({ height: 20, accessibility: () => ({
    role: "switch", label: "Capture", checked: checked.get(), disabled: disabled.get(),
    onPress: () => checked.set(!checked.get()),
  }) }))
  app.frame()
  const id = app.nodes[0].id
  expect(app.nodes[0]).toMatchObject({ id, checked: false, pressable: true })
  expect(app.scene.performAccessibility({ id, action: "press" })).toBe(true)
  app.frame()
  expect(app.nodes[0]).toMatchObject({ id, checked: true })
  expect(app.presents).toBe(1)

  disabled.set(true)
  expect(app.scene.performAccessibility({ id, action: "press" })).toBe(false)
  app.frame()
  expect(app.nodes[0]).toMatchObject({ id, disabled: true, pressable: false })
  expect(app.presents).toBe(1)
  app.scene.dispose()
  expect(app.nodes).toEqual([])
})

test("requesting deferred accessibility publishes the current scene without presenting it again", () => {
  const app = fixture({ deferUntilRequested: true, updateIntervalMs: 1_000 })
  const [offset, setOffset] = createSignal(0)
  const label = signal("Before")
  let descriptions = 0
  try {
    app.scene.update(() => ScrollView({ height: 40, get offset() { return offset() }, children: [
      Rect({ height: 20 }),
      Rect({ height: 20, accessibility() {
        descriptions++
        return { role: "button", label: label.get() }
      } }),
      Rect({ height: 40 }),
    ] }))
    app.frame()
    setOffset(5)
    label.set("After")
    app.frame()
    const presents = app.presents
    expect(app.publications).toBe(0)
    expect(descriptions).toBe(0)

    app.scene.requestAccessibility()
    app.frame()
    expect(app.nodes[0]).toMatchObject({ label: "After", bounds: { y: 15 } })
    expect(app.publications).toBe(1)
    expect(descriptions).toBe(1)
    expect(app.presents).toBe(presents)

    app.scene.requestAccessibility()
    app.frame()
    expect(app.publications).toBe(1)
    expect(descriptions).toBe(1)
  } finally { app.scene.dispose() }
})

test("accessibility coalesces semantic and geometry changes for one second and cancels pending updates when hidden", () => {
  jest.useFakeTimers()
  let clock = 0
  const now = spyOn(performance, "now").mockImplementation(() => clock)
  const advance = (ms: number) => {
    clock += ms
    jest.advanceTimersByTime(ms)
  }
  const app = fixture({ updateIntervalMs: 1_000 })
  const [offset, setOffset] = createSignal(0)
  const checked = signal(false)
  const [height, setHeight] = createSignal(20)
  let descriptions = 0
  try {
    app.scene.update(() => ScrollView({ height: 30, get offset() { return offset() }, children: [
      Rect({ get height() { return height() }, accessibility() {
        descriptions++
        return { role: "switch", label: "Capture", checked: checked.get(), onPress: noop }
      } }),
      Rect({ height: 80 }),
    ] }))
    app.frame()
    const id = app.nodes[0].id
    advance(100)
    setOffset(4)
    app.frame()
    advance(400)
    setOffset(8)
    setHeight(24)
    checked.set(true)
    app.frame()
    advance(499)
    expect(app.frameRequested).toBe(false)
    expect(app.publications).toBe(1)
    expect(descriptions).toBe(1)
    expect(app.nodes[0]).toMatchObject({ checked: false, bounds: { height: 20 } })

    const presents = app.presents
    advance(1)
    expect(app.frameRequested).toBe(true)
    app.frame()
    expect(app.nodes[0]).toMatchObject({ id, checked: true, bounds: { height: 16 } })
    expect(app.publications).toBe(2)
    expect(descriptions).toBe(2)
    expect(app.presents).toBe(presents)

    advance(100)
    checked.set(false)
    app.frame()
    expect(descriptions).toBe(2)
    app.viewport.width = 0
    app.scene.requestFrame()
    app.frame()
    expect(app.nodes).toEqual([])
    expect(app.publications).toBe(3)

    // Restoring the canvas publishes immediately and discards the old timer.
    app.viewport.width = 120
    app.scene.requestFrame()
    app.frame()
    expect(app.nodes[0]).toMatchObject({ id, checked: false })
    advance(1_000)
    expect(app.frameRequested).toBe(false)
    expect(app.publications).toBe(4)
  } finally {
    app.scene.dispose()
    now.mockRestore()
    jest.useRealTimers()
  }
})

/** Two focusable fields in a scroll view, on a clock that also runs each requested frame. */
function focusFixture() {
  jest.useFakeTimers()
  let clock = 0
  const now = spyOn(performance, "now").mockImplementation(() => clock)
  const app = fixture({ updateIntervalMs: 1_000 })
  const offset = signal(0)
  const values = [signal(0), signal(0)]
  const focus: FocusConnection[] = []
  app.scene.update(() => ScrollView({ height: 60, get offset() { return offset.get() }, children: [
    ...values.map((value, i) => Rect({
      height: 20, accessibility: () => ({ role: "textbox", label: `Field ${i}`, value: value.get(), onSetValue: noop }),
      connect(host) { return focus[i] = host.registerFocus({ setFocused: noop }) },
    })),
    Rect({ height: 200 }),
  ] }))
  app.frame()
  return {
    app, offset, values, focus,
    advance(ms: number) {
      clock += ms
      jest.advanceTimersByTime(ms)
      app.frame()
    },
    /** What an assistive technology reads: the focused field, both values and the scroll position. */
    get heard() {
      return {
        focused: app.nodes.findIndex(node => node.focused), values: app.nodes.map(node => node.value), offset: 20 - app.nodes[1].bounds.y,
      }
    },
    dispose() {
      app.scene.dispose()
      now.mockRestore()
      jest.useRealTimers()
    },
  }
}

test("focus moves and focused value changes are published at once while other changes wait for the interval", () => {
  const scene = focusFixture()
  const { app, offset, values, focus, advance } = scene
  try {
    advance(200)
    focus[0].focus()
    advance(0)
    expect(scene.heard).toEqual({ focused: 0, values: [0, 0], offset: 0 })

    advance(100)
    values[0].set(1)
    advance(0)
    expect(scene.heard.values).toEqual([1, 0])
    expect(app.publications).toBe(3)

    // The other field's value and a scroll wait out the second since the last update.
    values[1].set(5)
    offset.set(4)
    advance(999)
    expect(scene.heard).toEqual({ focused: 0, values: [1, 0], offset: 0 })
    advance(1)
    expect(scene.heard).toEqual({ focused: 0, values: [1, 5], offset: 4 })
    expect(app.publications).toBe(4)

    // A change that is already waiting does not hold back focus, and goes out with it.
    values[1].set(6)
    advance(300)
    expect(app.publications).toBe(4)
    focus[1].focus()
    advance(0)
    expect(scene.heard).toEqual({ focused: 1, values: [1, 6], offset: 4 })
    expect(app.publications).toBe(5)
    advance(2_000)
    expect(app.publications).toBe(5)
  } finally { scene.dispose() }
})

test("a focused value that changes every frame is published ten times a second", () => {
  const scene = focusFixture()
  try {
    scene.focus[0].focus()
    scene.advance(1_000)
    const before = scene.app.publications
    for (let i = 1; i <= 125; i++) {
      scene.values[0].set(i)
      scene.advance(8)
    }
    expect(scene.app.publications - before).toBeLessThanOrEqual(11)
    scene.advance(100)
    expect(scene.heard.values).toEqual([125, 0])
  } finally { scene.dispose() }
})

test("published accessibility follows the focus and general deadlines for any order of changes", () => {
  for (let seed = 1; seed <= 40; seed++) {
    const next = random(seed), pick = (count: number) => Math.floor(next() * count)
    const scene = focusFixture()
    const state = { focused: -1, values: [0, 0], offset: 0 }
    // The model: one time of the last update, and whether focus or anything else changed since.
    let clock = 0, last = 0, focusDirty = false, dirty = false, heard = structuredClone(state)
    try {
      for (let step = 0; step < 120; step++) {
        const change = pick(4)
        if (change === 0) {
          const target = pick(2)
          if (target !== state.focused) focusDirty = true
          state.focused = target
          scene.focus[target].focus()
        } else if (change === 1 || change === 2) {
          const field = pick(2)
          scene.values[field].set(++state.values[field])
          // Until an update reads the new focus, the previous field still counts as focused. Focus is dirty either way.
          if (field === state.focused) focusDirty = true
          else dirty = true
        } else {
          state.offset = (state.offset + 1 + pick(5)) % 15
          scene.offset.set(state.offset)
          dirty = true
        }
        for (const ms of [0, ...Array<number>(pick(8)).fill(1 + pick(next() < 0.2 ? 400 : 30))]) {
          scene.advance(ms)
          clock += ms
          if ((focusDirty && clock >= last + 100) || (dirty && clock >= last + 1_000)) {
            last = clock
            focusDirty = dirty = false
            heard = structuredClone(state)
          }
          expect({ seed, step, clock, ...scene.heard }).toEqual({ seed, step, clock, ...heard })
        }
      }
    } finally { scene.dispose() }
  }
})

test("pointer activation checks current bounds while a mirror snapshot is pending", () => {
  jest.useFakeTimers()
  const app = fixture({ updateIntervalMs: 1_000 })
  const offset = signal(0)
  let presses = 0
  try {
    app.scene.update(() => ScrollView({ height: 60, get offset() { return offset.get() }, children: [
      Rect({ height: 20 }),
      Rect({ height: 20, accessibility: { role: "button", label: "Open", onPress: () => { presses++ } } }),
      Rect({ height: 80 }),
    ] }))
    app.frame()
    const id = app.nodes[0].id
    offset.set(20)
    app.frame()
    expect(app.nodes[0].bounds.y).toBe(20)
    expect(app.scene.performAccessibility({ id, action: "press", point: { x: 10, y: 30 } })).toBe(false)
    expect(app.scene.performAccessibility({ id, action: "press", point: { x: 10, y: 10 } })).toBe(true)
    expect(app.scene.performAccessibility({ id, action: "press" })).toBe(true)
    expect(presses).toBe(2)
  } finally {
    app.scene.dispose()
    jest.useRealTimers()
  }
})

test("accessibility compares snapshot fields independently of description property order", () => {
  const app = fixture()
  const reorder = signal(false)
  try {
    app.scene.update(() => Rect({ height: 20, accessibility: () => reorder.get()
      ? { label: "Capture", checked: false, role: "switch" }
      : { role: "switch", label: "Capture", checked: false } }))
    app.frame()
    reorder.set(true)
    app.frame()
    expect(app.publications).toBe(1)
  } finally { app.scene.dispose() }
})

test("accessibility follows scroll clips, modals, and window visibility", () => {
  const [offset, setOffset] = createSignal(0)
  const [open, setOpen] = createSignal(false)
  const app = fixture()
  let presses = 0
  const button = (label: string) => Rect({
    height: 20, accessibility: { role: "button", label, onPress: () => { presses++ } },
  })
  app.scene.update(() => Col({ children: [
    ScrollView({ height: 30, get offset() { return offset() }, children: [button("First"), button("Second"), button("Third")] }),
    Overlay({ get open() { return open() }, modal: true, placement: { kind: "center" }, width: 100, get children() { return button("Dialog") } }),
  ] }))
  app.frame()
  expect(app.nodes.map(node => [node.label, node.bounds.height])).toEqual([["First", 20], ["Second", 10]])
  const [first, second] = app.nodes

  setOffset(30)
  app.frame()
  expect(app.nodes.map(node => [node.label, node.bounds.height])).toEqual([["Second", 10], ["Third", 20]])
  expect(app.nodes[0].id).toBe(second.id)
  expect(app.scene.performAccessibility({ id: first.id, action: "press" })).toBe(false)
  setOpen(true)
  app.frame()
  expect(app.nodes.map(node => node.label)).toEqual(["Dialog"])
  expect(app.scene.performAccessibility({ id: second.id, action: "press" })).toBe(false)
  expect(app.scene.performAccessibility({ id: app.nodes[0].id, action: "press" })).toBe(true)
  expect(presses).toBe(1)

  setOpen(false)
  setOffset(0)
  app.frame()
  expect(app.nodes[0].id).toBe(first.id)
  app.viewport.width = 0
  app.scene.requestFrame()
  app.frame()
  expect(app.nodes).toEqual([])
  app.scene.dispose()
})

test("exit transitions release focus and accessibility before the subtree is unmounted", () => {
  const app = fixture()
  const [open, setOpen] = createSignal(true)
  const focused: boolean[] = []
  let disconnected = 0
  function Content() {
    return Show({ get when() { return open() }, get children() {
      return Rect({ height: 20,
        transition: { exit: { translateX: 120 }, animation: { durationMs: 100 } },
        accessibility: { role: "button", label: "Details", onPress: noop },
        connect(host) {
          const focus = host.registerFocus({ setFocused: value => focused.push(value) })
          return { dispose() { disconnected++; focus.dispose() } }
        },
      })
    } })
  }
  try {
    app.scene.update(() => createComponent(Content, {}))
    app.frame()
    const id = app.nodes[0].id
    expect(app.scene.performAccessibility({ id, action: "focus" })).toBe(true)
    expect(focused.at(-1)).toBe(true)
    setOpen(false)
    app.frame()
    expect(disconnected).toBe(1)
    expect(focused.at(-1)).toBe(false)
    expect(app.nodes).toHaveLength(0)
    expect(app.scene.performAccessibility({ id, action: "press" })).toBe(false)
    expect(app.stats!.activeAnimations).toBe(1)
  } finally {
    app.scene.dispose()
  }
})

test("scrollTo reveals an offscreen layout target and reuses recorded draws", () => {
  const scroll = createScrollController()
  const [offset, setOffset] = createSignal(0)
  const app = fixture()
  scroll.scrollTo("target")
  app.scene.update(() => ScrollView({ height: 60, gap: 10, get offset() { return offset() }, onScroll: setOffset, controller: scroll, children: [
    Rect({ height: 20 }), Rect({ height: 20 }), Rect({ height: 20 }),
    Col({ id: "target", children: Rect({ height: 20, draw: noop, accessibility: { role: "text", label: "Target" } }) }),
    Rect({ height: 20 }), Rect({ height: 20 }),
  ] }))
  app.frame()
  expect(offset()).toBe(50)
  expect(app.nodes[0].bounds).toMatchObject({ y: 40, height: 20 })
  expect(app.stats?.drawCallbacks).toBe(1)

  for (const [align, top] of [["start", 90], ["center", 70], ["end", 50]] as const) {
    scroll.scrollTo("target", { align })
    app.frame()
    expect(offset()).toBe(top)
    expect(app.nodes[0].bounds).toMatchObject({ y: 90 - top, height: 20 })
    expect(app.stats).toMatchObject({ layoutPasses: 0, drawCallbacks: 0 })
  }

  const presents = app.presents
  scroll.scrollTo("target")
  app.frame()
  scroll.scrollTo("missing")
  app.frame()
  expect(offset()).toBe(50)
  expect(app.presents).toBe(presents)
  app.scene.dispose()
})

test("scrollTo uses the new layout when IDs change and keyed targets move", () => {
  const scroll = createScrollController()
  const [offset, setOffset] = createSignal(0)
  const [id, setId] = createSignal("old")
  const app = fixture()
  const target = { height: 20 }
  const filler = { height: 40 }
  const tail = { height: 80 }
  const [rows, setRows] = createSignal([target, filler, tail])
  app.scene.update(() => ScrollView({ height: 30, get offset() { return offset() }, onScroll: setOffset, controller: scroll, children: For({
    get each() { return rows() },
    children: row => row === target
      ? Rect({ height: row.height, get id() { return id() }, accessibility: { role: "text", label: "Target" } })
      : Rect({ height: row.height }),
  }) }))
  app.frame()
  const accessibilityId = app.nodes[0].id
  scroll.scrollTo("new", { align: "start" })
  setId("new")
  setRows([filler, target, tail])
  app.frame()
  expect(offset()).toBe(40)
  expect(app.nodes[0]).toMatchObject({ id: accessibilityId, bounds: { y: 0, height: 20 } })

  setOffset(0)
  setId("renamed")
  scroll.scrollTo("renamed")
  app.frame()
  expect(offset()).toBe(30)
  app.scene.dispose()
})

test("nested ScrollViews scope IDs and account for reactive content translations", () => {
  const outer = createScrollController()
  const inner = createScrollController()
  const [outerOffset, setOuterOffset] = createSignal(20)
  const [innerOffset, setInnerOffset] = createSignal(0)
  const translation = signal(0)
  const app = fixture()
  app.scene.update(() => ScrollView({ height: 60, controller: outer, get offset() { return outerOffset() }, onScroll: setOuterOffset, children: [
    Rect({ height: 70, id: "shared" }),
    ScrollView({ height: 30, id: "inner", controller: inner, get offset() { return innerOffset() }, onScroll: setInnerOffset, children: [
      Rect({ height: 50 }),
      Col({ contentOffset: () => ({ x: 0, y: translation.get() }), children: [
        Rect({ height: 20, id: "shared", accessibility: { role: "text", label: "Inner target" } }),
        Rect({ height: 50, id: "inner-only" }),
      ] }),
    ] }),
    Rect({ height: 60 }),
  ] }))
  app.frame()
  outer.scrollTo("shared", { align: "start" })
  app.frame()
  expect(outerOffset()).toBe(0)

  translation.set(5)
  outer.scrollTo("inner", { align: "start" })
  inner.scrollTo("shared", { align: "start" })
  app.frame()
  expect(outerOffset()).toBe(70)
  expect(innerOffset()).toBe(55)
  expect(app.nodes[0]).toMatchObject({ label: "Inner target", bounds: { y: 0, height: 20 } })

  outer.scrollTo("inner-only")
  app.frame()
  expect(outerOffset()).toBe(70)
  app.scene.dispose()
})

test("scrollTo resolves a rotated descendant in the scroll viewport's local coordinates", () => {
  const app = fixture()
  const scroll = createScrollController()
  try {
    app.scene.update(() => ScrollView({ width: 80, height: 30, controller: scroll, children: [
      Rect({ height: 100 }),
      Col({ width: 40, height: 20, transition: {
        enter: { translateX: 40, translateY: 20, rotation: Math.PI / 2 },
        origin: { x: 0, y: 0 }, appear: true, animation: { delayMs: 500, durationMs: 100 },
      }, children: Rect({ id: "target", width: 40, height: 20,
        accessibility: { role: "button", label: "Target", onPress: noop },
      }) }),
      Rect({ height: 200 }),
    ] }))
    app.frame()
    scroll.scrollTo("target", { align: "end" })
    app.frame()
    expect(scroll.metrics.get().offset).toBeCloseTo(130)
    expect(app.nodes[0].bounds.x).toBeCloseTo(20)
    expect(app.nodes[0].bounds.y).toBeCloseTo(0)
    expect(app.nodes[0].bounds.height).toBeCloseTo(30)
  } finally {
    app.scene.dispose()
  }
})

test("a queued request scrolls a newly laid out overlay", () => {
  const [open, setOpen] = createSignal(false)
  const scroll = createScrollController()
  const [offset, setOffset] = createSignal(0)
  const app = fixture()
  app.scene.update(() => Overlay({ get open() { return open() }, width: 100, placement: { kind: "center" }, get children() {
    return ScrollView({ height: 40, controller: scroll, get offset() { return offset() }, onScroll: setOffset, children: [
      Rect({ height: 100 }),
      Rect({ height: 20, id: 0, accessibility: { role: "text", label: "Overlay target" } }),
      Rect({ height: 40 }),
    ] })
  } }))
  app.frame()
  scroll.scrollTo(0, { align: "start" })
  setOpen(true)
  app.frame()
  expect(offset()).toBe(100)
  expect(app.nodes[0]).toMatchObject({ label: "Overlay target", bounds: { y: 40, height: 20 } })
  app.scene.dispose()
})

test("an overlay that fills the viewport height stretches its growing children", () => {
  const app = fixture()
  const label = (name: string, height: number) => Rect({ height, accessibility: { role: "text", label: name } })
  app.scene.update(() => Col({ children: [
    Overlay({ open: true, placement: { kind: "point", x: 1e9, y: 0 }, margin: 0, width: 40, fill: "height", get children() {
      return Col({ grow: 1, children: [label("Header", 10), Col({ grow: 1 }), label("Footer", 10)] })
    } }),
  ] }))
  app.frame()
  const bounds = (name: string) => app.nodes.find(node => node.label === name)!.bounds
  expect(bounds("Header")).toMatchObject({ x: 80, y: 0, width: 40 })
  expect(bounds("Footer")).toMatchObject({ y: 110, height: 10 })
  app.scene.dispose()
})

test("an overlay that fills the viewport width spans it", () => {
  const app = fixture()
  app.scene.update(() => Col({ children: [
    Overlay({ open: true, placement: { kind: "point", x: 0, y: 1e9 }, margin: 0, fill: "width", get children() {
      return Rect({ height: 20, accessibility: { role: "text", label: "Bar" } })
    } }),
  ] }))
  app.frame()
  expect(app.nodes.find(node => node.label === "Bar")!.bounds).toMatchObject({ x: 0, y: 100, width: 120, height: 20 })
  app.scene.dispose()
})

test("zIndex reorders painting and pointer hit-testing without changing logical focus or accessibility order", () => {
  const app = fixture()
  const hits: string[] = []
  const z = signal(1)
  app.scene.update(() => Layers({ width: 100, height: 60, alignment: "topStart", children: [
    Rect({
      width: 60, height: 40, get zIndex() { return z.get() },
      accessibility: { role: "button", label: "Sidebar" },
      interact: t => t.on("pointerdown", () => { hits.push("Sidebar") }),
    }),
    Rect({
      width: 100, height: 60,
      accessibility: { role: "button", label: "Page" },
      interact: t => t.on("pointerdown", () => { hits.push("Page") }),
    }),
  ] }))
  app.frame()
  // Logical JSX order is preserved in accessibility and Tab focus order: Sidebar before Page.
  expect(app.nodes.map(node => node.label)).toEqual(["Sidebar", "Page"])
  expect(app.interaction.focusOrder().map(node => node.spec.kind === "rect" ? (node.spec.props.accessibility as { label?: string })?.label : undefined)).toEqual(["Sidebar", "Page"])
  // Pointer hit-testing follows zIndex paint order: Sidebar (zIndex: 1) wins at (20, 20) even though it comes first in JSX.
  app.clickAt(20, 20)
  expect(hits).toEqual(["Sidebar"])
  const sequence = app.interaction.focusSequence!()
  const snapshot = app.nodes
  z.set(-1)
  app.frame()
  expect(app.interaction.focusSequence!()).toBe(sequence)
  expect(app.nodes).toBe(snapshot)
  app.clickAt(20, 20)
  expect(hits).toEqual(["Sidebar", "Page"])
  app.scene.dispose()
})

test("accessibility snapshots report tree ownership, treeitem role, and hierarchy level changes", () => {
  const app = fixture()
  const level = signal(1)
  app.scene.update(() => Rect({
    height: 48,
    accessibility: () => [
      { key: "tree", role: "tree", label: "Files", bounds: { x: 0, y: 0, width: 120, height: 48 } },
      { key: "src", parentKey: "tree", role: "treeitem", label: "src", level: level.get(), expanded: true, bounds: { x: 0, y: 0, width: 120, height: 24 } },
    ],
  }))
  app.frame()
  const [tree, item] = app.nodes
  expect(tree).toMatchObject({ role: "tree", label: "Files" })
  expect(tree.parentId).toBeUndefined()
  expect(item).toMatchObject({ role: "treeitem", label: "src", level: 1, expanded: true, parentId: tree.id })
  level.set(2)
  app.frame()
  expect(app.nodes[1]).toMatchObject({ role: "treeitem", label: "src", level: 2, expanded: true, parentId: tree.id })
  app.scene.dispose()
})

test("changing only zIndex marks pointer hit-testing changed for stationary hover reconciliation", () => {
  const app = fixture()
  const [z, setZ] = createSignal(1)
  function Stacked() {
    return Layers({ width: 100, height: 60, alignment: "topStart", children: [
      Rect({ width: 60, height: 40, get zIndex() { return z() }, onPointerEnter: noop }),
      Rect({ width: 100, height: 60, onPointerEnter: noop }),
    ] })
  }
  app.scene.update(() => createComponent(Stacked, {}))
  app.frame()
  app.pointerReconciles.length = 0
  setZ(-1)
  app.frame()
  expect(app.stats?.layoutPasses).toBe(0)
  expect(app.pointerReconciles).toEqual([true])
  app.scene.dispose()
})

test("pointer contextMenuAt follows visual zIndex order while logical focus order stays in JSX order", () => {
  const app = fixture()
  const [z, setZ] = createSignal(1)
  const [pageMenuEnabled, setPageMenuEnabled] = createSignal(true)
  const menus: string[] = []
  function Stacked() {
    return Layers({ width: 100, height: 60, alignment: "topStart", children: [
      Rect({
        width: 60, height: 40,
        get zIndex() { return z() },
        accessibility: { role: "button", label: "Sidebar" },
        onContextMenu: () => { menus.push("Sidebar") },
      }),
      Rect({
        width: 100, height: 60,
        accessibility: { role: "button", label: "Page" },
        get onContextMenu() { return pageMenuEnabled() ? () => { menus.push("Page") } : undefined },
      }),
    ] })
  }
  app.scene.update(() => createComponent(Stacked, {}))
  app.frame()
  // Sidebar (zIndex: 1) is visually on top at (20, 20) even though Page comes later in JSX.
  expect(app.interaction.contextMenuAt({ x: 20, y: 20 })).toBe(true)
  expect(menus).toEqual(["Sidebar"])
  // Logical focus order remains Sidebar before Page.
  expect(app.interaction.focusOrder().map(node => node.spec.kind === "rect" ? (node.spec.props.accessibility as { label?: string })?.label : undefined)).toEqual(["Sidebar", "Page"])

  // Lowering Sidebar below Page transfers pointer context-menu precedence to Page.
  setZ(-1)
  app.frame()
  expect(app.interaction.contextMenuAt({ x: 20, y: 20 })).toBe(true)
  expect(menus).toEqual(["Sidebar", "Page"])

  // Disabling Page's context menu falls through to Sidebar.
  setPageMenuEnabled(false)
  app.frame()
  expect(app.interaction.contextMenuAt({ x: 20, y: 20 })).toBe(true)
  expect(menus).toEqual(["Sidebar", "Page", "Sidebar"])
  app.scene.dispose()
})

test("spatial pointer hit-testing tracks scrolled clips, translated chunks, and toggled handlers", () => {
  const app = fixture()
  const [offset, setOffset] = createSignal(0)
  const shiftY = signal(0)
  const [row15Active, setRow15Active] = createSignal(true)
  const hits: number[] = []
  function List() {
    return ScrollView({
      width: 120, height: 80,
      get offset() { return offset() },
      children: Col({
        children: Array.from({ length: 30 }, (_, index) => index === 15
          ? Rect({
              width: 120, height: 20,
              get interact() {
                return row15Active()
                  ? ((t: { on(type: "pointerdown", fn: (e: PointerInputEvent) => void): () => void }) => t.on("pointerdown", () => { hits.push(index) }))
                  : undefined
              },
            })
          : Rect({
              width: 120, height: 20,
              interact: t => t.on("pointerdown", () => { hits.push(index) }),
              ...(index === 16 ? { transform: { translateY: shiftY } } : {}),
            })),
      }),
    })
  }
  const clickAt = (y: number) => app.clickAt(40, y)

  app.scene.update(() => createComponent(List, {}))
  app.frame()
  // Visible rows 0..3; point outside clip (y=90) must miss even though row 4 sits at y=80..100 in layout space.
  expect(clickAt(10)).toBe(true)
  expect(clickAt(90)).toBe(false)
  expect(hits).toEqual([0])

  // Scroll down 300px so rows 15..18 are in the 80px viewport (row 15 at y=0..20, row 16 at y=20..40).
  setOffset(300)
  app.frame()
  expect(clickAt(10)).toBe(true)
  expect(clickAt(30)).toBe(true)
  expect(hits).toEqual([0, 15, 16])

  // Translate row 16 up by -20px (now at y=0..20, visually above earlier sibling row 15, leaving y=20..40 empty).
  shiftY.set(-20)
  app.frame()
  expect(clickAt(10)).toBe(true)
  expect(clickAt(30)).toBe(false)
  expect(hits).toEqual([0, 15, 16, 16])

  // Move row 16 back, then disable row 15's pointer handler dynamically and verify the spatial index follows the handler change.
  shiftY.set(0)
  setRow15Active(false)
  app.frame()
  expect(clickAt(10)).toBe(false)
  expect(hits).toEqual([0, 15, 16, 16])

  // Re-enable row 15's pointer handler.
  setRow15Active(true)
  app.frame()
  expect(clickAt(10)).toBe(true)
  expect(hits).toEqual([0, 15, 16, 16, 15])
  app.scene.dispose()
})

test("moving a row beyond its BVH leaf bounds updates both hoverGroup and hitTest", () => {
  // End-to-end: moving a row beyond its BVH leaf bounds updates both hoverGroup and hitTest.
  const app = fixture()
  const shiftY = signal(0)
  const clicks: number[] = []
  function List() {
    return Col({
      children: Array.from({ length: 12 }, (_, index) => index === 11
        ? Col({
            hoverGroup: true,
            children: Rect({
              width: 120, height: 10,
              groupHover: { fill: "accent" },
              interact: t => t.on("pointerdown", () => { clicks.push(index) }),
              transform: { translateY: shiftY },
            }),
          })
        : Rect({
            width: 120, height: 10,
            interact: t => t.on("pointerdown", () => { clicks.push(index) }),
          })),
    })
  }
  app.scene.update(() => createComponent(List, {}))
  app.frame()
  // Warm the spatial index through hover and pointer queries.
  app.interaction.resolveHover!({ x: 20, y: 5 })
  const presentsAfterInitialHover = app.presents
  app.frame()
  // Row 0 has no hoverGroup, so hovering y=5 initially does not trigger a repaint.
  expect(app.presents).toBe(presentsAfterInitialHover)
  app.clickAt(20, 5)
  expect(clicks).toEqual([0])

  // Move row 11 (originally y=110..120 in the second leaf) up to y=0..10, visually above row 0 in the first leaf.
  shiftY.set(-110)
  app.frame()
  const presentsBeforeMovedHover = app.presents
  app.interaction.resolveHover!({ x: 20, y: 5 })
  app.frame()
  // Hovering y=5 now enters row 11's hoverGroup, scheduling a repaint.
  expect(app.presents).toBe(presentsBeforeMovedHover + 1)
  app.clickAt(20, 5)
  expect(clicks).toEqual([0, 11])
  app.scene.dispose()
})

test("frontmost opaque containers block wheel, drop, and pointer accessibility presses from reaching occluded siblings", () => {
  const app = fixture()
  let wheelCount = 0
  let dropCount = 0
  let pressCount = 0

  app.scene.update(() => Layers({
    width: 240, height: 160, alignment: "topStart",
    children: [
      // Occluded back layer: wheel + drop + pressable button
      Col({
        width: 240, height: 160,
        onWheel: event => { wheelCount++; return event.deltaY },
        onDragOver: event => event.accept("copy"),
        onDrop: () => { dropCount++ },
        children: Rect({
          width: 200, height: 40,
          accessibility: { role: "button", label: "Back Action", onPress: () => { pressCount++ } },
          onClick: () => { pressCount++ },
        }),
      }),
      // Front opaque panel covering x: 80..240 (leaving x: 0..80 exposed!)
      Row({
        width: 240, height: 160, pointerEvents: "box-none",
        children: [
          Rect({ width: 80, height: 160, pointerEvents: "none" }),
          Col({
            width: 160, height: 160,
            style: { fill: "#222222" },
          }),
        ],
      }),
    ],
  }))
  app.frame()

  const backButton = app.nodes.find(n => n.label === "Back Action")!
  expect(backButton).toBeDefined()

  // Covered point (x: 120, y: 20) must NOT bleed wheel, drop, or pointer a11y press to back layer
  expect(app.interaction.scroll({ x: 120, y: 20 }, { x: 0, y: 30 }, "pixel")).toBe(false)
  expect(wheelCount).toBe(0)

  expect(app.interaction.dragOver!({ x: 120, y: 20 }, { types: ["Files"], items: [] })).toBe("none")
  expect(app.interaction.dropAt!({ x: 120, y: 20 }, { types: ["Files"], files: [], getData: () => "" })).toBe(false)
  expect(dropCount).toBe(0)

  expect(app.scene.performAccessibility({ id: backButton.id, action: "press", point: { x: 120, y: 20 } })).toBe(false)
  expect(pressCount).toBe(0)

  // Exposed point (x: 30, y: 20) still reaches the back layer normally
  expect(app.interaction.scroll({ x: 30, y: 20 }, { x: 0, y: 30 }, "pixel")).toBe(true)
  expect(wheelCount).toBe(1)

  expect(app.interaction.dragOver!({ x: 30, y: 20 }, { types: ["Files"], items: [] })).toBe("copy")
  expect(app.interaction.dropAt!({ x: 30, y: 20 }, { types: ["Files"], files: [], getData: () => "" })).toBe(true)
  expect(dropCount).toBe(1)

  expect(app.scene.performAccessibility({ id: backButton.id, action: "press", point: { x: 30, y: 20 } })).toBe(true)
  expect(pressCount).toBe(1)

  app.scene.dispose()
})

function tab(reverse = false) {
  return Object.assign(new Event("keydown", { cancelable: true }), {
    key: "Tab", repeat: false, ctrlKey: false, metaKey: false, altKey: false, shiftKey: reverse,
  })
}

test("semantic updates and Tab navigation read only the affected hosts", () => {
  const app = fixture()
  const states = Array.from({ length: 96 }, () => signal(0))
  let descriptions = 0, stops = 0
  const shift = signal(0)
  try {
    app.scene.update(() => Col({ width: 60, transform: { translateX: shift }, children: states.map((state, i) => Rect({
      width: 60, height: 1, id: i, tabIndex: () => { stops++; return 0 },
      accessibility: () => { descriptions++; return { role: "button", label: String(i), value: state.get() } },
    })) }))
    app.frame()
    const initial = app.nodes
    expect(initial).toHaveLength(states.length)
    expect(descriptions).toBe(states.length)
    states[45].set(3)
    states[45].set(5)
    app.frame()
    expect(descriptions).toBe(states.length + 1)
    expect(app.nodes[45]).toMatchObject({ id: initial[45].id, value: 5 })
    expect(initial[45].value).toBe(0)
    for (let i = 0; i < initial.length; i++) if (i !== 45) expect(app.nodes[i]).toBe(initial[i])

    const afterValue = app.nodes
    app.focus.keyDown(tab())
    app.focus.keyDown(tab())
    app.frame()
    expect(stops).toBe(2)
    expect(descriptions).toBe(states.length + 1)
    expect(app.nodes[1].focused).toBe(true)
    expect(app.nodes[45]).toBe(afterValue[45])
    shift.set(5)
    app.frame()
    expect(app.nodes[45].bounds.x).toBe(5)
    expect(descriptions).toBe(states.length + 1)
    expect(afterValue[45].bounds.x).toBe(0)
  } finally { app.scene.dispose() }
})

test("registering and removing a focus target updates its semantic capability and its live handle", () => {
  const app = fixture()
  const tabbable = signal<0 | -1 | undefined>(undefined)
  const handle = createFocusHandle(), replacement = createFocusHandle()
  const ref = signal<typeof handle | undefined>(undefined)
  try {
    app.scene.update(() => Col({ children: [
      Rect({ height: 10, get tabIndex() { return tabbable.get() }, accessibility: { role: "button", label: "A" } }),
      Col({ height: 10, get focusRef() { return ref.get() }, accessibility: { role: "button", label: "B" } }),
    ] }))
    app.frame()
    const [a, b] = app.nodes
    expect([a.focusable, b.focusable]).toEqual([false, false])
    tabbable.set(-1)
    ref.set(handle)
    app.frame()
    expect(app.nodes.map(item => item.focusable)).toEqual([true, true])
    expect(app.scene.performAccessibility({ id: a.id, action: "focus" })).toBe(true)
    app.focus.keyDown(tab())
    expect(handle.focused).toBe(true)
    ref.set(replacement)
    app.frame()
    expect(handle.focus()).toBe(false)
    expect(replacement.focus()).toBe(true)
    tabbable.set(undefined)
    ref.set(undefined)
    app.frame()
    expect(app.nodes.map(item => item.focusable)).toEqual([false, false])
    expect(app.scene.performAccessibility({ id: b.id, action: "focus" })).toBe(false)
  } finally { app.scene.dispose() }
})

test("prepending and reordering keyed hosts reuses unchanged descriptions and focus targets", () => {
  const app = fixture()
  const items = signal([1, 2, 3])
  let reads = 0
  try {
    app.scene.update(() => Layers({ width: 100, height: 20, alignment: "topStart", children:
      For({ get each() { return items.get() }, children: (id: number) => Rect({
        width: 10, height: 10, tabIndex: 0, accessibility: () => { reads++; return { role: "button", label: String(id) } },
      }) }),
    }))
    app.frame()
    app.focus.keyDown(tab())
    app.frame()
    const original = app.nodes
    expect(original[0].focused).toBe(true)
    const before = reads
    items.set([0, 1, 2, 3])
    app.frame()
    expect(reads).toBe(before + 1)
    expect(app.nodes.map(node => node.label)).toEqual(["0", "1", "2", "3"])
    for (let i = 0; i < original.length; i++) expect(app.nodes[i + 1]).toBe(original[i])
    items.set([2, 1, 0, 3])
    app.frame()
    expect(reads).toBe(before + 1)
    app.focus.keyDown(tab())
    app.frame()
    expect(app.nodes.find(node => node.focused)?.label).toBe("0")
  } finally { app.scene.dispose() }
})

test("published semantic regions match a fresh model after changes to order, size, clipping and keyed ownership", () => {
  for (let seed = 1; seed <= 12; seed++) {
    const next = random(seed)
    const pick = (n: number) => Math.floor(next() * n)
    const app = fixture()
    const items = signal([0, 1, 2, 3, 4, 5])
    const scroll = signal(0), width = signal(60)
    const levels = Array.from({ length: 6 }, () => signal(1))
    const ids = new Map<string, number>()
    try {
      app.scene.update(() => ScrollView({ height: 35, get offset() { return scroll.get() }, children:
        For({ get each() { return items.get() }, children: (i: number) => Rect({
          height: 10, get width() { return width.get() }, accessibility: size => [
            { key: "child", parentKey: "owner", role: "treeitem", label: String(i), level: levels[i].get(),
              bounds: { x: size.width / 2, y: 2, width: size.width / 2, height: 4 } },
            { key: "owner", role: "tree", label: levels[i].get() === 3 ? "" : "Tree " + i },
          ],
        }) }),
      }))
      for (let step = 0; step < 40; step++) {
        const i = pick(6)
        switch (pick(5)) {
          case 0: levels[i].set(1 + pick(3)); break
          case 1: scroll.set(pick(26)); break
          case 2: width.set(20 + 2 * pick(20)); break
          case 3: items.set([i, ...items.get().filter(item => item !== i)]); break
        }
        app.frame()
        const expected: { label: string; bounds: Bounds; owner?: string; level?: number }[] = []
        for (const [row, item] of items.get().entries()) {
          const top = row * 10 - scroll.get(), w = width.get(), level = levels[item].get()
          const add = (label: string, x: number, y: number, width: number, height: number, owner?: string, level?: number) => {
            const min = Math.max(0, y), max = Math.min(35, y + height)
            if (max > min) expected.push({ label, bounds: { x, y: min, width, height: max - min }, owner, level })
          }
          add(String(item), w / 2, top + 2, w / 2, 4, level === 3 ? undefined : "Tree " + item, level)
          if (level !== 3) add("Tree " + item, 0, top, w, 10)
        }
        expect(app.nodes.map(item => item.label)).toEqual(expected.map(item => item.label))
        for (const item of app.nodes) {
          if (ids.has(item.label)) expect(item.id).toBe(ids.get(item.label)!)
          ids.set(item.label, item.id)
        }
        for (const [index, item] of app.nodes.entries()) {
          const model = expected[index]
          expect(item.bounds).toEqual(model.bounds)
          expect(item.level).toBe(model.level)
          expect(item.parentId).toBe(model.owner === undefined ? undefined : ids.get(model.owner))
        }
      }
    } finally { app.scene.dispose() }
  }
})

test("Tab agrees with exhaustive traversal for mutable and retained host order", () => {
  for (const retained of [false, true]) for (const wrapTab of [false, true]) {
    const next = random(80431)
    const pick = (n: number) => Math.floor(next() * n)
    const stops = Array(20).fill(true) as boolean[], allowed = [...stops]
    const nodes = stops.map((_, i) => createHostNode({ kind: "rect", props: { id: i, tabIndex: () => stops[i] ? 0 : -1 } }))
    const order = [...nodes]
    let published = [...order]
    const focus = new SceneFocus({ isFocused: () => true, focus: noop, blur: noop, wrapTab }, {
      focusOrder: () => order, focusSequence: retained ? () => published : undefined,
      focusAllowed: node => allowed[Number(node.spec.props.id)], overlayKeyDown: noop, overlayBlur: noop, contextMenuFor: () => false,
    })
    const connections = nodes.map(node => focus.register(node, { setFocused: noop }))
    try {
      for (let step = 0; step < 300; step++) {
        const i = pick(nodes.length)
        switch (pick(6)) {
          case 0: allowed[i] = !allowed[i]; break
          case 1: stops[i] = !stops[i]; break
          case 2: {
            const j = pick(order.length)
            const old = order[j]
            order[j] = order[i]
            order[i] = old
            published = [...order]
            break
          }
          case 3: focus.focusNode(nodes[i]); break
          case 4:
            if (focus.hasTarget(nodes[i])) connections[i].dispose()
            else connections[i] = focus.register(nodes[i], { setFocused: noop })
            break
        }
        const reverse = pick(2) === 1, event = tab(reverse)
        const current = focus.focusedNode()
        const candidates = order.filter(node => focus.hasTarget(node) && allowed[Number(node.spec.props.id)])
        if (reverse) candidates.reverse()
        const index = current ? candidates.indexOf(current) : -1
        const isStop = (node: typeof nodes[number]) => stops[Number(node.spec.props.id)]
        const expected = candidates.slice(index + 1).find(isStop) ?? (wrapTab ? candidates.find(isStop) : undefined)
        focus.keyDown(event)
        expect(focus.focusedNode()).toBe(expected ?? current)
        expect(event.defaultPrevented).toBe(expected !== undefined)
      }
    } finally { focus.dispose() }
  }
})

test("an action uses live semantics and getter-backed local bounds while its snapshot is pending", () => {
  const app = fixture()
  const x = signal(2), label = signal("Save")
  let presses = 0
  class Region {
    get x() { return x.get() }
    get y() { return 0 }
    get width() { return 5 }
    get height() { return 5 }
  }
  const bounds = new Region()
  try {
    app.scene.update(() => Rect({ width: 60, height: 20, accessibility: () => ({
      role: "button", label: label.get(), bounds, onPress: () => { presses++ },
    }) }))
    app.frame()
    const original = app.nodes[0]
    expect(original.bounds).toEqual({ x: 2, y: 0, width: 5, height: 5 })
    x.set(12)
    app.frame()
    expect(app.nodes[0]).toMatchObject({ id: original.id, bounds: { x: 12, width: 5 } })
    expect(original.bounds.x).toBe(2)
    label.set(" ")
    expect(app.scene.performAccessibility({ id: original.id, action: "press" })).toBe(false)
    expect(presses).toBe(0)
    app.frame()
    expect(app.nodes).toEqual([])
  } finally { app.scene.dispose() }
})

test("custom-drawn regions publish the geometry recorded in the same frame", () => {
  const app = fixture()
  const offset = signal(0)
  let drawn: number | undefined
  let siblingReads = 0
  try {
    app.scene.update(() => Col({ children: [
      Rect({ width: 60, height: 20,
        draw() { drawn = offset.get() },
        accessibility: () => drawn === undefined || drawn < 0 ? [] : [{
          key: "marker", role: "button", label: "Marker", bounds: { x: drawn, y: 0, width: 5, height: 5 },
        }],
      }),
      Rect({ height: 10, accessibility: () => { siblingReads++; return { role: "text", label: "Legend" } } }),
    ] }))
    app.frame()
    const [marker, legend] = app.nodes
    expect(marker.label).toBe("Marker")
    const initialReads = siblingReads
    for (const x of [5, 12, -1, 3]) {
      offset.set(x)
      app.frame()
      if (x < 0) expect(app.nodes).toEqual([legend])
      else expect(app.nodes[0]).toMatchObject({ id: marker.id, bounds: { x, width: 5 } })
      expect(app.nodes.at(-1)).toBe(legend)
      expect(siblingReads).toBe(initialReads)
    }
    expect(marker.bounds.x).toBe(0)
  } finally { app.scene.dispose() }
})

test("prepending in a vertical stack updates moved bounds without re-reading unchanged descriptions", () => {
  const app = fixture()
  const items = signal([1, 2, 3, 4])
  const tick = signal(0)
  let reads = 0
  let zReads = 0
  const z = signal(0)
  try {
    app.scene.update(() => Col({ width: 80, children: [
      Rect({
        width: 80, height: 10, get zIndex() { return z.get() },
        draw() { tick.get() },
        accessibility: { role: "img", label: "Canvas" },
      }),
      Rect({
        width: 80, height: 10, get zIndex() { return z.get() },
        accessibility: () => { zReads++; return { role: "button", label: "Z" } },
      }),
      For({
        get each() { return items.get() },
        children: (id: number) => Rect({
          width: 80, height: 10,
          accessibility: () => { reads++; return { role: "button", label: `Row ${id}` } },
        }),
      }),
    ] }))
    app.frame()
    expect(reads).toBe(4)
    expect(zReads).toBe(1)

    // Prepending shifts existing rows in y only; only the new row should call accessibility().
    items.set([0, 1, 2, 3, 4])
    app.frame()
    expect(reads).toBe(5)
    expect(app.nodes.filter(n => n.label.startsWith("Row ")).map(n => [n.label, n.bounds.y]))
      .toEqual([["Row 0", 20], ["Row 1", 30], ["Row 2", 40], ["Row 3", 50], ["Row 4", 60]])

    // Redrawing a static-accessibility canvas and changing zIndex must not re-read descriptions.
    tick.set(1)
    z.set(2)
    app.frame()
    expect(reads).toBe(5)
    expect(zReads).toBe(1)
  } finally { app.scene.dispose() }
})

test("clearing accessibility for an empty viewport does not re-announce live regions on restore", () => {
  const app = fixture()
  const status = signal("Ready")
  try {
    app.scene.update(() => Rect({
      width: 60, height: 20,
      accessibility: () => ({ role: "text", label: status.get(), liveRegion: "polite" }),
    }))
    app.frame()
    expect(app.announcements).toEqual([])
    app.viewport.width = 0
    app.viewport.height = 0
    app.scene.requestFrame()
    app.frame()
    expect(app.nodes).toEqual([])
    app.viewport.width = 120
    app.viewport.height = 120
    app.scene.requestFrame()
    app.frame()
    expect(app.nodes).toHaveLength(1)
    expect(app.announcements).toEqual([])
    status.set("Saved")
    app.frame()
    expect(app.announcements).toEqual([{ message: "Saved", politeness: "polite" }])
  } finally { app.scene.dispose() }
})
